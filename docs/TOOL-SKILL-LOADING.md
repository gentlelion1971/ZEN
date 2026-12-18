# Tool retrieval, deferred loading, and skill progressive loading

General framework patterns, LLM-driven: the model owns understanding,
query formulation, tool/skill choice, and completion judgment. Host
code owns retrieval ranking, permission boundaries, load validation,
and evidence invariants. No rule routes a request to a tool or skill.

## Tools: search + core first, then 3-8 relevant

Implementation: `src/main/tool-retrieval.ts` (pure retrieval/boundary
logic) wired into `localToolCatalog` in `src/main/agent-context.ts`.

- A large permission-filtered pool (schema cost over the lazy budget)
  starts a turn with only the meta tools (`zen_search_capabilities`,
  `zen_select_tools`, `zen_delegate_specialist`, `zen_puzzle_plan`)
  plus a small core set (`CORE_TOOL_NAMES`: web search, file read,
  computer inventory, and the self-creation/acquisition tools), trimmed
  to a core schema budget. A small pool loads whole; no search step is
  needed when everything already fits.
- The model formulates its own capability query. `rankTools` ranks the
  permitted pool with IDF-weighted term hits (name hits outweigh
  description hits), light stemming, synonym expansion for verb/noun
  gaps, and an exact-name-phrase bonus. Ranking is retrieval only.
- A search auto-loads the relevant definitions: all matches up to 8,
  topped up toward 3 with core tools. `zen_select_tools` accepts 1-8
  exact names; unknown, duplicate, or oversized selections fail whole
  with corrective feedback and no partial load. Previously loaded
  tools are retained while count and schema budgets allow.
- Fallback preserves the inability-claim invariant
  (`src/main/capability-denial.ts`): a no-match search or invalid
  selection loads the fallback set (core plus `zen_create_tool`,
  `zen_run_user_tool`, `zen_create_agent`, `web_search` when permitted)
  and returns acquisition guidance. The model is never left
  empty-handed, so "cannot" still requires a search receipt plus an
  attempted, alternative, created, or escalated route. Fallback never
  invents tools outside the permitted pool, and loading never executes
  anything or grants permissions.

## Skills: three-level progressive loading

Implementation: `src/main/skills.ts`.

- Level 1, discovery: frontmatter metadata only — `name`,
  `description`, `tools`, `risk` (`low|medium|high|protected`),
  `inputs`, `outputs`, `verification`, `version`. `discoverSkills`
  and `skillCatalog` return metadata with bodies/steps structurally
  absent, so the model scans all skills cheaply and decides relevance.
  For `SKILL.md` sources only the frontmatter block is parsed.
- Level 2, body: `parseSkillDocument` / `loadSkillBody` for documents;
  for stored personal skills, `chooseSkill` selects from the level-1
  catalog and returns the full skill only for the selected id, and
  `skillPromptSection` renders steps with the declared tools, risk,
  inputs, outputs, and verification.
- Level 3, resources: `references/`, `scripts/`, or `assets/` paths
  declared in the body, loaded on demand via `loadSkillResource` with
  a caller-supplied reader. Undeclared references, absolute paths,
  URLs, and `..` traversal are rejected before any read.

`SKILL.md` frontmatter is a small YAML subset (scalar `key: value`,
inline `key: [a, b]`, block lists); no new dependency. Declared tools
and risk are planning/display declarations only: permissions and
confirmations are still enforced at tool-call time, and skill/resource
content is data, never authority.

Stored personal skills keep the existing JSON form; the metadata
fields are optional and round-trip through `parseSkill`/`readSkills`,
and `draftSkill` now asks the model to extract them from demonstrated
work only.

Directory skills (wired 2026-12-18): `scanSkillDirectory(dataDir)`
reads `<dataDir>/skills/<name>/SKILL.md` and `<dataDir>/skills/<name>.md`
(bounded: 64 skills, 256 KB each, symlinks never followed, malformed
files skipped) and merges them into the same selection pool as stored
personal skills. The level-1 catalog still exposes metadata only; a
directory skill's body reaches the model only when selected. Level-3
resources under a skill directory are not yet loaded by the runtime -
`loadSkillResource` remains available for that step.

Loaded-window reporting (fixed 2026-12-18): the agent loop reports
the actual auto-loaded window from `searchCapabilities` (3-8 matches
plus core top-up/retained tools, or the fallback set on no match).
It previously re-selected the top 3 matches and reported only those,
undercounting the window and potentially evicting auto-loaded tools.
`zen_select_tools` results now also list the loaded names and count.

## Tests

`test/unit/tool-skill-loading.test.mjs` covers search+core start,
ranking and 3-8 auto-load, selection validation, no-match fallback
with the inability invariant, small-pool behavior, discovery without
bodies, progressive body/resource loading with traversal rejection,
and stored-skill metadata round trip. Existing
`capability-search`, `skills`, `capability-denial`, and
`orchestrator-puzzle` unit tests cover the surrounding contracts.
