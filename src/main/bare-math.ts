// Bare-math wrapping for the supervisor (v0.2.41, Scope D).
//
// The main-side twin of wrapBareMath / isBareMath in
// src/renderer/src/components/math-delimiters.ts: the supervisor must
// wrap bare math (x^81, x = 1) in $...$ BEFORE the answer is saved
// and shown, so the saved text already typesets — the renderer wraps
// again at display, which is a no-op on already-delimited regions.
// The two files must stay in sync: same expressions, same guards
// (a lone "x", a date, a score, "a/b test" stay prose). The regexes
// are ported verbatim from the renderer twin rather than shared,
// because the main build (tsconfig.main.json, rootDir src/main)
// cannot import renderer sources.
// All code, comments, log messages and docs in this project are English only.

const FENCE_RE = /^```|^~~~/;

// A bare exponent: ^81, ^{n+1}, ^(n+1), ^-1.
const EXP = String.raw`\^(?:\{[^{}]*\}|\([^)]*\)|-?[A-Za-z0-9]+)`;
// A run of letters with an optional exponent at the end.
const VAR_RUN = String.raw`[A-Za-z]+(?:${EXP})?`;
const VAR_EXP = String.raw`[A-Za-z]+${EXP}`;
const COEFF_VAR = String.raw`\d+(?:\.\d+)?[A-Za-z]+(?:${EXP})?`;
const COEFF_VAR_EXP = String.raw`\d+(?:\.\d+)?[A-Za-z]+${EXP}`;
const NUM = String.raw`\d+(?:\.\d+)?`;
// Function notation: f(x), P(1), r(x).
const FUNC = String.raw`[A-Za-z]+\([^()]*\)`;
// A bare LaTeX command the vision model emits without delimiters
// (\frac{1}{2}, \sqrt{3}, \pi). Whitelisted names only: a backslash
// followed by an arbitrary word would also match a Windows path such
// as C:\new\file.txt.
const LATEX_CMD =
  String.raw`\\(?:frac|dfrac|tfrac|sqrt|pi|theta|alpha|beta|gamma|delta|lambda|mu|sigma|phi|omega|sum|prod|int|lim|sin|cos|tan|log|ln|exp|infty|le|ge|ne|pm|times|cdot|div)(?:\{[^{}]*\})*`;
const PAREN = String.raw`\([^()]*\)`;
const TERM = `(?:${COEFF_VAR}|${FUNC}|${VAR_RUN}|${NUM}|${PAREN}|${LATEX_CMD})`;
const OP = String.raw`[+\-−*/×÷=]`;
// A term glued straight onto the previous one with no operator, e.g.
// the "y^3" in "x^2y^3" or the "(x - 1)" in "(x + 1)(x - 1)".
const ADJACENT = `(?:${VAR_EXP}|${COEFF_VAR_EXP}|${PAREN})`;
/** One bare-math expression: terms joined by operators, with optional
 *  glued exponent terms. Validated by isBareMath before wrapping. */
const BARE_MATH_RE = new RegExp(`-?${TERM}(?:[ \t]*(?:${OP})[ \t]*-?${TERM}|${ADJACENT})*`, 'g');

/** True when a candidate match is unmistakably math, not prose — the
 *  same validation as the renderer twin. */
export function isBareMath(match: string): boolean {
  const text = match.trim();
  if (!text) return false;
  if (text.includes('^') || text.includes('\\')) return true;
  if (!/[A-Za-z]/.test(text)) return false;
  if (/\b[A-Za-z]{3,}\b/.test(text.replace(/\b(?:sin|cos|tan|log|sqrt|exp)\b/g,''))) return false;
  if (text.includes('=')) return true;
  if (/[+*×]/.test(text)) return true;
  // A spaced minus is subtraction ("2x - 3"); an unspaced hyphen is a
  // word ("well-known"). The Unicode minus counts the same way.
  if (/\s[-−]\s/.test(text)) return true;
  return false;
}

/** Wrap detected bare math in $...$, leaving inline code spans and
 *  already-delimited $...$ / $$...$$ regions untouched. Never throws;
 *  an empty or math-free string passes through unchanged. Fenced code
 *  blocks are NOT handled here — use wrapBareMathOutsideFences for
 *  a whole answer, or call this only on unfenced text (the live gate
 *  does the latter). */
export function wrapBareMath(text: string): string {
  if (!text) return text;
  // Split out the regions that must stay literal: inline code spans,
  // display math, then inline math. An unpaired "$" (a price) matches
  // no region and stays plain text.
  const parts = text.split(/(`[^`\n]*`|\$\$[\s\S]*?\$\$|\$[^$\n]*?\$)/g);
  return parts
    .map((part) => {
      if (part.startsWith('`') || part.startsWith('$')) return part;
      return part.replace(BARE_MATH_RE, (match, offset: number, whole: string) => {
        // A match glued onto a larger word is prose, not math: "2-s"
        // inside "2-step", or "x^2" inside "ax^2".
        const before = offset > 0 ? whole[offset - 1] : '';
        const after = offset + match.length < whole.length ? whole[offset + match.length] : '';
        if (/[A-Za-z0-9_\\]/.test(before) || /[A-Za-z0-9_]/.test(after)) return match;
        if (!isBareMath(match)) return match;
        return `$${match.trim()}$`;
      });
    })
    .join('');
}

/** True when the text carries bare math the renderer would wrap —
 *  i.e. wrapping would change it. Fenced code blocks are excluded:
 *  a code sample that mentions x^2 must stay literal. Pure,
 *  unit-tested. */
export function hasBareMath(text: string): boolean {
  const input = String(text ?? '');
  if (!input) return false;
  return wrapBareMathOutsideFences(input) !== input;
}

/** Split text into fenced / unfenced segments, the same split the
 *  renderer twin (normalizeMathDelimiters) uses: a fence opens and
 *  closes on a line starting with ``` or ~~~, and the fence lines
 *  belong to the fenced segment. An unclosed fence runs to the end. */
export function splitFenceSegments(text: string): Array<{ fenced: boolean; text: string; closed: boolean }> {
  const lines = String(text ?? '').split('\n');
  const segments: Array<{ fenced: boolean; text: string; closed: boolean }> = [];
  let current: string[] = [];
  let inFence = false;
  for (const line of lines) {
    if (FENCE_RE.test(line.trim())) {
      if (inFence) {
        // Closing fence line belongs to the fenced segment.
        current.push(line);
        segments.push({ fenced: true, text: current.join('\n'), closed: true });
        current = [];
        inFence = false;
      } else {
        if (current.length > 0) {
          segments.push({ fenced: false, text: current.join('\n'), closed: true });
          current = [];
        }
        current.push(line);
        inFence = true;
      }
      continue;
    }
    current.push(line);
  }
  if (current.length > 0) segments.push({ fenced: inFence, text: current.join('\n'), closed: !inFence });
  return segments;
}

/** Wrap bare math in $...$ everywhere EXCEPT inside fenced code
 *  blocks, which stay byte-identical. This is the form the
 *  supervisor applies to a whole answer. */
export function wrapBareMathOutsideFences(text: string): string {
  if (!text) return text;
  return splitFenceSegments(text)
    .map((seg) => (seg.fenced ? seg.text : wrapBareMath(seg.text)))
    .join('\n');
}
