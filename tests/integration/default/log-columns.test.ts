import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, shownTitles, waitFor, write, giveBackViews, showStub } from '../support/harness';
import { columnContext } from '../../../src/core/log/columns';

/**
 * The Log's columns and collapsed runs, through the messages the webview sends
 * (REQ-LOG-008, REQ-LOG-020, REQ-LOG-021).
 *
 * `toggleColumn`, `normaliseLayout` and `linearRuns` had no caller: columns
 * could be hidden only in Settings, never reordered or resized, and nothing collapsed. The
 * dragging itself is the webview's and is E2E's to drive; what the host stores, normalises and
 * sends back is here.
 */

type Posted = Record<string, unknown> & { kind: string };

async function openLog(): Promise<Posted[]> {
  const extension = await api();
  const posted: Posted[] = [];
  showStub(extension.graph, {
    visible: true,
    webview: {
      options: {}, html: '', cspSource: 'self', asWebviewUri: (uri: unknown) => uri,
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
      postMessage: (message: Posted) => { posted.push(message); return Promise.resolve(true); },
    },
    onDidChangeVisibility: () => ({ dispose: () => undefined }),
    onDidDispose: () => ({ dispose: () => undefined }),
    show: () => undefined,
  });
  await extension.graph.receive({ kind: 'ready' });
  await waitFor(() => posted.some((message) => message.kind === 'graph'), 'the rows');
  return posted;
}

type Settings = { hiddenColumns: string[]; columnLayout: { order: string[]; widths: Record<string, number> } };
const lastSettings = (posted: Posted[]): Settings =>
  (posted.filter((message) => message.kind === 'settings').at(-1) as unknown as { settings: Settings }).settings;
const rows = (posted: Posted[]): Array<{ hash: string; collapsed?: number }> =>
  (posted.filter((message) => message.kind === 'graph').at(-1) as unknown as { rows: Array<{ hash: string; collapsed?: number }> })?.rows ?? [];

/**
 * IT-LOG-020 — a column hidden from the header stays hidden.
 *
 * @covers REQ-LOG-020
 */
describe('IT-LOG-020 — the header hides and shows columns, and the choice persists', function () {
  after(giveBackViews);
  this.timeout(60_000);
  afterEach(async () => {
    await vscode.workspace.getConfiguration('gongjubao.log').update('hiddenColumns', undefined, vscode.ConfigurationTarget.Global);
  });

  it('hides Hash, keeps it hidden in a new view, shows it again, and never hides Subject', async () => {
    const extension = await api();
    let posted = await openLog();
    await extension.graph.receive({ kind: 'toggleColumn', column: 'hash' });
    assert.deepEqual(lastSettings(posted).hiddenColumns, ['hash']);
    // A new view, as after reloading the window: the choice is in the settings.
    posted = await openLog();
    await waitFor(() => posted.some((message) => message.kind === 'settings'), 'the settings');
    assert.deepEqual(lastSettings(posted).hiddenColumns, ['hash']);
    await extension.graph.receive({ kind: 'toggleColumn', column: 'subject' });
    await extension.graph.receive({ kind: 'toggleColumn', column: 'nonsense' });
    assert.deepEqual(vscode.workspace.getConfiguration('gongjubao.log').get('hiddenColumns'), ['hash'],
      'Subject cannot be hidden, and a non-column is ignored');
    await extension.graph.receive({ kind: 'toggleColumn', column: 'hash' });
    assert.deepEqual(lastSettings(posted).hiddenColumns, []);
  });
  // The header's right-click menu is VS Code's own; each item comes back as its command, with the
  // header's context, and runs as the drawn menu's item did.
  it('hides and shows a column from VS Code\'s header menu, and refuses a Show of a shown column', async () => {
    const posted = await openLog();
    const hidden = () => vscode.workspace.getConfiguration('gongjubao.log').get('hiddenColumns');
    await vscode.commands.executeCommand('gongjubao.logHideHashColumn', columnContext([]));
    assert.deepEqual(lastSettings(posted).hiddenColumns, ['hash']);
    // Would toggle Author off: the context says it shows.
    await vscode.commands.executeCommand('gongjubao.logShowAuthorColumn', columnContext(['hash']));
    assert.deepEqual(hidden(), ['hash']);
    await vscode.commands.executeCommand('gongjubao.logShowHashColumn', columnContext(['hash']));
    assert.deepEqual(lastSettings(posted).hiddenColumns, []);
    await vscode.commands.executeCommand('gongjubao.logHideAuthorColumn', columnContext([]));
    await vscode.commands.executeCommand('gongjubao.logHideDateColumn', columnContext(['author']));
    assert.deepEqual(hidden(), ['author', 'date']);
    await vscode.commands.executeCommand('gongjubao.logShowDateColumn', columnContext(['author', 'date']));
    await vscode.commands.executeCommand('gongjubao.logShowAuthorColumn', columnContext(['author']));
    assert.deepEqual(hidden(), []);
  });
});

/**
 * IT-LOG-140 — the Repository column is hidden and shown as the other columns are, and a reset keeps it hidden.
 *
 * @covers REQ-LOG-140
 */
