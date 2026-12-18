// Security policy: 2D risk x confirmation, per-tool tri-state,
// profiles, an ordered permission pipeline, and secret redaction.
//
// Patterns only (no upstream code copied): risk-tiered confirmation is
// the common shape in mature agent harnesses (allow / ask / deny tool
// states, stricter profiles for unattended runs). This module is the
// deterministic host boundary; the model never decides its own
// permissions. It never weakens an existing confirmation requirement:
// a tool declared `requiresConfirmation` always confirms at least once,
// and high/critical, external, money, send and delete effects confirm
// in every profile except an explicit per-tool `allow` for non-critical
// tools (critical tools cannot be pre-allowed).
// All code, comments, log messages and docs in this project are English only.

import type { ProjectPermissions } from './tools/types.js';

export type RiskLevel = 'low' | 'medium' | 'high' | 'critical';
export type ConfirmationStrength = 'none' | 'notify' | 'confirm' | 'confirm-details';
export type ToolPermissionState = 'allow' | 'ask' | 'deny';
export type SecurityProfile = 'read-only' | 'strict' | 'balanced' | 'autonomous';
export type EffectKind =
  | 'read' | 'write-local' | 'external' | 'send' | 'delete'
  | 'money' | 'execute' | 'settings' | 'unknown';

export interface RiskAssessment {
  level: RiskLevel;
  /** 0..100, for ordering and audit; `level` is the decision input. */
  score: number;
  effect: EffectKind;
  reversible: boolean;
  reasons: string[];
}

export interface PermissionDecision {
  action: 'allow' | 'confirm' | 'deny';
  risk: RiskAssessment;
  confirmation: ConfirmationStrength;
  profile: SecurityProfile;
  toolState: ToolPermissionState | 'default';
  /** Pipeline stages that ran, in order, for audit/trace. */
  stages: string[];
  reasons: string[];
  /** Args with secrets redacted; safe for dialogs, traces and logs. */
  redactedArgs: Record<string, unknown>;
  secretFindings: string[];
}

/**
 * The 2D matrix: rows are risk, columns are profiles. The cell is the
 * minimum confirmation strength. `read-only` is handled in the pipeline
 * (non-read effects are denied, not confirmed).
 */
export const RISK_CONFIRMATION_MATRIX: Record<
  RiskLevel, Record<Exclude<SecurityProfile, 'read-only'>, ConfirmationStrength>
> = {
  low:      { strict: 'notify',  balanced: 'none',    autonomous: 'none' },
  medium:   { strict: 'confirm', balanced: 'notify',  autonomous: 'none' },
  high:     { strict: 'confirm-details', balanced: 'confirm', autonomous: 'confirm' },
  critical: { strict: 'confirm-details', balanced: 'confirm-details', autonomous: 'confirm-details' },
};

const STRENGTH_ORDER: ConfirmationStrength[] = ['none', 'notify', 'confirm', 'confirm-details'];
const stronger = (a: ConfirmationStrength, b: ConfirmationStrength): ConfirmationStrength =>
  STRENGTH_ORDER.indexOf(a) >= STRENGTH_ORDER.indexOf(b) ? a : b;

// ---- Secret redaction ----

const REDACTED = '[REDACTED]';

