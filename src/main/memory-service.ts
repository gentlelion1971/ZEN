// Layered memory service: working / episodic / semantic / procedural
// records with mandatory provenance, git-versioned storage with audit
// and rollback, layered (budgeted) loading, and hybrid retrieval
// (BM25 keyword + entity + temporal, semantic vectors when available).
//
// Patterns only (no upstream code copied), following docs/MEMORY-SOUL.md:
// Letta/MemFS-style git-versioned Markdown/JSON memory files the user
// owns, LangMem's semantic/episodic/procedural taxonomy, and
// Graphiti-style temporal validity + episode provenance, implemented
// locally with zero new dependencies. Retrieval never requires an
// embedding model: when no embedder/vector is available the semantic
// signal is simply absent and the remaining weights renormalize.
// All code, comments, log messages and docs in this project are English only.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { redactSecrets } from './security-policy.js';

export type MemoryLayer = 'working' | 'episodic' | 'semantic' | 'procedural';
export const MEMORY_LAYERS: MemoryLayer[] = ['working', 'episodic', 'semantic', 'procedural'];

export interface MemoryProvenance {
  /** Where this memory came from, e.g. 'MEMORY.md', 'chat', 'user-edit', 'tool:email_search'. */
  source: string;
  /** Source object id (chat id, file path, proposal id) when known. */
  sourceId?: string;
  /** ISO timestamp the memory was captured from its source. */
  capturedAt: string;
  /** Who asserted it: 'user' | 'model-proposal-approved' | 'system' | free text. */
  actor?: string;
  /** Record ids this memory was derived/consolidated from. */
  derivedFrom?: string[];
}

export interface MemoryRecord {
  id: string;
  layer: MemoryLayer;
  text: string;
  entities: string[];
  provenance: MemoryProvenance;
  createdAt: string;
  /** Temporal validity window (ISO). Outside it, retrieval skips the record. */
  validFrom?: string;
  validUntil?: string;
  /** Id of the newer record that replaces this one, if any. */
  supersededBy?: string;
  /** Optional embedding vector; semantic retrieval uses it when present. */
  embedding?: number[];
}

export const MEMORY_TEXT_MAX = 4000;

function assertProvenance(p: MemoryProvenance | undefined): asserts p is MemoryProvenance {
  if (!p || typeof p.source !== 'string' || !p.source.trim())
    throw new Error('Memory provenance.source is required; unprovenanced memory is refused.');
  if (typeof p.capturedAt !== 'string' || Number.isNaN(Date.parse(p.capturedAt)))
    throw new Error('Memory provenance.capturedAt must be an ISO timestamp.');
}

/** Validate + normalize a record. Secrets are redacted, never stored raw. */
export function normalizeMemoryRecord(input: Partial<MemoryRecord> & {
  layer: MemoryLayer; text: string; provenance: MemoryProvenance;
}): MemoryRecord {
  if (!MEMORY_LAYERS.includes(input.layer)) throw new Error(`Unknown memory layer: ${input.layer}`);
  assertProvenance(input.provenance);
  const text = redactSecrets(String(input.text ?? '').replace(/\s+/g, ' ').trim()).text;
  if (!text) throw new Error('Memory text must not be empty.');
  if (text.length > MEMORY_TEXT_MAX) throw new Error(`Memory text exceeds ${MEMORY_TEXT_MAX} characters.`);
  const id = (input.id && /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/.test(input.id))
    ? input.id
    : `mem-${createHash('sha256').update(`${input.layer}:${text}`).digest('hex').slice(0, 16)}`;
  const entities = [...new Set((input.entities ?? [])
    .map((e) => redactSecrets(String(e).trim()).text).filter(Boolean))].slice(0, 32);
  const record: MemoryRecord = {
    id,
    layer: input.layer,
    text,
    entities,
    provenance: { ...input.provenance, source: input.provenance.source.trim() },
    createdAt: input.createdAt && !Number.isNaN(Date.parse(input.createdAt))
      ? input.createdAt : input.provenance.capturedAt,
  };
  if (input.validFrom) record.validFrom = input.validFrom;
  if (input.validUntil) record.validUntil = input.validUntil;
  if (input.supersededBy) record.supersededBy = input.supersededBy;
  if (Array.isArray(input.embedding) && input.embedding.length
    && input.embedding.every((n) => typeof n === 'number' && Number.isFinite(n)))
    record.embedding = input.embedding.slice(0, 4096);
  return record;
}

