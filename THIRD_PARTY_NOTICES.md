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

ZEN integrates [@modelcontextprotocol/sdk v1.29.0](https://github.com/modelcontextprotocol/typescript-sdk/tree/v1.29.0) under MIT (upstream copyright and license are distributed with the npm package). The SDK supplies the client/server stdio transport and protocol handling. Node >=18 is supported; the pinned pilot passed Node 22 on hosted Windows. The candidate lockfile uses npm integrity-bearing records from the published SDK dependency graph; the SDK tarball integrity agrees across two independent consumer lockfiles, and its declared dependencies match the upstream tag. The selected transitive records come from StephenSHorton/wc3-forge mcp/package-lock.json blob 60491e65002a4a5265429e1a6ab189b60dac61aa. Full npm ci and vulnerability/license review of the combined lock remain mandatory before shipping; this is not an assertion of completed audit. No remote transport or automatic package installation is enabled.
