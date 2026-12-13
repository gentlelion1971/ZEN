import React, { useEffect, useState } from 'react';

/** Step labels for the voice install (must match VOICE_INSTALL_STEPS in
 *  src/main/setup.ts, in the same order). */
export const VOICE_STEP_LABELS = [
  'Portable Python',
  'pip',
  'Voice packages',
  'Piper voice models',
] as const;

export interface VoiceProgress {
  detail: string;
  /** 0..1 when a download reports MB progress, otherwise null. */
  fraction: number | null;
  step?: number;
  totalSteps?: number;
  /** Epoch ms of the last progress event (for the "last update" ticker). */
  updatedAt: number;
}

/** Real progress UI for the voice install: step indicator (Step N of 4),
 *  MB progress bar when a download reports it, the latest detail line, and
 *  a "last update Xs ago" ticker while the install is running. The ticker
 *  is what makes a working-but-silent step (pip install takes several
 *  minutes with almost no output) distinguishable from a dead one: the
 *  main process also sends a heartbeat event every 15 s during long
 *  commands, so "last update" stays small while the install is alive. */
export default function VoiceInstallProgress({ progress, busy }: { progress: VoiceProgress | null; busy: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [busy]);
  if (!progress) return null;
  const total = progress.totalSteps ?? VOICE_STEP_LABELS.length;
  const current = progress.step ?? null;
  const lastUpdateSec = Math.max(0, Math.round((now - progress.updatedAt) / 1000));
  return (
    <div style={{ marginTop: 8 }}>
      {current !== null && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 6 }}>
          {VOICE_STEP_LABELS.slice(0, total).map((label, i) => {
            const n = i + 1;
            const done = n < current;
            const active = n === current;
            return (
              <span
                key={label}
                style={{
                  padding: '2px 8px',
                  borderRadius: 10,
                  fontSize: 12,
                  background: done ? 'var(--success-bg)' : active ? 'var(--info-bg)' : 'var(--bg-hover)',
                  color: done ? 'var(--success-text)' : active ? 'var(--info-text)' : 'var(--text-muted)',
                }}
              >
                {done ? '✓ ' : ''}{n}. {label}
              </span>
            );
          })}
        </div>
      )}
      {progress.fraction !== null && (
        <div className="progress" style={{ marginTop: 4 }}>
          <div style={{ width: `${Math.min(100, Math.max(0, Math.round(progress.fraction * 100)))}%` }} />
        </div>
      )}
      <p className="muted" style={{ margin: '4px 0 0' }}>{progress.detail}</p>
      {busy && (
        <p className="muted" style={{ margin: '2px 0 0' }}>
          {progress.fraction !== null ? `Downloading — ${Math.round(progress.fraction * 100)}%. ` : ''}
          Still working… last update {lastUpdateSec}s ago.
          {lastUpdateSec > 60 ? ' If this stays above a few minutes with no new lines, check the install log (View install log below).' : ''}
        </p>
      )}
    </div>
  );
}
