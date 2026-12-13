import React, { useEffect, useState } from 'react';
import type { EmailAccount, EmailSummary } from '../../../preload/preload.js';

// Direct IMAP presets. The app connects straight to each provider — no
// middleman service. Gmail and Yahoo need an app password (2-step
// verification on); Hotmail/Outlook no longer accepts password login at
// all (Microsoft turned it off in 2023) — it needs "Sign in with Microsoft".
const PROVIDERS: Record<string, { host: string; port: string; hint: string }> = {
  outlook: { host: 'outlook.office365.com', port: '993', hint: 'Hotmail / Outlook: use "Sign in with Microsoft" below — Microsoft no longer accepts a password for mail apps.' },
  gmail: { host: 'imap.gmail.com', port: '993', hint: 'Gmail: turn on 2-step verification first, then use an app password (Google Account → Security → App passwords).' },
  yahoo: { host: 'imap.mail.yahoo.com', port: '993', hint: 'Yahoo: turn on 2-step verification first, then use an app password (Account Security → Generate app password).' },
  custom: { host: '', port: '993', hint: 'Enter your provider’s IMAP host and port.' },
};

/** Plain-language replacement for Microsoft's "Login is disabled"
 *  server error. The main process translates it at the source
 *  (src/main/tools/email.ts), and this renderer-side copy is the
 *  safety net for any path that still carries the raw text — the
 *  user must never see the raw server refusal. */
const MS_PASSWORD_LOGIN_MESSAGE =
  'Microsoft no longer accepts password sign-in for Hotmail — use "Sign in with Microsoft" after the one-time Client ID setup in Settings.';

/** What the Outlook / Hotmail preset shows instead of a password
 *  field: password sign-in is not offered at all, and the one-time
 *  setup lives in Settings → Microsoft sign-in. */
const MS_SIGNIN_SETUP_MESSAGE =
  'Hotmail needs Microsoft sign-in — one-time Client ID setup in Settings → Microsoft sign-in, then "Sign in with Microsoft".';

/** Rewrite any residual "Login is disabled" server text in an error
 *  message to the plain-language version above (any casing or
 *  surrounding text). Any other message passes through untouched. */
function translateLoginDisabledText(msg: string): string {
  return /login\s+(is\s+)?disabled/i.test(msg) ? MS_PASSWORD_LOGIN_MESSAGE : msg;
}

/** Infer the provider preset from a saved IMAP host. The provider is not
 *  stored in the database (only host/port/username are), so editing an
 *  account must derive it from the host — otherwise every account opens
 *  the edit form as "Outlook / Hotmail" with the wrong hint. This is a
 *  display-only fix; it has nothing to do with the inbox contents. */
function providerForHost(host: string): string {
  const h = host.trim().toLowerCase();
  if (h === 'imap.gmail.com') return 'gmail';
  if (h === 'outlook.office365.com') return 'outlook';
  if (h === 'imap.mail.yahoo.com') return 'yahoo';
  return 'custom';
}