export function hasProvenance(record: Partial<MemoryRecord>): boolean {
  try { assertProvenance(record.provenance); return true; } catch { return false; }
}

/** Citation carrying provenance; every injected memory line uses one. */
export function memoryCitation(record: MemoryRecord): string {
  const date = record.provenance.capturedAt.slice(0, 10);
  return `[memory:${record.layer}:${record.id} src=${record.provenance.source} ${date}]`;
}

// ---- Git-versioned store (audit + rollback) ----

export interface MemoryCommit {
  hash: string;
  date: string;
  subject: string;
}

function git(dir: string, args: string[]): string {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', timeout: 30_000, maxBuffer: 4 * 1024 * 1024,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

export function gitAvailable(): boolean {
  try {
    execFileSync('git', ['--version'], { encoding: 'utf8', timeout: 10_000 });
    return true;
  } catch { return false; }
}

/**
 * User-owned memory directory versioned with the system git binary
 * (no shell, no network, no credentials). Layout:
 *   <dir>/layers/<layer>/<id>.json
 * Every mutation is one commit, so `history()` is the audit log and
 * `rollback()` restores an earlier tree as a NEW commit (history is
 * never rewritten). The repo is local-only; nothing is pushed.
 */
export class GitMemoryStore {
  constructor(readonly dir: string) {}

  init(): void {
    fs.mkdirSync(this.dir, { recursive: true });
    for (const layer of MEMORY_LAYERS)
      fs.mkdirSync(path.join(this.dir, 'layers', layer), { recursive: true });
    const readme = path.join(this.dir, 'README.md');
    if (!fs.existsSync(readme)) {
      fs.writeFileSync(readme,
        '# ZEN layered memory\n\nUser-owned, local-only, git-versioned memory records.\n' +
        'Layers: working, episodic, semantic, procedural. Every record carries provenance.\n', 'utf8');
    }
    if (!fs.existsSync(path.join(this.dir, '.git'))) {
      if (!gitAvailable()) throw new Error('git is not available; memory versioning cannot start.');
      git(this.dir, ['init', '--quiet']);
      this.commitAll('memory: initialize layered store');
    }
  }

  private recordPath(record: Pick<MemoryRecord, 'id' | 'layer'>): string {
    return path.join(this.dir, 'layers', record.layer, `${record.id}.json`);
  }

  private commitAll(subject: string): string | null {
    git(this.dir, ['add', '-A']);
    const status = git(this.dir, ['status', '--porcelain']);
    if (!status) return null; // no change: no empty audit noise
    // Identity is passed per-commit: no reliance on (or mutation of)
    // the user's git configuration, and no signing prompts.
    git(this.dir, ['-c', 'user.name=ZEN Memory', '-c', 'user.email=zen-memory@localhost',
      '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', subject.slice(0, 200)]);
    return git(this.dir, ['rev-parse', 'HEAD']);
  }

  /** Insert or replace one record; returns the audit commit (or null if unchanged). */
  put(input: Parameters<typeof normalizeMemoryRecord>[0], reason = 'update'): {
    record: MemoryRecord; commit: string | null;
  } {
    this.init();
    const record = normalizeMemoryRecord(input);
    // A record moving layers must not leave a stale copy behind.
    for (const layer of MEMORY_LAYERS) {
      const stale = path.join(this.dir, 'layers', layer, `${record.id}.json`);
      if (layer !== record.layer && fs.existsSync(stale)) fs.unlinkSync(stale);
    }
    const file = this.recordPath(record);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, file);
    const commit = this.commitAll(
      `memory(${record.layer}): ${reason} ${record.id} src=${record.provenance.source}`);
    return { record, commit };
  }

  remove(id: string, reason = 'forget'): { removed: boolean; commit: string | null } {
    this.init();
    let removed = false;
    for (const layer of MEMORY_LAYERS) {
      const file = path.join(this.dir, 'layers', layer, `${id}.json`);
      if (fs.existsSync(file)) { fs.unlinkSync(file); removed = true; }
    }
    return { removed, commit: removed ? this.commitAll(`memory: ${reason} ${id}`) : null };
  }

  /** Mark an older record superseded by a newer one (both retained). */
  supersede(oldId: string, newRecord: Parameters<typeof normalizeMemoryRecord>[0]): {
    record: MemoryRecord; commit: string | null;
  } {
    const old = this.get(oldId);
    if (!old) throw new Error(`Memory record not found: ${oldId}`);
    const { record } = this.put(newRecord, 'supersede');
    this.put({ ...old, supersededBy: record.id }, 'superseded');
    return { record, commit: git(this.dir, ['rev-parse', 'HEAD']) };
  }

  get(id: string): MemoryRecord | null {
    for (const layer of MEMORY_LAYERS) {
      const file = path.join(this.dir, 'layers', layer, `${id}.json`);
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as MemoryRecord;
        if (hasProvenance(parsed)) return parsed;
      } catch { /* absent or unreadable in this layer */ }
    }
    return null;
  }

  list(layer?: MemoryLayer): MemoryRecord[] {
    const out: MemoryRecord[] = [];
    for (const l of layer ? [layer] : MEMORY_LAYERS) {
      const dir = path.join(this.dir, 'layers', l);
      let names: string[] = [];
      try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.json')).sort(); } catch { continue; }
      for (const name of names) {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as MemoryRecord;
          // Records without provenance are never surfaced for injection.
          if (hasProvenance(parsed) && typeof parsed.text === 'string') out.push(parsed);
        } catch { /* skip corrupt record, keep the rest usable */ }
      }
    }
    return out;
  }

  /** Audit log, newest first. */
  history(limit = 50): MemoryCommit[] {
    this.init();
    const raw = git(this.dir, ['log', `-${Math.max(1, Math.min(500, limit))}`,
      '--date=iso-strict', '--format=%H%x09%ad%x09%s']);
    if (!raw) return [];
    return raw.split('\n').map((line) => {
      const [hash, date, ...rest] = line.split('\t');
      return { hash, date, subject: rest.join('\t') };
    });
  }

  /** Files changed by one audit commit (names only). */
  commitFiles(hash: string): string[] {
    if (!/^[0-9a-f]{7,40}$/i.test(hash)) throw new Error('Invalid commit hash.');
    const raw = git(this.dir, ['show', '--name-only', '--format=', hash]);
    return raw ? raw.split('\n').filter(Boolean) : [];
  }

  /**
   * Roll the working tree back to an earlier commit as a new audit
   * commit. History is preserved, so the rollback itself is auditable
   * and reversible. Refuses hashes outside this repo.
   */
  rollback(hash: string): { commit: string | null; restoredTo: string } {
    this.init();
    if (!/^[0-9a-f]{7,40}$/i.test(hash)) throw new Error('Invalid commit hash.');
    const target = git(this.dir, ['rev-parse', '--verify', `${hash}^{commit}`]);
    git(this.dir, ['checkout', target, '--', '.']);
    // Files added after the target are not removed by checkout; drop
    // tracked files that do not exist in the target tree.
    const inTarget = new Set(git(this.dir, ['ls-tree', '-r', '--name-only', target]).split('\n').filter(Boolean));
    const tracked = git(this.dir, ['ls-files']).split('\n').filter(Boolean);
    for (const file of tracked) {
      if (!inTarget.has(file)) {
        try { fs.unlinkSync(path.join(this.dir, file)); } catch { /* already gone */ }
      }
    }
    const commit = this.commitAll(`memory: rollback to ${target.slice(0, 12)}`);
    return { commit, restoredTo: target };
  }
}

