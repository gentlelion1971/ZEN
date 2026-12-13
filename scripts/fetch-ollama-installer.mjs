// Optional offline Windows bundle. Online setup uses the same pinned release.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runtimeAsset, verifyRuntime} from '../dist/main/ollama-runtime.js';

const root = fileURLToPath(new URL('../build-resources/', import.meta.url));
const asset = runtimeAsset('win32','x64');
const target = path.join(root, asset.name);
fs.mkdirSync(root,{recursive:true});
if (fs.existsSync(target)) {
  await verifyRuntime(target, asset);
} else {
  const stage = fs.mkdtempSync(path.join(root,'download-'));
  try {
    const file = path.join(stage, asset.name);
    await promisify(execFile)('curl',['-fsSL','--proto','=https','--max-time','1800','-o',file,asset.url]);
    await verifyRuntime(file, asset);
    fs.renameSync(file,target);
  } finally { fs.rmSync(stage,{recursive:true,force:true}); }
}
console.log('Verified ' + asset.name);
