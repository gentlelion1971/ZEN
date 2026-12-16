import React, { useEffect, useRef, useState } from 'react';
import type { McpSettingsApi } from '../../../main/tools/mcp-settings.js';
import type { McpStatus } from '../../../main/tools/mcp-runtime.js';

export default function McpSettings({ projects }: { projects: readonly { id: string; name: string }[] }) {
  // The shared preload bridge is owned by Lane A. A missing bridge must not
  // crash Settings or imply that an MCP connection exists.
  const api = (window.agent as typeof window.agent & { mcp?: McpSettingsApi }).mcp;
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [project, setProject] = useState('');
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const generation = useRef(0);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!api) return;
    let live = true;
    const refresh = () => void api.status().then(value => { if (live) setStatus(value); },
      () => { if (live) setStatus(null); });
    refresh();
    const timer = setInterval(refresh, 2000);
    return () => { live = false; clearInterval(timer); };
  }, [api]);
  async function perform(action: 'enable' | 'revoke') {
    if (!api || revoking || (action === 'enable' && busy)) return;
    const ticket = ++generation.current;
    if (action === 'enable') setBusy(true); else setRevoking(true);
    setMessage('');
    try {
      const result = action === 'enable' ? await api.enable(project || null) : await api.revoke();
      if (ticket !== generation.current) return;
      setStatus(result);
      if (result.state === 'failed') setMessage('MCP needs repair. Revoke the connection before trying again.');
    } catch { if (ticket === generation.current) setMessage('The MCP request could not be completed. Refresh the status or revoke before retrying.'); }
    finally { if (action === 'enable') setBusy(false); else setRevoking(false); }
  }
  const scopeLabel = status?.projectId === null ? 'Main chat' :
    projects.find(p => p.id === status?.projectId)?.name ?? 'Project';
  return <div className="card">
    <h3>Local MCP tools</h3>
    <p className="muted">Off by default. The bundled read-only server reports its runtime information and local CPU/memory capacity.
      No files, accounts, network access or third-party commands are exposed. The process is not an OS sandbox.
      Approval lasts only for this app session; every tool call still requires confirmation.</p>
    {!api || !status ? <p>Local MCP integration is unavailable.</p> : <>
      <p role="status">Status: {status.state}{status.state !== 'off' ? ' · ' + scopeLabel : ''}</p>
      <div className="field"><label htmlFor="mcp-scope">Allow only in</label>
        <select id="mcp-scope" value={project} disabled={busy || revoking || status.state !== 'off'} onChange={e => setProject(e.target.value)}>
          <option value="">Main chat</option>
          {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
      </div>
      <button className="btn primary" disabled={busy || revoking || status.state !== 'off'} onClick={() => void perform('enable')}>Approve and connect</button>{' '}
      <button className="btn" disabled={revoking || (status.state === 'off' && !busy)} onClick={() => void perform('revoke')}>Revoke and disconnect</button>
      {status.tools.length > 0 && <p className="muted">Approved tools: Read local runtime information; read CPU and memory capacity.</p>}
    </>}
    {message && <p role="alert">{message}</p>}
  </div>;
}
