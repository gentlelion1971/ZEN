// Renders one Mermaid diagram as inline SVG, loaded dynamically so the
// bundle is only fetched when a message contains a diagram (bundled
// locally by Vite, no CDN, fully offline). Theme follows the app.
//
// Robustness (owner defect 2026-12-17): partial/streamed or invalid
// diagram text produced Mermaid's huge "Syntax error in text" bomb
// graphic, repeated per partial render. Now: streaming blocks are not
// rendered at all, error rendering is suppressed so parse failures
// throw, a repaired source is retried once, error SVGs are rejected,
// and any failure shows a compact code block with a small note.
// Render ids are unique per component instance (the old per-instance
// counter restarted at 1 for every block, colliding in the DOM).
// All code, comments, log messages and docs in this project are English only.

import { useEffect, useId, useRef, useState } from 'react';
import { useTheme } from './useTheme';
import { isMermaidErrorSvg, repairMermaidSource } from './mermaid-source';

export default function MermaidBlock({ code, streaming = false }: { code: string; streaming?: boolean }) {
  const theme = useTheme();
  const instanceId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const renderCount = useRef(0);
  const [svg, setSvg] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (streaming) return; // incomplete fence: wait for the final text
    let cancelled = false;
    const renderId = ++renderCount.current;
    setSvg(null);
    setFailed(false);
    // Debounce: coalesce rapid code changes into one render.
    const timer = setTimeout(() => {
      (async () => {
        try {
          const mermaid = (await import('mermaid')).default;
          mermaid.initialize({
            startOnLoad: false,
            theme: theme === 'dark' ? 'dark' : 'default',
            securityLevel: 'strict',
            suppressErrorRendering: true,
          });
          const candidates = [code, repairMermaidSource(code)];
          let rendered: string | null = null;
          for (const candidate of candidates) {
            try {
              await mermaid.parse(candidate);
              const result = await mermaid.render(`zen-mermaid-${instanceId}-${renderId}`, candidate);
              if (!isMermaidErrorSvg(result.svg)) { rendered = result.svg; break; }
            } catch { /* try repaired source, then fall back */ }
          }
          if (cancelled) return;
          if (rendered) setSvg(rendered); else setFailed(true);
        } catch {
          if (!cancelled) setFailed(true);
        }
      })();
    }, 150);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [code, theme, streaming, instanceId]);

  if (streaming || svg === null) {
    return (
      <div className="mermaid-pending">
        <pre><code>{code}</code></pre>
        {failed && <div className="mermaid-note">Diagram could not be drawn; showing its source.</div>}
      </div>
    );
  }
  return <div className="mermaid-block" dangerouslySetInnerHTML={{ __html: svg }} />;
}
