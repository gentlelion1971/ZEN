// PM orchestrator puzzle loop (owner design 2026-12-17 evening).
//
// The project-manager agent is the orchestrator. It decomposes the request
// into puzzle pieces (a checklist with observable completion criteria),
// then gets each piece by using a tool, creating a tool, creating an
// agent, or delegating to a dedicated agent. Feedback from tools/agents
// does NOT go straight to the user: the PM checks what is missing or
// incorrectly done against the original request, ping-pongs with the
// tools/agents for more rounds, and only when every piece is correctly
// aligned into the whole the user asked for does it assemble and deliver.
// If pieces cannot be aligned within budget, the delivery is an honest
// blocked report naming the missing/incorrect pieces and what was tried -
// never a silent partial presented as done.
//
// The model owns decomposition, routing and the alignment judgment; this
// module is the deterministic board the host keeps: piece state derived
// from host-recorded receipts, never from model narration. A piece that
// claims an action is done only with a successful tool receipt; an
// information piece can close with cited evidence text. Verification is
// tiered (see hierarchical-agents.ts): deterministic receipt checks
// always, LLM verifier only high-stakes/uncertain/sampled.

import {deterministicVerify, verificationTier, type Receipt, type VerificationOutcome} from './hierarchical-agents.js';

export const puzzlePlanName = 'zen_puzzle_plan';
export const MAX_PIECES = 16;
export const MAX_PING_PONG_ROUNDS = 3;

export type PieceRoute = 'tool' | 'create-tool' | 'create-agent' | 'delegate' | 'answer';
export type PieceStatus = 'missing' | 'in-progress' | 'done' | 'incorrect' | 'blocked';

export interface PuzzlePieceInput {
  id?: string;
  title: string;
  /** Observable criterion: how the PM knows this piece fits. */
  criterion: string;
  route?: PieceRoute;
  /** Tool names whose successful receipt can close this piece. */
  expectedTools?: string[];
  stakes?: 'routine' | 'high';
}

export interface PuzzlePiece extends Required<Omit<PuzzlePieceInput, 'id'>> {
  id: string;
  status: PieceStatus;
  receipts: Receipt[];
  evidence: string[];
  attempts: number;
  note?: string;
  /** Visible result artifact (chart block, file name, data summary). */
  artifact?: string;
  verification?: VerificationOutcome;
}

const ROUTES: PieceRoute[] = ['tool', 'create-tool', 'create-agent', 'delegate', 'answer'];
const clean = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** Validate a model-declared plan. Returns null when unusable so the loop
 *  can hand back corrective feedback instead of executing a bad board. */
export function parsePuzzlePlan(args: Record<string, unknown>): PuzzlePieceInput[] | null {
  const raw = args.pieces;
  if (!Array.isArray(raw) || !raw.length || raw.length > MAX_PIECES) return null;
  const pieces: PuzzlePieceInput[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null;
    const p = item as Record<string, unknown>;
    const title = clean(p.title, 120);
    const criterion = clean(p.criterion, 240);
    if (!title || !criterion) return null;
    const route = ROUTES.includes(p.route as PieceRoute) ? (p.route as PieceRoute) : 'tool';
    const expectedTools = Array.isArray(p.expectedTools)
      ? p.expectedTools.filter((t): t is string => typeof t === 'string' && /^[a-z0-9_]+$/i.test(t)).slice(0, 6)
      : [];
    pieces.push({
      id: clean(p.id, 40) || undefined, title, criterion, route, expectedTools,
      stakes: p.stakes === 'high' ? 'high' : 'routine',
    });
  }
  return pieces;
}

/** Model-reported piece updates: answer pieces close with evidence,
 *  any piece can be marked blocked with a note. Action pieces still
 *  require host receipts - a model claim never closes them. */
export function parsePuzzleUpdates(args: Record<string, unknown>):
  Array<{pieceId: string; status: 'done' | 'blocked'; evidence: string}> {
  if (!Array.isArray(args.updates)) return [];
  const updates: Array<{pieceId: string; status: 'done' | 'blocked'; evidence: string}> = [];
  for (const item of args.updates.slice(0, MAX_PIECES)) {
    if (!item || typeof item !== 'object') continue;
    const u = item as Record<string, unknown>;
    const pieceId = clean(u.pieceId, 40);
    const evidence = clean(u.evidence, 400);
    if (!pieceId || !evidence) continue;
    if (u.status === 'done' || u.status === 'blocked')
      updates.push({pieceId, status: u.status, evidence});
  }
  return updates;
}

export class PuzzleBoard {
  readonly request: string;
  /** Immutable original request id threaded through every piece. */
  readonly requestId: string;
  pieces: PuzzlePiece[] = [];
  /** Completed check-and-retry rounds after a draft finish. */
  pingPongRounds = 0;
  private sequence = 0;

  constructor(request: string, requestId = '') { this.request = request; this.requestId = requestId; }

