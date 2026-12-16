import { enableApprovedLocalMcp, mcpStatus, revokeMcp, type McpScope, type McpStatus } from './mcp-runtime.js';

export interface McpSettingsApi {
  status(): Promise<McpStatus>;
  enable(projectId: McpScope): Promise<McpStatus>;
  revoke(): Promise<McpStatus>;
}
export const MCP_SETTINGS_CHANNELS = { status: 'mcp:status', enable: 'mcp:enable', revoke: 'mcp:revoke' } as const;
/** A must bind these handlers exclusively to the trusted local main renderer
 * and use a native dialog (not renderer-controlled approval). Never expose
 * them through the agent registry, scheduler or remote gateway. */
export function createMcpSettingsHandlers(host: {
  projectExists: (projectId: string) => boolean;
  confirmEnable: (projectId: McpScope) => Promise<boolean>;
}, api: McpSettingsApi = {
  status: async () => mcpStatus(), enable: enableApprovedLocalMcp, revoke: revokeMcp,
}): McpSettingsApi {
  let epoch = 0;
  let pending = false;
  return {
    status: () => api.status(),
    async enable(projectId) {
      if (pending || (projectId !== null && (typeof projectId !== 'string' ||
        projectId.length === 0 || projectId.length > 128 || host.projectExists(projectId) !== true))) {
        throw Error('Invalid MCP scope or pending confirmation.');
      }
      pending = true;
      const ticket = ++epoch;
      try {
        const before = await api.status();
        if (ticket !== epoch) return api.status();
        if (before.state !== 'off') throw Error('Revoke the existing MCP grant first.');
        if ((await host.confirmEnable(projectId)) !== true || ticket !== epoch ||
            (projectId !== null && host.projectExists(projectId) !== true)) return api.status();
        const result = await api.enable(projectId);
        // A project can disappear during SDK discovery. Do not publish its grant.
        if (ticket !== epoch) return api.status();
        if (projectId !== null && result.state === 'ready') {
          let exists = false;
          try { exists = host.projectExists(projectId) === true; } catch { /* fail closed */ }
          if (!exists) return await api.revoke();
        }
        return result;
      } finally { pending = false; }
    },
    async revoke() { ++epoch; return api.revoke(); },
  };
}
