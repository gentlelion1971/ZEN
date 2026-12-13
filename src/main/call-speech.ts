// Speech text for Call mode (v0.2.20): turn an assistant answer into
// something natural to hear read aloud. The chat keeps the full
// formatted answer (Markdown, math, tables); only the SPOKEN version is
// cleaned here — a formula or a table read literally is useless, and
// Piper reads whatever text it is given, so markup, URLs and code must
// go before the text reaches the voice engine.
//
// The cleaning is deliberately lossy and approximate: a spoken "x over
// y" is not the same as seeing the fraction, which is why long answers
// are also truncated (see prepareSpeechText) and the panel says the full
// answer is on screen.
// All code, comments, log messages and docs in this project are English only.

/** Longest spoken answer, in characters. Longer answers are cut at a
 *  sentence boundary (see truncateSpeechText). */
export const CALL_SPEECH_MAX_CHARS = 500;

/** Common LaTeX commands and how they sound when read aloud. Only the
 *  everyday ones — anything else falls back to dropping the backslash
 *  and reading the command name. */
const LATEX_WORDS: Record<string, string> = {
  pi: 'pi',
  omega: 'omega',
  alpha: 'alpha',
  beta: 'beta',
  gamma: 'gamma',
  delta: 'delta',
  theta: 'theta',
  lambda: 'lambda',
  mu: 'mu',
  sigma: 'sigma',
  phi: 'phi',
  infty: 'infinity',
  times: 'times',
  cdot: 'times',
  pm: 'plus or minus',
  mp: 'minus or plus',
  leq: 'less than or equal to',
  geq: 'greater than or equal to',
  le: 'less than or equal to',
  ge: 'greater than or equal to',
  ne: 'not equal to',
  neq: 'not equal to',
  approx: 'approximately',
  equiv: 'is equivalent to',
  sum: 'sum',
  prod: 'product',
  int: 'integral',
  sqrt: 'square root of',
  sin: 'sine',
  cos: 'cosine',
  tan: 'tangent',
  log: 'log',
  ln: 'natural log',
  lim: 'limit',
};

/** Read a {...} group starting at index i (which must point at '{'),
 *  honouring nesting. Returns the inner text and the index just past
 *  the closing brace, or null when the group is unbalanced. */
function readBraced(text: string, i: number): { content: string; next: number } | null {
  if (text[i] !== '{') return null;
  let depth = 0;
  for (let j = i; j < text.length; j++) {
    if (text[j] === '{') depth++;
    else if (text[j] === '}') {
      depth--;
      if (depth === 0) return { content: text.slice(i + 1, j), next: j + 1 };
    }
  }
  return null;
}

/** Replace every `\name{...}{...}` (arity braced groups) with the result
 *  of fn(groups). Groups are spoken by recursion, so nested commands
 *  (\frac inside \frac, \sqrt inside \frac) work too. */
function replaceBracedCommand(
  text: string,
  name: string,
  arity: number,
  fn: (groups: string[]) => string,
): string {
  let out = text;
  const marker = `\\${name}`;
  for (let guard = 0; guard < 10; guard++) {
    const idx = out.indexOf(marker);
    if (idx < 0) break;
    let j = idx + marker.length;
    const groups: string[] = [];
    let ok = true;
    for (let a = 0; a < arity; a++) {
      while (out[j] === ' ') j++;
      const group = readBraced(out, j);
      if (!group) {
        ok = false;
        break;
      }
      groups.push(group.content);
      j = group.next;
    }
    if (!ok) break;
    // Keep a word boundary when the command follows a letter or digit
    // ("i\sqrt{3}" must not become "isquare root of 3").
    const sep = idx > 0 && !/\s/.test(out[idx - 1]) ? ' ' : '';
    out = out.slice(0, idx) + sep + fn(groups) + out.slice(j);
  }
  return out;
}

/** Turn one LaTeX math fragment into speakable words. Handles the
 *  structural commands (\frac, \sqrt, superscripts, subscripts) and
 *  the common symbols in LATEX_WORDS; anything unrecognised degrades to
 *  the command name without its backslash, never to raw markup. */
export function speakMath(math: string): string {
  let out = math;
  // \frac{a}{b} -> "a over b" (fractions can nest; recursion speaks them).
  out = replaceBracedCommand(out, 'frac', 2, (g) => `${speakMath(g[0])} over ${speakMath(g[1])}`);
  // \sqrt[n]{x} -> "nth root of x"; \sqrt{x} -> "square root of x".
  for (let guard = 0; guard < 10; guard++) {
    const idx = out.indexOf('\\sqrt');
    if (idx < 0) break;
    let j = idx + 5;
    while (out[j] === ' ') j++;
    let root = 'square root of';
    if (out[j] === '[') {
      const close = out.indexOf(']', j);
      if (close < 0) break;
      const n = out.slice(j + 1, close).trim();
      root = n === '2' ? 'square root of' : n === '3' ? 'cube root of' : `${n}th root of`;
      j = close + 1;
    }
    while (out[j] === ' ') j++;
    const group = readBraced(out, j);
    if (!group) break;
    const sep = idx > 0 && !/\s/.test(out[idx - 1]) ? ' ' : '';
    out = out.slice(0, idx) + `${sep}${root} ${speakMath(group.content)}` + out.slice(group.next);
  }
  // \frac and \sqrt are gone by now, so a braced superscript/subscript
  // can no longer hide a nested command.
  out = out.replace(/\^\s*\{([^{}]*)\}/g, ' to the power $1');
  out = out.replace(/\^\s*([A-Za-z0-9])/g, ' to the power $1');
  out = out.replace(/_\s*\{([^{}]*)\}/g, ' sub $1');
  out = out.replace(/_\s*([A-Za-z0-9])/g, ' sub $1');
  out = out.replace(/\\([A-Za-z]+)/g, (_m, name: string) => ` ${LATEX_WORDS[name] ?? name} `);
  out = out.replace(/[{}\\$]/g, ' ');
  out = out.replace(/\*/g, ' times ');
  out = out.replace(/\+/g, ' plus ');
  out = out.replace(/=/g, ' equals ');
  out = out.replace(/>/g, ' greater than ');
  out = out.replace(/</g, ' less than ');
  return out.replace(/\s{2,}/g, ' ').trim();
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, code: string) => String.fromCharCode(Number(code)));
}

