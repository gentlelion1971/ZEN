// Read-only identifiers for recognizing pre-ZEN workspaces and reports.
// Never infer permission to remove or reuse a directory from its name.
export const maintenanceNames = ['.zen-maintenance', '.openbuddy-maintenance'];
export const workspacePattern = /^\.(?:zen|openbuddy)-work-[\w-]+$/i;
