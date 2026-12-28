import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, waitFor, write, giveBackViews, showStub } from '../support/harness';

/**
 * The Log's path filter and what the details pane does with a merge and with filtered paths
 * (REQ-LOG-030, REQ-LOG-062, REQ-LOG-063).
 *
 * `filters.paths` was carried and given to git with nothing able to set it; `parentDiffArgs`
 * and `onlyAffected` had no caller. The view is resolved against a stub, which is how a
 * tier-2 test sees what the extension posts.
 */

type Posted = Record<string, unknown> & { kind: string };

function stubView(): { view: unknown; posted: Posted[] } {
  const posted: Posted[] = [];
  const view = {
    visible: true,
    webview: {
      options: {}, html: '', cspSource: 'self',
      asWebviewUri: (uri: vscode.Uri) => uri,
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
      postMessage: (message: Posted) => {
        posted.push(message);
        return Promise.resolve(true);
      },
    },
    onDidChangeVisibility: new vscode.EventEmitter<void>().event,
    onDidDispose: new vscode.EventEmitter<void>().event,
    show: () => undefined,
  };
  return { view, posted };
}

async function openLog(): Promise<Posted[]> {
  const extension = await api();
  const { view, posted } = stubView();
  showStub(extension.graph, view);
  await extension.graph.receive({ kind: 'ready' });
  await waitFor(() => posted.some((message) => message.kind === 'graph'), 'the first page of rows');
  return posted;
}

const rowHashes = (posted: Posted[]): string[] => {
  const graph = posted.filter((message) => message.kind === 'graph').at(-1) as { rows: { hash: string }[] } | undefined;
  return graph?.rows.map((row) => row.hash) ?? [];
};

/** `main` and `side` each change their own file after a common commit, then merge. */
function mergeCommit(): { merge: string; first: string; second: string } {
  write('base.txt', 'base\n');
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', 'base');
  git('checkout', '-q', '-b', 'side');
  write('side.txt', 'side\n');
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', 'on side');
  git('checkout', '-q', 'main');
  write('dir/main.txt', 'main\n');
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', 'on main');
  git('merge', '-q', '--no-ff', '--no-gpg-sign', '-m', 'merge side', 'side');
  return {
    merge: git('rev-parse', 'HEAD').trim(),
    first: git('rev-parse', 'HEAD^1').trim(),
    second: git('rev-parse', 'HEAD^2').trim(),
  };
}

async function cleanUp(): Promise<void> {
  await vscode.commands.executeCommand('gongjubao.resetLogFilters');
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  try {
    git('branch', '-D', 'side');
  } catch {
    // Not created.
  }
  await reset();
}

/**
 * IT-LOG-030 — the path dimension filters the Log.
 *
 * @covers REQ-LOG-030
 */
describe('IT-LOG-030 — Filter Log by Path shows only the commits that touch the path', function () {
  after(giveBackViews);
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => cleanUp());

  it('keeps the commit under dir/ and drops the others, with a chip', async () => {
    const { first, second } = mergeCommit();
    const posted = await openLog();
    assert.ok(rowHashes(posted).includes(second), 'the control: unfiltered, the side commit is a row');
    await vscode.commands.executeCommand('gongjubao.filterByPath', ['dir']);
    await waitFor(() => !rowHashes(posted).includes(second) && rowHashes(posted).includes(first),
      `only the commits under dir/: ${rowHashes(posted).map((hash) => hash.slice(0, 7)).join(' ')}`);
    const filters = posted.filter((message) => message.kind === 'filters').at(-1) as unknown as { chips: { dimension: string }[] };
    assert.ok(filters.chips.some((chip) => chip.dimension === 'path'), 'a removable path chip');
  });

  it('drops a path outside the repository rather than passing it to git', async () => {
    mergeCommit();
    const posted = await openLog();
    await vscode.commands.executeCommand('gongjubao.filterByPath', ['../outside']);
    const filters = posted.filter((message) => message.kind === 'filters').at(-1) as unknown as { chips: { dimension: string }[] };
    assert.ok(!filters.chips.some((chip) => chip.dimension === 'path'));
  });
});

/**
 * IT-LOG-062 — a merge commit's files against each parent, and a file diffed against its parent.
 *
 * @covers REQ-LOG-062
 */
describe('IT-LOG-062 — a merge commit offers its changes to each parent separately', function () {
  after(giveBackViews);
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => cleanUp());

  it('posts one section per parent, and opens a file against the parent it is listed under', async () => {
    const { merge, first, second } = mergeCommit();
    const posted = await openLog();
    const extension = await api();
    await extension.graph.receive({ kind: 'requestDetails', hashes: [merge] });
    await waitFor(() => posted.some((message) => message.kind === 'details' && message.details !== null), 'the details');
    const details = (posted.filter((message) => message.kind === 'details').at(-1) as unknown as {
      details: { byParent: { parent: number; abbreviated: string; files: { path: string }[] }[] };
    }).details;
    assert.deepEqual(details.byParent.map((section) => [section.parent, section.abbreviated, section.files.map((file) => file.path)]), [
      [1, first.slice(0, 7), ['side.txt']],
      [2, second.slice(0, 7), ['dir/main.txt']],
    ]);

    await extension.graph.receive({ kind: 'openFileDiff', hash: merge, path: 'dir/main.txt', parent: 2 });
    await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputTextDiff, 'a diff tab');
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input as vscode.TabInputTextDiff;
    assert.ok(input.original.query.includes(`rev=${second}`), `the left side is the second parent: ${input.original.query}`);
  });

  it('posts no sections for an ordinary commit (the control)', async () => {
    const { first } = mergeCommit();
    const posted = await openLog();
    await (await api()).graph.receive({ kind: 'requestDetails', hashes: [first] });
    await waitFor(() => posted.some((message) => message.kind === 'details' && message.details !== null), 'the details');
    const details = (posted.filter((message) => message.kind === 'details').at(-1) as unknown as { details: { byParent: unknown[] } }).details;
    assert.deepEqual(details.byParent, []);
  });
});

/**
 * IT-LOG-063 — the pane is told the Log's paths, so it can show only the affected files.
 *
 * @covers REQ-LOG-063
 */
describe('IT-LOG-063 — the details carry the Log\'s path filter for the pane to restrict to', function () {
  after(giveBackViews);
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => cleanUp());

  it('posts the filtered paths with the details, and none without a filter', async () => {
    const { merge } = mergeCommit();
    const posted = await openLog();
    const extension = await api();
    const detailsPaths = async (): Promise<unknown> => {
      const before = posted.length;
      await extension.graph.receive({ kind: 'requestDetails', hashes: [merge] });
      await waitFor(() => posted.slice(before).some((message) => message.kind === 'details'), 'the details');
      return (posted.slice(before).filter((message) => message.kind === 'details').at(-1) as unknown as { details: { filteredPaths: unknown } }).details.filteredPaths;
    };
    assert.deepEqual(await detailsPaths(), []);
    await vscode.commands.executeCommand('gongjubao.filterByPath', ['dir']);
    assert.deepEqual(await detailsPaths(), ['dir']);
  });
});
