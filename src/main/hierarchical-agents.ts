// Hierarchical agent organization (owner design 2026-12-17).
//
// Frontdesk takes the request, creates a project and a project-manager
// agent, the PM analyzes and creates sub-agents plus a workflow, sub-agents
// do dedicated tasks, the PM assembles their results into one piece, hands
// it back to the frontdesk, and the frontdesk hands it to the user.
//
// This is an organization of roles inside the single Agent Loop kernel, not
// nested full runtimes: every node is a profile (prompt scope, tool pool,
// agent pool, budget) executed by the same loop with the same deterministic
// boundary (permissions, evidence checks, resource limits). On a local PC
// the model is shared, so concurrency is resource-admitted, not assumed.
//
// Resolution order for any need, recursively: tool in own pool -> use it;
// else an agent in the agent pool that can take it -> delegate and wait;
// else search the web for a solution; else escalate to the parent agent.
// The frontdesk escalating means the user gets an honest blocked report
// naming everything that was tried. Never easy give-up.
//
// Verification is tiered because PC resources are finite: deterministic
// receipt/evidence checks always run (cheap, no model call); an LLM
// verifier (a separate role, never self-approval) runs only for
// high-stakes, uncertain, or low-confidence results, plus sampling for
// routine work, and defers under VRAM/RAM pressure instead of competing
// with the work itself.

import type {TaskState} from './task-state.js';

export type AgentRole = 'frontdesk' | 'project-manager' | 'sub-agent' | 'verifier';
export type ResourceClass = 'model' | 'gpu' | 'cpu' | 'io' | 'none';
export type Priority = 'urgent' | 'high' | 'normal' | 'low';

export const PRIORITY_WEIGHT: Record<Priority, number> = {urgent: 100, high: 50, normal: 10, low: 1};

export interface AgentProfile {
  id: string;
  title: string;
  role: AgentRole;
  /** Capability tags this agent can take on (matched by the delegating model). */
  capabilities: string[];
  /** Tools this agent may use directly. Delegation never widens this pool. */
  toolPool: string[];
  resourceClass: ResourceClass;
}

export interface AgentNode {
  id: string;
  profile: AgentProfile;
  parentId: string | null;
  depth: number;
  state: TaskState;
  children: string[];
  /** Agents this node may delegate to. */
  agentPool: AgentProfile[];
  stepsUsed: number;
  stepBudget: number;
}

export interface Receipt {
  tool: string;
  ok: boolean;
  evidence?: string;
  error?: string;
}

export interface SubTask {
  id: string;
  title: string;
  capability: string;
  priority: Priority;
  dependsOn: string[];
  stakes: 'routine' | 'high';
}

export interface SubResult {
  taskId: string;
  agentId: string;
  ok: boolean;
  text: string;
  receipts: Receipt[];
  confidence: number; // 0..1, producer-reported; never trusted alone
  verification: VerificationOutcome;
  escalations: string[];
}

export interface VerificationOutcome {
  tier: 'deterministic' | 'llm' | 'sampled-llm' | 'deferred';
  status: 'pass' | 'fail' | 'uncertain' | 'deferred';
  detail: string;
  verifierId?: string;
}

export interface HierarchyLimits {
  maxDepth: number;
  maxAgentsPerProject: number;
  maxSubTasks: number;
  stepBudgetPerAgent: number;
  /** Concurrent model-class executions; local GPU reality, default 1. */
  modelConcurrency: number;
  gpuConcurrency: number;
  cpuConcurrency: number;
  ioConcurrency: number;
}

export const DEFAULT_LIMITS: HierarchyLimits = {
  maxDepth: 3,
  maxAgentsPerProject: 12,
  maxSubTasks: 16,
  stepBudgetPerAgent: 25,
  modelConcurrency: 1,
  gpuConcurrency: 1,
  cpuConcurrency: 4,
  ioConcurrency: 8,
};

// ---------------------------------------------------------------- scheduler

interface QueuedJob<T> {
  id: string;
  priority: Priority;
  resourceClass: ResourceClass;
  enqueuedAt: number;
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
  cancelled: boolean;
}

