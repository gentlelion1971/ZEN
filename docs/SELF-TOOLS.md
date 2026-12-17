# Self-authored tools

When no capability matches a task, ZEN makes the tool itself instead of
giving up (owner direction, 2026-12-17).

## Flow

1. Model searches the capability registry (`zen_search_capabilities`).
2. No match: model calls `zen_create_tool` with a spec - name,
   description, JavaScript code `async (args, api) => result`, declared
   network hosts, risk, purpose, and fixture `testCases`.
3. Host static-scans the code: no process/filesystem/require/dynamic
   code, no credential-shaped access, every literal URL host declared.
4. Host runs the fixture tests in a sandbox (JS `vm` context with only
   an allowlisted `api.fetch`; Python as an isolated subprocess).
   Failure returns feedback; the model fixes its tool and retries.
5. Tool registers under `<dataDir>/user-tools/<name>/` with provenance
   (purpose, createdAt, scan, test results) and version history.
6. Model runs it in the same task with `zen_run_user_tool`; enabled
   tools also join the capability pool each turn as `user_<name>`.

## Autonomy tiers

- `read` data tools (weather, stock, lookup): autonomous, no user
  confirmation. Background fetch, answer/plot in chat, no browser.
- `write` / `external` / `delete` / `send` / `money` and all Python:
  saved pending; `zen_approve_user_tool` asks the user once.
- `zen_list_user_tools` / `zen_manage_user_tool`: list, disable,
  enable, delete. Same-name creation version-bumps, old versions kept.

## Example

Weather for ZIP 19066 with no weather capability installed: the model
creates `weather_lookup` declaring `api.open-meteo.com`, fixture-tests
it, registers it, and runs it - all in one task, no developer needed.
