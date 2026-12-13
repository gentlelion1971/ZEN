import React from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles.css';
// KaTeX styles (bundled locally — Vite emits the fonts as local assets,
// so math renders fully offline). Imported once here, not per message.
import 'katex/dist/katex.min.css';
import { loadAndApplyTheme } from './theme';
import ErrorBoundary from './components/ErrorBoundary';

// Apply the stored theme before the first paint so the app never flashes
// the wrong theme on startup. index.html already defaults to dark.
void loadAndApplyTheme();

// Renderer errors (v0.2.32): forward them to agent-log.jsonl in the
// main process, so the next blank-page report comes with the actual
// error instead of a screenshot of blackness. Fire and forget —
// reporting must never break the page.
function reportRendererError(message: string, source?: string, line?: number, stack?: string): void {
  try {
    window.agent.log.rendererError({ message, source, line, stack, where: 'window-error' });
  } catch {
    // Reporting must never break the page.
  }
}
window.addEventListener('error', (event) => {
  reportRendererError(event.message, event.filename, event.lineno, event.error?.stack);
});
window.addEventListener('unhandledrejection', (event) => {
  const reason = event.reason;
  const message = reason instanceof Error ? reason.message : String(reason ?? 'Unhandled promise rejection');
  reportRendererError(message, undefined, undefined, reason instanceof Error ? reason.stack : undefined);
});

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary section="OpenBuddy">
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
