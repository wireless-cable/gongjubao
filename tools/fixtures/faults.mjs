/**
 * Fault injection for the git process layer (REQ-TST-050).
 *
 * The requirement asks that the layer be injectable so tests can simulate six faults.
 * `GitExecutor` already takes its spawn function as a dependency — added in WP-0.2 so the
 * environment and cancellation could be proven at tier 1 — so a fault is a fake child
 * process rather than a mock of the executor. That matters: the code under test is the
 * real executor, not a stand-in for it.
 *
 * Each fault names the state the repository is left in, because REQ-TST-050 requires the
 * error be clear *and* the aftermath documented.
 */

import { EventEmitter } from 'node:events';

/** A child process that behaves as git would under a given fault. */
function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.stderr = new EventEmitter();
  child.stderr.setEncoding = () => {};
  child.stdin = { end: () => {}, on: () => child.stdin };
  child.pid = undefined; // no real process group to signal
  child.kill = () => {
    child.killed = true;
    queueMicrotask(() => child.emit('close', null, 'SIGTERM'));
  };
  return child;
}

const emitLater = (fn) => queueMicrotask(fn);

/**
 * The six faults REQ-TST-050 names.
 *
 * Each entry is `{ describe, leaves, spawn }`: what it simulates, the documented state
 * the repository is left in, and the spawn function producing it.
 */
export const FAULTS = {
  nonZeroExit: {
    describe: 'git exits non-zero with a message on stderr',
    leaves: 'unchanged — git refused before writing anything',
    spawn: () => {
      const child = fakeChild();
      emitLater(() => {
        child.stderr.emit('data', "fatal: pathspec 'nope' did not match any files\n");
        child.emit('close', 128, null);
      });
      return child;
    },
  },

  killedProcess: {
    describe: 'the process is killed by a signal rather than exiting',
    leaves: 'indeterminate — git may have written part of its work, so state must be re-read',
    spawn: () => {
      const child = fakeChild();
      emitLater(() => child.emit('close', null, 'SIGKILL'));
      return child;
    },
  },

  truncatedStdout: {
    describe: 'stdout ends mid-record, as when a pipe breaks',
    leaves: 'unchanged — a read was interrupted, so the parse is incomplete and must not be trusted',
    spawn: () => {
      const child = fakeChild();
      emitLater(() => {
        // A NUL-delimited record with no terminating NUL: the splitter must not
        // silently present it as complete.
        child.stdout.emit('data', 'complete.txt\0truncated-pa');
        child.emit('close', 0, null);
      });
      return child;
    },
  },

  indexLockHeld: {
    describe: 'another process holds index.lock',
    leaves: 'unchanged — git refuses to touch the index it could not lock',
    spawn: () => {
      const child = fakeChild();
      emitLater(() => {
        child.stderr.emit(
          'data',
          "fatal: Unable to create '/repo/.git/index.lock': File exists.\n\n" +
            'Another git process seems to be running in this repository.\n',
        );
        child.emit('close', 128, null);
      });
      return child;
    },
  },

  diskFull: {
    describe: 'the write fails because the filesystem is full',
    leaves: 'partially written — git may have created objects before failing, so a gc is warranted',
    spawn: () => {
      const child = fakeChild();
      emitLater(() => {
        child.stderr.emit('data', 'fatal: sha1 file write error: No space left on device\n');
        child.emit('close', 128, null);
      });
      return child;
    },
  },

  hungProcess: {
    describe: 'the process never exits and must be cancelled',
    leaves: 'indeterminate — the command was terminated mid-flight',
    // Emits nothing and never closes; only a kill ends it.
    spawn: () => fakeChild(),
  },
};

/** A spawn function for one named fault, usable directly as `new GitExecutor(path, spawn)`. */
export function faultySpawn(name) {
  const fault = FAULTS[name];
  if (!fault) throw new Error(`Unknown fault "${name}". Known: ${Object.keys(FAULTS).join(', ')}`);
  return () => fault.spawn();
}

/**
 * A spawn that holds `index.lock` for the first `n` mutating calls, then succeeds.
 *
 * For asserting that serialisation (REQ-GIT-024) is what prevents the lock contention,
 * rather than luck.
 */
export function contendedSpawn(failures = 1) {
  let remaining = failures;
  return () => {
    const child = fakeChild();
    const willFail = remaining > 0;
    if (willFail) remaining -= 1;
    emitLater(() => {
      if (willFail) {
        child.stderr.emit('data', "fatal: Unable to create '.git/index.lock': File exists.\n");
        child.emit('close', 128, null);
      } else {
        child.emit('close', 0, null);
      }
    });
    return child;
  };
}
