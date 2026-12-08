import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, rowsFor, waitFor, write } from '../support/harness';

/**
 * IT-CMT-081 — Delete… on an unversioned file where the file system has no trash.
 *
 * @covers REQ-CMT-081
 *
 * In a WSL window VS Code says *Could not move t.ttt to the trash: Unable to delete file 'vscode-remote://wsl+…/t.ttt'
 * via trash because provider does not support it.* A remote window's file system has no trash, and neither has a
 * provider an extension registers, so this one stands in for it: the row's file is served by an in-memory provider
 * (`changes.uriFor` pointed at it), and VS Code refuses its `useTrash` delete as it does in WSL.
 */
describe('IT-CMT-081 — Delete… where the file system has no trash', function () {
  this.timeout(60_000);

  const SCHEME = 'ij-notrash';
  const files = new Map<string, Uint8Array>();
  const changed = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  const provider: vscode.FileSystemProvider = {
    onDidChangeFile: changed.event,
    watch: () => new vscode.Disposable(() => undefined),
    stat: (uri) => {
      if (uri.path === '/') return { type: vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0 };
      const data = files.get(uri.path);
      if (!data) throw vscode.FileSystemError.FileNotFound(uri);
      return { type: vscode.FileType.File, ctime: 0, mtime: 0, size: data.length };
    },
    readDirectory: () => [...files.keys()].map((path) => [path.slice(1), vscode.FileType.File]),
    createDirectory: () => undefined,
    readFile: (uri) => {
      const data = files.get(uri.path);
      if (!data) throw vscode.FileSystemError.FileNotFound(uri);
      return data;
    },
    writeFile: (uri, content) => { files.set(uri.path, content); },
    delete: (uri) => {
      if (!files.delete(uri.path)) throw vscode.FileSystemError.FileNotFound(uri);
    },
    rename: () => { throw vscode.FileSystemError.NoPermissions('rename'); },
  };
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
    write('t.ttt', 'mine\n');
    files.clear();
    files.set('/t.ttt', new TextEncoder().encode('mine\n'));
    const { changes, repositories } = await api();
    await repositories.rescan();
    await waitFor(() => rowsFor(changes, 't.ttt').length === 1, 'the t.ttt row');
    const view = changes as unknown as { uriFor(entry: { path: string }): vscode.Uri };
    const uriFor = view.uriFor;
    view.uriFor = (entry) => (entry.path === 't.ttt' ? vscode.Uri.from({ scheme: SCHEME, path: '/t.ttt' }) : uriFor.call(changes, entry));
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
    files.set('/probe', new Uint8Array([1]));
    await assert.rejects(Promise.resolve(vscode.workspace.fs.delete(vscode.Uri.from({ scheme: SCHEME, path: '/probe' }), { useTrash: true })),
      (error: unknown) => error instanceof vscode.FileSystemError && /trash/i.test(error.message));
    assert.ok(files.has('/probe'), 'the refused delete removed the file');
    files.delete('/probe');
  });

  it('asks once to delete permanently, modal, and deletes only on Delete Permanently', async () => {
    const row = await setUp(['Move to Trash', 'Delete Permanently']);
    await vscode.commands.executeCommand('gongjubao.deleteUntracked', row);
    assert.deepEqual(asked.map(({ text, modal, buttons }) => ({ text, modal, buttons })), [
      { text: 'Are you sure you want to delete \'t.ttt\'?', modal: true, buttons: ['Move to Trash'] },
      { text: 'Unable to move \'t.ttt\' to the trash. Delete it permanently?', modal: true, buttons: ['Delete Permanently'] },
    ]);
    assert.equal(files.has('/t.ttt'), false, 't.ttt is still there after Delete Permanently');
    assert.deepEqual(errors, []);
  });

  it('keeps the file when deleting permanently is declined, and says nothing went wrong', async () => {
    const row = await setUp(['Move to Trash', undefined]);
    await vscode.commands.executeCommand('gongjubao.deleteUntracked', row);
    assert.equal(asked.length, 2, `asked ${JSON.stringify(asked)}`);
    assert.equal(asked[1]?.modal, true);
    assert.ok(files.has('/t.ttt'), 't.ttt was deleted although Delete Permanently was declined');
    assert.equal(new TextDecoder().decode(files.get('/t.ttt')), 'mine\n');
    assert.deepEqual(errors, []);
  });

  it('keeps a file that was added to the index while the question was open, and says why', async () => {
    // The user stages t.ttt in a terminal while *Delete it permanently?* waits, then presses Delete Permanently.
    const row = await setUp(['Move to Trash', () => { git('add', '--', 't.ttt'); return 'Delete Permanently'; }]);
    await vscode.commands.executeCommand('gongjubao.deleteUntracked', row);
    assert.equal(asked.length, 2, `asked ${JSON.stringify(asked)}`);
    assert.ok(files.has('/t.ttt'), 't.ttt was deleted for good although it was in the index by then');
    assert.deepEqual(told, ['Not deleted, no longer untracked: t.ttt.']);
    assert.deepEqual(errors, []);
  });

  it('asks nothing for a file already gone, and lists each refusal once', async () => {
    const row = await setUp(['Move to Trash']);
    // Gone before the delete: the provider refuses with FileNotFound, not the trash.
    files.delete('/t.ttt');
    await vscode.commands.executeCommand('gongjubao.deleteUntracked', row);
    assert.deepEqual(asked.map(({ text }) => text), ['Are you sure you want to delete \'t.ttt\'?'], 'a file already gone was asked about');
    assert.deepEqual(errors, []);
  });
});
