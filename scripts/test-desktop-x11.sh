#!/usr/bin/env bash
# Run after build:main. Requires Xvfb, xauth, xfwm4, xdotool, dbus-run-session and GTK3 with Python GI.
set -eu
cd "$(dirname "$0")/.."
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export XDG_CACHE_HOME="$tmp/cache" XDG_CONFIG_HOME="$tmp/config"
xvfb-run -a -s '-screen 0 800x600x24 -noreset -nolisten tcp' dbus-run-session -- bash -eu <<'SHELL'
xfwm4 --compositor=off &
wm=$!
for attempt in {1..100}; do
  if xprop -root _NET_SUPPORTED | grep -q _NET_ACTIVE_WINDOW; then break; fi
  sleep 0.1
done
xprop -root _NET_SUPPORTED | grep -q _NET_ACTIVE_WINDOW || { echo "Window manager did not start"; exit 1; }
trap 'kill "$wm" 2>/dev/null || true' EXIT
/usr/bin/python3 - <<'PY' &
import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gtk, GLib
window = Gtk.Window(title="ZEN-Input-Test")
entry = Gtk.Entry()
window.add(entry)
received = []
entry.connect("activate", lambda e: (received.append(e.get_text()), Gtk.main_quit()))
window.show_all()
entry.grab_focus()
GLib.timeout_add_seconds(12, Gtk.main_quit)
Gtk.main()
assert received == ["ZEN keyboard fixture"], received
print("GTK received expected text and Enter")
PY
target=$!
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {desktopCursor} from './dist/main/cursor-adapter.js';
import {createDesktopAdapter} from './dist/main/desktop-adapter.js';
const id = execFileSync('xdotool',['search','--sync','--onlyvisible','--name','^ZEN-Input-Test$'],{timeout:8000}).toString().trim();
await wait(500);
await desktopCursor({x:112,y:232});
const {x,y} = await desktopCursor();
assert.deepEqual([x,y],[112,232]);
console.log('Verified cursor position',x,y);
const desktop = createDesktopAdapter();
await desktop.focus(id);
await desktop.type(id,'ZEN keyboard fixture');
await desktop.key(id,'Enter');
JS
wait "$target"
SHELL
