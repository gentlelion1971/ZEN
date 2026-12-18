import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chooseDestination,modelPlan,commitStage,olderThan,ensureDirectory,createInstallWorkspace,prepareAndBuild,cleanInstallWorkspace,retireRegisteredBackup,installStage,recoveryInventory} from '../../scripts/install-manager.mjs';
const G=1024**3;
const fixture=()=>fs.mkdtempSync(path.join(os.tmpdir(),'ob-installer-test-'));
test('registered install wins, even with a larger new disk',()=>{assert.equal(chooseDestination({registered:'/existing',legacy:['/other'],candidates:['/larger'],sourcePath:'/release',existsInstall:p=>p==='/existing',available:()=>100*G,canWrite:()=>true}).path,'/existing');});
test('existing legacy installation is preserved',()=>{assert.equal(chooseDestination({legacy:['/existing'],sourcePath:'/release',existsInstall:()=>true}).path,path.resolve('/existing'));});
test('ambiguous legacy installations are not silently replaced',()=>assert.throws(()=>chooseDestination({legacy:['/a','/b'],existsInstall:()=>true,sourcePath:'/release'}),/Multiple/));
test('fresh installer selects writable spacious target and not the source folder',()=>{const r=chooseDestination({candidates:['/new-a','/new-b','/new-c','/release'],sourcePath:'/release',existsInstall:()=>false,available:p=>({'/new-a':18*G,'/new-b':100*G,'/new-c':45*G,'/release':999*G})[p],canWrite:p=>p!=='/new-b'});assert.equal(r.path,'/new-c');});
test('low disk stops before writing',()=>assert.throws(()=>chooseDestination({candidates:['/new-a'],sourcePath:'/release',existsInstall:()=>false,available:()=>G,canWrite:()=>true}),/space/i));
test('RTX 3060 plus 30GB selects resident and 8B',()=>assert.deepEqual(modelPlan({ramBytes:30*G,vramBytes:12*G}).required,['qwen3:1.7b','qwen3:8b']));
test('CPU-only 15GB reuses installed Qwen2.5 7B',()=>assert.equal(modelPlan({ramBytes:15*G,vramBytes:0,installed:['qwen2.5:7b']}).preferred,'qwen2.5:7b'));
test('small machine does not install a large model',()=>assert.deepEqual(modelPlan({ramBytes:7*G,vramBytes:0}).required,['qwen3:1.7b']));
test('normal staged commit preserves unrelated files and old version backup',()=>{const root=fixture();try{const dst=path.join(root,'dst'),stage=path.join(root,'stage'),backup=path.join(root,'backup');fs.mkdirSync(dst);fs.mkdirSync(stage);fs.writeFileSync(path.join(dst,'package.json'),'old');fs.writeFileSync(path.join(dst,'user-data'),'keep');fs.writeFileSync(path.join(stage,'package.json'),'new');commitStage(stage,dst,backup,['package.json']);assert.equal(fs.readFileSync(path.join(dst,'package.json'),'utf8'),'new');assert.equal(fs.readFileSync(path.join(backup,'package.json'),'utf8'),'old');assert.equal(fs.readFileSync(path.join(dst,'user-data'),'utf8'),'keep');}finally{fs.rmSync(root,{recursive:true,force:true});}});
test('failed commit restores original contents and removes newly added files',()=>{const root=fixture();try{const dst=path.join(root,'dst'),stage=path.join(root,'stage'),backup=path.join(root,'backup');fs.mkdirSync(dst);fs.mkdirSync(stage);for(const n of ['a','b']){fs.writeFileSync(path.join(dst,n),'old'+n);fs.writeFileSync(path.join(stage,n),'new'+n);}fs.writeFileSync(path.join(stage,'added'),'new');let failed=false;assert.throws(()=>commitStage(stage,dst,backup,['a','added','b'],(a,b)=>{if(!failed&&a===path.join(stage,'b')){failed=true;throw Error('simulated lock');}fs.renameSync(a,b);}),/simulated lock/);assert.equal(fs.readFileSync(path.join(dst,'a'),'utf8'),'olda');assert.equal(fs.readFileSync(path.join(dst,'b'),'utf8'),'oldb');assert.equal(fs.existsSync(path.join(dst,'added')),false);}finally{fs.rmSync(root,{recursive:true,force:true});}});
test('commit rejects path traversal',()=>{const root=fixture();try{const dst=path.join(root,'dst'),stage=path.join(root,'stage'),backup=path.join(root,'backup');fs.mkdirSync(dst);fs.mkdirSync(stage);assert.throws(()=>commitStage(stage,dst,backup,['../escape']),/Invalid/);}finally{fs.rmSync(root,{recursive:true,force:true});}});

test("numeric runtime comparison does not confuse 0.9 with 0.13",()=>{assert.equal(olderThan("0.9.0","0.13.5"),true);assert.equal(olderThan("0.30.0","0.13.5"),false);assert.equal(olderThan("0.13.5","0.13.5"),false);});