  /** (Re)decompose. Replanning keeps receipts of pieces whose title is
   *  unchanged, so a PM replan never erases evidence already gathered. */
  decompose(inputs: PuzzlePieceInput[]): PuzzlePiece[] {
    const prior = new Map(this.pieces.map((p) => [p.title.toLowerCase(), p]));
    this.pieces = inputs.map((input) => {
      const old = prior.get(input.title.toLowerCase());
      if (old) return {...old, criterion: input.criterion, route: input.route ?? old.route,
        expectedTools: input.expectedTools?.length ? input.expectedTools : old.expectedTools,
        stakes: input.stakes ?? old.stakes};
      return {
        id: input.id || `piece-${++this.sequence}`, title: input.title,
        criterion: input.criterion, route: input.route ?? 'tool',
        expectedTools: input.expectedTools ?? [], stakes: input.stakes ?? 'routine',
        status: 'missing' as PieceStatus, receipts: [], evidence: [], attempts: 0,
      };
    });
    return this.pieces;
  }

  /** Host-recorded tool outcome. Attaches to the piece expecting this
   *  tool, else the earliest unfinished piece. A successful receipt
   *  closes an action piece; a failure marks it incorrect (retry with
   *  an alternative), never done. */
  recordReceipt(tool: string, ok: boolean, summary: string, artifact?: string): PuzzlePiece | undefined {
    if (!this.pieces.length) return undefined;
    const piece = this.pieces.find((p) => p.status !== 'done' && p.expectedTools.includes(tool))
      ?? this.pieces.find((p) => p.status === 'missing' || p.status === 'incorrect' || p.status === 'in-progress');
    if (!piece) return undefined;
    piece.attempts++;
    piece.receipts.push({tool, ok, evidence: ok ? summary : undefined, error: ok ? undefined : summary});
    if (ok) {
      piece.evidence.push(`${tool}: ${summary}`);
      if (artifact) piece.artifact = artifact.slice(0, 4000);
      piece.status = 'done';
      piece.note = undefined;
      const det = deterministicVerify({text: summary, receipts: piece.receipts,
        claimedEffects: piece.expectedTools.length ? [tool] : []});
      const tier = verificationTier({stakes: piece.stakes, confidence: 0.9,
        receipts: piece.receipts, claimedEffects: [tool],
        resourcePressure: 'normal', sampleRoll: 1});
      piece.verification = det.status === 'fail'
        ? {tier: 'deterministic', status: 'fail', detail: det.detail}
        : {tier, status: tier === 'llm' ? 'uncertain' : 'pass',
           detail: tier === 'llm' ? 'High-stakes piece: independent LLM verification recommended before delivery.'
             : 'Successful receipt covers this piece.'};
      if (piece.verification.status === 'fail') piece.status = 'incorrect';
    } else {
      piece.status = 'incorrect';
      piece.note = `${tool} failed: ${summary}`;
    }
    return piece;
  }

  /** Close an information/answer piece with cited evidence text. Action
   *  pieces (tool/create-tool/create-agent/delegate routes) cannot close this way. */
  recordEvidence(pieceId: string, evidence: string): boolean {
    const piece = this.pieces.find((p) => p.id === pieceId);
    if (!piece || piece.route !== 'answer' || !evidence.trim()) return false;
    piece.evidence.push(evidence.trim().slice(0, 400));
    piece.status = 'done';
    piece.verification = {tier: 'deterministic', status: 'pass', detail: 'Evidence text recorded for answer piece.'};
    return true;
  }

  markBlocked(pieceId: string, note: string): boolean {
    const piece = this.pieces.find((p) => p.id === pieceId);
    if (!piece) return false;
    piece.status = 'blocked';
    piece.note = note.slice(0, 300);
    return true;
  }

  missing(): PuzzlePiece[] { return this.pieces.filter((p) => p.status === 'missing' || p.status === 'in-progress'); }
  incorrect(): PuzzlePiece[] { return this.pieces.filter((p) => p.status === 'incorrect'); }
  blocked(): PuzzlePiece[] { return this.pieces.filter((p) => p.status === 'blocked'); }
  done(): PuzzlePiece[] { return this.pieces.filter((p) => p.status === 'done'); }
  /** Every piece fits the whole: nothing missing, incorrect or blocked. */
  aligned(): boolean { return this.pieces.length > 0 && this.pieces.every((p) => p.status === 'done'); }
  canPingPong(): boolean { return this.pingPongRounds < MAX_PING_PONG_ROUNDS; }

  /** One coalesced progress line for the right panel. */
  progressLine(): string {
    if (!this.pieces.length) return 'Puzzle: no pieces yet.';
    const parts = this.pieces.map((p) =>
      `${p.status === 'done' ? '✓' : p.status === 'incorrect' ? '✗' : p.status === 'blocked' ? '⛔' : '○'} ${p.title}`);
    return `Puzzle ${this.done().length}/${this.pieces.length} aligned: ${parts.join(' · ')}`;
  }

