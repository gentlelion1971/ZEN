import React, { useEffect, useRef, useState } from 'react';
import type { HardwareSurvey } from '../../../preload/preload.js';
import VoiceInstallProgress, { type VoiceProgress } from './VoiceInstallProgress.js';

interface Props {
  onDone: () => void;
}

interface Progress {
  stage: string;
  detail: string;
  progress: number | null;
  step?: number;
  totalSteps?: number;
}

interface Status {
  ollama: { available: boolean; models: string[]; baseUrl: string; error?: string };
  voice: { ready: boolean; mode: string; detail: string };
  ocr: { ready: boolean; detail: string };
  setupComplete: boolean;
}

const DEFAULT_MODEL = 'qwen3:14b';

/** One-line plain-language summary of a hardware survey (mirrors the
 *  main-process formatSurveySummary — the wizard cannot import main code). */
export function surveySummary(survey: HardwareSurvey): string {
  const gpuPart =
    survey.gpus.length === 0
      ? 'no graphics card detected'
      : survey.gpus
          .map((g) => `${g.name}${g.vramBytes !== null ? ` (${(g.vramBytes / 1024 ** 3).toFixed(1)} GB video memory)` : ''}`)
          .join(' + ');
  return `Your PC: ${survey.os.label}, ${gpuPart}, ${Math.round(survey.ramBytes / 1024 ** 3)} GB RAM — using ${survey.recommendedModel}`;
}

