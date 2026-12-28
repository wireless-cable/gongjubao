import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, root, waitFor, giveBackViews, showStub } from '../support/harness';

/**
 * IT-GIT-006 — a repository with no commits opens the log with an empty-state message.
 *
 * @covers REQ-GIT-005
 *
 * The requirement's acceptance verbatim: `git init` with zero commits opens the log with an
 * empty-state message, not an error. `emptyRepositoryMessage` was written for it and called by
 * nothing, so the pane showed no rows and said nothing; it is wired now.
 */
describe('IT-GIT-006 — a repository with no commits says so in the log', function () {
  after(giveBackViews);
  this.timeout(60_000);
  const unborn = () => join(root(), 'unborn');

  beforeEach(async () => reset());
  afterEach(async () => {
    const extension = await api();
    extension.scope.clear();
    rmSync(unborn(), { recursive: true, force: true });
    await extension.repositories.rescan();
  });

  const stubView = () => {
    const posted: Record<string, unknown>[] = [];
    const view = {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self',
        asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: Record<string, unknown>) => {
          posted.push(message);
          return Promise.resolve(true);
        },
      },
      onDidChangeVisibility: new vscode.EventEmitter<void>().event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    };
    return { view, posted };
  };

  it('posts the no-commits message, with no rows and no filter to reset', async () => {
    mkdirSync(unborn(), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', 'trunk'], { cwd: unborn() });
    const extension = await api();
    await extension.repositories.rescan();
    await waitFor(() => extension.repositories.all.some((repository) => repository.workspacePath === 'unborn'),
      'the repository with no commits to be discovered');

    extension.scope.set({ kind: 'repositories', roots: ['unborn'] });
    const { view, posted } = stubView();
    showStub(extension.graph, view);
    await extension.graph.receive({ kind: 'ready' });

    await waitFor(() => posted.some((message) => message.kind === 'filters'), 'the toolbar state');
    const state = posted.filter((message) => message.kind === 'filters').at(-1) as { unborn?: string; empty: boolean };
    assert.equal(state.unborn, 'No commits yet. The first commit will create trunk.');
    assert.equal(state.empty, false, 'not the empty-filter state, which offers a reset');
  });

  it('says nothing of the kind for a repository that has commits (the control)', async () => {
    const extension = await api();
    const { view, posted } = stubView();
    showStub(extension.graph, view);
    await extension.graph.receive({ kind: 'ready' });
    await waitFor(() => posted.some((message) => message.kind === 'filters'), 'the toolbar state');
    const state = posted.filter((message) => message.kind === 'filters').at(-1) as { unborn?: string };
    assert.equal(state.unborn, undefined);
  });
});
