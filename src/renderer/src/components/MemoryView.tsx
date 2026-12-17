import React, { useEffect, useState } from 'react';
import type { ChatSummary, Memory, MemoryProposal, ProfilePage, ProfileProposal, Project } from '../../../preload/preload.js';

// SOUL / MEMORY cards (local Markdown files the user owns) plus the
// extraction proposal queue: the model proposes, the user approves.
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
  const [autoProposals, setAutoProposals] = useState(false);
  const [proposals, setProposals] = useState<MemoryProposal[]>([]);
  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chatId, setChatId] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [people, setPeople] = useState<ProfilePage[]>([]);
  const [groups, setGroups] = useState<ProfilePage[]>([]);
  const [profileProposals, setProfileProposals] = useState<ProfileProposal[]>([]);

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
    }).catch(() => undefined);
    window.agent.soulMemory.autoProposals().then((v) => setAutoProposals(v === true)).catch(() => undefined);
    window.agent.soulMemory.proposals().then((v) => setProposals(Array.isArray(v) ? v : [])).catch(() => undefined);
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
      setStatus(which === 'soul' ? 'SOUL.md saved.' : which === 'user' ? 'USER.md saved.' : 'MEMORY.md saved.');
    } catch (e) {
      setStatus(`Could not save: ${e instanceof Error ? e.message : String(e)}`);
    } finally { setBusy(false); }
  };

  const propose = async () => {
    if (!chatId) return;
    setBusy(true); setStatus('Asking the local model what is worth remembering…');
    try {
      const added = await window.agent.soulMemory.proposeFromChat(chatId);
      setStatus(added.length ? `${added.length} new proposal(s) below — nothing is saved until you approve.` : 'No new durable memories found in that chat.');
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
        <h3>SOUL — how ZEN should behave</h3>
        <p className="muted">{soulPath}</p>
        <textarea rows={8} value={soul} onChange={(e) => setSoul(e.target.value)} style={{ width: '100%' }} />
        <button className="btn primary" disabled={busy} onClick={() => saveFile('soul')}>Save SOUL.md</button>
      </div>
      <div className="card">
        <h3>MEMORY — curated long-term facts</h3>
        <p className="muted">{memoryPath}</p>
        <textarea rows={10} value={memoryMd} onChange={(e) => setMemoryMd(e.target.value)} style={{ width: '100%' }} />
        <button className="btn primary" disabled={busy} onClick={() => saveFile('memory')}>Save MEMORY.md</button>
      </div>
      <div className="card">
        <h3>USER — who you are</h3>
        <p className="muted">{userPath}</p>
        <textarea rows={8} value={userMd} onChange={(e) => setUserMd(e.target.value)} style={{ width: '100%' }} />
        <button className="btn primary" disabled={busy} onClick={() => saveFile('user')}>Save USER.md</button>
      </div>
      <div className="card">
        <h3>Proposed memories — your approval required</h3>
        <label className="muted">
          <input type="checkbox" checked={autoProposals} onChange={async (e) => {
            const enabled = e.target.checked;
            setAutoProposals(enabled);
            try { await window.agent.soulMemory.setAutoProposals(enabled); }
            catch { setAutoProposals(!enabled); }
          }} />{' '}
          Automatically suggest memories after each chat (local model only, off by default; approval still required)
        </label>
        <p className="muted">The local model can suggest durable facts from a chat. Nothing is remembered until you approve it here.</p>
        <div className="field"><label>Chat</label>
          <select value={chatId} onChange={(e) => setChatId(e.target.value)}>
            {chats.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </select>
        </div>
        <button className="btn" disabled={busy || !chatId} onClick={propose}>Suggest memories from this chat</button>
        {proposals.length === 0 ? <p className="muted">No pending proposals.</p> : (
          <table>
            <thead><tr><th>Proposal</th><th>Kind</th><th>Scope</th><th /></tr></thead>
            <tbody>
              {proposals.map((p) => (
                <tr key={p.id}><td>{p.text}{p.supersedes ? <div className="muted">Supersedes: {p.supersedes}</div> : null}{p.auto ? <div className="muted">Automatic suggestion</div> : null}</td><td>{p.kind}</td><td>{p.scope}</td>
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
        {[...people, ...groups].length === 0 ? <p className="muted">No profiles yet.</p> : (
          <table><tbody>
            {[...people, ...groups].map((page) => (
              <tr key={`${page.kind}:${page.slug}`}>
                <td>{page.name}<div className="muted">{page.kind} · {page.filePath}</div></td>
                <td><button className="btn danger" onClick={async () => { await window.agent.profiles.remove(page.kind, page.name); load(); }}>Delete</button></td>
              </tr>
            ))}
          </tbody></table>
        )}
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
