// Standalone Node-based installer. No ZEN, Electron, or LLM required.
import fs from 'node:fs';
import { maintenanceNames, workspacePattern } from './migration-identifiers.mjs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { acceptanceTestArgs, acceptanceLoaderArgs, runtimeAcceptanceArgs } from './acceptance-tests.mjs';
const G=1024**3;
const win=process.platform==='win32';
const mac=process.platform==='darwin';
const source=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const config=win?path.join(process.env.LOCALAPPDATA||os.homedir(),'ZENMaintenance'):mac?path.join(os.homedir(),'Library','Application Support','ZENMaintenance'):path.join(process.env.XDG_STATE_HOME||path.join(os.homedir(),'.local','state'),'zen');
const pkgAt=p=>JSON.parse(fs.readFileSync(path.join(p,'package.json'),'utf8').replace(/^\uFEFF/,''));
const json=(p,fallback=null)=>{try{return JSON.parse(fs.readFileSync(p,'utf8').replace(/^\uFEFF/,''));}catch{return fallback;}};
const exists=p=>fs.existsSync(p);
const emptyDir=p=>{try{return fs.statSync(p).isDirectory()&&fs.readdirSync(p).length===0;}catch{return false;}};
const canonical=p=>{let q=path.resolve(p);try{q=fs.realpathSync(q);}catch{}return win?q.toLowerCase():q;};
function isInstall(p){try{return pkgAt(p).name==='zen-desktop' && exists(path.join(p,'src','main','main.ts'));}catch{return false;}}
function free(p){try{let q=p;while(!exists(q)){const next=path.dirname(q);if(q===next)return null;q=next;}const s=fs.statfsSync(q);return Number(s.bavail)*Number(s.bsize);}catch{return null;}}
function writable(p){try{let q=p;while(!exists(q)){const next=path.dirname(q);if(next===q)return false;q=next;}fs.accessSync(q,fs.constants.W_OK);return true;}catch{return false;}}
function probe(cmd,args,env={}){const r=spawnSync(cmd,args,{env:{...process.env,...env},encoding:'utf8',timeout:15000,windowsHide:true,maxBuffer:4*1024*1024});return r.status===0?r.stdout.trim():null;}
const ps=s=>probe('powershell.exe',['-NoProfile','-NonInteractive','-Command',s]);
export function modelPlan({ramBytes,vramBytes,installed=[]}){
 const resident='qwen3:1.7b';
 const choices=vramBytes>=8*G&&ramBytes>=12*G?['qwen3:8b','qwen2.5:7b','qwen3:4b',resident]:ramBytes>=12*G?['qwen3:4b','qwen2.5:7b',resident]:ramBytes>=8*G?['qwen3:4b',resident]:[resident];
 const preferred=choices.find(t=>installed.includes(t))||choices[0];
 return {resident,preferred,required:[...new Set([resident,preferred])], estimatedBytes:{'qwen3:1.7b':2*G,'qwen3:4b':4*G,'qwen3:8b':7*G,'qwen2.5:7b':6*G}};
}
// Model inventory from the running provider is authoritative for reuse.
 // On Windows a single existing compatible model can serve both roles.
 // No additional weights are required merely to create a second role.
