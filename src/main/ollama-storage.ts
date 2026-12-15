import {promisify} from 'node:util';
import {execFile} from './background-process.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';

export type OllamaStorage={folder?:string;status:'configured'|'matched'|'unknown';models?:number};

export function defaultWindowsProvider(base:string){
  return ['http://localhost:11434','http://127.0.0.1:11434','http://[::1]:11434'].includes(base);
}

// Ollama does not expose its storage path. Compare the server's inventory
// with local manifest bytes without accepting filesystem paths from the API.
async function matches(folder:string,wanted:Set<string>){
  const missing=new Set(wanted);
  let remaining=4096;
  async function visit(dir:string,depth:number):Promise<boolean>{
    if(depth>6||!(await fs.promises.lstat(dir)).isDirectory())return false;
    const entries=await fs.promises.opendir(dir);
    for await(const entry of entries){
      if(--remaining<0)return false;
      const file=path.join(dir,entry.name);
      if(entry.isDirectory()){
        if(await visit(file,depth+1))return true;
      }else if(entry.isFile()){
        const stat=await fs.promises.lstat(file);
        if(!stat.isFile()||stat.size>1024*1024||stat.nlink!==1)continue;
        const hash=createHash('sha256').update(await fs.promises.readFile(file)).digest('hex');
        missing.delete(hash);
        if(!missing.size)return true;
      }
    }
    return false;
  }
  try{return await visit(path.join(folder,'manifests'),0);}catch{return false;}
}

export async function inspectOllamaStorage(base:string):Promise<OllamaStorage>{
  if(!defaultWindowsProvider(base))return {status:'unknown'};
  try{
    const configured=process.env.OLLAMA_MODELS?.trim();
    let persistent='';
    if(process.platform==='win32'){
      const shell=path.join(process.env.SystemRoot||'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
      const script=`[Console]::OutputEncoding=[Text.Encoding]::UTF8
foreach($scope in @('User','Machine')){
  $dir=[Environment]::GetEnvironmentVariable('OLLAMA_MODELS',$scope)
  if($dir){Write-Output $dir;break}
}`;
      const result=await promisify(execFile)(shell,['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:5000});
      persistent=result.stdout.toString().trim();
    }
    const candidates=[...new Set([configured,persistent,path.join(os.homedir(),'.ollama','models')].filter((s):s is string=>!!s))];
    if(candidates.some(dir=>!/^[a-z]:[\\/]/i.test(dir)))return {status:'unknown'};
    const folder=candidates[0];
    const response=await fetch(base+'/api/tags',{redirect:'error',signal:AbortSignal.timeout(3000)});
    if(!response.ok)return {status:'unknown'};
    const {models}=await response.json();
    if(!Array.isArray(models))return {status:'unknown'};
    if(!models.length){
      if(configured&&persistent&&path.relative(configured,persistent))return {status:'unknown'};
      return {folder,status:'configured',models:0};
    }
    const hashes=new Set<string>();
    for(const model of models){
      const hash=String(model.digest).toLowerCase().replace(/^sha256:/,'');
      if(!/^[a-f0-9]{64}$/.test(hash))return {status:'unknown'};
      hashes.add(hash);
    }
    let matched:string|undefined;
    for(const dir of candidates){
      if(!await matches(dir,hashes))continue;
      if(matched&&path.relative(matched,dir))return {status:'unknown'};
      matched=dir;
    }
    if(matched)return {folder:matched,status:'matched',models:models.length};
  }catch{/* A service failure cannot establish the model drive. */}
  return {status:'unknown'};
}
