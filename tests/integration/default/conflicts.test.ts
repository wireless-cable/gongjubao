import * as assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, git, root, statusOf, waitFor } from '../support/harness';
import { parseStatus } from '../../../src/core/repository/status';
import { entriesFor } from '../../../src/core/changes/from-status';
import { conflictKind, conflictLabel, actionsFor, resolveArgs } from '../../../src/core/conflicts/types';
import { sidesFor } from '../../../src/core/conflicts/sides';
import { canContinue } from '../../../src/core/conflicts/framing';

/**
 * Conflicts, produced by real git.
 *
 * @covers REQ-CNF-001
 * @covers REQ-CNF-002
 * @covers REQ-CNF-003
 * @covers REQ-CNF-004
 * @covers REQ-CNF-031
 *
 * Every conflict here is made by an actual merge or rebase rather than by a hand-written
 * status line, because the codes are the whole subject: `UU` versus `AA` versus `DU` is what
 * decides whether a three-way merge is even meaningful.
 */
describe('IT-CNF-001 — conflicts, their types, and which side is which', function () {
  this.timeout(60_000);

  const status = () => parseStatus(git('status', '--porcelain=v2', '-z').split('\0').filter(Boolean));

  /**
   * `entriesFor` takes the full `PathResolver`, but only calls `filterOwnPaths` — the rest of
   * that interface answers questions about nested repositories, and this fixture has none.
   * Cast rather than stubbed seven unused methods, which would be seven chances to describe
   * behaviour this test does not exercise.
   */
  const resolver = {
    filterOwnPaths: (_repository: string, paths: string[]) => paths,
  } as unknown as Parameters<typeof entriesFor>[2];

  const rows = () => entriesFor('', status(), resolver);

  /**
   * Abort whatever is in progress **and** remove the branches this suite creates.
   *
   * The first version only aborted, and `reset()` does not delete branches — so the second
   * test failed with `fatal: a branch named 'other' already exists`, and so did an unrelated
   * suite that ran afterwards. Cleanup has to be complete as well as tolerant: leaving state
   * behind is how one test's fixture becomes another test's mystery.
   */
  const quietly = (...args: string[]): void => {
    try {
      git(...args);
    } catch {
      // Nothing of that kind to undo, which is the normal case.
    }
  };

  afterEach(() => {
    quietly('merge', '--abort');
    quietly('rebase', '--abort');
    quietly('cherry-pick', '--abort');
    quietly('checkout', '-q', '--force', 'main');
    for (const branch of ['other', 'feature']) quietly('branch', '-D', branch);
  });

  /** A merge that conflicts in four different ways at once. */
  const fourWayConflict = async (): Promise<void> => {
    await reset();
    write('both.txt', 'base\n');
    write('theyKeep.txt', 'base\n');
    write('weKeep.txt', 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');

    git('checkout', '-q', '-b', 'other');
    write('both.txt', 'other\n');
    write('added.txt', 'from other\n');
    write('theyKeep.txt', 'other changed it\n');
    git('rm', '-q', '-f', 'weKeep.txt');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'other');

    git('checkout', '-q', 'main');
    write('both.txt', 'mine\n');
    write('added.txt', 'from main\n');
    write('weKeep.txt', 'we changed it\n');
    git('rm', '-q', '-f', 'theyKeep.txt');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'mine');

    try {
      git('merge', 'other');
    } catch {
      // Conflicting is the point.
    }
  };

  it('lists each conflicted file exactly once', async () => {
    // REQ-CNF-001's acceptance: "A merge conflicting in three files lists exactly those
    // three." Both sides of an unmerged entry read `unmerged`, so the ordinary two-sided
    // rule listed every conflict twice before this package.
    await fourWayConflict();
    const conflicted = rows().filter((row) => row.status === 'conflicted');
    assert.equal(conflicted.length, new Set(conflicted.map((row) => row.path)).size,
      'no path appears twice');
    assert.equal(conflicted.length, 4);
  });

  it('names each conflict type from git\'s own code', async () => {
    await fourWayConflict();
    const byPath = new Map(rows().filter((row) => row.conflict).map((row) => [row.path, row.conflict as string]));

    assert.equal(conflictLabel(byPath.get('both.txt') as string), 'both modified');
    assert.equal(conflictLabel(byPath.get('added.txt') as string), 'both added');
    // We deleted theyKeep.txt on main; they changed it.
    assert.equal(conflictLabel(byPath.get('theyKeep.txt') as string), 'deleted by you');
    assert.equal(conflictLabel(byPath.get('weKeep.txt') as string), 'deleted by them');
  });

  it('offers a text merge only where there is text on both sides', async () => {
    await fourWayConflict();
    const byPath = new Map(rows().filter((row) => row.conflict).map((row) => [row.path, row.conflict as string]));
    const merge = (path: string) => actionsFor(conflictKind(byPath.get(path) as string)).merge;

    assert.equal(merge('both.txt'), 'Merge', 'the control: an ordinary content conflict');
    assert.equal(merge('added.txt'), null);
    assert.equal(merge('theyKeep.txt'), null, 'a delete/modify has no third pane to show');
    assert.equal(merge('weKeep.txt'), null);
  });

  it('resolves a multi-selection by taking one side wholesale', async () => {
    // REQ-CNF-003's acceptance: "Accept Theirs on five files stages all five with the
    // incoming content."
    await fourWayConflict();
    for (const args of resolveArgs('both-modified', 'theirs', ['both.txt', 'added.txt'])) {
      git(...args);
    }
    assert.equal(readFileSync(join(root(), 'both.txt'), 'utf8'), 'other\n');
    assert.equal(readFileSync(join(root(), 'added.txt'), 'utf8'), 'from other\n');

    const still = rows().filter((row) => row.status === 'conflicted').map((row) => row.path);
    assert.ok(!still.includes('both.txt'), 'staging the resolution clears the conflict');
    assert.ok(!still.includes('added.txt'));
  });

  it('removes rather than checks out the side that deleted the file', async () => {
    // Measured: `git checkout --ours` on a `DU` path is
    // `error: path '<p>' does not have our version`, so the deleting side has nothing to take
    // and `git rm` is the only way to accept it.
    await fourWayConflict();
    assert.throws(() => git('checkout', '--ours', '--', 'theyKeep.txt'),
      'the control: checkout really does refuse here');

    for (const args of resolveArgs('deleted-by-you', 'yours', ['theyKeep.txt'])) git(...args);
    assert.ok(!existsSync(join(root(), 'theyKeep.txt')), 'keeping our deletion removes the file');
  });

  it('gates Continue on there being nothing unresolved', async () => {
    // REQ-CNF-031's acceptance: "With two of three files resolved, Continue is disabled and
    // says '1 unresolved file'."
    await fourWayConflict();
    assert.equal(canContinue(rows().filter((row) => row.status === 'conflicted').length), false);

    for (const args of resolveArgs('both-modified', 'theirs', ['both.txt', 'added.txt'])) git(...args);
    for (const args of resolveArgs('deleted-by-you', 'yours', ['theyKeep.txt'])) git(...args);
    assert.equal(canContinue(rows().filter((row) => row.status === 'conflicted').length), false,
      'one is still unresolved');

    for (const args of resolveArgs('deleted-by-them', 'yours', ['weKeep.txt'])) git(...args);
    assert.equal(canContinue(rows().filter((row) => row.status === 'conflicted').length), true);
  });

  it('names main as Yours and feature as Theirs during a rebase', async () => {
    // REQ-CNF-004's acceptance, against a real rebase — the case the requirement calls "the
    // most common source of a user resolving a conflict backwards".
    await reset();
    write('f.txt', 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-b', 'feature');
    write('f.txt', 'feature\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'feature work');
    git('checkout', '-q', 'main');
    write('f.txt', 'main\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'main work');
    git('checkout', '-q', 'feature');
    try {
      git('rebase', 'main');
    } catch {
      // Conflicting is the point.
    }

    const gitDir = join(root(), '.git');
    const read = (relative: string) => {
      const path = join(gitDir, relative);
      return existsSync(path) ? readFileSync(path, 'utf8').trim() : null;
    };

    assert.throws(() => git('symbolic-ref', 'HEAD'),
      'the control: HEAD is detached, so "the branch I am on" is not even available');

    const sides = sidesFor({
      operation: 'rebase',
      branch: null,
      rebaseHeadName: read('rebase-merge/head-name'),
      rebaseOnto: 'main',
      incoming: null,
    });
    assert.equal(sides.yours, 'main');
    assert.equal(sides.theirs, 'feature');

    // And git agrees: --ours really is main's content here.
    git('checkout', '--ours', '--', 'f.txt');
    assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), 'main\n',
      'git\'s --ours is the branch being rebased ONTO, not the one being rebased');
  });
});

