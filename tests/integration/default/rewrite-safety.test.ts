import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, git, root, waitFor, hideChanges } from '../support/harness';

/**
 * Rewriting commands that lost uncommitted work or history without the fix. Each case drives the command through its dialogs, stubbed, and reads the result back
 * from git and the disk.
 */
type Window = Record<string, unknown>;

async function withStubs<T>(stubs: Record<string, unknown>, body: () => Thenable<T>): Promise<T> {
  const window = vscode.window as unknown as Window;
  const saved = Object.fromEntries(Object.keys(stubs).map((name) => [name, window[name]]));
  Object.assign(window, stubs);
  try {
    return await body();
  } finally {
    Object.assign(window, saved);
  }
}

function commit(path: string, content: string, subject: string): string {
  write(path, content);
  git('add', '--', path);
  git('commit', '-q', '--no-gpg-sign', '-m', subject);
  return git('rev-parse', 'HEAD').trim();
}

const file = (path: string): string => readFileSync(join(root(), path), 'utf8');
const subjects = (): string[] => git('log', '--format=%s', '-3').split('\n').filter(Boolean);
const quietly = (...args: string[]): void => {
  try { git(...args); } catch { /* nothing to undo */ }
};

/** Run `command` with every dialog answered: the input box by `input`, each warning by `warn`. */
async function drive(command: string, args: unknown[], input: string | undefined, warn: (text: string, items: string[]) => string | undefined): Promise<string[]> {
  const said: string[] = [];
  await (await api()).repositories.rescan();
  await withStubs({
    showInputBox: async () => input,
    showWarningMessage: async (text: string, ...rest: unknown[]) => {
      said.push(text);
      return warn(text, rest.filter((item): item is string => typeof item === 'string'));
    },
    showInformationMessage: async (text: string) => { said.push(text); return undefined; },
    showErrorMessage: async (text: string) => { said.push(text); return undefined; },
  }, () => vscode.commands.executeCommand(command, ...args));
  return said;
}

/**
 * A notification answer held back until `click`, and the work the extension chains on it.
 *
 * Tests used to wait for a state the chained work reaches part way (the branch moved) and ended
 * while it still ran git; its `update-index` and `read-tree` then collided with afterEach and the
 * next reset (the IT-RWR-063 beforeEach flake, "the tree to be empty after reset" timed out).
 * `done` is what the extension's own `.then` returns, so awaiting it waits for all of it. The stub
 * returning `reply` must not be `async`, which would wrap it in a fresh promise and hide the `.then`.
 */
function holdBack(action: string): { reply: PromiseLike<unknown>; click: () => void; done: () => Promise<unknown> } {
  let release: (() => void) | undefined;
  let chained: Promise<unknown> | undefined;
  const answer = new Promise((resolve) => { release = () => resolve(action); });
  return {
    reply: { then: (fulfilled, rejected) => (chained = answer.then(fulfilled, rejected)) as never },
    click: () => release?.(),
    done: async () => {
      assert.ok(chained, `nothing was chained on the ${action} answer`);
      return chained;
    },
  };
}

