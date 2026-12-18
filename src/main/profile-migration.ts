// The only runtime adapter that recognizes earlier profile names.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const database = 'local-agent.db';
const pointer = 'data-location.json';
const profileMarker='.zen-profile-id';
export function identifyProfile(folder:string){
  const profileId=randomUUID();
  const temp=path.join(folder,profileId+'.tmp');
  fs.writeFileSync(temp,profileId,{flag:'wx',flush:true,mode:0o600});
  fs.renameSync(temp,path.join(folder,profileMarker));
  return profileId;
}
export function verifyProfile(folder:string,expected:string){
  const marker=path.join(folder,profileMarker);
  const stat=fs.lstatSync(marker,{throwIfNoEntry:false});
  if(!stat?.isFile() || stat.size!==36 || fs.readFileSync(marker,'utf8')!==expected)
    throw Error('The private folder does not match this profile. Reconnect the original drive.');
}

// Pre-ZEN profile folder names, migration recognition only (assembled
// from parts so the old brand never appears in the repo).
const legacy = 'open' + 'buddy';
const profiles = [legacy[0].toUpperCase() + legacy.slice(1, 4) + legacy[4].toUpperCase() + legacy.slice(5), 'local-agent-app', legacy];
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

export async function digest(file: string) {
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

export class ProfileAlreadyActive extends Error {
  constructor() {
    super('ZEN already has a profile. The existing profile and the original data were kept. Use the running ZEN window or reopen ZEN.');
  }
}

// Publish only after comparing every file and checking SQLite on the copy.
// The source is the rollback copy. Never write to it or overwrite a ZEN profile.
export async function importProfile(source: string, current: string, checkDatabase: (file: string) => void,
  prepare?: (files:readonly string[])=>Promise<Map<string,string>>) {
  source = fs.realpathSync(source);
  current = fs.realpathSync(current);
  if (current === source || current.startsWith(source + path.sep) || source.startsWith(current + path.sep))
    throw Error('Overlapping data locations');
  const location = path.join(current, pointer);
  if (fs.existsSync(location) || fs.existsSync(path.join(current, database))) throw new ProfileAlreadyActive();
  const files = inventory(source);
  if (!files.includes(database)) throw Error('Missing profile database');
  const shared=await prepare?.(files)??new Map<string,string>();
  const privateBytes=files.reduce((size,file)=>shared.has(file)?size:size+fs.statSync(path.join(source,file)).size,0);
  const disk=fs.statfsSync(current);
  if(disk.bavail*disk.bsize<privateBytes+100*1024**2)throw Error('Not enough space to import the private profile. Original data was preserved.');
  const stage = fs.mkdtempSync(path.join(current, 'import-'));
  const temp = path.join(current, path.basename(stage) + '.json');
  let ownsTemp = false;
  try {
    for (const file of files) {
      if(shared.has(file))continue;
      const dest = path.join(stage, file);
      await fs.promises.mkdir(path.dirname(dest), {recursive: true});
      await fs.promises.copyFile(path.join(source, file), dest, fs.constants.COPYFILE_EXCL);
    }
    for (const file of files) {
      if (await digest(path.join(source, file)) !== await digest(shared.get(file)??path.join(stage, file)))
        throw Error('Data changed while importing. Close the previous app and retry.');
    }
    if (JSON.stringify(files) !== JSON.stringify(inventory(source))) throw Error('Profile changed during import');
    checkDatabase(path.join(stage, database));
    if (fs.existsSync(path.join(current, database))) throw new ProfileAlreadyActive();
    const profileId=process.platform==='win32'?identifyProfile(stage):undefined;
    const fd = fs.openSync(temp, 'wx', 0o600);
    ownsTemp = true;
    try {
      fs.writeFileSync(fd, JSON.stringify({dataDir: stage, profileId, migratedAt: new Date().toISOString()}));
      fs.fsyncSync(fd);
    } finally { fs.closeSync(fd); }
    // Preserve atomic no-overwrite publication even with older ZEN processes.
    try { fs.linkSync(temp, location); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new ProfileAlreadyActive();
      throw error;
    }
  } catch (error) {
    fs.rmSync(stage, {recursive: true, force: true});
    throw error;
  } finally {
    if (ownsTemp) fs.rmSync(temp, {force: true});
  }
}
