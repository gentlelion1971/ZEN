// SQLite storage (better-sqlite3, synchronous API).
// Holds chats, messages, projects, memories, tasks, watches, accounts,
// calendar events and reminders. Passwords and secrets are NEVER stored here;
// they live in Windows Credential Manager and are referenced by credentialKey.
// All code, comments, log messages and docs in this project are English only.

import Database from 'better-sqlite3';
import type { MessageAttachment } from './chat-attachments.js';
import fs from 'node:fs';
import path from 'node:path';
import type { ScheduledJobKind, ScheduledJobRow } from './scheduled-jobs.js';
import type { TrackedItem } from './goals-tracking.js';
import type { ProjectPermissions } from './tools/types.js';

let db: Database.Database | null = null;
let dataDirPath = '';

/** Application data folder passed to initDb (per-user data dir). Used for
 *  app-owned files such as cached email attachments and OCR data. */
export function getDataDir(): string {
  if (!dataDirPath) throw new Error('Database is not initialized. Call initDb first.');
  return dataDirPath;
}

export interface ChatRow {
  id: string;
  title: string;
  projectId: string | null;
  archived: number;
  createdAt: string;
  updatedAt: string;
}

export interface MessageRow {
  id: string;
  chatId: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  /** Typed artifact kind: only user-request / assistant-result persist. */
  kind?: 'user-request' | 'assistant-result';
  /** Original user request id this row serves (its own id for requests). */
  requestId?: string;
  content: string;
  createdAt: string;
  /** Files sent with the message (photos, documents). Empty for old rows. */
  attachments: MessageAttachment[];
}

export interface ProjectRow {
  id: string;
  name: string;
  folderPath: string;
  notes: string;
  permissions: ProjectPermissions;
  createdAt: string;
}

export interface MemoryRow {
  id: string;
  scope: 'global' | 'project';
  projectId: string | null;
  key: string;
  value: string;
  createdAt: string;
}

export interface TaskRow {
  id: string;
  title: string;
  status: 'open' | 'done';
  projectId: string | null;
  dueAt: string | null;
  createdAt: string;
}

export interface WatchRow {
  id: string;
  name: string;
  kind: 'email' | 'web';
  config: Record<string, unknown>;
  active: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
  createdAt: string;
}

export interface AccountRow {
  id: string;
  label: string;
  kind: 'imap' | 'smtp' | 'graph';
  host: string;
  port: number;
  secure: number;
  username: string;
  /** Key under which the secret is stored in Windows Credential Manager. */
  credentialKey: string;
  /** 'password' = IMAP/SMTP password login; 'oauth' = Microsoft OAuth2
   *  (Outlook/Hotmail — Microsoft no longer accepts password IMAP login). */
  authKind: 'password' | 'oauth';
  createdAt: string;
}

