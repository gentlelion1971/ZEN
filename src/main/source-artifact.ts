// Source artifacts: long supplied text, host-bound (owner 2026-12-18).
//
// Guideline (see AGENTS.md "Long supplied text"): a long paste is not
// planner input and not chat history. The host binds it once as a
// source artifact - id, hash, length, chunk plan, head/tail excerpt -
// and the model sees only the short instruction plus that metadata.
// The model plans the pieces (puzzle loop) and reads or transforms
// the source through tools; the host executes chunk work and keeps
// per-chunk coverage receipts, so completion is proven against the
// bound source, never against model narration. Compaction is for
// conversation history and retrieval is for questions about a
// document; neither may substitute for a lossless full-text
// transform such as translation.
// All code, comments, log messages and docs in this project are
// English only.

import { createHash } from 'node:crypto';
import { splitTextIntoChunks } from './translation.js';

/** Above this many characters, supplied text is bound as a source
 *  artifact instead of riding in planner/loop prompts verbatim. The
 *  bound matches the site-search guard: verbs inside long supplied
 *  material are content, not instructions. */
export const LONG_SOURCE_CHARS = 1200;

/** A short edge line (first or last) is the instruction; everything
 *  else is source material. */
const EDGE_INSTRUCTION_MAX_CHARS = 240;

export interface SourceChunkReceipt {
  index: number;
  ok: boolean;
  operation: string;
  at: number;
}

export interface SourceArtifact {
  id: string;
  chatId: string;
  /** Short instruction separated from the source, when an edge line
   *  carried one. Empty when the whole message is source material. */
  instruction: string;
  sourceText: string;
  chars: number;
  sha256: string;
  chunks: string[];
  receipts: SourceChunkReceipt[];
  createdAt: number;
}

export interface SourceSplit {
  instruction: string;
  sourceText: string;
}

/** Split a long message into edge instruction + source material.
 *  Only a short first or last line separated by a newline can be the
 *  instruction; a long message with no such edge is all source. */
const INSTRUCTION_LIKE =
  /\b(translate|summarise|summarize|draw|paint|illustrate|explain|answer|write|convert|rewrite|describe|please)\b|[:：]\s*$/i;

export function splitSourceAndInstruction(text: string): SourceSplit {
  const trimmed = text.trim();
  const firstBreak = trimmed.indexOf('\n');
  const lastBreak = trimmed.lastIndexOf('\n');
  // A trailing short line is the common paste-then-instruct shape and
  // wins over a short first line of the article itself. A leading
  // line only binds when it reads like an instruction.
  if (lastBreak > 0 && lastBreak !== firstBreak) {
    const lastLine = trimmed.slice(lastBreak + 1).trim();
    const rest = trimmed.slice(0, lastBreak).trim();
    if (lastLine.length <= EDGE_INSTRUCTION_MAX_CHARS && rest.length >= LONG_SOURCE_CHARS &&
        INSTRUCTION_LIKE.test(lastLine)) {
      return { instruction: lastLine, sourceText: rest };
    }
  }
  if (firstBreak > 0) {
    const firstLine = trimmed.slice(0, firstBreak).trim();
    const rest = trimmed.slice(firstBreak + 1).trim();
    if (firstLine.length <= EDGE_INSTRUCTION_MAX_CHARS && rest.length >= LONG_SOURCE_CHARS &&
        INSTRUCTION_LIKE.test(firstLine)) {
      return { instruction: firstLine, sourceText: rest };
    }
  }
  return { instruction: '', sourceText: trimmed };
}

export function isLongSuppliedText(text: string): boolean {
  return text.length > LONG_SOURCE_CHARS;
}

const artifacts = new Map<string, SourceArtifact>();
const ARTIFACT_TTL_MS = 24 * 60 * 60_000;

function prune(now: number): void {
  for (const [id, artifact] of artifacts) {
    if (now - artifact.createdAt > ARTIFACT_TTL_MS) artifacts.delete(id);
  }
}

/** Bind long supplied text as a source artifact for this chat.
 *  Returns undefined for short text, which keeps the normal path. */
export function bindSourceArtifact(
  chatId: string,
  text: string,
  now = Date.now(),
): SourceArtifact | undefined {
  if (!isLongSuppliedText(text)) return undefined;
  prune(now);
  const { instruction, sourceText } = splitSourceAndInstruction(text);
  const sha256 = createHash('sha256').update(sourceText).digest('hex');
  const id = `src-${sha256.slice(0, 12)}`;
  const existing = artifacts.get(id);
  if (existing && existing.chatId === chatId) return existing;
  const artifact: SourceArtifact = {
    id,
    chatId,
    instruction,
    sourceText,
    chars: sourceText.length,
    sha256,
    chunks: splitTextIntoChunks(sourceText).map((chunk) => chunk.text),
    receipts: [],
    createdAt: now,
  };
  artifacts.set(id, artifact);
  return artifact;
}

export function getSourceArtifact(id: string): SourceArtifact | undefined {
  return artifacts.get(id);
}

export function latestSourceArtifact(chatId: string): SourceArtifact | undefined {
  let latest: SourceArtifact | undefined;
  for (const artifact of artifacts.values()) {
    if (artifact.chatId === chatId && (!latest || artifact.createdAt > latest.createdAt)) {
      latest = artifact;
    }
  }
  return latest;
}

/** Head/tail excerpt for planner/frontdesk context. The excerpt is
 *  orientation only; it is never proof the model saw the full text. */
export function sourceExcerpt(artifact: SourceArtifact, maxChars = 1200): string {
  const text = artifact.sourceText;
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.65);
  const tail = maxChars - head;
  return `${text.slice(0, head)}\n[... ${text.length - maxChars} chars in source artifact ${artifact.id} ...]\n${text.slice(-tail)}`;
}

/** The short stub that replaces long supplied text in planner and
 *  agent-loop prompts: instruction, identity, size, chunk plan and
 *  excerpt. The full text stays host-side behind the artifact id. */
export function sourceStub(artifact: SourceArtifact): string {
  return [
    artifact.instruction || '(long supplied text, no separate instruction line)',
    '',
    `[Source artifact ${artifact.id}: ${artifact.chars} chars, sha256 ${artifact.sha256.slice(0, 12)}, ` +
      `${artifact.chunks.length} chunks. The full text is bound host-side; do not guess its contents ` +
      `from the excerpt. Read it with zen_source_read, translate it losslessly with ` +
      `zen_translate_source, and cite chunk coverage receipts for completion.]`,
    '',
    'Excerpt (head/tail only):',
    sourceExcerpt(artifact),
  ].join('\n');
}

export function recordChunkReceipt(
  artifact: SourceArtifact,
  index: number,
  ok: boolean,
  operation: string,
  now = Date.now(),
): void {
  artifact.receipts.push({ index, ok, operation, at: now });
}

/** Coverage for one operation: which chunks have an ok receipt. */
export function chunkCoverage(
  artifact: SourceArtifact,
  operation: string,
): { done: number; total: number; missing: number[] } {
  const done = new Set(
    artifact.receipts.filter((r) => r.operation === operation && r.ok).map((r) => r.index),
  );
  const missing = artifact.chunks.map((_, i) => i).filter((i) => !done.has(i));
  return { done: done.size, total: artifact.chunks.length, missing };
}

export function sourceInfo(artifact: SourceArtifact): Record<string, unknown> {
  return {
    source_id: artifact.id,
    instruction: artifact.instruction,
    chars: artifact.chars,
    sha256: artifact.sha256,
    chunks: artifact.chunks.length,
    excerpt: sourceExcerpt(artifact, 800),
  };
}
