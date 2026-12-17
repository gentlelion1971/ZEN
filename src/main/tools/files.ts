// File tools: read/write/list plain text, PDF, DOCX and XLSX files.
// All paths are checked against the active project's permissions before any
// filesystem access. Writes additionally require canWriteFiles.
// All code, comments, log messages and docs in this project are English only.

import fs from 'node:fs';
import path from 'node:path';
// NOTE: pdf-parse is NOT statically imported here. It pulls in pdfjs-dist,
// whose legacy build runs `new DOMMatrix()` at module top-level and relies
// on @napi-rs/canvas to polyfill DOMMatrix. If that native prebuild is
// missing for the target platform (it was missing for win32 in v0.2.1, which
// crashed the whole main process at startup), a static import would kill
// the app before it opens. pdf-parse is therefore loaded lazily, only when
// a PDF is actually read, so a broken PDF stack can only fail that one
// extraction, never startup. See BUILD_STATUS.md v0.2.2.
import mammoth from 'mammoth';
import * as XLSX from 'xlsx';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import {
  diskSpaceLevel,
  formatFreeSpace,
  freeSpaceOf,
  isInsideOutputFolder,
  resolveOutputFolder,
  safeOutputFilename,
  uniqueOutputPath,
  type DiskSpaceLevel,
} from '../output-folder.js';
import type { ToolContext, ToolDefinition, ToolResult } from './types.js';
import { recognizeImage } from './ocr.js';



/** Extract the entire PDF text layer.
 *  Pure: no filesystem or permission checks, so email-attachment code can
 *  call it on bytes it downloaded itself. */
export async function extractPdfText(buffer: Buffer): Promise<string> {
  // Lazy import (see the note at the top of this file): if the PDF stack
  // cannot load on this machine, this throws here and the caller records a
  // per-file failure instead of the app dying at startup.
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: buffer });
  try {
    const result = await parser.getText();
    const text = (result.text ?? '');
    // Identity-H PDFs (including ZEN's own fallback writer) extract as
    // UTF-16BE-ish text with a NUL before every character. NUL is never
    // legitimate extracted text, so strip it (VM skill test 2026-12-17).
    return text.includes('\u0000') ? text.replace(/\u0000/g, '').replace(/[ \t]{2,}/g, ' ') : text;
  } finally {
    await parser.destroy();
  }
}

/** Extract raw text from DOCX bytes (mammoth). Pure, see extractPdfText. */
export async function extractDocxText(buffer: Buffer): Promise<string> {
  const result = await mammoth.extractRawText({ buffer });
  return result.value;
}

/** Read the first sheet of XLSX bytes as arrays without a row cap.
 *  Pure, see extractPdfText. */
export function extractXlsxRows(buffer: Buffer): unknown[][] {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const firstSheetName = workbook.SheetNames[0];
  if (!firstSheetName) return [];
  const sheet = workbook.Sheets[firstSheetName];
  if (!sheet) return [];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: null });
  return rows;
}

export interface DirEntry {
  name: string;
  isDir: boolean;
  size: number;
}

export interface XlsxSheetInput {
  name: string;
  rows: unknown[][];
}

/**
 * Enforce the path permission rule for a project:
 * - Main chat (projectId null): any path is allowed.
 * - Project: the path must sit inside one of permissions.allowedFolders
 *   (empty allowedFolders means no folder access at all).
 * - Writes additionally require permissions.canWriteFiles.
 * Returns an error message when denied, or null when allowed.
 */
export function checkPathAccess(
  targetPath: string,
  ctx: ToolContext,
  forWrite: boolean,
): string | null {
  if (ctx.projectId === null) return null;
  if (forWrite && !ctx.permissions.canWriteFiles) {
    return 'Writing files is not allowed for this project.';
  }
  const resolved = path.resolve(targetPath);
  // The dedicated output folder is app-owned: a project may read and
  // write files ZEN itself created there, even when it is not in
  // the project's allowed folders (v0.2.23).
  if (isInsideOutputFolder(resolved)) return null;
  const allowed = ctx.permissions.allowedFolders.some((folder) => {
    const base = path.resolve(folder);
    return resolved === base || resolved.startsWith(base + path.sep);
  });
  if (!allowed) {
    return `Path is outside the folders allowed for this project: ${targetPath}`;
  }
  return null;
}

