// Durable blackboard: checkpoint/snapshot/interrupt-resume, typed task
// contracts with budget + permission propagation, and a progress ledger
// with stall detection (P0 #3+#4+#5, owner design 2026-12-17/18).
//
// Why this exists: the puzzle board, delegation and the agent loop kept
// their state in memory only. An app restart, a crash, a Stop, or a
// waiting-permission pause lost the board, so "ask me to continue" could
// not actually pick up the open pieces, a delegated sub-agent could be
// handed a wider budget or permission set than its parent held, and a
// loop that stopped making progress was indistinguishable from a slow
// one. This module is the deterministic host side of those three gaps:
//
//   #3  A blackboard state (contract + pieces + ledger + budget usage)
//       snapshots to disk atomically with a checksum and a one-generation
//       backup, so interrupt -> restart -> resume restores exactly the
//       open pieces. A stale writer can never overwrite a newer state.
//   #4  Every unit of delegated work carries a typed TaskContract.
//       Deriving a child contract only ever narrows: budget is clamped
//       to what the parent still holds, permissions are intersected,
//       depth is capped. Widening is reported, never silently granted.
//   #5  Every host-recorded step lands in a bounded progress ledger.
//       Stall detection reads only ledger facts (time since last real
//       progress, steps without progress, repeated identical failures),
//       never model narration or UI animation.
//
// Boundary rules (same as the rest of ZEN): the model owns planning and
// completion judgment; this module only guards state, budget, permission
// and evidence facts. It stores summaries the caller passes, never tool
// arguments, credentials, or message bodies beyond the original request
// text the caller explicitly checkpoints. No Electron import: the data
// directory is injected, so the module is unit-testable in plain Node.
//
// Integration is deliberately separable: nothing here imports the puzzle
// board or the agent loop. The integrator wires three hook points (see
// docs/DURABLE-BLACKBOARD.md): checkpoint after each receipt, interrupt
// on Stop/waiting states, and offer resume from listResumable() at
// startup. fromPuzzleSnapshot() adapts the board's structural snapshot
// without a compile-time dependency on the puzzle module.
// All code, comments, log messages and docs in this project are English only.

import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {ProjectPermissions} from './tools/types.js';

// ------------------------------------------------------------------ bounds

export const BLACKBOARD_VERSION = 1;
export const MAX_PIECES = 64;
export const MAX_LEDGER_ENTRIES = 500;
export const MAX_DEPTH = 3;
export const BLACKBOARD_DIR_NAME = 'blackboards';

const clean = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';
const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.floor(value) : fallback;
  return Math.min(max, Math.max(min, n));
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// ------------------------------------------------------- #4 typed contract

/** Hard resource ceilings for one unit of work. All values are caps the
 *  host enforces; a child contract can only hold less than its parent. */
export interface Budget {
  maxSteps: number;
  maxToolCalls: number;
  maxDelegations: number;
  /** Wall-clock allowance from contract creation, milliseconds. */
  maxWallMs: number;
}

export const DEFAULT_BUDGET: Budget = {
  maxSteps: 60, maxToolCalls: 80, maxDelegations: 8, maxWallMs: 30 * 60_000,
};

/** Permissions as a contract carries them. Folder access is explicit:
 *  'unrestricted' (main chat) or an allow-list (possibly empty = none),
 *  so intersection never has to guess what an empty list meant. */
export interface ContractPermissions {
  folders: string[] | 'unrestricted';
  canSendEmail: boolean;
  /** Email account ids, or ['*'] for all connected accounts. */
  emailAccounts: string[];
  canBrowseWeb: boolean;
  canRunBrowser: boolean;
  canWriteFiles: boolean;
  canRunCommands: boolean;
  /** Tool names this contract may use; empty means no restriction beyond
   *  the other fields. Intersection applies when both sides restrict. */
  toolPool: string[];
}

/** Convert the tool runner's ProjectPermissions into contract form.
 *  `isMainChat` resolves the empty-folder ambiguity exactly once, here. */
export function contractPermissionsFrom(
  permissions: ProjectPermissions, isMainChat: boolean, toolPool: string[] = [],
): ContractPermissions {
  return {
    folders: isMainChat && !permissions.allowedFolders.length
      ? 'unrestricted' : [...permissions.allowedFolders],
    canSendEmail: permissions.canSendEmail,
    emailAccounts: [...permissions.allowedEmailAccounts],
    canBrowseWeb: permissions.canBrowseWeb,
    canRunBrowser: permissions.canRunBrowser,
    canWriteFiles: permissions.canWriteFiles,
    canRunCommands: permissions.canRunCommands,
    toolPool: [...toolPool],
  };
}

/** Back to the tool runner's shape for dispatch. 'unrestricted' becomes
 *  the main-chat empty list; a restricted empty list stays empty. The
 *  caller must still pass the project id it resolved permissions for. */
