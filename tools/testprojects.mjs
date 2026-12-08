#!/usr/bin/env node
/**
 * Build the manual test projects (REQ-TST-053).
 *
 *   node tools/testprojects.mjs            # braided + swarm + enclosed
 *   node tools/testprojects.mjs braided    # one of them
 *   node tools/testprojects.mjs upstream   # clones torvalds/linux, 8.5 GB
 *   node tools/testprojects.mjs conflicts  # a repository stopped mid-merge, every conflict type
 *
 * Outside the repository, in `~/Projects/testprojects/`, and regenerable: each target is
 * removed and rebuilt rather than updated, so a workspace that has been experimented on is
 * discarded instead of repaired.
 *
 * `upstream` is not in the default set. It is a network clone of a 1.3M-commit repository and
 * has no business running because somebody typed the command without an argument.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Fixture, pinLocalConfig } from './fixtures/builder.mjs';
import {
  PROJECTS, braidedStream, swarmStream, enclosedStream, enclosedPlacements,
} from './fixtures/testprojects.mjs';

const ROOT = join(homedir(), 'Projects', 'testprojects');

/** A repository at `path`, built from one fast-import stream. */
function build(path, stream) {
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path, { recursive: true });
  const fixture = new Fixture(path);
  fixture.git('init', '-q');
  // The same pinning the test fixtures get: these are driven by hand, and a repository whose
  // line endings depend on the machine is a different repository on Windows.
  pinLocalConfig((...args) => fixture.git(...args));
  fixture.git('config', 'user.name', 'GongJuBao Tests');
  fixture.git('config', 'user.email', 'tests@gongjubao.invalid');
  fixture.fastImport(stream);
  return fixture;
}

function braided() {
  const path = join(ROOT, PROJECTS.braided.directory);
  const started = Date.now();
  build(path, braidedStream(PROJECTS.braided));
  report('braided', path, started);
}

/**
 * 300 repositories under one root, 3 under a second, and a `.code-workspace` naming both.
 *
 * Nested rather than flat — `a/b/repo` — because REQ-GIT-001's discovery walks a tree and a
 * flat list of 300 siblings would never exercise the depth limit or the innermost-wins rule.
 */
function swarm() {
  const started = Date.now();
  const base = join(ROOT, PROJECTS.swarm.directory);
  rmSync(base, { recursive: true, force: true });

  const stream = swarmStream(PROJECTS.swarm);
  const make = (root, count, label) => {
    for (let index = 0; index < count; index += 1) {
      const path = join(root, `group-${Math.floor(index / 20)}`, `team-${Math.floor(index / 5) % 4}`, `repo-${index}`);
      build(path, stream);
      if ((index + 1) % 25 === 0 || index + 1 === count) {
        process.stdout.write(`  ${label}: ${index + 1}/${count} repositories\n`);
      }
    }
  };

  make(join(base, 'primary'), PROJECTS.swarm.repositories, 'primary');
  make(join(base, 'secondary'), PROJECTS.swarm.secondRootRepositories, 'secondary');

  // Two workspace roots, which is the shape REQ-GIT-030's path space is defined over and the
  // one a single-folder fixture cannot produce.
  writeFileSync(join(base, 'swarm.code-workspace'), `${JSON.stringify({
    folders: [{ path: 'primary' }, { path: 'secondary' }],
  }, null, 2)}\n`);
  report('swarm', base, started);
}

/**
 * An outer repository whose working tree contains 60 more (REQ-TST-053).
 *
 * **The shape `swarm` does not have.** Its 300 repositories are nested in *directories*; here
 * the common parent is itself a repository, which is REQ-GIT-006's case and what GitHub issue
 * #16 reports — a file in an inner repository read as a change against the outer one.
 *
 * Built outer-first and inner-second, which is the order that matters: the inner repositories
 * then exist as untracked content of a host that has already committed its own tree, exactly
 * as a real one does. They are deliberately *not* submodules — no `.gitmodules`, nothing in
 * the host's index — because REQ-GIT-006 says nesting is ordinary and must not require either.
 */
function enclosed() {
  const started = Date.now();
  const base = join(ROOT, PROJECTS.enclosed.directory);
  build(base, enclosedStream(PROJECTS.enclosed));

  const inner = braidedStream({
    branches: PROJECTS.enclosed.innerBranches,
    commits: PROJECTS.enclosed.innerCommits,
  });
  const placements = enclosedPlacements(PROJECTS.enclosed);
  placements.forEach((relative, index) => {
    build(join(base, relative), inner);
    if ((index + 1) % 20 === 0 || index + 1 === placements.length) {
      process.stdout.write(`  enclosed: ${index + 1}/${placements.length} inner repositories\n`);
    }
  });

  report('enclosed', base, started);
}

/**
 * A repository stopped in the middle of a merge, with one of each conflict the extension
 * handles, for driving the conflicts list and the merge view by hand.
 *
 * Rebuilt from nothing on every run, like the others: resolve, abort or commit as much as you
 * like, and the next run puts it back. `main` merges `incoming`:
 *
 *   app.ts         two conflicting hunks, and a change on each side that merges cleanly
 *   config.json    one conflicting line
 *   added.txt      added on both sides, differently (add/add — no base version)
 *   remove-me.txt  changed on main, deleted on incoming (deleted by them)
 *   keep-me.txt    deleted on main, changed on incoming (deleted by us)
 *   clean.txt      changed on incoming only — merged, staged, no conflict (the control)
 *   versions.ts    no conflict: a staged change and a further unstaged one, so HEAD, Staged
 *                  and Local all differ — for Compare HEAD, Staged and Local Version
 *
 * `merge.conflictStyle` is `diff3`, so the markers carry the common ancestor (`|||||||`) as
 * well as both sides — the old state beside the two new ones. The merge view reads the three
 * from git's index whatever the style; the file on disk shows them too this way.
 */
