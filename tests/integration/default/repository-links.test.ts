import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { saveAsVsCode } from '../../../src/diff/local-files';
import { splitLines } from '../../../src/core/diff/three-way-view';
import { joinLines } from '../../../src/core/diff/two-way';
import type { PanelQuestions } from '../../../src/notify/question';
import { api, askInPopup, dropBackupRefs, git, remove, reset, root, skipBecause, waitFor, withSideBySideStyle, write } from '../support/harness';

/**
 * Symbolic links in the working tree: what the comparisons show, save and stage, and what the external tools get.
 *
 * A link's target "outside" is a second folder of the test's own, removed after each case. Each refusal is paired with a
 * control that shows the same action at work on an ordinary file.
 */

const WORKING = { kind: 'working' };
const sideBySideTabs = (): vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
  .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('gongjubao.sideBySideDiff'));
const file = (name: string) => vscode.Uri.file(join(root(), name));
const commit = (message: string): string => {
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', message);
  return git('rev-parse', 'HEAD').trim();
};
const entryOf = (path: string): string => git('ls-files', '-s', '--', path).split(' ')[0] ?? '';

let outside = '';
let said: string[] = [];
let restore: () => void = () => undefined;

async function start(this: Mocha.Context): Promise<void> {
  if (process.platform === 'win32') skipBecause(this, 'on win32: the checkout makes no symbolic links by default');
  await reset();
  outside = mkdtempSync(join(tmpdir(), 'gongjubao-links-'));
  said = [];
  const window = vscode.window as unknown as Record<string, unknown>;
  const names = ['showWarningMessage', 'showErrorMessage', 'showInformationMessage'];
  const saved = names.map((name) => window[name]);
  for (const name of names) window[name] = async (text: string) => { said.push(text); return undefined; };
  restore = () => names.forEach((name, index) => { window[name] = saved[index]; });
}

async function end(): Promise<void> {
  restore();
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  dropBackupRefs();
  if (outside) rmSync(outside, { recursive: true, force: true });
  outside = '';
}

/** `then` run once, right after the first git command that `which` picks; returns what takes it away again. */
async function afterGit(which: (args: readonly string[]) => boolean, then: () => void): Promise<() => void> {
  const executor = (await api()).repositories.git;
  const own = executor.run;
  let done = false;
  executor.run = async (...given: Parameters<typeof own>) => {
    const result = await own.apply(executor, given);
    if (!done && which(given[0])) {
      done = true;
      then();
    }
    return result;
  };
  return () => { executor.run = own; };
}

/** `path` at the commit `rev` against the working tree, in the side-by-side tab. */
async function againstLocal(path: string, rev: string): Promise<Awaited<ReturnType<typeof api>>['sideBySide']> {
  const { sideBySide } = await api();
  assert.equal(await sideBySide.show({ repositoryRoot: root(), path, leftPath: path, left: { kind: 'commit', rev }, right: WORKING }), true, 'the comparison opened');
  await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
  return sideBySide;
}

