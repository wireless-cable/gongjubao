/**
 * Commit guards and rollback — UT-CMT-054, UT-CMT-056, and the pure half of the rest.
 *
 * @covers REQ-CMT-051, REQ-CMT-052, REQ-CMT-053, REQ-CMT-054, REQ-CMT-055, REQ-CMT-056, REQ-CMT-058, REQ-CMT-060, REQ-CMT-061
 */

import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { GitExecutor } from '../src/git/executor.ts';
import {
  blockingGuards, untrustedWorkspaceGuard, emptyCommitGuard, emptyMessageGuard,
  COMMIT_ANYWAY, repositoryStateGuard, wantsLf, crlfGuard, oversizedFiles, largeFileGuard,
  formatBytes, problematicFilenames, filenameGuard, CRLF_FIX, crlfToLf, CrlfScanner,
} from '../src/core/commit/guards.ts';
import { crlfOffenders } from '../src/commit/crlf.ts';
import {
  planRollback, confirmationMessage, affectedPaths, rollbackSteps,
} from '../src/core/commit/rollback.ts';
import { render } from './render.mjs';
import { ROLLBACK_SUPPRESSIBLE } from '../tests/integration/support/spec-tables.ts';

const text = (guard) => (guard === null ? null : render(guard.message));

const reason = (problem) => render(problem.reason);

const context = (over = {}) => ({
  includedPaths: ['a.ts'], message: 'Subject', allowEmptyCommit: false,
  detached: false, operation: 'none', workspaceTrusted: true, branch: 'main', ...over,
});

/** @covers REQ-CMT-058 */
describe('UT-CMT-058 — an untrusted workspace disables committing entirely', () => {
  it('blocks, rather than committing with --no-verify', () => {
    const guard = untrustedWorkspaceGuard(context({ workspaceTrusted: false }));
    expect(guard.severity).toBe('block');
    expect(text(guard)).toContain('not trusted');
    expect(text(guard)).not.toContain('--no-verify');
  });

  it('greys the commit commands out in an untrusted workspace, wherever they appear', async () => {
    // The guard above answers a command that was run; enablement is what makes it not
    // runnable, in the palette, the menus and from a keybinding alike.
    const { readFileSync } = await import('node:fs');
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    const enablement = Object.fromEntries(manifest.contributes.commands.map((c) => [c.command, c.enablement]));
    for (const command of ['gongjubao.commit', 'gongjubao.commitAndPush', 'gongjubao.commitEmpty', 'gongjubao.commitNoVerify']) {
      expect(enablement[command], command).toBe('isWorkspaceTrusted');
    }
  });

  it('is checked before anything else, so nothing else is even evaluated', () => {
    // An untrusted workspace with an empty message must report the trust problem.
    const guard = blockingGuards(context({ workspaceTrusted: false, message: '', includedPaths: [] }));
    expect(guard.id).toBe('untrusted');
  });

  it('says nothing when the workspace is trusted', () => {
    expect(untrustedWorkspaceGuard(context())).toBeNull();
  });
});

/** @covers REQ-CMT-051, REQ-CMT-052 */
describe('UT-CMT-051 / UT-CMT-052 — empty commit and empty message', () => {
  it('refuses an empty commit and points at the changes', () => {
    const guard = emptyCommitGuard(context({ includedPaths: [] }));
    expect(guard).toMatchObject({ severity: 'block', focus: 'changes' });
  });

  it('allows an empty commit when explicitly asked for', () => {
    expect(emptyCommitGuard(context({ includedPaths: [], allowEmptyCommit: true }))).toBeNull();
  });

  it('refuses an empty or whitespace-only message and focuses the editor', () => {
    expect(emptyMessageGuard(context({ message: '' }))).toMatchObject({ severity: 'block', focus: 'message' });
    expect(emptyMessageGuard(context({ message: '   \n\t ' })).focus).toBe('message');
    expect(emptyMessageGuard(context())).toBeNull();
  });

  it('reports the message problem before the empty-commit one', () => {
    // Both wrong: the message is what the user is looking at, so it is named first.
    expect(blockingGuards(context({ message: '', includedPaths: [] })).id).toBe('empty-message');
  });
});

