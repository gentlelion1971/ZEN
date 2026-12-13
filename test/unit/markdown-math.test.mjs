// Unit tests for the assistant-message Markdown + KaTeX math rendering
// (MessageContent.tsx). The component itself is TSX and lives in the
// renderer bundle, so these tests render the exact same plugin pipeline
// (react-markdown + remark-math + remark-gfm + rehype-katex with
// throwOnError: false) through react-dom/server and assert on the HTML:
// math must typeset, stray dollars must not crash, raw HTML must never
// render. Keep the plugin list here in sync with MessageContent.tsx.
// All code, comments, log messages and docs in this project are English only.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import remarkGfm from 'remark-gfm';
import rehypeKatex from 'rehype-katex';

/** Same plugin configuration as MessageContent.tsx. */
function renderMessage(md) {
  return renderToStaticMarkup(
    React.createElement(
      ReactMarkdown,
      {
        remarkPlugins: [remarkMath, remarkGfm],
        rehypePlugins: [[rehypeKatex, { throwOnError: false }]],
      },
      md,
    ),
  );
}

describe('assistant message Markdown + math rendering', () => {
  it('typesets inline math: $x^3 = 1$ becomes KaTeX, no error', () => {
    const html = renderMessage('The equation $x^3 = 1$ has three roots.');
    assert.ok(html.includes('class="katex"'), html);
    assert.ok(!html.includes('katex-error'), html);
    assert.ok(!html.includes('$x^3'), html);
  });

  it('typesets display math: $$ on its own lines becomes a display block', () => {
    // remark-math only treats $$...$$ as display math when the fences sit
    // on their own lines; a single-line $$...$$ is typeset inline instead
    // (still KaTeX, just not a centred block) — see the next test.
    const html = renderMessage('$$\n\\frac{1}{2} + i\\frac{\\sqrt{3}}{2}\n$$');
    assert.ok(html.includes('katex-display'), html);
    assert.ok(html.includes('<mfrac>'), html);
    assert.ok(!html.includes('katex-error'), html);
  });

  it('single-line $$...$$ is still typeset (as inline KaTeX), never raw text', () => {
    const html = renderMessage('$$\\frac{1}{2}$$');
    assert.ok(html.includes('class="katex"'), html);
    assert.ok(!html.includes('$$'), html);
    assert.ok(!html.includes('katex-error'), html);
  });

  it('renders the user-reported cube-roots answer fully typeset', () => {
    const md =
      'The equation $x^3 = 1$ has three roots in the complex plane.\n\n' +
      '1. **Real root**: $x = 1$\n' +
      '2. **Complex roots**:\n' +
      '   - $x = e^{2\\pi i / 3} = -\\frac{1}{2} + i\\frac{\\sqrt{3}}{2}$\n' +
      '   - $x = e^{4\\pi i / 3} = -\\frac{1}{2} - i\\frac{\\sqrt{3}}{2}$\n';
    const html = renderMessage(md);
    assert.ok(html.includes('class="katex"'), html);
    assert.ok(html.includes('<strong>Real root</strong>'), html);
    assert.ok(!html.includes('$x^3'), html);
    // Fractions and roots render as MathML (mfrac / msqrt), not raw text.
    // (The source TeX survives inside KaTeX's MathML annotation element,
    // so assert on the rendered elements, not on the absence of \\frac.)
    assert.ok(html.includes('<mfrac>'), html);
    assert.ok(html.includes('<msqrt>'), html);
    assert.ok(!html.includes('katex-error'), html);
  });

  it('a single stray $50 in an answer does not throw and stays readable', () => {
    // One unpaired $ has no closing delimiter, so remark-math leaves it
    // as literal text. (Two unescaped prices in one paragraph would pair
    // into a math span — the system prompt tells the model to escape
    // prices as \\$50; see the escaped-prices test below.)
    const html = renderMessage('The ticket costs $50.');
    assert.ok(html.includes('$50'), html);
    assert.ok(!html.includes('class="katex"'), html);
  });

  it('escaped prices \\$50 stay literal text, never math', () => {
    const html = renderMessage('The ticket costs \\$50 and the book costs \\$60.');
    assert.ok(html.includes('$50'), html);
    assert.ok(html.includes('$60'), html);
    assert.ok(!html.includes('class="katex"'), html);
  });

  it('invalid math falls back to readable raw text instead of throwing', () => {
    // With throwOnError: false KaTeX keeps the source text visible instead
    // of throwing; the test passing at all proves no exception escapes.
    const html = renderMessage('Broken: $\\frac{1}{$ end.');
    assert.ok(html.includes('\\frac'), html);
  });

  it('partial math mid-stream (unclosed $ x^) renders as plain text, no throw', () => {
    const html = renderMessage('So far we have $ x^');
    assert.ok(html.includes('$ x^'), html);
    assert.ok(!html.includes('class="katex"'), html);
  });

  it('renders Markdown: bold, lists and GFM tables', () => {
    const html = renderMessage('**Bold** and:\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n- one\n- two\n');
    assert.ok(html.includes('<strong>Bold</strong>'), html);
    assert.ok(html.includes('<table>'), html);
    assert.ok(html.includes('<li>one</li>'), html);
  });

  it('never renders raw HTML from model output (no rehype-raw)', () => {
    const html = renderMessage('Hello <script>alert(1)</script> world.');
    assert.ok(!html.includes('<script>'), html);
    // The tag is escaped to visible text, not executed or removed.
    assert.ok(html.includes('&lt;script&gt;'), html);
  });

  it('renders fenced code blocks as preformatted text', () => {
    const html = renderMessage('```java\nSystem.out.println("hi");\n```');
    assert.ok(html.includes('<pre>'), html);
    assert.ok(html.includes('System.out.println'), html);
  });

  it('typesets the exact vision output from the user screenshot: \\[...\\] becomes math (v0.2.23)', async () => {
    // MessageContent normalizes \[...\] / \(...\) before the same plugin
    // pipeline used here, so this test runs the normalizer first.
    const { normalizeMathDelimiters } = await import('../../src/renderer/src/components/math-delimiters.ts');
    const vision =
      'The equation is \\[ x^4 - 18x^3 + kx^2 + 200x - 1984 = 0 \\] and the answer is \\[ k = 86 \\].';
    const html = renderMessage(normalizeMathDelimiters(vision));
    // Both equations typeset (two KaTeX spans); single-line $$...$$
    // renders inline, not as a display block.
    assert.equal((html.match(/class="katex"/g) || []).length, 2, html);
    assert.ok(!html.includes('\\['), html);
    assert.ok(!html.includes('\\]'), html);
    // Regression: the old multi-line $$ form left the second equation raw
    // ("$$ k = 86" visible) with an empty display block; no raw $$ may
    // survive anywhere in the rendered HTML.
    assert.ok(!html.includes('$$'), html);
    assert.ok(!html.includes('katex-error'), html);
  });

  it('typesets the full vision context block incl. the trailing bracket (v0.2.23)', async () => {
    // The exact failing shape from the preview harness: the second \[...\]
    // is followed by trailing ".]" at the very end of the message.
    const { normalizeMathDelimiters } = await import('../../src/renderer/src/components/math-delimiters.ts');
    const context =
      '[Photo taken with the camera. Vision model (qwen2.5vl:3b) saw:\nThe equation is \\[ x^4 - 18x^3 + kx^2 + 200x - 1984 = 0 \\] and the answer is \\[ k = 86 \\].]';
    const html = renderMessage(normalizeMathDelimiters(context));
    assert.equal((html.match(/class="katex"/g) || []).length, 2, html);
    assert.ok(!html.includes('$$'), html);
    assert.ok(!html.includes('katex-error'), html);
  });

  it('typesets inline \\(...\\) as inline math (v0.2.23)', async () => {
    const { normalizeMathDelimiters } = await import('../../src/renderer/src/components/math-delimiters.ts');
    const html = renderMessage(normalizeMathDelimiters('The root is \\( k = 86 \\) in the equation.'));
    assert.ok(html.includes('class="katex"'), html);
    assert.ok(!html.includes('\\('), html);
    assert.ok(!html.includes('\\)'), html);
    assert.ok(!html.includes('katex-error'), html);
  });

  it('typesets BARE math with no delimiters: the MATHCOUNTS photo problem (v0.2.41)', async () => {
    // The vision model emits "x^81" with no LaTeX delimiters at all,
    // so the normalizer wraps detected bare math in $...$ first.
    // (KaTeX keeps the TeX source inside its MathML annotation, so
    // assert on the rendered spans, not on the absence of "x^81".)
    const { normalizeMathDelimiters } = await import('../../src/renderer/src/components/math-delimiters.ts');
    const html = renderMessage(
      normalizeMathDelimiters(
        'Find the remainder when x^81 + x^49 + x^25 + x^9 + x is divided by x^3 \u2212 x.',
      ),
    );
    assert.equal((html.match(/class="katex"/g) || []).length, 2, html);
    assert.ok(!html.includes('katex-error'), html);
  });

  it('bare-math wrapping never typesets ordinary prose (v0.2.41)', async () => {
    const { normalizeMathDelimiters } = await import('../../src/renderer/src/components/math-delimiters.ts');
    const html = renderMessage(
      normalizeMathDelimiters('Version 2.0 was released on 2026-11-29. Try the a/b test.'),
    );
    assert.ok(!html.includes('class="katex"'), html);
  });
});
