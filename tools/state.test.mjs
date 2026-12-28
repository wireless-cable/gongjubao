/**
 * The repository state model — REQ-GIT-010, REQ-GIT-011, REQ-GIT-012, REQ-GIT-013.
 *
 * The status fixtures are real `git status --porcelain=v2 --branch -z -uall` output,
 * captured from git 2.55 rather than written from memory. The rename case matters most:
 * the original path arrives as its own NUL record, not as a field of the rename record.
 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseStatus, conflictedEntries, EMPTY_STATUS,
} from '../src/core/repository/status.ts';
import {
  detectOperation, leftOutByContinue, sequencerKind,
  describeOperation,
  operationArgs,
  operationSummary,
  OPERATION_MARKERS,
} from '../src/core/repository/operation.ts';
import { sequenceOptions } from '../src/core/conflicts/framing.ts';
import {
  watchPatterns, invalidatesWorkingTree, WATCHED_FILES, WATCHED_TREES, remotesInConfig, movesRefs,
} from '../src/core/repository/watch.ts';
import { debounce, REFRESH_DEBOUNCE } from '../src/core/repository/debounce.ts';
import { oneAtATime } from '../src/core/repository/serial.ts';
import { STATUS_ARGS, REFRESH_STATUS_ARGS } from '../src/core/git/invocation.ts';
import {
  composeState, shouldPublish, worktreeSignals, worktreesCouldHaveChanged,
  historySignals, historyCouldHaveChanged,
} from '../src/core/repository/state.ts';
import { STATUS_ARGS } from '../src/core/git/invocation.ts';

/** Captured verbatim from git 2.55; NUL boundaries are the array boundaries. */
const REAL_RECORDS = [
  '# branch.oid 7cd46b4c88087f526d4dd74370a7768f61ac3d87',
  '# branch.head master',
  '1 .M N... 100644 100644 100644 78981922613b2afb6025042ff6bd878ac1994e85 78981922613b2afb6025042ff6bd878ac1994e85 a.txt',
  '1 M. N... 100644 100644 100644 61780798228d17af2d34fce4cfbdf35556832472 b263f1acd705c636cb5e5b4cc733dbdb7418d073 b.txt',
  '2 R. N... 100644 100644 100644 f2ad6c76f0115a6ba5b00456a849810e7ec0af20 f2ad6c76f0115a6ba5b00456a849810e7ec0af20 R100 d/renamed.txt',
  'd/c.txt',
  '? untracked.txt',
  '? we\nird.txt',
];

