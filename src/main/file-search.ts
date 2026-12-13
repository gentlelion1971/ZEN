import fs from 'node:fs';
import path from 'node:path';
export interface SearchHit {path:string;size:number;modified:string;score:number;match:string}
const norm=(s:string)=>s.normalize('NFKC').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
function edit(a:string,b:string):number {let old=Array.from({length:b.length+1},(_,i)=>i);for(let i=1;i<=a.length;i++){const next=[i];for(let j=1;j<=b.length;j++)next[j]=Math.min(next[j-1]+1,old[j]+1,old[j-1]+(a[i-1]===b[j-1]?0:1));old=next;}return old[b.length];}
const similarity=(a:string,b:string)=>1-edit(a,b)/Math.max(a.length,b.length,1);
export function filenameScore(query:string,name:string):{score:number;match:string}{
 const ext=/^\.[a-z0-9]{1,8}$/i.test(query.trim())?query.trim().toLowerCase():path.extname(query).toLowerCase();const nameExt=path.extname(name).toLowerCase();const hasExt=/^\.[a-z0-9]{1,8}$/i.test(ext);
 if(hasExt&&nameExt!==ext)return {score:0,match:'different extension'};
 const q=norm(hasExt?query.slice(0,-ext.length):query),n=norm(name.slice(0,name.length-nameExt.length));if(!q)return {score:hasExt?1:0,match:'extension'};
 if(q===n)return {score:1,match:'normalized exact'};
 if(n.includes(q))return {score:.96,match:'substring'};
 const qt=q.split(' '),nt=n.split(' ');const token=qt.reduce((sum,t)=>sum+Math.max(...nt.map(x=>similarity(t,x)),0),0)/qt.length;
 const whole=similarity(q,n);const score=Math.max(whole*.95,token*.94);return {score,match:'fuzzy filename'};
}
/** Walk all reachable directories, never silently stop at a file-count cap.
 * Top results are bounded independently from the coverage of the search. */
export async function searchFiles(root:string,query:string,opts:{signal?:AbortSignal;limit?:number;minScore?:number;allowed?:(path:string)=>boolean;onProgress?:(scanned:number)=>void}={}){
 const dirs=[root],hits:SearchHit[]=[],errors:string[]=[];let scanned=0,matched=0,skippedLinks=0,skippedScope=0;
 const limit=Math.max(1,Math.min(100,opts.limit??25));const threshold=opts.minScore??.55;
 while(dirs.length){opts.signal?.throwIfAborted();const dir=dirs.pop()!;if(opts.allowed&&!opts.allowed(dir)){skippedScope++;continue;}
  let entries:fs.Dirent[];try{entries=await fs.promises.readdir(dir,{withFileTypes:true});}catch(e){errors.push(`${dir}: ${String(e)}`);continue;}
  for(const e of entries){opts.signal?.throwIfAborted();const p=path.join(dir,e.name);if(e.isSymbolicLink()){skippedLinks++;continue;}if(e.isDirectory()){dirs.push(p);continue;}if(!e.isFile())continue;scanned++;if(scanned%1000===0){opts.onProgress?.(scanned);await new Promise<void>(r=>setImmediate(r));}
   if(opts.allowed&&!opts.allowed(p)){skippedScope++;continue;}const rank=filenameScore(query,e.name);if(rank.score<threshold)continue;matched++;
   if(hits.length>=limit&&rank.score<hits[hits.length-1].score)continue;
   try{const st=await fs.promises.stat(p);hits.push({path:p,size:st.size,modified:st.mtime.toISOString(),...rank});hits.sort((a,b)=>b.score-a.score||a.path.localeCompare(b.path));if(hits.length>limit)hits.pop();}catch(e){errors.push(`${p}: ${String(e)}`);}
  }
 }
 opts.onProgress?.(scanned);return {hits,scanned,matched,returned:hits.length,complete:errors.length===0,errors,skippedLinks,skippedScope,scoreMeaning:'Filename similarity, not calibrated probability; top results only. Symlinks and out-of-scope paths excluded.'};
}
