import type {ToolDefinition} from './tools/types.js';

// Only the owner of a running submission may release its cancellation scope.
export class TurnOwners {
  private readonly active = new Map<string, AbortController>();
  has(chatId: string) { return this.active.has(chatId); }
  get(chatId: string) { return this.active.get(chatId); }
  begin(chatId: string) {
    if (this.active.has(chatId)) throw Error('A turn is already active for this chat.');
    const controller = new AbortController();
    this.active.set(chatId, controller);
    return controller;
  }
  end(chatId: string, controller: AbortController) {
    if (this.active.get(chatId) !== controller) return false;
    return this.active.delete(chatId);
  }
  cancelAll() { for (const controller of this.active.values()) controller.abort(); }
}

/** Host-only extension seam. No provider is installed by default. Providers
 * must scope grants to projectId and revalidate them inside their handlers. */
export interface ScopedToolProvider {
  toolsForProject(projectId: string|null): ToolDefinition[];
  close(): void|Promise<void>;
}
let provider: ScopedToolProvider|undefined;
export function installScopedToolProvider(next: ScopedToolProvider) {
  if (provider) throw Error('A scoped tool provider is already installed.');
  provider = next;
}
export async function closeScopedToolProvider() {
  const previous = provider;
  provider = undefined; // revoke visibility immediately, before asynchronous cleanup
  await previous?.close();
}

const contract = (tool: ToolDefinition) => JSON.stringify([
  tool.name, tool.description, tool.parameters, tool.requiresConfirmation,
]);
export interface ScopedToolSnapshot {
  tools: ToolDefinition[];
  resolve(name: string): ToolDefinition|undefined;
}
/** External tools are not available to remote models or channel submissions.
 * A collision or changed contract cannot replace a built-in or stale grant. */
export function scopedToolSnapshot(projectId: string|null, enabled: boolean,
  reservedNames: Iterable<string>): ScopedToolSnapshot {
  const owner = enabled ? provider : undefined;
  const reserved = new Set(reservedNames);
  const list = () => {
    if (!owner || provider !== owner) return [];
    try { return owner.toolsForProject(projectId); } catch { return []; }
  };
  const offered = list();
  const tools = offered.filter(t => !reserved.has(t.name) &&
    offered.filter(candidate => candidate.name === t.name).length === 1);
  const signatures = new Map(tools.map(t => [t.name, contract(t)]));
  return {tools, resolve(name) {
    const expected = signatures.get(name);
    if (!expected) return;
    const matches = list().filter(t => t.name === name);
    if (matches.length === 1 && contract(matches[0]) === expected) return matches[0];
  }};
}
