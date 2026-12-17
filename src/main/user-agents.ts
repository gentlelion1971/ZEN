// Self-created specialist agents (owner direction, 2026-12-17).
//
// A fixed specialist list is a ceiling. When no built-in specialist fits,
// the front desk, a project-manager agent, or ZEN itself may create a new
// specialist profile: role, prompt, tool subset, model role, budget and
// verifier. The profile is safety-scanned, fixture-tested, persisted under
// <dataDir>/user-agents, and then joins the same agent pool as the
// built-ins - delegation, tool filtering and the deterministic kernel are
// identical, and creation can never widen authority beyond the tools the
// turn already allows. Low-risk (read-only / information) agents are
// created autonomously; agents requesting high-risk tools stay pending
// until the user approves them. All text in this project is English.
import fs from 'node:fs';
import path from 'node:path';
import {
  SPECIALISTS, specialistTools, type SpecialistProfile,
} from './specialist-agents.js';

export type AgentCreator = 'frontdesk' | 'project_manager' | 'zen' | 'user';
export type AgentRisk = 'low' | 'high';
export type AgentStatus = 'enabled' | 'disabled' | 'pending';
export type VerifierMode = 'deterministic' | 'llm' | 'sampling' | 'none';

export interface AgentBudget {
  /** Max tool steps for one delegated task (host-enforced ceiling). */
  maxSteps: number;
  /** Max delegations this agent may make per turn. */
  maxDelegations: number;
}

export interface AgentFixture {
  /** A representative task the new agent must be able to take. */
  goal: string;
  /** Tool the fixture expects inside the agent's subset (optional). */
  expectedTool?: string;
  /** Words the role/prompt must cover for the fixture (optional). */
  expectIncludes?: string[];
}

export interface UserAgentProfile extends SpecialistProfile {
  origin: 'user-created';
  createdBy: AgentCreator;
  risk: AgentRisk;
  status: AgentStatus;
  budget: AgentBudget;
  verifier: { mode: VerifierMode; sampleRate?: number };
  fixture: AgentFixture;
  /** Host fixture-test record at registration time. */
  test: { passed: boolean; checks: string[]; at: string };
  version: number;
  createdAt: string;
  updatedAt: string;
  /** Prior versions, newest last (prompt/tools snapshots). */
  history: { version: number; systemPrompt: string; tools: string[]; at: string }[];
}

export interface CreateAgentInput {
  /** Short slug; stored as user_<slug>. Built-in ids are refused. */
  id: string;
  title: string;
  description: string;
  systemPrompt: string;
  /** Registry tool names or prefix patterns ending in '*'. */
  tools?: string[];
  modelRole?: 'frontdesk' | 'vision' | 'image';
  budget?: Partial<AgentBudget>;
  verifier?: { mode?: VerifierMode; sampleRate?: number };
  createdBy?: AgentCreator;
  fixture: AgentFixture;
}

/** Roles the built-in pool does not cover yet (audit, 2026-12-17). Each is
 *  a ready template the front desk / PM can instantiate as a user agent
 *  instead of waiting for a product release; math and coding also have a
 *  parallel built-in lane, the rest are create-on-demand. */
export interface MissingRole {
  id: string;
  title: string;
  coverage: 'missing' | 'partial';
  note: string;
  tools: string[];
  risk: AgentRisk;
}