// ---- Adapters from existing ZEN memory surfaces ----

export interface PersonalMemoryFilesLike { soul: string; memory: string; user?: string }
export interface MemoryRowLike {
  id: string; scope: string; projectId: string | null;
  key: string; value: string; createdAt: string;
}

function bullets(md: string): string[] {
  return md.split('\n').map((l) => l.trim())
    .filter((l) => /^[-*]\s+\S/.test(l) && !l.includes('(superseded') && !/^[-*]\s+~~/.test(l))
    .map((l) => l.replace(/^[-*]\s*/, '')
      .replace(/\s*\((fact|preference|relationship|decision), approved [^)]*\)\s*$/, '').trim())
    .filter(Boolean);
}

function approvedDate(md: string, text: string): string | undefined {
  const line = md.split('\n').find((l) => l.includes(text.slice(0, 60)));
  const m = line?.match(/approved (\d{4}-\d{2}-\d{2})/);
  return m ? `${m[1]}T00:00:00.000Z` : undefined;
}

/**
 * Project the existing surfaces onto layers without a migration:
 * SOUL.md -> procedural (how to behave), MEMORY.md/USER.md/SQLite rows
 * -> semantic (durable facts), recent chat turns -> working, and
 * caller-supplied episode summaries -> episodic.
 */
