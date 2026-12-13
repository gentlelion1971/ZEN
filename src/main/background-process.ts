import * as native from 'node:child_process';
import { errorMonitor, EventEmitter } from 'node:events';
import { promisify } from 'node:util';
import path from 'node:path';
export type { ChildProcess, ChildProcessWithoutNullStreams } from 'node:child_process';

export type ProcessEvent = { at?: number; windowsHide?: boolean; program: string; event: 'start'|'exit'|'error'; pid?: number; durationMs?: number; code?: number|null; signal?: string|null };
const events: ProcessEvent[] = [];
let diagnosticSink: ((event: ProcessEvent) => void) | undefined;
export function setProcessDiagnosticsSink(sink?: (event: ProcessEvent) => void): void { diagnosticSink=sink; }
function record(event: ProcessEvent) {
  const entry={...event,at:Date.now()};
  events.push(entry); if(events.length>200)events.shift();
  try { diagnosticSink?.({...entry}); } catch { /* logging cannot change execution */ }
}
export function processDiagnostics(): ProcessEvent[] { return events.map(e => ({...e})); }
// Preserve explicit foreground launches, but hide all other Windows consoles.
export function backgroundOptions<T extends object>(options?: T): T & {windowsHide:boolean} {
  return { ...options, windowsHide: (options as {windowsHide?:boolean}|undefined)?.windowsHide ?? true } as T & {windowsHide:boolean};
}
function name(command: unknown) { return path.win32.basename(path.posix.basename(String(command))); }
function observe(command: unknown, child: native.ChildProcess, started: number, windowsHide: boolean) {
  const program = name(command);
  child.once('spawn', () => record({program,event:'start',pid:child.pid,windowsHide}));
  (child as EventEmitter).once(errorMonitor, () => record({program,event:'error',pid:child.pid,durationMs:Date.now()-started}));
  child.once('exit', (code, signal) => record({program,event:'exit',pid:child.pid,durationMs:Date.now()-started,code,signal}));
}
function hidden(input:unknown[]):boolean {
  const i=Array.isArray(input[1])||(input[1]==null&&input.length>=3)?2:1;
  return (input[i] as {windowsHide?:boolean}|undefined)?.windowsHide!==false;
}
// All existing call signatures and native error/stdio semantics stay intact.
function normalized(input: unknown[]): unknown[] {
  const args = [...input];
  const index = Array.isArray(args[1]) || (args[1] == null && args.length >= 3) ? 2 : 1;
  const value = args[index];
  if (value && typeof value === 'object') args[index] = backgroundOptions(value);
  else if (value === null || value === undefined) args[index] = backgroundOptions();
  else args.splice(index, 0, backgroundOptions());
  return args;
}
function wrap<T extends typeof native.spawn|typeof native.execFile>(fn:T):T {
  const wrapped = function (...args:unknown[]) {
    const started=Date.now();
    try { const child=Reflect.apply(fn,undefined,normalized(args)) as native.ChildProcess; observe(args[0],child,started,hidden(args)); return child; }
    catch (error) { record({program:name(args[0]),event:'error',durationMs:Date.now()-started}); throw error; }
  };
  const custom = Reflect.get(fn,promisify.custom);
  if (typeof custom === 'function') Object.defineProperty(wrapped,promisify.custom,{value:(...args:unknown[])=>{
    const started=Date.now();
    try { const result=Reflect.apply(custom,fn,normalized(args)) as Promise<unknown>&{child:native.ChildProcess}; observe(args[0],result.child,started,hidden(args)); return result; }
    catch (error) { record({program:name(args[0]),event:'error',durationMs:Date.now()-started}); throw error; }
  }});
  return wrapped as T;
}
export const spawn = wrap(native.spawn);
export const execFile = wrap(native.execFile);
export const spawnSync = new Proxy(native.spawnSync, {apply(target,self,args) {
  const program=name(args[0]); const started=Date.now(); record({program,event:'start',windowsHide:hidden(args)});
  try { const result=Reflect.apply(target,self,normalized(args)); record({program,event:result.error?'error':'exit',pid:result.pid,durationMs:Date.now()-started,code:result.status,signal:result.signal}); return result; }
  catch (error) { record({program,event:'error',durationMs:Date.now()-started}); throw error; }
}});
