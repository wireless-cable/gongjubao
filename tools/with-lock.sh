#!/bin/sh
# Run a command holding one of the N slots of the machine lock:
#
#   tools/with-lock.sh tools/offscreen.sh npx vscode-test --label default --grep 'IT-CNF-003'
#   tools/with-lock.sh npm run test:default
#
# Takes the first free slot of /tmp/gongjubao-display.lock.1 … .N (N is GONGJUBAO_LOCK_SLOTS, default 2)
# with `until mkdir` (never a bare mkdir), runs the command, and releases the slot when the command ends: on
# success, failure, Ctrl-C or TERM. It removes the slot only while it is still its own, by the token it wrote
# into its owner file, so it never removes another holder's.
# - One holder per checkout: a checkout already holding a slot waits, because two runs in one checkout would
#   share its .vscode-test directories and test workspaces. Different worktrees run side by side.
# - TEST_RESOURCES, when not set, is the checkout's own `.vscode-test/extest`, so no two holders share tier 3's
#   VS Code and settings (each run already has its own Xvfb display, tools/offscreen.sh).
# - Stale slot: a slot whose owner file names a process that is gone (it was killed with -9, or the machine
#   restarted) is removed and taken. A slot with no owner file yet is being taken, and is left alone.
# - The single lock of before (/tmp/gongjubao-display.lock, no number, still taken by the with-lock.sh of a
#   checkout older than the slots) is waited for while it exists, unless its owner process is gone: then it is
#   removed, as a stale slot is. A with-lock killed with KILL runs no trap and leaves its lock behind, which
#   would hold every later run until its process is found gone.
# Exits with the command's status (130 on INT, 143 on TERM, 129 on HUP).
# GONGJUBAO_LOCK (the path before the number) and GONGJUBAO_LOCK_POLL (seconds) are for
# tools/with-lock.check.sh. The slot taken is exported as GONGJUBAO_LOCK_SLOT.
[ $# -gt 0 ] || { echo "usage: $0 <command> [arguments...]" >&2; exit 2; }
base=${GONGJUBAO_LOCK:-/tmp/gongjubao-display.lock}
slots=${GONGJUBAO_LOCK_SLOTS:-2}
poll=${GONGJUBAO_LOCK_POLL:-15}
checkout=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
token="$$-$(date +%s)-$(hostname 2>/dev/null)"
lock=

# The holder of slot $1 is gone: its owner file names a process that no longer runs.
stale() {
  owner=$(sed -n 1p "$1/owner" 2>/dev/null)
  [ -n "$owner" ] || return 1
  pid=${owner%%-*}
  ! kill -0 "$pid" 2>/dev/null && [ ! -d "/proc/$pid" ]
}
# The slot this checkout holds other than $1, if any.
held_here() {
  m=1
  while [ "$m" -le "$slots" ]; do
    [ "$base.$m" != "$1" ] && [ "$(sed -n 2p "$base.$m/owner" 2>/dev/null)" = "$checkout" ] && { echo "$m"; return 0; }
    m=$((m + 1))
  done
  return 1
}
take() {
  if [ -d "$base" ]; then
    stale "$base" || return 1
    echo "with-lock: $base (the single lock of before) was left by a process that is gone; removing it" >&2
    rm -rf "$base"
  fi
  held_here "" >/dev/null && return 1
  n=1
  while [ "$n" -le "$slots" ]; do
    if mkdir "$base.$n" 2>/dev/null; then
      printf '%s\n%s\n' "$token" "$checkout" > "$base.$n/owner"
      # Two runs of one checkout that took two slots at once: the higher slot gives way.
      other=$(held_here "$base.$n") && [ "$other" -lt "$n" ] && { rm -rf "$base.$n"; return 1; }
      lock=$base.$n
      GONGJUBAO_LOCK_SLOT=$n
      return 0
    fi
    if stale "$base.$n"; then
      echo "with-lock: $base.$n was left by a process that is gone; taking it" >&2
      rm -rf "$base.$n"
      continue
    fi
    n=$((n + 1))
  done
  return 1
}

said=
until take; do
  [ -n "$said" ] || { echo "with-lock: waiting for a free slot of $base.1…$slots" >&2; said=1; }
  sleep "$poll"
done
export GONGJUBAO_LOCK_SLOT
export TEST_RESOURCES="${TEST_RESOURCES:-$checkout/.vscode-test/extest}"

child=
release() {
  [ "$(sed -n 1p "$lock/owner" 2>/dev/null)" = "$token" ] && rm -rf "$lock"
}
stop() {
  [ -n "$child" ] && kill "$child" 2>/dev/null
  exit "$1"
}
trap release EXIT
trap 'stop 130' INT
trap 'stop 143' TERM
trap 'stop 129' HUP

"$@" 0<&0 &  # explicit: an async command in sh otherwise reads /dev/null
child=$!
wait "$child"