// Model Windows drive-root semantics without requiring administrator rights.
test('existing drive root is never passed to mkdir',()=>{const calls=[];const io={statSync:p=>{assert.equal(p,'D:\\');return {isDirectory:()=>true};},mkdirSync:p=>{calls.push(p);throw Object.assign(Error('EPERM'),{code:'EPERM'});}};ensureDirectory('D:\\',io,path.win32);assert.deepEqual(calls,[]);});
test('missing children are created without mkdir on an existing root',()=>{const dirs=new Set(['D:\\']);const io={statSync:p=>{if(!dirs.has(p))throw Object.assign(Error('missing'),{code:'ENOENT'});return {isDirectory:()=>true};},mkdirSync:p=>{assert.notEqual(p,'D:\\');dirs.add(p);}};ensureDirectory('D:\\NewZEN\\work',io,path.win32);assert.ok(dirs.has('D:\\NewZEN\\work'));});
test('workspace falls back inside existing install when root is protected',()=>{const dirs=new Set(['D:\\','D:\\NewZEN']);const calls=[];const io={statSync:p=>{if(!dirs.has(p))throw Object.assign(Error('missing'),{code:'ENOENT'});return {isDirectory:()=>true};},mkdirSync:p=>{assert.notEqual(p,'D:\\');dirs.add(p);},mkdtempSync:p=>{calls.push(p);if(p==='D:\\.zen-work-')throw Object.assign(Error('denied'),{code:'EPERM'});return p+'abc';}};const w=createInstallWorkspace('D:\\NewZEN',true,io,path.win32);assert.equal(w.root,'D:\\NewZEN\\.zen-maintenance\\work-abc');assert.equal(calls.length,2);});
test('nested maintenance workspace commits without touching unrelated user data',()=>{const root=fixture();try{const dest=path.join(root,'app');fs.mkdirSync(dest);fs.writeFileSync(path.join(dest,'package.json'),'old');fs.writeFileSync(path.join(dest,'user-data'),'keep');const io={...fs,mkdtempSync:p=>{if(path.dirname(p)===root)throw Object.assign(Error('denied'),{code:'EACCES'});return fs.mkdtempSync(p);}};const w=createInstallWorkspace(dest,true,io);ensureDirectory(w.stage);fs.writeFileSync(path.join(w.stage,'package.json'),'new');commitStage(w.stage,dest,w.backup,['package.json']);assert.equal(fs.readFileSync(path.join(dest,'package.json'),'utf8'),'new');assert.equal(fs.readFileSync(path.join(w.backup,'package.json'),'utf8'),'old');assert.equal(fs.readFileSync(path.join(dest,'user-data'),'utf8'),'keep');}finally{fs.rmSync(root,{recursive:true,force:true});}});


test('source build failure never reinstalls healthy dependencies',async()=>{
 const calls=[];await assert.rejects(prepareAndBuild({compatible:true,checkRuntime:async()=>{calls.push('runtime');},repairDependencies:async()=>{calls.push('repair');},build:async()=>{calls.push('build');throw Error('TS18046');}}),/TS18046/);assert.deepEqual(calls,['runtime','build']);
});
test('broken reused runtime is repaired once before compiling',async()=>{
 const calls=[];let checked=0;await prepareAndBuild({compatible:true,checkRuntime:async()=>{calls.push('runtime');if(!checked++)throw Error('ABI mismatch');},repairDependencies:async()=>{calls.push('repair');},build:async()=>{calls.push('build');}});assert.deepEqual(calls,['runtime','repair','runtime','build']);
});
test('failed fresh runtime does not attempt dependency reuse repair',async()=>{
 const calls=[];await assert.rejects(prepareAndBuild({compatible:false,checkRuntime:async()=>{throw Error('runtime failure');},repairDependencies:async()=>{calls.push('repair');},build:async()=>{calls.push('build');}}),/runtime failure/);assert.deepEqual(calls,[]);
});

import {requestIdleShutdown} from '../../scripts/install-manager.mjs';
test('idle maintenance request is cleaned after the application exits',async()=>{const dest=fixture();try{let running=true;await requestIdleShutdown(dest,'0.2.54',{isRunning:()=>running,delay:async()=>{const request=JSON.parse(fs.readFileSync(path.join(dest,'.zen-maintenance','quit-request.json'),'utf8'));assert.equal(request.pid,process.pid);running=false;}});assert.equal(fs.existsSync(path.join(dest,'.zen-maintenance','quit-request.json')),false);}finally{fs.rmSync(dest,{recursive:true,force:true});}});
test('legacy or busy application is not force-terminated',async()=>{const dest=fixture();try{await assert.rejects(requestIdleShutdown(dest,'0.2.53',{isRunning:()=>true}),/older/);let t=0;await assert.rejects(requestIdleShutdown(dest,'0.2.54',{isRunning:()=>true,timeoutMs:500,now:()=>t,delay:async()=>{t+=250;}}),/never force-stop/);assert.equal(fs.existsSync(path.join(dest,'.zen-maintenance','quit-request.json')),false);}finally{fs.rmSync(dest,{recursive:true,force:true});}});