export function planWindowsModels(hw,installed=[]){
 const fallback=modelPlan({...hw,installed});
 const choices=hw.ramBytes>=12*G&&hw.vramBytes>=8*G
  ?['qwen3.5:9b','qwen3:8b','qwen3:8b-q8_0','qwen2.5:7b','qwen3:4b','qwen3:1.7b']
  :hw.ramBytes>=12*G?['qwen3:4b','qwen2.5:7b','qwen3:1.7b']
  :hw.ramBytes>=8*G?['qwen3:4b','qwen3:1.7b']:['qwen3:1.7b'];
 const tag=choices.find(t=>installed.includes(t));
 return tag?{...fallback,resident:tag,preferred:tag,required:[tag],reused:true}: {...fallback,reused:false};
}
export function checkStageCapacity({destination,sourceBytes=0,reusedDependencyBytes=0,available=free,canWrite=writable}){
 const bytes=available(destination);
 const requiredBytes=Math.max(6*G,sourceBytes+reusedDependencyBytes+3*G);
 if(!Number.isFinite(sourceBytes)||!Number.isFinite(reusedDependencyBytes)||sourceBytes<0||reusedDependencyBytes<0||
    !canWrite(destination)||!Number.isFinite(bytes)||bytes<requiredBytes)
  throw Error('The installation disk lacks verified writable staging space. Need at least '+Math.ceil(requiredBytes/G)+' GiB.');
 return {freeBytes:bytes,requiredBytes,sourceBytes,reusedDependencyBytes};
}
function treeBytes(p){
 const st=fs.lstatSync(p);
 if(st.isSymbolicLink())return 0;
 if(st.isFile())return st.size;
 if(!st.isDirectory())throw Error('Unexpected file type in staging inventory');
 return fs.readdirSync(p).reduce((sum,n)=>sum+treeBytes(path.join(p,n)),0);
}
export function chooseDestination({explicit,registered,legacy=[],candidates=[],preferred,sourcePath,existsInstall=isInstall,available=free,canWrite=writable}){
 if(explicit)return {path:path.resolve(explicit),reason:'Explicit installation location'};
 if(registered&&existsInstall(registered))return {path:registered,reason:'Registered existing installation'};
 const old=[...new Set(legacy.filter(existsInstall).map(p=>path.resolve(p)))];
 if(old.length>1)throw Error('Multiple existing installations found. Choose the installation folder once.');
 if(old.length===1)return {path:old[0],reason:'Existing installation (preserve location and data)'};
 const possible=candidates.filter(p=>canonical(p)!==canonical(sourcePath)&&canWrite(p)&&(!exists(p)||emptyDir(p)||existsInstall(p))).map(p=>({p,free:available(p)})).filter(x=>x.free!==null&&x.free>=10*G).sort((a,b)=>b.free-a.free);
 if(!possible.length)throw Error('No writable installation location has at least 10 GiB available. Free some space or choose a disk.');
 if(preferred&&possible.some(({p})=>canonical(p)===canonical(preferred)))return {path:preferred,reason:'Preferred installation location'};
 return {path:possible[0].p,reason:'Writable location with the most free storage'};
}
function hardware(){
 const nvidia=probe('nvidia-smi',['--query-gpu=name,memory.total','--format=csv,noheader,nounits']);
 const gpus=nvidia?nvidia.split(/\r?\n/).map(line=>{const i=line.lastIndexOf(',');return {name:line.slice(0,i).trim(),vramBytes:Number(line.slice(i+1).trim())*1024**2};}):[];
 const other=win?ps('Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name'):mac?probe('system_profiler',['SPDisplaysDataType']):probe('lspci',['-nn']);
 let roots=[];
 if(win){try{const d=JSON.parse(ps('Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | Select-Object -ExpandProperty DeviceID | ConvertTo-Json -Compress')||'[]');roots=(Array.isArray(d)?d:[d]).map(x=>x+'\\');}catch{}}
 else if(!mac) {const raw=probe('findmnt',['-J','-o','TARGET,FSTYPE']);try{const f=JSON.parse(raw||'{}');const visit=x=>{if(['ext4','btrfs','xfs','zfs','f2fs'].includes(x.fstype)&&!['/','/home'].includes(x.target))roots.push(x.target);for(const c of x.children||[])visit(c);};for(const x of f.filesystems||[])visit(x);}catch{}}
 return {platform:process.platform,arch:process.arch,os:os.release(),cpu:os.cpus()[0]?.model,cores:os.cpus().length,ramBytes:os.totalmem(),freeRamBytes:os.freemem(),gpus,otherGpu:other,vramBytes:Math.max(0,...gpus.map(g=>g.vramBytes||0)),roots};
}
function depFingerprint(p){const l=json(path.join(p,'package-lock.json'));if(!l?.packages)return '';const pkgs=Object.entries(l.packages).filter(([k])=>k!=='').sort(([a],[b])=>a.localeCompare(b));const p0=pkgAt(p);return createHash('sha256').update(JSON.stringify([pkgs,p0.dependencies,p0.devDependencies,p0.optionalDependencies,p0.allowScripts])).digest('hex');}
const excluded=new Set(['node_modules','dist','dist-packaged','out','.git','.npm-cache','.zen-install.json','install-report.json','update-log','backups']);
function managedEntries(p){const dirs=new Set(['src','scripts','test','python','companion-ios','voice-eval']);const files=/^(?:package(?:-lock)?\.json|tsconfig(?:\.[a-z]+)?\.json|vite\.config\.ts|electron-builder\.yml|[A-Z][A-Z0-9._-]*\.(?:md|txt|cmd|ps1|sh|command)|LICENSE|\.gitignore|[a-z_]+\.traineddata|image-model\.js|image-turn\.js|math-function\.js)$/;return fs.readdirSync(p,{withFileTypes:true}).filter(x=>!excluded.has(x.name)&&!x.isSymbolicLink()&&(x.isDirectory()?dirs.has(x.name):x.isFile()&&files.test(x.name))).map(x=>x.name);}
// Never mkdir an existing Windows drive root: Node can return EPERM even
// with recursive:true. Only create missing components, and verify directories.
export function ensureDirectory(dir,io=fs,pathApi=path){
 try{if(!io.statSync(dir).isDirectory())throw Error('Not a directory: '+dir);return;}catch(e){if(e.code!=='ENOENT')throw e;}
 const parent=pathApi.dirname(dir);if(parent===dir)throw Error('Installation volume is unavailable: '+dir);
 ensureDirectory(parent,io,pathApi);
 try{io.mkdirSync(dir);}catch(e){if(e.code!=='EEXIST'||!io.statSync(dir).isDirectory())throw e;}
}
// Prefer a same-volume sibling workspace. Existing installations may be
// writable even when the drive root is not; fall back within the installation.
export function createInstallWorkspace(dest,existing,io=fs,pathApi=path){
 const parent=pathApi.dirname(dest);ensureDirectory(parent,io,pathApi);
 let root;
 try{root=io.mkdtempSync(pathApi.join(parent,'.zen-work-'));}
 catch(e){if(!existing||!['EPERM','EACCES','EROFS'].includes(e.code))throw e;
  const local=pathApi.join(dest,'.zen-maintenance');ensureDirectory(local,io,pathApi);
  root=io.mkdtempSync(pathApi.join(local,'work-'));
 }
 return {root,stage:pathApi.join(root,'stage'),backup:pathApi.join(root,'backup'),cache:pathApi.join(root,'cache')};
}
// lstat also recognizes dangling links, unlike existsSync.
function entryStat(p){try{return fs.lstatSync(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function preflightEntries(stage,dest,names){
 const seen=new Set(),present=[];
 for(const n of names){
  if(typeof n!=='string'||!n||n==='.'||n==='..'||/[\\/:]/.test(n)||n!==path.basename(n)||n==='BACKUP-MANIFEST.json')
   throw Error('Invalid managed entry');
  const key=win?n.toLowerCase():n;
  if(seen.has(key))throw Error('Duplicate managed entry');
  seen.add(key);
  const src=entryStat(path.join(stage,n)),dst=entryStat(path.join(dest,n));
  if(!src)throw Error('Staged entry missing: '+n);
  if(src.isSymbolicLink()||dst?.isSymbolicLink()||(!src.isFile()&&!src.isDirectory())||
     (dst&&(!dst.isFile()&&!dst.isDirectory()||src.isDirectory()!==dst.isDirectory())))
   throw Error('Unsafe managed entry or incompatible destination: '+n);
  if(dst)present.push(n);
 }
 return present;
}
// All replaced files are moved into a same-volume backup before stage files are committed.
// A failed rename rolls back the files already changed. Unmanaged files are not touched.
export function commitStage(stage,dest,backup,names,move=fs.renameSync,finalize=()=>{}){
 ensureDirectory(dest);ensureDirectory(backup);const saved=[],added=[];
 try{
  if(!emptyDir(backup)||fs.lstatSync(backup).isSymbolicLink())throw Error('Backup must be a new empty directory');
  const present=preflightEntries(stage,dest,names);
  for(const n of names){const dst=path.join(dest,n),src=path.join(stage,n);
   if(present.includes(n)){move(dst,path.join(backup,n));saved.push(n);}
   move(src,dst);added.push(n);
  }
  finalize(saved);
 }
 catch(e){
  const failures=[],blocked=new Set();
  for(const n of added.reverse())try{move(path.join(dest,n),path.join(stage,n));}catch(x){blocked.add(n);failures.push(String(x));}
  for(const n of saved.reverse())try{
   if(blocked.has(n)||entryStat(path.join(dest,n)))throw Error('Refusing to overwrite surviving entry during rollback: '+n);
   move(path.join(backup,n),path.join(dest,n));
  }catch(x){failures.push(String(x));}
  if(failures.length)throw Object.assign(Error(`${e}; rollback incomplete, recover from ${backup}: ${failures.join('; ')}`),{rollbackIncomplete:true});
  throw Object.assign(Error(String(e)),{rollbackComplete:true,cause:e});
 }
}
// Keep the registry switch inside the rollback boundary. A failed disk write
// must leave the old installation and registration usable together.
function writeRecord(file, value) {
 const temp = file + '.' + randomUUID() + '.tmp';
 try {
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), {flag:'wx', mode:0o600, flush:true});
  fs.renameSync(temp, file);
 } catch (error) {
  if (error.code!=='EEXIST') fs.rmSync(temp,{force:true});
  throw error;
 }
}

// Retry only the failed rename, inside the existing rollback boundary.
export function moveWithLockRecovery(from,to,dest,{move=fs.renameSync,release=dir=>windowsZenProcesses(dir,true),
 wait=ms=>Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms)}={}){
 for(let attempt=0;;attempt++){
  try{return move(from,to);}
  catch(error){
   if(attempt>=3||!['EBUSY','EPERM','EACCES'].includes(error.code))throw error;
   if(attempt===0 && path.dirname(from)===dest)release(dest);
   wait(250*2**attempt);
  }
 }
}
// A single per-user pending receipt survives interruption before registration.
// Never guess whether a partial upgrade is safe from folder names alone.
export function pendingInstall(registryFile){
 const file=registryFile+'.pending';
 try{
  const stat=entryStat(file);
  if(!stat)return null;
  if(!stat.isFile()||stat.isSymbolicLink())throw Error('Unsafe pending receipt');
  const receipt=JSON.parse(fs.readFileSync(file,'utf8'));
  if(receipt.schema!==1||typeof receipt.id!=='string'||typeof receipt.destination!=='string'||
     typeof receipt.version!=='string'||typeof receipt.backup!=='string'||typeof receipt.stage!=='string'||
     !Array.isArray(receipt.entries)||!Array.isArray(receipt.previousEntries))throw Error('Invalid pending receipt');
  const current=json(registryFile);
  let committed=false;
  if(current?.transactionId===receipt.id&&current.version===receipt.version&&
     current.path===receipt.destination&&current.backup===(receipt.previousVersion?receipt.backup:null)){
   try{committed=pkgAt(receipt.destination).version===receipt.version&&
       exists(path.join(receipt.destination,'dist','renderer','index.html')) &&
       (!Object.hasOwn(receipt,'stagedHashes') || (
         matchesBuild(receipt.destination,receipt.stagedHashes) &&
         (!receipt.previousVersion || matchesBuild(receipt.backup,{
           packageHash:receipt.previousPackageHash,rendererHash:receipt.previousRendererHash
         }))
       ));}catch{}
  }
  return {file,status:committed?'committed':'interrupted',receipt};
 }catch(error){return {file,status:'unreadable',reason:String(error)};}
}
// Recovery is limited to the exact managed entries and workspace recorded by
// the installer. No profile, model, credential or arbitrary data path is moved.
function recoveryEntry(n){
 return typeof n==='string' && n===path.basename(n) && !/[\\/:]/.test(n) &&
  (['src','scripts','test','python','companion-ios','voice-eval','node_modules','dist',
    'install-report.json','.zen-install.json'].includes(n) ||
   /^(?:package(?:-lock)?\.json|tsconfig(?:\.[a-z]+)?\.json|vite\.config\.ts|electron-builder\.yml|[A-Z][A-Z0-9._-]*\.(?:md|txt|cmd|ps1|sh|command)|LICENSE|\.gitignore|[a-z_]+\.traineddata|image-model\.js|image-turn\.js|math-function\.js)$/.test(n));
}
function recoveryDirectory(p,optional=false){
 const st=entryStat(p);
 if(!st&&optional)return;
 if(!st?.isDirectory()||st.isSymbolicLink()||canonical(p)!==(win?path.resolve(p).toLowerCase():path.resolve(p)))
  throw Error('Unsafe recovery directory: '+p);
}
function fileFingerprint(file){
 const st=entryStat(file);
 if(!st)return null;
 if(!st.isFile()||st.isSymbolicLink())throw Error('Unsafe recovery file: '+file);
 return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
// Bind both sides of the rename to the bytes inspected before the transaction.
// A version string alone cannot identify successive builds of the same version.
function buildHashes(dir){
 return {packageHash:fileFingerprint(path.join(dir,'package.json')),
  rendererHash:fileFingerprint(path.join(dir,'dist','renderer','index.html'))};
}
function matchesBuild(dir,expected){
 const actual=buildHashes(dir);
 return !!actual.packageHash && !!actual.rendererHash &&
  actual.packageHash===expected?.packageHash && actual.rendererHash===expected?.rendererHash;
}
function recoveryLayout(receipt){
 const {destination:dest,stage,backup,entries,previousEntries}=receipt;
 if(![dest,stage,backup].every(p=>path.isAbsolute(p)&&path.resolve(p)===p))
  throw Error('Invalid recovery paths');
 const root=path.dirname(stage),parent=path.dirname(root);
 const sibling=parent===path.dirname(dest)&&workspacePattern.test(path.basename(root));
 const nested=maintenanceNames.some(n=>parent===path.join(dest,n))&&/^work-[\w-]+$/.test(path.basename(root));
 if(stage!==path.join(root,'stage')||backup!==path.join(root,'backup')||dest===root||(!sibling&&!nested))
  throw Error('Unrecognized recovery workspace');
 for(const p of [parent,root,stage])recoveryDirectory(p);
 recoveryDirectory(dest,true);recoveryDirectory(backup,true);
 const keys=entries.map(n=>win?String(n).toLowerCase():n);
 if((receipt.previousVersion!==null&&typeof receipt.previousVersion!=='string')||
    !['registryBefore','previousPackageHash','previousRendererHash'].every(k=>!Object.hasOwn(receipt,k)||receipt[k]===null||/^[a-f0-9]{64}$/.test(receipt[k]))||
    !entries.every(recoveryEntry)||new Set(keys).size!==entries.length||
    new Set(previousEntries).size!==previousEntries.length||!previousEntries.every(n=>entries.includes(n))||
    !entries.includes('package.json')||!entries.includes('dist')||
    (receipt.previousVersion&&!previousEntries.includes('package.json'))||
    (!receipt.previousVersion&&previousEntries.length))
  throw Error('Invalid recovery entry list');
 if(entryStat(backup)&&fs.readdirSync(backup).some(n=>n!=='BACKUP-MANIFEST.json'&&!previousEntries.includes(n)))
  throw Error('Unexpected entry in rollback backup');
 return {dest,stage,backup,root,entries,previousEntries};
}
function recoveryMoves(layout){
 const {dest,stage,backup,entries,previousEntries}=layout;
 const moves=[];
 for(const n of [...entries].reverse()){
  const src=path.join(stage,n),dst=path.join(dest,n),old=path.join(backup,n);
  const a=entryStat(src),b=entryStat(dst),c=entryStat(old),had=previousEntries.includes(n);
  const stats=[a,b,c].filter(Boolean);
  if(stats.some(x=>x.isSymbolicLink()||(!x.isFile()&&!x.isDirectory()))||
     stats.some(x=>x.isDirectory()!==stats[0].isDirectory()))
   throw Error('Unsafe recovery entry: '+n);
  if(had){
   if(a&&b&&!c)continue; // Not moved, or already restored.
   if(a&&!b&&c){moves.push([old,dst]);continue;}
   if(!a&&b&&c){moves.push([dst,src],[old,dst]);continue;}
  }else{
   if(a&&!b&&!c)continue;
   if(!a&&b&&!c){moves.push([dst,src]);continue;}
  }
  throw Error('Ambiguous recovery state; original files retained: '+n);
 }
 return moves;
}
// Caller must hold the per-user installer lock. All renames are reversible
// and the receipt remains until the old build is verified. No recursive delete.
export function recoverInterruptedInstall(registryFile,{isRunning=runningAt,move=fs.renameSync}={}){
 const pending=pendingInstall(registryFile);
 if(!pending)return {status:'nothing-to-recover'};
 if(pending.status==='unreadable')throw Error('Unreadable recovery receipt; preserve it for review.');
 if(pending.status==='committed'){
  fs.unlinkSync(pending.file);return {status:'already-committed'};
 }
 const r=pending.receipt,l=recoveryLayout(r),current=json(registryFile);
 if(current?.transactionId===r.id)throw Error('Published installation failed verification; automatic rollback stopped.');
 if(Object.hasOwn(r,'registryBefore')){
  if(fileFingerprint(registryFile)!==r.registryBefore)throw Error('Registration changed since staging; recovery stopped.');
 }else if(entryStat(registryFile)&&(!current||current.version!==r.previousVersion||current.path!==l.dest)){
  throw Error('Legacy receipt does not match registered installation.');
 }
 if(isRunning(l.dest))throw Error('Close the affected ZEN installation before recovery.');
 const moves=recoveryMoves(l);
 if(r.previousVersion){
  const original=n=>path.join(entryStat(path.join(l.backup,n))?l.backup:l.dest,n);
  if(json(original('package.json'))?.version!==r.previousVersion)throw Error('Original package version could not be verified.');
  if(r.previousEntries.includes('dist')&&!entryStat(path.join(original('dist'),'renderer','index.html'))?.isFile())
   throw Error('Original renderer could not be verified.');
  if(r.previousPackageHash&&fileFingerprint(original('package.json'))!==r.previousPackageHash)
   throw Error('Original package checksum mismatch.');
  if(r.previousRendererHash&&fileFingerprint(path.join(original('dist'),'renderer','index.html'))!==r.previousRendererHash)
   throw Error('Original renderer checksum mismatch.');
 }
 for(const [from,to] of moves){
  if(entryStat(to))throw Error('Recovery destination appeared unexpectedly: '+to);
  if(!entryStat(from))throw Error('Recovery source disappeared: '+from);
  move(from,to);
 }
 if(recoveryMoves(l).length)throw Error('Recovery incomplete; receipt preserved.');
 if(r.previousVersion&&pkgAt(l.dest).version!==r.previousVersion)throw Error('Restored package verification failed.');
 if(Object.hasOwn(r,'registryBefore')&&fileFingerprint(registryFile)!==r.registryBefore)throw Error('Registration changed during recovery.');
 fs.unlinkSync(pending.file);
 return {status:'rolled-back',destination:l.dest,previousVersion:r.previousVersion,workspace:l.root};
}
function requireSettledInstall(registryFile,{clear=false}={}){
 const pending=pendingInstall(registryFile);
 if(!pending)return;
 if(pending.status==='committed'){
  if(clear)fs.unlinkSync(pending.file);
  return;
 }
 throw Error('An interrupted installation requires recovery before another install. Preserve its files and inspect '+pending.file);
}
export function installStage({stage,dest,backup,entries,existing,version,registryFile,logFile,writeRegistration=writeRecord,moveEntry}) {
 if (!existing && exists(dest) && !emptyDir(dest))
  throw Object.assign(Error('Installation folder changed during staging'),{rollbackComplete:true});
 const file=registryFile+'.pending';
 let receipt;
 try{
  requireSettledInstall(registryFile,{clear:true});
  if(existing&&pkgAt(dest).version!==existing)throw Error('Installed version changed during staging');
  if(pkgAt(stage).version!==version||!exists(path.join(stage,'dist','renderer','index.html')))
   throw Error('Staged version or renderer verification failed');
  const previousEntries=preflightEntries(stage,dest,entries);
  receipt={schema:1,id:randomUUID(),destination:dest,stage,backup,version,previousVersion:existing||null,entries,previousEntries,
   stagedHashes:buildHashes(stage),registryBefore:fileFingerprint(registryFile),previousPackageHash:existing?fileFingerprint(path.join(dest,'package.json')):null,
   previousRendererHash:existing?fileFingerprint(path.join(dest,'dist','renderer','index.html')):null};
  // Exclusive creation prevents overwriting an unresolved receipt. Flush
  // before moving any application files. A torn receipt fails closed.
  fs.writeFileSync(file,JSON.stringify(receipt,null,2),{flag:'wx',mode:0o600,flush:true});
 }catch(error){
  if(!entryStat(file))throw Object.assign(Error(String(error)),{rollbackComplete:true,cause:error});
  throw error;
 }
 const move=moveEntry??(win?(from,to)=>moveWithLockRecovery(from,to,dest):fs.renameSync);
 try{
  commitStage(stage,dest,backup,entries,move,saved=>{
   if (pkgAt(dest).version !== version || !matchesBuild(dest,receipt.stagedHashes))
    throw Error('Installed version or renderer verification failed');
   if (existing) {
    if (pkgAt(backup).version !== existing || !saved.includes('package.json') ||
        !matchesBuild(backup,{packageHash:receipt.previousPackageHash,rendererHash:receipt.previousRendererHash}))
     throw Error('Rollback package verification failed');
    writeRecord(path.join(backup,'BACKUP-MANIFEST.json'),{
     destination:dest,previousVersion:existing,installedVersion:version,
     hashes:{packageHash:receipt.previousPackageHash,rendererHash:receipt.previousRendererHash},
     entries:saved,createdAt:new Date().toISOString(),
    });
   }
   writeRegistration(registryFile,{path:dest,version,backup:existing?backup:null,log:logFile,transactionId:receipt.id});
  });
 }catch(error){
  if(error.rollbackComplete){
   // A successful rename reversal is not sufficient evidence of restoration.
   // Preserve the receipt and workspace if the original bytes or registry differ.
   try{
    if(fileFingerprint(registryFile)!==receipt.registryBefore ||
       (existing && (fileFingerprint(path.join(dest,'package.json'))!==receipt.previousPackageHash ||
        fileFingerprint(path.join(dest,'dist','renderer','index.html'))!==receipt.previousRendererHash)))
     throw Error('Restored installation checksum mismatch');
   }catch(verificationError){
    throw Object.assign(Error('Rollback verification failed; recovery receipt preserved: '+verificationError),{rollbackIncomplete:true,cause:error});
   }
   try{fs.unlinkSync(file);}catch{/* Keep unresolved receipt for review. */}
  }
  throw error;
 }
 // Registration is the commit point. A failed receipt cleanup must never
 // roll back the application behind a successfully published registry.
 try{fs.unlinkSync(file);}catch{/* Next locked install can clear committed receipt. */}
}

// Clean only the exact workspace created by this invocation. Keep evidence on
// uncertain/partial rollback, and never remove the live application or data.
export function cleanInstallWorkspace(workspace,{committed=false,commitStarted=false,rollbackComplete=false}={}){
 if(!workspace)return {removed:[],preserved:false};
 const {root,stage,cache,backup}=workspace;
 if([stage,cache,backup].some((p,i)=>path.resolve(p)!==path.join(path.resolve(root),['stage','cache','backup'][i])))throw Error('Invalid workspace layout');
 if(commitStarted&&!committed&&!rollbackComplete)return {removed:[],preserved:true};
 if(exists(root)&&fs.lstatSync(root).isSymbolicLink())throw Error('Unexpected workspace symlink');
 const removed=[];
 for(const dir of [stage,cache]){
  if(exists(dir)){if(fs.lstatSync(dir).isSymbolicLink())throw Error('Unexpected workspace symlink');fs.rmSync(dir,{recursive:true,force:true,maxRetries:3,retryDelay:100});removed.push(dir);}
 }
 if(exists(backup)&&!fs.lstatSync(backup).isSymbolicLink()){
  const manifest=path.join(backup,'BACKUP-MANIFEST.json');
  if(rollbackComplete&&!committed&&exists(manifest)&&fs.lstatSync(manifest).isFile()&&fs.readdirSync(backup).length===1)
   fs.unlinkSync(manifest);
  if(emptyDir(backup))fs.rmdirSync(backup);
 }
 if(exists(root)&&emptyDir(root)&&!fs.lstatSync(root).isSymbolicLink())fs.rmdirSync(root);
 return {removed,preserved:false};
}
// For the plan/report only. Incomplete and unregistered workspaces may
// contain the sole surviving copy of a user's installation after a crash.
export function recoveryInventory(destination, registeredBackup) {
 const found = [];
 for (const parent of [path.dirname(destination), ...maintenanceNames.map(n=>path.join(destination,n))]) {
  try {
   if (fs.lstatSync(parent).isSymbolicLink()) continue;
   for (const entry of fs.readdirSync(parent,{withFileTypes:true})) {
    const pattern = parent===path.dirname(destination) ? workspacePattern : /^work-[\w-]+$/;
    if (!entry.isDirectory() || !pattern.test(entry.name)) continue;
    const root = path.join(parent,entry.name);
    const backup = path.join(root,'backup');
    if (!exists(backup) || fs.lstatSync(backup).isSymbolicLink()) continue;
    if (registeredBackup && canonical(backup)===canonical(registeredBackup)) continue;
    const record = path.join(backup,'BACKUP-MANIFEST.json');
    if (!exists(record) || !fs.lstatSync(record).isFile()) continue;
    const info = json(record);
    if (typeof info?.destination!=='string' || canonical(info.destination)!==canonical(destination)) continue;
    found.push({root,action:'preserve for recovery review'});
   }
  } catch { /* Inaccessible directories are left alone. */ }
 }
 return found;
}

// Retire the previous *registered* rollback only after the new backup and
// installation record are committed. Unknown and interrupted workspaces are
// never automatically deleted.
export function retireRegisteredBackup(previous,destination,newBackup){
 if(!previous||typeof previous.path!=='string'||!previous.version||typeof previous.backup!=='string'||canonical(previous.path||'')!==canonical(destination))return false;
 const old=path.resolve(previous.backup), root=path.dirname(old), parent=path.dirname(root);
 if(path.basename(old)!=='backup'||canonical(old)===canonical(newBackup)||!exists(old))return false;
 if(!exists(newBackup)||[newBackup,path.dirname(newBackup),parent].some(x=>fs.lstatSync(x).isSymbolicLink()))return false;
 const replacement=json(path.join(newBackup,'BACKUP-MANIFEST.json'));
 if(!replacement?.installedVersion||typeof replacement.destination!=='string'||canonical(replacement.destination)!==canonical(destination)||
   replacement.previousVersion!==previous.version||!Array.isArray(replacement.entries)||
   !replacement.entries.includes('package.json')||json(path.join(newBackup,'package.json'))?.version!==previous.version||
   json(path.join(destination,'package.json'))?.version!==replacement.installedVersion)return false;
 // Preserve the last known rollback if its replacement was damaged after registration.
 if(Object.hasOwn(replacement,'hashes')&&!matchesBuild(newBackup,replacement.hashes))return false;
 if(replacement.entries.some(n=>typeof n!=='string'||n!==path.basename(n)||n==='.'||n==='..'||
   !exists(path.join(newBackup,n))||fs.lstatSync(path.join(newBackup,n)).isSymbolicLink()))return false;
 const sibling=canonical(parent)===canonical(path.dirname(destination))&&workspacePattern.test(path.basename(root));
 const nested=maintenanceNames.some(name=>canonical(parent)===canonical(path.join(destination,name)));
 if(!sibling&&!(nested&&/^work-[\w-]+$/.test(path.basename(root))))return false;
 if([root,old].some(x=>fs.lstatSync(x).isSymbolicLink()))return false;
 const manifest=json(path.join(old,'BACKUP-MANIFEST.json'));
 if(!manifest||typeof manifest.destination!=='string'||canonical(manifest.destination)!==canonical(destination)||manifest.installedVersion!==previous.version||!Array.isArray(manifest.entries))return false;
 if(manifest.entries.some(n=>typeof n!=='string'||n!==path.basename(n)||n==='.'||n==='..'))return false;
 const allowed=new Set([...manifest.entries,'BACKUP-MANIFEST.json']);
 if(fs.readdirSync(old,{withFileTypes:true}).some(e=>!allowed.has(e.name)||e.isSymbolicLink()))return false;
 fs.rmSync(old,{recursive:true,force:true,maxRetries:3,retryDelay:100});
 if(emptyDir(root))fs.rmdirSync(root);
 return true;
}
let logFile='';
function log(s){const line=`${new Date().toISOString()} ${s}`;console.log(line);if(logFile)fs.appendFileSync(logFile,line+'\n');}
function run(cmd,args,{cwd=source,env={},quiet=false}={}){return new Promise((resolve,reject)=>{
 log(`Running ${cmd} ${args.join(' ')}`);const child=spawn(cmd,args,{cwd,env:{...process.env,...env},windowsHide:true,stdio:['ignore','pipe','pipe']});
 for(const stream of [child.stdout,child.stderr])stream.on('data',d=>{if(!quiet)process.stdout.write(d);if(logFile)fs.appendFileSync(logFile,d);});child.on('error',reject);child.on('close',code=>code===0?resolve():reject(Error(`${cmd} failed (exit ${code})`)));});}
// Use npm's JavaScript CLI to avoid Windows .cmd quoting and ExecutionPolicy issues.
function npmCli(){const candidates=[path.join(path.dirname(process.execPath),'node_modules','npm','bin','npm-cli.js'),path.join(path.dirname(process.execPath),'..','lib','node_modules','npm','bin','npm-cli.js'),'/usr/share/nodejs/npm/bin/npm-cli.js','/usr/lib/node_modules/npm/bin/npm-cli.js'];const found=candidates.find(exists);if(found)return found;const p=win?null:probe('which',['npm']);if(p){const real=fs.realpathSync(p);if(real.endsWith('.js'))return real;}throw Error('npm is missing from this Node installation.');}
const npm=(args,cwd)=>run(process.execPath,[npmCli(),...args],{cwd});
function electronPath(p){return path.join(p,'node_modules','electron','dist',win?'electron.exe':mac?'Electron.app/Contents/MacOS/Electron':'electron');}
async function download(url,file){const r=await fetch(url,{signal:AbortSignal.timeout(600000)});if(!r.ok||!r.body)throw Error(`Download failed (${r.status}) ${url}`);await pipeline(Readable.fromWeb(r.body),fs.createWriteStream(file));}
async function sha(file){const hash=createHash('sha256');for await(const chunk of fs.createReadStream(file))hash.update(chunk);return hash.digest('hex');}
async function fixElectron(stage){
 const ep=electronPath(stage);const root=path.join(stage,'node_modules','electron');const dist=path.join(root,'dist');const version=json(path.join(root,'package.json'))?.version;if(!version)throw Error('Electron npm package missing');
 if(!exists(ep)){try{await run(process.execPath,[path.join(root,'install.js')],{cwd:stage});}catch(e){log(`Electron installer failed; using verified release archive: ${e}`);}}
 if(!exists(ep)){
  const name=`electron-v${version}-${process.platform}-${process.arch}.zip`;const base=`https://github.com/electron/electron/releases/download/v${version}`;const tmp=fs.mkdtempSync(path.join(stage,'.electron-download-'));
  try{const checks=path.join(tmp,'SHASUMS256.txt'),zip=path.join(tmp,name);await download(base+'/SHASUMS256.txt',checks);const expected=fs.readFileSync(checks,'utf8').split(/\r?\n/).map(x=>x.trim().split(/\s+/)).find(x=>x[1]?.replace(/^\*/,'')===name)?.[0];if(!expected||!/^\w{64}$/.test(expected))throw Error('Electron checksum missing');await download(base+'/'+name,zip);if(await sha(zip)!==expected.toLowerCase())throw Error('Electron archive checksum mismatch');fs.mkdirSync(dist,{recursive:true});if(win)await run('powershell.exe',['-NoProfile','-NonInteractive','-Command','Expand-Archive -LiteralPath $env:OB_ZIP -DestinationPath $env:OB_DIST -Force -ErrorAction Stop'],{env:{OB_ZIP:zip,OB_DIST:dist}});else if(mac)await run('ditto',['-x','-k',zip,dist]);else await run('unzip',['-oq',zip,'-d',dist]);}
  finally{fs.rmSync(tmp,{recursive:true,force:true});}
 }
 if(!exists(ep))throw Error('Electron runtime missing after repair');fs.writeFileSync(path.join(root,'path.txt'),win?'electron.exe':mac?'Electron.app/Contents/MacOS/Electron':'electron','ascii');
 const actual=probe(ep,['-e','console.log(process.versions.electron)'],{ELECTRON_RUN_AS_NODE:'1'});if(!actual||actual.trim()!==version)throw Error('Electron runtime version check failed: '+actual+' expected '+version);
}
export async function sqlite(stage){const check=()=>run(electronPath(stage),['-e',"const db=new (require('better-sqlite3'))(':memory:');db.prepare('SELECT 1').get();db.close();console.log('SQLite ABI OK')"],{cwd:stage,env:{ELECTRON_RUN_AS_NODE:'1'}});try{await check();}catch{const rebuild=path.join(stage,'node_modules','@electron','rebuild','lib','cli.js');if(exists(rebuild))await run(process.execPath,[rebuild,'-f','-w','better-sqlite3'],{cwd:stage});else await run(process.execPath,[npmCli(),'exec','--offline','--','electron-rebuild','-f','-w','better-sqlite3'],{cwd:stage});await check();}}
// Match only the installed executable in this logon session. Never use
// command-line substrings, which can match another installation or an editor.
// The installed process family: a source installation runs
// node_modules/electron/dist/electron.exe, a packaged installation runs
// ZEN.exe in the destination root. Electron's main/renderer/GPU/utility
// helpers share that executable path, so exact-path matching in this
// logon session identifies the whole family (typically 4 processes)
// without ever matching another installation, an editor, or Ollama.
export function windowsZenExecutablePaths(dest){
 return [path.join(dest,'node_modules','electron','dist','electron.exe'),path.join(dest,'ZEN.exe')];
}
export function windowsZenProcesses(dest,force=false){
 if(!win)throw Error('Windows process inspection requires Windows');
 const exes=windowsZenExecutablePaths(dest);
 for(const exe of exes)
  if(exists(exe)&&canonical(exe)!==path.resolve(exe).toLowerCase())
   throw Error('Cannot verify a redirected ZEN runtime path.');
 const script=`$ErrorActionPreference='Stop'
 $session=(Get-Process -Id $PID).SessionId
 $paths=@($env:ZEN_MAINTENANCE_EXES -split [char]10 | Where-Object { $_ })
 $targets=@(Get-Process -Name electron,ZEN -ErrorAction SilentlyContinue | Where-Object {
   $_.SessionId -eq $session -and $paths -contains $_.Path
 })
 if($env:ZEN_MAINTENANCE_FORCE -eq '1' -and $targets.Count -gt 0){
   # Owned descendants (browser, Python sidecars, MCP helpers) must not
   # be orphaned when the Electron family is force-closed. Descendants
   # are found by parent chain from the exact-path roots only, in this
   # session. Ollama is user-owned: never kill it or its subtree, even
   # if ZEN happened to start it.
   $all=@(Get-CimInstance Win32_Process | Where-Object { $_.SessionId -eq $session })
   $byParent=@{}
   foreach($proc in $all){
     $key=[string]$proc.ParentProcessId
     if(-not $byParent.ContainsKey($key)){$byParent[$key]=@()}
     $byParent[$key]+=$proc
   }
   $rootIds=@($targets | ForEach-Object { [int]$_.Id })
   $descendants=@()
   $queue=@($rootIds | ForEach-Object { @{Id=$_;Depth=0} })
   $seen=@{}
   while($queue.Count -gt 0){
     $item=$queue[0]; $queue=@($queue | Select-Object -Skip 1)
     $children=$byParent[[string]$item.Id]
     if(-not $children){continue}
     foreach($child in $children){
       $childId=[int]$child.ProcessId
       if($seen.ContainsKey($childId)){continue}
       $seen[$childId]=$true
       if($child.Name -ieq 'ollama.exe'){continue}
       if($rootIds -contains $childId){continue}
       $descendants+=@{Id=$childId;Name=$child.Name;Path=$child.ExecutablePath;Depth=($item.Depth+1)}
       $queue+=@{Id=$childId;Depth=($item.Depth+1)}
     }
   }
   foreach($desc in @($descendants | Sort-Object Depth -Descending)){
     try {
       $proc=Get-Process -Id $desc.Id -ErrorAction Stop
       $handle=$proc.Handle
       if($proc.ProcessName -ieq 'ollama'){continue}
       $proc.Kill()
       [void]$proc.WaitForExit(3000)
     } catch { if(-not (Get-Process -Id $desc.Id -ErrorAction SilentlyContinue)){continue} else {throw} }
   }
 }
 foreach($p in $targets){
   try {
     if($p.HasExited){continue}
     if($env:ZEN_MAINTENANCE_FORCE -eq '1'){
       # Keep a handle open while rechecking identity to prevent PID reuse.
       $handle=$p.Handle
       if($paths -notcontains $p.Path -or $p.SessionId -ne $session){throw 'Process identity changed'}
       $p.Kill()
       if(!$p.WaitForExit(3000)){throw 'Timed out waiting for ZEN to close'}
     }
     Write-Output $p.Id
   } catch {if(!$p.HasExited){throw}}
 }`;
 // A cold Windows PowerShell host can exceed the generic discovery deadline.
 // Never replay a possibly partial force operation after timeout.
 const result=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],{
   env:{...process.env,ZEN_MAINTENANCE_EXES:exes.join('\n'),ZEN_MAINTENANCE_FORCE:force?'1':'0'},
   encoding:'utf8',windowsHide:true,timeout:45000,maxBuffer:4*1024*1024
 });
 if(result.status!==0||result.error){
   const reason=result.error?.code??('exit '+result.status);
   throw Error('Cannot verify or close the installed ZEN processes ('+reason+'). The update was stopped.');
 }
 const out=result.stdout.trim();
 const ids=out?out.split(/\s+/).map(Number):[];
 if(ids.some(id=>!Number.isSafeInteger(id)||id<=0))throw Error('Invalid ZEN process identifier');
 if(force&&ids.length)log('Force-closed installed ZEN processes: '+ids.join(', '));
 return ids;
}
function runningAt(dest){if(win)return windowsZenProcesses(dest).length>0;
 if(mac){const result=probe('ps',['-axo','command']);if(result===null)throw Error('Cannot inspect macOS processes');return result.split('\n').some(line=>line.includes(dest+path.sep)&&line.includes('Electron.app'));}
 for(const pid of fs.readdirSync('/proc').filter(x=>/^\d+$/.test(x))){try{const exe=fs.readlinkSync('/proc/'+pid+'/exe');if(exe.startsWith(dest+path.sep)&&exe.includes('electron'))return true;}catch{}}return false;}
