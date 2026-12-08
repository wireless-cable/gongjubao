import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, waitFor, git, gitWithEnv, root } from '../support/harness';
import { ApplyOperations } from '../../../src/apply/apply';
import { sequencerEnvironment } from '../../../src/core/rewrite/sequencer-env';
import type { GitConsole } from '../../../src/console/git-console';
import type { Repository, RepositoryManager } from '../../../src/repository/manager';

/**
 * Merging, cherry-picking and reverting, against a real repository.
 *
 * @covers REQ-APL-002, REQ-APL-020, REQ-APL-030
 *
 * The option dialogs are quick picks the test host will not answer, so what is asserted
 * here is the behaviour either side: that an already-merged branch is detected without a
 * merge being attempted, that a selection is ordered oldest-first, and that a revert of a
 * pushed commit on a protected branch succeeds — which REQ-APL-030 requires and which no
 * other operation in this extension allows.
 */
describe('IT-APL-002 — applying somebody else\'s work', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
    const { repositories } = await api();
    await repositories.rescan();
  });

  afterEach(() => {
    git('checkout', '-q', 'main');
    for (const branch of ['ahead', 'behind']) {
      if (git('branch', '--list', branch).trim()) git('branch', '-D', branch);
    }
  });

  it('detects a branch already contained in HEAD', () => {
    // REQ-APL-002's probe: exit 0 means HEAD already has it, so merging would make an
    // empty commit to tell the user something we could have said first.
    git('branch', 'behind');
    const probe = () => {
      try {
        git('merge-base', '--is-ancestor', 'behind', 'HEAD');
        return 0;
      } catch {
        return 1;
      }
    };
    assert.equal(probe(), 0, 'a branch at the same commit is already merged');

    git('checkout', '-q', 'behind');
    git('commit', '-q', '--allow-empty', '-m', 'ahead of main');
    git('checkout', '-q', 'main');
    assert.equal(probe(), 1, 'and one with its own commit is not');
  });

  it('orders a selection oldest-first, whatever order it was given in', () => {
    // REQ-APL-020's acceptance. The dates have to be distinct *committer* dates:
    // `--date=` sets the author date, and `--no-walk=sorted` sorts by the committer one.
    // The first version of this test set only `--date=` and got [second, first, third] —
    // three commits made in the same second, ordered arbitrarily. That is the same trap
    // the original git probe fell into, from the other side.
    git('checkout', '-qb', 'ahead');
    const hashes: string[] = [];
    for (const day of ['01', '02', '03']) {
      write('f.txt', `line ${day}\n`);
      git('add', '-A');
      gitWithEnv(
        { GIT_COMMITTER_DATE: `2026-01-${day} 00:00:00 +0000` },
        'commit', '-q', '-m', `commit ${day}`, `--date=2026-01-${day} 00:00:00 +0000`,
      );
      hashes.push(git('rev-parse', 'HEAD').trim());
    }

    const [first, second, third] = hashes as [string, string, string];
    const ordered = git('rev-list', '--no-walk=sorted', '--reverse', '--end-of-options', third, first, second)
      .split('\n').map((line) => line.trim()).filter(Boolean);
    assert.deepEqual(ordered, [first, second, third]);
  });

  it('reverts a pushed commit on a protected branch, which nothing else here allows', async () => {
    // REQ-APL-030's acceptance, and the reason revert consults no protected-branch list:
    // it adds an inverse commit and leaves the original in history.
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
    write('revertible.txt', 'to be reverted\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'a commit to revert');
    git('push', '-q', 'origin', 'main');
    const pushed = git('rev-parse', 'HEAD').trim();

    await vscode.commands.executeCommand('gongjubao.revertCommit', pushed);
    await waitFor(
      () => git('log', '-1', '--format=%s').includes('Revert'),
      'the inverse commit to be made',
    );

    // The original is still there, which is the whole difference from a rewrite.
    assert.ok(git('log', '--format=%H').includes(pushed));
    assert.equal(git('status', '--porcelain').trim(), '');

    git('reset', '-q', '--hard', 'origin/main~1');
    git('push', '-q', '--force', 'origin', 'HEAD:main');
  });
});

