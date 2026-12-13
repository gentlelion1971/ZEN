#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
if [[ ${1:-} == --plan ]]; then exec node scripts/install-manager.mjs "$@"; fi
message='OpenBuddy will reuse existing installations, build and test in staging, download missing local AI components from official sources, and preserve your chats/models. Close OpenBuddy first. Continue?'
if command -v zenity >/dev/null && [[ -n ${DISPLAY:-}${WAYLAND_DISPLAY:-} ]]; then
 zenity --question --title='OpenBuddy Setup' --text="$message" || exit 0
else
 printf '%s [y/N] ' "$message"; read -r answer; [[ $answer == [yY] || $answer == [yY][eE][sS] ]] || exit 0
fi
if ! command -v node >/dev/null || [[ $(node -p 'Number(process.versions.node.split(".")[0])') -lt 22 ]]; then
 echo 'Installing Node.js from the operating system package repository. Your OS may ask for authorization.'
 if command -v zypper >/dev/null; then sudo zypper --non-interactive install nodejs22 npm22
 elif command -v apt-get >/dev/null; then sudo apt-get install -y nodejs npm
 elif command -v dnf >/dev/null; then sudo dnf install -y nodejs npm
 else echo 'No supported package manager found for Node.js.'; exit 1; fi
fi
[[ $(node -p 'Number(process.versions.node.split(".")[0])') -ge 22 ]] || { echo 'The distribution repository did not provide Node 22 or newer.'; exit 1; }
exec node scripts/install-manager.mjs --approved "$@"