function conflicts() {
  const started = Date.now();
  const path = join(ROOT, PROJECTS.conflicts.directory);
  rmSync(path, { recursive: true, force: true });
  mkdirSync(path, { recursive: true });
  const fixture = new Fixture(path);
  fixture.git('init', '-q', '-b', 'main');
  pinLocalConfig((...args) => fixture.git(...args));
  fixture.git('config', 'user.name', 'GongJuBao Tests');
  fixture.git('config', 'user.email', 'tests@gongjubao.invalid');
  fixture.git('config', 'merge.conflictStyle', 'diff3');

  const app = (greeting, limit, retries, footer) => [
    'export function greet(name: string): string {',
    `  return \`${greeting}, \${name}!\`;`,
    '}',
    '',
    'export function clamp(value: number): number {',
    '  const low = 0;',
    `  const high = ${limit};`,
    '  return Math.min(Math.max(value, low), high);',
    '}',
    '',
    'export function fetchWithRetry(url: string): Promise<Response> {',
    `  const attempts = ${retries};`,
    '  return fetch(url).catch((error) => {',
    '    if (attempts > 0) return fetch(url);',
    '    throw error;',
    '  });',
    '}',
    '',
    `// ${footer}`,
    '',
  ].join('\n');

  fixture.write('app.ts', app('Hello', 100, 3, 'end of file'));
  fixture.write('config.json', '{\n  "name": "conflicts",\n  "port": 8080,\n  "debug": false\n}\n');
  fixture.write('remove-me.txt', 'This file is changed on main and deleted on incoming.\n');
  fixture.write('keep-me.txt', 'This file is deleted on main and changed on incoming.\n');
  fixture.write('clean.txt', 'Only incoming changes this file.\n');
  const versions = (limit, label) => `export const LIMIT = ${limit};\nexport const LABEL = '${label}';\n`;
  fixture.write('versions.ts', versions(10, 'committed'));
  fixture.commit('Base: the common ancestor');

  fixture.git('checkout', '-q', '-b', 'incoming');
  fixture.write('app.ts', app('Good morning', 250, 3, 'end of file (incoming)'));
  fixture.write('config.json', '{\n  "name": "conflicts",\n  "port": 9090,\n  "debug": false\n}\n');
  fixture.write('added.txt', 'Added on incoming.\nSecond line from incoming.\n');
  rmSync(join(path, 'remove-me.txt'));
  fixture.write('keep-me.txt', 'This file is deleted on main and changed on incoming.\nIncoming added this line.\n');
  fixture.write('clean.txt', 'Only incoming changes this file.\nAnd it merges without a conflict.\n');
  fixture.commit('Incoming: greeting, limit, port, files added and removed');

  fixture.git('checkout', '-q', 'main');
  fixture.write('app.ts', app('Hi', 500, 5, 'end of file'));
  fixture.write('config.json', '{\n  "name": "conflicts",\n  "port": 3000,\n  "debug": false\n}\n');
  fixture.write('added.txt', 'Added on main.\n');
  fixture.write('remove-me.txt', 'This file is changed on main and deleted on incoming.\nMain added this line.\n');
  rmSync(join(path, 'keep-me.txt'));
  fixture.commit('Main: greeting, limit, retries, port, files added and removed');

  // The merge is expected to stop: git exits 1 with the conflicts in the index.
  try {
    fixture.git('merge', '--no-edit', 'incoming');
  } catch {
    // Stopped on the conflicts, which is the point.
  }
  // HEAD, Staged and Local of one file, all different (a non-conflicted path may be staged
  // during a merge).
  fixture.write('versions.ts', versions(20, 'staged'));
  fixture.git('add', '--', 'versions.ts');
  fixture.write('versions.ts', versions(30, 'local'));

  const unmerged = fixture.git('diff', '--name-only', '--diff-filter=U').trim().split('\n').filter(Boolean);
  if (unmerged.length !== 5) throw new Error(`expected 5 conflicted files, git reports ${unmerged.length}: ${unmerged.join(', ')}`);
  report('conflicts', path, started);
  console.log(`  mid-merge of incoming into main; conflicted: ${unmerged.join(', ')}`);
  console.log(`  open it with: code ${path}`);
}

function upstream() {
  const path = join(ROOT, PROJECTS.upstream.directory);
  if (existsSync(join(path, '.git'))) {
    console.log(`upstream: already cloned at ${path}; delete it to re-clone.`);
    return;
  }
  const started = Date.now();
  mkdirSync(ROOT, { recursive: true });
  console.log(`upstream: cloning ${PROJECTS.upstream.clone} — about 8.5 GB, this takes a while.`);
  execFileSync('git', ['clone', PROJECTS.upstream.clone, path], { stdio: 'inherit' });
  report('upstream', path, started);
}

/** What was built, measured rather than claimed. */
function report(name, path, started) {
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const megabytes = execFileSync('du', ['-sm', path], { encoding: 'utf8' }).split('\t')[0];
  console.log(`${name}: ${seconds}s, ${megabytes} MB — ${path}`);
}

const TARGETS = { braided, swarm, enclosed, conflicts, upstream };
const asked = process.argv.slice(2);
const chosen = asked.length > 0 ? asked : ['braided', 'swarm', 'enclosed'];
for (const name of chosen) {
  const target = TARGETS[name];
  if (!target) {
    console.error(`unknown project "${name}" — one of ${Object.keys(TARGETS).join(', ')}`);
    process.exit(2);
  }
  target();
}