/** @covers REQ-DIF-072 */
describe('IT-DIF-072 — Save never writes through a symbolic link of the repository', function () {
  this.timeout(60_000);
  beforeEach(start);
  afterEach(async () => { await end(); await reset(); });

  it('creates nothing for a link that leads nowhere, says why, and keeps the text', async () => {
    write('setup.txt', 'one\n');
    const first = commit('a file');
    remove('setup.txt');
    symlinkSync(join(outside, 'made'), join(root(), 'setup.txt'));
    commit('a link');
    let view!: Awaited<ReturnType<typeof againstLocal>>;
    await withSideBySideStyle(async () => {
      view = await againstLocal('setup.txt', first);
      assert.deepEqual(view.texts, ['one\n', join(outside, 'made')], 'the link is shown as its own text');
      await view.receive({ kind: 'dirty', dirty: true });
      await view.receive({ kind: 'save', text: 'one\n' });
    });
    assert.equal(existsSync(join(outside, 'made')), false, 'the save created the file the link points at');
    assert.equal(readlinkSync(join(root(), 'setup.txt')), join(outside, 'made'));
    assert.match(said.join('\n'), /^Saving was not started: .*setup\.txt is a symbolic link.*your text stays/m);
    assert.equal(sideBySideTabs().length, 1, 'the comparison stays open');
    assert.equal((view as unknown as { dirty: boolean }).dirty, true, 'the text is still unsaved');
  });

  it('leaves the target of a link alone, in the repository or not', async () => {
    writeFileSync(join(outside, 'kept'), 'kept\n');
    write('real.txt', 'real\n');
    symlinkSync(join(outside, 'kept'), join(root(), 'leaves.txt'));
    symlinkSync('real.txt', join(root(), 'stays.txt'));
    const rev = commit('links');
    await withSideBySideStyle(async () => {
      for (const [path, text] of [['leaves.txt', join(outside, 'kept')], ['stays.txt', 'real.txt']] as const) {
        const view = await againstLocal(path, rev);
        assert.equal(view.texts[1], text, 'the text git compares, not that of the file behind it');
        await view.receive({ kind: 'save', text: 'changed\n' });
      }
    });
    assert.equal(readFileSync(join(outside, 'kept'), 'utf8'), 'kept\n');
    assert.equal(readFileSync(join(root(), 'real.txt'), 'utf8'), 'real\n');
    assert.equal(said.filter((text) => text.startsWith('Saving was not started: ')).length, 2, said.join('\n'));
  });

  it('refuses a file whose folder became a link out of the repository, and shows nothing from there', async () => {
    write('dir/a.txt', 'one\n');
    const rev = commit('a folder');
    rmSync(join(root(), 'dir'), { recursive: true });
    writeFileSync(join(outside, 'a.txt'), 'outside\n');
    symlinkSync(outside, join(root(), 'dir'));
    await withSideBySideStyle(async () => {
      const view = await againstLocal('dir/a.txt', rev);
      assert.deepEqual(view.texts, ['one\n', '']);
      await view.receive({ kind: 'save', text: 'one\n' });
    });
    assert.equal(readFileSync(join(outside, 'a.txt'), 'utf8'), 'outside\n');
    assert.match(said.join('\n'), /^Saving was not started: .*a\.txt leaves the repository/m);
  });

  it('carries typed text to VS Code\'s editor of a file that took a link\'s place after the tab opened', async () => {
    symlinkSync('README.md', join(root(), 'was-link'));
    const rev = commit('a link');
    await withSideBySideStyle(async () => {
      const view = await againstLocal('was-link', rev);
      remove('was-link');
      write('was-link', 'a file\n');
      await view.refresh();
      assert.equal(view.texts[1], 'a file\n', 'the control: the column shows the file');
      await view.receive({ kind: 'dirty', dirty: true });
      await view.receive({ kind: 'handover', text: 'typed\n', line: 1 });
    });
    const document = vscode.workspace.textDocuments.find((each) => each.uri.scheme === 'file' && each.uri.fsPath === file('was-link').fsPath);
    assert.equal(document?.getText(), 'typed\n', said.join('\n'));
    assert.equal(document?.isDirty, true);
    await vscode.window.showTextDocument(file('was-link'));
    await vscode.commands.executeCommand('workbench.action.files.revert');
  });

  it('takes a file that has no real place as one that moved, also when the caller allows it', async () => {
    symlinkSync(join(outside, 'made'), join(root(), 'nowhere'));
    assert.equal(await saveAsVsCode(join(root(), 'nowhere'), 'text\n', undefined, () => true), 'kept');
    assert.equal(existsSync(join(outside, 'made')), false);
    assert.match(said.join('\n'), /A symbolic link is in its place/);
  });

  it('keeps the tab and its text when VS Code refuses the edit of the switch', async () => {
    write('w.txt', 'one\n');
    const rev = commit('w');
    await withSideBySideStyle(async () => {
      const view = await againstLocal('w.txt', rev);
      const own = view.documents.apply;
      view.documents.apply = () => Promise.resolve(false);
      try {
        await view.receive({ kind: 'dirty', dirty: true });
        await view.receive({ kind: 'handover', text: 'typed\n', line: 1 });
      } finally {
        view.documents.apply = own;
      }
      assert.equal(sideBySideTabs().length, 1);
      assert.equal((view as unknown as { dirty: boolean }).dirty, true, 'the text is still unsaved');
      assert.match(said.join('\n'), /^The switch to VS Code's diff editor was not started: .*w\.txt/m);
      await view.receive({ kind: 'dirty', dirty: false });
    });
  });

  it('leaves the comparison alone that takes the tab while the switch puts the text into the editor', async () => {
    write('w.txt', 'one\n');
    write('other.txt', 'one\n');
    const rev = commit('two files');
    write('other.txt', 'two\n');
    await withSideBySideStyle(async () => {
      const view = await againstLocal('w.txt', rev);
      const state = view as unknown as { dirty: boolean; watcher: unknown };
      const own = view.documents.apply;
      view.documents.apply = async (edit) => {
        const done = await own(edit);
        await view.receive({ kind: 'dirty', dirty: false });
        await againstLocal('other.txt', rev);
        await view.receive({ kind: 'dirty', dirty: true });
        return done;
      };
      try {
        await view.receive({ kind: 'handover', text: 'typed\n', line: 1 });
      } finally {
        view.documents.apply = own;
      }
      assert.equal(sideBySideTabs().length, 1, 'the tab of the other comparison stays');
      assert.deepEqual([view.texts[1], state.dirty, state.watcher !== undefined], ['two\n', true, true]);
      await view.receive({ kind: 'dirty', dirty: false });
    });
    await vscode.window.showTextDocument(file('w.txt'));
    await vscode.commands.executeCommand('workbench.action.files.revert');
  });

  // The question is over the page once the page runs, and in the popup before that: each case sets which one it answers.
  for (const over of ['page', 'popup'] as const) {
    it(`does not save when a link takes the file's place while the save asks in the ${over}`, async () => {
      write('w.txt', 'one\n');
      const rev = commit('w');
      writeFileSync(join(outside, 'kept'), 'kept\n');
      await vscode.window.showTextDocument(file('w.txt'));
      await vscode.commands.executeCommand('type', { text: 'typed ' });
      const window = vscode.window as unknown as Record<string, unknown>;
      const linkTakesPlace = () => {
        remove('w.txt');
        symlinkSync(join(outside, 'kept'), join(root(), 'w.txt'));
      };
      let asked = '';
      await withSideBySideStyle(async () => {
        const view = await againstLocal('w.txt', rev);
        const { questions } = view as unknown as { questions: PanelQuestions };
        if (over === 'popup') await askInPopup('sideBySide');
        else await waitFor(() => questions.canAsk, 'the page to take questions');
        window.showWarningMessage = async (text: string) => {
          said.push(text);
          if (!text.includes('has unsaved changes')) return undefined;
          asked = 'popup';
          linkTakesPlace();
          return 'Save and Replace';
        };
        const saving = view.receive({ kind: 'save', text: 'from the page\n', revision: -1 });
        if (over === 'page') {
          await waitFor(() => questions.last !== undefined || asked !== '', () => `the question over the page: ${said.join('\n')}`);
          assert.match(questions.last?.question.title ?? '', /has unsaved changes/);
          asked ||= 'page';
          linkTakesPlace();
          questions.takes({ type: 'answer', nonce: questions.nonce, id: questions.last?.id, confirm: true, choice: 0, checked: false });
        }
        await saving;
      });
      assert.equal(asked, over, `the control: the save asked: ${said.join('\n')}`);
      assert.equal(readFileSync(join(outside, 'kept'), 'utf8'), 'kept\n');
      assert.match(said.join('\n'), /A symbolic link is in its place/);
      await vscode.commands.executeCommand('workbench.action.files.revert');
    });
  }

  it('still saves a file that is not there, also in a folder that is not there (the control)', async () => {
    write('gone/deep/b.txt', 'b\n');
    write('top.txt', 'top\n');
    const rev = commit('files');
    rmSync(join(root(), 'gone'), { recursive: true });
    remove('top.txt');
    await withSideBySideStyle(async () => {
      for (const path of ['gone/deep/b.txt', 'top.txt']) await (await againstLocal(path, rev)).receive({ kind: 'save', text: 'saved\n' });
    });
    assert.equal(readFileSync(join(root(), 'gone/deep/b.txt'), 'utf8'), 'saved\n', said.join('\n'));
    assert.equal(readFileSync(join(root(), 'top.txt'), 'utf8'), 'saved\n');
  });
});

/** @covers REQ-DIF-073 */
describe('IT-DIF-073 — a symbolic link is staged as git stages it', function () {
  this.timeout(60_000);
  beforeEach(start);
  afterEach(async () => {
    try { git('config', '--unset', 'core.symlinks'); } catch { /* not set */ }
    await end();
    await reset();
  });
  const put = (path: string, target: string | Buffer) => { remove(path); symlinkSync(target, join(root(), path)); };
  const idOf = (path: string): string => git('rev-parse', `:${path}`).trim();
  /** What `git add` makes of the file, the index put back after it. */
  const added = (path: string): string => {
    const tree = git('write-tree').trim();
    git('add', '--', path);
    const entry = git('ls-files', '-s', '--', path);
    git('read-tree', tree);
    return entry;
  };

  /** Staged ↔ Local: the arrow that takes all of `lines`, with the line ends the page gives them (`applyAll`). */
  async function arrow(path: string, lines: (texts: readonly string[]) => string[]): Promise<void> {
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand('gongjubao.compareWithStaged', file(path));
      await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
      const { sideBySide } = await api();
      await sideBySide.receive({ kind: 'setIndex', text: joinLines(lines(sideBySide.texts), sideBySide.texts[0] ?? '') });
    });
  }
  const all = (texts: readonly string[]) => splitLines(texts[1] ?? '');

  /** HEAD ↔ Local: every box cleared, or every box checked, as the page sends it (`sendPending`), then the focus lost. */
  async function boxes(path: string, checked: boolean): Promise<void> {
    await withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand('gongjubao.showDiff', file(path));
      await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab');
      const { sideBySide } = await api();
      const index = sideBySide.stageIndex ?? '';
      const lines = splitLines(sideBySide.texts[checked ? 1 : 0] ?? '');
      await sideBySide.receive({ kind: 'stagePending', text: joinLines(lines, index !== '' ? index : sideBySide.texts[1] ?? ''), remove: false });
      await sideBySide.receive({ kind: 'stageNow' });
      await sideBySide.staging;
    });
  }

  it('stages the link in the place of a file as git add does, and takes it back', async () => {
    writeFileSync(join(outside, 'secret'), 'secret\n');
    write('conf.txt', 'conf\n');
    commit('a file');
    const target = join(outside, 'secret');
    put('conf.txt', target);
    const asGit = added('conf.txt');
    await arrow('conf.txt', (texts) => {
      assert.deepEqual(texts, ['conf\n', target], 'the link\'s text, never that of the file it points at');
      return ['secret'];
    });
    assert.match(said.join('\n'), /^Could not stage conf\.txt: it is a symbolic link/m, 'neither the link nor the file');
    assert.equal(git('show', ':conf.txt'), 'conf\n', 'nothing was staged');
    await arrow('conf.txt', all);
    assert.equal(git('ls-files', '-s', '--', 'conf.txt'), asGit);
    assert.equal(entryOf('conf.txt'), '120000');
    await boxes('conf.txt', false);
    assert.equal(git('show', ':conf.txt'), 'conf\n', said.join('\n'));
    assert.equal(entryOf('conf.txt'), '100644');
    await boxes('conf.txt', true);
    assert.equal(git('ls-files', '-s', '--', 'conf.txt'), asGit, said.join('\n'));
  });

  it('stages the file that took a link\'s place with its own bytes, and takes it back', async () => {
    put('was-link', 'README.md');
    commit('a link');
    remove('was-link');
    write('was-link', 'now a file\nof two lines\n');
    const asGit = added('was-link');
    await arrow('was-link', () => ['now a file']);
    assert.equal(entryOf('was-link'), '120000', 'part of the file is not staged as a link\'s text');
    assert.equal(git('show', ':was-link'), 'README.md');
    await arrow('was-link', all);
    assert.equal(git('show', ':was-link'), 'now a file\nof two lines\n');
    assert.equal(git('ls-files', '-s', '--', 'was-link'), asGit);
    // From the entry that git itself makes, whose text ends its last line.
    git('add', '--', 'was-link');
    await boxes('was-link', false);
    assert.equal(entryOf('was-link'), '120000', said.join('\n'));
    assert.equal(git('show', ':was-link'), 'README.md');
  });

  it('stages a target that is not UTF-8 with its bytes', async function () {
    if (process.platform !== 'linux') skipBecause(this, 'the file system takes only names that are Unicode');
    write('conf.txt', 'conf\n');
    commit('a file');
    put('conf.txt', Buffer.from('m\xe9', 'latin1'));
    const asGit = added('conf.txt');
    await arrow('conf.txt', all);
    assert.equal(git('ls-files', '-s', '--', 'conf.txt'), asGit, said.join('\n'));
  });

  it('removes the entry of a link that was deleted, and stages no empty file', async () => {
    put('gone', 'README.md');
    commit('a link');
    remove('gone');
    await arrow('gone', all);
    assert.equal(git('ls-files', '-s', '--', 'gone'), '', said.join('\n'));
  });

  it('keeps the mode of each version with core.symlinks off', async () => {
    write('conf.txt', 'conf\n');
    commit('a file');
    put('conf.txt', 'README.md');
    git('add', '--', 'conf.txt');
    git('config', 'core.symlinks', 'false');
    remove('conf.txt');
    // As git checks a link out there: a plain file with the target.
    write('conf.txt', 'other');
    await arrow('conf.txt', all);
    assert.equal(entryOf('conf.txt'), '120000', said.join('\n'));
    assert.equal(git('show', ':conf.txt'), 'other');
    await boxes('conf.txt', false);
    assert.equal(entryOf('conf.txt'), '100644', said.join('\n'));
    assert.equal(git('show', ':conf.txt'), 'conf\n');
  });

  const changesMeanwhile = async (path: string): Promise<void> => {
    const restoreGit = await afterGit((args) => args.includes('update-index') && args.includes('--add') && !args.includes('--cacheinfo'), () => write(path, 'not shown\n'));
    try {
      await arrow(path, all);
    } finally {
      restoreGit();
    }
    assert.equal(readFileSync(join(root(), path), 'utf8'), 'not shown\n', 'the control: the file changed');
    assert.match(said.join('\n'), /^Could not stage .*: the file changed on disk meanwhile/m);
  };

  it('leaves the entry alone when the file changes while git reads it', async () => {
    put('was-link', 'README.md');
    commit('a link');
    remove('was-link');
    write('was-link', 'now a file\n');
    const before = idOf('was-link');
    await changesMeanwhile('was-link');
    assert.equal(idOf('was-link'), before);
    assert.equal(entryOf('was-link'), '120000');
  });

  it('leaves an entry that only marks a new file as one when the file changes while git reads it', async () => {
    put('was-link', 'README.md');
    commit('a link');
    git('rm', '-q', '--cached', '--', 'was-link');
    remove('was-link');
    write('was-link', 'now a file\n');
    git('add', '-N', '--', 'was-link');
    const marked = () => git('status', '--porcelain=v2', '--', 'was-link').split(' ').slice(0, 2).join(' ');
    const before = marked();
    await changesMeanwhile('was-link');
    assert.equal(marked(), before);
  });

  it('refuses a file that git was told not to look at, and names the flag', async () => {
    for (const flag of ['skip-worktree', 'assume-unchanged']) {
      put(flag, 'README.md');
      write(`${flag}.txt`, 'one\n');
      commit(flag);
      remove(flag);
      write(flag, 'now a file\n');
      write(`${flag}.txt`, 'two\n');
      git('update-index', `--${flag}`, '--', flag, `${flag}.txt`);
      try {
        const before = git('ls-files', '-s', '-v', '--', flag, `${flag}.txt`);
        for (const path of [flag, `${flag}.txt`]) {
          said.length = 0;
          await arrow(path, all);
          assert.match(said.join('\n'), new RegExp(`^Could not stage ${path.replace('.', '\\.')}: git was told not to look at this file \\(its flag ${flag}\\)`), path);
        }
        assert.equal(git('ls-files', '-s', '-v', '--', flag, `${flag}.txt`), before);
      } finally {
        git('update-index', `--no-${flag}`, '--', flag, `${flag}.txt`);
      }
    }
  });

  it('takes the disk\'s version by the arrow when its lines are also HEAD\'s', async () => {
    write('conf.txt', 'one\r\ntwo\r\n');
    commit('a file');
    put('conf.txt', 'README.md');
    git('add', '--', 'conf.txt');
    remove('conf.txt');
    // The same lines, with other line ends and no last one.
    write('conf.txt', 'one\ntwo');
    const asGit = added('conf.txt');
    await arrow('conf.txt', all);
    assert.equal(git('ls-files', '-s', '--', 'conf.txt'), asGit, said.join('\n'));
    assert.equal(git('show', ':conf.txt'), 'one\ntwo');
  });

  it('keeps the line ends and the executable bit of a file that took a link\'s place', async () => {
    git('config', 'core.fileMode', 'true');
    try {
      put('run.sh', 'README.md');
      commit('a link');
      remove('run.sh');
      write('run.sh', 'echo one\r\necho two\r\n');
      chmodSync(join(root(), 'run.sh'), 0o755);
      await arrow('run.sh', all);
      assert.equal(entryOf('run.sh'), '100755', said.join('\n'));
      assert.equal(git('show', ':run.sh'), 'echo one\r\necho two\r\n');
    } finally {
      git('config', 'core.fileMode', 'false');
    }
  });

  it('stages a folder in the place of a link or a file as the file gone, and no repository in it', async () => {
    put('was-link', 'README.md');
    write('was-file', 'text\n');
    commit('a link and a file');
    for (const path of ['was-link', 'was-file']) {
      remove(path);
      mkdirSync(join(root(), path));
      git('init', '-q', path);
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'inner'], { cwd: join(root(), path) });
      try {
        await arrow(path, all);
        assert.equal(git('ls-files', '-s', '--', path), '', `${path}: ${said.join('\n')}`);
      } finally {
        rmSync(join(root(), path), { recursive: true, force: true });
      }
    }
  });
});