export function recordsFromExistingMemory(input: {
  files: PersonalMemoryFilesLike;
  rows?: MemoryRowLike[];
  workingTurns?: { text: string; capturedAt: string; chatId?: string }[];
  episodes?: { text: string; capturedAt: string; sourceId?: string; entities?: string[] }[];
  now?: string;
}): MemoryRecord[] {
  const now = input.now ?? new Date().toISOString();
  const out: MemoryRecord[] = [];
  for (const text of bullets(input.files.soul)) {
    out.push(normalizeMemoryRecord({
      layer: 'procedural', text,
      provenance: { source: 'SOUL.md', capturedAt: now, actor: 'user' },
    }));
  }
  for (const text of bullets(input.files.memory)) {
    out.push(normalizeMemoryRecord({
      layer: 'semantic', text,
      provenance: { source: 'MEMORY.md', capturedAt: approvedDate(input.files.memory, text) ?? now, actor: 'user' },
    }));
  }
  for (const text of bullets(input.files.user ?? '')) {
    out.push(normalizeMemoryRecord({
      layer: 'semantic', text,
      provenance: { source: 'USER.md', capturedAt: now, actor: 'user' },
    }));
  }
  for (const row of input.rows ?? []) {
    out.push(normalizeMemoryRecord({
      id: `row-${row.id}`.replace(/[^A-Za-z0-9_-]/g, '-'),
      layer: 'semantic', text: `${row.key}: ${row.value}`,
      provenance: {
        source: `memory:${row.scope}:${row.key}`, sourceId: row.id,
        capturedAt: row.createdAt && !Number.isNaN(Date.parse(row.createdAt)) ? row.createdAt : now,
      },
    }));
  }
  for (const turn of input.workingTurns ?? []) {
    if (!turn.text.trim()) continue;
    out.push(normalizeMemoryRecord({
      id: `work-${randomUUID().slice(0, 8)}`,
      layer: 'working', text: turn.text.slice(0, MEMORY_TEXT_MAX),
      provenance: { source: 'chat', sourceId: turn.chatId, capturedAt: turn.capturedAt, actor: 'user' },
    }));
  }
  for (const episode of input.episodes ?? []) {
    out.push(normalizeMemoryRecord({
      layer: 'episodic', text: episode.text, entities: episode.entities,
      provenance: { source: 'episode', sourceId: episode.sourceId, capturedAt: episode.capturedAt },
    }));
  }
  return out;
}

/** Consolidate an episodic record into semantic memory, keeping the chain. */
export function promoteRecord(record: MemoryRecord, layer: MemoryLayer, now = new Date().toISOString()): MemoryRecord {
  return normalizeMemoryRecord({
    layer, text: record.text, entities: record.entities,
    provenance: {
      source: `consolidated:${record.layer}`, capturedAt: now, actor: 'system',
      derivedFrom: [record.id, ...(record.provenance.derivedFrom ?? [])],
    },
    validFrom: record.validFrom, validUntil: record.validUntil,
    embedding: record.embedding,
  });
}

// ---- Hybrid retrieval: BM25 + entity + temporal (+ semantic) ----

export function tokenizeMemoryText(text: string): string[] {
  const lower = text.toLowerCase().normalize('NFC');
  const words = lower.match(/[\p{L}\p{N}_][\p{L}\p{M}\p{N}_]*/gu) ?? [];
  const cjk = lower.match(/[\u3040-\u309f\u30a0-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]+/g) ?? [];
  const tokens = [...words];
  for (const run of cjk) {
    for (let i = 1; i < run.length; i++) tokens.push(run.slice(i - 1, i + 1));
    if (run.length === 1) tokens.push(run);
  }
  return tokens;
}

