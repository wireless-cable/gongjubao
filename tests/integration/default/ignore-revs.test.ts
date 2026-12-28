import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, git, reset, root, waitFor, withSideBySideStyle, withWorkspaceSettings, write, giveBackViews, showStub } from '../support/harness';

/**
 * IT-BLM-034 — ignore a revision in blame from a Log or History row.
 *
 * @covers REQ-BLM-034
 *
 * A reformat commit (`reformat`) rewrites line 1 of a file the commit before it (`first`) wrote.
 * Blame names `reformat` on line 1 until the commit is ignored, and `first` after: that is the
 * annotation re-run the actions owe, measured on the annotation on screen rather than assumed.
 */
const FILE = 'ignore-revs.txt';
const IGNORE = '.git-blame-ignore-revs';

describe('IT-BLM-034 — Add to Ignore-Revs File and Ignore in Blame for This Session', function () {
  after(giveBackViews);
  this.timeout(60_000);
  type Posted = Record<string, unknown> & { kind: string };
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { info: window.showInformationMessage, warn: window.showWarningMessage };
  let said: string[] = [];

  beforeEach(async () => {
    await reset();
    said = [];
    window.showInformationMessage = async (text: string) => { said.push(`info: ${text}`); return undefined; };
    window.showWarningMessage = async (text: string) => { said.push(`warning: ${text}`); return undefined; };
  });
  afterEach(async () => {
    Object.assign(window, { showInformationMessage: saved.info, showWarningMessage: saved.warn });
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    try {
      git('config', '--unset-all', 'blame.ignoreRevsFile');
    } catch {
      // Not set by this case.
    }
    rmSync(join(root(), IGNORE), { force: true });
    await reset();
  });

  /** `first` writes the file, `reformat` changes line 1's spacing only; the file is annotated. */
  async function reformatted() {
    write(FILE, 'one\ntwo\n');
    git('add', FILE);
    git('commit', '-q', '--no-gpg-sign', '-m', 'ignore revs: first');
    const first = git('rev-parse', 'HEAD').trim();
    write(FILE, 'one  \ntwo\n');
    git('add', FILE);
    git('commit', '-q', '--no-gpg-sign', '-m', 'ignore revs: reformat');
    const reformat = git('rev-parse', 'HEAD').trim();
    const extension = await api();
    await extension.repositories.rescan();
    const uri = vscode.Uri.file(join(root(), FILE));
    const editor = await vscode.window.showTextDocument(uri);
    await extension.blame.annotate(editor);
    assert.equal(extension.blame.commitAt(uri, 1), reformat, 'the control: line 1 is the reformat\'s before anything is ignored');
    return { extension, first, reformat, uri };
  }

  /** The Log, with a page that records what it is sent. */
  async function log(extension: Awaited<ReturnType<typeof api>>) {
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
    return (hash: string) => ((posted.filter((message) => message.kind === 'graph').at(-1) as unknown as
      { rows: { hash: string; ignoredLabel?: string }[] } | undefined)?.rows ?? []).find((row) => row.hash === hash);
  }

  it('from a History row: creates the file with the full hash, re-runs the annotation, marks both lists, never twice', async () => {
    const { extension, first, reformat, uri } = await reformatted();
    const row = await log(extension);
    await waitFor(() => row(reformat) !== undefined, 'the Log to list the reformat');
    assert.equal(row(reformat)?.ignoredLabel, undefined, 'the control: not marked before');
    await vscode.commands.executeCommand('gongjubao.showHistory', uri);
    await waitFor(() => extension.history.rows().some((each) => each.hash === reformat), 'the History to list the reformat');
    assert.equal(extension.history.rows().find((each) => each.hash === reformat)?.ignored, undefined, 'the control: not marked before');
    assert.equal(existsSync(join(root(), IGNORE)), false, 'the control: no ignore-revs file yet');

    // What the History row's menu runs (`historyMenuInvocation`): the hash, abbreviated here as
    // a page could send it, and the row's file.
    await vscode.commands.executeCommand('gongjubao.addToIgnoreRevsFile', reformat.slice(0, 10), uri.toString());

    assert.equal(readFileSync(join(root(), IGNORE), 'utf8'), `${reformat}\n`, 'one full hash on a line of its own');
    await waitFor(() => extension.blame.commitAt(uri, 1) === first, 'the annotation on screen to name the commit before the reformat');
    await waitFor(() => extension.history.rows().find((each) => each.hash === reformat)?.ignored === true, 'the History row to be marked');
    assert.equal(extension.history.rows().find((each) => each.hash === first)?.ignored, undefined, 'only the ignored revision is marked');
    await waitFor(() => row(reformat)?.ignoredLabel === 'ignored by blame', 'the Log row to be marked');
    assert.equal(row(first)?.ignoredLabel, undefined);
    assert.ok(extension.history.rows().some((each) => each.hash === reformat), 'the revision stays listed');

    said = [];
    await vscode.commands.executeCommand('gongjubao.addToIgnoreRevsFile', reformat, uri.toString());
    assert.equal(readFileSync(join(root(), IGNORE), 'utf8'), `${reformat}\n`, 'no second line for the same hash');
    assert.deepEqual(said, [`info: Already in ${IGNORE}.`]);
  });

  it('from the Log\'s selection: appends after what the file had, comments and line endings kept', async () => {
    const { first, reformat } = await reformatted();
    const before = `# Formatting commits\r\n${'f'.repeat(40)} # an older one\r\n`;
    write(IGNORE, before);
    // The Log sends the clicked commit first, then the rest of the selection (`invocationFor`).
    await vscode.commands.executeCommand('gongjubao.addToIgnoreRevsFile', reformat, first);
    assert.equal(readFileSync(join(root(), IGNORE), 'utf8'), `${before}${reformat}\r\n${first}\r\n`);
  });

  it('always uses the file, also with a leftover useIgnoreRevsFile: false; git\'s empty blame.ignoreRevsFile turns it off', async () => {
    const { extension, first, reformat, uri } = await reformatted();
    write(IGNORE, `${reformat}\n`);
    const editor = await vscode.window.showTextDocument(uri);
    await withWorkspaceSettings({ 'gongjubao.blame.useIgnoreRevsFile': false }, async () => {
      await extension.blame.annotate(editor);
      await waitFor(() => extension.blame.commitAt(uri, 1) === first, 'the leftover switch to change nothing: line 1 is the commit before the reformat');
    });
    git('config', 'blame.ignoreRevsFile', '');
    await extension.blame.annotate(editor);
    await waitFor(() => extension.blame.commitAt(uri, 1) === reformat, 'git\'s empty blame.ignoreRevsFile to turn the file off');
    said = [];
    await vscode.commands.executeCommand('gongjubao.addToIgnoreRevsFile', first, uri.toString());
    assert.ok(said.some((text) => text.includes('while git\'s blame.ignoreRevsFile is set empty')), JSON.stringify(said));

    // A value naming the file before the empty one (a global file and a local "" read the same
    // way) still has git apply the file, so blame uses it and says nothing about it being off.
    write(IGNORE, `${reformat}\n`);
    git('config', '--unset-all', 'blame.ignoreRevsFile');
    git('config', '--add', 'blame.ignoreRevsFile', IGNORE);
    git('config', '--add', 'blame.ignoreRevsFile', '');
    await extension.blame.annotate(editor);
    await waitFor(() => extension.blame.commitAt(uri, 1) === first, 'a value naming the file, before an empty one, to keep the file in use');
    said = [];
    await vscode.commands.executeCommand('gongjubao.addToIgnoreRevsFile', first, uri.toString());
    assert.ok(!said.some((text) => text.includes('is set empty')), JSON.stringify(said));
  });

  it('writes to the file git\'s blame.ignoreRevsFile names, and refuses one outside the repository', async () => {
    const { extension, first, reformat, uri } = await reformatted();
    write('config/keep', '');
    git('config', 'blame.ignoreRevsFile', 'config/ignored-revs');
    await vscode.commands.executeCommand('gongjubao.addToIgnoreRevsFile', reformat);
    assert.equal(readFileSync(join(root(), 'config/ignored-revs'), 'utf8'), `${reformat}\n`);
    assert.equal(existsSync(join(root(), IGNORE)), false, 'not the default file');
    await waitFor(() => extension.blame.commitAt(uri, 1) === first, 'blame to read the configured file');

    const outside = mkdtempSync(join(tmpdir(), 'ignore-revs-'));
    try {
      git('config', 'blame.ignoreRevsFile', join(outside, 'revs'));
      said = [];
      await vscode.commands.executeCommand('gongjubao.addToIgnoreRevsFile', first);
      assert.equal(existsSync(join(outside, 'revs')), false, 'nothing written outside');
      assert.equal(said.length, 1);
      assert.match(said[0] ?? '', /^warning: The ignore-revs file git names is not inside this repository/);

      // A committed symbolic link is no way out either.
      git('config', '--unset', 'blame.ignoreRevsFile');
      writeFileSync(join(outside, 'target'), 'kept\n');
      symlinkSync(join(outside, 'target'), join(root(), IGNORE));
      await vscode.commands.executeCommand('gongjubao.addToIgnoreRevsFile', first);
      assert.equal(readFileSync(join(outside, 'target'), 'utf8'), 'kept\n', 'the link\'s target is untouched');

      // Nor one that leads nowhere, which a write would create the target of.
      rmSync(join(root(), IGNORE));
      symlinkSync(join(outside, 'absent'), join(root(), IGNORE));
      said = [];
      await vscode.commands.executeCommand('gongjubao.addToIgnoreRevsFile', first);
      assert.equal(existsSync(join(outside, 'absent')), false, 'the link\'s target was created');
      assert.match(said.join('\n'), /^warning: The ignore-revs file git names .* a symbolic link that leads nowhere/);

      // A link that stays in the repository is written through, and is still a link.
      rmSync(join(root(), IGNORE));
      write('config/real-revs', '');
      symlinkSync('config/real-revs', join(root(), IGNORE));
      await vscode.commands.executeCommand('gongjubao.addToIgnoreRevsFile', first);
      assert.equal(readFileSync(join(root(), 'config/real-revs'), 'utf8'), `${first}\n`);

      // Its folder replaced by a link out of the repository while git reads the commit.
      rmSync(join(root(), IGNORE));
      git('config', 'blame.ignoreRevsFile', 'config/late-revs');
      const { git: executor } = (await api()).repositories;
      const own = executor.run;
      let swapped = false;
      executor.run = async (...given: Parameters<typeof own>) => {
        const result = await own.apply(executor, given);
        if (!swapped && given[0].some((arg) => arg.endsWith('^{commit}'))) {
          swapped = true;
          rmSync(join(root(), 'config'), { recursive: true });
          symlinkSync(outside, join(root(), 'config'));
        }
        return result;
      };
      try {
        await vscode.commands.executeCommand('gongjubao.addToIgnoreRevsFile', first);
      } finally {
        executor.run = own;
        git('config', '--unset', 'blame.ignoreRevsFile');
      }
      assert.ok(swapped, 'the control: the folder was replaced');
      assert.equal(existsSync(join(outside, 'late-revs')), false, 'the file was made outside');
    } finally {
      rmSync(outside, { recursive: true, force: true });
      rmSync(join(root(), 'config'), { recursive: true, force: true });
    }
  });

  it('for this session: the annotation re-runs, nothing is written, and Restore Hidden Revisions brings it back', async () => {
    const { extension, first, reformat, uri } = await reformatted();
    await vscode.commands.executeCommand('gongjubao.ignoreRevisionForSession', reformat, uri.toString());
    try {
      await waitFor(() => extension.blame.commitAt(uri, 1) === first, 'the annotation to pass over the reformat');
      assert.equal(existsSync(join(root(), IGNORE)), false, 'no file written');
      // The message says how long it lasts and that nothing is written (the drawn item's tooltip did).
      const told = `info: Blame skips ${reformat.slice(0, 8)} until the window closes or Restore Hidden Revisions runs. Nothing was written.`;
      assert.ok(said.includes(told), JSON.stringify(said));
    } finally {
      await vscode.commands.executeCommand('gongjubao.restoreHiddenRevisions');
    }
    await waitFor(() => extension.blame.commitAt(uri, 1) === reformat, 'the restore to bring the reformat back');
  });
});

