#!/bin/sh
# Package the probe: writes i44-remote-probe.vsix next to this script. Needs node and npx (network
# for @vscode/vsce the first time).
set -eu
cd "$(dirname "$0")"
npx --yes @vscode/vsce@3 package --allow-missing-repository --skip-license -o i44-remote-probe.vsix
echo "built: $(pwd)/i44-remote-probe.vsix"
