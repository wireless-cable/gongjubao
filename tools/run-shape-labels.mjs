#!/usr/bin/env node
/**
 * Every tier-2 workspace shape, in one command (REQ-TST-020).
 *
 * **A label that only CI runs rots.** `IT-TW-016` pins the repository row's menu as an exact
 * set; a legitimate new row turns it red, and nothing local catches that: `npm run check` runs
 * tier 1 and the gates, `npm run test:integration` runs `--label default`, and the other labels
 * run only in CI. A gate nobody runs is not a gate.
 *
 * The heavy labels are deliberately absent. `perf`, `stress` and `large` build reference
 * repositories measured in hundreds of megabytes and have their own scripts; `insiders` and
 * `minimum` need a different VS Code download. What is here is the set that differs only by
 * the *shape of the workspace*, which is what REQ-TST-020 is about and what a change to
 * repository resolution breaks.
 */

/*
 * **Do not interrupt a run of this, and if you do, kill the editors.** VS Code refuses a
 * second test host — *"Running extension tests from the command line is currently only
 * supported if no other instance of Code is running"* — so an editor orphaned by an
 * interrupted run silently blocks the next one, which sits at "Validated version" for ever
 * rather than failing. WP-5.46 recorded that trap for a single label; six labels in a loop
 * is the shape that finds it. `pgrep -f vscode-linux-x64` says whether one is left.
 */

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ensureOffscreen } from './offscreen.mjs';

// Every label's window on a private display, never the desktop.
ensureOffscreen();

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const LABELS = ['default', 'multiRoot', 'nestedRepos', 'parentFolder', 'containing', 'browsedRevision', 'untrusted'];

const failed = [];
for (const label of LABELS) {
  console.log(`\n=== ${label} ===`);
  try {
    execFileSync('npx', ['vscode-test', '--label', label], { cwd: ROOT, stdio: 'inherit' });
  } catch {
    // Collected rather than thrown: one red label must not hide the state of the four after
    // it, which is how the count above got to 42 in the first place.
    //
    // The cost of that choice, stated because it cost an hour: if a run is killed part-way,
    // this keeps going and starts the next label against the editor the kill orphaned — so
    // one interruption reads back as several failures that are really one. A failed label is
    // worth re-running alone before it is believed.
    failed.push(label);
  }
}

if (failed.length > 0) {
  console.error(`\nFAILURES: ${failed.join(', ')}`);
  process.exit(1);
}
console.log(`\nall ${LABELS.length} workspace shapes passed`);