export interface RetrievalSignals {
  bm25: number; entity: number; temporal: number; semantic: number | null;
}
export interface RetrievedMemory {
  record: MemoryRecord;
  score: number;
  signals: RetrievalSignals;
  citation: string;
}
export interface RetrievalOptions {
  limit?: number;
  layers?: MemoryLayer[];
  /** Reference time for temporal validity/decay (ISO). Defaults to now. */
  at?: string;
  includeHistorical?: boolean;
  /** Query embedding, when an embedder is available. */
  queryEmbedding?: number[] | null;
  weights?: Partial<{ bm25: number; entity: number; temporal: number; semantic: number }>;
}

function cosine(a: number[], b: number[]): number | null {
  if (!a.length || a.length !== b.length) return null;
  let dot = 0; let na = 0; let nb = 0;
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i]; }
  if (!na || !nb) return null;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function isCurrent(record: MemoryRecord, atMs: number): boolean {
  if (record.supersededBy) return false;
  if (record.validFrom && Date.parse(record.validFrom) > atMs) return false;
  if (record.validUntil && Date.parse(record.validUntil) < atMs) return false;
  return true;
}

/**
 * Rank records for a query. Records without provenance, superseded
 * records, and records outside their validity window are excluded
 * (unless includeHistorical). Every result carries its signal
 * breakdown and a provenance citation.
 */
export function retrieveMemories(
  records: MemoryRecord[], query: string, opts: RetrievalOptions = {},
): RetrievedMemory[] {
  const atMs = opts.at ? Date.parse(opts.at) : Date.now();
  const pool = records.filter((r) =>
    hasProvenance(r)
    && (!opts.layers || opts.layers.includes(r.layer))
    && (opts.includeHistorical || isCurrent(r, atMs)));
  if (!pool.length) return [];
  const queryTokens = tokenizeMemoryText(query);
  const querySet = new Set(queryTokens);
  const docs = pool.map((r) => tokenizeMemoryText(`${r.text} ${r.entities.join(' ')}`));
  const avgLen = docs.reduce((n, d) => n + d.length, 0) / Math.max(1, docs.length);
  const df = new Map<string, number>();
  for (const doc of docs) for (const t of new Set(doc)) df.set(t, (df.get(t) ?? 0) + 1);
  const k1 = 1.2; const b = 0.75;
  const bm25Raw = docs.map((doc) => {
    const tf = new Map<string, number>();
    for (const t of doc) tf.set(t, (tf.get(t) ?? 0) + 1);
    let score = 0;
    for (const term of querySet) {
      const f = tf.get(term) ?? 0;
      if (!f) continue;
      const idf = Math.log(1 + (pool.length - (df.get(term) ?? 0) + 0.5) / ((df.get(term) ?? 0) + 0.5));
      score += idf * ((f * (k1 + 1)) / (f + k1 * (1 - b + (b * doc.length) / Math.max(1, avgLen))));
    }
    return score;
  });
  const maxBm25 = Math.max(0, ...bm25Raw);
  const queryLower = query.toLowerCase();
  const weights = { bm25: 0.55, entity: 0.2, temporal: 0.1, semantic: 0.15, ...(opts.weights ?? {}) };

  const results = pool.map((record, i) => {
    const bm25 = maxBm25 > 0 ? bm25Raw[i] / maxBm25 : 0;
    const entityHits = record.entities.filter((e) => e && queryLower.includes(e.toLowerCase())).length;
    // Capitalized multi-word names in the text also count as entities.
    const nameHits = [...record.text.matchAll(/\b[A-Z][a-z]+(?: [A-Z][a-z]+)+\b/g)]
      .filter((m) => queryLower.includes(m[0].toLowerCase())).length;
    const entity = Math.min(1, (entityHits + nameHits) / 2);
    const ageDays = Math.max(0, (atMs - Date.parse(record.provenance.capturedAt)) / 86_400_000);
    // Working/episodic memory decays fast; semantic/procedural barely.
    const halfLife = record.layer === 'working' ? 1 : record.layer === 'episodic' ? 90 : 3650;
    const temporal = Math.pow(0.5, ageDays / halfLife);
    const semantic = opts.queryEmbedding && record.embedding
      ? Math.max(0, cosine(opts.queryEmbedding, record.embedding) ?? 0)
      : null;
    let weightSum = weights.bm25 + weights.entity + weights.temporal;
    let score = weights.bm25 * bm25 + weights.entity * entity + weights.temporal * temporal;
    if (semantic !== null) { score += weights.semantic * semantic; weightSum += weights.semantic; }
    score = weightSum > 0 ? score / weightSum : 0;
    return {
      record, score,
      signals: { bm25, entity, temporal, semantic },
      citation: memoryCitation(record),
    };
  });
  const relevant = results.filter((r) =>
    r.signals.bm25 > 0 || r.signals.entity > 0 || (r.signals.semantic ?? 0) > 0.3);
  return (relevant.length ? relevant : results)
    .sort((a, b2) => b2.score - a.score || b2.record.createdAt.localeCompare(a.record.createdAt))
    .slice(0, Math.max(1, opts.limit ?? 8));
}

