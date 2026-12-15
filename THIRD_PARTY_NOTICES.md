# Third-party notices

## OpenClaw

Copyright (c) 2026 OpenClaw Foundation. Distributed under the [MIT license](src/main/vendor/openclaw/LICENSE).

ZEN redistributes [bounded-line-framer.ts](https://github.com/openclaw/openclaw/blob/1228732d682ee9c687e4914be6842e21d7a4ab97/src/process/bounded-line-framer.ts) unchanged at `src/main/vendor/openclaw/bounded-line-framer.ts`. The source Git blob is `e2395772f795cd0597b854c478f9f1cfb69bb5ea`. The complete upstream license is retained alongside it. The module uses Node.js Buffer and has no package dependencies.

## Design references

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87) informed the subprocess boundary. No DeepSeek Harness source or package is distributed by this integration.

See [upstream inventory](docs/UPSTREAM-INTEGRATION.md) for the integration sites and evaluation. These entries cover the two reviewed projects only. The rest of the application and its binary dependencies still need a distribution audit.

## DeepSeek Harness

Copyright (c) 2026 DeepSeek. The [MIT license](src/main/vendor/deepseek/LICENSE) accompanies the adapted [turn driver](src/main/vendor/deepseek/turn.ts). Source [ReactLoopAgent.turn](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts). ZEN replaces the Cordis inbox and session dependencies with callbacks and adds a hard step budget.

## Model Context Protocol TypeScript SDK

ZEN integrates [@modelcontextprotocol/sdk 1.32.2](https://github.com/modelcontextprotocol/typescript-sdk/tree/1.32.2) under MIT (upstream copyright and license are distributed with the npm package). The SDK supplies the client/server stdio transport and protocol handling. Node >=18 is supported. The previous 1.29.0 pilot passed on hosted Windows; it is not the production pin. 1.32.2 was selected because it includes the 1.32.0 fixes for [cross-origin credential forwarding](https://github.com/advisories/GHSA-6prh-2h8m-c8cw) and [experimental task scope](https://github.com/advisories/GHSA-22jm-h49p-29qw). Neither HTTP/OAuth nor experimental tasks are enabled here. The candidate lockfile uses integrity-bearing npm records: the SDK integrity agrees across orkastery/orkastery and Grey-Iris/easy-notion-mcp consumer locks, and declared dependencies match upstream tag 1.32.2. The selected transitive records come from orkastery/orkastery core/package-lock.json blob a5a7e6270e44c96ba77a8268ff623bfcacf78d0a; the remapped dependency graph was checked against the source graph and preserves existing ZEN package records. Full npm ci, registry integrity verification and vulnerability/license review of the combined lock remain mandatory before shipping; this is not an assertion of completed audit. No automatic package installation is enabled.
