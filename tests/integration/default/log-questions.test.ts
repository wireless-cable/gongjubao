import * as assert from 'node:assert/strict';
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { commitContext, refContext } from '../../../src/core/log/menu';
import type { ToQuestion } from '../../../src/core/question';
import type { Seen } from '../../../src/core/review/fingerprint';
import { ticketFor, type Plan, type PlanStep } from '../../../src/core/review/plan';
import { rowContext } from '../../../src/core/tree-page';
import type { BranchesPage } from '../../../src/branches/branch-pages';
import { BranchesPopup } from '../../../src/branches/popup';
import type { PageQuestions } from '../../../src/notify/question';
import { api as extension, git, hideBranches, hideChanges, reset, root, waitFor, whileUntrusted, withWorkspaceSettings } from '../support/harness';

/**
 * IT-NTF-024 — the questions of the Log, the History and the rebase editor, and those of the actions on a branch, over the view and in
 * the popup.
 *
 * @covers REQ-NTF-021, REQ-RWR-004, REQ-RWR-010, REQ-RWR-045, REQ-RWR-062, REQ-APL-013, REQ-SYN-011, REQ-SYN-035, REQ-SYN-039, REQ-HIS-021
 *
 * The real views are open, so each question goes to a real page; the answer is given as the page's message. Each outcome
 * is read from git and the disk. E2E-NTF-024 presses the keys in the page.
 */
interface Popup { text: string; detail?: string; buttons: string[]; close?: string }
interface Case {
  name: string;
  view: 'log' | 'history' | 'branches';
  start(): Promise<unknown[]>;
  picks?: { showQuickPick?: ((items: any[]) => unknown)[]; showInputBox?: string[] };
  title: string;
  text: RegExp;
  list?: () => string[];
  buttons: string[];
  popupButtons?: string[];
  safe?: true;
  /** Protects the branch, which the other cases rewrite. */
  protect?: true;
  setup(): void | Promise<void>;
  /** What another program changes while the question is open, and back when the action would ask something else after it. */
  meanwhile(): void;
  again?(): void;
  state(): string;
  done(): void;
}

