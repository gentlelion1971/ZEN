import {execFile} from './background-process.js';
import {promisify} from 'node:util';
import type {Runner} from './desktop-adapter.js';

const exec = promisify(execFile);
const run: Runner = async (file, args, signal) =>
  (await exec(file, args, {signal, timeout: 10000, windowsHide: true})).stdout.trim();

interface Bounds {left: number; top: number; right: number; bottom: number}
interface Point {x: number; y: number}

function point(x: unknown, y: unknown): Point {
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isSafeInteger(x) ||
      !Number.isSafeInteger(y) || Math.abs(x) > 100000 || Math.abs(y) > 100000) {
    throw Error('Invalid cursor coordinates');
  }
  return {x, y};
}

// Validate before moving. A successful process exit alone does not prove movement.
export async function desktopCursor(
  destination?: {x: unknown; y: unknown}, signal?: AbortSignal,
  platform: NodeJS.Platform = process.platform, runner: Runner = run,
) {
  const target = destination && point(destination.x, destination.y);
  signal?.throwIfAborted();
  let result: Point & Bounds;
  if (platform === 'linux') {
    const geometry = await runner('xdotool', ['getdisplaygeometry'], signal);
    const match = /^(\d+)\s+(\d+)$/.exec(geometry);
    if (!match) throw Error('Could not verify X11 desktop size');
    const right = Number(match[1]), bottom = Number(match[2]);
    if (target) {
      if (target.x < 0 || target.x >= right || target.y < 0 || target.y >= bottom) {
        throw Error('Coordinates outside X11 desktop');
      }
      signal?.throwIfAborted();
      await runner('xdotool', ['mousemove', String(target.x), String(target.y)], signal);
    }
    const raw = await runner('xdotool', ['getmouselocation', '--shell'], signal);
    const x = Number(/^X=(\d+)$/m.exec(raw)?.[1]), y = Number(/^Y=(\d+)$/m.exec(raw)?.[1]);
    result = {x, y, left: 0, top: 0, right, bottom};
  } else if (platform === 'win32') {
    const action = target ? `
      if(-not $r.Contains(${target.x},${target.y})){throw 'Coordinates outside virtual desktop'}
      [System.Windows.Forms.Cursor]::Position=[System.Drawing.Point]::new(${target.x},${target.y})` : '';
    const script = `$ErrorActionPreference='Stop'
      Add-Type -AssemblyName System.Windows.Forms
      Add-Type -AssemblyName System.Drawing
      $r=[System.Windows.Forms.SystemInformation]::VirtualScreen
      ${action}
      $p=[System.Windows.Forms.Cursor]::Position
      [pscustomobject]@{x=$p.X;y=$p.Y;left=$r.Left;top=$r.Top;right=$r.Right;bottom=$r.Bottom} | ConvertTo-Json -Compress`;
    result = JSON.parse(await runner('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], signal));
  } else if (platform === 'darwin') {
    const action = target ? `
      if (!$.CGRectContainsPoint(display, $.CGPointMake(${target.x}, ${target.y}))) throw Error('Outside primary display');
      if ($.CGWarpMouseCursorPosition($.CGPointMake(${target.x}, ${target.y})) !== 0) throw Error('Cursor move failed');` : '';
    const script = `ObjC.import('CoreGraphics');
      var display = $.CGDisplayBounds($.CGMainDisplayID());
      ${action}
      var p = $.CGEventGetLocation($.CGEventCreate(null));
      JSON.stringify({x:Math.round(p.x),y:Math.round(p.y),left:0,top:0,right:display.size.width,bottom:display.size.height})`;
    result = JSON.parse(await runner('osascript', ['-l', 'JavaScript', '-e', script], signal));
  } else {
    throw Error('Unsupported desktop platform');
  }
  signal?.throwIfAborted();
  const actual = point(result.x, result.y);
  const {left, top, right, bottom} = result;
  if (![left, top, right, bottom].every(Number.isSafeInteger) || right <= left || bottom <= top ||
      actual.x < left || actual.x >= right || actual.y < top || actual.y >= bottom ||
      (target && (actual.x !== target.x || actual.y !== target.y))) {
    throw Error('Cursor position could not be verified');
  }
  return {...actual, left, top, right, bottom, verified: true, outcomeVerified: true};
}
