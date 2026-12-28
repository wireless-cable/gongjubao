import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import * as vscode from 'vscode';
import type { ChangesPage } from '../../../src/views/changes-page';
import { api, fileRows, hideChanges, waitFor } from '../support/harness';
import type { Plan } from '../../../src/core/review/plan';

/**
 * IT-CNF-003 — Accept Yours over two repositories, its first review page cancelled.
 *
 * @covers REQ-CNF-003
 *
 * Accept Yours fans out per repository, one review page each. Cancel on the first page used to
 * end only that repository's part: the second repository's page opened next.
 */
describe('IT-CNF-003 — accepting one side of a conflict, cancelled on the review page in one of two repositories', function () {
  this.timeout(60_000);
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
  let roots: string[] = [];
  const start: string[] = [];

  afterEach(async () => {
    roots.forEach((root, index) => {
      git(root, 'merge', '--abort');
      git(root, 'reset', '-q', '--hard', start[index] as string);
      git(root, 'branch', '-D', 'clash');
    });
    await (await api()).repositories.rescan();
  });

  /** The same conflict in the first two repositories; their rows. */
  async function clash(): Promise<ReturnType<typeof fileRows>> {
    const { repositories, changes } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'three repositories');
    roots = repositories.all.slice(0, 2).map((repository) => repository.root);
    start.length = 0;
    for (const root of roots) {
      start.push(git(root, 'rev-parse', 'HEAD').trim());
      const commit = (text: string) => {
        writeFileSync(join(root, 'clash.txt'), text);
        git(root, 'add', '--', 'clash.txt');
        git(root, '-c', 'user.name=Tests', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', text.trim());
      };
      commit('base\n');
      git(root, 'checkout', '-q', '-b', 'clash');
      commit('theirs\n');
      git(root, 'checkout', '-q', '-');
      commit('mine\n');
      try {
        git(root, '-c', 'user.name=Tests', '-c', 'user.email=t@t.invalid', 'merge', '--no-gpg-sign', 'clash');
      } catch {
        // The conflict this case needs.
      }
    }
    await repositories.rescan();
    await waitFor(() => fileRows(changes).filter((row) => row.entry?.status === 'conflicted').length === 2, 'a conflict in each of the two repositories');
    return fileRows(changes).filter((row) => row.entry?.status === 'conflicted');
  }

  it('asks only the first repository, resolves nothing and says nothing', async () => {
    const { repositories } = await api();
    const rows = await clash();

    // The executor's reviewer swapped for one at level all that cancels every page (a test seam, as IT-RVW-007's).
    const executor = repositories.git as unknown as { reviewer: unknown };
    const real = executor.reviewer;
    const pages: Plan[] = [];
    executor.reviewer = { level: () => 'all', review: async (plan: Plan) => { pages.push(plan); return 'cancel'; } };
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warn: window.showWarningMessage, info: window.showInformationMessage, error: window.showErrorMessage };
    const said: string[] = [];
    const record = async (text: string) => { said.push(text); return undefined; };
    Object.assign(window, { showWarningMessage: record, showInformationMessage: record, showErrorMessage: record });
    try {
      await vscode.commands.executeCommand('gongjubao.acceptYours', rows[0], rows);
    } finally {
      executor.reviewer = real;
      Object.assign(window, { showWarningMessage: saved.warn, showInformationMessage: saved.info, showErrorMessage: saved.error });
    }
    assert.equal(pages.length, 1, `one page, the first repository's (saw ${pages.length})`);
    for (const root of roots) assert.equal(git(root, 'diff', '--name-only', '--diff-filter=U').trim(), 'clash.txt', `${root} is still conflicted`);
    assert.deepEqual(said, [], 'a cancel is not an error');
  });

  /** Accept Theirs over a changed file in both; the second question answered by `second`. What the messages said. */
  async function acceptBoth(second: (root: string) => boolean): Promise<{ later: string; said: string[] }> {
    const { changes, changesPage } = await api();
    const page = changesPage as unknown as ChangesPage;
    await clash();
    for (const root of roots) writeFileSync(join(root, 'clash.txt'), 'by hand\n');
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warn: window.showWarningMessage, info: window.showInformationMessage };
    const said: string[] = [];
    window.showWarningMessage = window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.changes.focus');
      await waitFor(() => page.canAsk, 'the page to run');
      const before = page.question?.id;
      const rows = fileRows(changes).filter((row) => row.entry?.status === 'conflicted');
      const done = vscode.commands.executeCommand('gongjubao.acceptTheirs', rows[0], rows);
      const reply = (confirm: boolean) => page.receive({ type: 'answer', id: page.question!.id, confirm, choice: 0, checked: false });
      await waitFor(() => page.question !== undefined && page.question.id !== before, 'the first question');
      const first = page.question!.id;
      await reply(true);
      await waitFor(() => page.question!.id !== first, 'the second question');
      const later = roots.filter((root) => readFileSync(join(root, 'clash.txt'), 'utf8') === 'by hand\n');
      assert.equal(later.length, 1, 'the control: the first repository is resolved');
      await reply(second(later[0]!));
      await done;
      return { later: later[0]!, said };
    } finally {
      Object.assign(window, { showWarningMessage: saved.warn, showInformationMessage: saved.info });
      await hideChanges();
    }
  }
  const other = (root: string) => basename(roots.find((each) => each !== root)!);

  it('stops at a repository that changed while its question was open, and says what was done before', async () => {
    const { later, said } = await acceptBoth((root) => { writeFileSync(join(root, 'clash.txt'), 'by hand, and more\n'); return true; });
    assert.equal(readFileSync(join(later, 'clash.txt'), 'utf8'), 'by hand, and more\n');
    assert.deepEqual(said, [`Accept Theirs stopped at the repository ${basename(later)}: the files or the repository changed while the question was open. Nothing was changed in it or in the repositories after it. Accept Theirs was already done in ${other(later)}.`]);
  });

  it('says on Cancel what was done before', async () => {
    const { later, said } = await acceptBoth(() => false);
    assert.equal(readFileSync(join(later, 'clash.txt'), 'utf8'), 'by hand\n');
    assert.deepEqual(said, [`Accept Theirs was cancelled at the repository ${basename(later)}. Accept Theirs was already done in ${other(later)}.`]);
  });

  it('asks no other repository after Cancel on the first question, and says nothing', async () => {
    const { changes, changesPage } = await api();
    const page = changesPage as unknown as ChangesPage;
    await clash();
    for (const root of roots) writeFileSync(join(root, 'clash.txt'), 'by hand\n');
    await vscode.commands.executeCommand('gongjubao.changes.focus');
    await waitFor(() => page.canAsk, 'the page to run');
    const before = page.question?.id;
    const rows = fileRows(changes).filter((row) => row.entry?.status === 'conflicted');
    let ended = false;
    const done = Promise.resolve(vscode.commands.executeCommand('gongjubao.acceptTheirs', rows[0], rows)).then(() => { ended = true; });
    await waitFor(() => page.question !== undefined && page.question.id !== before, 'the first question');
    const first = page.question!.id;
    await page.receive({ type: 'answer', id: first, confirm: false, choice: 0, checked: false });
    await waitFor(() => ended || page.question!.id !== first, 'the end, or another question');
    const last = page.question!.id;
    if (last !== first) await page.receive({ type: 'answer', id: last, confirm: false, choice: 0, checked: false });
    await done;
    await hideChanges();
    assert.equal(last, first, 'one question');
    for (const root of roots) assert.equal(readFileSync(join(root, 'clash.txt'), 'utf8'), 'by hand\n');
  });
});