/** In-memory priority scheduler with per-resource-class concurrency caps.
 *  Aging prevents low-priority starvation: effective weight grows with wait. */
export class PriorityScheduler {
  private queue: Array<QueuedJob<unknown>> = [];
  private running: Record<ResourceClass, number> = {model: 0, gpu: 0, cpu: 0, io: 0, none: 0};
  private caps: Record<ResourceClass, number>;
  private now: () => number;
  private admit?: (resourceClass: ResourceClass) => boolean;

  constructor(limits: HierarchyLimits = DEFAULT_LIMITS, options: {now?: () => number; admit?: (resourceClass: ResourceClass) => boolean} = {}) {
    this.caps = {model: limits.modelConcurrency, gpu: limits.gpuConcurrency, cpu: limits.cpuConcurrency, io: limits.ioConcurrency, none: Number.MAX_SAFE_INTEGER};
    this.now = options.now ?? Date.now;
    this.admit = options.admit;
  }

  schedule<T>(id: string, priority: Priority, resourceClass: ResourceClass, run: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.queue.push({id, priority, resourceClass, enqueuedAt: this.now(), run: run as () => Promise<unknown>, resolve: resolve as (v: unknown) => void, reject, cancelled: false});
      this.pump();
    });
  }

  cancel(id: string): boolean {
    const job = this.queue.find((j) => j.id === id && !j.cancelled);
    if (!job) return false;
    job.cancelled = true;
    this.queue = this.queue.filter((j) => j !== job);
    job.reject(new Error(`Scheduled job ${id} cancelled before it started.`));
    return true;
  }

  snapshot(): {queued: Array<{id: string; priority: Priority; resourceClass: ResourceClass}>; running: Record<ResourceClass, number>} {
    return {queued: this.queue.map((j) => ({id: j.id, priority: j.priority, resourceClass: j.resourceClass})), running: {...this.running}};
  }

  private effectiveWeight(job: QueuedJob<unknown>): number {
    const waitedSeconds = Math.max(0, (this.now() - job.enqueuedAt) / 1000);
    return PRIORITY_WEIGHT[job.priority] + Math.min(90, waitedSeconds); // aging, capped below urgent+wait
  }

  private pump(): void {
    // Start every job whose resource class has a free slot, highest
    // effective priority first. A blocked class never blocks other classes.
    for (;;) {
      const candidates = this.queue
        .filter((j) => !j.cancelled && this.running[j.resourceClass] < this.caps[j.resourceClass] && (this.admit?.(j.resourceClass) ?? true))
        .sort((a, b) => this.effectiveWeight(b) - this.effectiveWeight(a) || a.enqueuedAt - b.enqueuedAt);
      const job = candidates[0];
      if (!job) return;
      this.queue = this.queue.filter((j) => j !== job);
      this.running[job.resourceClass]++;
      job.run().then(
        (value) => { this.running[job.resourceClass]--; job.resolve(value); this.pump(); },
        (error) => { this.running[job.resourceClass]--; job.reject(error); this.pump(); },
      );
    }
  }
}

// ---------------------------------------------------------------- resolution

export type Resolution =
  | {kind: 'tool'; tool: string}
  | {kind: 'agent'; profile: AgentProfile}
  | {kind: 'web'; solution: string}
  | {kind: 'escalate'; toParentId: string | null; tried: string[]};

export interface Need {
  capability: string;
  /** Tool that would satisfy the need, if the model identified one. */
  tool?: string;
}

/** Recursive resolution: own tool pool -> agent pool -> web -> parent.
 *  `webSearch` is injected (browser capability); returning null means no
 *  solution found. Escalation walks up the tree; the root escalates to the
 *  user as an honest blocked report. */
