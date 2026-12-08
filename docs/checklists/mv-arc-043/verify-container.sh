#!/bin/sh
# MV-ARC-043: run in the Dev Container's terminal, in the workspace folder.
#   sh verify-container.sh [DIRECTORY]  (default: the current directory)
set -eu
cd "${1:-.}"
echo "where : container"
echo "pwd   : $(pwd)"
echo "commit: $(git log -1 --format='%H %s')"
found=no
for dir in "$HOME"/.vscode-server/extensions/*gongjubao*; do
  [ -d "$dir" ] || continue
  echo "extension: $dir"
  found=yes
done
[ "$found" = yes ] || echo "extension: none installed in this container"