/** @covers REQ-GIT-010 */
describe('UT-GIT-010 — one state object, from one git status', () => {
  it('asks status for branch, upstream and file states in a single invocation', () => {
    expect(STATUS_ARGS).toContain('--porcelain=v2');
    expect(STATUS_ARGS).toContain('--branch');
  });

  it('parses real v2 output into file entries', () => {
    const status = parseStatus(REAL_RECORDS);
    expect(status.entries.map((e) => e.path)).toEqual([
      'a.txt', 'b.txt', 'd/renamed.txt', 'untracked.txt', 'we\nird.txt',
    ]);
  });

  it('separates the staged side from the unstaged side of the XY pair', () => {
    const status = parseStatus(REAL_RECORDS);
    const a = status.entries.find((e) => e.path === 'a.txt');
    const b = status.entries.find((e) => e.path === 'b.txt');
    expect(a).toMatchObject({ staged: 'unmodified', unstaged: 'modified' });
    expect(b).toMatchObject({ staged: 'modified', unstaged: 'unmodified' });
  });

  it('reads a rename\'s original path from the following record, not from a field', () => {
    const renamed = parseStatus(REAL_RECORDS).entries.find((e) => e.path === 'd/renamed.txt');
    expect(renamed).toMatchObject({ staged: 'renamed', originalPath: 'd/c.txt', score: 100 });
    // The original path must not be mistaken for an entry of its own.
    expect(parseStatus(REAL_RECORDS).entries.map((e) => e.path)).not.toContain('d/c.txt');
  });

  it('keeps a path containing a newline intact', () => {
    expect(parseStatus(REAL_RECORDS).entries.map((e) => e.path)).toContain('we\nird.txt');
  });

  it('reads branch, upstream and ahead/behind from the same output', () => {
    const status = parseStatus([
      '# branch.oid abc123',
      '# branch.head feature/x',
      '# branch.upstream origin/feature/x',
      '# branch.ab +3 -5',
    ]);
    expect(status.branch).toEqual({
      oid: 'abc123', head: 'feature/x', upstream: 'origin/feature/x',
      ahead: 3, behind: 5, detached: false,
    });
  });

  it('recognises a detached HEAD and an initial commit', () => {
    const detached = parseStatus(['# branch.oid abc', '# branch.head (detached)']);
    expect(detached.branch).toMatchObject({ detached: true, head: null });
    const initial = parseStatus(['# branch.oid (initial)', '# branch.head main']);
    expect(initial.branch.oid).toBeNull();
  });

  it('classifies untracked, ignored and unmerged entries', () => {
    const status = parseStatus([
      '? new.txt',
      '! build/out.js',
      'u UU N... 100644 100644 100644 100644 aaa bbb ccc conflicted.ts',
    ]);
    expect(status.entries.map((e) => [e.path, e.unstaged])).toEqual([
      ['new.txt', 'untracked'], ['build/out.js', 'ignored'], ['conflicted.ts', 'unmerged'],
    ]);
    expect(conflictedEntries(status).map((e) => e.path)).toEqual(['conflicted.ts']);
  });

  it('keeps a conflicted submodule pointer a pointer', () => {
    const status = parseStatus([
      'u UU SC.. 160000 160000 160000 160000 aaa bbb ccc subm',
      'u UU N... 100644 100644 100644 100644 aaa bbb ccc file.ts',
    ]);
    expect(status.entries[0].submodule).toBeDefined();
    // The control: an ordinary conflicted file has none.
    expect(status.entries[1].submodule).toBeUndefined();
  });

  it('handles a path containing spaces', () => {
    const status = parseStatus([
      '1 M. N... 100644 100644 100644 aaa bbb my file with spaces.txt',
    ]);
    expect(status.entries[0].path).toBe('my file with spaces.txt');
  });

  it('composes one state object carrying everything a surface needs', () => {
    const state = composeState(
      { symbolicRef: 'refs/heads/main\n', headCommit: 'abc\n', isShallow: 'false', isBare: 'false' },
      parseStatus(['# branch.oid abc', '# branch.head main', '# branch.upstream origin/main', '# branch.ab +1 -2', '? x.txt']),
      'rebase',
    );
    expect(state).toMatchObject({
      branch: 'main', hasCommits: true, upstream: 'origin/main',
      ahead: 1, behind: 2, operation: 'rebase',
    });
    expect(state.status.entries).toHaveLength(1);
  });
});

