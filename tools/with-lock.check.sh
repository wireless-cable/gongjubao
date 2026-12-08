#!/bin/sh
# Self-check of tools/with-lock.sh, its slots and its stale locks: sh tools/with-lock.check.sh
# Not in `npm run check`, which may not spawn processes from tier 1; it uses its own lock path, never the real one.
here=$(cd "$(dirname "$0")" && pwd)
dir=$(mktemp -d)
export GONGJUBAO_LOCK="$dir/lock" GONGJUBAO_LOCK_POLL=0.2 GONGJUBAO_LOCK_SLOTS=2
mkdir "$dir/a" "$dir/b" "$dir/c"
failures=0
check() { if [ "$1" = "$2" ]; then echo "ok   $3"; else echo "FAIL $3 (got '$1', wanted '$2')"; failures=$((failures + 1)); fi; }
held() { [ -d "$GONGJUBAO_LOCK.$1" ] && echo held || echo free; }
lock() { (cd "$dir/$1" && shift && sh "$here/with-lock.sh" "$@"); }
elapsed() { start=$(date +%s); "$@"; echo $(( $(date +%s) - start )); }

lock a sh -c 'test -d "$GONGJUBAO_LOCK.1" && test "$GONGJUBAO_LOCK_SLOT" = 1'
check $? 0 'the command runs holding slot 1, and is told so'
check "$(held 1)" free 'and the slot is released after it'

lock a sh -c 'exit 7'
check $? 7 'a failing command passes its exit status on'
check "$(held 1)" free 'and the slot is released after a failure too'

check "$(lock a sh -c 'echo "$TEST_RESOURCES"')" "$dir/a/.vscode-test/extest" 'TEST_RESOURCES is the checkout'"'"'s own when not set'
check "$(TEST_RESOURCES=/x lock a sh -c 'echo "$TEST_RESOURCES"')" /x 'and kept when set'

lock a sleep 2 &
sleep 0.5
check "$(elapsed lock b true | tail -1)" 0 'a second checkout takes slot 2 at once'
check "$(lock b sh -c 'echo "$GONGJUBAO_LOCK_SLOT"')" 2 'slot 2, while slot 1 is held'
wait

lock a sleep 2 &
sleep 0.5
waited=$(elapsed lock a true | tail -1)
check "$([ "$waited" -ge 1 ] && echo waited || echo "did not wait")" waited 'the same checkout waits, though slot 2 is free'
wait

lock a sleep 2 &
lock b sleep 2 &
sleep 0.5
waited=$(elapsed lock c true | tail -1)
check "$([ "$waited" -ge 1 ] && echo waited || echo "did not wait")" waited 'a third checkout waits while both slots are held'
wait

mkdir "$GONGJUBAO_LOCK"
( sleep 1; rmdir "$GONGJUBAO_LOCK" ) &
waited=$(elapsed lock a true | tail -1)
check "$([ "$waited" -ge 1 ] && echo waited || echo "did not wait")" waited 'it waits while the single lock of before exists'
wait

# 2026-11-02: a single lock of before left by a with-lock that was killed (no trap runs on KILL) held every run
# for 40 minutes; its owner file names a process that is gone, as a stale slot's does.
mkdir "$GONGJUBAO_LOCK"
sh -c 'exit 0' & gone=$!; wait "$gone"
echo "$gone-0-host" > "$GONGJUBAO_LOCK/owner"
check "$(lock a sh -c 'echo "$GONGJUBAO_LOCK_SLOT"' 2>/dev/null)" 1 'a single lock of before left by a process that is gone is removed'
check "$([ -d "$GONGJUBAO_LOCK" ] && echo there || echo gone)" gone 'and stays removed'

mkdir "$GONGJUBAO_LOCK.1"
sh -c 'exit 0' & gone=$!; wait "$gone"
printf '%s\n%s\n' "$gone-0-host" /elsewhere > "$GONGJUBAO_LOCK.1/owner"
check "$(lock a sh -c 'echo "$GONGJUBAO_LOCK_SLOT"' 2>/dev/null)" 1 'a slot left by a process that is gone is taken'

mkdir "$GONGJUBAO_LOCK.1"
check "$(lock a sh -c 'echo "$GONGJUBAO_LOCK_SLOT"')" 2 'a slot with no owner file yet is being taken, and left alone'
rm -rf "$GONGJUBAO_LOCK.1"

lock a sh -c 'rm -rf "$GONGJUBAO_LOCK.1"; mkdir "$GONGJUBAO_LOCK.1"'
check "$(held 1)" held 'it does not remove a slot that is no longer its own'
rm -rf "$GONGJUBAO_LOCK.1"

lock a sleep 30 &
pid=$!
sleep 1
pkill -TERM -P "$pid" -f with-lock.sh
wait "$pid"
check $? 143 'a TERM ends it with 143'
check "$(held 1)" free 'and releases the slot'

sh "$here/with-lock.sh" 2>/dev/null
check $? 2 'no command is a usage error'

rm -rf "$dir"
[ "$failures" -eq 0 ] && echo 'with-lock: all checks passed' || { echo "with-lock: $failures check(s) failed"; exit 1; }