// The installer must never leave a resident Electron family behind.
// Probes (Electron-as-Node version/SQLite checks, acceptance tests) are
// synchronous/awaited and exit before commit. The only resident spawn
// was the post-install auto-launch: a detached full ZEN (main, renderer,
// GPU, utility = the 4 Electron processes) started before the user ever
// launched it. Launching after install is now explicit opt-in only.
export function shouldLaunchAfterInstall(args){
 return args.includes('--launch')&&!args.includes('--no-launch');
}
// First ask idle versions to quit. Only the approved Windows upgrade supplies a force fallback.
export async function requestIdleShutdown(dest,existing,{isRunning=runningAt,forceClose,timeoutMs=15000,delay=ms=>new Promise(r=>setTimeout(r,ms)),now=Date.now}={}){
 if(!isRunning(dest))return;
 const stop=async()=>{
  await forceClose(dest);
  if(isRunning(dest))throw Error('ZEN is still running after the forced shutdown. Update stopped.');
 };
 if(olderThan(existing,'0.2.54')&&forceClose)return stop();
 if(olderThan(existing,'0.2.54'))throw Error('This older ZEN version cannot accept a safe maintenance shutdown. Quit it from its tray icon once, then rerun this installer.');
 const dir=path.join(dest,'.zen-maintenance');ensureDirectory(dir);const file=path.join(dir,'quit-request.json');const nonce=randomUUID();
 const request={nonce,pid:process.pid,createdAt:now()};
 // Never overwrite a request belonging to another installer.
 fs.writeFileSync(file,JSON.stringify(request),{flag:'wx',mode:0o600});
 try{const end=now()+timeoutMs;while(now()<end){if(!isRunning(dest))return;await delay(250);}if(!isRunning(dest))return;if(forceClose)return await stop();throw Error('ZEN has a visible window or work in progress. Finish the work and close the window; the installer will never force-stop it.');}
 finally{if(json(file)?.nonce===nonce)fs.rmSync(file,{force:true});}
}
const base='http://127.0.0.1:11434';
// Compatibility floor is a conservative ZEN tested-baseline policy,
// not Ollama's official minimum. Avoid upgrading compatible working services.
export const OLLAMA_BASELINE='0.13.5';
export function olderThan(a,b){const x=String(a||'').match(/^v?(\d+)\.(\d+)\.(\d+)/),y=String(b||'').match(/^v?(\d+)\.(\d+)\.(\d+)/);if(!x||!y)return false;for(let i=1;i<=3;i++){if(+x[i]!==+y[i])return +x[i]<+y[i];}return false;}
async function api(endpoint,body,ms=10000){const r=await fetch(base+endpoint,{redirect:'error',signal:AbortSignal.timeout(ms),...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});if(!r.ok)throw Error(`Ollama ${endpoint}: HTTP ${r.status}`);return r.json();}
async function status(){try{const version=(await api('/api/version')).version,models=(await api('/api/tags')).models;if(typeof version!=='string'||!/^v?\d+\.\d+\.\d+/.test(version)||!Array.isArray(models))return null;return {version,models};}catch{return null;}}
function ollamaExe(){const registered=json(path.join(config,'ollama-runtime.json'));const c=[...(registered?.exe?[registered.exe]:[]),...(win?[path.join(process.env.LOCALAPPDATA||os.homedir(),'Programs','Ollama','ollama.exe'),path.join(process.env.LOCALAPPDATA||os.homedir(),'Ollama','ollama.exe')]:['/opt/homebrew/bin/ollama','/usr/local/bin/ollama','/usr/bin/ollama',...(mac?['/Applications/Ollama.app/Contents/Resources/ollama']:[])])];return c.find(exists)||(win?probe('where.exe',['ollama.exe'])?.split(/\r?\n/)[0]:probe('which',['ollama']));}
async function waitOllama(){for(let i=0;i<60;i++){const s=await status();if(s)return s;await new Promise(r=>setTimeout(r,2000));}throw Error('Ollama is installed but its local server did not start.');}
function startOllama(exe){const c=spawn(exe,['serve'],{env:{...process.env,OLLAMA_HOST:'127.0.0.1:11434'},detached:true,stdio:'ignore',windowsHide:true});c.on('error',e=>log(`Ollama launch error: ${e.message}`));c.unref();}
function winEnvModelDir(){return ps("[Environment]::GetEnvironmentVariable('OLLAMA_MODELS','User')")||ps("[Environment]::GetEnvironmentVariable('OLLAMA_MODELS','Machine')")||null;}
function existingModelDir(){const own=json(path.join(config,'ollama-runtime.json'));if(own?.exe&&own?.modelDir&&exists(own.exe))return own.modelDir;if(win)return winEnvModelDir()||process.env.OLLAMA_MODELS||path.join(os.homedir(),'.ollama','models');if(mac)return process.env.OLLAMA_MODELS||path.join(os.homedir(),'.ollama','models');const service=probe('systemctl',['show','ollama','-p','Environment','-p','User','--value']);if(service){const m=service.match(/OLLAMA_MODELS=(?:"([^"]+)"|([^\s]+))/);if(m)return m[1]||m[2];const u=probe('systemctl',['show','ollama','-p','User','--value']);if(u){const user=probe('getent',['passwd',u]);if(user)return path.join(user.split(':')[5],'.ollama','models');}}return json(path.join(config,'ollama-runtime.json'))?.modelDir||process.env.OLLAMA_MODELS||null;}
async function ensureOllama({dest,hardware:hw,upgrade=false,skip=false}){
 if(process.env.OLLAMA_HOST&&!/^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?::11434)?\/?$/.test(process.env.OLLAMA_HOST))return {ready:false,reason:'Existing custom Ollama endpoint preserved; local installer did not change it.'};
 let s=await status(),exe=ollamaExe();const fresh=!s&&!exe;const incompatible=!!s&&olderThan(s.version,OLLAMA_BASELINE);let modelDir=existingModelDir();
 if(skip)return {ready:false,reason:'Model provisioning skipped',...s};
 if(hw.ramBytes<6*G)return {ready:false,reason:'Less than 6 GiB RAM; no model download attempted'};
 if(win&&fresh){
   const configured=winEnvModelDir()||process.env.OLLAMA_MODELS;
   const existing=path.join(os.homedir(),'.ollama','models');
   if(configured)modelDir=configured;
   else if(exists(existing)&&!emptyDir(existing))modelDir=existing;
   else{
     const script=fs.readFileSync(path.join(source,'scripts','select-resource-volume.ps1'),'utf8');
     const saved=json(path.join(process.env.APPDATA||os.homedir(),'ZEN','resource-location.json'));
     if(saved?.approved && !saved.root)return {ready:false,reason:'Saved system disk preference preserved. Continue setup in ZEN.'};
     const shared=probe('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{ZEN_REQUESTED_DRIVE:'',ZEN_SAVED_ROOT:saved?.root||''});
     if(!shared||!path.isAbsolute(shared))return {ready:false,reason:'No verified secondary resource volume. Continue in ZEN to choose whether to use the system disk.'};
     modelDir=path.join(shared,'ollama','models');
   }
   if(!path.isAbsolute(modelDir)||free(modelDir)<12*G)throw Error('Insufficient verified model storage for first setup.');
   if(path.parse(modelDir).root.slice(0,2).toUpperCase()===(process.env.SystemDrive||'C:').toUpperCase())
     return {ready:false,reason:'The existing model path is on the system drive. Continue setup in ZEN to approve additional storage.'};
   fs.mkdirSync(modelDir,{recursive:true});
   if(!configured && modelDir!==existing){
     await run('powershell.exe',['-NoProfile','-NonInteractive','-Command',"[Environment]::SetEnvironmentVariable('OLLAMA_MODELS',$env:OB_MODELS,'User')"],{env:{OB_MODELS:modelDir}});
   }
   process.env.OLLAMA_MODELS=modelDir;
 }
 if(win&&incompatible&&!upgrade)return {ready:false,reason:'Existing Ollama is below the tested baseline. Explicit runtime upgrade approval is required.'};
 if(fresh||upgrade){if(incompatible)log(`Ollama ${s.version} is older than the ZEN baseline ${OLLAMA_BASELINE}; upgrading if supported.`);if(win){const location=fresh?path.join(path.dirname(dest),'ZEN Ollama'):null;if(location&&free(location)<12*G)throw Error('Insufficient disk space for Ollama runtime and models.');await run('winget.exe',[fresh?'install':'upgrade','--id','Ollama.Ollama','--exact','--source','winget','--silent','--accept-package-agreements','--accept-source-agreements','--disable-interactivity',...(location?['--location',location]:[])]);exe=(location&&exists(path.join(location,'ollama.exe'))?path.join(location,'ollama.exe'):ollamaExe());if(exe&&fresh)fs.writeFileSync(path.join(config,'ollama-runtime.json'),JSON.stringify({exe,modelDir}));}else if(mac){const brew=['/opt/homebrew/bin/brew','/usr/local/bin/brew'].find(exists)||probe('which',['brew']);if(!brew)throw Error('macOS Ollama provisioning requires the official Ollama application or Homebrew. Existing environment preserved.');await run(brew,[fresh?'install':'upgrade','ollama']);exe=ollamaExe();if(fresh){modelDir=path.join(path.dirname(dest),'ZEN Models');if(free(modelDir)<12*G)throw Error('Insufficient storage for Ollama models');fs.mkdirSync(modelDir,{recursive:true});process.env.OLLAMA_MODELS=modelDir;fs.writeFileSync(path.join(config,'ollama-runtime.json'),JSON.stringify({exe,modelDir}));}}else if(fresh){const local=await provisionLinuxOllama(dest);exe=local.exe;modelDir=local.modelDir;process.env.OLLAMA_MODELS=modelDir;}else{throw Error('Existing Linux Ollama belongs to its system/package service. Automatic replacement is not enabled; preserve it and use its package manager for upgrades.');}s=await status();}
 if(!s){if(!exe)throw Error('Ollama executable not found');const managed=json(path.join(config,'ollama-runtime.json'));if(managed?.exe===exe&&managed.modelDir){process.env.OLLAMA_MODELS=managed.modelDir;modelDir=managed.modelDir;}startOllama(exe);s=await waitOllama();}
 if(olderThan(s.version,OLLAMA_BASELINE))throw Error(`Ollama ${s.version} is older than the supported project baseline ${OLLAMA_BASELINE}. The existing service was preserved.`);
 const installed=s.models.map(m=>m.name||m.model),p=win?planWindowsModels(hw,installed):modelPlan({...hw,installed});const missing=p.required.filter(t=>!installed.includes(t));
 // A running existing provider may use a different effective store than the
 // environment of this installer. Do not pull into an unverified store.
 if(win&&!fresh&&missing.length)return {ready:false,reason:'Existing Ollama preserved. Install a compatible model via guided setup after verifying its effective storage.',models:installed,storageVerified:false};
 if(missing.length){if(!modelDir)throw Error('Cannot determine existing Ollama model storage. No download attempted; existing models preserved.');const available=free(modelDir);const needed=missing.reduce((n,t)=>n+(p.estimatedBytes[t]||7*G),0)+3*G;if(available===null||available<needed)throw Error(`Model disk has insufficient verified free storage. Need ${Math.ceil(needed/G)} GiB.`);if(!exe)throw Error('Ollama CLI missing; cannot download required model');for(const t of missing)await run(exe,['pull',t],{env:{OLLAMA_HOST:'127.0.0.1:11434'}});}
 s=await status();if(!s||!p.required.every(t=>s.models.some(m=>(m.name||m.model)===t)))throw Error('Required model tags were not verified');
 const r=await api('/api/chat',{model:p.resident,messages:[{role:'user',content:'Reply with OK.'}],stream:false,think:false,keep_alive:0,options:{num_ctx:2048,num_predict:32}},180000);if(!r.done||!/^OK[.!]?$/i.test(r.message?.content?.trim()||''))throw Error('Resident model smoke test did not return the expected answer');
 const checks=[p.resident];if(p.preferred!==p.resident){const other=await api('/api/chat',{model:p.preferred,messages:[{role:'user',content:'Reply with OK.'}],stream:false,think:false,keep_alive:0,options:{num_ctx:2048,num_predict:32}},240000);if(!other.done||!/^OK[.!]?$/i.test(other.message?.content?.trim()||''))throw Error('Everyday model smoke test did not return the expected answer');checks.push(p.preferred);}return {ready:true,version:s.version,modelDir,storageVerified:false,preferred:p.preferred,resident:p.resident,models:s.models.map(m=>({name:m.name||m.model,digest:m.digest,size:m.size})),smoke:checks.map(tag=>({model:tag,responseReceived:true,expectedAnswer:true}))};
}
async function provisionLinuxOllama(dest){
 // Install an official, digest-verified upstream release into a user-writable
 // directory. Do not pipe a downloaded script into a privileged shell.
 const arch=process.arch==='x64'?'amd64':process.arch==='arm64'?'arm64':null;if(!arch)throw Error('Unsupported Linux CPU architecture');
 const r=await fetch('https://api.github.com/repos/ollama/ollama/releases/latest',{headers:{'User-Agent':'ZEN-Installer'},signal:AbortSignal.timeout(30000)});if(!r.ok)throw Error('Official Ollama release metadata unavailable');const release=await r.json();const asset=(release.assets||[]).find(a=>a.name===`ollama-linux-${arch}.tar.zst`||a.name===`ollama-linux-${arch}.tgz`);if(!asset||!/^sha256:[a-f0-9]{64}$/i.test(asset.digest||'')||!asset.browser_download_url?.startsWith('https://github.com/ollama/ollama/releases/download/'))throw Error('No digest-verified compatible Ollama release asset');
 const root=path.join(path.dirname(dest),'ZEN Ollama');const modelDir=path.join(path.dirname(dest),'ZEN Models');if(free(root)<(Number(asset.size)||0)*3+12*G)throw Error('Insufficient space for Ollama and models');fs.mkdirSync(root,{recursive:true});fs.mkdirSync(modelDir,{recursive:true});const local=fs.mkdtempSync(path.join(root,'runtime-'));const archive=path.join(local,asset.name);
 await download(asset.browser_download_url,archive);if(await sha(archive)!==asset.digest.slice(7).toLowerCase())throw Error('Ollama release archive checksum mismatch');await run('tar',['-xf',archive,'-C',local]);fs.rmSync(archive,{force:true});const exe=path.join(local,'bin','ollama');if(!exists(exe))throw Error('Ollama binary missing after extraction');
 fs.writeFileSync(path.join(config,'ollama-runtime.json'),JSON.stringify({exe,modelDir,version:release.tag_name}));
 // Persistent user service; no elevation, no change to global services.
 const dir=path.join(os.homedir(),'.config','systemd','user');fs.mkdirSync(dir,{recursive:true});const quote=x=>'"'+x.replace(/[\\"%]/g,c=>c==='%'?'%%':'\\'+c)+'"';const unit=`[Unit]\nDescription=ZEN local Ollama\n[Service]\nExecStart=${quote(exe)} serve\nEnvironment=${quote('OLLAMA_MODELS='+modelDir)}\nEnvironment=OLLAMA_HOST=127.0.0.1:11434\nEnvironment=OLLAMA_NO_CLOUD=1\nRestart=on-failure\n[Install]\nWantedBy=default.target\n`;const unitPath=path.join(dir,'zen-ollama.service');if(exists(unitPath))throw Error('Existing ZEN Ollama user service found; refusing to overwrite it');fs.writeFileSync(unitPath,unit);
 try{await run('systemctl',['--user','daemon-reload']);await run('systemctl',['--user','enable','--now','zen-ollama.service']);}catch(e){log('Persistent user service could not be enabled: '+e+'; will try starting Ollama for this session.');}return {exe,modelDir};
}
function shortcut(dest){const exe=electronPath(dest);if(win)return run('powershell.exe',['-NoProfile','-NonInteractive','-Command',"$w=New-Object -ComObject WScript.Shell; $s=$w.CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'ZEN.lnk')); $s.TargetPath=$env:OB_ELECTRON; $s.Arguments='.'; $s.WorkingDirectory=$env:OB_DEST; $s.Save()"],{env:{OB_ELECTRON:exe,OB_DEST:dest}});if(mac){const file=path.join(os.homedir(),'Desktop','ZEN.command');const quote=x=>"'"+x.replace(/'/g,"'\"'\"'")+"'";fs.writeFileSync(file,'#!/bin/sh\nexec '+quote(exe)+' '+quote(dest)+'\n',{mode:0o700});fs.chmodSync(file,0o700);return;}const dir=path.join(os.homedir(),'.local','share','applications');fs.mkdirSync(dir,{recursive:true});const q=x=>'"'+x.replace(/[\\"`$]/g,'\\$&')+'"';fs.writeFileSync(path.join(dir,'zen.desktop'),`[Desktop Entry]\nType=Application\nName=ZEN\nExec=${q(exe)} ${q(dest)}\nTerminal=false\nCategories=Utility;\n`);}
// A source compilation failure is not a runtime dependency failure. Do not
// discard working dependencies or repeat npm ci after a TypeScript error.
export async function prepareAndBuild({compatible,checkRuntime,repairDependencies,build}) {
 try { await checkRuntime(); }
 catch (error) { if (!compatible) throw error; await repairDependencies(error); await checkRuntime(); }
 await build();
}
// Serialize stale PID reclamation as well as ordinary installer entry. Never
// delete an active or malformed lock, including an uncertain reclaim guard.
export function acquireInstallerLock(configDir){
 ensureDirectory(configDir);
 const lock=path.join(configDir,'installer.lock'),guard=lock+'.reclaim';
 // All entrants, including fresh installs, share the reclamation guard.
 // A crash inside this very short critical section requires manual review.
 const g=fs.openSync(guard,'wx');
 let fd;
 try{
  if(entryStat(lock)){
   const st=entryStat(lock);
   if(!st.isFile()||st.isSymbolicLink())throw Error('Unsafe installer lock');
   const raw=fs.readFileSync(lock,'utf8'),pid=Number(raw);
   if(!Number.isSafeInteger(pid)||pid<1)throw Error('Invalid installer lock; preserve for review.');
   let alive=true;
   try{process.kill(pid,0);}catch(e){if(e.code==='ESRCH')alive=false;else throw e;}
   if(alive)throw Error('An installation is active.');
   fs.unlinkSync(lock);
  }
  fd=fs.openSync(lock,'wx');
  try{fs.writeFileSync(fd,String(process.pid),{flush:true});}
  catch(error){fs.closeSync(fd);fs.unlinkSync(lock);throw error;}
 }finally{fs.closeSync(g);fs.unlinkSync(guard);}
 return ()=>{
  fs.closeSync(fd);
  if(fs.readFileSync(lock,'utf8')===String(process.pid))fs.unlinkSync(lock);
 };
}
// This source installer has evidence for build, SQLite and a narrow chat probe,
 // not for every desktop/model capability. Keep readiness machine-readable and
 // fail closed on unprobed functionality. A/B can display this without treating
 // it as a runtime authorization or a permanent health verdict.
export function installationReadiness(ai){
 const ready=(evidence)=>({status:'Ready',evidence});
 const deferred=(reason)=>({status:'Deferred',reason});
 return {schema:1,scope:'source-installation',complete:false,capabilities:{
  application:ready('staged build and acceptance commands completed'),
  database:ready('staged Electron SQLite ABI probe completed; existing profile not opened'),
  chat:ai?.ready&&ai.smoke?.length&&ai.smoke.every(x=>x.expectedAnswer===true)
   ?ready('local provider returned expected answer on selected model(s)')
   :deferred(ai?.reason||'No verified local chat response'),
  sharedStorage:deferred('Effective running-provider storage not independently verified'),
  context:deferred('Real adjacent-turn inference not probed'),
  browser:deferred('Packaged browser fixture not run by this installer'),
  desktop:deferred('Interactive desktop not probed'),
  vision:deferred('Vision and camera not probed'),
  translation:deferred('Real translation not probed'),
  speech:deferred('Microphone and speech recognition not probed'),
  voice:deferred('Speech output not probed'),
  image:deferred('Image generation not probed'),
  retrieval:deferred('Private profile and retrieval not probed'),
  scheduler:deferred('Packaged scheduler not probed'),
  credentials:deferred('No real credentials accessed; decryption requires disposable profile acceptance')
 }};
}
async function main(){
 const args=process.argv.slice(2);const arg=k=>{const i=args.indexOf(k);return i>=0?args[i+1]:undefined;};const registryFile=path.join(config,'installation.json');const pending=pendingInstall(registryFile);
 if(args.includes('--recover')){
  if(!args.includes('--approved')||args.includes('--plan'))throw Error('Recovery requires explicit approval.');
  const release=acquireInstallerLock(config);
  try{console.log(JSON.stringify(recoverInterruptedInstall(registryFile),null,2));}
  finally{release();}
  return;
 }
 if(pending&&pending.status!=='committed'){
  if(args.includes('--plan')){console.log(JSON.stringify({recoveryRequired:true,pending},null,2));return;}
  requireSettledInstall(registryFile);
 }
 const hw=hardware();const registry=json(registryFile);const homeTarget=win?path.join(process.env.LOCALAPPDATA||os.homedir(),'ZEN'):mac?path.join(os.homedir(),'Library','Application Support','ZENApp'):path.join(os.homedir(),'.local','opt','ZEN');
 const legacy=win?['D:\\ZEN',homeTarget,...hw.roots.map(r=>path.join(r,'ZEN'))]:['/opt/ZEN',homeTarget];
 if(!['win32','linux','darwin'].includes(hw.platform))throw Error('Unsupported platform.');
 const target=chooseDestination({explicit:arg('--destination'),registered:registry?.path,legacy,preferred:win?'D:\\ZEN':undefined,candidates:[homeTarget,...hw.roots.map(r=>path.join(r,'ZEN'))],sourcePath:source});const dest=target.path;
 if(canonical(dest)===canonical(source))throw Error('Run the installer from an extracted release outside the existing installation.');
 if(exists(dest)&&!emptyDir(dest)&&!isInstall(dest))throw Error('Target is not an existing ZEN installation. Refusing to overwrite an unrelated folder.');
 const version=pkgAt(source).version;const existing=isInstall(dest)?pkgAt(dest).version:null;const lockVersion=json(path.join(source,'package-lock.json'))?.packages?.['']?.version;if(lockVersion!==version)throw Error('Release package and dependency lock versions disagree');const report={version,existing,destination:dest,reason:target.reason,hardware:hw,freeBytes:free(dest),runtime:{node:process.version,npm:probe(process.execPath,[npmCli(),'--version']),electron:json(path.join(source,'package-lock.json'))?.packages?.['node_modules/electron']?.version},modelRecommendation:modelPlan(hw),recoveryWorkspaces:recoveryInventory(dest,registry?.backup)};
 const names=managedEntries(source);
 const reusable=existing&&exists(path.join(dest,'node_modules'))&&!!depFingerprint(source)&&depFingerprint(source)===depFingerprint(dest);
 try{report.capacity=checkStageCapacity({destination:dest,sourceBytes:names.reduce((sum,n)=>sum+treeBytes(path.join(source,n)),0),
  reusedDependencyBytes:reusable?treeBytes(path.join(dest,'node_modules')):0});}
 catch(error){if(!args.includes('--plan'))throw error;report.capacity={status:'Needs repair',reason:String(error)};}
 if(args.includes('--plan')){console.log(JSON.stringify(report,null,2));return;}
 if(existing&&existing!==version&&!args.includes('--allow-downgrade')&&version.localeCompare(existing,undefined,{numeric:true})<0)throw Error('Refusing to overwrite a newer installation with an older release.');
 if(!args.includes('--approved'))throw Error('Launch through the approved installer (INSTALL-ZEN) to allow downloads and installation.');
 fs.mkdirSync(config,{recursive:true});logFile=path.join(config,`install-${version}-${Date.now()}.log`);log(JSON.stringify(report));
 const releaseLock=acquireInstallerLock(config);let stage='',backup='',workspace=null;let committed=false,commitStarted=false,rollbackComplete=false;
 try{
  requireSettledInstall(registryFile,{clear:true});
  if(JSON.stringify(json(registryFile))!==JSON.stringify(registry))throw Error('Installation registration changed during preflight; restart setup.');
  // Fully stop the installed ZEN family BEFORE staging/building, on
  // every platform: closing the window may only hide it to the tray
  // (main/renderer/GPU/utility keep running), and the owner must not
  // watch Electron processes linger through the whole installation.
  // Graceful maintenance quit first; the approved Windows force
  // fallback only after the grace period. Verified zero processes
  // before any staging or file replacement begins.
  if(existing){log('Stopping the installed ZEN before installation...');await requestIdleShutdown(dest,existing,win?{forceClose:dir=>windowsZenProcesses(dir,true)}:{});log('Installed ZEN is fully stopped; no ZEN processes remain.');}
  workspace=createInstallWorkspace(dest,!!existing);stage=workspace.stage;backup=workspace.backup;const cache=workspace.cache;log('Installation workspace: '+workspace.root);ensureDirectory(stage);ensureDirectory(cache);for(const [key,folder] of Object.entries({npm_config_cache:'npm',ELECTRON_CACHE:'electron',ELECTRON_BUILDER_CACHE:'builder',TMPDIR:'temp',TEMP:'temp',TMP:'temp'})){const full=path.join(cache,folder);fs.mkdirSync(full,{recursive:true});process.env[key]=full;}
  for(const n of names)fs.cpSync(path.join(source,n),path.join(stage,n),{recursive:true,verbatimSymlinks:true});
  const compatible=existing&&exists(path.join(dest,'node_modules'))&&!!depFingerprint(source)&&depFingerprint(source)===depFingerprint(dest);
  if(compatible){log('Reusing installed dependencies without reinstalling.');try{fs.cpSync(path.join(dest,'node_modules'),path.join(stage,'node_modules'),{recursive:true,verbatimSymlinks:true});}catch(e){log(`Dependency reuse failed: ${e}`);fs.rmSync(path.join(stage,'node_modules'),{recursive:true,force:true});}}
  if(!exists(path.join(stage,'node_modules')))await npm(['ci','--no-audit','--no-fund'],stage);
  await prepareAndBuild({compatible,checkRuntime:async()=>{await fixElectron(stage);await sqlite(stage);},repairDependencies:async(e)=>{log(`Existing dependencies need repair: ${e}`);fs.rmSync(path.join(stage,'node_modules'),{recursive:true,force:true});await npm(['ci','--no-audit','--no-fund'],stage);},build:()=>npm(['run','build'],stage)});
  if(!exists(path.join(stage,'dist','renderer','index.html'))||pkgAt(stage).version!==version)throw Error('Build/version verification failed');log('Checking cross-platform acceptance test loader.');await run(process.execPath,acceptanceLoaderArgs(),{cwd:stage});log('Running release acceptance tests.');await run(process.execPath,acceptanceTestArgs(),{cwd:stage});await run(process.execPath,runtimeAcceptanceArgs(),{cwd:stage});
  let ai;try{ai=await ensureOllama({dest,hardware:hw,skip:args.includes('--skip-models'),upgrade:args.includes('--upgrade-ollama')});}catch(e){ai={ready:false,reason:String(e)};log(`AI setup incomplete: ${e}`);}
  const finalReport={...report,ai,readiness:installationReadiness(ai),log:logFile,installedAt:new Date().toISOString()};fs.writeFileSync(path.join(stage,'install-report.json'),JSON.stringify(finalReport,null,2));
  if(!existing&&ai.ready){fs.writeFileSync(path.join(stage,'.zen-install.json'),JSON.stringify({version,preferred:ai.preferred,resident:ai.resident,ready:true,dataDirectory:win?undefined:path.join(path.dirname(dest),'ZEN Data')}));names.push('.zen-install.json');}
  // Re-check immediately before replacing files: ZEN may have been
  // relaunched (tray/scheduler/startup) while staging ran.
  if(existing)await requestIdleShutdown(dest,existing,win?{forceClose:dir=>windowsZenProcesses(dir,true)}:{});
  const entries=[...names,'node_modules','dist','install-report.json'];commitStarted=true;
  try {
   installStage({stage,dest,backup,entries,existing,version,registryFile:path.join(config,'installation.json'),logFile});
  } catch(e) { rollbackComplete=e?.rollbackComplete===true; throw e; }
  committed=true;
  if(existing)try{if(retireRegisteredBackup(registry,dest,backup))log('Retired the previous registered rollback backup.');}catch(e){log('Previous backup cleanup skipped: '+String(e));}
  try{await shortcut(dest);}catch(e){log(`Shortcut creation failed: ${e}`);}
  log(`ZEN ${version} installed. Previous version backup: ${existing?backup:'none (fresh installation)'}`);if(!ai.ready)log(`Application installed; AI setup incomplete: ${ai.reason}`);
  if(shouldLaunchAfterInstall(args)){
   log('Launching ZEN because --launch was explicitly requested.');
   const child=spawn(electronPath(dest),[dest],{cwd:dest,detached:true,stdio:'ignore',windowsHide:true});child.on('error',e=>log(`Launch failed: ${e.message}`));child.unref();
  }else{
   // Verify the contract: no resident installed-ZEN processes remain
   // after installation. Anything relaunched during staging (tray,
   // scheduler, startup item) is stopped the same approved way.
   if(runningAt(dest)){log('ZEN processes appeared during installation; stopping them so none remain resident.');await requestIdleShutdown(dest,version,win?{forceClose:dir=>windowsZenProcesses(dir,true)}:{});}
   if(runningAt(dest))throw Error('Installation completed but ZEN processes are still running. Quit ZEN from its tray menu; no files were left half-replaced.');
   log('ZEN was not started. No ZEN/Electron processes remain resident; launch ZEN from its shortcut when ready.');
  }
 }finally{try{const cleanup=cleanInstallWorkspace(workspace,{committed,commitStarted,rollbackComplete});if(cleanup.preserved)log('Recovery workspace preserved: '+workspace.root);else if(cleanup.removed.length)log('Removed rebuildable installation staging and caches.');}catch(e){log('Temporary cleanup failed: '+String(e));}finally{releaseLock();}}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(e=>{log(`Installation stopped: ${e.stack||e}`);process.exitCode=1;});
