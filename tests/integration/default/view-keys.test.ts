import * as assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, withSideBySideStyle, write } from '../support/harness';

/**
 * The keys the diff and merge views name, in a running extension host.
 *
 * @covers REQ-DIF-055, REQ-DIF-073, REQ-CNF-042, REQ-DIF-115
 *
 * A key press cannot be made at this tier; the press is VS Code running the bound command, so
 * the command is what is run here. What is asserted is what the press must cause: the page in
 * front is told, the tooltip names the key the bindings hold, and a conflicting binding is seen.
 */

type Window = Record<string, unknown>;

/** Open a side-by-side tab and record what the host posts to it. */
async function sideBySidePage(name: string): Promise<{ posted: Record<string, unknown>[] }> {
  const posted: Record<string, unknown>[] = [];
  const window = vscode.window as unknown as Window;
  const create = window.createWebviewPanel as typeof vscode.window.createWebviewPanel;
  window.createWebviewPanel = (...args: Parameters<typeof vscode.window.createWebviewPanel>) => {
    const panel = create(...args);
    const post = panel.webview.postMessage.bind(panel.webview);
    Object.defineProperty(panel.webview, 'postMessage', {
      configurable: true,
      value: (message: Record<string, unknown>) => { posted.push(message); return post(message); },
    });
    return panel;
  };
  try {
    await vscode.commands.executeCommand('gongjubao.showDiff', vscode.Uri.file(join(root(), name)));
  } finally {
    window.createWebviewPanel = create;
  }
  return { posted };
}

describe('IT-DIF-055 — the diff view\'s keys reach the page, and its tooltips name the bound key', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  it('sends each key to the tab in front, and only to it', async () => {
    write('k.txt', 'one\ntwo\nthree\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'k');
    write('k.txt', 'one\nTWO\nthree\n');
    await withSideBySideStyle(async () => {
      const { posted } = await sideBySidePage('k.txt');
      const data = () => posted.find((message) => message.kind === 'data') as { keys?: Record<string, string | undefined> } | undefined;
      await waitFor(() => data() !== undefined, 'the page to be given its data');
      // The tooltips' keys, read from the bindings: bound ones named, the unbound buttons not.
      assert.deepEqual(data()?.keys, {
        previousChange: 'Alt+Up', nextChange: 'Alt+Down', copyToLeft: 'Alt+Left', copyToRight: 'Alt+Right',
        applyAllFromLeft: undefined, applyAllFromRight: undefined, showLineCommit: 'Alt+Enter',
      });

      for (const [command, action] of [
        ['gongjubao.diffView.nextChange', 'nextChange'],
        ['gongjubao.diffView.previousChange', 'previousChange'],
        ['gongjubao.diffView.copyToRight', 'copyToRight'],
        ['gongjubao.diffView.copyToLeft', 'copyToLeft'],
        ['gongjubao.diffView.applyAllFromLeft', 'applyAllFromLeft'],
        ['gongjubao.diffView.applyAllFromRight', 'applyAllFromRight'],
        // The blame key (REQ-BLM-032).
        ['gongjubao.diffView.showLineCommit', 'showLineCommit'],
      ] as const) {
        await vscode.commands.executeCommand(command);
        await waitFor(() => posted.some((message) => message.kind === 'key' && message.action === action), `${action} to reach the page`);
      }

      // The control: with another editor in front, the key is not the comparison's.
      const before = posted.length;
      await vscode.window.showTextDocument(vscode.Uri.file(join(root(), 'k.txt')), { viewColumn: vscode.ViewColumn.Active });
      await vscode.commands.executeCommand('gongjubao.diffView.nextChange');
      assert.equal(posted.slice(before).filter((message) => message.kind === 'key').length, 0);
    });
  });
});

