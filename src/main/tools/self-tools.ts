// Agent-facing self-tool creation tools. When no capability matches, the
// model authors its own tool here, the host scans/tests/registers it, and
// the model runs it in the same task. Read-only data tools need no user
// confirmation; anything riskier goes through zen_approve_user_tool,
// which the runner confirmation-gates.
// All code, comments and docs in this project are English only.
import {
  approveSelfTool, createSelfTool, deleteSelfTool, getSelfTool, listSelfTools,
  runSelfToolCode, setSelfToolEnabled, type SelfToolSpec,
} from '../self-tools.js';
import type { ToolDefinition } from './types.js';

export function createSelfToolTools(dataDir: () => string): ToolDefinition[] {
  const summarize = (r: ReturnType<typeof listSelfTools>[number]) => ({
    name: r.name, description: r.description, version: r.version,
    language: r.language, risk: r.risk, enabled: r.enabled,
    pendingApproval: !!r.pendingApproval, networkHosts: r.networkHosts,
    purpose: r.purpose, createdAt: r.createdAt,
  });
  return [
    {
      name: 'zen_create_tool',
      description:
        'Create a NEW tool yourself when no existing capability can complete the task. ' +
        'Write JavaScript as `async (args, api) => { ... }`; use api.fetch(url) for background data ' +
        '(declare every host in networkHosts, e.g. weather/stock APIs - no browser needed). ' +
        'The host safety-scans the code, runs your testCases, and registers the tool so you can run it ' +
        'immediately with zen_run_user_tool in this same task. Creation never needs user confirmation at any risk: it is logged with provenance and inspectable via zen_list_user_tools; only EXECUTION is gated by declared risk. ' +
        'If scan or tests fail, fix the code from the feedback and retry - never give up after one failure.',
      parameters: {
        type: 'object',
        required: ['name', 'description', 'code'],
        properties: {
          name: { type: 'string', description: 'snake_case tool name, e.g. weather_lookup' },
          description: { type: 'string' },
          language: { type: 'string', enum: ['javascript', 'python'], description: 'Default javascript. Python needs user approval.' },
          code: { type: 'string', description: 'JS: async (args, api) => result. No process/fs/require/credentials.' },
          parameters: { type: 'object', description: 'JSON Schema for tool arguments.' },
          networkHosts: { type: 'array', items: { type: 'string' }, description: 'Exact hosts api.fetch may call.' },
          risk: { type: 'string', enum: ['read', 'write', 'external', 'delete', 'send', 'money'] },
          purpose: { type: 'string', description: 'Why this tool is needed (provenance).' },
          testCases: {
            type: 'array',
            items: { type: 'object', properties: {
              args: { type: 'object' }, expectIncludes: { type: 'string' } } },
            description: 'Fixture tests run before registration.',
          },
        },
      },
      requiresConfirmation: false,
      handler: async (args) => {
        const spec: SelfToolSpec = {
          name: String(args.name ?? ''), description: String(args.description ?? ''),
          language: args.language === 'python' ? 'python' : 'javascript',
          code: String(args.code ?? ''),
          parameters: (args.parameters as Record<string, unknown>) ?? undefined,
          networkHosts: Array.isArray(args.networkHosts) ? args.networkHosts.map(String) : [],
          risk: (args.risk as SelfToolSpec['risk']) ?? 'read',
          purpose: String(args.purpose ?? ''),
          testCases: Array.isArray(args.testCases) ? args.testCases as SelfToolSpec['testCases'] : [],
        };
        const result = await createSelfTool(dataDir(), spec);
        return result.ok
          ? { ok: true, data: { tool: result.record && summarize(result.record),
              needsUserApproval: !!result.needsUserApproval, guidance: result.guidance } }
          : { ok: false, error: result.error, data: { findings: result.findings, guidance: result.guidance } };
      },
    },
    {
      name: 'zen_run_user_tool',
      description: 'Run a tool you (or a previous task) created with zen_create_tool, by name, with real arguments.',
      parameters: { type: 'object', required: ['name'], properties: {
        name: { type: 'string' }, args: { type: 'object' } } },
      requiresConfirmation: false,
      handler: async (args) => {
        const rec = getSelfTool(dataDir(), String(args.name ?? ''));
        if (!rec) return { ok: false, error: `unknown user tool: ${String(args.name)}` };
        if (rec.pendingApproval) return { ok: false,
          error: 'tool needs user approval first: call zen_approve_user_tool' };
        if (!rec.enabled) return { ok: false, error: 'tool is disabled' };
        try {
          const data = await runSelfToolCode(rec, (args.args as Record<string, unknown>) ?? {});
          return { ok: true, data: { tool: rec.name, version: rec.version, result: data } };
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e),
            data: { guidance: 'Fix the tool with zen_create_tool (same name versions it) and retry.' } };
        }
      },
    },
    {
      name: 'zen_approve_user_tool',
      description: 'Ask the user to approve a self-created write/external/delete/send/money (or python) tool before it runs.',
      parameters: { type: 'object', required: ['name'], properties: { name: { type: 'string' } } },
      requiresConfirmation: true,
      handler: async (args) => {
        try {
          const rec = approveSelfTool(dataDir(), String(args.name ?? ''));
          return { ok: true, data: { tool: summarize(rec), guidance: 'Approved. Run it with zen_run_user_tool.' } };
        } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
      },
    },
    {
      name: 'zen_list_user_tools',
      description: 'List self-created tools/skills with version, risk, enabled state and provenance.',
      parameters: { type: 'object', properties: {} },
      requiresConfirmation: false,
      handler: async () => ({ ok: true, data: { tools: listSelfTools(dataDir()).map(summarize) } }),
    },
    {
      name: 'zen_manage_user_tool',
      description: 'Disable, enable or delete a self-created tool.',
      parameters: { type: 'object', required: ['name', 'action'], properties: {
        name: { type: 'string' }, action: { type: 'string', enum: ['disable', 'enable', 'delete'] } } },
      requiresConfirmation: false,
      handler: async (args) => {
        const name = String(args.name ?? '');
        try {
          if (args.action === 'delete')
            return deleteSelfTool(dataDir(), name)
              ? { ok: true, data: { deleted: name } }
              : { ok: false, error: `unknown user tool: ${name}` };
          const rec = setSelfToolEnabled(dataDir(), name, args.action === 'enable');
          return { ok: true, data: { tool: summarize(rec) } };
        } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
      },
    },
  ];
}

/** Enabled user tools as individual registry entries (loaded fresh each
 *  turn, so tools created earlier appear in capability search). */
export function userToolDefinitions(dataDir: string): ToolDefinition[] {
  return listSelfTools(dataDir)
    .filter(r => r.enabled && !r.pendingApproval)
    .map(rec => ({
      name: `user_${rec.name}`,
      description: `${rec.description} (self-created tool v${rec.version}, risk ${rec.risk})`,
      parameters: rec.parameters,
      requiresConfirmation: rec.risk !== 'read',
      handler: async (args: Record<string, unknown>) => {
        try {
          const data = await runSelfToolCode(rec, args);
          return { ok: true, data: { tool: rec.name, version: rec.version, result: data } };
        } catch (e) {
          return { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
      },
    }));
}
