import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {chooseDestination,modelPlan,commitStage,olderThan,ensureDirectory,createInstallWorkspace,prepareAndBuild,cleanInstallWorkspace,retireRegisteredBackup} from '../../scripts/install-manager.mjs';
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
test('missing children are created without mkdir on an existing root',()=>{const dirs=new Set(['D:\\']);const io={statSync:p=>{if(!dirs.has(p))throw Object.assign(Error('missing'),{code:'ENOENT'});return {isDirectory:()=>true};},mkdirSync:p=>{assert.notEqual(p,'D:\\');dirs.add(p);}};ensureDirectory('D:\\NewOpenBuddy\\work',io,path.win32);assert.ok(dirs.has('D:\\NewOpenBuddy\\work'));});
test('workspace falls back inside existing install when root is protected',()=>{const dirs=new Set(['D:\\','D:\\NewOpenBuddy']);const calls=[];const io={statSync:p=>{if(!dirs.has(p))throw Object.assign(Error('missing'),{code:'ENOENT'});return {isDirectory:()=>true};},mkdirSync:p=>{assert.notEqual(p,'D:\\');dirs.add(p);},mkdtempSync:p=>{calls.push(p);if(p==='D:\\.openbuddy-work-')throw Object.assign(Error('denied'),{code:'EPERM'});return p+'abc';}};const w=createInstallWorkspace('D:\\NewOpenBuddy',true,io,path.win32);assert.equal(w.root,'D:\\NewOpenBuddy\\.openbuddy-maintenance\\work-abc');assert.equal(calls.length,2);});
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
test('idle maintenance request is cleaned after the application exits',async()=>{const dest=fixture();try{let running=true;await requestIdleShutdown(dest,'0.2.54',{isRunning:()=>running,delay:async()=>{const request=JSON.parse(fs.readFileSync(path.join(dest,'.openbuddy-maintenance','quit-request.json'),'utf8'));assert.equal(request.pid,process.pid);running=false;}});assert.equal(fs.existsSync(path.join(dest,'.openbuddy-maintenance','quit-request.json')),false);}finally{fs.rmSync(dest,{recursive:true,force:true});}});
test('legacy or busy application is not force-terminated',async()=>{const dest=fixture();try{await assert.rejects(requestIdleShutdown(dest,'0.2.53',{isRunning:()=>true}),/older/);let t=0;await assert.rejects(requestIdleShutdown(dest,'0.2.54',{isRunning:()=>true,timeoutMs:500,now:()=>t,delay:async()=>{t+=250;}}),/never force-stop/);assert.equal(fs.existsSync(path.join(dest,'.openbuddy-maintenance','quit-request.json')),false);}finally{fs.rmSync(dest,{recursive:true,force:true});}});

import {acceptanceTestArgs,acceptanceLoaderArgs,acceptanceTestFiles} from '../../scripts/acceptance-tests.mjs';
import {spawnSync} from 'node:child_process';
test('acceptance tests use portable ESM specifiers, never drive-letter paths',()=>{
 const args=acceptanceTestArgs();assert.ok(args.includes('--import=./test/unit/register.mjs'));assert.ok(args.includes('--test-reporter=tap'));assert.ok(acceptanceTestFiles.includes('test/unit/open-target57.test.mjs'));assert.deepEqual(args.slice(3),acceptanceTestFiles);assert.ok(args.slice(3).every(p=>!path.win32.isAbsolute(p)&&!path.posix.isAbsolute(p)));assert.equal(acceptanceLoaderArgs()[0],'--import=./test/unit/register.mjs');
});
test('real Node preloads acceptance loader from a workspace with spaces and Unicode',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'OpenBuddy staging 中文 '));try{const dir=path.join(root,'test','unit');fs.mkdirSync(dir,{recursive:true});for(const name of ['register.mjs','loader.mjs'])fs.copyFileSync(new URL('../../test/unit/'+name,import.meta.url),path.join(dir,name));
 const r=spawnSync(process.execPath,acceptanceLoaderArgs(),{cwd:root,encoding:'utf8',timeout:30000,windowsHide:true});assert.equal(r.status,0,r.stderr||String(r.error));assert.match(r.stdout,/Acceptance test module loader OK/);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('failed pre-commit workspace removes staging/cache and leaves live data untouched',()=>{
 const root=fixture();try{const dest=path.join(root,'ZEN');fs.mkdirSync(dest);fs.writeFileSync(path.join(dest,'personal-data'),'keep');const w=createInstallWorkspace(dest,true);for(const x of [w.stage,w.cache]){fs.mkdirSync(x);fs.writeFileSync(path.join(x,'rebuildable'),'bytes');}cleanInstallWorkspace(w);assert.equal(fs.existsSync(w.root),false);assert.equal(fs.readFileSync(path.join(dest,'personal-data'),'utf8'),'keep');}finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('uncertain rollback retains every recovery file',()=>{
 const root=fixture();try{const dest=path.join(root,'ZEN');fs.mkdirSync(dest);const w=createInstallWorkspace(dest,true);for(const x of [w.stage,w.cache,w.backup])fs.mkdirSync(x);assert.equal(cleanInstallWorkspace(w,{commitStarted:true}).preserved,true);assert.ok(fs.existsSync(w.stage)&&fs.existsSync(w.cache)&&fs.existsSync(w.backup));}finally{fs.rmSync(root,{recursive:true,force:true});}
});
test('successful cleanup retains latest backup; prior registered backup can be retired only with matching manifest',()=>{
 const root=fixture();try{const dest=path.join(root,'ZEN');fs.mkdirSync(dest);const a=createInstallWorkspace(dest,true),b=createInstallWorkspace(dest,true);for(const w of [a,b]){for(const x of [w.stage,w.cache,w.backup])fs.mkdirSync(x);fs.writeFileSync(path.join(w.backup,'package.json'),'old');fs.writeFileSync(path.join(w.backup,'BACKUP-MANIFEST.json'),JSON.stringify({destination:dest,installedVersion:'0.3.0',entries:['package.json']}));cleanInstallWorkspace(w,{committed:true});assert.ok(fs.existsSync(w.backup));}
 const prior={path:dest,backup:a.backup,version:'0.3.0'};assert.equal(retireRegisteredBackup({...prior,version:'wrong'},dest,b.backup),false);assert.equal(retireRegisteredBackup(prior,dest,b.backup),true);assert.equal(fs.existsSync(a.root),false);assert.ok(fs.existsSync(b.backup));}finally{fs.rmSync(root,{recursive:true,force:true});}
});
