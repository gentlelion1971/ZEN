// Bundled read-only MCP server. Only this compiled entry point is launched.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { arch, cpus, freemem, release, totalmem, uptime } from 'node:os';

const server = new Server({ name: 'zen-local-info', version: '1.0.0' }, { capabilities: { tools: {} } });
const noArgs = { type: 'object', properties: {}, required: [], additionalProperties: false } as const;
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [
  { name: 'runtime_info', description: 'Read local MCP runtime information.',
    inputSchema: noArgs, annotations: { readOnlyHint: true } },
  { name: 'system_resources', description: 'Read local CPU count and memory capacity. No hostname, files or personal data.',
    inputSchema: noArgs, annotations: { readOnlyHint: true } },
] }));
server.setRequestHandler(CallToolRequestSchema, async request => {
  if (!['runtime_info', 'system_resources'].includes(request.params.name) ||
      Object.keys(request.params.arguments ?? {}).length !== 0) {
    return { isError: true, content: [{ type: 'text', text: 'Unsupported local MCP request.' }] };
  }
  const data = request.params.name === 'runtime_info'
    ? { server: 'zen-local-info', transport: 'stdio', platform: process.platform,
        nodeVersion: process.versions.node }
    : { server: 'zen-local-info', platform: process.platform, arch: arch(),
        osRelease: release(), cpuCount: cpus().length,
        totalMemoryBytes: totalmem(), freeMemoryBytes: freemem(),
        uptimeSeconds: Math.floor(uptime()) };
  return { content: [{ type: 'text', text: JSON.stringify(data) }] };
});
await server.connect(new StdioServerTransport());
