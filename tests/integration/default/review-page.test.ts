import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, hideChanges, reset, git, root, waitFor, write, cancellingPages, editorFor } from '../support/harness';
import { oneStepPlan } from '../../../src/core/review/plan';
import type { GitExecutor } from '../../../src/git/executor';
import { DiffProvider } from '../../../src/diff/content';

/**
 * Review mode's page in a real host: with `gongjubao.reviewMode` at `some`, a
 * commit opens the review page and runs nothing until it is answered; closing the page is Cancel.
 * At `none` (the default) the same commit runs with no page. What the page shows and its keys are
 * tier 3's (E2E-RVW-006).
 *
 * @covers REQ-RVW-006
 */
describe('IT-RVW-006 — the review page holds a reviewed command until it is answered', function () {
  this.timeout(60_000);
  const setting = () => vscode.workspace.getConfiguration('gongjubao');
  const reviewTabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('gongjubao.review'));

  beforeEach(async () => reset());
  afterEach(async () => {
    await setting().update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
    await reset();
  });

  const commit = async () => (await api()).repositories.git.run(
    ['commit', '--allow-empty', '--no-gpg-sign', '-m', 'reviewed'], { cwd: root(), intent: 'mutate' });

  it('runs at none, the default, with no page (the control)', async () => {
    const before = git('rev-parse', 'HEAD').trim();
    const result = await commit();
    assert.equal(result.exitCode, 0, result.stderr);
    assert.notEqual(git('rev-parse', 'HEAD').trim(), before);
    assert.equal(reviewTabs().length, 0);
  });

  it('opens the page at some, runs nothing while it is open, and nothing when it is closed', async () => {
    await setting().update('reviewMode', 'some', vscode.ConfigurationTarget.Global);
    const before = git('rev-parse', 'HEAD').trim();
    const running = commit();
    await waitFor(async () => reviewTabs().length === 1, 'the review page to open');
    assert.equal(reviewTabs()[0]?.label, 'Review: Commit');
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'nothing ran while the page was open');
    await vscode.window.tabGroups.close(reviewTabs());
    const result = await running;
    assert.equal(result.cancelled, true);
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'closing the page ran nothing');
  });

  it('refuses a plan already on a page: one page, the second review is a cancel', async () => {
    await setting().update('reviewMode', 'some', vscode.ConfigurationTarget.Global);
    const executor = (await api()).repositories.git as unknown as GitExecutor;
    const plan = oneStepPlan({
      id: 'the-same-plan', executable: 'git', argv: ['commit', '--allow-empty', '-m', 'twice'], cwd: root(),
      repository: { root: root(), label: 'workspace' },
    });
    const first = executor.review(plan);
    await waitFor(async () => reviewTabs().length === 1, 'the review page to open');
    assert.equal(await executor.review(plan), 'cancel');
    assert.equal(reviewTabs().length, 1, 'no second page for the same plan');
    await vscode.window.tabGroups.close(reviewTabs());
    assert.equal(await first, 'cancel');
  });

  it('Cancel on the page of Update Project is said as a cancel, never as "Update Failed"', async () => {
    await setting().update('reviewMode', 'some', vscode.ConfigurationTarget.Global);
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warn: window.showWarningMessage, info: window.showInformationMessage, error: window.showErrorMessage };
    const said: string[] = [];
    const record = async (text: string) => { said.push(text); return undefined; };
    Object.assign(window, { showWarningMessage: record, showInformationMessage: record, showErrorMessage: record });
    try {
      const updating = vscode.commands.executeCommand('gongjubao.updateProject');
      await waitFor(async () => reviewTabs().length === 1, 'the review page to open');
      await vscode.window.tabGroups.close(reviewTabs());
      await updating;
    } finally {
      Object.assign(window, { showWarningMessage: saved.warn, showInformationMessage: saved.info, showErrorMessage: saved.error });
    }
    assert.deepEqual(said, ['Update Project was cancelled.']);
  });

  it('Cancel on the page of a stage at all says nothing and stages nothing', async () => {
    await setting().update('reviewMode', 'all', vscode.ConfigurationTarget.Global);
    write('cancelled.txt', 'new\n');
    const { changes } = await api();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warn: window.showWarningMessage, info: window.showInformationMessage, error: window.showErrorMessage };
    const said: string[] = [];
    const record = async (text: string) => { said.push(text); return undefined; };
    Object.assign(window, { showWarningMessage: record, showInformationMessage: record, showErrorMessage: record });
    try {
      const staging = (changes as unknown as { stage(paths: readonly string[]): Promise<void> }).stage(['cancelled.txt']);
      await waitFor(async () => reviewTabs().length === 1, 'the review page to open (the control: the stage was reviewed)');
      await vscode.window.tabGroups.close(reviewTabs());
      await staging;
    } finally {
      Object.assign(window, { showWarningMessage: saved.warn, showInformationMessage: saved.info, showErrorMessage: saved.error });
    }
    assert.equal(git('diff', '--cached', '--name-only').trim(), '', 'nothing was staged');
    assert.deepEqual(said, [], 'a cancel is not an error');
  });

  // The single-command writes. Each case cancels one page and approves the others
  // (the reviewer seam), and the page it cancels is shown to have been reached (the control).
  const check = (argv: readonly string[]) => argv[0] === 'apply' && argv.includes('--check');
  const apply = (argv: readonly string[]) => argv[0] === 'apply' && !argv.includes('--check');
  const content = (path: string) => readFileSync(join(root(), path), 'utf8');
  /** A commit that changes one line of `subject.txt`, and its hash. */
  const commitAChange = (): string => {
    write('subject.txt', 'before\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'first');
    write('subject.txt', 'after\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'second');
    return git('rev-parse', 'HEAD').trim();
  };

  for (const [name, cancel, asked] of [['its check', check, []], ['the apply itself', apply, ['Revert the changes']]] as const) {
    it(`Revert File: Cancel on ${name}'s page says nothing and changes nothing`, async () => {
      const hash = commitAChange();
      await (await api()).repositories.rescan();
      const { pages, said } = await cancellingPages(cancel, () => vscode.commands.executeCommand('gongjubao.revertFile', hash, 'subject.txt'), 'Revert');
      assert.ok(pages.some((page) => cancel(page.split(' '))), `the page was reached: ${JSON.stringify(pages)}`);
      assert.equal(content('subject.txt'), 'after\n');
      assert.deepEqual(said.map((text) => text.slice(0, 18)), asked, JSON.stringify(said));
    });

    it(`History, Revert Change: Cancel on ${name}'s page says nothing and changes nothing`, async () => {
      const extension = await api();
      commitAChange();
      await extension.repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.showHistory', vscode.Uri.file(join(root(), 'subject.txt')));
      const hash = extension.history.rows().find((row) => row.hash !== '')?.hash ?? '';
      // The question is then in the popup, which `cancellingPages` answers.
      await hideChanges();
      const { pages, said } = await cancellingPages(cancel, () => extension.history.receive({ kind: 'action', action: 'revertChange', hash }), 'Revert');
      assert.ok(pages.some((page) => cancel(page.split(' '))), `the page was reached: ${JSON.stringify(pages)}`);
      assert.equal(content('subject.txt'), 'after\n');
      // The Log's Revert File's confirmation, from the same implementation.
      assert.deepEqual(said.map((text) => text.slice(0, 18)), asked, JSON.stringify(said));
    });
  }

  it('Revert This Hunk: Cancel on the apply\'s page says nothing more and changes nothing', async () => {
    const lines = Array.from({ length: 20 }, (_, index) => `line ${index}`);
    write('hunk.txt', `${lines.join('\n')}\n`);
    git('add', 'hunk.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'a file to revert a hunk of');
    const base = git('rev-parse', 'HEAD').trim();
    const edited = [...lines];
    edited[10] = 'CHANGED';
    write('hunk.txt', `${edited.join('\n')}\n`);
    git('commit', '-q', '--no-gpg-sign', '-am', 'a change');
    const changed = git('rev-parse', 'HEAD').trim();
    await (await api()).repositories.rescan();
    const right = DiffProvider.uriFor({ repositoryRoot: root(), path: 'hunk.txt', revision: { kind: 'commit', rev: changed } });
    await vscode.workspace.openTextDocument(right);
    await vscode.commands.executeCommand('vscode.diff',
      DiffProvider.uriFor({ repositoryRoot: root(), path: 'hunk.txt', revision: { kind: 'commit', rev: base } }), right, 'hunk.txt');
    const editor = await editorFor(right);
    editor.selection = new vscode.Selection(10, 0, 10, 0);
    const { pages, said } = await cancellingPages(apply, () => vscode.commands.executeCommand('gongjubao.revertHunk'), 'Revert');
    assert.ok(pages.some((page) => apply(page.split(' '))), `the page was reached: ${JSON.stringify(pages)}; said ${JSON.stringify(said)}`);
    assert.equal(content('hunk.txt'), `${edited.join('\n')}\n`);
    assert.deepEqual(said.map((text) => text.slice(0, 16)), ['Revert this hunk'], JSON.stringify(said));
  });

  it('Get Version: Cancel on its page says nothing more and changes nothing', async () => {
    const hash = commitAChange();
    write('subject.txt', 'mine\n');
    await (await api()).repositories.rescan();
    const { pages, said } = await cancellingPages((argv) => argv[0] === 'restore',
      () => vscode.commands.executeCommand('gongjubao.getVersion', git('rev-parse', `${hash}~1`).trim(), 'subject.txt'), 'Overwrite');
    assert.equal(pages.length, 1, JSON.stringify(pages));
    assert.equal(content('subject.txt'), 'mine\n');
    assert.equal(said.length, 1, `only the question: ${JSON.stringify(said)}`);
  });

  /** Three separate changes in one file, as VS Code's quick diff describes them; one is staged. */
  const lineChange = (line: number) => ({ originalStartLineNumber: line, originalEndLineNumber: line, modifiedStartLineNumber: line, modifiedEndLineNumber: line });
  for (const [command, answer] of [['gongjubao.stageChange', undefined], ['gongjubao.unstageChange', undefined], ['gongjubao.rollbackChange', 'Rollback']] as const) {
    it(`${command.split('.')[1]}: Cancel on its page says nothing more and changes nothing`, async () => {
      const lines = Array.from({ length: 9 }, (_, i) => `line ${i + 1}`);
      write('three.txt', `${lines.join('\n')}\n`);
      git('add', '--', 'three.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'three');
      const changed = [...lines];
      changed[1] = 'line 2 CHANGED';
      changed[7] = 'line 8 CHANGED';
      write('three.txt', `${changed.join('\n')}\n`);
      if (command === 'gongjubao.unstageChange') git('add', '--', 'three.txt');
      await (await api()).repositories.rescan();
      const index = git('show', ':three.txt');
      const { pages, said } = await cancellingPages(apply,
        () => vscode.commands.executeCommand(command, vscode.Uri.file(join(root(), 'three.txt')), [lineChange(2), lineChange(8)], 0), answer);
      assert.equal(pages.length, 1, JSON.stringify(pages));
      assert.equal(git('show', ':three.txt'), index, 'the index is unchanged');
      assert.equal(content('three.txt'), `${changed.join('\n')}\n`, 'the file is unchanged');
      assert.equal(said.length, answer ? 1 : 0, `only the question, if any: ${JSON.stringify(said)}`);
    });
  }

  it('Continue from the operation menu: Cancel on its page says nothing and leaves the cherry-pick', async () => {
    write('clash.txt', 'base\n');
    git('add', '--', 'clash.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-b', 'clash');
    write('clash.txt', 'theirs\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
    git('checkout', '-q', '-');
    write('clash.txt', 'mine\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'mine');
    try {
      git('cherry-pick', 'clash');
    } catch {
      // The conflict this case needs.
    }
    write('clash.txt', 'resolved\n');
    git('add', '--', 'clash.txt');
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.some((each) => (each.state as { operation?: string }).operation === 'cherry-pick'), 'the cherry-pick in progress');
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    window.showQuickPick = async (items: Array<{ action: string }>) => (await items).find((item) => item.action === 'continue');
    try {
      const { pages, said } = await cancellingPages((argv) => argv[0] === 'cherry-pick', () => vscode.commands.executeCommand('gongjubao.showOperationActions'));
      assert.deepEqual(pages, ['cherry-pick --continue'], JSON.stringify(pages));
      assert.deepEqual(said, []);
      assert.ok(git('rev-parse', '-q', '--verify', 'CHERRY_PICK_HEAD').trim() !== '', 'still cherry-picking');
    } finally {
      window.showQuickPick = pick;
      git('cherry-pick', '--abort');
      git('branch', '-D', 'clash');
    }
  });
});
