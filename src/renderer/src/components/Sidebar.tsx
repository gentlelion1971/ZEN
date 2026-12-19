import React, { useEffect, useRef, useState } from 'react';
import type { View } from '../App';
import type { ChatSearchResult, ChatSummary, Project } from '../../../preload/preload.js';
import Avatar from './Avatar.js';
import type { AvatarActivity } from './Avatar';

interface Props {
  view: View;
  onNavigate: (v: View) => void;
  selectedChatId: string | null;
  selectedProjectId: string | null;
  onOpenChat: (chatId: string | null, projectId: string | null) => void;
  avatarUrl: string | null;
  /** The assistant's current activity (idle / speaking / listening) —
   *  the avatar animates to show it (v0.2.23). */
  avatarActivity?: AvatarActivity;
  /** Shared mouth level (0 closed … 1 wide open), written by the speech
   *  amplitude driver — a ref, so lip-sync never re-renders (v0.2.36). */
  mouthLevelRef?: { current: number };
  /** The selected chat model, shown under the avatar (v0.2.24) — e.g.
   *  "qwen3:14b". Null while the model list is still loading. */
  modelLabel: string | null;
  /** True when the selected model is a remote (API) model: the "Runs
   *  fully offline" line must not show then — it would be false. */
  modelRemote: boolean;
}

/** One chat row: title button plus a "⋯" menu (Rename / Archive / Delete).
 *  The menu is always visible (muted) so the actions are discoverable.
 *  Rename edits the title inline (Enter saves, Escape cancels). Delete
 *  asks inline first — deleting a chat is destructive — and if the deleted
 *  or archived chat is the one currently open, the app falls back to an
 *  empty chat view instead of showing a chat that is no longer listed. */
