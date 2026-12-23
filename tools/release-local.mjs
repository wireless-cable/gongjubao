#!/usr/bin/env node
/**
 * The local CI, and the release it gates (REQ-CI-004, REQ-CI-005).
 *
 * GitHub Actions runs only when asked. A release is verified here instead: every gate of
 * `npm run check`, each integration label the CI matrix runs, and
 * tier 3, then one `.vsix` built, validated from the inside and installed into a real VS Code.
 * Any step failing stops the run; nothing is tagged or published by a run that did not pass.
 *
 *   node tools/release-local.mjs              local CI and the packages — publishes nothing
 *
 * `--publish` refuses (`PUBLISH_REFUSED`): `.github/workflows/release.yml` makes the GitHub release when the tag
 * v<version> is pushed to the public repository.
 *
 * Every run also writes the test report (REQ-TST-062, `tools/test-report.mjs`) to `dist/`: a release
 * attaches the page and puts its Markdown summary under the notes. Nothing generated is committed.
 *
 * The version is package.json's, and its channel is `check-channel.mjs`'s (an odd minor is a
 * pre-release, REQ-PKG-025). The release notes are that version's CHANGELOG section.
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ensureOffscreen } from './offscreen.mjs';
import { SPLIT_LABELS } from './test-workspaces.mjs';
import { resultsDir } from './test-report.mjs';
import { coverageArgs } from './test-halves.mjs';
import { previousRelease } from './previous-release.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The integration labels `.github/workflows/ci.yml` runs; perf, large and stress are not CI. */
export const CI_LABELS = ['default', 'insiders', 'minimum', 'untrusted', 'parentFolder', 'containing', 'multiRoot', 'nestedRepos', 'companion', 'sha256Reftable'];

/**
 * What a run must have done to each `.vsix` before it records a green run: every GitHub
 * release carries GongJuBao and the companion, always together.
 */
export const RELEASE_STAGES = ['gongjubao built', 'gongjubao validated', 'companion built', 'companion validated', 'both installed'];

/**
 * The two files to attach, or a refusal naming what this run did not do. `done` is the stages
 * this run completed; a file from an earlier run is not evidence.
 */
export function releaseAssets(done, vsix, companionVsix) {
  const missing = RELEASE_STAGES.filter((stage) => !done.has(stage));
  if (missing.length || !vsix || !companionVsix) {
    return { refused: `a release carries GongJuBao and the companion together; this run did not: ${missing.join(', ') || 'name both files'}.` };
  }
  return { assets: [vsix, companionVsix] };
}

/**
 * What a green run verified (`dist/release-<head>.json`), or null when the
 * run did not build, validate and install both files. `hashes` is each file's sha256.
 */
export function releaseRecord({ head, version, done, vsix, companionVsix, hashes, warnings, steps }) {
  if (releaseAssets(done, vsix, companionVsix).refused) return null;
  if (steps.some((each) => each.status === 'failed' || each.status === 'skipped')) return null;
  return { head, version, clean: true, vsix, companionVsix, sha256: { [vsix]: hashes[vsix], [companionVsix]: hashes[companionVsix] }, warnings, steps };
}

const TEST_ID = /\b((?:UT|IT|E2E|CI)-[A-Z0-9]+-\d{3}[a-z]?)\b/;

/**
 * The test IDs a step's output names as failing. Mocha's `N) <title>` in the block after `N failing`, each
 * half's lines (prefixed `[label] `) read on their own: the first ID in the failure's title, which for a nested case is on the lines after the numbered
 * one (`1) <outer describe>` then `<ID> — …`, the 0.11.6 release's tier 3), the title ending at the line that
 * ends with `:`, a blank line or the next failure. Vitest's `FAIL … > <ID>`.
 */