/** @covers REQ-CMT-053 */
describe('UT-CMT-053 — detached HEAD and in-progress warnings', () => {
  it('names detached HEAD and what it costs', () => {
    const guard = repositoryStateGuard(context({ detached: true }));
    expect(guard.severity).toBe('confirm');
    expect(text(guard)).toContain('detached');
    expect(text(guard)).toContain('easily lost');
  });

  it('names the operation in progress', () => {
    expect(text(repositoryStateGuard(context({ operation: 'rebase' })))).toContain('rebase');
  });

  it('has the same words without the question, which is the title over a page', () => {
    for (const each of [{ detached: true }, { operation: 'rebase' }]) {
      const guard = repositoryStateGuard(context(each));
      expect(`${text({ message: COMMIT_ANYWAY })} ${text({ message: guard.text })}`).toBe(text(guard));
    }
  });

  it('is suppressible by setting', () => {
    expect(repositoryStateGuard(context({ detached: true })).suppressedBy).toBe('warnAboutDetachedHead');
  });

  it('says nothing in the ordinary case', () => {
    expect(repositoryStateGuard(context())).toBeNull();
  });
});

/** @covers REQ-CMT-054 */
describe('UT-CMT-054 — CRLF warning', () => {
  it('warns when content has CRLF and the repository wants LF', () => {
    expect(wantsLf({ autocrlf: 'input', attributeWantsLf: false })).toBe(true);
    expect(wantsLf({ autocrlf: 'true', attributeWantsLf: false })).toBe(true);
    expect(wantsLf({ autocrlf: null, attributeWantsLf: true })).toBe(true);
  });

  it('says nothing when the repository has no LF policy', () => {
    expect(wantsLf({ autocrlf: 'false', attributeWantsLf: false })).toBe(false);
    expect(wantsLf({ autocrlf: null, attributeWantsLf: false })).toBe(false);
  });

  it('offers the verified choices, with Cancel first because the modal draws it', () => {
    // The adapter hides choices[0] and treats a dismissed modal as it. Listing Cancel last
    // hid "Fix and Commit" and turned the visible "Cancel" into a commit.
    const guard = crlfGuard(['a.txt']);
    expect(guard.choices).toEqual(['Cancel', CRLF_FIX, 'Commit As Is']);
    expect(guard.suppressedBy).toBe('warnAboutCrlf');
  });

  it('normalises CRLF to LF and leaves everything else alone', () => {
    const lf = (text, encoding = 'utf8') => crlfToLf(Buffer.from(text, encoding));
    expect(lf('a\r\nb\r\n').toString()).toBe('a\nb\n');
    expect(lf('a\nb\rc\r\n').toString()).toBe('a\nb\rc\n');
    expect(lf('no newline').toString()).toBe('no newline');
    // Bytes that are not UTF-8 stay the bytes they were (the old string form wrote U+FFFD).
    expect(lf('caf\xe9\r\nna\xefve\r\n', 'latin1').toString('hex')).toBe(Buffer.from('caf\xe9\nna\xefve\n', 'latin1').toString('hex'));
  });

  it('names a few files and counts the rest', () => {
    expect(text(crlfGuard(['a', 'b', 'c', 'd', 'e']))).toContain('and 2 more');
  });

  /**
   * A git that knows an index and answers the four reads the check makes, writing `cat-file`'s
   * output `chunk` bytes at a time so every boundary (header, content, CR and LF) is crossed.
   */
  function fakeGit({ index, autocrlf = null, lf = [], chunk = 5 }) {
    const spawned = [];
    const spawn = (_executable, argv) => {
      const sub = argv.find((arg) => ['ls-files', 'cat-file', 'config', 'check-attr'].includes(arg));
      spawned.push(sub ?? argv.join(' '));
      const child = new EventEmitter();
      let text = false;
      child.stdout = new EventEmitter();
      child.stdout.setEncoding = () => (text = true);
      child.stderr = new EventEmitter();
      child.stderr.setEncoding = () => {};
      child.kill = () => {};
      const reply = (out, code = 0) => queueMicrotask(() => {
        const bytes = Buffer.from(out, 'latin1');
        for (let at = 0; at < bytes.length; at += chunk) {
          const piece = bytes.subarray(at, at + chunk);
          child.stdout.emit('data', text ? piece.toString('latin1') : piece);
        }
        child.emit('close', code, null);
      });
      child.stdin = {
        on: () => child.stdin,
        end: (input = '') => {
          const lines = String(input);
          if (sub === 'ls-files') {
            reply(index.map((e) => `${e.mode ?? '100644'} ${e.oid} ${e.stage ?? 0}\t${e.path}\0`).join(''));
          } else if (sub === 'cat-file') {
            const byOid = new Map(index.filter((e) => e.content !== undefined).map((e) => [e.oid, e.content]));
            reply(lines.split('\n').filter(Boolean).map((oid) => (byOid.has(oid)
              ? `${oid} blob ${Buffer.byteLength(byOid.get(oid), 'latin1')}\n${byOid.get(oid)}\n`
              : `${oid} missing\n`)).join(''));
          } else if (sub === 'config') {
            reply(autocrlf === null ? '' : `${autocrlf}\n`, autocrlf === null ? 1 : 0);
          } else if (sub === 'check-attr') {
            reply(lines.split('\0').filter(Boolean).map((path) => `${path}\0eol\0${lf.includes(path) ? 'lf' : 'unspecified'}\0`).join(''));
          } else {
            reply('', 1);
          }
        },
      };
      return child;
    };
    return { git: new GitExecutor('git', spawn), spawned };
  }

  const oid = (n) => n.toString(16).padStart(40, '0');

  it('reads any number of staged files in a fixed number of git runs', async () => {
    // A per-file `show` and `check-attr` would be 2 000 runs for these 1 000, each loading the whole
    // index (59 s on the stress fixture). The check reads the index, the blobs, the setting, the attributes.
    const index = Array.from({ length: 1000 }, (_, n) => ({ path: `dir/file ${n}.txt`, oid: oid(n + 1), content: n % 100 === 7 ? 'a\r\nb\r\n' : 'a\nb\n' }));
    const { git, spawned } = fakeGit({ index, lf: ['dir/file 207.txt'] });
    const offenders = await crlfOffenders(git, '/repo', index.map((e) => e.path));
    expect(offenders).toEqual(['dir/file 207.txt']);
    expect(spawned).toEqual(['ls-files', 'cat-file', 'config', 'check-attr']);
  });

  it('finds CRLF across chunk boundaries and only in staged stage-0 files', async () => {
    const index = [
      { path: 'crlf.txt', oid: oid(1), content: 'one\r\ntwo\r\n' },
      { path: 'lf.txt', oid: oid(2), content: 'one\ntwo\n' },
      { path: 'lone-cr.txt', oid: oid(3), content: 'a\rb\n' },
      { path: 'cr-at-end.txt', oid: oid(4), content: 'abc\r' },
      { path: 'same as crlf.txt', oid: oid(1), content: 'one\r\ntwo\r\n' },
      { path: 'unstaged.txt', oid: oid(5), content: 'x\r\n' },
      { path: 'conflict.txt', oid: oid(6), content: 'x\r\n', stage: 2 },
      { path: 'sub', oid: oid(7), content: 'x\r\n', mode: '160000' },
      { path: 'gone.txt', oid: oid(8), content: undefined },
      { path: 'line\nbreak.txt', oid: oid(9), content: '\r\n' },
      { path: 'binary.bin', oid: oid(10), content: '\x00\xff\r\n\x00' },
    ];
    const staged = index.filter((e) => e.path !== 'unstaged.txt').map((e) => e.path);
    // One byte at a time is every boundary there is; 3 and 7 fall mid-header and mid-content.
    for (const chunk of [1, 3, 7, 4096]) {
      const { git, spawned } = fakeGit({ index, autocrlf: 'input', chunk });
      expect(await crlfOffenders(git, '/repo', staged)).toEqual(['crlf.txt', 'same as crlf.txt', 'line\nbreak.txt', 'binary.bin']);
      expect(spawned).toEqual(['ls-files', 'cat-file', 'config']);
    }
  });

  it('asks nothing more when no staged file has CRLF, and says nothing when the policy allows it', async () => {
    const index = [{ path: 'a.txt', oid: oid(1), content: 'a\r\n' }, { path: 'b.txt', oid: oid(2), content: 'b\n' }];
    const clean = fakeGit({ index });
    expect(await crlfOffenders(clean.git, '/repo', ['b.txt'])).toEqual([]);
    expect(clean.spawned).toEqual(['ls-files', 'cat-file']);
    const allowed = fakeGit({ index, autocrlf: 'false' });
    expect(await crlfOffenders(allowed.git, '/repo', ['a.txt'])).toEqual([]);
    expect(allowed.spawned).toEqual(['ls-files', 'cat-file', 'config', 'check-attr']);
    const none = fakeGit({ index });
    expect(await crlfOffenders(none.git, '/repo', [])).toEqual([]);
    expect(none.spawned).toEqual([]);
  });

  it('the scanner keeps no content and survives a header split anywhere', () => {
    const scanner = new CrlfScanner();
    const stream = Buffer.from(`${oid(1)} blob 3\na\r\n\n${oid(2)} missing\n${oid(3)} blob 0\n\n${oid(4)} blob 2\n\r\n\n`);
    for (const byte of stream) scanner.push(Uint8Array.of(byte));
    expect([...scanner.found]).toEqual([oid(1), oid(4)]);
  });
});