export interface ChannelAccountRow {
  channel: string;
  accountId: string;
  userId: string;
  baseUrl: string;
  displayName: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

/** One sender on a channel. 'approved' gets agent replies; 'pending'
 *  waits for the user's approval; 'blocked' is ignored silently. */
export interface ChannelSenderRow {
  channel: string;
  accountId: string;
  senderId: string;
  senderName: string;
  status: 'approved' | 'pending' | 'blocked';
  createdAt: string;
}

export interface EventRow {
  id: string;
  title: string;
  startAt: string;
  endAt: string;
  location: string;
  notes: string;
  source: string;
  createdAt: string;
}

export interface ReminderRow {
  id: string;
  title: string;
  remindAt: string;
  done: number;
  createdAt: string;
}

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function initDb(dataDir: string, requireExisting=false): Database.Database {
  dataDirPath = dataDir;
  if(!requireExisting)fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, 'local-agent.db');
  db = new Database(file,{fileMustExist:requireExisting});
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS chats (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT,
      archived INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, role TEXT NOT NULL,
      content TEXT NOT NULL, created_at TEXT NOT NULL,
      attachments TEXT NOT NULL DEFAULT '[]',
      kind TEXT, request_id TEXT
    );
    CREATE TABLE IF NOT EXISTS pending_submissions (
      chat_id TEXT PRIMARY KEY, message_id TEXT UNIQUE NOT NULL, phase TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages (chat_id, created_at);
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, folder_path TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '', permissions TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY, scope TEXT NOT NULL, project_id TEXT,
      key TEXT NOT NULL, value TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open',
      project_id TEXT, due_at TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS watches (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
      config TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1,
      last_run_at TEXT, next_run_at TEXT, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS scheduled_jobs (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
      schedule TEXT NOT NULL, config TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      last_run_at TEXT, next_run_at TEXT, last_result TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY, label TEXT NOT NULL, kind TEXT NOT NULL,
      host TEXT NOT NULL DEFAULT '', port INTEGER NOT NULL DEFAULT 0,
      secure INTEGER NOT NULL DEFAULT 1, username TEXT NOT NULL DEFAULT '',
      credential_key TEXT NOT NULL DEFAULT '', auth_kind TEXT NOT NULL DEFAULT 'password',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, start_at TEXT NOT NULL,
      end_at TEXT NOT NULL, location TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '', source TEXT NOT NULL DEFAULT 'local',
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reminders (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, remind_at TEXT NOT NULL,
      done INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT NOT NULL,
      created_at TEXT NOT NULL, last_seen_at TEXT
    );
    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '', chat_id TEXT,
      created_at TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS channel_accounts (
      channel TEXT NOT NULL, account_id TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT '',
      base_url TEXT NOT NULL DEFAULT '', display_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'off', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (channel, account_id)
    );
    CREATE TABLE IF NOT EXISTS tracked_items (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open',
      due_at TEXT, project_id TEXT, activity TEXT NOT NULL DEFAULT '[]',
      close_evidence TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      closed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS channel_allowlist (
      channel TEXT NOT NULL, account_id TEXT NOT NULL, sender_id TEXT NOT NULL,
      sender_name TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      PRIMARY KEY (channel, account_id, sender_id)
    );
  `);
  // Migration: typed message model (2026-12-18). Existing rows derive
  // kind/request_id from role/id at read time; new rows store them.
  for (const column of ['kind TEXT', 'request_id TEXT']) {
    try { db.exec(`ALTER TABLE messages ADD COLUMN ${column}`); } catch { /* present */ }
  }
  // Stored messages are immutable evidence of who said what: internal
  // specialist/reminder prompts and assistant narration must never
  // overwrite a user request (owner screenshot 2026-12-18). Attachment
  // metadata may still be replaced after files are stored.
  db.exec(`CREATE TRIGGER IF NOT EXISTS messages_immutable
    BEFORE UPDATE OF id, chat_id, role, content, kind, request_id ON messages
    BEGIN SELECT RAISE(ABORT, 'messages are immutable'); END;`);
  // Migration: accounts created before v0.2.8 have no auth_kind column.
  // ALTER TABLE throws when the column already exists; that is expected.
  try {
    db.exec(`ALTER TABLE accounts ADD COLUMN auth_kind TEXT NOT NULL DEFAULT 'password'`);
  } catch {
    // Column already present.
  }
  // Migration: messages created before v0.2.19 have no attachments column
  // (camera photos / uploaded files sent with a message). Old rows keep
  // the '[]' default and render exactly as before.
  try {
    db.exec(`ALTER TABLE messages ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'`);
  } catch {
    // Column already present.
  }
  return db;
}

export function getDb(): Database.Database {
  if (!db) throw new Error('Database is not initialized. Call initDb first.');
  return db;
}

/** Close the database connection (v0.2.31, data-dir move): better-sqlite3
 *  close checkpoints the WAL, so the copied local-agent.db is complete
 *  and no -wal/-shm files are left behind to copy. Safe to call when
 *  the db was never opened. After close, getDb() throws until initDb
 *  runs again — the move re-opens at the old location when it fails. */
export function closeDb(): void {
  if (!db) return;
  try {
    db.close();
  } finally {
    db = null;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

// ---- Settings ----
export function getSetting(key: string, fallback = ''): string {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row ? row.value : fallback;
}

// Restore receipts only. A crash may occur after an external effect but
// before its receipt, so recovery must never enqueue or replay an action.
export function recoverInterruptedTurns():number{
  const d=getDb();
  return d.transaction(()=>{
    const rows=d.prepare("SELECT key,value FROM settings WHERE key GLOB 'active-task:*'").all() as {key:string;value:string}[];
    const update=d.prepare('UPDATE settings SET value=? WHERE key=?');
    let recovered=0;
    const pending=d.prepare('SELECT chat_id,message_id,phase FROM pending_submissions').all() as {chat_id:string;message_id:string;phase:string}[];
    for(const item of pending){
      const last=listMessages(item.chat_id,1)[0];
      if(last?.id===item.message_id){
        addMessage(item.chat_id,'assistant',item.phase==='queued'
          ? 'ZEN restarted before execution. Your message was saved. No action was started.'
          : 'ZEN restarted during execution. Check any prior effects before retrying. Nothing was replayed.');
      }
      finishSubmission(item.message_id);
    }
    for(const row of rows){
      let task;
      try{task=JSON.parse(row.value);}catch{continue;}
      if(task?.status!=='running'||!Array.isArray(task.requestIds)||typeof task.goal!=='string')continue;
      task.status='stopped';
      task.failure='ZEN restarted during this task. Verify prior effects before continuing. No actions were replayed.';
      update.run(JSON.stringify(task),row.key);
      recovered++;
    }
    return recovered;
  })();
}

export function setSetting(key: string, value: string): void {
  // Late tool completions cannot restore a deleted chat's task memory.
  const scoped=/^(?:image-task-v1|active-task|result-validation):(.+)$/.exec(key);
  if(scoped&&!getDb().prepare('SELECT 1 FROM chats WHERE id=?').get(scoped[1]))return;
  getDb()
    .prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}

// ---- Chats ----
export function listChats(projectId: string | null | undefined, includeArchived = false): ChatRow[] {
  const d = getDb();
  const rows = (
    projectId === undefined
      ? d.prepare(`SELECT * FROM chats ${includeArchived ? '' : 'WHERE archived = 0'} ORDER BY updated_at DESC`).all()
      : d.prepare(`SELECT * FROM chats WHERE project_id ${projectId === null ? 'IS NULL' : '= ?'} ${includeArchived ? '' : 'AND archived = 0'} ORDER BY updated_at DESC`).all(
          ...(projectId === null ? [] : [projectId]),
        )
  ) as Record<string, unknown>[];
  return rows.map(toChatRow);
}

/** One chat in a search result (v0.2.35): the chat row plus the
 *  matching message, if the match was in a message rather than the
 *  title — the sidebar shows the snippet under the title so the user
 *  can see WHY the chat matched. Null snippet = the title matched. */
export interface ChatSearchResult extends ChatRow {
  snippet: string | null;
}

/** Short snippet of a message around the search word (v0.2.35).
 *  Pure, unit-tested: strips the attachment context blocks the
 *  renderer prepends to saved messages, collapses whitespace, and
 *  centers the window on the first match (about 30 chars before, 60
 *  after), with an ellipsis where text was cut. Returns null when the
 *  word is not in the message. */
export function messageSearchSnippet(content: string, query: string): string | null {
  const q = query.trim().toLowerCase();
  if (!q) return null;
  let text = String(content ?? '');
  text = text.replace(/^<photo:[^>]*>\s*/gm, '');
  text = text.replace(/^\[Uploaded document[^\]]*\][^\n]*\n?/gm, '');
  text = text.replace(/^\[Text file[^\]]*\][^\n]*\n?/gm, '');
  text = text.replace(/\s+/g, ' ').trim();
  const idx = text.toLowerCase().indexOf(q);
  if (idx < 0) return null;
  const before = 30;
  const after = 60;
  const start = Math.max(0, idx - before);
  const end = Math.min(text.length, idx + q.length + after);
  let snippet = text.slice(start, end);
  if (start > 0) snippet = `…${snippet}`;
  if (end < text.length) snippet = `${snippet}…`;
  return snippet;
}

/** Escape the LIKE wildcards in a user-typed search word, so a "%"
 *  or "_" in the query matches itself instead of everything. */
function escapeLikeWord(word: string): string {
  return word.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Find chats by title OR message content (v0.2.35). The sidebar
 *  used to match titles only, so a word that appeared only inside a
 *  chat's messages ("lady" in "draw a beautify office lady's front
 *  face…", chat titled "can you draw a cat") could never match and
 *  the sidebar said "No chats match." Archived chats never match.
 *  The snippet comes from the NEWEST matching message in the chat.
 *  An empty query returns every unarchived chat (the same list as
 *  listChats), with no snippet. */
export function searchChats(query: string): ChatSearchResult[] {
  const q = query.trim();
  const d = getDb();
  if (!q) return listChats(undefined).map((c) => ({ ...c, snippet: null }));
  const like = `%${escapeLikeWord(q)}%`;
  const rows = d
    .prepare(
      `SELECT c.*, (
         SELECT m.content FROM messages m
         WHERE m.chat_id = c.id AND m.content LIKE ? ESCAPE '\\'
         ORDER BY m.created_at DESC LIMIT 1
       ) AS match_content
       FROM chats c
       WHERE c.archived = 0
         AND (c.title LIKE ? ESCAPE '\\'
              OR EXISTS (SELECT 1 FROM messages m WHERE m.chat_id = c.id AND m.content LIKE ? ESCAPE '\\'))
       ORDER BY c.updated_at DESC`,
    )
    .all(like, like, like) as (Record<string, unknown> & { match_content?: string | null })[];
  return rows.map((r) => {
    const row = toChatRow(r);
    const titleMatches = row.title.toLowerCase().includes(q.toLowerCase());
    const snippet = titleMatches ? null : messageSearchSnippet(r.match_content ?? '', q);
    return { ...row, snippet };
  });
}

export function createChat(title: string, projectId: string | null): ChatRow {
  const id = newId();
  const now = nowIso();
  getDb()
    .prepare('INSERT INTO chats (id, title, project_id, archived, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?)')
    .run(id, title, projectId, now, now);
  return { id, title, projectId, archived: 0, createdAt: now, updatedAt: now };
}

export function renameChat(id: string, title: string): void {
  getDb().prepare('UPDATE chats SET title = ?, updated_at = ? WHERE id = ?').run(title, nowIso(), id);
}

export function archiveChat(id: string, archived: boolean): void {
  getDb().prepare('UPDATE chats SET archived = ?, updated_at = ? WHERE id = ?').run(archived ? 1 : 0, nowIso(), id);
}

export function deleteChat(id: string): void {
  const d = getDb();
  d.transaction(()=>{
    d.prepare('DELETE FROM settings WHERE key IN (?,?,?)').run(
      'image-task-v1:'+id,'active-task:'+id,'result-validation:'+id);
    d.prepare('DELETE FROM pending_submissions WHERE chat_id=?').run(id);
    d.prepare('DELETE FROM messages WHERE chat_id = ?').run(id);
    d.prepare('DELETE FROM chats WHERE id = ?').run(id);
  })();
}

export function touchChat(id: string): void {
  getDb().prepare('UPDATE chats SET updated_at = ? WHERE id = ?').run(nowIso(), id);
}

function toChatRow(r: Record<string, unknown>): ChatRow {
  return {
    id: r.id as string,
    title: r.title as string,
    projectId: (r.project_id as string | null) ?? null,
    archived: r.archived as number,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
  };
}

// ---- Messages ----
/** Parse the attachments JSON of a message row; old or corrupt rows yield []. */
export function parseMessageAttachments(raw: unknown): MessageAttachment[] {
  if (typeof raw !== 'string' || !raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (a): a is MessageAttachment =>
        typeof a === 'object' &&
        a !== null &&
        typeof (a as MessageAttachment).filename === 'string' &&
        typeof (a as MessageAttachment).storedPath === 'string',
    );
  } catch {
    return [];
  }
}

export function listMessages(chatId: string, limit = 200): MessageRow[] {
  // v0.2.37: the MOST RECENT `limit` messages, in chronological
  // order. The old query (ORDER BY created_at ASC LIMIT n) returned
  // the OLDEST n — in a chat with more than 60 messages the current
  // question was cut off and the model never saw it, which made long
  // chats silently worse the longer they got.
  const rows = getDb()
    .prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?')
    .all(chatId, limit) as Record<string, unknown>[];
  return rows.reverse().map(toMessageRow);
}

// Resolve only explicit task references, always within the owning chat.
export function linkedMessages(chatId:string,ids:string[]):MessageRow[]{
  const keys=[...new Set(ids)].slice(0,14);
  if(!keys.length)return [];
  const rows=getDb().prepare(`SELECT * FROM messages WHERE chat_id=? AND id IN (${keys.map(()=>'?').join(',')}) ORDER BY created_at,rowid`)
    .all(chatId,...keys) as Record<string,unknown>[];
  return rows.map(toMessageRow);
}

function toMessageRow(r:Record<string,unknown>):MessageRow {
  return {
    id: r.id as string,
    chatId: r.chat_id as string,
    role: r.role as 'user' | 'assistant' | 'system' | 'tool',
    kind: (r.kind as MessageRow['kind']) ?? (r.role==='user' ? 'user-request' : r.role==='assistant' ? 'assistant-result' : undefined),
    requestId: (r.request_id as string) ?? (r.role==='user' ? r.id as string : undefined),
    content: r.content as string,
    createdAt: r.created_at as string,
    attachments: parseMessageAttachments(r.attachments),
  };
}

// Never resurrect task state after a chat was deleted or a request settled.
export function setRunningTurnSetting(chatId:string,requestId:string,key:string,value:string){
  const db=getDb();
  if(!['active-task:','conversation-language:','result-validation:'].some(prefix=>key===prefix+chatId))
    throw Error('Invalid turn setting scope.');
  db.transaction(()=>{
    if(!db.prepare("SELECT 1 FROM pending_submissions WHERE chat_id=? AND message_id=? AND phase='running'").get(chatId,requestId))
      throw Error('This request is no longer active.');
    setSetting(key,value);
  })();
}
export function updateRunningTask(chatId:string,requestId:string,task:import('./content-registry.js').ActiveTask){
  if(task.requestIds.at(-1)!==requestId||task.status!=='running')throw Error('Invalid running task owner.');
  setRunningTurnSetting(chatId,requestId,'active-task:'+chatId,JSON.stringify(task));
}

// Publish a direct answer, its context links and the submission receipt
// together. A stale callback cannot attach output to a newer request.
export function completeDirectTurn(chatId:string,requestId:string,content:string,task:import('./content-registry.js').ActiveTask){
  return settleTurn(chatId,requestId,task,'done',undefined,content);
}

// Commit exactly the reply belonging to this submission, even if another
// message was appended to the conversation while the model was working.
export function settleTurn(chatId:string,requestId:string,task:import('./content-registry.js').ActiveTask,
  status:'done'|'error'|'stopped',failure?:string,content?:string,attach?:(id:string)=>void){
  const db=getDb();
  return db.transaction(()=>{
    if(task.requestIds.at(-1)!==requestId || !db.prepare(
      "DELETE FROM pending_submissions WHERE chat_id=? AND message_id=? AND phase='running'"
    ).run(chatId,requestId).changes)throw Error('This request is no longer active.');
    const saved=content===undefined?undefined:addMessage(chatId,'assistant',content);
    const state={...task,status,failure,lastResultId:saved?.id};
    setSetting('active-task:'+chatId,JSON.stringify(state));
    if(saved)attach?.(saved.id);
    return state;
  })();
}

// Prepare the whole attachment set before publishing a visible user turn.
export function commitSubmission(chatId:string,content:string,prepare:(id:string)=>MessageAttachment[],id=newId()):MessageRow {
  const attachments=prepare(id);
  const createdAt=nowIso();
  const db=getDb();
  db.transaction(()=>{
    const row=db.prepare("INSERT INTO messages (id, chat_id, role, content, created_at, attachments, kind, request_id) SELECT ?, ?, 'user', ?, ?, ?, 'user-request', ? WHERE EXISTS (SELECT 1 FROM chats WHERE id=?)")
      .run(id,chatId,content,createdAt,JSON.stringify(attachments),id,chatId);
    if(row.changes!==1)throw Error('Chat is no longer available.');
    db.prepare("INSERT INTO pending_submissions(chat_id,message_id,phase) VALUES (?,?,'queued')").run(chatId,id);
    touchChat(chatId);
  })();
  return {id,chatId,role:'user',kind:'user-request',requestId:id,content,createdAt,attachments};
}

export function stopQueuedSubmission(chatId:string,id:string){
  const db=getDb();
  return db.transaction(()=>{
    const removed=db.prepare("DELETE FROM pending_submissions WHERE chat_id=? AND message_id=? AND phase='queued'").run(chatId,id);
    if(!removed.changes)return false;
    addMessage(chatId,'assistant','Stopped before execution. Your message was saved.');
    return true;
  })();
}
export function startSubmission(chatId:string,id:string){
  return getDb().prepare("UPDATE pending_submissions SET phase='running' WHERE chat_id=? AND message_id=? AND phase='queued'").run(chatId,id).changes===1;
}
// Early exits have no new plan in many cases. Never replace an unrelated
// task or bind it to an arbitrary last message. Successful settlement is a no-op here.
export function closeUnsettledTurn(chatId:string,id:string,reply?:string,stopped=false){
  const db=getDb();
  return db.transaction(()=>{
    if(!db.prepare("DELETE FROM pending_submissions WHERE chat_id=? AND message_id=? AND phase='running'").run(chatId,id).changes)return false;
    const saved=addMessage(chatId,'assistant',reply??(stopped?'Stopped before completion. Your message was saved.':'Execution ended without a confirmed result. Your message was saved; check any prior effects before retrying.'));
    const key='active-task:'+chatId;
    let task;
    try{task=JSON.parse(getSetting(key,''));}catch{return true;}
    if(task?.status==='running'&&Array.isArray(task.requestIds)&&task.requestIds.at(-1)===id){
      task.status=stopped?'stopped':'error';
      task.failure=reply??(stopped?'Stopped before completion.':'Execution ended without a confirmed result.');
      task.lastResultId=saved.id;
      setSetting(key,JSON.stringify(task));
    }
    return true;
  })();
}
export function finishSubmission(id:string){
  return getDb().prepare('DELETE FROM pending_submissions WHERE message_id=?').run(id).changes===1;
}
export function hasSubmission(chatId:string,id:string){
  return !!getDb().prepare("SELECT 1 FROM messages WHERE chat_id=? AND id=? AND role='user'").get(chatId,id);
}

export function addMessage(
  chatId: string,
  role: MessageRow['role'],
  content: string,
  attachments: MessageAttachment[] = [],
): MessageRow {
  const id = newId();
  const now = nowIso();
  // Only renderable typed artifacts persist. Internal instructions,
  // specialist tasks and tool receipts never become chat bubbles.
  if (role !== 'user' && role !== 'assistant')
    throw Error('Internal artifacts must not be stored as chat messages.');
  const kind = role === 'user' ? 'user-request' as const : 'assistant-result' as const;
  getDb()
    .prepare('INSERT INTO messages (id, chat_id, role, content, created_at, attachments, kind, request_id) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM chats WHERE id=?)')
    .run(id, chatId, role, content, now, JSON.stringify(attachments), kind, role === 'user' ? id : null, chatId);
  touchChat(chatId);
  return { id, chatId, role, kind, requestId: role === 'user' ? id : undefined, content, createdAt: now, attachments };
}

/** Replace a message's attachments (used after its files are stored). */
export function updateMessageAttachments(id: string, attachments: MessageAttachment[]): void {
  getDb()
    .prepare('UPDATE messages SET attachments = ? WHERE id = ?')
    .run(JSON.stringify(attachments), id);
}

// ---- Projects ----
export function listProjects(): ProjectRow[] {
  const rows = getDb().prepare('SELECT * FROM projects ORDER BY created_at ASC').all() as Record<string, unknown>[];
  return rows.map(toProjectRow);
}

export function createProject(name: string, folderPath: string, permissions: ProjectPermissions): ProjectRow {
  const id = newId();
  const now = nowIso();
  getDb()
    .prepare('INSERT INTO projects (id, name, folder_path, notes, permissions, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, name, folderPath, '', JSON.stringify(permissions), now);
  return { id, name, folderPath, notes: '', permissions, createdAt: now };
}

export function getProject(id: string): ProjectRow | undefined {
  const row = getDb().prepare('SELECT * FROM projects WHERE id = ?').get(id) as Record<string, unknown> | undefined;
  return row ? toProjectRow(row) : undefined;
}

export function updateProject(id: string, patch: Partial<Pick<ProjectRow, 'name' | 'folderPath' | 'notes' | 'permissions'>>): void {
  const current = getProject(id);
  if (!current) throw new Error(`Project not found: ${id}`);
  const next = { ...current, ...patch };
  getDb()
    .prepare('UPDATE projects SET name = ?, folder_path = ?, notes = ?, permissions = ? WHERE id = ?')
    .run(next.name, next.folderPath, next.notes, JSON.stringify(next.permissions), id);
}

export function deleteProject(id: string): void {
  getDb().prepare('DELETE FROM projects WHERE id = ?').run(id);
}

function toProjectRow(r: Record<string, unknown>): ProjectRow {
  return {
    id: r.id as string,
    name: r.name as string,
    folderPath: r.folder_path as string,
    notes: r.notes as string,
    permissions: JSON.parse(r.permissions as string) as ProjectPermissions,
    createdAt: r.created_at as string,
  };
}

// ---- Memories ----
export function listMemories(scope: 'global' | 'project', projectId: string | null = null): MemoryRow[] {
  const rows = getDb()
    .prepare('SELECT * FROM memories WHERE scope = ? AND project_id IS ? ORDER BY key ASC')
    .all(scope, projectId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id as string,
    scope: r.scope as 'global' | 'project',
    projectId: (r.project_id as string | null) ?? null,
    key: r.key as string,
    value: r.value as string,
    createdAt: r.created_at as string,
  }));
}

export function setMemory(scope: 'global' | 'project', projectId: string | null, key: string, value: string): MemoryRow {
  const d = getDb();
  const existing = d
    .prepare('SELECT id FROM memories WHERE scope = ? AND project_id IS ? AND key = ?')
    .get(scope, projectId, key) as { id: string } | undefined;
  const now = nowIso();
  if (existing) {
    d.prepare('UPDATE memories SET value = ? WHERE id = ?').run(value, existing.id);
    return { id: existing.id, scope, projectId, key, value, createdAt: now };
  }
  const id = newId();
  d.prepare('INSERT INTO memories (id, scope, project_id, key, value, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id, scope, projectId, key, value, now,
  );
  return { id, scope, projectId, key, value, createdAt: now };
}

export function deleteMemory(id: string): void {
  getDb().prepare('DELETE FROM memories WHERE id = ?').run(id);
}

// ---- Tasks ----
export function listTasks(projectId: string | null | undefined): TaskRow[] {
  const d = getDb();
  const rows = (
    projectId === undefined
      ? d.prepare('SELECT * FROM tasks ORDER BY created_at ASC').all()
      : d.prepare(`SELECT * FROM tasks WHERE project_id ${projectId === null ? 'IS NULL' : '= ?'} ORDER BY created_at ASC`).all(
          ...(projectId === null ? [] : [projectId]),
        )
  ) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id as string,
    title: r.title as string,
    status: r.status as 'open' | 'done',
    projectId: (r.project_id as string | null) ?? null,
    dueAt: (r.due_at as string | null) ?? null,
    createdAt: r.created_at as string,
  }));
}