export function projectPermissionsFrom(contract: ContractPermissions): ProjectPermissions {
  return {
    allowedFolders: contract.folders === 'unrestricted' ? [] : [...contract.folders],
    canSendEmail: contract.canSendEmail,
    allowedEmailAccounts: [...contract.emailAccounts],
    canBrowseWeb: contract.canBrowseWeb,
    canRunBrowser: contract.canRunBrowser,
    canWriteFiles: contract.canWriteFiles,
    canRunCommands: contract.canRunCommands,
  };
}

const normalizeFolder = (folder: string): string =>
  folder.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const folderWithin = (folder: string, root: string): boolean => {
  const f = normalizeFolder(folder); const r = normalizeFolder(root);
  return f === r || f.startsWith(`${r}/`);
};

/** Intersect two folder grants. A requested subfolder of an allowed root
 *  survives (narrowing); an allowed root inside a requested folder also
 *  survives (the narrower side wins). Anything else is dropped. */
export function intersectFolders(
  parent: string[] | 'unrestricted', child: string[] | 'unrestricted',
): string[] | 'unrestricted' {
  if (parent === 'unrestricted') return child === 'unrestricted' ? 'unrestricted' : [...child];
  if (child === 'unrestricted') return [...parent];
  const kept: string[] = [];
  for (const requested of child) {
    if (parent.some((root) => folderWithin(requested, root))) kept.push(requested);
  }
  for (const root of parent) {
    if (child.some((requested) => folderWithin(root, requested)) && !kept.includes(root))
      kept.push(root);
  }
  // Drop entries subsumed by a kept ancestor (a child requesting both a
  // subfolder and a wider folder gets the wider overlap, listed once).
  // The result is a true set intersection: never wider than the parent.
  return kept.filter((folder) =>
    !kept.some((other) => other !== folder && folderWithin(folder, other)
      && normalizeFolder(folder) !== normalizeFolder(other)));
}

const intersectAccounts = (parent: string[], child: string[]): string[] => {
  if (parent.includes('*')) return [...child];
  if (child.includes('*')) return [...parent];
  return child.filter((account) => parent.includes(account));
};

const intersectPool = (parent: string[], child: string[]): string[] => {
  if (!parent.length) return [...child];
  if (!child.length) return [...parent];
  return child.filter((tool) => parent.includes(tool));
};

/** Permission intersection: the child can never hold more than the parent. */
export function intersectPermissions(
  parent: ContractPermissions, child: ContractPermissions,
): ContractPermissions {
  return {
    folders: intersectFolders(parent.folders, child.folders),
    canSendEmail: parent.canSendEmail && child.canSendEmail,
    emailAccounts: intersectAccounts(parent.emailAccounts, child.emailAccounts),
    canBrowseWeb: parent.canBrowseWeb && child.canBrowseWeb,
    canRunBrowser: parent.canRunBrowser && child.canRunBrowser,
    canWriteFiles: parent.canWriteFiles && child.canWriteFiles,
    canRunCommands: parent.canRunCommands && child.canRunCommands,
    toolPool: intersectPool(parent.toolPool, child.toolPool),
  };
}

/** True when `child` grants nothing `parent` does not. Used by tests and
 *  by resume validation: a checkpoint whose contract widened is refused. */
export function permissionsWithin(parent: ContractPermissions, child: ContractPermissions): boolean {
  return JSON.stringify(intersectPermissions(parent, child)) === JSON.stringify(child);
}

/** One typed unit of work. The request id threads from the immutable user
 *  request through every delegation, exactly like typed-messages. */
export interface TaskContract {
  version: typeof BLACKBOARD_VERSION;
  contractId: string;
  requestId: string;
  parentContractId?: string;
  goal: string;
  /** Observable completion criterion, checked against receipts. */
  criterion: string;
  depth: number;
  budget: Budget;
  permissions: ContractPermissions;
  createdAt: number;
  /** Absolute deadline derived from budget.maxWallMs at creation. */
  deadlineAt: number;
}

let contractSequence = 0;
const newId = (prefix: string): string =>
  `${prefix}-${Date.now().toString(36)}-${(++contractSequence).toString(36)}`;

export function rootContract(input: {
  requestId: string; goal: string; criterion?: string;
  budget?: Partial<Budget>; permissions: ContractPermissions; now?: number;
}): TaskContract {
  const now = input.now ?? Date.now();
  const budget = normalizeBudget({...DEFAULT_BUDGET, ...input.budget});
  return {
    version: BLACKBOARD_VERSION, contractId: newId('contract'),
    requestId: clean(input.requestId, 120), goal: clean(input.goal, 400),
    criterion: clean(input.criterion, 400) || clean(input.goal, 400),
    depth: 0, budget, permissions: structuredClone(input.permissions),
    createdAt: now, deadlineAt: now + budget.maxWallMs,
  };
}

