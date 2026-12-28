import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { splitLines } from '../../../src/core/diff/three-way-view';
import { joinLines } from '../../../src/core/diff/two-way';
import { HEAD, INDEX } from '../../../src/core/diff/revision';
import { subcommandOf } from '../../../src/core/review/describe';
import { DiffProvider } from '../../../src/diff/content';
import { applyCommitChange, refuseFiltered } from '../../../src/patch/partial';
import { api, dropBackupRefs, git, reset, root, skipBecause, waitFor, withSideBySideStyle, write } from '../support/harness';

/**
 * Files that git stores in another form than the disk has them (`.gitattributes`).
 *
 * The filter of the fixture is `tr`: git stores upper case, the disk has lower case. So a text that went into the index
 * with no filter shows as lower case there. Each expected entry is the one that `git add` makes.
 */

const file = (name: string) => vscode.Uri.file(join(root(), name));
const entryOf = (path: string): string => git('ls-files', '-s', '--', path);
const commit = (message: string): string => {
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', message);
  return git('rev-parse', 'HEAD').trim();
};

let said: string[] = [];
let restore: () => void = () => undefined;

async function start(this: Mocha.Context): Promise<void> {
  if (process.platform === 'win32') skipBecause(this, 'on win32: the filter of the fixture is tr');
  await reset();
  git('config', 'filter.upper.clean', 'tr a-z A-Z');
  git('config', 'filter.upper.smudge', 'tr A-Z a-z');
  write('.gitattributes', 'f.txt filter=upper\nlatin.txt working-tree-encoding=ISO-8859-1\nid.txt ident\nauto.txt text=auto\n');
  said = [];
  const window = vscode.window as unknown as Record<string, unknown>;
  const names = ['showWarningMessage', 'showErrorMessage', 'showInformationMessage'];
  const saved = names.map((name) => window[name]);
  for (const name of names) window[name] = async (text: string) => { said.push(text); return undefined; };
  restore = () => names.forEach((name, index) => { window[name] = saved[index]; });
}

async function end(): Promise<void> {
  restore();
  try { git('merge', '--abort'); } catch { /* none under way */ }
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  dropBackupRefs();
  await reset();
  try { git('config', '--remove-section', 'filter.upper'); } catch { /* not set */ }
  try { git('branch', '-D', 'incoming'); } catch { /* not made */ }
}

/** What `git add` makes of the file, the index put back after it. */
function added(path: string): string {
  const tree = git('write-tree').trim();
  git('add', '--', path);
  const entry = entryOf(path);
  git('read-tree', tree);
  return entry;
}

const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
  .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('gongjubao.sideBySideDiff'));

/** Staged ↔ Local: the arrow that takes `lines`, with the line ends the page gives them. */
async function arrow(path: string, lines: (texts: readonly string[]) => string[]): Promise<void> {
  await withSideBySideStyle(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('gongjubao.compareWithStaged', file(path));
    await waitFor(() => tabs().length === 1, 'the side-by-side tab');
    const { sideBySide } = await api();
    await sideBySide.receive({ kind: 'setIndex', text: joinLines(lines(sideBySide.texts), sideBySide.texts[0] ?? '') });
  });
}
const all = (texts: readonly string[]) => splitLines(texts[1] ?? '');

/** HEAD ↔ Local: the boxes' choice, then the focus lost. */
async function boxes(path: string, lines: (texts: readonly string[]) => string[]): Promise<void> {
  await withSideBySideStyle(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('gongjubao.showDiff', file(path));
    await waitFor(() => tabs().length === 1, 'the side-by-side tab');
    const { sideBySide } = await api();
    const index = sideBySide.stageIndex ?? '';
    await sideBySide.receive({ kind: 'stagePending', text: joinLines(lines(sideBySide.texts), index !== '' ? index : sideBySide.texts[1] ?? ''), remove: false });
    await sideBySide.receive({ kind: 'stageNow' });
    await sideBySide.staging;
  });
}