function ChatRow({
  chat,
  active,
  onOpen,
  onRename,
  onArchive,
  onDelete,
  snippet,
}: {
  chat: ChatSummary;
  active: boolean;
  onOpen: () => void;
  onRename: (id: string, title: string) => Promise<void>;
  onArchive: (id: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  /** Message snippet that matched the search (v0.2.35) — shown under
   *  the title so the user can see WHY the chat matched. Undefined
   *  when there is no active search or the title matched. */
  snippet?: string | null;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(chat.title);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const renameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renaming) renameRef.current?.focus();
  }, [renaming]);

  const closeMenu = () => {
    setMenuOpen(false);
    setConfirmingDelete(false);
  };

  const saveRename = async (cancelled: boolean) => {
    const next = renameValue.trim();
    setRenaming(false);
    if (!cancelled && next && next !== chat.title) await onRename(chat.id, next);
    setRenameValue(chat.title);
  };

  return (
    <div className={`chat-row ${active ? 'active' : ''}`}>
      <div className="chat-row-main">
      {renaming ? (
        <input
          ref={renameRef}
          className="chat-rename-input"
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void saveRename(false);
            if (e.key === 'Escape') void saveRename(true);
          }}
          onBlur={() => void saveRename(false)}
          aria-label="Chat title"
        />
      ) : (
        <button
          className={`nav-item ${active ? 'active' : ''}`}
          onClick={onOpen}
          title={chat.title}
        >
          <span className="dot" />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{chat.title}</span>
        </button>
      )}
      {snippet && (
        <div className="chat-search-snippet" title={snippet}>
          {snippet}
        </div>
      )}
      </div>
      {!renaming && (
        <button
          className="chat-menu-btn"
          onClick={() => (menuOpen ? closeMenu() : setMenuOpen(true))}
          title="Chat options"
          aria-label={`Options for ${chat.title}`}
        >
          ⋯
        </button>
      )}
      {menuOpen && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 30 }}
            onClick={closeMenu}
          />
          <div className="chat-menu">
            {confirmingDelete ? (
              <>
                <div className="menu-confirm">Delete this chat?</div>
                <button
                  className="danger-item"
                  onClick={async () => {
                    closeMenu();
                    await onDelete(chat.id);
                  }}
                >
                  Delete
                </button>
                <button onClick={() => setConfirmingDelete(false)}>Cancel</button>
              </>
            ) : (
              <>
                <button
                  onClick={() => {
                    closeMenu();
                    setRenameValue(chat.title);
                    setRenaming(true);
                  }}
                >
                  Rename
                </button>
                <button
                  onClick={async () => {
                    closeMenu();
                    await onArchive(chat.id);
                  }}
                >
                  Archive
                </button>
                <button className="danger-item" onClick={() => setConfirmingDelete(true)}>
                  Delete
                </button>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export default function Sidebar({ view, onNavigate, selectedChatId, selectedProjectId, onOpenChat, avatarUrl, avatarActivity, mouthLevelRef, modelLabel, modelRemote }: Props) {
  const [displayName, setDisplayName] = useState('ZEN');
  useEffect(() => {
    const profile = (window.agent as unknown as { profile?: {
      status(): Promise<{ displayName: string }>;
      onChanged(h: (v: { displayName: string }) => void): () => void;
    } }).profile;
    if (!profile) return;
    void profile.status().then(v => setDisplayName(v.displayName || 'ZEN'), () => undefined);
    return profile.onChanged(v => setDisplayName(v.displayName || 'ZEN'));
  }, []);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [newProjectName, setNewProjectName] = useState('');
  const [search, setSearch] = useState('');
  /** Search results from the main process (v0.2.35): titles AND
   *  message content. Null = no search active (empty query) — the
   *  list then filters by title locally, exactly as before. While a
   *  search is in flight the results stay null and the list shows
   *  "Searching…" instead of a stale title-only filter. */
  const [searchResults, setSearchResults] = useState<ChatSearchResult[] | null>(null);
  const searchSeq = useRef(0);

  const refresh = () => {
    // v0.2.32: an IPC list call resolves null instead of rejecting when
    // the main process has nothing to return — .catch never runs, so
    // the null would land in state and `projects.filter` in the render
    // below would throw, unmounting the whole app (the sidebar sits
    // outside the Settings ErrorBoundary, so the ROOT boundary caught
    // it — this is the exact 18b harness failure). A null list is an
    // empty list, never a crash.
    window.agent.chats.list().then((v) => setChats(Array.isArray(v) ? v : [])).catch(() => undefined);
    window.agent.projects.list().then((v) => setProjects(Array.isArray(v) ? v : [])).catch(() => undefined);
    // A rename / archive / delete while a search is active must
    // re-run the search, or the results would show the old titles.
    if (search.trim()) {
      const seq = ++searchSeq.current;
      window.agent.chats
        .search(search.trim())
        .then((v) => {
          if (searchSeq.current === seq) setSearchResults(Array.isArray(v) ? v : []);
        })
        .catch(() => undefined);
    }
  };

  /** The chat list used to load only once, when the app started — so a chat
   *  created by typing in an empty ChatView never appeared in the sidebar,
   *  and after visiting Settings there was no way back to it (the sidebar
   *  had no Chat item either): the user had to press "+ New chat" and got a
   *  fresh empty chat while the old one looked gone. Refresh whenever the
   *  view or the selected chat changes, so new chats and renames show up. */
  useEffect(refresh, [view, selectedChatId]);

  /** A chat created or updated outside the UI (v0.2.38: an inbound
   *  WeChat message) must appear in the sidebar without the user
   *  having to navigate away and back. */
  useEffect(() => {
    const off = window.agent.chats.onChanged(() => refresh());
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Sidebar search (v0.2.35): titles AND message content, via the
   *  main process (the renderer never sees the messages table). A
   *  200 ms debounce keeps one IPC call per pause in typing instead
   *  of one per keystroke; the sequence guard drops stale responses
   *  when a newer query already finished. */
  useEffect(() => {
    const q = search.trim();
    if (!q) {
      setSearchResults(null);
      return;
    }
    const timer = setTimeout(() => {
      const seq = ++searchSeq.current;
      window.agent.chats
        .search(q)
        .then((v) => {
          if (searchSeq.current === seq) setSearchResults(Array.isArray(v) ? v : []);
        })
        .catch(() => undefined);
    }, 200);
    return () => clearTimeout(timer);
  }, [search]);

  const createChat = async (projectId: string | null) => {
    const chat = await window.agent.chats.create('New chat', projectId);
    refresh();
    onOpenChat(chat.id, projectId);
  };

  const createProject = async () => {
    const name = newProjectName.trim();
    if (!name) return;
    const folder = await window.agent.files.pickFolder();
    if (folder === null) return;
    await window.agent.projects.create(name, folder);
    setNewProjectName('');
    refresh();
  };

  const renameChat = async (id: string, title: string) => {
    await window.agent.chats.rename(id, title);
    refresh();
  };

  /** Archive / delete the chat; if it is the one currently open, fall back
   *  to an empty chat view instead of showing a chat that is no longer in
   *  the list. */
  const removeChatFromList = async (id: string, archive: boolean) => {
    if (archive) await window.agent.chats.archive(id, true);
    else await window.agent.chats.remove(id);
    if (selectedChatId === id) onOpenChat(null, null);
    refresh();
  };

  const query = search.trim().toLowerCase();
  const matches = (text: string) => !query || text.toLowerCase().includes(query);
  // Defense in depth (v0.2.32): the lists are guarded at load time
  // above, but the sidebar renders on every view — never let a null
  // list reach .filter here, or the whole app unmounts.
  const safeChats = chats ?? [];
  const safeProjects = projects ?? [];
  // v0.2.35: with a search active, the main process decides which
  // chats match (title OR message content) — the snippet map carries
  // the matching message for the row. Without a search, the old
  // title-only filter applies (empty query matches everything).
  const searching = query !== '' && searchResults === null;
  const searchSnippets =
    searchResults === null ? null : new Map(searchResults.map((r) => [r.id, r.snippet]));
  const chatMatches = (c: ChatSummary) =>
    searchSnippets !== null ? searchSnippets.has(c.id) : matches(c.title);
  const chatSnippet = (c: ChatSummary) => (searchSnippets === null ? null : (searchSnippets.get(c.id) ?? null));
  const mainChats = safeChats.filter((c) => c.projectId === null && !c.archived && chatMatches(c));

  return (
    <div className="sidebar">
      <div className="sidebar-brand">
        {/* Living avatar (v0.2.36): 64 px so the face — blink, mouth,
          smile — is actually visible; click it to see it large. */}
        <Avatar imageUrl={avatarUrl} size={64} activity={avatarActivity} mouthLevelRef={mouthLevelRef} />
        <div className="brand-text">
          <h1>{displayName}</h1>
        </div>
      </div>
      {modelLabel && (
        <div className="sidebar-model">
          <div className="sidebar-model-name">{modelLabel}</div>
          <div className="sidebar-model-note">{modelRemote ? 'Remote model' : 'Runs fully offline'}</div>
        </div>
      )}
      <input
        className="sidebar-search"
        placeholder="Search chats…"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        aria-label="Search chats"
      />
      <button className="btn primary" onClick={() => createChat(null)}>+ New chat</button>
      <div className="section">Main chat</div>
      {searching && <div className="muted" style={{ padding: '0 10px' }}>Searching…</div>}
      {!searching && mainChats.length === 0 && <div className="muted" style={{ padding: '0 10px' }}>{query ? 'No chats match.' : 'No chats yet.'}</div>}
      {!searching && mainChats.map((c) => (
        <ChatRow
          key={c.id}
          chat={c}
          active={view === 'chat' && selectedChatId === c.id && selectedProjectId === null}
          onOpen={() => onOpenChat(c.id, null)}
          onRename={renameChat}
          onArchive={(id) => removeChatFromList(id, true)}
          onDelete={(id) => removeChatFromList(id, false)}
          snippet={chatSnippet(c)}
        />
      ))}
      <div className="section">Projects</div>
      {safeProjects.filter((p) => matches(p.name)).map((p) => {
        const projectChats = safeChats.filter((c) => c.projectId === p.id && !c.archived && chatMatches(c));
        const isSelected = view === 'chat' && selectedProjectId === p.id;
        return (
          <div key={p.id}>
            <button
              className={`nav-item ${isSelected ? 'active' : ''}`}
              onClick={() => {
                if (projectChats.length > 0) onOpenChat(projectChats[0].id, p.id);
                else createChat(p.id);
              }}
            >
              <span className="dot" style={{ background: 'var(--accent)' }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.name}</span>
            </button>
            {isSelected && projectChats.map((c) => (
              <div key={c.id} style={{ paddingLeft: 18 }}>
                <ChatRow
                  chat={c}
                  active={selectedChatId === c.id}
                  onOpen={() => onOpenChat(c.id, p.id)}
                  onRename={renameChat}
                  onArchive={(id) => removeChatFromList(id, true)}
                  onDelete={(id) => removeChatFromList(id, false)}
                  snippet={chatSnippet(c)}
                />
              </div>
            ))}
            {isSelected && (
              <button className="nav-item" style={{ paddingLeft: 30 }} onClick={() => createChat(p.id)}>
                + New chat in project
              </button>
            )}
          </div>
        );
      })}
      <div className="row" style={{ padding: '4px 8px' }}>
        <input
          placeholder="New project name"
          value={newProjectName}
          onChange={(e) => setNewProjectName(e.target.value)}
          style={{ flex: 1, borderRadius: 8, padding: '6px 8px' }}
        />
        <button className="btn" onClick={createProject}>Add</button>
      </div>
      <div className="section">Tools</div>
      <button className={`nav-item ${view === 'today' ? 'active' : ''}`} onClick={() => onNavigate('today')}>Today</button>
      <button className={`nav-item ${view === 'chat' ? 'active' : ''}`} onClick={() => onNavigate('chat')}>Chat</button>
      <button className={`nav-item ${view === 'email' ? 'active' : ''}`} onClick={() => onNavigate('email')}>Email</button>
      <button className={`nav-item ${view === 'calendar' ? 'active' : ''}`} onClick={() => onNavigate('calendar')}>Calendar &amp; reminders</button>
      <button className={`nav-item ${view === 'tasks' ? 'active' : ''}`} onClick={() => onNavigate('tasks')}>Tasks &amp; watches</button>
      <button className={`nav-item ${view === 'memory' ? 'active' : ''}`} onClick={() => onNavigate('memory')}>Memory</button>
      <button className={`nav-item ${view === 'settings' ? 'active' : ''}`} onClick={() => onNavigate('settings')}>Settings</button>
    </div>
  );
}