function normalizeBudget(budget: Budget): Budget {
  return {
    maxSteps: clampInt(budget.maxSteps, 0, 10_000, DEFAULT_BUDGET.maxSteps),
    maxToolCalls: clampInt(budget.maxToolCalls, 0, 10_000, DEFAULT_BUDGET.maxToolCalls),
    maxDelegations: clampInt(budget.maxDelegations, 0, 1_000, DEFAULT_BUDGET.maxDelegations),
    maxWallMs: clampInt(budget.maxWallMs, 0, 24 * 60 * 60_000, DEFAULT_BUDGET.maxWallMs),
  };
}

export interface ChildContractResult {
  contract: TaskContract;
  /** Every narrowing the host applied, in plain words for model feedback. */
  adjustments: string[];
}

/** Derive a child contract for delegation. Budget is clamped to what the
 *  parent still holds (`parentRemaining`, defaulting to the parent's full
 *  budget), permissions are intersected, the deadline never extends past
 *  the parent's, and depth is capped. Throws only when delegation itself
 *  is not allowed (depth cap or no delegation budget left), so the caller
 *  escalates instead of silently running an unbounded child. */
export function deriveChildContract(
  parent: TaskContract,
  input: {
    goal: string; criterion?: string; budget?: Partial<Budget>;
    permissions?: ContractPermissions; parentRemaining?: Budget; now?: number;
  },
): ChildContractResult {
  if (parent.depth >= MAX_DEPTH)
    throw Error(`Delegation depth cap (${MAX_DEPTH}) reached; escalate to the parent instead.`);
  const remaining = normalizeBudget(input.parentRemaining ?? parent.budget);
  if (remaining.maxDelegations <= 0)
    throw Error('No delegation budget left in the parent contract; escalate instead of delegating.');
  const now = input.now ?? Date.now();
  const adjustments: string[] = [];
  const requested = normalizeBudget({...remaining, ...input.budget});
  const budget: Budget = {...requested};
  (Object.keys(budget) as Array<keyof Budget>).forEach((key) => {
    if (budget[key] > remaining[key]) {
      adjustments.push(`${key} clamped from ${budget[key]} to parent remaining ${remaining[key]}`);
      budget[key] = remaining[key];
    }
  });
  // The child itself consumes one of the parent's delegations; its own
  // delegation allowance is what remains after that.
  budget.maxDelegations = Math.max(0, Math.min(budget.maxDelegations, remaining.maxDelegations - 1));
  const permissions = intersectPermissions(parent.permissions, input.permissions ?? parent.permissions);
  if (JSON.stringify(permissions) !== JSON.stringify(input.permissions ?? parent.permissions))
    adjustments.push('permissions intersected with the parent contract (delegation never widens authority)');
  const deadlineAt = Math.min(now + budget.maxWallMs, parent.deadlineAt);
  if (deadlineAt < now + budget.maxWallMs)
    adjustments.push('deadline clamped to the parent contract deadline');
  return {
    adjustments,
    contract: {
      version: BLACKBOARD_VERSION, contractId: newId('contract'),
      requestId: parent.requestId, parentContractId: parent.contractId,
      goal: clean(input.goal, 400), criterion: clean(input.criterion, 400) || clean(input.goal, 400),
      depth: parent.depth + 1, budget, permissions, createdAt: now, deadlineAt,
    },
  };
}

// ------------------------------------------------------------- budget use

export interface BudgetUsage {
  steps: number;
  toolCalls: number;
  delegations: number;
}

export const emptyUsage = (): BudgetUsage => ({steps: 0, toolCalls: 0, delegations: 0});

/** Live budget accounting for one contract. Consumption is host-recorded
 *  fact; `remaining()` is what a child derivation clamps against, and
 *  unused child allocation can be released back to the parent. */
export class BudgetAccount {
  readonly contract: TaskContract;
  usage: BudgetUsage;
  private now: () => number;

  constructor(contract: TaskContract, usage: BudgetUsage = emptyUsage(), now: () => number = Date.now) {
    this.contract = contract;
    this.usage = {...usage};
    this.now = now;
  }

  remaining(): Budget {
    const b = this.contract.budget;
    return {
      maxSteps: Math.max(0, b.maxSteps - this.usage.steps),
      maxToolCalls: Math.max(0, b.maxToolCalls - this.usage.toolCalls),
      maxDelegations: Math.max(0, b.maxDelegations - this.usage.delegations),
      maxWallMs: Math.max(0, this.contract.deadlineAt - this.now()),
    };
  }

  /** Consume one unit. Returns false (and consumes nothing) when the
   *  budget or deadline is exhausted, so the loop stops honestly. */
  consume(kind: 'step' | 'toolCall' | 'delegation'): boolean {
    if (this.now() > this.contract.deadlineAt) return false;
    const key = kind === 'step' ? 'steps' : kind === 'toolCall' ? 'toolCalls' : 'delegations';
    const cap = kind === 'step' ? this.contract.budget.maxSteps
      : kind === 'toolCall' ? this.contract.budget.maxToolCalls
      : this.contract.budget.maxDelegations;
    if (this.usage[key] >= cap) return false;
    this.usage[key]++;
    return true;
  }

