import * as assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, subcommandOf, waitFor, hideBranches } from '../support/harness';
import { safeWindow } from '../../../src/notify/messages';

/**
 * IT-BRN-080…083 — the Branches view, over the default workspace's repository and its
 * bare remote `<root>-remote.git`. Rows are read as the tree reads them; a selection is made as a click
 * makes it (`reveal` with `select`), so the view's own handler runs.
 *
 * @covers REQ-BRN-080, REQ-BRN-081, REQ-BRN-082, REQ-BRN-083, REQ-BRN-084, REQ-BRN-085, REQ-BRN-086, REQ-BRN-087
 */
type Node = { kind: string; hash?: string; label?: string; section?: string; remote?: string; root?: string; prefix?: string; children?: Node[]; row?: { name: string; state: string }; state?: string; text?: string };

const remoteDir = (): string => `${root()}-remote.git`;
const atRemote = (...args: string[]): string => git('--git-dir', remoteDir(), ...args);
const made = ['it-brn-push', 'feature/a', 'feature/b', 'gone-x', 'it-brn-a', 'it-brn-b', 'it-brn-c', 'it-brn-old', 'it-brn-renamed', 'next', 'u1', 'u2'];
const onRemote = ['it-brn-push', 'gone-x', 'moved', 'new', 'next', 'old', 'it-brn-a', 'it-brn-b', 'it-brn-c', 'u1', 'u2', 'x1', 'x2'];

async function view() {
  const extension = await api();
  const children = (node?: Node) => extension.branchList.getChildren(node) as Node[];
  const section = (name: string, remote?: string) => children().find((node) => node.kind === 'section' && node.section === name && node.remote === remote)!;
  /** Every branch row of a section, folders opened, as `[label, description]`. */
  const rows = (node: Node): Node[] => children(node).flatMap((each) => (each.kind === 'folder' ? rows(each) : [each]));
  const said = (node: Node) => String(extension.branchList.getTreeItem(node).description ?? '');
  return { extension, children, section, rows, said };
}

