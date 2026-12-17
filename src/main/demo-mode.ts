// Demo/showcase safety + autonomy boundary (owner 2026-12-17).
// Low-risk reversible local actions run autonomously (minimize human
// involvement); confirmation is only for high-risk, irreversible,
// external, money, send or delete actions. Demo creations are
// host-labeled and cleaned up after the turn.
// All code, comments, log messages and docs in this project are English only.
import type { ToolResult } from './tools/types.js';

export const DEMO_STEP_BUDGET = 30;

export function isDemoRequest(text: string | undefined): boolean {
  if (!text) return false;
  return /\b(demo|demonstrate|showcase)\b/i.test(text) ||
    /(list|show).{0,60}(things|skills|capabilities).{0,80}(one by one|demo)/i.test(text) ||
    /one by one/i.test(text) && /(skill|capabilit|thing|try|all of them)/i.test(text) ||
    /\btry (all|them all|each)\b/i.test(text);
}

/** Creations that are low-risk and reversible: autonomous in demo mode,
 *  host-labeled, cleaned up. No confirmation (owner autonomy principle). */
export const DEMO_AUTONOMOUS_CREATES = new Set([
  'calendar_add', 'event_create', 'reminder_create', 'reminder_add',
  'task_create', 'tracking_create',
]);

/** High-risk / irreversible / external: always confirmation, demo or not. */
export const HIGH_RISK_TOOLS = new Set([
  'email_send', 'wechat_send', 'calendar_delete', 'scheduled_job_cancel',
  'web_submit_form', 'computer_ui_invoke', 'memory_set', 'avatar_set',
]);

const LABEL = '[ZEN demo] ';
export function demoLabelArgs(name: string, args: Record<string, unknown>): Record<string, unknown> {
  if (!DEMO_AUTONOMOUS_CREATES.has(name)) return args;
  const out = { ...args };
  for (const key of ['title', 'text', 'name']) {
    if (typeof out[key] === 'string' && !(out[key] as string).includes('ZEN demo'))
      out[key] = LABEL + (out[key] as string).replace(/^\[?demo\]?:?\s*/i, '');
  }
  if (typeof out.title !== 'string' && typeof out.text !== 'string') out.title = LABEL + 'capability demo';
  return out;
}

/** Cleanup tool for a demo creation, if one exists. */
export function demoCleanupFor(name: string, result: ToolResult): { tool: string; args: Record<string, unknown> } | null {
  const id = (result.data as { id?: unknown } | undefined)?.id;
  if (!result.ok || typeof id !== 'string' || !id) return null;
  if (name === 'calendar_add' || name === 'event_create') return { tool: 'calendar_delete', args: { id } };
  if (name === 'reminder_create' || name === 'reminder_add') return { tool: 'reminder_complete', args: { id } };
  if (name === 'tracking_create') return { tool: 'tracking_close', args: { id, evidence: 'ZEN demo cleanup' } };
  return null; // task_create has no delete tool; labeled title remains, reported
}

const cap = (v: string): string => v.length > 240 ? `${v.slice(0, 240)}…` : v;
const looksJson = (v: string): boolean => /^\s*[[{]/.test(v) && /"[^"]+"\s*:/.test(v);

/** Human-readable tool summary. Raw JSON is never dumped to the user. */
export function summarizeToolResultHuman(name: string, result: ToolResult): string {
  if (!result.ok) return cap((result.error ?? 'failed').replace(/\s+/g, ' '));
  const data = result.data;
  if (data === undefined || data === null) return 'completed';
  if (typeof data === 'string') return looksJson(data) ? 'completed (details checked)' : cap(data.replace(/\s+/g, ' '));
  if (Array.isArray(data)) {
    if (!data.length) return 'none found';
    if (name === 'email_list_accounts') return `${data.length} account${data.length === 1 ? '' : 's'} connected`;
    const names = data.map((item) => {
      if (typeof item === 'string') return item;
      if (item && typeof item === 'object') {
        const r = item as Record<string, unknown>;
        for (const k of ['name', 'title', 'label', 'subject']) if (typeof r[k] === 'string' && r[k]) return r[k] as string;
      }
      return null;
    }).filter(Boolean) as string[];
    const shown = names.slice(0, 3).join(', ');
    return `${data.length} item${data.length === 1 ? '' : 's'}${shown ? `: ${cap(shown)}${names.length > 3 ? ', …' : ''}` : ''}`;
  }
  if (typeof data === 'object') {
    const r = data as Record<string, unknown>;
    for (const k of ['summary', 'message', 'detail']) {
      if (typeof r[k] === 'string' && r[k] && !looksJson(r[k] as string)) return cap(r[k] as string);
    }
    if (typeof r.title === 'string' && r.title) return cap(r.title);
    if (typeof r.filename === 'string') return `file ${r.filename}`;
    if (r.created === true) return 'created';
    if (typeof r.deleted === 'string') return 'deleted';
    if (typeof r.completed === 'string') return 'completed';
    if (typeof r.remindAt === 'string') return `reminder set for ${r.remindAt}`;
    if (typeof r.startAt === 'string') return `scheduled at ${r.startAt}`;
    const keys = Object.keys(r).filter((k) => !/id|host|port|username|token|secret/i.test(k));
    return keys.length ? `checked ${keys.slice(0, 4).join(', ')}` : 'completed';
  }
  return 'completed';
}