/** @covers REQ-CMT-053, REQ-CMT-054, REQ-CMT-055, REQ-CMT-056 */
describe('UT-CMT-053 — every confirm guard lists its cancel choice first', () => {
  // `CommitExecutor.confirm` shows choices.slice(1) on a modal and reads choices[0] as the
  // answer a dismissed dialog gives. A guard that lists Cancel anywhere else commits on it.
  const guards = [
    repositoryStateGuard({ includedPaths: ['a'], message: 'm', allowEmptyCommit: false, detached: true,
      operation: 'none', workspaceTrusted: true, branch: null }),
    crlfGuard(['a.txt']),
    largeFileGuard([{ path: 'big.bin', bytes: 60 * 1024 * 1024 }]),
    filenameGuard(problematicFilenames(['aux.txt'], [])),
  ];

  it('builds every guard under test', () => {
    expect(guards.every((guard) => guard !== null)).toBe(true);
  });

  for (const guard of guards.filter(Boolean)) {
    it(`${guard.id}: Cancel first, and at least one way to proceed`, () => {
      expect(guard.choices?.[0]).toBe('Cancel');
      expect(guard.choices?.length).toBeGreaterThan(1);
      expect(guard.choices?.slice(1)).not.toContain('Cancel');
    });
  }
});

/** @covers REQ-CMT-055 */
describe('UT-CMT-055 — large file warning', () => {
  const mb = (n) => n * 1024 * 1024;

  it('finds files over the configured limit', () => {
    const files = [{ path: 'big.bin', bytes: mb(60) }, { path: 'small.ts', bytes: 1024 }];
    expect(oversizedFiles(files, 50).map((f) => f.path)).toEqual(['big.bin']);
  });

  it('is disabled by a null limit', () => {
    expect(oversizedFiles([{ path: 'huge', bytes: mb(500) }], null)).toEqual([]);
  });

  it('names the file and its size', () => {
    expect(text(largeFileGuard([{ path: 'big.bin', bytes: mb(60) }]))).toContain('big.bin (60.0 MB)');
  });

  it('formats sizes readably at each scale', () => {
    expect(formatBytes(512)).toBe('512 bytes');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(mb(3))).toBe('3.0 MB');
    expect(formatBytes(mb(2048))).toBe('2.0 GB');
  });
});