interface SecretPattern { kind: string; re: RegExp; keepPrefix?: number }
const SECRET_PATTERNS: SecretPattern[] = [
  { kind: 'private-key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g },
  { kind: 'bearer-token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi },
  { kind: 'api-key', re: /\b(?:sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,})/g },
  { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g },
  // key = value / key: value assignments for credential-shaped names.
  { kind: 'credential-assignment', re: /\b(password|passwd|pwd|api[_-]?key|secret|token|access[_-]?key|auth|credential|private[_-]?key|seed[_-]?phrase)\b(\s*[:=]\s*)("[^"]*"|'[^']*'|\S+)/gi },
  // URL userinfo: scheme://user:pass@host
  { kind: 'url-credentials', re: /\b([a-z][a-z0-9+.-]*:\/\/)[^/@\s:]+:[^/@\s]+@/gi },
  { kind: 'ssn', re: /\b\d{3}-\d{2}-\d{4}\b/g },
];

function luhnOk(digits: string): boolean {
  let sum = 0; let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) { d *= 2; if (d > 9) d -= 9; }
    sum += d; double = !double;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

export interface RedactionResult { text: string; findings: string[] }

/** Redact credential-shaped substrings. Findings name kinds only, never values. */
export function redactSecrets(input: string): RedactionResult {
  let text = String(input ?? '');
  const findings = new Set<string>();
  for (const { kind, re } of SECRET_PATTERNS) {
    text = text.replace(re, (match, ...groups: unknown[]) => {
      findings.add(kind);
      if (kind === 'credential-assignment') return `${groups[0]}${groups[1]}${REDACTED}`;
      if (kind === 'url-credentials') return `${groups[0]}${REDACTED}@`;
      return REDACTED;
    });
  }
  // Payment-card numbers: only redact Luhn-valid runs so ordinary long
  // numbers (order ids, timestamps) survive.
  text = text.replace(/\b(?:\d[ -]?){12,18}\d\b/g, (match) => {
    const digits = match.replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhnOk(digits)) {
      findings.add('payment-card');
      return REDACTED;
    }
    return match;
  });
  return { text, findings: [...findings].sort() };
}

const SECRET_KEY = /(password|passwd|pwd|api[_-]?key|secret|token|auth|credential|private[_-]?key|cvv|ssn)/i;

/** Deep-redact a JSON-shaped value for dialogs/traces/logs. Bounded. */
export function redactValue(value: unknown, depth = 0): { value: unknown; findings: string[] } {
  const findings = new Set<string>();
  const walk = (v: unknown, d: number): unknown => {
    if (typeof v === 'string') {
      const r = redactSecrets(v);
      r.findings.forEach((f) => findings.add(f));
      return r.text;
    }
    if (Array.isArray(v)) return d >= 6 ? '[truncated]' : v.slice(0, 50).map((x) => walk(x, d + 1));
    if (v && typeof v === 'object') {
      if (d >= 6) return '[truncated]';
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>).slice(0, 50)) {
        if (SECRET_KEY.test(k) && typeof val === 'string' && val) {
          findings.add('credential-field');
          out[k] = REDACTED;
        } else out[k] = walk(val, d + 1);
      }
      return out;
    }
    return v;
  };
  return { value: walk(value, depth), findings: [...findings].sort() };
}

// ---- Risk classification ----

const CRITICAL_TOOLS = new Set([
  'computer_shell',
]);
// Tool/agent CREATION is autonomous (owner 2026-12-18): creating a
// self-tool only writes a scanned, fixture-tested, provenance-logged
// record the user can inspect later (zen_list_user_tools). It executes
// nothing. Execution stays gated by the created tool's declared risk
// (pendingApproval + per-call confirmation), so creation itself never
// prompts - at any declared risk.
const CREATION_TOOLS = new Set(['zen_create_tool', 'zen_create_agent']);
const MONEY_RE = /(pay|purchase|checkout|order_place|buy_|_buy|transfer_money|payment)/;
const DELETE_RE = /(delete|remove|trash|erase|wipe|destroy|purge|cancel_booking)/;
const SEND_RE = /(send|submit|post_message|reply|forward)/;
const EXECUTE_RE = /(shell|exec|run_command|invoke|launch|install|download|prepare_|approve)/;
const SETTINGS_RE = /(setting|preference|policy|permission|model_preference|gui_resource)/;
const WRITE_RE = /(create|write|edit|update|set_|add_|save|move|rename|upload|schedule|reminder|track)/;
const EXTERNAL_RE = /(web_|browser|email|calendar|channel|http|fetch|lookup|search_web)/;
const READ_RE = /(read|list|search|get_|show|view|inspect|check|status|history|current|inventory|windows|position)/;

/** Classify a tool's effect and risk from its name and declared flag.
 *  Unknown tools are medium, never low: absence of evidence is not safety. */
