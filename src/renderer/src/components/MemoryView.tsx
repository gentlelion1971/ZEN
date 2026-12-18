import React, { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import type { ChatSummary, Memory, MemoryAudit, MemoryProposal, ProfilePage, ProfileProposal, Project } from '../../../preload/preload.js';

// SOUL / MEMORY cards (local Markdown files the user owns) plus
// automatic memory distillation: low-risk facts are remembered
// automatically with provenance and one-click undo (audit card);
// sensitive or conflicting facts are held here for a user decision.
// Nothing here is uploaded; files live in the private profile folder.
export default function MemoryView() {
  const [globalMemories, setGlobalMemories] = useState<Memory[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectId, setProjectId] = useState('');
  const [projectMemories, setProjectMemories] = useState<Memory[]>([]);
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [scope, setScope] = useState<'global' | 'project'>('global');
  const [soul, setSoul] = useState('');
  const [memoryMd, setMemoryMd] = useState('');
  const [soulPath, setSoulPath] = useState('');
  const [memoryPath, setMemoryPath] = useState('');
  const [userMd, setUserMd] = useState('');
  const [userPath, setUserPath] = useState('');
  const [autoProposals, setAutoProposals] = useState(true);
  const [audit, setAudit] = useState<MemoryAudit>({ autoRemembered: [], history: [] });
  const [proposals, setProposals] = useState<MemoryProposal[]>([]);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chatId, setChatId] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [people, setPeople] = useState<ProfilePage[]>([]);
  const [groups, setGroups] = useState<ProfilePage[]>([]);
  const [profileProposals, setProfileProposals] = useState<ProfileProposal[]>([]);
  const [saved, setSaved] = useState({ soul: '', memory: '', user: '' });
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<{ kind: 'people' | 'groups'; name: string; content: string; savedContent: string } | null>(null);
  const [newProfile, setNewProfile] = useState({ kind: 'people' as 'people' | 'groups', name: '' });

  const load = () => {
    // v0.2.32: a list IPC resolving null is an empty list, never a
    // crash — the render maps over these states, and .catch only runs
    // on a rejection, never on a null value.
    window.agent.memories.list('global').then((v) => setGlobalMemories(Array.isArray(v) ? v : [])).catch(() => undefined);
    window.agent.projects.list().then((p) => {
      const list = Array.isArray(p) ? p : [];
      setProjects(list);
      if (list.length > 0 && !projectId) setProjectId(list[0].id);
    }).catch(() => undefined);
    window.agent.soulMemory.get().then((f) => {
      setSoul(f.soul); setMemoryMd(f.memory); setSoulPath(f.soulPath); setMemoryPath(f.memoryPath);
      setUserMd(f.user ?? ''); setUserPath(f.userPath ?? '');
      setSaved({ soul: f.soul, memory: f.memory, user: f.user ?? '' });
    }).catch(() => undefined);
    window.agent.soulMemory.autoProposals().then((v) => setAutoProposals(v === true)).catch(() => undefined);
    window.agent.soulMemory.proposals().then((v) => setProposals(Array.isArray(v) ? v : [])).catch(() => undefined);
    window.agent.soulMemory.audit().then((v) => setAudit({
      autoRemembered: Array.isArray(v?.autoRemembered) ? v.autoRemembered : [],
      history: Array.isArray(v?.history) ? v.history : [],
    })).catch(() => undefined);
    window.agent.profiles.list().then((v) => {
      setPeople(Array.isArray(v?.people) ? v.people : []);
      setGroups(Array.isArray(v?.groups) ? v.groups : []);
      setProfileProposals(Array.isArray(v?.proposals) ? v.proposals : []);
    }).catch(() => undefined);
    window.agent.chats.list().then((c) => {
      const list = Array.isArray(c) ? c : [];
      setChats(list);
      if (list.length > 0 && !chatId) setChatId(list[0].id);
    }).catch(() => undefined);
  };

  useEffect(load, []);

  useEffect(() => {
    if (!projectId) return;
    window.agent.memories.list('project', projectId).then((v) => setProjectMemories(Array.isArray(v) ? v : [])).catch(() => undefined);
  }, [projectId]);

  const add = async () => {
    if (!key.trim() || !value.trim()) return;
    await window.agent.memories.set(scope, scope === 'project' ? projectId : null, key, value);
    setKey(''); setValue('');
    load();
    if (scope === 'project' && projectId) {
      window.agent.memories.list('project', projectId).then((v) => setProjectMemories(Array.isArray(v) ? v : [])).catch(() => undefined);
    }
  };

  const remove = async (id: string, s: 'global' | 'project') => {
    await window.agent.memories.remove(id);
    load();
    if (s === 'project' && projectId) {
      window.agent.memories.list('project', projectId).then((v) => setProjectMemories(Array.isArray(v) ? v : [])).catch(() => undefined);
    }
  };

  const saveFile = async (which: 'soul' | 'memory' | 'user') => {
    setBusy(true); setStatus('');
    try {
      const files = await window.agent.soulMemory.save(which, which === 'soul' ? soul : which === 'user' ? userMd : memoryMd);
      setSoul(files.soul); setMemoryMd(files.memory); setUserMd(files.user ?? '');
      setSaved({ soul: files.soul, memory: files.memory, user: files.user ?? '' });
      setStatus(which === 'soul' ? 'SOUL.md saved.' : which === 'user' ? 'USER.md saved.' : 'MEMORY.md saved.');
    } catch (e) {
      setStatus(`Could not save: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };

  const propose = async () => {
    if (!chatId) return;
    setBusy(true); setStatus('Asking the local model what is worth remembering…');
    try {
      const result = await window.agent.soulMemory.proposeFromChat(chatId);
      const applied = result?.applied?.length ?? 0;
      const held = result?.held?.length ?? 0;
      setStatus(applied || held
        ? `${applied} remembered automatically (undo below)${held ? `; ${held} held for your decision` : ''}.`
        : 'No new durable memories found in that chat.');
      load();
    } catch (e) {
      setStatus(`Extraction failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };

  const decide = async (id: string, approve: boolean) => {
    setBusy(true);
    try {
      if (approve) await window.agent.soulMemory.approve(id);
      else await window.agent.soulMemory.reject(id);
      load();
    } catch (e) {
      setStatus(`Could not ${approve ? 'approve' : 'reject'}: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };

  // One editor for every profile file: edit, preview, save, discard.
  // Save is host-validated (caps, atomic write, versioned backup).
  const editor = (opts: {
    title: string; path: string; value: string; savedValue: string; max: number;
    onChange: (v: string) => void; onSave: () => void; saveLabel: string;
    onOpenFile?: (action: 'open' | 'reveal') => void;
  }) => {
    const dirty = opts.value !== opts.savedValue;
    const over = opts.value.length > opts.max;
    return (
      <div className="card">
        <h3>{opts.title}{dirty ? ' — unsaved changes' : ''}</h3>
        <p className="muted">{opts.path} · {opts.value.length}/{opts.max} characters{over ? ' — over the limit' : ''}</p>
        <textarea aria-label={opts.title} rows={10} value={opts.value}
          onChange={(e) => opts.onChange(e.target.value)} style={{ width: '100%' }} />
        <details>
          <summary>Preview</summary>
          <div className="markdown-preview"><ReactMarkdown>{opts.value}</ReactMarkdown></div>
        </details>
        <button className="btn primary" disabled={busy || !dirty || over || !opts.value.trim()} onClick={opts.onSave}>{opts.saveLabel}</button>{' '}
        <button className="btn" disabled={busy || !dirty} onClick={() => opts.onChange(opts.savedValue)}>Discard changes</button>
        {opts.onOpenFile && <> {' '}
          <button className="btn" onClick={() => opts.onOpenFile?.('open')}>Open file</button>{' '}
          <button className="btn" onClick={() => opts.onOpenFile?.('reveal')}>Show in folder</button>
        </>}
      </div>
    );
  };

  const table = (items: Memory[], s: 'global' | 'project') => (
    <table>
      <thead><tr><th>Key</th><th>Value</th><th /></tr></thead>
      <tbody>
        {items.map((m) => (
          <tr key={m.id}><td>{m.key}</td><td>{m.value}</td>
            <td><button className="btn danger" onClick={() => remove(m.id, s)}>Delete</button></td></tr>
        ))}
      </tbody>
    </table>
  );

  return (
    <div className="view">
      <h2>Memory</h2>
      <p className="muted">Your SOUL and MEMORY live as plain files on this computer only — never uploaded. Edit or delete anything here, or in any text editor.</p>
      {status && <p className="muted">{status}</p>}
      <div className="card">
        <h3>Search memory</h3>
        <input aria-label="Search memory" value={search} onChange={(e) => setSearch(e.target.value)}
          placeholder="Search SOUL, MEMORY, USER, people and groups…" style={{ width: '100%' }} />
        {search.trim() && (
          <ul>
            {[['SOUL.md', soul], ['MEMORY.md', memoryMd], ['USER.md', userMd],
              ...[...people, ...groups].map((pg) => [`${pg.kind}/${pg.name}`, pg.content] as [string, string])]
              .filter(([, content]) => content.toLowerCase().includes(search.trim().toLowerCase()))
              .map(([label, content]) => {
                const at = content.toLowerCase().indexOf(search.trim().toLowerCase());
                return <li key={label}><strong>{label}</strong>: …{content.slice(Math.max(0, at - 40), at + 80).replace(/\n/g, ' ')}…</li>;
              })}
          </ul>
        )}
      </div>
      {editor({ title: 'SOUL — how ZEN should behave', path: soulPath, value: soul, savedValue: saved.soul, max: 20000, onChange: setSoul, onSave: () => saveFile('soul'), saveLabel: 'Save SOUL.md', onOpenFile: (action) => window.agent.soulMemory.openFile('soul', action).catch((e) => setStatus(String(e))) })}
      {editor({ title: 'MEMORY — curated long-term facts', path: memoryPath, value: memoryMd, savedValue: saved.memory, max: 50000, onChange: setMemoryMd, onSave: () => saveFile('memory'), saveLabel: 'Save MEMORY.md', onOpenFile: (action) => window.agent.soulMemory.openFile('memory', action).catch((e) => setStatus(String(e))) })}
      {editor({ title: 'USER — who you are', path: userPath, value: userMd, savedValue: saved.user, max: 20000, onChange: setUserMd, onSave: () => saveFile('user'), saveLabel: 'Save USER.md', onOpenFile: (action) => window.agent.soulMemory.openFile('user', action).catch((e) => setStatus(String(e))) })}
      <div className="card">
        <h3>Remembered automatically — undo anytime</h3>
        <p className="muted">ZEN remembers low-risk facts from your chats by itself, so there is nothing to approve. Sensitive or conflicting facts are never remembered automatically; they wait below for your decision. Undo removes the fact everywhere.</p>
        {audit.autoRemembered.length === 0 ? <p className="muted">Nothing remembered automatically yet.</p> : (
          <table>
            <thead><tr><th>Fact</th><th>Kind</th><th>Remembered</th><th /></tr></thead>
            <tbody>
              {audit.autoRemembered.map((entry) => (
                <tr key={`${entry.date}:${entry.text}`}><td>{entry.text}</td><td>{entry.kind}</td><td>{entry.date}</td>
                  <td><button className="btn danger" disabled={busy} onClick={async () => {
                    setBusy(true);
                    try {
                      const undone = await window.agent.soulMemory.undoAuto(entry.text);
                      setStatus(undone ? 'Forgotten. That fact was removed.' : 'That fact was already gone.');
                      load();
                    } catch (e) { setStatus(`Could not undo: ${e instanceof Error ? e.message : String(e)}`); }
                    finally { setBusy(false); }
                  }}>Undo — forget this</button></td></tr>
              ))}
            </tbody>
          </table>
        )}
        {audit.history.length > 0 && (
          <details>
            <summary>Memory history (audit log)</summary>
            <ul>
              {audit.history.map((commit) => (
                <li key={commit.hash} className="muted">{commit.date.slice(0, 10)} — {commit.subject}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <div className="card">
        <h3>Held for your decision</h3>
        <label className="muted">
          <input type="checkbox" checked={autoProposals} onChange={async (e) => {
            const enabled = e.target.checked;
            setAutoProposals(enabled);
            try { await window.agent.soulMemory.setAutoProposals(enabled); }
            catch { setAutoProposals(!enabled); }
          }} />{' '}
          Remember low-risk facts automatically after each chat (on by default, local model only; sensitive or conflicting facts are always held for your decision)
        </label>
        <p className="muted">Only sensitive or conflicting facts wait here. Approving remembers the fact; rejecting discards it. Nothing here was remembered yet.</p>
        <div className="field"><label>Chat</label>
          <select value={chatId} onChange={(e) => setChatId(e.target.value)}>
            {chats.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
        </div>
        <button className="btn" disabled={busy || !chatId} onClick={propose}>Remember facts from this chat now</button>
        {proposals.length === 0 ? <p className="muted">Nothing is waiting for your decision.</p> : (
          <table>
            <thead><tr><th>Proposal</th><th>Kind</th><th>Scope</th><th /></tr></thead>
            <tbody>
              {proposals.map((p) => (
                <tr key={p.id}><td>{p.text}{p.heldReason ? <div className="muted">{p.heldReason}</div> : null}{p.conflictsWith ? <div className="muted">Earlier memory: {p.conflictsWith}</div> : null}{p.supersedes ? <div className="muted">Supersedes: {p.supersedes}</div> : null}</td><td>{p.kind}</td><td>{p.scope}</td>
                  <td>
                    <button className="btn primary" disabled={busy} onClick={() => decide(p.id, true)}>Approve</button>{' '}
                    <button className="btn danger" disabled={busy} onClick={() => decide(p.id, false)}>Reject</button>
                  </td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="card">
        <h3>People &amp; groups</h3>
        <p className="muted">One local Markdown page per person or group (profile/people, profile/groups) — never uploaded, never shared. Model-proposed facts need your approval below.</p>
        {[...people, ...groups].filter((pg) => !search.trim() || `${pg.name} ${pg.content}`.toLowerCase().includes(search.trim().toLowerCase())).length === 0 ? <p className="muted">No profiles yet.</p> : (
          <table><tbody>
            {[...people, ...groups].filter((pg) => !search.trim() || `${pg.name} ${pg.content}`.toLowerCase().includes(search.trim().toLowerCase())).map((page) => (
              <tr key={`${page.kind}:${page.slug}`}>
                <td>{page.name}<div className="muted">{page.kind} · {page.filePath}</div></td>
                <td>
                  <button className="btn" onClick={() => setEditing({ kind: page.kind, name: page.name, content: page.content, savedContent: page.content })}>Edit</button>{' '}
                  <button className="btn danger" onClick={async () => { await window.agent.profiles.remove(page.kind, page.name); if (editing?.name === page.name) setEditing(null); load(); }}>Delete</button>
                </td>
              </tr>
            ))}
          </tbody></table>
        )}
        <div className="field"><label>New profile</label>
          <select value={newProfile.kind} onChange={(e) => setNewProfile({ ...newProfile, kind: e.target.value as 'people' | 'groups' })}>
            <option value="people">Person</option><option value="groups">Group</option>
          </select>{' '}
          <input value={newProfile.name} onChange={(e) => setNewProfile({ ...newProfile, name: e.target.value })} placeholder="Name" />{' '}
          <button className="btn" disabled={!newProfile.name.trim()} onClick={() => {
            const content = '# ' + newProfile.name.trim() + '\n\n- \n';
            setEditing({ kind: newProfile.kind, name: newProfile.name.trim(), content, savedContent: '' });
            setNewProfile({ ...newProfile, name: '' });
          }}>Create &amp; edit</button>
        </div>
        {editing && editor({
          title: `${editing.kind === 'people' ? 'Person' : 'Group'}: ${editing.name}`,
          path: `profile/${editing.kind}/`, value: editing.content, savedValue: editing.savedContent, max: 20000,
          onChange: (v) => setEditing({ ...editing, content: v }),
          onSave: async () => {
            setBusy(true); setStatus('');
            try {
              const page = await window.agent.profiles.save(editing.kind, editing.name, editing.content);
              setEditing({ kind: page.kind, name: page.name, content: page.content, savedContent: page.content });
              setStatus(`${page.name} profile saved.`);
              load();
            } catch (e) { setStatus(`Could not save: ${e instanceof Error ? e.message : String(e)}`); }
            finally { setBusy(false); }
          },
          saveLabel: 'Save profile',
        })}
        {profileProposals.length > 0 && (
          <table><tbody>
            {profileProposals.map((proposal) => (
              <tr key={proposal.id}>
                <td>{proposal.name}: {proposal.text}</td>
                <td>
                  <button className="btn primary" onClick={async () => { await window.agent.profiles.approve(proposal.id); load(); }}>Approve</button>{' '}
                  <button className="btn danger" onClick={async () => { await window.agent.profiles.reject(proposal.id); load(); }}>Reject</button>
                </td>
              </tr>
            ))}
          </tbody></table>
        )}
      </div>
      <h3>Global memory</h3>
      {globalMemories.length === 0 ? <p className="muted">Nothing stored yet.</p> : table(globalMemories, 'global')}
      <h3>Project memory</h3>
      <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      {projectMemories.length === 0 ? <p className="muted">No memories for this project yet.</p> : table(projectMemories, 'project')}
      <div className="card">
        <h3>Add a memory</h3>
        <div className="field"><label>Scope</label>
          <select value={scope} onChange={(e) => setScope(e.target.value as 'global' | 'project')}>
            <option value="global">Global (all chats)</option>
            <option value="project">This project only</option>
          </select>
        </div>
        <div className="field"><label>Key</label><input value={key} onChange={(e) => setKey(e.target.value)} placeholder="e.g. Home address" /></div>
        <div className="field"><label>Value</label><input value={value} onChange={(e) => setValue(e.target.value)} /></div>
        <button className="btn primary" onClick={add}>Save memory</button>
      </div>
    </div>
  );
}
