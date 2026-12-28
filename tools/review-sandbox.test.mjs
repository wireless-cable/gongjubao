/**
 * The dry-run sandbox, planned: `src/core/review/sandbox.ts`.
 *
 * The pure rules. That a sandbox built by them borrows the objects, reaches no remote and runs no
 * hook is real git's to show, in tier 2 with the host (`review-dryrun.test.ts`).
 */

import { describe, it, expect } from 'vitest';
import { win32 } from 'node:path';
import { isWithin } from '../src/core/workspace/paths.ts';
import {
  alternatesFor, blockedRemote, copiedFromGitDir, formatBytes, REMOTE_CONFIG_QUERY, reroot, rerootsFor,
  sandboxConfigRewrites, sandboxEnvironment, sandboxGitDir, sandboxHooks, sandboxRefusal, sandboxTree, sizeSummary,
  WORKING_FILES_QUERY, workingFiles, stepRefusal, pathCandidates, persistedIsolation, isolationBlock, PROTOCOL_CONFIG_QUERY, runsInSandbox, UNMERGED_QUERY, parseUnmerged,
  replayDecision, replayArgs, rerootTicket, isContinuation,
  symlinkRefusal, nestedRepositoryRefusal, worktreeRefusal, notOwnRepositoryRefusal, storageRefusal, refStorageRefusal, objectStorageRefusal, storageElsewhere,
  gitTooOldRefusal, includedFromTree, includedFromTreeRefusal, driversChangedRefusal,
} from '../src/core/review/sandbox.ts';
import {
  addedExecLines, applyPlanFor, compareOutcomes, isApplyPlanOf, outcomeOf,
  differenceLines, differenceMessage, differenceSentence, stagedResolutions, replayablePath, execAddedRefusal, asRealShows, changedFilesOf,
} from '../src/core/review/apply.ts';
import { render } from './render.mjs';
import { oneStepPlan, stdinOf } from '../src/core/review/plan.ts';

const layout = { realRoot: '/work/repo', realGitDir: '/work/repo/.git', dir: '/store/sandbox/p1' };

/** @covers REQ-RVW-010 */
describe('UT-RVW-010 — review sandbox plan: refusals', () => {
  it('offers a dry run only for a trusted, ordinary repository without submodules or linked worktrees', () => {
    const ok = { kind: 'ordinary', submodules: false, linkedWorktrees: false, commonDir: false, trusted: true };
    expect(sandboxRefusal(ok)).toBeNull();
    const reasons = [
      sandboxRefusal({ ...ok, trusted: false }),
      sandboxRefusal({ ...ok, kind: 'bare' }),
      sandboxRefusal({ ...ok, kind: 'worktree' }),
      sandboxRefusal({ ...ok, kind: 'submodule' }),
      sandboxRefusal({ ...ok, submodules: true }),
      sandboxRefusal({ ...ok, linkedWorktrees: true }),
      sandboxRefusal({ ...ok, commonDir: true }),
    ].map((reason) => reason?.message);
    expect(reasons).toEqual([
      expect.stringContaining('untrusted'), expect.stringContaining('bare'), expect.stringContaining('linked worktree'),
      expect.stringContaining('inside a submodule'), expect.stringContaining('with submodules'), expect.stringContaining('with linked worktrees'),
      expect.stringContaining('commondir'),
    ]);
  });

  it('says why, and names the path, for a link in the git directory, a nested repository, core.worktree, a copy that is not its own and a storage that is a link', () => {
    // REQ-RVW-010: "each case above produces a refusal that says why"; the path is git data, an argument, never in the pattern.
    const said = [
      [symlinkRefusal('refs/heads'), 'symbolic link', 'refs/heads'],
      [nestedRepositoryRefusal('vendor/lib'), 'nested repository', 'vendor/lib'],
      [notOwnRepositoryRefusal('/work/repo'), 'not on the copy', '/work/repo'],
      [storageRefusal('/store/sandbox/p1'), 'symbolic link', '/store/sandbox/p1'],
      [refStorageRefusal('files:///x'), 'references', 'files:///x'],
      [objectStorageRefusal('files:///x'), 'objects', 'files:///x'],
      [includedFromTreeRefusal('../.gitconfig'), 'configuration', '../.gitconfig'],
    ];
    for (const [refusal, why, path] of said) {
      expect(refusal.message, path).toContain('No dry run');
      expect(refusal.message, path).toContain(why);
      expect(refusal.args, path).toEqual([path]);
      expect(render(refusal), path).toContain(path);
    }
    expect(worktreeRefusal()).toEqual({ message: expect.stringContaining('core.worktree set'), args: [] });
    expect(render(worktreeRefusal())).toMatch(/would work on the real files/);
    expect(render(driversChangedRefusal(['filter.x.clean', 'filter.x.smudge']))).toContain('filter.x.clean and filter.x.smudge');
  });

  it('needs a git that reads the isolation from the environment, and names what it got', () => {
    expect(['git version 2.31.0', 'git version 2.56.1 (Apple Git-1)', 'git version 3.0.0'].map(gitTooOldRefusal)).toEqual([null, null, null]);
    expect(render(gitTooOldRefusal('git version 2.30.9\n'))).toBe('No dry run: it needs git 2.31 or later, and this git says: git version 2.30.9.');
    expect(render(gitTooOldRefusal(''))).toContain('2.31');
  });

  it('takes the name of a format of the references and the objects, and no format with a path', () => {
    const listed = (kind, value) => `extensions.${kind}storage\n${value}\0`;
    const inConfig = (kind, value) => storageElsewhere(kind === 'ref' ? listed(kind, value) : '', kind === 'object' ? listed(kind, value) : '', {});
    for (const [kind, what] of [['ref', 'references'], ['object', 'objects']]) {
      for (const value of ['', 'files', 'reftable', 'later-2']) expect(inConfig(kind, value), value).toBeNull();
      for (const value of ['files:///r/.git', 'reftable://../x', '/r/.git']) {
        expect(inConfig(kind, value).message, value).toContain(what);
        expect(inConfig(kind, value).args, value).toEqual([value]);
      }
    }
    for (const [name, what] of [['GIT_REFERENCE_BACKEND', 'references'], ['GIT_REF_STORAGE_FORMAT', 'references'], ['GIT_OBJECT_STORAGE_FORMAT', 'objects']]) {
      expect(storageElsewhere(listed('ref', 'files'), listed('object', 'files'), { [name]: 'files:///x' }).message, name).toContain(what);
      expect(storageElsewhere('', '', { [name]: 'files' }), name).toBeNull();
    }
    expect(storageElsewhere('', '', {})).toBeNull();
  });

  it('finds an include of a file of the working tree, whatever its condition, and no other include', () => {
    const tree = '/store/sandbox/p1/tree';
    const listed = (origin, value, key = 'include.path') => `file:${origin}\0${key}\n${value}\0`;
    for (const value of ['../.gitconfig', '../config/shared.cfg', `${tree}/x`, 'sub/../../x']) {
      expect(includedFromTree(listed('.git/config', value), tree), value).toBe(value);
    }
    expect(includedFromTree(listed('.git/config', '~/a') + listed('.git/own.cfg', '../b', 'includeif.onbranch:t.path'), tree)).toBe('../b');
    expect(includedFromTree(listed('/home/u/.gitconfig', 'work.cfg') + listed('.git/config', 'own.cfg') + listed('.git/config', '../../x')
      + listed('.git/config', '/home/u/x') + listed('.git/config', '%(prefix)/x') + 'command line:\0include.path\n../x\0', tree)).toBeNull();
    expect(includedFromTree('', tree)).toBeNull();
  });
});

