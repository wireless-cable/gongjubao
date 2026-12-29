#!/bin/sh
# MV-ARC-043, step 1: everything the manual acceptance test needs, in one new directory.
#
#   sh docs/checklists/mv-arc-043/prepare.sh [DIRECTORY [PACKAGE.vsix]]     (default: $HOME/mv-arc-043)
#
# Creates, and refuses to touch a directory that already exists:
#   DIRECTORY/gongjubao.vsix  PACKAGE.vsix, or the package built from this checkout
#   DIRECTORY/fixture           the repository opened in the Dev Container: three commits and a
#                               .devcontainer/ that mounts it, inside the container, at DIRECTORY/decoy;
#                               it also holds the package and the verify scripts, untracked and
#                               excluded (.git/info/exclude), because the mount is all the
#                               container can see
#   DIRECTORY/decoy             a different repository at that same path on the host, so an
#                               extension running on the host instead of in the container would
#                               show this one's commit, not the fixture's
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../../.." && pwd)
DIR=${1:-$HOME/mv-arc-043}
case $DIR in /*) ;; *) DIR=$(pwd)/$DIR ;; esac
FIXTURE=$DIR/fixture
DECOY=$DIR/decoy

if [ -e "$DIR" ]; then
  echo "prepare: $DIR already exists; remove it or name another directory" >&2
  exit 1
fi
mkdir -p "$DIR"

commit() { # repository, message
  git -C "$1" add -A
  git -C "$1" -c user.name='MV-ARC-043' -c user.email='mv-arc-043@example.invalid' \
    commit -q --no-gpg-sign -m "$2"
}

if [ -n "${2:-}" ]; then
  cp "$2" "$DIR/gongjubao.vsix"
else
  echo "prepare: building the package"
  (cd "$ROOT" && npm run build > "$DIR/build.log" 2>&1 \
    && npx vsce package --no-git-tag-version --no-update-package-json -o "$DIR/gongjubao.vsix" >> "$DIR/build.log" 2>&1) \
    || { echo "prepare: the build failed; see $DIR/build.log" >&2; exit 1; }
fi

echo "prepare: the fixture repository"
git init -q -b main "$FIXTURE"
mkdir "$FIXTURE/.devcontainer"
cp "$HERE/template/Dockerfile" "$FIXTURE/.devcontainer/Dockerfile"
sed "s|@CONTAINER_PATH@|$DECOY|g" "$HERE/template/devcontainer.json" > "$FIXTURE/.devcontainer/devcontainer.json"
while IFS= read -r message; do
  printf '%s\n' "$message" >> "$FIXTURE/history.txt"
  commit "$FIXTURE" "$message"
done < "$HERE/commits.txt"

# What the container needs from outside its mount: the package and the scripts, kept out of git.
cp "$DIR/gongjubao.vsix" "$HERE/verify-container.sh" "$HERE/verify-local.sh" \
  "$HERE/expected-container.txt" "$HERE/expected-local.txt" "$FIXTURE/"
printf '%s\n' gongjubao.vsix verify-container.sh verify-local.sh expected-container.txt expected-local.txt \
  >> "$FIXTURE/.git/info/exclude"

echo "prepare: a different repository at the container's path, on the host"
git init -q -b main "$DECOY"
echo 'This is the host, not the container.' > "$DECOY/decoy.txt"
commit "$DECOY" "MV-ARC-043 decoy: the host's repository at the container's path"

echo
echo "package : $DIR/gongjubao.vsix"
echo "fixture : $FIXTURE  (open this folder in VS Code)"
echo "          $(git -C "$FIXTURE" log -1 --format='%h %s')  ($(git -C "$FIXTURE" rev-list --count HEAD) commits)"
echo "decoy   : $DECOY  (the container sees the fixture at this path)"
echo "          $(git -C "$DECOY" log -1 --format='%h %s')"
