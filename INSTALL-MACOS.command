#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if [[ ${1:-} == --plan ]]; then exec node scripts/install-manager.mjs "$@"; fi
/usr/bin/osascript -e 'display dialog "Install or upgrade OpenBuddy locally? Existing chats and models will be preserved. Setup may download required dependencies." buttons {"Cancel", "Install"} default button "Install" cancel button "Cancel"' >/dev/null || exit 0
if ! command -v node >/dev/null || [[ $(node -p 'Number(process.versions.node.split(".")[0])') -lt 22 ]]; then
 if ! command -v brew >/dev/null; then echo 'Node.js 22+ or Homebrew is required. Install from the official source first.'; exit 1; fi
 brew install node
fi
exec node scripts/install-manager.mjs --approved "$@"
