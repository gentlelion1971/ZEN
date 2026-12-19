import React, { useEffect, useState } from 'react';

// Assistant profile (owner 2026-12-18): rename the assistant and
// assign it an email inbox - emailing it is sending it a request.
interface Account { id: string; label: string; username: string; }
interface Payload {
  displayName: string;
  agentEmail: { enabled: boolean; accountId: string; allowlist: string[] };
  accounts: Account[];
}
interface Api {
  status(): Promise<Payload>;
  setName(name: string): Promise<Payload>;
  setAgentEmail(config: Payload['agentEmail']): Promise<Payload>;
}
export default function ProfileSettings() {
  const api = (window.agent as unknown as { profile?: Api }).profile;
  const [data, setData] = useState<Payload | null>(null);
  const [name, setName] = useState('');
  const [allowlist, setAllowlist] = useState('');
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!api) return;
    void api.status().then(v => {
      setData(v); setName(v.displayName);
      setAllowlist(v.agentEmail.allowlist.join(', '));
    }, () => undefined);
  }, [api]);
  if (!api || !data) return null;
  async function run(action: () => Promise<Payload>) {
    setMessage('');
    try { setData(await action()); }
    catch (e) { setMessage(e instanceof Error ? e.message : 'Profile request failed.'); }
  }
  const email = data.agentEmail;
  return <div className="card">
    <h3>Assistant profile</h3>
    <div className="field"><label htmlFor="profile-name">Display name</label>
      <input id="profile-name" value={name} onChange={e => setName(e.target.value)}
        placeholder="ZEN" maxLength={40} />
      <button className="btn" onClick={() => void run(() => api.setName(name))}>Save name</button>
      <small className="muted">Call it anything - the sidebar and its self-introduction use this name.</small>
    </div>
    <h4>Agent email</h4>
    <p className="muted">Assign a connected mailbox to {data.displayName}: email sent there from an
      allowlisted address becomes a request, and the answer is emailed back.
      Tip: use a dedicated address (for example a Gmail plus-alias or a separate account) so only requests land there.</p>
    <div className="field"><label htmlFor="agent-email-account">Mailbox</label>
      <select id="agent-email-account" value={email.accountId}
        onChange={e => void run(() => api.setAgentEmail({ ...email, accountId: e.target.value }))}>
        <option value="">Not assigned</option>
        {data.accounts.map(a => <option key={a.id} value={a.id}>{a.label} ({a.username})</option>)}
      </select>
    </div>
    <div className="field"><label htmlFor="agent-email-allowlist">Allowlisted senders (comma separated)</label>
      <input id="agent-email-allowlist" value={allowlist} onChange={e => setAllowlist(e.target.value)}
        placeholder="you@example.com" />
    </div>
    <label>
      <input type="checkbox" checked={email.enabled}
        onChange={e => void run(() => api.setAgentEmail({
          enabled: e.target.checked, accountId: email.accountId,
          allowlist: allowlist.split(',').map(s => s.trim()).filter(Boolean),
        }))} />{' '}
      Treat email to this mailbox as requests
    </label>
    {message && <p role="alert">{message}</p>}
  </div>;
}
