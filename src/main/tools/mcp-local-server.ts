// Bundled read-only MCP server. Only this compiled entry point is launched.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server({ name: 'zen-local-info', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{
  name: 'runtime_info', description: 'Read local MCP runtime information.',
  inputSchema: { type: 'object', properties: {}, required: [], additionalProperties: false },
  annotations: { readOnlyHint: true },
}] }));
server.setRequestHandler(CallToolRequestSchema, async request => {
  if (request.params.name !== 'runtime_info' ||
      Object.keys(request.params.arguments ?? {}).length !== 0) {
    return { isError: true, content: [{ type: 'text', text: 'Unsupported local MCP request.' }] };
  }
  return { content: [{ type: 'text', text: JSON.stringify({
    server: 'zen-local-info', transport: 'stdio', platform: process.platform,
    nodeVersion: process.versions.node,
  }) }] };
});
await server.connect(new StdioServerTransport());
