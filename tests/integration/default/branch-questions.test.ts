import * as assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import * as vscode from 'vscode';
import type { ToQuestion } from '../../../src/core/question';
import { rowContext } from '../../../src/core/tree-page';
import type { BranchesPage, WorktreesPage } from '../../../src/branches/branch-pages';
import { SwitchPage, type SwitchPageInput } from '../../../src/branches/switch-page';
import type { Seen } from '../../../src/core/review/fingerprint';
import { ticketFor, type Plan, type PlanStep } from '../../../src/core/review/plan';
import { api as extension, EXTENSION_ID, git, hideBranches, reset, root, trustFolder, waitFor, withBranchName } from '../support/harness';

/**
 * IT-NTF-023 — the questions of the Branches and Worktrees views, over the view and in the popup.
 *
 * @covers REQ-NTF-021, REQ-BRN-010, REQ-BRN-020, REQ-BRN-021, REQ-BRN-024, REQ-BRN-030, REQ-BRN-033, REQ-BRN-041, REQ-BRN-050, REQ-BRN-051, REQ-BRN-062, REQ-BRN-063
 *
 * The real views are open, so each question goes to a real page; the answer is given as the page's message. Each outcome
 * is read from git and the disk. E2E-NTF-023 presses the keys in the page.
 */
type Page = BranchesPage | WorktreesPage;
interface Popup { text: string; detail?: string; buttons: string[] }
interface Asked { title: string; text: string; list: string[]; buttons: string[] }
interface Case {
  name: string;
  view: 'branches' | 'worktrees';
  command: string;
  /** The row that the command is started on; without one it starts from the title bar or a key. */
  row?: string;
  /** What the picks before the question answer. */
  picks?: { showQuickPick?: ((items: any[]) => unknown)[]; showInputBox?: string[] };
  /** The name typed into New Branch. */
  typed?: string;
  /** Which choice of the question acts, when it has choices. */
  choice?: number;
  /** Which of `buttons` is the popup's to act. */
  button: string;
  title: string;
  list?: () => string[];
  /** The buttons over the view, and those of the popup when their order or their number is another one. */
  buttons: string[];
  popupButtons?: string[];
  /** The button with the focus: Cancel, unless the question has one that loses nothing. */
  safe?: true;
  setup(): void;
  /** What the user is told then, when it is not the common sentence. */
  says?: RegExp;
  /** What another program changes while the question is open. */
  meanwhile(): void;
  /** Puts that back, when the button could not act with it. */
  again?(): void;
  /** What must be the same until the answer. */
  state(): string;
  /** Checks what the button did. */
  done(): void;
}

