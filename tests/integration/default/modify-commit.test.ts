import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, waitFor, git, root, statusOf, dropBackupRefs, hideChanges } from '../support/harness';
import { ticketFor, type Plan, type PlanStep } from '../../../src/core/review/plan';

/**
 * IT-RWR-005 — Modify Commit… (DESIGN.md §11.8).
 *
 * @covers REQ-RWR-005
 *
 * Through the commands the Log and the message view run; the modals are answered by a stand-in for
 * `showWarningMessage`, and what the message view would show is read from what it posts.
 */
describe('IT-RWR-005 — Modify Commit stops with the commit staged, Amend replays the rest', function () {
  this.timeout(60_000);
  type Posted = { type: string; text?: string; amend?: boolean; modifying?: boolean };
  type View = { receive(message: unknown): Promise<void>; posted: Posted[] };
  const view = async (): Promise<View> => ((await api()) as unknown as { messageView: View }).messageView;
  const state = (posted: Posted[]) => [...posted].reverse().find((each) => each.type === 'state');
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { warn: window.showWarningMessage, info: window.showInformationMessage };
  let asked: string[];
  let told: string[];
  let answer: (text: string, items: string[]) => string | undefined;
  let start: string;
  let undoSubmodule: () => void = () => undefined;

  const commit = (path: string, content: string, subject: string): string => {
    write(path, content);
    git('add', '--', path);
    git('commit', '-q', '--no-gpg-sign', '-m', subject);
    return git('rev-parse', 'HEAD').trim();
  };
  const subjects = () => git('log', '--format=%s', `${start}..HEAD`).trim().split('\n').filter(Boolean);
  const file = (path: string) => readFileSync(join(root(), path), 'utf8');
  const rebasing = () => existsSync(join(root(), git('rev-parse', '--git-path', 'rebase-merge').trim()));

  beforeEach(async () => {
    await reset();
    await hideChanges();
    start = git('rev-parse', 'HEAD').trim();
    // main is protected by default, which refuses every rewrite.
    git('checkout', '-q', '-B', 'work');
    await (await api()).repositories.rescan();
    asked = [];
    told = [];
    answer = () => undefined;
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      asked.push(text);
      return answer(text, rest.filter((each): each is string => typeof each === 'string'));
    };
    window.showInformationMessage = async (text: string) => { told.push(text); return undefined; };
    await (await view()).receive({ type: 'edit', text: 'my draft' });
  });
  afterEach(async () => {
    window.showWarningMessage = saved.warn;
    window.showInformationMessage = saved.info;
    undoSubmodule();
    undoSubmodule = () => undefined;
    try {
      git('rebase', '--abort');
    } catch {
      // None.
    }
    for (const _ of git('stash', 'list').split('\n').filter(Boolean)) git('stash', 'drop', '-q');
    git('checkout', '-q', '--force', 'main');
    git('branch', '-D', 'work');
    git('reset', '-q', '--hard', start);
    git('clean', '-fdq');
    dropBackupRefs();
    await (await api()).repositories.rescan();
    await (await view()).receive({ type: 'edit', text: '' });
  });

  async function modify(hash: string): Promise<void> {
    await vscode.commands.executeCommand('gongjubao.modifyCommit', hash);
    await (await api()).repositories.rescan();
  }

  it('stages the commit\'s changes on its parent, shows its message with Amend locked, and Amend replays the later commit with the author and date kept', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B: the header first');
    commit('c.txt', 'c1\n', 'C');
    const parent = git('rev-parse', `${b}^`).trim();
    const original = git('log', '-1', '--format=%an <%ae> %ad', '--date=raw', b).trim();
    await modify(b);
    assert.equal(git('rev-parse', 'HEAD').trim(), parent, `HEAD is the parent: ${asked.join(' | ')}`);
    assert.equal(statusOf('b.txt'), 'A ', 'the commit\'s file is staged');
    const message = await view();
    await message.receive({ type: 'ready' });
    const shown = state(message.posted);
    assert.deepEqual([shown?.text, shown?.amend, shown?.modifying], ['B: the header first', true, true]);
    // The header names the Modify.
    const { changesPage } = await api();
    await changesPage.receive({ type: 'ready' });
    await waitFor(() => changesPage.posted.at(-1)?.rows[0]?.label === `Modifying ${b.slice(0, 8)} · B: the header first`, `the header: ${JSON.stringify(changesPage.posted.at(-1)?.rows[0])}`);
    assert.equal(changesPage.posted.at(-1)?.rows[0]?.name.includes('1 later commit will be replayed onto it'), true);

    write('b.txt', 'b2\n');
    git('add', '--', 'b.txt');
    await message.receive({ type: 'edit', text: 'B: the header first, changed' });
    await message.receive({ type: 'commit' });
    await waitFor(() => !rebasing() && subjects()[0] === 'C', 'the replay');
    assert.deepEqual(subjects(), ['C', 'B: the header first, changed', 'A']);
    assert.equal(git('show', 'HEAD~1:b.txt'), 'b2\n');
    assert.equal(git('log', '-1', '--format=%an <%ae> %ad', '--date=raw', 'HEAD~1').trim(), original, 'author and date kept');
    await waitFor(() => told.some((text) => text.startsWith(`Modified ${b.slice(0, 8)} and replayed 1 later commit.`)), `the notification: ${told.join(' | ')}`);
    await message.receive({ type: 'ready' });
    assert.deepEqual([state(message.posted)?.text, state(message.posted)?.modifying], ['my draft', false], 'the draft is back');
  });

  it('offers to drop the commit when nothing is staged (5 A)', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    await modify(b);
    git('rm', '-q', '--cached', '--', 'b.txt');
    git('clean', '-fdq');
    answer = (_text, items) => items.find((item) => item === 'Drop Commit');
    await vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(() => !rebasing() && subjects().length === 2, `the replay: ${asked.join(' | ')}`);
    assert.equal(asked[0], `Nothing is staged. Drop ${b.slice(0, 8)} instead?`);
    assert.deepEqual(subjects(), ['C', 'A']);
  });

  it('sets changes not staged aside and puts them back once the replay ends (4 A)', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    await modify(b);
    write('a.txt', 'a1\nLATER\n');
    answer = (_text, items) => items.find((item) => item === 'Amend and Keep Them for Later');
    await vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(() => !rebasing() && subjects()[0] === 'C' && file('a.txt') === 'a1\nLATER\n', `the replay and the put-back: ${asked.join(' | ')} / ${told.join(' | ')}`);
    assert.match(asked[0] ?? '', /^1 file has changes that are not staged: a\.txt\.$/);
    assert.equal(statusOf('a.txt'), ' M');
    assert.deepEqual(subjects(), ['C', 'B', 'A']);
    assert.equal(git('stash', 'list').trim(), '', 'no stash left');
  });

  it('stops the Amend when the index changed while its question was open, and the Modify waits', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    await modify(b);
    const parent = git('rev-parse', 'HEAD').trim();
    write('a.txt', 'a1\nLATER\n');
    answer = (_text, items) => {
      git('add', '--', 'a.txt');
      return items.find((item) => item === 'Amend and Keep Them for Later');
    };
    await vscode.commands.executeCommand('gongjubao.commit');
    assert.equal(git('rev-parse', 'HEAD').trim(), parent);
    assert.ok(rebasing());
    assert.deepEqual([statusOf('a.txt'), git('stash', 'list').trim()], ['M ', '']);
    assert.match(asked.join(' | '), /Amend was not started: the files or the repository changed/);
  });

  it('Cancel while the check before the rebase hangs leaves a rebase that another program started, and says nothing when the check ends', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    type Check = (...args: unknown[]) => Promise<void>;
    const executor = (await api()).repositories.git as unknown as { run: (args: readonly string[], options: { onStart?: Check }) => Promise<unknown> };
    const own = Object.getOwnPropertyDescriptor(executor, 'run');
    const run = executor.run.bind(executor);
    const progress = window.withProgress;
    const source = new vscode.CancellationTokenSource();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let checked: Promise<void> | undefined;
    executor.run = (args, options) => {
      const check = options.onStart;
      if (!args.includes('rebase') || !check) return run(args, options);
      return run(args, { ...options, onStart: (...given) => {
        checked = held.then(() => check(...given));
        return checked;
      } });
    };
    window.withProgress = async (_options: unknown, task: (progress: unknown, token: vscode.CancellationToken) => Promise<unknown>) => task({ report: () => undefined }, source.token);
    try {
      const done = modify(b);
      await waitFor(() => checked !== undefined, 'the check');
      git('-c', 'sequence.editor=sed -i 1s/^pick/edit/', 'rebase', '-q', '-i', 'HEAD~1');
      assert.equal(rebasing(), true, 'the control: the other rebase is open');
      source.cancel();
      await done;
      assert.equal(rebasing(), true, 'the rebase of the other program was aborted');
      release();
      await checked;
      assert.deepEqual([asked, told], [[], []], 'something was said after the Cancel');
    } finally {
      release();
      window.withProgress = progress;
      if (own) Object.defineProperty(executor, 'run', own); else delete (executor as { run?: unknown }).run;
    }
  });

  it('with only a submodule dirty, starts as git\'s rebase would, and leaves the submodule\'s change', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    const source = mkdtempSync(join(tmpdir(), 'ij-sub-'));
    // The submodule is a second repository, so the command asks which (REQ-EDT-054): the outer one.
    const pick = window.showQuickPick;
    window.showQuickPick = async (items: readonly { description?: string }[]) => items.find((item) => !item.description?.endsWith('sub'));
    undoSubmodule = () => {
      window.showQuickPick = pick;
      rmSync(join(root(), 'sub'), { recursive: true, force: true });
      rmSync(join(root(), git('rev-parse', '--git-path', 'modules').trim()), { recursive: true, force: true });
      try {
        git('config', '--remove-section', 'submodule.sub');
      } catch {
        // Not there.
      }
      rmSync(source, { recursive: true, force: true });
    };
    execFileSync('git', ['init', '-q', '.'], { cwd: source });
    writeFileSync(join(source, 's.txt'), 's\n');
    execFileSync('git', ['add', 's.txt'], { cwd: source });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-m', 'sub'], { cwd: source });
    git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', '--', source, 'sub');
    git('commit', '-q', '--no-gpg-sign', '-m', 'add sub');
    writeFileSync(join(root(), 'sub', 's.txt'), 's\nchanged\n');
    await (await api()).repositories.rescan();
    // S1's code asked again after every empty stash; five answers end it if anything asks.
    answer = (_text, items) => asked.length < 5 ? items.find((item) => item === 'Stash and Continue') : undefined;
    await modify(b);
    assert.deepEqual(asked.filter((text) => /clean working tree|set nothing aside/.test(text)), [], `offered: ${asked.join(' | ')}`);
    assert.equal(rebasing(), true, `the Modify started: ${asked.join(' | ')}`);
    assert.equal(statusOf('b.txt'), 'A ', 'the commit\'s file is staged');
    assert.equal(git('stash', 'list').trim(), '', 'no stash entry');
    assert.equal(readFileSync(join(root(), 'sub', 's.txt'), 'utf8'), 's\nchanged\n', 'the submodule\'s change is where it was');
  });

  it('Abort undoes the whole Modify and lets the message view go', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    const tip = commit('c.txt', 'c1\n', 'C');
    await modify(b);
    assert.equal(rebasing(), true, `the Modify started: ${asked.join(' | ')}`);
    answer = (_text, items) => items.find((item) => item.startsWith('Abort'));
    const repository = (await api()).repositories.all[0];
    await vscode.commands.executeCommand('gongjubao.abortOperation', repository?.root);
    await waitFor(() => !rebasing() && git('rev-parse', 'HEAD').trim() === tip, `the abort: ${asked.join(' | ')}`);
    const message = await view();
    await waitFor(async () => {
      await message.receive({ type: 'ready' });
      return state(message.posted)?.modifying === false;
    }, 'the message view let go');
    assert.equal(state(message.posted)?.text, 'my draft');
  });

  it('a conflicting replay says where it stopped over the Conflicts section, and Abort undoes the amend too', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    const c = commit('b.txt', 'b1\nc\n', 'C');
    await modify(b);
    write('b.txt', 'other\n');
    git('add', '--', 'b.txt');
    // A change left out of the amend, set aside, must be back once the replay is aborted.
    write('later.txt', 'mine\n');
    answer = (_text, items) => items.find((item) => item === 'Amend and Keep Them for Later');
    await vscode.commands.executeCommand('gongjubao.commit');
    await (await api()).repositories.rescan();
    assert.equal(rebasing(), true, `the replay stopped: ${asked.join(' | ')}`);
    const { changesPage } = await api();
    await changesPage.receive({ type: 'ready' });
    await waitFor(() => changesPage.posted.at(-1)?.rows[0]?.name.includes(`Replay stopped at ${c.slice(0, 8)} (1 of 1): C`) === true,
      `the header: ${JSON.stringify(changesPage.posted.at(-1)?.rows[0])}`);
    assert.equal(changesPage.posted.at(-1)?.rows.some((row) => row.viewItem === 'section.conflicts'), true, 'the Conflicts section');
    // The header says the stop, no toast repeats git's line; the header is the
    // Modify's pencil; Accept Yours names the rewritten branch, not a bare hash.
    assert.deepEqual(asked.filter((text) => /stopped|Could not apply/.test(text)), [], asked.join(' | '));
    assert.equal(changesPage.posted.at(-1)?.rows[0]?.icon, 'edit');
    const accept = changesPage.posted.at(-1)?.actions['file.conflicted'] as Array<{ command: string; title: string }> | undefined;
    assert.match(accept?.find((action) => action.command === 'gongjubao.acceptYours')?.title ?? '', /^Accept Yours \(work \(rewritten\) · [0-9a-f]{8}\)/, JSON.stringify(accept));
    answer = (_text, items) => items.find((item) => item.startsWith('Abort'));
    await vscode.commands.executeCommand('gongjubao.abortOperation', (await api()).repositories.all[0]?.root);
    await waitFor(() => !rebasing() && git('rev-parse', 'HEAD').trim() === c, `the abort: ${asked.join(' | ')}`);
    await waitFor(() => existsSync(join(root(), 'later.txt')) && git('stash', 'list').trim() === '', `the set-aside file back, no stash left: ${git('stash', 'list')}`);
    assert.equal(file('later.txt'), 'mine\n');
  });

  it('offers no Continue while a Modify waits, and a Continue run anyway is refused', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    await modify(b);
    const parent = git('rev-parse', 'HEAD').trim();
    const { changesPage } = await api();
    await changesPage.receive({ type: 'ready' });
    await waitFor(() => changesPage.posted.at(-1)?.rows[0]?.label.startsWith('Modifying') === true, 'the header');
    const rows = changesPage.posted.at(-1)?.rows ?? [];
    assert.deepEqual(rows.filter((row) => row.kind === 'action').map((row) => row.label), [], 'no Continue Rebase row');
    assert.equal(rows[0]?.icon, 'edit', 'the Modify header\'s pencil');
    const refused = 'A Modify of ' + b.slice(0, 8) + ' waits for Amend: Amend in the commit message view runs it, and Abort in Changes undoes it.';
    const root = (await api()).repositories.all[0]?.root;
    await vscode.commands.executeCommand('gongjubao.continueOperation', root);
    assert.equal(asked.at(-1), refused, 'Continue from the palette');
    const pick = window.showQuickPick;
    window.showQuickPick = async (items: Array<{ label: string }>) => items.find((item) => item.label === 'Continue Rebase');
    try {
      await vscode.commands.executeCommand('gongjubao.showOperationActions', root);
    } finally {
      window.showQuickPick = pick;
    }
    assert.equal(asked.filter((text) => text === refused).length, 2, `Continue from the operation list: ${asked.join(' | ')}`);
    assert.equal(rebasing(), true);
    assert.equal(git('rev-parse', 'HEAD').trim(), parent, 'nothing was committed');
    assert.equal(statusOf('b.txt'), 'A ', 'b.txt is still staged');
  });

  it('refuses every other commit command while a Modify waits, and leaves the parent as it is', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    await modify(b);
    const parent = git('rev-parse', 'HEAD').trim();
    const parentMessage = git('log', '-1', '--format=%B', 'HEAD');
    answer = () => undefined;
    for (const command of ['gongjubao.commitAndPush', 'gongjubao.commitNoVerify', 'gongjubao.commitEmpty', 'gongjubao.commitAndForcePush']) {
      asked = [];
      await vscode.commands.executeCommand(command);
      assert.match(asked[0] ?? '', new RegExp(`^A Modify of ${b.slice(0, 8)} waits for Amend`), `${command}: ${asked.join(' | ')}`);
      assert.equal(git('rev-parse', 'HEAD').trim(), parent, `${command} left HEAD on the parent`);
      assert.equal(git('log', '-1', '--format=%B', 'HEAD'), parentMessage, `${command} did not amend the parent`);
      assert.equal(rebasing(), true);
    }
    // Amend itself still runs.
    await vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(() => !rebasing() && subjects().join(' ') === 'C B A', `the Amend: ${asked.join(' | ')}`);
  });

  /**
   * git commits the amend and replays over a submodule's own changes, leaving them as they were (measured), so
   * Amend does too, with nothing set aside, rather than refusing.
   */
  it('amends and replays with a submodule dirty, and leaves the submodule\'s work as it was', async () => {
    const sub = `${root()}-sub`;
    git('init', '-q', sub);
    // The fixture's identity is its own repository's config, so the submodule's source gets one here.
    const id = ['-c', 'user.name=Tester', '-c', 'user.email=t@example.com'];
    git('-C', sub, ...id, 'commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 's');
    writeFileSync(join(sub, 'f'), 's\n');
    git('-C', sub, 'add', 'f');
    git('-C', sub, ...id, 'commit', '-q', '--no-gpg-sign', '-m', 'f');
    try {
      git('-c', 'protocol.file.allow=always', 'submodule', '-q', 'add', sub, 'sub');
      git('commit', '-q', '--no-gpg-sign', '-m', 'S');
      const b = commit('b.txt', 'b1\n', 'B');
      commit('c.txt', 'c1\n', 'C');
      await modify(b);
      writeFileSync(join(root(), 'sub', 'f'), 'dirty\n');
      writeFileSync(join(root(), 'sub', 'new.txt'), 'untracked in the submodule\n');
      write('b.txt', 'b2\n');
      git('add', '--', 'b.txt');
      answer = (_text, items) => items.find((item) => item === 'Amend and Keep Them for Later');
      await (await view()).receive({ type: 'edit', text: 'B amended' });
      await vscode.commands.executeCommand('gongjubao.commit');
      await waitFor(() => !rebasing() && subjects()[0] === 'C', `the replay: ${asked.join(' | ')} / ${told.join(' | ')}`);
      console.log(`IT-RWR-005 B2 amend: ${JSON.stringify({ asked, told })}`);
      assert.equal(asked.some((text) => /^Amend was not run|not staged/.test(text)), false, asked.join(' | '));
      assert.deepEqual(subjects().slice(0, 3), ['C', 'B amended', 'S']);
      assert.equal(git('show', 'HEAD~1:b.txt'), 'b2\n');
      assert.equal(readFileSync(join(root(), 'sub', 'f'), 'utf8'), 'dirty\n', 'the submodule\'s change is where it was');
      assert.equal(readFileSync(join(root(), 'sub', 'new.txt'), 'utf8'), 'untracked in the submodule\n');
      assert.equal(git('-C', join(root(), 'sub'), 'status', '--porcelain'), ' M f\n?? new.txt\n');
      assert.equal(git('stash', 'list').trim(), '', 'nothing set aside');
    } finally {
      try {
        git('rebase', '--abort');
      } catch {
        // None.
      }
      rmSync(sub, { recursive: true, force: true });
      rmSync(join(root(), 'sub'), { recursive: true, force: true });
      rmSync(join(root(), '.gitmodules'), { force: true });
      rmSync(join(root(), git('rev-parse', '--git-dir').trim(), 'modules'), { recursive: true, force: true });
    }
  });

  /** A submodule `sub` added in its own commit S; `body` runs with it, and everything it made goes afterwards. */
  async function withSubmodule(body: () => Promise<void>): Promise<void> {
    const sub = `${root()}-sub`;
    git('init', '-q', sub);
    const id = ['-c', 'user.name=Tester', '-c', 'user.email=t@example.com'];
    writeFileSync(join(sub, 'f'), 's\n');
    git('-C', sub, 'add', 'f');
    git('-C', sub, ...id, 'commit', '-q', '--no-gpg-sign', '-m', 'f');
    try {
      await body();
    } finally {
      try {
        git('rebase', '--abort');
      } catch {
        // None.
      }
      rmSync(sub, { recursive: true, force: true });
      rmSync(join(root(), 'sub'), { recursive: true, force: true });
      rmSync(join(root(), '.gitmodules'), { force: true });
      rmSync(join(root(), git('rev-parse', '--git-dir').trim(), 'modules'), { recursive: true, force: true });
    }
  }
  const addSubmodule = (): void => {
    git('-c', 'protocol.file.allow=always', 'submodule', '-q', 'add', `${root()}-sub`, 'sub');
    git('commit', '-q', '--no-gpg-sign', '-m', 'S');
  };
  /** Stage a change to b.txt, type the message and Amend; resolves once the replay has ended. */
  async function amendB(): Promise<void> {
    write('b.txt', 'b2\n');
    git('add', '--', 'b.txt');
    answer = (_text, items) => items.find((item) => item === 'Amend and Keep Them for Later');
    await (await view()).receive({ type: 'edit', text: 'B amended' });
    await vscode.commands.executeCommand('gongjubao.commit');
  }

  it('amends and replays with a submodule\'s directory removed, which stays removed, as git leaves it', async () => {
    await withSubmodule(async () => {
      commit('a.txt', 'a1\n', 'A');
      addSubmodule();
      const b = commit('b.txt', 'b1\n', 'B');
      commit('c.txt', 'c1\n', 'C');
      rmSync(join(root(), 'sub'), { recursive: true, force: true });
      await modify(b);
      await amendB();
      await waitFor(() => !rebasing() && subjects()[0] === 'C', `the replay: ${asked.join(' | ')} / ${told.join(' | ')}`);
      assert.equal(asked.some((text) => /^Amend was not run|not staged/.test(text)), false, asked.join(' | '));
      assert.deepEqual(subjects().slice(0, 3), ['C', 'B amended', 'S']);
      assert.equal(git('status', '--porcelain'), ' D sub\n', 'the submodule directory is removed, as before');
      assert.equal(git('stash', 'list').trim(), '', 'nothing set aside');
    });
  });

  it('asks nothing for a submodule a later commit adds, and makes no stash entry for it', async () => {
    await withSubmodule(async () => {
      commit('a.txt', 'a1\n', 'A');
      const b = commit('b.txt', 'b1\n', 'B');
      addSubmodule();
      commit('c.txt', 'c1\n', 'C');
      const entries: string[] = [];
      await modify(b);
      // On B's parent the submodule is an untracked repository, `?? sub/`.
      assert.match(git('status', '--porcelain', '--untracked-files=all'), /^\?\? sub\/$/m, 'the fixture is not the one NB3 is about');
      await amendB();
      await waitFor(() => {
        entries.push(...git('stash', 'list').split('\n').filter(Boolean));
        return !rebasing() && subjects()[0] === 'C';
      }, `the replay: ${asked.join(' | ')} / ${told.join(' | ')}`);
      assert.equal(asked.some((text) => /not staged/.test(text)), false, `asked to set sub/ aside: ${asked.join(' | ')}`);
      assert.deepEqual(subjects().slice(0, 4), ['C', 'S', 'B amended', 'A']);
      assert.equal(git('status', '--porcelain'), '');
      assert.deepEqual([...entries, ...git('stash', 'list').split('\n').filter(Boolean)], [], 'a stash entry was made');
      assert.equal(told.some((text) => /^Restored your changes/.test(text)), false, told.join(' | '));
    });
  });

  it('refuses the root commit, which has no parent to stop on', async () => {
    const first = git('rev-list', '--max-parents=0', 'HEAD').trim().split('\n')[0] as string;
    await modify(first);
    assert.equal(asked.at(-1), 'Modify Commit cannot change the first commit in the repository, which has no parent to go back to.');
    assert.equal(rebasing(), false);
  });

  it('Abort of a Modify puts its set-aside changes back one time', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    write('a.txt', 'a1\nmine\n');
    await (await api()).repositories.rescan();
    answer = (_text, items) => items.find((item) => item === 'Stash and Continue' || item.startsWith('Abort'));
    await modify(b);
    assert.ok(rebasing() && git('stash', 'list') !== '', `the control: the Modify waits with an entry: ${asked.join(' | ')}`);
    await vscode.commands.executeCommand('gongjubao.abortOperation', (await api()).repositories.all[0]?.root);
    await waitFor(() => !rebasing() && told.some((text) => text === 'Restored your changes to a.txt.'), `the put-back: ${asked.join(' | ')}`);
    assert.equal(file('a.txt'), 'a1\nmine\n');
    assert.equal(git('stash', 'list'), '');
    assert.equal(told.filter((text) => text.startsWith('Restored')).length, 1, told.join(' | '));
    assert.equal(asked.some((text) => text.includes('set aside before')), false, asked.join(' | '));
  });

  it('a Modify aborted in a terminal keeps its set-aside changes when another rebase is in progress, and that rebase does not put them back', async () => {
    git('checkout', '-q', '-b', 'up');
    commit('x.txt', 'x up\n', 'x on up');
    git('checkout', '-q', 'work');
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('x.txt', 'x work\n', 'x on work');
    write('a.txt', 'a1\nmine\n');
    await (await api()).repositories.rescan();
    answer = (_text, items) => items.find((item) => item === 'Stash and Continue');
    try {
      await modify(b);
      assert.ok(rebasing(), `the control: the Modify waits: ${asked.join(' | ')}`);
      const sha = git('rev-parse', 'refs/stash').trim();
      asked = [];
      // No await in between: the extension first looks when the other rebase has stopped.
      git('rebase', '--abort');
      assert.throws(() => git('rebase', '--no-autostash', 'up'), 'the control: the other rebase stops');
      await (await api()).repositories.rescan();
      await waitFor(() => asked.some((text) => text.startsWith('Your changes were set aside before Modify Commit')), 'the entry to be named');
      write('x.txt', 'x resolved\n');
      git('add', '--', 'x.txt');
      await (await api()).repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.continueOperation');
      assert.equal(rebasing(), false, `the control: the other rebase ended: ${asked.join(' | ')}`);
      assert.equal(git('stash', 'list', '--format=%H').trim(), sha, 'the entry is kept');
      assert.equal(file('a.txt'), 'a1\n');
      assert.ok(asked.includes(`Your changes were set aside before Modify Commit and could not be put back: they are in the stash ${sha.slice(0, 12)}.`), asked.join(' | '));
    } finally {
      git('branch', '-D', 'up');
    }
  });

  it('a rebase aborted outside the extension still puts the set-aside changes back, though a view read its mark first', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    const c = commit('b.txt', 'b1\nc\n', 'C');
    await modify(b);
    write('b.txt', 'other\n');
    git('add', '--', 'b.txt');
    write('later.txt', 'mine\n');
    answer = (_text, items) => items.find((item) => item === 'Amend and Keep Them for Later');
    await vscode.commands.executeCommand('gongjubao.commit');
    await (await api()).repositories.rescan();
    assert.equal(rebasing(), true, `the replay stopped: ${asked.join(' | ')}`);
    git('rebase', '--abort');
    // Read before anything settles: the commit command looks the waiting Modify up by its mark.
    await vscode.commands.executeCommand('gongjubao.commit');
    await (await api()).repositories.rescan();
    assert.equal(git('rev-parse', 'HEAD').trim(), c);
    await waitFor(() => existsSync(join(root(), 'later.txt')) && git('stash', 'list').trim() === '', `the set-aside file back, no stash left: ${git('stash', 'list')}`);
    const message = await view();
    await waitFor(async () => {
      await message.receive({ type: 'ready' });
      return state(message.posted)?.modifying === false;
    }, 'the message view let go');
  });

  describe('in review mode, a declined undo page is said', () => {
    const setting = () => vscode.workspace.getConfiguration('gongjubao');
    let restore: () => void = () => undefined;
    let titles: string[];
    /** Approve the first `approved` pages, decline the rest. */
    async function reviewing(approved: number): Promise<void> {
      await setting().update('reviewMode', 'some', vscode.ConfigurationTarget.Global);
      const executor = (await api()).repositories.git as unknown as { reviewer: unknown };
      const real = executor.reviewer;
      titles = [];
      executor.reviewer = {
        level: () => 'some',
        review: async (plan: Plan, executable: (step: PlanStep) => string) => {
          titles.push(plan.steps.map((step) => step.argv.join(' ')).join(' ; '));
          return titles.length <= approved ? ticketFor(plan, executable) : 'cancel';
        },
      };
      restore = () => { executor.reviewer = real; };
    }
    afterEach(async () => {
      restore();
      restore = () => undefined;
      await setting().update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
    });

    it('the stage page declined: the stopped rebase is aborted without a page of its own', async () => {
      commit('a.txt', 'a1\n', 'A');
      const b = commit('b.txt', 'b1\n', 'B');
      const tip = commit('c.txt', 'c1\n', 'C');
      await reviewing(1);
      await modify(b);
      assert.equal(titles.length, 2, `the rebase and the stage pages only: ${titles.join(' | ')}`);
      assert.equal(rebasing(), false, `the rebase was aborted: ${asked.join(' | ')}`);
      assert.equal(git('rev-parse', 'HEAD').trim(), tip);
      assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'work');
    });

    it('setting aside and then taking the amend commit back declined: HEAD on the amend commit is named', async () => {
      commit('a.txt', 'a1\n', 'A');
      const b = commit('b.txt', 'b1\n', 'B');
      commit('c.txt', 'c1\n', 'C');
      await reviewing(3);
      await modify(b);
      write('b.txt', 'b2\n');
      git('add', '--', 'b.txt');
      write('later.txt', 'mine\n');
      // A file git cannot read makes the set-aside fail (the stash itself is never reviewed).
      chmodSync(join(root(), 'later.txt'), 0o000);
      try {
        answer = (_text, items) => items.find((item) => item === 'Amend and Keep Them for Later');
        await vscode.commands.executeCommand('gongjubao.commit');
      } finally {
        chmodSync(join(root(), 'later.txt'), 0o644);
      }
      assert.equal(titles.at(-1)?.startsWith('reset --soft'), true, `the take-back was its own page: ${titles.join(' | ')}`);
      assert.equal(rebasing(), true, 'the Modify is still in progress');
      assert.equal(git('rev-parse', 'HEAD^').trim(), git('rev-parse', `${b}^`).trim(), 'HEAD is the amend commit');
      assert.match(asked.at(-1) ?? '', /^Amend stopped half way/, `${asked.join(' | ')} / ${titles.join(' | ')}`);
    });
  });
});
