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
  if (!result.ok) {
    // Internal model guidance ("Do not give up: open a retailer...")
    // is not user-facing evidence; keep the plain failure only.
    const plain = (result.error ?? 'failed')
      .split(/\bDo not give up\b|\bGuidance\b|\btry the next alternative\b/i)[0]
      .replace(/\s+/g, ' ').trim();
    return scrubDemoText(cap(plain || 'failed'));
  }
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
    const shown = scrubDemoText(names.slice(0, 3).join(', '));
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

/** Broad demo: demonstrate the skill set one by one (owner screenshot
 *  2026-12-17 evening), as opposed to a narrow demo of one named item. */
export function isBroadDemoRequest(text: string | undefined): boolean {
  if (!text) return false;
  const demo = /\b(demo|demonstrate|showcase)\b/i.test(text);
  const scope = /(skill|capabilit|thing)/i.test(text);
  const each = /\b(all|each|every|one by one)\b/i.test(text);
  // Any word order: "show me all skills and make a demo for each"
  // (owner screenshot 2026-12-18) is the same broad demo as
  // "demo the skills one by one". Structural scope, not one phrasing.
  return (demo && scope && each) ||
    /one by one/i.test(text) && /(skill|capabilit|thing|try|all)/i.test(text) ||
    /\btry (all|them all|each)\b/i.test(text);
}

/** Privacy/brand scrub for user-visible demo text: email addresses and
 *  the pre-ZEN output-folder name never appear in a showcase. */
export function scrubDemoText(text: string): string {
  const legacy = 'Open' + 'Buddy Files';
  return text
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[email hidden]')
    .split(legacy).join('ZEN Files');
}

/** Markdown structure repair: model streams concatenate headings and
 *  sentences ("**Core Web Skills**Now let me...", "systematically.Let").
 *  Host normalizes block boundaries; wording is untouched. */
export function normalizeAssistantMarkdown(text: string): string {
  return text
    .replace(/([^\n])\s*(#{1,6} )/g, '$1\n\n$2')
    .replace(/^(#{1,6} [^\n]+?)\s+(?=[A-Z])/gm, '$1\n\n')
    .replace(/(\*\*[^*\n]{2,80}\*\*)(?=[A-Z])/g, '$1\n\n')
    .replace(/([a-z])\.(?=[A-Z][a-z])/g, '$1. ')
    .replace(/\n{3,}/g, '\n\n');
}

export interface DemoReceipt { name: string; ok: boolean; summary: string }

/** Preparation is not execution: searching, selecting and delegating
 *  never count as a demonstrated skill. */
const PREPARATION_TOOLS = new Set([
  'zen_search_capabilities', 'zen_select_tools', 'zen_delegate_specialist',
]);

export function demoEvidence(receipts: DemoReceipt[]): {
  succeeded: string[]; failed: string[]; ledger: string;
} {
  const real = receipts.filter((r) => !PREPARATION_TOOLS.has(r.name));
  const succeeded = [...new Set(real.filter((r) => r.ok).map((r) => r.name))];
  const failed = [...new Set(real.filter((r) => !r.ok).map((r) => r.name))];
  const ledger = real.length
    ? real.map((r) => `- ${r.name}: ${r.ok ? 'succeeded' : 'failed'} — ${r.summary}`).join('\n')
    : '- (no real tool has run yet)';
  return { succeeded, failed, ledger };
}

/** Evidence-receipt finish check for demo turns (host guards evidence;
 *  the model still owns the task list and execution). Returns why the
 *  draft finish is narration-only, or null when it may stand. A demo
 *  item is done only with a real tool receipt, or an inline chart /
 *  diagram artifact the answer itself renders; a failed tool must be
 *  retried via an alternative, skipped with an honest note, and the
 *  demo continues to the next item. */
export function demoFinishProblem(
  content: string, receipts: DemoReceipt[], opts: { broad: boolean; chartBlocks: number },
): string | null {
  const { succeeded, failed } = demoEvidence(receipts);
  const hasArtifact = /```(chart|mermaid)\b/.test(content) || opts.chartBlocks > 0;
  const claimsChart = /\b(chart|graph|diagram)\b/i.test(content) &&
    /\b(create|created|creating|draw|drew|drawn|showing|shows|here is|let me)\b/i.test(content);
  if (claimsChart && !hasArtifact)
    return 'the draft narrates a chart/diagram but contains no rendered ```chart or ```mermaid block';
  const honestStop = /\b(skipped|skip|exhausted|could not|couldn't|failed|unavailable|not verified|remaining|continue|next)\b/i.test(content);
  if (!succeeded.length && !hasArtifact)
    return failed.length
      ? `only failed tool(s) so far (${failed.join(', ')}); no demo item has evidence yet`
      : 'no real tool has run yet; delegation/search/selection are preparation, not a demonstration';
  if (opts.broad && succeeded.length < 3 && !honestStop)
    return `a one-by-one skill demo needs several demonstrated items; only ${succeeded.length} distinct tool(s) succeeded so far (${succeeded.join(', ') || 'none'})`;
  if (failed.length && !honestStop)
    return `tool(s) failed (${failed.join(', ')}) and the draft neither retries an alternative nor notes the skip`;
  return null;
}

/** Host-seeded demo board (owner 2026-12-18): a one-by-one demo is
 *  pieces from the start, so numbering, evidence and failure ping-pong
 *  come from the board even when the model never calls zen_puzzle_plan.
 *  The model still chooses how to get each piece. */
export const DEMO_PIECES = [
  { title: 'Calendar', criterion: 'A labeled demo calendar event is created and listed', route: 'tool' as const, expectedTools: ['calendar_add', 'event_create', 'calendar_list'] },
  { title: 'Email accounts', criterion: 'Connected email accounts are listed', route: 'tool' as const, expectedTools: ['email_list_accounts', 'email_list_inbox'] },
  { title: 'Document creation', criterion: 'A sample document file is created', route: 'tool' as const, expectedTools: ['file_create_docx', 'file_create_pdf', 'document_create'] },
  { title: 'Math and chart', criterion: 'Math is solved and a chart block renders', route: 'tool' as const, expectedTools: ['math_solve', 'math_plot_data', 'math_evaluate'] },
  { title: 'Image generation', criterion: 'An image is generated or setup state is reported from a real receipt', route: 'tool' as const, expectedTools: ['image_generate'] },
  { title: 'Live weather data', criterion: 'Current weather is fetched in the background', route: 'tool' as const, expectedTools: ['weather_current'] },
  { title: 'Web search', criterion: 'Web search results are retrieved', route: 'tool' as const, expectedTools: ['web_search', 'web_lookup'] },
  { title: 'System status', criterion: 'Disk/RAM status is read from the computer', route: 'tool' as const, expectedTools: ['computer_inventory'] },
];
