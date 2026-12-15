// Windows public resources are reusable across upgrades of this user's ZEN.
// No account data, generated content or provider-owned Ollama stores live here.
import fs from 'node:fs';
import {pipeline} from 'node:stream/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {promisify} from 'node:util';
import {digest} from './profile-migration.js';
import {execFile} from './background-process.js';

type Group='image'|'voice'|'ocr'|'gui-runtime';
const groups:Group[]=['image','voice','ocr','gui-runtime'];
const GiB=1024**3;
let root:string|undefined;
let cacheId:string|undefined;

function verifyCache(folder:string,expected?:string){
  const marker=path.join(folder,'.zen-cache-id');
  if(!expected && !fs.existsSync(marker)){
    fs.writeFileSync(marker,randomUUID(),{flag:'wx',flush:true,mode:0o600});
  }
  const stat=fs.lstatSync(marker);
  if(!stat.isFile()||stat.size!==36)throw Error('The resource folder identifier is invalid.');
  const actual=fs.readFileSync(marker,'utf8');
  if(!/^[0-9a-f-]{36}$/i.test(actual) || (expected && expected!==actual))
    throw Error('The saved drive letter now points to a different resource folder. Reconnect the original drive.');
  return actual;
}
let policyFile:string|undefined;
let approved=false;
let pendingConsent:Promise<boolean>|undefined;
let deferredUntil=0;
let confirmDisk:((folder:string,bytes:number)=>Promise<boolean>)|undefined;
const legacy=new Set<Group>();

// Only fixed, local NTFS disks. Create a protected directory atomically,
// and reject reparse points or an unexpected owner/ACL on subsequent runs.
function selector(){
  return fs.readFileSync(new URL('../../scripts/select-resource-volume.ps1',import.meta.url),'utf8');
}

function savePolicy(selected=legacy){
  if(!policyFile)return;
  const tmp=policyFile+'.'+randomUUID()+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify({root,cacheId,approved,legacy:[...selected]}),{flag:'wx',mode:0o600,flush:true});
  try{fs.renameSync(tmp,policyFile);}
  catch(error){
    try{fs.unlinkSync(tmp);}catch{/* Preserve the original publication error. */}
    throw error;
  }
}

async function selectRoot(savedRoot?:string,drive=''){
  const powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const result=await promisify(execFile)(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(selector(),'utf16le').toString('base64')],
    {windowsHide:true,timeout:10000,env:{...process.env,ZEN_REQUESTED_DRIVE:drive,ZEN_SAVED_ROOT:savedRoot||''}}).catch(()=>null);
  return result?.stdout.toString().trim();
}

type TransferProgress=(file:string,copied:number,total:number)=>void;