/** @covers REQ-RWR-062 */
describe('IT-RWR-062 — a rewrite never loses uncommitted work', function () {
  this.timeout(60_000);
  let start = '';
  beforeEach(async () => {
    await reset();
    start = git('rev-parse', 'HEAD').trim();
    // Not main: it is in the default protected list, which would refuse every case for that reason.
    git('checkout', '-q', '-b', 'work');
    // The extension's git reads the user's global config, and a global rebase.autoStash (this
    // machine has one) changes what a rebase does with a dirty tree; each case says what it wants.
    git('config', 'rebase.autoStash', 'false');
  });
  afterEach(() => {
    quietly('rebase', '--abort');
    quietly('checkout', '-q', '--force', 'main');
    quietly('branch', '-D', 'work');
    quietly('config', '--unset', 'rebase.autoStash');
    rmSync(join(root(), '.git', 'hooks', 'pre-commit'), { force: true });
    rmSync(join(root(), '.env'), { force: true });
    git('reset', '-q', '--hard', start);
    git('clean', '-fdq');
  });

  it('refuses Edit Commit Message of an older commit with unstaged work, which a failed step used to wipe', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    write('a.txt', 'a-UNSTAGED-WORK\n');
    const said = await drive('gongjubao.editCommitMessage', [b], 'B reworded', () => undefined);
    assert.equal(file('a.txt'), 'a-UNSTAGED-WORK\n', `the uncommitted work was lost: ${JSON.stringify(said)}`);
    assert.deepEqual(subjects(), ['C', 'B', 'A'], 'the history changed');
  });

  it('refuses Drop Selected Changes of an older commit with unstaged work elsewhere', async () => {
    commit('a.txt', 'a1\n', 'A');
    write('x.txt', 'x1\n');
    write('y.txt', 'y1\n');
    git('add', '--', 'x.txt', 'y.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'B');
    const b = git('rev-parse', 'HEAD').trim();
    commit('c.txt', 'c1\n', 'C');
    write('a.txt', 'a-UNSTAGED-WORK\n');
    const said = await drive('gongjubao.dropSelectedChanges', [b, 'x.txt'], undefined, (_text, items) => items.find((item) => item.startsWith('Drop')));
    assert.equal(file('a.txt'), 'a-UNSTAGED-WORK\n', `the uncommitted work was lost: ${JSON.stringify(said)}`);
    assert.deepEqual(subjects(), ['C', 'B', 'A'], 'the history changed');
  });

  it('refuses Squash with a dirty tree even with rebase.autoStash, which does not cover a fold', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('f.txt', 'f1\n', 'B');
    const c = commit('f.txt', 'f2\n', 'C');
    git('config', 'rebase.autoStash', 'true');
    write('f.txt', 'f2 plus MY WORK\n');
    const said = await drive('gongjubao.squashCommits', [b, c], 'B and C', () => undefined);
    assert.equal(file('f.txt'), 'f2 plus MY WORK\n', `the uncommitted work was lost: ${JSON.stringify(said)}`);
    assert.deepEqual(subjects(), ['C', 'B', 'A'], 'the history changed');
  });

  it('refuses Drop Selected Changes on HEAD when the selected file has uncommitted work', async () => {
    commit('a.txt', 'a1\n', 'A');
    write('x.txt', 'x1\n');
    write('y.txt', 'y1\n');
    git('add', '--', 'x.txt', 'y.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'B');
    const b = git('rev-parse', 'HEAD').trim();
    write('x.txt', 'x1\nMY UNCOMMITTED WORK\n');
    const said = await drive('gongjubao.dropSelectedChanges', [b, 'x.txt'], undefined, (_text, items) => items.find((item) => item.startsWith('Drop')));
    assert.equal(file('x.txt'), 'x1\nMY UNCOMMITTED WORK\n', `the selected file's work was lost: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'HEAD').trim(), b, 'the commit was rewritten');
  });

  it('keeps an ignored file that an older commit had, when that commit is reworded', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('.env', 'COMMITTED=old\n', 'B');
    git('rm', '-q', '--', '.env');
    commit('.gitignore', '.env\n', 'C');
    write('.env', 'MY_LOCAL_SECRET=precious\n');
    const said = await drive('gongjubao.editCommitMessage', [b], 'B reworded', () => undefined);
    assert.equal(file('.env'), 'MY_LOCAL_SECRET=precious\n', `the ignored file was overwritten or deleted: ${JSON.stringify(said)}`);
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'work');
  });

  // Without the fix reword, squash and extract committed whatever was staged.
  const staged = (): string => git('diff', '--cached', '--name-only').trim();
  const inCommit = (rev: string): string[] => git('show', '--format=', '--name-only', rev).split('\n').filter(Boolean);

  it('keeps staged work out of Edit Commit Message on HEAD', async () => {
    commit('a.txt', 'a1\n', 'A');
    commit('b.txt', 'b1\n', 'B');
    write('s.txt', 'STAGED WORK\n');
    git('add', '--', 's.txt');
    const said = await drive('gongjubao.editCommitMessage', [git('rev-parse', 'HEAD').trim()], 'B reworded', () => undefined);
    assert.deepEqual(subjects(), ['B reworded', 'A', 'seed'], JSON.stringify(said));
    assert.deepEqual(inCommit('HEAD'), ['b.txt'], 'the staged file went into the reworded commit');
    assert.equal(staged(), 's.txt', 'the staged file is no longer staged');
  });

  const refusals: [string, string, (b: string, c: string) => string[], string][] = [
    ['Edit Commit Message of an older commit', 'gongjubao.editCommitMessage', (b) => [b], 'B reworded'],
    ['Squash', 'gongjubao.squashCommits', (b, c) => [b, c], 'B and C'],
    ['Extract Selected Changes', 'gongjubao.extractSelectedChanges', (b) => [b, 'x.txt'], 'x extracted'],
  ];
  for (const [what, command, args, input] of refusals) {
    it(`refuses ${what} with staged work`, async () => {
      commit('a.txt', 'a1\n', 'A');
      write('x.txt', 'x1\n');
      write('y.txt', 'y1\n');
      git('add', '--', 'x.txt', 'y.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'B');
      const b = git('rev-parse', 'HEAD').trim();
      const c = commit('c.txt', 'c1\n', 'C');
      write('s.txt', 'STAGED WORK\n');
      git('add', '--', 's.txt');
      const said = await drive(command, args(b, c), input, () => undefined);
      assert.deepEqual(subjects(), ['C', 'B', 'A'], `the history changed: ${JSON.stringify(said)}`);
      assert.equal(staged(), 's.txt', 'the staged work moved');
      assert.equal(file('s.txt'), 'STAGED WORK\n');
    });
  }

  it('refuses Extract Selected Changes on HEAD when the selected file has unstaged work', async () => {
    commit('a.txt', 'a1\n', 'A');
    write('x.txt', 'x1\n');
    write('y.txt', 'y1\n');
    git('add', '--', 'x.txt', 'y.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'B');
    const b = git('rev-parse', 'HEAD').trim();
    write('x.txt', 'x1\nUNSTAGED WORK\n');
    const said = await drive('gongjubao.extractSelectedChanges', [b, 'x.txt'], 'x extracted', () => undefined);
    assert.equal(git('rev-parse', 'HEAD').trim(), b, `the commit was rewritten: ${JSON.stringify(said)}`);
    assert.equal(file('x.txt'), 'x1\nUNSTAGED WORK\n');
    assert.equal(git('diff', '--name-only').trim(), 'x.txt', 'the unstaged work was staged or committed');
  });

  it('gets back onto the branch without --force when a step fails on a clean tree', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    writeFileSync(join(root(), '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n');
    chmodSync(join(root(), '.git', 'hooks', 'pre-commit'), 0o755);
    write('u.txt', 'untracked, kept\n');
    await drive('gongjubao.editCommitMessage', [b], 'B reworded', () => undefined);
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'work', 'HEAD was left detached');
    assert.deepEqual(subjects(), ['C', 'B', 'A'], 'the history changed');
    assert.equal(file('u.txt'), 'untracked, kept\n');
  });
});

/** @covers REQ-RWR-062 */
describe('IT-RWR-062 — Stash and Continue names its stash and puts the work back', function () {
  this.timeout(60_000);
  let start = '';
  const asideEntries = (): string[] => git('stash', 'list', '--format=%gs').split('\n').filter((line) => line.includes('GongJuBao: set aside before'));
  beforeEach(async () => {
    await reset();
    await hideChanges();
    start = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-b', 'work');
    // On, as a user's global config may have it: Drop and Interactive Rebase stash
    // themselves anyway, because git's own autostash would give the staging back unstaged.
    git('config', 'rebase.autoStash', 'true');
  });
  afterEach(() => {
    quietly('rebase', '--abort');
    quietly('reset', '-q', '--hard');
    quietly('checkout', '-q', '--force', 'main');
    quietly('branch', '-D', 'work');
    quietly('config', '--unset', 'rebase.autoStash');
    rmSync(join(root(), '.git', 'hooks', 'pre-commit'), { force: true });
    // Every entry: the code before N2 left git's own `autostash` entry on top of ours.
    for (const _ of git('stash', 'list').split('\n').filter(Boolean)) quietly('stash', 'drop', '-q');
    git('reset', '-q', '--hard', start);
    git('clean', '-fdq');
  });
  const stashAndContinue = (_text: string, items: string[]): string | undefined =>
    items.find((item) => item === 'Stash and Continue' || item.startsWith('Drop'));

  it('rewords, then puts the work back, drops its stash and says which files', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    write('a.txt', 'a-UNSTAGED-WORK\n');
    const said = await drive('gongjubao.editCommitMessage', [b], 'B reworded', stashAndContinue);
    console.log(`IT-RWR-062 put back: ${JSON.stringify(said)}`);
    assert.deepEqual(subjects(), ['C', 'B reworded', 'A'], `the reword did not run: ${JSON.stringify(said)}`);
    assert.equal(file('a.txt'), 'a-UNSTAGED-WORK\n', 'the work was not put back');
    assert.deepEqual(asideEntries(), [], 'the stash was left behind');
    assert.ok(said.includes('Restored your changes to a.txt.'), JSON.stringify(said));
  });

  it('keeps the named stash and says where when the work cannot go back', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('x.txt', 'x1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    // Dropping B deletes x.txt, so a change to it cannot be put back (modify/delete).
    write('x.txt', 'x1\nMY WORK\n');
    const said = await drive('gongjubao.dropCommits', [b], undefined, stashAndContinue);
    console.log(`IT-RWR-062 kept: ${JSON.stringify({ said, stashes: git('stash', 'list') })}`);
    assert.deepEqual(subjects().slice(0, 2), ['C', 'A'], `the drop did not run: ${JSON.stringify(said)}`);
    assert.deepEqual(asideEntries(), ['On work: GongJuBao: set aside before Drop Commits'], git('stash', 'list'));
    const sha = git('rev-parse', 'refs/stash').trim();
    assert.ok(said.some((text) => text.startsWith('Your changes were set aside before Drop Commits and could not be put back: they are in the stash ' + sha.slice(0, 12))), JSON.stringify(said));
  });

  /** A staged change, an unstaged one and an untracked file: what the rewrite must give back as it was. */
  const MIXED = 'M  a.txt\n M c.txt\n?? u.txt\n';
  const mixed = (): string => git('status', '--porcelain', '--untracked-files=all', '--', 'a.txt', 'c.txt', 'u.txt');
  const dirtyMixed = (): void => {
    write('a.txt', 'a1\nSTAGED\n');
    git('add', 'a.txt');
    write('c.txt', 'c1\nUNSTAGED\n');
    write('u.txt', 'untracked\n');
    assert.equal(mixed(), MIXED);
  };
  const keptMixed = (said: string[]): void => {
    assert.equal(mixed(), MIXED, `the staged/unstaged split was not kept: ${JSON.stringify(said)}`);
    assert.equal(file('a.txt'), 'a1\nSTAGED\n');
    assert.equal(file('c.txt'), 'c1\nUNSTAGED\n');
    assert.equal(file('u.txt'), 'untracked\n');
  };
  const offered = (said: string[], title: string): void =>
    assert.ok(said.includes(`${title} needs a clean working tree.`), `Stash and Continue was not offered: ${JSON.stringify(said)}`);
  it('puts the split back when Abort undoes a Drop that stopped on a conflict', async () => {
    commit('a.txt', 'a1\n', 'A');
    commit('c.txt', 'c1\n', 'C');
    commit('x.txt', 'x1\n', 'X1');
    const dropped = commit('x.txt', 'x2\n', 'X2');
    const tip = commit('x.txt', 'x3\n', 'X3');
    dirtyMixed();
    await drive('gongjubao.dropCommits', [dropped], undefined, stashAndContinue);
    assert.ok(existsSync(join(root(), '.git', 'rebase-merge')), 'the control: the drop stopped');
    const repository = (await api()).repositories.all.find((each) => each.root === root()) ?? (await api()).repositories.all[0];
    const said = await drive('gongjubao.abortOperation', [repository?.root], undefined, (_text: string, items: string[]) => items.find((item) => item.startsWith('Abort')));
    assert.equal(git('rev-parse', 'HEAD').trim(), tip, JSON.stringify(said));
    keptMixed(said);
    assert.deepEqual(asideEntries(), [], 'the stash was left behind');
  });

  it('puts the split back when Continue ends a Drop that stopped on a conflict', async () => {
    commit('a.txt', 'a1\n', 'A');
    commit('c.txt', 'c1\n', 'C');
    commit('x.txt', 'x1\n', 'X1');
    const dropped = commit('x.txt', 'x2\n', 'X2');
    commit('x.txt', 'x3\n', 'X3');
    dirtyMixed();
    const said = await drive('gongjubao.dropCommits', [dropped], undefined, stashAndContinue);
    assert.ok(existsSync(join(root(), '.git', 'rebase-merge')), `the control: the drop stopped: ${JSON.stringify(said)}`);
    assert.equal(asideEntries().length, 1, 'the control: the entry waits');
    write('x.txt', 'x3\n');
    git('add', '--', 'x.txt');
    await (await api()).repositories.rescan();
    const after = await drive('gongjubao.continueOperation', [], undefined, () => undefined);
    assert.deepEqual(subjects().slice(0, 2), ['X3', 'X1'], JSON.stringify(after));
    keptMixed(after);
    assert.deepEqual(asideEntries(), [], 'the stash was left behind');
    assert.ok(said.some((text) => /^Your changes were set aside before Drop Commits, which stopped before its end: /.test(text)), JSON.stringify(said));
  });

  /** Run Interactive Rebase on `hash` with the rebase editor handing back `todo` (undefined: closed without a plan). */
  async function rebaseWith(hash: string, todo: string | undefined, warn = stashAndContinue): Promise<string[]> {
    const editor = (await api()).rebaseEditor as { edit: unknown };
    const edit = editor.edit;
    editor.edit = async () => (todo === undefined ? undefined : { todo, messages: [] });
    try {
      return await drive('gongjubao.interactiveRebase', [hash], undefined, warn);
    } finally {
      editor.edit = edit;
    }
  }

  it('Drop Commits with autostash on offers Stash and Continue and keeps what was staged', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    dirtyMixed();
    const said = await drive('gongjubao.dropCommits', [b], undefined, stashAndContinue);
    console.log(`IT-RWR-062 13A drop: ${JSON.stringify(said)}`);
    offered(said, 'Drop Commits');
    assert.deepEqual(subjects().slice(0, 2), ['C', 'A'], `the drop did not run: ${JSON.stringify(said)}`);
    keptMixed(said);
    assert.deepEqual(asideEntries(), [], 'the stash was left behind');
    // The names read from the entry's own commits, staged, unstaged and untracked, as on git 2.25-2.29.
    assert.ok(said.includes('Restored your changes to a.txt, c.txt, u.txt.'), JSON.stringify(said));
  });

  it('Interactive Rebase with autostash on offers Stash and Continue and keeps what was staged', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    const c = commit('c.txt', 'c1\n', 'C');
    dirtyMixed();
    const said = await rebaseWith(b, `drop ${b} B\npick ${c} C\n`);
    console.log(`IT-RWR-062 13A rebase: ${JSON.stringify(said)}`);
    offered(said, 'Interactively Rebase from Here…');
    assert.deepEqual(subjects().slice(0, 2), ['C', 'A'], `the plan did not run: ${JSON.stringify(said)}`);
    keptMixed(said);
    assert.deepEqual(asideEntries(), [], 'the stash was left behind');
  });

  it('Interactive Rebase closed without a plan puts everything back as it was', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    const head = git('rev-parse', 'HEAD').trim();
    dirtyMixed();
    const said = await rebaseWith(b, undefined);
    offered(said, 'Interactively Rebase from Here…');
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'the history changed');
    keptMixed(said);
    assert.deepEqual(asideEntries(), [], 'the stash was left behind');
  });

  it('Interactive Rebase that stops on a conflict keeps the stash, says so, and it restores the split after an abort', async () => {
    commit('a.txt', 'a1\n', 'A');
    commit('c.txt', 'c1\n', 'C');
    const f1 = commit('f.txt', 'f1\n', 'F1');
    const f2 = commit('f.txt', 'f2\n', 'F2');
    const head = git('rev-parse', 'HEAD').trim();
    dirtyMixed();
    // Dropping the first commit leaves the second changing a file that is not there: a modify/delete stop.
    const said = await rebaseWith(f1, `drop ${f1} F1\npick ${f2} F2\n`, (_text, items) => items.find((item) => item === 'Stash and Continue'));
    console.log(`IT-RWR-062 stopped: ${JSON.stringify({ said, stashes: git('stash', 'list') })}`);
    offered(said, 'Interactively Rebase from Here…');
    assert.ok(existsSync(join(root(), '.git', 'rebase-merge')), `the control: the plan stopped on the second pick: ${JSON.stringify(said)}`);
    assert.deepEqual(asideEntries(), ['On work: GongJuBao: set aside before Interactively Rebase from Here'], git('stash', 'list'));
    const sha = git('rev-parse', 'refs/stash').trim();
    assert.ok(said.some((text) => text.startsWith('Your changes were set aside before Interactively Rebase from Here, which stopped before its end: they are in the stash ' + sha.slice(0, 12))), JSON.stringify(said));
    // What the user does next: abort, then the restore the message copies (`stash apply --index`).
    git('rebase', '--abort');
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'the abort did not bring the branch back');
    git('stash', 'apply', '--index', sha);
    keptMixed(said);
  });

  /**
   * Only a submodule's own change dirty: `git stash push` exits 0 and makes no entry (for
   * Modify in IT-RWR-005). Returns the tip and what undoes the submodule; the outer repository is picked when asked.
   */
  function dirtySubmodule(): { tip: string; undo: () => void } {
    const source = mkdtempSync(join(tmpdir(), 'ij-sub-'));
    const window = vscode.window as unknown as Window;
    const pick = window.showQuickPick;
    window.showQuickPick = async (items: readonly { description?: string }[]) => items.find((item) => !item.description?.endsWith('sub'));
    const undo = (): void => {
      window.showQuickPick = pick;
      rmSync(join(root(), 'sub'), { recursive: true, force: true });
      rmSync(join(root(), git('rev-parse', '--git-path', 'modules').trim()), { recursive: true, force: true });
      quietly('config', '--remove-section', 'submodule.sub');
      rmSync(source, { recursive: true, force: true });
    };
    execFileSync('git', ['init', '-q', '.'], { cwd: source });
    writeFileSync(join(source, 's.txt'), 's\n');
    execFileSync('git', ['add', 's.txt'], { cwd: source });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-m', 'sub'], { cwd: source });
    git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', '--', source, 'sub');
    git('commit', '-q', '--no-gpg-sign', '-m', 'add sub');
    writeFileSync(join(root(), 'sub', 's.txt'), 's\nchanged\n');
    return { tip: git('rev-parse', 'HEAD').trim(), undo };
  }
  /** Stash and Continue every time it is asked, up to five: the code before S1 asked for ever. */
  const fiveTimes = (): ((text: string, items: string[]) => string | undefined) => {
    let asked = 0;
    return (_text, items) => (asked++ < 5 ? items.find((item) => item === 'Stash and Continue' || item.startsWith('Drop')) : undefined);
  };
  const setNothingAside = (said: string[], title: string, tip: string): void => {
    assert.equal(said.filter((text) => text === `${title} needs a clean working tree.`).length, 1, `offered once: ${JSON.stringify(said)}`);
    assert.ok(said.includes(`Stash and Continue set nothing aside: git made no stash entry, as for changes inside a submodule. ${title.replace(/…$/, '')} was not started.`), JSON.stringify(said));
    assert.equal(existsSync(join(root(), git('rev-parse', '--git-path', 'rebase-merge').trim())), false, 'the rebase did not start');
    assert.equal(git('rev-parse', 'HEAD').trim(), tip, 'the history changed');
    assert.equal(git('stash', 'list').trim(), '', 'no stash entry');
    assert.equal(readFileSync(join(root(), 'sub', 's.txt'), 'utf8'), 's\nchanged\n', 'the submodule\'s change is where it was');
  };

  /**
   * git's rebase checks a clean tree with submodules left out, so Drop, Interactive
   * Rebase and Modify (git rebases) are not offered Stash and Continue for a submodule's own change: they run, and
   * the change stays where it was.
   */
  const ranPast = (said: string[], title: string): void => {
    assert.equal(said.some((text) => text === `${title} needs a clean working tree.`), false, `offered: ${JSON.stringify(said)}`);
    assert.equal(said.some((text) => /set nothing aside/.test(text)), false, JSON.stringify(said));
    assert.equal(git('stash', 'list').trim(), '', 'no stash entry');
    assert.equal(readFileSync(join(root(), 'sub', 's.txt'), 'utf8'), 's\nchanged\n', 'the submodule\'s change is where it was');
  };

  it('Drop Commits with only a submodule dirty drops, as git\'s rebase would, and leaves the submodule\'s change', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    const { undo } = dirtySubmodule();
    try {
      const said = await drive('gongjubao.dropCommits', [b], undefined, fiveTimes());
      console.log(`IT-RWR-062 B2 drop: ${JSON.stringify(said)}`);
      ranPast(said, 'Drop Commits');
      assert.deepEqual(subjects().slice(0, 2), ['add sub', 'A'], `the drop did not run: ${JSON.stringify(said)}`);
    } finally {
      undo();
    }
  });

  it('Interactive Rebase with only a submodule dirty runs the plan and leaves the submodule\'s change', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    const { tip, undo } = dirtySubmodule();
    try {
      const said = await rebaseWith(b, `drop ${b} B\npick ${tip} add sub\n`, fiveTimes());
      console.log(`IT-RWR-062 B2 rebase: ${JSON.stringify(said)}`);
      ranPast(said, 'Interactively Rebase from Here…');
      assert.deepEqual(subjects().slice(0, 2), ['add sub', 'A'], `the plan did not run: ${JSON.stringify(said)}`);
    } finally {
      undo();
    }
  });

  it('Edit Commit Message, not a rebase, with only a submodule dirty offers Stash and Continue once and says nothing was set aside', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    const { tip, undo } = dirtySubmodule();
    try {
      const said = await drive('gongjubao.editCommitMessage', [b], 'B reworded', fiveTimes());
      setNothingAside(said, 'Edit Commit Message…', tip);
    } finally {
      undo();
    }
  });

  /**
   * A staged submodule pointer, or a submodule replaced by a file, passes git's own
   * clean-tree check and then stops the rebase at its first pick (measured; the typechange case), and a
   * stash makes no entry for the pointer. So Drop and Interactive Rebase refuse it before anything starts.
   */
  const refusedPointer = (said: string[], title: string, tip: string): void => {
    assert.ok(said.includes(`${title} was not started: sub is a submodule whose pointer is staged or which a file replaced. A rebase would stop on it, and a stash cannot set it aside. Commit or unstage the submodule pointer first.`), JSON.stringify(said));
    assert.equal(said.some((text) => /clean working tree/.test(text)), false, `Stash and Continue was offered: ${JSON.stringify(said)}`);
    assert.equal(existsSync(join(root(), git('rev-parse', '--git-path', 'rebase-merge').trim())), false, 'the rebase did not start');
    assert.equal(git('rev-parse', 'HEAD').trim(), tip, 'the history changed');
    assert.equal(git('stash', 'list').trim(), '', 'no stash entry');
  };
  /** The submodule's change committed inside it, and its new pointer staged in the outer repository. */
  const stagePointer = (): void => {
    git('-C', join(root(), 'sub'), '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-am', 'sub moved');
    git('add', 'sub');
    assert.equal(git('status', '--porcelain', '--', 'sub'), 'M  sub\n');
  };

  it('Drop Commits with a staged submodule pointer refuses before the rebase starts, the pointer still staged', async () => {
    commit('a.txt', 'a1\n', 'A');
    const { undo } = dirtySubmodule();
    try {
      const c = commit('c.txt', 'c1\n', 'C');
      stagePointer();
      const said = await drive('gongjubao.dropCommits', [c], undefined, fiveTimes());
      console.log(`IT-RWR-062 B1 drop: ${JSON.stringify(said)}`);
      refusedPointer(said, 'Drop Commits', c);
      assert.equal(git('status', '--porcelain', '--', 'sub'), 'M  sub\n', 'the pointer is still staged');
    } finally {
      quietly('rebase', '--abort');
      undo();
    }
  });

  it('Interactive Rebase with a staged submodule pointer refuses before the rebase starts', async () => {
    commit('a.txt', 'a1\n', 'A');
    const { undo } = dirtySubmodule();
    try {
      const c = commit('c.txt', 'c1\n', 'C');
      stagePointer();
      const said = await rebaseWith(c, `drop ${c} C\n`, fiveTimes());
      console.log(`IT-RWR-062 B1 rebase: ${JSON.stringify(said)}`);
      refusedPointer(said, 'Interactively Rebase from Here', c);
      assert.equal(git('status', '--porcelain', '--', 'sub'), 'M  sub\n', 'the pointer is still staged');
    } finally {
      quietly('rebase', '--abort');
      undo();
    }
  });

  it('Drop Commits of a commit older than the submodule, with a file in its place, refuses before the rebase starts', async () => {
    commit('a.txt', 'a1\n', 'A');
    const x = commit('x.txt', 'x1\n', 'X');
    const { tip, undo } = dirtySubmodule();
    try {
      rmSync(join(root(), 'sub'), { recursive: true, force: true });
      writeFileSync(join(root(), 'sub'), 'file\n');
      assert.equal(git('status', '--porcelain', '--', 'sub'), ' T sub\n');
      const said = await drive('gongjubao.dropCommits', [x], undefined, fiveTimes());
      console.log(`IT-RWR-062 B1 typechange: ${JSON.stringify(said)}`);
      refusedPointer(said, 'Drop Commits', tip);
      assert.equal(file('sub'), 'file\n', 'the file is where it was');
    } finally {
      quietly('rebase', '--abort');
      undo();
    }
  });

  it('Drop Commits with submodule.recurse on counts a submodule\'s own change: offered once, nothing set aside, not started', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    const { tip, undo } = dirtySubmodule();
    git('config', 'submodule.recurse', 'true');
    try {
      const said = await drive('gongjubao.dropCommits', [b], undefined, fiveTimes());
      console.log(`IT-RWR-062 N1 recurse: ${JSON.stringify(said)}`);
      setNothingAside(said, 'Drop Commits', tip);
    } finally {
      quietly('config', '--unset', 'submodule.recurse');
      quietly('rebase', '--abort');
      undo();
    }
  });

  /** A pre-commit hook that appends to `path` and stages nothing, as a formatter that rewrites a file can. */
  const formattingHook = (path: string): void => {
    writeFileSync(join(root(), '.git', 'hooks', 'pre-commit'), `#!/bin/sh\necho formatted >> ${path}\n`);
    chmodSync(join(root(), '.git', 'hooks', 'pre-commit'), 0o755);
  };
  /** A(x.txt) B C D, D changing x.txt: a fold of B and C replays D over whatever the hook left in x.txt. */
  const hookedHistory = (): { b: string; c: string; tip: string } => {
    commit('x.txt', 'x1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    const c = commit('c.txt', 'c1\n', 'C');
    const tip = commit('x.txt', 'x2\n', 'D');
    formattingHook('x.txt');
    return { b, c, tip };
  };
  const notFinished = (said: string[], tip: string): void => {
    assert.equal(said.some((text) => /finished/.test(text)), false, `said it finished: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'refs/heads/work').trim(), tip, 'the branch moved');
    assert.equal(git('stash', 'list', '--format=%gs').split('\n').some((line) => /autostash/.test(line)), false, `git's own autostash entry: ${git('stash', 'list')}`);
    assert.equal(/^(UU|AA|DU|UD) /m.test(git('status', '--porcelain')), false, `a conflict was left: ${git('status', '--porcelain')}`);
    assert.match(file('x.txt'), /formatted/, 'the hook\'s change was lost');
  };

  it('Squash with rebase.autoStash and a hook that leaves a tracked change stops before the replay: no autostash entry, no conflict', async () => {
    const { b, c, tip } = hookedHistory();
    const said = await drive('gongjubao.squashCommits', [b, c], 'B and C', stashAndContinue);
    console.log(`IT-RWR-062 N2 hook: ${JSON.stringify({ said, status: git('status', '--porcelain'), stash: git('stash', 'list') })}`);
    notFinished(said, tip);
  });

  it('keeps the set-aside entry, and names it, when the rewrite stopped with HEAD detached', async () => {
    const { b, c, tip } = hookedHistory();
    write('b.txt', 'b1\nMY WORK\n');
    const said = await drive('gongjubao.squashCommits', [b, c], 'B and C', stashAndContinue);
    console.log(`IT-RWR-062 N3 detached: ${JSON.stringify({ said, status: git('status', '--porcelain'), stash: git('stash', 'list') })}`);
    offered(said, 'Squash Commits…');
    notFinished(said, tip);
    // git cannot check work out over the hook's change to x.txt, so HEAD is the detached fold: no pop onto it.
    assert.throws(() => git('symbolic-ref', '-q', 'HEAD'), Error, 'HEAD is on a branch, so this case does not test N3');
    assert.equal(file('b.txt'), 'b1\n', 'the set-aside work was popped onto the detached HEAD');
    assert.deepEqual(asideEntries(), ['On work: GongJuBao: set aside before Squash Commits'], git('stash', 'list'));
    const sha = git('rev-parse', 'refs/stash').trim();
    assert.ok(said.includes(`Squash Commits stopped with HEAD detached, so your changes set aside before it were not put back: they are in the stash ${sha.slice(0, 12)}. Check work out again, then restore them from that stash.`), JSON.stringify(said));
  });

  it('says the branch is gone, not to check it out again, when a hook renamed it during the rewrite', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    const c = commit('c.txt', 'c1\n', 'C');
    commit('d.txt', 'd1\n', 'D');
    write('b.txt', 'b1\nMY WORK\n');
    writeFileSync(join(root(), '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nunset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE\ngit branch -m work work2\n');
    chmodSync(join(root(), '.git', 'hooks', 'pre-commit'), 0o755);
    try {
      const said = await drive('gongjubao.squashCommits', [b, c], 'B and C', stashAndContinue);
      console.log(`IT-RWR-062 NB-f renamed: ${JSON.stringify(said)}`);
      const sha = git('rev-parse', 'refs/stash').trim();
      assert.ok(said.includes(`Squash Commits stopped with HEAD detached, and the branch work it started on no longer exists (renamed or deleted), so your changes set aside before it were not put back: they are in the stash ${sha.slice(0, 12)}. Check out the branch they belong on, then restore them from that stash.`), JSON.stringify(said));
      assert.equal(said.some((text) => /Check work out again/.test(text)), false, JSON.stringify(said));
    } finally {
      quietly('checkout', '-q', '--force', 'work2');
      quietly('branch', '-m', 'work2', 'work');
    }
  });

  it('names the rebase left in progress, and the way out, when a hook\'s untracked file stops the replay and its abort', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    const c = commit('c.txt', 'c1\n', 'C');
    const tip = commit('d.txt', 'd1\n', 'D');
    // The hook makes d.txt, which D adds: the pick of D refuses to overwrite it, and so does `rebase --abort`.
    writeFileSync(join(root(), '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho hook > d.txt\n');
    chmodSync(join(root(), '.git', 'hooks', 'pre-commit'), 0o755);
    try {
      const said = await drive('gongjubao.squashCommits', [b, c], 'B and C', stashAndContinue);
      console.log(`IT-RWR-062 N6 in progress: ${JSON.stringify(said)}`);
      assert.ok(existsSync(join(root(), git('rev-parse', '--git-path', 'rebase-merge').trim())), 'no rebase in progress, so this case does not test N6');
      assert.equal(git('rev-parse', 'refs/heads/work').trim(), tip, 'the branch moved');
      assert.ok(said.includes('Squash Commits stopped, and its rebase is still in progress: git could not abort it, so HEAD is still detached and work is where it was. Nothing was discarded. Continue or Abort the rebase from the header in Changes.'), JSON.stringify(said));
    } finally {
      rmSync(join(root(), 'd.txt'), { force: true });
      quietly('rebase', '--abort');
    }
  });
});

/**
 * Without the fix, one `checkout -- f.txt n.txt` for a selection
 * of a modified and an added file failed as a whole on the added one, so f.txt kept the commit's change, unstaged, into
 * the replay. With `rebase.autoStash` off the replay refused and HEAD stayed detached; on, it finished and the dropped
 * change came back as an uncommitted one.
 *
 * @covers REQ-RWR-051
 */
describe('IT-RWR-051 — Drop Selected Changes of a modified and an added file drops both, whatever rebase.autoStash says', function () {
  this.timeout(60_000);
  let start = '';
  beforeEach(async () => {
    await reset();
    start = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-b', 'work');
  });
  afterEach(() => {
    quietly('rebase', '--abort');
    quietly('checkout', '-q', '--force', 'main');
    quietly('branch', '-D', 'work');
    quietly('config', '--unset', 'rebase.autoStash');
    git('reset', '-q', '--hard', start);
    git('clean', '-fdq');
  });

  for (const autoStash of ['false', 'true']) {
    it(`restores the modified file, removes the added one and replays, with rebase.autoStash=${autoStash}`, async () => {
      commit('a.txt', 'a1\n', 'A');
      commit('f.txt', 'one\n', 'B');
      write('f.txt', 'two\n');
      write('n.txt', 'new\n');
      write('c.txt', 'c1\n');
      git('add', '--', 'f.txt', 'n.txt', 'c.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'C');
      const c = git('rev-parse', 'HEAD').trim();
      commit('d.txt', 'd1\n', 'D');
      git('config', 'rebase.autoStash', autoStash);
      const said = await drive('gongjubao.dropSelectedChanges', [c, 'f.txt', 'n.txt'], undefined, (_text, items) => items.find((item) => item === 'Drop Selected Changes'));
      console.log(`IT-RWR-051 N1 autoStash=${autoStash}: ${JSON.stringify({ said, status: git('status', '--porcelain') })}`);
      assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'work', `HEAD was left detached: ${JSON.stringify(said)}`);
      assert.deepEqual(subjects(), ['D', 'C', 'B']);
      assert.equal(git('show', 'HEAD~1:f.txt'), 'one\n', 'the change to f.txt is still in C');
      assert.equal(git('ls-tree', '--name-only', 'HEAD~1', '--', 'n.txt').trim(), '', 'n.txt is still in C');
      assert.equal(git('show', 'HEAD~1:c.txt'), 'c1\n', 'the change C keeps');
      assert.equal(git('status', '--porcelain').trim(), '', 'the dropped change is back in the working tree');
      assert.equal(file('f.txt'), 'one\n');
      assert.equal(existsSync(join(root(), 'n.txt')), false);
      assert.ok(said.includes(`Drop Selected Changes: 2 removed from ${c.slice(0, 8)}.`) || said.some((text) => text.startsWith(`Drop Selected Changes: 2 removed from ${c.slice(0, 8)}.`)), JSON.stringify(said));
    });
  }
});

/**
 * Without the fix, for one file or a mixed selection: after `reset -- <paths>`, `checkout -- <paths>` wrote the parent's version over an untracked or ignored
 * file or directory of the user's at a path the commit deleted, and said it finished; no commit, stash or blob kept it.
 * Now refused, naming the files, before anything runs. NB-a: a selected file that replaced a directory finishes again;
 * NB-b: a `clean` that fails goes back to the branch instead of leaving HEAD detached at the commit's parent.
 *
 * @covers REQ-RWR-051
 */
describe('IT-RWR-051 — Drop Selected Changes never writes over an untracked or ignored file, and finishes or goes back', function () {
  this.timeout(60_000);
  let start = '';
  beforeEach(async () => {
    await reset();
    start = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-b', 'work');
  });
  afterEach(() => {
    if (existsSync(join(root(), 'nd'))) chmodSync(join(root(), 'nd'), 0o755);
    quietly('rebase', '--abort');
    quietly('checkout', '-q', '--force', 'main');
    quietly('branch', '-D', 'work');
    git('reset', '-q', '--hard', start);
    // The user's files of the cases, ignored ones too, which `clean -fd` leaves.
    for (const path of ['g', 'g.log', 's', 'p', 'd', 'nd']) rmSync(join(root(), path), { recursive: true, force: true });
    git('clean', '-fdq');
  });
  const yes = (_text: string, items: string[]): string | undefined => items.find((item) => item === 'Drop Selected Changes');
  /** A commit of everything `change` did, `git add -A` (ignored files only by `force`). */
  const at = (subject: string, change: () => void, force: string[] = []): string => {
    change();
    git('add', '-A');
    if (force.length > 0) git('add', '-f', '--', ...force);
    git('commit', '-q', '--no-gpg-sign', '-m', subject);
    return git('rev-parse', 'HEAD').trim();
  };
  const gone = (path: string): void => rmSync(join(root(), path), { recursive: true, force: true });
  const ignoreLogs = (): void => write('.gitignore', '*.log\n');
  const fileToDir = (): void => { gone('g'); write('g/h', 'h\n'); };

  interface Row { name: string; a: () => void; force?: string[]; c: () => void; mine: Record<string, string>; select: string[] }
  const rows: Row[] = [
    { name: 'an untracked file at the path of a file the commit deleted (the form on main)', a: () => write('g', 'file\n'), c: () => gone('g'), mine: { g: 'my own g\n' }, select: ['g'] },
    { name: 'the same in a mixed selection with a file the commit added', a: () => write('g', 'file\n'), c: () => { gone('g'); write('n.txt', 'n\n'); }, mine: { g: 'my own g\n' }, select: ['g', 'n.txt'] },
    { name: 'an untracked directory at the path of a file the commit deleted', a: () => write('g', 'file\n'), c: () => gone('g'), mine: { 'g/mine': 'mine\n', 'g/deep/mine2': 'mine\n' }, select: ['g'] },
    { name: 'the same in a mixed selection', a: () => write('g', 'file\n'), c: () => { gone('g'); write('n.txt', 'n\n'); }, mine: { 'g/mine': 'mine\n' }, select: ['g', 'n.txt'] },
    { name: 'an ignored file in a directory at the path of a file the commit deleted', a: () => { write('g', 'file\n'); ignoreLogs(); }, c: () => gone('g'), mine: { 'g/mine.log': 'mine\n' }, select: ['g'] },
    { name: 'the same in a mixed selection', a: () => { write('g', 'file\n'); ignoreLogs(); }, c: () => { gone('g'); write('n.txt', 'n\n'); }, mine: { 'g/mine.log': 'mine\n' }, select: ['g', 'n.txt'] },
    { name: 'an ignored file at the path of a file the commit deleted', a: () => { write('g.log', 'file\n'); ignoreLogs(); }, force: ['g.log'], c: () => gone('g.log'), mine: { 'g.log': 'my own log\n' }, select: ['g.log'] },
    { name: 'an untracked file in the directory that replaced a file (file to directory, the file selected)', a: () => write('g', 'file\n'), c: fileToDir, mine: { 'g/mine': 'mine\n' }, select: ['g'] },
    { name: 'the same with the file and the directory\'s file selected', a: () => write('g', 'file\n'), c: fileToDir, mine: { 'g/mine': 'mine\n' }, select: ['g', 'g/h'] },
    { name: 'an ignored file in the directory that replaced a file', a: () => { write('g', 'file\n'); ignoreLogs(); }, c: fileToDir, mine: { 'g/mine.log': 'mine\n' }, select: ['g'] },
    { name: 'an untracked file in the directory that replaced a symlink (symlink to directory)', a: () => symlinkSync('a.txt', join(root(), 's')), c: () => { gone('s'); write('s/y', 'y\n'); }, mine: { 's/mine': 'mine\n' }, select: ['s', 's/y'] },
    { name: 'an untracked file where the checkout of a deleted file needs its directory', a: () => write('p/q', 'q\n'), c: () => gone('p'), mine: { p: 'my own p\n' }, select: ['p/q'] },
  ];
  for (const row of rows) {
    it(`refuses, naming them, before anything runs: ${row.name}`, async () => {
      at('A', () => { write('a.txt', 'a1\n'); row.a(); }, row.force);
      const c = at('C', () => { write('c.txt', 'c1\n'); row.c(); });
      const tip = at('D', () => write('d.txt', 'd1\n'));
      for (const [path, content] of Object.entries(row.mine)) write(path, content);
      const said = await drive('gongjubao.dropSelectedChanges', [c, ...row.select], undefined, yes);
      console.log(`IT-RWR-051 B1 ${row.name}: ${JSON.stringify(said)}`);
      for (const [path, content] of Object.entries(row.mine)) assert.equal(lstatSync(join(root(), path), { throwIfNoEntry: false })?.isFile() ? file(path) : 'GONE', content, `the user's ${path}`);
      assert.equal(git('rev-parse', 'HEAD').trim(), tip, `the history was rewritten: ${JSON.stringify(said)}`);
      assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'work');
      const named = said.find((text) => text.startsWith('Drop Selected Changes was not started: untracked or ignored files that no commit keeps are where it would write or remove the commit\'s files: '));
      assert.ok(named, JSON.stringify(said));
      assert.equal(said.some((text) => /Remove \d+ file/.test(text)), false, `asked to confirm first: ${JSON.stringify(said)}`);
    });
  }

  it('refuses when the commit replaced a file by a submodule whose checkout holds the user\'s file', async () => {
    const source = mkdtempSync(join(tmpdir(), 'ij-sub-'));
    const window = vscode.window as unknown as Window;
    const pick = window.showQuickPick;
    window.showQuickPick = async (items: readonly { description?: string }[]) => items.find((item) => !item.description?.endsWith('sub'));
    try {
      execFileSync('git', ['init', '-q', '.'], { cwd: source });
      writeFileSync(join(source, 's.txt'), 's\n');
      execFileSync('git', ['add', 's.txt'], { cwd: source });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-m', 'sub'], { cwd: source });
      at('A', () => { write('a.txt', 'a1\n'); write('sub', 'file\n'); });
      git('rm', '-q', '--', 'sub');
      git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', '--', source, 'sub');
      const c = at('C', () => write('c.txt', 'c1\n'));
      const tip = at('D', () => write('d.txt', 'd1\n'));
      write('sub/mine', 'mine\n');
      const said = await drive('gongjubao.dropSelectedChanges', [c, 'sub'], undefined, yes);
      console.log(`IT-RWR-051 B1 file to submodule: ${JSON.stringify(said)}`);
      assert.equal(existsSync(join(root(), 'sub', 'mine')) ? file('sub/mine') : 'GONE', 'mine\n');
      assert.equal(git('rev-parse', 'HEAD').trim(), tip, `the history was rewritten: ${JSON.stringify(said)}`);
      assert.ok(said.includes('Drop Selected Changes was not started: sub is the checkout of a repository of its own (a submodule), and it would write the commit\'s files over it. Move it out of the way first.'), JSON.stringify(said));
    } finally {
      window.showQuickPick = pick;
      quietly('checkout', '-q', '--force', 'main');
      rmSync(join(root(), 'sub'), { recursive: true, force: true });
      rmSync(join(root(), git('rev-parse', '--git-path', 'modules').trim()), { recursive: true, force: true });
      quietly('config', '--remove-section', 'submodule.sub');
      rmSync(source, { recursive: true, force: true });
    }
  });

  it('Extract Selected Changes refuses too, rather than commit the user\'s untracked file', async () => {
    at('A', () => { write('a.txt', 'a1\n'); write('g', 'file\n'); });
    const c = at('C', () => { write('c.txt', 'c1\n'); gone('g'); });
    const tip = at('D', () => write('d.txt', 'd1\n'));
    write('g/mine', 'mine\n');
    const said = await drive('gongjubao.extractSelectedChanges', [c, 'g'], 'C extracted', yes);
    console.log(`IT-RWR-051 B1 extract: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'HEAD').trim(), tip, `the history was rewritten: ${JSON.stringify(said)}`);
    assert.equal(git('ls-files', '--', 'g').trim(), '', 'the user\'s file was committed');
    assert.equal(file('g/mine'), 'mine\n');
    assert.ok(said.includes('Extract Selected Changes to Separate Commit was not started: untracked or ignored files that no commit keeps are where it would write or remove the commit\'s files: g/. Move them out of the way first.'), JSON.stringify(said));
  });

  for (const [what, replace] of [['a file', () => write('p', 'file\n')], ['a symlink', () => symlinkSync('a.txt', join(root(), 'p'))]] as const) {
    it(`finishes when only the file of a commit that replaced a directory by ${what} is selected (NB-a)`, async () => {
      at('A', () => { write('a.txt', 'a1\n'); write('p/q', 'q\n'); });
      const c = at('C', () => { write('c.txt', 'c1\n'); gone('p'); replace(); });
      at('D', () => write('d.txt', 'd1\n'));
      const said = await drive('gongjubao.dropSelectedChanges', [c, 'p'], undefined, yes);
      console.log(`IT-RWR-051 NB-a ${what}: ${JSON.stringify({ said, status: git('status', '--porcelain') })}`);
      assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'work', `HEAD was left detached: ${JSON.stringify(said)}`);
      assert.ok(said.includes(`Remove 2 files' changes from ${c.slice(0, 8)}? This rewrites the commit. Besides the selected files, this removes the commit's changes to p/q, under a selected path.`), JSON.stringify(said));
      assert.ok(said.some((text) => text.startsWith(`Drop Selected Changes: 2 removed from ${c.slice(0, 8)} (p/q, under a selected path).`)), JSON.stringify(said));
      assert.deepEqual(subjects(), ['D', 'C', 'A']);
      // Dropping the file drops the deletion that made room for it, as selecting both always did.
      assert.equal(git('show', 'HEAD~1:p/q'), 'q\n');
      assert.equal(git('show', 'HEAD~1:c.txt'), 'c1\n', 'the change C keeps');
      assert.equal(git('status', '--porcelain').trim(), '');
      assert.equal(file('p/q'), 'q\n');
    });
  }

  it('goes back to the branch, with nothing changed, when its clean cannot remove the added file (NB-b)', async () => {
    at('A', () => write('a.txt', 'a1\n'));
    const c = at('C', () => { write('c.txt', 'c1\n'); write('nd/x.txt', 'x\n'); });
    const tip = at('D', () => write('d.txt', 'd1\n'));
    chmodSync(join(root(), 'nd'), 0o555);
    const said = await drive('gongjubao.dropSelectedChanges', [c, 'nd/x.txt'], undefined, yes);
    chmodSync(join(root(), 'nd'), 0o755);
    console.log(`IT-RWR-051 NB-b: ${JSON.stringify({ said, status: git('status', '--porcelain') })}`);
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'work', `HEAD was left detached: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'HEAD').trim(), tip, 'the branch moved');
    assert.equal(git('status', '--porcelain').trim(), '', 'the working tree was left half rewritten');
    assert.ok(said.some((text) => /^Drop Selected Changes stopped: .*nd\/x\.txt: Permission denied/.test(text)), JSON.stringify(said));
    assert.equal(said.some((text) => /still detached/.test(text)), false, JSON.stringify(said));
  });
});

/**
 * Without the fix, the restore that puts the commit back after a step failed before the replay ran
 * `reset --hard <commit>`, which wrote over every tracked file that differed from it: a file the user saved while a slow
 * pre-commit hook ran, a hook's own edit, an `--assume-unchanged` file's local edit; no object kept them. It now writes
 * only the plan's own paths, and only once nothing else changed. B3 (shipped behaviour): a selected file flagged
 * `--assume-unchanged` or `--skip-worktree` hides its local edit from git; Drop Selected Changes wrote over it and Extract
 * committed it. Item 3: what is in the way is looked for again right before the first step, after the confirmation.
 * Item 6: an empty directory, and for Extract an ignored file under its path, are not in the way.
 *
 * @covers REQ-RWR-050
 * @covers REQ-RWR-051
 */
describe('IT-RWR-051 — Drop and Extract Selected Changes keep a change they do not own, and every hidden edit', function () {
  this.timeout(60_000);
  let start = '';
  const hook = (): string => join(root(), '.git', 'hooks', 'pre-commit');
  beforeEach(async () => {
    await reset();
    start = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-b', 'work');
  });
  afterEach(() => {
    rmSync(hook(), { force: true });
    if (existsSync(join(root(), 'nd'))) chmodSync(join(root(), 'nd'), 0o755);
    // One flag per call: `update-index --no-assume-unchanged --no-skip-worktree` applies only the last (git 2.56).
    for (const path of ['a.txt', 'f.txt']) for (const flag of ['--no-assume-unchanged', '--no-skip-worktree']) quietly('update-index', flag, '--', path);
    quietly('rebase', '--abort');
    quietly('checkout', '-q', '--force', 'main');
    quietly('branch', '-D', 'work');
    git('reset', '-q', '--hard', start);
    for (const path of ['g', 'nd', 'sub']) rmSync(join(root(), path), { recursive: true, force: true });
    git('clean', '-fdq');
  });
  const yes = (_text: string, items: string[]): string | undefined => items.find((item) => item === 'Drop Selected Changes');
  const at = (subject: string, change: () => void): string => {
    change();
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', subject);
    return git('rev-parse', 'HEAD').trim();
  };
  const gone = (path: string): void => rmSync(join(root(), path), { recursive: true, force: true });
  /** A B C D E: C changes f.txt and adds n.txt, E changes both again, so the way back refuses over the half-done tree. */
  const history = (): string => {
    at('A', () => write('a.txt', 'a1\n'));
    at('B', () => write('f.txt', '1\n'));
    const c = at('C', () => { write('c.txt', 'c1\n'); write('f.txt', '2\n'); write('n.txt', 'n\n'); });
    at('D', () => write('d.txt', 'd1\n'));
    at('E', () => { write('f.txt', '3\n'); write('n.txt', 'n3\n'); });
    return c;
  };

  /** A pre-commit hook that runs `body` (what a user does while a slow hook runs, without the wait) and fails. */
  const failingHook = (body: string): void => {
    writeFileSync(hook(), `#!/bin/sh\n${body}\necho "lint failed" >&2\nexit 1\n`);
    chmodSync(hook(), 0o755);
  };
  const stranded = (said: string[], c: string, files: string): boolean => said.some((text) => text.startsWith(`Drop Selected Changes stopped, and HEAD is still detached at ${c.slice(0, 8)}: could not check work out again (`)
    && text.endsWith(`), and putting ${c.slice(0, 8)}'s files back would write over what changed while it ran: ${files}. Nothing was discarded; work is where it was, and your files are as the stop left them, now unstaged. The selected files now hold the version before ${c.slice(0, 8)}, as far as the drop got, so committing everything here would commit the drop. To go back, click the commit in the status bar and choose work, once your files are as you want them.`));

  it('drop: keeps the edit a failing pre-commit hook made to a file the plan never names, and stops at the commit, saying why and the way back', async () => {
    const c = history();
    const tip = git('rev-parse', 'HEAD').trim();
    failingHook('echo "saved while the hook ran" >> a.txt');
    const said = await drive('gongjubao.dropSelectedChanges', [c, 'f.txt'], undefined, yes);
    console.log(`IT-RWR-051 B2 drop: ${JSON.stringify({ said, status: git('status', '--porcelain') })}`);
    assert.equal(file('a.txt'), 'a1\nsaved while the hook ran\n', `the edit to a.txt is gone: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'refs/heads/work').trim(), tip, 'the branch moved');
    // Review 3's recommendation: the mixed reset still runs, so HEAD is at the commit and nothing is left staged.
    assert.equal(git('rev-parse', 'HEAD').trim(), c);
    assert.ok(stranded(said, c, 'a.txt'), JSON.stringify(said));
  });

  it('extract: keeps the edit a failing pre-commit hook made to a file the plan never names, and goes back to the branch', async () => {
    const c = history();
    const tip = git('rev-parse', 'HEAD').trim();
    failingHook('echo "saved while the hook ran" >> a.txt');
    const said = await drive('gongjubao.extractSelectedChanges', [c, 'n.txt'], 'C extracted', yes);
    console.log(`IT-RWR-051 B2 extract: ${JSON.stringify({ said, status: git('status', '--porcelain') })}`);
    assert.equal(file('a.txt'), 'a1\nsaved while the hook ran\n', `the edit to a.txt is gone: ${JSON.stringify(said)}`);
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'work', `HEAD was left detached: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'HEAD').trim(), tip, 'the branch moved');
    assert.equal(git('status', '--porcelain').trim(), 'M a.txt');
    assert.ok(said.includes('Extract Selected Changes to Separate Commit stopped: lint failed.'), JSON.stringify(said));
    assert.equal(said.some((text) => /still detached/.test(text)), false, JSON.stringify(said));
  });

  it('drop: stops, unstaging nothing, when the index outside the selection changed while it ran', async () => {
    const c = history();
    failingHook('echo "staged while the hook ran" >> a.txt\nunset GIT_DIR GIT_INDEX_FILE GIT_WORK_TREE\ngit add a.txt');
    const said = await drive('gongjubao.dropSelectedChanges', [c, 'f.txt'], undefined, yes);
    console.log(`IT-RWR-051 B2 index: ${JSON.stringify({ said, status: git('status', '--porcelain') })}`);
    assert.equal(git('show', ':a.txt'), 'a1\nstaged while the hook ran\n', 'the staged edit was unstaged');
    assert.notEqual(git('rev-parse', 'HEAD').trim(), c, 'the reset ran');
    assert.ok(said.some((text) => text.includes(`and putting ${c.slice(0, 8)} back would unstage what was staged while it ran: a.txt. Nothing was discarded`)), JSON.stringify(said));
  });

  it('drop: keeps an executable bit set on a selected file while it ran', async () => {
    const c = history();
    failingHook('chmod 755 f.txt');
    const said = await drive('gongjubao.dropSelectedChanges', [c, 'f.txt'], undefined, yes);
    console.log(`IT-RWR-051 B2 mode: ${JSON.stringify({ said, status: git('status', '--porcelain') })}`);
    assert.equal(lstatSync(join(root(), 'f.txt')).mode & 0o100, 0o100, `the executable bit is gone: ${JSON.stringify(said)}`);
    assert.ok(stranded(said, c, 'f.txt'), JSON.stringify(said));
  });

  /** A, B (`b`), C (`c`, adds keep.txt), E (changes keep.txt, so the way back refuses over the plan's staged keep.txt). */
  const shaped = (b: () => void, c: () => void): string => {
    at('A', () => { write('a.txt', 'a1\n'); write('.gitignore', '*.log\n'); });
    at('B', b);
    const commit = at('C', () => { write('keep.txt', 'keep\n'); c(); });
    at('E', () => write('keep.txt', 'keep3\n'));
    return commit;
  };
  for (const [shape, link, mine] of [['a file', false, 'p/mine.txt'], ['a symlink', true, 'p/mine.log']] as const) {
    it(`drop: keeps a file saved in the directory it put back, where the commit replaced the directory by ${shape}`, async () => {
      const c = shaped(() => write('p/q', 'q\n'), () => { gone('p'); if (link) symlinkSync('a.txt', join(root(), 'p')); else write('p', 'file p\n'); });
      failingHook(`echo notes > ${mine}`);
      const said = await drive('gongjubao.dropSelectedChanges', [c, 'p'], undefined, yes);
      console.log(`IT-RWR-051 B2 dir to ${shape}: ${JSON.stringify({ said, status: git('status', '--porcelain', '--ignored') })}`);
      assert.equal(existsSync(join(root(), mine)) ? file(mine) : 'GONE', 'notes\n', `the user's ${mine}: ${JSON.stringify(said)}`);
      assert.ok(stranded(said, c, mine), JSON.stringify(said));
    });
  }

  it('drop: puts the commit back and goes back to the branch where the commit replaced a file by a directory, nothing done while it ran', async () => {
    const c = shaped(() => write('g', 'file g\n'), () => { gone('g'); write('g/h', 'h\n'); });
    const tip = git('rev-parse', 'HEAD').trim();
    failingHook('true');
    const said = await drive('gongjubao.dropSelectedChanges', [c, 'g'], undefined, yes);
    console.log(`IT-RWR-051 FTD0: ${JSON.stringify({ said, status: git('status', '--porcelain') })}`);
    assert.equal(git('symbolic-ref', '-q', '--short', 'HEAD').trim(), 'work', `HEAD was left at the commit: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'HEAD').trim(), tip, 'the branch moved');
    assert.equal(file('g/h'), 'h\n');
    assert.equal(git('status', '--porcelain').trim(), '');
  });

  it('drop: stops at the restore step that failed, naming it, and runs nothing after it', async () => {
    at('A', () => write('a.txt', 'a1\n'));
    at('B', () => { write('f.txt', '1\n'); write('nd/g', 'g\n'); write('nd/k', 'k\n'); });
    const c = at('C', () => { write('c.txt', 'c1\n'); write('f.txt', '2\n'); gone('nd/g'); });
    at('D', () => write('d.txt', 'd1\n'));
    // E changes c.txt, which the plan stages from C, so the way back refuses.
    const tip = at('E', () => { write('f.txt', '3\n'); write('c.txt', 'c3\n'); });
    failingHook('chmod 555 nd');
    const said = await drive('gongjubao.dropSelectedChanges', [c, 'nd/g', 'f.txt'], undefined, yes);
    chmodSync(join(root(), 'nd'), 0o755);
    console.log(`IT-RWR-051 STEPFAIL: ${JSON.stringify({ said, status: git('status', '--porcelain') })}`);
    assert.equal(git('rev-parse', 'refs/heads/work').trim(), tip, 'the branch moved');
    // The mixed reset ran, the clean failed, and the checkout after it did not run: f.txt still holds B's version.
    assert.equal(git('rev-parse', 'HEAD').trim(), c);
    assert.equal(file('nd/g'), 'g\n');
    assert.equal(file('f.txt'), '1\n');
    const short = c.slice(0, 8);
    assert.ok(said.some((text) => text.startsWith(`Drop Selected Changes stopped, and HEAD is still detached: could not check work out again (`)
      && text.includes(`), and putting ${short} back stopped at git clean (`)
      && text.endsWith(`). work is where it was, and nothing outside the selected files was written. The selected files the restore did not reach still hold the version before ${short}, so committing everything here would commit that part of the drop. To go back, click the commit in the status bar and choose work, once your files are as you want them.`)), JSON.stringify(said));
  });

  it('drop on a root commit: names the temporary branch it stops on, and that it can be deleted after going back', async () => {
    git('checkout', '-q', '--orphan', 'lone');
    git('rm', '-rqf', '--', '.');
    try {
      const c = at('C', () => { write('c.txt', 'c1\n'); write('keep.txt', 'keep\n'); write('n.txt', 'n\n'); });
      at('D', () => write('d.txt', 'd1\n'));
      at('E', () => write('keep.txt', 'keep3\n'));
      failingHook('echo "saved while the hook ran" >> c.txt');
      const said = await drive('gongjubao.dropSelectedChanges', [c, 'n.txt'], undefined, yes);
      console.log(`IT-RWR-051 ORPH1: ${JSON.stringify({ said, status: git('status', '--porcelain') })}`);
      const short = c.slice(0, 8);
      const temporary = `gongjubao-partial-${short}`;
      assert.equal(git('symbolic-ref', '-q', '--short', 'HEAD').trim(), temporary);
      assert.equal(file('c.txt'), 'c1\nsaved while the hook ran\n');
      assert.ok(said.includes(`Drop Selected Changes stopped, and HEAD is on the temporary branch ${temporary} at ${short}: could not check lone out again (Aborting), and putting ${short}'s files back would write over what changed while it ran: c.txt. Nothing was discarded; lone is where it was, and your files are as the stop left them, now unstaged. The selected files now hold the version before ${short}, as far as the drop got, so committing everything here would commit the drop. To go back, click the commit in the status bar and choose lone, once your files are as you want them; then the branch ${temporary} can be deleted.`), JSON.stringify(said));
    } finally {
      quietly('checkout', '-q', '--force', 'main');
      for (const branch of git('for-each-ref', '--format=%(refname:short)', 'refs/heads/lone', 'refs/heads/gongjubao-partial-*').split('\n').filter(Boolean)) quietly('branch', '-D', branch);
    }
  });

  /** The submodule `sub` of a fresh source repository at S1 (and S2), added in B (or a file `sub` in B, `fileInB`). */
  const submoduled = async (c: (source: string) => void, body: (commit: string) => Promise<void>, fileInB = false): Promise<void> => {
    const source = mkdtempSync(join(tmpdir(), 'ij-sub-'));
    const window = vscode.window as unknown as Window;
    const pick = window.showQuickPick;
    window.showQuickPick = async (items: readonly { description?: string }[]) => items.find((item) => !item.description?.endsWith('sub'));
    const run = (...args: string[]): void => { execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: source }); };
    try {
      run('init', '-q', '.');
      writeFileSync(join(source, 's.txt'), 's1\n');
      run('add', 's.txt');
      run('commit', '-q', '--no-gpg-sign', '-m', 'S1');
      writeFileSync(join(source, 's.txt'), 's2\n');
      run('commit', '-q', '--no-gpg-sign', '-am', 'S2');
      const commit = shaped(() => {
        if (fileInB) return write('sub', 'file sub\n');
        git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', '--', source, 'sub');
        execFileSync('git', ['checkout', '-q', 'HEAD~1'], { cwd: join(root(), 'sub') });
      }, () => c(source));
      await body(commit);
    } finally {
      window.showQuickPick = pick;
      quietly('config', '--unset', 'submodule.recurse');
      quietly('checkout', '-q', '--force', 'main');
      rmSync(join(root(), 'sub'), { recursive: true, force: true });
      rmSync(join(root(), git('rev-parse', '--git-path', 'modules').trim()), { recursive: true, force: true });
      quietly('config', '--remove-section', 'submodule.sub');
      rmSync(source, { recursive: true, force: true });
    }
  };
  for (const [shape, change] of [
    ['replaced the submodule by a file', () => { git('rm', '-q', '-f', '--', 'sub'); write('sub', 'file sub\n'); }],
    ['deleted the submodule', () => { git('rm', '-q', '-f', '--', 'sub'); }],
  ] as const) {
    it(`drop: keeps a file saved in the submodule's directory it put back, where the commit ${shape}`, async () => {
      await submoduled(change, async (c) => {
        failingHook('echo notes > sub/mine.txt');
        const said = await drive('gongjubao.dropSelectedChanges', [c, 'sub'], undefined, yes);
        console.log(`IT-RWR-051 B2 sub ${shape}: ${JSON.stringify({ said, status: git('status', '--porcelain', '--ignored') })}`);
        assert.equal(existsSync(join(root(), 'sub', 'mine.txt')) ? file('sub/mine.txt') : 'GONE', 'notes\n', `the user's sub/mine.txt: ${JSON.stringify(said)}`);
        assert.ok(stranded(said, c, 'sub'), JSON.stringify(said));
      });
    });
  }

  it('drop: puts the commit back and goes back to the branch where the commit replaced a file by a submodule, nothing done while it ran', async () => {
    await submoduled((source) => {
      git('rm', '-q', '--', 'sub');
      git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', '--', source, 'sub');
    }, async (c) => {
      const tip = git('rev-parse', 'HEAD').trim();
      // Not checked out (an empty directory), or the drop refuses to write the file over the submodule's checkout.
      git('submodule', '--quiet', 'deinit', '-f', '--', 'sub');
      failingHook('true');
      const said = await drive('gongjubao.dropSelectedChanges', [c, 'sub'], undefined, yes);
      console.log(`IT-RWR-051 FTD0 sub: ${JSON.stringify({ said, status: git('status', '--porcelain') })}`);
      assert.equal(git('symbolic-ref', '-q', '--short', 'HEAD').trim(), 'work', `HEAD was left at the commit: ${JSON.stringify(said)}`);
      assert.equal(git('rev-parse', 'HEAD').trim(), tip, 'the branch moved');
    }, true);
  });

  it('drop: keeps an edit made inside a submodule the commit moved, with submodule.recurse on', async () => {
    await submoduled((source) => {
      execFileSync('git', ['checkout', '-q', execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim()], { cwd: join(root(), 'sub') });
      git('add', 'sub');
    }, async (c) => {
      git('config', 'submodule.recurse', 'true');
      failingHook('echo "my uncommitted work" >> sub/s.txt');
      const said = await drive('gongjubao.dropSelectedChanges', [c, 'sub'], undefined, yes);
      console.log(`IT-RWR-051 B2 subrec: ${JSON.stringify({ said, status: git('status', '--porcelain') })}`);
      assert.ok(readFileSync(join(root(), 'sub', 's.txt'), 'utf8').includes('my uncommitted work'), `the edit inside sub is gone: ${JSON.stringify(said)}`);
    });
  });

  it('keeps an --assume-unchanged file\'s local edit when it puts the commit back after its clean failed', async () => {
    at('A', () => write('a.txt', 'a1\n'));
    const c = at('C', () => { write('c.txt', 'c1\n'); write('nd/x.txt', 'x\n'); });
    const tip = at('D', () => write('d.txt', 'd1\n'));
    git('update-index', '--assume-unchanged', '--', 'a.txt');
    write('a.txt', 'a1\nmy local edit\n');
    chmodSync(join(root(), 'nd'), 0o555);
    const said = await drive('gongjubao.dropSelectedChanges', [c, 'nd/x.txt'], undefined, yes);
    chmodSync(join(root(), 'nd'), 0o755);
    console.log(`IT-RWR-051 B2 assume-unchanged: ${JSON.stringify({ said, status: git('status', '--porcelain') })}`);
    assert.equal(file('a.txt'), 'a1\nmy local edit\n', `the assume-unchanged edit is gone: ${JSON.stringify(said)}`);
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'work', `HEAD was left detached: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'HEAD').trim(), tip, 'the branch moved');
    assert.equal(file('nd/x.txt'), 'x\n');
  });

  for (const flag of ['--assume-unchanged', '--skip-worktree']) {
    for (const op of ['drop', 'extract'] as const) {
      it(`${op}: refuses, naming it, a selected file flagged ${flag} with a local edit (shipped behaviour)`, async () => {
        // No later commit touches f.txt, so the pivot's checkout leaves it alone and the drop's own checkout meets it.
        at('A', () => write('a.txt', 'a1\n'));
        at('B', () => write('f.txt', '1\n'));
        const c = at('C', () => { write('c.txt', 'c1\n'); write('f.txt', '2\n'); write('n.txt', 'n\n'); });
        const tip = at('D', () => write('d.txt', 'd1\n'));
        git('update-index', flag, '--', 'f.txt');
        write('f.txt', '2\nmy local edit\n');
        const said = op === 'drop'
          ? await drive('gongjubao.dropSelectedChanges', [c, 'f.txt'], undefined, yes)
          : await drive('gongjubao.extractSelectedChanges', [c, 'f.txt'], 'C extracted', yes);
        console.log(`IT-RWR-051 B3 ${op} ${flag}: ${JSON.stringify(said)}`);
        assert.equal(file('f.txt'), '2\nmy local edit\n', `the hidden edit is gone: ${JSON.stringify(said)}`);
        assert.equal(git('rev-parse', 'HEAD').trim(), tip, `the history was rewritten: ${JSON.stringify(said)}`);
        assert.equal(git('log', '-S', 'my local edit', '--format=%s', '--all').trim(), '', 'the hidden edit was committed');
        const title = op === 'drop' ? 'Drop Selected Changes' : 'Extract Selected Changes to Separate Commit';
        assert.ok(said.includes(`${title} was not started: git does not show local changes to f.txt (marked assume-unchanged or skip-worktree, or outside the sparse checkout), and it would write over them or commit them. Clear the flag first (git update-index --no-assume-unchanged or --no-skip-worktree), or widen the sparse checkout.`), JSON.stringify(said));
      });
    }
  }

  it('refuses a commit that replaced a submodule by a file when a later one made it a submodule again, whose checkout holds the user\'s file (item 4)', async () => {
    const source = mkdtempSync(join(tmpdir(), 'ij-sub-'));
    const window = vscode.window as unknown as Window;
    const pick = window.showQuickPick;
    window.showQuickPick = async (items: readonly { description?: string }[]) => items.find((item) => !item.description?.endsWith('sub'));
    const addSub = (): void => { git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', '--force', '--', source, 'sub'); };
    try {
      execFileSync('git', ['init', '-q', '.'], { cwd: source });
      writeFileSync(join(source, 's.txt'), 's\n');
      execFileSync('git', ['add', 's.txt'], { cwd: source });
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '-m', 'sub'], { cwd: source });
      at('A', () => write('a.txt', 'a1\n'));
      addSub();
      at('B', () => write('b.txt', 'b1\n'));
      git('rm', '-q', '--', 'sub');
      const c = at('C', () => { write('c.txt', 'c1\n'); write('sub', 'file\n'); });
      gone('sub');
      git('add', '-A');
      addSub();
      const tip = at('D', () => write('d.txt', 'd1\n'));
      write('sub/mine', 'mine\n');
      const said = await drive('gongjubao.dropSelectedChanges', [c, 'sub'], undefined, (_text, items) => items.find((item) => item === 'Drop Selected Changes' || item === 'Stash and Continue'));
      console.log(`IT-RWR-051 item 4 submodule to file: ${JSON.stringify(said)}`);
      assert.equal(existsSync(join(root(), 'sub', 'mine')) ? file('sub/mine') : 'GONE', 'mine\n');
      assert.equal(git('rev-parse', 'refs/heads/work').trim(), tip, `the history was rewritten: ${JSON.stringify(said)}`);
      assert.ok(said.includes('Drop Selected Changes was not started: sub is the checkout of a repository of its own (a submodule), and it would write the commit\'s files over it. Move it out of the way first.'), JSON.stringify(said));
    } finally {
      window.showQuickPick = pick;
      quietly('checkout', '-q', '--force', 'main');
      rmSync(join(root(), 'sub'), { recursive: true, force: true });
      rmSync(join(root(), git('rev-parse', '--git-path', 'modules').trim()), { recursive: true, force: true });
      quietly('config', '--remove-section', 'submodule.sub');
      rmSync(source, { recursive: true, force: true });
    }
  });

  it('refuses a file of the user\'s made at the path while the confirmation was open (item 3)', async () => {
    at('A', () => { write('a.txt', 'a1\n'); write('g', 'file\n'); });
    const c = at('C', () => { write('c.txt', 'c1\n'); gone('g'); });
    const tip = at('D', () => write('d.txt', 'd1\n'));
    const said = await drive('gongjubao.dropSelectedChanges', [c, 'g'], undefined, (text, items) => {
      if (/^Remove 1 file's changes/.test(text)) write('g', 'my own g\n');
      return yes(text, items);
    });
    console.log(`IT-RWR-051 item 3: ${JSON.stringify(said)}`);
    assert.equal(file('g'), 'my own g\n', `the user's g was written over: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'HEAD').trim(), tip, 'the history was rewritten');
    assert.ok(said.includes('Drop Selected Changes was not started: untracked or ignored files that no commit keeps are where it would write or remove the commit\'s files: g. Move them out of the way first.'), JSON.stringify(said));
  });

  it('is not refused by an empty directory at the path of a file the commit deleted, and finishes (item 6)', async () => {
    at('A', () => { write('a.txt', 'a1\n'); write('g', 'file\n'); });
    const c = at('C', () => { write('c.txt', 'c1\n'); gone('g'); });
    at('D', () => write('d.txt', 'd1\n'));
    mkdirSync(join(root(), 'g'));
    const said = await drive('gongjubao.dropSelectedChanges', [c, 'g'], undefined, yes);
    console.log(`IT-RWR-051 item 6 empty: ${JSON.stringify(said)}`);
    assert.ok(said.some((text) => text.startsWith(`Drop Selected Changes: 1 removed from ${c.slice(0, 8)}.`)), JSON.stringify(said));
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'work');
    assert.equal(file('g'), 'file\n');
    assert.equal(git('show', 'HEAD~1:g'), 'file\n', 'C still deletes g');
  });

  it('Extract is not refused by an ignored file in the directory that replaced the selected file, and leaves it out (item 6)', async () => {
    at('A', () => { write('a.txt', 'a1\n'); write('g', 'file\n'); write('.gitignore', '*.log\n'); });
    const c = at('C', () => { write('c.txt', 'c1\n'); gone('g'); write('g/h', 'h\n'); });
    at('D', () => write('d.txt', 'd1\n'));
    write('g/mine.log', 'mine\n');
    const said = await drive('gongjubao.extractSelectedChanges', [c, 'g'], 'C extracted', yes);
    console.log(`IT-RWR-051 item 6 extract: ${JSON.stringify({ said, status: git('status', '--porcelain', '--ignored') })}`);
    assert.ok(said.some((text) => text.startsWith('Extract Selected Changes to Separate Commit: 1 moved to a new commit.')), JSON.stringify(said));
    assert.deepEqual(git('log', '--format=%s', '-3').split('\n').filter(Boolean), ['D', 'C extracted', 'C']);
    assert.equal(file('g/mine.log'), 'mine\n');
    assert.equal(git('ls-files', '--', 'g/mine.log').trim(), '', 'the ignored file was committed');
  });
});