  /** Return unused allocation (e.g. a child finished early). Never goes
   *  below zero and never refunds wall-clock time. */
  release(unused: Partial<BudgetUsage>): void {
    this.usage.steps = Math.max(0, this.usage.steps - (unused.steps ?? 0));
    this.usage.toolCalls = Math.max(0, this.usage.toolCalls - (unused.toolCalls ?? 0));
    this.usage.delegations = Math.max(0, this.usage.delegations - (unused.delegations ?? 0));
  }

  exhausted(): boolean {
    const r = this.remaining();
    return r.maxSteps <= 0 || r.maxWallMs <= 0;
  }
}

// ------------------------------------------------- #5 progress ledger

export type LedgerKind =
  | 'step' | 'tool-ok' | 'tool-fail' | 'piece-done' | 'piece-incorrect'
  | 'piece-blocked' | 'delegation' | 'checkpoint' | 'interrupt' | 'resume' | 'note';

/** Kinds that count as real progress for stall detection. A step, a
 *  failure, or model narration is activity, not progress. */
const PROGRESS_KINDS: ReadonlySet<LedgerKind> = new Set(['tool-ok', 'piece-done']);

export interface LedgerEntry {
  seq: number;
  at: number;
  kind: LedgerKind;
  pieceId?: string;
  tool?: string;
  detail: string;
}

export interface StallPolicy {
  /** No real progress for this long while running counts as stalled. */
  stallAfterMs: number;
  /** This many consecutive steps without progress counts as stalled. */
  maxStepsWithoutProgress: number;
  /** Same tool failing with the same detail this many times in a row. */
  repeatFailureLimit: number;
}

export const DEFAULT_STALL_POLICY: StallPolicy = {
  stallAfterMs: 5 * 60_000, maxStepsWithoutProgress: 12, repeatFailureLimit: 3,
};

export interface StallReport {
  stalled: boolean;
  reasons: string[];
  /** Deterministic next move for the PM loop, not a model judgment. */
  suggestion: 'continue' | 'try-alternative' | 'escalate' | 'blocked-report';
  lastProgressAt: number | null;
  stepsSinceProgress: number;
  consecutiveFailures: number;
}

/** Bounded, append-only record of host-observed progress. Sequence
 *  numbers are monotonic across compaction and checkpoint restore, so a
 *  resumed board never reuses a sequence number. */
export class ProgressLedger {
  entries: LedgerEntry[] = [];
  /** Entries dropped by compaction; kept as a count, never silently lost. */
  compactedCount = 0;
  private nextSeq: number;
  private now: () => number;

  constructor(entries: LedgerEntry[] = [], compactedCount = 0, now: () => number = Date.now) {
    this.entries = entries.slice(-MAX_LEDGER_ENTRIES);
    this.compactedCount = compactedCount;
    this.nextSeq = (this.entries.at(-1)?.seq ?? compactedCount) + 1;
    this.now = now;
  }

  append(kind: LedgerKind, detail: string, extra: {pieceId?: string; tool?: string; at?: number} = {}): LedgerEntry {
    const entry: LedgerEntry = {
      seq: this.nextSeq++, at: extra.at ?? this.now(), kind,
      ...(extra.pieceId ? {pieceId: clean(extra.pieceId, 80)} : {}),
      ...(extra.tool ? {tool: clean(extra.tool, 80)} : {}),
      detail: clean(detail, 300),
    };
    this.entries.push(entry);
    if (this.entries.length > MAX_LEDGER_ENTRIES) {
      const dropped = this.entries.length - MAX_LEDGER_ENTRIES;
      this.entries.splice(0, dropped);
      this.compactedCount += dropped;
    }
    return entry;
  }

  lastProgressAt(): number | null {
    for (let i = this.entries.length - 1; i >= 0; i--)
      if (PROGRESS_KINDS.has(this.entries[i].kind)) return this.entries[i].at;
    return null;
  }

