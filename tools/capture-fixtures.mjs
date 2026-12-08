#!/usr/bin/env node
/**
 * Capture parser fixtures from real `git` (REQ-TST-010).
 *
 * The requirement is that parsers are tested against output captured from real
 * invocations, "not hand-written approximations". Hand-written fixtures encode what the
 * author believed git emits, so a parser tested only against them is tested against that
 * belief — which is exactly how the collapsed-untracked-directory and porcelain-rename
 * defects reached the tree in earlier packages.
 *
 * Run: node tools/capture-fixtures.mjs
 * Fixtures land in tests/fixtures/ and are committed. Re-run after a git upgrade and
 * commit whatever changes; a diff there is a real change in git's output.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { refuseUnknown } from './cli-args.mjs';

// UT-TST-061c: it rewrites tests/fixtures/, so an argument it does not know (it takes none) is refused first.
if (refuseUnknown('capture-fixtures', process.argv.slice(2), [], 'node tools/capture-fixtures.mjs (no arguments)')) process.exit(2);

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'tests', 'fixtures');

const run = (cwd, ...args) =>
  execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' },
  });

const runRaw = (cwd, ...args) =>
  execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'buffer',
    env: { ...process.env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0' },
  });

function makeRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'gongjubao-fixture-'));
  run(dir, 'init', '-q');
  run(dir, 'config', 'user.email', 'fixture@example.com');
  run(dir, 'config', 'user.name', 'Fixture Author');
  run(dir, 'config', 'commit.gpgsign', 'false');
  return dir;
}

const cases = {};

/** Every awkward path shape REQ-TST-010 names, in one status. */
function awkwardPaths(repo) {
  writeFileSync(join(repo, 'plain.txt'), 'plain\n');
  writeFileSync(join(repo, 'with space.txt'), 'space\n');
  writeFileSync(join(repo, 'with"quote.txt'), 'quote\n');
  writeFileSync(join(repo, "with'apostrophe.txt"), 'apostrophe\n');
  writeFileSync(join(repo, 'with\nnewline.txt'), 'newline\n');
  mkdirSync(join(repo, 'ü'), { recursive: true });
  writeFileSync(join(repo, 'ü', 'ä-ö-å.txt'), 'non-ascii\n');
  writeFileSync(join(repo, '日本語.txt'), 'cjk\n');
  writeFileSync(join(repo, 'emoji-🌱.txt'), 'emoji\n');
  return run(repo, 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all');
}

function renames(repo) {
  writeFileSync(join(repo, 'original.txt'), 'a\n'.repeat(50));
  writeFileSync(join(repo, 'to-copy.txt'), 'b\n'.repeat(50));
  run(repo, 'add', '-A');
  run(repo, 'commit', '-qm', 'base for renames');

  run(repo, 'mv', 'original.txt', 'renamed-identical.txt');
  writeFileSync(join(repo, 'partly-renamed.txt'), 'b\n'.repeat(45) + 'changed\n'.repeat(5));
  run(repo, 'rm', '-q', '--cached', 'to-copy.txt');
  rmSync(join(repo, 'to-copy.txt'));
  run(repo, 'add', '-A');
  return run(repo, 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--find-renames=40%');
}

function binaryAndCrlf(repo) {
  writeFileSync(join(repo, 'binary.bin'), Buffer.from([0, 1, 2, 3, 255, 254, 0, 10, 13]));
  writeFileSync(join(repo, 'crlf.txt'), 'line one\r\nline two\r\n');
  run(repo, 'add', '-A');
  run(repo, 'commit', '-qm', 'binary and crlf');
  writeFileSync(join(repo, 'binary.bin'), Buffer.from([9, 9, 9, 9, 0, 1]));
  writeFileSync(join(repo, 'crlf.txt'), 'line one\r\nline two changed\r\n');
  return {
    status: run(repo, 'status', '--porcelain=v2', '-z', '--untracked-files=all'),
    diff: run(repo, 'diff', '--', 'crlf.txt'),
    binaryDiff: runRaw(repo, 'diff', '--', 'binary.bin').toString('utf8'),
    numstat: run(repo, 'diff', '--numstat', '-z'),
  };
}

function submodule(repo) {
  const inner = makeRepo();
  writeFileSync(join(inner, 'lib.txt'), 'lib\n');
  run(inner, 'add', '-A');
  run(inner, 'commit', '-qm', 'inner');
  run(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', inner, 'vendor/lib');
  run(repo, 'commit', '-qm', 'add submodule');
  writeFileSync(join(inner, 'lib.txt'), 'lib changed\n');
  run(inner, 'commit', '-qam', 'inner change');
  run(repo, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--remote');
  const out = {
    status: run(repo, 'status', '--porcelain=v2', '-z', '--untracked-files=all'),
    lsFiles: run(repo, 'ls-files', '-s', '-z'),
  };
  rmSync(inner, { recursive: true, force: true });
  return out;
}

function mergeCommit(repo) {
  run(repo, 'checkout', '-q', '-b', 'topic');
  writeFileSync(join(repo, 'topic.txt'), 'topic\n');
  run(repo, 'add', '-A');
  run(repo, 'commit', '-qm', 'topic work');
  run(repo, 'checkout', '-q', '-');
  writeFileSync(join(repo, 'main-side.txt'), 'main\n');
  run(repo, 'add', '-A');
  run(repo, 'commit', '-qm', 'main work');
  run(repo, 'merge', '-q', '--no-ff', '-m', 'Merge branch topic', 'topic');
  return {
    log: run(repo, 'log', '--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%s%x00%b%x1e', '-5'),
    showMerge: run(repo, 'show', '--format=%H %P', '--name-status', '-z', 'HEAD'),
  };
}

function emptyDiff(repo) {
  return {
    diff: run(repo, 'diff'),
    status: run(repo, 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'),
    logEmptyRange: run(repo, 'log', '--format=%H', 'HEAD..HEAD'),
  };
}

// ---------------------------------------------------------------------------------

const version = run(process.cwd(), '--version').trim();

let repo = makeRepo();
cases['status-awkward-paths'] = awkwardPaths(repo);
rmSync(repo, { recursive: true, force: true });

repo = makeRepo();
cases['status-renames'] = renames(repo);
rmSync(repo, { recursive: true, force: true });

repo = makeRepo();
const bc = binaryAndCrlf(repo);
cases['status-binary-crlf'] = bc.status;
cases['diff-crlf'] = bc.diff;
cases['diff-binary'] = bc.binaryDiff;
cases['diff-numstat'] = bc.numstat;
rmSync(repo, { recursive: true, force: true });

repo = makeRepo();
writeFileSync(join(repo, 'seed.txt'), 'seed\n');
run(repo, 'add', '-A');
run(repo, 'commit', '-qm', 'seed');
const sub = submodule(repo);
cases['status-submodule'] = sub.status;
cases['ls-files-submodule'] = sub.lsFiles;
const merge = mergeCommit(repo);
cases['log-merge'] = merge.log;
cases['show-merge'] = merge.showMerge;
rmSync(repo, { recursive: true, force: true });

repo = makeRepo();
writeFileSync(join(repo, 'only.txt'), 'only\n');
run(repo, 'add', '-A');
run(repo, 'commit', '-qm', 'only');
const empty = emptyDiff(repo);
cases['diff-empty'] = empty.diff;
cases['status-clean'] = empty.status;
cases['log-empty-range'] = empty.logEmptyRange;
rmSync(repo, { recursive: true, force: true });

mkdirSync(OUT, { recursive: true });
for (const [name, content] of Object.entries(cases)) {
  writeFileSync(join(OUT, `${name}.txt`), content);
}
writeFileSync(
  join(OUT, 'CAPTURED-BY.txt'),
  `Captured from real git by tools/capture-fixtures.mjs\n${version}\n` +
    `Do not hand-edit: re-run the script instead (REQ-TST-010).\n`,
);

console.log(`captured ${Object.keys(cases).length} fixtures from ${version} into tests/fixtures/`);
for (const name of readdirSync(OUT).sort()) console.log(`  ${name}`);
