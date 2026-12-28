import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import * as vscode from 'vscode';
import { api, quiesce, waitFor, withBranchName } from '../support/harness';

/**
 * Branch operations on every root at once (REQ-BRN-070) and the rollback offered when a
 * multi-repository rebase is aborted part-way (REQ-APL-012).
 *
 * `branchOperationsOnAllRoots` is read where the branch operations choose their repositories, so each
 * case drives the operation itself and reads every repository back.
 * Each case has its control — the same action with the setting off moves one repository — so
 * a pass cannot come from an operation that happened to touch all three anyway.
 */

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
const settings = () => vscode.workspace.getConfiguration('gongjubao');
const window = vscode.window as unknown as Record<string, unknown>;

async function roots(): Promise<string[]> {
  const { repositories } = await api();
  await repositories.rescan();
  await waitFor(() => repositories.all.length === 3, 'three repositories');
  return repositories.all.map((repository) => repository.root);
}

const branchOf = (root: string): string => git(root, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
const headOf = (root: string): string => git(root, 'rev-parse', 'HEAD').trim();
const midRebase = (root: string): boolean => {
  const path = git(root, 'rev-parse', '--git-path', 'rebase-merge').trim();
  return existsSync(isAbsolute(path) ? path : join(root, path));
};

/** Run `body` with the dialogs answered: a quick pick by `pick`, a warning by `warn`. */
async function answering<T>(
  pick: (items: readonly Record<string, unknown>[], options?: { canPickMany?: boolean }) => unknown,
  warn: (text: string, buttons: string[], detail: string) => string | undefined,
  body: () => Promise<T>,
): Promise<T> {
  const saved = {
    pick: window.showQuickPick, create: window.createQuickPick, warn: window.showWarningMessage,
    info: window.showInformationMessage, error: window.showErrorMessage,
  };
  window.showQuickPick = async (items: readonly Record<string, unknown>[], options?: { canPickMany?: boolean }) =>
    pick(await items, options);
  window.showWarningMessage = async (text: string, ...rest: unknown[]) =>
    warn(text, rest.filter((each): each is string => typeof each === 'string'), (rest[0] as { detail?: string } | undefined)?.detail ?? '');
  window.showInformationMessage = async () => undefined;
  window.showErrorMessage = async () => undefined;
  try {
    return await body();
  } finally {
    Object.assign(window, {
      showQuickPick: saved.pick, createQuickPick: saved.create, showWarningMessage: saved.warn,
      showInformationMessage: saved.info, showErrorMessage: saved.error,
    });
  }
}

/** The branches popup, with `ref` picked and then the `action` row (as branch-pull.test does). */
async function popup(ref: string, action: string, warn: (text: string, buttons: string[], detail: string) => string | undefined): Promise<void> {
  type Item = { ref?: { name: string }; id?: string; candidate?: unknown };
  await answering(
    // The repository picker (first candidate), then the action row, then no options.
    (items, options) => (options?.canPickMany ? [] : (items as Item[]).find((item) => item.id === action) ?? items[0]),
    warn,
    async () => {
      const none = () => ({ dispose: () => undefined });
      window.createQuickPick = () => {
        let accept = () => undefined as unknown;
        const picker = {
          items: [] as Item[], selectedItems: [] as Item[], buttons: [] as unknown[],
          title: '', placeholder: '', matchOnDescription: false, matchOnDetail: false,
          onDidTriggerButton: none, onDidTriggerItemButton: none, onDidHide: none,
          onDidAccept: (listener: () => unknown) => { accept = listener; return none(); },
          show: () => {
            picker.selectedItems = picker.items.filter((item) => item.ref?.name === ref);
            accept();
          },
          dispose: () => undefined,
        };
        return picker;
      };
      await vscode.commands.executeCommand('gongjubao.showBranches');
    },
  );
}

async function cleanUp(all: readonly string[], branches: readonly string[]): Promise<void> {
  await settings().update('branchOperationsOnAllRoots', undefined, vscode.ConfigurationTarget.Global);
  for (const root of all) {
    for (const args of [['rebase', '--abort'], ['checkout', '-q', '--force', 'main']]) {
      try {
        git(root, ...args);
      } catch {
        // Nothing to abort.
      }
    }
    for (const branch of branches) {
      try {
        git(root, 'branch', '-D', branch);
      } catch {
        // Not created here.
      }
    }
  }
  await (await api()).repositories.rescan();
}

/**
 * IT-BRN-070 — with the setting on, branch operations move every root; roots on different
 * branches are warned about first, and declining acts on none.
 *
 * @covers REQ-BRN-070
 */
describe('IT-BRN-070 — branch operations act on every root with branchOperationsOnAllRoots on', function () {
  this.timeout(60_000);

  describe('when the roots agree', () => {
    let all: string[] = [];
    beforeEach(async () => {
      all = await roots();
      for (const root of all) git(root, 'branch', 'dev');
    });
    afterEach(async () => cleanUp(all, ['dev']));

    it('with the setting off, checks out dev in the one repository picked (the control)', async () => {
      await popup('dev', 'checkout', () => undefined);
      assert.deepEqual(all.map(branchOf), ['dev', 'main', 'main']);
    });

    it('with the setting on and every root on main, checks out dev in all three without asking', async () => {
      await settings().update('branchOperationsOnAllRoots', true, vscode.ConfigurationTarget.Global);
      const warnings: string[] = [];
      await popup('dev', 'checkout', (text) => { warnings.push(text); return undefined; });
      assert.deepEqual(all.map(branchOf), ['dev', 'dev', 'dev']);
      assert.deepEqual(warnings, [], 'the roots agreed, so there was nothing to warn about');
    });

    it('with the setting on, merges dev into main in all three', async () => {
      const start = all.map(headOf);
      for (const root of all) {
        git(root, 'checkout', '-q', 'dev');
        writeFileSync(join(root, 'merged.txt'), 'from dev\n');
        git(root, 'add', '-A');
        git(root, 'commit', '-q', '--no-gpg-sign', '-m', 'on dev');
        git(root, 'checkout', '-q', 'main');
      }
      await settings().update('branchOperationsOnAllRoots', true, vscode.ConfigurationTarget.Global);
      try {
        await popup('dev', 'mergeIntoCurrent', () => undefined);
        for (const root of all) {
          assert.doesNotThrow(() => git(root, 'merge-base', '--is-ancestor', 'dev', 'main'), `${basename(root)} has dev merged`);
        }
      } finally {
        all.forEach((root, index) => git(root, 'reset', '-q', '--hard', start[index] as string));
      }
    });
  });

  describe('when a question of the second root is about a state that changed', () => {
    let all: string[] = [];
    let start: string[] = [];
    const file = (root: string) => join(root, git(root, 'ls-files').split('\n').filter(Boolean)[0] as string);
    beforeEach(async () => {
      all = await roots();
      start = all.map(headOf);
      await settings().update('branchOperationsOnAllRoots', true, vscode.ConfigurationTarget.Global);
    });
    afterEach(async () => {
      for (const [index, root] of all.entries()) git(root, 'reset', '-q', '--hard', start[index] as string);
      await cleanUp(all, ['dev']);
    });

    it('Checkout goes on to no other root, and the message names the one that was done', async () => {
      const second = all[1] as string;
      for (const root of all) git(root, 'branch', 'dev');
      git(second, 'checkout', '-q', 'dev');
      writeFileSync(file(second), 'theirs\n');
      git(second, 'commit', '-q', '--no-gpg-sign', '-am', 'on dev');
      git(second, 'checkout', '-q', 'main');
      writeFileSync(file(second), 'mine\n');
      const said: string[] = [];
      await popup('dev', 'checkout', (text, buttons) => {
        said.push(text);
        if (!buttons.includes('Smart Checkout')) return undefined;
        writeFileSync(file(second), 'my edit\n');
        return 'Smart Checkout';
      });
      assert.deepEqual(all.map(branchOf), ['dev', 'main', 'main']);
      assert.equal(readFileSync(file(second), 'utf8'), 'my edit\n');
      assert.match(said.at(-1) as string, new RegExp(`Checkout stopped at the repository ${basename(second)}.*already done in ${basename(all[0] as string)}`));
    });

    it('New Branch over a branch goes on to no other root, and names the one that was done', async () => {
      const commit = (root: string, subject: string) => git(root, 'commit-tree', '--no-gpg-sign', '-p', 'main', '-m', subject, 'main^{tree}').trim();
      for (const root of all) git(root, 'branch', 'dev', commit(root, 'only here'));
      const tips = () => all.map((root) => git(root, 'rev-parse', 'dev').trim());
      let asked = 0;
      const said: string[] = [];
      await answering((items, options) => (options?.canPickMany ? items.filter((item) => String(item.label).startsWith('Overwrite')) : 'All'), (text, buttons) => {
        said.push(text);
        if (!buttons.includes('Move Branch')) return undefined;
        asked += 1;
        if (asked === 2) git(all[1] as string, 'branch', '-f', 'dev', commit(all[1] as string, 'later'));
        return 'Move Branch';
      }, () => withBranchName('dev', async () => vscode.commands.executeCommand('gongjubao.createBranch', 'main')));
      assert.equal(asked, 2, said.join('\n'));
      assert.deepEqual(tips().map((tip, index) => tip === start[index]), [true, false, false]);
      assert.match(said.at(-1) as string, new RegExp(`Move Branch stopped at the repository ${basename(all[1] as string)}.*already done in ${basename(all[0] as string)}`));
    });
  });

  describe('when the roots have diverged', () => {
    let all: string[] = [];
    beforeEach(async () => {
      all = await roots();
      for (const root of all) git(root, 'branch', 'dev');
      git(all[1] as string, 'checkout', '-q', '-b', 'other');
      await (await api()).repositories.rescan();
      await quiesce((await api()).repositories);
      await settings().update('branchOperationsOnAllRoots', true, vscode.ConfigurationTarget.Global);
    });
    afterEach(async () => cleanUp(all, ['dev', 'other']));

    it('names the diverged root and moves nothing when declined', async () => {
      const warnings: string[] = [];
      await popup('dev', 'checkout', (text) => { warnings.push(text); return undefined; });
      assert.equal(warnings.length, 1, 'one warning, before anything moved');
      assert.match(warnings[0] as string, /Branches have diverged/);
      assert.match(warnings[0] as string, /other/);
      assert.deepEqual(all.map(branchOf), ['main', 'other', 'main'], 'declined: not a subset, nothing');
    });

    it('acts on every root when the warning is accepted', async () => {
      await popup('dev', 'checkout', (_text, buttons) => buttons.find((button) => /Every Root/.test(button)));
      assert.deepEqual(all.map(branchOf), ['dev', 'dev', 'dev']);
    });
  });
});

/**
 * IT-APL-012 — aborting a rebase that stopped in the third root offers to roll back the two
 * that succeeded, names them, and does.
 *
 * @covers REQ-APL-012, REQ-BRN-070
 */
describe('IT-APL-012 — aborting a part-done multi-repository rebase offers to roll the others back', function () {
  this.timeout(90_000);
  let all: string[] = [];
  let start: string[] = [];
  let before: string[] = [];

  beforeEach(async () => {
    all = await roots();
    start = all.map(headOf);
    // `base` gains a commit in every root; in the last one it edits the line `main` edits too,
    // so that root's rebase stops on a conflict after the first two have succeeded.
    for (const [index, root] of all.entries()) {
      const file = git(root, 'ls-files').split('\n').filter(Boolean)[0] as string;
      git(root, 'checkout', '-q', '-b', 'base');
      writeFileSync(join(root, index === 2 ? file : 'base.txt'), 'from base\n');
      git(root, 'add', '-A');
      git(root, 'commit', '-q', '--no-gpg-sign', '-m', 'on base');
      git(root, 'checkout', '-q', 'main');
      writeFileSync(join(root, file), 'from main\n');
      git(root, 'commit', '-q', '--no-gpg-sign', '-am', 'on main');
    }
    before = all.map(headOf);
    await settings().update('branchOperationsOnAllRoots', true, vscode.ConfigurationTarget.Global);
    await popup('base', 'rebaseCurrentOnto', () => undefined);
    await waitFor(() => midRebase(all[2] as string), 'the third root to stop mid-rebase');
    await (await api()).repositories.rescan();
  });
  afterEach(async () => {
    for (const [index, root] of all.entries()) {
      try {
        git(root, 'rebase', '--abort');
      } catch {
        // Not mid-rebase.
      }
      git(root, 'checkout', '-q', '--force', 'main');
      git(root, 'reset', '-q', '--hard', start[index] as string);
    }
    await cleanUp(all, ['base']);
  });

  it('Abort and Rollback puts the changes set aside in the stopped repository back, and keeps those of the others', async () => {
    git(all[2] as string, 'rebase', '--abort');
    for (const [index, root] of all.entries()) {
      git(root, 'reset', '-q', '--hard', before[index] as string);
      writeFileSync(join(root, 'mine.txt'), 'mine\n');
      git(root, 'add', '--', 'mine.txt');
    }
    await (await api()).repositories.rescan();
    const last = all[2] as string;
    try {
      await popup('base', 'rebaseCurrentOnto', (_text, buttons) => buttons.find((button) => button === 'Stash and Continue'));
      await waitFor(() => midRebase(last), 'the third root to stop mid-rebase');
      await (await api()).repositories.rescan();
      assert.equal(existsSync(join(last, 'mine.txt')), false, 'the control: the third waits');
      await abort(/^Abort and Rollback$/);
      assert.deepEqual(all.map(headOf), before, 'every root is where it was before the rebase');
      assert.equal(git(last, 'status', '--porcelain').trim(), 'A  mine.txt', 'back, still staged');
      assert.deepEqual(all.map((root) => existsSync(join(root, 'mine.txt'))), [true, true, true]);
      assert.deepEqual(all.map((root) => git(root, 'stash', 'list').trim()), ['', '', '']);
    } finally {
      for (const root of all) {
        git(root, 'rm', '-q', '--cached', '--ignore-unmatch', '--', 'mine.txt');
        rmSync(join(root, 'mine.txt'), { force: true });
        git(root, 'stash', 'clear');
      }
    }
  });

  it('puts the changes set aside in each repository back when its own rebase ends, the stopped one after Continue', async () => {
    git(all[2] as string, 'rebase', '--abort');
    for (const [index, root] of all.entries()) {
      git(root, 'reset', '-q', '--hard', before[index] as string);
      writeFileSync(join(root, 'mine.txt'), 'mine\n');
      git(root, 'add', '--', 'mine.txt');
    }
    await (await api()).repositories.rescan();
    const mine = (): boolean[] => all.map((root) => existsSync(join(root, 'mine.txt')));
    const last = all[2] as string;
    try {
      const names = (await api()).repositories.all.map((each) => (each as unknown as { identity: { label: string } }).identity.label);
      const details: string[] = [];
      const answered = (answer: string | undefined) => (_text: string, buttons: string[], detail: string) => { if (buttons.includes('Stash and Continue')) details.push(detail); return answer; };
      await settings().update('branchOperationsOnAllRoots', undefined, vscode.ConfigurationTarget.Global);
      await popup('base', 'rebaseCurrentOnto', answered(undefined));
      await settings().update('branchOperationsOnAllRoots', true, vscode.ConfigurationTarget.Global);
      await popup('base', 'rebaseCurrentOnto', answered('Stash and Continue'));
      assert.deepEqual(details, [`This is in the repository ${names[0]}.`, `This is in the repositories ${names.join(', ')}.`], 'the question names what it is about');
      await waitFor(() => midRebase(last), 'the third root to stop mid-rebase');
      await waitFor(() => mine()[1] === true, 'the second root to have its changes back');
      assert.deepEqual(mine(), [true, true, false], 'the control: the third waits');
      const file = git(last, 'diff', '--name-only', '--diff-filter=U').trim();
      writeFileSync(join(last, file), 'resolved\n');
      git(last, 'add', '--', file);
      await (await api()).repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.continueOperation', (await api()).repositories.all.find((each) => basename(each.root) === basename(last))?.root);
      assert.equal(midRebase(last), false, 'the control: the rebase ended');
      assert.deepEqual(mine(), [true, true, true]);
      assert.deepEqual(all.map((root) => git(root, 'stash', 'list').trim()), ['', '', '']);
    } finally {
      for (const root of all) {
        git(root, 'rm', '-q', '--cached', '--ignore-unmatch', '--', 'mine.txt');
        rmSync(join(root, 'mine.txt'), { force: true });
        git(root, 'stash', 'clear');
      }
    }
  });

  async function abort(choice: RegExp): Promise<string[]> {
    const asked: string[] = [];
    await answering(
      (items) => items.find((item) => item.action === 'abort'),
      // Abort asks first what it discards (answered Abort Rebase), then REQ-APL-012's question.
      (text, buttons) => { asked.push(text); return buttons.find((button) => choice.test(button) || button === 'Abort Rebase'); },
      () => Promise.resolve(vscode.commands.executeCommand('gongjubao.showOperationActions')),
    );
    return asked;
  }

  it('Abort Only aborts the stopped root and leaves the other two rebased (the control)', async () => {
    assert.notEqual(headOf(all[0] as string), before[0], 'the first root was rebased');
    assert.notEqual(headOf(all[1] as string), before[1], 'the second root was rebased');
    const asked = await abort(/^Abort Only$/);
    assert.equal(asked.filter((text) => !text.startsWith('Abort Rebase will')).length, 1, 'one rollback question');
    assert.equal(headOf(all[2] as string), before[2], 'the stopped root is back where it was');
    assert.equal(midRebase(all[2] as string), false);
    assert.notEqual(headOf(all[0] as string), before[0], 'Abort Only left the first rebased');
    assert.notEqual(headOf(all[1] as string), before[1], 'Abort Only left the second rebased');
  });

  it('Abort and Rollback names the rebased roots and puts all three back', async () => {
    const labels = all.map((root) => basename(root));
    const asked = await abort(/^Abort and Rollback$/);
    const rollback = asked.filter((text) => !text.startsWith('Abort Rebase will'));
    assert.equal(rollback.length, 1, 'one rollback question');
    assert.match(rollback[0] as string, new RegExp(`${labels[0]}.*${labels[1]}`));
    assert.deepEqual(all.map(headOf), before, 'every root is where it was before the rebase');
    assert.deepEqual(all.map(branchOf), ['main', 'main', 'main']);
  });
});

/**
 * IT-RVW-021 — Smart Checkout over every root with review pages on runs through: our own steps in
 * one repository are no change "while the page was open" in the next.
 * A fetch-like update of remote-tracking refs the steps do not read is no change either; one the
 * steps read, and a local branch, still stop the page once.
 *
 * @covers REQ-RVW-005
 *
 * The real review page's host (`ReviewPanel`) with its webview played by the test, as IT-RVW-005's:
 * each page is continued as a reader would, a moment after it opened.
 */
describe('IT-RVW-021 — Smart Checkout on every root with review pages runs through without a drift note', function () {
  this.timeout(120_000);
  let all: string[] = [];
  let start: string[] = [];
  type Page = { posted: { kind: string; view?: { notes?: string[]; nonce: string } }[]; html: string; send: (raw: unknown) => Promise<void> };
  const pages: Page[] = [];
  /** Runs as a page closes after its last Continue, before the first command. */
  let closing: ((page: number) => void) | undefined;
  let saved: unknown;
  let real: unknown;
  const lines = (first: string, last: string) => `${first}\n2\n3\n4\n5\n6\n7\n${last}\n`;

  beforeEach(async () => {
    all = await roots();
    start = all.map(headOf);
    for (const root of all) {
      writeFileSync(join(root, 'drift.txt'), lines('1', '8'));
      git(root, 'add', '--', 'drift.txt');
      git(root, '-c', 'user.name=Tests', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'drift base');
      git(root, 'checkout', '-q', '-b', 'dev');
      writeFileSync(join(root, 'drift.txt'), lines('one', '8'));
      git(root, '-c', 'user.name=Tests', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-am', 'drift dev');
      git(root, 'checkout', '-q', 'main');
      // A local change git refuses to carry over and that comes back cleanly: Smart Checkout's case.
      writeFileSync(join(root, 'drift.txt'), lines('1', 'eight'));
    }
    await (await api()).repositories.rescan();
    await quiesce((await api()).repositories);
    await settings().update('branchOperationsOnAllRoots', true, vscode.ConfigurationTarget.Global);
    // The real page, at level some, its webview played here.
    const executor = (await api()).repositories.git as unknown as { reviewer: { review: (...args: unknown[]) => unknown } };
    real = executor.reviewer;
    const panel = executor.reviewer;
    executor.reviewer = { level: () => 'some', review: (...args: unknown[]) => panel.review(...args) } as typeof executor.reviewer;
    pages.length = 0;
    closing = undefined;
    saved = window.createWebviewPanel;
    window.createWebviewPanel = () => {
      let receive: (raw: unknown) => unknown = () => undefined;
      const page: Page = { posted: [], html: '', send: async (raw) => { await receive(raw); } };
      const webview = {
        set html(text: string) { page.html = text; }, get html() { return page.html; }, cspSource: 'test', asWebviewUri: (uri: vscode.Uri) => uri,
        postMessage: async (sent: Page['posted'][number]) => { page.posted.push(sent); return true; },
        onDidReceiveMessage: (listener: (raw: unknown) => unknown) => { receive = listener; return { dispose: () => undefined }; },
      };
      pages.push(page);
      const index = pages.length - 1;
      return { webview, onDidDispose: () => ({ dispose: () => undefined }), dispose: () => closing?.(index) };
    };
  });
  afterEach(async () => {
    window.createWebviewPanel = saved;
    ((await api()).repositories.git as unknown as { reviewer: unknown }).reviewer = real;
    for (const [index, root] of all.entries()) {
      git(root, 'checkout', '-q', '--force', 'main');
      git(root, 'reset', '-q', '--hard', start[index] as string);
      git(root, 'stash', 'clear');
    }
    await cleanUp(all, ['dev']);
  });

  /**
   * `work`, with every page continued a moment after it opened (a reader's pause, while anything else
   * may run) and again after each drift note; the notes seen. `before(n)` runs just before page n's
   * first Continue.
   */
  async function continuing(work: () => Promise<unknown>, before: (page: number) => void = () => undefined): Promise<string[][]> {
    const notes: string[][] = [];
    let finished = false;
    const running = work().finally(() => { finished = true; });
    const plans = (page: Page) => page.posted.filter((each) => each.kind === 'plan');
    for (let index = 0; ; index += 1) {
      await waitFor(() => finished || /id="review-data"/.test(pages[index]?.html ?? ''), `page ${index + 1} or the end`);
      const page = pages[index];
      if (!page) break;
      const opened = Date.now();
      await waitFor(() => Date.now() - opened >= 1500, 'a reader\'s pause');
      before(index);
      const view = JSON.parse(/id="review-data">(.*?)<\/script>/s.exec(page.html)?.[1] ?? '{}').view as { planId: string; nonce: string };
      let seen = plans(page).length;
      // `send` resolves once the host has handled the decision: a note posted, or the plan answered.
      await page.send({ kind: 'decide', planId: view.planId, nonce: view.nonce, decision: 'continue' });
      while (plans(page).length > seen) {
        seen = plans(page).length;
        const latest = plans(page).at(-1)?.view as { notes?: string[]; nonce: string };
        notes.push(latest.notes ?? []);
        await page.send({ kind: 'decide', planId: view.planId, nonce: latest.nonce, decision: 'continue' });
      }
    }
    await running;
    return notes;
  }

  it('every root ends on dev with its change back, and no page said the repository changed', async () => {
    const notes = await continuing(() => popup('dev', 'checkout', (_text, buttons) => buttons.find((button) => button === 'Smart Checkout')));
    assert.deepEqual(notes, [], 'no drift note on any page');
    assert.deepEqual(all.map(branchOf), ['dev', 'dev', 'dev']);
    for (const root of all) assert.equal(readFileSync(join(root, 'drift.txt'), 'utf8'), lines('one', 'eight'), `${basename(root)}: the change came back`);
    assert.equal(pages.length, 6, 'two pages per root: the refused checkout, then Smart Checkout');
  });

  it('the control: a branch moved from outside while the first Smart Checkout page is open still stops it once', async () => {
    // Page 1 is the first root's refused checkout, page 2 its Smart Checkout (stash, checkout, put back).
    // A fetch-like update beside it (origin/dev, which checkout dev does not read) is not named.
    const notes = await continuing(() => popup('dev', 'checkout', (_text, buttons) => buttons.find((button) => button === 'Smart Checkout')),
      (page) => {
        if (page !== 1) return;
        git(all[0] as string, 'update-ref', 'refs/heads/elsewhere', 'dev');
        git(all[0] as string, 'update-ref', 'refs/remotes/origin/dev', 'dev');
      });
    assert.deepEqual(notes, [[
      'The repository changed while this page was open. Check the steps again, then Continue.',
      'Changed references: refs/heads/elsewhere (added).',
    ]], 'one note, on that page, naming the branch and not the remote-tracking ref');
    assert.deepEqual(all.map(branchOf), ['dev', 'dev', 'dev'], 'Continue again ran it through');
    git(all[0] as string, 'update-ref', '-d', 'refs/heads/elsewhere');
    git(all[0] as string, 'update-ref', '-d', 'refs/remotes/origin/dev');
  });

  it('a fetch while a page is open (remote-tracking refs added and moved, none read by the steps) is no change: it runs through', async () => {
    const root = all[0] as string;
    const main = git(root, 'for-each-ref', '--format=%(objectname)', 'refs/remotes/origin/main').trim();
    const notes = await continuing(() => popup('dev', 'checkout', (_text, buttons) => buttons.find((button) => button === 'Smart Checkout')),
      (page) => {
        if (page !== 1) return;
        git(root, 'update-ref', 'refs/remotes/origin/dev', 'dev');
        git(root, 'update-ref', 'refs/remotes/origin/fetched', 'dev');
        git(root, 'update-ref', 'refs/remotes/origin/main', 'dev');
      });
    try {
      assert.notEqual(main, '', 'the control: origin/main existed, so it moved');
      assert.deepEqual(notes, [], 'no drift note');
      assert.deepEqual(all.map(branchOf), ['dev', 'dev', 'dev']);
      assert.equal(pages.length, 6, 'two pages per root, none shown twice');
    } finally {
      for (const ref of ['refs/remotes/origin/dev', 'refs/remotes/origin/fetched']) git(root, 'update-ref', '-d', ref);
      if (main !== '') git(root, 'update-ref', 'refs/remotes/origin/main', main);
    }
  });

  it('a fetch that moves the remote-tracking ref the steps check out still stops the page once', async () => {
    for (const root of all) git(root, 'update-ref', 'refs/remotes/origin/feat', 'dev');
    await (await api()).repositories.rescan();
    try {
      // Page 1 is the first root's refused `switch -c feat --track origin/feat`, page 2 its Smart Checkout.
      const notes = await continuing(() => popup('origin/feat', 'checkout', (_text, buttons) => buttons.find((button) => button === 'Smart Checkout')),
        (page) => { if (page === 1) git(all[0] as string, 'update-ref', 'refs/remotes/origin/feat', 'dev~1'); });
      assert.deepEqual(notes, [[
        'The repository changed while this page was open. Check the steps again, then Continue.',
        'Changed references: refs/remotes/origin/feat (moved).',
      ]], 'one note, on that page, naming the ref the step reads');
      assert.deepEqual(all.map(branchOf), ['feat', 'feat', 'feat'], 'Continue again ran it through');
    } finally {
      for (const root of all) {
        git(root, 'checkout', '-q', '--force', 'main');
        git(root, 'update-ref', '-d', 'refs/remotes/origin/feat');
        // Not there when the checkout did not run: the failure of the case is then the one to report.
        if (git(root, 'branch', '--list', 'feat').trim() !== '') git(root, 'branch', '-D', 'feat');
      }
    }
  });

  const CHANGED = 'The repository changed while this page was open. Check the steps again, then Continue.';
  const smart = (before: (page: number) => void, asked = () => undefined as void) =>
    continuing(() => popup('dev', 'checkout', (_text, buttons) => {
      const button = buttons.find((each) => each === 'Smart Checkout');
      if (button) asked();
      return button;
    }), before);
  const moveMain = () => { git(all[0] as string, '-c', 'user.name=Tests', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'meanwhile'); };

  it('goes on after a commit and a staged file that the page named', async () => {
    const root = all[0] as string;
    const notes = await smart((page) => {
      if (page !== 1) return;
      moveMain();
      git(root, 'add', '--', 'drift.txt');
    });
    assert.equal(notes.length, 1, JSON.stringify(notes));
    assert.equal(notes[0]?.[0], CHANGED);
    assert.match(notes[0]?.join('\n') ?? '', /HEAD moved from .*refs\/heads\/main \(moved\).*The staged changes are different/s);
    assert.deepEqual(all.map(branchOf), ['dev', 'dev', 'dev']);
  });

  it('stops, with nothing run, after a change between the question and the page', async () => {
    let first = true;
    const notes = await smart(() => undefined, () => {
      if (first) moveMain();
      first = false;
    });
    assert.deepEqual(notes, [], 'the page did not see it');
    assert.deepEqual(all.map(branchOf), ['main', 'main', 'main']);
    assert.equal(git(all[0] as string, 'stash', 'list'), '');
  });

  it('stops, with nothing run, after a change that comes after the last Continue, also when the page named one before', async () => {
    let again = '';
    closing = (page) => {
      if (page !== 1) return;
      moveMain();
      again = headOf(all[0] as string);
    };
    const notes = await smart((page) => { if (page === 1) moveMain(); });
    assert.equal(notes.length, 1, 'the first one was named');
    assert.notEqual(again, '', 'the control: the second one was made');
    assert.deepEqual(all.map(branchOf), ['main', 'main', 'main']);
    assert.equal(git(all[0] as string, 'stash', 'list'), '');
  });

  it('stops, with nothing run, after a file was written again with the same text, which the page does not detect', async () => {
    const notes = await smart((page) => { if (page === 1) writeFileSync(join(all[0] as string, 'drift.txt'), lines('1', 'eight')); });
    assert.deepEqual(notes, [], 'the page did not see it');
    assert.deepEqual(all.map(branchOf), ['main', 'main', 'main']);
    assert.equal(git(all[0] as string, 'stash', 'list'), '');
  });
});