/**
 * IT-CNF-030 (unstash case) — a conflicting Unstash names the stash in Resolve Conflicts.
 *
 * @covers REQ-CNF-030
 *
 * git leaves no marker for a conflicting `stash apply`, so the list opened with "Merge
 * conflicts detected. Resolve them before continuing." — the generic sentence the requirement
 * forbids. The control is a conflict the extension did not make, on another file: it keeps the
 * generic sentence, so the stash's wording cannot come from anywhere but the noted apply.
 */
describe('IT-CNF-030 — an unstash conflict names the stash', function () {
  this.timeout(60_000);

  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { pick: window.showQuickPick, warn: window.showWarningMessage };
  afterEach(async () => {
    Object.assign(window, { showQuickPick: saved.pick, showWarningMessage: saved.warn });
    // `reset` does not touch the stash list, and the stash suites start from an empty one.
    git('stash', 'clear');
    await reset();
  });

  /** A stash of `path` that conflicts with a commit made after it. */
  const stashThatConflicts = (path: string): void => {
    write(path, 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', `base ${path}`);
    write(path, 'stashed\n');
    git('stash', 'push', '-q', '-m', `work on ${path}`);
    write(path, 'committed\n');
    git('commit', '-q', '--no-gpg-sign', '-am', `moved ${path}`);
  };

  /** Open the merge view on `path` and read the document it renders. */
  const mergeViewHtml = async (path: string): Promise<string> => {
    const create = window.createWebviewPanel as typeof vscode.window.createWebviewPanel;
    let panel: vscode.WebviewPanel | undefined;
    window.createWebviewPanel = (...args: Parameters<typeof vscode.window.createWebviewPanel>) => (panel = create(...args));
    try {
      await vscode.commands.executeCommand('gongjubao.openMergeEditor', vscode.Uri.file(join(root(), path)));
    } finally {
      window.createWebviewPanel = create;
    }
    await waitFor(() => (panel?.webview.html ?? '') !== '', 'the merge view to render');
    const html = panel!.webview.html;
    // N7 (REQ-CNF-043): closing an unedited merge asks nothing.
    panel!.dispose();
    return html;
  };

  /** Open Resolve Conflicts and read its title and sentence, choosing nothing. */
  const framing = async (): Promise<{ title?: string; placeHolder?: string }> => {
    let seen: { title?: string; placeHolder?: string } = {};
    window.showQuickPick = async (_items: unknown, options: { title?: string; placeHolder?: string }) => {
      seen = options;
      return undefined;
    };
    await vscode.commands.executeCommand('gongjubao.resolveConflicts');
    return seen;
  };

  it('says "Conflicts during unstashing <the stash\'s commit>" after Unstash stops on a conflict', async () => {
    await reset();
    stashThatConflicts('u.txt');
    const { repositories } = await api();
    await repositories.rescan();

    const answers = [
      (items: { description?: string }[]) => items.find((item) => item.description === 'stash@{0}'),
      (items: { id?: string }[]) => items.find((item) => item.id === 'apply'),
      (items: { index?: boolean }[]) => items.find((item) => item.index === false),
    ];
    window.showQuickPick = async (items: unknown) => answers.shift()?.(await (items as Promise<never[]>));
    const warnings: string[] = [];
    window.showWarningMessage = async (text: string) => { warnings.push(text); return undefined; };
    await vscode.commands.executeCommand('gongjubao.showStash');

    assert.equal(answers.length, 0, 'the three Unstash choices were all asked');
    assert.equal(statusOf('u.txt'), 'UU', 'git left u.txt conflicted');
    assert.ok(git('stash', 'list').includes('work on u.txt'), 'and kept the stash');
    const seen = await framing();
    // The stash is named by its commit, which a later stash cannot shift, not by stash@{0}.
    const stashCommit = git('rev-parse', 'refs/stash').trim().slice(0, 12);
    assert.equal(seen.placeHolder, `Conflicts during unstashing ${stashCommit}`);
    assert.equal(seen.title, 'Unstash Merged with Conflicts');

    // The merge view's side headings say the same: the tree, then the stash.
    const html = await mergeViewHtml('u.txt');
    assert.ok(html.includes('Local changes') && html.includes('Changes from stash'), 'the unstash headings');
    assert.ok(html.includes('Theirs · Changes from stash'), 'the role first, then the stash');
  });

  it('forgets the stash once its conflict is resolved — a later one on the same file is not its', async () => {
    // The note matched by path alone, so this case read the old stash.
    await reset();
    stashThatConflicts('w.txt');
    const answers = [
      (items: { description?: string }[]) => items.find((item) => item.description === 'stash@{0}'),
      (items: { id?: string }[]) => items.find((item) => item.id === 'apply'),
      (items: { index?: boolean }[]) => items.find((item) => item.index === false),
    ];
    window.showQuickPick = async (items: unknown) => answers.shift()?.(await (items as Promise<never[]>));
    window.showWarningMessage = async () => undefined;
    await vscode.commands.executeCommand('gongjubao.showStash');
    assert.equal(statusOf('w.txt'), 'UU');

    write('w.txt', 'resolved\n');
    git('add', 'w.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'resolved w.txt');
    const { repositories } = await api();
    await repositories.rescan();
    write('w.txt', 'stashed again\n');
    git('stash', 'push', '-q', '-m', 'second');
    write('w.txt', 'moved again\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'moved w.txt again');
    try {
      git('stash', 'apply', '-q');
    } catch {
      // The conflict is the point.
    }
    await repositories.rescan();
    await waitFor(() => statusOf('w.txt') === 'UU', 'w.txt to be unmerged again');
    assert.equal((await framing()).placeHolder, 'Merge conflicts detected. Resolve them before continuing.');
  });

  it('keeps the generic sentence for a conflict the extension did not make — the control', async () => {
    await reset();
    stashThatConflicts('v.txt');
    try {
      git('stash', 'apply', '-q');
    } catch {
      // The conflict is the point.
    }
    await (await api()).repositories.rescan();
    await waitFor(() => statusOf('v.txt') === 'UU', 'v.txt to be unmerged');
    const seen = await framing();
    assert.equal(seen.placeHolder, 'Merge conflicts detected. Resolve them before continuing.');
  });
});