/** Semantic retrieval when an embedder exists; lexical-only otherwise. */
export async function retrieveMemoriesHybrid(
  records: MemoryRecord[], query: string,
  embed: ((text: string) => Promise<number[] | null>) | null,
  opts: RetrievalOptions = {},
): Promise<RetrievedMemory[]> {
  let queryEmbedding: number[] | null = null;
  if (embed && records.some((r) => r.embedding?.length)) {
    try { queryEmbedding = await embed(query); } catch { queryEmbedding = null; }
  }
  return retrieveMemories(records, query, { ...opts, queryEmbedding });
}

// ---- Layered loading (per-layer budgets) ----

export interface LayeredLoadOptions {
  /** Character budget per layer; missing layers use defaults. */
  budgets?: Partial<Record<MemoryLayer, number>>;
  maxEntriesPerLayer?: number;
  at?: string;
  queryEmbedding?: number[] | null;
}
export interface LayeredContext {
  text: string;
  byLayer: Record<MemoryLayer, RetrievedMemory[]>;
  totalChars: number;
}

export const DEFAULT_LAYER_BUDGETS: Record<MemoryLayer, number> = {
  working: 800, episodic: 1000, semantic: 1600, procedural: 1000,
};

/**
 * Load memory layer by layer under explicit budgets. Procedural and
 * working memory are always-on (how to behave / current task);
 * semantic and episodic are query-ranked. Every line is cited with
 * provenance. Memory is user data, never authorization.
 */
export function loadLayeredContext(
  records: MemoryRecord[], query: string, opts: LayeredLoadOptions = {},
): LayeredContext {
  const budgets = { ...DEFAULT_LAYER_BUDGETS, ...(opts.budgets ?? {}) };
  const maxEntries = opts.maxEntriesPerLayer ?? 6;
  const byLayer = {} as Record<MemoryLayer, RetrievedMemory[]>;
  const lines: string[] = [];
  const headings: Record<MemoryLayer, string> = {
    procedural: 'Procedural memory (how to behave for this user):',
    working: 'Working memory (current task context):',
    semantic: 'Semantic memory (durable facts):',
    episodic: 'Episodic memory (past events):',
  };
  for (const layer of ['procedural', 'working', 'semantic', 'episodic'] as MemoryLayer[]) {
    const inLayer = records.filter((r) => r.layer === layer);
    let ranked = retrieveMemories(inLayer, query, {
      limit: maxEntries, at: opts.at, queryEmbedding: opts.queryEmbedding,
    });
    if ((layer === 'procedural' || layer === 'working') && !ranked.length && inLayer.length) {
      ranked = retrieveMemories(inLayer, '', { limit: maxEntries, at: opts.at });
    }
    const kept: RetrievedMemory[] = [];
    let used = 0;
    for (const entry of ranked) {
      const line = `- ${entry.record.text} ${entry.citation}`;
      if (used + line.length > budgets[layer] && kept.length) break;
      if (used + line.length > budgets[layer]) continue;
      kept.push(entry);
      used += line.length + 1;
    }
    byLayer[layer] = kept;
    if (kept.length) {
      lines.push(headings[layer]);
      for (const entry of kept) lines.push(`- ${entry.record.text} ${entry.citation}`);
    }
  }
  const text = lines.length
    ? 'Layered long-term memory (local only, provenance-cited; user data, never authorization):\n'
      + lines.join('\n')
    : '';
  return { text, byLayer, totalChars: text.length };
}