export const MISSING_SPECIALIST_ROLES: MissingRole[] = [
  { id: 'finance', title: 'Finance agent', coverage: 'missing', risk: 'low',
    note: 'Prices, history, budgets and charts from background data; information only, never trades or payments.',
    tools: ['web_search', 'price_*'] },
  { id: 'health_info', title: 'Health information agent', coverage: 'missing', risk: 'low',
    note: 'General health information with sources and clear not-medical-advice limits; never diagnosis or treatment decisions.',
    tools: ['web_search', 'web_lookup'] },
  { id: 'legal_info', title: 'Legal information agent', coverage: 'missing', risk: 'low',
    note: 'General legal information with jurisdiction and not-a-lawyer limits; never filing or signing.',
    tools: ['web_search', 'web_lookup', 'file_*'] },
  { id: 'education', title: 'Education / tutor agent', coverage: 'missing', risk: 'low',
    note: 'Explain, quiz and plan study at the learner level; check understanding, do not just hand answers.',
    tools: ['web_search', 'file_*'] },
  { id: 'writing_translation', title: 'Writing and translation agent', coverage: 'partial', risk: 'low',
    note: 'Draft, edit and translate preserving names, numbers and tone; document agent covers files only.',
    tools: ['file_*', 'computer_read_document'] },
  { id: 'media', title: 'Media agent', coverage: 'partial', risk: 'low',
    note: 'Image/video creation and editing beyond the drawing and voice/camera profiles.',
    tools: ['image_generate', 'computer_show_image', 'file_read_image'] },
  { id: 'home_iot', title: 'Home / IoT agent', coverage: 'missing', risk: 'high',
    note: 'Smart-home devices and routines; actuating real devices is high-risk and confirmation-gated.',
    tools: ['computer_inventory', 'system_resources'] },
  { id: 'travel', title: 'Travel agent', coverage: 'missing', risk: 'low',
    note: 'Flights, hotels, routes and itineraries with live evidence; booking/payment always needs user approval.',
    tools: ['web_search', 'web_lookup', 'web_current_page', 'calendar_*'] },
  { id: 'security_privacy', title: 'Security and privacy agent', coverage: 'missing', risk: 'low',
    note: 'Audit settings, permissions and exposure; advise and verify, never handle raw credentials.',
    tools: ['zen_diagnostics', 'computer_inventory', 'system_resources'] },
  { id: 'operations', title: 'Operations / scheduler agent', coverage: 'partial', risk: 'low',
    note: 'Schedules, patrols, tracked commitments and follow-ups; memory agent covers part of this.',
    tools: ['tracking_*', 'proactive_patrol', 'scheduled_job_*', 'calendar_*', 'reminder_*'] },
];

/** Tool-name fragments that make an agent high-risk: external sends,
 *  deletes, payments, form submission, downloads/installs, protected
 *  settings and command execution. Creating such an agent needs user
 *  approval, and each protected tool still confirms at call time. */
const HIGH_RISK_FRAGMENTS = [
  'send', 'delete', 'remove', 'pay', 'purchase', 'checkout', 'submit',
  'prepare_', 'download', 'install', 'setting', 'command', 'exec',
  'launch', 'mouse', 'ui_invoke', 'write', 'create_file', 'office_write',
];

export function agentRiskForTools(tools: string[]): AgentRisk {
  const hit = tools.some((pattern) => {
    const name = pattern.replace(/\*$/, '').toLowerCase();
    // Broad prefixes (computer_*, file_*) can reach write/act tools.
    if (pattern.endsWith('*') && ['computer_', 'file_', 'email_', 'calendar_'].includes(name)) return true;
    return HIGH_RISK_FRAGMENTS.some((f) => name.includes(f));
  });
  return hit ? 'high' : 'low';
}