export function createTask(title: string, projectId: string | null, dueAt: string | null): TaskRow {
  const id = newId();
  const now = nowIso();
  getDb()
    .prepare('INSERT INTO tasks (id, title, status, project_id, due_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, title, 'open', projectId, dueAt, now);
  return { id, title, status: 'open', projectId, dueAt, createdAt: now };
}

export function setTaskStatus(id: string, status: 'open' | 'done'): void {
  getDb().prepare('UPDATE tasks SET status = ? WHERE id = ?').run(status, id);
}

// ---- Watches (recurring checks) ----
export function listWatches(): WatchRow[] {
  const rows = getDb().prepare('SELECT * FROM watches ORDER BY created_at ASC').all() as Record<string, unknown>[];
  return rows.map(toWatchRow);
}

export function createWatch(name: string, kind: 'email' | 'web', config: Record<string, unknown>): WatchRow {
  const id = newId();
  const now = nowIso();
  getDb()
    .prepare('INSERT INTO watches (id, name, kind, config, active, last_run_at, next_run_at, created_at) VALUES (?, ?, ?, ?, 1, NULL, NULL, ?)')
    .run(id, name, kind, JSON.stringify(config), now);
  return { id, name, kind, config, active: 1, lastRunAt: null, nextRunAt: null, createdAt: now };
}

export function setWatchActive(id: string, active: boolean): void {
  getDb().prepare('UPDATE watches SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
}

export function deleteWatch(id: string): void {
  getDb().prepare('DELETE FROM watches WHERE id = ?').run(id);
}

export function markWatchRun(id: string, nextRunAt: string | null): void {
  getDb().prepare('UPDATE watches SET last_run_at = ?, next_run_at = ? WHERE id = ?').run(nowIso(), nextRunAt, id);
}

// ---- Scheduled jobs (v0.2.28) ----
// Recurring / one-off work the user asked for in plain chat language
// ("every morning 7am scan my mailbox"). Stored in the app database
// so jobs survive restarts; run by the Scheduler's 60 s tick.

export function listScheduledJobs(): ScheduledJobRow[] {
  const rows = getDb().prepare('SELECT * FROM scheduled_jobs ORDER BY created_at ASC').all() as Record<string, unknown>[];
  return rows.map(toScheduledJobRow);
}

export function createScheduledJob(
  name: string,
  kind: ScheduledJobKind,
  schedule: string,
  config: Record<string, unknown>,
  nextRunAt: string | null,
): ScheduledJobRow {
  const id = newId();
  const now = nowIso();
  getDb()
    .prepare(
      'INSERT INTO scheduled_jobs (id, name, kind, schedule, config, active, last_run_at, next_run_at, last_result, created_at) VALUES (?, ?, ?, ?, ?, 1, NULL, ?, NULL, ?)',
    )
    .run(id, name, kind, schedule, JSON.stringify(config), nextRunAt, now);
  return {
    id,
    name,
    kind,
    schedule,
    config: JSON.stringify(config),
    active: 1,
    lastRunAt: null,
    nextRunAt,
    lastResult: null,
    createdAt: now,
  };
}

export function deleteScheduledJob(id: string): void {
  getDb().prepare('DELETE FROM scheduled_jobs WHERE id = ?').run(id);
}

export function setScheduledJobActive(id: string, active: boolean): void {
  getDb().prepare('UPDATE scheduled_jobs SET active = ? WHERE id = ?').run(active ? 1 : 0, id);
}

// undefined keeps a manual run independent from the next scheduled run.
// null completes a one-off job. A failed write rolls back the whole result.
export function publishScheduledResult(jobId:string,resolveChat:()=>{id:string},title:string,
  body:string,summary:string,next:string|null|undefined){
  return getDb().transaction(()=>{
    const chat=resolveChat();
    addMessage(chat.id,'assistant',body);
    addNotification('scheduled-job',title,summary,chat.id);
    if(next!==undefined){
      markScheduledJobRun(jobId,next,summary);
      if(next===null)setScheduledJobActive(jobId,false);
    }
    return chat;
  })();
}

export function markScheduledJobRun(id: string, nextRunAt: string | null, lastResult: string | null): void {
  getDb()
    .prepare('UPDATE scheduled_jobs SET last_run_at = ?, next_run_at = ?, last_result = ? WHERE id = ?')
    .run(nowIso(), nextRunAt, lastResult, id);
}

function toScheduledJobRow(r: Record<string, unknown>): ScheduledJobRow {
  return {
    id: r.id as string,
    name: r.name as string,
    kind: r.kind as ScheduledJobKind,
    schedule: r.schedule as string,
    config: r.config as string,
    active: r.active as number,
    lastRunAt: (r.last_run_at as string | null) ?? null,
    nextRunAt: (r.next_run_at as string | null) ?? null,
    lastResult: (r.last_result as string | null) ?? null,
    createdAt: r.created_at as string,
  };
}

function toWatchRow(r: Record<string, unknown>): WatchRow {
  return {
    id: r.id as string,
    name: r.name as string,
    kind: r.kind as 'email' | 'web',
    config: JSON.parse(r.config as string) as Record<string, unknown>,
    active: r.active as number,
    lastRunAt: (r.last_run_at as string | null) ?? null,
    nextRunAt: (r.next_run_at as string | null) ?? null,
    createdAt: r.created_at as string,
  };
}

// ---- Accounts ----
export function listAccounts(): AccountRow[] {
  const rows = getDb().prepare('SELECT * FROM accounts ORDER BY created_at ASC').all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id as string,
    label: r.label as string,
    kind: r.kind as 'imap' | 'smtp' | 'graph',
    host: r.host as string,
    port: r.port as number,
    secure: r.secure as number,
    username: r.username as string,
    credentialKey: r.credential_key as string,
    authKind: (r.auth_kind as string) === 'oauth' ? 'oauth' : 'password',
    createdAt: r.created_at as string,
  }));
}

