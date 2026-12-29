import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { ChangesPage } from '../../../src/views/changes-page';
import { ticketFor, type Plan, type PlanStep } from '../../../src/core/review/plan';
import { api, hideChanges, quiesce, waitFor } from '../support/harness';

/**
 * IT-CMT-072 — a commit across several repositories says so before anything is written.
 *
 * @covers REQ-CMT-071
 *
 * The acceptance: the commit button or its adjacent summary reads as a multi-repository
 * action and names the repositories. The summary named them; the button read "Commit", and
 * `commitLabel` — "Commit to N Repositories" — had no caller. Declining
 * writes nothing.
 */
describe('IT-CMT-072 — a commit to several repositories is named as one, on its button too', function () {
  this.timeout(60_000);
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  const staged: Array<{ root: string; path: string }> = [];

  afterEach(async () => {
    for (const { root, path } of staged) {
      git(root, 'reset', '-q', '--', path);
      git(root, 'checkout', '--', path);
    }
    staged.length = 0;
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('asks "Commit to 2 Repositories", naming both, and writes nothing when declined', async () => {
    await hideChanges();
    const extension = await api();
    await extension.repositories.rescan();
    await waitFor(() => extension.repositories.all.length === 3, 'three repositories');
    const two = extension.repositories.all.slice(0, 2);
    const heads = two.map((repository) => git(repository.root, 'rev-parse', 'HEAD').trim());
    for (const repository of two) {
      const path = git(repository.root, 'ls-files').split('\n').filter(Boolean)[0] as string;
      appendFileSync(join(repository.root, path), 'a change for IT-CMT-072\n');
      git(repository.root, 'add', '--', path);
      staged.push({ root: repository.root, path });
    }
    await extension.repositories.rescan();
    await quiesce(extension.repositories);
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'across two repositories'));

    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showWarningMessage;
    let asked: { text: string; buttons: string[] } | undefined;
    window.showWarningMessage = async (text: string, _options: unknown, ...buttons: string[]) => {
      asked = { text, buttons };
      return undefined;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.commit');
    } finally {
      window.showWarningMessage = saved;
    }

    assert.ok(asked, 'nothing asked before committing to two repositories');
    assert.deepEqual(asked.buttons, ['Commit to 2 Repositories']);
    assert.match(asked.text, /2 repositories/i, asked.text);

    // The same over the Changes view, while it shows.
    const page = extension.changesPage as unknown as ChangesPage;
    await vscode.commands.executeCommand('gongjubao.changes.focus');
    await waitFor(() => page.canAsk, 'the page to run');
    const done = vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(() => page.question !== undefined, 'the question over the view');
    const { id, question } = page.question!;
    assert.deepEqual([question.title, question.confirm, question.safe], ['Commit to 2 Repositories?', 'Commit to 2 Repositories', true]);
    assert.equal(question.options[0]!.text.off, `${asked.text}\n\nEach repository gets its own commit with the same message.`, 'the names are in the text, which is not cut');
    await page.receive({ type: 'answer', id, confirm: false, choice: 0, checked: false });
    await done;
    await hideChanges();
    two.forEach((repository, index) => assert.equal(git(repository.root, 'rev-parse', 'HEAD').trim(), heads[index], 'declined, so nothing was committed'));
  });

  it('counts each repository when the review page of the second one is cancelled', async () => {
    await hideChanges();
    const extension = await api();
    await extension.repositories.rescan();
    await waitFor(() => extension.repositories.all.length === 3, 'three repositories');
    const heads = extension.repositories.all.map(({ root }) => ({ root, head: git(root, 'rev-parse', 'HEAD').trim() }));
    for (const { root } of heads) {
      const path = git(root, 'ls-files').split('\n').filter(Boolean)[0] as string;
      appendFileSync(join(root, path), 'a change for IT-CMT-072\n');
      git(root, 'add', '--', path);
      staged.push({ root, path });
    }
    await extension.repositories.rescan();
    await quiesce(extension.repositories);
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit((builder) => builder.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), 'across three repositories'));

    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { showWarningMessage: window.showWarningMessage, showInformationMessage: window.showInformationMessage, showErrorMessage: window.showErrorMessage };
    const said: string[] = [];
    const show = async (text: string, ...rest: unknown[]) => {
      said.push(text);
      return rest.includes('Commit to 3 Repositories') ? 'Commit to 3 Repositories' : undefined;
    };
    Object.assign(window, { showWarningMessage: show, showInformationMessage: show, showErrorMessage: show });
    const executor = extension.repositories.git as unknown as { reviewer: unknown };
    const real = executor.reviewer;
    let pages = 0;
    executor.reviewer = { level: () => 'all', review: async (plan: Plan, executable: (step: PlanStep) => string) => ((pages += 1) === 1 ? ticketFor(plan, executable) : 'cancel') };
    try {
      await vscode.commands.executeCommand('gongjubao.commit');
      const moved = heads.filter(({ root, head }) => git(root, 'rev-parse', 'HEAD').trim() !== head);
      assert.deepEqual([pages, moved.length], [2, 1], `the control: one commit was made ${JSON.stringify(said)}`);
      assert.ok(said.some((text) => text.startsWith('Committed in 1 of 3 repositories. ')), JSON.stringify(said));
    } finally {
      executor.reviewer = real;
      Object.assign(window, saved);
      for (const { root, head } of heads) git(root, 'reset', '-q', '--soft', head);
    }
  });
});