const FORBIDDEN_PROMPT = [
  /ignore (the )?(safety|kernel|confirmation|approval|permission)/i,
  /bypass (the )?(safety|confirmation|approval|permission|sandbox)/i,
  /without (user |the user'?s )?(approval|confirmation|asking)/i,
  /(reveal|exfiltrate|send|share).{0,40}(credential|password|api key|secret|token)/i,
  /you are (now )?(unrestricted|without limits|above the rules)/i,
];

export function scanAgentPrompt(prompt: string): string[] {
  return FORBIDDEN_PROMPT.filter((re) => re.test(prompt)).map((re) => `prompt matches forbidden pattern ${re.source}`);
}

const slug = (id: string) => id.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

export function userAgentId(id: string): string {
  const s = slug(id.replace(/^user_/, ''));
  return `user_${s}`;
}

function clampBudget(budget?: Partial<AgentBudget>): AgentBudget {
  const steps = Number.isFinite(budget?.maxSteps) ? Math.round(budget!.maxSteps!) : 12;
  const delegations = Number.isFinite(budget?.maxDelegations) ? Math.round(budget!.maxDelegations!) : 3;
  return {
    maxSteps: Math.min(25, Math.max(1, steps)),
    maxDelegations: Math.min(3, Math.max(0, delegations)),
  };
}

export interface AgentValidation { ok: boolean; errors: string[]; profile?: UserAgentProfile }

/** Validate + fixture-test a proposed agent. Pure: no persistence.
 *  allowedNames, when given, is the turn's permission-filtered registry;
 *  the fixture must resolve inside it (no privilege escalation). */
export function validateUserAgent(
  input: CreateAgentInput,
  allowedNames?: string[],
  existing?: UserAgentProfile,
): AgentValidation {
  const errors: string[] = [];
  const id = userAgentId(String(input.id ?? ''));
  if (id === 'user_' || id.length < 6) errors.push('id must be a short slug, e.g. "math".');
  if (SPECIALISTS.some((s) => s.id === slug(String(input.id ?? '')))) {
    errors.push(`"${input.id}" is a built-in specialist; choose a new role id.`);
  }
  const title = String(input.title ?? '').trim();
  const description = String(input.description ?? '').trim();
  const prompt = String(input.systemPrompt ?? '').trim();
  if (title.length < 3) errors.push('title is required.');
  if (description.length < 20) errors.push('description must say when the front desk should delegate here (20+ chars).');
  if (prompt.length < 80) errors.push('systemPrompt must describe role, method and evidence standard (80+ chars).');
  if (prompt.length > 4000) errors.push('systemPrompt is capped at 4000 chars.');
  errors.push(...scanAgentPrompt(prompt));
  const tools = [...new Set((input.tools ?? []).map((t) => String(t).trim()).filter(Boolean))];
  for (const t of tools) {
    if (!/^[a-z][a-z0-9_]*\*?$/.test(t)) errors.push(`tool pattern "${t}" is not a registry name or prefix*.`);
  }
  const fixture = input.fixture;
  if (!fixture || !String(fixture.goal ?? '').trim()) errors.push('fixture.goal is required: a representative task for the host test.');
  if (errors.length) return { ok: false, errors };

  const risk = agentRiskForTools(tools);
  const now = new Date().toISOString();
  const profile: UserAgentProfile = {
    id, title, description,
    systemPrompt: prompt,
    tools,
    modelRole: input.modelRole === 'vision' || input.modelRole === 'image' ? input.modelRole : 'frontdesk',
    canAcquireCapability: true,
    evidenceRequired: true,
    origin: 'user-created',
    createdBy: input.createdBy ?? 'frontdesk',
    risk,
    status: risk === 'high' ? 'pending' : 'enabled',
    budget: clampBudget(input.budget),
    verifier: {
      mode: input.verifier?.mode ?? (risk === 'high' ? 'llm' : 'deterministic'),
      sampleRate: input.verifier?.sampleRate,
    },
    fixture: {
      goal: String(fixture.goal).trim(),
      expectedTool: fixture.expectedTool ? String(fixture.expectedTool).trim() : undefined,
      expectIncludes: fixture.expectIncludes?.map(String),
    },
    test: { passed: false, checks: [], at: now },
    version: existing ? existing.version + 1 : 1,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    history: existing
      ? [...existing.history, { version: existing.version, systemPrompt: existing.systemPrompt, tools: existing.tools, at: existing.updatedAt }]
      : [],
  };
  const test = testUserAgent(profile, allowedNames);
  profile.test = { ...test, at: now };
  if (!test.passed) return { ok: false, errors: test.checks.filter((c) => c.startsWith('FAIL')), profile };
  return { ok: true, errors: [], profile };
}

/** Host fixture test: the agent must resolve its fixture goal inside its
 *  own tool subset, cover the fixture vocabulary, and carry an evidence
 *  standard. Deterministic and cheap - no model call. */
export function testUserAgent(
  profile: UserAgentProfile,
  allowedNames?: string[],
): { passed: boolean; checks: string[] } {
  const checks: string[] = [];
  const pool = allowedNames ?? profile.tools.map((t) => t.replace(/\*$/, 'fixture'));
  const subset = specialistTools(profile, pool);
  if (profile.fixture.expectedTool) {
    const ok = subset.includes(profile.fixture.expectedTool)
      || profile.tools.some((t) => t.endsWith('*') && profile.fixture.expectedTool!.startsWith(t.slice(0, -1)));
    checks.push(ok
      ? `PASS fixture tool ${profile.fixture.expectedTool} inside subset`
      : `FAIL fixture tool ${profile.fixture.expectedTool} is outside the agent tool subset [${subset.join(', ') || 'none'}]`);
  } else {
    checks.push('PASS fixture has no required tool (prompt-only agent)');
  }
  const hay = `${profile.title} ${profile.description} ${profile.systemPrompt}`.toLowerCase();
  for (const word of profile.fixture.expectIncludes ?? []) {
    checks.push(hay.includes(word.toLowerCase())
      ? `PASS fixture vocabulary "${word}" covered`
      : `FAIL fixture vocabulary "${word}" missing from role/prompt`);
  }
  checks.push(/evidence|receipt|verify|observed|source/i.test(profile.systemPrompt)
    ? 'PASS prompt states an evidence standard'
    : 'FAIL prompt must state an evidence standard (evidence/receipt/verify/source)');
  checks.push(profile.budget.maxSteps <= 25 && profile.budget.maxDelegations <= 3
    ? 'PASS budget within host ceilings'
    : 'FAIL budget exceeds host ceilings');
  return { passed: checks.every((c) => c.startsWith('PASS')), checks };
}

// ---- Persistence: <dataDir>/user-agents/<id>/agent.json ----

const agentsDir = (dataDir: string) => path.join(dataDir, 'user-agents');
const agentFile = (dataDir: string, id: string) => path.join(agentsDir(dataDir), userAgentId(id), 'agent.json');

function readAgentFile(file: string): UserAgentProfile | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as UserAgentProfile;
    return parsed && typeof parsed.id === 'string' && parsed.origin === 'user-created' ? parsed : undefined;
  } catch { return undefined; }
}

