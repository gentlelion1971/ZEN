// Renders one Mermaid diagram (flowchart, sequence diagram, simple
// graph) as inline SVG. Mermaid is loaded with a dynamic import so its
// (large) bundle is only fetched when a message actually contains a
// diagram — it is still bundled locally by Vite, no CDN, fully offline.
// The diagram theme follows the app theme (dark / default).
//
// Robustness: rendering is async and can fail on bad syntax or while
// the block is still streaming in — any failure falls back to the raw
// diagram text as a plain code block, never a blank hole or a crash.
// A render counter on the diagram id keeps a slow render from
// overwriting a newer one.
// All code, comments, log messages and docs in this project are English only.

import { useEffect, useRef, useState } from 'react';
import { useTheme } from './useTheme';

export default function MermaidBlock({ code }: { code: string }) {
  const theme = useTheme();
  const renderCount = useRef(0);
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const renderId = ++renderCount.current;
    setSvg(null);
    setFailed(false);
    (async () => {
      try {
        const mermaid = (await import('mermaid')).default;
        mermaid.initialize({
          startOnLoad: false,
          theme: theme === 'dark' ? 'dark' : 'default',
          securityLevel: 'strict',
        });
        const { svg: rendered } = await mermaid.render(`openbuddy-mermaid-${renderId}`, code);
        if (!cancelled) setSvg(rendered);
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [code, theme]);

  if (failed || svg === null) {
    // While rendering — and on any failure — show the diagram text as a
    // plain code block: a streaming diagram is incomplete text, and a
    // failed one is still readable as text.
    return (
      <pre>
        <code>{code}</code>
      </pre>
    );
  }
  return <div className="mermaid-block" dangerouslySetInnerHTML={{ __html: svg }} />;
}