describe('IT-BRN-080…083 — the Branches view', function () {
  this.timeout(60_000);
  beforeEach(hideBranches);

  beforeEach(async () => {
    await reset();
    (await api()).scope.clear();
  });
  afterEach(async () => {
    git('checkout', '-q', 'main');
    for (const name of made) try { git('branch', '-D', name); } catch { /* not made */ }
    for (const name of onRemote) try { atRemote('branch', '-D', name); } catch { /* not there */ }
    git('remote', 'set-url', 'origin', remoteDir());
    git('fetch', '-q', '--prune', 'origin');
    await (await api()).repositories.rescan();
    await (await api()).branchList.refresh();
  });

  it('IT-BRN-080 — a repository selected in Repositories or Worktrees keeps its branches listed', async () => {
    const { extension, children } = await view();
    const repository = extension.repositories.all.find((each) => each.root === root())!;
    await extension.branchList.refresh();
    const sections = () => children().filter((node) => node.kind === 'section').map((node) => `${node.section}:${node.remote ?? ''}`);
    assert.ok(sections().includes('local:'), `the control: Local is listed with no scope: ${JSON.stringify(sections())}`);
    // The scope holds workspace paths (`''` for the folder itself), as the Repositories view's selection sets it.
    extension.scope.set({ kind: 'repositories', roots: [repository.workspacePath] });
    try {
      assert.ok(sections().includes('local:'), `selecting ${JSON.stringify(repository.workspacePath)} emptied Branches: ${JSON.stringify(children())}`);
    } finally {
      extension.scope.clear();
    }
  });

  it('IT-BRN-080 — a hidden character of a name is its code in the row, its folder, its tooltip and its label, and the row keeps the name', async () => {
    const names = ['it-hid/a', 'it-hid/a\u200b', 'it-h\u202eid/x', 'it-h\u202eid/y'];
    for (const name of names) git('branch', name);
    try {
      const { extension, children, section, rows } = await view();
      await extension.branchList.refresh();
      const local = rows(section('local')).filter((node) => names.some((name) => name.endsWith(`/${node.label}`)));
      const shown = [...children(section('local')), ...local].map((node) => extension.branchList.getTreeItem(node))
        .map((item) => [typeof item.label === 'string' ? item.label : item.label?.label, item.accessibilityInformation?.label.split(',')[0], item.tooltip]);
      const said = JSON.stringify(shown);
      assert.ok(shown.some(([label]) => label === 'it-h⟨U+202E⟩id'), said);
      assert.ok(shown.some(([label, words, tooltip]) => label === 'a⟨U+200B⟩' && words === 'it-hid/a⟨U+200B⟩' && tooltip === 'refs/heads/it-hid/a⟨U+200B⟩'), said);
      assert.ok(!/[\u200b\u202e]/.test(said), said);
      assert.ok(local.some((node) => node.label === 'a\u200b'), 'the row keeps the name');
    } finally {
      for (const name of names) git('branch', '-D', name);
    }
  });

  it('IT-BRN-080 — a question in the popup shows each hidden character of a name, and a notification keeps ordinary text', async () => {
    const window = vscode.window as unknown as Record<string, unknown>;
    const { showWarningMessage } = window;
    const shown: unknown[] = [];
    window.showWarningMessage = async (text: string, options?: { detail?: string }) => { shown.push(text, options?.detail); };
    const text = 'x/\u{1f469}\u200d\u{1f4bb} \u0645\u06cc\u200c\u062e\u0648';
    const coded = 'x/\u{1f469}⟨U+200D⟩\u{1f4bb} \u0645\u06cc⟨U+200C⟩\u062e\u0648';
    try {
      await safeWindow.showWarningMessage(text, { modal: true, detail: text });
      await safeWindow.showWarningMessage(text);
      await safeWindow.showWarningMessage('a\u200db\u200c');
    } finally {
      window.showWarningMessage = showWarningMessage;
    }
    assert.deepEqual(shown, [coded, coded, text, undefined, 'a⟨U+200D⟩b⟨U+200C⟩', undefined]);
  });

  it('IT-BRN-080 — Local first with the checked-out branch, a prefix folder, origin\'s fetched copies, and an upstream gone', async () => {
    git('branch', 'feature/a');
    git('branch', 'feature/b');
    git('branch', 'gone-x');
    git('push', '-q', '-u', 'origin', 'gone-x');
    atRemote('branch', '-D', 'gone-x');
    git('fetch', '-q', '--prune', 'origin');
    const { extension, children, section, rows, said } = await view();
    await vscode.commands.executeCommand('gongjubao.branchList.refresh');

    // The control: one repository, so the sections are the top level (no heading).
    assert.deepEqual(children().map((node) => node.kind === 'section' ? `${node.section}:${node.remote ?? ''}` : node.kind),
      ['local:', 'remote:origin', 'server:origin']);
    const local = children(section('local'));
    const current = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    assert.equal(local[0]?.label, current, 'the checked-out branch is first');
    assert.equal((extension.branchList.getTreeItem(local[0]).iconPath as vscode.ThemeIcon).id, 'check');
    const folder = local.find((node) => node.kind === 'folder');
    assert.equal(folder?.prefix, 'feature');
    assert.deepEqual(folder?.children?.map((node) => node.label), ['a', 'b']);

    const gone = local.find((node) => node.label === 'gone-x')!;
    assert.equal(said(gone), '→ origin/gone-x gone');
    // REQ-BRN-085: *gone* is a FileDecoration on the label, in the warning colour, not an icon of its own.
    const goneItem = extension.branchList.getTreeItem(gone);
    assert.equal((goneItem.iconPath as vscode.ThemeIcon).id, 'git-branch');
    assert.ok(goneItem.resourceUri, 'the row carries the URI its decoration is found by');
    const decoration = extension.branchList.provideFileDecoration(goneItem.resourceUri!) as vscode.FileDecoration | undefined;
    assert.equal((decoration?.color as vscode.ThemeColor | undefined)?.id, 'list.warningForeground');
    assert.match(decoration?.tooltip ?? '', /gone/);
    // The control: a branch with its upstream has no decoration.
    const plain = local.find((node) => node.label === current)!;
    const plainUri = extension.branchList.getTreeItem(plain).resourceUri;
    assert.equal(plainUri ? extension.branchList.provideFileDecoration(plainUri) : undefined, undefined);
    assert.match(extension.branchList.getTreeItem(gone).accessibilityInformation?.label ?? '', /upstream gone/);

    const origin = rows(section('remote', 'origin')).map((node) => node.label);
    assert.ok(origin.includes('main'), `origin lists main: ${origin.join(', ')}`);
    assert.ok(!origin.includes('HEAD'), 'origin/HEAD is not a branch');
    assert.match(said(section('remote', 'origin')), /^(fetched .+|never fetched) · \d+$/);
  });

  it('IT-BRN-081 — opening Remote asks the server once: same, moved, not fetched, deleted; a failure retries', async () => {
    atRemote('branch', 'moved', 'main');
    atRemote('branch', 'old', 'main');
    git('fetch', '-q', 'origin');
    // Then, at the server only: `moved` moves, `new` appears, `old` goes.
    git('commit', '-q', '--allow-empty', '-m', 'it-brn-081 moved');
    git('push', '-q', 'origin', 'HEAD:refs/heads/moved');
    git('update-ref', 'refs/remotes/origin/moved', 'HEAD~1');
    atRemote('branch', 'new', 'main');
    atRemote('branch', '-D', 'old');
    const { extension, section, rows, said } = await view();
    const asked: string[][] = [];
    const watching = extension.repositories.git.observe((record) => {
      if (subcommandOf(record.args) === 'ls-remote') asked.push(record.args.slice(record.args.indexOf('ls-remote')));
    });
    try {
      // Closed and unasked until opened: reading the refs asks the server nothing.
      await extension.branchList.refresh();
      assert.deepEqual(asked, [], 'the server was asked before the section was opened');
      // The view focused and its sections closed first, so the reveal is an opening. In the full `default1`
      // half, without the focus, the reveal read nothing and no expand came (probed: no ls-remote, the
      // view's server state empty, `visible` true); which earlier suite leaves the pane so is not traced.
      await vscode.commands.executeCommand('gongjubao.branches.focus');
      await vscode.commands.executeCommand('gongjubao.branchList.collapseAll');
      await extension.branchListTree.reveal(section('server', 'origin'), { expand: true });
      await waitFor(() => asked.length > 0, 'opening Remote to ask the server');
      await extension.branchList.asking;
      assert.deepEqual(asked, [['ls-remote', '--heads', '--end-of-options', 'origin']]);
      const states = Object.fromEntries(rows(section('server', 'origin')).map((node) => [node.row?.name, said(node)]));
      assert.equal(states.main, 'same as fetched');
      assert.match(states.moved ?? '', /^moved to [0-9a-f]{8}$/);
      assert.equal(states.new, 'not fetched');
      assert.equal(states.old, 'deleted on the server');

      // Offline: the failure row, the last answer kept under its time; clicking the failure asks again.
      git('remote', 'set-url', 'origin', join(root(), 'no-such-remote.git'));
      await vscode.commands.executeCommand('gongjubao.branchList.refreshRemote', section('server', 'origin'));
      const after = (await view()).children(section('server', 'origin'));
      const failed = after.find((node) => node.kind === 'status' && node.state === 'failed')!;
      assert.ok(failed, 'a failure row');
      assert.ok(after.some((node) => node.kind === 'status' && node.state === 'offline'), 'the last listing\'s time');
      assert.ok(after.some((node) => node.kind === 'server' && node.row?.name === 'new'), 'the last listing kept');
      const retry = extension.branchList.getTreeItem(failed).command!;
      asked.length = 0;
      git('remote', 'set-url', 'origin', remoteDir());
      await vscode.commands.executeCommand(retry.command, ...(retry.arguments ?? []));
      assert.equal(asked.length, 1, 'Retry asks once');
      assert.ok(!(await view()).children(section('server', 'origin')).some((node) => node.kind === 'status'), 'listed again');
    } finally {
      watching.dispose();
    }
  });

  it('IT-BRN-082 — a click sets the Log\'s branch filter to the row, replacing it', async () => {
    git('branch', 'feature/a');
    const { extension, section, rows } = await view();
    await extension.branchList.refresh();
    const graph = extension.graph as unknown as { filterByBranch(refs?: readonly string[]): Promise<void> };
    const original = graph.filterByBranch;
    const set: (readonly string[] | undefined)[] = [];
    graph.filterByBranch = async (refs) => { set.push(refs); };
    try {
      const row = rows(section('local')).find((node) => node.label === 'feature/a');
      assert.ok(row, 'the control: the row exists (one `feature/` branch does not fold)');
      await extension.branchListTree.reveal(row, { select: true, focus: false });
      await waitFor(() => set.length > 0, 'the selection to reach the Log');
      assert.deepEqual(set, [['refs/heads/feature/a']]);
      // A second click (or Escape) on the page unchooses it: the page sends the emptied choice, and
      // the Log's filter goes with it.
      const id = extension.branchListTree.posted.at(-1)?.rows.find((each) => each.label === 'feature/a')?.id;
      assert.ok(id, 'the control: the page drew the row');
      await extension.branchListTree.receive({ type: 'select', ids: [], focus: id });
      await waitFor(() => extension.branchListTree.selection.length === 0, 'the control: the second click emptied the choice');
      await waitFor(() => set.length > 1, 'the emptied selection to reach the Log');
      assert.deepEqual(set.at(-1), [], 'the branch filter cleared');
    } finally {
      graph.filterByBranch = original;
    }
  });

  it('IT-BRN-083 — Fetch This Branch, Copy Branch Names, and three selected open the three-pane compare', async () => {
    atRemote('branch', 'new', 'main');
    const { extension, section, rows, said } = await view();
    await extension.branchList.refresh();
    await extension.branchList.askServer(root(), 'origin');
    const fresh = rows(section('server', 'origin')).find((node) => node.row?.name === 'new')!;
    assert.equal(said(fresh), 'not fetched', 'the control: not fetched before');
    await vscode.commands.executeCommand('gongjubao.branchList.fetchBranch', fresh);
    assert.equal(git('rev-parse', 'refs/remotes/origin/new').trim(), atRemote('rev-parse', 'new').trim());
    const fetched = rows(section('server', 'origin')).find((node) => node.row?.name === 'new')!;
    assert.equal(said(fetched), 'same as fetched');

    // Three branches, each a different version of one file, so the compare needs no file picked.
    for (const [name, text] of [['it-brn-a', 'one\n'], ['it-brn-b', 'two\n'], ['it-brn-c', 'three\n']] as const) {
      git('checkout', '-q', '-b', name);
      writeFileSync(join(root(), 'it-brn-083.txt'), text);
      git('add', 'it-brn-083.txt');
      git('commit', '-q', '-m', name);
      git('checkout', '-q', '-');
    }
    await extension.branchList.refresh();
    const three = rows(section('local')).filter((node) => node.label?.startsWith('it-brn-'));
    assert.equal(three.length, 3);

    await vscode.commands.executeCommand('gongjubao.branchList.copyName', three[0], three);
    assert.equal(await vscode.env.clipboard.readText(), 'it-brn-a\nit-brn-b\nit-brn-c');

    const shown: unknown[][] = [];
    const show = extension.threeWay.show;
    extension.threeWay.show = async (...args) => { shown.push(args); };
    try {
      await vscode.commands.executeCommand('gongjubao.branchList.compare', three[0], three);
    } finally {
      extension.threeWay.show = show;
    }
    assert.deepEqual(shown, [[
      'it-brn-083.txt',
      { ours: 'refs/heads/it-brn-a', base: 'refs/heads/it-brn-b', theirs: 'refs/heads/it-brn-c' },
      { ours: 'it-brn-a', base: 'it-brn-b', theirs: 'it-brn-c' },
      { root: root() },
    ]]);
  });

  it('IT-BRN-083 — the F2 key renames a local branch; Fetch and Checkout fetches a server branch and checks it out', async () => {
    git('branch', 'it-brn-old');
    atRemote('branch', 'next', 'main');
    const { extension, section, rows } = await view();
    await vscode.commands.executeCommand('gongjubao.branchList.refresh');

    const window = vscode.window as unknown as Record<string, unknown>;
    const ask = window.showInputBox;
    window.showInputBox = async () => 'it-brn-renamed';
    try {
      await vscode.commands.executeCommand('gongjubao.branchList.rename', rows(section('local')).find((node) => node.label === 'it-brn-old'));
    } finally {
      window.showInputBox = ask;
    }
    assert.equal(git('branch', '--list', 'it-brn-old').trim(), '', 'the old name is gone');
    assert.match(git('branch', '--list', 'it-brn-renamed'), /it-brn-renamed/);

    await extension.branchList.askServer(root(), 'origin');
    const next = rows(section('server', 'origin')).find((node) => node.row?.name === 'next');
    assert.equal(next?.row?.state, 'notFetched', 'the control: not fetched before');
    await vscode.commands.executeCommand('gongjubao.branchList.fetchAndCheckout', next);
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'next');
    assert.equal(git('rev-parse', '--abbrev-ref', 'next@{upstream}').trim(), 'origin/next');
  });

  it('IT-BRN-083 — Push on a local branch row pushes that branch, not the checked-out one', async () => {
    git('branch', 'it-brn-push');
    git('push', '-q', '-u', 'origin', 'it-brn-push');
    const tree = git('rev-parse', 'it-brn-push^{tree}').trim();
    const pushed = git('commit-tree', '--no-gpg-sign', tree, '-p', 'it-brn-push', '-m', 'on it-brn-push').trim();
    git('update-ref', 'refs/heads/it-brn-push', pushed);
    git('commit', '-q', '--allow-empty', '-m', 'on main, not to be pushed');
    const main = atRemote('rev-parse', 'main').trim();
    const { extension, section, rows } = await view();
    await extension.repositories.rescan();
    await extension.branchList.refresh();
    const row = rows(section('local')).find((node) => node.label === 'it-brn-push');
    assert.ok(row, 'the control: the branch has a row');
    const local = () => [git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads'), git('rev-parse', 'HEAD'), git('ls-files', '-s'), git('status', '--porcelain=v2')].join('\n');
    const before = local();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, warn: window.showWarningMessage, error: window.showErrorMessage, info: window.showInformationMessage };
    const said: string[] = [];
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => items.find((item) => item.label.includes('Push'));
    for (const name of ['showWarningMessage', 'showErrorMessage', 'showInformationMessage']) window[name] = async (text: string) => { said.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.push', row);
    } finally {
      Object.assign(window, { showQuickPick: saved.pick, showWarningMessage: saved.warn, showErrorMessage: saved.error, showInformationMessage: saved.info });
    }
    assert.equal(atRemote('rev-parse', 'it-brn-push').trim(), pushed, `the row's branch did not reach the remote: ${JSON.stringify(said)}`);
    assert.equal(atRemote('rev-parse', 'main').trim(), main, 'the checked-out branch was pushed');
    assert.equal(local(), before, 'the push changed a local ref, the index or the working tree');
  });

  it('IT-BRN-080 — a slower older read never puts its list over a newer one', async () => {
    const { extension, section, rows } = await view();
    await extension.branchList.refresh();
    const source = extension.repositories.git as unknown as { records(...args: [readonly string[], unknown]): Promise<unknown> };
    const records = source.records;
    let holds = false;
    let kept = 0;
    let answered = () => {};
    let release = () => {};
    const first = new Promise<void>((resolve) => { answered = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    source.records = async (...args) => {
      if (args[0][0] !== 'for-each-ref') return records.apply(source, args);
      const hold = holds;
      const answer = await records.apply(source, args);
      if (hold) { kept += 1; answered(); await held; }
      return answer;
    };
    try {
      // Only the calls that this refresh makes at once are held, not those of another reader.
      holds = true;
      const older = extension.branchList.refresh();
      holds = false;
      await Promise.race([first, older]);
      assert.ok(kept > 0, 'the control: the older read is held');
      git('branch', 'feature/a');
      await extension.branchList.refresh();
      release();
      await older;
      assert.ok(rows(section('local')).some((node) => node.label === 'feature/a'),
        `the older read's list stayed: ${rows(section('local')).map((node) => node.label).join(', ')}`);
    } finally {
      release();
      source.records = records;
    }
  });

  it('IT-BRN-084 — Search Branches finds a branch in a folded folder and in a closed section; asks no server', async () => {
    git('branch', 'feature/a');
    git('branch', 'feature/b');
    const { extension } = await view();
    await extension.branchList.refresh();
    const asked: string[] = [];
    const watching = extension.repositories.git.observe((record) => { if (subcommandOf(record.args) === 'ls-remote') asked.push('ls-remote'); });
    const graph = extension.graph as unknown as { filterByBranch(refs?: readonly string[]): Promise<void> };
    const filter = graph.filterByBranch;
    const set: (readonly string[] | undefined)[] = [];
    graph.filterByBranch = async (refs) => { set.push(refs); };
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    const offered: string[] = [];
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => {
      offered.push(...items.map((item) => item.label));
      return items.find((item) => item.label === 'feature/b');
    };
    try {
      await vscode.commands.executeCommand('gongjubao.branches.focus');
      await vscode.commands.executeCommand('gongjubao.branchList.collapseAll');
      await vscode.commands.executeCommand('gongjubao.branchList.search');
      assert.ok(offered.includes('feature/b') && offered.includes('origin/main'), `offered: ${offered.join(', ')}`);
      await waitFor(() => set.length > 0, 'the picked branch to reach the Log');
      assert.deepEqual(set.at(-1), ['refs/heads/feature/b']);
      assert.deepEqual(extension.branchListTree.selection.map((node) => (node as Node).label), ['b'], 'the folded row is revealed and selected');
      assert.deepEqual(asked, [], 'searching asks no server');
    } finally {
      window.showQuickPick = pick;
      graph.filterByBranch = filter;
      watching.dispose();
    }
  });

  it('IT-BRN-084 — Group by Prefix turns the folders off and on; Ask the Servers Again from the title asks every remote', async () => {
    git('branch', 'feature/a');
    git('branch', 'feature/b');
    const { extension, section, children } = await view();
    await extension.branchList.refresh();
    const settings = vscode.workspace.getConfiguration('gongjubao.branches');
    try {
      assert.ok(children(section('local')).some((node) => node.kind === 'folder'), 'the control: folded by default');
      await vscode.commands.executeCommand('gongjubao.branchList.ungroup');
      // A fresh read: a WorkspaceConfiguration is a snapshot.
      assert.equal(vscode.workspace.getConfiguration('gongjubao.branches').get('groupByPrefix'), false);
      await waitFor(() => !children(section('local')).some((node) => node.kind === 'folder'), 'the folders to go');
      assert.ok(children(section('local')).some((node) => node.label === 'feature/a'), 'flat, by the full name');
      await vscode.commands.executeCommand('gongjubao.branchList.groupByPrefix');
      await waitFor(() => children(section('local')).some((node) => node.kind === 'folder'), 'the folders to come back');
    } finally {
      await settings.update('groupByPrefix', undefined, vscode.ConfigurationTarget.Global);
    }

    const asked: string[][] = [];
    const watching = extension.repositories.git.observe((record) => {
      if (subcommandOf(record.args) === 'ls-remote') asked.push(record.args.slice(record.args.indexOf('ls-remote')));
    });
    try {
      await vscode.commands.executeCommand('gongjubao.branchList.refreshRemote');
      assert.deepEqual(asked, [['ls-remote', '--heads', '--end-of-options', 'origin']]);
    } finally {
      watching.dispose();
    }
  });

  it('IT-BRN-085 — a detached HEAD is a git-commit row first in Local, drawn when HEAD moves without a Refresh', async () => {
    const { extension, section, children } = await view();
    await extension.branchList.refresh();
    assert.notEqual(children(section('local'))[0]?.kind, 'detached', 'the control: on a branch');
    git('checkout', '-q', '--detach');
    const hash = git('rev-parse', '--short', 'HEAD').trim();
    // No branchList.refresh: the repository noticing HEAD move is what must redraw the view.
    await extension.repositories.rescan();
    await waitFor(() => children(section('local'))[0]?.kind === 'detached', 'the detached row');
    const row = children(section('local'))[0]!;
    const item = extension.branchList.getTreeItem(row);
    assert.equal(item.label && typeof item.label === 'object' ? item.label.label : item.label, hash);
    assert.equal((item.iconPath as vscode.ThemeIcon).id, 'git-commit');
    assert.equal(item.accessibilityInformation?.label, `detached HEAD at ${hash}, checked out here`);
    assert.ok(!children(section('local')).some((node) => extension.branchList.getTreeItem(node).iconPath instanceof vscode.ThemeIcon
      && (extension.branchList.getTreeItem(node).iconPath as vscode.ThemeIcon).id === 'check'), 'no branch is marked checked out');
  });

  it('IT-BRN-086 — Fetch This Branch and Update act on the whole selection', async () => {
    atRemote('branch', 'x1', 'main');
    atRemote('branch', 'x2', 'main');
    atRemote('branch', 'u1', 'main');
    atRemote('branch', 'u2', 'main');
    git('fetch', '-q', 'origin', 'u1:refs/remotes/origin/u1', 'u2:refs/remotes/origin/u2');
    git('branch', '-q', '--track', 'u1', 'origin/u1');
    git('branch', '-q', '--track', 'u2', 'origin/u2');
    // The server's u1 and u2 move one commit ahead; the local branches stay behind.
    const ahead = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'it-brn-086').trim();
    git('push', '-q', 'origin', `${ahead}:refs/heads/u1`, `${ahead}:refs/heads/u2`);
    git('fetch', '-q', 'origin', 'u1:refs/remotes/origin/u1', 'u2:refs/remotes/origin/u2');
    const { extension, section, rows } = await view();
    await extension.branchList.refresh();
    await extension.branchList.askServer(root(), 'origin');

    const fetches: string[][] = [];
    const watching = extension.repositories.git.observe((record) => {
      if (subcommandOf(record.args) === 'fetch') fetches.push(record.args.slice(record.args.indexOf('fetch')));
    });
    try {
      const two = rows(section('server', 'origin')).filter((node) => node.row?.name === 'x1' || node.row?.name === 'x2');
      assert.equal(two.length, 2);
      await vscode.commands.executeCommand('gongjubao.branchList.fetchBranch', two[1], two);
      assert.equal(fetches.length, 1, `one fetch: ${JSON.stringify(fetches)}`);
      assert.equal(git('rev-parse', 'refs/remotes/origin/x1').trim(), atRemote('rev-parse', 'x1').trim());
      assert.equal(git('rev-parse', 'refs/remotes/origin/x2').trim(), atRemote('rev-parse', 'x2').trim());
    } finally {
      watching.dispose();
    }

    const behind = rows(section('local')).filter((node) => node.label === 'u1' || node.label === 'u2');
    assert.equal(behind.length, 2);
    assert.notEqual(git('rev-parse', 'u1').trim(), ahead, 'the control: u1 is behind');
    await vscode.commands.executeCommand('gongjubao.update', behind[0], behind);
    assert.equal(git('rev-parse', 'u1').trim(), ahead);
    assert.equal(git('rev-parse', 'u2').trim(), ahead);
  });

  it('IT-BRN-086 — Delete and Delete on Remote on several selected rows ask once, and one Restore puts them back', async () => {
    git('branch', 'it-brn-a');
    const kept = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'it-brn-086 unmerged').trim();
    git('branch', 'it-brn-b', kept);
    const merged = git('rev-parse', 'it-brn-a').trim();
    atRemote('branch', 'x1', 'main');
    atRemote('branch', 'x2', 'main');
    git('fetch', '-q', 'origin', 'x1:refs/remotes/origin/x1', 'x2:refs/remotes/origin/x2');
    const { extension, section, rows } = await view();
    await extension.repositories.rescan();
    await extension.branchList.refresh();

    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { info: window.showInformationMessage, warn: window.showWarningMessage, error: window.showErrorMessage };
    const asked: Array<{ text: string; detail: string }> = [];
    const errors: string[] = [];
    let atNotification = '';
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      const options = rest[0] as { detail?: string } | undefined;
      asked.push({ text, detail: options?.detail ?? '' });
      return rest.find((item) => item === 'Delete Anyway' || item === 'Delete on Remote');
    };
    window.showInformationMessage = async (_text: string, ...items: string[]) => {
      atNotification = git('branch', '--list', 'it-brn-*').trim();
      return items.find((item) => item === 'Restore All');
    };
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    try {
      const two = rows(section('local')).filter((node) => node.label === 'it-brn-a' || node.label === 'it-brn-b');
      assert.equal(two.length, 2);
      await vscode.commands.executeCommand('gongjubao.deleteBranch', two[1], two);
      assert.deepEqual(errors, []);
      assert.equal(asked.length, 1, `one question: ${JSON.stringify(asked)}`);
      // Each branch with its tip, and the unmerged one's commit named.
      assert.match(asked[0]!.detail, new RegExp(`^it-brn-a at ${merged.slice(0, 7)}$`, 'm'));
      assert.match(asked[0]!.detail, new RegExp(`^it-brn-b at ${kept.slice(0, 7)} — not merged: 1 commit no other branch has$`, 'm'));
      assert.match(asked[0]!.detail, new RegExp(`^    ${kept.slice(0, 7)}\\S*  it-brn-086 unmerged$`, 'm'));
      assert.equal(atNotification, '', 'both were deleted before the offer to restore');
      assert.equal(git('rev-parse', 'refs/heads/it-brn-a').trim(), merged, 'Restore All put it-brn-a back');
      assert.equal(git('rev-parse', 'refs/heads/it-brn-b').trim(), kept, 'and it-brn-b');

      asked.length = 0;
      await extension.branchList.refresh();
      const remote = rows(section('remote', 'origin')).filter((node) => node.label === 'x1' || node.label === 'x2');
      assert.equal(remote.length, 2);
      await vscode.commands.executeCommand('gongjubao.deleteRemoteBranch', remote[0], remote);
      assert.deepEqual(errors, []);
      assert.equal(asked.length, 1, `one question: ${JSON.stringify(asked)}`);
      assert.match(asked[0]!.detail, /^origin\/x1$/m);
      assert.match(asked[0]!.detail, /^origin\/x2$/m);
      assert.equal(atRemote('branch', '--list', 'x1', 'x2').trim(), '', 'both are gone on the remote');
    } finally {
      Object.assign(window, { showInformationMessage: saved.info, showWarningMessage: saved.warn, showErrorMessage: saved.error });
    }
  });

  it('IT-BRN-086 — Delete on several rows names a symbolic branch as one, and Restore All brings it back as one', async () => {
    git('branch', 'it-brn-a');
    git('symbolic-ref', 'refs/heads/it-brn-alias', 'refs/heads/it-brn-a');
    git('branch', 'it-brn-c');
    const { extension, section, rows } = await view();
    await extension.repositories.rescan();
    await extension.branchList.refresh();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { info: window.showInformationMessage, warn: window.showWarningMessage, error: window.showErrorMessage };
    const told: string[] = [];
    const errors: string[] = [];
    let detail = '';
    window.showWarningMessage = async (_text: string, ...rest: unknown[]) => {
      detail = (rest[0] as { detail?: string } | undefined)?.detail ?? '';
      return rest.find((item) => item === 'Delete' || item === 'Delete Anyway');
    };
    window.showInformationMessage = async (text: string, ...items: string[]) => { told.push(text); return items.find((item) => item === 'Restore All'); };
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    const symbolic = () => { try { return git('symbolic-ref', '-q', 'refs/heads/it-brn-alias').trim(); } catch { return ''; } };
    try {
      const two = rows(section('local')).filter((node) => node.label === 'it-brn-alias' || node.label === 'it-brn-c');
      assert.equal(two.length, 2, 'the symbolic branch has a row');
      await vscode.commands.executeCommand('gongjubao.deleteBranch', two[1], two);
      assert.deepEqual(errors, []);
      assert.match(detail, /^it-brn-alias, a symbolic ref to it-brn-a: only the ref goes$/m);
      assert.ok(told.some((text) => text.includes('it-brn-alias → it-brn-a') && text.includes('An arrow marks a symbolic ref and the branch it points to. Only the ref is gone.')), JSON.stringify(told));
      assert.equal(symbolic(), 'refs/heads/it-brn-a', 'Restore All did not bring the symbolic ref back as one');
      assert.notEqual(git('branch', '--list', 'it-brn-a').trim(), '', 'its target went');
    } finally {
      Object.assign(window, { showInformationMessage: saved.info, showWarningMessage: saved.warn, showErrorMessage: saved.error });
      if (symbolic() !== '') git('symbolic-ref', '--delete', 'refs/heads/it-brn-alias');
    }
  });

  it('IT-BRN-087 — Copy Branch Name on a Repositories row and on a Log branch chip', async () => {
    const extension = await api();
    git('checkout', '-q', '-b', 'it-brn-a');
    await extension.repositories.rescan();
    const repository = extension.repositories.all.find((each) => each.root === root())!;
    await waitFor(() => repository.state.branch === 'it-brn-a', 'the repository to see it-brn-a checked out');

    // The control: the clipboard holds something else first.
    await vscode.env.clipboard.writeText('before');
    // A Repositories row hands its command the repository, as the tree's element.
    await vscode.commands.executeCommand('gongjubao.copyBranchName', repository);
    assert.equal(await vscode.env.clipboard.readText(), 'it-brn-a');
    // A chip hands it `invocationFor`'s `{ name, kind }`.
    await vscode.commands.executeCommand('gongjubao.copyBranchName', { name: 'origin/main', kind: 'remoteBranch' });
    assert.equal(await vscode.env.clipboard.readText(), 'origin/main');
    // A tag chip has no branch name: the clipboard is left alone.
    await vscode.commands.executeCommand('gongjubao.copyBranchName', { name: 'v1', kind: 'tag' });
    assert.equal(await vscode.env.clipboard.readText(), 'origin/main');
  });
});
