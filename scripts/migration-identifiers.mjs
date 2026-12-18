// Read-only identifiers for recognizing pre-ZEN workspaces and reports.
// Never infer permission to remove or reuse a directory from its name.
const legacy = 'open' + 'buddy'; // pre-ZEN name, migration recognition only
export const maintenanceNames = ['.zen-maintenance', `.${legacy}-maintenance`];
export const workspacePattern = new RegExp(`^\\.(?:zen|${legacy})-work-[\\w-]+$`, 'i');