import {acceptanceTestArgs,acceptanceLoaderArgs,acceptanceTestFiles} from '../../scripts/acceptance-tests.mjs';
import {spawnSync} from 'node:child_process';
test('acceptance tests use portable ESM specifiers, never drive-letter paths',()=>{
 const args=acceptanceTestArgs();assert.ok(args.includes('--import=./test/unit/register.mjs'));assert.ok(args.includes('--test-reporter=tap'));assert.ok(acceptanceTestFiles.includes('test/unit/open-target57.test.mjs'));assert.deepEqual(args.slice(3),acceptanceTestFiles);assert.ok(args.slice(3).every(p=>!path.win32.isAbsolute(p)&&!path.posix.isAbsolute(p)));assert.equal(acceptanceLoaderArgs()[0],'--import=./test/unit/register.mjs');
});
test('real Node preloads acceptance loader from a workspace with spaces and Unicode',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ZEN staging \u4e2d\u6587 '));try{const dir=path.join(root,'test','unit');fs.mkdirSync(dir,{recursive:true});for(const name of ['register.mjs','loader.mjs'])fs.copyFileSync(new URL('../../test/unit/'+name,import.meta.url),path.join(dir,name));
 const r=spawnSync(process.execPath,acceptanceLoaderArgs(),{cwd:root,encoding:'utf8',timeout:30000,windowsHide:true});assert.equal(r.status,0,r.stderr||String(r.error));assert.match(r.stdout,/Acceptance test module loader OK/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('failed pre-commit workspace removes staging/cache and leaves live data untouched',()=>{
 const root=fixture();try{const dest=path.join(root,'ZEN');fs.mkdirSync(dest);fs.writeFileSync(path.join(dest,'personal-data'),'keep');const w=createInstallWorkspace(dest,true);for(const x of [w.stage,w.cache]){fs.mkdirSync(x);fs.writeFileSync(path.join(x,'rebuildable'),'bytes');}cleanInstallWorkspace(w);assert.equal(fs.existsSync(w.root),false);assert.equal(fs.readFileSync(path.join(dest,'personal-data'),'utf8'),'keep');}finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('uncertain rollback retains every recovery file',()=>{
 const root=fixture();try{const dest=path.join(root,'ZEN');fs.mkdirSync(dest);const w=createInstallWorkspace(dest,true);for(const x of [w.stage,w.cache,w.backup])fs.mkdirSync(x);assert.equal(cleanInstallWorkspace(w,{commitStarted:true}).preserved,true);assert.ok(fs.existsSync(w.stage)&&fs.existsSync(w.cache)&&fs.existsSync(w.backup));}finally{fs.rmSync(root,{recursive:true,force:true});}
});
function stageFixture(root,version) {
 const dest=path.join(root,'ZEN');
 const w=createInstallWorkspace(dest,fs.existsSync(dest));
 fs.mkdirSync(path.join(w.stage,'dist','renderer'),{recursive:true});
 fs.writeFileSync(path.join(w.stage,'dist','renderer','index.html'),version);
 fs.writeFileSync(path.join(w.stage,'package.json'),JSON.stringify({version}));
 fs.mkdirSync(w.cache);
 fs.writeFileSync(path.join(w.cache,'temporary'),Buffer.alloc(16384));
 return {...w,dest,version,entries:['package.json','dist'],registryFile:path.join(root,'installation.json')};
}

test('fresh install and four verified upgrades keep only the latest registered rollback',t=>{
 const root=fixture();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let previous=null;
 for(const version of ['1','2','3','4','5']){
  const w=stageFixture(root,version);
  installStage({...w,existing:previous?.version});
  const current=JSON.parse(fs.readFileSync(w.registryFile,'utf8'));
  if(previous?.backup){
   assert.equal(retireRegisteredBackup({...previous,version:'wrong'},w.dest,w.backup),false);
   assert.equal(retireRegisteredBackup(previous,w.dest,path.join(root,'missing')),false);
   assert.ok(fs.existsSync(previous.backup));
   assert.equal(retireRegisteredBackup(previous,w.dest,w.backup),true);
   assert.equal(fs.existsSync(path.dirname(previous.backup)),false);
  }
  cleanInstallWorkspace(w,{committed:true});
  assert.equal(fs.readdirSync(root).filter(n=>n.startsWith('.zen-work-')).length,previous?1:0);
  assert.equal(current.backup,previous?w.backup:null);
  if(previous){
   assert.deepEqual(fs.readdirSync(w.root),['backup']);
   assert.equal(fs.readFileSync(path.join(w.backup,'dist','renderer','index.html'),'utf8'),previous.version);
   assert.equal(fs.readFileSync(path.join(w.dest,'personal'),'utf8'),'preserve');
  }else fs.writeFileSync(path.join(w.dest,'personal'),'preserve');
  previous=current;
 }
});

test('registry write failure restores the prior build and registration',t=>{
 const root=fixture();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const a=stageFixture(root,'1');
 installStage(a);
 cleanInstallWorkspace(a,{committed:true});
 const b=stageFixture(root,'2');
 assert.throws(()=>installStage({...b,existing:'1',writeRegistration:()=>{throw Error('simulated registry failure');}}),e=>e.rollbackComplete===true);
 assert.equal(pendingInstall(b.registryFile),null);
 assert.equal(fs.readFileSync(path.join(a.dest,'dist','renderer','index.html'),'utf8'),'1');
 assert.equal(JSON.parse(fs.readFileSync(a.registryFile,'utf8')).version,'1');
 cleanInstallWorkspace(b,{commitStarted:true,rollbackComplete:true});
 assert.equal(fs.existsSync(b.root),false);
});

test('recovery inventory only reports matching unregistered backups and leaves all files alone',t=>{
 const root=fixture();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dest=path.join(root,'ZEN');
 const a=createInstallWorkspace(dest,false), b=createInstallWorkspace(dest,false), c=createInstallWorkspace(dest,false);
 for(const w of [a,b,c]){
  fs.mkdirSync(w.backup);
  fs.writeFileSync(path.join(w.backup,'BACKUP-MANIFEST.json'),JSON.stringify({destination:w===c?root:dest}));
 }
 assert.deepEqual(recoveryInventory(dest,b.backup).map(x=>x.root),[a.root]);
 for(const w of [a,b,c])assert.ok(fs.existsSync(w.backup));
});

test('preferred drive must meet free space requirements before it wins',()=>{
 const choose=bytes=>chooseDestination({preferred:'/preferred',candidates:['/preferred','/other'],sourcePath:'/src',canWrite:()=>true,available:p=>p==='/preferred'?bytes:100*G});
 assert.equal(choose(15*G).path,'/preferred');
 assert.equal(choose(G).path,'/other');
});

test('a fresh destination populated during staging remains untouched',t=>{
 const root=fixture();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const w=stageFixture(root,'1');
 fs.mkdirSync(w.dest);
 fs.writeFileSync(path.join(w.dest,'package.json'),'unrelated data');
 assert.throws(()=>installStage(w),/changed during staging/);
 assert.equal(fs.readFileSync(path.join(w.dest,'package.json'),'utf8'),'unrelated data');
 assert.equal(fs.existsSync(w.registryFile),false);
});

import {moveWithLockRecovery,windowsZenProcesses} from '../../scripts/install-manager.mjs';
import {spawn} from 'node:child_process';
import {once} from 'node:events';

test('approved shutdown fallback closes only survivors and checks again',async t=>{
 const dest=fixture();
 t.after(()=>fs.rmSync(dest,{recursive:true,force:true}));
 for(const version of ['0.2.53','0.3.0']){
  let running=true, attempts=0;
  await requestIdleShutdown(dest,version,{timeoutMs:0,isRunning:()=>running,forceClose:dir=>{
   assert.equal(dir,dest);attempts++;running=false;
  }});
  assert.equal(attempts,1);
 }
 await assert.rejects(requestIdleShutdown(dest,'0.3.0',{timeoutMs:0,isRunning:()=>true,forceClose:()=>{}}),/still running/);
 assert.equal(fs.existsSync(path.join(dest,'.zen-maintenance','quit-request.json')),false);
});

test('locked rename retries only the failed operation and preserves permanent errors',()=>{
 const dest=path.resolve('ZEN'),from=path.join(dest,'node_modules');
 for(const code of ['EBUSY','EACCES','EPERM','ENOSPC']){
  let tries=0,releases=0;
  const move=()=>{tries++;if(tries<3)throw Object.assign(Error(code),{code});};
  const run=()=>moveWithLockRecovery(from,'backup',dest,{move,release:()=>releases++,wait:()=>{}});
  if(code==='ENOSPC'){assert.throws(run,/ENOSPC/);assert.equal(tries,1);assert.equal(releases,0);}
  else{run();assert.equal(tries,3);assert.equal(releases,1);}
 }
 let attempts=0;
 assert.throws(()=>moveWithLockRecovery('stage','dest',dest,{wait:()=>{},release:()=>assert.fail(),
  move:()=>{attempts++;throw Object.assign(Error('locked'),{code:'EBUSY'});}}),/locked/);
 assert.equal(attempts,4);
});

if(process.platform==='win32')test('Windows closes only the intended runtime and releases its executable',async t=>{
 const root=fixture(),children=[];
 t.after(async()=>{
  for(const child of children)if(child.exitCode===null&&child.signalCode===null){
   const done=once(child,'exit');child.kill();await done;
  }
  fs.rmSync(root,{recursive:true,force:true,maxRetries:5});
 });
 const dest=path.join(root,'ZEN Test');
 for(const dir of [dest,dest+' Other']){
  const exe=path.join(dir,'node_modules','electron','dist','electron.exe');
  fs.mkdirSync(path.dirname(exe),{recursive:true});
  fs.copyFileSync(process.execPath,exe);
  const child=spawn(exe,['-e',"console.log('ready');setInterval(()=>{},1000)",dest],{windowsHide:true});
  children.push(child);
  await once(child.stdout,'data');
 }
 assert.deepEqual(windowsZenProcesses(dest),[children[0].pid]);
 await requestIdleShutdown(dest,'0.3.0',{timeoutMs:0,forceClose:dir=>windowsZenProcesses(dir,true)});
 assert.deepEqual(windowsZenProcesses(dest+' Other'),[children[1].pid]);
 fs.renameSync(path.join(dest,'node_modules'),path.join(dest,'old-runtime'));
});


import {pendingInstall} from '../../scripts/install-manager.mjs';

test('preflight validates all entries before the first rename and refuses type collisions',t=>{
 const root=fixture();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dest=path.join(root,'app'),stage=path.join(root,'stage'),backup=path.join(root,'backup');
 fs.mkdirSync(dest);fs.mkdirSync(stage);
 fs.writeFileSync(path.join(dest,'package.json'),'old');fs.writeFileSync(path.join(stage,'package.json'),'new');
 fs.mkdirSync(path.join(dest,'collision'));fs.writeFileSync(path.join(dest,'collision','private'),'keep');
 fs.writeFileSync(path.join(stage,'collision'),'new');
 for(const names of [['package.json','missing'],['package.json','collision'],['package.json','..\\escape'],['package.json','package.json']]){
  let moves=0;
  assert.throws(()=>commitStage(stage,dest,backup,names,(a,b)=>{moves++;fs.renameSync(a,b);}),e=>e.rollbackComplete===true);
  assert.equal(moves,0);
  assert.equal(fs.readFileSync(path.join(dest,'package.json'),'utf8'),'old');
  assert.equal(fs.readFileSync(path.join(dest,'collision','private'),'utf8'),'keep');
 }
});

test('rollback cannot overwrite a surviving replacement when its reverse rename fails',t=>{
 const root=fixture();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const dest=path.join(root,'app'),stage=path.join(root,'stage'),backup=path.join(root,'backup');
 fs.mkdirSync(dest);fs.mkdirSync(stage);
 fs.writeFileSync(path.join(dest,'package.json'),'old');
 fs.writeFileSync(path.join(stage,'package.json'),'new');
 fs.writeFileSync(path.join(dest,'personal'),'keep');
 assert.throws(()=>commitStage(stage,dest,backup,['package.json'],(a,b)=>{
  if(a===path.join(dest,'package.json')&&b===path.join(stage,'package.json'))throw Error('locked replacement');
  fs.renameSync(a,b);
 },()=>{throw Error('registration failed');}),e=>e.rollbackIncomplete===true);
 assert.equal(fs.readFileSync(path.join(dest,'package.json'),'utf8'),'new');
 assert.equal(fs.readFileSync(path.join(backup,'package.json'),'utf8'),'old');
 assert.equal(fs.readFileSync(path.join(dest,'personal'),'utf8'),'keep');
});

function interruptedCommit(w,registered){
 const moduleUrl=new URL('../../scripts/install-manager.mjs',import.meta.url).href;
 const script="import fs from 'node:fs';import {installStage} from "+JSON.stringify(moduleUrl)+
  ";const w="+JSON.stringify(w)+";installStage({...w,writeRegistration:(file,record)=>{"+
  (registered?"fs.writeFileSync(file,JSON.stringify(record));":"")+
  "process.exit(86);}});";
 const child=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8',timeout:30000,windowsHide:true});
 assert.equal(child.status,86,child.stderr||String(child.error));
}

test('abrupt installer exit before registration preserves old backup and blocks subsequent upgrade',t=>{
 const root=fixture();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const a=stageFixture(root,'1');installStage(a);cleanInstallWorkspace(a,{committed:true});
 fs.mkdirSync(path.join(a.dest,'profile'));fs.writeFileSync(path.join(a.dest,'profile','chat.db'),'private bytes');
 const b=stageFixture(root,'2');
 interruptedCommit({...b,existing:'1'},false);
 const pending=pendingInstall(b.registryFile);
 assert.equal(pending.status,'interrupted');
 assert.equal(pending.receipt.backup,b.backup);
 assert.deepEqual(pending.receipt.previousEntries,['package.json','dist']);
 assert.equal(JSON.parse(fs.readFileSync(b.registryFile,'utf8')).version,'1');
 assert.equal(fs.readFileSync(path.join(b.backup,'dist','renderer','index.html'),'utf8'),'1');
 assert.equal(fs.readFileSync(path.join(a.dest,'profile','chat.db'),'utf8'),'private bytes');
 const c=stageFixture(root,'3');
 assert.throws(()=>installStage({...c,existing:'2'}),/interrupted installation/);
 assert.equal(fs.readFileSync(path.join(c.stage,'dist','renderer','index.html'),'utf8'),'3');
 assert.equal(fs.readFileSync(path.join(b.backup,'dist','renderer','index.html'),'utf8'),'1');
 assert.equal(pendingInstall(b.registryFile).receipt.id,pending.receipt.id);
});

test('abrupt exit after registration is distinguishable from incomplete upgrade',t=>{
 const root=fixture();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const a=stageFixture(root,'1');installStage(a);cleanInstallWorkspace(a,{committed:true});
 const b=stageFixture(root,'2');interruptedCommit({...b,existing:'1'},true);
 assert.equal(pendingInstall(b.registryFile).status,'committed');
 const c=stageFixture(root,'3');installStage({...c,existing:'2'});
 assert.equal(pendingInstall(c.registryFile),null);
 assert.equal(JSON.parse(fs.readFileSync(c.registryFile,'utf8')).version,'3');
 assert.equal(fs.readFileSync(path.join(c.backup,'dist','renderer','index.html'),'utf8'),'2');
 assert.equal(fs.readFileSync(path.join(b.backup,'dist','renderer','index.html'),'utf8'),'1');
});

test('truncated pending receipt fails closed rather than treating recovery as fresh install',t=>{
 const root=fixture();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const w=stageFixture(root,'1');
 fs.writeFileSync(w.registryFile+'.pending','{"schema":1');
 assert.equal(pendingInstall(w.registryFile).status,'unreadable');
 assert.throws(()=>installStage(w),/interrupted installation/);
 assert.equal(fs.existsSync(w.dest),false);
 assert.equal(fs.readFileSync(w.registryFile+'.pending','utf8'),'{"schema":1');
});


import {recoverInterruptedInstall,acquireInstallerLock,checkStageCapacity,planWindowsModels,installationReadiness} from '../../scripts/install-manager.mjs';

function crashAfterRename(w,cut){
 const url=new URL('../../scripts/install-manager.mjs',import.meta.url).href;
 const code="import fs from 'node:fs';import {installStage} from "+JSON.stringify(url)+
  ";let count=0;const w="+JSON.stringify(w)+";installStage({...w,moveEntry:(a,b)=>{fs.renameSync(a,b);if(++count==="+cut+")process.exit(87);}});";
 const child=spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',timeout:30000,windowsHide:true});
 assert.equal(child.status,87,child.stderr||String(child.error));
}
const noRunning=()=>false;
test('recover at every upgrade rename boundary with Unicode/space paths and preserve private/shared data',t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ZEN \u6062\u590d test ')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(let cut=1;cut<=4;cut++){
  const home=path.join(root,'case '+cut);fs.mkdirSync(home);
  const a=stageFixture(home,'1');installStage(a);cleanInstallWorkspace(a,{committed:true});
  const privateDir=path.join(home,'private profile'),modelDir=path.join(home,'D shared models');
  fs.mkdirSync(privateDir);fs.mkdirSync(modelDir);
  const secrets=path.join(privateDir,'synthetic encrypted credential'),database=path.join(privateDir,'chat.db'),weights=path.join(modelDir,'weights');
  fs.writeFileSync(secrets,Buffer.from([0,1,2,255]));fs.writeFileSync(database,'synthetic database');
  fs.writeFileSync(weights,'synthetic weight bytes');fs.writeFileSync(path.join(a.dest,'data-location.json'),JSON.stringify({dataDir:privateDir}));
  const record=fs.readFileSync(a.registryFile);
  const b=stageFixture(home,'2');crashAfterRename({...b,existing:'1'},cut);
  const release=acquireInstallerLock(home);
  try{assert.equal(recoverInterruptedInstall(b.registryFile,{isRunning:noRunning}).status,'rolled-back');}
  finally{release();}
  assert.equal(pendingInstall(b.registryFile),null);
  assert.deepEqual(fs.readFileSync(a.registryFile),record);
  assert.equal(fs.readFileSync(path.join(a.dest,'dist','renderer','index.html'),'utf8'),'1');
  assert.equal(fs.readFileSync(path.join(b.stage,'dist','renderer','index.html'),'utf8'),'2');
  assert.equal(JSON.parse(fs.readFileSync(path.join(a.dest,'data-location.json'))).dataDir,privateDir);
  assert.deepEqual(fs.readFileSync(secrets),Buffer.from([0,1,2,255]));
  assert.equal(fs.readFileSync(database,'utf8'),'synthetic database');
  assert.equal(fs.readFileSync(weights,'utf8'),'synthetic weight bytes');
  assert.equal(recoverInterruptedInstall(b.registryFile,{isRunning:noRunning}).status,'nothing-to-recover');
 }
});
test('interrupted fresh install returns staged files without creating registration',t=>{
 const root=fs.realpathSync(fixture());t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const w=stageFixture(root,'1');crashAfterRename(w,1);
 assert.equal(recoverInterruptedInstall(w.registryFile,{isRunning:noRunning}).status,'rolled-back');
 assert.equal(fs.existsSync(w.registryFile),false);
 assert.equal(fs.existsSync(path.join(w.dest,'package.json')),false);
 assert.ok(fs.existsSync(path.join(w.stage,'package.json')));
});
test('rollback itself can be interrupted and resumed without replaying finished moves',t=>{
 const root=fs.realpathSync(fixture());t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const a=stageFixture(root,'1');installStage(a);cleanInstallWorkspace(a,{committed:true});
 const b=stageFixture(root,'2');interruptedCommit({...b,existing:'1'},false);
 let count=0;
 assert.throws(()=>recoverInterruptedInstall(b.registryFile,{isRunning:noRunning,move:(a,b)=>{
  fs.renameSync(a,b);if(++count===1)throw Error('simulated interruption during recovery');
 }}),/simulated interruption/);
 assert.equal(pendingInstall(b.registryFile).status,'interrupted');
 assert.equal(recoverInterruptedInstall(b.registryFile,{isRunning:noRunning}).status,'rolled-back');
 assert.equal(fs.readFileSync(path.join(a.dest,'dist','renderer','index.html'),'utf8'),'1');
});
test('recovery refuses running installation and tampered old renderer before changing files',t=>{
 const root=fs.realpathSync(fixture());t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const a=stageFixture(root,'1');installStage(a);cleanInstallWorkspace(a,{committed:true});
 const b=stageFixture(root,'2');interruptedCommit({...b,existing:'1'},false);
 assert.throws(()=>recoverInterruptedInstall(b.registryFile,{isRunning:()=>true}),/Close/);
 fs.writeFileSync(path.join(b.backup,'dist','renderer','index.html'),'changed');
 assert.throws(()=>recoverInterruptedInstall(b.registryFile,{isRunning:noRunning}),/checksum mismatch/);
 assert.equal(fs.readFileSync(path.join(a.dest,'dist','renderer','index.html'),'utf8'),'2');
 assert.equal(pendingInstall(b.registryFile).status,'interrupted');
});
test('recovery rejects ambiguous collision and foreign workspace receipt',t=>{
 const root=fs.realpathSync(fixture());t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const a=stageFixture(root,'1');installStage(a);cleanInstallWorkspace(a,{committed:true});
 const b=stageFixture(root,'2');interruptedCommit({...b,existing:'1'},false);
 fs.writeFileSync(path.join(b.stage,'package.json'),'foreign collision');
 assert.throws(()=>recoverInterruptedInstall(b.registryFile,{isRunning:noRunning}),/Ambiguous/);
 assert.equal(fs.readFileSync(path.join(b.stage,'package.json'),'utf8'),'foreign collision');
 const pending=pendingInstall(b.registryFile);
 fs.writeFileSync(pending.file,JSON.stringify({...pending.receipt,backup:root}));
 assert.throws(()=>recoverInterruptedInstall(b.registryFile,{isRunning:noRunning}),/Unrecognized/);
 assert.equal(fs.readFileSync(path.join(a.dest,'dist','renderer','index.html'),'utf8'),'2');
});
test('installation lock rejects concurrent entrants and releases only its own lock',t=>{
 const root=fixture();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const release=acquireInstallerLock(root);
 try{assert.throws(()=>acquireInstallerLock(root),/active/);}
 finally{release();}
 const second=acquireInstallerLock(root);second();
 assert.equal(fs.existsSync(path.join(root,'installer.lock')),false);
 fs.writeFileSync(path.join(root,'installer.lock'),'invalid');
 assert.throws(()=>acquireInstallerLock(root),/Invalid/);
 assert.equal(fs.readFileSync(path.join(root,'installer.lock'),'utf8'),'invalid');
});
test('capacity accounts for reused dependency copy and rejects unknown or low disk',()=>{
 const args={destination:'D:\\ZEN \u5b89\u88c5',sourceBytes:G,reusedDependencyBytes:5*G,canWrite:()=>true};
 assert.equal(checkStageCapacity({...args,available:()=>10*G}).requiredBytes,9*G);
 for(const available of [()=>8*G,()=>null,()=>NaN])assert.throws(()=>checkStageCapacity({...args,available}),/staging space/);
 assert.throws(()=>checkStageCapacity({...args,available:()=>20*G,canWrite:()=>false}),/staging space/);
});
test('compatible existing Windows model is reused for both roles without adding a second tag',()=>{
 const hw={ramBytes:30*G,vramBytes:12*G};
 const p=planWindowsModels(hw,['qwen3.5:9b','qwen3:8b']);
 assert.equal(p.reused,true);assert.deepEqual(p.required,['qwen3.5:9b']);
 assert.equal(p.resident,p.preferred);
 assert.equal(planWindowsModels({ramBytes:7*G,vramBytes:0},['qwen3.5:9b']).reused,false);
});
test('source readiness reports only actual narrow probe and does not claim full capability readiness',()=>{
 const ai={ready:true,smoke:[{model:'qwen3.5:9b',expectedAnswer:true}]};
 const r=installationReadiness(ai);
 assert.equal(r.complete,false);assert.equal(r.capabilities.chat.status,'Ready');
 for(const key of ['sharedStorage','vision','speech','credentials','desktop','image','context'])
  assert.equal(r.capabilities[key].status,'Deferred');
 assert.equal(installationReadiness({ready:true,smoke:[{responseReceived:true}]}).capabilities.chat.status,'Deferred');
});

for (const target of ['registry','renderer','package']) {
 test('rollback keeps recovery evidence after undetected byte changes to '+target,t=>{
  const root=fixture();
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const first=stageFixture(root,'1');
  installStage(first);
  cleanInstallWorkspace(first,{committed:true});
  const next=stageFixture(root,'2');
  const file={
   registry:next.registryFile,
   renderer:path.join(next.backup,'dist','renderer','index.html'),
   package:path.join(next.backup,'package.json'),
  }[target];
  assert.throws(()=>installStage({...next,existing:'1',writeRegistration:()=>{
   fs.appendFileSync(file,' ');
   throw Error('registration interrupted');
  }}),error=>error.rollbackIncomplete===true && /checksum mismatch/.test(error.message));
  assert.ok(fs.existsSync(next.stage));
  assert.ok(fs.existsSync(next.backup));
  assert.ok(pendingInstall(next.registryFile));
 });
}

for (const side of ['live', 'rollback']) {
 test('published receipt survives altered '+side+' bytes after interrupted registration', t => {
  // Recovery rejects symlinked ancestors; macOS tmpdir resolves via /private.
  const root=fs.realpathSync(fixture());
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const initial=stageFixture(root,'1');
  installStage(initial);
  cleanInstallWorkspace(initial,{committed:true});
  const next=stageFixture(root,'2');
  interruptedCommit({...next,existing:'1'},true);
  const dir=side==='live'?next.dest:next.backup;
  fs.appendFileSync(path.join(dir,'dist','renderer','index.html'),'changed');
  assert.equal(pendingInstall(next.registryFile).status,'interrupted');
  assert.throws(()=>recoverInterruptedInstall(next.registryFile,{isRunning:noRunning}),/failed verification/);
  assert.ok(fs.existsSync(next.registryFile+'.pending'));
  assert.ok(fs.existsSync(next.backup));
 });
}

test('unexpected staged bytes during rename prevent publication and restore the prior installation', t=>{
 const root=fixture();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const first=stageFixture(root,'1');
 installStage(first);
 cleanInstallWorkspace(first,{committed:true});
 const next=stageFixture(root,'2');
 const registry=fs.readFileSync(next.registryFile);
 assert.throws(()=>installStage({...next,existing:'1',moveEntry:(from,to)=>{
  fs.renameSync(from,to);
  if(from===path.join(next.stage,'package.json'))fs.appendFileSync(to,' ');
 }}),/verification failed/);
 assert.deepEqual(fs.readFileSync(next.registryFile),registry);
 assert.equal(fs.readFileSync(path.join(next.dest,'dist','renderer','index.html'),'utf8'),'1');
});

test('never retire a verified rollback when its replacement has changed',t=>{
 const root=fixture();
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let previous;
 for(const version of ['1','2','3']){
  const w=stageFixture(root,version);
  installStage({...w,existing:previous?.version});
  if(previous?.backup){
   fs.appendFileSync(path.join(w.backup,'package.json'),' ');
   assert.equal(retireRegisteredBackup(previous,w.dest,w.backup),false);
   assert.ok(fs.existsSync(previous.backup));
  }
  previous=JSON.parse(fs.readFileSync(w.registryFile,'utf8'));
  cleanInstallWorkspace(w,{committed:true});
 }
});

test('isolated install, three upgrades, interruption, rollback and simulated uninstall preserve synthetic data',t=>{
 const root=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'ZEN \u9a8c\u6536 ')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const profile=path.join(root,'private user'), shared=path.join(root,'shared models');
 fs.mkdirSync(profile);
 fs.mkdirSync(shared);
 const dest=path.join(root,'ZEN');
 const key=randomBytes(32), iv=randomBytes(12);
 const cipher=createCipheriv('aes-256-gcm',key,iv);
 const secret=randomBytes(32);
 const encrypted=Buffer.concat([cipher.update(secret),cipher.final(),cipher.getAuthTag()]);
 const files=new Map([
  [path.join(profile,'chat.db'),randomBytes(4096)],
  [path.join(profile,'settings.json'),Buffer.from('{"language":"zh"}')],
  [path.join(profile,'memory'),randomBytes(64)],
  [path.join(profile,'skills'),randomBytes(32)],
  [path.join(profile,'credentials'),encrypted],
  [path.join(shared,'weights'),randomBytes(16384)],
 ]);
 for(const [name,bytes] of files)fs.writeFileSync(name,bytes);
 const pointer=path.join(dest,'data-location.json');
 const disk=dir=>fs.readdirSync(dir,{withFileTypes:true}).reduce((total,entry)=>{
  const file=path.join(dir,entry.name);
  return total+(entry.isDirectory()?disk(file):fs.statSync(file).size);
 },0);
 function phase(label,action){
  const beforeBytes=disk(root);
  action();
  for(const [name,bytes] of files)assert.deepEqual(fs.readFileSync(name),bytes);
  const saved=fs.readFileSync(path.join(profile,'credentials'));
  const decipher=createDecipheriv('aes-256-gcm',key,iv);
  decipher.setAuthTag(saved.subarray(-16));
  assert.deepEqual(Buffer.concat([decipher.update(saved.subarray(0,-16)),decipher.final()]),secret);
  assert.equal(JSON.parse(fs.readFileSync(pointer,'utf8')).dataDir,profile);
  t.diagnostic(JSON.stringify({source:'fixture',label,beforeBytes,afterBytes:disk(root)}));
 }
 let current;
 function publish(w){
  installStage({...w,existing:current?.version});
  if(current?.backup)assert.equal(retireRegisteredBackup(current,dest,w.backup),true);
  current=JSON.parse(fs.readFileSync(w.registryFile,'utf8'));
  cleanInstallWorkspace(w,{committed:true});
  assert.equal(fs.readFileSync(path.join(dest,'dist','renderer','index.html'),'utf8'),w.version);
  assert.equal(fs.readdirSync(root).filter(n=>n.startsWith('.zen-work-')).length,current.backup?1:0);
 }
 phase('clean',()=>{
  publish(stageFixture(root,'1'));
  fs.writeFileSync(pointer,JSON.stringify({dataDir:profile}));
 });
 for(const version of ['2','3','4'])phase('upgrade-'+(Number(version)-1),()=>{
  publish(stageFixture(root,version));
  assert.equal(fs.readFileSync(path.join(current.backup,'dist','renderer','index.html'),'utf8'),String(Number(version)-1));
 });
 phase('interruption',()=>{
  const next=stageFixture(root,'5');
  crashAfterRename({...next,existing:'4'},3);
  const release=acquireInstallerLock(root);
  try {assert.equal(recoverInterruptedInstall(next.registryFile,{isRunning:noRunning}).status,'rolled-back');}
  finally {release();}
  cleanInstallWorkspace(next,{commitStarted:true,rollbackComplete:true});
  assert.equal(fs.readFileSync(path.join(dest,'dist','renderer','index.html'),'utf8'),'4');
  assert.equal(pendingInstall(next.registryFile),null);
 });
 phase('rollback',()=>{
  const restore=stageFixture(root,'3');
  for(const entry of restore.entries){
   fs.rmSync(path.join(restore.stage,entry),{force:true,recursive:true});
   fs.cpSync(path.join(current.backup,entry),path.join(restore.stage,entry),{recursive:true});
  }
  publish(restore);
  assert.equal(current.version,'3');
 });
 // Only disposable fixture payloads are removed. No system uninstall or DPAPI claim.
 phase('uninstall',()=>{
  for(const entry of ['package.json','dist'])fs.rmSync(path.join(dest,entry),{recursive:true});
  fs.unlinkSync(path.join(root,'installation.json'));
  assert.deepEqual(fs.readdirSync(dest),['data-location.json']);
 });
});

import {windowsZenExecutablePaths} from '../../scripts/install-manager.mjs';
test('installed process identity covers source electron.exe and packaged ZEN.exe exactly',()=>{
 const dest=path.join('D:','ZEN');
 assert.deepEqual(windowsZenExecutablePaths(dest),[
  path.join(dest,'node_modules','electron','dist','electron.exe'),
  path.join(dest,'ZEN.exe'),
 ]);
});

import {shouldLaunchAfterInstall} from '../../scripts/install-manager.mjs';
test('installer never auto-launches ZEN unless explicitly requested',()=>{
 assert.equal(shouldLaunchAfterInstall([]),false);
 assert.equal(shouldLaunchAfterInstall(['--approved']),false);
 assert.equal(shouldLaunchAfterInstall(['--no-launch']),false);
 assert.equal(shouldLaunchAfterInstall(['--launch']),true);
 assert.equal(shouldLaunchAfterInstall(['--launch','--no-launch']),false);
});
