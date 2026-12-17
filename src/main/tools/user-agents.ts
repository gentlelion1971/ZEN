// Tools for self-created specialist agents. The front desk, a project
// manager, or ZEN itself creates a specialist when no built-in fits;
// the host scans, fixture-tests and persists it into the agent pool.
// Low-risk agents enable autonomously; high-risk agents stay pending
// until zen_approve_user_agent passes the user confirmation card.
// All code, comments and docs in this project are English only.
import * as store from '../store.js';
import {
  approveUserAgent, createUserAgent, deleteUserAgent, listUserAgents,
  MISSING_SPECIALIST_ROLES, setUserAgentEnabled, type CreateAgentInput,
} from '../user-agents.js';
import type { ToolDefinition } from './types.js';

const summarize = (a: ReturnType<typeof listUserAgents>[number]) => ({
  id: a.id, title: a.title, description: a.description, tools: a.tools,
  modelRole: a.modelRole, risk: a.risk, status: a.status, version: a.version,
  budget: a.budget, verifier: a.verifier, createdBy: a.createdBy,
});

export const userAgentTools: ToolDefinition[] = [
  {
    name: 'zen_create_agent',
    description:
      'Create a new specialist agent when no built-in specialist fits the role (math, coding, research, ' +
      'data analysis, finance, health/legal information, education, writing/translation, media, home/IoT, ' +
      'travel, security/privacy, operations...). You write the role: id slug, title, description of when to ' +
      'delegate, system prompt with method and evidence standard, tool subset (registry names or prefix*), ' +
      'model role, budget, verifier, and a fixture task the host tests before registering. Low-risk ' +
      '(read-only/information) agents enable immediately, join the delegation pool and persist for reuse; ' +
      'agents requesting send/delete/pay/install/settings/command tools stay pending for user approval. ' +
      'Creation never grants tools beyond the turn permissions. After creating, delegate to it with ' +
      'zen_delegate_specialist (same turn: continue with its tools via zen_select_tools; it is in the pool ' +
      'from the next turn).',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Short role slug, e.g. "math" or "travel". Stored as user_<slug>.' },
        title: { type: 'string', description: 'e.g. "Math agent".' },
        description: { type: 'string', description: 'When the front desk should delegate here.' },
        systemPrompt: { type: 'string', description: 'Role, method, limits and evidence standard. 80-4000 chars.' },
        tools: { type: 'array', items: { type: 'string' }, description: 'Registry tool names or prefix* patterns. Keep it minimal.' },
        modelRole: { type: 'string', enum: ['frontdesk', 'vision', 'image'] },
        budget: {
          type: 'object',
          properties: { maxSteps: { type: 'number' }, maxDelegations: { type: 'number' } },
        },
        verifier: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['deterministic', 'llm', 'sampling', 'none'] },
            sampleRate: { type: 'number' },
          },
        },
        createdBy: { type: 'string', enum: ['frontdesk', 'project_manager', 'zen', 'user'] },
        fixture: {
          type: 'object',
          properties: {
            goal: { type: 'string', description: 'Representative task for the host fixture test.' },
            expectedTool: { type: 'string', description: 'Tool that must be inside the subset.' },
            expectIncludes: { type: 'array', items: { type: 'string' } },
          },
          required: ['goal'],
        },
      },
      required: ['id', 'title', 'description', 'systemPrompt', 'fixture'],
    },
    requiresConfirmation: false,
    handler: async (args) => {
      try {
        const result = createUserAgent(store.getDataDir(), args as unknown as CreateAgentInput);
        if (!result.ok || !result.saved) {
          return { ok: false, error: `Agent not created: ${result.errors.join(' ')} Fix and retry.` };
        }
        const a = result.saved;
        return { ok: true, data: {
          agent: summarize(a),
          test: a.test,
          note: a.status === 'pending'
            ? 'Created but pending: it requests high-risk tools, so ask the user to approve it with zen_approve_user_agent before delegating.'
            : `Created, fixture-tested and enabled as ${a.id} (version ${a.version}). It persists in the agent pool; delegate to it for this and future tasks.`,
        } };
      } catch (e) { return { ok: false, error: e instanceof Error ? e.message : String(e) }; }
    },
  },
  {
    name: 'zen_list_agents',
    description:
      'List user-created specialist agents in the pool (id, role, tools, risk, status, version) and the ' +
      'known missing-role templates that can be created on demand.',
    parameters: { type: 'object', properties: {} },
    requiresConfirmation: false,
    handler: async () => ({
      ok: true,
      data: {
        userAgents: listUserAgents(store.getDataDir()).map(summarize),
        missingRoleTemplates: MISSING_SPECIALIST_ROLES,
      },
    }),
  },
  {
    name: 'zen_approve_user_agent',
    description:
      'Approve a pending high-risk user-created agent so it joins the delegation pool. ' +
      'The app asks the user to confirm; protected tools still confirm at call time.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Agent id, e.g. user_code_reviewer.' } },
      required: ['id'],
    },
    requiresConfirmation: true,
    handler: async (args) => {
      const agent = approveUserAgent(store.getDataDir(), String(args.id ?? ''));
      return agent
        ? { ok: true, data: { agent: summarize(agent), note: 'Approved and enabled in the agent pool.' } }
        : { ok: false, error: 'No user agent with that id. Use zen_list_agents.' };
    },
  },
  {
    name: 'zen_manage_user_agent',
    description: 'Disable, enable or delete a user-created specialist agent.',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        action: { type: 'string', enum: ['disable', 'enable', 'delete'] },
      },
      required: ['id', 'action'],
    },
    requiresConfirmation: false,
    handler: async (args) => {
      const id = String(args.id ?? '');
      if (args.action === 'delete') {
        return deleteUserAgent(store.getDataDir(), id)
          ? { ok: true, data: { deleted: id } }
          : { ok: false, error: 'No user agent with that id.' };
      }
      const agent = setUserAgentEnabled(store.getDataDir(), id, args.action === 'enable');
      return agent
        ? { ok: true, data: { agent: summarize(agent) } }
        : { ok: false, error: 'No user agent with that id.' };
    },
  },
];