function fail(error: unknown): ToolResult {
  return { ok: false, error: error instanceof Error ? error.message : String(error) };
}

// ---- Invented / placeholder paths (v0.2.41) ---------------------------
// The model invents a path when it guesses one ("D:\ZEN\path\to\
// the\math\question\image.png" for a photo it already read) — such a
// path was never saved or created by the app. A read of it must fail
// in plain language, never with the OS ENOENT dump, and a placeholder
// segment must be refused before the filesystem is even consulted.
// The supervisor's rule 6 (supervisor.ts) is the matching backstop:
// it flags an answer that quotes such a path.

/** Placeholder segments no real app-saved path ever contains. */
const PLACEHOLDER_SEGMENTS = ['path/to', 'your-file', 'your_file', 'your file'];

/** True when `p` looks invented: it contains "path/to" (either slash
 *  style), an angle-bracket placeholder ("<file.png>"), or a
 *  placeholder segment ("your-file", "xxx"). Pure, unit-tested. */
export function isPlaceholderPath(p: string): boolean {
  const normalized = String(p ?? '').replace(/\\/g, '/').toLowerCase();
  if (normalized.includes('path/to')) return true;
  if (normalized.includes('<') || normalized.includes('>')) return true;
  const segments = normalized.split('/').filter((s) => s.length > 0);
  // A whole segment ("your-file") or a file named after one
  // ("your-file.png") — never a real app-saved name.
  if (
    segments.some((s) => PLACEHOLDER_SEGMENTS.some((seg) => s === seg || s.startsWith(`${seg}.`)) || s === 'xxx')
  ) {
    return true;
  }
  return false;
}

/** Plain-language refusal for an invented path (never a raw ENOENT). */
export function placeholderPathError(): string {
  return 'That path looks like a placeholder, not a real file location — it was never saved by the app. I cannot read a file from an invented path. Use the real path from an earlier message, or upload the file again.';
}

/** Plain-language error for a real-looking path with no file behind it
 *  (never the raw "ENOENT: no such file or directory" dump). */
export function missingFileError(p: string): string {
  return `I could not find a file at ${p} — it may have been moved, renamed, or never saved there. Check the path and try again, or upload the file again.`;
}

/** Reject a read of an invented or missing path in plain language.
 *  Returns the ToolResult to return, or null when the path may be read. */
function rejectBadReadPath(p: string): ToolResult | null {
  if (isPlaceholderPath(p)) return { ok: false, error: placeholderPathError() };
  if (!fs.existsSync(p)) return { ok: false, error: missingFileError(p) };
  return null;
}

function toStringArg(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function toSheets(value: unknown): XlsxSheetInput[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null)
    .map((item) => ({
      name: typeof item.name === 'string' && item.name.length > 0 ? item.name : 'Sheet1',
      rows: Array.isArray(item.rows)
        ? (item.rows as unknown[]).filter((row): row is unknown[] => Array.isArray(row))
        : [],
    }));
}

async function ensureParentDir(filePath: string): Promise<void> {
  await fs.promises.mkdir(path.dirname(path.resolve(filePath)), { recursive: true });
}

// ---- Created documents (v0.2.23) ---------------------------------------
// file_create_docx / file_create_xlsx used to require an absolute path
// the model had to invent, so it invented /path/to/answer.docx and
// claimed success. Now the path is optional: with no path the file goes
// in the dedicated "ZEN Files" folder (on the disk with the most
// free space), with a dated default name, uniquified when taken. The
// disk is checked before writing: below 1 GB free the save is refused
// in plain language, below 5 GB the result carries a warning.