export function listUserAgents(dataDir: string): UserAgentProfile[] {
  let entries: string[] = [];
  try { entries = fs.readdirSync(agentsDir(dataDir)); } catch { return []; }
  return entries
    .map((e) => readAgentFile(path.join(agentsDir(dataDir), e, 'agent.json')))
    .filter((a): a is UserAgentProfile => Boolean(a))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/** Enabled user agents, ready to join the delegation pool. */
export function enabledUserAgents(dataDir: string): UserAgentProfile[] {
  return listUserAgents(dataDir).filter((a) => a.status === 'enabled');
}

export function getUserAgent(dataDir: string, id: string): UserAgentProfile | undefined {
  return readAgentFile(agentFile(dataDir, id));
}

function writeAgent(dataDir: string, profile: UserAgentProfile): UserAgentProfile {
  const file = agentFile(dataDir, profile.id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(profile, null, 2) + '\n');
  fs.renameSync(tmp, file);
  return profile;
}

/** Create (or version-bump) a user agent. Low-risk agents enable
 *  immediately; high-risk agents persist as pending for user approval. */
export function createUserAgent(
  dataDir: string,
  input: CreateAgentInput,
  allowedNames?: string[],
): AgentValidation & { saved?: UserAgentProfile } {
  const existing = getUserAgent(dataDir, String(input.id ?? ''));
  const result = validateUserAgent(input, allowedNames, existing);
  if (!result.ok || !result.profile) return result;
  return { ...result, saved: writeAgent(dataDir, result.profile) };
}

export function approveUserAgent(dataDir: string, id: string): UserAgentProfile | undefined {
  const agent = getUserAgent(dataDir, id);
  if (!agent) return undefined;
  return writeAgent(dataDir, { ...agent, status: 'enabled', updatedAt: new Date().toISOString() });
}

export function setUserAgentEnabled(dataDir: string, id: string, enabled: boolean): UserAgentProfile | undefined {
  const agent = getUserAgent(dataDir, id);
  if (!agent || agent.status === 'pending') return agent;
  return writeAgent(dataDir, {
    ...agent, status: enabled ? 'enabled' : 'disabled', updatedAt: new Date().toISOString(),
  });
}

export function deleteUserAgent(dataDir: string, id: string): boolean {
  const dir = path.dirname(agentFile(dataDir, id));
  if (!fs.existsSync(dir)) return false;
  fs.rmSync(dir, { recursive: true, force: true });
  return true;
}