/** @covers REQ-CMT-056 */
describe('UT-CMT-056 — problematic filenames', () => {
  it('flags Windows reserved device names, at any depth', () => {
    expect(reason(problematicFilenames(['src/CON.ts'], [])[0])).toContain('reserved device name');
    expect(reason(problematicFilenames(['a/b/nul'], [])[0])).toContain('reserved device name');
  });

  it('flags characters Windows forbids', () => {
    for (const path of ['a<b.ts', 'x:y.ts', 'q?.ts', 'p|q.ts', 'star*.ts']) {
      expect(problematicFilenames([path], []), path).toHaveLength(1);
    }
  });

  it('allows a space, which Windows permits', () => {
    // Flagging every path with a space would make the warning noise the user dismisses.
    expect(problematicFilenames(['src/my file.ts'], [])).toEqual([]);
  });

  it('flags a segment ending in a dot or a space, which Windows strips', () => {
    expect(reason(problematicFilenames(['src/name.'], [])[0])).toContain('silently strips');
    expect(reason(problematicFilenames(['dir /file.ts'], [])[0])).toContain('silently strips');
  });

  it('flags a path differing only in case from a tracked one', () => {
    const problems = problematicFilenames(['src/File.ts'], ['src/file.ts']);
    expect(reason(problems[0])).toContain('differs only in case');
    expect(reason(problems[0])).toContain('src/file.ts');
  });

  it('flags a case collision within the staged set itself', () => {
    expect(problematicFilenames(['a/One.ts', 'a/one.ts'], [])).toHaveLength(1);
  });

  it('does not flag a file against its own tracked self', () => {
    expect(problematicFilenames(['src/file.ts'], ['src/file.ts'])).toEqual([]);
  });

  it('is suppressible, and names how many it found', () => {
    const guard = filenameGuard(problematicFilenames(['src/CON.ts'], []));
    expect(guard.suppressedBy).toBe('warnAboutBadFileNames');
    expect(text(guard)).toContain('1 staged file has a name');
  });
});

