import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, git, root, gitWithEnv } from '../support/harness';
import { resetArgs, priorHeadArgs, RESET_MODES } from '../../../src/core/rewrite/reset';
import { undoArgs, undoRefusal } from '../../../src/core/rewrite/undo';
import { contiguousRange, dropRangeArgs, firstParentLine } from '../../../src/core/rewrite/drop';
import { renderMessage } from '../../../src/core/l10n/render';

/**
 * Undo, Drop and Reset, against real git.
 *
 * @covers REQ-RWR-002
 * @covers REQ-RWR-004
 * @covers REQ-RWR-010
 * @covers REQ-RWR-011
 *
 * The tier-1 suite asserts the argument lists; this runs them. Four defects in this project
 * came from argv that reads correctly and that git rejects, which is why every builder here
 * is executed rather than only inspected.
 */
describe('IT-RWR-002 — Undo, Drop and Reset do what they say to a real repository', function () {
  this.timeout(60_000);

  /**
   * Five commits on top of whatever the harness fixture already has.
   *
   * It has a seed commit, and the first version of this test asserted absolute counts and a
   * complete subject list — both of which failed against history it had not put there.
   * Everything below is measured relative to `base` for that reason.
   */
  let base = 0;

  const history = async (): Promise<string[]> => {
    await reset();
    base = Number(git('rev-list', '--count', 'HEAD').trim());
    for (const n of ['1', '2', '3', '4', '5']) {
      write(`c${n}.txt`, `${n}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `c${n}`);
    }
    // Newest first, as `git log` lists it; `contiguousRange` reads the first-parent line, here the same.
    return git('rev-list', 'HEAD').split('\n').map((line) => line.trim()).filter(Boolean);
  };

  it('returns an undone commit to the working tree, unstaged', async () => {
    // REQ-RWR-002's acceptance: contents unchanged on disk, showing as a change.
    const [head] = await history();
    for (const args of undoArgs({ hash: head as string, parents: 1 })) git(...args);

    assert.equal(Number(git('rev-list', '--count', 'HEAD').trim()), base + 4, 'the commit is gone');
    const status = git('status', '--porcelain').trim();
    assert.match(status, /c5\.txt/, 'and its file is a pending change');
    assert.doesNotMatch(status, /^[AM] /m, 'unstaged — REQ-RWR-002 says the user decides what to re-include');
    assert.equal(readFileSync(join(root(), 'c5.txt'), 'utf8'), '5\n', 'contents unchanged on disk');
  });

  it('refuses to undo anything but the tip, and names what does work', () => {
    const context = {
      hash: 'b'.repeat(40), abbreviated: 'bbbbbbb', head: 'a'.repeat(40),
      branch: 'main', protectedPatterns: [] as string[], pushed: false, parents: 1,
    };
    const refusal = undoRefusal(context);
    // The pure layer answers with a pattern and its arguments now; this asserts what the
    // user reads, which is what the requirement is about.
    const reason = refusal === null ? '' : renderMessage(refusal, (pattern) => pattern, 'en');
    assert.ok(reason.includes('Drop Commits') && reason.includes('Revert Commit'));
    // The control: the same context with the hash at HEAD is allowed.
    assert.equal(undoRefusal({ ...context, hash: context.head }), null);
  });

  it('drops an unbroken run and leaves HEAD on its branch', async () => {
    const ordered = await history();
    const before = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    // c3 and c4 — the middle of the branch, so the drop has commits on both sides of it.
    const line = firstParentLine(git('rev-list', '--first-parent', '--parents', 'HEAD'));
    const range = contiguousRange(line, [ordered[1] as string, ordered[2] as string]);
    assert.ok(range, 'the selection is contiguous');

    git(...dropRangeArgs(range));

    const subjects = git('log', '--format=%s').split('\n').filter(Boolean).slice(0, 3);
    assert.deepEqual(subjects, ['c5', 'c2', 'c1'], 'the run is gone and the rest survives');
    assert.equal(Number(git('rev-list', '--count', 'HEAD').trim()), base + 3, 'exactly two commits went');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), before, 'HEAD is still on the branch');
  });

  it('reads the prior HEAD before a reset, and restores to it exactly', async () => {
    // REQ-RWR-011. --verify is the point: without it `git rev-parse --end-of-options HEAD`
    // echoes the flag on stdout and exits 0, and the caller stores that as a SHA.
    const ordered = await history();
    const priorHead = git(...priorHeadArgs()).trim();
    assert.equal(priorHead, ordered[0], 'the SHA, not the flag');
    assert.doesNotMatch(priorHead, /--end-of-options/);

    git(...resetArgs('hard', ordered[2] as string));
    assert.equal(git('rev-parse', 'HEAD').trim(), ordered[2], 'the control: the reset moved HEAD');

    git(...resetArgs('hard', priorHead));
    assert.equal(git('rev-parse', 'HEAD').trim(), priorHead, 'and Restore returns it exactly');
  });

  it('runs every reset mode git is asked to accept', async () => {
    // Each flag is executed rather than inspected — `--keep` in particular is the one this
    // project had never run.
    for (const mode of RESET_MODES) {
      const ordered = await history();
      const args = resetArgs(mode.id, ordered[1] as string);
      git(...args);
      assert.equal(git('rev-parse', 'HEAD').trim(), ordered[1], `${mode.id} moved HEAD`);
    }
  });

  it('shows the difference between --keep and --hard that the consequence text claims', async () => {
    // `--keep` says it "refuses rather than discard uncommitted changes to affected files".
    // Asserted against git rather than trusted, since that sentence is ours, not the specification's.
    const ordered = await history();
    write('c5.txt', 'edited\n');
    assert.throws(() => git(...resetArgs('keep', ordered[1] as string)),
      'refuses when the dirty file is inside the range');

    // And leaves an unrelated dirty file alone.
    git('checkout', '--', 'c5.txt');
    write('c1.txt', 'edited\n');
    git(...resetArgs('keep', ordered[1] as string));
    assert.match(git('status', '--porcelain').trim(), /c1\.txt/, 'the unrelated change survives');
  });
});

/**
 * IT-RWR-004 — Drop and Squash act on the branch's own line, never on what a merge brought in.
 *
 * @covers REQ-RWR-004
 *
 * The history: `main A - B - M - C - D` (M merges B and S2), `side A - S1 - S2`, dated so that
 * `rev-list HEAD` lists D C M S2 S1 B A. Read from that order, C, M, S2 look unbroken, and Drop would run
 * `rebase --onto S2^ C`: B, never selected and named nowhere, would leave the branch; M alone would take S1 and S2
 * too. So a merge in the selection is refused by name, a commit that came in through one is not an
 * unbroken run, and a run of the branch's own commits still drops, its count named as the commits gone.
 */
describe('IT-RWR-004 — Drop and Squash refuse a merge and what it brought in, and name what they remove', function () {
  this.timeout(60_000);
  const by: Record<string, string> = {};
  const commit = (name: string, at: number): void => {
    write(`${name}.txt`, `${name}\n`);
    git('add', '--', `${name}.txt`);
    gitWithEnv({ GIT_AUTHOR_DATE: `@${at} +0000`, GIT_COMMITTER_DATE: `@${at} +0000` }, 'commit', '-q', '--no-gpg-sign', '-m', name);
    by[name] = git('rev-parse', 'HEAD').trim();
  };
  const subjects = (): string[] => git('log', '--format=%s').split('\n').filter(Boolean);
  let said: string[] = [];
  let answer: (text: string, items: string[]) => string | undefined = () => undefined;

  beforeEach(async () => {
    await reset();
    const start = git('rev-parse', 'HEAD').trim();
    // Not on main, which the rewrite guard protects.
    git('checkout', '-q', '-b', 'work');
    commit('A', 2_000_000_000);
    git('checkout', '-q', '-b', 'side');
    commit('S1', 2_000_003_000);
    commit('S2', 2_000_004_000);
    git('checkout', '-q', '-');
    commit('B', 2_000_002_000);
    gitWithEnv({ GIT_AUTHOR_DATE: '@2000005000 +0000', GIT_COMMITTER_DATE: '@2000005000 +0000' }, 'merge', '-q', '--no-ff', '--no-gpg-sign', '-m', 'M', 'side');
    by.M = git('rev-parse', 'HEAD').trim();
    commit('C', 2_000_006_000);
    commit('D', 2_000_007_000);
    git('branch', '-q', '-D', 'side');
    // The control: date order interleaves the sides, which is what made C, M, S2 look unbroken.
    const order = git('rev-list', `${start}..HEAD`).split('\n').filter(Boolean).map((hash) => Object.keys(by).find((name) => by[name] === hash));
    assert.deepEqual(order, ['D', 'C', 'M', 'S2', 'S1', 'B', 'A']);
    said = [];
    answer = () => undefined;
    await (await api()).repositories.rescan();
  });

  afterEach(() => {
    try { git('checkout', '-q', '--force', 'main'); } catch { /* already there */ }
    try { git('branch', '-q', '-D', 'work'); } catch { /* not made */ }
  });

  const run = async (command: string, names: string[]): Promise<void> => {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { showWarningMessage: window.showWarningMessage, showInformationMessage: window.showInformationMessage, showInputBox: window.showInputBox };
    Object.assign(window, {
      showWarningMessage: async (text: string, ...rest: unknown[]) => { said.push(text); return answer(text, rest.filter((item): item is string => typeof item === 'string')); },
      showInformationMessage: async (text: string) => { said.push(text); return undefined; },
      showInputBox: async () => 'squashed',
    });
    try {
      await vscode.commands.executeCommand(command, ...names.map((name) => by[name]));
    } finally {
      Object.assign(window, saved);
    }
  };
  const before = ['D', 'C', 'M', 'S2', 'S1', 'B', 'A'];
  const unchanged = (): void => assert.deepEqual(subjects().slice(0, 7), before, `the history changed: ${JSON.stringify(said)}`);

  it('refuses C, M, S2 by naming the merge, and B stays (on main B left the branch)', async () => {
    await run('gongjubao.dropCommits', ['C', 'M', 'S2']);
    unchanged();
    assert.ok(said.some((text) => text.startsWith(`Drop Commits cannot remove the merge ${by.M?.slice(0, 8)}`)), JSON.stringify(said));
  });

  it('refuses the merge alone (on main S1 and S2 went with it)', async () => {
    await run('gongjubao.dropCommits', ['M']);
    unchanged();
  });

  it('refuses a commit that came in through the merge', async () => {
    await run('gongjubao.dropCommits', ['S2']);
    unchanged();
    assert.ok(said.some((text) => text.startsWith('Drop Commits can remove a single commit or an unbroken run of the branch\'s own commits.')), JSON.stringify(said));
  });

  it('drops C and D, names 2 commits, and removes exactly those', async () => {
    answer = (text, items) => (text.startsWith('Do you want to drop') ? items.find((item) => item === 'Drop Commits') : undefined);
    await run('gongjubao.dropCommits', ['D', 'C']);
    assert.deepEqual(subjects().slice(0, 5), ['M', 'S2', 'S1', 'B', 'A'], JSON.stringify(said));
    assert.ok(said.includes('Do you want to drop 2 commits from the work branch?'), JSON.stringify(said));
  });

  it('counts a hash passed twice once, in Drop and in Squash', async () => {
    answer = (text, items) => (text.startsWith('Do you want to drop') ? items.find((item) => item === 'Drop Commits') : undefined);
    await run('gongjubao.dropCommits', ['D', 'D']);
    assert.deepEqual(subjects().slice(0, 2), ['C', 'M'], JSON.stringify(said));
    assert.ok(said.includes('Do you want to drop 1 commit from the work branch?'), JSON.stringify(said));
    assert.ok(said.some((text) => text.startsWith('Dropped 1 commit.')), JSON.stringify(said));
    said = [];
    await run('gongjubao.squashCommits', ['C', 'C', 'M']);
    // The merge is named, as Drop names it, whatever the duplicate.
    assert.ok(said.includes(`Commit ${by.M?.slice(0, 8)} has 2 parents`), JSON.stringify(said));
  });

  it('squashes C and D with rebase.updateRefs on, leaving a branch at a replayed commit where it was', async () => {
    commit('E', 2_000_008_000);
    commit('F', 2_000_009_000);
    git('branch', '-q', '-f', 'other', by.E as string);
    git('config', 'rebase.updateRefs', 'true');
    try {
      await run('gongjubao.squashCommits', ['C', 'D', 'C']);
      assert.deepEqual(subjects().slice(0, 4), ['F', 'E', 'squashed', 'M'], JSON.stringify(said));
      assert.ok(said.some((text) => text.startsWith('Squash Commits: 2 commits became one.')), JSON.stringify(said));
      assert.equal(git('rev-parse', 'other').trim(), by.E, 'other moved with the replay');
    } finally {
      git('config', '--unset', 'rebase.updateRefs');
      git('branch', '-q', '-D', 'other');
    }
  });

  it('refuses to squash S2 and S1, which date order shows side by side', async () => {
    await run('gongjubao.squashCommits', ['S2', 'S1']);
    unchanged();
    assert.ok(said.some((text) => text.startsWith('Squash and Fixup combine commits that are next to each other on the branch\'s own line.')), JSON.stringify(said));
  });
});