  /** Stall verdict from ledger facts only. `startedAt` anchors the
   *  no-progress-yet case so a fresh board is not instantly "stalled". */
  detectStall(
    policy: StallPolicy = DEFAULT_STALL_POLICY,
    options: {now?: number; startedAt?: number; budgetExhausted?: boolean} = {},
  ): StallReport {
    const now = options.now ?? this.now();
    const reasons: string[] = [];
    let stepsSinceProgress = 0;
    let consecutiveFailures = 0;
    let repeatSignature = '';
    let repeatCount = 0;
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (PROGRESS_KINDS.has(entry.kind)) break;
      if (entry.kind === 'step' || entry.kind === 'tool-fail' || entry.kind === 'delegation')
        stepsSinceProgress++;
    }
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const entry = this.entries[i];
      if (entry.kind !== 'tool-fail' && entry.kind !== 'piece-incorrect') break;
      consecutiveFailures++;
      const signature = `${entry.tool ?? ''}|${entry.detail}`;
      if (signature === repeatSignature) repeatCount++;
      else if (!repeatSignature) { repeatSignature = signature; repeatCount = 1; }
    }
    const lastProgressAt = this.lastProgressAt();
    const anchor = lastProgressAt ?? options.startedAt ?? this.entries[0]?.at ?? now;
    if (now - anchor >= policy.stallAfterMs && this.entries.length)
      reasons.push(`no recorded progress for ${Math.round((now - anchor) / 1000)}s`);
    if (stepsSinceProgress >= policy.maxStepsWithoutProgress)
      reasons.push(`${stepsSinceProgress} steps without progress`);
    if (repeatCount >= policy.repeatFailureLimit)
      reasons.push(`same failure repeated ${repeatCount} times (${repeatSignature.split('|')[0] || 'tool'})`);
    const stalled = reasons.length > 0;
    return {
      stalled, reasons, lastProgressAt, stepsSinceProgress, consecutiveFailures,
      suggestion: !stalled ? 'continue'
        : options.budgetExhausted ? 'blocked-report'
        : repeatCount >= policy.repeatFailureLimit ? 'try-alternative'
        : consecutiveFailures >= policy.repeatFailureLimit ? 'escalate'
        : 'try-alternative',
    };
  }
}

// ------------------------------------------- #3 durable checkpoint state

export type BlackboardStatus =
  | 'running' | 'interrupted' | 'waiting-permission' | 'waiting-answer'
  | 'done' | 'blocked' | 'failed';

export type PieceStatus = 'missing' | 'in-progress' | 'done' | 'incorrect' | 'blocked';

/** Structural piece shape: a superset of the puzzle board snapshot, so
 *  the adapter needs no import from the puzzle module. */
export interface BlackboardPiece {
  id: string;
  title: string;
  criterion: string;
  status: PieceStatus;
  route: string;
  evidence: string[];
  attempts: number;
  note?: string;
}

export interface BlackboardState {
  version: typeof BLACKBOARD_VERSION;
  boardId: string;
  requestId: string;
  /** Original request text, checkpointed so resume serves the same ask. */
  requestText: string;
  contract: TaskContract;
  pieces: BlackboardPiece[];
  ledger: LedgerEntry[];
  ledgerCompacted: number;
  budgetUsage: BudgetUsage;
  status: BlackboardStatus;
  interrupt?: {reason: string; at: number; resumable: boolean};
  pingPongRounds: number;
  /** Monotonic checkpoint sequence; a stale writer is refused. */
  seq: number;
  createdAt: number;
  updatedAt: number;
}

const BOARD_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
export const isValidBoardId = (boardId: string): boolean => BOARD_ID.test(boardId);

export function newBlackboard(input: {
  boardId?: string; requestText: string; contract: TaskContract; now?: number;
}): BlackboardState {
  const now = input.now ?? Date.now();
  const boardId = input.boardId ?? newId('board');
  if (!isValidBoardId(boardId)) throw Error(`Invalid board id: ${boardId}`);
  return {
    version: BLACKBOARD_VERSION, boardId, requestId: input.contract.requestId,
    requestText: clean(input.requestText, 4000), contract: structuredClone(input.contract),
    pieces: [], ledger: [], ledgerCompacted: 0, budgetUsage: emptyUsage(),
    status: 'running', pingPongRounds: 0, seq: 0, createdAt: now, updatedAt: now,
  };
}

/** Adapt a puzzle-board-shaped snapshot into checkpoint pieces. Unknown
 *  or malformed pieces are dropped, never guessed into existence. */
export function piecesFromSnapshot(snapshot: unknown): BlackboardPiece[] {
  if (!isRecord(snapshot) || !Array.isArray(snapshot.pieces)) return [];
  const pieces: BlackboardPiece[] = [];
  for (const raw of snapshot.pieces.slice(0, MAX_PIECES)) {
    if (!isRecord(raw)) continue;
    const id = clean(raw.id, 80); const title = clean(raw.title, 160);
    if (!id || !title) continue;
    const status = (['missing', 'in-progress', 'done', 'incorrect', 'blocked'] as const)
      .includes(raw.status as PieceStatus) ? raw.status as PieceStatus : 'missing';
    pieces.push({
      id, title, criterion: clean(raw.criterion, 300), status,
      route: clean(raw.route, 40) || 'tool',
      evidence: Array.isArray(raw.evidence)
        ? raw.evidence.filter((e): e is string => typeof e === 'string').map((e) => clean(e, 400)).slice(-8)
        : [],
      attempts: clampInt(raw.attempts, 0, 10_000, 0),
      ...(clean(raw.note, 300) ? {note: clean(raw.note, 300)} : {}),
    });
  }
  return pieces;
}

