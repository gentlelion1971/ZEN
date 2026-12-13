# ZEN development baseline

This source-only import starts from the OpenBuddy 0.2.57 application plus ZEN runtime integration. It is not a final release. The legacy package name, installer registration, data-directory identifiers and existing user-visible strings are retained until the product migration is tested.

The import excludes historical build and test logs, user-specific example addresses, generated media metadata, model weights, voice recordings/results, application databases, credentials and dependency caches. Example addresses and personal fixture paths were replaced with synthetic values; the privacy review is preliminary, not a formal secrets audit. Existing OCR language data is downloadable via the app's OCR setup. Preserve the Apache-2.0 baseline license and the OpenClaw MIT notice.

Local evidence: 121 legacy acceptance tests, 11 new runtime tests, and four legacy resident model tests passed; 121 TypeScript/TSX modules transpiled without syntax errors. The three new runtime modules passed targeted TypeScript checking. A full npm/Electron build and real desktop/model tests remain release gates.

The native process wrapper is integrated into all direct application child-process imports; the fast semantic front desk is local and tool-free, with full planning as fallback. The OpenClaw bounded line framer is integrated into the GUI Python service readiness protocol. A structured diagnostic tool reads ZEN's recent direct-child events without launching a command. No assumption is made that this eliminates console flashes from third-party descendants.
