// Activity trace panel (v0.2.24): HOW ZEN solved the problem for
// one turn — the plan, the thinking log, the tools used, the things
// downloaded, and the files created, in order with timestamps.
// All code, comments, log messages and docs in this project are English only.
import { useState } from 'react';
import { formatDurationMs, noToolReason, traceModelCount, type TurnTrace } from '../../../main/chat-trace.js';

interface TracePanelProps {
  trace: TurnTrace | null;
  onClose: () => void;
}

const KIND_LABELS: Record<string, string> = {
  chat: 'Chat',
  vision: 'Photo',
  file: 'File',
  audio: 'Audio',
  email: 'Email',
  web: 'Web',
  chart: 'Chart',
  image: 'Picture',
  translate: 'Translation',
};

const DOWNLOAD_LABELS: Record<string, string> = {
  vision: 'Camera model',
  browser: 'Web browser',
  voice: 'Voice files',
  model: 'Model',
  ocr: 'OCR language data',
  image: 'Picture model',
};

const DOWNLOAD_STATE_LABELS: Record<string, string> = {
  started: 'Started',
  downloading: 'Downloading',
  ready: 'Ready',
  failed: 'Failed',
};

const MODEL_KIND_LABELS: Record<string, string> = {
  loaded: 'Loaded',
  offloaded: 'Offloaded',
  reloaded: 'Reloaded',
  waiting: 'Not ready yet',
};

const THINKING_PREVIEW_CHARS = 600;

function outcomeText(trace: TurnTrace): string {
  if (trace.outcome === 'running') return 'Running…';
  if (trace.outcome === 'done') {
    const ms = (trace.endedAt ?? trace.startedAt) - trace.startedAt;
    return `Finished in ${formatDurationMs(ms)}`;
  }
  if (trace.outcome === 'stopped') return 'Stopped by the user';
  return `Failed: ${trace.error ?? 'unknown error'}`;
}

