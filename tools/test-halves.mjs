#!/usr/bin/env node
/**
 * A tier 2 label that runs the whole `default` suite, as its two halves side by side.
 *
 *   npm run test:default                          (builds first; `default`)
 *   node tools/test-halves.mjs <label>…           (already built; `default` when none is named)
 *   node tools/test-halves.mjs <label>… --coverage (each half's coverage into `coverage-tier2/<half>`, REQ-TST-003)
 *
 * The labels are `SPLIT_LABELS` (`default`, `insiders`, `minimum`, `sha256Reftable`), each with
 * `<label>1` and `<label>2` in `.vscode-test.mjs`. Several labels named run all their halves at once.
 * No `--grep`: a half it matches nothing in runs no test, and `failZero` fails it. One suite or case is
 * `npx vscode-test --label <label> --grep …`.
 *
 * Each half has its own scratch repository and remote, user-data and extensions directories
 * (`.vscode-test.mjs`) and, on Linux, its own Xvfb display (`tools/offscreen.sh`, whose `xvfb-run -a`
 * takes the next free display and retries when two start at once). The workspaces and each label's
 * VS Code are made here, once, before any half starts: each half building them would wipe the other's
 * scratch repository, and two halves unpacking one VS Code at once collide. Each half has the release's
 * stall guard of its own (`runStep`): a half whose VS Code started and then printed nothing for
 * `STALL_SECONDS` is stopped and counted as failed, whatever the other half prints. Exits 1 when any half
 * fails; the output is the runs' lines, each prefixed with its half, then one line per half and the totals
 * per label.
 *
 * The machine lock is taken by whoever runs this, once for all of them.
 *
 * ponytail: off Linux there is no offscreen.sh, and the halves open their windows on the desktop.
 */
import { Writable } from 'node:stream';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { downloadAndUnzipVSCode } from '@vscode/test-electron';
import { sharedVSCode } from './test-cache.mjs';
import { gitNextEnv, upcomingGit } from './git-next.mjs';
import { createAllWorkspaces, createHalfWorkspaces, halfLabels, SPLIT_VERSIONS } from './test-workspaces.mjs';
import { runStep, STALL_SECONDS } from './release-local.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Mocha's summary counts in one half's output; missing counts are 0. */
export function counts(output) {
  const count = (word) => Number(output.match(new RegExp(`^\\s*(\\d+) ${word}`, 'm'))?.[1] ?? 0);
  return { passing: count('passing'), pending: count('pending'), failing: count('failing') };
}

/** A stream that writes each line to `into` prefixed `[label] `, and keeps the whole text. */
function prefixed(label, into) {
  let rest = '';
  const stream = new Writable({
    write(chunk, _encoding, done) {
      stream.text += chunk;
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) into.write(`[${label}] ${line}\n`);
      done();
    },
    final(done) {
      if (rest) into.write(`[${label}] ${rest}\n`);
      done();
    },
  });
  stream.text = '';
  return stream;
}

/** REQ-TST-003: what makes a tier 2 run collect its coverage, into `coverage-tier2/<label>`. */
export function coverageArgs(label) {
  return ['--coverage', '--coverage-output', join('coverage-tier2', label)];
}

async function run(label, coverage) {
  const offscreen = process.platform === 'linux' ? [join(ROOT, 'tools', 'offscreen.sh')] : [];
  const [command, ...args] = [...offscreen, 'npx', 'vscode-test', '--label', label, ...(coverage ? coverageArgs(label) : [])];
  const out = prefixed(label, process.stdout);
  const err = prefixed(label, process.stderr);
  const started = Date.now();
  const { status, timedOut, stalled } = await runStep(command, args, { minutes: 40, stall: STALL_SECONDS, out, err });
  out.end();
  err.end();
  return { label, code: status, stopped: stalled ? 'stalled' : timedOut ? 'timed out' : null,
    seconds: Math.round((Date.now() - started) / 1000), ...counts(out.text) };
}

/** The halves of `labels`, their workspaces and VS Codes made first; the result per half. */
export async function runHalves(labels, { coverage = false } = {}) {
  const halves = labels.flatMap(halfLabels);
  createAllWorkspaces();
  // REQ-TST-065: one upcoming git for the repositories and both halves of `insiders`, or for none of them.
  const next = labels.includes('insiders') ? await upcomingGit() : null;
  if (labels.includes('insiders')) process.env.GONGJUBAO_GIT_NEXT = next?.prefix ?? 'system';
  for (const label of labels) createHalfWorkspaces(label, label === 'insiders' ? gitNextEnv(next) : undefined);
  // REQ-TST-063: into the shared cache the halves run from; into this checkout only with the cache off.
  for (const version of new Set(labels.map((label) => SPLIT_VERSIONS[label]))) {
    if (!(await sharedVSCode(version))) await downloadAndUnzipVSCode(version);
  }
  // The halves' own `.vscode-test.mjs` must not build the workspaces again.
  process.env.GONGJUBAO_WORKSPACES_BUILT = '1';
  // Chromium prints every frame's console, webviews included, to stderr, so a gate log shows what a
  // page said (IT-CNF-044's page never speaking was a script cut at 256 KiB, seen only this way).
  process.env.ELECTRON_ENABLE_LOGGING = '1';
  return Promise.all(halves.map((half) => run(half, coverage)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const given = process.argv.slice(2).filter((arg) => arg !== '--coverage');
  const labels = given.length ? given : ['default'];
  const results = await runHalves(labels, { coverage: process.argv.includes('--coverage') });
  for (const { label, code, stopped, seconds, passing, pending, failing } of results) {
    console.log(`${label}: exit ${code}${stopped ? ` (${stopped})` : ''} after ${seconds} s, ${passing} passing, ${pending} pending, ${failing} failing`);
  }
  for (const label of labels) {
    const own = results.filter((result) => halfLabels(label).includes(result.label));
    const total = (key) => own.reduce((sum, result) => sum + result[key], 0);
    console.log(`${label} (both halves): ${total('passing')} passing, ${total('pending')} pending, ${total('failing')} failing`);
  }
  process.exitCode = results.every(({ code }) => code === 0) ? 0 : 1;
}
