import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { chmodSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ChangesPage } from '../../../src/views/changes-page';
import { api, hideChanges, fileRows, git, quiesce, reset, root, rowsFor, skipBecause, waitFor, whileUntrusted, write } from '../support/harness';

/**
 * IT-CMT-081 — Delete… on an unversioned file where the file system has no trash.
 *
 * @covers REQ-CMT-081
 *
 * In a WSL window VS Code says *Could not move t.ttt to the trash: Unable to delete file 'vscode-remote://wsl+…/t.ttt'
 * via trash because provider does not support it.* A remote window's file system has no trash, and neither has a
 * provider an extension registers, so this one stands in for it: the row's file is served by a provider over the disk
 * (`changes.uriFor` pointed at it), and VS Code refuses its `useTrash` delete as it does in WSL.
 */
describe('IT-CMT-081 — Delete… where the file system has no trash', function () {
  this.timeout(60_000);

  const SCHEME = 'ij-notrash';
  /** The files that the provider serves are those on disk, as in a remote window; by their path in the repository. */
  const at = (path: string) => join(root(), path);
  const files = {
    has: (path: string) => existsSync(at(path)),
    get: (path: string) => readFileSync(at(path)),
    set: (path: string, content: Uint8Array) => writeFileSync(at(path), content),
    delete: (path: string) => rmSync(at(path)),
  };
  const changed = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  const provider: vscode.FileSystemProvider = {
    onDidChangeFile: changed.event,
    watch: () => new vscode.Disposable(() => undefined),
    stat: (uri) => {
      const found = statSync(uri.path, { throwIfNoEntry: false });
      if (!found) throw vscode.FileSystemError.FileNotFound(uri);
      return { type: found.isDirectory() ? vscode.FileType.Directory : vscode.FileType.File, ctime: 0, mtime: found.mtimeMs, size: found.size };
    },
    readDirectory: () => [],
    createDirectory: () => undefined,
    readFile: (uri) => readFileSync(uri.path),
    writeFile: (uri, content) => writeFileSync(uri.path, content),
    delete: async (uri) => {
      await during?.();
      rmSync(uri.path);
    },
    rename: () => { throw vscode.FileSystemError.NoPermissions('rename'); },
  };
  /** Awaited in the provider's delete, before the file goes. */
  let during: (() => Promise<void>) | undefined;
  const registration = vscode.workspace.registerFileSystemProvider(SCHEME, provider);

  const window = vscode.window as { -readonly [K in keyof typeof vscode.window]: (typeof vscode.window)[K] };
  const original = { warning: window.showWarningMessage, error: window.showErrorMessage, information: window.showInformationMessage };
  let restoreUri: (() => void) | undefined;
  /** Each question asked, with its buttons, and each error shown. */
  let asked: { text: string; modal: boolean; buttons: string[] }[] = [];
  let errors: string[] = [];
  let told: string[] = [];
  /** An answer, or what the user does while the question is open and then the answer. */
  type Answer = string | undefined | (() => string | undefined);

  /** `t.ttt` unversioned, its row's file in the provider; `answers` answers the questions in turn. */
  const setUp = async (answers: Answer[]) => {
    await reset();
    await hideChanges();
    write('t.ttt', 'mine\n');
    const { changes, repositories } = await api();
    await repositories.rescan();
    await waitFor(() => rowsFor(changes, 't.ttt').length === 1, 'the t.ttt row');
    const view = changes as unknown as { uriFor(entry: { path: string }): vscode.Uri };
    const uriFor = view.uriFor;
    view.uriFor = (entry) => (entry.path === 't.ttt' ? vscode.Uri.from({ scheme: SCHEME, path: at('t.ttt') }) : uriFor.call(changes, entry));
    restoreUri = () => { view.uriFor = uriFor; };
    asked = [];
    errors = [];
    told = [];
    window.showWarningMessage = (async (text: string, ...rest: unknown[]) => {
      const options = rest.find((item) => typeof item === 'object' && item !== null) as vscode.MessageOptions | undefined;
      asked.push({ text, modal: options?.modal === true, buttons: rest.filter((item): item is string => typeof item === 'string') });
      const answer = answers.shift();
      return typeof answer === 'function' ? answer() : answer;
    }) as typeof window.showWarningMessage;
    window.showInformationMessage = (async (text: string) => { told.push(text); return undefined; }) as typeof window.showInformationMessage;
    window.showErrorMessage = (async (text: string) => { errors.push(text); return undefined; }) as typeof window.showErrorMessage;
    return rowsFor(changes, 't.ttt')[0];
  };

  afterEach(() => {
    during = undefined;
    window.showWarningMessage = original.warning;
    window.showErrorMessage = original.error;
    window.showInformationMessage = original.information;
    restoreUri?.();
    restoreUri = undefined;
  });

  after(() => {
    registration.dispose();
    changed.dispose();
  });

  // The control. Its code is `Unknown` (measured), so the command cannot tell this refusal from another by code.
  it('the control: the provider refuses a delete to the trash, as the remote window did', async () => {
    files.set('probe', new Uint8Array([1]));
    await assert.rejects(Promise.resolve(vscode.workspace.fs.delete(vscode.Uri.from({ scheme: SCHEME, path: at('probe') }), { useTrash: true })),
      (error: unknown) => error instanceof vscode.FileSystemError && /trash/i.test(error.message));
    assert.ok(files.has('probe'), 'the refused delete removed the file');
    files.delete('probe');
  });

  it('asks once to delete permanently, modal, and deletes only on Delete Permanently', async () => {
    const row = await setUp(['Move to Trash', 'Delete Permanently']);
    await vscode.commands.executeCommand('gongjubao.deleteUntracked', row);
    assert.deepEqual(asked.map(({ text, modal, buttons }) => ({ text, modal, buttons })), [
      { text: 'Are you sure you want to delete \'t.ttt\'?', modal: true, buttons: ['Move to Trash'] },
      { text: 'Unable to move \'t.ttt\' to the trash. Delete it permanently?', modal: true, buttons: ['Delete Permanently'] },
    ]);
    assert.equal(files.has('t.ttt'), false, 't.ttt is still there after Delete Permanently');
    assert.deepEqual(errors, []);
  });

  for (const refused of [false, true]) {
    it(`takes the row away while the file is deleted, not while a question is open${refused ? ', and brings it back when the delete is refused' : ''}`, async () => {
      const { changes } = await api();
      const shown = () => rowsFor(changes, 't.ttt').length;
      const seen: number[] = [];
      const answering = (answer: string) => () => { seen.push(shown()); return answer; };
      const row = await setUp([answering('Move to Trash'), answering('Delete Permanently')]);
      during = async () => {
        seen.push(shown());
        if (refused) throw vscode.FileSystemError.NoPermissions('t.ttt');
      };
      await vscode.commands.executeCommand('gongjubao.deleteUntracked', row);
      assert.deepEqual(seen, [1, 1, 0], 'the first question, the second one, the delete');
      assert.equal(shown(), refused ? 1 : 0);
      assert.equal(errors.length, refused ? 1 : 0, JSON.stringify(errors));
    });
  }

  it('is refused in an untrusted workspace, before the question', async () => {
    const row = await setUp(['Move to Trash', 'Delete Permanently']);
    await whileUntrusted(async () => { await vscode.commands.executeCommand('gongjubao.deleteUntracked', row); });
    assert.deepEqual(asked, [{ text: 'Delete does not run in an untrusted workspace. Trust this folder to enable it.', modal: false, buttons: [] }]);
    assert.ok(files.has('/t.ttt'), 't.ttt was deleted');
  });

  it('keeps the file when deleting permanently is declined, and says nothing went wrong', async () => {
    const row = await setUp(['Move to Trash', undefined]);
    await vscode.commands.executeCommand('gongjubao.deleteUntracked', row);
    assert.equal(asked.length, 2, `asked ${JSON.stringify(asked)}`);
    assert.equal(asked[1]?.modal, true);
    assert.ok(files.has('t.ttt'), 't.ttt was deleted although Delete Permanently was declined');
    assert.equal(new TextDecoder().decode(files.get('t.ttt')), 'mine\n');
    assert.deepEqual(errors, []);
  });

  it('keeps a file that was added to the index while the question was open, and says why', async () => {
    // The user stages t.ttt in a terminal while *Delete it permanently?* waits, then presses Delete Permanently.
    const row = await setUp(['Move to Trash', () => { git('add', '--', 't.ttt'); return 'Delete Permanently'; }]);
    await vscode.commands.executeCommand('gongjubao.deleteUntracked', row);
    assert.equal(asked.length, 2, `asked ${JSON.stringify(asked)}`);
    assert.ok(files.has('t.ttt'), 't.ttt was deleted for good although it was in the index by then');
    assert.deepEqual(told, ['Not deleted, no longer untracked: t.ttt.']);
    assert.deepEqual(errors, []);
  });

  it('over the view: Delete Permanently keeps a file that was edited while the question was open, and deletes it on the next answer', async () => {
    const { changesPage } = await api();
    const page = changesPage as unknown as ChangesPage;
    const row = await setUp([]);
    await vscode.commands.executeCommand('gongjubao.changes.focus');
    await waitFor(() => page.canAsk, 'the page to run');
    const answered = async (title: string) => {
      await waitFor(() => page.question?.question.title === title, title);
      const { id, question } = page.question!;
      return { question, confirm: () => page.receive({ type: 'answer', id, confirm: true, choice: 0, checked: false }) };
    };
    const run = async (during: () => void) => {
      const done = vscode.commands.executeCommand('gongjubao.deleteUntracked', row);
      await (await answered('Are you sure you want to delete \'t.ttt\'?')).confirm();
      const second = await answered('Delete it permanently?');
      assert.match(second.question.options[0]!.text.off, /^Unable to move 't\.ttt' to the trash\.\n\n[^]*This cannot be undone\.$/);
      assert.deepEqual([second.question.confirm, second.question.safe], ['Delete Permanently', undefined]);
      during();
      await second.confirm();
      await done;
    };
    await run(() => files.set('t.ttt', new TextEncoder().encode('mine\nand an hour of work\n')));
    assert.equal(new TextDecoder().decode(files.get('t.ttt')), 'mine\nand an hour of work\n');
    assert.deepEqual(told, ['Not deleted, changed while the question was open: t.ttt.']);
    await run(() => undefined);
    assert.equal(files.has('t.ttt'), false);
    assert.deepEqual(asked, [], 'no popup');
    assert.deepEqual(errors, []);
  });

  it('asks nothing for a file already gone, and lists each refusal once', async () => {
    const row = await setUp(['Move to Trash']);
    // Gone before the delete: the provider refuses with FileNotFound, not the trash.
    files.delete('t.ttt');
    await vscode.commands.executeCommand('gongjubao.deleteUntracked', row);
    assert.deepEqual(asked.map(({ text }) => text), ['Are you sure you want to delete \'t.ttt\'?'], 'a file already gone was asked about');
    assert.deepEqual(errors, []);
  });

  /**
   * The rows read the moment the command returns, with the working tree's watcher silenced for the case: a remote
   * window can miss its events, so the row goes because the command read git's status again.
   */
  describe('the rows right after the command, with no watcher event', () => {
    let restoreWatcher: (() => void) | undefined;
    const locked = () => join(root(), 'locked');

    /** Untracked files at `paths`, their rows drawn, nothing left to refresh, then no more watcher events. */
    const loose = async (...paths: string[]) => {
      await reset();
      for (const path of paths) write(path, 'mine\n');
      const { changes, repositories } = await api();
      await repositories.rescan();
      await quiesce(repositories);
      await waitFor(() => !repositories.refreshing && paths.every((path) => rowsFor(changes, path).length === 1), 'the untracked rows');
      const manager = repositories as unknown as { onWorkingTreeChange?: unknown };
      manager.onWorkingTreeChange = () => undefined;
      restoreWatcher = () => { delete manager.onWorkingTreeChange; };
      return changes;
    };
    const answering = (...answers: string[]) => {
      window.showWarningMessage = (async (_text: string, ...rest: unknown[]) =>
        rest.find((item) => answers.includes(item as string))) as typeof window.showWarningMessage;
      window.showErrorMessage = (async (text: string) => { errors.push(text); return undefined; }) as typeof window.showErrorMessage;
      errors = [];
    };
    const shown = (changes: Parameters<typeof fileRows>[0]) => fileRows(changes).map((row) => row.path).sort();

    afterEach(() => {
      restoreWatcher?.();
      restoreWatcher = undefined;
      if (existsSync(locked())) chmodSync(locked(), 0o755);
      rmSync(locked(), { recursive: true, force: true });
    });

    it('one file', async () => {
      const changes = await loose('one.txt', 'stays.txt');
      answering('Move to Trash');
      await vscode.commands.executeCommand('gongjubao.deleteUntracked', rowsFor(changes, 'one.txt')[0]);
      assert.equal(existsSync(join(root(), 'one.txt')), false, 'the control: the file is gone');
      assert.deepEqual(shown(changes), ['stays.txt']);
    });

    it('a section row: only the file that could not be deleted stays', async function () {
      if (process.platform === 'win32' || process.getuid?.() === 0) skipBecause(this, 'no folder refuses a delete to this user');
      const changes = await loose('one.txt', 'folder/two.txt', 'locked/three.txt');
      chmodSync(locked(), 0o555);
      answering('Move to Trash', 'Delete Permanently');
      const section = changes.getChildren().find((row) => row.kind === 'section' && row.section === 'unversioned');
      assert.ok(section, 'no Unversioned Files row');
      await vscode.commands.executeCommand('gongjubao.deleteUntracked', section);
      assert.equal(existsSync(join(root(), 'one.txt')) || existsSync(join(root(), 'folder/two.txt')), false, 'the control: two files are gone');
      assert.ok(existsSync(join(locked(), 'three.txt')), 'the control: the locked folder kept its file');
      assert.equal(errors.length, 1, JSON.stringify(errors));
      assert.deepEqual(shown(changes), ['locked/three.txt']);
    });

    it('Rollback of a staged added file and an untracked one, with the button that deletes both', async () => {
      const changes = await loose('added.txt', 'loose.txt', 'stays.txt');
      git('add', '--', 'added.txt');
      const { repositories } = await api();
      await repositories.rescan();
      await waitFor(() => !repositories.refreshing && rowsFor(changes, 'added.txt')[0]?.entry?.side === 'staged', 'the staged row');
      answering('Delete 2 files: 1 untracked, 1 added');
      const rows = [rowsFor(changes, 'added.txt')[0], rowsFor(changes, 'loose.txt')[0]];
      await hideChanges();
      await vscode.commands.executeCommand('gongjubao.rollback', rows[0], rows);
      assert.equal(existsSync(join(root(), 'added.txt')) || existsSync(join(root(), 'loose.txt')), false, 'the control: both files are gone');
      assert.deepEqual(shown(changes), ['stays.txt']);
    });
  });
});