export function failingTests(text) {
  // Each half's lines on their own (the halves interleave), and only after its `N failing`: before it, mocha's
  // progress line `N) <case>` of a failing case has no ID, and the next describe's ID was taken for it (rel-pub6).
  const streams = new Map();
  for (const raw of text.split('\n')) {
    const label = raw.match(/^\[(\S+)\] /)?.[1] ?? '';
    if (!streams.has(label)) streams.set(label, []);
    streams.get(label).push(raw.replace(/^\[\S+\] /, ''));
  }
  const numbered = /^\s*\d+\) /;
  const ids = [];
  for (const lines of streams.values()) {
    let block = false;
    lines.forEach((line, index) => {
      if (/^\s*\d+ failing\b/.test(line)) block = true;
      if (!block || !numbered.test(line)) return;
      for (let at = index; at < lines.length && at < index + 6; at++) {
        const title = lines[at];
        if (at > index && (title.trim() === '' || numbered.test(title))) break;
        const id = title.match(TEST_ID)?.[1];
        if (id) { ids.push(id); break; }
        if (title.trimEnd().endsWith(':')) break;
      }
    });
  }
  for (const match of text.matchAll(/FAIL .*? > ((?:UT|IT|E2E|CI)-[A-Z0-9]+-\d{3}[a-z]?)\b/g)) ids.push(match[1]);
  return [...new Set(ids)];
}

/** Every step that did not pass, gating failures first, and whether any gate failed. */
export function releaseSummary(steps) {
  const tests = (each) => (each.failing.length ? each.failing.join(', ') : 'no test ID in its output');
  const lines = [
    ...steps.filter((each) => each.status === 'failed').map((each) => `✗ ${each.name} (${each.seconds}s): ${tests(each)}`),
    ...steps.filter((each) => each.status === 'warned').map((each) => `⚠ ${each.name} (${each.seconds}s, not a gate): ${tests(each)}`),
    ...steps.filter((each) => each.status === 'skipped').map((each) => `– ${each.name}: not run (--only / --from)`),
  ];
  return { lines, gateFailed: steps.some((each) => each.status === 'failed') };
}

/**
 * Which steps run. `--only <part>` runs the steps whose name holds it, `--from <part>` the first that
 * does and every step after it; neither, all. Called once per step, in order. A run that left a step out
 * writes no record and publishes nothing.
 */
export function stepFilter(argv) {
  const value = (flag) => {
    const at = argv.indexOf(flag);
    if (at === -1) return undefined;
    if (!argv[at + 1] || argv[at + 1].startsWith('--')) throw new Error(`${flag} needs part of a step's name`);
    return argv[at + 1];
  };
  const only = value('--only');
  const from = value('--from');
  let reached = false;
  return (name) => {
    if (only !== undefined) return name.includes(only);
    if (from !== undefined) return (reached ||= name.includes(from));
    return true;
  };
}

/**
 * Run, reported, and not a gate — `experimental: true` in the CI matrix for the same reason.
 * Insiders is tomorrow's VS Code: its clipboard has returned "" here for every test that copies,
 * while stable passed all of them.
 */
export const EXPERIMENTAL_LABELS = ['insiders'];

/**
 * The tier 2 steps of a release, in order: one per label, and a label that runs the whole `default` suite
 * (`SPLIT_LABELS`) as its two halves side by side through `tools/test-halves.mjs` (insiders,
 * minimum and sha256Reftable took about 15 minutes each one after another). Each step
 * keeps its label's gate: an experimental label never shares a step with a gating one. Each collects its coverage
 * (REQ-TST-003), which `tools/coverage-merge.mjs` adds to tier 1's for the report.
 */
export function tierTwoSteps(labels) {
  return labels.map((label) => {
    const gate = !EXPERIMENTAL_LABELS.includes(label);
    return SPLIT_LABELS.includes(label)
      ? { name: `tier 2: ${label} (two halves)`, labels: [label], command: 'node', args: ['tools/test-halves.mjs', label, '--coverage'], gate }
      : { name: `tier 2: ${label}`, labels: [label], command: 'npx', args: ['vscode-test', '--label', label, ...coverageArgs(label)], gate };
  });
}

/**
 * E2E-TW-031's update case: a window on the previous release (`previous`, from
 * `tools/previous-release.mjs`), this run's package (`vsix`) installed over it as `E2E_UPDATE_VSIX`. Its results
 * are tier 3's part `update`, beside the main window's.
 */