export function addAccount(a: Omit<AccountRow, 'id' | 'createdAt'>): AccountRow {
  const id = newId();
  const now = nowIso();
  getDb()
    .prepare(
      'INSERT INTO accounts (id, label, kind, host, port, secure, username, credential_key, auth_kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(id, a.label, a.kind, a.host, a.port, a.secure, a.username, a.credentialKey, a.authKind ?? 'password', now);
  return { ...a, authKind: a.authKind ?? 'password', id, createdAt: now };
}

export function deleteAccount(id: string): void {
  getDb().prepare('DELETE FROM accounts WHERE id = ?').run(id);
}

/** Update an email account's connection details (label, host, port,
 *  username). The stored password is untouched — it is replaced only by
 *  the caller when a new password is supplied. */
export function updateAccount(id: string, patch: { label: string; host: string; port: number; secure: number; username: string }): void {
  getDb()
    .prepare('UPDATE accounts SET label = ?, host = ?, port = ?, secure = ?, username = ? WHERE id = ?')
    .run(patch.label, patch.host, patch.port, patch.secure, patch.username, id);
}

// ---- Messaging channels (v0.2.38, WeChat gateway) ----
export function saveChannelAccount(a: Omit<ChannelAccountRow, 'createdAt' | 'updatedAt'>): ChannelAccountRow {
  const now = nowIso();
  const existing = getDb()
    .prepare('SELECT created_at FROM channel_accounts WHERE channel = ? AND account_id = ?')
    .get(a.channel, a.accountId) as { created_at: string } | undefined;
  getDb()
    .prepare(
      `INSERT INTO channel_accounts (channel, account_id, user_id, base_url, display_name, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(channel, account_id) DO UPDATE SET
         user_id = excluded.user_id, base_url = excluded.base_url,
         display_name = excluded.display_name, status = excluded.status, updated_at = excluded.updated_at`,
    )
    .run(a.channel, a.accountId, a.userId, a.baseUrl, a.displayName, a.status, existing?.created_at ?? now, now);
  return { ...a, createdAt: existing?.created_at ?? now, updatedAt: now };
}

export function getChannelAccount(channel: string): ChannelAccountRow | undefined {
  const row = getDb()
    .prepare('SELECT * FROM channel_accounts WHERE channel = ? ORDER BY updated_at DESC LIMIT 1')
    .get(channel) as Record<string, unknown> | undefined;
  if (!row) return undefined;
  return {
    channel: row.channel as string,
    accountId: row.account_id as string,
    userId: row.user_id as string,
    baseUrl: row.base_url as string,
    displayName: row.display_name as string,
    status: row.status as string,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

export function deleteChannelAccount(channel: string, accountId: string): void {
  getDb().prepare('DELETE FROM channel_accounts WHERE channel = ? AND account_id = ?').run(channel, accountId);
  getDb().prepare('DELETE FROM channel_allowlist WHERE channel = ? AND account_id = ?').run(channel, accountId);
}

export function listChannelSenders(channel: string, accountId: string): ChannelSenderRow[] {
  const rows = getDb()
    .prepare('SELECT * FROM channel_allowlist WHERE channel = ? AND account_id = ? ORDER BY created_at ASC')
    .all(channel, accountId) as Record<string, unknown>[];
  return rows.map((r) => ({
    channel: r.channel as string,
    accountId: r.account_id as string,
    senderId: r.sender_id as string,
    senderName: r.sender_name as string,
    status: (r.status as string) === 'approved' ? 'approved' : (r.status as string) === 'blocked' ? 'blocked' : 'pending',
    createdAt: r.created_at as string,
  }));
}

export function getChannelSender(channel: string, accountId: string, senderId: string): ChannelSenderRow | undefined {
  const row = getDb()
    .prepare('SELECT * FROM channel_allowlist WHERE channel = ? AND account_id = ? AND sender_id = ?')
    .get(channel, accountId, senderId) as Record<string, unknown> | undefined;
  if (!row) return undefined;
  return {
    channel: row.channel as string,
    accountId: row.account_id as string,
    senderId: row.sender_id as string,
    senderName: row.sender_name as string,
    status: (row.status as string) === 'approved' ? 'approved' : (row.status as string) === 'blocked' ? 'blocked' : 'pending',
    createdAt: row.created_at as string,
  };
}

/** Insert a sender as pending, or keep the existing status when one is set. */
export function upsertChannelSender(
  channel: string,
  accountId: string,
  senderId: string,
  senderName: string,
  status: ChannelSenderRow['status'] = 'pending',
): ChannelSenderRow {
  const existing = getChannelSender(channel, accountId, senderId);
  if (existing) return existing;
  const now = nowIso();
  getDb()
    .prepare('INSERT INTO channel_allowlist (channel, account_id, sender_id, sender_name, status, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(channel, accountId, senderId, senderName, status, now);
  return { channel, accountId, senderId, senderName, status, createdAt: now };
}

export function setChannelSenderStatus(
  channel: string,
  accountId: string,
  senderId: string,
  status: ChannelSenderRow['status'],
): void {
  getDb()
    .prepare('UPDATE channel_allowlist SET status = ? WHERE channel = ? AND account_id = ? AND sender_id = ?')
    .run(status, channel, accountId, senderId);
}

export function deleteChannelSender(channel: string, accountId: string, senderId: string): void {
  getDb()
    .prepare('DELETE FROM channel_allowlist WHERE channel = ? AND account_id = ? AND sender_id = ?')
    .run(channel, accountId, senderId);
}

// ---- Calendar events ----
export function listEvents(fromIso: string, toIso: string): EventRow[] {
  const rows = getDb()
    .prepare('SELECT * FROM events WHERE start_at >= ? AND start_at < ? ORDER BY start_at ASC')
    .all(fromIso, toIso) as Record<string, unknown>[];
  return rows.map(toEventRow);
}

export function addEvent(e: Omit<EventRow, 'id' | 'createdAt'>): EventRow {
  const id = newId();
  const now = nowIso();
  getDb()
    .prepare('INSERT INTO events (id, title, start_at, end_at, location, notes, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, e.title, e.startAt, e.endAt, e.location, e.notes, e.source, now);
  return { ...e, id, createdAt: now };
}

export function deleteEvent(id: string): void {
  getDb().prepare('DELETE FROM events WHERE id = ?').run(id);
}

function toEventRow(r: Record<string, unknown>): EventRow {
  return {
    id: r.id as string,
    title: r.title as string,
    startAt: r.start_at as string,
    endAt: r.end_at as string,
    location: r.location as string,
    notes: r.notes as string,
    source: r.source as string,
    createdAt: r.created_at as string,
  };
}

// ---- Reminders ----
export function listReminders(includeDone = false): ReminderRow[] {
  const rows = getDb()
    .prepare(`SELECT * FROM reminders ${includeDone ? '' : 'WHERE done = 0'} ORDER BY remind_at ASC`)
    .all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id as string,
    title: r.title as string,
    remindAt: r.remind_at as string,
    done: r.done as number,
    createdAt: r.created_at as string,
  }));
}

export function addReminder(title: string, remindAt: string): ReminderRow {
  const id = newId();
  const now = nowIso();
  getDb()
    .prepare('INSERT INTO reminders (id, title, remind_at, done, created_at) VALUES (?, ?, ?, 0, ?)')
    .run(id, title, remindAt, now);
  return { id, title, remindAt, done: 0, createdAt: now };
}

export function completeReminder(id: string): void {
  getDb().prepare('UPDATE reminders SET done = 1 WHERE id = ?').run(id);
}

// ---- Paired phone devices (companion app) ----
// Only a SHA-256 hash of each device token is stored; the token itself lives
// on the phone. Revoking a device deletes its row.
export interface DeviceRow {
  id: string;
  name: string;
  tokenHash: string;
  createdAt: string;
  lastSeenAt: string | null;
}

export function addDevice(name: string, tokenHash: string): DeviceRow {
  const id = newId();
  const now = nowIso();
  getDb()
    .prepare('INSERT INTO devices (id, name, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?, NULL)')
    .run(id, name, tokenHash, now);
  return { id, name, tokenHash, createdAt: now, lastSeenAt: null };
}

export function listDevices(): DeviceRow[] {
  const rows = getDb().prepare('SELECT * FROM devices ORDER BY created_at ASC').all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id as string,
    name: r.name as string,
    tokenHash: r.token_hash as string,
    createdAt: r.created_at as string,
    lastSeenAt: (r.last_seen_at as string | null) ?? null,
  }));
}

