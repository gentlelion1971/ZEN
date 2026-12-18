// Unit tests for the v0.2.23 math-delimiter normalization
// (src/renderer/src/components/math-delimiters.ts) and the user-message
// context split (message-context.ts).
//
// The vision model emits LaTeX with \[...\] / \(...\) delimiters, but
// remark-math only understands $...$ / $$...$$. Without normalization
// those delimiters showed raw in the chat (user screenshot, 2026-11-29).
// The user message's vision context block is rendered through
// MessageContent, while the user's own words stay plain text.
// Run: npm run build && npm run test:unit
// All code, comments, log messages and docs in this project are English only.

import test from 'node:test';
import assert from 'node:assert/strict';
import { isBareMath, normalizeMathDelimiters, wrapBareMath } from '../../src/renderer/src/components/math-delimiters.ts';
import {
  buildPhotoContext,
  splitMessageContext,
  userBubbleParts,
} from '../../src/renderer/src/components/message-context.ts';

test('normalizeMathDelimiters: the exact vision output from the user screenshot', () => {
  const vision =
    'The equation is \\[ x^4 - 18x^3 + kx^2 + 200x - 1984 = 0 \\] and the answer is \\[ k = 86 \\].';
  const out = normalizeMathDelimiters(vision);
  assert.doesNotMatch(out, /\\\[/);
  assert.doesNotMatch(out, /\\\]/);
  assert.ok(out.includes('$$x^4 - 18x^3 + kx^2 + 200x - 1984 = 0$$'), out);
  assert.ok(out.includes('$$k = 86$$'), out);
});

test('normalizeMathDelimiters: inline \\(...\\) becomes $...$', () => {
  const out = normalizeMathDelimiters('The root is \\( k = 86 \\) in the equation.');
  assert.equal(out, 'The root is $k = 86$ in the equation.');
});

test('normalizeMathDelimiters: a multi-line display block collapses to one line', () => {
  // Single-line $$...$$ is required: a multi-line $$ block mis-parses
  // when the opening $$ sits mid-sentence or the closing $$ is followed
  // by trailing text (the second USAMO equation stayed raw as "$$ k = 86").
  const out = normalizeMathDelimiters('We have \\[\n\\frac{1}{2} + i\\frac{\\sqrt{3}}{2}\n\\] here.');
  assert.ok(out.includes('$$\\frac{1}{2} + i\\frac{\\sqrt{3}}{2}$$'), out);
  assert.doesNotMatch(out, /\n\$\$/);
});

test('normalizeMathDelimiters: an unmatched \\[ stays literal', () => {
  const out = normalizeMathDelimiters('Type \\[ to open a bracket.');
  assert.equal(out, 'Type \\[ to open a bracket.');
});

test('normalizeMathDelimiters: fenced code blocks stay byte-identical', () => {
  const input =
    'Here is the code:\n\n```js\nconst re = /\\[x\\]/;\n// \\[ not math \\]\n```\n\nAnd the math \\[ k = 86 \\] still converts.';
  const out = normalizeMathDelimiters(input);
  assert.ok(out.includes('const re = /\\[x\\]/;'), out);
  assert.ok(out.includes('// \\[ not math \\]'), out);
  assert.ok(out.includes('$$k = 86$$'), out);
});

test('normalizeMathDelimiters: $...$ and $$...$$ pass through untouched', () => {
  const input = 'Inline $x^3 = 1$ and display:\n$$\n\\frac{1}{2}\n$$';
  assert.equal(normalizeMathDelimiters(input), input);
});

test('splitMessageContext: a photo message splits into words + vision block', () => {
  const content =
    'What do you see in this photo?\n\n[Photo taken with the camera. Vision model (qwen2.5vl:3b) saw:\nThe equation is \\[ x^4 - 18x^3 + kx^2 + 200x - 1984 = 0 \\]]';
  const { text, context } = splitMessageContext(content);
  assert.equal(text, 'What do you see in this photo?');
  assert.ok(context.startsWith('[Photo taken with the camera.'), context);
  assert.ok(context.includes('\\[ x^4'), context);
});

