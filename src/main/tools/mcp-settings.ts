import { allowedRoot, pinRoot } from './mcp-project-files.js';
import type { ProjectFileGrant } from './mcp-runtime.js';

const production = {
  status: async () => mcpStatus(), enable: enableApprovedLocalMcp, revoke: revokeMcp,
};

// Only the trusted main process can choose the existing project folder.
// The renderer and model never supply an absolute path or a grant.
async function chooseProjectRoot(projectId: string): Promise<ProjectFileGrant | undefined> {
  const {getProject} = await import('../store.js');
  const project = getProject(projectId);
  if (!project || !allowedRoot(project.folderPath, project.permissions.allowedFolders)) return;
  const root = await pinRoot(project.folderPath).catch(() => undefined);
  if (!root) return;
  const {BrowserWindow, dialog} = await import('electron');
  const window = BrowserWindow.getFocusedWindow();
  if (!window || window.isDestroyed()) return;
  const frame = window.webContents.mainFrame;
  const stillAllowed = () => {
    const now = getProject(projectId);
    return !!now && now.folderPath === project.folderPath &&
      allowedRoot(root.path, now.permissions.allowedFolders);
  };
  const answer = await dialog.showMessageBox(window, {
    type:'question', title:'Project file access', defaultId:0, cancelId:0, noLink:true,
    message:'Allow local MCP to list folders and read small text files for this session?',
    detail:'Project: ' + project.name + '\nFolder: ' + root.path +
      '\nEach call requires confirmation. Approved names and contents will be sent to the active model.',
    buttons:['Keep system tools only','Allow project reads'],
  });
  if (answer.response !== 1 || window.isDestroyed() || window.webContents.isDestroyed() ||
      window.webContents.mainFrame !== frame || !stillAllowed()) return;
  return {projectId, root, stillAllowed};
}

import { enableApprovedLocalMcp, mcpStatus, revokeMcp, type McpScope, type McpStatus } from './mcp-runtime.js';

export interface McpSettingsApi {
  status(): Promise<McpStatus>;
  enable(projectId: McpScope, files?: ProjectFileGrant): Promise<McpStatus>;
  revoke(): Promise<McpStatus>;
}
export const MCP_SETTINGS_CHANNELS = { status: 'mcp:status', enable: 'mcp:enable', revoke: 'mcp:revoke' } as const;
/** A must bind these handlers exclusively to the trusted local main renderer
 * and use a native dialog (not renderer-controlled approval). Never expose
 * them through the agent registry, scheduler or remote gateway. */
export function createMcpSettingsHandlers(host: {
  projectExists: (projectId: string) => boolean;
  confirmEnable: (projectId: McpScope) => Promise<boolean>;
  chooseProjectRoot?: typeof chooseProjectRoot;
}, api: McpSettingsApi = production): McpSettingsApi {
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
        const choose = host.chooseProjectRoot ?? (api === production ? chooseProjectRoot : undefined);
        const files = projectId && choose ? await choose(projectId) : undefined;
        if (ticket !== epoch || (projectId !== null && host.projectExists(projectId) !== true)) return api.status();
        const result = await api.enable(projectId, files);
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
