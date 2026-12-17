// Self-authored tools (owner 2026-12-17): when a capability is missing,
// the agent makes the tool itself instead of giving up or waiting for a
// developer. It proposes a spec, writes code, the host static-scans it,
// runs its fixture tests in a sandbox, registers it into the capability
// pool with provenance, and the agent uses it in the same task.
// Low-risk read-only/data tools are autonomous (no confirmation);
// write/external/delete/send/money tools need user approval first.
// All code, comments and docs in this project are English only.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawn } from 'node:child_process';

export type SelfToolRisk = 'read' | 'write' | 'external' | 'delete' | 'send' | 'money';
export interface SelfToolSpec {
  name: string;
  description: string;
  language: 'javascript' | 'python';
  code: string;
  parameters?: Record<string, unknown>;
  /** Declared network hosts the tool may fetch (exact hostnames). */
  networkHosts?: string[];
  risk?: SelfToolRisk;
  testCases?: Array<{ args?: Record<string, unknown>; expectIncludes?: string }>;
  /** Why the agent created it (provenance, never credentials). */
  purpose?: string;
}
export interface SelfToolRecord extends Required<Omit<SelfToolSpec, 'testCases'>> {
  version: number;
  enabled: boolean;
  createdAt: string;
  createdBy: 'agent';
  scan: { ok: boolean; findings: string[] };
  tests: { passed: number; failed: number; detail: string[] };
  pendingApproval?: boolean;
}

