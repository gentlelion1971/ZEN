// Chat file upload: save a file the user picked in the chat composer and
// extract its text, reusing the existing extraction (PDF/DOCX/XLSX text,
// plain text, images via tesseract OCR). The extracted text is returned
// to the renderer, which sends it to the agent as context — the agent
// answers from the file's content. Files are the user's own uploads, so
// they are saved under the app data dir (uploads/) with no project path
// permission check; the agent's file tools keep their own checks.
// All code, comments, log messages and docs in this project are English only.

import fs from 'node:fs';
import path from 'node:path';
import * as store from './store.js';
import { extractDocxText, extractPdfText, extractXlsxRows } from './tools/files.js';
import { recognizeImage } from './tools/ocr.js';
import { safeFilename } from './tools/attachments.js';

/** Maximum size of one uploaded chat file (same cap as email attachments). */
export const CHAT_UPLOAD_MAX_BYTES = 25 * 1024 * 1024;
/** Legacy API constant kept for compatibility; extraction is no longer truncated. */
export const CHAT_UPLOAD_TEXT_CHARS = 12_000;

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
const TEXT_EXTS = new Set(['.txt', '.md', '.csv', '.html', '.htm', '.json', '.xml', '.yaml', '.yml', '.java', '.py', '.js', '.ts', '.cpp', '.c', '.h', '.log', '.sql']);

export interface ChatUploadResult {
  filename: string;
  savedPath: string;
  /** Extracted text (empty when the format cannot be read as text). */
  text: string;
  truncated: boolean;
  method: string;
  /** Why the text is empty, when it could not be read. */
  error?: string;
}

export function uploadsDir(): string {
  return path.join(store.getDataDir(), 'uploads');
}

export async function uploadChatFile(input: {
  filename: string;
  mimeType: string;
  base64: string;
}): Promise<ChatUploadResult> {
  const filename = safeFilename(input.filename || 'upload');
  const buffer = Buffer.from(input.base64, 'base64');
  if (buffer.length > CHAT_UPLOAD_MAX_BYTES) {
    throw new Error(`File is larger than the ${CHAT_UPLOAD_MAX_BYTES / 1024 / 1024} MB upload cap.`);
  }
  const dir = uploadsDir();
  fs.mkdirSync(dir, { recursive: true });
  let savedPath = path.join(dir, filename);
  let n = 2;
  while (fs.existsSync(savedPath)) {
    const ext = path.extname(filename);
    const stem = filename.slice(0, filename.length - ext.length);
    savedPath = path.join(dir, `${stem} (${n})${ext}`);
    n += 1;
  }
  fs.writeFileSync(savedPath, buffer);
  const ext = path.extname(filename).toLowerCase();
  const mime = (input.mimeType || '').toLowerCase();
  const base: Omit<ChatUploadResult, 'text' | 'truncated' | 'method'> = {
    filename,
    savedPath,
  };
  const finish = (text: string, method: string): ChatUploadResult => {
    const clean = text.trim();
    return {
      ...base,
      text: clean,
      truncated: false,
      method,
    };
  };
  try {
    if (ext === '.pdf' || mime === 'application/pdf') {
      return finish(await extractPdfText(buffer), 'pdf');
    }
    if (ext === '.docx' || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
      return finish(await extractDocxText(buffer), 'docx');
    }
    if (ext === '.doc' || mime === 'application/msword') {
      return { ...base, text: '', truncated: false, method: 'unsupported', error: 'Legacy .doc files cannot be read. Save the document as .docx and upload it again.' };
    }
    if (ext === '.xlsx' || ext === '.xls') {
      const rows = extractXlsxRows(buffer);
      const text = rows.map((row) => row.map((c) => (c === null || c === undefined ? '' : String(c))).join(' | ')).join('\n');
      return finish(text, 'xlsx');
    }
    if (TEXT_EXTS.has(ext) || mime.startsWith('text/')) {
      return finish(buffer.toString('utf8'), 'text');
    }
    if (IMAGE_EXTS.has(ext) || mime.startsWith('image/')) {
      const { text } = await recognizeImage(savedPath);
      return finish(text, 'ocr');
    }
    return { ...base, text: '', truncated: false, method: 'unsupported', error: `Files of type "${ext || mime || 'unknown'}" cannot be read as text.` };
  } catch (e) {
    return { ...base, text: '', truncated: false, method: 'unsupported', error: e instanceof Error ? e.message : String(e) };
  }
}