/** @covers REQ-CMT-060, REQ-CMT-061 */
describe('UT-CMT-060 / UT-CMT-061 — rollback', () => {
  const target = (path, status) => ({ path, status, repositoryPath: path });
  const mixed = [target('mod.ts', 'modified'), target('new.ts', 'unversioned'), target('added.ts', 'added')];

  it('separates reverting from deleting, because they are different acts', () => {
    const plan = planRollback(mixed);
    expect(plan.revert.map((t) => t.path)).toEqual(['mod.ts', 'added.ts']);
    expect(plan.deleteUntracked.map((t) => t.path)).toEqual(['new.ts']);
  });

  it('unstages an added file first, since it has no HEAD version to restore from', () => {
    expect(planRollback(mixed).unstageFirst.map((t) => t.path)).toEqual(['added.ts']);
  });

  it('leaves untracked files alone unless the option is taken', () => {
    const plan = planRollback(mixed);
    const without = rollbackSteps(plan, false).flat();
    expect(without).not.toContain('clean');
    const with_ = rollbackSteps(plan, true).flat();
    expect(with_).toContain('clean');
    expect(with_).toContain('new.ts');
  });

  it('restores a staged rename\'s old path with the new one, and an Unstaged row\'s working tree only', () => {
    const renamed = { ...target('new.ts', 'renamed'), side: 'staged', originalRepositoryPath: 'old.ts' };
    expect(rollbackSteps(planRollback([renamed]), false)).toEqual([['restore', '--staged', '--worktree', '--', 'new.ts', 'old.ts']]);
    // REQ-CMT-023: the Unstaged row of a file in both sections leaves the index alone.
    const unstagedRow = { ...target('both.ts', 'modified'), side: 'unstaged', alsoStaged: true };
    expect(rollbackSteps(planRollback([unstagedRow]), false)).toEqual([['restore', '--worktree', '--', 'both.ts']]);
    // REQ-CMT-023: the Staged row of an MM file resets the index only, and says so.
    const stagedRow = { ...target('mm.ts', 'modified'), side: 'staged', stagedOnly: true };
    expect(rollbackSteps(planRollback([stagedRow]), false)).toEqual([['restore', '--staged', '--', 'mm.ts']]);
    expect(render(confirmationMessage(planRollback([stagedRow]), false))).toContain('reset the staged changes to 1 file to HEAD, keeping the working tree');
    expect(render(confirmationMessage(planRollback([unstagedRow]), false))).toContain('discard the unstaged changes to 1 partly staged file, keeping the staged part');
    // The Staged row of an edited rename (RM) takes the old path into the index step too.
    const rm = { ...target('new.ts', 'renamed'), side: 'staged', stagedOnly: true, originalRepositoryPath: 'old.ts' };
    expect(rollbackSteps(planRollback([rm]), false)).toEqual([['restore', '--staged', '--', 'new.ts', 'old.ts']]);
    // The Staged row of an AM file is `restore --staged`, never `rm --cached`.
    const am = { ...target('am.ts', 'added'), side: 'staged', stagedOnly: true };
    expect(rollbackSteps(planRollback([am]), true)).toEqual([['restore', '--staged', '--', 'am.ts']]);
    // An old path on disk again is named, and listed.
    const over = { ...renamed, overwrites: { path: 'old.ts', folder: false, is: '' } };
    expect(render(confirmationMessage(planRollback([over]), false))).toContain('overwrite old.ts on disk with the committed version');
    expect(affectedPaths(planRollback([over]), false)).toContain('old.ts');
    // The control: without a row's side (an editor's file), both, as before.
    expect(rollbackSteps(planRollback([target('mod.ts', 'modified')]), false)).toEqual([['restore', '--staged', '--worktree', '--', 'mod.ts']]);
  });

  it('never runs a bare clean over the repository', () => {
    // `git clean -fd` with no pathspec is how a UI deletes work nobody asked it to.
    const steps = rollbackSteps(planRollback(mixed), true);
    const clean = steps.find((step) => step[0] === 'clean');
    expect(clean).toContain('--');
    expect(clean.indexOf('--')).toBeLessThan(clean.length - 1);
    expect(clean).not.toContain('-d');
  });

  it('states the count in the confirmation', () => {
    const plan = planRollback(mixed);
    // The staged added file loses nothing on disk: it is not among the discarded ones.
    expect(render(confirmationMessage(plan, false))).toContain('discard changes to 1 file, unstage 1 added file and leave what is on disk');
    expect(render(confirmationMessage(planRollback([target('a.ts', 'modified'), target('b.ts', 'missing')]), false))).toContain('2 files');
    expect(render(confirmationMessage(plan, false))).toContain('leave 1 untracked file alone');
    expect(render(confirmationMessage(plan, true))).toContain('delete 1 untracked file');
    expect(render(confirmationMessage(plan, false))).toContain('cannot be undone');
  });

  it('uses the singular for one file', () => {
    expect(render(confirmationMessage(planRollback([target('a.ts', 'modified')]), false))).toContain('1 file');
  });

  it('lists what will be lost, and only what will be lost', () => {
    const plan = planRollback(mixed);
    expect(affectedPaths(plan, false)).toEqual(['added.ts', 'mod.ts']);
    expect(affectedPaths(plan, true)).toEqual(['added.ts', 'mod.ts', 'new.ts']);
  });

  it('offers no way to stop asking', () => {
    // REQ-CMT-061, stated as a value so a later package cannot add suppression quietly.
    expect(ROLLBACK_SUPPRESSIBLE).toBe(false);
  });

  it('says so when nothing in the selection can be rolled back', () => {
    expect(render(confirmationMessage(planRollback([target('x', 'ignored')]), false))).toContain('Nothing in the selection');
  });
});

