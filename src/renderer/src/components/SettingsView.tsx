import React, { useEffect, useRef, useState } from 'react';
import type { HardwareSurvey, ModelCatalogEntry, ModelEntry, Project, RemotePreset, ScheduledJob, WeChatStatusResponse } from '../../../preload/preload.js';
import VoiceInstallProgress, { type VoiceProgress } from './VoiceInstallProgress.js';
import Avatar from './Avatar.js';
import McpSettings from './McpSettings.js';
import ConnectorsSettings from './ConnectorsSettings.js';
import ProfileSettings from './ProfileSettings.js';
import { parseTheme, saveTheme, type Theme } from '../theme.js';

/** Progress bar + status text for a running model pull (fraction 0..1). */
function ModelDownloadProgress({ detail, fraction }: { detail: string; fraction: number | null }) {
  return (
    <div style={{ marginTop: 4 }}>
      <div className="muted">
        {detail}{fraction !== null ? ` — ${Math.round(fraction * 100)}%` : ''}
      </div>
      {fraction !== null && (
        <div className="progress" style={{ marginTop: 4 }}>
          <div style={{ width: `${Math.min(100, Math.max(0, Math.round(fraction * 100)))}%` }} />
        </div>
      )}
    </div>
  );
}

export default function SettingsView({ onAvatarChanged, onModelChanged, thinkingEnabled = false, onThinkingChanged, verifierEnabled = false, onVerifierChanged }: { onAvatarChanged: (url: string | null) => void; onModelChanged?: (entry: ModelEntry | null) => void; thinkingEnabled?: boolean; onThinkingChanged?: (value: boolean) => void; verifierEnabled?: boolean; onVerifierChanged?: (value: boolean) => void }) {
  /** Test-only hook (harness): when the preview stub sets
   *  window.__ZEN_TEST_FORCE_SETTINGS_ERROR, the render throws
   *  on purpose so the harness can screenshot the ErrorBoundary
   *  panel. Never set by the app itself. */
  if (
    typeof window !== 'undefined' &&
    (window as unknown as Record<string, unknown>).__ZEN_TEST_FORCE_SETTINGS_ERROR === true
  ) {
    throw new Error('Test-forced Settings render error (harness only).');
  }
  /** Appearance: dark (default) or light theme, and the assistant avatar. */
  const [theme, setTheme] = useState<Theme>('dark');
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  const [avatarMsg, setAvatarMsg] = useState('');
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [ollama, setOllama] = useState<{ available: boolean; models: string[] } | null>(null);
  const [modelEntries, setModelEntries] = useState<ModelEntry[]>([]);
  const [frontDesk,setFrontDesk]=useState('automatic');
  const [searchProvider,setSearchProvider]=useState('auto');
  const [selectedModelId, setSelectedModelId] = useState('');
  const [remotePresets, setRemotePresets] = useState<RemotePreset[]>([]);
  const [newLocalTag, setNewLocalTag] = useState('');
  const [downloadingTag, setDownloadingTag] = useState<string | null>(null);
  const [catalog, setCatalog] = useState<ModelCatalogEntry[]>([]);
  /** Live pull progress (stage 'model' on setup:progress): detail text +
   *  0..1 fraction, or null when no pull is running. */
  const [modelProgress, setModelProgress] = useState<{ detail: string; fraction: number | null } | null>(null);
  const [newRemotePreset, setNewRemotePreset] = useState('openai');
  const [newRemoteBaseUrl, setNewRemoteBaseUrl] = useState('https://api.openai.com/v1');
  const [newRemoteModelName, setNewRemoteModelName] = useState('');
  const [newRemoteLabel, setNewRemoteLabel] = useState('');
  const [remoteKey, setRemoteKey] = useState('');
  const [remoteKeySaved, setRemoteKeySaved] = useState(false);
  const [encryptionAvailable, setEncryptionAvailable] = useState(true);
  const [editBaseUrl, setEditBaseUrl] = useState('');
  const [editModelName, setEditModelName] = useState('');
  const [modelsMsg, setModelsMsg] = useState('');
  const [voice, setVoice] = useState<{ ready: boolean; detail: string } | null>(null);
  /** Voice install used to run with no feedback at all in Settings: the
   *  install broadcasts progress on setup:progress but this page never
   *  subscribed, and the button had no error handling — so a multi-minute
   *  install (or its failure) looked like "clicking does nothing". */
  const [voiceBusy, setVoiceBusy] = useState(false);
  /** Live voice-install progress: detail text + MB fraction + step (1..4).
   *  A plain text line was not enough — the pip step takes several minutes
   *  with almost no output, so the install looked dead. The step indicator
   *  and "last update" ticker in VoiceInstallProgress show it is alive. */
  const [voiceProgress, setVoiceProgress] = useState<VoiceProgress | null>(null);
  const [voiceError, setVoiceError] = useState('');
  /** Path of setup-log.txt (persistent install log in the app data dir). */
  const [voiceLogPath, setVoiceLogPath] = useState('');
  const [voiceLogMsg, setVoiceLogMsg] = useState('');
  /** Read-aloud voice choice (Chinese huayan / English lessac), saved in settings. */
  const [ttsVoices, setTtsVoices] = useState<{ id: string; label: string }[]>([]);
  const [ttsVoice, setTtsVoice] = useState('zh_CN-huayan-medium');
  const [voiceTestBusy, setVoiceTestBusy] = useState(false);
  const [voiceTestMsg, setVoiceTestMsg] = useState('');
  const [ocr, setOcr] = useState<{ ready: boolean; detail: string } | null>(null);
  const [ocrBusy, setOcrBusy] = useState(false);
  const [selfCheck, setSelfCheck] = useState<{ ok: boolean; summary: string; items: { id: string; label: string; ok: boolean; detail: string; repair?: string }[] } | null>(null);
  const [retention, setRetention] = useState('60');
  const [cleanupMsg, setCleanupMsg] = useState('');
  /** Data folder (v0.2.31 Part C): where ZEN keeps its data,
   *  how big it is, and moving it to another disk. sizeBytes is null
   *  while the background size computation is still running (v0.2.32:
   *  the size is no longer computed synchronously when Settings
   *  opens). */
  const [dataInfo, setDataInfo] = useState<{ output?:{folder:string;sizeBytes:number;freeBytes:number|null}; resources?:{ollamaStorage?:{folder?:string;status:string;models?:number};root?:string;canChooseDrive?:boolean;legacy:string[];sizeBytes:number|null;freeBytes:number|null}; path: string; sizeBytes: number | null; defaultPath: string; suggestedPath: string; freeBytes: number | null } | null>(null);
  const [dataMoveBusy, setDataMoveBusy] = useState(false);
  const [dataMoveProgress, setDataMoveProgress] = useState<{ copiedBytes: number; totalBytes: number; currentFile: string } | null>(null);
  const [dataMoveMsg, setDataMoveMsg] = useState('');
  const [projects, setProjects] = useState<Project[]>([]);
  const [selectedProject, setSelectedProject] = useState('');
  const [perms, setPerms] = useState('');
  const [remoteEnabled, setRemoteEnabled] = useState(false);
  /** Microsoft Client ID for the Outlook/Hotmail sign-in (a public ID, not a secret). */
  const [msClientId, setMsClientId] = useState('');
  const [msClientIdMsg, setMsClientIdMsg] = useState('');
  const [remoteStatus, setRemoteStatus] = useState<{ running: boolean; port: number; lanIp: string; tailscaleIp: string; error?: string } | null>(null);
  const [tailscale, setTailscale] = useState<{ installed: boolean; loggedIn: boolean; ip: string; hostname: string; detail: string } | null>(null);
  const [pairing, setPairing] = useState<{ code: string; qrDataUrl: string; expiresAt: string; lanIp: string; tailscaleIp: string; port: number } | null>(null);
  const [devices, setDevices] = useState<{ id: string; name: string; createdAt: string; lastSeenAt: string | null }[]>([]);
  const [tsBusy, setTsBusy] = useState(false);
  const [tsMsg, setTsMsg] = useState('');
  /** First-run hardware survey (v0.2.25): OS / CPU / RAM / GPU / disks and
   *  the recommended chat model. Loaded from storage on mount; the
   *  "Re-check my computer" button runs a fresh survey. */
  const [survey, setSurvey] = useState<HardwareSurvey | null>(null);
  const [surveyBusy, setSurveyBusy] = useState(false);
  const [surveyMsg, setSurveyMsg] = useState('');
  /** Scheduled jobs (v0.2.28): created in chat, listed and managed here. */
  const [jobs, setJobs] = useState<ScheduledJob[]>([]);
  const [jobsMsg, setJobsMsg] = useState('');
  /** Background running: tray + start-with-Windows (v0.2.28). Jobs only
   *  run while the app is running, so these two switches decide whether
   *  a morning scan actually happens. */
  const [trayEnabled, setTrayEnabled] = useState(false);
  const [loginItem, setLoginItem] = useState(false);
  const [bgBusy, setBgBusy] = useState(false);
  /** Running app version (v0.2.35, F): shown in the About card so a
   *  stale install is visible at a glance — the version was nowhere
   *  in the UI before, so a screenshot could not say which build was
   *  actually running. */
  const [appVersion, setAppVersion] = useState('');
  /** WeChat gateway (v0.2.38): QR login, connection status, allowlist
   *  (who may get replies), and a test message box. */
  const [wechat, setWechat] = useState<WeChatStatusResponse | null>(null);
  const [wechatQr, setWechatQr] = useState('');
  const [wechatLoginBusy, setWechatLoginBusy] = useState(false);
  const [wechatVerifyCode, setWechatVerifyCode] = useState('');
  const [wechatMsg, setWechatMsg] = useState('');
  const [wechatTestTo, setWechatTestTo] = useState('');
  const [wechatTestText, setWechatTestText] = useState('');
  const [wechatTestMsg, setWechatTestMsg] = useState('');

  /** One IPC call, guarded: a single failing call must never poison
   *  the rest of the page or leave null in a list state (v0.2.32 —
   *  the blank Settings page). Returns the fallback when the call
   *  rejects or resolves with null/undefined. The fallback's type is
   *  the result type — pass null for a nullable state. */
  const safe = async <T,>(call: () => Promise<unknown>, fallback: T): Promise<T> => {
    try {
      const value = await call();
      return value === null || value === undefined ? fallback : (value as T);
    } catch {
      return fallback;
    }
  };

  /** A list state must always be an array of real items: an IPC call
   *  resolving with null (or a non-array, or an array with null
   *  items) would make the next .map in the render throw and unmount
   *  the whole app. */
  const asArray = <T,>(value: unknown): T[] =>
    (Array.isArray(value) ? value.filter((x) => x !== null && x !== undefined) : []) as T[];

  const refreshModels = async () => {
    const ml = await safe(
      () => window.agent.models.list(),
      null as unknown as { entries: ModelEntry[]; selectedId: string; presets: RemotePreset[] },
    );
    if (!ml || !Array.isArray(ml.entries)) {
      setModelEntries([]);
      setRemotePresets([]);
      return null;
    }
    const entries = ml.entries.filter((e) => e && typeof e === 'object' && typeof e.id === 'string');
    setModelEntries(entries);
    setSelectedModelId(typeof ml.selectedId === 'string' ? ml.selectedId : '');
    setRemotePresets(asArray<RemotePreset>(ml.presets));
    setEncryptionAvailable(await safe(() => window.agent.models.encryptionAvailable(), true));
    const sel = entries.find((e) => e.id === ml.selectedId);
    if (sel?.kind === 'remote') {
      setEditBaseUrl(sel.baseUrl ?? '');
      setEditModelName(sel.modelName ?? '');
      setRemoteKeySaved(await safe(() => window.agent.models.hasApiKey(sel.id), false));
    } else {
      setRemoteKeySaved(false);
    }
    // The sidebar shows the selected model under the avatar (v0.2.24) —
    // tell the app whenever the selection may have changed, so the line
    // updates live. Refreshing on mount reports the same entry the app
    // already loaded, which is harmless.
    onModelChanged?.(sel ?? null);
    return ml;
  };

  const load = async () => {
    setFrontDesk(await safe(()=>window.agent.settings.get('orchestrator-model','automatic'),'automatic'));
    setSearchProvider(await safe(()=>window.agent.settings.get('search-provider','auto'),'auto'));
    setTheme(parseTheme(await safe(() => window.agent.settings.get('theme', 'dark'), 'dark')));
    setAvatarUrl(await safe(() => window.agent.avatar.get(), null));
    setOllama(await safe(() => window.agent.settings.ollamaStatus(), null));
    setVoice(await safe(() => window.agent.voice.status(), null));
    setRetention(await safe(() => window.agent.settings.get('attachmentRetentionDays', '60'), '60'));
    await refreshModels();
    setCatalog(asArray<ModelCatalogEntry>(await safe(() => window.agent.models.catalog(), [])));
    const voices = asArray<{ id: string; label: string }>(await safe(() => window.agent.voice.voices(), []));
    setTtsVoices(voices);
    const savedVoice = await safe(() => window.agent.settings.get('tts_voice', 'zh_CN-huayan-medium'), 'zh_CN-huayan-medium');
    setTtsVoice(voices.some((v) => v && v.id === savedVoice) ? savedVoice : 'zh_CN-huayan-medium');
    const s = await safe(() => window.agent.setup.getStatus(), null) as { ocr?: { ready: boolean; detail: string }; selfCheck?: typeof selfCheck } | null;
    if (s?.ocr) setOcr(s.ocr);
    if (s?.selfCheck) setSelfCheck(s.selfCheck);
    setRemoteEnabled((await safe(() => window.agent.settings.get('remoteEnabled', 'false'), 'false')) === 'true');
    setMsClientId(await safe(() => window.agent.settings.get('ms_client_id', ''), ''));
    const storedSurvey = await safe(() => window.agent.setup.getHardwareSurvey(), null);
    if (storedSurvey && typeof storedSurvey === 'object') setSurvey(storedSurvey as HardwareSurvey);
    setRemoteStatus(await safe(() => window.agent.remote.status(), null));
    setTailscale(await safe(() => window.agent.remote.tailscale(), null));
    setDevices(asArray<{ id: string; name: string; createdAt: string; lastSeenAt: string | null }>(await safe(() => window.agent.remote.devices(), [])));
    setDataInfo(await safe(() => window.agent.data.info(), null));
    setVoiceLogPath(await safe(() => window.agent.setup.getLogPath(), ''));
    const ps = asArray<Project>(await safe(() => window.agent.projects.list(), []));
    setProjects(ps);
    if (ps.length > 0 && !selectedProject) {
      setSelectedProject(ps[0].id);
      setPerms(JSON.stringify(ps[0].permissions ?? {}, null, 2));
    }
    setJobs(asArray<ScheduledJob>(await safe(() => window.agent.scheduledJobs.list(), [])));
    setTrayEnabled(await safe(() => window.agent.app.getTray(), false));
    setLoginItem(await safe(() => window.agent.app.getLoginItem(), false));
    setAppVersion(await safe(() => window.agent.app.version(), ''));
    await refreshWeChat();
  };

  /** WeChat gateway (v0.2.38): status + allowlist from the main process. */
  const refreshWeChat = async () => {
    const res = await safe(() => window.agent.wechat.status(), null);
    if (res && typeof res === 'object') setWechat(res as WeChatStatusResponse);
  };

  const startWeChatLogin = async () => {
    setWechatMsg('');
    setWechatLoginBusy(true);
    try {
      const res = await safe(
        () => window.agent.wechat.startLogin(),
        null as unknown as { qrUrl?: string; qrDataUrl?: string; sessionKey?: string; alreadyConnected?: boolean },
      );
      if (res?.alreadyConnected) {
        setWechatMsg('WeChat is already connected.');
      } else if (res?.qrDataUrl) {
        setWechatQr(res.qrDataUrl);
        setWechatMsg('Scan the QR code with WeChat on your phone.');
      } else {
        setWechatMsg('Could not get a QR code — check your internet connection and try again.');
      }
      await refreshWeChat();
    } finally {
      setWechatLoginBusy(false);
    }
  };

  const submitWeChatVerifyCode = async () => {
    const code = wechatVerifyCode.trim();
    if (!code) return;
    const ok = await safe(() => window.agent.wechat.submitVerifyCode(code), false);
    setWechatMsg(ok ? 'Code sent — waiting for WeChat…' : 'That code was not accepted. Try again.');
    await refreshWeChat();
  };

  const setWeChatSender = async (senderId: string, action: 'approve' | 'deny' | 'remove') => {
    if (action === 'approve') await safe(() => window.agent.wechat.approveSender(senderId), false);
    else if (action === 'deny') await safe(() => window.agent.wechat.denySender(senderId), false);
    else await safe(() => window.agent.wechat.removeSender(senderId), false);
    await refreshWeChat();
  };

  const logoutWeChat = async () => {
    await safe(() => window.agent.wechat.logout(), false);
    setWechatQr('');
    await refreshWeChat();
  };

  const sendWeChatTest = async () => {
    const to = wechatTestTo.trim();
    const text = wechatTestText.trim();
    if (!to || !text) {
      setWechatTestMsg('Pick a sender and type a message first.');
      return;
    }
    const res = await safe(
      () => window.agent.wechat.send(to, text),
      null as unknown as { ok: boolean; error?: string },
    );
    setWechatTestMsg(res?.ok ? 'Message sent.' : `Could not send: ${res?.error ?? 'unknown error'}`);
    if (res?.ok) setWechatTestText('');
  };

  useEffect(() => { load().catch(() => undefined); }, []);

  /** WeChat status pushes from the main process (login finished,
   *  reconnect, session expired) and a new sender waiting for
   *  approval — refresh the whole card (status + account + allowlist)
   *  without reloading Settings. A status-only patch would leave the
   *  account and the auto-approved owner invisible after login. */
  useEffect(() => {
    const offStatus = window.agent.wechat.onStatus(() => { void refreshWeChat(); });
    const offPending = window.agent.wechat.onPendingSender(() => { void refreshWeChat(); });
    return () => { offStatus(); offPending(); };
  }, []);

  /** While a QR login is in progress, poll the login state so the
   *  page moves from "waiting" to "connected" (or to the
   *  verify-code step) without reloading Settings. */
  useEffect(() => {
    if (!wechat || (wechat.login.phase !== 'waiting' && wechat.login.phase !== 'scanning' && wechat.login.phase !== 'verify-needed')) return undefined;
    const timer = window.setInterval(() => { void refreshWeChat(); }, 2000);
    return () => window.clearInterval(timer);
  }, [wechat?.login.phase]);

  /** Human size for the data folder ("6.5 GB", "840 MB"). */
  const formatDataSize = (bytes: number): string => {
    if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
    if (bytes >= 1024 ** 2) return `${Math.round(bytes / 1024 ** 2)} MB`;
    return `${Math.round(bytes / 1024)} KB`;
  };

  /** Move the data folder (v0.2.31 Part C): pick a folder, confirm,
   *  and let the app copy, verify and restart itself. The move call
   *  may never resolve — the app restarts on success — so a rejection
   *  after the restart starts is not an error. */
  const moveDataFolder = async (): Promise<void> => {
    if (dataMoveBusy) return;
    setDataMoveMsg('');
    const target = await window.agent.data.pickFolder();
    if (!target) return;
    if (dataInfo && !window.confirm(
      `Move ${dataInfo.sizeBytes !== null ? formatDataSize(dataInfo.sizeBytes) : 'an unknown amount'} of ZEN data from\n${dataInfo.path}\nto\n${target}?\n\nZEN copies private data into a new ZEN Private subfolder on Windows, verifies it and restarts. The old folder is retained.`,
    )) return;
    setDataMoveBusy(true);
    setDataMoveProgress(null);
    try {
      const result = await window.agent.data.move(target);
      if (!result.ok) {
        setDataMoveMsg(result.error ?? 'The move failed. Your data is still where it was.');
      } else {
        setDataMoveMsg('Moving — ZEN is restarting…');
      }
    } catch {
      // The app restarts on a successful move, which closes the IPC
      // channel before the call resolves — that is the success path.
      setDataMoveMsg('The connection closed before ZEN confirmed the move. Check the saved location after restarting.');
    } finally {
      setDataMoveBusy(false);
    }
  };

  useEffect(() => {
    const off = window.agent.data.onMoveProgress((p) => setDataMoveProgress(p));
    return off;
  }, []);

  useEffect(() => {
    // v0.2.32: the data-folder size is computed in the background —
    // the first info() may report sizeBytes null ("calculating"), and
    // this event carries the real values when they land.
    const off = window.agent.data.onInfoUpdated((info) => setDataInfo(info));
    return off;
  }, []);

  useEffect(() => {
    const off = window.agent.setup.onProgress((p) => {
      const prog = p as { stage?: string; detail?: string; progress?: number | null; step?: number; totalSteps?: number };
      if (prog?.stage === 'voice') {
        setVoiceProgress({
          detail: prog.detail ?? 'Installing voice engine…',
          fraction: typeof prog.progress === 'number' ? prog.progress : null,
          step: prog.step,
          totalSteps: prog.totalSteps,
          updatedAt: Date.now(),
        });
      } else if (prog?.stage === 'model') {
        // A model pull broadcasts progress here; previously nothing on this
        // page subscribed to stage 'model', so a multi-minute pull of a
        // ~9 GB model looked like clicking did nothing.
        setModelProgress({
          detail: prog.detail ?? 'Pulling model…',
          fraction: typeof prog.progress === 'number' ? prog.progress : null,
        });
      }
    });
    return off;
  }, []);

  useEffect(() => {
    const p = projects.find((x) => x.id === selectedProject);
    if (p) setPerms(JSON.stringify(p.permissions ?? {}, null, 2));
  }, [selectedProject]);

  const showModelsError = (e: unknown) => {
    setModelsMsg(e instanceof Error ? e.message : String(e));
  };

  const selectModelEntry = async (id: string) => {
    setModelsMsg('');
    try {
      await window.agent.models.select(id);
      await refreshModels();
    } catch (e) {
      showModelsError(e);
    }
  };

  const addLocalModel = async (tag?: string) => {
    setModelsMsg('');
    try {
      const entry = await window.agent.models.addLocal(tag ?? newLocalTag);
      setNewLocalTag('');
      setModelsMsg(`Added local model ${entry.label}.`);
      await refreshModels();
    } catch (e) {
      showModelsError(e);
    }
  };

  /** Download any Ollama model, then add it to the list and select it.
   *  Unlike addLocalModel (which only registers a tag that is already
   *  installed), this pulls the model first, so no Ollama command line is
   *  needed — and selecting it right away matches `ollama run`, which pulls
   *  a missing model on demand and then runs it. Progress shows live in the
   *  row (or under the free-text input) via the setup:progress subscription. */
  const downloadLocalModel = async (tag?: string) => {
    const clean = (tag ?? newLocalTag).trim();
    if (!clean) {
      setModelsMsg('Enter an Ollama model tag, e.g. qwen3:14b.');
      return;
    }
    setModelsMsg(`Downloading ${clean}… this can take a few minutes for large models.`);
    setDownloadingTag(clean);
    setModelProgress({ detail: 'Starting download…', fraction: null });
    try {
      await window.agent.setup.pullModel(clean);
      const entry = await window.agent.models.addLocal(clean);
      await window.agent.models.select(entry.id);
      setNewLocalTag('');
      setModelsMsg(`Downloaded and selected local model ${entry.label}.`);
      setOllama((await window.agent.settings.ollamaStatus()) as { available: boolean; models: string[] });
      await refreshModels();
    } catch (e) {
      showModelsError(e);
    } finally {
      setDownloadingTag(null);
      setModelProgress(null);
    }
  };

  /** Whether an Ollama tag is installed. Ollama's /api/tags sometimes reports
   *  'qwen3:8b:latest' for tag 'qwen3:8b', so an exact match or a ':…' suffix
   *  both count — the same rule pullModel uses to verify a pull. */
  const isTagInstalled = (tag: string): boolean =>
    (ollama?.models ?? []).some((m) => m === tag || m.startsWith(`${tag}:`));

  /** Select a catalog model that is already installed. Adds it to the model
   *  list first when it is not there yet (addLocal is idempotent). */
  const selectCatalogModel = async (tag: string) => {
    setModelsMsg('');
    try {
      const entry = await window.agent.models.addLocal(tag);
      await window.agent.models.select(entry.id);
      await refreshModels();
    } catch (e) {
      showModelsError(e);
    }
  };

  const addRemoteModel = async () => {
    setModelsMsg('');
    try {
      const entry = await window.agent.models.addRemote({
        label: newRemoteLabel,
        preset: newRemotePreset,
        baseUrl: newRemoteBaseUrl,
        modelName: newRemoteModelName,
      });
      setNewRemoteModelName('');
      setNewRemoteLabel('');
      setModelsMsg(`Added remote model ${entry.label}. Select it to add your API key.`);
      await refreshModels();
    } catch (e) {
      showModelsError(e);
    }
  };

  const removeModelEntry = async (id: string) => {
    setModelsMsg('');
    try {
      await window.agent.models.remove(id);
      await refreshModels();
    } catch (e) {
      showModelsError(e);
    }
  };

  const saveRemoteKey = async () => {
    setModelsMsg('');
    try {
      await window.agent.models.setApiKey(selectedModelId, remoteKey);
      setRemoteKey('');
      setRemoteKeySaved(true);
      setModelsMsg('API key saved (encrypted with the OS credential store).');
    } catch (e) {
      showModelsError(e);
    }
  };

  const saveRemoteConfig = async () => {
    setModelsMsg('');
    try {
      await window.agent.models.updateRemote(selectedModelId, { baseUrl: editBaseUrl, modelName: editModelName });
      setModelsMsg('Remote model updated.');
      await refreshModels();
    } catch (e) {
      showModelsError(e);
    }
  };

  const changeRemotePreset = (presetId: string) => {
    setNewRemotePreset(presetId);
    const preset = remotePresets.find((p) => p.id === presetId);
    setNewRemoteBaseUrl(preset?.baseUrl ?? '');
  };

  const changeTheme = async (value: Theme) => {
    setTheme(value);
    await saveTheme(value);
  };

  /** Read a picked image file and store it as the assistant avatar. */
  const pickAvatar = async (file: File | undefined) => {
    if (!file) return;
    setAvatarMsg('');
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      const [header, base64] = dataUrl.split(',');
      const mimeType = /^data:([^;]+);base64$/.exec(header ?? '')?.[1] ?? '';
      const url = await window.agent.avatar.set({ base64: base64 ?? '', mimeType });
      setAvatarUrl(url);
      onAvatarChanged(url);
      setAvatarMsg('Avatar updated.');
    } catch (e) {
      // Strip the IPC wrapper so the user sees the plain reason.
      const raw = e instanceof Error ? e.message : String(e);
      setAvatarMsg(raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      if (avatarInputRef.current) avatarInputRef.current.value = '';
    }
  };

  const removeAvatar = async () => {
    await window.agent.avatar.clear();
    setAvatarUrl(null);
    onAvatarChanged(null);
    setAvatarMsg('Avatar removed — showing the default mark.');
  };

  const saveTtsVoice = async (id: string) => {
    setTtsVoice(id);
    await window.agent.settings.set('tts_voice', id);
  };

  /** Speak a short sample in the picked voice so the user can hear it before
   *  choosing. The sample text is spoken audio in the voice's own language,
   *  not a UI string. The first play of a voice downloads its model files
   *  on demand (a few MB), so the button stays busy until the audio ends. */
  const testVoice = async () => {
    setVoiceTestBusy(true);
    setVoiceTestMsg('Playing sample…');
    try {
      const sample = ttsVoice.startsWith('en_')
        ? "Hello, I'm ZEN, your local assistant."
        : '\u4f60\u597d，\u6211\u662f ZEN，\u4f60\u7684\u672c\u5730\u52a9\u624b。';
      const dataUrl = await window.agent.voice.speak(sample, ttsVoice);
      if (!dataUrl) throw new Error('The voice engine returned no audio.');
      const audio = new Audio(dataUrl);
      await new Promise<void>((resolve, reject) => {
        audio.onended = () => resolve();
        audio.onerror = () => reject(new Error('Could not play the sample audio.'));
        void audio.play().catch(reject);
      });
      setVoiceTestMsg('Sample played.');
    } catch (e) {
      setVoiceTestMsg(`Could not play the sample: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setVoiceTestBusy(false);
    }
  };

  const saveRetention = async (value: string) => {
    setRetention(value);
    await window.agent.settings.set('attachmentRetentionDays', value);
  };

  const cleanupNow = async () => {
    setCleanupMsg('');
    const res = (await window.agent.attachments.cleanupNow()) as { deleted: number; freedBytes: number; skipped: boolean };
    setCleanupMsg(
      res.skipped
        ? 'Retention is set to Never, so nothing was deleted.'
        : res.deleted === 0
          ? 'Nothing to delete — no cached attachments are past the retention period.'
          : `Deleted ${res.deleted} cached attachment file(s), freed ${(res.freedBytes / 1024).toFixed(0)} KB.`,
    );
  };

  const installOcr = async () => {
    setOcrBusy(true);
    try {
      await window.agent.setup.installOcr();
      const s = (await window.agent.setup.getStatus()) as { ocr?: { ready: boolean; detail: string } };
      if (s.ocr) setOcr(s.ocr);
    } catch (e) {
      setOcr({ ready: false, detail: e instanceof Error ? e.message : String(e) });
    }
    setOcrBusy(false);
  };

  const newPairing = async () => {
    setPairing((await window.agent.remote.pairing()) as { code: string; qrDataUrl: string; expiresAt: string; lanIp: string; tailscaleIp: string; port: number });
  };

  const toggleRemote = async (enabled: boolean) => {
    setRemoteEnabled(enabled);
    setRemoteStatus((await window.agent.remote.setEnabled(enabled)) as { running: boolean; port: number; lanIp: string; tailscaleIp: string; error?: string });
  };

  const installTs = async () => {
    setTsBusy(true);
    setTsMsg('');
    try {
      setTsMsg(await window.agent.remote.installTailscale());
    } catch (e) {
      setTsMsg(e instanceof Error ? e.message : String(e));
    }
    setTsBusy(false);
    setTailscale((await window.agent.remote.tailscale()) as { installed: boolean; loggedIn: boolean; ip: string; hostname: string; detail: string });
  };

  const revokeDevice = async (id: string) => {
    await window.agent.remote.revoke(id);
    setDevices((await window.agent.remote.devices()) as { id: string; name: string; createdAt: string; lastSeenAt: string | null }[]);
  };

  const savePerms = async () => {
    try {
      const parsed = JSON.parse(perms) as Record<string, unknown>;
      await window.agent.projects.update(selectedProject, { permissions: parsed });
    } catch {
      // Invalid JSON; ignore.
    }
  };

  const selectedEntry = modelEntries.find((e) => e.id === selectedModelId) ?? null;
  const installedNotListed = (ollama?.models ?? []).filter(
    (tag) => !modelEntries.some((e) => e.kind === 'local' && e.ollamaTag === tag),
  );

  /** Most video memory on any surveyed GPU, in GB, or null when the survey
   *  has not run or no GPU reported VRAM. */
  const surveyVramGb: number | null = survey
    ? (() => {
        const known = (survey.gpus ?? []).map((g) => g?.vramBytes).filter((v): v is number => typeof v === 'number');
        return known.length > 0 ? Math.max(...known) / 1024 ** 3 : null;
      })()
    : null;
  /** Does the selected local model fit this PC? 'unknown' when the survey
   *  has not run, the model is remote, or the catalog does not know the
   *  tag — an unknown must never warn the user. */
  const selectedFit: 'fits' | 'too-big' | 'unknown' = (() => {
    if (!survey || !selectedEntry || selectedEntry.kind !== 'local') return 'unknown';
    const catalogEntry = catalog.find((c) => c.tag === selectedEntry.ollamaTag);
    if (!catalogEntry || surveyVramGb === null) return 'unknown';
    return catalogEntry.vramGb <= surveyVramGb ? 'fits' : 'too-big';
  })();

  /** Scheduled jobs (v0.2.28): refresh / pause / resume / delete /
   *  run now. Jobs are created in chat; this card only manages them. */
  const refreshJobs = async () => {
    setJobs(await window.agent.scheduledJobs.list());
  };

  const toggleJobActive = async (job: ScheduledJob) => {
    setJobsMsg('');
    try {
      await window.agent.scheduledJobs.setActive(job.id, !job.active);
      await refreshJobs();
    } catch (e) {
      setJobsMsg(`Could not update the job: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const deleteJob = async (job: ScheduledJob) => {
    setJobsMsg('');
    try {
      await window.agent.scheduledJobs.remove(job.id);
      await refreshJobs();
    } catch (e) {
      setJobsMsg(`Could not delete the job: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const runJobNow = async (job: ScheduledJob) => {
    setJobsMsg(`Running "${job.name}"…`);
    try {
      await window.agent.scheduledJobs.runNow(job.id);
      setJobsMsg(`"${job.name}" finished — see the "Scheduled jobs" chat for the result.`);
      await refreshJobs();
    } catch (e) {
      setJobsMsg(`Could not run the job: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const toggleTray = async (enabled: boolean) => {
    setBgBusy(true);
    try {
      setTrayEnabled(await window.agent.app.setTray(enabled));
    } catch (e) {
      setJobsMsg(`Could not change background running: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBgBusy(false);
    }
  };

  const toggleLoginItem = async (enabled: boolean) => {
    setBgBusy(true);
    try {
      setLoginItem(await window.agent.app.setLoginItem(enabled));
    } catch (e) {
      setJobsMsg(`Could not change start with Windows: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBgBusy(false);
    }
  };

  /** Re-run the hardware survey now (Settings "Re-check my computer").
   *  Fast (a few seconds) and never downloads a model — it only checks. */
  const recheckSurvey = async () => {
    setSurveyBusy(true);
    setSurveyMsg('');
    try {
      const fresh = (await window.agent.setup.hardwareSurvey()) as HardwareSurvey;
      setSurvey(fresh);
      setSurveyMsg('Check complete — the full result is in the install log.');
    } catch (e) {
      setSurveyMsg(`The computer check failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setSurveyBusy(false);
    }
  };

  /** Switch to the survey's recommended model: select it when it is
   *  already installed, otherwise download it first (same flow as the
   *  catalog's "Download & select"). The user accepts explicitly — the
   *  app never downgrades the model on its own. */
  const switchToRecommended = async () => {
    if (!survey || !survey.recommendedModel) return;
    const tag = survey.recommendedModel;
    if (isTagInstalled(tag)) {
      await selectCatalogModel(tag);
    } else {
      await downloadLocalModel(tag);
    }
  };

  return (
    <div className="view">
      <h2>Settings</h2>
      <div className="card">
        <h3>Appearance</h3>
        <div className="field">
          <label>Theme</label>
          <div className="row">
            <button className={`btn ${theme === 'dark' ? 'primary' : ''}`} onClick={() => void changeTheme('dark')}>Dark</button>
            <button className={`btn ${theme === 'light' ? 'primary' : ''}`} onClick={() => void changeTheme('light')}>Light</button>
          </div>
          <p className="muted" style={{ margin: '6px 0 0' }}>Dark is the default. Your choice is remembered across restarts.</p>
        </div>
        <div className="field">
          <label>Assistant avatar</label>
          <div className="row">
            <Avatar imageUrl={avatarUrl} size={48} />
            <input
              ref={avatarInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              style={{ display: 'none' }}
              onChange={(e) => void pickAvatar(e.target.files?.[0])}
            />
            <button className="btn" onClick={() => avatarInputRef.current?.click()}>Change picture…</button>
            {avatarUrl && <button className="btn" onClick={() => void removeAvatar()}>Remove</button>}
          </div>
          <p className="muted" style={{ margin: '6px 0 0' }}>
            {avatarUrl
              ? 'Custom picture. Remove it to go back to the built-in robot.'
              : 'Built-in default (teal robot). Pick a PNG, JPG, WebP or animated GIF picture to use your own — large pictures are shrunk automatically.'}
          </p>
          {avatarMsg && <p className="muted">{avatarMsg}</p>}
        </div>
      </div>
      <div className="card">
        <h3>Chat</h3>
        <div className="field">
          <label htmlFor="thinking-switch">Thinking</label>
          <div className="row">
            <button
              id="thinking-switch"
              className={`btn ${thinkingEnabled ? 'primary' : ''}`}
              aria-pressed={thinkingEnabled}
              onClick={() => onThinkingChanged?.(!thinkingEnabled)}
            >
              {thinkingEnabled ? 'On' : 'Off'}
            </button>
            <span className="muted">{thinkingEnabled ? 'The model thinks step by step before answering hard questions.' : 'Off — the model answers directly, without a thinking pass.'}</span>
          </div>
          <p className="muted" style={{ margin: '6px 0 0' }}>
            Thinking is off by default: it is slow on the local graphics card. Turn it on when you want the model to work
            through hard, math or proof questions step by step — the trace panel shows thinking on/off for each turn.
            The same switch also sits in the chat composer, and both always show the same state.
            Your choice is remembered across restarts.
          </p>
        </div>
        <div className="field">
          <label htmlFor="front-desk-model">Front Desk model</label>
          <select id="front-desk-model" value={frontDesk} onChange={async e=>{
            const choice=e.currentTarget.value;
            await window.agent.settings.set('orchestrator-model',choice);
            setFrontDesk(choice);
          }}>
            <option value="automatic">Automatic — prefer the selected local chat model</option>
            {frontDesk!=='automatic' && !ollama?.models.includes(frontDesk) &&
              <option disabled value={frontDesk}>{frontDesk} (unavailable)</option>}
            {(ollama?.models??[]).filter(tag=>!/cloud/i.test(tag)).map(tag=>
              <option key={tag} value={tag}>{tag}</option>)}
          </select>
          <p className="muted">Handles direct answers and planning. Changing this leaves your chat model and Result Validator settings unchanged.</p>
          <label htmlFor="search-provider">Web search provider</label>
          <select id="search-provider" value={searchProvider} onChange={async e=>{
            const choice=e.currentTarget.value;
            await window.agent.settings.set('search-provider',choice);
            setSearchProvider(choice);
          }}>
            <option value="auto">Automatic — rotate Google, Bing, DuckDuckGo, Brave on block</option>
            <option value="google">Google first</option>
            <option value="bing">Bing first</option>
            <option value="duckduckgo">DuckDuckGo first</option>
            <option value="brave">Brave first</option>
            <option value="mojeek">Mojeek first</option>
          </select>
          <p className="muted">A blocked provider is skipped, never bypassed; shopping then opens retailer sites directly.</p>
        </div>
        <div className="field">
          <label htmlFor="verifier-switch">Result Validator (experimental)</label>
          <div className="row">
            <button
              id="verifier-switch"
              className={`btn ${verifierEnabled ? 'primary' : ''}`}
              aria-pressed={verifierEnabled}
              onClick={() => onVerifierChanged?.(!verifierEnabled)}
            >
              {verifierEnabled ? 'On' : 'Off'}
            </button>
            <span className="muted">{verifierEnabled ? 'Checks only the completed result against your request.' : 'Off — no semantic result validation.'}</span>
          </div>
          <p className="muted" style={{ margin: '6px 0 0' }}>
            Off by default. When enabled, an installed local model checks the completed result, not the plan or intermediate steps.
            Feedback appears in the trace and is available to the assistant for a follow-up. It never rewrites your reply or repeats an action.
            Incomplete evidence or oversized inputs are reported as uncertain. Permission and data integrity checks remain active.
            Your choice is remembered across restarts.
          </p>
        </div>
      </div>
      <div className="card">
        <h3>Your computer</h3>
        {survey ? (
          <>
            <p>
              {survey.os?.label ?? 'Unknown system'}, {survey.cpu?.model ?? 'Unknown CPU'} ({typeof survey.cpu?.cores === 'number' ? survey.cpu.cores : '?'} cores),{' '}
              {typeof survey.ramBytes === 'number' ? `${Math.round(survey.ramBytes / 1024 ** 3)} GB RAM.` : 'unknown RAM.'}
              {(survey.gpus ?? []).length === 0
                ? ' No graphics card detected.'
                : ` Graphics: ${(survey.gpus ?? []).map((g) => `${g?.name ?? 'Unknown graphics card'}${typeof g?.vramBytes === 'number' ? ` (${(g.vramBytes / 1024 ** 3).toFixed(1)} GB video memory)` : ''}`).join(', ')}.`}
              {survey.bestDisk && ` Most free space on ${survey.bestDisk}.`}
            </p>
            <p>
              Recommended chat model for this PC: <strong>{survey.recommendedModel ?? '—'}</strong> — {survey.recommendedReason ?? ''}
            </p>
            {selectedFit === 'too-big' && selectedEntry && (
              <p>
                <strong>Your selected model {selectedEntry.label} needs more video memory than this PC has</strong> — answers
                may be slow or fail. The recommended model for this PC is {survey.recommendedModel}.
                {' '}
                <button className="btn primary" disabled={surveyBusy} onClick={() => void switchToRecommended()}>
                  Switch to {survey.recommendedModel}
                </button>
              </p>
            )}
            <p className="muted">
              Checked {survey.surveyedAt ? new Date(survey.surveyedAt).toLocaleString() : 'at an unknown time'}. The full check (every disk, every GPU) is in the
              install log.
            </p>
          </>
        ) : (
          <p className="muted">
            This computer has not been checked yet. The check looks at the operating system, processor, memory,
            graphics card and disks, and picks the chat model that fits — it takes a few seconds and downloads nothing.
          </p>
        )}
        <div className="row">
          <button className="btn" disabled={surveyBusy} onClick={() => void recheckSurvey()}>
            {surveyBusy ? 'Checking your computer…' : 'Re-check my computer'}
          </button>
          <button className="btn" onClick={async () => {
            try {
              await window.agent.setup.openLog();
            } catch (e) {
              setSurveyMsg(`Could not open the install log: ${e instanceof Error ? e.message : String(e)}`);
            }
          }}>
            View install log
          </button>
        </div>
        {surveyMsg && <p className="muted">{surveyMsg}</p>}
      </div>
      <div className="card">
        <h3>Scheduled jobs</h3>
        <p className="muted">
          Ask in chat — “every morning 7am scan my mailbox” — and the job appears here. Jobs run while ZEN is open.
        </p>
        {jobs.length === 0 ? (
          <p className="muted">
            No scheduled jobs yet. Ask in chat, for example: “scan my mailbox every morning 7am for urgent mail”.
          </p>
        ) : (
          jobs.map((job) => (
            <div key={job.id} className="field">
              <div className="row">
                <strong>{job.name}</strong>
                <span className="muted">{job.schedule}</span>
              </div>
              <p className="muted" style={{ margin: '4px 0' }}>
                {job.active ? `Next run: ${job.nextRunAt ? new Date(job.nextRunAt).toLocaleString() : '—'}` : 'Paused'}
                {job.lastResult ? ` · Last run: ${job.lastResult}` : ''}
              </p>
              <div className="row">
                <button className="btn" onClick={() => void runJobNow(job)}>Run now</button>
                <button className="btn" onClick={() => void toggleJobActive(job)}>{job.active ? 'Pause' : 'Resume'}</button>
                <button className="btn" onClick={() => void deleteJob(job)}>Delete</button>
              </div>
            </div>
          ))
        )}
        {jobsMsg && <p className="muted">{jobsMsg}</p>}
        <div className="field">
          <label>Background running</label>
          <div className="row">
            <button
              className={`btn ${trayEnabled ? 'primary' : ''}`}
              aria-pressed={trayEnabled}
              disabled={bgBusy}
              onClick={() => void toggleTray(!trayEnabled)}
            >
              {trayEnabled ? 'On — stay in the tray' : 'Off'}
            </button>
            <span className="muted">Keep ZEN running in the tray when the window is closed, so scheduled jobs keep firing.</span>
          </div>
        </div>
        <div className="field">
          <label>Start with Windows</label>
          <div className="row">
            <button
              className={`btn ${loginItem ? 'primary' : ''}`}
              aria-pressed={loginItem}
              disabled={bgBusy}
              onClick={() => void toggleLoginItem(!loginItem)}
            >
              {loginItem ? 'On' : 'Off'}
            </button>
            <span className="muted">Start ZEN when Windows starts, so the morning scan happens even after a restart. Jobs cannot run while the PC is off.</span>
          </div>
        </div>
      </div>
      <div className="card">
        <h3>Models</h3>
        <p>
          {ollama === null ? 'Checking Ollama…' : ollama.available
            ? `Ollama is running. Installed models: ${(ollama.models ?? []).join(', ') || 'none'}.`
            : 'Ollama is not running. Start Ollama, or re-run the first-run setup.'}
        </p>
        <p className="muted">
          Pick which model answers your chats. Local models run on this PC (private, no API key).
          Remote models use your own API key with an OpenAI-compatible service.
          The default is local — remote is opt-in. Your pick applies to your next message.
        </p>
        <h4 style={{ marginTop: 12 }}>Recommended models for this PC{surveyVramGb !== null ? ` (${surveyVramGb.toFixed(1)} GB video memory)` : ''}</h4>
        <p className="muted">
          Pick one — a model that is not installed yet downloads first, then becomes the active model.
        </p>
        {catalog.map((c) => {
          const installed = isTagInstalled(c.tag);
          const entry = modelEntries.find((e) => e.kind === 'local' && e.ollamaTag === c.tag);
          const isSelected = entry?.id === selectedModelId;
          const isDownloading = downloadingTag === c.tag;
          return (
            <div key={c.tag} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--border)' }}>
              <div style={{ flex: 1 }}>
                <strong>{c.label}</strong>{' '}
                <span className="muted">{c.note}</span>
                {isDownloading && modelProgress && (
                  <ModelDownloadProgress detail={modelProgress.detail} fraction={modelProgress.fraction} />
                )}
              </div>
              {isDownloading ? (
                <button className="btn" disabled>Downloading…</button>
              ) : isSelected ? (
                <span><strong>Selected</strong></span>
              ) : installed ? (
                <button className="btn" onClick={() => void selectCatalogModel(c.tag)}>Select</button>
              ) : (
                <button className="btn primary" disabled={downloadingTag !== null} onClick={() => void downloadLocalModel(c.tag)}>
                  Download &amp; select
                </button>
              )}
            </div>
          );
        })}
        <h4 style={{ marginTop: 16 }}>All models</h4>
        {modelEntries.map((entry) => (
          <div key={entry.id} style={{ display: 'flex', gap: 8, alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--border)' }}>
            <div style={{ flex: 1 }}>
              <strong>{entry.label}</strong>{' '}
              <span className="muted">({entry.kind === 'local' ? 'Local' : 'Remote'})</span>
              <div className="muted">
                {entry.kind === 'local'
                  ? `Ollama · ${entry.ollamaTag ?? ''}`
                  : `Remote · ${entry.baseUrl ?? ''} · ${entry.modelName ?? ''}`}
              </div>
            </div>
            {entry.id === selectedModelId ? (
              <span><strong>Selected</strong></span>
            ) : (
              <button className="btn" onClick={() => void selectModelEntry(entry.id)}>Select</button>
            )}
            {entry.kind === 'local' && !(ollama?.models ?? []).includes(entry.ollamaTag ?? '') && (
              <button className="btn" disabled={downloadingTag === entry.ollamaTag} onClick={() => void downloadLocalModel(entry.ollamaTag)}>
                {downloadingTag === entry.ollamaTag ? 'Downloading…' : 'Download'}
              </button>
            )}
            <button className="btn" onClick={() => void removeModelEntry(entry.id)}>Remove</button>
          </div>
        ))}
        <div style={{ marginTop: 12 }}>
          <div className="field"><label>Download a local model (any Ollama tag)</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input value={newLocalTag} onChange={(e) => setNewLocalTag(e.target.value)} placeholder="qwen3:14b" style={{ flex: 1 }} />
              <button className="btn" disabled={downloadingTag !== null} onClick={() => void downloadLocalModel()}>
                {downloadingTag ? `Downloading ${downloadingTag}…` : 'Download model'}
              </button>
            </div>
            {downloadingTag && !catalog.some((c) => c.tag === downloadingTag) && modelProgress && (
              <ModelDownloadProgress detail={modelProgress.detail} fraction={modelProgress.fraction} />
            )}
          </div>
          {installedNotListed.length > 0 && (
            <p className="muted">
              Installed in Ollama but not listed:{' '}
              {installedNotListed.map((tag) => (
                <button key={tag} className="btn" style={{ margin: '2px 4px 2px 0' }} onClick={() => void addLocalModel(tag)}>
                  Add {tag}
                </button>
              ))}
            </p>
          )}
        </div>
        <div style={{ marginTop: 12 }}>
          <div className="field"><label>Add a remote model (OpenAI-compatible API)</label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <select value={newRemotePreset} onChange={(e) => changeRemotePreset(e.target.value)}>
                {remotePresets.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
              </select>
              <input
                value={newRemoteBaseUrl}
                onChange={(e) => setNewRemoteBaseUrl(e.target.value)}
                placeholder="https://api.openai.com/v1"
                disabled={newRemotePreset !== 'custom'}
                style={{ flex: 1, minWidth: 220 }}
              />
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <input value={newRemoteModelName} onChange={(e) => setNewRemoteModelName(e.target.value)} placeholder="Model name, e.g. gpt-4o" style={{ flex: 1 }} />
              <input value={newRemoteLabel} onChange={(e) => setNewRemoteLabel(e.target.value)} placeholder="Display name (optional)" style={{ flex: 1 }} />
              <button className="btn" onClick={() => void addRemoteModel()}>Add remote model</button>
            </div>
          </div>
          <p className="muted">Presets fill in the base URL for you. Choose Custom endpoint for any other OpenAI-compatible service (DeepSeek, OpenRouter, a self-hosted gateway).</p>
        </div>
        {selectedEntry?.kind === 'remote' && (
          <div style={{ marginTop: 12, borderTop: '1px solid var(--border)', paddingTop: 12 }}>
            <h4>Selected remote model: {selectedEntry.label}</h4>
            <div className="field"><label>Base URL</label>
              <input value={editBaseUrl} onChange={(e) => setEditBaseUrl(e.target.value)} style={{ width: '100%' }} />
            </div>
            <div className="field"><label>Model name</label>
              <input value={editModelName} onChange={(e) => setEditModelName(e.target.value)} style={{ width: '100%' }} />
            </div>
            <button className="btn" onClick={() => void saveRemoteConfig()}>Save remote settings</button>
            <div className="field" style={{ marginTop: 12 }}><label>API key</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input
                  type="password"
                  value={remoteKey}
                  onChange={(e) => setRemoteKey(e.target.value)}
                  placeholder={remoteKeySaved ? 'API key saved — enter a new one to replace it' : 'Paste your API key'}
                  style={{ flex: 1 }}
                  autoComplete="off"
                />
                <button className="btn primary" onClick={() => void saveRemoteKey()}>Save API key</button>
              </div>
            </div>
            <p className="muted">
              {remoteKeySaved ? 'API key: saved.' : 'API key: not set yet — chats with this model need one.'}
              {' '}Your key is encrypted with the OS credential store (Windows Credential Manager)
              and never stored as plain text. Remote models send your messages to the provider above.
            </p>
            {!encryptionAvailable && (
              <p><strong>OS encryption is not available on this machine, so an API key cannot be saved here.</strong></p>
            )}
          </div>
        )}
        <p className="muted">Default: qwen3:14b (about 9 GB VRAM) on a PC with 12 GB or more video memory. On smaller cards the first-run computer check picks a smaller model instead. Download any Ollama model here — no need to use the Ollama command line.</p>
      </div>
      <div className="card">
        <h3>Voice</h3>
        <p>{voice === null ? 'Checking…' : voice.detail}</p>
        <div className="field"><label>Read-aloud voice</label>
          <select value={ttsVoice} onChange={(e) => void saveTtsVoice(e.target.value)} disabled={ttsVoices.length === 0}>
            {ttsVoices.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
        </div>
        <p className="muted">Replies are read aloud in the voice that matches their language — Chinese replies use Huayan, English replies use Lessac — so English is never read with Chinese pronunciation. This choice is the voice used when the language of a reply is unclear.</p>
        {voice?.ready && (
          <>
            <button className="btn" disabled={voiceTestBusy} onClick={() => void testVoice()}>
              {voiceTestBusy ? 'Playing sample…' : 'Hear sample'}
            </button>
            {voiceTestMsg && <p className="muted">{voiceTestMsg}</p>}
          </>
        )}
        {!voice?.ready && (
          <>
            <button className="btn" disabled={voiceBusy} onClick={async () => {
              setVoiceBusy(true);
              setVoiceError('');
              setVoiceProgress({ detail: 'Starting voice install…', fraction: null, updatedAt: Date.now() });
              try {
                await window.agent.setup.installVoice();
                setVoiceProgress(null);
                await load();
              } catch (e) {
                setVoiceError(e instanceof Error ? e.message : String(e));
                setVoiceProgress(null);
              } finally {
                setVoiceBusy(false);
              }
            }}>
              {voiceBusy ? 'Installing voice engine…' : 'Install voice engine'}
            </button>
            <VoiceInstallProgress progress={voiceProgress} busy={voiceBusy} />
            {voiceError && <p style={{ color: '#dc2626' }}>Voice install failed: {voiceError} See the install log (View install log below) and send its last lines back for help.</p>}
          </>
        )}
        <div style={{ marginTop: 8 }}>
          <button className="btn" onClick={async () => {
            setVoiceLogMsg('');
            try {
              const p = await window.agent.setup.openLog();
              setVoiceLogMsg(`Log opened: ${p}`);
            } catch (e) {
              setVoiceLogMsg(`Could not open the install log: ${e instanceof Error ? e.message : String(e)}`);
            }
          }}>
            View install log
          </button>
          {voiceLogPath && <p className="muted" style={{ margin: '4px 0 0' }}>Install log: {voiceLogPath}</p>}
          {voiceLogMsg && <p className="muted" style={{ margin: '4px 0 0' }}>{voiceLogMsg}</p>}
        </div>
      </div>
      <div className="card">
        <h3>Phone access (companion app)</h3>
        <p className="muted">
          Pair your phone once at home by scanning the QR code. Afterwards the phone shows the same chats
          and gets a notification when a task finishes. Data stays on this PC. Away from home the phone
          reaches this PC over Tailscale — no fixed IP needed.
        </p>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '8px 0' }}>
          <input type="checkbox" checked={remoteEnabled} onChange={(e) => void toggleRemote(e.target.checked)} />
          <span>Enable phone access</span>
        </label>
        {remoteStatus && (
          <p>
            {remoteStatus.running
              ? `Phone-access server is running on port ${remoteStatus.port} (LAN ${remoteStatus.lanIp}).`
              : `Phone-access server is not running.${remoteStatus.error ? ` ${remoteStatus.error}` : ''}`}
          </p>
        )}
        <p>{tailscale === null ? 'Checking Tailscale…' : tailscale.detail}</p>
        {tailscale && !tailscale.installed && (
          <button className="btn" disabled={tsBusy} onClick={() => void installTs()}>
            {tsBusy ? 'Installing…' : 'Install Tailscale (for access away from home)'}
          </button>
        )}
        {tsMsg && <p>{tsMsg}</p>}
        <div style={{ marginTop: 12 }}>
          <button className="btn primary" onClick={() => void newPairing()}>Generate pairing code</button>
        </div>
        {pairing && (
          <div style={{ marginTop: 12 }}>
            <img src={pairing.qrDataUrl} alt="Pairing QR code" style={{ width: 200, height: 200 }} />
            <p>
              Pairing code: <strong>{pairing.code}</strong> (valid until{' '}
              {new Date(pairing.expiresAt).toLocaleTimeString()})
            </p>
            <p>
              PC address (for manual pairing on your phone):{' '}
              <strong>
                {pairing.lanIp}:{pairing.port}
              </strong>
              {pairing.tailscaleIp ? (
                <>
                  {' '}· Tailscale: <strong>{pairing.tailscaleIp}:{pairing.port}</strong>
                </>
              ) : (
                ' · Tailscale: not signed in yet'
              )}
            </p>
            <p className="muted">On your phone, open the companion app and scan this code while on the same Wi-Fi. If the camera cannot scan it, enter the code and the PC address above by hand instead.</p>
          </div>
        )}
        <h4 style={{ marginTop: 16 }}>Paired devices</h4>
        {devices.length === 0 ? (
          <p className="muted">No phones paired yet.</p>
        ) : (
          <ul>
            {devices.map((d) => (
              <li key={d.id}>
                {d.name} — paired {new Date(d.createdAt).toLocaleDateString()}
                {d.lastSeenAt ? `, last seen ${new Date(d.lastSeenAt).toLocaleString()}` : ', never connected'}{' '}
                <button className="btn" onClick={() => void revokeDevice(d.id)}>Revoke</button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="card">
        <h3>WeChat</h3>
        <p className="muted">
          Chat with ZEN from WeChat on your phone: scan the QR code once to sign in, then send ZEN a
          message from WeChat and it answers back. WeChat can only reach ZEN while this PC is on and ZEN
          is running. If the PC is off or asleep, messages wait until it is back.
        </p>
        <p>
          {wechat
            ? wechat.status.status === 'connected'
              ? `Connected${wechat.account ? ` — account ${wechat.account.accountId}` : ''}.`
              : `Status: ${wechat.status.status}${wechat.status.detail ? ` — ${wechat.status.detail}` : ''}`
            : 'Checking…'}
        </p>
        {wechat?.status.status !== 'connected' && (
          <button className="btn primary" disabled={wechatLoginBusy} onClick={() => void startWeChatLogin()}>
            {wechatLoginBusy ? 'Getting QR code…' : 'Connect WeChat'}
          </button>
        )}
        {wechat?.status.status === 'connected' && (
          <button className="btn" onClick={() => void logoutWeChat()}>Disconnect WeChat</button>
        )}
        {wechatQr && wechat?.status.status !== 'connected' && (
          <div style={{ marginTop: 12 }}>
            <img src={wechatQr} alt="WeChat login QR code" style={{ width: 200, height: 200 }} />
            <p className="muted">Open WeChat on your phone and scan this code to sign in.</p>
          </div>
        )}
        {wechat?.login.phase === 'verify-needed' && (
          <div style={{ marginTop: 12 }}>
            <p>WeChat asked for a verification code. Enter the code shown in WeChat:</p>
            <div className="field"><label>Verification code</label>
              <input value={wechatVerifyCode} onChange={(e) => setWechatVerifyCode(e.target.value)} placeholder="e.g. 123456" />
            </div>
            <button className="btn" onClick={() => void submitWeChatVerifyCode()}>Submit code</button>
          </div>
        )}
        {wechatMsg && <p>{wechatMsg}</p>}
        <h4 style={{ marginTop: 16 }}>Who can talk to ZEN</h4>
        <p className="muted">
          Only approved senders get replies. New senders wait for your approval — ZEN never answers a stranger
          as you. The account you signed in with is approved automatically.
        </p>
        {!wechat || wechat.senders.length === 0 ? (
          <p className="muted">No senders yet.</p>
        ) : (
          <ul>
            {wechat.senders.map((s) => (
              <li key={s.senderId}>
                {s.senderName || s.senderId} — {s.status}{' '}
                {s.status !== 'approved' && <button className="btn" onClick={() => void setWeChatSender(s.senderId, 'approve')}>Approve</button>}{' '}
                {s.status !== 'blocked' && <button className="btn" onClick={() => void setWeChatSender(s.senderId, 'deny')}>Block</button>}{' '}
                <button className="btn" onClick={() => void setWeChatSender(s.senderId, 'remove')}>Remove</button>
              </li>
            ))}
          </ul>
        )}
        {wechat?.status.status === 'connected' && wechat.senders.some((s) => s.status === 'approved') && (
          <div style={{ marginTop: 12 }}>
            <h4>Send a test message</h4>
            <div className="field"><label>To</label>
              <select value={wechatTestTo} onChange={(e) => setWechatTestTo(e.target.value)}>
                <option value="">Choose an approved sender…</option>
                {wechat.senders.filter((s) => s.status === 'approved').map((s) => (
                  <option key={s.senderId} value={s.senderId}>{s.senderName || s.senderId}</option>
                ))}
              </select>
            </div>
            <div className="field"><label>Message</label>
              <input value={wechatTestText} onChange={(e) => setWechatTestText(e.target.value)} placeholder="Hello from ZEN" />
            </div>
            <button className="btn" onClick={() => void sendWeChatTest()}>Send</button>
            {wechatTestMsg && <p>{wechatTestMsg}</p>}
          </div>
        )}
      </div>
      <div className="card">
        <h3>Email attachments</h3>
        <p className="muted">
          When the agent reads an email, it downloads the attachments (Word, PDF, Excel, images)
          to a temporary folder and reads their text — including printed text in images (OCR).
          Copies are deleted automatically after the retention period below, so they never pile
          up on disk. The original emails are never touched.
        </p>
        <div className="field"><label>Keep downloaded attachments for</label>
          <select value={retention} onChange={(e) => void saveRetention(e.target.value)}>
            <option value="30">30 days</option>
            <option value="60">60 days (default)</option>
            <option value="90">90 days</option>
            <option value="never">Never delete</option>
          </select>
        </div>
        <button className="btn" onClick={() => void cleanupNow()}>Clean up old attachments now</button>
        {cleanupMsg && <p>{cleanupMsg}</p>}
        <h4 style={{ marginTop: 16 }}>Image text recognition (OCR)</h4>
        <p>{ocr === null ? 'Checking…' : ocr.detail}</p>
        {!ocr?.ready && (
          <button className="btn" disabled={ocrBusy} onClick={() => void installOcr()}>
            {ocrBusy ? 'Downloading…' : 'Download OCR language data (English + Chinese, about 30 MB)'}
          </button>
        )}
        <p className="muted">Without this, Word, PDF and Excel attachments still work — only images need OCR data.</p>
        <h4 style={{ marginTop: 16 }}>Installation self-check</h4>
        <p>{selfCheck === null ? 'Checking…' : selfCheck.summary}</p>
        {selfCheck && !selfCheck.ok && (
          <ul>
            {selfCheck.items.filter((item) => !item.ok).map((item) => (
              <li key={item.id}><strong>{item.label}:</strong> {item.detail}{item.repair ? ` ${item.repair}` : ''}</li>
            ))}
          </ul>
        )}
      </div>
      <div className="card">
        <h3>Microsoft sign-in (Outlook / Hotmail)</h3>
        <p className="muted">
          Microsoft no longer accepts a password for mail apps, so Hotmail and Outlook accounts
          sign in with Microsoft instead. That needs a free app registration of your own — it
          takes a few minutes, once:
        </p>
        <ol className="muted">
          <li>Go to portal.azure.com and sign in with your Microsoft account.</li>
          <li>App registrations → New registration. Name: ZEN. Supported account types: “Personal Microsoft accounts only”.</li>
          <li>Authentication → Advanced settings → “Allow public client flows” → Yes, then Save.</li>
          <li>API permissions → Add a permission → APIs my organization uses → Office 365 Exchange Online → Delegated permissions → tick IMAP.AccessAsUser.All and SMTP.Send → Add permissions.</li>
          <li>Copy the “Application (client) ID” from the Overview page and paste it below.</li>
        </ol>
        <div className="field"><label>Microsoft Client ID (Application ID)</label>
          <input value={msClientId} onChange={(e) => setMsClientId(e.target.value)} placeholder="e.g. 12345678-90ab-cdef-1234-567890abcdef" />
        </div>
        <button className="btn" onClick={async () => { await window.agent.settings.set('ms_client_id', msClientId.trim()); setMsClientIdMsg('Saved. You can now use “Sign in with Microsoft” in the Email view.'); }}>Save Client ID</button>
        {msClientIdMsg && <p>{msClientIdMsg}</p>}
      </div>
      <div className="card">
        <h3>Shared Models &amp; Runtime</h3>
        <p className="muted">{dataInfo?.resources?.root ?? 'Resources are stored with your profile.'}</p>
        {dataInfo?.resources?.root && <p className="muted">
          {dataInfo.resources.sizeBytes!==null ? formatDataSize(dataInfo.resources.sizeBytes)+' used' : 'Calculating size…'}
          {dataInfo.resources.freeBytes!==null && ' · '+formatDataSize(dataInfo.resources.freeBytes)+' available'}
          {dataInfo.resources.legacy.length>0 && ' · Still in your profile — '+dataInfo.resources.legacy.join(', ')}
        </p>}
        <p className="muted">ZEN reuses these files across upgrades for this Windows account. Ollama manages its own models separately.</p>
        {dataInfo?.resources?.ollamaStorage && <p className="muted">
          Ollama models — {dataInfo.resources.ollamaStorage.folder ?? 'Location unverified'}
          {dataInfo.resources.ollamaStorage.status==='matched' && ' · Local files match the service inventory'}
          {dataInfo.resources.ollamaStorage.status==='configured' && ' · Configured path, no installed models to verify'}
        </p>}
        {dataInfo?.resources?.canChooseDrive && <button className="btn" disabled={dataMoveBusy} onClick={async()=>{
          setDataMoveBusy(true);setDataMoveMsg('');
          try{await window.agent.data.chooseResourceDrive();}
          catch(e){setDataMoveMsg(String(e));}
          finally{setDataMoveBusy(false);setDataMoveProgress(null);}
        }}>Change model drive…</button>}
        {dataInfo?.resources?.root && dataInfo.resources.legacy.some(group=>['image','voice','ocr'].includes(group)) &&
          <button className="btn" disabled={dataMoveBusy} onClick={async()=>{
            if(!window.confirm('Copy verified picture, voice and OCR models to '+dataInfo.resources?.root+'? Original files are retained. Recordings and private files stay in the profile.'))return;
            setDataMoveBusy(true);setDataMoveProgress(null);setDataMoveMsg('Checking installed models…');
            try{
              const count=await window.agent.data.separateModels();
              setDataMoveMsg(count?'Verified '+count+' model files in shared storage. Originals retained.':'No complete compatible model sets were available to transfer.');
              setDataInfo(await window.agent.data.info());
            }catch(e){setDataMoveMsg(String(e));}
            finally{setDataMoveBusy(false);setDataMoveProgress(null);}
          }}>Separate existing models…</button>}
        <h3>Private Data</h3>
        <p className="muted">
          {dataInfo
            ? `${dataInfo.path} — ${dataInfo.sizeBytes !== null ? `${formatDataSize(dataInfo.sizeBytes)} of data` : 'calculating size…'} (chats, attachments, recordings, settings and logs).`
            : 'Default application data folder.'}
        </p>
        <p className="muted">
          On Windows, ZEN creates a ZEN Private subfolder in the selected location, verifies the copy and restarts. The original stays in place for recovery.
        </p>
        {dataMoveProgress && dataMoveBusy && (
          <p>
            {dataMoveProgress.totalBytes > 0 ? `${Math.round((dataMoveProgress.copiedBytes / dataMoveProgress.totalBytes) * 100)}% — ` : ''}{dataMoveProgress.currentFile}
          </p>
        )}
        {dataMoveMsg && <p>{dataMoveMsg}</p>}
        <button className="btn" disabled={dataMoveBusy} onClick={() => void moveDataFolder()}>
          {dataMoveBusy ? 'Moving…' : 'Move data folder…'}
        </button>{' '}
        <button className="btn" onClick={() => window.agent.app.openDataFolder()}>Open data folder</button>
        <h3>Generated Output Files</h3>
        {dataInfo?.output && <p className="muted">{dataInfo.output.folder} · {formatDataSize(dataInfo.output.sizeBytes)} used
          {dataInfo.output.freeBytes!==null && ' · '+formatDataSize(dataInfo.output.freeBytes)+' available'}</p>}
        <button className="btn" onClick={async()=>{const error=await window.agent.data.openOutput();if(error)setDataMoveMsg(error);}}>Open output folder</button>
      </div>
      <ProfileSettings />
      <ConnectorsSettings />
      <McpSettings projects={projects} />
      <div className="card">
        <h3>Per-project permissions</h3>
        <div className="field"><label>Project</label>
          <select value={selectedProject} onChange={(e) => setSelectedProject(e.target.value)}>
            {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </div>
        <div className="field"><label>Permissions (JSON)</label>
          <textarea rows={10} value={perms} onChange={(e) => setPerms(e.target.value)} />
        </div>
        <p className="muted">
          allowedFolders limits which folders the agent may read/write in this project.
          canSendEmail, canBrowseWeb, canRunBrowser and canWriteFiles gate the matching tools.
          Outward actions still ask for approval every time.
        </p>
        <button className="btn primary" onClick={savePerms}>Save permissions</button>
      </div>
      <div className="card">
        <h3>Privacy</h3>
        <p className="muted">
          All data stays on this machine. No telemetry. No cloud LLM calls.
          The only network use is Ollama model downloads (setup), email (IMAP/SMTP),
          and web lookups you explicitly ask for.
        </p>
      </div>
      <div className="card">
        <h3>About</h3>
        <p className="muted">
          ZEN{appVersion ? ` v${appVersion}` : ''} — your local personal agent.
          Runs fully offline on this computer; the chat model, the picture model and your data never leave this machine.
        </p>
      </div>
    </div>
  );
}
