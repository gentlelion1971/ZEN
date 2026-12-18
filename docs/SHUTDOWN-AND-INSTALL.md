# Shutdown and installation process contract

Owner report (2026-12-18): four `Electron` processes were running during
installation after "stopping" ZEN; clarification the same day: they
started during/after installation completed, before the owner launched
ZEN. Both orderings are defects and both are fixed below.

## What the four processes are

Electron always runs as a process family: main, renderer, GPU, and
utility/network helpers, all sharing one executable path. Four processes
is the normal family, not four copies of ZEN.

Closing the ZEN window does **not** stop that family when background
running (tray) is on — the window hides to the system tray so scheduled
jobs keep firing. Only **Quit ZEN** in the tray menu (or turning
background running off and closing) stops the family. ZEN now shows a
one-time notification when a close only hides to the tray, saying so and
naming the Quit action.

## Quit is bounded and complete

`before-quit` runs a named shutdown drain (`src/main/shutdown.ts`):
browser processes, remote/phone server, MCP tools, resource leases,
mailbox lane, scheduler, WeChat channel, OCR worker, voice sidecar,
image sidecar, and chat settlements are awaited in parallel by name,
with a 10-second hard deadline. A hung adapter is logged by name and
quit proceeds anyway — it can never keep the Electron family alive.
Browser close and remote-server close are awaited to real process/listener
exit (keep-alive connections are dropped), not fire-and-forget.

Ollama is user-owned. It is never a shutdown step and is never killed by
quit or by the installer, even if ZEN started it.

## Installation stops ZEN first, then verifies

The source installer (`scripts/install-manager.mjs`) now, on every
platform including Windows:

1. **Preflight, before staging/building:** if an existing installation is
   running, request a graceful maintenance quit (authenticated
   quit-request handshake; an idle tray instance quits itself). Only
   after the grace period does the approved Windows force fallback run.
   Installation does not begin staging until zero installed-ZEN
   processes remain, and the log says so.
2. **Process identity is exact:** a source install is
   `node_modules/electron/dist/electron.exe` under the destination, a
   packaged install is `ZEN.exe` in the destination root. Matching is
   exact executable path in the same logon session — never name-only or
   command-line substrings — so another installation, an editor, or
   Ollama can never be matched.
3. **Force-close includes owned descendants** (browser, Python sidecars,
   MCP helpers) found by parent chain from the exact-path roots, deepest
   first, so nothing is orphaned. The Ollama subtree is explicitly
   excluded.
4. **Re-check before commit:** immediately before replacing files, the
   shutdown check runs again in case ZEN was relaunched (tray,
   scheduler, startup) while staging ran.

Previously on Windows the shutdown request was deferred until after
staging, build, and model setup, so a tray-hidden ZEN family stayed
visible in Task Manager through most of the installation even though it
did not block staging (staging is a separate directory) and would have
been stopped before file replacement. That ordering is the defect this
contract removes.

The NSIS packaged installer keeps electron-builder's own running-app
check for `ZEN.exe`; the source installer above is the path that also
handles tray-hidden source installations.

## Evidence

- `test/unit/shutdown.test.mjs`: parallel named steps, failure reporting,
  hung step cannot block quit past the deadline.
- `test/maintenance/installer.test.mjs`: executable-path identity for
  source and packaged installs; Windows-only live test closes only the
  intended runtime (existing).
- Packaged GUI validation ends with a graceful-quit check: closing the
  window exits the whole Electron process group with no SIGKILL.

Physical Windows verification still required: tray-hidden ZEN + run
INSTALL-ZEN, confirm the four Electron processes disappear before
staging begins and Task Manager shows none during installation.


## No Electron before the user launches ZEN

Audit of every Electron spawn reachable from installation:

| Spawn | Command line | Lifetime |
|---|---|---|
| Post-install auto-launch (removed as default) | Parent: installer `node scripts/install-manager.mjs`. Child: `<dest>\node_modules\electron\dist\electron.exe <dest>`, detached. Helpers: same exe with `--type=renderer`, `--type=gpu-process`, `--type=utility` | **Resident full ZEN family (the 4 processes) started before the user launched anything** |
| NSIS `runAfterFinish` (now `false`) | `<install>\ZEN.exe` plus the same helper types | Resident packaged ZEN after setup |
| Electron version probe | `electron.exe -e "console.log(process.versions.electron)"` with `ELECTRON_RUN_AS_NODE=1`, synchronous | Single process, exits before staging continues |
| SQLite ABI probe | `electron.exe -e "require('better-sqlite3')..."` with `ELECTRON_RUN_AS_NODE=1`, awaited | Single process, exits before commit |
| Acceptance tests | Node test runner (`process.execPath`), awaited | No Electron GUI family; exits before commit |
| Ollama start (only when provisioning) | `ollama.exe serve`, detached | Resident by design, explicitly not Electron; user-owned, never killed |
| Start with Windows login item | Only if the user enabled it in Settings; fires at Windows login, not at install | User-chosen |

Fix: launching after install is explicit opt-in only
(`--launch` / `INSTALL-ZEN.ps1 -Launch`; `--no-launch` remains accepted
and wins). By default the installer finishes, verifies zero
installed-ZEN processes remain (stopping anything relaunched during
staging the approved way), logs that ZEN was not started, and leaves
launching to the user's shortcut click. The completion dialog says the
same.
