import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Single source of truth for the application version string outside the
// Electron main entry (which uses app.getVersion()). Both read the same
// package.json version; never hardcode a version literal at call sites,
// they drift (browser-mcp previously reported 0.3.0 while the package
// was 0.3.0-preview.1).
let cached: string | undefined;

export function appVersion(): string {
  if (cached !== undefined) return cached;
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth++) {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { name?: string; version?: string };
      if (pkg.name === 'zen-desktop' && typeof pkg.version === 'string' && pkg.version) {
        cached = pkg.version;
        return cached;
      }
    } catch { /* keep walking up */ }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  cached = '0.0.0-unknown';
  return cached;
}