function fingerprint(stat:fs.Stats){
  return [stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join('/');
}

// Only catalogued weights and metadata are portable. Do not follow links,
// move virtual environments or substitute unknown destination files.
function inventory(base:string,catalogs:ResourceCatalog[]){
  const files=new Map<string,string>();
  for(const group of groups){
    const catalog=catalogs.find(c=>c.group===group);
    const allowed=new Set(catalog?.names.map(name=>path.join(group,name)));
    function visit(relative:string){
      const location=path.join(base,relative);
      const stat=fs.lstatSync(location);
      if(stat.isDirectory()){
        for(const name of fs.readdirSync(location).sort())visit(path.join(relative,name));
      }else{
        if(!stat.isFile()||stat.nlink!==1||!allowed.has(relative))
          throw Error('Cannot relocate '+relative+'. Only recognized model files can be transferred. The original drive is unchanged.');
        files.set(relative,fingerprint(stat));
      }
    }
    if(fs.lstatSync(path.join(base,group),{throwIfNoEntry:false}))visit(group);
  }
  return files;
}

// An installed runtime may contain absolute paths. Never redirect an active
// cache or migrate provider-owned files as a side effect of drive selection.
export async function chooseResourceDrive(drive:string,privateDir:string,idle:()=>boolean,catalogs:ResourceCatalog[],progress:TransferProgress){
  if(!policyFile||process.platform!=='win32'||!/^([a-z]):\\$/i.test(drive))
    throw Error('Choose a local Windows drive.');
  const selected=await selectRoot(undefined,drive);
  if(!selected||path.win32.parse(selected).root.toLowerCase()!==drive.toLowerCase())
    throw Error('Choose a writable fixed NTFS drive other than the system drive with at least 12 GiB free.');
  if(!idle())throw Error('Wait for active work to finish.');
  if(selected===root)return false;
  if(root && cacheId)verifyCache(root,cacheId);
  const previous=new Set(legacy);
  for(const group of groups){
    if(!root){
      const folder=path.join(privateDir,group);
      const paths=group==='voice'?['python','models'].map(name=>path.join(folder,name)):[folder];
      if(paths.some(dir=>fs.existsSync(dir)&&fs.readdirSync(dir).length>0))previous.add(group);
    }
  }
  const id=verifyCache(selected);
  const source=root;
  if(source && cacheId){
    const before=inventory(source,catalogs);
    const existing=inventory(selected,catalogs);
    if([...existing.keys()].some(name=>!before.has(name)))
      throw Error('The destination has a different model inventory. Both caches were retained.');
    const files=[...before.keys()];
    const result=await transferResources(source,files,catalogs,selected,id,progress);
    if(files.some(file=>!result.reused.has(file)))
      throw Error('A model set is incomplete or differs from the destination. The original drive remains active.');
    verifyCache(source,cacheId);
    if(JSON.stringify([...before])!==JSON.stringify([...inventory(source,catalogs)]))
      throw Error('The source changed during transfer. The original drive remains active.');
    const after=inventory(selected,catalogs);
    if(after.size!==before.size||files.some(file=>!after.has(file)||after.get(file)!==result.verified.get(file)))
      throw Error('The destination changed during transfer. The original drive remains active.');
  }
  if(!idle()||source!==root)throw Error('ZEN became busy. The original drive remains active.');
  verifyCache(selected,id);
  const old={root,cacheId};
  root=selected;
  cacheId=id;
  try{savePolicy(previous);}catch(error){root=old.root;cacheId=old.cacheId;throw error;}
  for(const group of previous)legacy.add(group);
  return true;
}

export async function initializeResources(profile:string,privateDir:string,confirm:NonNullable<typeof confirmDisk>){
  legacy.clear();
  root=undefined;cacheId=undefined;
  policyFile=path.join(profile,'resource-location.json');
  confirmDisk=confirm;
  const saved=fs.existsSync(policyFile)?JSON.parse(fs.readFileSync(policyFile,'utf8')):undefined;
  approved=saved?.approved===true;
  for(const group of groups){
    const folder=path.join(privateDir,group);
    const existing=group==='voice'?['python','models'].some(n=>fs.existsSync(path.join(folder,n))):fs.existsSync(folder);
    if(saved?saved.legacy?.includes(group):existing)legacy.add(group);
  }
  if(saved && !saved.root && approved)return;
  const selected=await selectRoot(saved?.root);
  if(saved?.root && selected!==saved.root)throw Error('Reconnect the ZEN resource drive and check folder permissions. The saved location was preserved.');
  root=selected||undefined;
  if(root){
    cacheId=verifyCache(root,saved?.cacheId);
    if(!saved?.cacheId)savePolicy();
  }
}

export function resourceDir(privateDir:string,group:Group){
  return path.join(root && !legacy.has(group)?root:privateDir,group);
}
export function resourceInfo(){return {root,legacy:[...legacy],canChooseDrive:!!policyFile && process.platform==='win32'};}

export async function checkResourceSpace(folder:string,bytes:number){
  if(!confirmDisk)return;
  if(root && cacheId && folder.toLowerCase().startsWith(root.toLowerCase())){
    verifyCache(root,cacheId);
  }
  let parent=folder;
  while(!fs.existsSync(parent)){
    const next=path.dirname(parent);
    if(next===parent)throw Error('Resource drive unavailable.');
    parent=next;
  }
  const stat=fs.statfsSync(parent);
  if(stat.bavail*stat.bsize<bytes+GiB)throw Error('Insufficient free space for model files and staging on '+parent);
  if(!approved && path.parse(folder).root.slice(0,2).toUpperCase()===(process.env.SystemDrive||'C:').toUpperCase()){
    if(Date.now()<deferredUntil)throw Error('Resource download deferred. Existing files were preserved.');
    pendingConsent??=confirmDisk(folder,bytes).then(allowed=>{
      if(allowed){
        approved=true;
        savePolicy();
      }else deferredUntil=Date.now()+60_000;
      return allowed;
    }).finally(()=>{pendingConsent=undefined;});
    if(!await pendingConsent)throw Error('Resource download deferred. Existing files were preserved.');
  }
}

// The picker selects a parent. Never repurpose a user's existing directory
// or change its ACL. Only a newly created, account-private child is eligible.
export async function createPrivateTarget(parent:string){
  const real=fs.realpathSync(parent);
  if(root && (real.toLowerCase()===root.toLowerCase() || real.toLowerCase().startsWith(root.toLowerCase()+path.sep)))
    throw Error('Choose a private location outside Shared Models & Runtime.');
  const target=path.join(real,'ZEN Private');
  const script=String.raw`
$ErrorActionPreference='Stop'
$path=$env:ZEN_PRIVATE_TARGET
$disk=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($path))
if($disk.DriveType -ne 'Fixed' -or $disk.DriveFormat -ne 'NTFS' -or (Test-Path -LiteralPath $path)){throw 'Choose a fixed NTFS disk and a fresh location'}
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$acl=New-Object Security.AccessControl.DirectorySecurity
$acl.SetAccessRuleProtection($true,$false)
$acl.SetOwner($sid)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
[void][IO.Directory]::CreateDirectory($path,$acl)
$actual=Get-Acl -LiteralPath $path
$rules=$actual.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
if(!$actual.AreAccessRulesProtected -or $actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint)){throw 'Private ACL verification failed'}
`;
  await promisify(execFile)(path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,timeout:10000,env:{...process.env,ZEN_PRIVATE_TARGET:target}})
    .catch(()=>{throw Error('Choose a writable local NTFS folder without an existing ZEN Private subfolder.');});
  return target;
}

