type BrowserState={id:string;mode:'running'|'paused'|'manual'|'idle'|'closed';origin?:string;closesAt?:number;closingSoon?:boolean;hasTaskContext?:boolean;reopenUrl?:string}|null;
export interface PersonalSkill { id:string; name:string; description:string; steps:string[]; version:number; }
// Preload bridge: exposes a safe, typed API to the renderer as window.agent.
// The renderer never touches Node or Electron directly.
// All code, comments, log messages and docs in this project are English only.

import { contextBridge, ipcRenderer } from 'electron';

export interface ChatSummary {
  id: string;
  title: string;
  projectId: string | null;
  archived: number;
  createdAt: string;
  updatedAt: string;
}

/** One chat in a search result (v0.2.35): the chat row plus the
 *  matching message snippet, when the match was in a message rather
 *  than the title. Null snippet = the title matched. */
export interface ChatSearchResult extends ChatSummary {
  snippet: string | null;
}

export interface ChatMessage {
  id: string;
  chatId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  /** Typed artifact kind; only user-request renders as a user bubble. */
  kind?: 'user-request' | 'assistant-result';
  requestId?: string;
  content: string;
  createdAt: string;
  attachments?: MessageAttachment[];
}

/** One file sent with a message (mirrors src/main/chat-attachments.ts). */
export interface MessageAttachment {
  kind: 'image' | 'file';
  filename: string;
  mimeType: string;
  /** File size in bytes (of the original file). */
  size: number;
  /** Path of the ORIGINAL file, relative to the app data dir. */
  storedPath: string;
  /** Path of the derived thumbnail (images only). The bubble shows this;
   *  clicking opens the original. */
  thumbnailPath?: string;
  /** A file ZEN itself created this turn (v0.2.23): `storedPath`
   *  is then the ABSOLUTE path in the "ZEN Files" folder, and the
   *  card opens it through `agent.outputFiles` (which checks the output
   *  folder), never through the chat-attachments path confinement. */
  createdFile?: boolean;
  /** Renderer-only: a data URL for the optimistic message, so the
   *  thumbnail shows before the message list reloads. Never persisted. */
  dataUrl?: string;
  /** Renderer-only: a data URL of the derived thumbnail (optimistic). */
  thumbnailDataUrl?: string;
}

/** Activity trace (v0.2.24): per-turn record of how ZEN solved a
 *  problem — plan, thinking, tools, downloads, created files, outcome.
 *  Mirror of the canonical types in src/main/chat-trace.ts. The preload
 *  cannot import from src/main (its tsconfig rootDir is src/preload),
 *  so the wire shape is duplicated here — keep the two in sync: same
 *  fields, same optionality. The trace crosses IPC as JSON, so
 *  structural typing is what matters. */
export interface TraceToolCall {
  name: string;
  ok: boolean;
  error?: string;
  durationMs?: number;
  ts: number;
}
export interface TraceDownload {
  kind: 'vision' | 'browser' | 'voice' | 'model' | 'ocr' | 'image';
  label: string;
  state: 'started' | 'downloading' | 'ready' | 'failed';
  message?: string;
  ts: number;
}
export interface TraceCreatedFile {
  name: string;
  path: string;
  ts: number;
}
/** Model lifecycle event in a turn (v0.2.35). Mirror of
 *  src/main/chat-trace.ts — keep the two in sync. */
export type TraceModelEventKind = 'loaded' | 'offloaded' | 'reloaded' | 'waiting';
export interface TraceModelEvent {
  kind: TraceModelEventKind;
  name: string;
  detail: string;
  ts: number;
}
/** Which code path produced the turn's answer (v0.2.35). */
export type TraceAnswerSource = 'model' | 'deterministic';
export type TaskState = 'running' | 'waiting-answer' | 'waiting-permission' | 'done' | 'blocked' | 'cancelled' | 'failed';
export interface TurnPlan {
  kind: string;
  thinking: boolean;
  model: string;
  reason: string;
}
export interface TurnTrace {
  turnId: string;
  chatId: string;
  question: string;
  plan: TurnPlan;
  thinking: string;
  /** Latest coalesced tool/action progress line (right panel only). */
  progress?: string;
  tools: TraceToolCall[];
  downloads: TraceDownload[];
  files: TraceCreatedFile[];
  models: TraceModelEvent[];
  answerSource?: TraceAnswerSource;
  appVersion?: string;
  startedAt: number;
  endedAt: number | null;
  outcome: 'running' | 'done' | 'stopped' | 'error';
  taskState?: TaskState;
  error?: string;
}

export interface Project {
  id: string;
  name: string;
  folderPath: string;
  notes: string;
  permissions: Record<string, unknown>;
  createdAt: string;
}

export interface Memory {
  id: string;
  scope: 'global' | 'project';
  projectId: string | null;
  key: string;
  value: string;
}

export interface SoulMemoryFiles {
  soul: string;
  memory: string;
  user: string;
  soulPath: string;
  memoryPath: string;
  userPath: string;
}

export interface MemoryProposal {
  id: string;
  text: string;
  kind: 'fact' | 'preference' | 'relationship' | 'decision';
  scope: 'global' | 'project';
  projectId: string | null;
  sourceChatId: string | null;
  createdAt: string;
  supersedes?: string;
  auto?: boolean;
  risk?: 'low' | 'sensitive' | 'high';
  heldReason?: string;
  conflictsWith?: string;
}