test('splitMessageContext: an uploaded-file message splits the same way', () => {
  const content = 'Summarize this.\n\n[Uploaded file "notes.txt" (1.2 KB):\nHello world.]';
  const { text, context } = splitMessageContext(content);
  assert.equal(text, 'Summarize this.');
  assert.ok(context.startsWith('[Uploaded file "notes.txt"'), context);
});

test('splitMessageContext: a plain message has no context block', () => {
  const { text, context } = splitMessageContext('What time is it?');
  assert.equal(text, 'What time is it?');
  assert.equal(context, '');
});

// ---- v0.2.41: bare-math wrapping (Scope C) ---------------------------
// The vision model emits bare "x^81" with no delimiters at all, so
// KaTeX never typesets it. wrapBareMath wraps detected bare math in
// $...$ deterministically; ordinary prose stays untouched.

test('wrapBareMath: the exact MATHCOUNTS problem from the user photo (v0.2.41)', () => {
  const out = normalizeMathDelimiters(
    'Find the remainder when x^81 + x^49 + x^25 + x^9 + x is divided by x^3 \u2212 x.',
  );
  assert.equal(
    out,
    'Find the remainder when $x^81 + x^49 + x^25 + x^9 + x$ is divided by $x^3 \u2212 x$.',
  );
});

test('wrapBareMath: polynomials, equations and function notation wrap', () => {
  assert.equal(normalizeMathDelimiters('Solve ax^2 + bx + c = 0.'), 'Solve $ax^2 + bx + c = 0$.');
  assert.equal(normalizeMathDelimiters('The function f(x) = x^2 grows fast.'), 'The function $f(x) = x^2$ grows fast.');
  assert.equal(normalizeMathDelimiters('P(1) = 5 and P(-1) = -5, so r(x) = 5x.'), '$P(1) = 5$ and $P(-1) = -5$, so $r(x) = 5x$.');
  assert.equal(normalizeMathDelimiters('Compute 2x - 3 for x = 4.'), 'Compute $2x - 3$ for $x = 4$.');
  assert.equal(normalizeMathDelimiters('The value is \\frac{1}{2} of the total.'), 'The value is $\\frac{1}{2}$ of the total.');
  assert.equal(normalizeMathDelimiters('Expand (x + 1)(x - 1).'), 'Expand $(x + 1)(x - 1)$.');
});

test('wrapBareMath: ordinary prose is untouched', () => {
  const prose = [
    'What time is it?',
    'Version 2.0 was released on 2026-11-29.',
    'I scored 10/10 on the test.',
    'Try the a/b test on the landing page.',
    'well-known 2-step process, e-mail me at x.',
    'The answer is 5x.',
    'See page 5 (see the note) for details.',
    'C:\\new\\file.txt is not math.',
  ];
  for (const line of prose) assert.equal(normalizeMathDelimiters(line), line, line);
});

test('wrapBareMath: a lone "x", a lone number and "x-y" stay literal', () => {
  assert.equal(normalizeMathDelimiters('Solve for x.'), 'Solve for x.');
  assert.equal(normalizeMathDelimiters('The value is 42.'), 'The value is 42.');
  assert.equal(normalizeMathDelimiters('The x-y plane is flat.'), 'The x-y plane is flat.');
});

test('wrapBareMath: inline code spans and already-delimited math stay untouched', () => {
  assert.equal(normalizeMathDelimiters('Use `x^2` in code, not x^3.'), 'Use `x^2` in code, not $x^3$.');
  assert.equal(
    normalizeMathDelimiters('Inline $x^3 = 1$ and bare y^2 here.'),
    'Inline $x^3 = 1$ and bare $y^2$ here.',
  );
  assert.equal(
    normalizeMathDelimiters('The ticket costs $50 and the book costs $60.'),
    'The ticket costs $50 and the book costs $60.',
  );
});

