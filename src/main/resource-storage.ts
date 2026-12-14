// Windows public resources are reusable across upgrades of this user's ZEN.
// No account data, generated content or provider-owned Ollama stores live here.
import fs from 'node:fs';
import path from 'node:path';
import {promisify} from 'node:util';
import {digest} from './profile-migration.js';
import {execFile} from './background-process.js';

type Group='image'|'voice'|'ocr'|'gui-runtime';
const groups:Group[]=['image','voice','ocr','gui-runtime'];
const GiB=1024**3;
let root:string|undefined;
let policyFile:string|undefined;
let approved=false;
let confirmDisk:((folder:string,bytes:number)=>Promise<boolean>)|undefined;
const legacy=new Set<Group>();

// Only fixed, local NTFS disks. Create a protected directory atomically,
 // and reject reparse points or an unexpected owner/ACL on subsequent runs.
const selectVolume=String.raw`
$ErrorActionPreference='Stop'
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$name='ZEN Shared-'+$sid.Value
$drives=[IO.DriveInfo]::GetDrives() | Where-Object {
  $_.DriveType -eq 'Fixed' -and $_.IsReady -and $_.DriveFormat -eq 'NTFS' -and
  $_.Name.Substring(0,2) -ne $env:SystemDrive
} | Sort-Object AvailableFreeSpace -Descending
foreach($disk in $drives){
  try {
    $target=[IO.Path]::Combine($disk.Name,$name)
    if($env:ZEN_SAVED_ROOT -and $env:ZEN_SAVED_ROOT -ne $target){continue}
    if(![IO.Directory]::Exists($target)){
      if($env:ZEN_SAVED_ROOT -or $disk.AvailableFreeSpace -lt 12GB){continue}
      $acl=New-Object Security.AccessControl.DirectorySecurity
      $acl.SetAccessRuleProtection($true,$false)
      $acl.SetOwner($sid)
      $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
      [void][IO.Directory]::CreateDirectory($target,$acl)
    }
    if(([IO.File]::GetAttributes($target) -band [IO.FileAttributes]::ReparsePoint) -ne 0){continue}
    $acl=Get-Acl -LiteralPath $target
    if(!$acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value){continue}
    $rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
    if($rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or $rules[0].AccessControlType -ne 'Allow'){continue}
    $probe=[IO.Path]::Combine($target,[IO.Path]::GetRandomFileName())
    [IO.File]::Open($probe,'CreateNew','Write','None').Dispose()
    [IO.File]::Delete($probe)
    Write-Output $target
    break
  }catch{continue}
}`;

function savePolicy(){
  if(!policyFile)return;
  const tmp=policyFile+'.'+process.pid+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify({root,approved,legacy:[...legacy]}),{flag:'wx',mode:0o600});
  fs.renameSync(tmp,policyFile);
}

export async function initializeResources(profile:string,privateDir:string,confirm:NonNullable<typeof confirmDisk>){
  legacy.clear();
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
  const powershell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const result=await promisify(execFile)(powershell,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(selectVolume,'utf16le').toString('base64')],
    {windowsHide:true,timeout:10000,env:{...process.env,ZEN_SAVED_ROOT:saved?.root||''}}).catch(()=>null);
  const selected=result?.stdout.toString().trim();
  if(saved?.root && selected!==saved.root)throw Error('Reconnect the ZEN resource drive and check folder permissions. The saved location was preserved.');
  root=selected||undefined;
  if(root && !saved?.root)savePolicy();
}

export function resourceDir(privateDir:string,group:Group){
  return path.join(root && !legacy.has(group)?root:privateDir,group);
}
export function resourceInfo(){return {root,legacy:[...legacy]};}

export async function checkResourceSpace(folder:string,bytes:number){
  if(!confirmDisk)return;
  let parent=folder;
  while(!fs.existsSync(parent)){
    const next=path.dirname(parent);
    if(next===parent)throw Error('Resource drive unavailable.');
    parent=next;
  }
  const stat=fs.statfsSync(parent);
  if(stat.bavail*stat.bsize<bytes+GiB)throw Error('Insufficient free space for model files and staging on '+parent);
  if(!approved && path.parse(folder).root.slice(0,2).toUpperCase()===(process.env.SystemDrive||'C:').toUpperCase()){
    if(!await confirmDisk(folder,bytes))throw Error('Resource download deferred. Existing files were preserved.');
    approved=true;
    savePolicy();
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
export async function importResources(source:string,files:readonly string[],catalogs:ResourceCatalog[]){
  const reused=new Map<string,string>();
  if(!root)return reused;
  const present=new Set(files);
  for(const {group,names,ready} of catalogs){
    const folder=path.join(source,group);
    if(!ready(folder))continue;
    legacy.add(group);
    const entries=names.filter(name=>present.has(path.join(group,name)));
    if(!entries.length)continue;
    const dest=path.join(root,group);
    const fresh=!fs.existsSync(dest);
    if(fresh){
      const bytes=entries.reduce((sum,name)=>sum+fs.statSync(path.join(folder,name)).size,0);
      await checkResourceSpace(root,bytes);
      const stage=await fs.promises.mkdtemp(path.join(root,'.import-'+group+'-'));
      try{
        for(const name of entries){
          const from=path.join(folder,name),to=path.join(stage,name);
          await fs.promises.mkdir(path.dirname(to),{recursive:true});
          await fs.promises.copyFile(from,to,fs.constants.COPYFILE_EXCL);
          if(await digest(from)!==await digest(to))throw Error('Resource changed during migration. Original profile retained.');
        }
        if(!ready(stage))throw Error('Copied resources did not pass readiness checks.');
        await fs.promises.rename(stage,dest);
      } catch(error){
        await fs.promises.rm(stage,{recursive:true,force:true});
        throw error;
      }
    }
    if(!ready(dest))continue;
    // The profile importer checks source and destination hashes again before
    // publishing the profile. A different cached model cannot replace a source.
    let identical=true;
    if(!fresh)for(const name of entries){
      const file=path.join(dest,name);
      if(!fs.existsSync(file)||await digest(path.join(folder,name))!==await digest(file)){
        identical=false;break;
      }
    }
    if(!identical)continue;
    for(const name of entries)reused.set(path.join(group,name),path.join(dest,name));
    legacy.delete(group);
  }
  savePolicy();
  return reused;
}
