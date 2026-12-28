import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, waitFor, write, giveBackViews, showStub } from '../support/harness';

/**
 * The Log's branch filter: sections (REQ-LOG-033) and excluding a ref (REQ-LOG-034).
 *
 * It was one flat quick pick; `groupForPicker` had no caller and exclusion could only be set
 * by a caller passing it. The quick pick is stubbed: the test reads the
 * items it was given and drives the selection, the item buttons and the accept.
 */

type Item = vscode.QuickPickItem & { ref?: string };
type Posted = Record<string, unknown> & { kind: string };

/** Open the picker, let `drive` act on it, accept. Resolves to the items it last showed. */
async function pick(drive: (picker: {
  items: readonly Item[];
  select(refs: readonly string[]): void;
  button(ref: string): void;
}) => void): Promise<readonly Item[]> {
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = window.createQuickPick;
  let shown: readonly Item[] = [];
  window.createQuickPick = () => {
    const listeners: { button?: (event: { item: Item }) => void; accept?: () => void; hide?: () => void } = {};
    const none = { dispose: () => undefined };
    const picker = {
      items: [] as readonly Item[], selectedItems: [] as readonly Item[],
      canSelectMany: false, title: '', placeholder: '', matchOnDescription: false,
      onDidTriggerItemButton: (listener: (event: { item: Item }) => void) => { listeners.button = listener; return none; },
      onDidAccept: (listener: () => void) => { listeners.accept = listener; return none; },
      onDidHide: (listener: () => void) => { listeners.hide = listener; return none; },
      show: () => {
        drive({
          get items() { return picker.items; },
          select: (refs) => { picker.selectedItems = picker.items.filter((item) => item.ref !== undefined && refs.includes(item.ref)); },
          button: (ref) => {
            const item = picker.items.find((each) => each.ref === ref);
            if (item) listeners.button?.({ item });
          },
        });
        shown = picker.items;
        listeners.accept?.();
      },
      hide: () => listeners.hide?.(),
      dispose: () => undefined,
    };
    return picker;
  };
  try {
    await vscode.commands.executeCommand('gongjubao.filterByBranch');
  } finally {
    window.createQuickPick = saved;
  }
  return shown;
}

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

const rows = (posted: Posted[]): string[] =>
  (posted.filter((message) => message.kind === 'graph').at(-1) as unknown as { rows: { hash: string }[] } | undefined)
    ?.rows.map((row) => row.hash) ?? [];

/** `feature/x` and `other` each one commit off main, a tag on main, and feature/x recently checked out. */
function branches(): { onFeature: string; onOther: string; onMain: string } {
  write('base.txt', 'base\n');
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', 'base');
  git('tag', 'v-picker');
  const commitOn = (branch: string, file: string): string => {
    git('checkout', '-q', '-b', branch, 'main');
    write(file, `${branch}\n`);
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', `on ${branch}`);
    return git('rev-parse', 'HEAD').trim();
  };
  const onFeature = commitOn('feature/x', 'feature.txt');
  const onOther = commitOn('other', 'other.txt');
  git('checkout', '-q', 'main');
  write('main.txt', 'main\n');
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', 'on main');
  return { onFeature, onOther, onMain: git('rev-parse', 'HEAD').trim() };
}

async function cleanUp(): Promise<void> {
  await vscode.commands.executeCommand('gongjubao.resetLogFilters');
  git('checkout', '-q', '--force', 'main');
  for (const branch of ['feature/x', 'other']) {
    try {
      git('branch', '-D', branch);
    } catch {
      // Not created.
    }
  }
  try {
    git('tag', '-d', 'v-picker');
  } catch {
    // Not created.
  }
  await reset();
}

/**
 * IT-LOG-033 — the picker's sections, and several refs showing the union of their history.
 *
 * @covers REQ-LOG-033
 */
describe('IT-LOG-033 — the branch filter is sectioned, and two refs show their union', function () {
  after(giveBackViews);
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => cleanUp());

  it('lists HEAD, Local Branches, Tags and Recent, and main + feature/x shows both and not other', async () => {
    const { onFeature, onOther, onMain } = branches();
    const posted = await openLog();
    assert.ok(rows(posted).includes(onOther), 'the control: unfiltered, other\'s commit is a row');
    const items = await pick((picker) => picker.select(['refs/heads/main', 'refs/heads/feature/x']));
    const sections = items.filter((item) => item.kind === vscode.QuickPickItemKind.Separator).map((item) => item.label);
    for (const section of ['HEAD', 'Local Branches', 'Tags', 'Recent']) assert.ok(sections.includes(section), `${section} in ${sections.join(', ')}`);
    const recent = items.slice(items.findIndex((item) => item.label === 'Recent') + 1);
    assert.ok(recent.some((item) => item.label === 'feature/x' || item.label === 'other'), 'a branch checked out a moment ago is Recent');
    await waitFor(() => rows(posted).includes(onFeature) && rows(posted).includes(onMain) && !rows(posted).includes(onOther),
      'the union of main and feature/x, without other');
  });
});

/**
 * IT-LOG-034 — a ref excluded from the picker is subtracted from the Log, and says so.
 *
 * @covers REQ-LOG-034
 */
describe('IT-LOG-034 — excluding a ref from the branch filter hides its commits', function () {
  after(giveBackViews);
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => cleanUp());

  it('marks the ref excluded, drops its own commits, and chips it as -ref', async () => {
    const { onFeature, onOther } = branches();
    const posted = await openLog();
    const items = await pick((picker) => picker.button('refs/heads/feature/x'));
    const marked = items.filter((item) => item.ref === 'refs/heads/feature/x');
    assert.ok(marked.length > 0 && marked.every((item) => item.description === 'excluded'), 'the row says excluded');
    await waitFor(() => !rows(posted).includes(onFeature) && rows(posted).includes(onOther), 'feature/x\'s commit gone, other\'s kept');
    const filters = posted.filter((message) => message.kind === 'filters').at(-1) as unknown as { chips: { label: string }[] };
    assert.ok(filters.chips.some((chip) => chip.label.includes('-feature/x') || chip.label.includes('-refs/heads/feature/x')),
      JSON.stringify(filters.chips));
  });
});
