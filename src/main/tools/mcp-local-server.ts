import { projectEntries, projectText, type ProjectRoot } from './mcp-project-files.js';

const root: ProjectRoot | undefined = process.argv[2]
  ? JSON.parse(Buffer.from(process.argv[2], 'base64url').toString('utf8')) : undefined;
const fileTools = root ? ['list_project_files', 'read_project_text'].map(name => ({
  name, annotations:{readOnlyHint:true},
  inputSchema:{type:'object' as const, properties:{path:{type:'string' as const, maxLength:256}},
    required:['path'], additionalProperties:false},
})) : [];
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
  ...fileTools,
] }));
server.setRequestHandler(CallToolRequestSchema, async request => {
  if (root && fileTools.some(tool => tool.name === request.params.name)) {
    const args = request.params.arguments;
    if (args && Object.keys(args).length === 1 && typeof args.path === 'string') {
      try {
        const text = request.params.name === 'list_project_files'
          ? await projectEntries(root, args.path) : await projectText(root, args.path);
        return {content:[{type:'text', text}]};
      } catch { /* no local paths or OS diagnostics in results */ }
    }
    return {isError:true, content:[{type:'text', text:'Project file unavailable.'}]};
  }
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