/** Validate an untrusted parsed checkpoint. Returns null on any shape
 *  violation: a corrupt or hand-edited state is never half-trusted. */
export function parseBlackboardState(raw: unknown): BlackboardState | null {
  if (!isRecord(raw) || raw.version !== BLACKBOARD_VERSION) return null;
  if (typeof raw.boardId !== 'string' || !isValidBoardId(raw.boardId)) return null;
  if (typeof raw.requestId !== 'string' || !raw.requestId) return null;
  if (!isRecord(raw.contract) || raw.contract.version !== BLACKBOARD_VERSION) return null;
  if (raw.contract.requestId !== raw.requestId) return null;
  if (!isRecord(raw.contract.budget) || !isRecord(raw.contract.permissions)) return null;
  const statuses: BlackboardStatus[] = ['running', 'interrupted', 'waiting-permission',
    'waiting-answer', 'done', 'blocked', 'failed'];
  if (!statuses.includes(raw.status as BlackboardStatus)) return null;
  const state = structuredClone(raw) as unknown as BlackboardState;
  state.requestText = clean(raw.requestText, 4000);
  state.pieces = piecesFromSnapshot({pieces: raw.pieces});
  state.ledger = Array.isArray(raw.ledger)
    ? raw.ledger.filter(isRecord).slice(-MAX_LEDGER_ENTRIES).map((e) => ({
        seq: clampInt(e.seq, 0, Number.MAX_SAFE_INTEGER, 0),
        at: clampInt(e.at, 0, Number.MAX_SAFE_INTEGER, 0),
        kind: (typeof e.kind === 'string' ? e.kind : 'note') as LedgerKind,
        ...(clean(e.pieceId, 80) ? {pieceId: clean(e.pieceId, 80)} : {}),
        ...(clean(e.tool, 80) ? {tool: clean(e.tool, 80)} : {}),
        detail: clean(e.detail, 300),
      }))
    : [];
  state.ledgerCompacted = clampInt(raw.ledgerCompacted, 0, Number.MAX_SAFE_INTEGER, 0);
  const usage = isRecord(raw.budgetUsage) ? raw.budgetUsage : {};
  state.budgetUsage = {
    steps: clampInt(usage.steps, 0, 10_000, 0),
    toolCalls: clampInt(usage.toolCalls, 0, 10_000, 0),
    delegations: clampInt(usage.delegations, 0, 1_000, 0),
  };
  state.pingPongRounds = clampInt(raw.pingPongRounds, 0, 1_000, 0);
  state.seq = clampInt(raw.seq, 0, Number.MAX_SAFE_INTEGER, 0);
  state.createdAt = clampInt(raw.createdAt, 0, Number.MAX_SAFE_INTEGER, 0);
  state.updatedAt = clampInt(raw.updatedAt, 0, Number.MAX_SAFE_INTEGER, 0);
  if (!isRecord(raw.interrupt)) delete state.interrupt;
  return state;
}

interface CheckpointEnvelope {
  version: typeof BLACKBOARD_VERSION;
  savedAt: number;
  checksum: string;
  payload: BlackboardState;
}

const checksumOf = (payload: BlackboardState): string =>
  createHash('sha256').update(JSON.stringify(payload)).digest('hex');

/** Atomic, checksummed checkpoint files under `<dataDir>/blackboards/`.
 *  Save writes a temp file, fsyncs, rotates the current file to `.bak`,
 *  then renames. Load verifies the checksum and falls back to `.bak`, so
 *  a crash or power loss mid-save loses at most the newest checkpoint,
 *  never the board. */