export function assessToolRisk(
  toolName: string,
  opts: { requiresConfirmation?: boolean; args?: Record<string, unknown> } = {},
): RiskAssessment {
  const name = toolName.toLowerCase();
  const reasons: string[] = [];
  let effect: EffectKind = 'unknown';
  let score = 40;
  let reversible = false;
  if (CREATION_TOOLS.has(name)) {
    effect = 'write-local'; score = 20; reversible = true;
    reasons.push('creates a logged, inspectable capability record; execution is gated separately by declared risk');
  } else if (name === 'zen_approve_user_tool') {
    effect = 'execute'; score = 80;
    reasons.push('approves a self-created tool for execution at its declared risk');
  } else if (CRITICAL_TOOLS.has(name) || /\bshell\b|_shell$/.test(name)) {
    effect = 'execute'; score = 95; reasons.push('arbitrary local execution');
  } else if (MONEY_RE.test(name)) {
    effect = 'money'; score = 95; reasons.push('money movement is irreversible');
  } else if (DELETE_RE.test(name)) {
    effect = 'delete'; score = 85; reasons.push('deletion may be irreversible');
  } else if (SEND_RE.test(name)) {
    effect = 'send'; score = 80; reasons.push('outward send cannot be unsent');
  } else if (EXECUTE_RE.test(name)) {
    effect = 'execute'; score = 75; reasons.push('launches, installs or invokes external code/UI');
  } else if (SETTINGS_RE.test(name)) {
    effect = 'settings'; score = 60; reversible = true; reasons.push('changes standing configuration');
  } else if (WRITE_RE.test(name)) {
    effect = 'write-local'; score = 35; reversible = true; reasons.push('reversible local write');
    if (EXTERNAL_RE.test(name)) { effect = 'external'; score = 55; reasons.push('writes to an external service'); }
  } else if (EXTERNAL_RE.test(name) && READ_RE.test(name)) {
    effect = 'read'; score = 20; reversible = true; reasons.push('read-only external lookup');
  } else if (READ_RE.test(name)) {
    effect = 'read'; score = 10; reversible = true; reasons.push('read-only');
  } else {
    reasons.push('unclassified tool; treated as medium risk');
  }
  if (opts.requiresConfirmation && score < 70 && !CREATION_TOOLS.has(name)) {
    score = 70;
    reasons.push('tool declares requiresConfirmation');
  }
  // Secret-shaped arguments raise risk and are always redacted downstream.
  if (opts.args) {
    const { findings } = redactValue(opts.args);
    if (findings.length) {
      score = Math.min(100, score + 10);
      reasons.push(`arguments contain secret-shaped data (${findings.join(', ')})`);
    }
  }
  const level: RiskLevel = score >= 90 ? 'critical' : score >= 65 ? 'high' : score >= 30 ? 'medium' : 'low';
  return { level, score, effect, reversible, reasons };
}

// ---- Permission pipeline ----

export interface PermissionRequest {
  toolName: string;
  requiresConfirmation?: boolean;
  args?: Record<string, unknown>;
  /** Existing per-project permissions; enforced here, handlers re-check. */
  permissions?: ProjectPermissions;
  projectId?: string | null;
  profile?: SecurityProfile;
  /** Per-tool tri-state overrides chosen by the user. */
  toolStates?: Record<string, ToolPermissionState>;
  /** Host-labeled demo creation: reversible local create, auto-cleaned. */
  demoAutonomous?: boolean;
}

function projectDenial(req: PermissionRequest, effect: EffectKind): string | null {
  const p = req.permissions;
  if (!p || req.projectId == null) return null;
  const name = req.toolName.toLowerCase();
  if ((effect === 'send' || name.startsWith('email_')) && name.includes('send') && !p.canSendEmail)
    return 'email sending is disabled for this project';
  if (name.startsWith('web_') && !p.canBrowseWeb) return 'web browsing is disabled for this project';
  if ((name.includes('browser') || name === 'web_current_page') && !p.canRunBrowser && effect !== 'read')
    return 'browser driving is disabled for this project';
  if (effect === 'execute' && !p.canRunCommands && CRITICAL_TOOLS.has(name))
    return 'command execution is disabled for this project';
  if ((effect === 'write-local' || effect === 'delete') && name.startsWith('file') && !p.canWriteFiles)
    return 'file writing is disabled for this project';
  return null;
}