export function updateStep(previous, vsix) {
  return { name: `tier 3: update from ${previous.tag} (E2E-TW-031)`, command: 'npm',
    args: ['run', 'test:ui', '--', '--suite', 'tests/ui/worktrees-update.test.js', '--vsix', previous.file, '--part', 'update'],
    env: { E2E_UPDATE_VSIX: join(ROOT, vsix) } };
}

/** The CHANGELOG section for one version, without its heading. */
export function changelogSection(changelog, version) {
  const start = changelog.search(new RegExp(`^## \\[${version.replace(/\./g, '\\.')}\\]`, 'm'));
  if (start < 0) return null;
  const body = changelog.slice(changelog.indexOf('\n', start) + 1);
  const end = body.search(/^## \[/m);
  return (end < 0 ? body : body.slice(0, end)).trim();
}

const warnings = [];

/**
 * Every process under `pids` now, found through the parent column of `ps`. ChromeDriver starts VS Code in a process
 * group of its own, so a signal to the step's group does not reach it; read before the stop, while the parents live.
 */
export function descendants(...pids) {
  const children = new Map();
  for (const line of spawnSync('ps', ['-eo', 'pid=,ppid='], { encoding: 'utf8' }).stdout.trim().split('\n')) {
    const [each, parent] = line.trim().split(/\s+/).map(Number);
    children.set(parent, [...(children.get(parent) ?? []), each]);
  }
  const found = [];
  for (const queue = [...pids]; queue.length > 0;) for (const each of children.get(queue.shift()) ?? []) found.push(each), queue.push(each);
  return found;
}

/**
 * A process's start time, field 22 of `/proc/<pid>/stat`; null when there is no such process or it has ended: a zombie
 * with no other thread (field 20). While other threads of a zombie are ending, it still holds its files and memory.
 */
export function startTime(pid) {
  try {
    const fields = readFileSync(`/proc/${pid}/stat`, 'utf8').replace(/^.*\) /s, '').split(' ');
    return fields[0] === 'Z' && fields[17] === '1' ? null : fields[19];
  } catch {
    return null;
  }
}

