// Phone remote control: pure, testable pieces of the remote gateway.
// The HTTP server itself lives in remote.ts; this module owns pairing
// brute-force protection, the approval registry shared with the desktop
// confirmation flow, and the install-free mobile web page (PWA shell).
// All code, comments, log messages and docs in this project are English only.

import crypto from 'node:crypto';

/** Constant-time string comparison that never throws on length mismatch. */
export function timingSafeEqualText(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) {
    // Still burn a comparison so length is the only signal.
    crypto.timingSafeEqual(ba, ba);
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

/**
 * Pairing attempts are rate limited per source address: after
 * MAX_FAILURES wrong codes the source is locked out for LOCKOUT_MS.
 * A successful pairing clears the record. This keeps the short,
 * human-readable pairing code safe on a LAN/Tailscale interface.
 */
export class PairingGuard {
  static readonly MAX_FAILURES = 5;
  static readonly LOCKOUT_MS = 5 * 60 * 1000;
  private failures = new Map<string, { count: number; lockedUntil: number }>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Milliseconds until this source may try again; 0 when allowed. */
  retryAfterMs(source: string): number {
    const rec = this.failures.get(source);
    if (!rec) return 0;
    return Math.max(0, rec.lockedUntil - this.now());
  }

  recordFailure(source: string): void {
    const rec = this.failures.get(source) ?? { count: 0, lockedUntil: 0 };
    rec.count += 1;
    if (rec.count >= PairingGuard.MAX_FAILURES) {
      rec.lockedUntil = this.now() + PairingGuard.LOCKOUT_MS;
      rec.count = 0;
    }
    this.failures.set(source, rec);
  }

  recordSuccess(source: string): void {
    this.failures.delete(source);
  }
}

export interface RemoteApproval {
  id: string;
  toolName: string;
  summary: string;
  createdAt: string;
}

/**
 * Approvals the desktop is waiting on, mirrored for paired phones.
 * The desktop remains authoritative: resolving here calls the same
 * finish callback the desktop dialog uses, exactly once.
 */
export class ApprovalRegistry {
  private pending = new Map<string, { approval: RemoteApproval; resolve: (approved: boolean) => void }>();

  add(id: string, toolName: string, summary: string, resolve: (approved: boolean) => void): void {
    this.pending.set(id, {
      approval: { id, toolName, summary, createdAt: new Date().toISOString() },
      resolve,
    });
  }

  remove(id: string): void {
    this.pending.delete(id);
  }

  list(): RemoteApproval[] {
    return [...this.pending.values()].map((p) => p.approval);
  }

  /** Returns false when the id is unknown or already resolved. */
  resolve(id: string, approved: boolean): boolean {
    const entry = this.pending.get(id);
    if (!entry) return false;
    this.pending.delete(id);
    entry.resolve(approved === true);
    return true;
  }

  clear(): void {
    this.pending.clear();
  }
}

/** Security headers for every remote response. No CORS: same-origin only. */
export const REMOTE_SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

/**
 * Install-free mobile remote page. Served by the desktop at GET / so any
 * phone browser (iOS/Android) can pair with the code shown on the PC,
 * submit tasks, watch status/notifications, and answer approvals.
 * The device token stays in this browser's local storage on the phone.
 * Reachable only where the remote server is reachable: home LAN or the
 * private Tailscale network. Never expose this port to the public
 * internet (no router port forwarding).
 */
export const MOBILE_REMOTE_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#111827">
<title>ZEN Remote</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;background:#111827;color:#f3f4f6}
main{max-width:640px;margin:0 auto;padding:16px}
h1{font-size:20px} h2{font-size:15px;color:#9ca3af;margin:20px 0 8px}
input,textarea,button,select{font-size:16px;border-radius:10px;border:1px solid #374151;padding:10px;background:#1f2937;color:#f3f4f6;width:100%;box-sizing:border-box;margin:4px 0}
button{background:#2563eb;border:0;font-weight:600} button.ghost{background:#374151}
.card{background:#1f2937;border:1px solid #374151;border-radius:12px;padding:12px;margin:8px 0;white-space:pre-wrap;word-break:break-word}
.row{display:flex;gap:8px}.row button{flex:1}.muted{color:#9ca3af;font-size:13px}
</style></head><body><main>
<h1>ZEN Remote</h1>
<div id="pairBox">
<p class="muted">On the PC open Settings, Phone access, then enter the pairing code shown there.</p>
<input id="code" placeholder="Pairing code" autocapitalize="characters" autocomplete="off">
<input id="deviceName" placeholder="This phone name (optional)">
<button id="pairBtn">Pair this phone</button>
</div>
<div id="appBox" hidden>
<h2>Send a task</h2>
<select id="chatSel"></select>
<textarea id="taskText" rows="3" placeholder="What should ZEN do?"></textarea>
<button id="sendBtn">Send</button>
<h2>Approvals waiting</h2><div id="approvals" class="muted">None</div>
<h2>Notifications</h2><div id="notes" class="muted">None</div>
<h2>Latest messages</h2><div id="msgs" class="muted">None</div>
<button id="unpairBtn" class="ghost">Unpair this phone</button>
</div>
<p id="status" class="muted"></p>
</main><script>
var token=localStorage.getItem('zenRemoteToken')||'';
function el(id){return document.getElementById(id)}
function say(t){el('status').textContent=t}
function api(path,opts){opts=opts||{};opts.headers={'Content-Type':'application/json','Authorization':'Bearer '+token};
 return fetch(path,opts).then(function(r){return r.json().then(function(j){if(!r.ok)throw new Error(j.error||r.status);return j})})}
function show(){el('pairBox').hidden=!!token;el('appBox').hidden=!token;if(token)refresh()}
el('pairBtn').onclick=function(){fetch('/api/pair',{method:'POST',headers:{'Content-Type':'application/json'},
 body:JSON.stringify({code:el('code').value,deviceName:el('deviceName').value})})
 .then(function(r){return r.json()}).then(function(j){if(!j.ok)throw new Error(j.error);
 token=j.token;localStorage.setItem('zenRemoteToken',token);say('Paired.');show()})
 .catch(function(e){say(e.message)})};
el('unpairBtn').onclick=function(){token='';localStorage.removeItem('zenRemoteToken');show()};
el('sendBtn').onclick=function(){var id=el('chatSel').value;if(!id)return say('No chat yet. Create one on the PC first.');
 api('/api/chats/'+encodeURIComponent(id)+'/send',{method:'POST',body:JSON.stringify({text:el('taskText').value})})
 .then(function(){el('taskText').value='';say('Task sent. ZEN is working; results appear below.');refresh()})
 .catch(function(e){say(e.message)})};
function card(parent,text){var d=document.createElement('div');d.className='card';d.textContent=text;parent.appendChild(d)}
function refresh(){
 api('/api/chats').then(function(j){var sel=el('chatSel');var cur=sel.value;sel.innerHTML='';
  j.chats.forEach(function(c){var o=document.createElement('option');o.value=c.id;o.textContent=c.title||'Chat';sel.appendChild(o)});
  if(cur)sel.value=cur;loadMsgs()}).catch(function(e){say(e.message)});
 api('/api/approvals').then(function(j){var box=el('approvals');box.innerHTML='';
  if(!j.approvals.length){box.textContent='None';return}
  j.approvals.forEach(function(a){var d=document.createElement('div');d.className='card';
   d.textContent=a.summary+' ('+a.toolName+')';var row=document.createElement('div');row.className='row';
   ['Approve','Deny'].forEach(function(label){var b=document.createElement('button');
    if(label==='Deny')b.className='ghost';b.textContent=label;
    b.onclick=function(){api('/api/approvals/'+encodeURIComponent(a.id),{method:'POST',
     body:JSON.stringify({approved:label==='Approve'})}).then(refresh).catch(function(e){say(e.message)})};
    row.appendChild(b)});d.appendChild(row);box.appendChild(d)})}).catch(function(){});
 api('/api/notifications').then(function(j){var box=el('notes');box.innerHTML='';
  if(!j.notifications.length){box.textContent='None';return}
  j.notifications.slice(0,10).forEach(function(n){card(box,n.title+(n.body?'\\n'+n.body:''))})}).catch(function(){});
}
function loadMsgs(){var id=el('chatSel').value;if(!id)return;
 api('/api/chats/'+encodeURIComponent(id)+'/messages').then(function(j){var box=el('msgs');box.innerHTML='';
  j.messages.slice(-12).forEach(function(m){card(box,(m.role==='user'?'You: ':'ZEN: ')+m.content)})}).catch(function(){})}
el('chatSel').onchange=loadMsgs;
setInterval(function(){if(token)refresh()},8000);
show();
</script></body></html>`;