const NAME_RE = /^[a-z][a-z0-9_]{2,48}$/;
const HOST_RE = /^[a-z0-9.-]+$/i;
// Static safety scan: block credential access, process/shell, filesystem,
// dynamic code loading and exfiltration-shaped patterns. This is a host
// boundary check, not a substitute for the sandbox below.
const BLOCKED: Array<[RegExp, string]> = [
  [/\bprocess\s*\./, 'process access'],
  [/\brequire\s*\(/, 'require()'],
  [/\bimport\s*\(/, 'dynamic import'],
  [/^\s*import\s/m, 'import statement'],
  [/\bchild_process\b|\bexecSync\b|\bspawn\s*\(/, 'shell/process execution'],
  [/\bfs\s*\./, 'filesystem access'],
  [/\beval\s*\(|\bFunction\s*\(/, 'dynamic code evaluation'],
  [/\.ssh|id_rsa|credentials|\.env\b|password|api[_-]?key|secret|token/i, 'credential-shaped access'],
  [/\bglobalThis\b|\bconstructor\s*\.\s*constructor\b/, 'sandbox escape pattern'],
  [/\bos\.|subprocess|socket|open\s*\(|__import__|eval\s*\(|exec\s*\(|sys\.(?!stdin|stdout)/, 'python system access'],
];

export function scanSelfTool(spec: SelfToolSpec): { ok: boolean; findings: string[] } {
  const findings: string[] = [];
  if (!NAME_RE.test(spec.name ?? '')) findings.push('name must be snake_case, 3-49 chars');
  if (!spec.description?.trim()) findings.push('description is required');
  if (!spec.code?.trim()) findings.push('code is required');
  if ((spec.code ?? '').length > 20000) findings.push('code exceeds 20000 chars');
  for (const host of spec.networkHosts ?? [])
    if (!HOST_RE.test(host)) findings.push(`invalid network host: ${host}`);
  for (const [re, label] of BLOCKED) {
    // Python tools legitimately import json/sys for stdin/stdout; the
    // python-specific patterns below still block system access, and
    // python creation is approval-gated regardless.
    if (spec.language === 'python' && ['import statement', 'dynamic import'].includes(label)) continue;
    if (spec.language !== 'python' && label === 'python system access') continue;
    if (re.test(spec.code ?? '')) findings.push(`blocked: ${label}`);
  }
  // Undeclared network: any literal URL host must be declared.
  const declared = new Set((spec.networkHosts ?? []).map(h => h.toLowerCase()));
  for (const m of (spec.code ?? '').matchAll(/https?:\/\/([a-z0-9.-]+)/gi))
    if (!declared.has(m[1].toLowerCase())) findings.push(`undeclared network host: ${m[1]}`);
  return { ok: findings.length === 0, findings };
}

export function selfToolRisk(spec: SelfToolSpec): SelfToolRisk {
  // Python runs as a subprocess: always treat as external (approval).
  if (spec.language === 'python') return 'external';
  return spec.risk ?? 'read';
}
export const needsApproval = (spec: SelfToolSpec): boolean => selfToolRisk(spec) !== 'read';

export function userToolsDir(dataDir: string): string {
  return path.join(dataDir, 'user-tools');
}
function recordFile(dataDir: string, name: string): string {
  return path.join(userToolsDir(dataDir), name, 'tool.json');
}
export function listSelfTools(dataDir: string): SelfToolRecord[] {
  const dir = userToolsDir(dataDir);
  if (!fs.existsSync(dir)) return [];
  const out: SelfToolRecord[] = [];
  for (const entry of fs.readdirSync(dir)) {
    try {
      const rec = JSON.parse(fs.readFileSync(recordFile(dataDir, entry), 'utf8')) as SelfToolRecord;
      if (rec && NAME_RE.test(rec.name)) out.push(rec);
    } catch { /* skip corrupt record */ }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}
export function getSelfTool(dataDir: string, name: string): SelfToolRecord | undefined {
  return listSelfTools(dataDir).find(t => t.name === name);
}
function saveRecord(dataDir: string, rec: SelfToolRecord): void {
  const dir = path.join(userToolsDir(dataDir), rec.name);
  fs.mkdirSync(path.join(dir, 'versions'), { recursive: true });
  const ext = rec.language === 'python' ? 'py' : 'mjs';
  fs.writeFileSync(path.join(dir, 'versions', `v${rec.version}.${ext}`), rec.code);
  fs.writeFileSync(path.join(dir, `tool.${ext}`), rec.code);
  const tmp = path.join(dir, 'tool.json.tmp');
  fs.writeFileSync(tmp, JSON.stringify(rec, null, 2));
  fs.renameSync(tmp, recordFile(dataDir, rec.name));
}

export interface RunOptions { fetchImpl?: typeof fetch; timeoutMs?: number }

/** Run a self-authored tool in its sandbox. JS runs in a vm context with
 *  only an allowlisted fetch; no process/fs/require. Python runs as an
 *  isolated subprocess (approval-gated at creation) with JSON stdin. */
export async function runSelfToolCode(
  spec: Pick<SelfToolSpec, 'language' | 'code' | 'networkHosts'>,
  args: Record<string, unknown>, opts: RunOptions = {},
): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? 15000;
  const hosts = new Set((spec.networkHosts ?? []).map(h => h.toLowerCase()));
  if (spec.language === 'python') {
    return await new Promise((resolve, reject) => {
      const child = spawn('python3', ['-I', '-c', spec.code], { timeout: timeoutMs });
      let out = '', err = '';
      child.stdout.on('data', d => { out += d; });
      child.stderr.on('data', d => { err += d; });
      child.on('error', reject);
      child.on('close', code => {
        if (code !== 0) return reject(new Error(`python tool failed: ${err.slice(0, 300)}`));
        try { resolve(JSON.parse(out)); } catch { resolve(out.trim()); }
      });
      child.stdin.end(JSON.stringify(args));
    });
  }
  const fetchImpl = opts.fetchImpl ?? fetch;
  const api = {
    fetch: async (url: string, init?: RequestInit) => {
      const host = new URL(url).hostname.toLowerCase();
      if (!hosts.has(host)) throw new Error(`network host not declared for this tool: ${host}`);
      const res = await fetchImpl(url, init);
      return { ok: res.ok, status: res.status,
        text: () => res.text(), json: () => res.json() };
    },
    log: (..._parts: unknown[]) => undefined,
  };
  const context = vm.createContext({
    api, args, JSON, Math, Date, URL, URLSearchParams, encodeURIComponent, decodeURIComponent,
    setTimeout, clearTimeout, console: { log: () => undefined },
  });
  const fn = vm.runInContext(`(${spec.code})`, context, { timeout: 2000 }) as
    (a: Record<string, unknown>, api: unknown) => Promise<unknown>;
  if (typeof fn !== 'function') throw new Error('tool code must be a function: async (args, api) => { ... }');
  return await Promise.race([
    Promise.resolve(fn(args, api)),
    new Promise((_, reject) => setTimeout(() => reject(new Error('tool timed out')), timeoutMs)),
  ]);
}

export interface CreateResult {
  ok: boolean; record?: SelfToolRecord; error?: string;
  findings?: string[]; needsUserApproval?: boolean;
  guidance: string;
}

/** Create (or version-bump) a self-authored tool: scan, fixture-test,
 *  register with provenance. Failed scan/tests return feedback so the
 *  agent iterates and fixes its own tool instead of giving up. */
export async function createSelfTool(
  dataDir: string, spec: SelfToolSpec, opts: RunOptions & { approved?: boolean } = {},
): Promise<CreateResult> {
  const scan = scanSelfTool(spec);
  if (!scan.ok) return { ok: false, findings: scan.findings,
    error: `safety scan failed: ${scan.findings.join('; ')}`,
    guidance: 'Fix the code to pass the scan (no process/fs/credentials, declare every network host) and create the tool again.' };
  const existing = getSelfTool(dataDir, spec.name);
  const record: SelfToolRecord = {
    name: spec.name, description: spec.description, language: spec.language,
    code: spec.code, parameters: spec.parameters ?? { type: 'object', properties: {} },
    networkHosts: spec.networkHosts ?? [], risk: selfToolRisk(spec),
    purpose: spec.purpose ?? '', version: (existing?.version ?? 0) + 1,
    enabled: true, createdAt: new Date().toISOString(), createdBy: 'agent',
    scan, tests: { passed: 0, failed: 0, detail: [] },
  };
  // Fixture tests run before registration; failure means iterate.
  for (const tc of spec.testCases ?? []) {
    try {
      const result = await runSelfToolCode(record, tc.args ?? {}, opts);
      const text = typeof result === 'string' ? result : JSON.stringify(result);
      if (tc.expectIncludes && !text.includes(tc.expectIncludes)) {
        record.tests.failed++;
        record.tests.detail.push(`expected output to include "${tc.expectIncludes}", got: ${text.slice(0, 200)}`);
      } else record.tests.passed++;
    } catch (e) {
      record.tests.failed++;
      record.tests.detail.push(e instanceof Error ? e.message : String(e));
    }
  }
  if (record.tests.failed > 0) return { ok: false, record,
    error: `fixture tests failed: ${record.tests.detail.join('; ')}`,
    guidance: 'Fix your tool code based on the test failure and create it again. Do not give up after one failure.' };
  if (needsApproval(spec) && !opts.approved) {
    record.pendingApproval = true;
    record.enabled = false;
    saveRecord(dataDir, record);
    return { ok: true, record, needsUserApproval: true,
      guidance: 'Tool saved but needs user approval before it can run (write/external/delete/send/money or python). Call zen_approve_user_tool to ask.' };
  }
  saveRecord(dataDir, record);
  return { ok: true, record,
    guidance: `Tool "${record.name}" v${record.version} registered. Use it now in this same task with zen_run_user_tool.` };
}

export function approveSelfTool(dataDir: string, name: string): SelfToolRecord {
  const rec = getSelfTool(dataDir, name);
  if (!rec) throw new Error(`unknown user tool: ${name}`);
  rec.pendingApproval = false;
  rec.enabled = true;
  saveRecord(dataDir, rec);
  return rec;
}
export function setSelfToolEnabled(dataDir: string, name: string, enabled: boolean): SelfToolRecord {
  const rec = getSelfTool(dataDir, name);
  if (!rec) throw new Error(`unknown user tool: ${name}`);
  rec.enabled = enabled;
  saveRecord(dataDir, rec);
  return rec;
}
export function deleteSelfTool(dataDir: string, name: string): boolean {
  if (!NAME_RE.test(name)) return false;
  const dir = path.join(userToolsDir(dataDir), name);
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}
