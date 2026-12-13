// electron-rebuild caches a marker that can survive a subsequent Node ABI
// rebuild. Exercise the actual binding, as the transactional installer does.
import {fileURLToPath} from 'node:url';
import {sqlite} from './install-manager.mjs';

await sqlite(fileURLToPath(new URL('../',import.meta.url)));