  /** Multiline board for the right panel: numbering comes from the
   *  board, never from model narration (owner demo 2026-12-18). */
  progressBoard(): string {
    if (!this.pieces.length) return this.progressLine();
    const icon = (p: PuzzlePiece) => p.status === 'done' ? '✓' : p.status === 'incorrect' ? '✗ retrying' : p.status === 'blocked' ? '⛔ blocked' : '○ pending';
    return [`Puzzle ${this.done().length}/${this.pieces.length} aligned (ping-pong rounds ${this.pingPongRounds})`,
      ...this.pieces.map((p, i) => `${i + 1}. ${icon(p)} ${p.title}${p.attempts ? ` (${p.attempts} attempt${p.attempts === 1 ? '' : 's'})` : ''}`)].join('\n');
  }

  /** Host-assembled delivery: every piece numbered from the board with
   *  its evidence and visible artifact. Narration alone never counts. */
  delivery(): string {
    if (!this.pieces.length) return '';
    const lines = [`\n\nPuzzle results (${this.done().length}/${this.pieces.length} aligned):`];
    this.pieces.forEach((p, i) => {
      const state = p.status === 'done' ? '✓' : p.status === 'blocked' ? '⛔ blocked' : p.status === 'incorrect' ? '✗ failed' : '○ not completed';
      lines.push(`${i + 1}. ${state} ${p.title} — ${p.evidence.at(-1) ?? p.note ?? 'no evidence recorded'}`);
      if (p.artifact && !p.artifact.startsWith('```')) lines.push(`   Result: ${p.artifact}`);
      else if (p.artifact) lines.push(p.artifact);
    });
    return lines.join('\n');
  }

  /** Feedback for the next ping-pong round: exactly what does not fit. */
  alignmentFeedback(): string {
    const lines: string[] = [];
    for (const p of this.missing()) lines.push(`- MISSING piece "${p.title}" (criterion: ${p.criterion}; route: ${p.route}). Get it now: use a tool, create the tool, create an agent, or delegate.`);
    for (const p of this.incorrect()) lines.push(`- INCORRECT piece "${p.title}" (${p.note ?? 'evidence does not meet the criterion'}; criterion: ${p.criterion}). Fix it with an alternative approach, do not repeat the same failed action.`);
    for (const p of this.blocked()) lines.push(`- BLOCKED piece "${p.title}" (${p.note ?? 'blocked'}). Try one more alternative route before reporting it blocked.`);
    return lines.join('\n');
  }

  /** Honest delivery suffix when the budget ends before alignment. */
  blockedReport(): string {
    const open = [...this.missing(), ...this.incorrect(), ...this.blocked()];
    if (!open.length) return '';
    return `\n\nPuzzle check: ${this.done().length}/${this.pieces.length} pieces aligned. ` +
      `Not completed: ${open.map((p) => `${p.title} (${p.status}${p.note ? `: ${p.note}` : ''})`).join('; ')}. ` +
      'Ask me to continue and I will pick up exactly those pieces.';
  }

  /** Compact board state for context compaction: one bounded line per
   *  piece, so alignment state survives history/tool-result trimming. */
  compactSummary(): string {
    if (!this.pieces.length) return '';
    const lines = this.pieces.map((p) => {
      const ev = p.evidence.at(-1)?.replace(/\s+/g, ' ').slice(0, 120);
      return `- [${p.status}] ${p.title}${ev ? ` — ${ev}` : p.note ? ` — ${p.note.slice(0, 120)}` : ''}`;
    });
    return `Puzzle board (${this.done().length}/${this.pieces.length} aligned, ` +
      `ping-pong rounds ${this.pingPongRounds}):\n${lines.join('\n')}`;
  }

  snapshot() {
    return {
      pieces: this.pieces.map((p) => ({id: p.id, title: p.title, status: p.status,
        route: p.route, evidence: p.evidence, ...(p.note ? {note: p.note} : {})})),
      aligned: this.aligned(), pingPongRounds: this.pingPongRounds,
    };
  }
}

/** PM guidance injected for multi-part work. The model decomposes; the
 *  host only keeps the board and refuses silent partial delivery. */
export function puzzleGuidance(demoMode: boolean): string {
  return 'Orchestrator puzzle loop: you are the project-manager agent. For any multi-part request, ' +
    `first call ${puzzlePlanName} to decompose it into pieces, each with an observable criterion and a route ` +
    '(tool, create-tool, create-agent, delegate, answer). Then get each piece: use tools, create the tool yourself, ' +
    'create an agent, or delegate to a dedicated agent. Tool/agent feedback is not the answer: check every piece ' +
    'against the original request, fix missing or incorrect pieces with another round (alternative tool/agent/arguments), ' +
    'and only assemble and deliver when all pieces align. Never narrate a piece as done without its tool receipt or evidence. ' +
    'Pieces and deliverables come only from the user request: never invent extra deliverables (documents, PDFs, files, emails) the user did not ask for; work in the chat unless a piece criterion requires an artifact. ' +
    (demoMode
      ? 'Demo: each skill is one puzzle piece, demonstrated one by one with a real tool receipt per piece; a failed piece gets an alternative or an honest skip note, then the next piece. '
      : '') +
    'If a piece truly cannot be completed, say so plainly with what was tried instead of presenting a partial result as done.';
}