export default function TracePanel({ trace, onClose }: TracePanelProps) {
  const [thinkingExpanded, setThinkingExpanded] = useState(false);
  const thinking = trace?.thinking ?? '';
  const thinkingShown =
    thinkingExpanded || thinking.length <= THINKING_PREVIEW_CHARS
      ? thinking
      : `${thinking.slice(0, THINKING_PREVIEW_CHARS)}…`;
  // Model events (v0.2.35). A trace persisted before v0.2.35 has no
  // models array at all — that means "not recorded", never "nothing
  // happened", and the panel says so.
  const models = trace?.models;
  const modelsRecorded = Array.isArray(models);

  return (
    <aside className="chat-trace" aria-label="How ZEN solved this">
      <div className="panel-header">
        <span className="panel-title">How this was solved</span>
        <button className="icon-btn" onClick={onClose} aria-label="Hide activity trace" title="Hide activity trace">
          ×
        </button>
      </div>
      {!trace ? (
        <p className="panel-empty">Pick a question in the outline to see how ZEN solved it.</p>
      ) : (
        <div className="trace-body">
          <div className="trace-question">{trace.question}</div>
          <div className={`trace-status trace-status-${trace.outcome}`}>{outcomeText(trace)}</div>
          {trace.answerSource && (
            <div className="trace-answer-source">
              Answered by{' '}
              {trace.answerSource === 'deterministic'
                ? 'the deterministic gate — the chat model was not called'
                : 'the chat model'}
              {trace.appVersion ? ` · app v${trace.appVersion}` : ''}
            </div>
          )}
          {!trace.answerSource && trace.appVersion && (
            <div className="trace-answer-source">App v{trace.appVersion}</div>
          )}
          <div className="trace-plan">
            <span className="trace-label">Plan</span>
            <span>
              {KIND_LABELS[trace.plan.kind] ?? trace.plan.kind}
              {trace.plan.thinking ? ' · thinking on' : ' · thinking off'}
            </span>
            <span className="trace-reason">{trace.plan.reason}</span>
            <span className="trace-model">{trace.plan.model}</span>
          </div>

          {trace.outcome === 'running' && trace.progress && (
            <section className="trace-section">
              <h3>Progress</h3>
              <p className="trace-thinking" role="status">{trace.progress}</p>
            </section>
          )}

          {thinking && (
            <section className="trace-section">
              <h3>Thinking</h3>
              <p className="trace-thinking">{thinkingShown}</p>
              {thinking.length > THINKING_PREVIEW_CHARS && (
                <button className="trace-toggle" onClick={() => setThinkingExpanded((v) => !v)}>
                  {thinkingExpanded ? 'Show less' : 'Show more'}
                </button>
              )}
            </section>
          )}

          <section className="trace-section">
            <h3>Models ({modelsRecorded ? traceModelCount(trace) : '—'})</h3>
            {!modelsRecorded ? (
              <p className="trace-note">Model activity was not recorded for this turn (older version).</p>
            ) : models.length === 0 ? (
              <p className="trace-note">No model changes during this turn.</p>
            ) : (
              <ul className="trace-list">
                {models.map((event, i) => (
                  <li key={`${event.ts}-${i}`} className={`trace-model ${event.kind === 'waiting' ? 'failed' : 'ok'}`}>
                    <span className="trace-tool-name">{event.name}</span>
                    <span className={`trace-pill trace-pill-${event.kind === 'waiting' ? 'failed' : event.kind === 'offloaded' ? 'downloading' : 'ready'}`}>
                      {MODEL_KIND_LABELS[event.kind] ?? event.kind}
                    </span>
                    <span className="trace-tool-clock">
                      {new Date(event.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </span>
                    <span className="trace-download-message">{event.detail}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="trace-section">
            <h3>Tools used ({trace.tools.length})</h3>
            {trace.tools.length === 0 ? (
              <p className="trace-note">{noToolReason(trace)}</p>
            ) : (
              <ul className="trace-list">
                {trace.tools.map((tool, i) => (
                  <li key={`${tool.ts}-${i}`} className={`trace-tool ${tool.ok ? 'ok' : 'failed'}`}>
                    <span className="trace-tool-mark">{tool.ok ? '✓' : '✗'}</span>
                    <span className="trace-tool-name">{tool.name}</span>
                    {tool.durationMs !== undefined && (
                      <span className="trace-tool-time">{formatDurationMs(tool.durationMs)}</span>
                    )}
                    <span className="trace-tool-clock">
                      {new Date(tool.ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                    </span>
                    {tool.error && <span className="trace-tool-error">{tool.error}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="trace-section">
            <h3>Downloads ({trace.downloads.length})</h3>
            {trace.downloads.length === 0 ? (
              <p className="trace-note">Nothing downloaded during this turn.</p>
            ) : (
              <ul className="trace-list">
                {trace.downloads.map((dl, i) => (
                  <li key={`${dl.ts}-${i}`} className={`trace-download ${dl.state === 'failed' ? 'failed' : dl.state === 'ready' ? 'ok' : 'running'}`}>
                    <span className="trace-tool-name">{DOWNLOAD_LABELS[dl.kind] ?? dl.kind}</span>
                    <span className="trace-download-label">{dl.label}</span>
                    <span className={`trace-pill trace-pill-${dl.state}`}>{DOWNLOAD_STATE_LABELS[dl.state] ?? dl.state}</span>
                    {dl.message && <span className="trace-download-message">{dl.message}</span>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {trace.files.length > 0 && (
            <section className="trace-section">
              <h3>Files created ({trace.files.length})</h3>
              <ul className="trace-list">
                {trace.files.map((file, i) => (
                  <li key={`${file.ts}-${i}`} className="trace-file">
                    <span className="trace-tool-name">{file.name}</span>
                    <span className="trace-file-path">{file.path}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </aside>
  );
}
