import * as assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { skipBecause, api, reset, write, git, root, waitFor } from '../support/harness';

/**
 * The three-pane comparison, and an external diff tool when chosen (section 8.5).
 *
 * @covers REQ-DIF-050, REQ-DIF-051, REQ-DIF-060
 *
 * The page's DOM is not reachable from a test, so what is read is what the page is given: the
 * data element in its HTML, captured from the panel the command creates. The geometry and the
 * scrolling are the pure layer's, tested in UT-DIF-051…055.
 */
type Data = {
  panes: Array<{ title: string; text: string; readOnly: boolean }>;
  links: Array<Array<{ kind: string; a: [number, number]; b: [number, number] }>>;
};
type Window = Record<string, unknown>;

/** README.md with a staged change and, on top, a different working-tree change. */
async function threeVersions(): Promise<void> {
  write('README.md', 'scratch\n\nstaged line\nline three\nline four\n');
  git('add', '--', 'README.md');
  write('README.md', 'scratch\n\nstaged line\nline three\nlocal line\n');
  await (await api()).repositories.rescan();
}

/** Run the comparison and return the data its panel was given, or null if none opened. */
async function compare(): Promise<Data | null> {
  const window = vscode.window as unknown as Window;
  const create = window.createWebviewPanel as typeof vscode.window.createWebviewPanel;
  let panel: vscode.WebviewPanel | undefined;
  window.createWebviewPanel = (...args: Parameters<typeof vscode.window.createWebviewPanel>) => {
    panel = create(...args);
    return panel;
  };
  try {
    await vscode.commands.executeCommand('gongjubao.compareThreeVersions', vscode.Uri.file(join(root(), 'README.md')));
  } finally {
    window.createWebviewPanel = create;
  }
  const html = panel?.webview.html ?? '';
  const json = html.match(/<script type="application\/json" id="three-way-data">([\s\S]*?)<\/script>/)?.[1];
  return json ? JSON.parse(json) as Data : null;
}

describe('IT-DIF-050 — HEAD, Staged and Local side by side, with the blocks that differ', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  afterEach(async () => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  it('shows the three versions read from git and from disk, named, HEAD read-only', async () => {
    await threeVersions();
    const data = await compare();
    assert.ok(data, 'the three-pane view opened');
    assert.deepEqual(data.panes.map((pane) => pane.title), ['HEAD', 'Staged', 'Local']);
    assert.equal(data.panes[0]?.text, git('show', 'HEAD:README.md'));
    assert.equal(data.panes[1]?.text, git('show', ':0:README.md'));
    assert.equal(data.panes[2]?.text, readFileSync(join(root(), 'README.md'), 'utf8'));
    assert.deepEqual(data.panes.map((pane) => pane.readOnly), [true, true, false]);
  });

  it('finds the staged change between HEAD and Staged, and the local one between Staged and Local', async () => {
    await threeVersions();
    const data = await compare();
    assert.ok(data);
    assert.equal(data.links[0]?.length, 1, JSON.stringify(data.links[0]));
    assert.equal(data.links[1]?.length, 1, JSON.stringify(data.links[1]));
    assert.deepEqual(data.links[1]?.[0], { kind: 'replace', a: [4, 5], b: [4, 5] });
  });
});