/** `signal` to `pid` only while it is the process that started at `started`, not a new one with its PID. */
export function signalStarted(pid, started, signal) {
  if (started === null || startTime(pid) !== started) return false;
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

/**
 * The stall guard: a VS Code that started and then printed nothing. Runs #6 to #8 hung
 * at VS Code's start on a locked desktop session and waited out their 20 minutes each. Once the
 * runner says it found (or downloaded) VS Code, a step that prints nothing for `stall` seconds is
 * stopped. 180 s: a tier-2 case times out at 60 s, and mocha prints as each one ends.
 */
const STARTED = /Found existing install|Downloaded VS Code|Validated version|tier 3: running/;
export const STALL_SECONDS = 180;

/**
 * Run one command, its output passed through, stopped at `minutes` or, once VS Code has started,
 * after `stall` silent seconds. Resolves `{ status, timedOut, stalled }`; never throws.
 */
export function runStep(command, args, { minutes = 20, stall, cwd = ROOT, env, out = process.stdout, err = process.stderr } = {}) {
  return new Promise((resolve) => {
    // Its own process group, so a stop reaches the VS Code it started and not only `npx`.
    const child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true, env: env && { ...process.env, ...env } });
    let started = false;
    let timedOut = false;
    let stalled = false;
    let quiet;
    // The step's group and every process under it: a VS Code left running keeps its profile, and the next VS Code
    // on that profile hands over to it and exits ("Chrome instance exited"). Each process with its start time, kept
    // over every stop, so a PID that a new process took is left alone.
    const stopped = new Map();
    const take = (pids) => {
      for (const pid of pids) if (!stopped.has(pid)) stopped.set(pid, startTime(pid));
    };
    const living = () => [...stopped].filter(([pid, started]) => started !== null && startTime(pid) === started).map(([pid]) => pid);
    let ending = null;
    const stop = () => {
      take(descendants(child.pid));
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* gone */ }
      for (const [pid, started] of stopped) signalStarted(pid, started, 'SIGTERM');
      // On a timer, not on `close`: a process that ignores SIGTERM and holds the output pipe keeps `close` away.
      // A VS Code that is ending starts its GPU and network processes again: those are stopped too. SIGKILL for
      // what is still there after 10 s.
      ending ??= (async () => {
        for (const end = Date.now() + 10_000; living().length > 0 && Date.now() < end;) {
          const more = descendants(...living()).filter((pid) => !stopped.has(pid));
          take(more);
          for (const pid of more) signalStarted(pid, stopped.get(pid), 'SIGTERM');
          await new Promise((wake) => setTimeout(wake, 100));
        }
        for (const pid of living()) signalStarted(pid, stopped.get(pid), 'SIGKILL');
        // SIGKILL ends a process later, not at once. One in uninterruptible sleep can stay for any time: after 10 s this
        // wait ends and names it. The step then ends too, unless that process holds the output: `close` waits for it.
        // The step has failed already, so nothing is published.
        for (const end = Date.now() + 10_000; living().length > 0 && Date.now() < end;) await new Promise((wake) => setTimeout(wake, 20));
        if (living().length > 0) err.write(`\n✗ still running 10 s after SIGKILL: ${living().join(', ')}\n`);
      })();
    };
    const listen = () => {
      if (!started || stall === undefined) return;
      clearTimeout(quiet);
      quiet = setTimeout(() => { stalled = true; stop(); }, stall * 1000);
    };
    let output = '';
    const pass = (into) => (chunk) => {
      into.write(chunk);
      output += chunk;
      if (!started && STARTED.test(chunk.toString())) started = true;
      listen();
    };
    child.stdout.on('data', pass(out));
    child.stderr.on('data', pass(err));
    const limit = setTimeout(() => { timedOut = true; stop(); }, minutes * 60_000);
    child.on('error', () => resolve({ status: 127, timedOut, stalled, output }));
    child.on('close', async (code, signal) => {
      clearTimeout(limit);
      clearTimeout(quiet);
      // The next step starts only when the stopped processes are gone.
      await ending;
      resolve({ status: code ?? (signal ? 128 : 1), timedOut, stalled, output });
    });
  });
}

/** Every step of this run and how it ended, for the summary and the record. */
const steps = [];
let selected = () => true;

/**
 * One step. A failure does not end the run; every step runs, the summary
 * names them all, and nothing is packaged for a release or published once a gate has failed. `stop`: the
 * release's own steps (tag, push, GitHub release), where a failure must end it.
 */
