// Vision-model resolution: pick the best vision-capable model that is
// ALREADY installed in Ollama, using its exact installed tag.
//
// Why this exists: a pull with an explicit registry host installs the
// model under that FULL name in Ollama's tag list, not under the short
// name. Observed 2026-11-29: registry.ollama.ai was unreachable from the
// user's PC (dial tcp i/o timeout on every attempt), while
// `ollama pull registry.ollama.com/library/qwen2.5vl:3b` worked — and the
// model then appears in /api/tags as
// `registry.ollama.com/library/qwen2.5vl:3b`, not as `qwen2.5vl:3b`.
// Code that only looks for the short name will not find it, and a chat
// call with the short name will not match it. So resolution compares on
// the last path segment (the model:tag part) but ALWAYS returns the exact
// installed string, verbatim, for the /api/chat call.
//
// This module is pure (no I/O, no Electron) so it is unit-tested directly.
// All code, comments, log messages and docs in this project are English only.

export interface VisionModelPreference {
  /** Model family name, e.g. 'qwen2.5vl'. */
  name: string;
  /** Required tag, e.g. '3b', or null for any tag of the family. */
  tag: string | null;
}

/** Preferred vision models, best first.
 *  - qwen2.5vl:3b first: the smallest usable Qwen vision model (~2 GB).
 *  - qwen3-vl next: the newer Qwen vision family (4b, then 2b, then 8b).
 *  - gemma4:e4b / gemma3:4b: Google's multimodal models, already on some
 *    machines (gemma4:e4b is multimodal: text, image and audio).
 *  - moondream, llava, llama3.2-vision, minicpm-v last: small or older
 *    families, any tag, only when nothing better is installed.
 *  qwen2.5vl:7b is deliberately NOT listed: ~5 GB does not fit next to
 *  the chat model qwen3:8b-q8_0 (~8 GB) on a 12 GB card. */
export const VISION_MODEL_PREFERENCE: ReadonlyArray<VisionModelPreference> = [
  { name: 'qwen2.5vl', tag: '3b' },
  { name: 'qwen3-vl', tag: '4b' },
  { name: 'qwen3-vl', tag: '2b' },
  { name: 'qwen3-vl', tag: '8b' },
  { name: 'gemma4', tag: 'e4b' },
  { name: 'gemma3', tag: '4b' },
  { name: 'moondream', tag: null },
  { name: 'llava', tag: null },
  { name: 'llama3.2-vision', tag: null },
  { name: 'minicpm-v', tag: null },
];

export interface ParsedVisionTag {
  /** Model family name, e.g. 'qwen2.5vl'. */
  name: string;
  /** Tag, e.g. '3b' ('latest' when the installed name carries no tag). */
  tag: string;
}

/** Split an installed Ollama tag into family + tag, ignoring any registry
 *  host / namespace prefix. 'registry.ollama.com/library/qwen2.5vl:3b'
 *  parses to { name: 'qwen2.5vl', tag: '3b' }, the same as the short
 *  'qwen2.5vl:3b'. Returns null for an empty string. Pure function,
 *  unit-tested. */
export function parseVisionTag(installed: string): ParsedVisionTag | null {
  const trimmed = installed.trim();
  if (!trimmed) return null;
  const last = trimmed.split('/').pop() ?? '';
  if (!last) return null;
  const idx = last.lastIndexOf(':');
  if (idx <= 0) return { name: last, tag: 'latest' };
  return { name: last.slice(0, idx), tag: last.slice(idx + 1) || 'latest' };
}

/** Pick the best already-installed vision model from an Ollama /api/tags
 *  name list, returning its EXACT installed tag (verbatim — that is the
 *  string the /api/chat call must use). When the same model is installed
 *  under both a short name and a registry-qualified name, the short name
 *  wins (shorter string). Returns null when no listed model is installed.
 *  Pure function, unit-tested. */
export function resolveVisionModel(installedTags: string[]): string | null {
  const parsed = installedTags
    .map((raw) => ({ raw, parsed: parseVisionTag(raw) }))
    .filter((entry): entry is { raw: string; parsed: ParsedVisionTag } => entry.parsed !== null);
  for (const pref of VISION_MODEL_PREFERENCE) {
    const matches = parsed.filter(
      (entry) => entry.parsed.name === pref.name && (pref.tag === null || entry.parsed.tag === pref.tag),
    );
    if (matches.length === 0) continue;
    // Prefer the plain short tag over a registry-qualified one.
    matches.sort((a, b) => a.raw.length - b.raw.length);
    return matches[0].raw;
  }
  return null;
}

/** Pick the best already-installed vision model, skipping any tag whose
 *  Ollama /api/show capabilities are known and do NOT include 'vision'.
 *  Why: Ollama silently drops the images array for a model with no
 *  vision capability — the model then answers as though nothing was
 *  attached ("I'm sorry, but you have not provided a photo"), even
 *  though the bytes were sent correctly. Observed 2026-11-29 on a
 *  second PC with gemma4:e4b: a Gemma 4 GGUF build without its
 *  projector file is vision-dead, and /api/show reports capabilities
 *  ['completion'] only. A tag whose capabilities are unknown (probe
 *  failed, or not probed) is still trusted — the preference order
 *  decides — so a machine that cannot be probed keeps the old
 *  behaviour. Returns the EXACT installed tag, verbatim. Pure
 *  function, unit-tested. */
export function pickVisionModel(
  installedTags: string[],
  capabilities: Map<string, string[] | null>,
): string | null {
  const parsed = installedTags
    .map((raw) => ({ raw, parsed: parseVisionTag(raw) }))
    .filter((entry): entry is { raw: string; parsed: ParsedVisionTag } => entry.parsed !== null);
  for (const pref of VISION_MODEL_PREFERENCE) {
    const matches = parsed.filter(
      (entry) => entry.parsed.name === pref.name && (pref.tag === null || entry.parsed.tag === pref.tag),
    );
    if (matches.length === 0) continue;
    // Prefer the plain short tag over a registry-qualified one; when
    // the short tag is vision-dead, fall through to the next match.
    matches.sort((a, b) => a.raw.length - b.raw.length);
    for (const match of matches) {
      const caps = capabilities.get(match.raw);
      if (caps && !caps.includes('vision')) continue;
      return match.raw;
    }
  }
  return null;
}
