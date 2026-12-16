import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpCleanupPending, openApprovedMcpConnection, type ApprovedMcpConnection } from './mcp-session.js';
import type { ToolDefinition } from './types.js';

export type McpScope = string | null;
export type McpStatus = { state: 'off' | 'connecting' | 'ready' | 'closing' | 'failed'; projectId: McpScope; tools: string[] };
export const localMcpToolName = 'mcp_8_zenlocal_runtime_info';
export const localMcpResourcesToolName = 'mcp_8_zenlocal_system_resources';
export const localMcpToolNames = [localMcpToolName, localMcpResourcesToolName] as const;
type OpenConnection = typeof openApprovedMcpConnection;
const validScope = (id: unknown): id is McpScope => id === null || (typeof id === 'string' && id.trim().length > 0 && id.length <= 128 && !/[\x00-\x1f]/.test(id));

/** One trusted bundled server, one explicitly approved scope at a time.
 * No configuration from the model or remote clients; no persisted grants.
 * The SDK child runs as this OS user, not in an OS sandbox. */
export class McpRuntime {
  private state: McpStatus['state'] = 'off';
  private scope: McpScope = null;
  private connection?: ApprovedMcpConnection;
  private opening?: Promise<void>;
  private closing?: Promise<void>;
  private controller?: AbortController;
  private stopped = false;
  constructor(private readonly open: OpenConnection = openApprovedMcpConnection) {}

  status(): McpStatus {
    if (this.state === 'ready' && this.connection?.closed) this.state = 'failed';
    return { state: this.state, projectId: this.scope,
      tools: this.state === 'ready' ? this.connection!.tools.map(t => t.name) : [] };
  }
  toolsForProject(projectId: McpScope): ToolDefinition[] {
    return this.status().state === 'ready' && this.scope === projectId
      ? [...this.connection!.tools] : [];
  }
  // Only the host IPC handler, following native user consent, may call this.
  async enable(projectId: McpScope): Promise<McpStatus> {
    if (!validScope(projectId) || this.stopped || this.opening || this.closing ||
        this.connection || this.state !== 'off') throw Error('Revoke the current MCP grant before enabling another.');
    const controller = new AbortController();
    this.controller = controller;
    this.scope = projectId;
    this.state = 'connecting';
    const current = () => this.controller === controller && !controller.signal.aborted && !this.stopped;
    const command = process.execPath;
    const config = {
      serverId: 'zenlocal', projectId, command, cwd: dirname(command),
      args: [fileURLToPath(new URL('./mcp-local-server.js', import.meta.url))],
      electronRunAsNode: Boolean(process.versions.electron),
      isAuthorized: current,
    };
    const grants = [
      { serverId: 'zenlocal', projectId, remoteName: 'runtime_info',
        description: 'Read the approved local ZEN MCP server runtime information (platform, Node version and transport). No personal data or external access.',
        fields: {}, authorize: current },
      { serverId: 'zenlocal', projectId, remoteName: 'system_resources',
        description: 'Read local CPU count, memory capacity and uptime from the approved ZEN MCP server. No hostname, files, personal data or external access.',
        fields: {}, authorize: current },
    ];
    const opening = Promise.resolve().then(async () => {
      if (!current()) throw Error('MCP enable cancelled.');
      const c = await this.open(config, grants, controller.signal);
      // A concurrent revoke waits for opening and owns late cleanup.
      this.connection = c;
      if (!current()) return;
      if (c.closed || c.tools.length !== localMcpToolNames.length ||
          !localMcpToolNames.every(name => c.tools.some(t => t.name === name))) {
        await c.close();
        this.connection = undefined;
        throw Error('Unexpected MCP catalog.');
      }
      this.state = 'ready';
    });
    this.opening = opening;
    try { await opening; }
    catch (error) {
      if (error instanceof McpCleanupPending) {
        this.connection = { tools: [], closed: true, close: error.retry };
      }
      if (current()) this.state = 'failed';
    }
    finally { if (this.opening === opening) this.opening = undefined; }
    return this.status();
  }
  async revoke(): Promise<McpStatus> {
    if (this.closing) { await this.closing.catch(() => {}); return this.status(); }
    this.controller?.abort();
    this.controller = undefined;
    this.state = 'closing';
    const closing = Promise.resolve().then(async () => {
      await this.opening?.catch(() => {});
      // Keep a failed close's handle so cleanup can be retried explicitly.
      await this.connection?.close();
      this.connection = undefined;
      this.scope = null;
      this.state = 'off';
    });
    this.closing = closing;
    try { await closing; }
    catch { this.state = 'failed'; }
    finally { if (this.closing === closing) this.closing = undefined; }
    return this.status();
  }
  async shutdown(): Promise<McpStatus> { this.stopped = true; return this.revoke(); }
}
const runtime = new McpRuntime();
export const mcpToolsForProject = (projectId: McpScope): ToolDefinition[] => runtime.toolsForProject(projectId);
export const mcpStatus = (): McpStatus => runtime.status();
export const enableApprovedLocalMcp = (projectId: McpScope): Promise<McpStatus> => runtime.enable(projectId);
export const revokeMcp = (): Promise<McpStatus> => runtime.revoke();
export const shutdownMcp = (): Promise<McpStatus> => runtime.shutdown();