/**
 * Restore and Restore previous HEAD ran `reset --hard` with no confirmation, so an edit made
 * since was discarded, and Restore previous HEAD after a branch switch reset the other branch.
 *
 * @covers REQ-RWR-011, REQ-RWR-063
 */
describe('IT-RWR-063 — Restore keeps work made since, asks, and moves only the branch it recorded', function () {
  this.timeout(60_000);
  let start = '';
  beforeEach(async () => {
    await reset();
    start = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-b', 'work');
  });
  afterEach(() => {
    quietly('checkout', '-q', '--force', 'main');
    quietly('branch', '-D', 'work');
    quietly('branch', '-D', 'other');
    quietly('stash', 'clear');
    git('reset', '-q', '--hard', start);
    git('clean', '-fdq');
  });

  /**
   * Run `command`, holding back the notification's `action` until `between` has run, then answer
   * the confirmation with `confirm`; what was said.
   */
  async function restoreAfter(command: string, args: unknown[], action: string, between: () => void, answers: Record<string, string | undefined> = {}, until: (said: string[]) => boolean = () => true): Promise<string[]> {
    const said: string[] = [];
    let held: ReturnType<typeof holdBack> | undefined;
    await (await api()).repositories.rescan();
    await withStubs({
      showQuickPick: async (items: Array<{ id?: string; label: string }>) => items.find((item) => item.id === answers.mode),
      showInformationMessage: (text: string, ...items: string[]) => {
        said.push(text);
        if (!items.includes(action)) return Promise.resolve(undefined);
        held = holdBack(action);
        return held.reply;
      },
      showWarningMessage: async (text: string, ...rest: unknown[]) => {
        said.push(text);
        return rest.find((item) => item === action);
      },
      showErrorMessage: async (text: string) => { said.push(text); return undefined; },
    }, async () => {
      await vscode.commands.executeCommand(command, ...args);
      assert.ok(held, `no ${action} was offered: ${JSON.stringify(said)}`);
      between();
      held.click();
      await held.done();
      // The restore runs on the notification's answer, after the command returned.
      await waitFor(() => until(said), `the ${action} to finish: ${JSON.stringify(said)}`);
    });
    return said;
  }

  it('Restore after Undo Commit keeps an edit made since, and asks first', async () => {
    commit('a.txt', 'a1\n', 'A');
    const top = commit('g.txt', 'g\n', 'G');
    const said = await restoreAfter('gongjubao.undoCommit', [top], 'Restore', () => {
      write('a.txt', 'EDIT AFTER UNDO\n');
    }, {}, () => git('rev-parse', 'work').trim() === top && git('status', '--porcelain', '--', 'g.txt') === '');
    assert.equal(file('a.txt'), 'EDIT AFTER UNDO\n', `the edit made after Undo was discarded: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'work').trim(), top, 'the branch is not back at the undone commit');
    assert.ok(said.some((text) => text.startsWith('Restore work to')), `no confirmation: ${JSON.stringify(said)}`);
  });

  it('Restore after Undo Commit refuses once a commit was made since, and keeps it', async () => {
    commit('a.txt', 'a1\n', 'A');
    const top = commit('g.txt', 'g\n', 'G');
    let made = '';
    const said = await restoreAfter('gongjubao.undoCommit', [top], 'Restore', () => {
      made = commit('n.txt', 'n\n', 'N');
    }, {}, (texts) => texts.some((text) => /has moved since/.test(text)));
    assert.equal(git('rev-parse', 'work').trim(), made, `the commit made since was discarded: ${JSON.stringify(said)}`);
    assert.equal(file('n.txt'), 'n\n');
    assert.equal(git('ls-files', '--', 'n.txt').trim(), 'n.txt');
  });

  it('Restore after Undo Commit of a change to a tracked file puts the commit back', async () => {
    commit('a.txt', 'a1\n', 'A');
    const top = commit('a.txt', 'a1\na2\n', 'A2');
    const said = await restoreAfter('gongjubao.undoCommit', [top], 'Restore', () => undefined, {},
      (texts) => git('rev-parse', 'work').trim() === top || texts.some((text) => /stopped/.test(text)));
    assert.equal(git('rev-parse', 'work').trim(), top, `Restore refused: ${JSON.stringify(said)}`);
    await waitFor(() => git('status', '--porcelain').trim() === '', `a clean tree: ${git('status', '--porcelain')}`);
  });

  it('Restore previous HEAD after a mixed reset keeps an edit made since', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    const d = commit('d.txt', 'd1\n', 'D');
    const said = await restoreAfter('gongjubao.resetToHere', [b], 'Restore previous HEAD', () => {
      write('a.txt', 'EDIT AFTER RESET\n');
    }, { mode: 'mixed' }, () => git('rev-parse', 'work').trim() === d && git('status', '--porcelain', '--', 'c.txt', 'd.txt') === '');
    assert.equal(file('a.txt'), 'EDIT AFTER RESET\n', `the edit made after the reset was discarded: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'work').trim(), d, 'the branch is not back');
  });

  it('Restore previous HEAD refuses once HEAD is on another branch, which it used to reset', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    git('branch', 'other', b);
    let otherTip = '';
    const said = await restoreAfter('gongjubao.resetToHere', [b], 'Restore previous HEAD', () => {
      git('stash', 'push', '-q');
      git('checkout', '-q', 'other');
      commit('o.txt', 'o\n', 'O on other');
      otherTip = git('rev-parse', 'HEAD').trim();
    }, { mode: 'soft' }, (said) => said.some((text) => /HEAD is now/.test(text)) || git('rev-parse', 'other').trim() !== otherTip);
    assert.equal(git('rev-parse', 'other').trim(), otherTip, `the other branch was reset: ${JSON.stringify(said)}`);
    assert.ok(said.some((text) => /HEAD is now other/.test(text)), JSON.stringify(said));
  });
});

