import React, { useEffect, useRef, useState } from 'react';
import Sidebar from './components/Sidebar';
import ChatView from './components/ChatView';
import SetupWizard from './components/SetupWizard';
import EmailView from './components/EmailView';
import CalendarView from './components/CalendarView';
import TasksView from './components/TasksView';
import MemoryView from './components/MemoryView';
import SettingsView from './components/SettingsView';
import ErrorBoundary from './components/ErrorBoundary';
import TodayView from './components/TodayView';
import { loadAndApplyTheme } from './theme';
import type { ConfirmRequest, ModelEntry } from '../../preload/preload.js';
import type { AvatarActivity } from './components/Avatar';
import { AVATAR_YAWN_IDLE_MS, AVATAR_YAWN_MS } from './components/avatar-state';

export type View = 'chat' | 'email' | 'calendar' | 'tasks' | 'memory' | 'settings' | 'today';

export default function App() {
  const [setupDone, setSetupDone] = useState<boolean | null>(null);
  const [view, setView] = useState<View>('chat');
  const [chatId, setChatId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [confirmQueue,setConfirmQueue]=useState<ConfirmRequest[]>([]);
  const confirmReq=confirmQueue[0];
  const [toast, setToast] = useState<string | null>(null);
  /** Custom avatar picture (data URL) or null for the built-in default. */
  const [avatarUrl, setAvatarUrl] = useState<string | null>(null);
  /** The assistant's current activity, reported by ChatView so the
   *  sidebar avatar can animate: idle, speaking (TTS / call answer),
   *  or listening (mic live) (v0.2.23). */
  const [avatarActivity, setAvatarActivity] = useState<AvatarActivity>('idle');
  const avatarActivityRef = useRef(avatarActivity);
  avatarActivityRef.current = avatarActivity;
  /** Shared mouth level (0 closed … 1 wide open), written by the speech
   *  amplitude driver in ChatView from the real TTS audio and read by
   *  the avatar's animation frame. A ref, not state, so lip-sync at
   *  ~60 fps never re-renders the app (v0.2.36). */
  const mouthLevelRef = useRef(0);
  /** Yawn state (v0.2.36): after a long idle the avatar yawns once,
   *  then goes back to idle. Driven by the timer below, not by ChatView. */
  const [yawning, setYawning] = useState(false);
  const yawningRef = useRef(false);
  const lastInteractRef = useRef(Date.now());
  /** The model selected in Settings → Models, shown under the avatar in
   *  the sidebar (v0.2.24). Null until the list loads. */
  const [modelEntry, setModelEntry] = useState<ModelEntry | null>(null);
  /** Thinking on/off (v0.2.24): one persisted setting, shared by the
   *  composer toggle (ChatView) and the Settings switch — both read
   *  this state and both write through changeThinking, so they are
   *  always in sync. Default off. */
  const [thinkingEnabled, setThinkingEnabled] = useState(false);

  const changeThinking = (value: boolean) => {
    setThinkingEnabled(value);
    void window.agent.settings.set('thinking-enabled', value ? 'true' : 'false');
  };

  /** Layer 2 verifier on/off (v0.2.41, Scope D): one persisted
   *  setting, like Thinking — the Settings switch is the only place
   *  it lives. Default off: the second pass roughly doubles reply
   *  time on the local graphics card. */
  const [verifierEnabled, setVerifierEnabled] = useState(false);

  const changeVerifier = (value: boolean) => {
    setVerifierEnabled(value);
    void window.agent.settings.set('result-validator-enabled', value ? 'true' : 'false');
  };

  useEffect(() => {
    // The theme is also applied in main.tsx before first paint; re-apply
    // here so a change made in Settings takes effect immediately.
    void loadAndApplyTheme();
    window.agent.avatar.get().then(setAvatarUrl).catch(() => undefined);
    // The avatar can also change from chat (the avatar_set tool) — the
    // main process broadcasts it, so the sidebar updates at once.
    const offAvatarChanged = window.agent.avatar.onChanged(setAvatarUrl);
    window.agent.models.list().then((ml) => {
      // v0.2.32: a null list is an empty list — never let it throw
      // here (ml.entries on null) and unmount the app at startup.
      setModelEntry(ml && Array.isArray(ml.entries) ? (ml.entries.find((e) => e.id === ml.selectedId) ?? null) : null);
    }).catch(() => undefined);
    window.agent.settings.get('thinking-enabled', 'false').then((v) => setThinkingEnabled(v === 'true')).catch(() => undefined);
    window.agent.settings.get('result-validator-enabled', 'false').then((v) => setVerifierEnabled(v === 'true')).catch(() => undefined);
    const readSetup = window.agent.setup.isComplete?.() ?? window.agent.setup.getStatus().then(s=>Boolean((s as {setupComplete?:boolean}).setupComplete));
    readSetup.then(setSetupDone).catch(() => setSetupDone(false));
    const offSettings = window.agent.settings.onChanged?.(() => {
      void loadAndApplyTheme();
      void window.agent.settings.get('thinking-enabled','false').then(v=>setThinkingEnabled(v==='true'));
      void window.agent.settings.get('result-validator-enabled','false').then(v=>setVerifierEnabled(v==='true'));
      void window.agent.models.list().then(ml=>setModelEntry(ml?.entries?.find(e=>e.id===ml.selectedId)??null));
    });
    const offConfirm = window.agent.agent.onConfirm(req=>setConfirmQueue(q=>[...q,req]));
    const offClosed=window.agent.agent.onConfirmClosed?.(id=>setConfirmQueue(q=>q.filter(r=>r.id!==id)));
    const offNotify = window.agent.agent.onNotify((title, body) => {
      setToast(`${title}: ${body}`);
      window.setTimeout(() => setToast(null), 6000);
    });
    return () => { offAvatarChanged(); offConfirm(); offClosed?.(); offNotify(); offSettings?.(); };
  }, []);

  useEffect(() => {
    // Yawn after a long idle (v0.2.36): any real input resets the clock,
    // and a yawn never fires while the assistant is doing something
    // (the activity check) or while one is already running. The
    // threshold is read from window.__zenYawnAfterMs on every
    // tick when set — the preview harness sets it short so the yawn can
    // be exercised without waiting three minutes; the app itself never
    // sets it, so production always uses AVATAR_YAWN_IDLE_MS.
    const bump = () => {
      lastInteractRef.current = Date.now();
      yawningRef.current = false;
      setYawning(false);
    };
    window.addEventListener('pointerdown', bump);
    window.addEventListener('keydown', bump);
    window.addEventListener('wheel', bump, { passive: true });
    const timer = window.setInterval(() => {
      if (yawningRef.current) return;
      if (avatarActivityRef.current !== 'idle') return;
      const yawnAfterMs =
        (window as unknown as { __zenYawnAfterMs?: number }).__zenYawnAfterMs ?? AVATAR_YAWN_IDLE_MS;
      if (Date.now() - lastInteractRef.current < yawnAfterMs) return;
      yawningRef.current = true;
      setYawning(true);
      window.setTimeout(() => {
        yawningRef.current = false;
        setYawning(false);
        lastInteractRef.current = Date.now();
      }, AVATAR_YAWN_MS);
    }, 10_000);
    return () => {
      window.removeEventListener('pointerdown', bump);
      window.removeEventListener('keydown', bump);
      window.removeEventListener('wheel', bump);
      window.clearInterval(timer);
    };
  }, []);

  if (setupDone === null) return <div className="empty">Loading…</div>;
  if (!setupDone) return <SetupWizard onDone={() => setSetupDone(true)} />;

  const openChat = (id: string | null, pid: string | null) => {
    setChatId(id);
    setProjectId(pid);
    setView('chat');
  };

  // Sidebar model line (v0.2.24): the tag for a local model (qwen3:14b),
  // the model name for a remote one — never the provider internals.
  const modelLabel = modelEntry
    ? (modelEntry.kind === 'local' ? (modelEntry.ollamaTag ?? modelEntry.label) : (modelEntry.modelName ?? modelEntry.label))
    : null;
  const modelRemote = modelEntry?.kind === 'remote';

  // The yawn overrides the reported activity while it runs (v0.2.36);
  // every other state comes from ChatView.
  const effectiveAvatarActivity: AvatarActivity = yawning ? 'yawning' : avatarActivity;

  return (
    <div className="app">
      <Sidebar
        view={view}
        onNavigate={(v) => setView(v)}
        selectedChatId={chatId}
        selectedProjectId={projectId}
        onOpenChat={openChat}
        avatarUrl={avatarUrl}
        avatarActivity={effectiveAvatarActivity}
        mouthLevelRef={mouthLevelRef}
        modelLabel={modelLabel}
        modelRemote={modelRemote}
      />
      <div className="main">
        {view === 'chat' && <ChatView chatId={chatId} projectId={projectId} onChatCreated={openChat} onNavigate={(v) => setView(v)} onAvatarActivity={setAvatarActivity} mouthLevelRef={mouthLevelRef} thinkingEnabled={thinkingEnabled} onThinkingChanged={changeThinking} />}
        {view === 'today' && <TodayView onNavigate={(v) => setView(v)} />}
        {view === 'email' && <EmailView />}
        {view === 'calendar' && <CalendarView />}
        {view === 'tasks' && <TasksView />}
        {view === 'memory' && <MemoryView />}
        {view === 'settings' && (
          <ErrorBoundary section="Settings" onReset={() => setView('chat')}>
            <SettingsView onAvatarChanged={setAvatarUrl} onModelChanged={setModelEntry} thinkingEnabled={thinkingEnabled} onThinkingChanged={changeThinking} verifierEnabled={verifierEnabled} onVerifierChanged={changeVerifier} />
          </ErrorBoundary>
        )}
      </div>
      {confirmReq && (
        <div className="modal-backdrop" key={confirmReq.id}>
          <div className="modal">
            <h3>Confirmation required</h3>
            <p>{confirmReq.summary}</p>
            <details><summary>Technical details (optional)</summary><pre>{JSON.stringify(confirmReq.details, null, 2)}</pre></details>
            <p className="muted">The agent will only proceed if you approve.</p>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => { window.agent.agent.confirm(confirmReq.id, false); }}>
                Deny
              </button>
              <button className="btn primary" onClick={() => { window.agent.agent.confirm(confirmReq.id, true); }}>
                Approve
              </button>
            </div>
          </div>
        </div>
      )}
      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