describe('IT-NTF-023 — the Branches and Worktrees views ask their questions over the view', function () {
  this.timeout(90_000);
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { showWarningMessage: window.showWarningMessage, showErrorMessage: window.showErrorMessage, showInformationMessage: window.showInformationMessage, showQuickPick: window.showQuickPick, showInputBox: window.showInputBox };
  let popups: Popup[] = [];
  let errors: string[] = [];
  let button: string | undefined;
  let remote = '';
  let excluded = '';
  let undo: (() => void)[] = [];
  const exclude = () => join(root(), '.git/info/exclude');
  const wt = () => `${root()}-wt-ask`;
  const tip = (ref: string) => git('for-each-ref', '--format=%(objectname)', ref).trim();
  const head = () => `${git('rev-parse', 'HEAD').trim()} ${git('rev-parse', '--abbrev-ref', 'HEAD').trim()}`;
  const onRemote = (ref: string) => git('ls-remote', 'origin', ref).trim();
  /** A commit on `parent` that touches no file on disk. */
  const commit = (subject: string, parent = 'main') => git('commit-tree', '--no-gpg-sign', '-p', parent, '-m', subject, `${parent}^{tree}`).trim();
  const branches = ['ask-one', 'ask-two', 'ask-held', 'ask-new'];

  const pages = async (): Promise<Record<Case['view'], Page>> => {
    const { branchListTree, worktreesTree } = await extension();
    return { branches: branchListTree as unknown as BranchesPage, worktrees: worktreesTree as unknown as WorktreesPage };
  };

  beforeEach(async () => {
    await reset();
    popups = [];
    errors = [];
    button = undefined;
    remote = git('remote', 'get-url', 'origin').trim();
    excluded = existsSync(exclude()) ? readFileSync(exclude(), 'utf8') : '';
    window.showWarningMessage = async (text: string, options?: { modal?: boolean; detail?: string }, ...buttons: string[]) => {
      popups.push({ text, ...(options?.detail === undefined ? {} : { detail: options.detail }), buttons: typeof options === 'object' ? buttons : [] });
      return button;
    };
    // The offer to restore, which the delete waits for.
    window.showInformationMessage = async () => undefined;
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
  });
  afterEach(async () => {
    Object.assign(window, saved);
    for (const step of undo.splice(0)) step();
    writeFileSync(exclude(), excluded);
    await hideBranches();
    git('checkout', '-q', '--force', 'main');
    try { git('worktree', 'unlock', wt()); } catch { /* not locked */ }
    rmSync(wt(), { recursive: true, force: true });
    git('worktree', 'prune');
    if (!git('remote').includes('origin')) git('remote', 'add', 'origin', remote);
    else git('remote', 'set-url', 'origin', remote);
    for (const name of branches) {
      if (tip(`refs/heads/${name}`)) git('branch', '-q', '-D', name);
      if (onRemote(`refs/heads/${name}`)) git('push', '-q', 'origin', '--delete', name);
    }
    if (onRemote('refs/tags/ask-tag')) git('push', '-q', 'origin', '--delete', 'refs/tags/ask-tag');
    if (tip('refs/tags/ask-tag')) git('tag', '-d', 'ask-tag');
    git('fetch', '-q', '--prune', 'origin');
    await reset();
  });

  async function show(view: Case['view']): Promise<Page> {
    const { repositories, branchList, worktrees } = await extension();
    await repositories.rescan();
    await Promise.all([branchList.refresh(), worktrees.refresh()]);
    await vscode.commands.executeCommand(`gongjubao.${view}.focus`);
    const page = (await pages())[view];
    await waitFor(() => page.canAsk, `the ${view} page to run`);
    return page;
  }
  async function rowOf(page: Page, label: string): Promise<unknown> {
    const remote = label.startsWith('origin/');
    const rows = () => page.posted.at(-1)?.rows ?? [];
    const find = () => rows().find((each) => each.label === label.replace('origin/', '') && (!remote || each.viewItem === 'branchListRemoteBranch'));
    // The section of the remote's branches is closed at the start.
    if (remote && !find()) for (const { id, viewItem } of rows()) if (/Section/.test(viewItem)) await page.receive({ type: 'expand', id, open: true });
    await waitFor(() => find() !== undefined, () => `the row ${label}: ${JSON.stringify(rows().map((each) => [each.label, each.viewItem]))}`);
    return rowContext(find()!.id, find()!.viewItem);
  }
  const picking = (picks: Case['picks'] = {}) => {
    const quick = [...(picks.showQuickPick ?? [])];
    const typed = [...(picks.showInputBox ?? [])];
    window.showQuickPick = async (items: unknown) => quick.shift()?.(await items as any[]);
    window.showInputBox = async () => typed.shift();
  };
  const run = (one: Case, row: unknown): Promise<unknown> => {
    picking(one.picks);
    const start = async () => vscode.commands.executeCommand(one.command, ...(row === undefined ? [] : [row]));
    return one.typed === undefined ? start() : withBranchName(one.typed, start);
  };
  async function ask(page: Page, one: Case, row: unknown): Promise<{ done: Promise<unknown>; asked: ToQuestion }> {
    const before = page.question;
    const done = run(one, row);
    await waitFor(() => page.question !== before || popups.length > 0 || errors.length > 0, 'the question');
    assert.deepEqual([popups, errors], [[], []], 'no popup');
    return { done, asked: page.question! };
  }
  const answer = (page: Page, asked: ToQuestion, more: Record<string, unknown> = {}) =>
    page.receive({ type: 'answer', id: asked.id, confirm: true, choice: 0, checked: false, ...more } as Parameters<Page['receive']>[0]);
  const words = ({ question }: ToQuestion): Asked => ({
    title: question.title, text: question.lead || question.options[0]!.text.off,
    list: question.options.length > 1 ? question.options.map((option) => option.label) : question.options[0]!.files.map((file) => file.path),
    buttons: [question.confirm!, ...(question.more ?? [])],
  });

  const CASES: Case[] = [
    {
      name: 'Delete Branch on an unmerged branch', view: 'branches', command: 'gongjubao.deleteBranch', row: 'ask-one', button: 'Delete Anyway',
      setup: () => { git('branch', 'ask-one', commit('only here')); },
      title: 'Delete ask-one?', list: () => [`${tip('refs/heads/ask-one').slice(0, 7)}  only here`], buttons: ['Delete Anyway', 'View Commits'], popupButtons: ['View Commits', 'Delete Anyway'],
      meanwhile: () => { git('branch', '-f', 'ask-one', commit('later', 'ask-one')); },
      says: /ask-one was not deleted/,
      state: () => tip('refs/heads/ask-one'), done: () => assert.equal(tip('refs/heads/ask-one'), ''),
    },
    {
      name: 'Checkout of a remote branch whose local branch is at another commit', view: 'branches', command: 'gongjubao.checkoutBranch', row: 'origin/ask-one',
      button: 'Reset to Remote', choice: 1, safe: true,
      setup: () => { git('push', '-q', 'origin', `${commit('there')}:refs/heads/ask-one`); git('fetch', '-q', 'origin'); git('branch', '--no-track', 'ask-one', commit('here')); },
      title: 'Which ask-one?', list: () => ['Check Out Existing', 'Reset to Remote'], buttons: ['Check Out'], popupButtons: ['Check Out Existing', 'Reset to Remote'],
      meanwhile: () => { git('branch', '-f', 'ask-one', commit('later', 'ask-one')); },
      state: () => `${tip('refs/heads/ask-one')} ${head()}`,
      done: () => { assert.equal(tip('refs/heads/ask-one'), tip('refs/remotes/origin/ask-one')); assert.match(head(), /ask-one$/); },
    },
    {
      name: 'Checkout of a revision', view: 'branches', command: 'gongjubao.checkoutRevision', picks: { showInputBox: ['main~0'] }, button: 'Check Out Detached', safe: true,
      setup: () => undefined,
      title: 'Check out main~0?', buttons: ['Create a Branch Here', 'Check Out Detached'],
      meanwhile: () => { git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'later'); },
      state: head, done: () => assert.match(head(), / HEAD$/),
    },
    {
      name: 'Delete Remote Branch', view: 'branches', command: 'gongjubao.deleteRemoteBranch', row: 'origin/ask-two', button: 'Delete on Remote',
      setup: () => { git('push', '-q', 'origin', 'main:refs/heads/ask-two'); git('fetch', '-q', 'origin'); },
      title: 'Delete ask-two on origin?', buttons: ['Delete on Remote'],
      meanwhile: () => { git('push', '-q', 'origin', `${commit('later')}:refs/heads/ask-two`); },
      says: /origin\/ask-two was not deleted: it changed after the question/,
      state: () => onRemote('refs/heads/ask-two'), done: () => assert.equal(onRemote('refs/heads/ask-two'), ''),
    },
    {
      name: 'Delete a tag on the remote', view: 'branches', command: 'gongjubao.manageTags', button: 'Delete on Remote',
      picks: { showQuickPick: [(items) => items.find((item) => item.tag?.name === 'ask-tag'), () => 'Delete on a Remote'] },
      setup: () => { git('tag', 'ask-tag'); git('push', '-q', 'origin', 'refs/tags/ask-tag'); },
      title: 'Delete tag ask-tag on origin?', buttons: ['Delete on Remote'],
      meanwhile: () => { git('tag', '-f', 'ask-tag', commit('later')); }, again: () => { git('tag', '-f', 'ask-tag', 'HEAD'); },
      state: () => onRemote('refs/tags/ask-tag'), done: () => assert.equal(onRemote('refs/tags/ask-tag'), ''),
    },
    {
      name: 'Push of a tag that is another one on the remote', view: 'branches', command: 'gongjubao.manageTags', button: 'Replace Tag',
      picks: { showQuickPick: [(items) => items.find((item) => item.tag?.name === 'ask-tag'), () => 'Push to a Remote'] },
      setup: () => { git('tag', 'ask-tag'); git('push', '-q', 'origin', 'refs/tags/ask-tag'); git('tag', '-f', 'ask-tag', commit('moved')); },
      title: 'Replace the tag ask-tag on origin?', buttons: ['Replace Tag'],
      meanwhile: () => { git('tag', '-f', 'ask-tag', commit('later')); },
      state: () => onRemote('refs/tags/ask-tag'), done: () => assert.ok(onRemote('refs/tags/ask-tag').startsWith(tip('refs/tags/ask-tag'))),
    },
    {
      name: 'Remove Remote', view: 'branches', command: 'gongjubao.manageRemotes', button: 'Remove Remote',
      picks: { showQuickPick: [(items) => items.find((item) => item.label === 'origin'), () => 'Remove Remote'] },
      setup: () => undefined,
      title: 'Remove the remote origin?', buttons: ['Remove Remote'],
      meanwhile: () => { git('remote', 'set-url', 'origin', `${remote}/elsewhere`); },
      state: () => git('remote'), done: () => assert.equal(git('remote').trim(), ''),
    },
    {
      name: 'Prune Remote', view: 'branches', command: 'gongjubao.pruneRemote', button: 'Prune',
      setup: () => {
        git('push', '-q', 'origin', 'main:refs/heads/ask-one', 'main:refs/heads/ask-two');
        git('fetch', '-q', 'origin');
        git('--git-dir', remote, 'branch', '-q', '-D', 'ask-one');
      },
      title: 'Remove 1 remote-tracking branch that no longer exist on origin?', list: () => ['origin/ask-one'], buttons: ['Prune'],
      meanwhile: () => { git('--git-dir', remote, 'branch', '-q', '-D', 'ask-two'); },
      state: () => git('for-each-ref', '--format=%(refname)', 'refs/remotes/origin/ask-*'), done: () => assert.equal(tip('refs/remotes/origin/ask-one'), ''),
    },
    {
      name: 'New Branch over a branch that exists', view: 'branches', command: 'gongjubao.createBranch', row: 'main', button: 'Move Branch', typed: 'ask-new',
      picks: { showQuickPick: [(items) => items.filter((item) => item.label.startsWith("Overwrite"))] },
      setup: () => { git('branch', 'ask-new', commit('only here')); },
      title: 'Move the branch ask-new to main?', buttons: ['Move Branch'],
      meanwhile: () => { git('branch', '-f', 'ask-new', commit('later', 'ask-new')); },
      state: () => tip('refs/heads/ask-new'), done: () => assert.equal(tip('refs/heads/ask-new'), tip('refs/heads/main')),
    },
    {
      name: 'Delete Worktree', view: 'worktrees', command: 'gongjubao.removeWorktree', row: 'wt', button: 'Delete Worktree',
      setup: () => {
        git('worktree', 'add', '-q', '-b', 'ask-held', wt());
        writeFileSync(exclude(), '*.ignored\n');
        writeFileSync(join(wt(), 'a.ignored'), 'a\n');
      },
      title: 'Delete this worktree?', list: () => ['a.ignored'], buttons: ['Delete Worktree'],
      meanwhile: () => { writeFileSync(join(wt(), 'b.ignored'), 'b\n'); },
      state: () => String(existsSync(wt())), done: () => assert.ok(!existsSync(wt())),
    },
    {
      name: 'Prune Worktrees', view: 'worktrees', command: 'gongjubao.pruneWorktrees', button: 'Prune',
      setup: () => { git('worktree', 'add', '-q', '-b', 'ask-held', wt()); rmSync(wt(), { recursive: true }); },
      title: 'Remove git\'s records for 1 worktree directory that no longer exist?', buttons: ['Prune'],
      meanwhile: () => { git('worktree', 'prune'); git('worktree', 'add', '-q', '--detach', wt()); rmSync(wt(), { recursive: true }); },
      state: () => String(git('worktree', 'list').includes(basename(wt()))), done: () => assert.ok(!git('worktree', 'list').includes(basename(wt()))),
    },
  ];
  /** The words without the breaks between them. */
  const flat = (text: string) => text.replace(/\s+/g, ' ');

  for (const one of CASES) {
    it(`${one.name}: over the view, in the popup when it is hidden, and not when it changed meanwhile`, async () => {
      one.setup();
      const page = await show(one.view);
      const row = one.row === undefined ? undefined : await rowOf(page, one.row === 'wt' ? basename(wt()) : one.row);
      const start = one.state();
      const first = await ask(page, one, row);
      const seen = words(first.asked);
      assert.deepEqual([seen.title, seen.buttons, first.asked.question.safe], [one.title, one.buttons, one.safe]);
      if (one.list) assert.deepEqual(seen.list, one.list());
      await answer(page, first.asked, { confirm: false });
      await first.done;
      assert.equal(one.state(), start, 'Cancel changes nothing');

      await hideBranches();
      await run(one, row);
      const [popup, ...others] = popups.splice(0);
      assert.deepEqual([popup?.buttons, others], [one.popupButtons ?? one.buttons, []]);
      const said = flat(`${popup!.text} ${popup!.detail ?? ''}`);
      for (const part of [...seen.text.split(/\n+|(?<=[.?:]) /), ...(first.asked.question.options.length > 1 ? [] : seen.list)]) assert.ok(said.includes(flat(part)), `the popup does not say "${part}": ${said}`);
      assert.equal(one.state(), start, 'nor does the popup\'s');

      await show(one.view);
      const second = await ask(page, one, one.row === undefined ? undefined : await rowOf(page, one.row === 'wt' ? basename(wt()) : one.row));
      one.meanwhile();
      const changed = one.state();
      await answer(page, second.asked, act(one));
      await second.done;
      assert.equal(one.state(), changed, 'the answer was for the state before');
      assert.match([...popups.splice(0).map((each) => each.text), ...errors.splice(0)].join(), one.says ?? /was not started: the files or the repository changed while the question was open/);
      one.again?.();

      await show(one.view);
      const third = await ask(page, one, one.row === undefined ? undefined : await rowOf(page, one.row === 'wt' ? basename(wt()) : one.row));
      await answer(page, third.asked, act(one));
      await third.done;
      one.done();
      assert.deepEqual([popups, errors], [[], []]);
    });
  }
  /** The answer that acts: `button` is a choice, the first button or one after it. */
  const act = (one: Case): Record<string, unknown> => {
    if (one.choice !== undefined) return { choice: one.choice };
    const at = one.buttons.indexOf(one.button);
    return at > 0 ? { more: at - 1 } : {};
  };

  it('Checkout over local changes: Smart has the focus, Force asks again, and a file edited meanwhile stops both', async () => {
    const readme = join(root(), 'README.md');
    git('checkout', '-q', '-b', 'ask-new');
    writeFileSync(readme, 'theirs\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
    git('checkout', '-q', 'main');
    writeFileSync(readme, 'mine\n');
    const page = await show('branches');
    const row = await rowOf(page, 'ask-new');
    /** The next question after `before`. */
    const next = async (before: ToQuestion | undefined) => {
      await waitFor(() => page.question !== before || popups.length > 0 || errors.length > 0, 'the question');
      assert.deepEqual([popups, errors], [[], []]);
      return page.question!;
    };
    const start = async () => {
      const before = page.question;
      const done = Promise.resolve(vscode.commands.executeCommand('gongjubao.checkoutBranch', row));
      return { done, asked: await next(before) };
    };
    const stopped = () => assert.match(popups.splice(0).map((each) => each.text).join(), /was not started: the files or the repository changed/);

    const smart = await start();
    assert.deepEqual([smart.asked.question.safe, words(smart.asked).buttons, words(smart.asked).list], [true, ['Smart Checkout', 'Force Checkout', 'Show Files (1)…'], ['README.md']]);
    writeFileSync(readme, 'mine, and later\n');
    await answer(page, smart.asked);
    await smart.done;
    stopped();
    assert.deepEqual([readFileSync(readme, 'utf8'), git('stash', 'list'), git('branch', '--show-current').trim()], ['mine, and later\n', '', 'main']);

    for (const edited of [true, false]) {
      const force = await start();
      await answer(page, force.asked, { more: 0 });
      const second = await next(force.asked);
      assert.deepEqual([second.question.title, second.question.safe, words(second).buttons], ['Discard your local changes and check out?', undefined, ['Discard and Check Out']]);
      if (edited) writeFileSync(readme, 'mine, at the end\n');
      await answer(page, second);
      await force.done;
      if (edited) stopped();
      assert.deepEqual([readFileSync(readme, 'utf8'), git('branch', '--show-current').trim()], edited ? ['mine, at the end\n', 'main'] : ['theirs\n', 'ask-new']);
    }
    assert.equal(git('show', 'stash@{0}:README.md'), 'mine, at the end\n', 'Force keeps a backup');
    git('stash', 'clear');
  });

  /** Review mode, its page approving each command after `during` ran with it. */
  async function reviewing(during: (command: string, seen: Seen) => void): Promise<void> {
    const executor = (await extension()).repositories.git as unknown as { reviewer: unknown };
    const real = executor.reviewer;
    undo.push(() => { executor.reviewer = real; });
    executor.reviewer = {
      level: () => 'some',
      review: async (plan: Plan, executable: (step: PlanStep) => string, _signal: unknown, _gate: unknown, seen: Seen) => {
        during(plan.steps.map((step) => step.argv.join(' ')).join(' && '), seen);
        return ticketFor(plan, executable);
      },
    };
  }
  /** A question of `command` over the view, answered with its primary button after `meanwhile`; what the user is told then. */
  async function asking(view: Case['view'], command: string, argument: (page: Page) => Promise<unknown[]>, meanwhile: () => void = () => undefined): Promise<{ list: string[]; said: string }> {
    const page = await show(view);
    const args = await argument(page);
    const before = page.question;
    const done = vscode.commands.executeCommand(command, ...args);
    await waitFor(() => page.question !== before || popups.length > 0 || errors.length > 0, 'the question');
    assert.deepEqual([popups, errors], [[], []], 'no popup');
    const asked = page.question!;
    meanwhile();
    await answer(page, asked);
    await done;
    return { list: words(asked).list, said: [...popups.splice(0).map((each) => each.text), ...errors.splice(0)].join('\n') };
  }
  const theWorktree = async (page: Page) => [await rowOf(page, basename(wt()))];
  const CHANGED = /the files or the repository changed while the question was open/;

  for (const [name, change] of [
    ['the content of an ignored file that it named', () => writeFileSync(join(wt(), 'a.ignored'), 'my edit\n')],
    ['a new file in an ignored folder', () => writeFileSync(join(wt(), 'cache.ignored/deep/new'), 'n\n')],
    ['a file in an ignored folder', () => writeFileSync(join(wt(), 'cache.ignored/deep/old'), 'my edit\n')],
    ['the lock', () => { git('worktree', 'lock', '--reason', 'in use', wt()); }],
  ] as const) {
    it(`Delete Worktree does nothing when ${name} changed while it asked`, async () => {
      git('worktree', 'add', '-q', '-b', 'ask-held', wt());
      writeFileSync(exclude(), '*.ignored\n');
      writeFileSync(join(wt(), 'a.ignored'), 'a\n');
      mkdirSync(join(wt(), 'cache.ignored/deep'), { recursive: true });
      writeFileSync(join(wt(), 'cache.ignored/deep/old'), 'o\n');
      const { said } = await asking('worktrees', 'gongjubao.removeWorktree', theWorktree, change);
      assert.match(said, CHANGED);
      assert.ok(existsSync(join(wt(), 'a.ignored')));
    });
  }

  it('Delete Worktree on one that is not finished: a change while its review page is open stops it, and it keeps its lock', async () => {
    git('worktree', 'add', '-q', '-b', 'ask-held', wt());
    git('worktree', 'lock', '--reason', 'initializing', wt());
    const lock = () => git('worktree', 'list', '--porcelain').split('\n').filter((line) => line.startsWith('locked'));
    await reviewing((command) => { if (command.startsWith('worktree remove')) writeFileSync(join(wt(), 'README.md'), 'my edit\n'); });
    const { said } = await asking('worktrees', 'gongjubao.removeWorktree', theWorktree);
    assert.match(said, CHANGED);
    assert.equal(readFileSync(join(wt(), 'README.md'), 'utf8'), 'my edit\n');
    assert.deepEqual(lock(), ['locked initializing']);
    git('-C', wt(), 'checkout', '-q', '--', '.');
    undo.splice(0).forEach((step) => step());
    assert.equal((await asking('worktrees', 'gongjubao.removeWorktree', theWorktree)).said, '');
    assert.ok(!existsSync(wt()));
  });

  describe('a worktree with a worktree of another repository in it', () => {
    let other = '';
    const inner = () => join(wt(), 'nested/sdk');
    const there = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x', '-c', 'commit.gpgSign=false', ...args], { cwd, encoding: 'utf8' });
    beforeEach(async () => {
      other = realpathSync(mkdtempSync(join(tmpdir(), 'it-ntf-023-')));
      await trustFolder(other);
      undo.push(() => rmSync(other, { recursive: true, force: true }));
      there(other, 'init', '-q', '-b', 'main');
      writeFileSync(join(other, '.gitignore'), '*.kept\n');
      there(other, 'add', '.');
      there(other, 'commit', '-q', '-m', 'first');
      git('worktree', 'add', '-q', '-b', 'ask-held', wt());
      // `sd` begins as the folder `sdk` does.
      writeFileSync(exclude(), 'nested/sdk/\nnested/sd\n');
      mkdirSync(join(wt(), 'nested'));
      writeFileSync(join(wt(), 'nested/sd'), 'mine\n');
      there(other, 'worktree', 'add', '-q', '--detach', inner());
      writeFileSync(join(inner(), 'note.kept'), 'k\n');
    });

    it('names its ignored files, and deletes both', async () => {
      const { list, said } = await asking('worktrees', 'gongjubao.removeWorktree', theWorktree);
      assert.deepEqual([said, [...list].sort()], ['', ['nested/sd', 'nested/sdk/note.kept']]);
      assert.ok(!existsSync(wt()));
      assert.doesNotMatch(there(other, 'worktree', 'list'), /nested/);
    });

    it('a commit in it while the review page of its own delete is open stays', async () => {
      await reviewing((command) => { if (/^worktree remove .*sdk/.test(command)) there(inner(), 'commit', '-q', '--allow-empty', '-m', 'only here'); });
      const { said } = await asking('worktrees', 'gongjubao.removeWorktree', theWorktree);
      assert.match(said, CHANGED);
      assert.equal(there(inner(), 'log', '-1', '--format=%s').trim(), 'only here');
    });

    it('a file beside it, edited after it is gone, stops the delete of the outer one, and the message names what was done', async () => {
      await reviewing((command) => { if (/^worktree remove/.test(command) && !existsSync(inner())) writeFileSync(join(wt(), 'nested/sd'), 'my edit\n'); });
      const { said } = await asking('worktrees', 'gongjubao.removeWorktree', theWorktree);
      assert.match(said, /Delete Worktree stopped at .*Delete Worktree was already done in .*nested\/sdk/);
      assert.equal(readFileSync(join(wt(), 'nested/sd'), 'utf8'), 'my edit\n');
    });

    it('one that git cannot read is refused, and never shown with no changes', async () => {
      writeFileSync(join(there(inner(), 'rev-parse', '--path-format=absolute', '--git-path', 'index').trim()), 'broken');
      assert.throws(() => there(inner(), 'status'), Error, 'the control');
      const page = await show('worktrees');
      const before = page.question;
      const done = vscode.commands.executeCommand('gongjubao.removeWorktree', ...await theWorktree(page));
      await waitFor(() => page.question !== before || errors.length > 0, 'the refusal');
      const { question } = page.question!;
      assert.deepEqual([question.confirm, words(page.question!).list], [undefined, ['nested/sdk/ is a worktree that could not be read, so what it would lose is unknown.']]);
      await answer(page, page.question!, { confirm: false });
      await done;
      assert.ok(existsSync(inner()));
    });
  });

  it('a path with line breaks adds no line to the question of Delete Worktree', async () => {
    const odd = join(realpathSync(mkdtempSync(join(tmpdir(), 'it-ntf-023-'))), 'x\n\nNothing is lost.');
    undo.push(() => { try { git('worktree', 'remove', '--force', odd); } catch { /* deleted */ } });
    git('worktree', 'add', '-q', '--detach', odd);
    const page = await show('worktrees');
    const before = page.question;
    const done = vscode.commands.executeCommand('gongjubao.removeWorktree', { path: odd, branch: null, head: '', locked: false, prunable: null, root: root(), nested: [] });
    await waitFor(() => page.question !== before || popups.length > 0 || errors.length > 0, 'the question');
    const said = popups.length > 0 ? popups[0]!.text : page.question!.question.options[0]!.text.off;
    if (popups.length === 0) await answer(page, page.question!, { confirm: false });
    await done;
    assert.ok(said.includes('x Nothing is lost.'), said);
  });

  /** Selects the two rows, and starts from the first. */
  const both = (...labels: [string, string]) => async (page: Page) => {
    const rows = [await rowOf(page, labels[0]), await rowOf(page, labels[1])] as { rowId: string }[];
    const ids = rows.map(({ rowId }) => rowId);
    await page.receive({ type: 'select', ids, focus: ids[0]! });
    // The view keeps the selection, and a row of the same name in a later test would be selected.
    undo.push(() => { void page.receive({ type: 'select', ids: [], focus: null }); });
    return [rows[0]];
  };

  it('Delete of several branches: one that changed stays and is named, the others are deleted', async () => {
    git('branch', 'ask-one', commit('one'));
    git('branch', 'ask-two', commit('two'));
    const { said } = await asking('branches', 'gongjubao.deleteBranch', both('ask-one', 'ask-two'), () => { git('branch', '-f', 'ask-one', commit('later', 'ask-one')); });
    assert.match(said, /^ask-one was not deleted: it moved/);
    assert.notEqual(tip('refs/heads/ask-one'), '');
    assert.equal(tip('refs/heads/ask-two'), '');
  });

  it('Delete Branch compares the commits that it loses again, after its review page', async () => {
    git('branch', 'ask-one', commit('shared'));
    git('branch', 'ask-two', 'ask-one');
    await reviewing((command) => { if (command.startsWith('update-ref')) git('branch', '-q', '-D', 'ask-two'); });
    const page = await show('branches');
    await vscode.commands.executeCommand('gongjubao.deleteBranch', await rowOf(page, 'ask-one'));
    assert.match(errors.splice(0).join(), /ask-one was not deleted: it would now make commits unreachable/);
    assert.notEqual(tip('refs/heads/ask-one'), '');
  });

  it('New Branch over a branch at the start point, which asks nothing, stops when the start point moves on the review page', async () => {
    const one = CASES.find((each) => each.command === 'gongjubao.createBranch')!;
    // Not the first commit: `reset` goes back to that one, and the amend below would replace it for each later test.
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'on top');
    const was = tip('refs/heads/main');
    git('branch', 'ask-new', was);
    const page = await show('branches');
    let named = 0;
    await reviewing((command, seen) => {
      if (!command.includes('ask-new')) return;
      named++;
      git('commit', '-q', '--no-gpg-sign', '--amend', '--allow-empty', '-m', 'amended');
      // As the page fills it, for a change that it named and the user continued with.
      for (const name of ['head', 'refs/heads/main']) seen.set(name, { from: was, to: tip('refs/heads/main') });
    });
    await run(one, await rowOf(page, 'main'));
    assert.equal(named, 1, 'the control: the start point moved while the page was open');
    assert.notEqual(tip('refs/heads/main'), was);
    assert.equal(tip('refs/heads/ask-new'), was, 'nothing keeps this commit after a move');
    assert.match(popups.map((each) => each.text).join(' | '), /Move Branch was not started/);
  });

  it('Checkout of a branch that a worktree has offers only to open that worktree, over the view and in the popup', async () => {
    git('worktree', 'add', '-q', '-b', 'ask-held', wt());
    const commands = vscode.commands as unknown as { executeCommand: (...args: unknown[]) => unknown };
    const execute = commands.executeCommand;
    undo.push(() => { commands.executeCommand = execute; });
    const opened: unknown[][] = [];
    commands.executeCommand = (...args) => (args[0] === 'vscode.openFolder' ? void opened.push([(args[1] as vscode.Uri).fsPath, args[2]]) : execute.apply(commands, args));
    const page = await show('branches');
    const row = await rowOf(page, 'ask-held');
    const start = head();
    for (const confirm of [false, true]) {
      const before = page.question;
      const done = vscode.commands.executeCommand('gongjubao.checkoutBranch', row);
      await waitFor(() => page.question !== before, 'the question');
      const asked = page.question!;
      assert.deepEqual([words(asked).title, words(asked).buttons, asked.question.safe], ['Check out ask-held?', ['Open That Worktree'], true]);
      await answer(page, asked, { confirm });
      await done;
      assert.deepEqual(opened, confirm ? [[wt(), { forceNewWindow: true }]] : []);
    }
    await hideBranches();
    await vscode.commands.executeCommand('gongjubao.checkoutBranch', row);
    assert.deepEqual(popups.map((each) => each.buttons), [['Open That Worktree']]);
    assert.equal(head(), start);
    assert.deepEqual(errors, []);
  });

  /** Moves `ref` on the remote as somebody else would: this repository does not learn of it. */
  const elsewhere = (ref: string, to: string) => {
    git('push', '-q', remote, `${to}:refs/heads/ask-new`);
    git('--git-dir', remote, 'update-ref', ref, to);
    git('--git-dir', remote, 'update-ref', '-d', 'refs/heads/ask-new');
    return to;
  };

  it('Delete on Remote leaves a branch to which somebody else pushed, also of several, and tells to fetch', async () => {
    for (const several of [false, true]) {
      git('push', '-q', 'origin', 'main:refs/heads/ask-one', 'main:refs/heads/ask-two');
      git('fetch', '-q', 'origin');
      const theirs = elsewhere('refs/heads/ask-two', commit('theirs'));
      const { said } = await asking('branches', 'gongjubao.deleteRemoteBranch', several ? both('origin/ask-two', 'origin/ask-one') : async (page) => [await rowOf(page, 'origin/ask-two')]);
      assert.match(said, /^origin\/ask-two was not deleted: [^]*Fetch first/);
      assert.ok(onRemote('refs/heads/ask-two').startsWith(theirs), 'the commit of somebody else stays');
      assert.equal(onRemote('refs/heads/ask-one') === '', several, 'the control: the other one is deleted');
      git('push', '-q', 'origin', '--delete', 'ask-two');
    }
  });

  it('Delete Tracked Branch leaves a branch to which somebody else pushed, also when no commit of it is known', async () => {
    window.showInformationMessage = async (_text: string, ...items: string[]) => items.find((item) => item === 'Delete Tracked Branch');
    for (const known of [true, false]) {
      git('branch', 'ask-one', 'main');
      git('push', '-q', '-u', 'origin', 'ask-one');
      const theirs = elsewhere('refs/heads/ask-one', commit('theirs'));
      if (!known) git('update-ref', '-d', 'refs/remotes/origin/ask-one');
      const { said } = await asking('branches', 'gongjubao.deleteBranch', async (page) => [await rowOf(page, 'ask-one')]);
      assert.equal(tip('refs/heads/ask-one'), '', 'the control: the local branch is deleted');
      assert.match(said, /^origin\/ask-one was not deleted: [^]*Fetch first/);
      assert.ok(onRemote('refs/heads/ask-one').startsWith(theirs), 'the commit of somebody else stays');
      git('fetch', '-q', 'origin');
      git('push', '-q', 'origin', '--delete', 'ask-one');
    }
  });

  it('Delete of a tag on the remote leaves a tag that somebody else moved', async () => {
    const one = CASES.find((each) => each.name === 'Delete a tag on the remote')!;
    one.setup();
    const theirs = elsewhere('refs/tags/ask-tag', commit('theirs'));
    const page = await show('branches');
    const { done, asked } = await ask(page, one, undefined);
    await answer(page, asked);
    await done;
    assert.match(errors.splice(0).join(), /^ask-tag was not deleted on origin: [^]*Fetch the tag first/);
    assert.ok(onRemote('refs/tags/ask-tag').startsWith(theirs));
  });

  it('Delete on Remote sees a local branch that tracks the branch since the question', async () => {
    git('push', '-q', 'origin', 'main:refs/heads/ask-two');
    git('fetch', '-q', 'origin');
    const { said } = await asking('branches', 'gongjubao.deleteRemoteBranch', async (page) => [await rowOf(page, 'origin/ask-two')], () => { git('branch', '-q', '--track', 'ask-one', 'origin/ask-two'); });
    assert.match(said, /origin\/ask-two was not deleted/);
    assert.notEqual(onRemote('refs/heads/ask-two'), '');
  });

  it('Smart Checkout stops when a file changes while its review page is open', async () => {
    const readme = join(root(), 'README.md');
    git('checkout', '-q', '-b', 'ask-new');
    writeFileSync(readme, 'theirs\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
    git('checkout', '-q', 'main');
    writeFileSync(readme, 'mine\n');
    await reviewing((command) => { if (command.startsWith('stash push')) writeFileSync(readme, 'mine, and later\n'); });
    const { said } = await asking('branches', 'gongjubao.checkoutBranch', async (page) => [await rowOf(page, 'ask-new')]);
    assert.match(said, CHANGED);
    assert.deepEqual([readFileSync(readme, 'utf8'), git('stash', 'list'), git('branch', '--show-current').trim()], ['mine, and later\n', '', 'main']);
  });

  describe('a page in the editor', () => {
    /** The next panel is one that the test holds. */
    function held() {
      const real = vscode.window.createWebviewPanel;
      const posted: any[] = [];
      let receive: (message: unknown) => Promise<void> = async () => undefined;
      let changed = () => undefined as void;
      let closed = () => undefined as void;
      const none = { dispose: () => undefined };
      const panel = {
        visible: true, reveal: () => undefined, dispose: () => closed(),
        onDidChangeViewState: (listener: () => void) => { changed = listener; return none; },
        onDidDispose: (listener: () => void) => { const before = closed; closed = () => { before(); listener(); }; return none; },
        webview: { html: '', cspSource: 'x', asWebviewUri: (uri: unknown) => uri, postMessage: async (message: unknown) => posted.push(message),
          onDidReceiveMessage: (listener: typeof receive) => { receive = listener; return none; } },
      };
      window.createWebviewPanel = () => panel;
      undo.push(() => { window.createWebviewPanel = real; });
      const send = (message: Record<string, unknown>) => receive({ ...message, nonce: /"nonce":"([^"]+)"/.exec(panel.webview.html)![1]! });
      const press = (id: string, confirm = true) => send({ type: 'answer', id, confirm, choice: 0, checked: false });
      const questions = () => posted.filter((each) => each.type === 'question');
      return { panel, posted, send, press, questions, hide: (visible: boolean) => { panel.visible = visible; changed(); }, close: () => closed() };
    }
    /** The switch page on it, with the question of Force. */
    async function opened() {
      const { send, questions, ...page } = held();
      const confirms: (string[] | undefined)[] = [];
      const file = (path: string) => ({ path, status: 'M', inTheWay: true });
      const input: SwitchPageInput = {
        title: 't', files: [file('one'), file('two')], ignored: [], choices: ['force', 'smart'],
        view: () => ({}) as ReturnType<SwitchPageInput['view']>, diff: async () => { throw new Error('none'); }, openInEditor: async () => undefined, copy: async () => undefined,
        confirm: async (choices, page) => {
          confirms.push([...choices]);
          if (!page.canAsk) throw new Error('the page cannot ask');
          return (await page.ask({ title: 'Force?', lead: '', options: [{ label: '', hint: '', text: { off: '', on: '' }, files: [] }], cancel: 'Cancel', confirm: 'Discard' })) !== undefined;
        },
      };
      const warned: string[] = [];
      const answered = new SwitchPage({ extensionUri: vscode.extensions.getExtension(EXTENSION_ID)!.extensionUri } as vscode.ExtensionContext, { warn: (text) => { warned.push(text); } }).open(input);
      const apply = async () => {
        const before = questions().length;
        const done = send({ kind: 'apply' });
        await waitFor(() => questions().length > before || warned.length > 0, 'the question');
        assert.deepEqual(warned, []);
        return { done, id: questions().at(-1).id as string };
      };
      await send({ type: 'questions-ready' });
      return { ...page, answered, send, apply };
    }

    it('a comparison of a question with Cancel does not stop the Smart that comes after it', async () => {
      const readme = join(root(), 'README.md');
      git('checkout', '-q', '-b', 'ask-new');
      writeFileSync(join(root(), 'other.txt'), 'theirs\n');
      writeFileSync(readme, 'theirs\n');
      git('add', 'other.txt', 'README.md');
      git('commit', '-q', '--no-gpg-sign', '-m', 'theirs');
      git('checkout', '-q', 'main');
      writeFileSync(readme, 'mine\n');
      const page = held();
      const view = await show('branches');
      const before = view.question;
      const done = vscode.commands.executeCommand('gongjubao.checkoutBranch', await rowOf(view, 'ask-new'));
      await waitFor(() => view.question !== before, 'the question');
      await answer(view, view.question!, { more: 1 });
      await waitFor(() => page.panel.webview.html !== '', 'the page');
      await page.send({ type: 'questions-ready' });
      await page.send({ kind: 'choose', index: 0, choice: 'force' });
      const applied = page.send({ kind: 'apply' });
      await waitFor(() => page.questions().length > 0, 'the question of Force');
      await page.press(page.questions().at(-1).id, false);
      await applied;
      writeFileSync(readme, 'mine, and later\n');
      await page.send({ kind: 'choose', index: 0, choice: 'smart' });
      await page.send({ kind: 'apply' });
      await done;
      assert.equal(git('branch', '--show-current').trim(), 'ask-new', JSON.stringify([popups, errors]));
      assert.ok(!CHANGED.test(popups.splice(0).map((each) => each.text).join()));
      git('checkout', '-q', '--force', 'main');
      git('stash', 'clear');
    });

    it('goes on with the choices that the question was about, not with one sent while it was open', async () => {
      const page = await opened();
      const { done, id } = await page.apply();
      await page.send({ kind: 'choose', index: 1, choice: 'force' });
      await page.press(id);
      await done;
      assert.deepEqual(await page.answered, { choices: ['force', 'smart'] });
    });

    it('takes a hidden page, and a page that VS Code loads again, as Cancel; the page asks again after both', async () => {
      const page = await opened();
      const hidden = await page.apply();
      page.hide(false);
      await hidden.done;
      page.hide(true);
      assert.deepEqual(page.posted.at(-1), { kind: 'idle' });
      const loaded = await page.apply();
      await page.send({ type: 'questions-ready' });
      await loaded.done;
      assert.deepEqual(page.posted.at(-1), { kind: 'idle' });
      const last = await page.apply();
      await page.press(last.id);
      await last.done;
      assert.deepEqual(await page.answered, { choices: ['force', 'smart'] });
    });
  });

  it('a branch that no view names asks in the popup while the Branches view shows', async () => {
    git('branch', 'ask-one', commit('only here'));
    const page = await show('branches');
    const before = page.question;
    await vscode.commands.executeCommand('gongjubao.deleteBranch', { name: 'ask-one', kind: 'localBranch' });
    assert.deepEqual(popups.map((each) => each.buttons), [['View Commits', 'Delete Anyway']]);
    assert.equal(page.question, before);
    assert.notEqual(tip('refs/heads/ask-one'), '');
  });
});