/**
 * Undo Commit on a root commit deleted the branch, and with it its reflog, so the commit was
 * reachable from nothing, and no Restore was offered.
 *
 * @covers REQ-RWR-002, REQ-RWR-063
 */
describe('IT-RWR-002 — undoing a root commit keeps it, and Restore brings the branch back', function () {
  this.timeout(60_000);
  beforeEach(async () => {
    await reset();
    git('checkout', '-q', '--orphan', 'solo');
    git('rm', '-rq', '--cached', '.');
    git('clean', '-fdq');
  });
  afterEach(() => {
    quietly('checkout', '-q', '--force', 'main');
    quietly('branch', '-D', 'solo');
    for (const ref of git('for-each-ref', '--format=%(refname)', 'refs/gongjubao').split('\n').filter(Boolean)) git('update-ref', '-d', ref);
    git('clean', '-fdq');
  });

  it('keeps the commit under refs/gongjubao, and Restore recreates the branch with the file tracked', async () => {
    const root0 = commit('s.txt', 'solo\n', 'S');
    let held: ReturnType<typeof holdBack> | undefined;
    const said: string[] = [];
    await (await api()).repositories.rescan();
    await withStubs({
      showInformationMessage: (text: string, ...items: string[]) => {
        said.push(text);
        if (!items.includes('Restore')) return Promise.resolve(undefined);
        held = holdBack('Restore');
        return held.reply;
      },
      showWarningMessage: async (text: string, ...rest: unknown[]) => { said.push(text); return rest.find((item) => item === 'Restore'); },
      showErrorMessage: async (text: string) => { said.push(text); return undefined; },
    }, async () => {
      await vscode.commands.executeCommand('gongjubao.undoCommit', root0);
      assert.throws(() => git('rev-parse', '--verify', 'refs/heads/solo'), 'the control: the branch is gone');
      assert.match(git('for-each-ref', '--format=%(objectname)', 'refs/gongjubao'), new RegExp(root0), `the undone root commit is kept nowhere: ${JSON.stringify(said)}`);
      assert.ok(held, `no Restore was offered: ${JSON.stringify(said)}`);
      held.click();
      await held.done();
      await waitFor(() => git('for-each-ref', '--format=%(objectname)', 'refs/heads/solo').trim() === root0, 'the branch to come back');
    });
    await waitFor(() => git('status', '--porcelain', '--', 's.txt') === '', 's.txt to be tracked again');
    assert.equal(file('s.txt'), 'solo\n');
    // Review 6: the kept ref was dated, and goes once the branch is back.
    await waitFor(() => git('for-each-ref', 'refs/gongjubao/undo/').trim() === '', 'the kept undo ref to be deleted');
  });
});

