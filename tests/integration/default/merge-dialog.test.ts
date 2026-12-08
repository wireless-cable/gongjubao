import * as assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, subcommandOf, write } from '../support/harness';

/**
 * IT-APL-001 — the Merge dialog runs the options that were picked, and each one does what it says.
 *
 * @covers REQ-APL-001, REQ-APL-002
 *
 * Reached as the user reaches it from a branch row or a ref chip: `gongjubao.mergeIntoCurrent` on a
 * branch, the *Add Merge Options* pick answered by the test. Two things are asserted per option: the
 * Git console's record (`repositories.git.observe`) has its flag, which is REQ-APL-001's acceptance,
 * and the repository shows the flag's effect, so a flag that reached git but meant something else
 * would still fail. `UT-APL-001` holds the argv builder alone; this holds that the command uses it.
 *
 * REQ-APL-002 through the same command: a branch that HEAD already contains is said to be merged, no
 * `git merge` runs and the options are never asked for. `IT-APL-002` tests git's probe, not this path.
 */
describe('IT-APL-001 — the Merge dialog runs the options that were picked', function () {
  this.timeout(60_000);

  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = {
    pick: window.showQuickPick, input: window.showInputBox, info: window.showInformationMessage,
    warn: window.showWarningMessage, error: window.showErrorMessage,
  };
  let said: string[];
  let picks: number;
  let merges: (readonly string[])[];
  let observer: { dispose(): void } | undefined;
  let hooks: string | undefined;
  let start = '';

  const head = () => git('rev-parse', 'HEAD').trim();
  const parents = () => git('rev-list', '--parents', '-n', '1', 'HEAD').trim().split(' ').length - 1;
  const mergeHead = () => existsSync(join(root(), '.git', 'MERGE_HEAD'));

  /** The options pick answers `ids`; Escape when `ids` is undefined. */
  const choose = (ids: readonly string[] | undefined) => {
    window.showQuickPick = async (items: readonly { id: string }[]) => {
      picks += 1;
      return ids === undefined ? undefined : (await items).filter((item) => ids.includes(item.id));
    };
  };

  /** A `feature` branch one commit above the seed; with `diverge`, main has its own commit too. */
  const feature = (diverge: boolean) => {
    git('checkout', '-qb', 'feature');
    write('feature.txt', 'from feature\n');
    git('add', 'feature.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'feature work');
    git('checkout', '-q', 'main');
    if (!diverge) return;
    write('main.txt', 'from main\n');
    git('add', 'main.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'main work');
  };

  const mergeIntoCurrent = async (name: string) => {
    await (await api()).repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.mergeIntoCurrent', { name, kind: 'localBranch', root: root() });
  };

  /** The one `git merge` the command ran, as the Git console records it. */
  const ranMerge = (): readonly string[] => {
    assert.equal(merges.length, 1, `exactly one git merge: ${JSON.stringify(merges)}`);
    const args = merges[0] as readonly string[];
    return args.slice(args.indexOf('merge'));
  };

  beforeEach(async () => {
    await reset();
    start = head();
    said = [];
    picks = 0;
    merges = [];
    window.showInputBox = async () => undefined;
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    window.showWarningMessage = async (text: string) => { said.push(text); return undefined; };
    window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
    observer = (await api()).repositories.git.observe((record) => {
      if (record.cwd === root() && subcommandOf(record.args) === 'merge') merges.push(record.args);
    });
  });

  afterEach(async () => {
    observer?.dispose();
    Object.assign(window, {
      showQuickPick: saved.pick, showInputBox: saved.input, showInformationMessage: saved.info,
      showWarningMessage: saved.warn, showErrorMessage: saved.error,
    });
    if (hooks) {
      git('config', '--unset', 'core.hooksPath');
      rmSync(hooks, { recursive: true, force: true });
      hooks = undefined;
    }
    // Back to the seed by hash: after the unrelated-histories case main has two roots, and `reset()` takes the
    // first root it lists as the seed, which left main on the orphan commit for every suite after this one.
    git('checkout', '-qf', 'main');
    git('reset', '-q', '--hard', start);
    for (const branch of ['feature', 'stranger']) {
      if (git('branch', '--list', branch).trim()) git('branch', '-D', branch);
    }
    await reset();
  });

  it('with no option picked, merges as plain `git merge` does', async () => {
    feature(true);
    choose([]);
    await mergeIntoCurrent('feature');
    assert.deepEqual([...ranMerge()], ['merge', '--end-of-options', 'feature']);
    assert.equal(parents(), 2, 'diverged histories are joined by a merge commit');
  });

  it('Create a merge commit even if it can be fast-forwarded: --no-ff', async () => {
    feature(false);
    choose(['noFf']);
    await mergeIntoCurrent('feature');
    assert.ok(ranMerge().includes('--no-ff'));
    assert.equal(parents(), 2, 'a fast-forward would have left HEAD at feature, with one parent');
  });

  it('Merge only if it can be fast-forwarded: --ff-only refuses diverged histories', async () => {
    feature(true);
    const before = head();
    choose(['ffOnly']);
    await mergeIntoCurrent('feature');
    assert.ok(ranMerge().includes('--ff-only'));
    assert.equal(head(), before, 'nothing was merged');
  });

  it('Create a single commit for all merged changes: --squash stages, and commits nothing', async () => {
    feature(true);
    const before = head();
    choose(['squash']);
    await mergeIntoCurrent('feature');
    assert.ok(ranMerge().includes('--squash'));
    assert.equal(head(), before);
    assert.equal(git('diff', '--cached', '--name-only').trim(), 'feature.txt');
    assert.equal(mergeHead(), false, 'a squash leaves no merge in progress');
  });

  it('Specify a message for the merge commit: asks for it, and -m carries it', async () => {
    feature(true);
    choose(['message']);
    window.showInputBox = async () => 'merged by IT-APL-001';
    await mergeIntoCurrent('feature');
    const args = ranMerge();
    assert.equal(args[args.indexOf('-m') + 1], 'merged by IT-APL-001');
    assert.equal(git('log', '-1', '--format=%s').trim(), 'merged by IT-APL-001');
  });

  it('runs no merge when the message is not given (Escape) — the control', async () => {
    feature(true);
    const before = head();
    choose(['message']);
    await mergeIntoCurrent('feature');
    assert.deepEqual(merges, []);
    assert.equal(head(), before);
  });

  it('Do not commit the merge result: --no-commit leaves the merge in progress', async () => {
    feature(true);
    const before = head();
    choose(['noCommit']);
    await mergeIntoCurrent('feature');
    assert.ok(ranMerge().includes('--no-commit'));
    assert.equal(head(), before);
    assert.equal(mergeHead(), true);
  });

  it('Bypass the pre-merge and commit message hooks: --no-verify merges past a refusing hook', async () => {
    feature(true);
    hooks = mkdtempSync(join(tmpdir(), 'gongjubao-apl-001-'));
    writeFileSync(join(hooks, 'pre-merge-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    git('config', 'core.hooksPath', hooks);
    const before = head();

    // The control: without the option the hook stops the merge, so the hook is really in force.
    choose([]);
    await mergeIntoCurrent('feature');
    assert.equal(head(), before, 'the hook refused the merge');
    git('reset', '-q', '--hard');
    merges = [];

    choose(['noVerify']);
    await mergeIntoCurrent('feature');
    assert.ok(ranMerge().includes('--no-verify'));
    assert.equal(parents(), 2, 'merged in spite of the hook');
  });

  it('Allow merging histories that do not share a common ancestor: --allow-unrelated-histories', async () => {
    git('checkout', '-q', '--orphan', 'stranger');
    git('rm', '-rqf', '.');
    write('stranger.txt', 'unrelated\n');
    git('add', 'stranger.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'unrelated root');
    git('checkout', '-qf', 'main');
    const before = head();

    // The control: git refuses unrelated histories unless asked.
    choose([]);
    await mergeIntoCurrent('stranger');
    assert.equal(head(), before, 'refused without the option');
    merges = [];

    choose(['allowUnrelated']);
    await mergeIntoCurrent('stranger');
    assert.ok(ranMerge().includes('--allow-unrelated-histories'));
    assert.equal(parents(), 2);
  });

  it('refuses options that contradict each other, and runs no merge', async () => {
    feature(true);
    const before = head();
    choose(['noFf', 'ffOnly']);
    await mergeIntoCurrent('feature');
    assert.deepEqual(merges, []);
    assert.equal(head(), before);
    assert.match(said.join('\n'), /contradict each other/);
  });

  it('runs no merge when the options are dismissed (Escape)', async () => {
    feature(true);
    const before = head();
    choose(undefined);
    await mergeIntoCurrent('feature');
    assert.equal(picks, 1, 'the options were asked for');
    assert.deepEqual(merges, []);
    assert.equal(head(), before);
  });

  it('REQ-APL-002: says a branch HEAD already contains is merged, and runs no merge', async () => {
    git('branch', 'feature');
    const before = head();
    choose([]);
    await mergeIntoCurrent('feature');
    assert.deepEqual(merges, [], 'no git merge was started');
    assert.equal(picks, 0, 'no options are asked for a merge that would do nothing');
    assert.equal(head(), before);
    assert.match(said.join('\n'), /Branch 'feature' is already merged/);
  });
});