export default function SetupWizard({ onDone }: Props) {
  const [status, setStatus] = useState<Status | null>(null);
  const [step, setStep] = useState(1);
  const [progress, setProgress] = useState<Progress | null>(null);
  /** Voice-install progress with step + last-update time, so the pip step
   *  (several silent minutes) shows it is alive instead of looking dead. */
  const [voiceProgress, setVoiceProgress] = useState<VoiceProgress | null>(null);
  const [logMsg, setLogMsg] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [modelTag, setModelTag] = useState(DEFAULT_MODEL);
  const [ollamaOutdated, setOllamaOutdated] = useState(false);
  /** First-run hardware survey (v0.2.25): OS / CPU / RAM / GPU / disks,
   *  run on mount so the model step can recommend the fitting model. */
  const [survey, setSurvey] = useState<HardwareSurvey | null>(null);
  const [surveyBusy, setSurveyBusy] = useState(true);
  /** The model tag selected in Settings (null until loaded). The model
   *  step uses the survey recommendation only when this is still the
   *  default — an explicit earlier choice is never overridden. */
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  /** Data folder (v0.2.31 Part C): where ZEN keeps its data.
   *  The wizard asks on step 1 so a fresh install can start on the
   *  right disk instead of filling C: first and moving later. */
  const [dataInfo, setDataInfo] = useState<{ path: string; sizeBytes: number | null; defaultPath: string; suggestedPath: string; freeBytes: number | null } | null>(null);
  const [dataMoveBusy, setDataMoveBusy] = useState(false);
  const [dataMoveMsg, setDataMoveMsg] = useState('');

  const refresh = async () => {
    const s = (await window.agent.setup.getStatus()) as Status;
    setStatus(s);
    return s;
  };

  useEffect(() => {
    refresh().catch(() => undefined);
    window.agent.data
      .info()
      .then((info) => setDataInfo(info))
      .catch(() => undefined);
    window.agent.setup
      .hardwareSurvey()
      .then((s) => setSurvey(s as HardwareSurvey))
      .catch(() => undefined)
      .finally(() => setSurveyBusy(false));
    // First-run setup must verify the SELECTED model (Settings → Models),
    // not just the default — on a machine where the user picked qwen3:14b,
    // the wizard used to pass while 14b was missing (v0.2.24).
    window.agent.models
      .list()
      .then(({ entries, selectedId }) => {
        const selected = entries.find((e) => e.id === selectedId);
        if (selected?.kind === 'local' && selected.ollamaTag) setSelectedTag(selected.ollamaTag);
        else setSelectedTag(DEFAULT_MODEL);
      })
      .catch(() => setSelectedTag(DEFAULT_MODEL));
    const off = window.agent.setup.onProgress((p) => {
      const prog = p as Progress;
      setProgress(prog);
      if (prog?.stage === 'voice') {
        setVoiceProgress({
          detail: prog.detail,
          fraction: typeof prog.progress === 'number' ? prog.progress : null,
          step: prog.step,
          totalSteps: prog.totalSteps,
          updatedAt: Date.now(),
        });
      }
    });
    return off;
  }, []);

  /** Pick the model tag for the download step: the survey recommendation
   *  wins only on a fresh install (the selected model is still the
   *  default); an explicit earlier choice is kept as-is. */
  useEffect(() => {
    if (selectedTag === null) return;
    if (status?.ollama.models.length) return; // installed model wins (above)
    if (selectedTag === DEFAULT_MODEL && survey && survey.recommendedModel !== DEFAULT_MODEL) {
      setModelTag(survey.recommendedModel);
    } else {
      setModelTag(selectedTag);
    }
  }, [selectedTag, survey]);

  // Prefer an already-installed model over downloading the recommendation:
  // a PC with qwen3.5:9b installed should not be pushed to download qwen3:4b
  // just because the survey prefers it (GUI validation 2026-12-17).
  const installedPreferred = useRef(false);
  useEffect(() => {
    if (installedPreferred.current || !status?.ollama.models.length) return;
    installedPreferred.current = true;
    const installed = status.ollama.models;
    const matches = (tag: string) => installed.some((m) => {
      const last = m.split('/').pop() ?? m;
      return m === tag || m.startsWith(`${tag}:`) || last === tag || last.startsWith(`${tag}:`);
    });
    if (!matches(modelTag)) {
      setModelTag(installed[0]);
      // Also select it for chat — otherwise setup finishes on the default
      // tag that was never downloaded and the first message fails.
      void window.agent.models.addLocal(installed[0])
        .then((entry) => window.agent.models.select(entry.id))
        .catch(() => undefined);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const ollamaOk = Boolean(status?.ollama.available);
  // Registry-aware: a model pulled via registry.ollama.com installs
  // under the full name (registry.ollama.com/library/qwen3:14b), which
  // must still count as the selected tag being installed.
  const modelOk = Boolean(
    status?.ollama.models.some((m) => {
      const last = m.split('/').pop() ?? m;
      return m === modelTag || m.startsWith(`${modelTag}:`) || last === modelTag || last.startsWith(`${modelTag}:`);
    }),
  );
  const voiceOk = Boolean(status?.voice.ready);
  const ocrOk = Boolean(status?.ocr.ready);

  const run = async (fn: () => Promise<unknown>, next: () => void) => {
    setBusy(true);
    setError('');
    setProgress(null);
    try {
      await fn();
      await refresh();
      next();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg);
      if (/requires a newer version of Ollama/i.test(msg)) setOllamaOutdated(true);
    } finally {
      setBusy(false);
    }
  };

  /** Re-run the Ollama check (the wizard only checks on mount, so a
   *  server started after the wizard opened looked "not running" forever). */
  const recheck = async () => {
    setBusy(true);
    setError('');
    try {
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const installOllama = () =>
    run(async () => {
      await window.agent.setup.installOllama();
      const ok = await window.agent.setup.waitForOllama();
      if (!ok) throw new Error('Ollama did not start after installing. Please wait a moment and try again.');
    }, () => setStep(3));

  const pullModel = () =>
    run(async () => {
      await window.agent.setup.pullModel(modelTag);
      // Select the model just pulled (v0.2.26): pulling without
      // selecting left the chat on the old default — on weak hardware
      // the survey recommends qwen3:8b, the wizard pulled it, but the
      // chat still used qwen3:14b and the send-time heal tried to pull
      // 14b all over again. addLocal is idempotent when the entry
      // already exists.
      const entry = await window.agent.models.addLocal(modelTag);
      await window.agent.models.select(entry.id);
    }, () => { setOllamaOutdated(false); setStep(4); });

  /** Re-run the Ollama installer to update an installed Ollama in place.
   *  Updating keeps already-downloaded models. */
  const updateOllama = () =>
    run(async () => {
      await window.agent.setup.installOllama();
      const ok = await window.agent.setup.waitForOllama();
      if (!ok) throw new Error('Ollama did not restart after the update. Please wait a moment and try again.');
    }, () => setOllamaOutdated(false));

  const installVoice = () =>
    run(() => window.agent.setup.installVoice(), () => setStep(5));

  const installOcr = () =>
    run(() => window.agent.setup.installOcr(), () => setStep(6));

  /** Move the data folder from the wizard (v0.2.31 Part C): the same
   *  move flow as Settings. On success the app restarts and setup
   *  continues here, with the new location. */
  const moveDataFolder = async (): Promise<void> => {
    if (dataMoveBusy) return;
    setDataMoveMsg('');
    const target = await window.agent.data.pickFolder();
    if (!target) return;
    if (dataInfo && !window.confirm(
      `Keep ZEN's data in\n${target}\n instead of\n${dataInfo.path}?\n\nZEN moves everything itself and restarts; setup continues here afterwards.`,
    )) return;
    setDataMoveBusy(true);
    try {
      const result = await window.agent.data.move(target);
      if (!result.ok) setDataMoveMsg(result.error ?? 'The move failed. Your data is still where it was.');
      else setDataMoveMsg('Moving — ZEN is restarting…');
    } catch {
      // The app restarts on a successful move, which closes the IPC
      // channel before the call resolves — that is the success path.
      setDataMoveMsg('Moving — ZEN is restarting…');
    } finally {
      setDataMoveBusy(false);
    }
  };

  const finish = async () => {
    await window.agent.setup.completeSetup();
    onDone();
  };

  return (
    <div className="wizard">
      <div className="step">First-run setup</div>
      <h1>Welcome to ZEN</h1>
      <p className="muted">
        This app runs entirely on your computer. It needs a local language model
        (Ollama) and, optionally, a local voice engine. Everything below is installed
        with one click each — nothing to install by hand.
      </p>

      {step === 1 && (
        <div className="card">
          <h3>Step 1 of 5 — Check Ollama</h3>
          <p>
            {status === null
              ? 'Checking…'
              : ollamaOk
                ? `Ollama is running (${status.ollama.baseUrl}). Installed models: ${status.ollama.models.join(', ') || 'none'}.`
                : `Ollama is not answering at ${status.ollama.baseUrl}${status.ollama.error ? ` — ${status.ollama.error}` : ''}.`}
          </p>
          {surveyBusy ? (
            <p className="muted">Checking your computer…</p>
          ) : survey ? (
            <p className="muted">{surveySummary(survey)} The full check is in the install log.</p>
          ) : (
            <p className="muted">The computer check did not run — the default model will be used.</p>
          )}
          <h4 style={{ marginTop: 16 }}>Where to keep ZEN&apos;s data</h4>
          <p className="muted">
            {dataInfo
              ? `Currently ${dataInfo.path}${dataInfo.sizeBytes !== null && dataInfo.sizeBytes > 0 ? ` (${(dataInfo.sizeBytes / 1024 ** 3).toFixed(1)} GB so far)` : ''}. The data grows over time (the picture model alone is about 4 GB), so keeping it on the system drive can fill it up.`
              : 'Checking the data folder…'}
          </p>
          {dataInfo && dataInfo.path === dataInfo.defaultPath && (
            <p className="muted">Suggested location: {dataInfo.suggestedPath} — the disk with the most free space.</p>
          )}
          {dataMoveMsg && <p>{dataMoveMsg}</p>}
          <div className="row">
            <button className="btn" disabled={dataMoveBusy || !dataInfo} onClick={() => void moveDataFolder()}>
              {dataMoveBusy ? 'Moving…' : 'Choose a different folder…'}
            </button>
          </div>
          <p className="muted">Moving restarts ZEN and setup continues here. You can also move it later in Settings → Data folder.</p>
          <div className="row">
            {ollamaOk ? (
              <>
                <button className="btn primary" onClick={() => setStep(modelOk ? 4 : 3)}>Continue</button>
                <button className="btn" disabled={busy} onClick={updateOllama}>Update Ollama</button>
              </>
            ) : (
              <>
                <button className="btn primary" disabled={busy || status === null} onClick={installOllama}>
                  Install Ollama
                </button>
                <button className="btn" disabled={busy || status === null} onClick={recheck}>
                  Check again
                </button>
              </>
            )}
          </div>
          {ollamaOk && (
            <p className="muted">Updating Ollama keeps your already-downloaded models.</p>
          )}
        </div>
      )}

      {step === 3 && (
        <div className="card">
          <h3>Step 2 of 5 — Download the model</h3>
          <p>
            {survey ? (
              <>Recommended for this PC: <strong>{survey.recommendedModel}</strong> — {survey.recommendedReason} </>
            ) : modelTag === DEFAULT_MODEL ? (
              <>Default model: <strong>{DEFAULT_MODEL}</strong> (Qwen3 14B, about 9 GB). It fits a graphics card with 12 GB or more video memory. </>
            ) : (
              <>Selected model: <strong>{modelTag}</strong> (the model picked in Settings). </>
            )}
            You can download any Ollama model instead —
            type its tag below (for example <code>qwen3:14b</code> or <code>llama3.1:8b</code>).
            You can add or switch models later in Settings.
          </p>
          <div className="field"><label>Model tag</label>
            <input value={modelTag} onChange={(e) => { setModelTag(e.target.value); setOllamaOutdated(false); }} placeholder={DEFAULT_MODEL} style={{ width: '100%' }} />
          </div>
          {progress && progress.stage === 'model' && (
            <div>
              <div className="progress"><div style={{ width: `${Math.round((progress.progress ?? 0) * 100)}%` }} /></div>
              <p className="muted">{progress.detail}</p>
            </div>
          )}
          {ollamaOutdated && (
            <div>
              <p>This model needs a newer Ollama than the one installed. Update Ollama, then try the download again.</p>
              <div className="row">
                <button className="btn primary" disabled={busy} onClick={updateOllama}>Update Ollama</button>
              </div>
            </div>
          )}
          <div className="row">
            <button className="btn primary" disabled={busy} onClick={pullModel}>
              {modelOk ? 'Model already downloaded — continue' : `Download ${modelTag || DEFAULT_MODEL}`}
            </button>
            {modelOk && <button className="btn" onClick={() => setStep(4)}>Continue</button>}
          </div>
        </div>
      )}

      {step === 4 && (
        <div className="card">
          <h3>Step 3 of 5 — Voice engine (optional)</h3>
          <p>
            {voiceOk
              ? `Voice engine is ready (${status?.voice.detail}).`
              : 'Installs a local speech engine (faster-whisper + Piper) so you can talk to the agent and have it read replies aloud. Typed input always works without it.'}
          </p>
          <VoiceInstallProgress progress={voiceProgress} busy={busy} />
          <div className="row">
            {!voiceOk && (
              <button className="btn primary" disabled={busy} onClick={installVoice}>Install voice engine</button>
            )}
            <button className="btn" onClick={() => setStep(5)}>{voiceOk ? 'Continue' : 'Skip for now'}</button>
            <button className="btn" onClick={async () => {
              setLogMsg('');
              try {
                const p = await window.agent.setup.openLog();
                setLogMsg(`Log opened: ${p}`);
              } catch (e) {
                setLogMsg(`Could not open the install log: ${e instanceof Error ? e.message : String(e)}`);
              }
            }}>View install log</button>
          </div>
          {logMsg && <p className="muted">{logMsg}</p>}
        </div>
      )}

      {step === 5 && (
        <div className="card">
          <h3>Step 4 of 5 — Attachment text recognition (optional)</h3>
          <p>
            {ocrOk
              ? `OCR language data is ready (${status?.ocr.detail}).`
              : 'Downloads the OCR language data (English + Simplified and Traditional Chinese, about 30 MB, once) so the agent can read the text in image attachments — for example a photo of a swim schedule or a scanned school letter. Without it, Word, PDF and Excel attachments still work; only images need this.'}
          </p>
          {progress && progress.stage === 'ocr' && <p className="muted">{progress.detail}</p>}
          <div className="row">
            {!ocrOk && (
              <button className="btn primary" disabled={busy} onClick={installOcr}>Download OCR data</button>
            )}
            <button className="btn" onClick={() => setStep(6)}>{ocrOk ? 'Continue' : 'Skip for now'}</button>
          </div>
        </div>
      )}

      {step === 6 && (
        <div className="card">
          <h3>Step 5 of 5 — Done</h3>
          <p>
            Setup is complete. Connect your email accounts later in Settings
            (Email section). The agent never sends email or submits a form without
            your approval, and no data ever leaves this machine except when you
            explicitly ask it to look something up on the web.
          </p>
          <button className="btn primary" onClick={finish}>Start using ZEN</button>
        </div>
      )}

      {error && <p style={{ color: '#dc2626' }}>{error}</p>}
      {busy && <p className="muted">Working… this can take a few minutes for large downloads.</p>}
    </div>
  );
}