export function findDeviceByTokenHash(tokenHash: string): DeviceRow | undefined {
  const r = getDb().prepare('SELECT * FROM devices WHERE token_hash = ?').get(tokenHash) as
    | Record<string, unknown>
    | undefined;
  if (!r) return undefined;
  return {
    id: r.id as string,
    name: r.name as string,
    tokenHash: r.token_hash as string,
    createdAt: r.created_at as string,
    lastSeenAt: (r.last_seen_at as string | null) ?? null,
  };
}

export function touchDevice(id: string): void {
  getDb().prepare('UPDATE devices SET last_seen_at = ? WHERE id = ?').run(nowIso(), id);
}

export function removeDevice(id: string): void {
  getDb().prepare('DELETE FROM devices WHERE id = ?').run(id);
}

// ---- Completion notifications (for the companion phone app) ----
export interface NotificationRow {
  id: string;
  kind: string;
  title: string;
  body: string;
  chatId: string | null;
  createdAt: string;
  read: number;
}

export function addNotification(kind: string, title: string, body: string, chatId: string | null = null): NotificationRow {
  const id = newId();
  const now = nowIso();
  getDb()
    .prepare('INSERT INTO notifications (id, kind, title, body, chat_id, created_at, read) VALUES (?, ?, ?, ?, ?, ?, 0)')
    .run(id, kind, title, body, chatId, now);
  return { id, kind, title, body, chatId, createdAt: now, read: 0 };
}