/** @covers REQ-DIF-090 */
describe('IT-DIF-090 — a comparison that VS Code hands over is saved only inside the repository', function () {
  this.timeout(60_000);
  beforeEach(start);
  afterEach(async () => { await end(); await reset(); });

  async function handedOver(name: string): Promise<Awaited<ReturnType<typeof api>>['sideBySide']> {
    write('left.txt', 'left\n');
    await vscode.commands.executeCommand('vscode.diff', file('left.txt'), vscode.Uri.file(name), 'left ↔ right');
    await waitFor(() => sideBySideTabs().length === 1, 'the side-by-side tab in place of the text diff');
    return (await api()).sideBySide;
  }

  it('refuses a link that leaves the repository and keeps the text', async () => {
    writeFileSync(join(outside, 'kept'), 'kept\n');
    symlinkSync(join(outside, 'kept'), join(root(), 'right.txt'));
    await withSideBySideStyle(async () => {
      const view = await handedOver(join(root(), 'right.txt'));
      await view.receive({ kind: 'save', text: 'left\n' });
      // The switch to VS Code's editor would put the text into a document of that same file.
      await view.receive({ kind: 'handover', text: 'left\n', line: 1 });
      assert.equal(sideBySideTabs().length, 1, 'the tab with the text stays');
    });
    assert.equal(readFileSync(join(outside, 'kept'), 'utf8'), 'kept\n');
    assert.equal(said.filter((text) => /^Saving was not started: .*right\.txt leaves the repository/.test(text)).length, 2, said.join('\n'));
  });

  it('saves in no repository through a link that stays in the file\'s folder, and not through one that leaves it', async () => {
    mkdirSync(join(outside, 'own'));
    mkdirSync(join(outside, 'else'));
    writeFileSync(join(outside, 'own', 'real'), 'real\n');
    writeFileSync(join(outside, 'else', 'kept'), 'kept\n');
    symlinkSync('real', join(outside, 'own', 'stays'));
    symlinkSync(join('..', 'else', 'kept'), join(outside, 'own', 'leaves'));
    await withSideBySideStyle(async () => {
      await (await handedOver(join(outside, 'own', 'stays'))).receive({ kind: 'save', text: 'saved\n' });
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await (await handedOver(join(outside, 'own', 'leaves'))).receive({ kind: 'save', text: 'saved\n' });
      assert.equal(sideBySideTabs().length, 1, 'the tab with the text stays');
    });
    assert.equal(readFileSync(join(outside, 'own', 'real'), 'utf8'), 'saved\n', said.join('\n'));
    assert.equal(readFileSync(join(outside, 'else', 'kept'), 'utf8'), 'kept\n');
    assert.match(said.join('\n'), /^Saving was not started: .*leaves leaves its folder through a symbolic link/m);
  });

  it('saves through a link that stays in the repository, and a file in no repository, as before', async () => {
    write('real.txt', 'real\n');
    symlinkSync('real.txt', join(root(), 'right.txt'));
    writeFileSync(join(outside, 'own'), 'own\n');
    await withSideBySideStyle(async () => {
      await (await handedOver(join(root(), 'right.txt'))).receive({ kind: 'save', text: 'saved\n' });
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await (await handedOver(join(outside, 'own'))).receive({ kind: 'save', text: 'saved too\n' });
    });
    assert.equal(readFileSync(join(root(), 'real.txt'), 'utf8'), 'saved\n', said.join('\n'));
    assert.ok(lstatSync(join(root(), 'right.txt')).isSymbolicLink(), 'the link is still one');
    assert.equal(readFileSync(join(outside, 'own'), 'utf8'), 'saved too\n', said.join('\n'));
  });

  it('saves a file under .git that the user compared, and not one that a link leads to', async () => {
    const own = join(root(), '.git', 'links-test.txt');
    writeFileSync(own, 'own\n');
    try {
      symlinkSync('.git/links-test.txt', join(root(), 'right.txt'));
      await withSideBySideStyle(async () => {
        await (await handedOver(join(root(), 'right.txt'))).receive({ kind: 'save', text: 'through the link\n' });
        assert.equal(readFileSync(own, 'utf8'), 'own\n');
        await vscode.commands.executeCommand('workbench.action.closeAllEditors');
        await (await handedOver(own)).receive({ kind: 'save', text: 'saved\n' });
      });
      assert.equal(readFileSync(own, 'utf8'), 'saved\n', said.join('\n'));
    } finally {
      rmSync(own, { force: true });
    }
  });
});

