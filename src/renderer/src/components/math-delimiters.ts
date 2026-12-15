// Math-delimiter normalization for assistant messages (v0.2.23).
//
// The vision model emits LaTeX with \[...\] (display) and \(...\) (inline)
// delimiters, but remark-math only understands $...$ / $$...$$. Without
// this step those delimiters showed raw in the chat (user screenshot,
// 2026-11-29: "\[ x^4 - 18x^3 + kx^2 + 200x - 1984 = 0 \]"). This module
// converts them to the $-forms before rendering, so both delimiter styles
// typeset the same way.
//
// Bare math (v0.2.41): the small vision model also emits math with NO
// delimiters at all ("Find the remainder when x^81 + x^49 + x^25 + x^9
// + x is divided by x^3 − x") — a vision-prompt change cannot fix that
// reliably, so detected bare math is wrapped in $...$ deterministically
// here. Only expressions that are unmistakably math are wrapped (a
// variable with an exponent, an equation, a multi-term polynomial);
// ordinary prose — a lone "x", version numbers, dates, "a/b test" — is
// left alone (see wrapBareMath).
//
// Fenced code blocks (``` / ~~~) are left untouched: a code sample that
// mentions \[ must stay literal. Inline code spans are not special-cased —
// a backslash-bracket inside backticks is vanishingly rare in model output,
// and KaTeX with throwOnError: false degrades to readable text if a
// conversion ever misfires.
// All code, comments, log messages and docs in this project are English only.

const FENCE_RE = /^```|^~~~/;

// ---- Bare-math wrapping (v0.2.41) --------------------------------------
// A bare exponent: ^81, ^{n+1}, ^(n+1), ^-1. The unbraced form eats one
// run of letters/digits (x^2y renders as x squared times y in KaTeX,
// which is the same reading the vision model intended).
const EXP = String.raw`\^(?:\{[^{}]*\}|\([^)]*\)|-?[A-Za-z0-9]+)`;
// A run of letters with an optional exponent at the end: "x^81", "ax^2"
// (implicit multiplication), "xy". One term, so "bx" never splits into
// "b" + "x" and a following word can never steal half of it.
const VAR_RUN = String.raw`[A-Za-z]+(?:${EXP})?`;
const VAR_EXP = String.raw`[A-Za-z]+${EXP}`;
const COEFF_VAR = String.raw`\d+(?:\.\d+)?[A-Za-z]+(?:${EXP})?`;
const COEFF_VAR_EXP = String.raw`\d+(?:\.\d+)?[A-Za-z]+${EXP}`;
const NUM = String.raw`\d+(?:\.\d+)?`;
// Function notation: f(x), P(1), r(x). A bare parenthesised group is a
// separate term below; the letter glued to "(" makes it one term.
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
// Only exponent-carrying terms and parenthesised groups glue this
// way, so a plain word ("ex") never becomes math.
const ADJACENT = `(?:${VAR_EXP}|${COEFF_VAR_EXP}|${PAREN})`;
/** One bare-math expression: terms joined by operators (a term after
 *  an operator may carry a unary minus: "P(-1) = -5"), with optional
 *  glued exponent terms. The match is validated by isBareMath before
 *  it is wrapped. */
const BARE_MATH_RE = new RegExp(`-?${TERM}(?:[ \t]*(?:${OP})[ \t]*-?${TERM}|${ADJACENT})*`, 'g');

/** True when a candidate match is unmistakably math, not prose:
 *  - it carries an exponent (x^81, 2x^2) or a LaTeX command, or
 *  - it is an equation with a variable (x = 1, x/y = 2, P(1) = 5), or
 *  - it joins terms with + * × and a variable (x + 3, x + y), or
 *  - it joins terms with a SPACED minus (2x - 3, x - y). A bare hyphen
 *    never qualifies on its own: "well-known", "2-step", "e-mail" and
 *    "a-b test" stay prose. A lone variable ("x"), a lone number
 *    ("2.0"), a date ("2026-11-29"), a score ("10/10") and a division
 *    used as prose ("a/b test") all fail: "/" and "÷" alone never
 *    qualify. */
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
 *  an empty or math-free string passes through unchanged. */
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
        // inside "2-step", or "x^2" inside "ax^2" (the "a" is matched
        // separately as part of the same expression instead).
        const before = offset > 0 ? whole[offset - 1] : '';
        const after = offset + match.length < whole.length ? whole[offset + match.length] : '';
        if (/[A-Za-z0-9_\\]/.test(before) || /[A-Za-z0-9_]/.test(after)) return match;
        if (!isBareMath(match)) return match;
        return `$${match.trim()}$`;
      });
    })
    .join('');
}

/**
 * Convert \[...\] to $$...$$ and \(...\) to $...$.
 *
 * The \[...\] form is always emitted on ONE line (internal newlines are
 * collapsed to spaces): remark-math mis-parses a multi-line $$ block
 * when the opening $$ sits mid-sentence or the closing $$ is followed by
 * trailing text at the end of the message — the second equation of the
 * USAMO vision output ("\[ k = 86 \]" after "and the answer is") stayed
 * raw as "$$ k = 86" with an empty display block, while the single-line
 * $$...$$ form typesets in every position. LaTeX line breaks (\\)
 * inside the content are preserved, so multi-line equations still break
 * lines in KaTeX; only the raw newlines are collapsed. A single-line
 * $$...$$ renders inline (see v0.2.18), which is acceptable for these
 * short equations.
 */
export function normalizeMathDelimiters(content: string, inferBare = true): string {
  // Split into fenced / unfenced segments so a multi-line \[...\] block
  // is converted as one unit while code fences stay byte-identical.
  const lines = content.split('\n');
  const segments: { fenced: boolean; text: string }[] = [];
  let current: string[] = [];
  let inFence = false;
  for (const line of lines) {
    if (FENCE_RE.test(line.trim())) {
      if (inFence) {
        // Closing fence line belongs to the fenced segment.
        current.push(line);
        segments.push({ fenced: true, text: current.join('\n') });
        current = [];
        inFence = false;
      } else {
        if (current.length > 0) {
          segments.push({ fenced: false, text: current.join('\n') });
          current = [];
        }
        current.push(line);
        inFence = true;
      }
      continue;
    }
    current.push(line);
  }
  if (current.length > 0) segments.push({ fenced: inFence, text: current.join('\n') });

  return segments
    .map((seg) => {
      if (seg.fenced) return seg.text;
      // Older JSON answers decoded single-backslash LaTeX as control
      // characters. Repair recognizable commands without changing code.
      const restored=seg.text.split(/(`[^`\n]*`)/g).map((part,i)=>i%2?part:part
        .replace(/\frac(?=\{)/g,'\\frac')
        .replace(/\text(?=\{)/g,'\\text')
        .replace(/\\text\{sqrt\}\((\d+)\)/g,'\\sqrt{$1}')
        .replace(/\\frac\{(\\sqrt\{\d+\})\}(?=\})/g,'$1')
      ).join('');
      let converted = restored.replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => {
        const oneLine = inner.replace(/\s*\n\s*/g, ' ').trim();
        return `$$${oneLine}$$`;
      });
      converted = converted.replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => `$${inner.trim()}$`);
      // Bare math last (v0.2.41): the vision model emits "x^81" with no
      // delimiters at all, so KaTeX never sees it. Already-delimited
      // regions are skipped inside wrapBareMath, so a second pass here
      // cannot double-wrap them.
      return inferBare ? wrapBareMath(converted) : converted;
    })
    .join('\n');
}
