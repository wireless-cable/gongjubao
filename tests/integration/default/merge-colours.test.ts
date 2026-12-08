import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, statusOf, waitFor, write } from '../support/harness';

type Handler = (message: unknown) => unknown;

/**
 * The merge view's columns ask for their syntax colours and get them (REQ-CNF-044).
 *
 * @covers REQ-CNF-044
 *
 * The test plays the page: the webview's message handler and its `postMessage` are captured as
 * the panel is created, the generation is read from the page's HTML, and `requestTokens` is sent
 * as the page sends it. The sources are the index stages served as documents; the Result is the
 * session's own text, coloured in the file's language. A plain-text conflict stays plain.
 */
describe('IT-CNF-044 — every merge column is coloured as the editor colours the file', function () {
  this.timeout(60_000);

  async function conflict(name: string): Promise<void> {
    await reset();
    write(name, '// a note\nconst x = 0;\n');
    git('add', name);
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-b', 'incoming');
    write(name, '// a note\nconst x = 2;\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
    git('checkout', '-q', 'main');
    write(name, '// a note\nconst x = 1;\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
    try { git('merge', 'incoming'); } catch { /* the conflict is the point */ }
    await (await api()).repositories.rescan();
    await waitFor(() => statusOf(name) === 'UU', `${name} to be unmerged`);
  }

  /** Open the merge view, capturing the page's handler, what is posted to it, and its HTML. */
  async function open(name: string): Promise<{ handler: Handler; posted: Record<string, unknown>[]; generation: () => number }> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const create = window.createWebviewPanel as typeof vscode.window.createWebviewPanel;
    let handler: Handler | undefined;
    let panel: vscode.WebviewPanel | undefined;
    const posted: Record<string, unknown>[] = [];
    const fromPage: string[] = [];
    let created = 0;
    let disposed = false;
    window.createWebviewPanel = (...args: Parameters<typeof vscode.window.createWebviewPanel>) => {
      created++;
      panel = create(...args);
      panel.onDidDispose(() => { disposed = true; });
      const listen = panel.webview.onDidReceiveMessage.bind(panel.webview);
      const post = panel.webview.postMessage.bind(panel.webview);
      Object.defineProperty(panel.webview, 'onDidReceiveMessage', {
        configurable: true,
        value: (listener: Handler, ...rest: unknown[]) => {
          handler = listener;
          const heard = (message: unknown) => {
            fromPage.push(String((message as { type?: unknown } | null)?.type));
            return listener(message as never);
          };
          return (listen as (...a: unknown[]) => vscode.Disposable)(heard, ...rest);
        },
      });
      Object.defineProperty(panel.webview, 'postMessage', {
        configurable: true,
        value: (message: Record<string, unknown>) => {
          posted.push(message);
          return post(message);
        },
      });
      return panel;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.openMergeEditor', vscode.Uri.file(join(root(), name)));
    } finally {
      window.createWebviewPanel = create;
    }
    await waitFor(() => handler !== undefined, 'the merge view to listen');
    // The host knows the merged text only from the page's first `edit`, which the real page posts
    // before it asks for any colours. After a theme switch (IT-DIF-058 runs first in the label)
    // the page loads later, and a request sent before that found an empty merged text.
    const started = Date.now();
    await waitFor(() => fromPage.includes('edit'), 'the page to post its merged text', 30_000).catch(async (error: Error) => {
      // What the window held when the page never spoke, so the next occurrence names its cause.
      const editor = (await api()).mergeEditor as unknown as { panel?: unknown };
      const tabs = vscode.window.tabGroups.all.map((group) => `${group.viewColumn}${group.isActive ? '*' : ''}[${group.tabs.map((tab) => `${tab.label}${tab.isActive ? '*' : ''}`).join(', ')}]`);
      throw new Error(`${error.message}; ${JSON.stringify({ created, disposed, current: editor.panel === panel, visible: panel?.visible, active: panel?.active, column: panel?.viewColumn, html: panel?.webview.html.length, fromPage, focused: vscode.window.state.focused, tabs })}`);
    });
    console.log(`IT-CNF-044: the page posted its merged text after ${Date.now() - started} ms`);
    const generation = () => Number(/data-generation="(\d+)"/.exec(panel?.webview.html ?? '')?.[1] ?? -1);
    return { handler: handler as Handler, posted, generation };
  }

  async function close(): Promise<void> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    window.showWarningMessage = async () => 'Exit';
    try {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    } finally {
      window.showWarningMessage = warn;
    }
    for (const args of [['merge', '--abort'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'incoming']]) {
      try { git(...args); } catch { /* already so */ }
    }
    await reset();
  }

  afterEach(close);

  /**
   * Ask for a pane's second line; the answer posted for it, or undefined when none came
   * within `patience` ms. The page's handler does not return the host's work, so the answer is
   * waited for rather than awaited; a refusal is a wait that runs out.
   */
  async function ask(view: Awaited<ReturnType<typeof open>>, pane: unknown, generation = view.generation(), patience = 10_000) {
    const before = view.posted.length;
    // From line 1: the live page asks for its own panes too, always from line 0, so an answer
    // starting at 1 is this request's.
    view.handler({ type: 'requestTokens', pane, from: 1, to: 2, generation });
    const answered = () => view.posted.slice(before).find((message) => message.type === 'tokens' && message.pane === pane
      && (message.answer as { from?: number } | undefined)?.from === 1);
    await waitFor(() => answered() !== undefined, `colours for pane ${String(pane)}`, patience).catch(() => undefined);
    return answered() as { pane: number; answer: { lines: { line: number }[] } } | undefined;
  }

  it('colours both sides, the merged text and the base of a TypeScript conflict, and refuses what the page cannot ask', async () => {
    await conflict('m.ts');
    const view = await open('m.ts');
    // Columns in the page's order: left, merged, right, and the base the toggle shows.
    for (const pane of [0, 1, 2, 3]) {
      const answer = await ask(view, pane);
      assert.equal(answer?.pane, pane, `no colours were posted for pane ${pane}`);
      // `const x = …;`: the keyword is coloured whichever side the line came from.
      assert.ok(answer?.answer.lines.some((line) => line.line === 1), `pane ${pane}'s code line is not coloured`);
    }
    // A pane past the last, a pane given as a string, another render's generation.
    assert.equal(await ask(view, 4, view.generation(), 1_500), undefined);
    assert.equal(await ask(view, '1', view.generation(), 1_500), undefined);
    assert.equal(await ask(view, 1, view.generation() - 1, 1_500), undefined);
  });

  it('leaves a plain-text conflict plain (the control)', async () => {
    await conflict('m.txt');
    const view = await open('m.txt');
    const answer = await ask(view, 0);
    assert.ok(answer, 'the pane was not answered at all');
    assert.deepEqual(answer.answer.lines, []);
  });
});