/** Strip Markdown, LaTeX, URLs, HTML and code from an assistant answer
 *  so it sounds natural when read aloud. Returns '' when nothing
 *  speakable is left (e.g. a code-only answer). */
export function cleanSpeechText(text: string): string {
  let out = text;
  // Fenced code blocks: the code is on screen, say so once per block.
  out = out.replace(/```[\s\S]*?```/g, ' Code shown on screen. ');
  // Inline code keeps its words, loses its backticks.
  out = out.replace(/`([^`]*)`/g, '$1');
  // Images keep their alt text, links keep their text.
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  out = out.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1');
  // LaTeX: display math first (it contains inline delimiters too).
  out = out.replace(/\$\$([\s\S]*?)\$\$/g, (_m, math: string) => ` ${speakMath(math)} `);
  out = out.replace(/\$([^$\n]+)\$/g, (_m, math: string) => ` ${speakMath(math)} `);
  out = out.replace(/\\\[([\s\S]*?)\\\]/g, (_m, math: string) => ` ${speakMath(math)} `);
  out = out.replace(/\\\(([^)]*?)\\\)/g, (_m, math: string) => ` ${speakMath(math)} `);
  // Bare URLs go; the link text (if any) already survived above.
  out = out.replace(/https?:\/\/[^\s)]+/g, ' ');
  out = out.replace(/www\.[^\s)]+/g, ' ');
  // Markdown tables: separator rows go, data rows become comma lists.
  // A separator row is only pipes, colons, spaces and dashes (and must
  // contain a dash, so a data row like "| 2026-11-29 |" survives).
  const isTableSeparator = (line: string): boolean =>
    /^\s*\|?[\s:|-]+\|?\s*$/.test(line) && line.includes('-');
  out = out
    .split('\n')
    .filter((line) => !isTableSeparator(line))
    .map((line) => {
      const trimmed = line.trim();
      if (/^\|.*\|$/.test(trimmed)) {
        return trimmed
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((cell) => cell.trim())
          .filter(Boolean)
          .join(', ');
      }
      return line;
    })
    .join('\n');
  // Remaining Markdown: headings, quotes, list markers, emphasis,
  // horizontal rules, stray asterisks/underscores used as emphasis.
  out = out.replace(/^#{1,6}\s+/gm, '');
  out = out.replace(/^>\s?/gm, '');
  out = out.replace(/^(\s*)([-*+]|\d+[.)])\s+/gm, '$1');
  out = out.replace(/^(-{3,}|_{3,}|\*{3,})\s*$/gm, '');
  out = out.replace(/\*\*([^*]+)\*\*/g, '$1');
  out = out.replace(/__([^_]+)__/g, '$1');
  out = out.replace(/(^|[^A-Za-z0-9])\*([^*\n]+)\*/g, '$1$2');
  out = out.replace(/(^|[^A-Za-z0-9])_([^_\n]+)_/g, '$1$2');
  // HTML tags and entities.
  out = out.replace(/<[^>]*>/g, ' ');
  out = decodeHtmlEntities(out);
  // Collapse whitespace; a paragraph break becomes a sentence pause.
  // Re-attach punctuation that a replaced fragment left spaced out
  // ("are 1 , omega" -> "are 1, omega").
  out = out.replace(/\s*\n\s*/g, ' ');
  out = out.replace(/\s{2,}/g, ' ');
  out = out.replace(/\s+([,.!?;:])/g, '$1');
  return out.trim();
}

/** Cut a cleaned speech text to at most maxChars, preferably at a
 *  sentence boundary. Returns the text and whether it was cut. */
export function truncateSpeechText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  // Last sentence end at or before the limit.
  const head = text.slice(0, maxChars);
  const ends = [...head.matchAll(/[.!?。！？](?=\s|$)/g)].map((m) => (m.index ?? 0) + 1);
  let cut = ends.length > 0 ? ends[ends.length - 1] : -1;
  // A sentence cut that keeps less than 40% of the limit is a fragment,
  // not a summary — fall through to a word-boundary hard cut instead.
  if (cut < maxChars * 0.4) {
    const lastSpace = head.lastIndexOf(' ');
    cut = lastSpace > maxChars * 0.4 ? lastSpace : maxChars;
  }
  return { text: text.slice(0, cut).trim(), truncated: true };
}

/** Clean an assistant answer for speech and cap its length. `empty`
 *  means nothing speakable is left (the caller says so and moves on
 *  instead of asking the voice engine to read silence). */
export function prepareSpeechText(
  text: string,
  maxChars = CALL_SPEECH_MAX_CHARS,
): { text: string; truncated: boolean; empty: boolean } {
  const cleaned = cleanSpeechText(text);
  if (!cleaned) return { text: '', truncated: false, empty: true };
  const cut = truncateSpeechText(cleaned, maxChars);
  return { text: cut.text, truncated: cut.truncated, empty: false };
}
