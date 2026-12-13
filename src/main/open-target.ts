// Resolve the type of an already-selected open action, not the user's intent.
// Never resolve a bare application label against the working directory.
export type OpenTarget = { kind: 'application' | 'document' | 'website'; value: string };
const documentSuffix = /\.(?:pdf|docx?|xlsx?|pptx?|csv|txt|md|png|jpe?g|webp|gif|bmp|rtf|odt|ods|odp|log|mp3|mp4|wav|exe|lnk|bat|cmd|ps1|sh|desktop|app|msi|url|com|scr)$/i;
export function applicationLabel(input: unknown): string {
  if (typeof input !== 'string') throw Error('An installed application name is required');
  const value = input.trim();
  if (!value || value.length > 300 || /[\\/:\x00-\x1f]/.test(value)) throw Error('Supply the installed application name, not a path or command');
  if (/^(?:application|app|unknown|target)$/i.test(value)) throw Error('Missing specific application name. Use the application named in the user request, not a placeholder. For the default browser use default-browser.');
  return value;
}
export function classifyOpenTarget(input: unknown): OpenTarget {
  if (typeof input !== 'string' || !input.trim() || input.length > 4096 || /[\x00-\x1f]/.test(input)) throw Error('A valid open target is required');
  const value = input.trim();
  if (/^https?:\/\//i.test(value)) {
    const url = new URL(value);
    if (url.username || url.password) throw Error('Credentials in URL not permitted');
    return {kind:'website',value};
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[a-z]:[\\/]/i.test(value)) throw Error('Unsupported URL scheme or drive-relative path');
  // Network paths remain subject to the document tool's existing rejection.
  if (/[\\/]/.test(value) || documentSuffix.test(value) || value === '.' || value === '..') return {kind:'document',value};
  return {kind:'application',value:applicationLabel(value)};
}

/** Dispatch only an already authorized open operation. Keep platform-specific
 * application discovery and filesystem checks behind the supplied adapters. */
export async function dispatchOpenTarget<T>(input: unknown, adapters: {
  application: (name: string) => Promise<T>;
  document: (path: string) => Promise<T>;
  website: (url: string) => Promise<T>;
}): Promise<T> {
  const target = classifyOpenTarget(input);
  return adapters[target.kind](target.value);
}