export function listNotifications(unreadOnly = false): NotificationRow[] {
  const rows = getDb()
    .prepare(`SELECT * FROM notifications ${unreadOnly ? 'WHERE read = 0 ' : ''}ORDER BY created_at DESC LIMIT 50`)
    .all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: r.id as string,
    kind: r.kind as string,
    title: r.title as string,
    body: r.body as string,
    chatId: (r.chat_id as string | null) ?? null,
    createdAt: r.created_at as string,
    read: r.read as number,
  }));
}

export function markNotificationsRead(): void {
  getDb().prepare('UPDATE notifications SET read = 1 WHERE read = 0').run();
}

// ---- Tracked goals & commitments (goals-tracking.ts owns the rules) ----
function toTrackedItem(r: Record<string, unknown>): TrackedItem {
  let activity: TrackedItem['activity'] = [];
  try {
    const parsed = JSON.parse(String(r.activity ?? '[]')) as unknown;
    if (Array.isArray(parsed)) {
      activity = parsed.filter((a): a is { at: string; note: string } =>
        !!a && typeof a === 'object' && typeof (a as { note?: unknown }).note === 'string');
    }
  } catch { activity = []; }
  return {
    id: r.id as string,
    kind: r.kind as TrackedItem['kind'],
    title: r.title as string,
    detail: (r.detail as string) ?? '',
    status: r.status as TrackedItem['status'],
    dueAt: (r.due_at as string | null) ?? null,
    projectId: (r.project_id as string | null) ?? null,
    activity,
    closeEvidence: (r.close_evidence as string | null) ?? null,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    closedAt: (r.closed_at as string | null) ?? null,
  };
}