test('isBareMath: the validator accepts math and rejects prose', () => {
  assert.equal(isBareMath('x^81'), true);
  assert.equal(isBareMath('x^3 \u2212 x'), true);
  assert.equal(isBareMath('x + 3'), true);
  assert.equal(isBareMath('x = 1'), true);
  assert.equal(isBareMath('2x - 3'), true);
  assert.equal(isBareMath('x'), false);
  assert.equal(isBareMath('2.0'), false);
  assert.equal(isBareMath('10/10'), false);
  assert.equal(isBareMath('a/b'), false);
  assert.equal(isBareMath('well-known'), false);
  assert.equal(isBareMath('x-y'), false);
});

// ---- v0.2.41: the photo context block is hidden from the user bubble,
// but present in the stored message (model context + trace) ----------

const MATHCOUNTS_CONTEXT =
  'What do you see in this photo?\n\n[Photo taken with the camera. Vision model (qwen2.5vl:3b) saw:\nFind the remainder when x^81 + x^49 + x^25 + x^9 + x is divided by x^3 \u2212 x.\n]';

test('userBubbleParts: a camera-photo bubble shows only the photo (v0.2.41)', () => {
  const bubble = userBubbleParts(MATHCOUNTS_CONTEXT, true);
  assert.equal(bubble.text, '');
  assert.equal(bubble.context, '');
});

test('userBubbleParts: the stored message still carries the context (model context + trace)', () => {
  // The hiding is display-only: splitMessageContext still exposes the
  // block, so the model context (history) and the trace keep it.
  const { text, context } = splitMessageContext(MATHCOUNTS_CONTEXT);
  assert.equal(text, 'What do you see in this photo?');
  assert.ok(context.startsWith('[Photo taken with the camera.'), context);
  assert.ok(context.includes('x^81'), context);
});

test('userBubbleParts: without the photo attachment the auto question stays visible', () => {
  // The photo save failed — an empty bubble would hide the question
  // entirely, so the auto question stays as the fallback text.
  const bubble = userBubbleParts(MATHCOUNTS_CONTEXT, false);
  assert.equal(bubble.text, 'What do you see in this photo?');
  assert.equal(bubble.context, '');
});

test('userBubbleParts: an uploaded-file context block still renders in the bubble', () => {
  const content = 'Summarize this.\n\n[Uploaded file "notes.txt" (1.2 KB):\nHello world.]';
  const bubble = userBubbleParts(content, false);
  assert.equal(bubble.text, 'Summarize this.');
  assert.ok(bubble.context.startsWith('[Uploaded file "notes.txt"'), bubble.context);
});

// ---- v0.2.41: no raw OCR dump in the model context when vision succeeded

test('buildPhotoContext: vision success carries ONLY the description, no OCR dump', () => {
  const context = buildPhotoContext({
    model: 'qwen2.5vl:3b',
    description: 'Find the remainder when x^81 + x^49 + x^25 + x^9 + x is divided by x^3 \u2212 x.',
    ocrText: 'Ss ey is fi 1 AN aN dA AN 4 a 0',
    visionRefused: false,
  });
  assert.ok(context.includes('x^81'), context);
  assert.ok(!context.includes('OCR'), context);
  assert.ok(!context.includes('Ss ey is fi'), context);
});

test('buildPhotoContext: vision refusal carries the OCR text as the fallback', () => {
  const context = buildPhotoContext({
    model: 'gemma4:e4b',
    description: '',
    ocrText: '\u6e38\u6cf3\u8bad\u7ec3 \u661f\u671f\u4e00 6:00',
    visionRefused: true,
  });
  assert.ok(context.includes('could not read this photo'), context);
  assert.ok(context.includes('\u6e38\u6cf3\u8bad\u7ec3 \u661f\u671f\u4e00 6:00'), context);
});

test('recover JSON-damaged LaTeX from saved cube root answers outside code',()=>{
  const damaged='$-\frac{1}{2}+i\frac{\frac{\text{sqrt}(3)}}{2}$';
  assert.equal(normalizeMathDelimiters(damaged,false),String.raw`$-\frac{1}{2}+i\frac{\sqrt{3}}{2}$`);
  assert.equal(normalizeMathDelimiters('`'+damaged+'`',false),'`'+damaged+'`');
});