export interface ResourceCatalog {
  group:'image'|'ocr'|'voice';
  names:string[];
  ready:(folder:string)=>boolean;
}

// Only named public model files can bypass the private profile copy. Never
// infer that an entire voice directory (which can contain recordings and
// executable Python) is public. Publication is per complete catalog.
export async function importResources(source:string,files:readonly string[],catalogs:ResourceCatalog[],progress?:TransferProgress){
  if(!root)return new Map<string,string>();
  const {updated,reused}=await transferResources(source,files,catalogs,root,cacheId,progress);
  savePolicy(updated);
  legacy.clear();
  for(const group of updated)legacy.add(group);
  return reused;
}

async function transferResources(source:string,files:readonly string[],catalogs:ResourceCatalog[],
    root:string,cacheId:string|undefined,progress?:TransferProgress){
  const updated=new Set(legacy);
  const reused=new Map<string,string>();
  const verified=new Map<string,string>();
  async function matches(label:string,from:string,to:string){
    const before=fingerprint(fs.lstatSync(to));
    if(await digest(from)!==await digest(to)||before!==fingerprint(fs.lstatSync(to)))return false;
    verified.set(label,before);
    return true;
  }

  const present=new Set(files);
  for(const {group,names,ready} of catalogs){
    const folder=path.join(source,group);
    if(!ready(folder))continue;
    updated.add(group);
    const entries=names.filter(name=>present.has(path.join(group,name)));
    if(!entries.length)continue;
    const dest=path.join(root,group);
    const fresh=!fs.existsSync(dest);
    if(fresh){
      const bytes=entries.reduce((sum,name)=>sum+fs.statSync(path.join(folder,name)).size,0);
      if(cacheId)verifyCache(root,cacheId);
      await checkResourceSpace(root,bytes);
      const stage=await fs.promises.mkdtemp(path.join(root,'.import-'+group+'-'));
      let copied=0;
      try{
        for(const name of entries){
          const label=path.join(group,name);
          progress?.('Copying '+label,copied,bytes);
          const from=path.join(folder,name),to=path.join(stage,name);
          await fs.promises.mkdir(path.dirname(to),{recursive:true});
          if(progress){
            const reader=fs.createReadStream(from,{highWaterMark:1024*1024});
            let last=Date.now();
            await pipeline(reader,async function* (chunks){
              for await(const chunk of chunks){
                yield chunk;
                copied+=chunk.length;
                if(Date.now()-last>=250){
                  last=Date.now();
                  progress?.('Copying '+label,Math.min(copied,bytes),bytes);
                }
              }
            },fs.createWriteStream(to,{flags:'wx',flush:true}));
            progress('Verifying '+label,Math.min(copied,bytes),bytes);
          }else await fs.promises.copyFile(from,to,fs.constants.COPYFILE_EXCL);
          if(!await matches(label,from,to))throw Error('Resource changed during migration. Original profile retained.');
        }
        if(cacheId)verifyCache(root,cacheId);
        if(!ready(stage))throw Error('Copied resources did not pass readiness checks.');
        await fs.promises.rename(stage,dest);
      } catch(error){
        if(cacheId)verifyCache(root,cacheId);
        await fs.promises.rm(stage,{recursive:true,force:true,maxRetries:5,retryDelay:200});
        throw error;
      }
    }
    if(!ready(dest))continue;
    // The profile importer checks source and destination hashes again before
    // publishing the profile. A different cached model cannot replace a source.
    let identical=true;
    if(!fresh)for(const name of entries){
      progress?.('Verifying cached '+path.join(group,name),0,0);
      const file=path.join(dest,name);
      if(!fs.existsSync(file)||!await matches(path.join(group,name),path.join(folder,name),file)){
        identical=false;break;
      }
    }
    if(!identical)continue;
    for(const name of entries)reused.set(path.join(group,name),path.join(dest,name));
    updated.delete(group);
  }
  if(cacheId)verifyCache(root,cacheId);
  return {updated,reused,verified};
}

