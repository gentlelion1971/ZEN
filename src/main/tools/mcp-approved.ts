import type { ToolContext, ToolDefinition, ToolResult } from './types.js';

// Host-owned pilot boundary. Never derive grants or field rules from MCP hints,
// model output, tool descriptions or page content. No transport is opened here.
type Field = { type: 'string'; maxLength: number } | { type: 'boolean' };
export interface McpGrant {
  serverId: string;
  remoteName: string;
  description: string;
  projectId: string | null;
  fields: Record<string, Field>;
  // Required for every call; check current grants and target/data scope.
  authorize: (args: Readonly<Record<string, unknown>>, ctx: ToolContext) => boolean;
}
export interface McpSession {
  // Host adapter binds this session to an explicitly trusted server instance.
  serverId: string;
  callTool: (request: { name: string; arguments: Record<string, unknown> }, signal: AbortSignal) => Promise<unknown>;
}
const namePattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/;
const fieldPattern = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;
const reserved = new Set(['constructor', 'prototype', '__proto__']);
const fail = (error: string): ToolResult => ({ ok: false, error });

/** Convert one explicitly approved tool to the existing ZEN registry contract.
 * Pilot: flat, required string/boolean parameters and text-only results. Every
 * call requires the existing runner's confirmation; this is not an OS sandbox.
 */
export function bindApprovedMcpTool(grant: McpGrant, session: McpSession, timeoutMs = 15000): ToolDefinition {
  const { serverId, remoteName, projectId, authorize } = grant;
  if (!namePattern.test(serverId) || !namePattern.test(remoteName) || session.serverId !== serverId ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000 || typeof authorize !== 'function') {
    throw Error('Invalid MCP grant or session.');
  }
  // Length prefixes prevent ambiguous server/tool concatenations.
  const name = `mcp_${serverId.length}_${serverId}_${remoteName}`;
  if (name.length > 64) throw Error('MCP tool name is too long.');
  const entries = Object.entries(grant.fields);
  if (entries.length > 16) throw Error('Too many MCP parameters.');
  const properties: Record<string, unknown> = Object.create(null);
  const rules = new Map<string, Field>();
  for (const [key, field] of entries) {
    if (!fieldPattern.test(key) || reserved.has(key) || !field ||
        (field.type !== 'boolean' && (field.type !== 'string' || !Number.isInteger(field.maxLength) || field.maxLength < 1 || field.maxLength > 4096))) {
      throw Error('Invalid MCP parameter policy.');
    }
    const rule: Field = field.type === 'string' ? { type: 'string', maxLength: field.maxLength } : { type: 'boolean' };
    rules.set(key, rule);
    properties[key] = { ...rule };
  }
  return {
    name, description: grant.description.slice(0, 500), requiresConfirmation: true,
    parameters: { type: 'object', properties, required: [...rules.keys()], additionalProperties: false },
    async handler(args, ctx) {
      if (ctx.signal?.aborted) return fail('MCP call cancelled before dispatch.');
      if (ctx.projectId !== projectId || session.serverId !== serverId) return fail('MCP scope mismatch.');
      if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== rules.size) return fail('Invalid MCP arguments.');
      const validated: Record<string, unknown> = Object.create(null);
      for (const [key, rule] of rules) {
        if (!Object.hasOwn(args, key)) return fail('Invalid MCP arguments.');
        const value = args[key];
        if (rule.type === 'string' ? typeof value !== 'string' || value.length > rule.maxLength : typeof value !== 'boolean') return fail('Invalid MCP arguments.');
        validated[key] = value;
      }
      Object.freeze(validated);
      try {
        if (authorize(validated, ctx) !== true) return fail('MCP action is not authorized.');
      } catch { return fail('MCP authorization failed.'); }
      if (ctx.signal?.aborted) return fail('MCP call cancelled before dispatch.');
      const signal = AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(ctx.signal ? [ctx.signal] : [])]);
      let onAbort: (() => void) | undefined;
      try {
        const interrupted = new Promise<never>((_, reject) => {
          onAbort = () => reject(Error('MCP interrupted'));
          signal.addEventListener('abort', onAbort, { once: true });
        });
        signal.throwIfAborted();
        // Dispatch synchronously after the current grant check; do not queue a stale authorization.
        const invocation = session.callTool({ name: remoteName, arguments: { ...validated } }, signal);
        const raw = await Promise.race([interrupted, invocation]);
        signal.throwIfAborted();
        // Revocation during dispatch cannot undo a remote effect, but must not
        // expose its result to a now-unauthorized task. Never replay that call.
        if (ctx.projectId !== projectId || session.serverId !== serverId || authorize(validated, ctx) !== true) {
          return fail('MCP authorization changed; result withheld; outcome unknown. Do not automatically retry.');
        }
        if (!raw || typeof raw !== 'object') return fail('Invalid MCP result.');
        const result = raw as { isError?: unknown; content?: unknown };
        if (result.isError !== undefined && result.isError !== false) return fail('MCP server reported an error; outcome is not verified.');
        if (!Array.isArray(result.content) || result.content.length < 1 || result.content.length > 16) return fail('Unsupported MCP result.');
        let text = '';
        for (const block of result.content) {
          if (!block || block.type !== 'text' || typeof block.text !== 'string') return fail('Unsupported MCP result.');
          if (text.length + block.text.length + 1 > 8000) return fail('MCP result exceeds the pilot output limit.');
          text += (text ? '\n' : '') + block.text;
        }
        // A server response is evidence, not verification of an external effect.
        return { ok: true, data: { source: 'untrusted_mcp_server', serverId, remoteName, text, effectVerified: false } };
      } catch {
        return fail('MCP call interrupted or failed; outcome unknown. Do not automatically retry.');
      } finally {
        if (onAbort) signal.removeEventListener('abort', onAbort);
      }
    },
  };
}