function defaultCreateFilename(kind: 'docx' | 'xlsx' | 'pdf'): string {
  const date = new Date().toISOString().slice(0, 10);
  return kind === 'xlsx' ? `ZEN spreadsheet ${date}` : `ZEN document ${date}`;
}

/** "D:" on Windows ("D:\\" root), "/" elsewhere — for plain-language disk warnings. */
function driveLabel(p: string): string {
  const root = path.parse(p).root;
  return root.length > 1 ? root.slice(0, 2) : root;
}

interface CreateTarget {
  path: string;
  freeBytes: number | null;
  level: DiskSpaceLevel;
  drive: string;
}

/** Resolve the save path for a created document. An explicit path is
 *  used as-is; otherwise the dedicated output folder + default name. */
function resolveCreatePath(givenPath: string, filename: string, ext: string): CreateTarget {
  const resolved = givenPath
    ? path.resolve(givenPath)
    : uniqueOutputPath(resolveOutputFolder().folder, safeOutputFilename(filename, ext));
  const freeBytes = freeSpaceOf(path.dirname(resolved));
  return { path: resolved, freeBytes, level: diskSpaceLevel(freeBytes), drive: driveLabel(resolved) };
}

/** Plain-language refusal when the disk is nearly full. */
function diskFullError(target: CreateTarget): ToolResult {
  return {
    ok: false,
    error: `There is almost no free space left on ${target.drive} (${formatFreeSpace(target.freeBytes ?? 0)}). Free some space before saving a file.`,
  };
}

/** Result data for a created document: the real path (the model must
 *  quote it, never invent one) and the disk-space warning when low. */
function createdDocumentResult(target: CreateTarget): ToolResult {
  return {
    ok: true,
    data: {
      path: target.path,
      created: true,
      freeBytes: target.freeBytes,
      ...(target.level === 'low'
        ? { warning: `Low disk space on ${target.drive}: ${formatFreeSpace(target.freeBytes ?? 0)} free.` }
        : {}),
    },
  };
}

/** Record a just-created document in the turn context (the chat shows
 *  it as a card with Open / Open-folder buttons) and return its size. */
async function recordCreatedFile(target: CreateTarget, mimeType: string, ctx: ToolContext): Promise<void> {
  const size = (await fs.promises.stat(target.path)).size;
  ctx.createdFiles.push({
    path: target.path,
    filename: path.basename(target.path),
    mimeType,
    size,
  });
}


// ---- Native PDF creation ------------------------------------------------
// Exporting conversation content to PDF used to be impossible without
// launching Office/LibreOffice on the desktop (computer_office_export_pdf),
// so a docx+pdf request routed to computer app-launch/text-entry and the
// PDF was never created. This dependency-free writer produces a real,
// text-extractable PDF with an Identity-H CID font and a ToUnicode map.
// In the real app the main process injects an Electron printToPDF
// renderer (system fonts, proper text layer); this writer is the
// dependency-free fallback when no renderer is available.

function pdfEscapeText(text: string): string {
  // UTF-16BE hex string; Identity-H maps each code to itself.
  let hex = '';
  for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, '0');
  return `<${hex}>`;
}

function charWidthUnits(ch: string): number {
  const code = ch.codePointAt(0) ?? 0;
  if (code === 0x20) return 0.28;
  // CJK, fullwidth and other wide ranges take a full em.
  if (code >= 0x1100 && (code <= 0x115f || code >= 0x2e80)) return 1;
  return 0.52;
}

