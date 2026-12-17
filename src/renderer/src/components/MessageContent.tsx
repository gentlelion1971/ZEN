// Renders one ASSISTANT message (or the live streaming answer) as
// Markdown with LaTeX math, the way it looks in a book: `$x^2$` inline
// and `$$...$$` display math are typeset by KaTeX, and **bold**,
// lists and tables render as well. User messages are NOT rendered
// through this component — they stay plain text, so a price like `$50`
// in user input is never misread as math.
//
// Charts and diagrams (v0.2.22): a fenced block with language `chart`
// whose body is a valid chart-spec JSON object draws a real Chart.js
// chart; a fenced block with language `mermaid` draws a Mermaid
// diagram as SVG. Both libraries are bundled locally (no CDN).
// Anything else — an invalid chart spec, a diagram that fails to draw,
// a block still streaming in with its fence unclosed — falls back to a
// plain code block, so a bad visual can never break the chat.
//
// Offline: KaTeX is bundled locally (the CSS is imported in main.tsx,
// Vite bundles the fonts as local assets). No CDN, no network.
//
// Safety: no rehype-raw — raw HTML from model output is never rendered,
// it is escaped to text. Code blocks render as plain preformatted text.
//
// Robustness: KaTeX runs with throwOnError: false, so invalid math
// (e.g. a stray `$50` in an answer) falls back to readable raw text
// instead of a crash. Partial math mid-stream (an unclosed `$ x^` while
// tokens are still arriving) is just literal text until the closing `$`
// arrives — remark-math only parses complete expressions.
//
// Math delimiters (v0.2.23): the vision model emits \[...\] and \(...\);
// normalizeMathDelimiters converts them to $$...$$ / $...$ first, so
// both delimiter styles typeset.
// All code, comments, log messages and docs in this project are English only.

import { Children, isValidElement } from 'react';
import type { ReactElement, ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import ChartBlock from './ChartBlock';
import MermaidBlock from './MermaidBlock';
import { classifyFencedBlock, parseChartSpec } from './chart-spec';
import { UnityCircle } from './UnityCircle';
import { normalizeMathDelimiters } from './math-delimiters';

type CodeElementProps = { className?: string; children?: ReactNode };

/** The text inside a fenced code block, without its trailing newline. */
function codeText(children: ReactNode): string {
  const parts = Children.toArray(children);
  return parts.map((part) => (typeof part === 'string' ? part : '')).join('').replace(/\n$/, '');
}

/**
 * Fenced code blocks: a valid `chart` spec draws a chart, a `mermaid`
 * block draws a diagram, everything else renders as a plain code
 * block. Inline code is untouched (it never reaches `pre`).
 */
function FencedBlock({ children, streaming }: { children?: ReactNode; streaming?: boolean }) {
  const codeEl = Children.toArray(children).find(
    (child): child is ReactElement<CodeElementProps> =>
      isValidElement(child) && child.type === 'code',
  );
  if (codeEl) {
    const className = codeEl.props.className ?? '';
    const language = /language-([\w-]+)/.exec(className)?.[1] ?? '';
    const text = codeText(codeEl.props.children);
    if (language==='unity-circle' && /^(?:[2-9]|1[0-9]|2[0-4])$/.test(text.trim()))
      return <UnityCircle degree={Number(text)} />;
    const kind = classifyFencedBlock(language, text);
    if (kind === 'chart') {
      const parsed = parseChartSpec(text);
      if (parsed.ok) return <ChartBlock spec={parsed.spec} raw={text} />;
    }
    if (kind === 'mermaid') return <MermaidBlock code={text} streaming={streaming} />;
  }
  return <pre>{children}</pre>;
}

export default function MessageContent({ content, streaming = false }: { content: string; streaming?: boolean }) {
  // The vision model emits \[...\] / \(...\) delimiters; normalize them
  // to the $-forms remark-math understands before rendering (v0.2.23).
  const normalized = normalizeMathDelimiters(content, false);
  return (
    <div className="message-content">
      <ReactMarkdown
        remarkPlugins={[remarkMath, remarkGfm]}
        rehypePlugins={[[rehypeKatex, { throwOnError: false }]]}
        components={{ pre: (props) => <FencedBlock {...props} streaming={streaming} /> }}
      >
        {normalized}
      </ReactMarkdown>
    </div>
  );
}