describe('IT-DIF-055 — a binding elsewhere that takes one of these keys is seen', function () {
  this.timeout(60_000);
  let saved: string | null = null;
  let file = '';
  before(async () => {
    file = (await api()).keys.userFile();
    saved = existsSync(file) ? readFileSync(file, 'utf8') : null;
  });
  afterEach(() => {
    if (saved === null) rmSync(file, { force: true });
    else writeFileSync(file, saved);
  });

  it('reads VS Code\'s default keybindings at all — the control for the rest', async () => {
    const defaults = await (await api()).keys.defaults();
    assert.ok(defaults.length > 100, `only ${defaults.length} default bindings read`);
    assert.ok(defaults.some((binding) => binding.command === 'workbench.action.quickOpen'));
  });

  // VS Code ranks an extension's binding above its own and its built-in extensions' (keybindingsRegistry.ts), so only
  // the user's file and other extensions can take one of our keys: a stock window has no conflict to announce. The
  // window's one other extension, the fixture icon theme, binds Ctrl+F5 in the Log (`ctrl+f9` but `linux: ctrl+f5`):
  // the control, read in the platform's key.
  it('finds no conflict in a stock window, and another extension\'s binding on one of our keys', async () => {
    const keys = (await api()).keys;
    writeFileSync(file, '[]');
    const all = await keys.conflicts();
    console.log(`IT-DIF-055 conflicts: ${JSON.stringify(all.map((conflict) => [conflict.ours.key, conflict.ours.command, conflict.other.command, conflict.other.when]))}`);
    const fixture = all.filter((conflict) => conflict.other.command === 'gongjubao-fixture.refresh');
    assert.deepEqual(all.filter((conflict) => !fixture.includes(conflict)).map((conflict) => `${conflict.ours.key} ${conflict.ours.command} / ${conflict.other.command}`), []);
    assert.deepEqual(fixture.map((conflict) => [conflict.ours.command, conflict.other.key]),
      [['gongjubao.refreshLog', 'ctrl+f5']]);
  });

  it('the blame key, Alt+Enter, is taken by no default binding where the diff is in front', async () => {
    const keys = (await api()).keys;
    writeFileSync(file, '[]');
    const all = await keys.conflicts();
    const taken = all.filter((conflict) => conflict.ours.command === 'gongjubao.diffView.showLineCommit');
    console.log(`IT-DIF-055 Alt+Enter: ${JSON.stringify(taken.map((conflict) => [conflict.other.command, conflict.other.when]))}; all conflicts ${all.length}`);
    assert.deepEqual(taken.map((conflict) => conflict.other.command), []);
    // The control: a user binding on it in the diff's context is seen.
    writeFileSync(file, '[{ "key": "alt+enter", "command": "workbench.action.showCommands", "when": "activeWebviewPanelId == \'gongjubao.sideBySideDiff\'" }]');
    assert.ok((await keys.conflicts()).some((conflict) => conflict.ours.command === 'gongjubao.diffView.showLineCommit'));
  });

  it('finds a user binding on Alt+Down everywhere, and not without it', async () => {
    const keys = (await api()).keys;
    const others = async () => (await keys.conflicts()).map((conflict) => conflict.other.command);
    writeFileSync(file, '[]');
    assert.ok(!(await others()).includes('workbench.action.showCommands'));
    writeFileSync(file, '// mine\n[{ "key": "alt+down", "command": "workbench.action.showCommands" }]');
    assert.ok((await others()).includes('workbench.action.showCommands'));
  });

  it('announces a conflict once, and not one the welcome page already showed', async () => {
    const keys = (await api()).keys;
    writeFileSync(file, '[{ "key": "alt+down", "command": "workbench.action.showCommands" }]');
    const store = new Map<string, unknown>();
    const state = {
      keys: () => [...store.keys()],
      get: <T>(key: string, fallback?: T) => (store.has(key) ? store.get(key) as T : fallback),
      update: async (key: string, value: unknown) => { store.set(key, value); },
    } as unknown as vscode.Memento;
    const window = vscode.window as unknown as Window;
    const info = window.showInformationMessage;
    const told: string[] = [];
    window.showInformationMessage = async (text: string) => { told.push(text); return undefined; };
    try {
      // One notice for whatever conflicts there are (it names the first), then none again.
      await keys.announce(state);
      assert.equal(told.length, 1, told.join(' | '));
      await keys.announce(state);
      assert.equal(told.length, 1, `announced twice: ${told.join(' | ')}`);

      // The welcome page lists them and records them: a fresh state then hears nothing.
      store.clear();
      told.length = 0;
      await keys.remember(state, await keys.conflicts());
      await keys.announce(state);
      assert.deepEqual(told, []);
    } finally {
      window.showInformationMessage = info;
    }
  });

  it('names the key the user moved a command to', async () => {
    const keys = (await api()).keys;
    writeFileSync(file, JSON.stringify([
      { key: 'alt+down', command: '-gongjubao.diffView.nextChange' },
      { key: 'ctrl+alt+n', command: 'gongjubao.diffView.nextChange' },
    ]));
    assert.equal(keys.label('gongjubao.diffView.nextChange'), 'Ctrl+Alt+N');
    writeFileSync(file, '[]');
    assert.equal(keys.label('gongjubao.diffView.nextChange'), 'Alt+Down');
  });
});