/**
 * IT-APL-010 — the Rebase dialog's *Edit commits before rebasing* runs the rebase editor's
 * plan. The editor is the one seam replaced: the plan it would return is written by the
 * test, and git runs it through the bundled helper exactly as it does for the editor's own entry.
 *
 * @covers REQ-APL-010
 */
describe('IT-APL-010 — Edit commits before rebasing', function () {
  this.timeout(60_000);

  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { pick: window.showQuickPick, warn: window.showWarningMessage, error: window.showErrorMessage };
  const helper = () =>
    join(vscode.extensions.getExtension('wireless-cable.gongjubao')!.extensionPath, 'out', 'rebase-helper.js');
  let directory: string;
  let errors: string[];

  beforeEach(async () => {
    await reset();
    directory = mkdtempSync(join(tmpdir(), 'gongjubao-apl-010-'));
    errors = [];
    window.showWarningMessage = async () => undefined;
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
  });

  afterEach(() => {
    Object.assign(window, { showQuickPick: saved.pick, showWarningMessage: saved.warn, showErrorMessage: saved.error });
    rmSync(directory, { recursive: true, force: true });
    try {
      git('rebase', '--abort');
    } catch {
      // Nothing in progress.
    }
  });

  /** Three commits above the seed; returns the seed and the three, oldest first. */
  const history = (): { base: string; commits: string[] } => {
    const base = git('rev-parse', 'HEAD').trim();
    for (const n of ['1', '2', '3']) {
      write(`apl${n}.txt`, `${n}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `apl${n}`);
    }
    return { base, commits: git('rev-list', '--reverse', `${base}..HEAD`).split('\n').filter(Boolean) };
  };
  const subjects = (base: string) => git('log', '--format=%s', `${base}..HEAD`).split('\n').filter(Boolean);
  const choose = (ids: readonly string[]) => {
    window.showQuickPick = async (items: readonly { id: string }[]) => (await items).filter((item) => ids.includes(item.id));
  };

  const dialog = async (plan: (args: readonly string[], title: string) => string | undefined) => {
    const { repositories } = await api();
    await repositories.rescan();
    // The harness types the API narrowly; at run time it is the extension's own manager.
    const manager = repositories as unknown as RepositoryManager;
    const target = repositories.all[0] as unknown as Repository;
    const calls: { args: readonly string[]; title: string }[] = [];
    let disposed = 0;
    const apply = new ApplyOperations(manager, {} as GitConsole, async (_target, args, title) => {
      calls.push({ args, title });
      const todo = plan(args, title);
      if (todo === undefined) return undefined;
      writeFileSync(join(directory, 'todo'), todo, 'utf8');
      return {
        env: sequencerEnvironment({ execPath: process.execPath, helperPath: helper(), directory }),
        dispose: () => { disposed += 1; },
      };
    });
    return { apply, target, calls, disposed: () => disposed };
  };

  it('opens the editor for the dialog\'s own argv, and git runs the plan it returns', async () => {
    const { base, commits } = history();
    const [first, , third] = commits;
    const run = await dialog(() => `pick ${first}\npick ${third}\n`);
    choose(['interactive']);
    await run.apply.rebase(base, run.target);

    assert.deepEqual(run.calls.map((call) => [...call.args]), [['rebase', '--no-autostash', '--interactive', '--end-of-options', base]]);
    assert.equal(run.calls[0]?.title, base, 'the editor is titled with the new base');
    assert.deepEqual(subjects(base), ['apl3', 'apl1'], 'apl2 was dropped by the plan, so git ran it');
    assert.equal(run.disposed(), 1, 'the plan directory is removed after the rebase');
  });

  it('rebases nothing when the editor is closed — the control', async () => {
    const { base } = history();
    const head = git('rev-parse', 'HEAD').trim();
    const run = await dialog(() => undefined);
    choose(['interactive']);
    await run.apply.rebase(base, run.target);

    assert.equal(run.calls.length, 1, 'the editor was asked');
    assert.equal(git('rev-parse', 'HEAD').trim(), head);
    assert.deepEqual(subjects(base), ['apl3', 'apl2', 'apl1']);
  });

  it('refuses Recreate commits topology with it, before the editor opens', async () => {
    const { base } = history();
    const head = git('rev-parse', 'HEAD').trim();
    const run = await dialog(() => 'unused\n');
    choose(['interactive', 'rebaseMerges']);
    await run.apply.rebase(base, run.target);

    assert.equal(run.calls.length, 0);
    assert.equal(git('rev-parse', 'HEAD').trim(), head);
    assert.match(errors.join('\n'), /cannot be combined with Recreate commits topology/);
  });

  // Specify a new base and Select another branch to rebase did nothing when picked: the command never
  // asked for their value, so the argv had neither `--onto` nor the branch (found reading APL-041, #89).
  describe('the two options that take a value ask for it', () => {
    const savedInput = window.showInputBox;
    afterEach(() => { window.showInputBox = savedInput; });
    /** The options pick answers `ids`; a later pick (the branches) answers the item labelled `label`. */
    const answer = (ids: readonly string[], label?: string) => {
      const seen: unknown[][] = [];
      window.showQuickPick = async (items: readonly { id?: string; label: string }[]) => {
        const all = await items;
        seen.push(all.map((item) => item.label));
        return all.some((item) => item.id !== undefined) ? all.filter((item) => item.id !== undefined && ids.includes(item.id)) : all.find((item) => item.label === label);
      };
      return seen;
    };

    it('Specify a new base asks for it, proposed as Rebase proposes its base, and passes --onto', async () => {
      const { base } = history();
      git('branch', '-f', 'apl-newbase', base);
      const run = await dialog(() => undefined);
      answer(['interactive', 'onto']);
      const asked: { value?: string }[] = [];
      window.showInputBox = async (options: { value?: string }) => { asked.push(options); return 'apl-newbase'; };
      await run.apply.rebase(`${base}`, run.target);
      assert.equal(asked.length, 1, 'the new base was asked for');
      assert.deepEqual(run.calls.map((call) => [...call.args]), [['rebase', '--no-autostash', '--interactive', '--onto', 'apl-newbase', '--end-of-options', base]]);
    });

    it('Select another branch to rebase offers the local branches and passes the one chosen', async () => {
      const { base } = history();
      git('branch', '-f', 'apl-other', 'HEAD');
      const run = await dialog(() => undefined);
      const seen = answer(['interactive', 'switchBranch'], 'apl-other');
      await run.apply.rebase(base, run.target);
      assert.ok((seen[1] ?? []).includes('apl-other'), `the branches were offered: ${JSON.stringify(seen[1])}`);
      assert.deepEqual(run.calls.map((call) => [...call.args]), [['rebase', '--no-autostash', '--interactive', '--end-of-options', base, 'apl-other']]);
    });

    it('rebases nothing when the value is not given (Esc on the second prompt) — the control', async () => {
      const { base } = history();
      const head = git('rev-parse', 'HEAD').trim();
      const run = await dialog(() => 'unused\n');
      answer(['interactive', 'onto']);
      window.showInputBox = async () => undefined;
      await run.apply.rebase(base, run.target);
      answer(['interactive', 'switchBranch'], undefined);
      await run.apply.rebase(base, run.target);
      assert.equal(run.calls.length, 0);
      assert.equal(git('rev-parse', 'HEAD').trim(), head);
    });
  });
});

/**
 * The Rebase dialog with uncommitted changes offers Stash and Continue, as
 * Interactive Rebase and Drop do, and the staging comes back staged. With `rebase.autoStash=true` in the user's
 * config: the dialog's rebase runs `--no-autostash`, because git's autostash gives the changes back
 * all unstaged.
 *
 * @covers REQ-APL-041
 */
describe('IT-APL-041 — the Rebase dialog stashes a dirty tree itself and keeps the staging', function () {
  this.timeout(60_000);
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { pick: window.showQuickPick, warn: window.showWarningMessage, info: window.showInformationMessage };
  let start = '';
  let said: string[];
  const quietly = (...args: string[]): void => {
    try { git(...args); } catch { /* nothing to undo */ }
  };
  const asideEntries = (): string[] => git('stash', 'list', '--format=%gs').split('\n').filter((line) => line.includes('GongJuBao: set aside before'));
  const commit = (path: string, content: string, subject: string): void => {
    write(path, content);
    git('add', '--', path);
    git('commit', '-q', '--no-gpg-sign', '-m', subject);
  };
  const MIXED = 'M  a.txt\n M c.txt\n?? u.txt\n';
  const mixed = (): string => git('status', '--porcelain', '--untracked-files=all', '--', 'a.txt', 'c.txt', 'u.txt');

  beforeEach(async () => {
    await reset();
    start = git('rev-parse', 'HEAD').trim();
    git('config', 'rebase.autoStash', 'true');
    said = [];
    // No option picked: the ordinary rebase.
    window.showQuickPick = async () => [];
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
  });
  afterEach(async () => {
    Object.assign(window, { showQuickPick: saved.pick, showWarningMessage: saved.warn, showInformationMessage: saved.info });
    quietly('rebase', '--abort');
    quietly('reset', '-q', '--hard');
    quietly('checkout', '-q', '--force', 'main');
    quietly('branch', '-D', 'work');
    quietly('branch', '-D', 'up');
    quietly('config', '--unset', 'rebase.autoStash');
    for (const _ of asideEntries()) quietly('stash', 'drop', '-q');
    git('reset', '-q', '--hard', start);
    git('clean', '-fdq');
    await (await api()).repositories.rescan();
  });

  /** `up` gains `up.txt` (and `x.txt` as `upContent`); `work` tracks a.txt, c.txt (and x.txt as `workContent`), then the split. */
  const branches = (upContent?: string, workContent?: string): void => {
    git('checkout', '-q', '-b', 'up');
    commit('up.txt', 'up\n', 'up');
    if (upContent) commit('x.txt', upContent, 'x on up');
    git('checkout', '-q', '-b', 'work', start);
    commit('a.txt', 'a1\n', 'A');
    commit('c.txt', 'c1\n', 'C');
    if (workContent) commit('x.txt', workContent, 'x on work');
    write('a.txt', 'a1\nSTAGED\n');
    git('add', 'a.txt');
    write('c.txt', 'c1\nUNSTAGED\n');
    write('u.txt', 'untracked\n');
    assert.equal(mixed(), MIXED);
  };
  /** Each warning's buttons, by its text. */
  let buttons: Record<string, unknown[]> = {};
  const rebase = async (answer: string | undefined): Promise<void> => {
    buttons = {};
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      said.push(text);
      buttons[text] = rest.filter((item) => typeof item === 'string');
      return rest.includes(answer) ? answer : undefined;
    };
    await (await api()).repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.rebase', 'up');
  };
  const offered = (): void => assert.ok(said.includes('Rebase needs a clean working tree.'), `Stash and Continue was not offered: ${JSON.stringify(said)}`);

  it('offers Stash and Continue, rebases, and gives back the staged, unstaged and untracked changes as they were', async () => {
    branches();
    await rebase('Stash and Continue');
    console.log(`IT-APL-041 16A: ${JSON.stringify(said)}`);
    offered();
    assert.equal(git('rev-parse', 'HEAD~2').trim(), git('rev-parse', 'up').trim(), `work is not on up: ${JSON.stringify(said)}`);
    assert.equal(mixed(), MIXED, `the staged/unstaged split was not kept: ${JSON.stringify(said)}`);
    assert.equal(git('show', ':a.txt'), 'a1\nSTAGED\n');
    assert.deepEqual(asideEntries(), [], 'the stash was left behind');
    assert.ok(said.some((text) => text.startsWith('Restored your changes to ')), JSON.stringify(said));
  });

  it('rebases nothing and stashes nothing when Stash and Continue is declined — the control', async () => {
    branches();
    const head = git('rev-parse', 'HEAD').trim();
    await rebase(undefined);
    offered();
    assert.equal(git('rev-parse', 'HEAD').trim(), head);
    assert.equal(mixed(), MIXED);
    assert.equal(git('stash', 'list').trim(), '');
  });

  it('keeps the entry and names it when the rebase stops on a conflict; after an abort it restores the split', async () => {
    branches('x up\n', 'x work\n');
    const head = git('rev-parse', 'HEAD').trim();
    await rebase('Stash and Continue');
    console.log(`IT-APL-041 16A stopped: ${JSON.stringify({ said, stashes: git('stash', 'list') })}`);
    offered();
    assert.equal(git('rev-parse', '--verify', '--quiet', 'REBASE_HEAD').trim() !== '', true, `the control: the rebase stopped: ${JSON.stringify(said)}`);
    assert.deepEqual(asideEntries(), ['On work: GongJuBao: set aside before Rebase'], git('stash', 'list'));
    const sha = git('rev-parse', 'refs/stash').trim();
    assert.ok(said.some((text) => text.startsWith(`Your changes were set aside before Rebase and could not be put back: they are in the stash ${sha.slice(0, 12)}`)), JSON.stringify(said));
    git('rebase', '--abort');
    assert.equal(git('rev-parse', 'HEAD').trim(), head);
    git('stash', 'apply', '--index', sha);
    assert.equal(mixed(), MIXED);
  });
  /** Edit commits before rebasing picked, and the rebase editor closed without a plan (as a declined review ends). */
  const editorClosed = async (): Promise<() => void> => {
    window.showQuickPick = async (items: readonly { id?: string }[]) => (await items).filter((item) => item.id === 'interactive');
    const editor = (await api()).rebaseEditor as { edit: unknown };
    const edit = editor.edit;
    editor.edit = async () => undefined;
    return () => { editor.edit = edit; };
  };

  it('puts the changes back as they were when the editor is closed without a plan', async () => {
    branches();
    const head = git('rev-parse', 'HEAD').trim();
    const restore = await editorClosed();
    try {
      await rebase('Stash and Continue');
    } finally {
      restore();
    }
    console.log(`IT-APL-041 D1: ${JSON.stringify(said)}`);
    offered();
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'nothing was rebased');
    assert.equal(mixed(), MIXED, `the staged/unstaged split was not kept: ${JSON.stringify(said)}`);
    assert.equal(git('show', ':a.txt'), 'a1\nSTAGED\n');
    assert.deepEqual(asideEntries(), [], 'the stash was left behind');
  });

  it('rebases with only a submodule dirty, as git would, and leaves the submodule\'s change', async () => {
    git('checkout', '-q', '-b', 'up');
    commit('up.txt', 'up\n', 'up');
    git('checkout', '-q', '-b', 'work', start);
    const source = mkdtempSync(join(tmpdir(), 'ij-sub-'));
    const pick = window.showQuickPick;
    // The submodule is a second repository, so the command asks which: the outer one; no option picked.
    window.showQuickPick = async (items: readonly { id?: string; description?: string }[]) => {
      const all = await items;
      return all.some((item) => item.id !== undefined) ? [] : all.find((item) => !item.description?.endsWith('sub'));
    };
    try {
      execFileSync('git', ['init', '-q', '.'], { cwd: source });
      writeFileSync(join(source, 's.txt'), 's\n');
      execFileSync('git', ['add', 's.txt'], { cwd: source });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-m', 'sub'], { cwd: source });
      git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', '--', source, 'sub');
      git('commit', '-q', '--no-gpg-sign', '-m', 'add sub');
      writeFileSync(join(root(), 'sub', 's.txt'), 's\nchanged\n');
      await rebase('Stash and Continue');
      console.log(`IT-APL-041 B2: ${JSON.stringify(said)}`);
      assert.deepEqual(said.filter((text) => /clean working tree|set nothing aside/.test(text)), [], JSON.stringify(said));
      assert.equal(git('rev-parse', 'HEAD~1').trim(), git('rev-parse', 'up').trim(), `work is not on up: ${JSON.stringify(said)}`);
      assert.equal(readFileSync(join(root(), 'sub', 's.txt'), 'utf8'), 's\nchanged\n', 'the submodule\'s change is where it was');
      assert.equal(git('stash', 'list').trim(), '', 'no stash entry');
    } finally {
      window.showQuickPick = pick;
      rmSync(join(root(), 'sub'), { recursive: true, force: true });
      rmSync(join(root(), git('rev-parse', '--git-path', 'modules').trim()), { recursive: true, force: true });
      quietly('config', '--remove-section', 'submodule.sub');
      rmSync(source, { recursive: true, force: true });
    }
  });

  it('with submodule.recurse on, a submodule\'s own change left after Stash and Continue stops the rebase before it starts', async () => {
    git('checkout', '-q', '-b', 'up');
    commit('up.txt', 'up\n', 'up');
    git('checkout', '-q', '-b', 'work', start);
    const source = mkdtempSync(join(tmpdir(), 'ij-sub-'));
    const pick = window.showQuickPick;
    window.showQuickPick = async (items: readonly { id?: string; description?: string }[]) => {
      const all = await items;
      return all.some((item) => item.id !== undefined) ? [] : all.find((item) => !item.description?.endsWith('sub'));
    };
    try {
      execFileSync('git', ['init', '-q', '.'], { cwd: source });
      writeFileSync(join(source, 's.txt'), 's\n');
      execFileSync('git', ['add', 's.txt'], { cwd: source });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-m', 'sub'], { cwd: source });
      git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', '--', source, 'sub');
      commit('a.txt', 'a1\n', 'add sub and a');
      git('config', 'submodule.recurse', 'true');
      writeFileSync(join(root(), 'sub', 's.txt'), 's\nchanged\n');
      write('a.txt', 'a1\nMINE\n');
      const head = git('rev-parse', 'HEAD').trim();
      await rebase('Stash and Continue');
      console.log(`IT-APL-041 N1: ${JSON.stringify(said)}`);
      assert.deepEqual(said.filter((text) => text === 'Rebase needs a clean working tree.').length, 2, `offered, then refused on what was left: ${JSON.stringify(said)}`);
      assert.equal(git('rev-parse', 'HEAD').trim(), head, 'nothing was rebased');
      assert.equal(readFileSync(join(root(), 'sub', 's.txt'), 'utf8'), 's\nchanged\n', 'the submodule\'s change is where it was');
      assert.equal(readFileSync(join(root(), 'a.txt'), 'utf8'), 'a1\nMINE\n', 'the entry was put back');
      assert.deepEqual(asideEntries(), [], 'the stash was left behind');
    } finally {
      window.showQuickPick = pick;
      quietly('config', '--unset', 'submodule.recurse');
      quietly('reset', '-q', '--hard');
      rmSync(join(root(), 'sub'), { recursive: true, force: true });
      rmSync(join(root(), git('rev-parse', '--git-path', 'modules').trim()), { recursive: true, force: true });
      quietly('config', '--remove-section', 'submodule.sub');
      rmSync(source, { recursive: true, force: true });
    }
  });

  it('refuses a staged submodule pointer before any rebase starts, the pointer still staged', async () => {
    git('checkout', '-q', '-b', 'up');
    commit('up.txt', 'up\n', 'up');
    git('checkout', '-q', '-b', 'work', start);
    const source = mkdtempSync(join(tmpdir(), 'ij-sub-'));
    const pick = window.showQuickPick;
    window.showQuickPick = async (items: readonly { id?: string; description?: string }[]) => {
      const all = await items;
      return all.some((item) => item.id !== undefined) ? [] : all.find((item) => !item.description?.endsWith('sub'));
    };
    try {
      execFileSync('git', ['init', '-q', '.'], { cwd: source });
      writeFileSync(join(source, 's.txt'), 's\n');
      execFileSync('git', ['add', 's.txt'], { cwd: source });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-m', 'sub'], { cwd: source });
      git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', '--', source, 'sub');
      git('commit', '-q', '--no-gpg-sign', '-m', 'add sub');
      writeFileSync(join(root(), 'sub', 's.txt'), 's\nchanged\n');
      git('-C', join(root(), 'sub'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-am', 'sub moved');
      git('add', 'sub');
      assert.equal(git('status', '--porcelain', '--', 'sub'), 'M  sub\n');
      const head = git('rev-parse', 'HEAD').trim();
      await rebase('Stash and Continue');
      console.log(`IT-APL-041 B1: ${JSON.stringify(said)}`);
      assert.ok(said.includes('Rebase was not started: sub is a submodule whose pointer is staged or which a file replaced. A rebase would stop on it, and a stash cannot set it aside. Commit or unstage the submodule pointer first.'), JSON.stringify(said));
      assert.equal(said.includes('Rebase needs a clean working tree.'), false, JSON.stringify(said));
      assert.equal(git('rev-parse', 'HEAD').trim(), head, 'nothing was rebased');
      assert.equal(existsSync(join(root(), git('rev-parse', '--git-path', 'rebase-merge').trim())), false, 'the rebase did not start');
      assert.equal(git('status', '--porcelain', '--', 'sub'), 'M  sub\n', 'the pointer is still staged');
      assert.equal(git('stash', 'list').trim(), '', 'no stash entry');
    } finally {
      window.showQuickPick = pick;
      quietly('rebase', '--abort');
      quietly('reset', '-q', '--hard');
      rmSync(join(root(), 'sub'), { recursive: true, force: true });
      rmSync(join(root(), git('rev-parse', '--git-path', 'modules').trim()), { recursive: true, force: true });
      quietly('config', '--remove-section', 'submodule.sub');
      rmSync(source, { recursive: true, force: true });
    }
  });

  it('a put-back that conflicts with an untracked file also in the way is said as a conflict: no "Restored", no Drop Stash', async () => {
    // Measured on git 2.44 and 2.56: the pop leaves `UU x.txt` and stops at k.txt in the way, exit 1.
    git('checkout', '-q', '-b', 'work', start);
    commit('x.txt', 'x1\n', 'X');
    git('checkout', '-q', '-b', 'up');
    commit('x.txt', 'x up\n', 'x on up');
    git('checkout', '-q', 'work');
    commit('k.txt', 'k1\n', 'K');
    git('rm', '-q', '--cached', 'k.txt');
    write('k.txt', 'k mine\n');
    write('x.txt', 'x mine\n');
    assert.equal(git('status', '--porcelain', '--untracked-files=all'), 'D  k.txt\n M x.txt\n?? k.txt\n');
    await rebase('Stash and Continue');
    console.log(`IT-APL-041 B3: ${JSON.stringify({ said, buttons })}`);
    offered();
    assert.equal(git('rev-parse', 'HEAD~1').trim(), git('rev-parse', 'up').trim(), `work is not on up: ${JSON.stringify(said)}`);
    assert.notEqual(git('ls-files', '-u', '--', 'x.txt'), '', 'the control: the put-back conflicted on x.txt');
    const [sha] = git('stash', 'list', '--format=%H').trim().split('\n');
    assert.ok(sha, 'the entry is kept');
    const text = `Your changes were set aside before Rebase and could not be put back: they are in the stash ${sha.slice(0, 12)}.`;
    assert.ok(said.includes(text), JSON.stringify(said));
    assert.equal(said.some((each) => each.startsWith('Restored')), false, JSON.stringify(said));
    assert.equal((buttons[text] ?? []).includes('Drop Stash'), false, JSON.stringify(buttons));
  });

  /**
   * The fixture: `git rm --cached k.txt` with the file kept and
   * edited, so the entry's untracked k.txt is in the way of its own pop. git 2.44 and later restore the tracked
   * changes and keep the entry; 2.25-2.29 stop before them (measured), the entry then
   * the only copy. Both exit 1, so the message follows what the tracked status shows.
   */
  const inTheWay = (): string => {
    git('checkout', '-q', '-b', 'up');
    commit('up.txt', 'up\n', 'up');
    git('checkout', '-q', '-b', 'work', start);
    commit('k.txt', 'k1\n', 'K');
    git('rm', '-q', '--cached', 'k.txt');
    write('k.txt', 'k mine\n');
    write('u.txt', 'untracked\n');
    const before = git('status', '--porcelain', '--untracked-files=all');
    assert.equal(before, 'D  k.txt\n?? k.txt\n?? u.txt\n');
    return before;
  };

  it('an untracked file in the way of the pop, on this git: the tracked changes came back, the entry is kept and said accurately, with Drop Stash', async () => {
    const before = inTheWay();
    const restore = await editorClosed();
    try {
      await rebase('Stash and Continue');
    } finally {
      restore();
    }
    console.log(`IT-APL-041 in the way: ${JSON.stringify({ said, buttons })}`);
    const [sha] = git('stash', 'list', '--format=%H').trim().split('\n');
    assert.ok(sha, `the control: the pop kept its entry ${JSON.stringify(said)}`);
    assert.equal(git('status', '--porcelain', '--untracked-files=all'), before, 'everything is back');
    const text = `Restored your changes, except the untracked files of the stash that already exist here: those were left as they are. The stash ${sha.slice(0, 12)} is kept with its copies of them; drop it when you have compared them.`;
    assert.ok(said.includes(text), JSON.stringify(said));
    assert.deepEqual(buttons[text], ['Show Stash', 'Drop Stash']);
  });

  it('an untracked file in the way of the pop, as git 2.25-2.29 pops: nothing tracked came back, so no "Restored" and no Drop Stash', async () => {
    inTheWay();
    type Plan = (read: unknown) => Promise<unknown>;
    const executor = (await api()).repositories.git as unknown as { runPlanned: (cwd: string, label: string, plan: Plan, after?: unknown) => Promise<Record<string, unknown>> };
    const real = executor.runPlanned;
    // Played: the pop's own reads run (the tracked status before it, the entry found), then 2.25's pop answers in
    // place of the real one: every tracked file left as it was, exit 1 and the words git 2.25 prints; the
    // status after it is read in the same slot.
    let played = 0;
    executor.runPlanned = async function (this: unknown, cwd, label, plan, after) {
      if (label !== 'stash pop') return real.call(this, cwd, label, plan, after);
      const popped = { exitCode: 1, commandLine: 'git stash pop', stderr: 'k.txt already exists, no checkout\nerror: could not restore untracked files from stash\n', cancelled: false, durationMs: 0 };
      // The pop's place is taken by a harmless command, and its result by 2.25's, before `after` reads the status.
      return real.call(this, cwd, label, async (read) => {
        const planned = await plan(read) as { args?: readonly string[] };
        if (!planned.args) return planned;
        played += 1;
        return { args: ['rev-parse', '--verify', 'HEAD'] };
      }, (_result: unknown, ...rest: unknown[]) => (after as (...a: unknown[]) => unknown)(popped, ...rest));
    };
    const restore = await editorClosed();
    try {
      await rebase('Stash and Continue');
    } finally {
      restore();
      executor.runPlanned = real;
    }
    console.log(`IT-APL-041 in the way, 2.25: ${JSON.stringify({ said, buttons })}`);
    const [sha] = git('stash', 'list', '--format=%H').trim().split('\n');
    assert.ok(sha, `the control: the entry is there ${JSON.stringify(said)}`);
    assert.equal(played, 1, 'the control: the pop was played, after its reads');
    assert.equal(git('status', '--porcelain', '--untracked-files=no'), '', 'the control: nothing tracked came back');
    assert.equal(said.some((text) => text.startsWith('Restored')), false, JSON.stringify(said));
    const text = `Could not put your changes back: some untracked files of the stash ${sha.slice(0, 12)} already exist here, and git restored none of your tracked changes. Everything is kept in that stash, staging included. To put it back, first move every untracked file of that stash out of the way, those this attempt has just restored too: git restores the stash only when none of them is here.`;
    assert.ok(said.includes(text), JSON.stringify(said));
    assert.deepEqual(buttons[text], ['Show Stash']);
  });
});
