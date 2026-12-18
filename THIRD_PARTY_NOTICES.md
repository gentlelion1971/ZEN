# Third-party notices

## OpenClaw

Copyright (c) 2026 OpenClaw Foundation. Distributed under the [MIT license](src/main/vendor/openclaw/LICENSE).

ZEN redistributes [bounded-line-framer.ts](https://github.com/openclaw/openclaw/blob/1228732d682ee9c687e4914be6842e21d7a4ab97/src/process/bounded-line-framer.ts) unchanged at `src/main/vendor/openclaw/bounded-line-framer.ts`. The source Git blob is `e2395772f795cd0597b854c478f9f1cfb69bb5ea`. The complete upstream license is retained alongside it. The module uses Node.js Buffer and has no package dependencies.

## Design references

[DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness/tree/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87) informed the subprocess boundary. No DeepSeek Harness source or package is distributed by this integration.

See [upstream inventory](docs/UPSTREAM-INTEGRATION.md) for the integration sites and evaluation. Direct npm dependencies and the transitive license census are recorded at the end of this file (audit 2026-12-17); re-run the census whenever the lockfile changes.

## DeepSeek Harness

Copyright (c) 2026 DeepSeek. The [MIT license](src/main/vendor/deepseek/LICENSE) accompanies the adapted [turn driver](src/main/vendor/deepseek/turn.ts). Source [ReactLoopAgent.turn](https://github.com/deepseek-ai/deepseek-harness/blob/bb6cdc38265d7e445b9ae6e18ff025cc918a9b87/packages/core/agent-loop/src/agent.ts). ZEN replaces the Cordis inbox and session dependencies with callbacks and adds a hard step budget.

## Model Context Protocol TypeScript SDK

ZEN integrates [@modelcontextprotocol/sdk 1.32.2](https://github.com/modelcontextprotocol/typescript-sdk/tree/1.32.2) under MIT (upstream copyright and license are distributed with the npm package). The SDK supplies the client/server stdio transport and protocol handling. Node >=18 is supported. The previous 1.29.0 pilot passed on hosted Windows; it is not the production pin. 1.32.2 was selected because it includes the 1.32.0 fixes for [cross-origin credential forwarding](https://github.com/advisories/GHSA-6prh-2h8m-c8cw) and [experimental task scope](https://github.com/advisories/GHSA-22jm-h49p-29qw). Neither HTTP/OAuth nor experimental tasks are enabled here. The candidate lockfile uses integrity-bearing npm records: the SDK integrity agrees across orkastery/orkastery and Grey-Iris/easy-notion-mcp consumer locks, and declared dependencies match upstream tag 1.32.2. The selected transitive records come from orkastery/orkastery core/package-lock.json blob a5a7e6270e44c96ba77a8268ff623bfcacf78d0a; the remapped dependency graph was checked against the source graph and preserves existing ZEN package records. License census of the combined lock was recorded 2026-12-17 (below); registry integrity is verified by npm ci in CI. Re-audit on any lockfile change. No automatic package installation is enabled.

## Direct npm dependencies (audit 2026-12-17)

Versions and licenses below are from `package-lock.json` at develop
`e04f8e6`. Each package's full license text ships inside the npm package in
the distributed application.

| Package | Version | License |
| --- | --- | --- |
| @modelcontextprotocol/sdk | 1.32.2 | MIT |
| @napi-rs/canvas (+ win32-x64-msvc) | 0.1.80 | MIT |
| better-sqlite3 | 12.11.1 | MIT |
| chart.js | 4.6.2 | MIT |
| docx | 9.16.0 | MIT |
| gifenc | 1.0.3 | MIT |
| imapflow | 1.7.8 | MIT |
| katex | 0.19.1 | MIT |
| mammoth | 1.13.0 | BSD-2-Clause |
| node-cron | 4.6.0 | ISC |
| omggif | 1.0.10 | MIT |
| nodemailer | 6.10.1 | MIT-0 |
| p-limit | 3.1.0 | MIT |
| pdf-parse | 2.4.5 | Apache-2.0 |
| playwright (incl. playwright-core MCP) | 1.65.1 | Apache-2.0 |
| qrcode | 1.5.4 | MIT |
| react / react-dom | 19.3.1 | MIT |
| react-markdown / rehype-katex / remark-gfm / remark-math | 10.1.0 / 7.0.1 / 4.0.1 / 6.0.0 | MIT |
| tesseract.js | 7.0.0 | Apache-2.0 |
| xlsx | 0.18.5 | Apache-2.0 |

Transitive census of the same lockfile (912 packages including dev):
MIT 715, ISC 96, Apache-2.0 34, BSD-3-Clause 27, BSD-2-Clause 13,
BlueOak-1.0.0 9, remainder permissive variants. Dual-licensed entries are
used under their permissive option: jszip (MIT OR GPL-3.0-or-later, runtime,
via docx/mammoth), @zone-eu/mailsplit (MIT OR EUPL-1.1+, runtime, via
imapflow). Dev-only entries not distributed: caniuse-lite (CC-BY-4.0),
dompurify (MPL-2.0 OR Apache-2.0), elkjs (EPL-2.0 OR GPL-3.0-or-later),
khroma (no license field in lockfile; dev-only transitive of mermaid).
Electron and electron-builder are devDependencies; the Electron runtime's
own Chromium/Node licenses ship with the packaged application.
