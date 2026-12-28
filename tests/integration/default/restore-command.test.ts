import * as assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { restoreCommand, restorePatchName } from '../../../src/core/conflicts/framing';
import { skipBecause } from '../support/harness';

/**
 * IT-CNF-055 — the lines of Copy Restore Command, pasted into `sh`.
 *
 * @covers REQ-CNF-050
 *
 * Windows PowerShell 5.1 has no `&&`, so the second line runs also when the first one failed. It must then apply nothing.
 */
describe('IT-CNF-055 — the copied restore brings each byte back, and a failed first line applies nothing', function () {
  this.timeout(60_000);

  const MISSING = '0123456789abcdef0123456789abcdef01234567';
  const FILES: Record<string, readonly [Buffer, Buffer]> = {
    'lf.txt': [Buffer.from('1\n2\n3\n'), Buffer.from('1\n2\né 中\n')],
    'crlf.txt': [Buffer.from('1\r\n2\r\n3\r\n'), Buffer.from('1\r\n2\r\né 中\r\n')],
    'latin1.txt': [Buffer.from([0x61, 10]), Buffer.from([0xe9, 10])],
    'b.bin': [Buffer.from([0, 1, 2]), Buffer.from([0, 255, 13, 10])],
  };
  const env = {
    ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
  };
  let top = '';
  let root = '';
  let gitDir = '';
  const git = (...args: string[]): string => execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const write = (at: 0 | 1): void => { for (const [name, texts] of Object.entries(FILES)) writeFileSync(join(root, name), texts[at]); };
  const holds = (at: 0 | 1, why: string): void => {
    for (const [name, texts] of Object.entries(FILES)) assert.deepEqual(readFileSync(join(root, name)), texts[at], `${why}: ${name}`);
  };
  /** Both lines one after the other, from a folder below the root; whether each one succeeded. */
  const paste = (entry: string): boolean[] => restoreCommand(entry, root, gitDir).map((each) => {
    assert.ok('line' in each);
    return spawnSync('sh', ['-c', each.line], { cwd: join(root, 'sub'), env }).status === 0;
  });
  /** A commit of the form of a stash entry: its tree is the working tree, its second parent the index. */
  const entryOf = (): string => {
    const index = git('commit-tree', '-p', 'HEAD', '-m', 'index', git('write-tree'));
    git('add', '-u');
    const made = git('commit-tree', '-p', 'HEAD', '-p', index, '-m', 'entry', git('write-tree'));
    git('reset', '-q', '--hard');
    return made;
  };

  beforeEach(function () {
    if (process.platform === 'win32') skipBecause(this, 'the lines are pasted into sh');
    top = mkdtempSync(join(tmpdir(), 'restore-'));
    root = join(top, "main $(touch pwned) it's");
    mkdirSync(root);
    git('init', '-q');
    git('config', 'core.autocrlf', 'false');
    write(0);
    git('add', '.');
    git('commit', '-qm', 'one');
    // The git directory of a linked worktree is not in its folder.
    const linked = join(top, 'linked `id`');
    git('worktree', 'add', '-q', '--detach', linked);
    root = linked;
    gitDir = git('rev-parse', '--absolute-git-dir');
    mkdirSync(join(root, 'sub'));
  });
  afterEach(() => {
    if (gitDir) chmodSync(gitDir, 0o755);
    if (top) rmSync(top, { recursive: true, force: true });
  });

  it('restores each byte in a linked worktree, and again when the file is there from before', () => {
    write(1);
    const entry = entryOf();
    holds(0, 'the control');
    assert.deepEqual(paste(entry), [true, true]);
    holds(1, 'restored');
    git('reset', '-q', '--hard');
    assert.deepEqual(paste(entry), [true, true]);
    holds(1, 'restored again');
  });

  it('applies nothing when the first line fails, with the patch of another entry in the same directory', function () {
    write(1);
    const other = entryOf();
    assert.deepEqual(paste(other), [true, true]);
    git('reset', '-q', '--hard');
    // No such entry. A wrong file of its name is not applied either: git empties the file before it looks for the entry.
    const file = join(gitDir, restorePatchName(MISSING));
    writeFileSync(file, readFileSync(join(gitDir, restorePatchName(other))));
    assert.deepEqual(paste(MISSING), [false, false]);
    holds(0, 'no such entry');
    rmSync(file);

    if (process.getuid?.() === 0) skipBecause(this, 'root can write to a directory that is read-only');
    writeFileSync(join(root, 'lf.txt'), '1\n2\nnext\n');
    const next = entryOf();
    chmodSync(gitDir, 0o555);
    assert.deepEqual(paste(next), [false, false]);
    holds(0, 'git cannot write the file');
  });
});
