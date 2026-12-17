import { ResourceAdmission } from './resource-admission.js';
import { currentVramBudgetMiB } from './resource-runtime.js';

// Adaptive model residency policy (Stage 5, Lane D).
//
// Pure decision function: given the VRAM admission budget (from
// resource-runtime's resourceBudget), the models the provider currently
// reports resident, and a request to load/use one model, decide whether to
// admit it and which idle specialist models to evict first.
//
// Invariants:
// - The resident front-desk model is never evicted by this policy; it stays
//   warm so ordinary chat keeps its one-call fast path.
// - Only idle specialist models are eviction candidates, least recently
//   used first. A busy specialist is never evicted mid-work.
// - Eviction is a request to the provider (keep_alive expiry), never a
//   process kill: ZEN must not terminate a user's external Ollama.
// - Unknown VRAM (budget 0, CPU-only or unsurveyed GPU) admits without
//   eviction planning; the provider owns offload and allocation failure,
//   matching resource-runtime's existing contract.
export type ModelRole = 'frontdesk' | 'specialist';
export interface ResidentModel {
  model: string;
  role: ModelRole;
  /** Provider-reported VRAM footprint; 0/undefined when unknown. */
  vramMiB?: number;
  /** Epoch ms of last completed use; older evicts first. */
  lastUsedAt: number;
  /** True while inference is in flight; never evict busy models. */
  busy?: boolean;
}
export interface ResidencyRequest {
  model: string;
  role: ModelRole;
  /** Conservative estimated VRAM footprint including KV cache. */
  estimatedVramMiB: number;
}
export interface ResidencyPlan {
  admit: boolean;
  /** Idle specialist models to expire before loading, LRU first. */
  evict: string[];
  /** Models that must stay resident (front desk, busy, requested). */
  keepWarm: string[];
  /** Projected VRAM use after eviction + load, when budget is known. */
  projectedVramMiB: number | null;
  reason: string;
}

const nonNegInt = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

export function planResidency(
  budgetVramMiB: number,
  resident: readonly ResidentModel[],
  request: ResidencyRequest,
): ResidencyPlan {
  if (!request.model?.trim()) throw new TypeError('Invalid model');
  if (request.role !== 'frontdesk' && request.role !== 'specialist') {
    throw new TypeError('Invalid model role');
  }
  if (!nonNegInt(budgetVramMiB) || !nonNegInt(request.estimatedVramMiB)) {
    throw new RangeError('Invalid VRAM estimate');
  }
  const keepWarm = [...new Set(resident
    .filter(m => m.role === 'frontdesk' || m.busy || m.model === request.model)
    .map(m => m.model))];
  const already = resident.find(m => m.model === request.model);
  if (already) {
    return {admit: true, evict: [], keepWarm, projectedVramMiB: null,
      reason: 'Requested model is already resident; keep it warm.'};
  }
  if (budgetVramMiB === 0) {
    return {admit: true, evict: [], keepWarm, projectedVramMiB: null,
      reason: 'VRAM budget unknown (CPU-only or unsurveyed GPU); provider owns offload.'};
  }
  if (request.estimatedVramMiB > budgetVramMiB) {
    return {admit: false, evict: [], keepWarm, projectedVramMiB: null,
      reason: 'Requested model alone exceeds the VRAM admission budget.'};
  }
  const used = resident.reduce((sum, m) => sum + (nonNegInt(m.vramMiB) ? m.vramMiB : 0), 0);
  let projected = used + request.estimatedVramMiB;
  if (projected <= budgetVramMiB) {
    return {admit: true, evict: [], keepWarm, projectedVramMiB: projected,
      reason: 'Fits the VRAM budget alongside current residents.'};
  }
  // Under pressure: expire idle specialists LRU-first until it fits.
  // The front desk and busy models are never candidates.
  const candidates = resident
    .filter(m => m.role === 'specialist' && !m.busy && m.model !== request.model)
    .sort((a, b) => a.lastUsedAt - b.lastUsedAt);
  const evict: string[] = [];
  for (const candidate of candidates) {
    if (projected <= budgetVramMiB) break;
    evict.push(candidate.model);
    projected -= nonNegInt(candidate.vramMiB) ? candidate.vramMiB : 0;
  }
  if (projected > budgetVramMiB) {
    return {admit: false, evict: [], keepWarm, projectedVramMiB: projected,
      reason: 'Does not fit even after expiring idle specialists; queue or use a smaller model.'};
  }
  return {admit: true, evict, keepWarm, projectedVramMiB: projected,
    reason: `Expire ${evict.length} idle specialist(s) LRU-first; front desk stays warm.`};
}

/** Provider keep-alive per role: front desk pinned, specialists expire. */
export function keepAliveFor(role: ModelRole): number | string {
  return role === 'frontdesk' ? -1 : '5m';
}

interface ProviderUse {
  base: string;
  model: string;
  frontDesk?: boolean;
  signal?: AbortSignal;
  estimatedVramMiB?: number;
  fetcher?: typeof fetch;
}

const tag = (name: string) => name.slice(name.lastIndexOf('/') + 1).includes(':') ? name : name + ':latest';

function localEndpoint(base: string): string | undefined {
  try {
    const u = new URL(base);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password ||
        u.search || u.hash || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)) return;
    return u.href.replace(/\/$/, '');
  } catch { return; }
}

// Serialize provider transitions through response/reader settlement. This is
// a provider mutex, not another claim on the turn's shared hardware budget.
export class OllamaResidency {
  private readonly gate = new ResourceAdmission({cpuSlots:0,ramMiB:0,gpuSlots:0,vramMiB:0,modelSlots:1});
  private sequence = 0;
  private readonly desks = new Map<string,string>();
  private readonly completed = new Map<string,number>();
  private readonly footprints = new Map<string,number>();