/** @covers REQ-CMT-057 */
describe('UT-CMT-057 — hook output is never truncated', () => {
  /** A child process that writes far more stderr than the executor's bounded copy holds. */
  function noisyChild() {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stdout.setEncoding = () => {};
    child.stderr = new EventEmitter();
    child.stderr.setEncoding = () => {};
    child.stdin = { end: () => {}, on: () => child.stdin };
    child.kill = () => {};
    queueMicrotask(() => {
      for (let i = 0; i < 200; i++) child.stderr.emit('data', `lint error ${i}: ${'x'.repeat(1000)}\n`);
      child.stderr.emit('data', 'FINAL LINE OF HOOK OUTPUT\n');
      child.emit('close', 1, null);
    });
    return child;
  }

  it('loses the tail from the bounded convenience copy, and keeps it from the stream', async () => {
    // Measured against a real pre-commit hook on git 2.55: the bounded field held
    // 65,579 bytes and dropped the hook's final line; the stream held all 194,916.
    // Accumulating from `onStderr` is therefore required, not a precaution.
    const executor = new GitExecutor('git', () => noisyChild());

    let streamed = '';
    const result = await executor.run(['commit'], {
      cwd: '/repo',
      intent: 'mutate',
      onStderr: (chunk) => (streamed += chunk),
    });

    expect(result.exitCode).toBe(1);
    expect(streamed.length).toBeGreaterThan(result.stderr.length);
    expect(streamed).toContain('FINAL LINE OF HOOK OUTPUT');
    expect(result.stderr).not.toContain('FINAL LINE OF HOOK OUTPUT');
  });
});