/** Whether the object store has this text as it is. */
function stored(text: string): boolean {
  const id = git('-c', 'core.autocrlf=false', 'hash-object', '--no-filters', '--', text).trim();
  try {
    git('cat-file', '-e', id);
    return true;
  } catch {
    return false;
  }
}

/** @covers REQ-DIF-073 */
describe('IT-DIF-073 — the comparison stages a file in the form that git add gives it', function () {
  this.timeout(60_000);
  beforeEach(start);
  afterEach(end);

  it('puts a new file and a changed one through the filter, and takes the change back', async () => {
    commit('attributes');
    write('f.txt', 'new secret\n');
    await boxes('f.txt', all);
    assert.equal(git('show', ':f.txt'), 'NEW SECRET\n', said.join('\n'));
    assert.equal(stored('f.txt'), false, 'the plain text is not in the object store');
    commit('a filtered file');
    const head = entryOf('f.txt');
    write('f.txt', 'new secret\nanother\n');
    const asGit = added('f.txt');
    await arrow('f.txt', all);
    assert.equal(entryOf('f.txt'), asGit, said.join('\n'));
    await boxes('f.txt', (texts) => splitLines(texts[0] ?? ''));
    assert.equal(entryOf('f.txt'), head, said.join('\n'));
    await boxes('f.txt', all);
    assert.equal(entryOf('f.txt'), asGit, said.join('\n'));
    assert.deepEqual(said, []);
  });

  it('refuses a part of a filtered file, says how, and stores nothing of it', async () => {
    write('f.txt', 'one\n');
    commit('a filtered file');
    const before = entryOf('f.txt');
    write('f.txt', 'one\nsecret\n');
    await arrow('f.txt', () => ['ONE', 'secret']);
    assert.equal(entryOf('f.txt'), before);
    assert.match(said.join('\n'), /^Could not stage f\.txt: git stores this file in another form .*Take all its changes, or stage the file in the Changes view\.$/m);
    write('part.txt', 'ONE\nsecret\n');
    assert.equal(stored('part.txt'), false);
  });

  it('keeps the encoding and the bytes of a file that is not UTF-8', async () => {
    const { writeFileSync } = await import('node:fs');
    for (const name of ['latin.txt', 'bytes.txt']) writeFileSync(join(root(), name), Buffer.from('m\xe9\none\n', 'latin1'));
    commit('two files');
    for (const name of ['latin.txt', 'bytes.txt']) {
      writeFileSync(join(root(), name), Buffer.from('m\xe9\nONE\nt\xe9\n', 'latin1'));
      const before = entryOf(name);
      const asGit = added(name);
      said = [];
      await arrow(name, (texts) => [...splitLines(texts[0] ?? '').slice(0, 1), 'ONE']);
      assert.equal(entryOf(name), before, `${name}: a part`);
      assert.match(said.join('\n'), /in another form/);
      await arrow(name, all);
      assert.equal(entryOf(name), asGit, `${name}: ${said.join('\n')}`);
    }
  });

  it('stages a part of a file with ident or line-end conversion as git stores it', async () => {
    write('id.txt', '$Id$\none\ntwo\n');
    write('auto.txt', 'one\r\n');
    commit('ident');
    write('id.txt', '$Id: 0123 $\nONE\nTWO\n');
    await arrow('id.txt', () => ['$Id: 0123 $', 'ONE', 'two']);
    assert.equal(git('show', ':id.txt'), '$Id$\nONE\ntwo\n', said.join('\n'));
    // No entry yet: the page takes the line ends of the file on disk.
    git('rm', '-q', '--cached', '--', 'auto.txt');
    commitIndex('no auto.txt');
    write('auto.txt', 'one\r\ntwo\r\n');
    const asGit = added('auto.txt');
    await boxes('auto.txt', all);
    assert.equal(entryOf('auto.txt'), asGit, said.join('\n'));
    assert.equal(git('show', ':auto.txt'), 'one\ntwo\n');
  });

  it('keeps the CRLF of an index that has it, and refuses a part of one with mixed line ends', async () => {
    const attributes = readFileSync(join(root(), '.gitattributes'), 'utf8');
    write('.gitattributes', 'none.txt -text\n');
    write('auto.txt', 'one\r\ntwo\r\n');
    write('mixed.txt', 'one\r\ntwo\nthree\n');
    git('add', '-A');
    write('.gitattributes', attributes);
    commit('line ends');
    assert.match(git('ls-files', '--eol', '--', 'auto.txt', 'mixed.txt'), /i\/crlf[^]*i\/mixed/, 'the control');
    write('auto.txt', 'ONE\r\nTWO\r\n');
    await arrow('auto.txt', () => ['ONE', 'two']);
    assert.equal(git('show', ':auto.txt'), 'ONE\r\ntwo\r\n', said.join('\n'));
    write('mixed.txt', 'ONE\r\ntwo\nTHREE\n');
    const [before, asGit] = [entryOf('mixed.txt'), added('mixed.txt')];
    await arrow('mixed.txt', () => ['ONE', 'two', 'three']);
    assert.equal(entryOf('mixed.txt'), before);
    await arrow('mixed.txt', all);
    assert.equal(entryOf('mixed.txt'), asGit, said.join('\n'));
  });

  it('stages a part also with core.safecrlf, with each setting that converts line ends', async () => {
    write('plain.txt', 'one\ntwo\n');
    write('crlf.txt', 'one\ntwo\n');
    write('.gitattributes', 'crlf.txt text eol=crlf\n');
    commit('two files');
    git('config', 'core.safecrlf', 'true');
    try {
      for (const name of ['plain.txt', 'crlf.txt']) {
        if (name === 'plain.txt') git('config', 'core.autocrlf', 'true');
        write(name, 'ONE\r\nTWO\r\n');
        await arrow(name, () => ['ONE', 'two']);
        git('config', 'core.autocrlf', 'false');
        assert.equal(git('show', `:${name}`), 'ONE\ntwo\n', said.join('\n'));
      }
    } finally {
      git('config', '--unset', 'core.safecrlf');
      git('config', '--unset', 'core.autocrlf');
    }
  });

  it('stores LF for a file with a text attribute whose index has CRLF, as git add does, and refuses a part of a binary one', async () => {
    write('.gitattributes', '* -text\n');
    write('told.txt', 'one\r\ntwo\r\n');
    write('odd.txt', 'one\x01\r\ntwo\r\n');
    commit('crlf in the index');
    write('.gitattributes', 'told.txt text\n');
    // This file alone: git reads a file again that was written in the second of the commit, and would store it with LF.
    git('add', '--', '.gitattributes');
    git('commit', '-q', '--no-gpg-sign', '-m', 'attributes');
    assert.match(git('ls-files', '--eol', '--', 'told.txt', 'odd.txt'), /i\/-text[^]*i\/crlf/, 'the control');
    write('told.txt', 'ONE\r\nTWO\r\n');
    const asGit = added('told.txt');
    await arrow('told.txt', () => ['ONE', 'two']);
    assert.equal(git('show', ':told.txt'), 'ONE\ntwo\n', said.join('\n'));
    await arrow('told.txt', all);
    assert.equal(entryOf('told.txt'), asGit, said.join('\n'));
    write('odd.txt', 'ONE\x01\r\nTWO\r\n');
    const before = entryOf('odd.txt');
    await arrow('odd.txt', () => ['ONE\x01', 'two']);
    assert.equal(entryOf('odd.txt'), before);
    assert.match(said.join('\n'), /in another form/);
  });

  it('stages nothing when the attributes change while it stages', async () => {
    write('later.txt', 'one\ntwo\n');
    commit('a file');
    write('later.txt', 'ONE\nTWO\n');
    const before = entryOf('later.txt');
    const observer = (await api()).repositories.git.observe((record) => {
      if (subcommandOf(record.args) === 'hash-object') write('.gitattributes', 'later.txt filter=upper\n');
    });
    try {
      await arrow('later.txt', () => ['ONE', 'two']);
    } finally {
      observer.dispose();
    }
    assert.match(readFileSync(join(root(), '.gitattributes'), 'utf8'), /later/, 'the control: the attributes changed');
    assert.equal(entryOf('later.txt'), before);
    assert.match(said.join('\n'), /changed meanwhile \(\.gitattributes\)/);
  });

  it('says that a filter failed and the text was stored as it is, as git add stores it', async () => {
    write('f.txt', 'one\n');
    commit('a filtered file');
    git('config', 'filter.upper.clean', 'false');
    write('f.txt', 'two\n');
    await arrow('f.txt', all);
    assert.equal(git('show', ':f.txt'), 'two\n', said.join('\n'));
    assert.match(said.join('\n'), /^f\.txt was staged without its filter, so git stores its text as it is on disk: .*filter/m);
  });

  it('says nothing of a failure when a filter that works writes an error of its own', async () => {
    write('f.txt', 'one\n');
    commit('a filtered file');
    git('config', 'filter.upper.clean', "echo 'error: the filter has a note' >&2; tr a-z A-Z");
    write('f.txt', 'two\n');
    await arrow('f.txt', all);
    assert.equal(git('show', ':f.txt'), 'TWO\n', said.join('\n'));
    assert.doesNotMatch(said.join('\n'), /without its filter/);
  });

  it('stages an empty file as one, and a file that is gone as deleted', async () => {
    write('gone.txt', 'one\n');
    write('empty.txt', 'one\n');
    commit('two files');
    git('update-index', '--refresh');
    await vscode.workspace.fs.delete(file('gone.txt'));
    write('empty.txt', '');
    await arrow('gone.txt', () => []);
    assert.equal(entryOf('gone.txt'), '', said.join('\n'));
    await arrow('empty.txt', () => []);
    assert.ok(entryOf('empty.txt').includes(git('hash-object', '-t', 'blob', '/dev/null').trim()));
  });

  const commitIndex = (message: string) => git('commit', '-q', '--no-gpg-sign', '-m', message);
});