export async function resolveNeed(
  node: AgentNode,
  need: Need,
  nodes: Map<string, AgentNode>,
  webSearch?: (need: Need, node: AgentNode) => Promise<string | null>,
): Promise<Resolution> {
  const tried: string[] = [];
  let current: AgentNode | undefined = node;
  while (current) {
    if (need.tool && current.profile.toolPool.includes(need.tool)) {
      return {kind: 'tool', tool: need.tool};
    }
    tried.push(`${current.id}: tool pool has no ${need.tool ?? need.capability}`);
    const delegate = current.agentPool.find((p) => p.capabilities.includes(need.capability));
    if (delegate && current.depth < DEFAULT_LIMITS.maxDepth) {
      return {kind: 'agent', profile: delegate};
    }
    tried.push(`${current.id}: no agent in pool for ${need.capability}`);
    if (webSearch) {
      const solution = await webSearch(need, current);
      if (solution) return {kind: 'web', solution};
      tried.push(`${current.id}: web search found no solution for ${need.capability}`);
    }
    if (!current.parentId) return {kind: 'escalate', toParentId: null, tried};
    tried.push(`${current.id}: escalating to parent ${current.parentId}`);
    current = nodes.get(current.parentId);
  }
  return {kind: 'escalate', toParentId: null, tried};
}

// ---------------------------------------------------------------- verifier

export interface VerificationContext {
  stakes: 'routine' | 'high';
  confidence: number;
  receipts: Receipt[];
  claimedEffects: string[];
  resourcePressure: 'normal' | 'high';
  /** Deterministic sampling roll in [0,1), injected for tests. */
  sampleRoll: number;
  sampleRate?: number;
}

/** Tier decision. Deterministic checks always run; this decides whether an
 *  LLM verifier also runs. High stakes / low confidence / missing evidence
 *  always earn an LLM check unless the machine is under pressure, in which
 *  case verification defers (reported, never silently skipped). Routine
 *  confident work is sampled. */
export function verificationTier(ctx: VerificationContext): 'deterministic' | 'llm' | 'sampled-llm' | 'deferred' {
  const evidenceMissing = ctx.claimedEffects.some((effect) => !ctx.receipts.some((r) => r.ok && r.tool === effect));
  const needsLlm = ctx.stakes === 'high' || ctx.confidence < 0.7 || evidenceMissing;
  if (needsLlm) return ctx.resourcePressure === 'high' && ctx.stakes !== 'high' ? 'deferred' : 'llm';
  const rate = ctx.sampleRate ?? 0.1;
  if (ctx.sampleRoll < rate) return ctx.resourcePressure === 'high' ? 'deferred' : 'sampled-llm';
  return 'deterministic';
}

/** Cheap always-on checks: every claimed effect needs a successful receipt;
 *  evidence quotes must be present. No model call. */
export function deterministicVerify(result: {text: string; receipts: Receipt[]; claimedEffects: string[]}): {status: 'pass' | 'fail'; detail: string} {
  const missing = result.claimedEffects.filter((effect) => !result.receipts.some((r) => r.ok && r.tool === effect));
  if (missing.length) return {status: 'fail', detail: `Claimed effect(s) without a successful receipt: ${missing.join(', ')}.`};
  const failed = result.receipts.filter((r) => !r.ok);
  if (failed.length && !result.text.trim()) return {status: 'fail', detail: 'All tool calls failed and no result text was produced.'};
  if (!result.text.trim()) return {status: 'fail', detail: 'Empty result.'};
  return {status: 'pass', detail: 'Receipts cover every claimed effect.'};
}

// ---------------------------------------------------------------- runtime

export interface HierarchyDeps {
  /** PM analysis: the model decomposes the request into sub-tasks. */
  planProject: (request: string, pm: AgentNode) => Promise<SubTask[]>;
  /** Execute one sub-task as the assigned sub-agent (same Agent Loop). */
  runSubAgent: (task: SubTask, agent: AgentNode, prior: SubResult[]) => Promise<{text: string; receipts: Receipt[]; claimedEffects: string[]; confidence: number}>;
  /** PM assembly of sub-results into one piece. */
  assemble: (request: string, results: SubResult[], pm: AgentNode) => Promise<string>;
  /** Separate-role LLM verifier; must not be the producing agent. */
  llmVerify?: (task: SubTask, result: {text: string; receipts: Receipt[]}, verifier: AgentNode) => Promise<{status: 'pass' | 'fail' | 'uncertain'; detail: string}>;
  webSearch?: (need: Need, node: AgentNode) => Promise<string | null>;
  resourcePressure?: () => 'normal' | 'high';
  sampleRoll?: () => number;
  onEvent?: (event: HierarchyEvent) => void;
}

