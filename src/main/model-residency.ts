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
