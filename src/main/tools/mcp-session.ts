import { isAbsolute, extname } from 'node:path';
import { bindApprovedMcpTool } from './mcp-approved.js';
import type { McpGrant, McpSession } from './mcp-approved.js';
import type { ToolDefinition } from './types.js';
import { appVersion } from '../app-version.js';

// Only a trusted host configuration UI may construct this object. Never accept
// executable, arguments, cwd or approval callbacks from the model or a server.
export interface ApprovedMcpServer {
  serverId: string;
  projectId: string | null;
  command: string;
  args: readonly string[];
  cwd: string;
  /** Host-only: launch the packaged Electron executable in Node mode. */
  electronRunAsNode?: boolean;
  isAuthorized: () => boolean;
}
type Request = { name: string; arguments: Record<string, unknown> };
type Options = { signal: AbortSignal; timeout: number };
interface SdkClient {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  connect(transport: unknown, options: Options): Promise<void>;
  close(): Promise<void>;
  listTools(params: { cursor?: string }, options: Options): Promise<unknown>;
  callTool(request: Request, schema: undefined, options: Options): Promise<unknown>;
  setNotificationHandler(schema: unknown, handler: () => void): void;
}
export interface McpEndpoint {
  connect(options: Options): Promise<void>;
  close(): Promise<void>;
  listTools(cursor: string | undefined, options: Options): Promise<unknown>;
  callTool(request: Request, options: Options): Promise<unknown>;
  onInvalidated(handler: () => void): void;
}
type ModuleLoader = (specifier: string) => Promise<unknown>;

// Official MCP TypeScript SDK 1.32.2 (MIT, Node >=18). Dependency and lockfile
// are owned by the MCP production lane. Lazy resolution avoids a startup dependency
// until the host explicitly enables MCP. This does not install anything.
export async function sdkStdioEndpoint(server: ApprovedMcpServer,
  load: ModuleLoader = id => import(id)): Promise<McpEndpoint> {
  const { Client } = await load('@modelcontextprotocol/sdk/client/index.js') as {
    Client: new (identity: { name: string; version: string }, options: { capabilities: object }) => SdkClient
  };
  const { StdioClientTransport } = await load('@modelcontextprotocol/sdk/client/stdio.js') as {
    StdioClientTransport: new (options: object) => unknown
  };
  const { ToolListChangedNotificationSchema } = await load('@modelcontextprotocol/sdk/types.js') as {
    ToolListChangedNotificationSchema: unknown
  };
  const client = new Client({ name: 'ZEN', version: appVersion() }, { capabilities: {} });
  const transport = new StdioClientTransport({
    command: server.command, args: [...server.args], cwd: server.cwd,
    // The SDK inherits its own limited default environment. Never forward
    // process.env or credentials, and discard untrusted server stderr.
    stderr: 'ignore',
    ...(server.electronRunAsNode ? { env: { ELECTRON_RUN_AS_NODE: '1' } } : {}),
  });
  return {
    connect: options => client.connect(transport, options),
    close: () => client.close(),
    listTools: (cursor, options) => client.listTools(cursor ? { cursor } : {}, options),
    callTool: (request, options) => client.callTool(request, undefined, options),
    onInvalidated(handler) {
      client.onclose = handler;
      client.onerror = handler;
      client.setNotificationHandler(ToolListChangedNotificationSchema, handler);
    },
  };
}

const MAX_TOOLS = 128;
const MAX_PAGES = 8;
const TIMEOUT = 15000;
const pattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/;
function authorized(server: ApprovedMcpServer): boolean {
  try { return server.isAuthorized() === true; } catch { return false; }
}
function validate(server: ApprovedMcpServer, grants: readonly McpGrant[]) {
  if (!pattern.test(server.serverId) || !isAbsolute(server.command) ||
      !isAbsolute(server.cwd) || /^(\.bat|\.cmd)$/i.test(extname(server.command)) ||
      server.command.includes('\0') || server.cwd.includes('\0') ||
      !Array.isArray(server.args) || server.args.length > 32 ||
      server.args.some(a => typeof a !== 'string' || a.length > 4096 || a.includes('\0')) ||
      grants.length < 1 || grants.length > 32 || !authorized(server)) {
    throw Error('MCP server is not approved or its configuration is invalid.');
  }
  const names = new Set<string>();
  for (const grant of grants) {
    if (grant.serverId !== server.serverId || grant.projectId !== server.projectId ||
        names.has(grant.remoteName)) throw Error('Invalid MCP grant scope or duplicate tool.');
    names.add(grant.remoteName);
  }
}
// Server schemas are evidence of compatibility only, never an authority to
// expand the host's flat argument policy or change confirmation requirements.
function compatible(schema: unknown, tool: ToolDefinition): boolean {
  if (!schema || typeof schema !== 'object') return false;
  const remote = schema as { type?: unknown; properties?: Record<string, { type?: unknown }>; required?: unknown };
  const local = tool.parameters.properties as Record<string, { type: string }>;
  const fields = Object.keys(local);
  const required = remote.required ?? [];
  return remote.type === 'object' && Array.isArray(required) &&
    required.length === fields.length && fields.every(key =>
      required.includes(key) && remote.properties && Object.hasOwn(remote.properties, key) &&
      remote.properties[key]?.type === local[key].type);
}
async function bounded<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let abort: () => void = () => {};
  const interruption = new Promise<never>((_, reject) => {
    abort = () => reject(Error('MCP operation interrupted.'));
    signal.addEventListener('abort', abort, { once: true });
  });
  try { return await Promise.race([interruption, operation()]); }
  finally { signal.removeEventListener('abort', abort); }
}

