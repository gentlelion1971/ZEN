import { ollamaResidency } from './model-residency.js';
// Small, read-only front desk. Unknown requests retain the full agent path.
export const RESIDENT_MODEL = 'qwen3:1.7b';
export function fastRoute(text: string, kind: string, hasAttachments: boolean, hasHistory: boolean): 'rule' | 'small' | 'delegate' {
  if (kind !== 'chat' || hasAttachments) return 'delegate';
  const t = text.trim();
  if (/^(hi|hello|hey|thanks|thank you|\u4f60\u597d|\u60a8\u597d|\u8c22\u8c22)[!.！。\s]*$/i.test(t)) return 'rule';
  if (simpleArithmetic(t) !== null) return 'rule';
  if (t.length > 160) return 'delegate';
  if (/^(what is (?:a |an |the meaning of )|define |\u4ec0\u4e48\u662f|\u8bf7\u89e3\u91ca\u4ec0\u4e48\u662f)/i.test(t) && !/\b(today|current|latest|my|price|weather|model|version|time|medical|dose|investment|password|account|email|calendar)\b|\u4eca\u5929|\u6700\u65b0|\u6211\u7684|\u4ef7\u683c|\u5929\u6c14|\u836f|\u6743\u9650|\u90ae\u4ef6|\u65e5\u5386|\u6a21\u578b/i.test(t)) return 'small';
  return 'delegate';
}
function simpleArithmetic(text: string): number | null {
  const m = /^(?:what is\s+|\u8ba1\u7b97\s*)?(-?\d{1,6})\s*([+*×÷/−-])\s*(-?\d{1,6})\s*[?？=]?$/i.exec(text.trim());
  if (!m) return null;
  const a = Number(m[1]), b = Number(m[3]);
  const v = m[2] === '+' ? a+b : /[-−]/.test(m[2]) ? a-b : /[*×]/.test(m[2]) ? a*b : a/b;
  return Number.isFinite(v) ? v : null;
}
export function ruleAnswer(text: string): string {
  const value = simpleArithmetic(text);
  if (value !== null) return String(value);
  return /\u8c22\u8c22/.test(text) ? '\u4e0d\u5ba2\u6c14！' : /thanks|thank you/i.test(text) ? 'You’re welcome!' : /\u4f60\u597d|\u60a8\u597d/.test(text) ? '\u4f60\u597d！\u6709\u4ec0\u4e48\u53ef\u4ee5\u5e2e\u4f60？' : 'Hello! How can I help?';
}
export async function residentRequest(base: string, model: string, messages: {role: string; content: string}[], signal?: AbortSignal): Promise<string> {
  return ollamaResidency.use({base,model,signal,frontDesk:true}, async keepAlive => {
    const response = await fetch(`${base}/api/chat`, {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({model,messages,stream:false,think:false,keep_alive:keepAlive,options:{num_ctx:2048,num_predict:512}}),signal});
    if (!response.ok) throw new Error(`Resident model HTTP ${response.status}: ${await response.text()}`);
    const result = await response.json() as {message?:{content?:string};error?:string};
    if (result.error) throw new Error(result.error);
    return result.message?.content?.trim() ?? '';
  });
}

// Startup is opportunistic. Provisioning belongs to setup, never to this probe.
// Preserve another application's existing working set, even on a large GPU.
export async function prepareResident(
  base: string, freeBytes: number, signal: AbortSignal, fetcher: typeof fetch = fetch, probeOnly = false, requested = RESIDENT_MODEL,
): Promise<string | undefined> {
  if(!requested||/cloud/i.test(requested))return;
  const endpoint = new URL(base);
  if (!['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname) ||
      !['http:','https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password ||
      endpoint.search || endpoint.hash || signal.aborted) return;
  const local = endpoint.href.replace(/\/$/, '');
  ollamaResidency.selectFrontDesk(local,requested);
  const probe = async (route: string) => {
    const response = await fetcher(local + route, {redirect:'error', signal});
    if (!response.ok) return;
    const body = await response.json() as {models?: {name: string; size?: number; remote_host?: string; remote_model?: string}[]};
    return Array.isArray(body.models) ? body.models : undefined;
  };
  const running = await probe('/api/ps');
  if (!running || signal.aborted) return;
  if (running.some(m => m.name === requested && !m.remote_host && !m.remote_model)) return requested;
  // A cold load can start GPU discovery and runner processes outside ZEN.
  if (probeOnly || running.length) return;
  const installed = await probe('/api/tags');
  const size = installed?.find(m => m.name === requested && !m.remote_host && !m.remote_model)?.size;
  // Retain at least 2 GiB for the host and budget twice the download size for inference.
  if (!size || size <= 0 || !Number.isSafeInteger(size) || !Number.isFinite(freeBytes) ||
      freeBytes < 2 * size + 2 * 1024 ** 3 || signal.aborted) return;
  return ollamaResidency.use({base:local,model:requested,signal,fetcher,frontDesk:true}, async keepAlive => {
    const loaded = await fetcher(local + '/api/chat', {
      method: 'POST', redirect:'error', headers:{'Content-Type':'application/json'}, signal,
      body: JSON.stringify({model: requested, messages: [], stream: false, keep_alive: keepAlive, options: {num_ctx: 2048}}),
    });
    if (!loaded.ok || signal.aborted) { await loaded.body?.cancel(); return; }
    const result = await loaded.json() as {done?: boolean; error?: string};
    if (!result.done || result.error || signal.aborted) return;
    const confirmed = await probe('/api/ps');
    if (!signal.aborted && confirmed?.some(m => m.name === requested && !m.remote_host && !m.remote_model)) return requested;
  });
}
