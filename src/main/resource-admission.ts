// Atomic, process-local admission. Budgets are conservative caller estimates,
// not hardware measurements or guarantees about other processes.
export const resourceKeys = Object.freeze(['cpuSlots', 'ramMiB', 'gpuSlots', 'vramMiB', 'modelSlots'] as const);
export type ResourceKey = typeof resourceKeys[number];
export type ResourceBudget = Readonly<Record<ResourceKey, number>>;
export interface ResourceRequest {
  owner: string;
  resources: Partial<ResourceBudget>;
  priority?: 'interactive' | 'background';
  signal?: AbortSignal;
}
export interface ResourceLease {
  readonly owner: string;
  readonly resources: ResourceBudget;
  readonly signal?: AbortSignal;
  release(): void;
}
interface Pending {
  owner: string;
  resources: ResourceBudget;
  interactive: boolean;
  signal?: AbortSignal;
  bypasses: number;
  resolve: (lease: ResourceLease) => void;
  reject: (error: unknown) => void;
  abort: () => void;
}
function vector(input: Partial<ResourceBudget>): ResourceBudget {
  if (!input || Object.keys(input).some(k => !resourceKeys.includes(k as ResourceKey))) {
    throw new RangeError('Unknown resource');
  }
  const result = {} as Record<ResourceKey, number>;
  for (const key of resourceKeys) {
    const value = Object.hasOwn(input, key) ? input[key] : 0;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`Invalid ${key}`);
    }
    result[key] = value;
  }
  return Object.freeze(result);
}
const overlaps = (a: ResourceBudget, b: ResourceBudget) => resourceKeys.some(k => a[k] > 0 && b[k] > 0);
const MAX_BYPASSES = 3;

export class ResourceAdmission {
  readonly budget: ResourceBudget;
  private readonly used = {...vector({})};
  private readonly queue: Pending[] = [];
  private readonly owners = new Set<string>();
  private readonly maxQueued: number;
  constructor(budget: ResourceBudget, maxQueued = 20) {
    if (!Number.isSafeInteger(maxQueued) || maxQueued < 1) throw new RangeError('Invalid queue limit');
    this.budget = vector(budget);
    this.maxQueued = maxQueued;
  }
  snapshot() {
    return { used: {...this.used}, active: this.owners.size - this.queue.length, queued: this.queue.length };
  }
  async acquire(request: ResourceRequest): Promise<ResourceLease> {
    const {owner, signal, priority} = request;
    signal?.throwIfAborted();
    const resources = vector(request.resources);
    if (typeof owner !== 'string' || !owner.trim()) throw new TypeError('Invalid owner');
    if (priority !== undefined && priority !== 'interactive' && priority !== 'background') throw new TypeError('Invalid priority');
    if (!resourceKeys.some(k => resources[k] > 0) || resourceKeys.some(k => resources[k] > this.budget[k])) {
      throw new RangeError('Request cannot fit resource budget');
    }
    if (this.owners.has(owner)) throw new Error('Duplicate resource owner');
    if (this.queue.length >= this.maxQueued) throw new Error('Resource queue full');
    return new Promise<ResourceLease>((resolve, reject) => {
      const entry: Pending = {owner, resources, signal, interactive: priority === 'interactive', bypasses: 0, resolve, reject, abort: () => {
        const index = this.queue.indexOf(entry);
        if (index === -1) return;
        this.queue.splice(index, 1);
        this.owners.delete(owner);
        signal?.removeEventListener('abort', entry.abort);
        reject(signal?.reason);
        this.drain();
      }};
      this.owners.add(owner);
      this.queue.push(entry);
      signal?.addEventListener('abort', entry.abort, {once: true});
      this.drain();
    });
  }
  // Cancellation is cooperative after grant. Never reclaim a running lease
  // until its actual work and cleanup have settled.
  async run<T>(request: ResourceRequest, execute: (lease: Omit<ResourceLease, 'release'>) => T | Promise<T>): Promise<T> {
    const lease = await this.acquire(request);
    try {
      lease.signal?.throwIfAborted();
      return await execute(Object.freeze({owner: lease.owner, resources: lease.resources, signal: lease.signal}));
    } finally { lease.release(); }
  }
  private drain(): void {
    // Interactive preference, but after three overlapping younger grants an
    // older waiter reserves its dimensions. Disjoint work can still proceed.
    while (true) {
      const ranked = [...this.queue].sort((a, b) =>
        Number(b.bypasses >= MAX_BYPASSES) - Number(a.bypasses >= MAX_BYPASSES) ||
        (a.bypasses >= MAX_BYPASSES && b.bypasses >= MAX_BYPASSES ? 0 : Number(b.interactive) - Number(a.interactive)));
      const barriers: Pending[] = [];
      const next = ranked.find(entry => {
        const fits = resourceKeys.every(k => entry.resources[k] <= this.budget[k] - this.used[k]);
        if (fits && !barriers.some(b => overlaps(b.resources, entry.resources))) return true;
        if (entry.bypasses >= MAX_BYPASSES) barriers.push(entry);
        return false;
      });
      if (!next) return;
      const index = this.queue.indexOf(next);
      for (const older of this.queue.slice(0, index)) {
        if (overlaps(older.resources, next.resources)) older.bypasses = Math.min(MAX_BYPASSES, older.bypasses + 1);
      }
      this.queue.splice(index, 1);
      next.signal?.removeEventListener('abort', next.abort);
      for (const k of resourceKeys) this.used[k] += next.resources[k];
      let released = false;
      next.resolve(Object.freeze({owner: next.owner, resources: next.resources, signal: next.signal, release: () => {
        if (released) return;
        released = true;
        for (const k of resourceKeys) this.used[k] -= next.resources[k];
        this.owners.delete(next.owner);
        this.drain();
      }}));
    }
  }
}
