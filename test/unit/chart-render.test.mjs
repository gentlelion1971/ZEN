// Unit tests for the chart/diagram routing in MessageContent.tsx
// (v0.2.22). The real ChartBlock needs a canvas and the real
// MermaidBlock needs a DOM + async render, so — like
// markdown-math.test.mjs — these tests render the exact same
// react-markdown pipeline through react-dom/server, with the same `pre`
// override, but with stub chart/diagram components. The routing
// decision itself uses the REAL classifyFencedBlock + parseChartSpec,
// so a drift between this test and MessageContent would show up as a
// wrong container here. Real drawing is verified in the preview
// harness (headless Chromium) instead.
// All code, comments, log messages and docs in this project are English only.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import React, { Children, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import remarkGfm from 'remark-gfm';
import rehypeKatex from 'rehype-katex';
import { classifyFencedBlock, parseChartSpec } from '../../src/renderer/src/components/chart-spec.ts';

/** Stand-in for the real ChartBlock: only the container matters here. */
function StubChart() {
  return React.createElement('div', { className: 'chart-block', 'data-stub': 'chart' });
}

/** Stand-in for the real MermaidBlock. */
function StubMermaid() {
  return React.createElement('div', { className: 'mermaid-block', 'data-stub': 'mermaid' });
}

function codeText(children) {
  return Children.toArray(children)
    .map((part) => (typeof part === 'string' ? part : ''))
    .join('')
    .replace(/\n$/, '');
}

/** Same `pre` override as MessageContent.tsx, with stub components. */
function FencedBlock({ children }) {
  const codeEl = Children.toArray(children).find(
    (child) => isValidElement(child) && child.type === 'code',
  );
  if (codeEl) {
    const className = codeEl.props.className ?? '';
    const language = /language-([\w-]+)/.exec(className)?.[1] ?? '';
    const text = codeText(codeEl.props.children);
    const kind = classifyFencedBlock(language, text);
    if (kind === 'chart') {
      const parsed = parseChartSpec(text);
      if (parsed.ok) return React.createElement(StubChart);
    }
    if (kind === 'mermaid') return React.createElement(StubMermaid);
  }
  return React.createElement('pre', null, children);
}

/** Same plugin configuration as MessageContent.tsx. */
function renderMessage(md) {
  return renderToStaticMarkup(
    React.createElement(
      ReactMarkdown,
      {
        remarkPlugins: [remarkMath, remarkGfm],
        rehypePlugins: [[rehypeKatex, { throwOnError: false }]],
        components: { pre: FencedBlock },
      },
      md,
    ),
  );
}

const BAR_SPEC =
  '{"type":"bar","title":"Sales","labels":["Jan","Feb"],"datasets":[{"label":"2026","data":[12,19]}]}';

describe('chart and diagram routing in assistant messages', () => {
  it('a valid ```chart block draws a chart, not a code block', () => {
    const html = renderMessage(`Here is the data:\n\n\`\`\`chart\n${BAR_SPEC}\n\`\`\``);
    assert.ok(html.includes('class="chart-block"'), html);
    assert.ok(!html.includes('<pre>'), html);
  });

  it('an invalid ```chart block falls back to a plain code block', () => {
    const html = renderMessage('```chart\n{"type":"bar"\n```');
    assert.ok(html.includes('<pre>'), html);
    assert.ok(!html.includes('class="chart-block"'), html);
    assert.ok(html.includes('type'), html);
  });

  it('an unclosed ```chart fence mid-stream stays a code block', () => {
    // Streaming: the fence has not closed yet, so the spec is partial.
    const html = renderMessage('```chart\n{"type":"bar","labels":["A"],"datasets":[{"data":[1');
    assert.ok(html.includes('<pre>'), html);
    assert.ok(!html.includes('class="chart-block"'), html);
  });

  it('a ```mermaid block draws a diagram', () => {
    const html = renderMessage('```mermaid\nflowchart TD\n  A-->B\n```');
    assert.ok(html.includes('class="mermaid-block"'), html);
    assert.ok(!html.includes('<pre>'), html);
  });

  it('an ordinary code block is unchanged', () => {
    const html = renderMessage('```python\nprint("hello")\n```');
    assert.ok(html.includes('<pre>'), html);
    assert.ok(html.includes('print'), html);
    assert.ok(!html.includes('chart-block'), html);
  });

  it('inline code stays inline, never a chart', () => {
    const html = renderMessage('Use `chart` blocks for visuals.');
    assert.ok(html.includes('<code>chart</code>'), html);
    assert.ok(!html.includes('<pre>'), html);
  });

  it('math still typesets in a message that also has a chart', () => {
    const html = renderMessage(
      `The roots are $x^3 = 1$.\n\n\`\`\`chart\n${BAR_SPEC}\n\`\`\``,
    );
    assert.ok(html.includes('class="katex"'), html);
    assert.ok(html.includes('class="chart-block"'), html);
  });

  it('a chart after a table: both render', () => {
    const html = renderMessage(
      `| Month | Sales |\n|---|---|\n| Jan | 12 |\n\n\`\`\`chart\n${BAR_SPEC}\n\`\`\``,
    );
    assert.ok(html.includes('<table>'), html);
    assert.ok(html.includes('class="chart-block"'), html);
  });
});
