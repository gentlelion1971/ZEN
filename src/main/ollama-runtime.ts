import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {promisify} from 'node:util';
import {execFile, spawn} from './background-process.js';
import release from './ollama-release.json' with {type: 'json'};

export function runtimeAsset(platform: NodeJS.Platform = process.platform, arch: string = process.arch) {
  if (arch !== 'arm64' && arch !== 'x64') throw Error('Unsupported CPU architecture');
  const name = platform === 'win32' ? 'OllamaSetup.exe' : platform === 'darwin' ? 'ollama-darwin.tgz'
    : platform === 'linux' ? (arch === 'arm64' ? 'ollama-linux-arm64.tar.zst' : 'ollama-linux-amd64.tar.zst') : undefined;
  if (!name) throw Error('Unsupported operating system');
  return {name, ...release.assets[name], url: 'https://github.com/ollama/ollama/releases/download/' + release.version + '/' + name};
}

export async function verifyRuntime(file: string, expected: {size: number; sha256: string}) {
  const stat = await fs.promises.lstat(file);
  if (!stat.isFile() || stat.size !== expected.size) throw Error('Incomplete Ollama installer');
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  if (hash.digest('hex') !== expected.sha256) throw Error('Ollama installer checksum mismatch');
}

const binary = (dir: string) => path.join(dir, process.platform === 'darwin' ? 'ollama' : 'bin/ollama');
const home = (root: string) => path.join(root, 'runtimes', 'ollama-' + release.version + '-' + process.arch);
export function installedRuntime(root: string) {
  const file = binary(home(root));
  return process.platform !== 'win32' && fs.existsSync(file) ? file : undefined;
}

export async function unpackRuntime(root: string, archive: string) {
  if (process.platform === 'win32') throw Error('Windows requires the signed installer');
  await verifyRuntime(archive, runtimeAsset());
  const target = home(root);
  await fs.promises.mkdir(path.dirname(target), {recursive:true});
  const stage = await fs.promises.mkdtemp(target + '.stage-');
  try {
    await promisify(execFile)('/usr/bin/tar', ['-xf',archive,'-C',stage], {timeout:600000});
    await fs.promises.access(binary(stage), fs.constants.X_OK);
    await fs.promises.rename(stage, target);
    return binary(target);
  } catch (error) {
    await fs.promises.rm(stage, {recursive:true,force:true});
    throw error;
  }
}

let starting: Promise<void> | undefined;
export function startRuntime(exe: string): Promise<void> {
  if (starting) return starting;
  starting = new Promise<void>((resolve,reject) => {
    const child = spawn(exe, ['serve'], {stdio:'ignore', detached:true,
      env:{...process.env, OLLAMA_HOST:'127.0.0.1:11434', OLLAMA_NO_CLOUD:'1'}});
    child.once('error', reject);
    child.once('spawn', () => {child.unref(); resolve();});
    child.once('close', () => {starting = undefined;});
  });
  return starting;
}
