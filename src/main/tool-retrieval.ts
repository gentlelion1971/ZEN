// Tool retrieval and deferred (lazy) loading.
//
// Pattern (general framework, LLM-driven): the model starts a turn with
// only the capability-search tool plus a small core set, formulates its
// own search query, and the host loads the 3-8 most relevant permitted
// tool definitions for the next step. Host code here is retrieval and
// boundary validation only: it never routes a request to a tool, never
// widens the permission-filtered pool, and never executes anything.
// The model still decides which loaded tool to call, with what
// arguments, and whether the result completes the task.
//
// Fallback invariant: a search with no match, or an invalid selection,
// must never leave the model empty-handed in a way that invites an
// unsupported "I cannot" finish. The fallback load set (core tools plus
// the self-creation / acquisition tools, when permitted) is loaded
// instead, so the model can try an alternative route, create the
// missing tool or agent, or escalate with what it tried. That keeps the
// inability-claim invariant (capability-denial.ts) satisfiable: search
// receipt alone is not enough, an attempted/created/escalated route is
// also required, and this module guarantees such a route is loaded.

export interface ToolDefLike {
  type: string;
  function: {
    name: string;
    description?: string;
    parameters?: unknown;
  };
}

/** Always loaded first (when permitted) alongside capability search.
 *  Kept small and read-mostly, plus the acquisition tools so a missing
 *  capability can be created instead of claimed impossible. Order is
 *  priority order when the core schema budget trims the set. */
export const CORE_TOOL_NAMES: readonly string[] = [
  // Bound-subject tools first: when long supplied text is bound as a
  // source artifact, its read/translate tools must be visible for
  // the LLM to associate pieces with them (owner retest 2026-12-18:
  // model read chunks, never saw zen_translate_source, invented a
  // PDF deliverable instead). Small schemas, present only when the
  // pool carries them.
  'zen_source_info',
  'zen_source_read',
  'zen_translate_source',
  'web_search',
  'file_read',
  'computer_inventory',
  'zen_create_tool',
  'zen_create_agent',
  'zen_run_user_tool',
  'web_lookup',
  'file_list',
];

/** Tools that let the model acquire a missing capability itself. */
export const ACQUISITION_TOOL_NAMES: readonly string[] = [
  'zen_create_tool',
  'zen_run_user_tool',
  'zen_create_agent',
  'web_search',
];

export const MIN_LOADED_TOOLS = 3;
export const MAX_LOADED_TOOLS = 8;

const STOPWORDS = new Set([
  'a', 'an', 'the', 'to', 'for', 'of', 'on', 'in', 'with', 'and', 'or',
  'me', 'my', 'please', 'can', 'you', 'i', 'it', 'this', 'that', 'do',
  'does', 'how', 'what', 'is', 'are', 'be', 'use', 'using', 'need',
  'want', 'get', 'make', 'show', 'give', 'find',
]);

// Retrieval-only synonym expansion: bridges verb/noun gaps between the
// model's query words and tool descriptions ("draw" -> image tools).
// This ranks candidates; it never decides the action.
const SYNONYMS: Record<string, string[]> = {
  draw: ['image', 'picture', 'generate'],
  paint: ['image', 'picture', 'generate'],
  sketch: ['image', 'picture', 'generate'],
  illustrate: ['image', 'picture', 'generate'],
  picture: ['image', 'generate'],
  photo: ['image', 'generate'],
  image: ['picture', 'generate'],
  artwork: ['image', 'picture'],
  portrait: ['image', 'picture'],
  schedule: ['reminder', 'calendar', 'job'],
  remind: ['reminder', 'calendar'],
  mail: ['email', 'inbox'],
  inbox: ['email'],
  disk: ['storage', 'inventory'],
  ram: ['memory', 'inventory'],
  cpu: ['processor', 'inventory'],
  weather: ['forecast', 'temperature'],
  price: ['prices', 'compare', 'shopping'],
  buy: ['shopping', 'prices', 'compare'],
  chart: ['plot', 'graph', 'data'],
  graph: ['plot', 'chart', 'data'],
  document: ['file', 'pdf', 'docx'],
  spreadsheet: ['xlsx', 'sheet', 'file'],
  meeting: ['calendar', 'event'],
  appointment: ['calendar', 'event'],
};

export function tokenize(text: string): string[] {
  const spaced = text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase();
  return spaced.match(/[a-z0-9]+/g) ?? [];
}

/** Light suffix stem so "reminders" matches "reminder", "scheduling"
 *  matches "schedule"-family terms, without a stemming dependency. */
export function stem(term: string): string {
  if (term.length > 5 && term.endsWith('ing')) return term.slice(0, -3);
  if (term.length > 4 && term.endsWith('ed')) return term.slice(0, -2);
  if (term.length > 4 && term.endsWith('es')) return term.slice(0, -2);
  if (term.length > 3 && term.endsWith('s')) return term.slice(0, -1);
  return term;
}

