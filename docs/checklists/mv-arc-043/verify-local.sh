#!/bin/sh
# MV-ARC-043: run on the host, in the decoy directory (the container's workspace path).
#   sh verify-local.sh [DIRECTORY]      (default: the current directory)
set -eu
cd "${1:-.}"
echo "where : host"
echo "pwd   : $(pwd)"
echo "commit: $(git log -1 --format='%H %s')"
