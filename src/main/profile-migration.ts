// The only runtime adapter that recognizes earlier profile names.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const database = 'local-agent.db';
const pointer = 'data-location.json';
const profiles = ['OpenBuddy', 'local-agent-app', 'openbuddy'];
const volatile = new Set(['Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache',
  'SingletonLock', 'SingletonCookie', 'SingletonSocket', 'DevToolsActivePort', pointer]);

export function previousProfiles(appData: string, current: string): string[] {
  if (fs.existsSync(path.join(current, database)) || fs.existsSync(path.join(current, pointer))) return [];
  const found = new Set<string>();
  for (const name of profiles) {
    const root = path.join(appData, name);
    const location = path.join(root, pointer);
    let source = root;
    if (fs.existsSync(location)) {
      const { dataDir } = JSON.parse(fs.readFileSync(location, 'utf8'));
      if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir)) throw Error('Invalid previous data location');
      source = dataDir;
      if (!fs.existsSync(path.join(source, database))) throw Error('Reconnect the previous data drive before importing.');
    }
    if (fs.existsSync(path.join(source, database))) found.add(fs.realpathSync(source));
  }
  return [...found];
}

async function digest(file: string) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function inventory(root: string, relative = ''): string[] {
  return fs.readdirSync(path.join(root, relative), {withFileTypes: true}).flatMap(entry => {
    if (!relative && volatile.has(entry.name)) return [];
    const item = path.join(relative, entry.name);
    if (entry.isDirectory()) return inventory(root, item);
    if (!entry.isFile()) throw Error('Profile contains a link or special file. Import stopped.');
    return [item];
  }).sort();
}

// Publish only after comparing every file and checking SQLite on the copy.
// The source is the rollback copy. Never write to it or overwrite a ZEN profile.
export async function importProfile(source: string, current: string, checkDatabase: (file: string) => void) {
  source = fs.realpathSync(source);
  current = fs.realpathSync(current);
  if (current === source || current.startsWith(source + path.sep) || source.startsWith(current + path.sep))
    throw Error('Overlapping data locations');
  const location = path.join(current, pointer);
  if (fs.existsSync(location) || fs.existsSync(path.join(current, database))) throw Error('ZEN already has a profile');
  const files = inventory(source);
  if (!files.includes(database)) throw Error('Missing profile database');
  const stage = fs.mkdtempSync(path.join(current, 'import-'));
  const temp = path.join(current, path.basename(stage) + '.json');
  try {
    for (const file of files) {
      const dest = path.join(stage, file);
      await fs.promises.mkdir(path.dirname(dest), {recursive: true});
      await fs.promises.copyFile(path.join(source, file), dest, fs.constants.COPYFILE_EXCL);
    }
    for (const file of files) {
      if (await digest(path.join(source, file)) !== await digest(path.join(stage, file)))
        throw Error('Data changed while importing. Close the previous app and retry.');
    }
    if (JSON.stringify(files) !== JSON.stringify(inventory(source))) throw Error('Profile changed during import');
    checkDatabase(path.join(stage, database));
    fs.writeFileSync(temp, JSON.stringify({dataDir: stage, migratedAt: new Date().toISOString()}), {flag:'wx', mode:0o600});
    fs.linkSync(temp, location);
  } catch (error) {
    fs.rmSync(stage, {recursive: true, force: true});
    throw error;
  } finally {
    fs.rmSync(temp, {force: true});
  }
}
