// Source artifact tools: the model reads and transforms long
// supplied text through these, never from a pasted blob in context.
// See AGENTS.md "Long supplied text" and source-artifact.ts.
// All code, comments, log messages and docs in this project are
// English only.

import {
  chunkCoverage,
  getSourceArtifact,
  latestSourceArtifact,
  recordChunkReceipt,
  sourceInfo,
  type SourceArtifact,
} from '../source-artifact.js';
import { translateTextChunked } from '../translation.js';
import type { ToolDefinition } from './types.js';

export interface SourceToolDeps {
  /** Chat model tag for chunk translation, resolved per turn. */
  model: () => string | undefined;
}

function resolve(args: Record<string, unknown>, chatId?: string): SourceArtifact | undefined {
  const id = typeof args.source_id === 'string' ? args.source_id : '';
  if (id) return getSourceArtifact(id);
  return chatId ? latestSourceArtifact(chatId) : undefined;
}

export function createSourceTools(deps: SourceToolDeps): ToolDefinition[] {
  return [
    {
      name: 'zen_source_info',
      description:
        'Inspect a bound long-text source artifact: instruction, length, hash, chunk count and excerpt. ' +
        'Use before working on long supplied text; the excerpt is orientation, not the full text.',
      parameters: {
        type: 'object',
        properties: {
          source_id: { type: 'string', description: 'Source artifact id, e.g. src-0123abcd4567. Omit for the latest source in this chat.' },
        },
      },
      requiresConfirmation: false,
      handler: async (args, ctx) => {
        const artifact = resolve(args, ctx.browserChat);
        if (!artifact) return { ok: false, error: 'No source artifact is bound for this chat.' };
        return { ok: true, data: sourceInfo(artifact) };
      },
    },
    {
      name: 'zen_source_read',
      description:
        'Read one chunk of a bound long-text source artifact by index (0-based). ' +
        'Read every chunk before summarizing or answering about the whole text; cite chunk indexes.',
      parameters: {
        type: 'object',
        properties: {
          source_id: { type: 'string', description: 'Source artifact id. Omit for the latest source in this chat.' },
          chunk_index: { type: 'number', description: '0-based chunk index.' },
        },
        required: ['chunk_index'],
      },
      requiresConfirmation: false,
      handler: async (args, ctx) => {
        const artifact = resolve(args, ctx.browserChat);
        if (!artifact) return { ok: false, error: 'No source artifact is bound for this chat.' };
        const index = Number(args.chunk_index);
        if (!Number.isInteger(index) || index < 0 || index >= artifact.chunks.length) {
          return { ok: false, error: `chunk_index must be 0..${artifact.chunks.length - 1}.` };
        }
        recordChunkReceipt(artifact, index, true, 'read');
        return {
          ok: true,
          data: {
            source_id: artifact.id,
            chunk_index: index,
            chunks_total: artifact.chunks.length,
            text: artifact.chunks[index],
            coverage: chunkCoverage(artifact, 'read'),
          },
        };
      },
    },
    {
      name: 'zen_translate_source',
      description:
        'Translate a bound long-text source artifact losslessly, chunk by chunk, with coverage receipts. ' +
        'Use for full-text translation; never translate from the excerpt alone.',
      parameters: {
        type: 'object',
        properties: {
          source_id: { type: 'string', description: 'Source artifact id. Omit for the latest source in this chat.' },
          target_language: { type: 'string', description: 'Target language, e.g. Chinese.' },
        },
        required: ['target_language'],
      },
      requiresConfirmation: false,
      handler: async (args, ctx) => {
        const artifact = resolve(args, ctx.browserChat);
        if (!artifact) return { ok: false, error: 'No source artifact is bound for this chat.' };
        const model = deps.model();
        if (!model) return { ok: false, error: 'No local chat model is available for translation.' };
        const targetLanguage = String(args.target_language || '').trim();
        if (!targetLanguage) return { ok: false, error: 'target_language is required.' };
        try {
          const { translation, chunks } = await translateTextChunked({
            model,
            text: artifact.sourceText,
            targetLanguage,
            signal: ctx.signal,
            onChunk: (_piece, index) =>
              recordChunkReceipt(artifact, index, true, `translate:${targetLanguage}`),
          });
          const coverage = chunkCoverage(artifact, `translate:${targetLanguage}`);
          return {
            ok: coverage.missing.length === 0,
            data: {
              source_id: artifact.id,
              target_language: targetLanguage,
              chunks,
              coverage,
              translation,
            },
            ...(coverage.missing.length
              ? { error: `Translation incomplete: missing chunks ${coverage.missing.join(', ')}.` }
              : {}),
          };
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
      },
    },
  ];
}