export function listTrackedItems(projectId?: string | null): TrackedItem[] {
  const rows = (projectId === undefined
    ? getDb().prepare('SELECT * FROM tracked_items ORDER BY created_at ASC').all()
    : getDb().prepare(`SELECT * FROM tracked_items WHERE project_id ${projectId === null ? 'IS NULL' : '= ?'} ORDER BY created_at ASC`)
        .all(...(projectId === null ? [] : [projectId]))) as Record<string, unknown>[];
  return rows.map(toTrackedItem);
}

export function getTrackedItem(id: string): TrackedItem | null {
  const row = getDb().prepare('SELECT * FROM tracked_items WHERE id = ?').get(id) as
    Record<string, unknown> | undefined;
  return row ? toTrackedItem(row) : null;
}

export function createTrackedItem(input: {
  kind: TrackedItem['kind']; title: string; detail: string;
  dueAt: string | null; projectId: string | null;
}): TrackedItem {
  const id = newId();
  const now = nowIso();
  getDb().prepare(
    `INSERT INTO tracked_items (id, kind, title, detail, status, due_at, project_id, activity, close_evidence, created_at, updated_at, closed_at)
     VALUES (?, ?, ?, ?, 'open', ?, ?, '[]', NULL, ?, ?, NULL)`,
  ).run(id, input.kind, input.title, input.detail, input.dueAt, input.projectId, now, now);
  return getTrackedItem(id)!;
}

export function updateTrackedItem(id: string, patch: Partial<TrackedItem>): TrackedItem | null {
  const current = getTrackedItem(id);
  if (!current) return null;
  const next = { ...current, ...patch, id: current.id, createdAt: current.createdAt };
  getDb().prepare(
    `UPDATE tracked_items SET kind=?, title=?, detail=?, status=?, due_at=?, project_id=?,
     activity=?, close_evidence=?, updated_at=?, closed_at=? WHERE id=?`,
  ).run(next.kind, next.title, next.detail, next.status, next.dueAt, next.projectId,
    JSON.stringify(next.activity), next.closeEvidence, next.updatedAt, next.closedAt, id);
  return getTrackedItem(id);
}

export function deleteTrackedItem(id: string): void {
  getDb().prepare('DELETE FROM tracked_items WHERE id = ?').run(id);
}
