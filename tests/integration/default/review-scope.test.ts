import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, git, hideBranches } from '../support/harness';
import { ticketFor, type Plan, type PlanStep } from '../../../src/core/review/plan';

/**
 * Which commands reach a review page, in a real host (reviewfix, the sweep after). At level `some`,
 * with a reviewer that records each plan and approves it (IT-RVW-007's seam), three features are run and their
 * pages counted: the branch popup's Update of a branch not checked out moved that branch with no page (a fetch
 * into refs/heads/, and fetch is never reviewed); Prune Remote's preview opened a page of its own before the
 * prune's (`remote prune --dry-run` read as a write); Delete Tag opened a page for its copy under
 * refs/gongjubao/ before the delete's.
 *
 * @covers REQ-RVW-004
 */
describe('IT-RVW-004 — what is reviewed: a fetch into a local branch is, a preview and a backup copy are not', function () {
  this.timeout(60_000);
  before(hideBranches);
  const setting = () => vscode.workspace.getConfiguration('gongjubao');
  const window = vscode.window as unknown as Record<string, unknown>;
  const names = ['showQuickPick', 'showWarningMessage', 'showInformationMessage', 'showErrorMessage', 'createQuickPick'] as const;
  const saved = Object.fromEntries(names.map((name) => [name, window[name]]));
  const bare = (): string => git('remote', 'get-url', 'origin').trim();
  let shown: Plan[] = [];
  let restore: () => void = () => undefined;
  const pages = (): string[] => shown.map((plan) => plan.steps.map((step) => step.argv.join(' ')).join(' && '));

  beforeEach(async () => {
    await reset();
    await setting().update('reviewMode', 'some', vscode.ConfigurationTarget.Global);
    const executor = (await api()).repositories.git as unknown as { reviewer: unknown };
    const real = executor.reviewer;
    shown = [];
    executor.reviewer = {
      level: () => 'some',
      review: async (plan: Plan, executable: (step: PlanStep) => string) => {
        shown.push(plan);
        return ticketFor(plan, executable);
      },
    };
    restore = () => { executor.reviewer = real; };
  });
  afterEach(async () => {
    restore();
    Object.assign(window, saved);
    await setting().update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
    for (const args of [['checkout', '-q', '--force', 'main'], ['branch', '-D', 'feature'], ['tag', '-d', 'v-scope'],
      ['--git-dir', bare(), 'branch', '-D', 'feature']]) {
      try { git(...args); } catch { /* not there */ }
    }
    for (const line of git('for-each-ref', '--format=%(refname)', 'refs/gongjubao/tag/').split('\n').filter(Boolean)) git('update-ref', '-d', line);
    await reset();
  });

  it('asks before the branch popup\'s Update moves a branch that is not checked out', async () => {
    git('checkout', '-q', '-b', 'feature');
    git('commit', '-q', '--allow-empty', '-m', 'feature base');
    git('commit', '-q', '--allow-empty', '-m', 'feature ahead');
    git('push', '-q', '-u', 'origin', 'feature');
    const ahead = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', 'main');
    git('branch', '-f', 'feature', 'feature~1');
    await (await api()).repositories.rescan();
    // The popup's branch list answered as IT-BRN-005 answers it: the named row accepted on show().
    type Item = { ref?: { name: string }; id?: string };
    const none = () => ({ dispose: () => undefined });
    Object.assign(window, {
      createQuickPick: () => {
        let accept = () => undefined as unknown;
        const picker = {
          items: [] as Item[], selectedItems: [] as Item[], buttons: [] as unknown[],
          title: '', placeholder: '', matchOnDescription: false, matchOnDetail: false,
          onDidTriggerButton: none, onDidTriggerItemButton: none, onDidHide: none,
          onDidAccept: (listener: () => unknown) => { accept = listener; return none(); },
          show: () => { picker.selectedItems = picker.items.filter((item) => item.ref?.name === 'feature'); accept(); },
          dispose: () => undefined,
        };
        return picker;
      },
      showQuickPick: async (items: readonly Item[]) => items.find((item) => item.id === 'update'),
    });
    await vscode.commands.executeCommand('gongjubao.showBranches');
    assert.deepEqual(pages().filter((page) => page.startsWith('fetch')), [`fetch --end-of-options origin refs/heads/feature:refs/heads/feature`],
      `one page for the fetch that moves feature: ${JSON.stringify(pages())}`);
    assert.equal(git('rev-parse', 'feature').trim(), ahead, 'approved, it still updates the branch');
  });

  it('lets Prune Remote\'s preview through: the only page is the prune\'s', async () => {
    git('push', '-q', 'origin', 'HEAD:refs/heads/gone-scope');
    git('fetch', '-q', 'origin');
    git('--git-dir', bare(), 'branch', '-D', 'gone-scope');
    Object.assign(window, { showWarningMessage: async () => 'Prune', showQuickPick: async (items: readonly unknown[]) => (await items)[0] });
    await vscode.commands.executeCommand('gongjubao.pruneRemote');
    assert.deepEqual(pages(), ['remote prune --end-of-options origin'], 'no page for the preview');
    assert.doesNotMatch(git('branch', '-r'), /origin\/gone-scope/, 'approved, it prunes');
  });

  it('asks once for Delete Tag: the copy under refs/gongjubao/tag/ is not a page of its own', async () => {
    git('tag', 'v-scope');
    const object = git('rev-parse', 'refs/tags/v-scope').trim();
    const queue: unknown[] = [(items: { label: string }[]) => items.find((item) => item.label === 'v-scope'), 'Delete Locally'];
    Object.assign(window, {
      showQuickPick: async (items: unknown) => { const next = queue.shift(); return typeof next === 'function' ? (next as (items: unknown) => unknown)(await items) : next; },
      showInformationMessage: async () => undefined,
      showWarningMessage: async () => undefined,
    });
    await vscode.commands.executeCommand('gongjubao.manageTags');
    assert.deepEqual(pages(), ['tag --delete --end-of-options v-scope'], 'one page, the delete\'s');
    assert.match(git('for-each-ref', '--format=%(objectname) %(refname)', 'refs/gongjubao/tag/'), new RegExp(`^${object} refs/gongjubao/tag/`, 'm'), 'the copy is still made');
    assert.equal(git('tag', '--list', 'v-scope').trim(), '', 'approved, the tag is deleted');
  });
});
