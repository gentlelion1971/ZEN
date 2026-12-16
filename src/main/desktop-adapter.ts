// Platform boundary: no model, task classification, or application-specific logic.
import {execFile} from './background-process.js';
import {promisify} from 'node:util';
const exec=promisify(execFile);
export type DesktopPlatform='win32'|'linux'|'darwin';
export interface DesktopWindow {id:string;pid:number;title:string;minimized?:boolean;}
export interface DesktopCapture {left:number;top:number;width:number;height:number;handle:string;png:string;}
export interface DesktopAdapter {platform:DesktopPlatform;windows(signal?:AbortSignal):Promise<DesktopWindow[]>;focus(id:string,signal?:AbortSignal,expectedPid?:number):Promise<void>;control(id:string,operation:'minimize'|'maximize'|'restore',signal?:AbortSignal,expectedPid?:number):Promise<void>;type(id:string,text:string,signal?:AbortSignal,expectedPid?:number):Promise<void>;key(id:string,key:string,signal?:AbortSignal,expectedPid?:number):Promise<void>;}
export type Runner=(program:string,args:string[],signal?:AbortSignal)=>Promise<string>;
const run:Runner=async(program,args,signal)=>(await exec(program,args,{signal,timeout:30000,windowsHide:true,maxBuffer:16*1024*1024})).stdout.trim();
const validId=(id:string)=>{if(typeof id!=='string'||!/^[1-9]\d{0,18}$/.test(id)||BigInt(id)>9223372036854775807n)throw Error('Invalid window reference');return id;};
export const desktopKeys=['Enter','Escape','Tab','Backspace','Up','Down','Left','Right','Home','End','PageUp','PageDown'] as const;
export function validateText(text:string){if(typeof text!=='string'||!text.length||text.length>8000||/[\x00-\x1f\x7f]/.test(text))throw Error('Enter plain text only; use the separate key tool for control keys');return text;}
export function createDesktopAdapter(platform:NodeJS.Platform=process.platform,runner:Runner=run):DesktopAdapter {
 const call=(p:string,a:string[],s?:AbortSignal)=>{s?.throwIfAborted();return runner(p,a,s);};
 const ps=(body:string,s?:AbortSignal)=>call('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from('$ErrorActionPreference="Stop"; [Console]::OutputEncoding=[Text.Encoding]::UTF8; '+body,'utf16le').toString('base64')],s);
 const apple=(script:string,args:string[],s?:AbortSignal)=>call('osascript',['-e',script,'--',...args],s);
 const winHeader=`Add-Type -AssemblyName System.Windows.Forms; Add-Type @'\nusing System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices; public class OBDesktop { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p); [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h); public delegate bool WindowCallback(IntPtr h,IntPtr data); [DllImport("user32.dll")] static extern bool EnumWindows(WindowCallback callback,IntPtr data); [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowTextLength(IntPtr h); [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h,StringBuilder text,int capacity); public class WindowInfo { public string id {get;set;} public uint pid {get;set;} public string title {get;set;} public bool minimized {get;set;} } public static WindowInfo[] ListWindows(){var rows=new List<WindowInfo>(); if(!EnumWindows(delegate(IntPtr h,IntPtr data){if(!IsWindowVisible(h))return true; int n=GetWindowTextLength(h); if(n<=0)return true; uint owner; if(GetWindowThreadProcessId(h,out owner)==0||owner==0)return true; var title=new StringBuilder(Math.Min(n+1,2048)); if(GetWindowText(h,title,title.Capacity)>0)rows.Add(new WindowInfo{id=h.ToInt64().ToString(),pid=owner,title=title.ToString(),minimized=IsIconic(h)}); return true;},IntPtr.Zero))throw new InvalidOperationException("Window enumeration failed"); return rows.ToArray();} [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr h,int n); [StructLayout(LayoutKind.Sequential)] public struct KI { public ushort vk, scan; public uint flags,time; public UIntPtr extra; } [StructLayout(LayoutKind.Sequential)] public struct MI {public int x,y;public uint data,flags,time;public UIntPtr extra;} [StructLayout(LayoutKind.Explicit)] public struct U { [FieldOffset(0)]public KI k; [FieldOffset(0)]public MI m;} [StructLayout(LayoutKind.Sequential)] public struct I {public uint type;public U u;} [DllImport("user32.dll",SetLastError=true)] static extern uint SendInput(uint n,I[] a,int size); public static void TypeUnicode(IntPtr h,string text,uint expected){foreach(char ch in text){uint owner; if(GetWindowThreadProcessId(h,out owner)==0||owner!=expected)throw new InvalidOperationException("Window identity changed"); if(GetForegroundWindow()!=h)throw new InvalidOperationException("Foreground changed"); I[] a=new I[2];for(int j=0;j<2;j++){a[j].type=1;a[j].u.k.scan=ch;a[j].u.k.flags=(uint)(4|(j==1?2:0));}if(SendInput(2,a,Marshal.SizeOf(typeof(I)))!=2)throw new InvalidOperationException("SendInput failed");}} }\n'@; `;
 const winTarget=(id:string)=>winHeader+`$h=[IntPtr]::new([long]${validId(id)}); `;
 const expectedOwner=(pid:number|undefined)=>{if(pid===undefined)return '';if(!Number.isSafeInteger(pid)||pid<=0||pid===process.pid)throw Error('Invalid window owner');return `[uint32]$observedOwner=0; if(-not [OBDesktop]::GetWindowThreadProcessId($h,[ref]$observedOwner) -or $observedOwner -ne ${pid} -or -not [OBDesktop]::IsWindowVisible($h)){throw 'Window identity changed'}; `;};
 const winForeground=`if([OBDesktop]::GetForegroundWindow() -ne $h){throw 'Target is not foreground'}; `;
 // A confirmation dialog can take focus. Only restore the approved window
 // when our own process owns the foreground. Never displace a third party.
 const winInput = `
   [uint32]$owner=0
   if(-not [OBDesktop]::GetWindowThreadProcessId($h,[ref]$owner) -or $owner -eq ${process.pid}){throw 'Invalid input target'}
   $active=[OBDesktop]::GetForegroundWindow()
   if($active -ne $h){
     [uint32]$activeOwner=0
     [void][OBDesktop]::GetWindowThreadProcessId($active,[ref]$activeOwner)
     if($activeOwner -eq ${process.pid}){
       [void][OBDesktop]::SetForegroundWindow($h)
       Start-Sleep -Milliseconds 150
     }
   }
 ` + winForeground;
 const macTarget=`on run argv\n tell application "System Events"\n set p to first application process whose unix id is ((item 1 of argv) as integer)\n if (unix id of p) is ${process.pid} then error "Invalid input target"\n if not (frontmost of p) then error "Target is not foreground"\n `;
 const linuxForeground=async(id:string,s?:AbortSignal)=>{if((await call('xdotool',['getactivewindow'],s))!==validId(id))throw Error('Target is not foreground');};
 const linuxInput = async (id: string, signal?: AbortSignal, pid?:number) => {
   validId(id);
   signal?.throwIfAborted();
   const active = await call('xdotool', ['getactivewindow'], signal);
   if (active !== id) {
     const activeOwner = await call('xdotool', ['getwindowpid', validId(active)], signal);
     if (activeOwner !== String(process.pid)) throw Error('Target is not foreground');
   }
   const owner = await call('xdotool', ['getwindowpid', id], signal);
   if (!/^[1-9]\d*$/.test(owner) || owner === String(process.pid) || (pid!==undefined && owner!==String(pid))) throw Error('Invalid input target');
   signal?.throwIfAborted();
   if (active !== id) await call('xdotool', ['windowactivate', '--sync', id], signal);
   await linuxForeground(id, signal);
   signal?.throwIfAborted();
 };
 const linuxKeys:Record<string,string>={Enter:'Return',Escape:'Escape',Tab:'Tab',Backspace:'BackSpace',Up:'Up',Down:'Down',Left:'Left',Right:'Right',Home:'Home',End:'End',PageUp:'Prior',PageDown:'Next'};
 const macKeys:Record<string,number>={Enter:36,Escape:53,Tab:48,Backspace:51,Up:126,Down:125,Left:123,Right:124,Home:115,End:119,PageUp:116,PageDown:121};
 const winKeys:Record<string,string>={Enter:'ENTER',Escape:'ESC',Tab:'TAB',Backspace:'BACKSPACE',Up:'UP',Down:'DOWN',Left:'LEFT',Right:'RIGHT',Home:'HOME',End:'END',PageUp:'PGUP',PageDown:'PGDN'};
 if(platform==='win32')return {platform,windows:async s=>{const raw=JSON.parse(await ps(`${winHeader}[OBDesktop]::ListWindows() | ConvertTo-Json -Compress`,s)||'[]');return Array.isArray(raw)?raw:[raw];},focus:async(id,s,pid)=>{await ps(winTarget(id)+expectedOwner(pid)+`if([OBDesktop]::IsIconic($h)){[void][OBDesktop]::ShowWindowAsync($h,9)}; [void][OBDesktop]::SetForegroundWindow($h); Start-Sleep -Milliseconds 150; `+winForeground+expectedOwner(pid),s);s?.throwIfAborted();},control:async(id,op,s,pid)=>{const n={minimize:6,maximize:3,restore:9}[op];if(!n)throw Error('Invalid window operation');await ps(winTarget(id)+expectedOwner(pid)+`if(-not [OBDesktop]::ShowWindowAsync($h,${n})){throw 'Window action failed'}; `+`$deadline=[DateTime]::UtcNow.AddSeconds(2); do { `+expectedOwner(pid)+`$matched=${op==='minimize'?'[OBDesktop]::IsIconic($h)':op==='maximize'?'([OBDesktop]::IsZoomed($h) -and -not [OBDesktop]::IsIconic($h))':'(-not [OBDesktop]::IsIconic($h) -and -not [OBDesktop]::IsZoomed($h))'}; if($matched){break}; Start-Sleep -Milliseconds 50 } while([DateTime]::UtcNow -lt $deadline); if(-not $matched){throw 'Window state not verified'}`,s);s?.throwIfAborted();},type:async(id,text,s,pid)=>{validateText(text);await ps(winTarget(id)+expectedOwner(pid)+winInput+expectedOwner(pid)+`$text=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(text).toString('base64')}')); [OBDesktop]::TypeUnicode($h,$text,$owner);`,s);},key:async(id,key,s,pid)=>{if(!Object.hasOwn(winKeys,key))throw Error('Unsupported key');await ps(winTarget(id)+expectedOwner(pid)+winInput+expectedOwner(pid)+`[Windows.Forms.SendKeys]::SendWait('{${winKeys[key]}}');`,s);}};
 if(platform==='linux')return {platform,windows:async s=>{const raw=await call('wmctrl',['-lp'],s);return raw.split('\n').flatMap(line=>{const m=line.match(/^(0x[\da-f]+)\s+-?\d+\s+(\d+)\s+\S+\s+(.*)$/i);return m?[{id:String(parseInt(m[1],16)),pid:Number(m[2]),title:m[3]}]:[];});},focus:async(id,s,pid)=>{validId(id);const verify=async()=>{if(pid!==undefined&&(!Number.isSafeInteger(pid)||pid<=0||pid===process.pid||await call('xdotool',['getwindowpid',id],s)!==String(pid)))throw Error('Window identity changed');};await verify();await call('xdotool',['windowactivate','--sync',id],s);await linuxForeground(id,s);await verify();s?.throwIfAborted();},control:async(id,op,s,pid)=>{validId(id);if(pid!==undefined&&await call('xdotool',['getwindowpid',id],s)!==String(pid))throw Error('Window identity changed');if(op==='minimize')await call('xdotool',['windowminimize',id],s);else if(op==='maximize'||op==='restore')await call('wmctrl',['-i','-r','0x'+Number(id).toString(16),'-b',`${op==='maximize'?'add':'remove'},maximized_vert,maximized_horz`],s);else throw Error('Invalid window operation');},type:async(id,text,s,pid)=>{validateText(text);
   // GTK ignores XSendEvent (--window). Bound each XTEST burst and stop on focus loss.
   await linuxInput(id,s,pid);
   const chars = Array.from(text);
   for (let start=0; start<chars.length; start+=12) {
     if(start>0 && pid!==undefined){
       if(await call('xdotool',['getwindowpid',id],s)!==String(pid))throw Error('Window identity changed');
       await linuxForeground(id,s);
     }
     await call('xdotool',['type','--clearmodifiers','--',chars.slice(start,start+12).join('')],s);
     await linuxForeground(id,s);
   }
 },key:async(id,key,s,pid)=>{if(!Object.hasOwn(linuxKeys,key))throw Error('Unsupported key');await linuxInput(id,s,pid);await call('xdotool',['key','--clearmodifiers',linuxKeys[key]],s);}};
 if(platform==='darwin')return {platform,windows:async s=>{const raw=await apple(`tell application "System Events"\n set rows to {}\n repeat with p in (application processes whose background only is false)\n set end of rows to ((unix id of p as text) & tab & (name of p as text))\n end repeat\n set AppleScript's text item delimiters to linefeed\n return rows as text\n end tell`,[],s);return raw.split('\n').flatMap(row=>{const [id,...title]=row.split('\t');return /^\d+$/.test(id)?[{id,pid:Number(id),title:title.join('\t')}]:[];});},focus:async(id,s)=>{await apple(`on run argv\n tell application "System Events" to set frontmost of (first application process whose unix id is ((item 1 of argv) as integer)) to true\n end run`,[validId(id)],s);},control:async(id,op,s)=>{if(op!=='minimize')throw Error('macOS maximize/restore requires a window-specific accessibility adapter');await apple(macTarget+`set value of attribute "AXMinimized" of front window of p to true\n end tell\n end run`,[validId(id)],s);},type:async(id,text,s)=>{validateText(text);await apple(macTarget+`keystroke (item 2 of argv)\n end tell\n end run`,[validId(id),text],s);},key:async(id,key,s)=>{if(!Object.hasOwn(macKeys,key))throw Error('Unsupported key');await apple(macTarget+`key code ((item 2 of argv) as integer)\n end tell\n end run`,[validId(id),String(macKeys[key])],s);}};
 throw Error('Unsupported desktop platform: '+platform);
}

/** Only a freshly observed native window and matching owner may be activated.
 * macOS's current adapter is process-scoped and cannot verify a window ID. */
export async function focusObservedWindow(adapter:DesktopAdapter,id:string,pid:number,signal?:AbortSignal){
  validId(id);
  if(!Number.isSafeInteger(pid)||pid<=0||pid===process.pid)
    throw Error('A verifiable native window and owner are required.');
  signal?.throwIfAborted();
  const candidates=(await adapter.windows(signal)).filter(w=>w.id===id&&w.pid===pid);
  if(candidates.length!==1)throw Error('The observed window no longer exists or its owner changed.');
  signal?.throwIfAborted();
  await adapter.focus(id,signal,pid);
  signal?.throwIfAborted();
  if(adapter.platform==='darwin')return {windowId:id,pid,outcomeVerified:false,status:'process-focus-requested',notice:'Window-specific foreground identity is unavailable on macOS.'};
  return {windowId:id,pid,outcomeVerified:true,status:'foreground-verified'};
}