async function step(name, command, args, { gate = true, minutes = 20, cwd = ROOT, env, stall, stop = false } = {}) {
  if (!selected(name)) {
    steps.push({ name, status: 'skipped', seconds: 0, failing: [] });
    return false;
  }
  const started = Date.now();
  console.log(`\n▶ ${name}: ${[command, ...args].join(' ')}`);
  // A limit on every step: tier 3 once waited an hour on a file VS Code never opened, and a
  // hang is a failure that says nothing until someone looks.
  const result = await runStep(command, args, { minutes, cwd, env, stall });
  if (result.timedOut || result.stalled) {
    result.status = 124;
    console.error(result.stalled
      ? `\n✗ ${name} printed nothing for ${stall} s after VS Code started, and was stopped: a VS Code that hangs at its start (a desktop display it cannot draw on?).`
      : `\n✗ ${name} ran past its ${minutes}-minute limit and was stopped.`);
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(0);
  const failing = result.status === 0 ? [] : failingTests(result.output ?? '');
  if (result.status !== 0 && !gate) {
    warnings.push(`${name} failed (exit ${result.status}) — experimental, not a gate`);
    steps.push({ name, status: 'warned', seconds: Number(seconds), failing });
    console.log(`⚠ ${warnings.at(-1)}`);
    return false;
  }
  if (result.status !== 0) {
    steps.push({ name, status: 'failed', seconds: Number(seconds), failing });
    console.error(`\n✗ ${name} failed (exit ${result.status}) after ${seconds}s${stop ? '' : '; the other steps run on, and nothing will be published'}.`);
    if (stop) process.exit(1);
    return false;
  }
  steps.push({ name, status: 'passed', seconds: Number(seconds), failing: [] });
  console.log(`✓ ${name} (${seconds}s)`);
  return true;
}

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

/** What `--publish` prints before it exits 1. */
export const PUBLISH_REFUSED = '✗ --publish is gone: a release is made by .github/workflows/release.yml when the tag v<version> is pushed '
  + 'to the public repository. Run this script without --publish on the commit first.';

async function main(argv) {
  if (argv.includes('--publish')) {
    console.error(PUBLISH_REFUSED);
    process.exit(1);
  }
  // One private Xvfb display for the whole run, never the desktop.
  ensureOffscreen();
  selected = stepFilter(argv);
  const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const notes = changelogSection(readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'), version);

  // Refusals first, before an hour of tests: what is released is the committed tree.
  if (git('status', '--porcelain', '--untracked-files=no') !== '') {
    console.error('✗ tracked files have uncommitted changes; a release is built from a commit.');
    process.exit(1);
  }
  if (!notes) {
    console.error(`✗ CHANGELOG.md has no section for ${version}.`);
    process.exit(1);
  }
  const prerelease = execFileSync('node', ['tools/check-channel.mjs'], { cwd: ROOT, encoding: 'utf8' }).includes('pre-release');

  const head = git('rev-parse', 'HEAD');
  const recordFile = join(ROOT, 'dist', `release-${head}.json`);
  const sha256Of = (file) => (existsSync(join(ROOT, file)) ? createHash('sha256').update(readFileSync(join(ROOT, file))).digest('hex') : null);
  // REQ-TST-062: the report is this run's, so the results of an earlier one go first.
  rmSync(resultsDir(ROOT), { recursive: true, force: true });
  rmSync(join(ROOT, 'coverage-tier2'), { recursive: true, force: true });
  rmSync(join(ROOT, 'coverage-tier3'), { recursive: true, force: true });
  // Tier 3 and mutation testing are not in the root manifest; this is their install. Before tier 1:
  // UT-TST-027 reads extester's launcher, and v0.11.13's release skipped its three cases for want of it.
  await step('dev environment (tools/dev-env)', 'npm', ['run', 'install:dev'], { minutes: 10 });
  await step('every gate, tier 1 and coverage', 'npm', ['run', 'check']);
  // A split label's halves watch their own stalls (tools/test-halves.mjs); the step's guard is the backstop.
  for (const { name, command, args, gate } of tierTwoSteps(CI_LABELS)) await step(name, command, args, { gate, stall: STALL_SECONDS, minutes: 45 });
  // Tiers 1 and 2's coverage of src/ together, and the floor for the host's code outside
  // src/core/ (lines ≥ 80 %, functions ≥ 55 %; tools/coverage-merge.mjs HOST_FLOOR). Tier 3 measures
  // coverage only when asked (`npm run test:ui -- --coverage`, on an unminified build); the release gates the
  // minified one, and `coverage-tier3/` was emptied above, so a manual run's files do not count here.
  await step('coverage, tiers 1 and 2', 'node', ['tools/coverage-merge.mjs', '--floor'], { minutes: 2 });
  // 60 minutes, a hang guard: the whole of tier 3 took 42 minutes (main window 29, fresh 10, large 2, and the
  // starts). A hang inside it is stopped earlier by the stall guard.
  await step('tier 3', 'npm', ['run', 'test:ui'], { minutes: 60, stall: STALL_SECONDS });

  mkdirSync(join(ROOT, 'dist'), { recursive: true });
  const vsix = join('dist', `gongjubao-${version}.vsix`);
  const done = new Set();
  if (await step('package once', 'npx', ['vsce', 'package', ...(prerelease ? ['--pre-release'] : []), '--out', vsix])) done.add('gongjubao built');
  if (await step('the packaged manifest and file list', 'node', ['tools/check-vsix.mjs', vsix])) done.add('gongjubao validated');
  // The update from the previous release runs in every release, never skipped; no
  // previous .vsix fails the step that fetches it.
  const previous = previousRelease(ROOT);
  if (await step('the previous release\'s .vsix', 'node', ['tools/previous-release.mjs'], { minutes: 5 })) {
    const update = updateStep(previous, vsix);
    await step(update.name, update.command, update.args, { env: update.env, minutes: 15, stall: STALL_SECONDS });
  }
  // REQ-TST-062: written whatever the tiers did; not a gate, a missing report is said in the notes.
  const report = reportFiles(head);
  await step('test report', 'node', ['tools/test-report.mjs', '--html', report.html, '--markdown', report.markdown,
    '--title', `GongJuBao ${version} — tests at ${head.slice(0, 8)}`], { gate: false, minutes: 2 });
  // REQ-ARC-045: the WSL companion, on its own version line, released beside it.
  const companionVersion = JSON.parse(readFileSync(join(ROOT, 'companion', 'package.json'), 'utf8')).version;
  const companionVsix = join('dist', `gongjubao-companion-${companionVersion}.vsix`);
  if (await step('package the companion', 'npx', ['vsce', 'package', '--no-dependencies', '--out', join('..', companionVsix)], { cwd: join(ROOT, 'companion') })) done.add('companion built');
  if (await step('the companion\'s manifest and file list', 'node', ['tools/check-vsix.mjs', companionVsix, '--snapshot', 'tests/companion-vsix-files.snapshot'])) done.add('companion validated');
  if (await step('install both into VS Code, activate, ask the companion', 'node', ['tools/check-install.mjs', vsix, '--companion', companionVsix], { stall: STALL_SECONDS })) done.add('both installed');
  const sha256 = sha256Of(vsix);
  const summary = releaseSummary(steps);
  console.log('\n— summary —');
  for (const each of steps.filter((one) => one.status === 'passed')) console.log(`✓ ${each.name} (${each.seconds}s)`);
  for (const line of summary.lines) console.log(line);
  if (summary.gateFailed) {
    console.error(`\n✗ the local CI failed at ${git('rev-parse', '--short', 'HEAD')}: nothing was recorded, tagged or published.`);
    process.exit(1);
  }
  const left = steps.filter((each) => each.status === 'skipped').length;
  if (left > 0) {
    console.log(`\nthe steps run passed at ${git('rev-parse', '--short', 'HEAD')}; ${left} left out (--only / --from): no record, nothing published.`);
    return;
  }
  console.log(`\nlocal CI passed at ${git('rev-parse', '--short', 'HEAD')} — ${vsix} (${prerelease ? 'pre-release' : 'stable'}), sha256 ${sha256}`);
  const record = releaseRecord({ head, version, done, vsix, companionVsix, hashes: { [vsix]: sha256, [companionVsix]: sha256Of(companionVsix) }, warnings, steps });
  if (record) writeFileSync(recordFile, `${JSON.stringify(record, null, 2)}\n`);

  const release = releaseAssets(done, vsix, companionVsix);
  if (release.refused) console.error(`✗ ${release.refused}`);
  console.log(`install it with: code --install-extension ${join(ROOT, vsix)}`);
  console.log(`nothing published; push the tag v${version} to the public repository to release (${relativeName(recordFile)} records this run).`);
}

const relativeName = (file) => file.slice(ROOT.length + 1);

/**
 * The release notes: the CHANGELOG section, what verified it, and the test report's Markdown summary when the
 * run wrote one (REQ-TST-062; GitHub draws its tables and mermaid charts).
 */
export function releaseNotesText({ notes, head, warnings = [], sha256, report = null }) {
  const caveats = warnings.length ? `\n\nNot gating: ${warnings.join('; ')}.` : '';
  const summary = report ? `\n\n${report.trim()}\n\nThe whole report is attached to this release as an HTML page.\n` : '';
  return `${notes}\n\nVerified by the local CI at ${head}.${caveats}\nsha256 \`${sha256}\`\n${summary}`;
}

/** REQ-TST-062: the report files a run writes, by commit. */
export const reportFiles = (head) => ({ html: join('dist', `test-report-${head.slice(0, 12)}.html`), markdown: join('dist', `test-report-${head.slice(0, 12)}.md`) });

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