/** @covers REQ-GIT-011 */
describe('UT-GIT-011 — watching the right files', () => {
  it('watches every path the specification names', () => {
    for (const file of ['HEAD', 'packed-refs', 'index', 'MERGE_HEAD', 'REBASE_HEAD',
      'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'logs/HEAD']) {
      expect(WATCHED_FILES).toContain(file);
    }
    for (const tree of ['refs', 'reftable', 'rebase-merge', 'rebase-apply']) expect(WATCHED_TREES).toContain(tree);
    // REQ-GIT-050: a reftable repository moves its refs in `reftable/`, and that is a ref change.
    expect(movesRefs('/r/.git/reftable/tables.list')).toBe(true);
    expect(movesRefs('/r/.git/refs/heads/main')).toBe(true);
    expect(movesRefs('/r/.git/packed-refs')).toBe(true);
    expect(movesRefs('C:\\r\\.git\\reftable\\0x01.ref', true)).toBe(true);
    expect(movesRefs('/r/.git/index')).toBe(false);
  });

  it('watches config, where remotes are added and removed', () => {
    expect(WATCHED_FILES).toContain('config');
  });

  it('reads remote names from a config file without running git', () => {
    const config = '[core]\n\tbare = false\n[remote "origin"]\n\turl = x\n[branch "main"]\n\tremote = origin\n'
      + '[remote "up stream"]\n\turl = y\n';
    expect(remotesInConfig(config)).toEqual(['origin', 'up stream']);
    expect(remotesInConfig('[core]\n\tbare = false\n')).toEqual([]);
    expect(remotesInConfig(null)).toEqual([]);
    expect(remotesInConfig('\ufeff[remote "a"]\r\n\r\n  [remote "b"]\r\n')).toEqual(['a', 'b']);
    // git takes any number of empty lines: they are read one time, not again from each line.
    expect(remotesInConfig(`${config}${'\n'.repeat(200_000)}x`)).toEqual(['origin', 'up stream']);
  });

  it('produces watcher patterns covering files and trees', () => {
    const patterns = watchPatterns();
    expect(patterns).toContain('HEAD');
    expect(patterns).toContain('refs/**');
    expect(patterns).toContain('rebase-merge/**');
  });
});

/** @covers REQ-GIT-014 */
describe('UT-GIT-014 — what a working-tree change invalidates', () => {
  it('invalidates on ordinary files, which is the whole point', () => {
    // v0.1.0 refreshed on none of these, so nothing moved without a window reload.
    for (const path of ['src/main.ts', 'README.md', 'a/b/c.txt', '.gitignore', '.gitattributes']) {
      expect(invalidatesWorkingTree(path), path).toBe(true);
    }
  });

  it('never invalidates on the git directory, or a refresh would retrigger itself', () => {
    // `git status` writes the index while it runs. A watcher that saw that would schedule
    // the next refresh from the last one, for ever.
    for (const path of ['.git', '.git/index', '.git/refs/heads/main', 'repo/.git/COMMIT_EDITMSG']) {
      expect(invalidatesWorkingTree(path), path).toBe(false);
    }
  });

  it('excludes a nested repository\'s git directory too', () => {
    expect(invalidatesWorkingTree('app/vendor/sdk/.git/index')).toBe(false);
    // …but not a file that merely has `.git` in its name.
    expect(invalidatesWorkingTree('app/.gitignore')).toBe(true);
    expect(invalidatesWorkingTree('app/notes.git.md')).toBe(true);
  });

  it('reads a Windows path the same way', () => {
    expect(invalidatesWorkingTree('src\\main.ts', true)).toBe(true);
    expect(invalidatesWorkingTree('repo\\.git\\index', true)).toBe(false);
  });
});

/** @covers REQ-GIT-012 */
describe('UT-GIT-012 — coalescing refresh storms', () => {
  /** A controllable clock, so the test asserts behaviour rather than waiting on wall time. */
  function fakeTimer() {
    let pending = null;
    return {
      timer: {
        set(callback, delay) {
          pending = { callback, delay };
          return pending;
        },
        clear() {
          pending = null;
        },
      },
      fire() {
        const current = pending;
        pending = null;
        current?.callback();
      },
      get delay() {
        return pending?.delay;
      },
      get armed() {
        return pending !== null;
      },
    };
  }

  it('collapses a 200-event rebase into far fewer than 5 refreshes', () => {
    const clock = fakeTimer();
    const run = vi.fn();
    const debounced = debounce(run, REFRESH_DEBOUNCE, clock.timer);

    // 200 events, 10ms apart — a rebase rewriting 200 commits.
    let now = 0;
    for (let i = 0; i < 200; i++) {
      debounced.trigger(now);
      now += 10;
      // maxWait elapsing is what actually fires a refresh mid-storm.
      if (clock.delay === 0) clock.fire();
    }
    debounced.flush();

    expect(run.mock.calls.length).toBeLessThanOrEqual(5);
    expect(run.mock.calls.length).toBeGreaterThan(0);
  });

  it('waits for quiet before firing', () => {
    const clock = fakeTimer();
    const run = vi.fn();
    const debounced = debounce(run, { wait: 250, maxWait: 1500 }, clock.timer);

    debounced.trigger(0);
    expect(run).not.toHaveBeenCalled();
    expect(clock.delay).toBe(250);
    clock.fire();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('bounds staleness: a long storm cannot defer a refresh past maxWait', () => {
    const clock = fakeTimer();
    const debounced = debounce(() => {}, { wait: 250, maxWait: 1000 }, clock.timer);

    debounced.trigger(0);
    debounced.trigger(400);
    expect(clock.delay).toBe(250);
    // 900ms into the storm, only 100ms of the budget is left.
    debounced.trigger(900);
    expect(clock.delay).toBe(100);
    // Past the budget entirely, it fires at once rather than deferring again.
    debounced.trigger(1200);
    expect(clock.delay).toBe(0);
  });

  it('cancels cleanly and reports whether anything is pending', () => {
    const clock = fakeTimer();
    const run = vi.fn();
    const debounced = debounce(run, REFRESH_DEBOUNCE, clock.timer);
    debounced.trigger(0);
    expect(debounced.pending).toBe(true);
    debounced.cancel();
    expect(debounced.pending).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });

  it('flushes nothing when nothing is pending', () => {
    const run = vi.fn();
    debounce(run, REFRESH_DEBOUNCE, fakeTimer().timer).flush();
    expect(run).not.toHaveBeenCalled();
  });
});

/** @covers REQ-GIT-013 */
describe('UT-GIT-013 — in-progress operations offer exactly what git accepts', () => {
  it.each([
    ['rebase-merge', 'rebase'],
    ['rebase-apply', 'rebase'],
    ['MERGE_HEAD', 'merge'],
    ['CHERRY_PICK_HEAD', 'cherry-pick'],
    ['REVERT_HEAD', 'revert'],
    ['BISECT_LOG', 'bisect'],
  ])('detects %s as %s', (marker, kind) => {
    expect(detectOperation([marker])).toBe(kind);
  });

  it('names a sequence between picks by its todo', () => {
    expect(sequencerKind('pick 1234567 one\npick 89abcde two\n')).toBe('cherry-pick');
    expect(sequencerKind('# comment\nrevert 1234567 one\n')).toBe('revert');
    expect(sequencerKind('')).toBe('cherry-pick');
  });

  it('names the commit that Continue would leave out while git has not moved past it', () => {
    const todo = '# comment\npick 1234567 one: two\npick 89abcde two\n';
    const head = 'a'.repeat(40);
    expect(leftOutByContinue(todo, `${head}\n`, head)).toEqual({ id: '1234567', subject: 'one: two' });
    expect(leftOutByContinue('revert 1234567 one\n', head, head)).toEqual({ id: '1234567', subject: 'one' });
    // HEAD moved: the user committed the resolution, and git is right to go on.
    expect(leftOutByContinue(todo, `${'b'.repeat(40)}\n`, head)).toBeNull();
    // A single commit has no todo, and an unborn HEAD answers nothing.
    expect(leftOutByContinue('', head, head)).toBeNull();
    expect(leftOutByContinue(todo, '', '')).toBeNull();
  });

  // `git config --null --list` of a `sequencer/opts` that git 2.56 wrote.
  it('names each option of a sequence that changes the commit, and no other', () => {
    expect(sequenceOptions([
      'options.edit\ntrue', 'options.allow-empty\ntrue', 'options.signoff\ntrue', 'options.record-origin\ntrue', 'options.mainline\n1',
      'options.strategy\nort', 'options.strategy-option\npatience', 'options.strategy-option\nsubtree=a b', 'options.gpg-sign\n', 'options.allow-ff\ntrue',
    ], 'linux')).toEqual({ noCommit: false, words: ['--allow-empty', '-s', '-x', '-m 1', '--strategy=ort', '-Xpatience', "-X'subtree=a b'", '-S'] });
  });

  it('has no options without the file, and says when the sequence makes no commits', () => {
    expect(sequenceOptions([])).toEqual({ noCommit: false, words: [] });
    expect(sequenceOptions(['options.signoff\nfalse', 'options.no-commit\ntrue'])).toEqual({ noCommit: true, words: [] });
  });

  it('does not take a REBASE_HEAD left behind, or an am, for a rebase', () => {
    // git leaves REBASE_HEAD after a rebase whose last commit conflicted and was continued.
    expect(detectOperation(['REBASE_HEAD'])).toBe('none');
    expect(detectOperation([`rebase-merge${'/'.repeat(200_000)}x`, 'MERGE_HEAD//'])).toBe('merge');
    // `git am` keeps rebase-apply with `applying` in it; a rebase --apply has `rebasing`.
    expect(detectOperation(['rebase-apply', 'rebase-apply/applying'])).toBe('none');
    expect(detectOperation(['rebase-apply', 'rebase-apply/rebasing'])).toBe('rebase');
  });

  it('reports no operation for a clean repository', () => {
    expect(detectOperation([])).toBe('none');
    expect(detectOperation(['config', 'HEAD'])).toBe('none');
  });

  it('prefers rebase when a replayed commit left a CHERRY_PICK_HEAD behind', () => {
    // A rebase stopping on a conflict can leave both; reporting cherry-pick would offer
    // the wrong buttons.
    expect(detectOperation(['CHERRY_PICK_HEAD', 'rebase-merge'])).toBe('rebase');
  });

  it('offers Continue / Skip / Abort during a rebase, and no merge action', () => {
    const descriptor = describeOperation('rebase');
    expect(descriptor.actions).toEqual(['continue', 'skip', 'abort']);
    expect(Object.values(descriptor.labels)).toEqual(
      expect.arrayContaining(['Continue Rebase', 'Skip Commit', 'Abort Rebase']),
    );
    expect(Object.values(descriptor.labels)).not.toContain('Abort Merge');
  });

  it('offers Abort Merge during a merge, and no Skip', () => {
    const descriptor = describeOperation('merge');
    expect(descriptor.actions).toEqual(['abort']);
    expect(descriptor.labels.abort).toBe('Abort Merge');
    expect(descriptor.actions).not.toContain('skip');
  });

  it('offers Continue, Skip and Abort during a cherry-pick, and Abort during a revert', () => {
    // Skip: below git 2.45 a pick made empty stops instead of being dropped; Continue cannot end it.
    expect(describeOperation('cherry-pick').actions).toEqual(['continue', 'skip', 'abort']);
    expect(describeOperation('cherry-pick').labels.skip).toBe('Skip Commit');
    expect(operationArgs('cherry-pick', 'skip')).toEqual(['cherry-pick', '--skip']);
    expect(describeOperation('cherry-pick').labels.continue).toBe('Continue Cherry-Pick');
    expect(describeOperation('revert').actions).toEqual(['abort']);
    expect(describeOperation('revert').labels.abort).toBe('Abort Revert');
  });

  it('gives no buttons for a state the verified widget group has none for', () => {
    expect(describeOperation('bisect').actions).toEqual([]);
    expect(describeOperation('none').actions).toEqual([]);
  });

  it('refuses to build git arguments for an action the state does not allow', () => {
    expect(operationArgs('rebase', 'skip')).toEqual(['rebase', '--skip']);
    expect(operationArgs('merge', 'abort')).toEqual(['merge', '--abort']);
    expect(operationArgs('merge', 'skip')).toBeNull();
    expect(operationArgs('revert', 'continue')).toBeNull();
    expect(operationArgs('none', 'abort')).toBeNull();
  });

  it('names the repository in the summary, since state is per repository', () => {
    expect(operationSummary('rebase', 'app', '1 conflicted file')).toBe('Rebasing app — 1 conflicted file');
    expect(operationSummary('cherry-pick', 'sdk')).toBe('Cherry-picking sdk');
    expect(operationSummary('none', 'app')).toBe('');
    // Every kind spells its own participle; deriving one gives "Rebaseing".
    expect(operationSummary('merge', 'app')).toBe('Merging app');
    expect(operationSummary('revert', 'app')).toBe('Reverting app');
    expect(operationSummary('bisect', 'app')).toBe('Bisecting app');
  });

  it('covers every operation kind with a marker', () => {
    expect(OPERATION_MARKERS.map((m) => m.kind)).toEqual(['rebase', 'merge', 'cherry-pick', 'revert', 'bisect']);
  });
});

/**
 * UT-GIT-037 — a change notification means something changed.
 *
 * @covers REQ-GIT-037
 *
 * Four views reloading all the time had one cause, a line appearing twice: `RepositoryManager` ended every refresh with `changed.fire(this.all)`
 * and compared nothing, while watching the whole workspace — so any save anywhere
 * repainted the Repositories list, the Worktrees list, the commit view and the log.
 *
 * The case that matters most is the last one: a state that *did* change must still be
 * announced. A gate that suppresses everything would look identical to a fixed bug right
 * up until a commit failed to appear.
 */
describe('UT-GIT-037 — publish only what differs', () => {
  const repository = (overrides = {}) => ({
    root: '/r', workspacePath: '', state: { branch: 'main', status: { entries: [] }, ...overrides },
  });

  it('publishes the first time, even with nothing to report', () => {
    // "No repositories" is a result. A view waiting for its first event would otherwise
    // wait for ever, and the empty state would never render.
    expect(shouldPublish(undefined, [])).toBe(true);
  });

  it('says nothing when the refresh produced what was already published', () => {
    expect(shouldPublish([repository()], [repository()])).toBe(false);
  });

  it('publishes when a branch moves', () => {
    expect(shouldPublish([repository()], [repository({ branch: 'feature' })])).toBe(true);
  });

  it('publishes when the working tree changes', () => {
    const changed = repository({ status: { entries: [{ path: 'a.ts', status: 'M' }] } });
    expect(shouldPublish([repository()], [changed])).toBe(true);
  });

  it('publishes when a repository appears or disappears', () => {
    expect(shouldPublish([repository()], [])).toBe(true);
    expect(shouldPublish([], [repository()])).toBe(true);
  });

  it('compares deeply, so a nested difference is not missed', () => {
    // The reason this uses `isDeepStrictEqual` rather than a list of the fields that
    // matter: a hand-written comparison fails *silently* when the state grows a field
    // nobody remembered to add, and a change nobody is told about is worse than a repaint.
    const a = [repository({ status: { entries: [{ path: 'a.ts', status: 'M' }] } })];
    const b = [repository({ status: { entries: [{ path: 'a.ts', status: 'D' }] } })];
    expect(shouldPublish(a, b)).toBe(true);
  });
});

/**
 * UT-TW-014 — the worktree list is re-read only when its answer could differ.
 *
 * @covers REQ-TW-014
 *
 * `WorktreesView` ran `git worktree list` on every repository change event, so a file save
 * spawned a process for a list that cannot have changed — the only one of the four symptoms
 * that cost more than a repaint.
 */
describe('UT-TW-014 — when the worktree list is stale', () => {
  const signal = (overrides = {}) => ({
    root: '/r',
    state: { branch: 'main', detached: false, worktrees: [], status: { entries: [] }, ...overrides },
  });

  it('is stale before the first read, whatever the state', () => {
    expect(worktreesCouldHaveChanged(undefined, worktreeSignals([signal()]))).toBe(true);
  });

  it('is not stale when only the working tree changed', () => {
    // The whole point. Saving a file changes `status.entries` and cannot change which
    // worktrees exist or what they have checked out.
    const before = worktreeSignals([signal()]);
    const after = worktreeSignals([signal({ status: { entries: [{ path: 'a.ts' }] } })]);
    expect(worktreesCouldHaveChanged(before, after)).toBe(false);
  });

  it('is stale when a worktree is added or removed', () => {
    const before = worktreeSignals([signal()]);
    const after = worktreeSignals([signal({ worktrees: ['hotfix:ref: refs/heads/hotfix'] })]);
    expect(worktreesCouldHaveChanged(before, after)).toBe(true);
  });

  it('is stale when a worktree HEAD moves, not only when one appears', () => {
    const before = worktreeSignals([signal({ worktrees: ['hotfix:ref: refs/heads/hotfix'] })]);
    const after = worktreeSignals([signal({ worktrees: ['hotfix:ref: refs/heads/other'] })]);
    expect(worktreesCouldHaveChanged(before, after)).toBe(true);
  });

  it('is stale when the branch moves, because the list reports it', () => {
    const before = worktreeSignals([signal()]);
    expect(worktreesCouldHaveChanged(before, worktreeSignals([signal({ branch: 'feature' })]))).toBe(true);
    expect(worktreesCouldHaveChanged(before, worktreeSignals([signal({ detached: true })]))).toBe(true);
  });

  it('is stale when the repository set changes', () => {
    expect(worktreesCouldHaveChanged(worktreeSignals([signal()]), worktreeSignals([]))).toBe(true);
  });

  it('reduces a repository to the four things the list depends on, and nothing else', () => {
    // The control on the reduction itself: if `worktreeSignals` ever started carrying
    // `status`, every case above would still pass and the saving-a-file case would break.
    expect(worktreeSignals([signal({ status: { entries: [{ path: 'a.ts' }] } })]))
      .toEqual([{ root: '/r', branch: 'main', detached: false, worktrees: [] }]);
  });
});

/**
 * UT-LOG-100 — the log re-pages only when the rows could have moved.
 *
 * @covers REQ-LOG-100
 *
 * The same shape as `UT-TW-014` above, and the same reason: the log subscribes to the
 * repository change event so that a commit made in an external terminal reaches it inside
 * REQ-GIT-011's two seconds, and the event fires on any difference in the published state.
 * Most of those differences are `status.entries`, which every save changes and which cannot
 * move a row of history.
 *
 * What it costs is why this is a gate rather than a tidy-up: a reload re-pages from
 * `skip=0` — 1.2-1.4 s of `git log` on the 250 000-commit reference repository — and throws
 * away everything the user had scrolled to. Traced with nothing changing, the log re-paged
 * three times in the first ten seconds.
 */
describe('UT-LOG-100 — when the log\'s rows are stale', () => {
  const signal = (overrides = {}) => ({
    root: '/r',
    state: {
      branch: 'main',
      detached: false,
      upstream: 'origin/main',
      ahead: 0,
      behind: 0,
      status: { branch: { oid: 'aaaa' }, entries: [] },
      ...overrides,
    },
  });

  it('is stale before the first page, whatever the state', () => {
    // The view has nothing drawn to compare and nothing to lose.
    expect(historyCouldHaveChanged(undefined, historySignals([signal()]))).toBe(true);
  });

  it('is not stale when only the working tree changed', () => {
    // The whole point: a save cannot move a commit.
    const before = historySignals([signal()]);
    const after = historySignals([signal({ status: { branch: { oid: 'aaaa' }, entries: [{ path: 'a.ts' }] } })]);
    expect(historyCouldHaveChanged(before, after)).toBe(false);
  });

  it('is stale when HEAD moves, which is REQ-GIT-011\'s external commit', () => {
    const before = historySignals([signal()]);
    const after = historySignals([signal({ status: { branch: { oid: 'bbbb' }, entries: [] } })]);
    expect(historyCouldHaveChanged(before, after)).toBe(true);
  });

  it('is stale when the branch changes under it', () => {
    const before = historySignals([signal()]);
    expect(historyCouldHaveChanged(before, historySignals([signal({ branch: 'feature' })]))).toBe(true);
    expect(historyCouldHaveChanged(before, historySignals([signal({ detached: true })]))).toBe(true);
  });

  it('is stale when a fetch moves the upstream, with HEAD where it was', () => {
    // `git fetch` changes nothing about HEAD and everything about what the log draws:
    // the rows are the same and the refs on them are not.
    const before = historySignals([signal()]);
    expect(historyCouldHaveChanged(before, historySignals([signal({ behind: 3 })]))).toBe(true);
    expect(historyCouldHaveChanged(before, historySignals([signal({ upstream: 'origin/other' })]))).toBe(true);
  });

  it('is stale when a repository joins or leaves the scope', () => {
    const before = historySignals([signal()]);
    const after = historySignals([signal(), { ...signal(), root: '/other' }]);
    expect(historyCouldHaveChanged(before, after)).toBe(true);
    expect(historyCouldHaveChanged(after, before)).toBe(true);
  });
});

/** @covers REQ-GIT-012 */
describe('UT-GIT-012 — a refresh or rescan that cannot spawn git is logged, not dropped', () => {
  // The executor rejects when `spawn` fails, and the manager fired
  // `refreshState` and `rescan` from a debouncer and a timer with `void` and no catch. Seen
  // in a tier-2 run when a fixture removed a discovered folder: the host logged
  // "rejected promise not handled within 1 second: Error: spawn /usr/bin/git ENOENT". A
  // deleted or unmounted repository in production does the same. Checked at the source,
  // because the manager needs `vscode` and tier 1 may not.
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'repository', 'manager.ts'), 'utf8');

  it('catches the refresh the watcher fires', () => {
    const at = source.indexOf('void this.refreshState(repository.root)');
    expect(at).toBeGreaterThan(0);
    expect(source.slice(at, at + 200)).toContain('.catch(');
  });

  it('catches the rescan the timer fires', () => {
    const at = source.indexOf('void this.rescan({ quiet: true })');
    expect(at).toBeGreaterThan(0);
    expect(source.slice(at, at + 120)).toContain('.catch(');
  });
});


/** @covers REQ-GIT-086 */
describe('UT-GIT-086 — a refresh in flight finishes; asks meanwhile share one more', () => {
  // On a 40 GB tree every new refresh cancelled the `git status` in flight, and the
  // working-tree watcher asks at most every 1.5 s (REQ-GIT-012's maxWait). A status that needs
  // longer (measured 4 s on 40 000 files with stale stat data) never finished while edits kept
  // arriving, and the Changes view stayed as it was until `git status` in a terminal wrote the index.
  /** A run that resolves when the test says so, recording when each one started and ended. */
  function gated() {
    const log = [];
    const open = [];
    const run = (key) => new Promise((resolve, reject) => {
      log.push(`start ${key}`);
      open.push({ key, done: () => { log.push(`end ${key}`); resolve(); }, fail: (error) => { log.push(`fail ${key}`); reject(error); } });
    });
    return { log, open, run };
  }
  const tick = () => new Promise((resolve) => setImmediate(resolve));

  it('does not start a second run while one is going, so a slow one is not starved', async () => {
    const gate = gated();
    const ask = oneAtATime(gate.run);
    const first = ask('r');
    for (let i = 0; i < 10; i++) void ask('r'); // a burst of watcher refreshes while status runs
    await tick();
    expect(gate.log).toEqual(['start r']);
    gate.open.shift().done();
    await first;
    await tick();
    // The ten asks made while it ran share one more run, started after the first ended.
    expect(gate.log).toEqual(['start r', 'end r', 'start r']);
    gate.open.shift().done();
    await tick();
    expect(gate.log).toEqual(['start r', 'end r', 'start r', 'end r']);
  });

  it('answers an ask made during a run only with a run that started after it', async () => {
    const gate = gated();
    const ask = oneAtATime(gate.run);
    void ask('r');
    let settled = false;
    const afterWrite = ask('r').then(() => { settled = true; });
    gate.open.shift().done();
    await tick();
    expect(settled).toBe(false); // the run that began before the ask does not answer for it
    gate.open.shift().done();
    await afterWrite;
    expect(settled).toBe(true);
  });

  it('starts at once when nothing runs, keeps keys apart, and a failed run does not wedge the next', async () => {
    const gate = gated();
    const ask = oneAtATime(gate.run);
    const a = ask('a');
    void ask('b');
    await tick();
    expect(gate.log).toEqual(['start a', 'start b']);
    gate.open.shift().fail(new Error('spawn ENOENT'));
    await expect(a).rejects.toThrow('spawn ENOENT');
    const again = ask('a');
    await tick();
    expect(gate.log.at(-1)).toBe('start a');
    gate.open.find((each) => each.key === 'a').done();
    await again;
  });

  it('is what the manager refreshes through, and the manager no longer cancels a refresh in flight', () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'repository', 'manager.ts'), 'utf8');
    expect(source).toContain('oneAtATime(');
    const readState = source.slice(source.indexOf('private async readState('), source.indexOf('private watchState('));
    expect(readState).not.toContain('?.abort()');
    // What git said goes on the object `atRoot` finds after the await.
    const afterStatus = readState.slice(readState.indexOf('await this.git.records([...STATUS_ARGS]'));
    expect(afterStatus.slice(0, 500)).toContain('repository = this.repositories.get(path) ?? repository;');
    // A refresh queued behind one in flight spawns nothing once the manager is disposed.
    expect(readState).toMatch(/if \(!started \|\| this\.disposed\) return;/);
    expect(source.slice(source.indexOf('  dispose(): void {'))).toMatch(/^  dispose\(\): void \{\n    this\.disposed = true;/);
  });

  it('puts Refresh Changes, with the refresh codicon, in the Changes title bar and the palette', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const manifest = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8'));
    const nls = JSON.parse(readFileSync(join(here, '..', 'package.nls.json'), 'utf8'));
    const command = manifest.contributes.commands.find((each) => each.command === 'gongjubao.refreshChanges');
    expect(command?.icon).toBe('$(refresh)');
    expect(nls['command.gongjubao.refreshChanges.title']).toBe('Refresh Changes');
    const title = manifest.contributes.menus['view/title'].filter((each) => each.command === 'gongjubao.refreshChanges');
    expect(title).toEqual([{ command: 'gongjubao.refreshChanges', when: 'view == gongjubao.changes', group: 'navigation@5' }]);
    const source = readFileSync(join(here, '..', 'src', 'extension.ts'), 'utf8');
    const at = source.indexOf("registerCommand('gongjubao.refreshChanges'");
    expect(at).toBeGreaterThan(0);
    // What `git status` in a terminal does: a status with optional locks allowed (intent `mutate`), which
    // writes the stat data back, in every repository whatever one of them does, then read again. Not
    // `update-index --refresh`: it holds index.lock for the whole run, and `-q` hides a held lock.
    expect(source.slice(at, at + 400)).toMatch(/Promise\.allSettled\(manager\.all\.map\(\(repository\) => getExecutor\(\)\.run\(\[\.\.\.REFRESH_STATUS_ARGS\], \{ cwd: repository\.root, intent: 'mutate' \}\)\)\)[\s\S]*manager\.rescan\(/);
    // A superproject's status, allowed to lock, also writes each
    // submodule's index, outside the queue slot our own submodule mutations take (by cwd); a checkout
    // there was refused in 2 of 200 rounds. The submodule refreshes as its own repository instead.
    expect(REFRESH_STATUS_ARGS).toEqual([...STATUS_ARGS, '--ignore-submodules=all']);
  });
});