/** @covers REQ-DIF-023, REQ-DIF-060 */
describe('IT-DIF-023 — no external tool gets a symbolic link to write to', function () {
  this.timeout(60_000);
  const settings = () => vscode.workspace.getConfiguration('gongjubao');
  let bin = '';
  let log = '';
  beforeEach(async function () {
    await start.call(this);
    // The tool notes its arguments and what the last one holds, then writes to that path as an editor's save does.
    bin = mkdtempSync(join(tmpdir(), 'gongjubao-link-tool-'));
    log = join(bin, 'args');
    writeFileSync(join(bin, 'tool'),
      `#!/bin/sh\nfor last; do :; done\ncat "$last" > "${bin}/seen"\nprintf 'written\\n' > "$last"\nprintf '%s\\n' "$@" > "${log}.part" && mv "${log}.part" "${log}"\n`);
    chmodSync(join(bin, 'tool'), 0o755);
    const tool = (args: string[]) => [{ name: 'Stand-in', command: join(bin, 'tool'), args, trustExitCode: true }];
    await settings().update('externalTools.merge', tool(['%1', '%2', '%4']), vscode.ConfigurationTarget.Global);
    await settings().update('externalTools.diff', tool(['%1', '%2']), vscode.ConfigurationTarget.Global);
  });
  afterEach(async () => {
    for (const key of ['externalTools.merge', 'externalTools.diff', 'diff.threeWayViewer']) await settings().update(key, undefined, vscode.ConfigurationTarget.Global);
    if (bin) rmSync(bin, { recursive: true, force: true });
    try { git('merge', '--abort'); } catch { /* none under way */ }
    await end();
    await reset();
    try { git('branch', '-D', 'incoming'); } catch { /* not made */ }
  });

  it('refuses the merge of a link, and says how to end the conflict', async () => {
    const main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    writeFileSync(join(outside, 'kept'), 'kept\n');
    const link = (target: string) => { remove('notes'); symlinkSync(target, join(root(), 'notes')); };
    link('base');
    commit('base');
    git('checkout', '-q', '-b', 'incoming');
    link('theirs');
    commit('theirs');
    git('checkout', '-q', main);
    link(join(outside, 'kept'));
    commit('ours');
    try { git('merge', 'incoming'); } catch { /* The conflict is the point. */ }
    await (await api()).repositories.rescan();
    assert.match(git('ls-files', '-u', '--', 'notes'), /120000/, 'the control: a conflict of links');
    await vscode.commands.executeCommand('gongjubao.externalMerge', file('notes'));
    assert.equal(existsSync(log), false, 'the tool was started');
    assert.equal(readFileSync(join(outside, 'kept'), 'utf8'), 'kept\n');
    assert.match(said.join('\n'), /^The external merge tool was not started: notes is a symbolic link.*conflicts list\./m);
  });

  it('gives a diff tool a copy of the link\'s text, and an ordinary file itself', async () => {
    writeFileSync(join(outside, 'kept'), 'kept\n');
    symlinkSync(join(outside, 'kept'), join(root(), 'notes'));
    write('plain.txt', 'plain\n');
    commit('both');
    await (await api()).repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.externalDiff', file('notes'));
    await waitFor(() => existsSync(log), 'the tool to run');
    assert.equal(readFileSync(join(bin, 'seen'), 'utf8'), join(outside, 'kept'), 'the tool compares the link\'s text');
    assert.equal(readFileSync(join(outside, 'kept'), 'utf8'), 'kept\n');
    rmSync(log);
    await vscode.commands.executeCommand('gongjubao.externalDiff', file('plain.txt'));
    await waitFor(() => existsSync(log), 'the tool to run');
    assert.equal(readFileSync(join(root(), 'plain.txt'), 'utf8'), 'written\n', 'the control: the tool writes the file it is given');
  });

  it('gives the three-way tool the staged version of a file whose name starts as a stage number does', async () => {
    write('z.txt', 'another file\n');
    write('0:z.txt', 'staged\n');
    commit('both');
    await (await api()).repositories.rescan();
    await settings().update('externalTools.diff', [{ name: 'Stand-in', command: 'sh', args: ['-c', `cat "$0" > "${log}"`, '%3'], trustExitCode: true }], vscode.ConfigurationTarget.Global);
    await settings().update('diff.threeWayViewer', 'external', vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('gongjubao.compareThreeVersions', file('0:z.txt'));
    await waitFor(() => existsSync(log) && statSync(log).size > 0, 'the tool to run');
    assert.equal(readFileSync(log, 'utf8'), 'staged\n');
  });

  it('gives a diff tool the bytes of a target that is not UTF-8', async function () {
    if (process.platform !== 'linux') skipBecause(this, 'the file system takes only names that are Unicode');
    const target = Buffer.from('m\xe9', 'latin1');
    symlinkSync(target, join(root(), 'notes'));
    commit('a link');
    await (await api()).repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.externalDiff', file('notes'));
    await waitFor(() => existsSync(log), 'the tool to run');
    assert.deepEqual(readFileSync(join(bin, 'seen')), target);
  });

  it('gives the three-way tool a copy of the link\'s text, and the tab shows that text too', async () => {
    writeFileSync(join(outside, 'kept'), 'kept\n');
    write('notes', 'a file\n');
    commit('a file');
    remove('notes');
    symlinkSync(join(outside, 'kept'), join(root(), 'notes'));
    git('add', '--', 'notes');
    await (await api()).repositories.rescan();
    await settings().update('diff.threeWayViewer', 'external', vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('gongjubao.compareThreeVersions', file('notes'));
    await waitFor(() => existsSync(log), 'the tool to run');
    assert.equal(readFileSync(join(bin, 'seen'), 'utf8'), join(outside, 'kept'));
    assert.equal(readFileSync(join(outside, 'kept'), 'utf8'), 'kept\n');
    assert.ok(statSync(join(outside, 'kept')).size === 5);
  });

  it('starts no tool for a file whose folder is a link out of the repository', async () => {
    write('dir/a.txt', 'one\n');
    commit('a folder');
    rmSync(join(root(), 'dir'), { recursive: true });
    mkdirSync(join(outside, 'dir'));
    writeFileSync(join(outside, 'dir', 'a.txt'), 'outside\n');
    symlinkSync(join(outside, 'dir'), join(root(), 'dir'));
    await vscode.commands.executeCommand('gongjubao.externalDiff', file('dir/a.txt'));
    assert.equal(existsSync(log), false);
    assert.equal(readFileSync(join(outside, 'dir', 'a.txt'), 'utf8'), 'outside\n');
    assert.match(said.join('\n'), /^The external diff tool was not started: dir\/a\.txt leaves the repository/m);
  });
});