describe('IT-LOG-140 — the Repository column can be hidden from the column menu', function () {
  after(giveBackViews);
  this.timeout(60_000);
  afterEach(async () => {
    await vscode.workspace.getConfiguration('gongjubao.log').update('hiddenColumns', undefined, vscode.ConfigurationTarget.Global);
  });

  it('hides Repository from the drawn menu and VS Code\'s, keeps it hidden through a reset, and shows it again', async () => {
    const extension = await api();
    const posted = await openLog();
    const hidden = () => vscode.workspace.getConfiguration('gongjubao.log').get('hiddenColumns');
    await extension.graph.receive({ kind: 'toggleColumn', column: 'repository' });
    assert.deepEqual(lastSettings(posted).hiddenColumns, ['repository']);
    // Reset Column Order and Widths changes the order and the widths only.
    await vscode.commands.executeCommand('gongjubao.logResetColumns', columnContext(['repository'], true));
    await extension.graph.receive({ kind: 'setColumnLayout', layout: {} });
    assert.deepEqual(hidden(), ['repository']);
    await vscode.commands.executeCommand('gongjubao.logShowRepositoryColumn', columnContext(['repository'], true));
    assert.deepEqual(lastSettings(posted).hiddenColumns, []);
    await vscode.commands.executeCommand('gongjubao.logHideRepositoryColumn', columnContext([], true));
    assert.deepEqual(hidden(), ['repository']);
  });
});

/**
 * IT-LOG-021 — the order and widths the header was dragged to persist per workspace.
 *
 * @covers REQ-LOG-021
 */
describe('IT-LOG-021 — a dragged column layout is normalised, stored per workspace, and restored', function () {
  after(giveBackViews);
  this.timeout(60_000);
  afterEach(async () => (await api()).graph.receive({ kind: 'setColumnLayout', layout: {} }));

  it('keeps the order and a sane width, drops what is not a column, and survives a new view', async () => {
    const extension = await api();
    let posted = await openLog();
    await extension.graph.receive({
      kind: 'setColumnLayout',
      layout: { order: ['hash', 'bogus', 'author'], widths: { author: 10, date: 'wide', bogus: 99, hash: 120.4 } },
    });
    const expected = { order: ['hash', 'author', 'subject', 'date'], widths: { author: 40, hash: 120 } };
    assert.deepEqual(lastSettings(posted).columnLayout, expected, 'unknown columns dropped, missing ones appended, widths at least 40');
    posted = await openLog();
    await waitFor(() => posted.some((message) => message.kind === 'settings'), 'the settings');
    assert.deepEqual(lastSettings(posted).columnLayout, expected, 'restored in a new view');
  });
  it('Reset Column Order and Widths from VS Code\'s header menu puts the default layout back', async () => {
    const extension = await api();
    const posted = await openLog();
    await extension.graph.receive({ kind: 'setColumnLayout', layout: { order: ['hash', 'author'], widths: { hash: 120 } } });
    assert.deepEqual(lastSettings(posted).columnLayout.order, ['hash', 'author', 'subject', 'date'], 'the control: a layout to reset');
    await vscode.commands.executeCommand('gongjubao.logResetColumns', columnContext([]));
    assert.deepEqual(lastSettings(posted).columnLayout, { order: ['subject', 'author', 'date', 'hash'], widths: {} });
  });
});

/**
 * IT-LOG-008 — a linear run collapses to one row carrying its count, and never swallows a ref.
 *
 * @covers REQ-LOG-008
 */
describe('IT-LOG-008 — Collapse Linear Branches folds a run into the row above it', function () {
  after(giveBackViews);
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    await vscode.workspace.getConfiguration('gongjubao.log').update('collapseLinearBranches', undefined, vscode.ConfigurationTarget.Global);
    try {
      git('tag', '-d', 'kept');
    } catch {
      // Not created.
    }
    await reset();
  });

  it('hides the two commits under the tip, keeps the tagged one, and expands again', async () => {
    const made: string[] = [];
    for (const n of [1, 2, 3, 4, 5]) {
      write(`run-${n}.txt`, `${n}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `run ${n}`);
      made.push(git('rev-parse', 'HEAD').trim());
      if (n === 2) git('tag', 'kept');
    }
    const [, kept, three, four, tip] = made as [string, string, string, string, string];
    const posted = await openLog();
    assert.ok([three, four].every((hash) => rows(posted).some((row) => row.hash === hash)), 'the control: expanded, every commit is a row');

    // Collapse while expanded, Expand while collapsed.
    const shownNow = () => shownTitles('view/title', 'gongjubao.graph', ['gongjubao.toggleCollapseLinearBranches', 'gongjubao.expandLinearBranches']);
    assert.deepEqual(await shownNow(), ['Collapse Linear Branches']);
    assert.equal(await vscode.commands.executeCommand('gongjubao.toggleCollapseLinearBranches'), true);
    await waitFor(() => !rows(posted).some((row) => row.hash === four), 'the run to fold');
    await waitFor(async () => JSON.stringify(await shownNow()) === '["Expand Linear Branches"]', 'Expand Linear Branches once collapsed');
    const shown = rows(posted);
    assert.ok(!shown.some((row) => row.hash === three), 'both commits of the run are hidden');
    assert.equal(shown.find((row) => row.hash === tip)?.collapsed, 2, 'the tip carries the count');
    assert.ok(shown.some((row) => row.hash === kept), 'a tagged commit is never swallowed');

    assert.equal(await vscode.commands.executeCommand('gongjubao.expandLinearBranches'), false);
    await waitFor(() => rows(posted).some((row) => row.hash === four), 'the run to unfold');
    await waitFor(async () => JSON.stringify(await shownNow()) === '["Collapse Linear Branches"]', 'Collapse Linear Branches again');
    assert.equal(rows(posted).find((row) => row.hash === tip)?.collapsed, undefined);
  });
});