/** @covers REQ-CMT-030, REQ-CMT-031, REQ-EDT-007 */
describe('IT-EDT-007 — no part of a filtered file is staged, unstaged or rolled back', function () {
  this.timeout(60_000);
  beforeEach(start);
  afterEach(end);

  it('refuses each of the three, and still takes a part of an ordinary file', async () => {
    for (const name of ['f.txt', 'plain.txt']) write(name, 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\n');
    commit('two files');
    for (const name of ['f.txt', 'plain.txt']) write(name, 'ONE\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine more\n'.replace('ONE', 'one more'));
    const { repositories } = await api();
    await repositories.rescan();
    const change = (line: number) => ({ originalStartLineNumber: line, originalEndLineNumber: line, modifiedStartLineNumber: line, modifiedEndLineNumber: line });
    const changes = [change(1), change(9)];
    const before = entryOf('f.txt');
    await vscode.commands.executeCommand('gongjubao.stageChange', file('f.txt'), changes, 0);
    assert.equal(entryOf('f.txt'), before, 'nothing staged');
    assert.match(said.join('\n'), /^f\.txt goes through a filter/m);
    const text = readFileSync(file('f.txt').fsPath, 'utf8');
    (vscode.window as unknown as Record<string, unknown>).showWarningMessage = async (message: string) => { said.push(message); return 'Rollback'; };
    said = [];
    await vscode.commands.executeCommand('gongjubao.rollbackChange', file('f.txt'), changes, 0);
    assert.equal(readFileSync(file('f.txt').fsPath, 'utf8'), text, 'nothing rolled back');
    assert.match(said.join('\n'), /^f\.txt goes through a filter/m);
    git('add', '--', 'f.txt');
    const staged = entryOf('f.txt');
    said = [];
    await vscode.commands.executeCommand('gongjubao.unstageChange', file('f.txt'), changes, 0);
    assert.equal(entryOf('f.txt'), staged, 'nothing unstaged');
    // The control.
    await vscode.commands.executeCommand('gongjubao.stageChange', file('plain.txt'), changes, 0);
    assert.match(git('show', ':plain.txt'), /^one more\n[^]*\nnine\n$/);
  });

  it('refuses a part when the file gets a filter after the first check, and when git cannot say', async () => {
    const lines = (first: string) => `${first}\ntwo\nthree\n`;
    write('plain.txt', lines('one'));
    commit('a file');
    write('plain.txt', lines('ONE'));
    const { repositories } = await api();
    await repositories.rescan();
    const change = { originalStartLineNumber: 1, originalEndLineNumber: 1, modifiedStartLineNumber: 1, modifiedEndLineNumber: 1 };
    const before = entryOf('plain.txt');
    const attributes = readFileSync(file('.gitattributes').fsPath, 'utf8');
    // At the end of the first check. The filter has no command, so git reads the same content as before.
    let changed = false;
    const observer = repositories.git.observe((record) => {
      if (changed || subcommandOf(record.args) !== 'check-attr' || !record.args.includes('plain.txt')) return;
      changed = true;
      write('.gitattributes', 'plain.txt filter=none\n');
    });
    try {
      await vscode.commands.executeCommand('gongjubao.stageChange', file('plain.txt'), [change], 0);
    } finally {
      observer.dispose();
    }
    assert.ok(changed, 'the control: the attributes changed');
    assert.equal(entryOf('plain.txt'), before);
    assert.match(said.join('\n'), /the filter of plain\.txt \(\.gitattributes\) changed meanwhile/);
    write('.gitattributes', attributes);
    await vscode.commands.executeCommand('gongjubao.stageChange', file('plain.txt'), [change], 0);
    assert.equal(git('show', ':plain.txt'), lines('ONE'), 'the control: the same command stages it');
    said = [];
    assert.equal(await refuseFiltered({ textOrNull: async () => null }, { root: root(), path: 'plain.txt' }), true);
    assert.match(said.join('\n'), /^git could not say if plain\.txt goes through a filter/);
  });

  it('takes no hunk of a filtered file from a comparison of two commits or of the index, and no lines of a commit', async () => {
    write('f.txt', 'one\n');
    const base = commit('one');
    write('f.txt', 'two\n');
    const changed = commit('two');
    write('f.txt', 'one\n');
    git('add', '--', 'f.txt');
    const { repositories } = await api();
    await repositories.rescan();
    const staged = entryOf('f.txt');
    const side = (revision: Parameters<typeof DiffProvider.uriFor>[0]['revision']) => DiffProvider.uriFor({ repositoryRoot: root(), path: 'f.txt', revision });
    (vscode.window as unknown as Record<string, unknown>).showWarningMessage = async (message: string, ...rest: unknown[]) => { said.push(message); return rest.at(-1); };
    for (const [left, right, command] of [
      [side({ kind: 'commit', rev: base }), side({ kind: 'commit', rev: changed }), 'gongjubao.applyHunk'],
      [side(HEAD), side(INDEX), 'gongjubao.revertHunk'],
    ] as const) {
      said = [];
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await vscode.commands.executeCommand('vscode.diff', left, right, 'f.txt');
      await waitFor(() => vscode.window.activeTextEditor?.document.uri.toString() === right.toString(), 'the diff');
      await vscode.commands.executeCommand(command);
      assert.match(said.join('\n'), /^f\.txt goes through a filter/m, command);
      assert.equal(entryOf('f.txt'), staged);
      assert.equal(readFileSync(file('f.txt').fsPath, 'utf8'), 'one\n');
    }
    said = [];
    const patch = git('show', '--format=', changed, '--', 'f.txt');
    await applyCommitChange(repositories as never, { root: root(), hash: changed, path: 'f.txt', patch, reverse: false, lines: true });
    assert.equal(readFileSync(file('f.txt').fsPath, 'utf8'), 'one\n');
    assert.match(said.join('\n'), /^f\.txt goes through a filter/m);
  });

  it('refuses a part whose text is not UTF-8, and changes no byte of it', async () => {
    const { writeFileSync } = await import('node:fs');
    const bytes = (text: string) => writeFileSync(file('raw.txt').fsPath, Buffer.from(text, 'latin1'));
    bytes('a\nm\xe9\n');
    commit('a file');
    bytes('a\nt\xe9\n');
    const { repositories } = await api();
    await repositories.rescan();
    const before = entryOf('raw.txt');
    const changes = [{ originalStartLineNumber: 2, originalEndLineNumber: 2, modifiedStartLineNumber: 2, modifiedEndLineNumber: 2 }];
    await vscode.commands.executeCommand('gongjubao.stageChange', file('raw.txt'), changes, 0);
    assert.equal(entryOf('raw.txt'), before);
    assert.match(said.join('\n'), /^raw\.txt has text here that is not UTF-8/m);
    assert.equal(readFileSync(file('raw.txt').fsPath).toString('latin1'), 'a\nt\xe9\n');
  });
});

/** @covers REQ-CNF-017, REQ-CNF-040 */
describe('IT-CNF-017 — a conflicted file with a filter is not merged as the text that git stores', function () {
  this.timeout(60_000);
  beforeEach(start);
  afterEach(end);

  async function conflicted(name: string): Promise<void> {
    write(name, 'one\ntwo\nthree\n');
    commit('base');
    git('checkout', '-q', '-b', 'incoming');
    write(name, 'one\ntheirs\nthree\n');
    commit('theirs');
    git('checkout', '-q', '-');
    write(name, 'one\nours\nthree\n');
    commit('ours');
    try { git('merge', 'incoming'); } catch { /* The conflict is the point. */ }
    await (await api()).repositories.rescan();
  }
  const mergeTabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => tab.label.startsWith('Merge '));

  it('refuses the merge view and says how to resolve it; an ordinary file opens', async () => {
    await conflicted('f.txt');
    await vscode.commands.executeCommand('gongjubao.openMergeEditor', file('f.txt'));
    assert.equal(mergeTabs().length, 0);
    assert.match(said.join('\n'), /^f\.txt goes through a filter or an encoding .*Accept Yours or Accept Theirs in the conflicts list, or use Open in External Merge Tool\.$/m);
    git('merge', '--abort');
    git('branch', '-D', 'incoming');
    await conflicted('plain.txt');
    await vscode.commands.executeCommand('gongjubao.openMergeEditor', file('plain.txt'));
    await waitFor(() => mergeTabs().length === 1, 'the merge view of an ordinary file');
  });

  it('gives the external merge tool the versions as they are checked out', async () => {
    await conflicted('f.txt');
    const settings = vscode.workspace.getConfiguration('gongjubao');
    await settings.update('externalTools.merge', [{ name: 'copy', command: 'cp', args: ['%2', '%4'], trustExitCode: true }], vscode.ConfigurationTarget.Global);
    try {
      await vscode.commands.executeCommand('gongjubao.externalMerge', file('f.txt'));
    } finally {
      await settings.update('externalTools.merge', undefined, vscode.ConfigurationTarget.Global);
    }
    assert.equal(readFileSync(file('f.txt').fsPath, 'utf8'), 'one\ntheirs\nthree\n');
  });
});