export default function EmailView() {
  const [accounts, setAccounts] = useState<EmailAccount[]>([]);
  const [accountId, setAccountId] = useState('');
  const [messages, setMessages] = useState<EmailSummary[]>([]);
  const [query, setQuery] = useState('');
  const [reading, setReading] = useState<{ subject: string; from: string; date: string; body: string } | null>(null);
  const [digest, setDigest] = useState('');
  const [composing, setComposing] = useState(false);
  const [to, setTo] = useState('');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [adding, setAdding] = useState(false);
  const [editingId, setEditingId] = useState('');
  const [formError, setFormError] = useState('');
  const [inboxError, setInboxError] = useState('');
  /** Result of the standalone "Test connection" button (does not save). */
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; msg: string } | null>(null);
  const [label, setLabel] = useState('');
  const [provider, setProvider] = useState('outlook');
  const [host, setHost] = useState('outlook.office365.com');
  const [port, setPort] = useState('993');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  /** In-progress Microsoft sign-in: the code the user enters at microsoft.com/devicelogin. */
  const [oauth, setOauth] = useState<{ userCode: string; verificationUri: string; verificationUriComplete: string } | null>(null);
  const [oauthBusy, setOauthBusy] = useState(false);
  const [oauthError, setOauthError] = useState('');

  const editingAccount = accounts.find((x) => x.id === editingId);

  /** Password sign-in is blocked for the Outlook / Hotmail preset:
   *  Microsoft refuses any password login for Hotmail, so the form
   *  offers no password field and no password-based Test/Save for it
   *  — only "Sign in with Microsoft". OAuth accounts are exempt: they
   *  never had a password and their Test/Save runs on a fresh token. */
  const passwordLoginBlocked = provider === 'outlook' && editingAccount?.authKind !== 'oauth';

  const loadAccounts = () => window.agent.email.accounts().then((a) => {
    // v0.2.32: a null list is an empty list — never let it reach the
    // render (accounts are mapped over) or `a.length` below.
    const list = Array.isArray(a) ? a : [];
    setAccounts(list);
    if (list.length > 0 && !accountId) setAccountId(list[0].id);
  }).catch(() => undefined);

  useEffect(() => { void loadAccounts(); }, []);

  /** Reload the inbox on demand. The view used to load only when the
   *  selected account changed, so a stale "Could not load the inbox" error
   *  stayed on screen after Test connection succeeded (or after the
   *  antivirus stopped blocking the connection) until the user switched
   *  views and back. */
  const refreshInbox = async () => {
    if (!accountId) return;
    setInboxError('');
    try {
      // v0.2.32: a null inbox is an empty inbox — the render maps over
      // messages, and the try/catch only runs on a rejection.
      const list = await window.agent.email.inbox(accountId);
      setMessages(Array.isArray(list) ? list : []);
    } catch (e) {
      // The inbox used to fail silently (empty list, "No messages"), so a
      // wrong password looked like an empty mailbox. Show the real error.
      setMessages([]);
      setInboxError(translateLoginDisabledText(e instanceof Error ? e.message : String(e)));
    }
  };

  useEffect(() => {
    void refreshInbox();
    // Only re-run when the selected account changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  const search = async () => {
    if (!accountId || !query.trim()) return;
    const list = await window.agent.email.search(accountId, query);
    setMessages(Array.isArray(list) ? list : []);
  };

  const read = async (uid: number) => {
    const m = (await window.agent.email.read(accountId, uid)) as { subject: string; from: string; date: string; body: string };
    setReading(m);
  };

  const send = async () => {
    if (!window.confirm(`Send this email to ${to}?`)) return;
    await window.agent.email.send(accountId, { to, subject, body });
    setComposing(false);
    setTo(''); setSubject(''); setBody('');
  };

  const pickProvider = (p: string) => {
    setProvider(p);
    const preset = PROVIDERS[p];
    if (preset) {
      setHost(preset.host);
      setPort(preset.port);
    }
  };

  /** Test the login without saving anything, so a bad host, username or
   *  password is caught here — not later, in a chat session, when the
   *  agent first tries to read the mailbox. When editing and the password
   *  field is blank, the stored password is used for the test. The test
   *  opens INBOX and counts the messages, so the result says how many it
   *  found — a login that succeeds while the inbox reads empty shows up
   *  as "INBOX contains 0 messages" instead of a false "reachable". */
  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    setFormError('');
    try {
      // The button is hidden for Outlook / Hotmail, but never let a
      // password test for it run anyway — it can only hit Microsoft's
      // "Login is disabled" refusal.
      if (passwordLoginBlocked) throw new Error(MS_PASSWORD_LOGIN_MESSAGE);
      if (!username.trim()) throw new Error('Enter the email address (username).');
      const result = await window.agent.email.testAccount(
        { label: label.trim() || username.trim(), kind: 'imap', host, port: Number(port), secure: 1, username: username.trim() },
        password,
        editingId || undefined,
      );
      const count = result?.messageCount ?? 0;
      setTestResult({ ok: true, msg: `Connection OK — the login works. INBOX contains ${count} message${count === 1 ? '' : 's'}.` });
    } catch (e) {
      setTestResult({ ok: false, msg: translateLoginDisabledText(e instanceof Error ? e.message : String(e)) });
    } finally {
      setTesting(false);
    }
  };

  /** Microsoft sign-in (device-code flow): the app shows a code, the user
   *  enters it at microsoft.com/devicelogin in their browser, and the
   *  account is added automatically once they approve. Passwords cannot
   *  sign in to Hotmail/Outlook any more, so this is the only way in. */
  const signInWithMicrosoft = async () => {
    setOauthBusy(true);
    setOauthError('');
    setOauth(null);
    try {
      const info = await window.agent.email.oauthStart();
      setOauth(info);
      for (;;) {
        await new Promise((r) => setTimeout(r, 2000));
        const status = await window.agent.email.oauthStatus();
        if (!status) break;
        if (status.status === 'done') {
          setOauth(null);
          setAdding(false);
          await loadAccounts();
          if (status.accountId) setAccountId(status.accountId);
          break;
        }
        if (status.status === 'error') {
          setOauth(null);
          setOauthError(translateLoginDisabledText(status.error || 'Microsoft sign-in failed.'));
          break;
        }
      }
    } catch (e) {
      setOauthError(translateLoginDisabledText(e instanceof Error ? e.message : String(e)));
    } finally {
      setOauthBusy(false);
    }
  };

  /** Save the add/edit form. The connection is tested before saving (the
   *  main process verifies the login), and a failure is shown here instead
   *  of saving a broken account. A blank label defaults to the username. */
  const saveAccount = async () => {
    setFormError('');
    try {
      // The Save button is hidden for Outlook / Hotmail, but never let
      // a password save for it run anyway — the stored password could
      // never sign in, and the backend test would only return
      // Microsoft's refusal. Remove the account and sign in again
      // with Microsoft instead.
      if (passwordLoginBlocked) throw new Error(MS_PASSWORD_LOGIN_MESSAGE);
      if (!username.trim()) throw new Error('Enter the email address (username).');
      if (!editingId && !password.trim()) throw new Error('Enter the password.');
      const effectiveLabel = label.trim() || username.trim();
      const details = { label: effectiveLabel, kind: 'imap', host, port: Number(port), secure: 1, username: username.trim() };
      if (editingId) {
        await window.agent.email.updateAccount(editingId, details, password);
      } else {
        await window.agent.email.addAccount(details, password);
      }
      setAdding(false);
      setEditingId('');
      setLabel(''); setUsername(''); setPassword('');
      loadAccounts();
    } catch (e) {
      setFormError(translateLoginDisabledText(e instanceof Error ? e.message : String(e)));
    }
  };

  /** Open the form prefilled with the selected account (a blank password
   *  keeps the stored one). There used to be no way to edit an account at
   *  all — a wrong label or password could only be fixed by re-adding. */
  const startEdit = () => {
    const a = accounts.find((x) => x.id === accountId);
    if (!a) return;
    setEditingId(a.id);
    setLabel(a.label);
    setHost(a.host);
    setProvider(providerForHost(a.host));
    setPort(String(a.port));
    setUsername(a.username);
    setPassword('');
    setFormError('');
    setAdding(true);
  };

  const removeAccount = async () => {
    const a = accounts.find((x) => x.id === accountId);
    if (!a) return;
    if (!window.confirm(`Remove the email account ${a.label || a.username}? Its messages stay on the server; only the saved login is removed from this app.`)) return;
    await window.agent.email.removeAccount(a.id);
    const remaining = await window.agent.email.accounts();
    setAccounts(remaining);
    setAccountId(remaining.length > 0 ? remaining[0].id : '');
    setMessages([]);
  };

  return (
    <div className="view">
      <h2>Email</h2>
      <div className="row" style={{ marginBottom: 12 }}>
        <select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
          {accounts.map((a) => <option key={a.id} value={a.id}>{a.label} ({a.username}){a.authKind === 'oauth' ? ' — Microsoft sign-in' : ''}</option>)}
        </select>
        <button className="btn" onClick={() => { setEditingId(''); setLabel(''); setUsername(''); setPassword(''); setHost('outlook.office365.com'); setPort('993'); setProvider('outlook'); setFormError(''); setAdding(!adding); }}>Add account</button>
        <button className="btn" disabled={!accountId} onClick={startEdit}>Edit account</button>
        <button className="btn" disabled={!accountId} onClick={removeAccount}>Remove account</button>
        <button className="btn" onClick={() => setComposing(!composing)}>Compose</button>
        <button className="btn" onClick={async () => accountId && setDigest(await window.agent.email.digest(accountId))}>
          Morning digest
        </button>
        <button className="btn" disabled={!accountId} onClick={refreshInbox}>Refresh</button>
      </div>
      {adding && (
        <div className="card">
          <h3>{editingId ? 'Edit email account' : 'Add an email account (IMAP)'}</h3>
          <div className="field"><label>Label</label><input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Hotmail" /></div>
          <div className="field"><label>Provider</label>
            <select value={provider} onChange={(e) => pickProvider(e.target.value)}>
              <option value="outlook">Outlook / Hotmail</option>
              <option value="gmail">Gmail</option>
              <option value="yahoo">Yahoo Mail</option>
              <option value="custom">Other (custom IMAP)</option>
            </select>
          </div>
          <div className="field"><label>IMAP host</label><input value={host} onChange={(e) => setHost(e.target.value)} /></div>
          <div className="field"><label>Port</label><input value={port} onChange={(e) => setPort(e.target.value)} /></div>
          <div className="field"><label>Username (email address)</label><input value={username} onChange={(e) => setUsername(e.target.value)} /></div>
          {editingAccount?.authKind === 'oauth' ? (
            <p className="muted">Signed in with Microsoft — no password is stored for this account. Use Test connection to check the sign-in, or Remove account and sign in again to switch accounts.</p>
          ) : passwordLoginBlocked ? (
            <p>{editingId
              ? 'This account was saved with a password, which Microsoft no longer accepts for Hotmail. Remove this account and add it again with “Sign in with Microsoft” (one-time Client ID setup in Settings → Microsoft sign-in).'
              : MS_SIGNIN_SETUP_MESSAGE}</p>
          ) : (
            <div className="field"><label>Password / app password</label><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={editingId ? 'Leave blank to keep the saved password' : ''} /></div>
          )}
          <p className="muted">{PROVIDERS[provider]?.hint}{!passwordLoginBlocked && ' The password is stored encrypted with Windows Credential Manager (DPAPI), never in a plain file. The login is tested before saving.'}</p>
          {!editingId && provider === 'outlook' && (
            <div className="row" style={{ marginBottom: 12 }}>
              <button className="btn primary" disabled={oauthBusy} onClick={signInWithMicrosoft}>{oauthBusy ? 'Waiting for sign-in…' : 'Sign in with Microsoft'}</button>
              <span className="muted">Opens a code you enter at microsoft.com/devicelogin. No password is typed into this app.</span>
            </div>
          )}
          {oauth && (
            <div className="card">
              <p>Go to <b>{oauth.verificationUri}</b> and enter this code:</p>
              <p style={{ fontSize: 26, letterSpacing: 3 }}><b>{oauth.userCode}</b></p>
              <p className="muted">Waiting for you to approve the sign-in in your browser… The account is added automatically when you approve. The code expires in 15 minutes.</p>
            </div>
          )}
          {oauthError && <p style={{ color: '#dc2626' }}>Microsoft sign-in failed: {oauthError}</p>}
          {formError && <p style={{ color: '#dc2626' }}>Could not save this account: {formError}</p>}
          {!passwordLoginBlocked && (
            <div className="row">
              <button className="btn" disabled={testing} onClick={testConnection}>{testing ? 'Testing…' : 'Test connection'}</button>
              <button className="btn primary" onClick={saveAccount}>{editingId ? 'Save changes' : 'Save account'}</button>
            </div>
          )}
          {testResult && <p style={{ color: testResult.ok ? '#16a34a' : '#dc2626' }}>{testResult.ok ? testResult.msg : `Connection failed: ${testResult.msg}`}</p>}
        </div>
      )}
      {composing && (
        <div className="card">
          <h3>Compose (sending asks for confirmation)</h3>
          <div className="field"><label>To</label><input value={to} onChange={(e) => setTo(e.target.value)} /></div>
          <div className="field"><label>Subject</label><input value={subject} onChange={(e) => setSubject(e.target.value)} /></div>
          <div className="field"><label>Body</label><textarea rows={6} value={body} onChange={(e) => setBody(e.target.value)} /></div>
          <button className="btn primary" onClick={send}>Review &amp; send</button>
        </div>
      )}
      {digest && <div className="card"><h3>Digest</h3><div style={{ whiteSpace: 'pre-wrap' }}>{digest}</div></div>}
      <div className="row" style={{ marginBottom: 12 }}>
        <input style={{ flex: 1 }} placeholder="Search inbox…" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && search()} />
        <button className="btn" onClick={search}>Search</button>
      </div>
      {inboxError && <p style={{ color: '#dc2626' }}>Could not load the inbox: {inboxError}</p>}
      {messages.length === 0 ? <div className="empty">No messages. Connect an account above.</div> : (
        <table>
          <thead><tr><th>From</th><th>Subject</th><th>Date</th></tr></thead>
          <tbody>
            {messages.map((m) => (
              <tr key={m.uid} onClick={() => read(m.uid)} style={{ cursor: 'pointer' }}>
                <td>{m.from}</td><td>{m.subject}</td><td>{new Date(m.date).toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {reading && (
        <div className="modal-backdrop" onClick={() => setReading(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{reading.subject}</h3>
            <p className="muted">{reading.from} — {new Date(reading.date).toLocaleString()}</p>
            <div style={{ whiteSpace: 'pre-wrap' }}>{reading.body}</div>
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
              <button className="btn" onClick={() => setReading(null)}>Close</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
