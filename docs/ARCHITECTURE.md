# ZEN architecture

The Electron main process owns persistence, inference and tool execution. The preload bridge mediates renderer requests. SQLite holds local state. The [profile adapter](../src/main/profile-migration.ts) runs before database initialization. See [migration constraints](MIGRATION.md).

## Turn execution

1. [handleChatSend](../src/main/main.ts) serializes turns because media callbacks are shared. It records the start time before planning and saves current attachments under the user message.
2. Eligible local requests enter [tryWarmResponse](../src/main/fast-response.ts). Only loopback HTTP endpoints qualify. A running model and its reported context length are required. The structured reply may answer, identify the runtime or delegate.
3. [Semantic planning](../src/main/semantic-planner.ts) selects intent and context. A scoped catalog binds references to application data. The executor resolves these references before translation or document processing. Invalid source selections have bounded repair. Overload stops escalation.
4. A validated single native operation can bypass the agent loop. Named browsers receive an explicit destination. Native input adapters check the foreground target. [Action evidence](../src/main/action-evidence.ts) intercepts unverified computer and web action drafts. The general tool loop enforces confirmation and project permissions. The optional final validator defaults off.
5. Turn traces, tool transitions and task status are persisted locally. A tool success alone cannot establish every requested effect. See [remaining limits](KNOWN-ISSUES.md).

## Deployment

The standalone maintenance manager stages dependencies, builds and runs acceptance tests before switching. A registered backup supports rollback. Incomplete workspaces remain available for recovery. Packaged Electron builds rebuild SQLite for their own ABI. Run Node tests before packaging or restore the Node ABI with npm rebuild better-sqlite3 afterward.

See [upstream inventory](UPSTREAM-INTEGRATION.md) for pinned sources and runtime boundaries and [desktop adapters](../ARCHITECTURE-DESKTOP.md) for native operations.