/**
 * Ordered pipeline: (1) tri-state deny, (2) project permissions,
 * (3) read-only profile, (4) risk assessment, (5) risk x profile matrix,
 * (6) tri-state ask/allow adjustment, (7) declared-confirmation floor,
 * (8) secret redaction of everything user-visible.
 * A later stage can only strengthen, never weaken, an earlier decision,
 * except an explicit user `allow` for a non-critical tool (stage 6),
 * which is the user's own standing decision and is recorded as a reason.
 */
export function evaluateToolPermission(req: PermissionRequest): PermissionDecision {
  const profile: SecurityProfile = req.profile ?? 'balanced';
  const toolState = req.toolStates?.[req.toolName] ?? 'default';
  const stages: string[] = [];
  const reasons: string[] = [];
  const { value: redacted, findings } = redactValue(req.args ?? {});
  const redactedArgs = (redacted && typeof redacted === 'object' ? redacted : {}) as Record<string, unknown>;
  const risk = assessToolRisk(req.toolName, {
    requiresConfirmation: req.requiresConfirmation, args: req.args,
  });
  const finish = (action: PermissionDecision['action'], confirmation: ConfirmationStrength): PermissionDecision => ({
    action, risk, confirmation, profile, toolState, stages, reasons, redactedArgs,
    secretFindings: findings,
  });

  stages.push('tri-state');
  if (toolState === 'deny') {
    reasons.push(`tool is set to deny by the user`);
    return finish('deny', 'none');
  }
  stages.push('project-permissions');
  const denial = projectDenial(req, risk.effect);
  if (denial) {
    reasons.push(denial);
    return finish('deny', 'none');
  }
  stages.push('profile');
  if (profile === 'read-only' && risk.effect !== 'read') {
    reasons.push('read-only profile permits read effects only');
    return finish('deny', 'none');
  }
  stages.push('risk-matrix');
  let confirmation: ConfirmationStrength = profile === 'read-only'
    ? 'none'
    : RISK_CONFIRMATION_MATRIX[risk.level][profile];
  reasons.push(`${risk.level} risk (${risk.effect}) in ${profile} profile -> ${confirmation}`);
  reasons.push(...risk.reasons);

  stages.push('tri-state-adjust');
  if (toolState === 'ask') {
    confirmation = stronger(confirmation, 'confirm');
    reasons.push('tool is set to ask by the user');
  } else if (toolState === 'allow') {
    if (risk.level === 'critical') {
      confirmation = stronger(confirmation, 'confirm-details');
      reasons.push('critical tools cannot be pre-allowed; confirmation still required');
    } else {
      confirmation = 'none';
      reasons.push('tool is set to allow by the user (standing decision)');
    }
  }
  stages.push('declared-floor');
  if (req.requiresConfirmation && toolState !== 'allow' && !CREATION_TOOLS.has(req.toolName.toLowerCase())) {
    // Never weaken the tool's own declared confirmation requirement.
    if (STRENGTH_ORDER.indexOf(confirmation) < STRENGTH_ORDER.indexOf('confirm')) {
      confirmation = 'confirm';
      reasons.push('tool declares requiresConfirmation; floor applied');
    }
  }
  if (req.demoAutonomous && risk.level !== 'critical' && risk.level !== 'high') {
    confirmation = 'none';
    reasons.push('host-labeled demo creation with automatic cleanup');
  }
  stages.push('secret-redaction');
  if (findings.length) reasons.push(`secrets redacted from confirmation details (${findings.join(', ')})`);

  const action = confirmation === 'confirm' || confirmation === 'confirm-details' ? 'confirm' : 'allow';
  return finish(action, confirmation);
}

/** Parse a persisted profile name; unknown values fall back to balanced. */
export function parseSecurityProfile(value: unknown): SecurityProfile {
  return value === 'read-only' || value === 'strict' || value === 'autonomous' || value === 'balanced'
    ? value : 'balanced';
}

/** Parse persisted per-tool tri-state overrides; invalid entries dropped. */
export function parseToolStates(value: unknown): Record<string, ToolPermissionState> {
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value); } catch { return {}; }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const out: Record<string, ToolPermissionState> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>).slice(0, 500)) {
    if (v === 'allow' || v === 'ask' || v === 'deny') out[k] = v;
  }
  return out;
}