describe('IT-NTF-024 — the Log, the History and the rebase editor ask their questions over the page', function () {
  this.timeout(120_000);
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { showWarningMessage: window.showWarningMessage, showErrorMessage: window.showErrorMessage, showInformationMessage: window.showInformationMessage, showQuickPick: window.showQuickPick, showInputBox: window.showInputBox, createInputBox: window.createInputBox };
  let popups: Popup[] = [];
  let told: string[] = [];
  let button: string | undefined;
  const branches = ['ask-one', 'ask-two', 'ask-log'];
  const file = () => join(root(), 'ask.txt');
  const read = () => { try { return readFileSync(file(), 'utf8'); } catch { return ''; } };
  const tip = (ref: string) => git('for-each-ref', '--format=%(objectname)', ref).trim();
  const head = () => git('rev-parse', 'HEAD').trim();
  const state = () => JSON.stringify([head(), git('rev-parse', '--abbrev-ref', 'HEAD').trim(), read()]);
  const onRemote = (ref: string) => git('ls-remote', 'origin', ref).trim().split('\t')[0]!;
  const lines = (first: string, last: string) => `${first}\n${Array.from({ length: 20 }, (_, at) => at).join('\n')}\n${last}\n`;
  /** A commit of `ask.txt` on the branch that is checked out. */
  const commit = (subject: string, text = `${subject}\n`) => {
    writeFileSync(file(), text);
    git('add', 'ask.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', subject);
    return head();
  };
  /** A commit on `parent` that touches no file on disk. */
  const loose = (subject: string, parent = 'main') => git('commit-tree', '--no-gpg-sign', '-p', parent, '-m', subject, `${parent}^{tree}`).trim();
  const later = () => { git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'later'); };

  beforeEach(async () => {
    await reset();
    // A page that an earlier suite showed is not the one of this case.
    await hide();
    git('checkout', '-q', '-b', 'ask-log');
    commit('ask first');
    popups = [];
    told = [];
    button = undefined;
    const message = async (text: string, options?: { modal?: boolean; detail?: string }, ...buttons: (string | vscode.MessageItem)[]) => {
      if (options?.modal !== true) {
        told.push(text);
        return undefined;
      }
      const items = buttons.map((each) => (typeof each === 'string' ? { title: each } : each));
      const close = items.find((each) => each.isCloseAffordance)?.title;
      popups.push({ text, ...(options.detail === undefined ? {} : { detail: options.detail }), buttons: items.map((each) => each.title), ...(close === undefined ? {} : { close }) });
      return buttons.find((each) => (typeof each === 'string' ? each : each.title) === button);
    };
    window.showWarningMessage = message;
    window.showInformationMessage = message;
    window.showErrorMessage = message;
  });
  afterEach(async () => {
    Object.assign(window, saved);
    await hide();
    for (const operation of ['rebase', 'cherry-pick', 'revert', 'merge']) try { git(operation, '--abort'); } catch { /* none open */ }
    git('checkout', '-q', '--force', 'main');
    for (const name of branches) {
      if (tip(`refs/heads/${name}`)) git('branch', '-q', '-D', name);
      if (onRemote(`refs/heads/${name}`)) git('push', '-q', 'origin', '--delete', name);
    }
    git('fetch', '-q', '--prune', 'origin');
    await reset();
  });

  const questionsOf = async (view: Case['view'] | 'rebase'): Promise<Pick<PageQuestions, 'canAsk' | 'last' | 'takes'>> => {
    const parts = await extension() as unknown as { graph: { questions: PageQuestions }; history: { questions: PageQuestions }; rebaseEditor: { questions: PageQuestions; nonce: string }; branchListTree: BranchesPage };
    const tree = parts.branchListTree;
    if (view === 'branches') return { get canAsk() { return tree.canAsk; }, get last() { return tree.question; }, takes: (raw) => { void tree.receive(raw as Parameters<BranchesPage['receive']>[0]); return true; } };
    if (view !== 'rebase') return { log: parts.graph, history: parts.history }[view].questions;
    const { questions, nonce } = parts.rebaseEditor;
    return { get canAsk() { return questions.canAsk; }, get last() { return questions.last; }, takes: (raw) => questions.takes({ ...raw as object, nonce }) };
  };
  async function hide(): Promise<void> {
    await hideBranches();
    await hideChanges();
    const pages = [await questionsOf('log'), await questionsOf('history')];
    await waitFor(() => pages.every((page) => !page.canAsk), 'the Log and the History to be hidden');
  }
  async function show(view: Case['view']) {
    const { repositories, branchList, graph } = await extension();
    await repositories.rescan();
    if (view === 'branches') await branchList.refresh();
    if (view === 'history') await vscode.commands.executeCommand('gongjubao.showHistory', vscode.Uri.file(file()));
    else await vscode.commands.executeCommand(`gongjubao.${view === 'log' ? 'graph' : view}.focus`);
    const page = await questionsOf(view);
    await waitFor(() => page.canAsk, `the ${view} page to run`);
    if (view === 'log') {
      await graph.reload();
      await waitFor(() => (graph as unknown as { owns(hash: string): boolean }).owns(head()), 'the Log to list HEAD');
    }
    return page;
  }
  const inLog = async (hash: string, selection = [hash]) => [{ ...commitContext({ hash, selection, merge: false, tip: null }), webview: 'gongjubao.graph' }];
  async function inBranches(label: string): Promise<unknown[]> {
    const page = (await extension()).branchListTree as unknown as BranchesPage;
    const find = () => (page.posted.at(-1)?.rows ?? []).find((each) => each.label === label);
    await waitFor(() => find() !== undefined, `the row ${label}`);
    return [rowContext(find()!.id, find()!.viewItem)];
  }
  const run = async (one: Case): Promise<unknown> => {
    const quick = [...(one.picks?.showQuickPick ?? [])];
    const typed = [...(one.picks?.showInputBox ?? [])];
    window.showQuickPick = async (items: unknown) => quick.shift()?.(await items as any[]);
    window.showInputBox = async () => typed.shift();
    const [command, ...args] = await one.start();
    return vscode.commands.executeCommand(command as string, ...args);
  };
  async function next(page: Awaited<ReturnType<typeof questionsOf>>, before: ToQuestion | undefined): Promise<ToQuestion> {
    await waitFor(() => page.last !== before || popups.length > 0, () => `the question; told: ${told.join(' | ')}`);
    assert.deepEqual(popups, [], 'no popup');
    return page.last!;
  }
  const answer = (page: Awaited<ReturnType<typeof questionsOf>>, asked: ToQuestion, confirm = true, more?: number) =>
    page.takes({ type: 'answer', id: asked.id, confirm, choice: 0, checked: false, ...(more === undefined ? {} : { more }) });
  const words = ({ question }: ToQuestion) => ({
    title: question.title, text: question.options[0]!.text.off, list: question.options[0]!.files.map((each) => each.path),
    buttons: [question.confirm!, ...(question.more ?? [])], safe: question.safe,
  });
  const pick = (label: RegExp) => (items: any[]) => items.find((item) => label.test(item.label ?? item));

  const CASES: Case[] = [
    {
      name: 'Reset Hard', view: 'log', start: async () => ['gongjubao.resetToHere', ...await inLog(git('rev-parse', 'main').trim())], picks: { showQuickPick: [pick(/^Hard/)] },
      title: 'Reset ask-log to 00000000?', text: /will discard all uncommitted changes in the working tree\. This cannot be undone\./, buttons: ['Reset Hard'],
      setup: () => undefined, meanwhile: () => writeFileSync(file(), 'edited\n'), again: () => { git('checkout', '-q', '--', 'ask.txt'); },
      state, done: () => assert.equal(head(), git('rev-parse', 'main').trim()),
    },
    {
      name: 'Drop Commit', view: 'log', start: async () => ['gongjubao.dropCommits', ...await inLog(git('log', '-1', '--format=%H', '--grep=ask first').trim())],
      title: 'Do you want to drop 1 commit from the ask-log branch?', text: /^$/, buttons: ['Drop Commits'],
      setup: () => undefined, meanwhile: later, state, done: () => assert.equal(git('log', '--format=%s', 'main..').trim(), 'later'),
    },
    {
      name: 'Stash and Continue before a rewrite', view: 'log', start: async () => ['gongjubao.resetToHere', ...await inLog(git('rev-parse', 'main').trim())], picks: { showQuickPick: [pick(/^Mixed/)] },
      title: 'Reset Current Branch to Here… needs a clean working tree.', text: /^$/, buttons: ['Stash and Continue'],
      setup: () => { git('checkout', '-q', '--', '.'); writeFileSync(join(root(), 'README.md'), 'edited\n'); },
      meanwhile: later, state: () => `${state()} ${git('stash', 'list')}`,
      done: () => { assert.equal(head(), git('rev-parse', 'main').trim()); assert.equal(readFileSync(join(root(), 'README.md'), 'utf8'), 'edited\n'); },
    },
    {
      name: 'Revert of the changes to a file', view: 'log', start: async () => ['gongjubao.revertFile', git('rev-parse', 'HEAD').trim(), 'ask.txt', (await extension() as unknown as { graph: { questions: unknown } }).graph.questions],
      title: 'Revert the changes 000000000000 made to ask.txt?', text: /The file on disk changes, and this cannot be undone here\./, buttons: ['Revert'],
      setup: () => { commit('ask second', lines('one', 'two')); }, meanwhile: () => writeFileSync(file(), lines('one', 'three')), again: () => { git('checkout', '-q', '--', 'ask.txt'); },
      state, done: () => assert.equal(read(), 'ask first\n'),
    },
    {
      name: 'Get Version', view: 'history', start: async () => ['gongjubao.getVersion', git('rev-parse', 'HEAD~1').trim(), 'ask.txt', (await extension() as unknown as { history: { questions: unknown } }).history.questions],
      title: 'Overwrite ask.txt in the working tree with its content at 00000000?', text: /Local changes to this file will be lost\./, buttons: ['Overwrite'],
      setup: () => { commit('ask second'); }, meanwhile: () => writeFileSync(file(), 'edited\n'), state, done: () => assert.equal(read(), 'ask first\n'),
    },
    {
      name: 'Add Commits to Remote Branch', view: 'log', start: async () => ['gongjubao.addCommitsToRemoteBranch', ...await inLog(head())], picks: { showQuickPick: [pick(/^origin\/ask-one$/)] },
      title: 'Add commits to origin/ask-one?', text: /Copy 1 commit onto origin\/ask-one\?/, buttons: ['Add Commits'],
      setup: () => { git('push', '-q', 'origin', 'main:refs/heads/ask-one'); git('fetch', '-q', 'origin'); },
      meanwhile: () => { git('push', '-q', 'origin', `${loose('there')}:refs/heads/ask-one`); git('fetch', '-q', 'origin'); },
      state: () => onRemote('refs/heads/ask-one'),
      done: () => { git('fetch', '-q', 'origin'); assert.equal(git('log', '--format=%s', 'main..origin/ask-one').trim(), 'ask first\nthere'); },
    },
    {
      name: 'Delete Branch on a branch label', view: 'log', start: async () => ['gongjubao.deleteBranch', { ...refContext('ask-one', 'localBranch'), webview: 'gongjubao.graph' }],
      title: 'Delete ask-one?', text: /./, buttons: ['Delete Anyway', 'View Commits'], popupButtons: ['View Commits', 'Delete Anyway'],
      setup: () => { git('branch', 'ask-one', loose('only here')); }, meanwhile: () => { git('branch', '-f', 'ask-one', loose('later', 'ask-one')); },
      state: () => tip('refs/heads/ask-one'), done: () => assert.equal(tip('refs/heads/ask-one'), ''),
    },
    {
      name: 'Force Push', view: 'branches', start: async () => ['gongjubao.forcePush', ...await inBranches('ask-one')], picks: { showQuickPick: [(items) => items[0]] },
      title: 'Force push ask-one to origin?', text: /It may overwrite commits at the remote\.[^]*Commits on origin\/ask-one that this push would drop:$/, buttons: ['Force Push'],
      list: () => [`${git('rev-parse', '--short', 'origin/ask-one').trim()} there`],
      setup: () => {
        git('branch', 'ask-one', loose('there'));
        git('push', '-q', 'origin', 'ask-one');
        git('branch', '-f', 'ask-one', loose('here'));
      },
      // As a fetch would leave it: with this commit in the reflog of the branch, the lease and --force-if-includes both let the push through.
      meanwhile: () => {
        const here = tip('refs/heads/ask-one');
        git('branch', '-f', 'ask-one', loose('there too', 'origin/ask-one'));
        git('push', '-q', 'origin', 'ask-one');
        git('branch', '-f', 'ask-one', here);
      },
      state: () => onRemote('refs/heads/ask-one'), done: () => assert.equal(onRemote('refs/heads/ask-one'), tip('refs/heads/ask-one')),
    },
    {
      name: 'Rebase of commits on a protected branch', view: 'branches', start: async () => ['gongjubao.rebaseOnto', ...await inBranches('ask-two')], picks: { showQuickPick: [() => []] },
      title: 'Rebasing Published Commit', text: /already pushed to a protected branch/, buttons: ['Rebase Anyway'],
      protect: true, setup: () => { git('push', '-q', '-u', 'origin', 'ask-log'); git('branch', 'ask-two', loose('base')); },
      meanwhile: later, again: () => { git('reset', '-q', '--hard', 'HEAD~1'); }, state, done: () => assert.equal(git('merge-base', 'HEAD', 'ask-two').trim(), tip('refs/heads/ask-two')),
    },
    {
      name: 'Pull over local changes', view: 'branches', start: async () => ['gongjubao.pull', ...await inBranches('ask-log')], picks: { showQuickPick: [() => []], showInputBox: ['ask-one'] },
      title: 'Your local changes to 1 file would be overwritten by pull.', text: /^$/, list: () => ['ask.txt'], safe: true, buttons: ['Smart Pull', 'Force Pull', 'Show Files (1)…'],
      setup: () => {
        const base = commit('ask lines', lines('one', 'two'));
        git('push', '-q', 'origin', `${commit('theirs', lines('theirs', 'two'))}:refs/heads/ask-one`);
        git('reset', '-q', '--hard', base);
        writeFileSync(file(), lines('one', 'mine'));
      },
      meanwhile: () => writeFileSync(file(), lines('one', 'mine too')), state, done: () => assert.equal(read(), lines('theirs', 'mine too')),
    },
  ];
  const noHashes = (text: string) => text.replace(/\b[0-9a-f]{7,40}\b/g, (hash) => '0'.repeat(hash.length));

  for (const one of CASES) {
    it(`${one.name}: over the view, in the popup when it is hidden, and not when it changed meanwhile`, () => withWorkspaceSettings({ 'gongjubao.protectedBranches': one.protect ? ['main', 'ask-log'] : ['main'] }, async () => {
      await one.setup();
      let page = await show(one.view);
      const start = one.state();
      let before = page.last;
      let done = run(one);
      const first = await next(page, before);
      const seen = words(first);
      assert.deepEqual([noHashes(seen.title), seen.buttons, seen.safe], [one.title, one.buttons, one.safe]);
      assert.match(seen.text, one.text);
      if (one.list) assert.deepEqual(seen.list, one.list());
      answer(page, first, false);
      await done;
      assert.equal(one.state(), start, 'Cancel changes nothing');
      assert.deepEqual(popups, []);

      await hide();
      await run(one);
      const [popup, ...others] = popups.splice(0) as Popup[];
      assert.deepEqual([popup?.buttons, others], [one.popupButtons ?? one.buttons, []]);
      const said = `${popup!.text} ${popup!.detail ?? ''}`.replace(/\s+/g, ' ');
      for (const part of [...seen.text.split(/\n+|(?<=[.?:]) /), ...seen.list]) assert.ok(said.includes(part.replace(/\s+/g, ' ')), `the popup does not say "${part}": ${said}`);
      assert.equal(one.state(), start, 'nor does the popup\'s');

      page = await show(one.view);
      before = page.last;
      told = [];
      done = run(one);
      const second = await next(page, before);
      one.meanwhile();
      const changed = one.state();
      answer(page, second);
      await done;
      assert.equal(one.state(), changed, 'the answer was for the state before');
      assert.match(told.join(' | '), /was not (started|deleted)[^]*(changed while the question was open|it changed after the question|it moved to \w+ after the question)/);
      one.again?.();

      page = await show(one.view);
      before = page.last;
      done = run(one);
      answer(page, await next(page, before));
      await done;
      one.done();
      assert.deepEqual(popups, []);
    }));
  }

  /** Runs `body` in review mode; the page for `command` is open while `change` runs, and is then continued. */
  async function reviewed(command: string, change: (seen: Seen) => void, body: () => Promise<void>): Promise<void> {
    const executor = (await extension()).repositories.git as unknown as { reviewer: unknown };
    const real = executor.reviewer;
    executor.reviewer = {
      level: () => 'some',
      review: async (plan: Plan, executable: (step: PlanStep) => string, _signal: unknown, _gate: unknown, seen: Seen) => {
        if (plan.steps.some((step) => step.argv.includes(command))) change(seen);
        return ticketFor(plan, executable);
      },
    };
    try { await body(); } finally { executor.reviewer = real; }
  }
  /** A new commit while the page is open; `named`: as the page fills `seen`, for a change that the user continued with. */
  const moves = (seen: Seen, named: boolean) => {
    const from = head();
    later();
    if (named) for (const name of ['head', 'refs/heads/ask-log']) seen.set(name, { from, to: head() });
  };

  it('Get Version goes on after a commit that the review page named, and keeps an edit that came while the page was open', async () => {
    const one = CASES.find((each) => each.name === 'Get Version')!;
    await one.setup();
    let edited = false;
    await reviewed('restore', (seen) => { moves(seen, true); if (edited) one.meanwhile(); }, async () => {
      for (edited of [true, false]) {
        const page = await show('history');
        const before = page.last;
        const done = run(one);
        answer(page, await next(page, before));
        await done;
        assert.equal(read(), edited ? 'edited\n' : 'ask first\n', told.join(' | '));
        git('reset', '-q', '--hard', 'HEAD~1');
      }
    });
  });

  it('Rebase of a branch with an upstream goes on after a commit that the review page named, and stops after one that it did not', () => withWorkspaceSettings({ 'gongjubao.protectedBranches': ['main', 'ask-log'] }, async () => {
    const one = CASES.find((each) => each.name === 'Rebase of commits on a protected branch')!;
    await one.setup();
    let named = false;
    await reviewed('rebase', (seen) => moves(seen, named), async () => {
      for (named of [false, true]) {
        const page = await show('branches');
        const before = page.last;
        const done = run(one);
        answer(page, await next(page, before));
        await done;
        assert.equal(git('merge-base', 'HEAD', 'ask-two').trim() === tip('refs/heads/ask-two'), named, told.join(' | '));
        assert.match(git('log', '-1', '--format=%s'), /^later/);
        if (!named) git('reset', '-q', '--hard', 'HEAD~1');
      }
    });
  }));

  it('Force Pull asks a second time over the view, and an edit between keeps the file', async () => {
    const one = CASES.at(-1)!;
    await one.setup();
    for (const edited of [true, false]) {
      const page = await show('branches');
      const before = page.last;
      const done = run(one);
      const first = await next(page, before);
      answer(page, first, true, 0);
      const second = await next(page, first);
      assert.deepEqual(words(second), { title: 'Discard your local changes to 1 file and pull?', text: 'They are put in a stash, staged and unstaged alike, so `git stash pop` can bring them back.', list: ['ask.txt'], buttons: ['Discard and Pull'], safe: undefined });
      if (edited) one.meanwhile();
      const start = state();
      answer(page, second);
      await done;
      if (edited) assert.equal(state(), start);
      else assert.equal(read(), lines('theirs', 'two'));
      assert.equal(git('stash', 'list').trim().split('\n').filter(Boolean).length, edited ? 0 : 1);
    }
    assert.deepEqual(popups, []);
  });

  const cases = (name: string) => CASES.find((one) => one.name === name)!;

  it('Reset Hard goes on when a log file grows, and stops when a file that the commit writes over changed, also an ignored one', async () => {
    const one = cases('Reset Hard');
    const exclude = join(root(), git('rev-parse', '--git-path', 'info/exclude').trim());
    const excluded = readFileSync(exclude, 'utf8');
    const readme = join(root(), 'README.md');
    const text = readFileSync(readme, 'utf8');
    git('rm', '-q', '--cached', 'README.md');
    git('commit', '-q', '--no-gpg-sign', '-m', 'without the file');
    writeFileSync(join(root(), 'server.log'), 'one\n');
    try {
      for (const ignored of [false, true]) {
        if (ignored) appendFileSync(exclude, '/README.md\n');
        const page = await show('log');
        const before = page.last;
        told = [];
        const done = run(one);
        const asked = await next(page, before);
        appendFileSync(readme, 'mine\n');
        const start = head();
        answer(page, asked);
        await done;
        assert.equal(head(), start, `ignored: ${ignored}`);
        assert.match(readFileSync(readme, 'utf8'), /mine\n$/);
        assert.match(told.join(' | '), /Reset was not started/);
      }
      const page = await show('log');
      const before = page.last;
      const done = run(one);
      const asked = await next(page, before);
      appendFileSync(join(root(), 'server.log'), 'two\n');
      answer(page, asked);
      await done;
      one.done();
      assert.equal(readFileSync(readme, 'utf8'), text);
      assert.equal(readFileSync(join(root(), 'server.log'), 'utf8'), 'one\ntwo\n');
    } finally {
      writeFileSync(exclude, excluded);
      rmSync(join(root(), 'server.log'), { force: true });
    }
  });

  it('Restore after a Reset Hard asks over the Log, with the commits that leave the branch', async () => {
    const was = head();
    const page = await show('log');
    const message = window.showInformationMessage as (...args: unknown[]) => Promise<unknown>;
    window.showInformationMessage = async (text: string, ...rest: unknown[]) => (rest.includes('Restore previous HEAD') ? 'Restore previous HEAD' : message(text, ...rest));
    let before = page.last;
    const done = run(cases('Reset Hard'));
    const first = await next(page, before);
    answer(page, first);
    await done;
    before = first;
    const restore = await next(page, before);
    const seen = words(restore);
    assert.deepEqual([noHashes(seen.title), seen.list, seen.buttons], ['Restore ask-log to 00000000?', [], ['Restore previous HEAD']]);
    assert.match(seen.text, /^Uncommitted changes are kept;/);
    answer(page, restore);
    await waitFor(() => head() === was && read() === 'ask first\n', 'the branch to go back');
    assert.deepEqual(popups, []);
  });

  it('Force Push stops when a fetch brings the first known commit of the remote branch', () => withWorkspaceSettings({ 'gongjubao.useSafeForcePush': false }, async () => {
    const one = cases('Force Push');
    await one.setup();
    const there = onRemote('refs/heads/ask-one');
    git('update-ref', '-d', 'refs/remotes/origin/ask-one');
    const page = await show('branches');
    const before = page.last;
    const done = run(one);
    const asked = await next(page, before);
    assert.deepEqual(words(asked).list, []);
    assert.match(words(asked).text, /The state of origin\/ask-one is not known here/);
    git('fetch', '-q', 'origin');
    assert.equal(tip('refs/remotes/origin/ask-one'), there);
    answer(page, asked);
    await done;
    assert.equal(onRemote('refs/heads/ask-one'), there);
    assert.match(told.join(' | '), /Force Push was not started/);
  }));

  it('Force Push lists and compares the ref where the refspec of the remote puts a branch without an upstream', () => withWorkspaceSettings({ 'gongjubao.useSafeForcePush': false }, async () => {
    const one = cases('Force Push');
    await one.setup();
    const standard = git('config', '--get-all', 'remote.origin.fetch').trim();
    git('config', 'remote.origin.fetch', '+refs/heads/*:refs/remotes/mirror/*');
    try {
      git('update-ref', '-d', 'refs/remotes/origin/ask-one');
      git('fetch', '-q', 'origin');
      const there = tip('refs/remotes/mirror/ask-one');
      const page = await show('branches');
      const before = page.last;
      const done = run(one);
      const asked = await next(page, before);
      assert.deepEqual(words(asked).list, [`${git('rev-parse', '--short', there).trim()} there`]);
      git('push', '-q', 'origin', `${loose('there too', there)}:refs/heads/ask-one`);
      git('fetch', '-q', 'origin');
      const now = onRemote('refs/heads/ask-one');
      assert.notEqual(now, there);
      answer(page, asked);
      await done;
      assert.equal(onRemote('refs/heads/ask-one'), now, 'the commit that nobody saw stays');
      assert.match(told.join(' | '), /Force Push was not started/);
    } finally {
      git('config', 'remote.origin.fetch', standard);
      for (const ref of git('for-each-ref', '--format=%(refname)', 'refs/remotes/mirror').split('\n').filter(Boolean)) git('update-ref', '-d', ref);
    }
  }));

  it('Force Push sends the kind of force that its question named, with the commit that it listed', async () => {
    const one = cases('Force Push');
    const { repositories } = await extension();
    const pushes: string[] = [];
    const watching = repositories.git.observe((record) => { if (record.args.includes('push')) pushes.push(record.args.join(' ')); });
    const setting = (value: boolean | undefined) => vscode.workspace.getConfiguration('gongjubao').update('useSafeForcePush', value, vscode.ConfigurationTarget.Global);
    try {
      for (const safe of [true, false]) {
        await one.setup();
        const there = tip('refs/remotes/origin/ask-one');
        await setting(safe);
        const page = await show('branches');
        const before = page.last;
        const done = run(one);
        const asked = await next(page, before);
        await setting(!safe);
        answer(page, asked);
        await done;
        one.done();
        const sent = pushes.at(-1)!;
        assert.equal(sent.includes('--force-if-includes'), safe, sent);
        assert.equal(sent.includes(`--force-with-lease=refs/heads/ask-one:${there} `), !safe, sent);
        git('push', '-q', 'origin', '--delete', 'ask-one');
        git('branch', '-q', '-D', 'ask-one');
      }
    } finally {
      watching.dispose();
      await setting(undefined);
    }
  });

  it('Force Push from the message after an Amend asks over the Changes view, on the branch of that repository', async () => {
    await cases('Force Push').setup();
    git('push', '-q', 'origin', 'ask-log');
    const { changesPage, repositories } = await extension() as unknown as { changesPage: BranchesPage; repositories: { rescan(): Promise<void> } };
    await repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.changes.focus');
    await waitFor(() => changesPage.canAsk, 'the Changes page to run');
    const before = changesPage.question;
    window.showQuickPick = async (items: unknown) => (await items as unknown[])[0];
    const done = vscode.commands.executeCommand('gongjubao.forcePush', { root: root() }, changesPage);
    await waitFor(() => changesPage.question !== before || popups.length > 0, () => `the question; told: ${told.join(' | ')}`);
    assert.deepEqual(popups, []);
    const asked = changesPage.question!;
    assert.equal(asked.question.title, 'Force push ask-log to origin?');
    await changesPage.receive({ type: 'answer', id: asked.id, confirm: false, choice: 0, checked: false });
    await done;
  });

  it('Push of the branches popup asks over the page where the popup was started, when the push is rejected', async () => {
    await cases('Force Push').setup();
    const page = await show('log');
    const { repositories } = await extension();
    const there = onRemote('refs/heads/ask-one');
    const message = window.showWarningMessage as (...args: unknown[]) => Promise<unknown>;
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => (rest.includes('Force push anyway') ? 'Force push anyway' : message(text, ...rest));
    window.showQuickPick = async (items: unknown) => (await items as unknown[])[0];
    const never = undefined as never;
    const popup = new BranchesPopup(repositories as never, never, never, never);
    const before = page.last;
    const done = popup.runAction({ name: 'ask-one', ref: 'refs/heads/ask-one' } as never, 'push', repositories.all[0] as never, page as never);
    const asked = await next(page, before);
    assert.equal(asked.question.title, 'Force push ask-one to origin?');
    answer(page, asked, false);
    await done;
    assert.equal(onRemote('refs/heads/ask-one'), there);
  });

  it('a hidden Log cancels its question', async () => {
    const page = await show('log');
    const start = state();
    const before = page.last;
    const done = run(CASES[1]!);
    const asked = await next(page, before);
    await vscode.commands.executeCommand('workbench.action.closePanel');
    await done;
    answer(page, asked);
    assert.equal(state(), start);
  });

  describe('the rebase editor', () => {
    const send = async (message: Record<string, unknown>) => ((await extension()).rebaseEditor as unknown as { handle(raw: unknown): Promise<void> }).handle(message);
    const panel = async () => ((await extension()).rebaseEditor as unknown as { panel: vscode.WebviewPanel | undefined }).panel;
    const subjects = async () => ((await extension()).rebaseEditor as unknown as { rows: { rest: string }[] }).rows.map((row) => row.rest.replace(/^#\s*/, ''));
    afterEach(async () => { ((await extension()).rebaseEditor as unknown as { finish(plan: undefined): void }).finish(undefined); });

    /** The input boxes in turn: what is typed, and whether Enter ends it; the values they opened with go to `shown`. */
    const typing = (shown: string[], ...turns: [text: string | undefined, accept: boolean][]) => {
      window.createInputBox = () => {
        const turn = turns.shift();
        assert.ok(turn, 'an input box more than expected');
        const on: { accept?: () => void; hide?: () => void } = {};
        const box = {
          value: '', title: '', prompt: '',
          onDidAccept: (listener: () => void) => { on.accept = listener; }, onDidHide: (listener: () => void) => { on.hide = listener; },
          hide: () => on.hide?.(), dispose: () => undefined,
          show: () => {
            shown.push(box.value);
            box.value = turn[0] ?? box.value;
            if (turn[1]) on.accept?.();
            else on.hide?.();
          },
        };
        return box;
      };
    };
    async function open() {
      commit('ask second');
      commit('ask third', 'ask third\n');
      const log = await show('log');
      assert.ok(log.canAsk);
      const done = Promise.resolve(vscode.commands.executeCommand('gongjubao.interactiveRebase', ...await inLog(git('rev-parse', 'HEAD~1').trim())));
      await waitFor(async () => (await panel()) !== undefined, 'the editor');
      const page = await questionsOf('rebase');
      await waitFor(() => page.canAsk, () => `the page of the editor to run; told: ${told.join(' | ')}`);
      return { page, done };
    }

    it('Escape on an edited plan asks over the page: Continue Rebasing keeps it, Discard leaves it', async () => {
      const { page, done } = await open();
      const start = state();
      await send({ type: 'move', from: 0, to: 1 });
      const plan = await subjects();
      await waitFor(() => page.canAsk, 'the page drawn again');
      let left = send({ type: 'escape' });
      const first = await next(page, undefined);
      assert.deepEqual([first.question.title, first.question.confirm, first.question.cancel], ['Discard changes and cancel rebase?', 'Discard', 'Continue Rebasing']);
      answer(page, first, false);
      await left;
      assert.ok(await panel(), 'the editor stays');
      assert.deepEqual(await subjects(), plan);
      left = send({ type: 'escape' });
      answer(page, await next(page, first));
      await Promise.all([left, done]);
      assert.equal(await panel(), undefined);
      assert.equal(state(), start);
      assert.deepEqual(popups, []);
    });

    it('a cancelled Reword of a typed message asks over the page: Keep Editing goes back to the text', async () => {
      const { page, done } = await open();
      const shown: string[] = [];
      typing(shown, ['typed', true], [undefined, false], ['typed again', true], [undefined, false]);
      await send({ type: 'action', index: 0, action: 'reword' });
      await waitFor(() => page.canAsk, 'the page drawn again');
      let left = send({ type: 'action', index: 0, action: 'reword' });
      const first = await next(page, undefined);
      assert.deepEqual([first.question.title, first.question.confirm, first.question.cancel], ['Cancel Reword', 'Cancel Reword', 'Keep Editing']);
      answer(page, first, false);
      await left;
      assert.deepEqual(shown.slice(1), ['typed', 'typed']);
      await waitFor(() => page.canAsk, 'the page drawn again');
      left = send({ type: 'action', index: 0, action: 'reword' });
      answer(page, await next(page, first));
      await left;
      await send({ type: 'escape' });
      await done;
      assert.deepEqual(popups, [], 'the plan is the first one again');
    });

    it('text that was typed and left with Escape is not lost: Keep Editing shows it again', async () => {
      const { page, done } = await open();
      const shown: string[] = [];
      typing(shown, ['typed and left', false], [undefined, false], [undefined, true]);
      const left = send({ type: 'action', index: 0, action: 'reword' });
      let asked: ToQuestion | undefined;
      for (let turn = 0; turn < 2; turn++) {
        asked = await next(page, asked);
        assert.equal(asked.question.title, 'Cancel Reword');
        answer(page, asked, false);
      }
      await left;
      assert.deepEqual(shown.slice(1), ['typed and left', 'typed and left']);
      await waitFor(() => page.canAsk, 'the page drawn again');
      const escaped = send({ type: 'escape' });
      answer(page, await next(page, asked));
      await Promise.all([escaped, done]);
    });

    it('a second Interactive Rebase shows the open editor, and the first one goes on', async () => {
      const { done } = await open();
      const first = await panel();
      await vscode.commands.executeCommand('gongjubao.interactiveRebase', ...await inLog(git('rev-parse', 'HEAD~1').trim()));
      assert.equal(await panel(), first);
      assert.ok(first!.visible);
      const second = await ((await extension()).rebaseEditor as unknown as { edit(rows: unknown[], base: string): Promise<unknown> }).edit([], 'another');
      assert.deepEqual([second, await panel()], [undefined, first]);
      await send({ type: 'escape' });
      await done;
      assert.equal(await panel(), undefined);
    });

    it('the discard of a plan is asked also in an untrusted workspace, and the closed tab stays closed', async () => {
      const { done } = await open();
      const start = state();
      await send({ type: 'move', from: 0, to: 1 });
      await whileUntrusted(async () => {
        button = 'Discard';
        (await panel())!.dispose();
        await waitFor(() => popups.length > 0 || told.length > 0, 'the question');
        assert.deepEqual([popups.map((each) => each.text), told], [['Discard changes and cancel rebase?'], []]);
        await done;
      });
      assert.equal(await panel(), undefined);
      assert.equal(state(), start);
    });

    for (const [name, base, asks] of [['Rebase with the editor first', 'main', false], ['a Rebase with nothing to do', 'HEAD', true]] as const) {
      it(`${name} stops when a commit comes while the editor is open`, async () => {
        git('branch', 'ask-two', loose('base', base));
        const branchesPage = await show('branches');
        const before = branchesPage.last;
        const done = run({ start: async () => ['gongjubao.rebaseOnto', ...await inBranches('ask-two')], picks: { showQuickPick: [(items: any[]) => items.filter((item) => item.id === 'interactive')] } } as unknown as Case);
        if (asks) answer(branchesPage, await next(branchesPage, before));
        await waitFor(async () => (await panel()) !== undefined, () => `the editor; told: ${told.join(' | ')}`);
        later();
        const start = state();
        await send({ type: 'start' });
        await done;
        assert.equal(state(), start);
        assert.match(told.join(' | '), /Rebase was not started/);
      });
    }

    it('a rebase of another branch stops when a commit comes on that branch while the editor is open', async () => {
      git('branch', 'ask-two', loose('base'));
      git('branch', 'ask-one', 'HEAD');
      await show('branches');
      const done = run({ start: async () => ['gongjubao.rebaseOnto', ...await inBranches('ask-two')], picks: { showQuickPick: [(items: any[]) => items.filter((item) => ['interactive', 'switchBranch'].includes(item.id)), pick(/^ask-one$/)] } } as unknown as Case);
      await waitFor(async () => (await panel()) !== undefined, () => `the editor; told: ${told.join(' | ')}`);
      const moved = loose('fetched', 'ask-one');
      git('branch', '-f', 'ask-one', moved);
      const start = state();
      await send({ type: 'start' });
      await done;
      assert.deepEqual([tip('refs/heads/ask-one'), state()], [moved, start]);
      assert.match(told.join(' | '), /Rebase was not started/);
    });

    it('a plan that moves another branch stops when a commit comes on that branch while the editor is open', async () => {
      git('config', 'rebase.updateRefs', 'true');
      try {
        const base = commit('ask second');
        git('branch', 'ask-one', 'HEAD');
        commit('ask third');
        await show('log');
        for (const name of ['Interactive Rebase', 'Rebase']) {
          told = [];
          const start = name === 'Rebase' ? async () => ['gongjubao.rebaseOnto', ...await inBranches('main')] : async () => ['gongjubao.interactiveRebase', ...await inLog(base)];
          if (name === 'Rebase') await show('branches');
          const done = run({ start, picks: { showQuickPick: [(items: any[]) => items.filter((item) => item.id === 'interactive')] } } as unknown as Case);
          await waitFor(async () => (await panel()) !== undefined, () => `the editor; told: ${told.join(' | ')}`);
          const moved = loose('fetched', 'ask-one');
          git('branch', '-f', 'ask-one', moved);
          const before = state();
          await send({ type: 'start' });
          await done;
          assert.deepEqual([tip('refs/heads/ask-one'), state()], [moved, before], name);
          assert.match(told.join(' | '), new RegExp(`${name} was not started`));
          git('branch', '-f', 'ask-one', base);
        }
      } finally {
        git('config', '--unset', 'rebase.updateRefs');
      }
    });

    it('a Rebase with the editor while a plan is open sets no file aside', async () => {
      const { done } = await open();
      git('branch', 'ask-two', loose('base'));
      writeFileSync(file(), 'edited\n');
      const first = await panel();
      const { repositories } = await extension();
      const stashes: string[] = [];
      const watching = repositories.git.observe((record) => { if (record.args.includes('push')) stashes.push(record.args.join(' ')); });
      try {
        await hide();
        button = 'Stash and Continue';
        await run({ start: async () => ['gongjubao.rebaseOnto', { name: 'ask-two', kind: 'localBranch' }], picks: { showQuickPick: [(items: any[]) => items.filter((item) => item.id === 'interactive')] } } as unknown as Case);
      } finally {
        watching.dispose();
      }
      assert.deepEqual(popups.map((each) => each.buttons), [['Stash and Continue']], 'the control: it got to the last question');
      assert.deepEqual([stashes, read(), await panel()], [[], 'edited\n', first]);
      git('checkout', '-q', '--', 'ask.txt');
      await send({ type: 'escape' });
      await done;
    });

    it('a closed tab asks in the popup, and Continue Rebasing opens the plan as it was', async () => {
      const { done } = await open();
      const start = state();
      await send({ type: 'move', from: 0, to: 1 });
      const plan = await subjects();
      const closed = (await panel())!;
      button = 'Continue Rebasing';
      closed.dispose();
      await waitFor(async () => ![undefined, closed].includes(await panel()), 'the editor again');
      assert.deepEqual(popups.splice(0), [{ text: 'Discard changes and cancel rebase?', buttons: ['Discard', 'Continue Rebasing'], close: 'Continue Rebasing' }]);
      assert.deepEqual(await subjects(), plan);
      button = 'Discard';
      (await panel())!.dispose();
      await done;
      assert.equal(state(), start);
    });
  });
});