describe('IT-DIF-050 — a conflicted file goes to the merge view, not to three columns', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    for (const args of [['merge', '--abort'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'incoming']]) {
      try {
        git(...args);
      } catch {
        // Already in that state.
      }
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  // Conflicts are resolved in the merge view only (the three columns showed the markers in Local),
  // so the command opens that instead, and no three-column panel is created.
  it('opens the merge view and no three-column panel', async () => {
    git('checkout', '-q', '-b', 'incoming');
    write('README.md', 'theirs\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
    git('checkout', '-q', 'main');
    write('README.md', 'ours\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
    try {
      git('merge', 'incoming');
    } catch {
      // The conflict is the point.
    }
    await (await api()).repositories.rescan();
    const window = vscode.window as unknown as Window;
    const warn = window.showWarningMessage;
    // Closing the merge view asks *Exit without applying?*; unanswered, it reopens the view.
    window.showWarningMessage = async () => 'Exit';
    try {
      assert.equal(await compare(), null, 'no three-column panel on a conflicted file');
      await waitFor(() => vscode.window.tabGroups.all.some((group) =>
        group.tabs.some((tab) => tab.label === 'Merge README.md')), 'the merge view');
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    } finally {
      window.showWarningMessage = warn;
    }
  });
});

describe('IT-DIF-060 — an external diff tool, when chosen', function () {
  this.timeout(30_000);
  const configuration = () => vscode.workspace.getConfiguration('gongjubao');
  let bin = '';
  const useTool = (command: string) => configuration().update('externalTools.diff',
    [{ name: 'Stand-in', command, args: ['-L', 'HEAD', '-L', 'Staged', '-L', 'Local', '%1', '%3', '%2'] }],
    vscode.ConfigurationTarget.Global);
  const messages = async (): Promise<{ data: Data | null; said: string[]; offered: string[][] }> => {
    const window = vscode.window as unknown as Window;
    const info = window.showInformationMessage;
    const said: string[] = [];
    const offered: string[][] = [];
    window.showInformationMessage = async (text: string, ...items: unknown[]) => {
      said.push(text);
      offered.push(items.filter((item): item is string => typeof item === 'string'));
      return undefined;
    };
    try {
      return { data: await compare(), said, offered };
    } finally {
      window.showInformationMessage = info;
    }
  };

  beforeEach(async function () {
    // The stand-in tool is a shell script; Windows runs no `#!/bin/sh`.
    if (process.platform === 'win32') skipBecause(this, 'on win32: the stand-in tool is a shell script');
    await reset();
    await configuration().update('diff.threeWayViewer', 'external', vscode.ConfigurationTarget.Global);
  });
  afterEach(async () => {
    await configuration().update('diff.threeWayViewer', undefined, vscode.ConfigurationTarget.Global);
    await configuration().update('externalTools.diff', undefined, vscode.ConfigurationTarget.Global);
    if (bin) rmSync(bin, { recursive: true, force: true });
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('starts the tool with the three labelled versions, and removes its temporary files after', async () => {
    // A stand-in tool that records what it was given and copies the two temporary files,
    // so the test reads them after they are gone.
    bin = mkdtempSync(join(tmpdir(), 'gongjubao-fake-tool-'));
    const log = join(bin, 'args');
    // The log is written last: the test starts reading when it appears, and on a slow host
    // it once read the copies before `cp` had made them (CI, minimum VS Code).
    writeFileSync(join(bin, 'tool'),
      `#!/bin/sh\ncp "$7" "${bin}/head"; cp "$8" "${bin}/staged"\nprintf '%s\\n' "$@" > "${log}.part" && mv "${log}.part" "${log}"\n`);
    chmodSync(join(bin, 'tool'), 0o755);
    await useTool(join(bin, 'tool'));
    await threeVersions();

    const data = await compare();
    assert.equal(data, null, 'no tab opened: the tool did');
    await waitFor(() => existsSync(log), 'the tool to be started');
    const args = readFileSync(log, 'utf8').trim().split('\n');
    assert.deepEqual(args.slice(0, 6), ['-L', 'HEAD', '-L', 'Staged', '-L', 'Local']);
    assert.equal(args[8], join(root(), 'README.md'), 'Local is the real file');
    assert.equal(readFileSync(join(bin, 'head'), 'utf8'), git('show', 'HEAD:README.md'));
    assert.equal(readFileSync(join(bin, 'staged'), 'utf8'), git('show', ':0:README.md'));
    await waitFor(() => !existsSync(args[6] as string), 'the temporary files to be removed once the tool exits');
  });

  it('opens the tab instead, and says why, when the tool is there but cannot start', async () => {
    bin = mkdtempSync(join(tmpdir(), 'gongjubao-broken-tool-'));
    writeFileSync(join(bin, 'tool'), '#!/nonexistent/interpreter\n');
    chmodSync(join(bin, 'tool'), 0o755);
    await useTool(join(bin, 'tool'));
    await threeVersions();
    const { data, said } = await messages();
    assert.ok(data, 'the three-pane tab opened');
    assert.ok(said.some((text) => /could not be started/.test(text)), said.join(' | '));
  });

  it('opens the tab instead, and says why, when no tool is configured', async () => {
    await threeVersions();
    const { data, said, offered } = await messages();
    assert.ok(data, 'the three-pane tab opened');
    assert.deepEqual(said, ['No external diff tool is configured for README.md, so the comparison opens here.']);
    assert.deepEqual(offered, [['Open Settings']]);
  });

  it('opens the tab instead, and names the program, when the configured tool is not on PATH', async () => {
    await useTool('gongjubao-no-such-tool');
    await threeVersions();
    const { data, said, offered } = await messages();
    assert.ok(data, 'the three-pane tab opened');
    assert.deepEqual(said, ['The external diff tool gongjubao-no-such-tool was not found, so the comparison opens here.']);
    assert.deepEqual(offered, [['Open Settings']]);
  });
});