/** @covers REQ-RVW-008 */
describe('UT-RVW-008 — review sandbox plan: what is copied', () => {
  it('copies the git directory but the object store, LFS, hooks, linked worktrees, modules, locks and the fsmonitor socket', () => {
    for (const path of ['hooks', 'hooks/pre-commit', 'worktrees', 'worktrees/wt/gitdir', 'modules/m/config']) {
      expect(copiedFromGitDir(path), path).toBe(false);
    }
    for (const path of ['HEAD', 'config', 'index', 'refs/heads/main', 'packed-refs', 'logs/HEAD', 'objects', 'objects/info', 'objects/info/commit-graph', 'reftable/tables.list', 'info/sparse-checkout', 'rebase-merge/done']) {
      expect(copiedFromGitDir(path), path).toBe(true);
    }
    for (const path of ['objects/pack/pack-1.pack', 'objects/ab/cdef', 'objects/info/alternates', 'lfs', 'lfs/objects/x', 'index.lock', 'refs/heads/main.lock', 'fsmonitor--daemon.ipc']) {
      expect(copiedFromGitDir(path), path).toBe(false);
    }
  });

  it('borrows the real store first, then the real alternates, a relative one resolved against the real objects directory, as git does', () => {
    expect(alternatesFor('/work/repo/.git', null)).toBe('/work/repo/.git/objects\n');
    expect(alternatesFor('/work/repo/.git', '../../shared/objects\n# comment\n\n/abs/objects\n"quoted\\tpath"\n/work/repo/.git/objects\n'))
      .toBe('/work/repo/.git/objects\n/work/repo/shared/objects\n/abs/objects\n"quoted\\tpath"\n');
  });

  it('copies tracked and untracked files once each, and lists the ignored ones for the page', () => {
    expect(WORKING_FILES_QUERY).toEqual(['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
    expect(workingFiles('a.txt\0conflicted.txt\0conflicted.txt\0conflicted.txt\0new dir/x\0')).toEqual(['a.txt', 'conflicted.txt', 'new dir/x']);
  });
});

/** @covers REQ-RVW-008 */
describe('UT-RVW-008 — review sandbox plan: the sandbox config and environment', () => {
  it('blocks every remote URL and every branch remote given by URL', () => {
    const config = [
      'remote.origin.url\nhttps://example.com/r.git', 'remote.origin.url\nhttps://mirror.example.com/r.git',
      'remote.origin.pushurl\nssh://example.com/r.git', 'remote.a.b.url\n../elsewhere',
      'branch.main.remote\norigin', 'branch.x.remote\nhttps://other.example.com/r.git', 'branch.y.pushremote\n.', 'remote.pushdefault\n/srv/r.git',
    ].map((record) => `${record}\0`).join('');
    const blocked = blockedRemote(layout);
    expect(blocked).toBe('/store/sandbox/p1/no-remote');
    expect(sandboxConfigRewrites(config, layout)).toEqual([
      ['--replace-all', 'remote.origin.url', blocked],
      ['--replace-all', 'remote.origin.pushurl', blocked],
      ['--replace-all', 'remote.a.b.url', blocked],
      ['--replace-all', 'branch.x.remote', blocked],
      ['--replace-all', 'remote.pushdefault', blocked],
    ]);
    expect(REMOTE_CONFIG_QUERY[0]).toBe('config');
  });

  it('persists the isolation as a section appended last, closing every transport an include or the user\'s config names', () => {
    const isolation = persistedIsolation(layout, 'protocol.https.allow\0protocol.Custom.allow\0');
    expect(PROTOCOL_CONFIG_QUERY).toContain('--get-regexp');
    expect(Object.fromEntries(isolation)).toMatchObject({
      'core.hooksPath': sandboxHooks(layout), 'protocol.allow': 'never', 'protocol.file.allow': 'never', 'protocol.ext.allow': 'never',
      'protocol.https.allow': 'never', 'protocol.custom.allow': 'never', 'gc.auto': '0', 'maintenance.auto': 'false',
    });
    expect(isolation.filter(([key]) => key === 'protocol.https.allow')).toHaveLength(1);
    const block = isolationBlock([['core.hooksPath', '/a "b"\\c'], ['protocol.file.allow', 'never']]);
    expect(block).toBe('\n# GongJuBao dry-run sandbox: no hooks, no transport. Keep this section last.\n'
      + '[core]\n\thooksPath = "/a \\"b\\"\\\\c"\n[protocol "file"]\n\tallow = "never"\n');
  });

  it('refuses every transport, prompts for nothing, and numbers its config after the parent\'s and before the drivers', () => {
    const env = sandboxEnvironment(layout, ['filter.lfs.required', 'diff.a=b.textconv'], { GIT_CONFIG_COUNT: '2' });
    expect(env.GIT_ALLOW_PROTOCOL).toBe('none');
    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    const pairs = Object.fromEntries(Array.from({ length: Number(env.GIT_CONFIG_COUNT) - 2 }, (_, index) => [env[`GIT_CONFIG_KEY_${index + 2}`], env[`GIT_CONFIG_VALUE_${index + 2}`]]));
    expect(env.GIT_CONFIG_KEY_0).toBeUndefined();
    expect(pairs).toMatchObject({
      'core.hooksPath': sandboxHooks(layout), 'commit.gpgSign': 'false', 'tag.gpgSign': 'false', 'credential.helper': '',
      'core.sshCommand': '', 'gpg.program': '', 'filter.lfs.required': 'false', 'diff.a=b.textconv': 'cat',
    });
  });
});

/** @covers REQ-RVW-010 */
describe('UT-RVW-010 — review sandbox plan: steps that would act outside the copy', () => {
  const cwd = '/store/sandbox/p1/tree';
  it('runs only the commands a dry run is for, and refuses every other one', () => {
    for (const argv of [['worktree', 'add', 'x'], ['worktree', 'list'], ['maintenance', 'run'], ['config', 'user.name', 'x'], ['bundle', 'create', 'b', 'HEAD'],
      ['format-patch', '-o', 'out'], ['archive', '-o', 'a.tar', 'HEAD'], ['gc'], ['push', 'origin'], ['--version'], []]) {
      expect(stepRefusal(argv, cwd, layout)?.message, argv.join(' ')).toMatch(/runs only the commands/);
    }
    for (const argv of [['merge', 'x'], ['rebase', 'x'], ['cherry-pick', 'x'], ['revert', 'x'], ['reset', '--hard'], ['commit', '-m', 'x'], ['checkout', 'x'],
      ['switch', 'x'], ['branch', '-D', 'x'], ['tag', 'x'], ['stash', 'push'], ['apply', '-'], ['restore', '--', 'a'], ['rm', '--', 'a'], ['mv', 'a', 'b'],
      ['add', '--', 'a'], ['update-index', '--refresh'], ['hash-object', '-w', '--stdin'], ['update-ref', 'refs/heads/x', 'HEAD'], ['read-tree', 'HEAD'],
      ['clean', '-fd'], ['notes', 'add', '-m', 'n']]) {
      expect(stepRefusal(argv, cwd, layout), argv.join(' ')).toBeNull();
    }
  });

  it('reads the text attached to a short option as a path too', () => {
    expect(pathCandidates('-o/abs/out')).toEqual(['-o/abs/out', '/abs/out']);
    expect(pathCandidates('--output=x')).toEqual(['--output=x', 'x']);
    expect(pathCandidates('HEAD')).toEqual(['HEAD']);
    expect(stepRefusal(['apply', '-o/work/repo/x'], cwd, layout)).not.toBeNull();
    expect(stepRefusal(['apply', '-o../../../x'], cwd, layout)).not.toBeNull();
    expect(stepRefusal(['commit', '-qm', 'x'], cwd, layout)).toBeNull();
  });

  it('refuses an absolute path outside the sandbox, as an argument or an option value, and a relative one that climbs out', () => {
    for (const argv of [
      ['apply', '/work/repo/x.patch'], ['apply', '--directory=/tmp/x', '-'],
      ['-C', '/work/repo', 'reset'], ['apply', '../../../x.patch'], ['add', 'C:\\x'],
    ]) expect(stepRefusal(argv, cwd, layout), argv.join(' ')).not.toBeNull();
    for (const argv of [
      ['merge', 'origin/main'], ['rebase', 'a..b'], ['apply', '/store/sandbox/p1/x.patch'], ['add', '--', 'src/a.txt'],
      ['commit', '--file=-'], ['apply', '../x.patch'],
    ]) expect(stepRefusal(argv, cwd, layout), argv.join(' ')).toBeNull();
    expect(stepRefusal(['reset'], cwd, layout, { GIT_INDEX_FILE: '/work/repo/.git/index' })?.args).toEqual(['GIT_INDEX_FILE']);
    for (const name of ['GIT_OBJECT_STORAGE_FORMAT', 'GIT_REF_STORAGE_FORMAT', 'GIT_REFERENCE_BACKEND']) {
      expect(stepRefusal(['reset'], cwd, layout, { [name]: 'files:///work/repo/.git' })?.args, name).toEqual([name]);
    }
  });

  it('refuses global options that move git or configure it, git\'s config and trace variables, and writes outside the copy', () => {
    for (const argv of [
      ['-C', 'link-real', 'reset', '--hard'], ['-c', 'core.hooksPath=/work/repo/.git/hooks', 'commit'], ['--config-env=core.hooksPath=H', 'commit'],
      ['--git-dir', 'x', 'reset'], ['--work-tree=x', 'reset'], ['--exec-path=x', 'reset'],
    ]) expect(stepRefusal(argv, cwd, layout), argv.join(' ')).not.toBeNull();
    for (const key of ['GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_GLOBAL', 'GIT_TRACE2_EVENT', 'GIT_EXEC_PATH']) {
      expect(stepRefusal(['commit'], cwd, layout, { [key]: 'x' })?.args, key).toEqual([key]);
    }
    // The control: a subcommand's own -c is not a global option.
    expect(stepRefusal(['commit', '-c', 'HEAD'], cwd, layout)).toBeNull();
    expect(stepRefusal(['commit', '--no-edit'], cwd, layout, { GIT_EDITOR: ':' })).toBeNull();
  });
});

/** @covers REQ-RVW-010 */
describe('UT-RVW-010 — review sandbox plan: re-rooting and size', () => {
  it('moves a step into the sandbox by the longest root that contains it, and refuses one outside', () => {
    const reroots = rerootsFor(layout, [{ from: '/work', to: '/store/sandbox/p1/outside/0' }]);
    expect(reroot('/work/repo', reroots)).toBe('/store/sandbox/p1/tree');
    expect(reroot('/work/repo/src/a', reroots)).toBe('/store/sandbox/p1/tree/src/a');
    expect(reroot('/work/other', reroots)).toBe('/store/sandbox/p1/outside/0/other');
    expect(reroot('/work/repository', rerootsFor(layout))).toBeNull();
    expect(reroot('/work/repo/../elsewhere', rerootsFor(layout))).toBeNull();
    expect(reroot('/etc', reroots)).toBeNull();
    expect(sandboxTree(layout)).toBe('/store/sandbox/p1/tree');
    expect(sandboxGitDir(layout)).toBe('/store/sandbox/p1/tree/.git');
  });

  it('contains a Windows path by backslash and without case, as NTFS does, and a POSIX path with case (the control)', () => {
    const dir = win32.join('C:\\', 'Users', 'u', 'AppData', 'Local', 'Temp', 'sandbox', 'p1');
    const tree = win32.join(dir, 'tree');
    // What the host's argument check compares: two real paths as Windows spells them.
    expect(isWithin(dir, win32.resolve(tree, 'src\\a.txt'))).toBe(true);
    expect(isWithin(dir, dir)).toBe(true);
    expect(isWithin(dir, win32.join(tree.toLowerCase(), 'x'))).toBe(true);
    expect(isWithin(dir, `${dir}-other\\x`)).toBe(false);
    expect(isWithin(dir, win32.resolve(tree, '..\\..\\p2'))).toBe(false);
    expect(isWithin(dir, 'D:\\Users\\u')).toBe(false);
    expect(isWithin('/store/sandbox', '/store/sandbox/tree/a')).toBe(true);
    expect(isWithin('/store/sandbox', '/store/Sandbox/tree/a')).toBe(false);
    expect(isWithin('/store/sandbox', '/store/sandbox-other')).toBe(false);

    const windows = { realRoot: 'C:\\work\\repo', realGitDir: 'C:\\work\\repo\\.git', dir };
    const sandboxed = sandboxTree(windows).replace(/\\/g, '/');
    expect(reroot('c:\\work\\repo\\src', rerootsFor(windows))).toBe(`${sandboxed}/src`);
    expect(reroot('C:\\work\\repository', rerootsFor(windows))).toBeNull();
    expect(stepRefusal(['apply', win32.join(dir.toLowerCase(), 'x.patch')], sandboxed, windows)).toBeNull();
    expect(stepRefusal(['apply', 'C:\\work\\repo\\x.patch'], sandboxed, windows)).not.toBeNull();
  });

  it('says the size before the copy, as a floor when counting stopped', () => {
    expect(formatBytes(512)).toBe('512 bytes');
    expect(formatBytes(1288490189)).toBe('1.2 GB');
    expect(sizeSummary({ files: 48000, bytes: 1288490189, complete: true })).toEqual({ message: 'The dry run copies {0} in {1} files; the objects are shared, not copied.', args: ['1.2 GB', 48000] });
    expect(sizeSummary({ files: 10, bytes: 2048, complete: false }).message).toContain('at least');
  });
});

/** @covers REQ-RVW-009 */
describe('UT-RVW-009 — review sandbox plan: network steps never run in the sandbox', () => {
  it('skips every network step and runs the rest', () => {
    expect(runsInSandbox({ network: true })).toBe(false);
    expect(runsInSandbox({ network: false })).toBe(true);
  });
});

/** @covers REQ-RVW-014 */
describe('UT-RVW-014 — review sandbox plan: conflicts resolved in the dry run, replayed by Apply', () => {
  const B = '1'.repeat(40); const O = '2'.repeat(40); const T = '3'.repeat(40); const O2 = '4'.repeat(40); const R = '5'.repeat(40);
  // As measured on git 2.56: a content conflict (f) and a modify/delete (g, no stage 3).
  const unmerged = (ours) => `100644 ${B} 1\tf\x00100644 ${ours} 2\tf\x00100644 ${T} 3\tf\x00100644 ${B} 1\tg\x00100644 ${O} 2\tg\x00`;
  const recorded = () => parseUnmerged(unmerged(O)).map((preimage) => ({ preimage, resolution: preimage.path === 'f' ? { mode: '100644', oid: R } : { deleted: true } }));

  it('reads the stage ids per path', () => {
    expect(UNMERGED_QUERY).toEqual(['ls-files', '-z', '--unmerged']);
    expect(parseUnmerged(unmerged(O))).toEqual([
      { path: 'f', base: { mode: '100644', oid: B }, ours: { mode: '100644', oid: O }, theirs: { mode: '100644', oid: T } },
      { path: 'g', base: { mode: '100644', oid: B }, ours: { mode: '100644', oid: O } },
    ]);
  });

  it('replays only when the real run stopped on the same conflicts, stage id for stage id', () => {
    const same = replayDecision(recorded(), parseUnmerged(unmerged(O)));
    expect('replay' in same && same.replay.map((each) => each.preimage.path)).toEqual(['f', 'g']);
    // `ours` changed elsewhere in f: rerere would still replay (measured); this does not.
    const changed = replayDecision(recorded(), parseUnmerged(unmerged(O2)));
    expect('differs' in changed && changed.paths).toEqual(['f']);
    // A conflict the dry run did not see, and one it saw that the real run did not.
    expect(replayDecision(recorded(), [...parseUnmerged(unmerged(O)), { path: 'h', ours: { mode: '100644', oid: O } }]).paths).toEqual(['h']);
    expect(replayDecision(recorded(), parseUnmerged(unmerged(O)).slice(0, 1)).paths).toEqual(['g']);
    // A side that is a deletion in one and present in the other.
    expect(replayDecision(recorded(), [{ path: 'f', base: { mode: '100644', oid: B }, ours: { mode: '100644', oid: O } }, parseUnmerged(unmerged(O))[1]]).paths).toEqual(['f']);
  });

  it('stages a replayed file at stage 0 and removes a replayed deletion', () => {
    const [f, g] = recorded();
    expect(replayArgs(f)).toEqual(['update-index', '--cacheinfo', `100644,${R},f`]);
    expect(replayArgs(g)).toEqual(['update-index', '--force-remove', '--', 'g']);
  });
});

/** @covers REQ-RVW-012 */
describe('UT-RVW-012 — review sandbox plan: the dry run\'s ticket, re-rooted', () => {
  const ticket = {
    planId: 'p', steps: 1,
    spawns: [
      { executable: '/usr/bin/git', argv: ['merge', 'other'], cwd: '/work/repo', env: { GIT_EDITOR: ':' }, stdin: null },
      { executable: '/usr/bin/git', argv: ['merge', '--abort'], cwd: '/work/repo/sub', env: {}, stdin: 'abc' },
    ],
  };
  it('moves every spawn into the sandbox with its environment over the step\'s, and changes nothing else', () => {
    const derived = rerootTicket(ticket, rerootsFor(layout), { GIT_ALLOW_PROTOCOL: 'none', GIT_EDITOR: 'sandbox' });
    expect(derived).toEqual({
      planId: 'p:dry-run', steps: 1, dryRun: true,
      spawns: [
        { executable: '/usr/bin/git', argv: ['merge', 'other'], cwd: '/store/sandbox/p1/tree', env: { GIT_EDITOR: 'sandbox', GIT_ALLOW_PROTOCOL: 'none' }, stdin: null },
        { executable: '/usr/bin/git', argv: ['merge', '--abort'], cwd: '/store/sandbox/p1/tree/sub', env: { GIT_ALLOW_PROTOCOL: 'none', GIT_EDITOR: 'sandbox' }, stdin: 'abc' },
      ],
    });
    expect(ticket.spawns[0].cwd).toBe('/work/repo');
  });
  it('gives no ticket when a spawn does not re-root', () => {
    expect(rerootTicket({ ...ticket, spawns: [{ ...ticket.spawns[0], cwd: '/elsewhere' }] }, rerootsFor(layout), {})).toBeNull();
  });
});

/** @covers REQ-RVW-012 */
describe('UT-RVW-012 — review Apply: a run whose outcome could not be read never compares as the same', () => {
  const reads = { tree: 't\n', branch: 'refs/heads/main\n', refs: '', index: '', status: '', contents: '' };
  it('is the same for the same reads (the control), and differs when either side could not be read', () => {
    expect(compareOutcomes(outcomeOf(reads), outcomeOf(reads))).toEqual([]);
    expect(compareOutcomes(outcomeOf(reads), outcomeOf({ ...reads, unreadable: true }))).toEqual([{ what: 'unreadable', dryRun: null, real: 'unreadable' }]);
    expect(compareOutcomes(outcomeOf({ ...reads, unreadable: true }), outcomeOf({ ...reads, unreadable: true }))).toHaveLength(1);
  });
  it('maps the hashed contents to the paths the host hashed, when it left one out', () => {
    expect(outcomeOf({ ...reads, status: ' M x\ny\0', contents: 'id\n' }).contents, 'a name with a newline').toEqual({ 'x\ny': 'id' });
    const outcome = outcomeOf({ ...reads, status: ' M a\0 M fifo\0', contents: 'id-a\n', paths: ['a'] });
    expect(outcome.contents).toEqual({ a: 'id-a' });
  });
});

/** @covers REQ-RVW-012 */
describe('UT-RVW-012 — review Apply: a file that a filter stores in another form', () => {
  // `raw` is the working file as the copy reads it, `lfs` what the filter makes of it, which is also what is stored.
  const [raw, lfs, old, plain] = ['1', '2', '3', '4'].map((digit) => digit.repeat(40));
  const at = (oid, status = '', contents = '') => outcomeOf({ tree: '', branch: '', refs: '', index: `100644 ${oid} 0\tf\0`, status, contents });
  const shown = (after, copy, real) => {
    const { status, contents } = asRealShows(after, { copy, real });
    return [status, contents];
  };

  it('is not changed when no step touched it, also when the copy alone reads it as unchanged', () => {
    expect(shown(at(lfs, ' M f\0', raw), at(lfs, ' M f\0', raw), at(lfs))).toEqual([{}, {}]);
    expect(shown(at(raw), at(raw), at(raw, ' M f\0', lfs))).toEqual([{ f: ' M' }, { f: lfs }]);
  });
  it('keeps your own change, with the content that the real repository reads', () => {
    expect(shown(at(old, ' M f\0', raw), at(old, ' M f\0', raw), at(old, ' M f\0', lfs))).toEqual([{ f: ' M' }, { f: lfs }]);
  });
  it('shows what a commit or a reset did to the index, and no change of the file itself', () => {
    expect(shown(at(lfs, ' M f\0', raw), at(lfs, 'MM f\0', raw), at(lfs, 'M  f\0', lfs))).toEqual([{}, {}]);
    expect(shown(at(lfs, 'MM f\0', raw), at(lfs, ' M f\0', raw), at(lfs))).toEqual([{ f: 'M ' }, { f: lfs }]);
    expect(shown(at(old, ' M f\0', raw), at(lfs, ' M f\0', raw), at(lfs))).toEqual([{ f: ' M' }, { f: lfs }]);
  });
  it('leaves what a step wrote as it is (the control)', () => {
    expect(shown(at(old, ' M f\0', plain), at(old), at(old))).toEqual([{ f: ' M' }, { f: plain }]);
    expect(shown(at(old, ' D f\0'), at(old), at(old))).toEqual([{ f: ' D' }, {}]);
    expect(shown(at(old), at(lfs, ' M f\0', raw), at(lfs))).toEqual([{}, {}]);
  });
  it('shows a change of the mode alone, whose content is the one before', () => {
    expect(shown(at(plain, ' M f\0', plain), at(plain), at(plain))).toEqual([{ f: ' M' }, { f: plain }]);
  });
  it('is unreadable when a read before the steps was', () => {
    const bad = { ...at(old), unreadable: true };
    expect([[at(old), at(old)], [bad, at(old)], [at(old), bad]].map(([copy, real]) => asRealShows(at(old), { copy, real }).unreadable)).toEqual([false, true, true]);
  });
  it('lists the changed files from the index and the outcome, a deleted one and one outside the tree included or left out', () => {
    const outcome = outcomeOf({ tree: '', branch: '', refs: '', index: '', status: ' M b\0?? new\0AD c\0MM a\0', contents: '' });
    expect(changedFilesOf('A\0c\0M\0a\0D\0gone\0A\0../x\0', outcome)).toEqual([
      { status: 'M', path: 'a' }, { status: 'M', path: 'b' }, { status: 'D', path: 'c' }, { status: 'D', path: 'gone' },
    ]);
  });
});

/** @covers REQ-RVW-012 */
describe('UT-RVW-012 — review Apply: a difference from the dry run is the error, with its details', () => {
  const A = 'a'.repeat(40); const B = 'b'.repeat(40); const C = 'c'.repeat(40); const D = 'd'.repeat(40);
  const reads = { tree: `${A}\n`, branch: 'refs/heads/main\n', refs: `refs/heads/main\0commit\0${B}\0${A}\n`, index: `100644 ${C} 0\tf.txt\0`, status: '', contents: '' };
  // REQ-RVW-012: the outcome compared is HEAD, refs, index and working tree; each part differing on its own is named.
  const real = outcomeOf({
    tree: `${D}\n`, branch: '\n',
    refs: `refs/heads/main\0commit\0${C}\0${D}\nrefs/tags/v1\0tag\0${B}\0\n`,
    index: `100644 ${D} 0\tf.txt\0`,
    status: '?? new.txt\0UU both.txt\0',
    contents: `${A}\n${B}\n`,
  });
  const differences = compareOutcomes(outcomeOf(reads), real);
  const code = (data) => `[${data}]`;

  it('names HEAD\'s tree, the branch, each ref, each index entry and each file that differ, and nothing for the same outcome (the control)', () => {
    expect(compareOutcomes(outcomeOf(reads), outcomeOf(reads))).toEqual([]);
    expect(differences).toEqual([
      { what: 'tree', dryRun: A, real: D },
      { what: 'branch', dryRun: 'refs/heads/main', real: null },
      { what: 'ref', name: 'refs/heads/main', dryRun: A, real: D },
      { what: 'ref', name: 'refs/tags/v1', dryRun: null, real: B },
      { what: 'index', name: 'f.txt', dryRun: `100644 ${C} 0`, real: `100644 ${D} 0` },
      { what: 'file', name: 'both.txt', dryRun: null, real: `UU ${A}` },
      { what: 'file', name: 'new.txt', dryRun: null, real: `?? ${B}` },
    ]);
    // Bytes that differ with no entry differing are still a difference of the index, named as a whole.
    expect(compareOutcomes(outcomeOf(reads), outcomeOf({ ...reads, index: `${reads.index}\0` }))).toEqual([{ what: 'index', dryRun: null, real: null }]);
  });

  it('says the error with the count, that nothing was undone, and one debug line per difference', () => {
    expect(render(differenceMessage(differences))).toBe('The real run did not end as the dry run did (7 differences). Nothing was undone; the details are below.');
    expect(render(differenceMessage(differences.slice(0, 1)))).toMatch(/\(1 difference\)/);
    const lines = differenceLines(differences).map(render);
    expect(lines).toHaveLength(differences.length);
    // The debug block is shown on the error page: no stray space where a difference has no name (cova fix).
    expect(lines[0]).toBe(`tree: in the dry run ${A}, in the real run ${D}`);
    expect(lines[1]).toBe('branch: in the dry run refs/heads/main, in the real run -');
    expect(lines[3]).toBe(`ref refs/tags/v1: in the dry run -, in the real run ${B}`);
  });

  it('writes each difference as a sentence, every piece of git data through `code`, ids as 8 characters', () => {
    const sentences = differences.map((each) => render(differenceSentence(each, code)));
    expect(sentences).toEqual([
      'The files of the last commit differ: [aaaaaaaa] in the dry run, [dddddddd] in your repository.',
      'The current branch differs: [refs/heads/main] in the dry run, - in your repository.',
      '[refs/heads/main] differs: [aaaaaaaa] in the dry run, [dddddddd] in your repository.',
      '[refs/tags/v1] differs: - in the dry run, [bbbbbbbb] in your repository.',
      'What is staged for [f.txt] differs.',
      '[both.txt]: in the dry run, no change; in your repository, in conflict.',
      '[new.txt]: in the dry run, no change; in your repository, a new file not yet added ([bbbbbbbb]).',
    ]);
    expect(render(differenceSentence({ what: 'index', dryRun: null, real: null }))).toBe('What is staged differs.');
    expect(render(differenceSentence({ what: 'unreadable', dryRun: null, real: 'unreadable' }))).toBe('A read failed, so the result could not be compared.');
    // The default `code` leaves the data as it is.
    expect(render(differenceSentence(differences[0]))).toBe('The files of the last commit differ: aaaaaaaa in the dry run, dddddddd in your repository.');
  });

  it('names a file\'s state on each side: added, both changed, a conflict either way', () => {
    const file = (dryRun, real) => render(differenceSentence({ what: 'file', name: 'f', dryRun, real }, code));
    expect(file(`AM ${A}`, `MM ${B}`)).toBe('[f]: in the dry run, added ([aaaaaaaa]); in your repository, changed and staged ([bbbbbbbb]).');
    expect(file(`AA ${A}`, `DD (deleted)`)).toBe('[f]: in the dry run, in conflict; in your repository, in conflict.');
  });

  it('reads porcelain XY by position, so a code with a space is read right: unstaged, staged, added and deleted (covb fix)', () => {
    // From git's own status reads through compareOutcomes, as the page gets them.
    const said = (status, contents) => compareOutcomes(outcomeOf({ ...reads, index: '' }), outcomeOf({ ...reads, index: '', status, contents }))
      .filter((each) => each.what === 'file').map((each) => render(differenceSentence(each, code)));
    expect(said(' M f\0', `${A}\n`)).toEqual(['[f]: in the dry run, no change; in your repository, changed and not staged ([aaaaaaaa]).']);
    expect(said('M  f\0', `${B}\n`)).toEqual(['[f]: in the dry run, no change; in your repository, changed and staged ([bbbbbbbb]).']);
    expect(said('A  f\0', `${C}\n`)).toEqual(['[f]: in the dry run, no change; in your repository, added ([cccccccc]).']);
    expect(said(' D f\0', '')).toEqual(['[f]: in the dry run, no change; in your repository, deleted.']);
    expect(said('D  f\0', `${D}\n`)).toEqual(['[f]: in the dry run, no change; in your repository, deleted.']);
  });
});

/** @covers REQ-RVW-014 */
describe('UT-RVW-014 — review Apply: the replay is part of Apply\'s plan, built from the recording ("don\'t ask again")', () => {
  const plan = { ...oneStepPlan({ id: 'p', executable: 'git', argv: ['merge', 'other'], cwd: '/r', repository: { root: '/r', label: 'r' } }) };
  const preimage = (path) => ({ path, ours: { mode: '100644', oid: 'a'.repeat(40) }, theirs: { mode: '100644', oid: 'b'.repeat(40) } });
  const resolutions = [
    { preimage: preimage('f.txt'), resolution: { mode: '100755', oid: 'c'.repeat(40) } },
    { preimage: preimage('gone.txt'), resolution: { deleted: true } },
  ];
  const bytes = new Uint8Array([0, 1, 2, 255]);
  const commit = { executable: 'git', argv: ['commit', '--no-edit'], cwd: '/elsewhere', network: false };
  it('adds hash-object per file, update-index per path, then the continuation, right after the stopped step, in the real root', () => {
    const extended = applyPlanFor({ ...plan, steps: [...plan.steps, { ...plan.steps[0], argv: ['log'] }] }, 0, resolutions, new Map([['c'.repeat(40), bytes]]), [commit]);
    expect(extended.id).toBe('p:apply');
    expect(extended.afterDryRun).toEqual({ from: 1, count: 4, files: [{ path: 'f.txt', effect: 'write', mode: '100755' }, { path: 'gone.txt', effect: 'remove' }] });
    expect(extended.steps.map((step) => step.argv)).toEqual([
      ['merge', 'other'], ['hash-object', '-w', '--stdin'], replayArgs(resolutions[0]), replayArgs(resolutions[1]), ['commit', '--no-edit'], ['log'],
    ]);
    expect(extended.steps[1].stdin.sha256).toBe(stdinOf(bytes).sha256);
    expect(extended.steps.slice(1, 5).every((step) => step.cwd === '/r')).toBe(true);
    expect(plan.steps).toHaveLength(1);
  });
  it('lists a symbolic link resolution as a link Apply makes', () => {
    const link = [{ preimage: preimage('l'), resolution: { mode: '120000', oid: 'd'.repeat(40) } }];
    expect(applyPlanFor(plan, 0, link, new Map([['d'.repeat(40), bytes]]), []).afterDryRun.files).toEqual([{ path: 'l', effect: 'link', mode: '120000' }]);
  });

  it('knows Apply\'s plan for what it is: the plan, with only the replay added (S7: the executor issues its ticket only then)', () => {
    const extended = applyPlanFor(plan, 0, resolutions, new Map([['c'.repeat(40), bytes]]), [commit]);
    expect(isApplyPlanOf(plan, extended)).toBe(true);
    const step = (argv, extra = {}) => ({ executable: 'git', argv, cwd: '/r', network: false, ...extra });
    const swap = (index, replacement) => ({ ...extended, steps: extended.steps.map((each, at) => (at === index ? replacement : each)) });
    for (const [why, tampered] of [
      ['an added push', swap(4, step(['push', 'origin']))],
      ['an added reset', swap(3, step(['reset', '--hard']))],
      ['an added step elsewhere', swap(4, step(['commit', '--no-edit'], { cwd: '/elsewhere' }))],
      ['an environment', swap(4, step(['commit', '--no-edit'], { env: { GIT_DIR: '/x' } }))],
      ['the plan\'s own step changed', swap(0, step(['merge', 'evil']))],
      ['no added range', { ...extended, afterDryRun: undefined }],
      ['another repository', { ...extended, repository: { root: '/other', label: 'o' } }],
      ['hash-object without its input', swap(1, step(['hash-object', '-w', '--stdin']))],
      ['a recovery added', { ...extended, recovery: [step(['reset', '--hard'])] }],
    ]) expect(isApplyPlanOf(plan, tampered), why).toBe(false);
  });

  it('refuses Apply\'s plan whose recovery is not the plan\'s own, which its ticket would run too', () => {
    const step = (argv) => ({ executable: 'git', argv, cwd: '/r', network: false });
    const guarded = { ...plan, recovery: [step(['merge', '--abort'])] };
    const extended = applyPlanFor(guarded, 0, resolutions, new Map([['c'.repeat(40), bytes]]), [commit]);
    expect(isApplyPlanOf(guarded, extended), 'the control: the plan\'s own recovery').toBe(true);
    expect(isApplyPlanOf(guarded, { ...extended, recovery: [...guarded.recovery, step(['reset', '--hard'])] }), 'a step added').toBe(false);
    expect(isApplyPlanOf(guarded, { ...extended, recovery: [step(['reset', '--hard'])] }), 'a step replaced').toBe(false);
    expect(isApplyPlanOf(guarded, { ...extended, recovery: undefined }), 'dropped').toBe(false);
  });

  it('reads the dry run\'s resolutions from its index: stage 0 entries, and a path with none as resolved by deleting it', () => {
    const C = 'c'.repeat(40); const S = 'e'.repeat(64);
    // `ls-files -s -z -- f l gone x`: f staged, l a link (sha256 repository), gone deleted, x still at stages 1-3.
    const stdout = `100755 ${C} 0\tf\x00120000 ${S} 0\tdir/a b\tc\x00100644 ${C} 1\tx\x00100644 ${C} 2\tx\x00100644 ${C} 3\tx\x00`;
    expect([...stagedResolutions(stdout, ['f', 'dir/a b\tc', 'gone', 'x'])]).toEqual([
      ['f', { mode: '100755', oid: C }],
      ['dir/a b\tc', { mode: '120000', oid: S }],
      ['gone', { deleted: true }],
      ['x', { deleted: true }],
    ]);
    expect([...stagedResolutions('', ['f'])]).toEqual([['f', { deleted: true }]]);
  });
  it('writes only a path inside the working tree: relative, no `..`, `.` or `.git` segment, no backslash or drive', () => {
    for (const path of ['f.txt', 'src/a b.txt', '.gitignore', 'a/.github/x', 'a/..b/c', 'dir/\u00e9.txt']) expect(replayablePath(path), path).toBe(true);
    for (const path of ['', '/etc/passwd', '../f', 'a/../../f', './f', 'a/./f', '.git/config', 'a/.GIT/hooks/x', '.Git', 'a//b', 'a/', 'C:/x', 'c:x', 'a\\b']) {
      expect(replayablePath(path), path).toBe(false);
    }
  });
  it('refuses to guess a blob it was not given', () => {
    expect(() => applyPlanFor(plan, 0, resolutions, new Map(), [])).toThrow(/not recorded/);
  });
  it('lets only a plain continuation conclude a dry run on its own ticket', () => {
    for (const argv of [['commit', '--no-edit'], ['merge', '--continue'], ['rebase', '--continue'], ['add', '--', 'f.txt'], ['add', '--', 'src/a b.txt']]) expect(isContinuation({ argv }), argv.join(' ')).toBe(true);
    // Mark as Resolved stages one path of the working tree, and nothing else.
    for (const argv of [['add', 'f.txt'], ['add', '--', '../f'], ['add', '--', '/etc/passwd'], ['add', '--', '.git/config'], ['add', '--', 'a/.GIT/x'], ['add', '--', ':(top)f'], ['add', '--', 'a\\b'], ['add', '--', ''], ['add', '--', 'a', 'b'], ['add', '-A', '--', 'f']]) {
      expect(isContinuation({ argv }), argv.join(' ')).toBe(false);
    }
    for (const step of [{ argv: ['commit', '-m', 'x'] }, { argv: ['reset', '--hard'] }, { argv: ['commit', '--no-edit'], env: { GIT_DIR: '/x' } }, { argv: ['commit', '--no-edit'], stdin: stdinOf('x') }, { argv: ['commit', '--no-edit', '--amend'] }]) {
      expect(isContinuation(step), JSON.stringify(step)).toBe(false);
    }
  });
});

/** @covers REQ-RVW-010 */
describe('UT-RVW-010 — review dry run: a rebase continued in the copy runs no command the plan did not', () => {
  it('names the exec lines the copy\'s todo gained, counting repeats, and none when it gained none', () => {
    const before = 'pick a1 one\nexec make test\npick b2 two\n';
    expect(addedExecLines(before, before)).toEqual([]);
    expect(addedExecLines(before, 'pick b2 two\n')).toEqual([]);
    expect(addedExecLines(before, `${before}x touch /tmp/out\nexec make test\n`)).toEqual(['x touch /tmp/out', 'exec make test']);
    expect(addedExecLines(null, '  exec rm -rf ~\n# exec in a comment\nexecute\n')).toEqual(['exec rm -rf ~']);
  });
  it('says the dry run was not continued and names every command the copy\'s plan gained, as a list', () => {
    const added = addedExecLines('pick a1 one\n', 'pick a1 one\nexec make\nx rm -rf ~\n');
    const refusal = execAddedRefusal(added);
    expect(refusal.args).toEqual([['exec make', 'x rm -rf ~']]);
    expect(render(refusal)).toBe('Continue the Dry Run was not started: the rebase plan in the copy now has commands the reviewed plan did not: exec make and x rm -rf ~. Remove them from the copy\'s plan, or Cancel.');
  });
});