/**
 * IT-BLM-034, the comparison views: every blame respects the ignore file. The the side-by-side view, three-pane and merge views'
 * blame strips pass the same
 * ignore-revs file and session list as the editor's annotations, and ask again when either changes.
 */
describe('IT-BLM-034 — the side-by-side, three-pane and merge views\' blame strips respect the ignore-revs file and the session list', function () {
  this.timeout(90_000);
  type Column = { rows?: readonly { k?: string }[]; why?: string };
  const lineOne = (column: Column | undefined): string | undefined => column?.rows?.[0]?.k;

  beforeEach(async () => reset());
  afterEach(async () => {
    await vscode.commands.executeCommand('gongjubao.restoreHiddenRevisions');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    rmSync(join(root(), IGNORE), { force: true });
    try {
      git('merge', '--abort');
    } catch {
      // Not merging.
    }
    git('checkout', '-q', '--force', 'main');
    try {
      git('branch', '-D', 'side');
    } catch {
      // No side branch.
    }
    await reset();
  });

  const commit = (subject: string): string => {
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', subject);
    return git('rev-parse', 'HEAD').trim();
  };

  /** Line 1 is `first`'s, re-spaced by `reformat`: blame names `reformat` until it is passed over. */
  function reformatted(): { first: string; reformat: string } {
    write(FILE, 'one\ntwo\n');
    const first = commit('strips: first');
    write(FILE, 'one  \ntwo\n');
    return { first, reformat: commit('strips: reformat') };
  }

  /** Session list, then the file: each is passed over by the strip `read` names, which `ask` refreshes or not. */
  async function respects(read: () => string | undefined, first: string, reformat: string): Promise<void> {
    await waitFor(() => read() === reformat, 'the control: the strip names the reformat on line 1');
    await vscode.commands.executeCommand('gongjubao.ignoreRevisionForSession', reformat);
    await waitFor(() => read() === first, 'the strip to pass over the session list\'s revision');
    await vscode.commands.executeCommand('gongjubao.restoreHiddenRevisions');
    await waitFor(() => read() === reformat, 'the restore to bring the reformat back to the strip');
    await vscode.commands.executeCommand('gongjubao.addToIgnoreRevsFile', reformat);
    assert.equal(readFileSync(join(root(), IGNORE), 'utf8'), `${reformat}\n`);
    await waitFor(() => read() === first, 'the strip to pass over the ignore-revs file\'s revision');
  }

  it('the side-by-side view: a commit\'s column', async () => {
    const { first, reformat } = reformatted();
    const extension = await api();
    const sideBySide = extension.sideBySide as unknown as {
      show(comparison: unknown): Promise<boolean>; receive(message: unknown): Promise<void>;
      blame: { last?: { panes: readonly Column[] } };
    };
    await withSideBySideStyle(async () => {
      assert.ok(await sideBySide.show({ repositoryRoot: root(), path: FILE, leftPath: FILE, left: { kind: 'commit', rev: first }, right: { kind: 'commit', rev: reformat } }));
      await sideBySide.receive({ kind: 'blame', show: true });
      await respects(() => lineOne(sideBySide.blame.last?.panes[1]), first, reformat);
    });
  });

  it('the three-pane view: HEAD\'s column', async () => {
    const { first, reformat } = reformatted();
    // A local change, so the file's comparison is three columns. Without one, Staged and Local are the
    // same, and the first repository change the follower sees (REQ-DIF-092: the ignore-revs file this case
    // writes) swaps the tab for two columns and closes it. Under load that change came before the last ask,
    // so the strip was never asked again ("timed out … the ignore-revs file's revision").
    write(FILE, 'one  \ntwo\nthree\n');
    const extension = await api();
    const three = extension.threeWay as unknown as {
      show(...args: unknown[]): Promise<void>; receive(message: unknown): Promise<void>; texts: readonly string[];
      blame: { last?: { panes: readonly Column[] } };
    };
    await three.show(FILE, { ours: 'HEAD', base: ':0', theirs: null }, {}, { root: root() });
    await waitFor(() => three.texts.length === 3, 'the three-pane view');
    await three.receive({ type: 'blame', show: true });
    await respects(() => lineOne(three.blame.last?.panes[0]), first, reformat);
  });

  it('the merge view: our side\'s column', async () => {
    write(FILE, 'base\nl2\n');
    commit('strips: base');
    git('checkout', '-q', '-b', 'side');
    write(FILE, 'base\nTHEIRS\n');
    commit('strips: theirs');
    git('checkout', '-q', 'main');
    write(FILE, 'one\nOURS\n');
    const first = commit('strips: first');
    write(FILE, 'one  \nOURS\n');
    const reformat = commit('strips: reformat');
    try {
      git('merge', 'side');
    } catch {
      // The conflict is the point.
    }
    const extension = await api();
    await extension.repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openMergeEditor', vscode.Uri.file(join(root(), FILE)));
    const merge = extension.mergeEditor as unknown as {
      receive(message: unknown): Promise<void>; lastData?: unknown;
      lastBlame?: Record<'ours' | 'theirs' | 'base' | 'merged', Column>;
    };
    await waitFor(() => merge.lastData !== undefined, 'the merge view to open');
    await merge.receive({ type: 'blame' });
    await respects(() => lineOne(merge.lastBlame?.ours), first, reformat);
  });
});

