import { runInProviderScope } from './resource-provider.js';
import os from 'node:os';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ResourceAdmission, type ResourceBudget } from './resource-admission.js';

const MiB = 1024 * 1024;
const IO_MIB = 128;
const BROWSER_MIB = 1024;
export type ResourceClass = 'io' | 'browser-io' | 'model' | 'gpu' | 'cpu-media';
export interface ResourceWork {
  owner: string;
  kind: ResourceClass;
  priority?: 'interactive' | 'background';
  signal?: AbortSignal;
}
export interface HostResources {
  parallelism: number;
  ramBytes: number;
  platform: string;
  now: number;
  survey?: unknown;
  freeRamBytes?: number;
}

// Only native RAM/CPU capacity and a recent, same-platform hardware survey
// are used. No guessed GPU size, multi-GPU summation, or shell invocation.
// These are process admission envelopes, NOT free memory or device guarantees.
export function resourceBudget(host: HostResources): ResourceBudget {
  const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
  const total = positive(host.ramBytes) ? Math.floor(host.ramBytes / MiB) : 0;
  const available = host.freeRamBytes === undefined ? total : positive(host.freeRamBytes) ? Math.min(total, Math.floor(host.freeRamBytes / MiB)) : 0;
  const cpuSlots = positive(host.parallelism) ? Math.min(2, host.parallelism) : 1;
  const survey = host.survey as {os?: {platform?: string}; surveyedAt?: string; gpus?: {vramBytes?: unknown}[]} | null | undefined;
  const age = host.now - Date.parse(survey?.surveyedAt ?? '');
  const gpu = survey?.gpus;
  const vram = survey?.os?.platform === host.platform && age >= 0 && age <= 7 * 86400000 &&
    Array.isArray(gpu) && gpu.length === 1 && positive(gpu[0]?.vramBytes) ? Math.floor(gpu[0].vramBytes / MiB) : 0;
  const vramMiB = Math.max(0, vram - Math.max(1024, Math.ceil(vram / 4)));
  return {cpuSlots, ramMiB: Math.max(0, Math.min(available - 1024, total - Math.max(2048, Math.ceil(total / 4)))),
    gpuSlots: vramMiB > 0 ? 1 : 0, vramMiB, modelSlots: 1};
}

export class ResourceRuntime {
  private admission: ResourceAdmission;
  private readonly context = new AsyncLocalStorage<boolean>();
  private readonly closing = new AbortController();
  private readonly jobs = new Set<Promise<unknown>>();
  private pendingBudget?: ResourceBudget;
  private readonly maxQueued: number;
  constructor(budget: ResourceBudget, maxQueued = 20) { this.maxQueued = maxQueued; this.admission = new ResourceAdmission(budget, maxQueued); }
  // Capacity can change only at an idle setup/settings checkpoint. Never
  // shrink or replace the allocator while a lease or waiter exists.
  refreshBudget(budget: ResourceBudget): boolean {
    if (this.closed) return false;
    if (this.jobs.size) {
      // Remember the newest survey instead of dropping it: it is applied
      // as soon as the last lease/waiter settles, still never mid-flight.
      this.pendingBudget = budget;
      return false;
    }
    this.pendingBudget = undefined;
    this.admission = new ResourceAdmission(budget, this.maxQueued);
    return true;
  }
  get shutdownSignal(): AbortSignal { return this.closing.signal; }
  get closed() { return this.closing.signal.aborted; }
  snapshot() { return {...this.admission.snapshot(), budget: this.admission.budget, closed: this.closed}; }
  assertUnleased(): void { if (this.context.getStore()) throw Error('Nested resource lease'); }
  async run<T>(work: ResourceWork, execute: (signal: AbortSignal) => T | Promise<T>): Promise<T> {
    // In particular, a turn-wide lease must not call another leased adapter.
    this.assertUnleased();
    const signal = work.signal ? AbortSignal.any([this.closing.signal, work.signal]) : this.closing.signal;
    signal.throwIfAborted();
    const budget = this.admission.budget;
    if (!['io', 'browser-io', 'model', 'gpu', 'cpu-media'].includes(work.kind)) throw Error('Unknown resource class');
    if (work.kind === 'gpu' && !budget.gpuSlots) throw Error('GPU capacity unavailable; refresh hardware survey');
    // Reserve all estimated compute memory except a small independent I/O
    // allowance. All model/media work is exclusive even with unknown VRAM.
    // The provider still owns residency, offload and allocation failures.
    const resources = work.kind === 'io' || work.kind === 'browser-io' ? {cpuSlots: 1, ramMiB: work.kind === 'io' ? IO_MIB : BROWSER_MIB} : {
      cpuSlots: 1, ramMiB: Math.max(IO_MIB, budget.ramMiB - BROWSER_MIB * (budget.cpuSlots - 1)),
      gpuSlots: budget.gpuSlots, vramMiB: budget.vramMiB, modelSlots: 1,
    };
    const job = this.admission.run({owner: work.owner, resources, priority: work.priority, signal},
      () => this.context.run(true, () => runInProviderScope(signal, () => execute(signal))));
    this.jobs.add(job);
    try { return await job; } finally {
      this.jobs.delete(job);
      if (!this.closed && !this.jobs.size && this.pendingBudget) {
        this.admission = new ResourceAdmission(this.pendingBudget, this.maxQueued);
        this.pendingBudget = undefined;
      }
    }
  }
  // Never release on a timeout or signal alone. Non-cooperative work remains
  // owned until its adapter confirms settlement/cleanup.
  async shutdown(): Promise<void> {
    this.closing.abort();
    await Promise.allSettled([...this.jobs]);
  }
}

let shared: ResourceRuntime | undefined;
// Call once after opening the store, before dispatch, with the existing cached
// survey. Lazy fallback is CPU-only/unknown GPU, never probes external tools.
function nativeBudget(survey?: unknown): ResourceBudget {
  return resourceBudget({parallelism: os.availableParallelism(), ramBytes: os.totalmem(), freeRamBytes: os.freemem(),
    platform: process.platform, now: Date.now(), survey});
}
export function sharedResourceRuntime(survey?: unknown): ResourceRuntime {
  return shared ??= new ResourceRuntime(nativeBudget(survey));
}
// Call only after an explicit setup/settings hardware survey. False means
// active work prevented a refresh; the caller may retry at an idle checkpoint.
export function refreshResourceRuntimeSurvey(survey: unknown): boolean {
  return sharedResourceRuntime(survey).refreshBudget(nativeBudget(survey));
}

// A provider probe must not initialize the singleton ahead of the host survey.
export function currentVramBudgetMiB(): number {
  return shared?.snapshot().budget.vramMiB ?? 0;
}