export interface MemoryDistillResult {
  applied: MemoryProposal[];
  held: MemoryProposal[];
}

export interface MemoryAudit {
  autoRemembered: Array<{ text: string; kind: string; date: string }>;
  history: Array<{ hash: string; date: string; subject: string }>;
}

export interface TrackedItem {
  id: string;
  kind: 'goal' | 'commitment' | 'reservation' | 'delivery' | 'project';
  title: string;
  detail: string;
  status: 'open' | 'waiting' | 'blocked' | 'completed' | 'cancelled';
  dueAt: string | null;
  projectId: string | null;
  activity: { at: string; note: string }[];
  closeEvidence: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}

export interface ProactiveConfig {
  enabled: boolean;
  briefingTime: string;
  quietStart: string;
  quietEnd: string;
  followUpHours: number;
}

export interface ProfilePage {
  kind: 'people' | 'groups';
  name: string;
  slug: string;
  filePath: string;
  content: string;
}

export interface ProfileProposal {
  id: string;
  kind: 'people' | 'groups';
  name: string;
  text: string;
  sourceChatId: string | null;
  createdAt: string;
}

/** A scheduled job, as listed in Settings (v0.2.28). Mirror of the
 *  main-process list shape — keep the two in sync. */
export interface ScheduledJob {
  id: string;
  name: string;
  kind: string;
  schedule: string;
  active: boolean;
  nextRunAt: string | null;
  lastResult: string | null;
}

export interface TaskItem {
  id: string;
  title: string;
  status: 'open' | 'done';
  projectId: string | null;
  dueAt: string | null;
}

export interface EmailAccount {
  id: string;
  label: string;
  kind: string;
  username: string;
  host: string;
  port: number;
  secure: number;
  /** 'password' = password login; 'oauth' = signed in with Microsoft. */
  authKind: string;
}

export interface OAuthFlowStatus {
  status: 'waiting' | 'done' | 'error';
  userCode: string;
  verificationUri: string;
  verificationUriComplete: string;
  accountId: string | null;
  error: string | null;
}

export interface ModelEntry {
  id: string;
  kind: 'local' | 'remote';
  label: string;
  ollamaTag?: string;
  baseUrl?: string;
  modelName?: string;
  preset?: string;
}

export interface RemotePreset {
  id: string;
  label: string;
  baseUrl: string;
}

/** One row of the curated local-model catalog (Settings → Models).
 *  Only models that fit a 12 GB VRAM card are listed. */
export interface ModelCatalogEntry {
  tag: string;
  label: string;
  note: string;
  vramGb: number;
  recommended?: boolean;
}

/** First-run hardware survey (v0.2.25). Mirror of the canonical type in
 *  src/main/hardware-survey.ts — the preload cannot import from src/main,
 *  so the wire shape is duplicated here; keep the two in sync. */
export interface HardwareSurvey {
  os: { label: string; platform: string; release: string };
  cpu: { model: string; cores: number };
  ramBytes: number;
  gpus: { name: string; vramBytes: number | null }[];
  disks: { drive: string; totalBytes: number; freeBytes: number }[];
  bestDisk: string | null;
  recommendedModel: string;
  recommendedReason: string;
  surveyedAt: string;
}

/** IPC contract for voice:status; mirrors VoiceStatus in main/setup.ts. */
export interface VoiceStatus {
  ready: boolean;
  mode: 'bundled-exe' | 'embeddable-python' | 'missing';
  detail: string;
}

/** A Piper read-aloud voice (Settings → Voice). */
export interface TtsVoice {
  id: string;
  label: string;
}

export interface EmailSummary {
  uid: number;
  from: string;
  subject: string;
  date: string;
  snippet: string;
  seen: boolean;
}

export interface ConfirmRequest {
  id: string;
  toolName: string;
  summary: string;
  details: unknown;
}

/** WeChat channel (v0.2.38): status and allowlist as exposed to the UI. */
export interface WeChatStatus {
  status: 'off' | 'qr-waiting' | 'scanning' | 'verify-needed' | 'connecting' | 'connected' | 'reconnecting' | 'error';
  phase: 'off' | 'qr' | 'polling' | 'verifying' | 'connected';
  detail: string;
  accountId: string;
  userId: string;
  baseUrl: string;
}

export interface WeChatLoginState {
  phase: 'idle' | 'waiting' | 'scanning' | 'verify-needed' | 'expired' | 'connected' | 'already-connected' | 'error';
  detail: string;
  qrUrl?: string;
  sessionKey?: string;
}