function wrapParagraph(text: string, maxUnits: number): string[] {
  const lines: string[] = [];
  for (const rawLine of text.split('\n')) {
    let line = '';
    let width = 0;
    for (const ch of rawLine) {
      const w = charWidthUnits(ch);
      if (width + w > maxUnits && line.length > 0) {
        // Prefer breaking at the last space for Latin text.
        const cut = line.lastIndexOf(' ');
        if (cut > line.length / 2) {
          lines.push(line.slice(0, cut));
          line = line.slice(cut + 1) + ch;
        } else {
          lines.push(line);
          line = ch === ' ' ? '' : ch;
        }
        width = [...line].reduce((sum, c) => sum + charWidthUnits(c), 0);
      } else {
        line += ch;
        width += w;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** Build PDF bytes from paragraphs. Pure and unit-tested. */
export function buildPdf(paragraphs: string[]): Buffer {
  const pageWidth = 595; // A4 points
  const pageHeight = 842;
  const margin = 56;
  const fontSize = 11;
  const lineHeight = 16;
  const maxUnits = (pageWidth - margin * 2) / fontSize;
  const linesPerPage = Math.floor((pageHeight - margin * 2) / lineHeight);
  const wrapped: string[] = [];
  for (const paragraph of paragraphs) {
    wrapped.push(...wrapParagraph(paragraph, maxUnits), '');
  }
  if (wrapped.length && wrapped[wrapped.length - 1] === '') wrapped.pop();
  const pages: string[][] = [];
  for (let i = 0; i < wrapped.length; i += linesPerPage) pages.push(wrapped.slice(i, i + linesPerPage));
  if (!pages.length) pages.push([]);
  const usedCodes = new Set<number>();
  for (const page of pages) for (const line of page) for (let i = 0; i < line.length; i++) usedCodes.add(line.charCodeAt(i));
  const codes = [...usedCodes].sort((a, b) => a - b);
  const objects: string[] = [];
  const add = (body: string): number => { objects.push(body); return objects.length; };
  const fontId = 3;
  const toUnicodeId = 4;
  const pageIds: number[] = [];
  const contentIds: number[] = [];
  let nextId = 5;
  for (const _page of pages) { pageIds.push(nextId++); contentIds.push(nextId++); }
  const cmapEntries = codes.map((c) => {
    const hex = c.toString(16).padStart(4, '0');
    return `<${hex}> <${hex}>`;
  });
  const cmapChunks: string[] = [];
  for (let i = 0; i < cmapEntries.length; i += 100) {
    const chunk = cmapEntries.slice(i, i + 100);
    cmapChunks.push(`${chunk.length} beginbfchar\n${chunk.join('\n')}\nendbfchar`);
  }
  const cmap = `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n${cmapChunks.join('\n')}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  add(`<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /Identity-H /DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 /W [${codes.map((c) => `${c} [${Math.round(charWidthUnits(String.fromCharCode(c)) * 1000)}]`).join(' ')}] >>] /ToUnicode ${toUnicodeId} 0 R >>`);
  add(`<< /Length ${Buffer.byteLength(cmap, 'latin1')} >>\nstream\n${cmap}\nendstream`);
  pages.forEach((page, index) => {
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentIds[index]} 0 R >>`);
    const ops = [`BT /F1 ${fontSize} Tf ${lineHeight} TL ${margin} ${pageHeight - margin} Td`];
    page.forEach((line, lineIndex) => {
      if (lineIndex > 0) ops.push('T*');
      if (line) ops.push(`${pdfEscapeText(line)} Tj`);
    });
    ops.push('ET');
    const stream = ops.join('\n');
    add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
  });
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

export type PdfRenderer = (paragraphs: string[]) => Promise<Buffer>;
let pdfRenderer: PdfRenderer | null = null;
/** Main process injects Electron printToPDF rendering at startup. */
export function setPdfRenderer(renderer: PdfRenderer | null): void { pdfRenderer = renderer; }

const EMPTY_PARAGRAPHS_ERROR =
  'At least one paragraph is required. Pass the actual content to export as paragraphs — for a follow-up request, use the text from the previous assistant message in this conversation — then call this tool again.';

export const fileService = {
  /** Read a file as UTF-8 text. */
  async readTextFile(p: string, ctx: ToolContext): Promise<string> {
    const denied = checkPathAccess(p, ctx, false);
    if (denied) throw new Error(denied);
    const bytes=await fs.promises.readFile(p);const text=bytes.toString('utf8');if(bytes.includes(0)||text.includes('\uFFFD'))throw new Error('Binary file or unsupported encoding; cannot read as plain text.');return text;
  },

  /** Write UTF-8 text to a file, creating parent folders as needed. */
  async writeTextFile(p: string, content: string, ctx: ToolContext): Promise<void> {
    const denied = checkPathAccess(p, ctx, true);
    if (denied) throw new Error(denied);
    await ensureParentDir(p);
    await fs.promises.writeFile(p, content, 'utf8');
  },

  /** List a directory's entries with type and size. */
  async listDir(p: string, ctx: ToolContext): Promise<DirEntry[]> {
    const denied = checkPathAccess(p, ctx, false);
    if (denied) throw new Error(denied);
    const entries = await fs.promises.readdir(p, { withFileTypes: true });
    const result: DirEntry[] = [];
    for (const entry of entries) {
      let size = 0;
      if (entry.isFile()) {
        try {
          size = (await fs.promises.stat(path.join(p, entry.name))).size;
        } catch {
          size = 0;
        }
      }
      result.push({ name: entry.name, isDir: entry.isDirectory(), size });
    }
    return result;
  },

  /** Extract text from a PDF file (pdf-parse), truncated to ~12000 chars. */
  async readPdf(p: string, ctx: ToolContext): Promise<string> {
    const denied = checkPathAccess(p, ctx, false);
    if (denied) throw new Error(denied);
    const buffer = await fs.promises.readFile(p);
    return extractPdfText(buffer);
  },

  /** Extract raw text from a DOCX file (mammoth). */
  async readDocx(p: string, ctx: ToolContext): Promise<string> {
    const denied = checkPathAccess(p, ctx, false);
    if (denied) throw new Error(denied);
    const buffer = await fs.promises.readFile(p);
    return extractDocxText(buffer);
  },

  /** Read the first sheet of an XLSX file as arrays, max 200 rows. */
  async readXlsx(p: string, ctx: ToolContext): Promise<unknown[][]> {
    const denied = checkPathAccess(p, ctx, false);
    if (denied) throw new Error(denied);
    const buffer = await fs.promises.readFile(p);
    return extractXlsxRows(buffer);
  },

  /** Create a DOCX file with one paragraph per string. */
  async createDocx(p: string, paragraphs: string[], ctx: ToolContext): Promise<void> {
    const denied = checkPathAccess(p, ctx, true);
    if (denied) throw new Error(denied);
    const doc = new Document({
      sections: [
        {
          children: paragraphs.map(
            (text) => new Paragraph({ children: [new TextRun(text)] }),
          ),
        },
      ],
    });
    const buffer = await Packer.toBuffer(doc);
    await ensureParentDir(p);
    await fs.promises.writeFile(p, buffer);
  },

  /** Create a PDF file with one paragraph per string. */
  async createPdf(p: string, paragraphs: string[], ctx: ToolContext): Promise<void> {
    const denied = checkPathAccess(p, ctx, true);
    if (denied) throw new Error(denied);
    await ensureParentDir(p);
    // The injected printToPDF renderer loads the document as a data
    // URL, which can fail on a very large export (full chat history).
    // Fall back to the dependency-free writer instead of failing.
    let bytes: Buffer;
    if (pdfRenderer) {
      try { bytes = await pdfRenderer(paragraphs); }
      catch { bytes = buildPdf(paragraphs); }
    } else {
      bytes = buildPdf(paragraphs);
    }
    await fs.promises.writeFile(p, bytes);
  },

  /** Create an XLSX file with the given sheets (each a list of row arrays). */
  async createXlsx(p: string, sheets: XlsxSheetInput[], ctx: ToolContext): Promise<void> {
    const denied = checkPathAccess(p, ctx, true);
    if (denied) throw new Error(denied);
    const workbook = XLSX.utils.book_new();
    const usedSheets = sheets.length > 0 ? sheets : [{ name: 'Sheet1', rows: [] }];
    for (const sheet of usedSheets) {
      const worksheet = XLSX.utils.aoa_to_sheet(sheet.rows);
      XLSX.utils.book_append_sheet(workbook, worksheet, sheet.name);
    }
    await ensureParentDir(p);
    XLSX.writeFile(workbook, p);
  },
};

export const filesTools: ToolDefinition[] = [
  {
    name: 'file_read',
    description: 'Read a text file and return its contents as UTF-8 text.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the file to read.' },
      },
      required: ['path'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const p = toStringArg(args.path);
      if (!p) return { ok: false, error: 'A file path is required.' };
      const bad = rejectBadReadPath(p);
      if (bad) return bad;
      try {
        const data = await fileService.readTextFile(p, ctx);
        return { ok: true, data };
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'file_write',
    description:
      'Write text to a file, creating parent folders as needed. For projects, the path must be inside an allowed folder.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the file to write.' },
        content: { type: 'string', description: 'Text content to write.' },
      },
      required: ['path', 'content'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const p = toStringArg(args.path);
      if (!p) return { ok: false, error: 'A file path is required.' };
      try {
        await fileService.writeTextFile(p, toStringArg(args.content), ctx);
        return { ok: true, data: { path: p, written: true } };
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'file_list',
    description: 'List the entries of a directory with name, type and size.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the directory to list.' },
      },
      required: ['path'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const p = toStringArg(args.path);
      if (!p) return { ok: false, error: 'A directory path is required.' };
      const bad = rejectBadReadPath(p);
      if (bad) return bad;
      try {
        const data = await fileService.listDir(p, ctx);
        return { ok: true, data };
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'file_read_pdf',
    description: 'Extract the entire text layer of a PDF. For scanned/mixed PDFs or long files use computer_read_document.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the PDF file to read.' },
      },
      required: ['path'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const p = toStringArg(args.path);
      if (!p) return { ok: false, error: 'A file path is required.' };
      const bad = rejectBadReadPath(p);
      if (bad) return bad;
      try {
        const data = await fileService.readPdf(p, ctx);
        return { ok: true, data };
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'file_read_docx',
    description: 'Extract the raw text of a DOCX (Word) file.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the DOCX file to read.' },
      },
      required: ['path'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const p = toStringArg(args.path);
      if (!p) return { ok: false, error: 'A file path is required.' };
      const bad = rejectBadReadPath(p);
      if (bad) return bad;
      try {
        const data = await fileService.readDocx(p, ctx);
        return { ok: true, data };
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'file_read_xlsx',
    description:
      'Read the first sheet of an XLSX file as rows. For every sheet and formulas use computer_read_document.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the XLSX file to read.' },
      },
      required: ['path'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const p = toStringArg(args.path);
      if (!p) return { ok: false, error: 'A file path is required.' };
      const bad = rejectBadReadPath(p);
      if (bad) return bad;
      try {
        const data = await fileService.readXlsx(p, ctx);
        return { ok: true, data };
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'file_read_image',
    description:
      'Extract the printed text of an image file (PNG/JPG) with local OCR. Returns the text plus a confidence score (0-100). Needs the OCR language data, downloaded once in Settings (Email attachments) or during first-run setup.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the image file to read.' },
      },
      required: ['path'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const p = toStringArg(args.path);
      if (!p) return { ok: false, error: 'A file path is required.' };
      // Invented paths are refused in plain language BEFORE the
      // permission check and the OCR call (v0.2.41): the 2026-12-01
      // MATHCOUNTS follow-up called this tool with the hallucinated
      // 'D:\ZEN\path\to\the\math\question\image.png' and got a
      // raw OS ENOENT back.
      const bad = rejectBadReadPath(p);
      if (bad) return bad;
      const denied = checkPathAccess(p, ctx, false);
      if (denied) return { ok: false, error: denied };
      try {
        const data = await recognizeImage(p);
        return { ok: true, data };
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'file_create_docx',
    description:
      'Create a DOCX (Word) file with one paragraph per given string. To export earlier conversation content (e.g. a translation), pass that text as paragraphs. When the user asks for several formats, call each format tool. With no path, the file goes in the "ZEN Files" folder with a dated name — never invent a path.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the DOCX file to create. Optional: when omitted, the file goes in the "ZEN Files" folder.' },
        filename: { type: 'string', description: 'File name to use when no path is given, e.g. "USAMO solution.docx". Optional.' },
        paragraphs: {
          type: 'array',
          description: 'Paragraph texts, one per array item.',
          items: { type: 'string' },
        },
      },
      required: ['paragraphs'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const paragraphs = toStringArray(args.paragraphs);
      if (paragraphs.length === 0 || paragraphs.every((p) => !p.trim())) return { ok: false, error: EMPTY_PARAGRAPHS_ERROR };
      const filename = toStringArg(args.filename) || defaultCreateFilename('docx');
      try {
        const target = resolveCreatePath(toStringArg(args.path), filename, '.docx');
        if (target.level === 'critical') return diskFullError(target);
        await fileService.createDocx(target.path, paragraphs, ctx);
        await recordCreatedFile(target, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ctx);
        return createdDocumentResult(target);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'file_create_pdf',
    description:
      'Create a PDF file with one paragraph per given string, directly, without opening any desktop app. To export earlier conversation content (e.g. a translation), pass that text as paragraphs. When the user asks for several formats, call each format tool. With no path, the file goes in the "ZEN Files" folder with a dated name — never invent a path.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the PDF file to create. Optional: when omitted, the file goes in the "ZEN Files" folder.' },
        filename: { type: 'string', description: 'File name to use when no path is given, e.g. "Translation.pdf". Optional.' },
        paragraphs: {
          type: 'array',
          description: 'Paragraph texts, one per array item.',
          items: { type: 'string' },
        },
      },
      required: ['paragraphs'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const paragraphs = toStringArray(args.paragraphs);
      if (paragraphs.length === 0 || paragraphs.every((p) => !p.trim())) return { ok: false, error: EMPTY_PARAGRAPHS_ERROR };
      const filename = toStringArg(args.filename) || defaultCreateFilename('pdf');
      try {
        const target = resolveCreatePath(toStringArg(args.path), filename, '.pdf');
        if (target.level === 'critical') return diskFullError(target);
        await fileService.createPdf(target.path, paragraphs, ctx);
        await recordCreatedFile(target, 'application/pdf', ctx);
        return createdDocumentResult(target);
      } catch (error) {
        return fail(error);
      }
    },
  },
  {
    name: 'file_create_xlsx',
    description:
      'Create an XLSX (Excel) file with the given sheets, each a list of row arrays. With no path, the file goes in the "ZEN Files" folder with a dated name — never invent a path.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path of the XLSX file to create. Optional: when omitted, the file goes in the "ZEN Files" folder.' },
        filename: { type: 'string', description: 'File name to use when no path is given, e.g. "Budget 2026.xlsx". Optional.' },
        sheets: {
          type: 'array',
          description: 'Sheets to create, each with a name and rows.',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Sheet name.' },
              rows: {
                type: 'array',
                description: 'Rows, each an array of cell values.',
                items: { type: 'array', items: {} },
              },
            },
            required: ['name', 'rows'],
          },
        },
      },
      required: ['sheets'],
    },
    requiresConfirmation: false,
    handler: async (args, ctx) => {
      const filename = toStringArg(args.filename) || defaultCreateFilename('xlsx');
      try {
        const target = resolveCreatePath(toStringArg(args.path), filename, '.xlsx');
        if (target.level === 'critical') return diskFullError(target);
        await fileService.createXlsx(target.path, toSheets(args.sheets), ctx);
        await recordCreatedFile(target, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ctx);
        return createdDocumentResult(target);
      } catch (error) {
        return fail(error);
      }
    },
  },
];