// Called only for a new default-local Windows runtime. Existing providers,
// custom endpoints and nonempty stores are never reconfigured or restarted.
export async function configureFreshOllama(){
  if(!root||process.env.OLLAMA_HOST||process.env.OLLAMA_MODELS)return;
  const models=path.join(root,'ollama','models');
  await checkResourceSpace(root,11*GiB);
  const script=String.raw`
$ErrorActionPreference='Stop'
foreach($scope in @('User','Machine')){
  if([Environment]::GetEnvironmentVariable('OLLAMA_MODELS',$scope) -or [Environment]::GetEnvironmentVariable('OLLAMA_HOST',$scope)){return}
}
if((Get-Command ollama.exe -ErrorAction SilentlyContinue) -or
   (Get-Process ollama -ErrorAction SilentlyContinue) -or
   (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe')) -or
   (Test-Path -LiteralPath (Join-Path $env:ProgramFiles 'Ollama\ollama.exe'))){return}
$old=Join-Path $env:USERPROFILE '.ollama\models'
if((Test-Path -LiteralPath $old) -and (Get-ChildItem -LiteralPath $old -Force | Select-Object -First 1)){return}
[void][IO.Directory]::CreateDirectory($env:ZEN_NEW_MODELS)
[Environment]::SetEnvironmentVariable('OLLAMA_MODELS',$env:ZEN_NEW_MODELS,'User')
Write-Output 'configured'
`;
  const result=await promisify(execFile)(path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
    {windowsHide:true,timeout:15000,env:{...process.env,ZEN_NEW_MODELS:models}});
  if(result.stdout.toString().trim()==='configured')process.env.OLLAMA_MODELS=models;
}