export interface WeChatAccount {
  channel: string;
  accountId: string;
  userId: string;
  baseUrl: string;
  displayName: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface WeChatSender {
  channel: string;
  accountId: string;
  senderId: string;
  senderName: string;
  status: 'approved' | 'pending' | 'blocked';
  createdAt: string;
}

export interface WeChatStatusResponse {
  status: WeChatStatus;
  login: WeChatLoginState;
  account: WeChatAccount | null;
  senders: WeChatSender[];
}

type LocalMcpStatus={state:'off'|'connecting'|'ready'|'closing'|'failed';projectId:string|null;tools:string[]};
const api = {
  profile:{
    status:():Promise<unknown>=>ipcRenderer.invoke('profile:status'),
    setName:(name:string):Promise<unknown>=>ipcRenderer.invoke('profile:set-name',name),
    setAgentEmail:(config:unknown):Promise<unknown>=>ipcRenderer.invoke('profile:set-agent-email',config),
    onChanged:(handler:(value:{displayName:string})=>void)=>{const h=(_e:unknown,v:{displayName:string})=>handler(v);ipcRenderer.on('profile:changed',h as never);return ()=>ipcRenderer.removeListener('profile:changed',h as never);},
  },
  plaid:{
    status:():Promise<unknown>=>ipcRenderer.invoke('plaid:status'),
    saveKeys:(clientId:string,secret:string,env:string):Promise<unknown>=>ipcRenderer.invoke('plaid:save-keys',clientId,secret,env),
    linkToken:():Promise<string>=>ipcRenderer.invoke('plaid:link-token'),
    exchange:(publicToken:string,institution:string):Promise<unknown>=>ipcRenderer.invoke('plaid:exchange',publicToken,institution),
    disconnect:():Promise<unknown>=>ipcRenderer.invoke('plaid:disconnect'),
  },
  connectors:{
    list:():Promise<unknown>=>ipcRenderer.invoke('connectors:list'),
    connect:(id:string,token:string,url?:string):Promise<unknown>=>ipcRenderer.invoke('connectors:connect',id,token,url),
    disconnect:(id:string):Promise<unknown>=>ipcRenderer.invoke('connectors:disconnect',id),
    setMode:(id:string,mode:string):Promise<unknown>=>ipcRenderer.invoke('connectors:set-mode',id,mode),
    setDefaultMode:(mode:string):Promise<unknown>=>ipcRenderer.invoke('connectors:set-default-mode',mode),
  },
  mcp:{
    status:():Promise<LocalMcpStatus>=>ipcRenderer.invoke('mcp:status'),
    enable:(projectId:string|null):Promise<LocalMcpStatus>=>ipcRenderer.invoke('mcp:enable',projectId),
    revoke:():Promise<LocalMcpStatus>=>ipcRenderer.invoke('mcp:revoke'),
  },
  app: {
    version: (): Promise<string> => ipcRenderer.invoke('app:version'),
    openDataFolder: (): Promise<void> => ipcRenderer.invoke('app:open-data-folder'),
    /** Start with Windows on/off (v0.2.28, Background running). */
    getLoginItem: (): Promise<boolean> => ipcRenderer.invoke('app:get-login-item'),
    setLoginItem: (enabled: boolean): Promise<boolean> => ipcRenderer.invoke('app:set-login-item', enabled),
    /** Keep running in the tray when the window is closed (v0.2.28). */
    getTray: (): Promise<boolean> => ipcRenderer.invoke('app:get-tray'),
    setTray: (enabled: boolean): Promise<boolean> => ipcRenderer.invoke('app:set-tray', enabled),
  },
  /** Data folder (v0.2.31 Part C): where ZEN keeps its data,
   *  and moving it to another disk. The move restarts the app. */
  data: {
    info: (): Promise<{ path: string; sizeBytes: number | null; defaultPath: string; suggestedPath: string; freeBytes: number | null }> =>
      ipcRenderer.invoke('data:info'),
    suggest: (): Promise<string> => ipcRenderer.invoke('data:suggest'),
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke('data:pick-folder'),
    chooseResourceDrive: (): Promise<void> => ipcRenderer.invoke('data:choose-resource-drive'),
    separateModels: (): Promise<number> => ipcRenderer.invoke('data:separate-models'),
    openOutput: (): Promise<string> => ipcRenderer.invoke('data:open-output'),
    move: (target: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('data:move', target),
    onMoveProgress: (cb: (p: { copiedBytes: number; totalBytes: number; currentFile: string }) => void): (() => void) => {
      const handler = (_e: unknown, p: { copiedBytes: number; totalBytes: number; currentFile: string }) => cb(p);
      ipcRenderer.on('data:move-progress', handler as never);
      return () => ipcRenderer.removeListener('data:move-progress', handler as never);
    },
    /** Fresh data-folder info after the background size computation
     *  finishes (v0.2.32): the first info() may report sizeBytes null
     *  ("calculating"), this event carries the real values. */
    onInfoUpdated: (cb: (info: { path: string; sizeBytes: number | null; defaultPath: string; suggestedPath: string; freeBytes: number | null }) => void): (() => void) => {
      const handler = (_e: unknown, info: { path: string; sizeBytes: number | null; defaultPath: string; suggestedPath: string; freeBytes: number | null }) => cb(info);
      ipcRenderer.on('data:info-updated', handler as never);
      return () => ipcRenderer.removeListener('data:info-updated', handler as never);
    },
  },
  setup: {
    isComplete: (): Promise<boolean> => ipcRenderer.invoke('setup:is-complete'),
    getStatus: (): Promise<unknown> => ipcRenderer.invoke('setup:get-status'),
    /** Current picture-engine setup state (v0.2.27): the chat progress
     *  line fetches this on mount, then follows setup:progress. */
    imageStatus: (): Promise<unknown> => ipcRenderer.invoke('setup:image-status'),
    installOllama: (): Promise<void> => ipcRenderer.invoke('setup:install-ollama'),
    waitForOllama: (): Promise<boolean> => ipcRenderer.invoke('setup:wait-ollama'),
    pullModel: (model: string): Promise<void> => ipcRenderer.invoke('setup:pull-model', model),
    installVoice: (): Promise<void> => ipcRenderer.invoke('setup:install-voice'),
    installOcr: (): Promise<void> => ipcRenderer.invoke('setup:install-ocr'),
    completeSetup: (): Promise<void> => ipcRenderer.invoke('setup:complete'),
    hardwareSurvey: (): Promise<HardwareSurvey> => ipcRenderer.invoke('setup:hardware-survey'),
    getHardwareSurvey: (): Promise<HardwareSurvey | null> => ipcRenderer.invoke('setup:hardware-survey-get'),
    getLogPath: (): Promise<string> => ipcRenderer.invoke('setup:log-path'),
    openLog: (): Promise<string> => ipcRenderer.invoke('setup:open-log'),
    onProgress: (cb: (p: unknown) => void): (() => void) => {
      const handler = (_e: unknown, p: unknown) => cb(p);
      ipcRenderer.on('setup:progress', handler as never);
      return () => ipcRenderer.removeListener('setup:progress', handler as never);
    },
  },
  chats: {
    list: (projectId?: string | null): Promise<ChatSummary[]> => ipcRenderer.invoke('chat:list', projectId ?? null),
    /** Search titles AND message content (v0.2.35). */
    search: (query: string): Promise<ChatSearchResult[]> => ipcRenderer.invoke('chat:search', query),
    create: (title: string, projectId: string | null): Promise<ChatSummary> => ipcRenderer.invoke('chat:create', title, projectId),
    rename: (id: string, title: string): Promise<void> => ipcRenderer.invoke('chat:rename', id, title),
    archive: (id: string, archived: boolean): Promise<void> => ipcRenderer.invoke('chat:archive', id, archived),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('chat:delete', id),
    messages: (chatId: string): Promise<ChatMessage[]> => ipcRenderer.invoke('chat:messages', chatId),
    send: (
      chatId: string,
      text: string,
      attachments?: { draftId?: string; filename: string; mimeType: string; base64: string; thumbnailBase64?: string }[],
      captureId?:string,
      submissionId?:string,
    ): Promise<string|null> => ipcRenderer.invoke('chat:send', chatId, text, attachments ?? [],captureId,submissionId),
    pauseQueued:(chat:string,id:string,paused:boolean):Promise<boolean>=>ipcRenderer.invoke('chat:pauseQueued',chat,id,paused),
    position:(chat:string):Promise<{position:number|null;id?:string}>=>ipcRenderer.invoke('chat:position',chat),
    onPosition:(cb:(chat:string,position:number|null,id?:string)=>void)=>{
      const listener=(_e:unknown,chat:string,position:number|null,id?:string)=>cb(chat,position,id);
      ipcRenderer.on('chat:position',listener);
      return ()=>{ipcRenderer.removeListener('chat:position',listener);};
    },
    browserState:(chat:string):Promise<BrowserState>=>ipcRenderer.invoke('browser:state',chat),
    browserControl:(chat:string,id:string,command:string):Promise<void>=>ipcRenderer.invoke('browser:control',chat,id,command),
    onBrowserState:(cb:(chat:string,state:BrowserState)=>void)=>{
      const listener=(_e:unknown,chat:string,state:BrowserState)=>cb(chat,state);
      ipcRenderer.on('browser:state',listener);
      return ()=>{ipcRenderer.removeListener('browser:state',listener);};
    },
    stop: (chatId: string): Promise<void> => ipcRenderer.invoke('chat:stop', chatId),
    /** A chat was created or updated outside the UI (v0.2.38: an
     *  inbound WeChat message) — the sidebar reloads its list. */
    onChanged: (cb: (chatId: string) => void): (() => void) => {
      const handler = (_e: unknown, chatId: string) => cb(chatId);
      ipcRenderer.on('chats:changed', handler as never);
      return () => ipcRenderer.removeListener('chats:changed', handler as never);
    },
  },
  agent: {
    onToken: (cb: (chatId: string, token: string) => void): (() => void) => {
      const handler = (_e: unknown, chatId: string, token: string) => cb(chatId, token);
      ipcRenderer.on('agent:token', handler as never);
      return () => ipcRenderer.removeListener('agent:token', handler as never);
    },
    onDone: (cb: (chatId: string) => void): (() => void) => {
      const handler = (_e: unknown, chatId: string) => cb(chatId);
      ipcRenderer.on('agent:done', handler as never);
      return () => ipcRenderer.removeListener('agent:done', handler as never);
    },
    onError: (cb: (chatId: string, error: string) => void): (() => void) => {
      const handler = (_e: unknown, chatId: string, error: string) => cb(chatId, error);
      ipcRenderer.on('agent:error', handler as never);
      return () => ipcRenderer.removeListener('agent:error', handler as never);
    },
    onConfirm: (cb: (req: ConfirmRequest) => void): (() => void) => {
      const handler = (_e: unknown, req: ConfirmRequest) => cb(req);
      ipcRenderer.on('agent:confirm', handler as never);
      return () => ipcRenderer.removeListener('agent:confirm', handler as never);
    },
    onConfirmClosed: (cb:(id:string)=>void) => {
      const handler=(_event:unknown,id:string)=>cb(id);
      ipcRenderer.on('agent:confirm-closed',handler);
      return ()=>{ipcRenderer.removeListener('agent:confirm-closed',handler);};
    },
    confirm: (id: string, approved: boolean): Promise<void> => ipcRenderer.invoke('agent:confirm', id, approved),
    onNotify: (cb: (title: string, body: string) => void): (() => void) => {
      const handler = (_e: unknown, title: string, body: string) => cb(title, body);
      ipcRenderer.on('agent:notify', handler as never);
      return () => ipcRenderer.removeListener('agent:notify', handler as never);
    },
    onThinking: (cb: (chatId: string, token: string) => void): (() => void) => {
      const handler = (_e: unknown, chatId: string, token: string) => cb(chatId, token);
      ipcRenderer.on('agent:thinking', handler as never);
      return () => ipcRenderer.removeListener('agent:thinking', handler as never);
    },
  },
  /** Activity traces (v0.2.24): per-turn record of how ZEN solved
   *  a problem — plan, thinking, tools, downloads, created files,
   *  outcome. Persisted per chat, so past turns survive a restart. */
  trace: {
    list: (chatId: string): Promise<TurnTrace[]> => ipcRenderer.invoke('trace:list', chatId),
    onUpdated: (cb: (trace: TurnTrace) => void): (() => void) => {
      const handler = (_e: unknown, trace: TurnTrace) => cb(trace);
      ipcRenderer.on('trace:updated', handler as never);
      return () => ipcRenderer.removeListener('trace:updated', handler as never);
    },
  },
  projects: {
    list: (): Promise<Project[]> => ipcRenderer.invoke('projects:list'),
    create: (name: string, folderPath: string): Promise<Project> => ipcRenderer.invoke('projects:create', name, folderPath),
    update: (id: string, patch: Record<string, unknown>): Promise<void> => ipcRenderer.invoke('projects:update', id, patch),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('projects:delete', id),
  },
  memories: {
    list: (scope: 'global' | 'project', projectId?: string | null): Promise<Memory[]> =>
      ipcRenderer.invoke('memories:list', scope, projectId ?? null),
    set: (scope: 'global' | 'project', projectId: string | null, key: string, value: string): Promise<void> =>
      ipcRenderer.invoke('memories:set', scope, projectId, key, value),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('memories:delete', id),
  },
  soulMemory: {
    get: (): Promise<SoulMemoryFiles> => ipcRenderer.invoke('soul-memory:get'),
    save: (which: 'soul' | 'memory' | 'user', content: string): Promise<SoulMemoryFiles> =>
      ipcRenderer.invoke('soul-memory:save', which, content),
    proposals: (): Promise<MemoryProposal[]> => ipcRenderer.invoke('soul-memory:proposals'),
    openFile: (which: 'soul' | 'memory' | 'user', action: 'open' | 'reveal'): Promise<string> =>
      ipcRenderer.invoke('soul-memory:open-file', which, action),
    proposeFromChat: (chatId: string): Promise<MemoryDistillResult> =>
      ipcRenderer.invoke('soul-memory:propose-from-chat', chatId),
    approve: (id: string): Promise<MemoryProposal> => ipcRenderer.invoke('soul-memory:approve', id),
    reject: (id: string): Promise<void> => ipcRenderer.invoke('soul-memory:reject', id),
    autoProposals: (): Promise<boolean> => ipcRenderer.invoke('soul-memory:auto-proposals'),
    setAutoProposals: (enabled: boolean): Promise<boolean> =>
      ipcRenderer.invoke('soul-memory:set-auto-proposals', enabled),
    audit: (): Promise<MemoryAudit> => ipcRenderer.invoke('soul-memory:audit'),
    undoAuto: (text: string): Promise<boolean> =>
      ipcRenderer.invoke('soul-memory:undo-auto', text),
  },
  tasks: {
    list: (projectId?: string | null): Promise<TaskItem[]> => ipcRenderer.invoke('tasks:list', projectId ?? null),
    /** Every task across all projects (the Today view needs them all). */
    listAll: (): Promise<TaskItem[]> => ipcRenderer.invoke('tasks:list-all'),
    create: (title: string, projectId: string | null, dueAt: string | null): Promise<TaskItem> =>
      ipcRenderer.invoke('tasks:create', title, projectId, dueAt),
    setStatus: (id: string, status: 'open' | 'done'): Promise<void> => ipcRenderer.invoke('tasks:set-status', id, status),
  },
  tracking: {
    list: (): Promise<TrackedItem[]> => ipcRenderer.invoke('tracking:list'),
    create: (input: { kind: TrackedItem['kind']; title: string; detail?: string; dueAt?: string | null }): Promise<TrackedItem> =>
      ipcRenderer.invoke('tracking:create', input),
    update: (id: string, patch: { note?: string; status?: TrackedItem['status']; evidence?: string }): Promise<TrackedItem> =>
      ipcRenderer.invoke('tracking:update', id, patch),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('tracking:delete', id),
  },
  proactive: {
    get: (): Promise<ProactiveConfig> => ipcRenderer.invoke('proactive:get'),
    set: (config: Partial<ProactiveConfig>): Promise<ProactiveConfig> => ipcRenderer.invoke('proactive:set', config),
  },
  profiles: {
    list: (): Promise<{ people: ProfilePage[]; groups: ProfilePage[]; proposals: ProfileProposal[] }> =>
      ipcRenderer.invoke('profiles:list'),
    save: (kind: 'people' | 'groups', name: string, content: string): Promise<ProfilePage> =>
      ipcRenderer.invoke('profiles:save', kind, name, content),
    remove: (kind: 'people' | 'groups', name: string): Promise<boolean> =>
      ipcRenderer.invoke('profiles:delete', kind, name),
    approve: (id: string): Promise<ProfilePage> => ipcRenderer.invoke('profiles:approve', id),
    reject: (id: string): Promise<void> => ipcRenderer.invoke('profiles:reject', id),
  },
  email: {
    accounts: (): Promise<EmailAccount[]> => ipcRenderer.invoke('email:accounts'),
    addAccount: (account: Record<string, unknown>, password: string): Promise<EmailAccount> =>
      ipcRenderer.invoke('email:add-account', account, password),
    removeAccount: (id: string): Promise<void> => ipcRenderer.invoke('email:remove-account', id),
    updateAccount: (id: string, account: Record<string, unknown>, password: string): Promise<EmailAccount> =>
      ipcRenderer.invoke('email:update-account', id, account, password),
    testAccount: (account: Record<string, unknown>, password: string, accountId?: string): Promise<{ messageCount: number }> =>
      ipcRenderer.invoke('email:test-account', account, password, accountId),
    oauthStart: (): Promise<{ userCode: string; verificationUri: string; verificationUriComplete: string }> =>
      ipcRenderer.invoke('email:oauth-start'),
    oauthStatus: (): Promise<OAuthFlowStatus | null> => ipcRenderer.invoke('email:oauth-status'),
    inbox: (accountId: string, limit?: number): Promise<EmailSummary[]> => ipcRenderer.invoke('email:inbox', accountId, limit ?? 30),
    search: (accountId: string, query: string): Promise<EmailSummary[]> => ipcRenderer.invoke('email:search', accountId, query),
    read: (accountId: string, uid: number): Promise<unknown> => ipcRenderer.invoke('email:read', accountId, uid),
    send: (accountId: string, draft: Record<string, unknown>): Promise<void> => ipcRenderer.invoke('email:send', accountId, draft),
    digest: (accountId: string): Promise<string> => ipcRenderer.invoke('email:digest', accountId),
  },
  calendar: {
    events: (fromIso: string, toIso: string): Promise<unknown[]> => ipcRenderer.invoke('calendar:events', fromIso, toIso),
    add: (event: Record<string, unknown>): Promise<void> => ipcRenderer.invoke('calendar:add', event),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('calendar:delete', id),
    reminders: (): Promise<unknown[]> => ipcRenderer.invoke('reminders:list'),
    addReminder: (title: string, remindAt: string): Promise<void> => ipcRenderer.invoke('reminders:add', title, remindAt),
    completeReminder: (id: string): Promise<void> => ipcRenderer.invoke('reminders:complete', id),
  },
  watches: {
    list: (): Promise<unknown[]> => ipcRenderer.invoke('watches:list'),
    create: (name: string, kind: string, config: Record<string, unknown>): Promise<void> =>
      ipcRenderer.invoke('watches:create', name, kind, config),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('watches:delete', id),
    setActive: (id: string, active: boolean): Promise<void> => ipcRenderer.invoke('watches:set-active', id, active),
  },
  /** Scheduled jobs (v0.2.28): created in chat, managed here. */
  scheduledJobs: {
    list: (): Promise<ScheduledJob[]> => ipcRenderer.invoke('scheduled-jobs:list'),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('scheduled-jobs:delete', id),
    setActive: (id: string, active: boolean): Promise<void> => ipcRenderer.invoke('scheduled-jobs:set-active', id, active),
    runNow: (id: string): Promise<boolean> => ipcRenderer.invoke('scheduled-jobs:run-now', id),
  },
  skills: {
    list: (): Promise<PersonalSkill[]> => ipcRenderer.invoke('skills:list'),
    draft: (chatId:string): Promise<PersonalSkill> => ipcRenderer.invoke('skills:draft',chatId),
    save: (skill:PersonalSkill): Promise<void> => ipcRenderer.invoke('skills:save',skill),
    delete: (id:string): Promise<void> => ipcRenderer.invoke('skills:delete',id),
  },
  settings: {
    onChanged: (cb: () => void): (()=>void) => { const handler=()=>cb(); ipcRenderer.on('settings:changed',handler); return ()=>ipcRenderer.removeListener('settings:changed',handler); },
    get: (key: string, fallback?: string): Promise<string> => ipcRenderer.invoke('settings:get', key, fallback ?? ''),
    set: (key: string, value: string): Promise<void> => ipcRenderer.invoke('settings:set', key, value),
    setSecret: (key: string, value: string): Promise<void> => ipcRenderer.invoke('settings:set-secret', key, value),
    models: (): Promise<string[]> => ipcRenderer.invoke('settings:models'),
    ollamaStatus: (): Promise<unknown> => ipcRenderer.invoke('settings:ollama-status'),
  },
  models: {
    list: (): Promise<{ entries: ModelEntry[]; selectedId: string; presets: RemotePreset[] }> =>
      ipcRenderer.invoke('models:list'),
    catalog: (): Promise<ModelCatalogEntry[]> => ipcRenderer.invoke('models:catalog'),
    select: (id: string): Promise<ModelEntry> => ipcRenderer.invoke('models:select', id),
    addLocal: (tag: string): Promise<ModelEntry> => ipcRenderer.invoke('models:add-local', tag),
    addRemote: (input: { label: string; preset: string; baseUrl: string; modelName: string }): Promise<ModelEntry> =>
      ipcRenderer.invoke('models:add-remote', input),
    updateRemote: (id: string, patch: { label?: string; baseUrl?: string; modelName?: string }): Promise<ModelEntry> =>
      ipcRenderer.invoke('models:update-remote', id, patch),
    remove: (id: string): Promise<void> => ipcRenderer.invoke('models:remove', id),
    setApiKey: (id: string, key: string): Promise<void> => ipcRenderer.invoke('models:set-api-key', id, key),
    hasApiKey: (id: string): Promise<boolean> => ipcRenderer.invoke('models:has-api-key', id),
    encryptionAvailable: (): Promise<boolean> => ipcRenderer.invoke('models:encryption-available'),
  },
  remote: {
    status: (): Promise<unknown> => ipcRenderer.invoke('remote:status'),
    pairing: (): Promise<unknown> => ipcRenderer.invoke('remote:pairing'),
    devices: (): Promise<unknown> => ipcRenderer.invoke('remote:devices'),
    revoke: (id: string): Promise<void> => ipcRenderer.invoke('remote:revoke', id),
    tailscale: (): Promise<unknown> => ipcRenderer.invoke('remote:tailscale'),
    installTailscale: (): Promise<string> => ipcRenderer.invoke('remote:install-tailscale'),
    setEnabled: (enabled: boolean): Promise<unknown> => ipcRenderer.invoke('remote:set-enabled', enabled),
  },
  /** WeChat gateway (v0.2.38): QR login, status, allowlist, sending. */
  wechat: {
    status: (): Promise<WeChatStatusResponse> => ipcRenderer.invoke('wechat:status'),
    startLogin: (): Promise<{ qrUrl?: string; qrDataUrl?: string; sessionKey?: string; alreadyConnected?: boolean }> =>
      ipcRenderer.invoke('wechat:start-login'),
    loginState: (): Promise<WeChatLoginState> => ipcRenderer.invoke('wechat:login-state'),
    submitVerifyCode: (code: string): Promise<boolean> => ipcRenderer.invoke('wechat:submit-verify-code', code),
    send: (toId: string, text: string): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('wechat:send', toId, text),
    approveSender: (senderId: string): Promise<boolean> => ipcRenderer.invoke('wechat:approve-sender', senderId),
    denySender: (senderId: string): Promise<boolean> => ipcRenderer.invoke('wechat:deny-sender', senderId),
    removeSender: (senderId: string): Promise<boolean> => ipcRenderer.invoke('wechat:remove-sender', senderId),
    logout: (): Promise<boolean> => ipcRenderer.invoke('wechat:logout'),
    setEnabled: (enabled: boolean): Promise<WeChatStatus> => ipcRenderer.invoke('wechat:set-enabled', enabled),
    onStatus: (cb: (status: WeChatStatus) => void): (() => void) => {
      const handler = (_e: unknown, status: WeChatStatus) => cb(status);
      ipcRenderer.on('wechat:status', handler as never);
      return () => ipcRenderer.removeListener('wechat:status', handler as never);
    },
    onPendingSender: (cb: (sender: { fromId: string; fromName: string }) => void): (() => void) => {
      const handler = (_e: unknown, sender: { fromId: string; fromName: string }) => cb(sender);
      ipcRenderer.on('wechat:pending-sender', handler as never);
      return () => ipcRenderer.removeListener('wechat:pending-sender', handler as never);
    },
  },
  voice: {
    status: (): Promise<VoiceStatus> => ipcRenderer.invoke('voice:status'),
    voices: (): Promise<TtsVoice[]> => ipcRenderer.invoke('voice:voices'),
    saveRecording: (base64: string, mime: string): Promise<string> => ipcRenderer.invoke('voice:save-recording', base64, mime),
    transcribe: (audioPath: string): Promise<string> => ipcRenderer.invoke('voice:transcribe', audioPath),
    speak: (text: string, voice?: string): Promise<string> => ipcRenderer.invoke('voice:speak', text, voice),
  },
  attachments: {
    cleanupNow: (): Promise<unknown> => ipcRenderer.invoke('attachments:cleanup-now'),
    /** Read a stored chat attachment back as a data URL (for display). */
    get: (storedPath: string): Promise<{ dataUrl: string; mimeType: string } | null> =>
      ipcRenderer.invoke('attachments:get', storedPath),
    /** Open the original file with the system's default application. */
    open: (storedPath: string): Promise<void> => ipcRenderer.invoke('attachments:open', storedPath),
  },
  /** Files ZEN created in the "ZEN Files" folder (v0.2.23):
   *  open one with the system's default application, or reveal it in
   *  the file manager. The main process only accepts paths inside the
   *  dedicated output folder. */
  outputFiles: {
    open: (filePath: string): Promise<void> => ipcRenderer.invoke('output-file:open', filePath),
    showInFolder: (filePath: string): Promise<void> => ipcRenderer.invoke('output-file:show-in-folder', filePath),
  },
  files: {
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke('files:pick-folder'),
    uploadChatFile: (input: { filename: string; mimeType: string; base64: string }): Promise<{
      filename: string;
      savedPath: string;
      text: string;
      truncated: boolean;
      method: string;
      error?: string;
    }> => ipcRenderer.invoke('chat:upload-file', input),
  },
  avatar: {
    /** Data URL of the stored custom avatar, or null for the default mark. */
    get: (): Promise<string | null> => ipcRenderer.invoke('avatar:get'),
    /** Store a new avatar picture; returns its data URL. */
    set: (input: { base64: string; mimeType: string }): Promise<string> => ipcRenderer.invoke('avatar:set', input),
    /** Remove the custom avatar; the default mark shows again. */
    clear: (): Promise<void> => ipcRenderer.invoke('avatar:clear'),
    /** Fired when the avatar changes (Settings, or the avatar_set tool in
     *  chat). Returns an unsubscribe function. */
    onChanged: (cb: (url: string | null) => void): (() => void) => {
      const handler = (_e: unknown, url: string | null) => cb(url);
      ipcRenderer.on('avatar:changed', handler as never);
      return () => ipcRenderer.removeListener('avatar:changed', handler as never);
    },
  },
  vision: {
    status: (): Promise<{
      model: string;
      installed: boolean;
      download: {
        model: string;
        state: 'idle' | 'downloading' | 'waiting-retry' | 'ready' | 'failed';
        progress: number | null;
        attempt: number;
        nextRetryAt: number | null;
        message: string;
      };
    }> => ipcRenderer.invoke('vision:status'),
    describePhoto: (input: { filename: string; mimeType: string; base64: string; prompt?: string }): Promise<{
      description: string;
      ocrText: string;
      model: string;
      photoPath: string;
      captureId:string;
      /** True when the vision model refused the photo on both attempts —
       *  the chat model must answer from the OCR text only. */
      visionRefused: boolean;
    }> => ipcRenderer.invoke('vision:describe-photo', input),
    /** Background vision-model download status (progress, retries, ready). */
    onDownloadStatus: (cb: (status: {
      model: string;
      state: 'idle' | 'downloading' | 'waiting-retry' | 'ready' | 'failed';
      progress: number | null;
      attempt: number;
      nextRetryAt: number | null;
      message: string;
    }) => void): (() => void) => {
      const handler = (_e: unknown, status: {
        model: string;
        state: 'idle' | 'downloading' | 'waiting-retry' | 'ready' | 'failed';
        progress: number | null;
        attempt: number;
        nextRetryAt: number | null;
        message: string;
      }) => cb(status);
      ipcRenderer.on('background-download:status', handler as never);
      return () => ipcRenderer.removeListener('background-download:status', handler as never);
    },
  },
  /** Web browser setup (v0.2.21): background Playwright browser
   *  download status (progress, retries, ready). The download only
   *  starts when a browser tool finds no browser at all. */
  browser: {
    status: (): Promise<{
      download: {
        state: 'idle' | 'downloading' | 'waiting-retry' | 'ready' | 'failed';
        progress: number | null;
        attempt: number;
        nextRetryAt: number | null;
        source: 'managed' | 'msedge' | 'chrome' | null;
        message: string;
      };
    }> => ipcRenderer.invoke('browser:status'),
    onDownloadStatus: (cb: (status: {
      state: 'idle' | 'downloading' | 'waiting-retry' | 'ready' | 'failed';
      progress: number | null;
      attempt: number;
      nextRetryAt: number | null;
      source: 'managed' | 'msedge' | 'chrome' | null;
      message: string;
    }) => void): (() => void) => {
      const handler = (_e: unknown, status: {
        state: 'idle' | 'downloading' | 'waiting-retry' | 'ready' | 'failed';
        progress: number | null;
        attempt: number;
        nextRetryAt: number | null;
        source: 'managed' | 'msedge' | 'chrome' | null;
        message: string;
      }) => cb(status);
      ipcRenderer.on('browser-download:status', handler as never);
      return () => ipcRenderer.removeListener('browser-download:status', handler as never);
    },
  },
  /** Renderer-error reporting (v0.2.32): window.onerror /
   *  unhandledrejection and the ErrorBoundary forward here, so the
   *  main process writes the actual error to agent-log.jsonl. Fire
   *  and forget — reporting must never break the page. */
  log: {
    rendererError: (err: { message: string; source?: string; line?: number; stack?: string; where?: string }): void => {
      void ipcRenderer.invoke('log:renderer-error', err).catch(() => undefined);
    },
  },
};

contextBridge.exposeInMainWorld('agent', api);
export type AgentApi = typeof api;