function expandQuery(query: unknown): string[] {
  const raw = tokenize(String(query ?? '')).filter((t) => !STOPWORDS.has(t));
  const terms = new Set<string>();
  for (const term of raw) {
    terms.add(term);
    terms.add(stem(term));
    for (const synonym of SYNONYMS[term] ?? SYNONYMS[stem(term)] ?? []) {
      terms.add(synonym);
      terms.add(stem(synonym));
    }
  }
  return [...terms];
}

export interface RankedTool {
  name: string;
  description: string;
  score: number;
}

/** Rank the permitted pool against a model-formulated query.
 *  IDF-weighted term hits; name hits outweigh description hits; an
 *  exact name phrase in the query is a strong signal. Deterministic:
 *  ties keep registry order. Returns at most `limit` matches. */
export function rankTools(
  allowed: readonly ToolDefLike[],
  query: unknown,
  limit: number = MAX_LOADED_TOOLS,
): RankedTool[] {
  const terms = expandQuery(query);
  if (!terms.length || !allowed.length) return [];
  const docs = allowed.map((tool, index) => {
    const nameWords = tokenize(tool.function.name);
    const descWords = tokenize(tool.function.description ?? '');
    return {
      index,
      name: tool.function.name,
      description: tool.function.description ?? '',
      nameSet: new Set(nameWords.flatMap((w) => [w, stem(w)])),
      descSet: new Set(descWords.flatMap((w) => [w, stem(w)])),
      namePhrase: nameWords.join(' '),
    };
  });
  // Inverse document frequency: a term appearing in half the pool
  // ("file", "zen") discriminates far less than a rare one ("invoice").
  const idf = new Map<string, number>();
  for (const term of terms) {
    const df = docs.reduce(
      (n, d) => n + (d.nameSet.has(term) || d.descSet.has(term) ? 1 : 0), 0);
    idf.set(term, df ? Math.log(1 + docs.length / df) : 0);
  }
  const queryPhrase = tokenize(String(query ?? '')).join(' ');
  return docs
    .map((doc) => {
      let score = 0;
      for (const term of terms) {
        const weight = idf.get(term) ?? 0;
        if (!weight) continue;
        if (doc.nameSet.has(term)) score += 3 * weight;
        else if (doc.descSet.has(term)) score += weight;
      }
      if (doc.namePhrase.length > 3 && queryPhrase.includes(doc.namePhrase)) {
        score += 6;
      }
      return { name: doc.name, description: doc.description, score, index: doc.index };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .slice(0, Math.max(1, limit))
    .map(({ name, description, score }) => ({ name, description, score }));
}

/** Core tools present in the permitted pool, priority order, trimmed
 *  to a schema-cost budget so the first step stays light. At least the
 *  first present core tool is always kept. */
export function coreTools<T extends ToolDefLike>(
  allowed: readonly T[],
  schemaCost: (tools: T[]) => number,
  budget: number,
): T[] {
  const byName = new Map(allowed.map((t) => [t.function.name, t]));
  const picked: T[] = [];
  for (const name of CORE_TOOL_NAMES) {
    const tool = byName.get(name);
    if (!tool) continue;
    if (picked.length && schemaCost([...picked, tool]) > budget) continue;
    picked.push(tool);
  }
  return picked;
}

/** Fallback load set for a no-match search or invalid selection: core
 *  plus acquisition tools that are permitted, so an alternative /
 *  create / escalate route is always loaded. Never invents tools that
 *  are not in the permitted pool. */
export function fallbackTools<T extends ToolDefLike>(allowed: readonly T[]): T[] {
  const byName = new Map(allowed.map((t) => [t.function.name, t]));
  const names = [...new Set([...ACQUISITION_TOOL_NAMES, ...CORE_TOOL_NAMES])];
  return names.map((n) => byName.get(n)).filter((t): t is T => !!t)
    .slice(0, MAX_LOADED_TOOLS);
}

export interface SelectionResult<T extends ToolDefLike> {
  ok: boolean;
  tools: T[];
  unknown: string[];
}

/** Validate a model selection of 1..MAX_LOADED_TOOLS exact tool names
 *  against the permitted pool. Any unknown, duplicate, or oversized
 *  selection fails whole (no partial load, no execution); the caller
 *  loads the fallback set and returns corrective feedback. */
export function validateSelection<T extends ToolDefLike>(
  names: unknown,
  byName: ReadonlyMap<string, T>,
): SelectionResult<T> {
  if (!Array.isArray(names) || !names.length || names.length > MAX_LOADED_TOOLS ||
      !names.every((n) => typeof n === 'string')) {
    return { ok: false, tools: [], unknown: [] };
  }
  const unique = [...new Set(names as string[])];
  const unknown = unique.filter((n) => !byName.has(n));
  if (unknown.length || unique.length !== names.length) {
    return { ok: false, tools: [], unknown };
  }
  return { ok: true, tools: unique.map((n) => byName.get(n)!), unknown: [] };
}

/** How many relevant definitions a search loads: all matches up to the
 *  cap, topped up toward the minimum from the core set by the caller. */
export function loadCount(matchCount: number): number {
  return Math.min(MAX_LOADED_TOOLS, Math.max(0, matchCount));
}