export class CheckpointStore {
  private readonly dir: string;

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, BLACKBOARD_DIR_NAME);
  }

  private fileFor(boardId: string): string {
    if (!isValidBoardId(boardId)) throw Error(`Invalid board id: ${boardId}`);
    return path.join(this.dir, `${boardId}.json`);
  }

  /** Persist a snapshot. Refuses a stale write: if the stored sequence
   *  is newer than the state's, another writer already moved on and
   *  overwriting would silently rewind progress. Returns the saved seq. */
  save(state: BlackboardState): number {
    const parsed = parseBlackboardState(state);
    if (!parsed) throw Error(`Refusing to checkpoint malformed board ${state.boardId}.`);
    const existing = this.load(state.boardId);
    if (existing && existing.seq > parsed.seq)
      throw Error(`Stale checkpoint for board ${state.boardId}: stored seq ${existing.seq} > ${parsed.seq}.`);
    fs.mkdirSync(this.dir, {recursive: true});
    const file = this.fileFor(state.boardId);
    const envelope: CheckpointEnvelope = {
      version: BLACKBOARD_VERSION, savedAt: Date.now(),
      checksum: checksumOf(parsed), payload: parsed,
    };
    const tmp = `${file}.${process.pid}.tmp`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try {
      fs.writeFileSync(fd, JSON.stringify(envelope));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    if (fs.existsSync(file)) fs.renameSync(file, `${file}.bak`);
    fs.renameSync(tmp, file);
    return parsed.seq;
  }

  /** Load and verify. Corrupt main file falls back to the backup;
   *  both corrupt (or absent) returns null, never a partial state. */
  load(boardId: string): BlackboardState | null {
    const file = this.fileFor(boardId);
    return this.readEnvelope(file) ?? this.readEnvelope(`${file}.bak`);
  }

  private readEnvelope(file: string): BlackboardState | null {
    let raw: string;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { return null; }
    try {
      const envelope = JSON.parse(raw) as CheckpointEnvelope;
      if (!isRecord(envelope) || envelope.version !== BLACKBOARD_VERSION) return null;
      const state = parseBlackboardState(envelope.payload);
      if (!state || envelope.checksum !== checksumOf(state)) return null;
      return state;
    } catch {
      return null;
    }
  }

  /** Boards that can be resumed after a restart or interrupt, newest
   *  first. Terminal boards (done/failed) are not resumable. */
  listResumable(): BlackboardState[] {
    let names: string[];
    try { names = fs.readdirSync(this.dir); } catch { return []; }
    const boards: BlackboardState[] = [];
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const state = this.load(name.slice(0, -'.json'.length));
      if (state && state.status !== 'done' && state.status !== 'failed') boards.push(state);
    }
    return boards.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  remove(boardId: string): void {
    const file = this.fileFor(boardId);
    for (const target of [file, `${file}.bak`]) {
      try { fs.unlinkSync(target); } catch { /* already gone */ }
    }
  }

  /** Drop terminal boards and anything older than `maxAgeMs`, keeping at
   *  most `keep` resumable boards. Returns how many boards were removed. */
  prune(options: {keep?: number; maxAgeMs?: number; now?: number} = {}): number {
    const keep = options.keep ?? 20;
    const maxAgeMs = options.maxAgeMs ?? 7 * 24 * 60 * 60_000;
    const now = options.now ?? Date.now();
    let names: string[];
    try { names = fs.readdirSync(this.dir); } catch { return 0; }
    const resumable: BlackboardState[] = [];
    let removed = 0;
    for (const name of names) {
      if (!name.endsWith('.json')) continue;
      const boardId = name.slice(0, -'.json'.length);
      const state = this.load(boardId);
      if (!state || state.status === 'done' || state.status === 'failed'
          || now - state.updatedAt > maxAgeMs) {
        this.remove(boardId); removed++;
      } else resumable.push(state);
    }
    resumable.sort((a, b) => b.updatedAt - a.updatedAt);
    for (const extra of resumable.slice(keep)) { this.remove(extra.boardId); removed++; }
    return removed;
  }
}

// ---------------------------------------------- interrupt / resume facade

export interface ResumePlan {
  boardId: string;
  requestId: string;
  requestText: string;
  contract: TaskContract;
  /** Pieces still to get, in board order. Done pieces are never redone. */
  openPieces: BlackboardPiece[];
  donePieces: BlackboardPiece[];
  budgetRemaining: Budget;
  stall: StallReport;
  /** Bounded system-context block for the resumed turn. */
  context: string;
}

/** The live facade the agent loop hooks into. It owns the ledger and the
 *  budget account, checkpoints through the store, and is the only writer
 *  of its board state, which keeps sequence numbers coherent. */
export class DurableBlackboard {
  state: BlackboardState;
  readonly ledger: ProgressLedger;
  readonly budget: BudgetAccount;
  private readonly store?: CheckpointStore;
  private now: () => number;

  constructor(state: BlackboardState, options: {store?: CheckpointStore; now?: () => number} = {}) {
    this.state = state;
    this.store = options.store;
    this.now = options.now ?? Date.now;
    this.ledger = new ProgressLedger(state.ledger, state.ledgerCompacted, this.now);
    this.budget = new BudgetAccount(state.contract, state.budgetUsage, this.now);
  }

  static create(input: {
    requestText: string; contract: TaskContract; boardId?: string;
    store?: CheckpointStore; now?: () => number;
  }): DurableBlackboard {
    const board = new DurableBlackboard(
      newBlackboard({boardId: input.boardId, requestText: input.requestText,
        contract: input.contract, now: input.now?.()}),
      {store: input.store, now: input.now});
    board.ledger.append('note', 'blackboard created');
    return board;
  }

  /** Restore from a checkpoint after restart/interrupt. Null when no
   *  valid checkpoint exists for the board. */
  static restore(
    store: CheckpointStore, boardId: string, options: {now?: () => number} = {},
  ): DurableBlackboard | null {
    const state = store.load(boardId);
    return state ? new DurableBlackboard(state, {store, now: options.now}) : null;
  }