export interface ApprovedMcpConnection {
  // Callers must still use ZEN's existing confirmation-aware runner.
  readonly tools: readonly ToolDefinition[];
  readonly closed: boolean;
  close(): Promise<void>;
}

// Only the host gets a retry handle. Never expose SDK error details.
export class McpCleanupPending extends Error {
  constructor(readonly retry: () => Promise<void>) {
    super('MCP connection or discovery failed.');
  }
}

/** Explicit, project-scoped, single-use connection. No reconnect, replay,
 * server-selected commands, resources, sampling or elicitation. */
export async function openApprovedMcpConnection(config: ApprovedMcpServer,
  grants: readonly McpGrant[], signal?: AbortSignal,
  factory = sdkStdioEndpoint): Promise<ApprovedMcpConnection> {
  const server = Object.freeze({ ...config, args: Object.freeze([...config.args]) });
  validate(server, grants);
  const lifecycle = new AbortController();
  const opening = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(TIMEOUT), ...(signal ? [signal] : [])]);
  let endpoint: McpEndpoint | undefined;
  let ready = false;
  let busy = false;
  let closing: Promise<void> | undefined;
  const discovered = new Set<string>();
  function close(): Promise<void> {
    ready = false;
    lifecycle.abort();
    if (!closing) closing = Promise.resolve().then(() => endpoint?.close()).then(() => undefined).catch(error => {
      closing = undefined;
      throw error;
    });
    return closing;
  }
  function invalidate() { void close().catch(() => {}); }
  const session: McpSession = {
    serverId: server.serverId,
    async callTool(request, callerSignal) {
      if (!ready || busy || !endpoint || !discovered.has(request.name) || !authorized(server)) {
        throw Error('MCP connection unavailable or unauthorized.');
      }
      const callSignal = AbortSignal.any([callerSignal, lifecycle.signal, AbortSignal.timeout(TIMEOUT)]);
      callSignal.throwIfAborted();
      busy = true;
      try {
        const result = await bounded(() => endpoint!.callTool(request, { signal: callSignal, timeout: TIMEOUT }), callSignal);
        callSignal.throwIfAborted();
        if (!authorized(server)) throw Error('MCP authorization revoked.');
        return result;
      } catch {
        // The server may have acted. Invalidate the connection and never replay.
        invalidate();
        throw Error('MCP call failed; outcome unknown.');
      } finally { busy = false; }
    },
  };
  // Bind/snapshot grants before awaiting connection or untrusted discovery.
  const bindings = new Map(grants.map(grant => [grant.remoteName, bindApprovedMcpTool(grant, session)]));
  try {
    opening.throwIfAborted();
    // Factory only allocates objects, it must not spawn or connect.
    endpoint = await bounded(() => factory(server), opening);
    opening.throwIfAborted();
    if (!authorized(server)) throw Error('MCP server authorization revoked.');
    endpoint.onInvalidated(invalidate);
    await bounded(() => endpoint!.connect({ signal: opening, timeout: TIMEOUT }), opening);
    const seen = new Set<string>();
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      opening.throwIfAborted();
      if (!authorized(server)) throw Error('MCP server authorization revoked.');
      const raw = await bounded(() => endpoint!.listTools(cursor, { signal: opening, timeout: TIMEOUT }), opening);
      if (!raw || typeof raw !== 'object') throw Error('Invalid MCP discovery response.');
      const response = raw as { tools?: unknown; nextCursor?: unknown };
      if (!Array.isArray(response.tools) || seen.size + response.tools.length > MAX_TOOLS) throw Error('MCP discovery limit exceeded.');
      for (const item of response.tools) {
        if (!item || typeof item.name !== 'string' || item.name.length > 128 || seen.has(item.name)) throw Error('Invalid or duplicate MCP tool.');
        seen.add(item.name);
        const binding = bindings.get(item.name);
        if (binding && compatible(item.inputSchema, binding)) discovered.add(item.name);
      }
      if (response.nextCursor === undefined) {
        opening.throwIfAborted();
        if (lifecycle.signal.aborted || !authorized(server) || !discovered.size) throw Error('No compatible authorized MCP tools.');
        ready = true;
        const tools = Object.freeze([...discovered].map(name => bindings.get(name)!));
        return { tools, get closed() { return !ready; }, close };
      }
      if (typeof response.nextCursor !== 'string' || !response.nextCursor.length ||
          response.nextCursor.length > 1024 || cursors.has(response.nextCursor)) throw Error('Invalid MCP discovery cursor.');
      cursor = response.nextCursor;
      cursors.add(cursor);
    }
    throw Error('MCP discovery page limit exceeded.');
  } catch {
    try { await close(); } catch { throw new McpCleanupPending(close); }
    // Do not leak server-supplied errors, paths or credentials.
    throw Error('MCP connection or discovery failed.');
  }
}