  private readonly budget: () => number;
  // Loopback alone is never proof that no other client can use a runner.
  private exclusive: (base: string) => boolean;
  constructor(budget: () => number = currentVramBudgetMiB,
    exclusive: (base: string) => boolean = () => false) {
    this.budget = budget;
    this.exclusive = exclusive;
  }

  // Only the composition root can supply this check. It must cover all
  // clients of this endpoint and remain valid through the expiry request.
  setExclusiveProviderCheck(check: (base: string) => boolean) {
    this.exclusive = check;
  }

  selectFrontDesk(base: string, model: string) {
    const endpoint = localEndpoint(base);
    if (endpoint && model && !/cloud/i.test(model)) this.desks.set(endpoint, tag(model));
  }

  async use<T>(opts: ProviderUse, execute: (keepAlive?: number | string) => Promise<T>): Promise<T> {
    const {signal, model, fetcher = fetch} = opts;
    signal?.throwIfAborted();
    const base = localEndpoint(opts.base);
    if (!base || /cloud/i.test(model)) return execute();
    const name = tag(model);
    const key = (id: string) => base + '\n' + id;
    return this.gate.run({owner:'ollama:' + ++this.sequence, resources:{modelSlots:1}, signal}, async () => {
      if (opts.frontDesk) this.selectFrontDesk(base, model);
      const role = (): ModelRole => this.desks.get(base) === name ? 'frontdesk' : 'specialist';
      const budget = this.budget();
      const inspect = async (): Promise<ResidentModel[]> => {
        const timeout = AbortSignal.timeout(3000);
        const response = await fetcher(base + '/api/ps', {redirect:'error',
          signal: signal ? AbortSignal.any([signal,timeout]) : timeout});
        if (!response.ok) {
          await response.body?.cancel();
          throw Error('Unable to verify Ollama residency');
        }
        const data = await response.json() as {models: {name:string;size_vram?:number;busy?:boolean}[]};
        if (!Array.isArray(data.models)) throw Error('Invalid Ollama residency');
        return data.models.map(m => {
          if (!m?.name || typeof m.name !== 'string') throw Error('Invalid resident model');
          const id = tag(m.name);
          const vramMiB = nonNegInt(m.size_vram) ? Math.ceil(m.size_vram / 1048576) : 0;
          if (vramMiB) this.footprints.set(key(id),vramMiB);
          const used = this.completed.get(key(id));
          return {model:id, vramMiB, lastUsedAt:used ?? 0,
            role:this.desks.get(base) === id ? 'frontdesk' : 'specialist',
            busy:!!m.busy || !used || !vramMiB || !this.exclusive(base)};
        });
      };
      // File size is not a VRAM measurement. Unknown footprints use provider offload.
      // A missing inventory endpoint is not evidence that any runner is idle.
      // Keep compatible chat-only servers usable, without sending unloads.
      const residents = budget ? await inspect().catch(() => undefined) : undefined;
      signal?.throwIfAborted();
      const estimate = opts.estimatedVramMiB ?? this.footprints.get(key(name)) ?? 0;
      const plan = planResidency(estimate && residents ? budget : 0, residents ?? [],
        {model:name,role:role(),estimatedVramMiB:estimate});
      if (!plan.admit) throw Error(plan.reason);
      let current = residents ?? [];
      for (const id of plan.evict) {
        signal?.throwIfAborted();
        if (!current.some(m => m.model === id)) continue;
        if (current.some(m => m.model === id && m.busy) || !this.exclusive(base) || this.desks.get(base) === id || /cloud/i.test(id)) throw Error('Residency ownership changed');
        // Once dispatched, wait for acknowledgement even if the requester cancels.
        const response = await fetcher(base + '/api/generate', {method:'POST',redirect:'error',
          headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(10000),
          body:JSON.stringify({model:id,stream:false,keep_alive:0})});
        const ack = await response.json() as {done?:boolean;error?:string};
        signal?.throwIfAborted();
        current = await inspect();
        if (!response.ok || ack.done !== true || ack.error || current.some(m => m.model === id)) {
          throw Error('Ollama expiry not confirmed');
        }
        this.completed.delete(key(id));
      }
      signal?.throwIfAborted();
      if (plan.evict.length) {
        const verified = planResidency(budget,current,{model:name,role:role(),estimatedVramMiB:estimate});
        if (!verified.admit || verified.evict.length) throw Error('Residency changed during expiry');
      }
      this.completed.delete(key(name));
      const result = await execute(keepAliveFor(role()));
      signal?.throwIfAborted();
      this.completed.set(key(name),Date.now());
      return result;
    });
  }

  // Complete non-streaming chat lifecycle under the residency lease:
  // request, body read and JSON parse all settle before ownership releases.
  async chat(opts: ProviderUse, body: Record<string, unknown>):
    Promise<{status:number;ok:boolean;body:any;text:string}> {
    return this.use(opts, async keepAlive => {
      const fetcher = opts.fetcher ?? fetch;
      const base = opts.base.replace(/\/$/,'');
      const response = await fetcher(base + '/api/chat', {method:'POST',redirect:'error',
        headers:{'Content-Type':'application/json'},signal:opts.signal,
        body:JSON.stringify({...body,model:opts.model,keep_alive:keepAlive})});
      let text = ''; let parsed: any;
      if (typeof response.text === 'function') {
        text = await response.text();
        try { parsed = JSON.parse(text); } catch { parsed = undefined; }
      } else { parsed = await response.json(); text = JSON.stringify(parsed ?? ''); }
      return {status:response.status,ok:response.ok,body:parsed,text};
    });
  }
}

export const ollamaResidency = new OllamaResidency();