  setPieces(pieces: BlackboardPiece[]): void {
    this.state.pieces = piecesFromSnapshot({pieces});
  }

  /** Host-recorded tool outcome for a piece. Mirrors the puzzle board's
   *  rule: success with a receipt closes the piece, failure marks it
   *  incorrect, and both land in the ledger and the budget. */
  recordReceipt(pieceId: string, tool: string, ok: boolean, summary: string): boolean {
    const piece = this.state.pieces.find((p) => p.id === pieceId);
    if (!piece) return false;
    this.budget.consume('toolCall');
    piece.attempts++;
    if (ok) {
      piece.status = 'done';
      piece.evidence = [...piece.evidence, `${tool}: ${clean(summary, 300)}`].slice(-8);
      piece.note = undefined;
      this.ledger.append('tool-ok', summary, {pieceId, tool});
      this.ledger.append('piece-done', piece.title, {pieceId, tool});
    } else {
      piece.status = 'incorrect';
      piece.note = `${tool} failed: ${clean(summary, 240)}`;
      this.ledger.append('tool-fail', summary, {pieceId, tool});
    }
    return true;
  }

  recordStep(detail: string): boolean {
    const within = this.budget.consume('step');
    this.ledger.append('step', detail);
    return within;
  }

  aligned(): boolean {
    return this.state.pieces.length > 0 && this.state.pieces.every((p) => p.status === 'done');
  }

  stall(policy: StallPolicy = DEFAULT_STALL_POLICY): StallReport {
    return this.ledger.detectStall(policy, {
      startedAt: this.state.createdAt, budgetExhausted: this.budget.exhausted(),
    });
  }

  /** Snapshot the live ledger/budget into state and persist it. Call
   *  after every receipt and before any waiting state, so a crash loses
   *  at most the in-flight tool call. No-op without a store. */
  checkpoint(status?: BlackboardStatus): number {
    if (status) this.state.status = status;
    this.state.ledger = [...this.ledger.entries];
    this.state.ledgerCompacted = this.ledger.compactedCount;
    this.state.budgetUsage = {...this.budget.usage};
    this.state.seq++;
    this.state.updatedAt = this.now();
    if (this.aligned() && this.state.status === 'running') this.state.status = 'done';
    return this.store ? this.store.save(structuredClone(this.state)) : this.state.seq;
  }

  /** Interrupt (Stop, shutdown, waiting for permission/answer): the
   *  reason and resumability are checkpointed with the board, so the
   *  next launch can offer an exact continuation instead of a restart. */
  interrupt(reason: string, options: {resumable?: boolean; status?: BlackboardStatus} = {}): void {
    this.state.interrupt = {
      reason: clean(reason, 300), at: this.now(), resumable: options.resumable ?? true,
    };
    this.ledger.append('interrupt', reason);
    this.checkpoint(options.status ?? 'interrupted');
  }

  /** Resume plan, or null when this board must not resume (terminal,
   *  non-resumable interrupt, deadline passed, or budget exhausted).
   *  The caller surfaces the honest reason instead of guessing. */
  resumePlan(policy: StallPolicy = DEFAULT_STALL_POLICY): ResumePlan | null {
    const {state} = this;
    if (state.status === 'done' || state.status === 'failed') return null;
    if (state.interrupt && !state.interrupt.resumable) return null;
    if (this.now() > state.contract.deadlineAt) return null;
    if (this.budget.exhausted()) return null;
    const openPieces = state.pieces.filter((p) => p.status !== 'done');
    const donePieces = state.pieces.filter((p) => p.status === 'done');
    const stall = this.stall(policy);
    const lines = [
      `Resumed blackboard ${state.boardId} for request ${state.requestId}.`,
      `Original request: ${JSON.stringify(state.requestText.slice(0, 600))}`,
      `Pieces: ${donePieces.length}/${state.pieces.length} done. ` +
        'Done pieces keep their receipts; do not redo them.',
      ...openPieces.map((p) =>
        `- OPEN [${p.status}] ${p.title} (criterion: ${p.criterion || 'see original request'}; ` +
        `route: ${p.route}; attempts: ${p.attempts}${p.note ? `; note: ${p.note}` : ''})`),
      ...(stall.stalled
        ? [`Stall detected before interrupt: ${stall.reasons.join('; ')}. ` +
           'Use an alternative tool, agent, or arguments; do not repeat the same failed action.']
        : []),
    ];
    return {
      boardId: state.boardId, requestId: state.requestId, requestText: state.requestText,
      contract: structuredClone(state.contract), openPieces, donePieces,
      budgetRemaining: this.budget.remaining(), stall, context: lines.join('\n'),
    };
  }

  /** Mark resumed and checkpoint, so a second crash resumes from here,
   *  not from the pre-interrupt state. */
  markResumed(): void {
    delete this.state.interrupt;
    this.ledger.append('resume', 'blackboard resumed');
    this.checkpoint('running');
  }
}
