import React, { useEffect, useState } from 'react';

// Connectors catalog (owner 2026-12-18): connect accounts once,
// choose a standing permission mode per connector. Credentials stay
// in the OS-encrypted local store; the model runs locally.
type Mode = 'ask' | 'low-risk' | 'allow-all';
interface Connector {
  id: string; name: string; category: string; description: string;
  auth: 'builtin' | 'token' | 'mcp-url'; tokenHint?: string;
  connected: boolean; mode: Mode; endpoint: string; toolCount: number;
}
interface Payload { connectors: Connector[]; defaultMode: Mode; }
interface Api {
  list(): Promise<Payload>;
  connect(id: string, token: string, url?: string): Promise<Payload>;
  disconnect(id: string): Promise<Payload>;
  setMode(id: string, mode: Mode): Promise<Payload>;
  setDefaultMode(mode: Mode): Promise<Payload>;
}
const MODE_LABEL: Record<Mode, string> = {
  'ask': 'Ask every time',
  'low-risk': 'Allow low-risk tools',
  'allow-all': 'Allow all tools',
};

interface PlaidApi {
  status(): Promise<{ configured: boolean; env: string; connected: boolean; institution: string }>;
  saveKeys(clientId: string, secret: string, env: string): Promise<unknown>;
  linkToken(): Promise<string>;
  exchange(publicToken: string, institution: string): Promise<unknown>;
  disconnect(): Promise<unknown>;
}
declare global { interface Window { Plaid?: { create(config: Record<string, unknown>): { open(): void } }; } }
function PlaidPanel() {
  const api = (window.agent as unknown as { plaid?: PlaidApi }).plaid;
  const [status, setStatus] = useState<{ configured: boolean; env: string; connected: boolean; institution: string } | null>(null);
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [env, setEnv] = useState('sandbox');
  const [message, setMessage] = useState('');
  useEffect(() => { if (api) void api.status().then(setStatus, () => undefined); }, [api]);
  if (!api) return null;
  async function connectBank() {
    setMessage('');
    try {
      if (!window.Plaid) {
        await new Promise<void>((resolve, reject) => {
          const script = document.createElement('script');
          script.src = 'https://cdn.plaid.com/link/v2/stable/link-initialize.js';
          script.onload = () => resolve(); script.onerror = () => reject(new Error('Plaid Link failed to load.'));
          document.head.appendChild(script);
        });
      }
      const token = await api!.linkToken();
      window.Plaid!.create({
        token,
        onSuccess: (publicToken: string, metadata: { institution?: { name?: string } }) => {
          void api!.exchange(publicToken, metadata.institution?.name ?? '')
            .then(() => api!.status()).then(setStatus)
            .catch(e => setMessage(e instanceof Error ? e.message : 'Plaid exchange failed.'));
        },
        onExit: () => undefined,
      }).open();
    } catch (e) { setMessage(e instanceof Error ? e.message : 'Plaid Link failed.'); }
  }
  return <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', width: '100%' }}>
    <small className="muted" style={{ width: '100%' }}>
      {status?.connected
        ? `Bank connected${status.institution ? ': ' + status.institution : ''}. ZEN stores only the Plaid access token.`
        : 'Use your free Plaid developer keys, then log into your bank inside Plaid Link (like TurboTax). ZEN never sees bank credentials.'}
    </small>
    {!status?.configured && <>
      <input placeholder="Plaid client_id" value={clientId} onChange={e => setClientId(e.target.value)} style={{ minWidth: 220 }} />
      <input type="password" placeholder="Plaid secret" value={secret} onChange={e => setSecret(e.target.value)} style={{ minWidth: 220 }} />
      <select value={env} onChange={e => setEnv(e.target.value)} aria-label="Plaid environment">
        <option value="sandbox">sandbox</option><option value="development">development</option><option value="production">production</option>
      </select>
      <button className="btn" disabled={!clientId.trim() || !secret.trim()}
        onClick={() => void api.saveKeys(clientId, secret, env).then(() => api.status()).then(setStatus)
          .catch(e => setMessage(e instanceof Error ? e.message : 'Saving keys failed.'))}>Save keys</button>
    </>}
    {status?.configured && !status.connected &&
      <button className="btn primary" onClick={() => void connectBank()}>Connect bank with Plaid</button>}
    {status?.connected &&
      <button className="btn" onClick={() => void api.disconnect().then(() => api.status()).then(setStatus)}>Disconnect bank</button>}
    {message && <small role="alert">{message}</small>}
  </span>;
}

export default function ConnectorsSettings() {
  const api = (window.agent as unknown as { connectors?: Api }).connectors;
  const [data, setData] = useState<Payload | null>(null);
  const [open, setOpen] = useState('');
  const [token, setToken] = useState('');
  const [url, setUrl] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!api) return;
    let live = true;
    void api.list().then(v => { if (live) setData(v); }, () => undefined);
    return () => { live = false; };
  }, [api]);
  if (!api) return null;
  async function run(action: () => Promise<Payload>) {
    setMessage('');
    try { setData(await action()); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Connector request failed.'); }
  }
  const categories = [...new Set((data?.connectors ?? []).map(c => c.category))];
  return <div className="card">
    <h3>Connectors</h3>
    <p className="muted">Connect your accounts so ZEN can work in them as puzzle tools.
      Credentials stay encrypted on this device and the model runs locally.
      You choose the standing permission for each connector; disconnect anytime.</p>
    <div className="field"><label htmlFor="connector-default-mode">Default permission</label>
      <select id="connector-default-mode" value={data?.defaultMode ?? 'low-risk'}
        onChange={e => void run(() => api.setDefaultMode(e.target.value as Mode))}>
        {(Object.keys(MODE_LABEL) as Mode[]).map(m => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
      </select>
    </div>
    {categories.map(category => <div key={category}>
      <h4>{category}</h4>
      {(data?.connectors ?? []).filter(c => c.category === category).map(c => <div key={c.id}
        style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '6px 0' }}>
        <span style={{ minWidth: 220 }}><strong>{c.name}</strong><br />
          <small className="muted">{c.description}{c.connected && c.toolCount ? ` · ${c.toolCount} tools` : ''}</small></span>
        <select aria-label={`${c.name} permission`} value={c.mode}
          onChange={e => void run(() => api.setMode(c.id, e.target.value as Mode))}>
          {(Object.keys(MODE_LABEL) as Mode[]).map(m => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}
        </select>
        {c.auth === 'builtin'
          ? <span className="muted">Built in</span>
          : c.connected
            ? <button className="btn" onClick={() => void run(() => api.disconnect(c.id))}>Disconnect</button>
            : <button className="btn" onClick={() => { setOpen(open === c.id ? '' : c.id); setToken(''); setUrl(''); }}>Connect</button>}
        {c.id === 'finances' && <PlaidPanel />}
        {open === c.id && !c.connected && c.id !== 'finances' && <span style={{ display: 'flex', gap: 8, flexWrap: 'wrap', width: '100%' }}>
          {c.auth === 'mcp-url' && <input placeholder="MCP endpoint URL (https://...)" value={url}
            onChange={e => setUrl(e.target.value)} style={{ minWidth: 280 }} />}
          <input type="password" placeholder={c.tokenHint ?? 'Access token'} value={token}
            onChange={e => setToken(e.target.value)} style={{ minWidth: 280 }} />
          <button className="btn primary" disabled={!token.trim()}
            onClick={() => void run(async () => { const r = await api.connect(c.id, token, url || undefined); setOpen(''); return r; })}>
            Save and connect</button>
        </span>}
      </div>)}
    </div>)}
    {message && <p role="alert">{message}</p>}
  </div>;
}