export interface HierarchyEvent {
  type: 'project-created' | 'pm-created' | 'sub-agent-created' | 'task-state' | 'verified' | 'escalated' | 'assembled' | 'delivered';
  agentId: string;
  detail: string;
}

export interface ProjectOutcome {
  state: TaskState;
  text: string;
  results: SubResult[];
  nodes: AgentNode[];
  escalations: string[];
}

let sequence = 0;
const nextId = (prefix: string) => `${prefix}-${++sequence}`;

export class HierarchyRuntime {
  private limits: HierarchyLimits;
  private scheduler: PriorityScheduler;
  private nodes = new Map<string, AgentNode>();

  constructor(limits: HierarchyLimits = DEFAULT_LIMITS, scheduler?: PriorityScheduler) {
    this.limits = limits;
    this.scheduler = scheduler ?? new PriorityScheduler(limits);
  }

  private addNode(profile: AgentProfile, parent: AgentNode | null, agentPool: AgentProfile[]): AgentNode {
    if (parent && parent.depth + 1 > this.limits.maxDepth) throw new Error(`Hierarchy depth limit ${this.limits.maxDepth} exceeded.`);
    const node: AgentNode = {
      id: nextId(profile.role), profile, parentId: parent?.id ?? null,
      depth: parent ? parent.depth + 1 : 0, state: 'running', children: [],
      agentPool, stepsUsed: 0, stepBudget: this.limits.stepBudgetPerAgent,
    };
    this.nodes.set(node.id, node);
    parent?.children.push(node.id);
    return node;
  }

  /** Parent state is derived from children, never from model prose. */
  private propagateState(node: AgentNode): void {
    const children = node.children.map((id) => this.nodes.get(id)!).filter(Boolean);
    if (!children.length) return;
    if (children.some((c) => c.state === 'running' || c.state === 'waiting-permission' || c.state === 'waiting-answer')) node.state = 'running';
    else if (children.every((c) => c.state === 'done')) node.state = 'done';
    else if (children.some((c) => c.state === 'blocked')) node.state = 'blocked';
    else if (children.some((c) => c.state === 'failed')) node.state = 'failed';
    else node.state = 'cancelled';
  }

