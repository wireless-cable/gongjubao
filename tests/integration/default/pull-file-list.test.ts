import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, hideBranches, reset, waitFor, write } from '../support/harness';

/**
 * IT-BRN-021 — Pull's local-changes dialog lists every file in the way, each opening its diff.
 *
 * @covers REQ-BRN-021
 *
 * The dialog stays a modal, and **Show Files (N)…** opens the whole
 * list, which stays open while a file opens its diff; Back returns to the same modal. Checkout's Show Files opens
 * the switch page instead (REQ-BRN-025, IT-BRN-025), so Pull is where the list is reached. The list is a
 * `createQuickPick`, which a test cannot answer, so it is replaced by a stand-in that accepts the file's row and
 * then Back; everything after that is the extension's own: the diff it opens and the modal it asks again.
 */
describe('IT-BRN-021 — Pull\'s Show Files lists the files in the way, each opening its diff', function () {
  this.timeout(60_000);

  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = {
    input: window.showInputBox, pick: window.showQuickPick, warn: window.showWarningMessage,
    info: window.showInformationMessage, error: window.showErrorMessage, create: window.createQuickPick,
  };
  let start = '';

  beforeEach(async () => {
    await reset();
    await hideBranches();
    start = git('rev-parse', 'HEAD').trim();
  });

  afterEach(async () => {
    // The diff the list opened reads f.txt; closed before the reset removes it.
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    Object.assign(window, {
      showInputBox: saved.input, showQuickPick: saved.pick, showWarningMessage: saved.warn,
      showInformationMessage: saved.info, showErrorMessage: saved.error, createQuickPick: saved.create,
    });
    git('checkout', '-q', '--force', 'main');
    git('reset', '-q', '--hard', start);
    git('push', '-q', '--force', 'origin', 'HEAD:main');
    await reset();
  });

  it('opens f.txt\'s diff from the list, goes Back to the same question, and pulls nothing when it is dismissed', async () => {
    // origin/main is one commit ahead and changes f.txt; the local, uncommitted change to f.txt is in its way.
    write('f.txt', 'base\n');
    git('add', 'f.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'f');
    write('f.txt', 'remote\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'remote');
    git('push', '-q', '--force', 'origin', 'HEAD:main');
    git('reset', '-q', '--hard', 'HEAD~1');
    write('f.txt', 'MY WORK\n');
    const head = git('rev-parse', 'HEAD').trim();
    await (await api()).repositories.rescan();

    const modals: { text: string; buttons: string[] }[] = [];
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      const buttons = rest.filter((item): item is string => typeof item === 'string');
      modals.push({ text, buttons });
      // The first time Show Files; the second, Escape (Don't Pull).
      return modals.length === 1 ? buttons.find((button) => button.startsWith('Show Files')) : undefined;
    };
    window.showInformationMessage = async () => undefined;
    window.showErrorMessage = async () => undefined;
    window.showInputBox = async () => 'main';
    window.showQuickPick = async () => [];

    type Item = vscode.QuickPickItem & { path?: string };
    const lists: { title: string; items: Item[] }[] = [];
    const none = () => ({ dispose: () => undefined });
    window.createQuickPick = () => {
      let accept = () => undefined as unknown;
      let hidden = () => undefined as unknown;
      const picker = {
        items: [] as Item[], selectedItems: [] as Item[], title: '', placeholder: '',
        matchOnDescription: false, ignoreFocusOut: false,
        onDidAccept: (listener: () => unknown) => { accept = listener; return none(); },
        onDidHide: (listener: () => unknown) => { hidden = listener; return none(); },
        hide: () => hidden(),
        show: () => {
          lists.push({ title: picker.title, items: picker.items });
          picker.selectedItems = picker.items.filter((item) => item.path === 'f.txt');
          accept();
          picker.selectedItems = picker.items.filter((item) => item.path === undefined);
          accept();
        },
        dispose: () => undefined,
      };
      return picker;
    };

    await vscode.commands.executeCommand('gongjubao.pull');

    assert.equal(modals.length, 2, `Back returned to the question once: ${JSON.stringify(modals)}`);
    assert.equal(modals[0]?.text, modals[1]?.text, 'the same question, asked again');
    assert.deepEqual(modals[0]?.buttons, ['Smart Pull', 'Force Pull', 'Show Files (1)…']);
    assert.equal(lists.length, 1);
    assert.match(lists[0]?.title ?? '', /origin\/main against your files/);
    assert.deepEqual(lists[0]?.items.map((item) => [item.label, item.description ?? null, item.path ?? null]),
      [['$(arrow-left) Back', null, null], ['f.txt', '', 'f.txt']]);
    await waitFor(() => vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.label.includes('f.txt'))),
      'the diff of f.txt to open from the list');
    // Dismissed: nothing pulled, the local change kept.
    assert.equal(git('rev-parse', 'HEAD').trim(), head);
    assert.equal(git('show', ':f.txt').trim(), 'base');
    assert.equal(git('status', '--porcelain=v1', '--untracked-files=no'), ' M f.txt\n');
  });
});
