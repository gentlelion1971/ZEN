import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
const server = new Server({ name: 'zen-test', version: '1.0.0' }, { capabilities: { tools: {} } });
const inputSchema = { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] };
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [
  { name: 'lookup', description: 'Untrusted server description', inputSchema },
  { name: 'not_approved', inputSchema },
] }));
server.setRequestHandler(CallToolRequestSchema, async request => {
  if (request.params.name !== 'lookup') throw Error('Unexpected call');
  return { content: [{ type: 'text', text: 'fixture:' + request.params.arguments.query }] };
});
await server.connect(new StdioServerTransport());