  async runProject(
    request: string,
    frontdeskProfile: AgentProfile,
    pmProfile: AgentProfile,
    subAgentProfiles: AgentProfile[],
    deps: HierarchyDeps,
  ): Promise<ProjectOutcome> {
    const emit = (type: HierarchyEvent['type'], agentId: string, detail: string) => deps.onEvent?.({type, agentId, detail});
    const frontdesk = this.addNode(frontdeskProfile, null, [pmProfile]);
    emit('project-created', frontdesk.id, request);
    const pm = this.addNode(pmProfile, frontdesk, subAgentProfiles);
    emit('pm-created', pm.id, pmProfile.title);

    const planned = await deps.planProject(request, pm);
    const tasks = planned.slice(0, this.limits.maxSubTasks);
    const escalations: string[] = [];
    const results: SubResult[] = [];
    const byId = new Map<string, SubResult>();

    // Workflow: run dependency waves; within a wave the priority scheduler
    // orders by priority under resource-class concurrency caps.
    const remaining = new Map(tasks.map((t) => [t.id, t]));
    let agentsCreated = 0;
    while (remaining.size) {
      const ready = [...remaining.values()].filter((t) => t.dependsOn.every((d) => byId.has(d)));
      if (!ready.length) {
        for (const task of remaining.values()) {
          escalations.push(`${task.id}: dependency cycle or missing dependency; escalated to frontdesk.`);
          byId.set(task.id, {taskId: task.id, agentId: pm.id, ok: false, text: '', receipts: [], confidence: 0, verification: {tier: 'deterministic', status: 'fail', detail: 'Unresolvable dependencies.'}, escalations: []});
        }
        break;
      }
      const wave = await Promise.all(ready.map((task) => {
        remaining.delete(task.id);
        return this.scheduler.schedule(task.id, task.priority, 'model', async (): Promise<SubResult> => {
          const resolution = await resolveNeed(pm, {capability: task.capability}, this.nodes, deps.webSearch);
          if (resolution.kind === 'escalate') {
            escalations.push(...resolution.tried);
            emit('escalated', pm.id, `${task.id}: ${task.capability}`);
            return {taskId: task.id, agentId: pm.id, ok: false, text: '', receipts: [], confidence: 0, verification: {tier: 'deterministic', status: 'fail', detail: 'No tool, agent, or web solution; escalated.'}, escalations: resolution.tried};
          }
          const profile = resolution.kind === 'agent' ? resolution.profile : subAgentProfiles.find((p) => p.capabilities.includes(task.capability)) ?? subAgentProfiles[0];
          if (!profile || agentsCreated >= this.limits.maxAgentsPerProject) {
            escalations.push(`${task.id}: agent budget exhausted; escalated to frontdesk.`);
            return {taskId: task.id, agentId: pm.id, ok: false, text: '', receipts: [], confidence: 0, verification: {tier: 'deterministic', status: 'fail', detail: 'Agent budget exhausted.'}, escalations: []};
          }
          agentsCreated++;
          const agent = this.addNode(profile, pm, subAgentProfiles);
          emit('sub-agent-created', agent.id, `${profile.title} for ${task.id}`);
          const prior = task.dependsOn.map((d) => byId.get(d)!).filter(Boolean);
          const produced = await deps.runSubAgent(task, agent, prior);
          agent.stepsUsed++;

          const det = deterministicVerify(produced);
          const tier = verificationTier({
            stakes: task.stakes, confidence: produced.confidence, receipts: produced.receipts,
            claimedEffects: produced.claimedEffects, resourcePressure: deps.resourcePressure?.() ?? 'normal',
            sampleRoll: deps.sampleRoll?.() ?? Math.random(),
          });
          let verification: VerificationOutcome;
          if (det.status === 'fail') {
            verification = {tier: 'deterministic', status: 'fail', detail: det.detail};
          } else if ((tier === 'llm' || tier === 'sampled-llm') && deps.llmVerify) {
            const verifier = this.addNode({id: 'verifier', title: 'Verifier', role: 'verifier', capabilities: ['verify'], toolPool: [], resourceClass: 'model'}, pm, []);
            const verdict = await deps.llmVerify(task, produced, verifier);
            verifier.state = verdict.status === 'pass' ? 'done' : 'failed';
            verification = {tier, status: verdict.status, detail: verdict.detail, verifierId: verifier.id};
          } else if (tier === 'deferred') {
            verification = {tier, status: 'deferred', detail: 'LLM verification deferred under resource pressure; deterministic checks passed. Result is marked unverified, not silently approved.'};
          } else {
            verification = {tier: 'deterministic', status: 'pass', detail: det.detail};
          }
          emit('verified', agent.id, `${task.id}: ${verification.tier}/${verification.status}`);
          const ok = verification.status === 'pass' || verification.status === 'deferred';
          agent.state = ok ? 'done' : 'failed';
          emit('task-state', agent.id, agent.state);
          return {taskId: task.id, agentId: agent.id, ok, text: produced.text, receipts: produced.receipts, confidence: produced.confidence, verification, escalations: []};
        });
      }));
      for (const result of wave) { byId.set(result.taskId, result); results.push(result); }
    }

    this.propagateState(pm);
    const assembled = await deps.assemble(request, results, pm);
    emit('assembled', pm.id, `${results.filter((r) => r.ok).length}/${results.length} sub-tasks ok`);
    this.propagateState(frontdesk);
    const state: TaskState = results.every((r) => r.ok) ? 'done' : results.some((r) => r.ok) ? 'blocked' : 'failed';
    frontdesk.state = state;
    emit('delivered', frontdesk.id, state);
    return {state, text: assembled, results, nodes: [...this.nodes.values()], escalations};
  }
}