/**
 * Every rewrite replays the commits above its target with a plain
 * rebase, which leaves a merge out. Refused instead, before any dialog.
 *
 * @covers REQ-RWR-060
 */
describe('IT-RWR-060 — a rewrite never flattens a merge above it', function () {
  this.timeout(60_000);
  let start = '';
  let b = '';
  let c = '';
  beforeEach(async () => {
    await reset();
    start = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-b', 'work');
    commit('a.txt', 'a1\n', 'A');
    b = commit('b.txt', 'b1\n', 'B');
    c = commit('c.txt', 'c1\n', 'C');
    git('checkout', '-q', '-b', 'side');
    commit('s.txt', 's1\n', 'S');
    git('checkout', '-q', 'work');
    commit('e.txt', 'e1\n', 'E');
    git('merge', '-q', '--no-ff', '--no-gpg-sign', '-m', 'M', 'side');
  });
  afterEach(async () => {
    quietly('rebase', '--abort');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    quietly('checkout', '-q', '--force', 'main');
    quietly('branch', '-D', 'work');
    quietly('branch', '-D', 'side');
    git('reset', '-q', '--hard', start);
    git('clean', '-fdq');
  });

  const cases: [string, string, () => string[], string][] = [
    ['Edit Commit Message', 'gongjubao.editCommitMessage', () => [b], 'B reworded'],
    ['Squash Commits', 'gongjubao.squashCommits', () => [b, c], 'B and C'],
    ['Interactively Rebase from Here', 'gongjubao.interactiveRebase', () => [b], ''],
  ];
  for (const [what, command, args, input] of cases) {
    it(`refuses ${what} below a merge, and the merge stays`, async () => {
      const head = git('rev-parse', 'HEAD').trim();
      const said: string[] = [];
      await (await api()).repositories.rescan();
      // Not awaited: on the old code the interactive rebase's editor opens and waits for a plan.
      void withStubs({
        showInputBox: async () => input,
        showWarningMessage: async (text: string) => { said.push(text); return undefined; },
        showInformationMessage: async (text: string) => { said.push(text); return undefined; },
        showErrorMessage: async (text: string) => { said.push(text); return undefined; },
      }, () => vscode.commands.executeCommand(command, ...args())).then(undefined, (error: unknown) => said.push(`threw: ${String(error)}`));
      await waitFor(() => said.some((text) => /include a merge/.test(text)), `a refusal: ${JSON.stringify(said)}`, 15_000);
      assert.equal(git('rev-parse', 'HEAD').trim(), head, 'the history was rewritten');
      assert.equal(git('rev-list', '--count', '--merges', 'HEAD').trim(), '1');
    });
  }

  it('refuses Drop Commits below a merge before asking to confirm it', async () => {
    const head = git('rev-parse', 'HEAD').trim();
    // Every modal answered yes: the code before N5 asked to confirm first, then refused.
    const said = await drive('gongjubao.dropCommits', [b], undefined, (_text, items) => items.find((item) => item === 'Drop Commits'));
    assert.ok(said.some((text) => /include a merge/.test(text)), `the refusal: ${JSON.stringify(said)}`);
    assert.equal(said.some((text) => /^Do you want to drop/.test(text)), false, `asked to confirm a drop that is refused: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'the history was rewritten');
  });
});

/**
 * Without the fix, Undo after a reword found the commit by its distance from the tip
 * at click time, so a commit made in between moved the Undo onto another commit.
 *
 * @covers REQ-RWR-020
 */
describe('IT-RWR-020 — Undo after a reword restores the reworded commit after the branch moved', function () {
  this.timeout(60_000);
  let start = '';
  beforeEach(async () => {
    await reset();
    start = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-b', 'work');
  });
  afterEach(() => {
    quietly('rebase', '--abort');
    quietly('checkout', '-q', '--force', 'main');
    quietly('branch', '-D', 'work');
    git('reset', '-q', '--hard', start);
    git('clean', '-fdq');
  });

  it('puts the old message back on the commit it was taken from', async () => {
    commit('a.txt', 'a1\n', 'A');
    const b = commit('b.txt', 'b1\n', 'B');
    commit('c.txt', 'c1\n', 'C');
    const said: string[] = [];
    let held: ReturnType<typeof holdBack> | undefined;
    await (await api()).repositories.rescan();
    await withStubs({
      showInputBox: async () => 'B reworded',
      showInformationMessage: (text: string, ...items: string[]) => {
        said.push(text);
        if (!items.includes('Undo')) return Promise.resolve(undefined);
        held = holdBack('Undo');
        return held.reply;
      },
      showWarningMessage: async (text: string) => { said.push(text); return undefined; },
      showErrorMessage: async (text: string) => { said.push(text); return undefined; },
    }, async () => {
      await vscode.commands.executeCommand('gongjubao.editCommitMessage', b);
      assert.ok(held, `no Undo was offered: ${JSON.stringify(said)}`);
      assert.deepEqual(subjects(), ['C', 'B reworded', 'A'], JSON.stringify(said));
      commit('n.txt', 'n1\n', 'N');
      const moved = git('rev-parse', 'HEAD').trim();
      held.click();
      await held.done();
      // Done when HEAD is back on the branch and moved, or something was said.
      await waitFor(() => (git('rev-parse', 'HEAD').trim() !== moved && git('rev-parse', '--abbrev-ref', 'HEAD').trim() === 'work') || said.length > 1, `the Undo to finish: ${JSON.stringify(said)}`);
    });
    assert.deepEqual(git('log', '--format=%s', '-4').split('\n').filter(Boolean), ['N', 'C', 'B', 'A'], JSON.stringify(said));
  });
});

/**
 * Without the fix, "the commit is on the current branch" was the Log menu's alone; the palette, a keybinding
 * and `invoke` reached the rewrite with any commit. Each command now asks git (`merge-base --is-ancestor`).
 *
 * @covers REQ-RWR-060
 */
describe('IT-RWR-060 — a commit not on the current branch is refused by the command itself', function () {
  this.timeout(60_000);
  let start = '';
  let elsewhere = '';
  beforeEach(async () => {
    await reset();
    start = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-b', 'side');
    commit('s1.txt', 's1\n', 'S1');
    elsewhere = commit('s2.txt', 's2\n', 'S2');
    git('checkout', '-q', '-b', 'work', start);
    commit('a.txt', 'a1\n', 'A');
  });
  afterEach(async () => {
    quietly('rebase', '--abort');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    quietly('checkout', '-q', '--force', 'main');
    quietly('branch', '-D', 'work');
    quietly('branch', '-D', 'side');
    git('reset', '-q', '--hard', start);
    git('clean', '-fdq');
  });

  const cases: [string, string, string][] = [
    ['Interactively Rebase from Here', 'gongjubao.interactiveRebase', ''],
    ['Edit Commit Message', 'gongjubao.editCommitMessage', 'S2 reworded'],
    ['Drop Commits', 'gongjubao.dropCommits', ''],
    ['Modify Commit', 'gongjubao.modifyCommit', ''],
  ];
  for (const [what, command, input] of cases) {
    it(`refuses ${what} on a commit of another branch, and nothing moves`, async () => {
      const head = git('rev-parse', 'HEAD').trim();
      const said: string[] = [];
      await (await api()).repositories.rescan();
      // Not awaited: on the old code the interactive rebase's editor opens and waits for a plan.
      void withStubs({
        showInputBox: async () => input,
        showWarningMessage: async (text: string) => { said.push(text); return undefined; },
        showInformationMessage: async (text: string) => { said.push(text); return undefined; },
        showErrorMessage: async (text: string) => { said.push(text); return undefined; },
      }, () => vscode.commands.executeCommand(command, elsewhere)).then(undefined, (error: unknown) => said.push(`threw: ${String(error)}`));
      await waitFor(() => said.includes(`Commit ${elsewhere.slice(0, 8)} is not in the current branch`), `the refusal: ${JSON.stringify(said)}`, 15_000);
      assert.equal(git('rev-parse', 'HEAD').trim(), head, 'HEAD moved');
      assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'work');
      assert.equal(git('rev-parse', 'side').trim(), elsewhere, 'the other branch moved');
      assert.equal(existsSync(join(root(), git('rev-parse', '--git-path', 'rebase-merge').trim())), false, 'a rebase started');
    });
  }

  for (const [what, command, input] of cases.filter(([, id]) => id !== 'gongjubao.dropCommits')) {
    it(`refuses ${what} on a commit of another branch with a dirty tree before offering Stash and Continue`, async () => {
      write('a.txt', 'a1\nMY WORK\n');
      const entries = git('stash', 'list');
      const said = await drive(command, [elsewhere], input, (_text, items) => items.find((item) => item === 'Stash and Continue'));
      assert.ok(said.includes(`Commit ${elsewhere.slice(0, 8)} is not in the current branch`), `the refusal: ${JSON.stringify(said)}`);
      assert.equal(said.some((text) => /needs a clean working tree/.test(text)), false, `offered Stash and Continue first: ${JSON.stringify(said)}`);
      assert.equal(said.some((text) => /^Restored your changes/.test(text)), false, `a stash round trip: ${JSON.stringify(said)}`);
      assert.equal(git('stash', 'list'), entries, 'a stash entry was made');
      assert.equal(file('a.txt'), 'a1\nMY WORK\n');
    });
  }
});
