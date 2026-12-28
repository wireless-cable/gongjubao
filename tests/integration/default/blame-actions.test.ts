import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, reset, write, git, waitFor, root, withWorkspaceSettings } from '../support/harness';

/**
 * Blame acts on what is annotated, and a changed option shows at once.
 *
 * @covers REQ-BLM-023, REQ-BLM-024
 *
 * Without the fix, Copy Revision Number from the line-number menu copied
 * the Log's selected commit instead of the annotated line's, and turning on Show Hash
 * changed nothing on screen until the file was annotated again.
 */
const FILE = 'blame-actions.txt';
const configuration = () => vscode.workspace.getConfiguration('gongjubao.blame');

async function twoCommits(): Promise<{ first: string; second: string; editor: vscode.TextEditor }> {
  write(FILE, 'one\n');
  git('add', FILE);
  git('commit', '-q', '--no-gpg-sign', '-m', 'blame actions: first');
  const first = git('rev-parse', 'HEAD').trim();
  write(FILE, 'one\ntwo\n');
  git('add', FILE);
  git('commit', '-q', '--no-gpg-sign', '-m', 'blame actions: second');
  const second = git('rev-parse', 'HEAD').trim();
  const extension = await api();
  await extension.repositories.rescan();
  const document = await vscode.workspace.openTextDocument(
    vscode.Uri.file(`${extension.repositories.all[0]?.root ?? ''}/${FILE}`));
  const editor = await vscode.window.showTextDocument(document);
  // This control failed once in a full run (commitAt null) and never since (20/20 cached-
  // document rounds, 20/20 with the intermediate content held, 5/5 after the suites before it).
  // What blame said and saw goes into the failure, so the next occurrence names its cause: an
  // info message means it found no repository (scanning); a warning, a line-count mismatch; a
  // blame that lands afterwards, a second annotate that cancelled this one; text that differs
  // from the file, a document not yet reloaded.
  const said: string[] = [];
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { info: window.showInformationMessage, warn: window.showWarningMessage };
  window.showInformationMessage = async (text: string) => { said.push(`info: ${text}`); return undefined; };
  window.showWarningMessage = async (text: string) => { said.push(`warning: ${text}`); return undefined; };
  const scanning = (extension.repositories as unknown as { scanning?: boolean }).scanning;
  try {
    await extension.blame.annotate(editor);
  } finally {
    Object.assign(window, { showInformationMessage: saved.info, showWarningMessage: saved.warn });
  }
  const landed = extension.blame.commitAt(editor.document.uri, 1);
  if (landed !== first) {
    // Whether it lands afterwards: a cancelled run is followed by the one that cancelled it.
    await waitFor(() => extension.blame.commitAt(editor.document.uri, 1) === first, 'a later blame', 1_000).catch(() => undefined);
    const later = extension.blame.commitAt(editor.document.uri, 1);
    assert.fail(`the control: blame landed (got ${landed}; a second later ${later}; scanning before: ${scanning}; ` +
      `the command said ${JSON.stringify(said)}; the document holds ${JSON.stringify(editor.document.getText())}, ` +
      `the file ${JSON.stringify(readFileSync(join(root(), FILE), 'utf8'))})`);
  }
  return { first, second, editor };
}

describe('IT-BLM-024 — Copy Revision Number copies the annotated line\'s commit', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  afterEach(async () => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  it('from the line-number menu, which names the line', async () => {
    const { first, editor } = await twoCommits();
    await vscode.env.clipboard.writeText('');
    // What VS Code passes from `editor/lineNumber/context`.
    await vscode.commands.executeCommand('gongjubao.copyRevisionNumber', { lineNumber: 1, uri: editor.document.uri });
    assert.equal(await vscode.env.clipboard.readText(), first, 'line 1 is the first commit, not HEAD');
  });

  it('from the palette, at the caret', async () => {
    const { second, editor } = await twoCommits();
    editor.selection = new vscode.Selection(1, 0, 1, 0);
    await vscode.env.clipboard.writeText('');
    await vscode.commands.executeCommand('gongjubao.copyRevisionNumber');
    assert.equal(await vscode.env.clipboard.readText(), second);
  });

  it('still copies the hash it is given, which is how the Log calls it', async () => {
    const { first } = await twoCommits();
    await vscode.commands.executeCommand('gongjubao.copyRevisionNumber', first);
    assert.equal(await vscode.env.clipboard.readText(), first);
  });

  it('copies nothing but a hash, as a commit can bring a link to this command into the hover', async () => {
    const { first } = await twoCommits();
    await vscode.env.clipboard.writeText('before');
    for (const text of ['echo not-a-hash', `${first} && echo x`, 'HEAD', '']) {
      await vscode.commands.executeCommand('gongjubao.copyRevisionNumber', text);
      assert.equal(await vscode.env.clipboard.readText(), 'before', JSON.stringify(text));
    }
  });
});

describe('IT-BLM-023 — a changed blame option applies without annotating again', function () {
  this.timeout(30_000);

  const paneFor = (source: vscode.Uri): vscode.TextDocument | undefined =>
    vscode.workspace.textDocuments.find((document) =>
      document.uri.scheme === 'gongjubao-blame' && document.uri.query === source.toString());

  before(async () => {
    await configuration().update('presentation', 'pane', vscode.ConfigurationTarget.Global);
    await configuration().update('showHash', false, vscode.ConfigurationTarget.Global);
  });
  after(async () => {
    await configuration().update('presentation', undefined, vscode.ConfigurationTarget.Global);
    await configuration().update('showHash', undefined, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });
  beforeEach(async () => reset());

  it('shows the hash as soon as Show Hash is turned on', async () => {
    const { first, editor } = await twoCommits();
    await waitFor(() => paneFor(editor.document.uri) !== undefined, 'the blame pane to open');
    const short = first.slice(0, 7);
    assert.ok(!paneFor(editor.document.uri)?.getText().includes(short), 'the control: no hash while it is off');
    await configuration().update('showHash', true, vscode.ConfigurationTarget.Global);
    await waitFor(() => paneFor(editor.document.uri)?.getText().includes(short) === true,
      'the hash to appear without annotating again');
  });
});

/** @covers REQ-BLM-005, REQ-BLM-023 */
describe('IT-BLM-005 — changing a blame option that changes git\'s arguments runs blame again', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  after(async () => {
    await configuration().update('ignoreWhitespace', undefined, vscode.ConfigurationTarget.Global);
    await configuration().update('detectMoves', undefined, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  /** The arguments of every blame `work` runs. */
  async function blamesDuring(work: () => PromiseLike<unknown>, until: (blames: string[][]) => boolean, what: string): Promise<string[][]> {
    const { repositories } = await api();
    const blames: string[][] = [];
    const watching = repositories.git.observe((record) => {
      if (record.args.includes('blame')) blames.push([...record.args]);
    });
    try {
      await work();
      await waitFor(() => until(blames), `${what}: ${JSON.stringify(blames)}`);
    } finally {
      watching.dispose();
    }
    return blames;
  }

  it('re-runs blame with -M -C when Detect Moves is set to Across Files', async () => {
    await twoCommits();
    await blamesDuring(() => configuration().update('detectMoves', 'acrossFiles', vscode.ConfigurationTarget.Global),
      (blames) => blames.some((args) => args.includes('-M') && args.includes('-C')), 'blame to run again with -M -C');
    await blamesDuring(() => configuration().update('detectMoves', 'off', vscode.ConfigurationTarget.Global),
      (blames) => blames.some((args) => !args.includes('-M') && !args.includes('-C')), 'the control: Off runs it with neither');
    await configuration().update('detectMoves', undefined, vscode.ConfigurationTarget.Global);
  });

  it('takes a leftover blame.detectMovementsWithinFile: true as Within File while detectMoves is unset', async () => {
    const { editor } = await twoCommits();
    await withWorkspaceSettings({ 'gongjubao.blame.detectMovementsWithinFile': true }, async () => {
      const blames = await blamesDuring(async () => { await (await api()).blame.annotate(editor); },
        (seen) => seen.length > 0, 'a blame of the annotation');
      assert.ok(blames.every((args) => args.includes('-M') && !args.includes('-C')), JSON.stringify(blames));
    });
  });

  it('re-runs blame with -w when Ignore Whitespace is turned on', async () => {
    await configuration().update('ignoreWhitespace', false, vscode.ConfigurationTarget.Global);
    await twoCommits();
    const { repositories } = await api();
    const blames: string[][] = [];
    const watching = repositories.git.observe((record) => {
      if (record.args.includes('blame')) blames.push([...record.args]);
    });
    try {
      await configuration().update('ignoreWhitespace', true, vscode.ConfigurationTarget.Global);
      await waitFor(() => blames.some((args) => args.includes('-w')), 'blame to run again with -w');
    } finally {
      watching.dispose();
    }
  });
});

/**
 * IT-BLM-015 — current-line blame is a value of `blame.presentation`.
 *
 * @covers REQ-BLM-015
 *
 * The caret's line only: the file is annotated, and neither the column nor the pane is drawn. The note
 * itself is a decoration no VS Code API reads back, so what is asserted is that the column is not drawn.
 */
describe('IT-BLM-015 — current-line blame draws no column', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    await configuration().update('presentation', undefined, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  const drawn = async (editor: vscode.TextEditor): Promise<boolean> =>
    (await api()).blame.drawnDocuments.includes(editor.document.uri.toString());

  it('annotates without a column under presentation: currentLine; column draws one (the control)', async () => {
    await configuration().update('presentation', 'currentLine', vscode.ConfigurationTarget.Global);
    const { editor } = await twoCommits();
    assert.ok((await api()).blame.isAnnotated(editor.document.uri), 'the file is annotated');
    assert.equal(await drawn(editor), false, 'currentLine drew the column');
    await configuration().update('presentation', 'column', vscode.ConfigurationTarget.Global);
    await waitFor(async () => drawn(editor), 'the control: column draws the column');
  });

  it('takes a leftover blame.currentLine: true as currentLine while presentation is unset', async () => {
    await withWorkspaceSettings({ 'gongjubao.blame.currentLine': true }, async () => {
      const { editor } = await twoCommits();
      assert.equal(await drawn(editor), false, 'the old currentLine drew the column');
    });
  });
});

describe('IT-BLM-024 — an uncommitted line has no revision to copy', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  afterEach(async () => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  it('copies nothing rather than the Log\'s selection', async () => {
    const { first, editor } = await twoCommits();
    // The Log has a selection, so falling back to it would visibly copy `first`.
    await (await api()).graph.receive({ kind: 'select', hashes: [first] });
    // A line blame attributes to no commit: blame a version with an extra, uncommitted line.
    write(FILE, 'one\ntwo\nthree, not committed\n');
    await (await api()).blame.annotate(editor);
    await vscode.env.clipboard.writeText('untouched');
    await vscode.commands.executeCommand('gongjubao.copyRevisionNumber', { lineNumber: 3, uri: editor.document.uri });
    assert.equal(await vscode.env.clipboard.readText(), 'untouched');
  });
});

/**
 * IT-BLM-023 — the blame hover follows the view.
 *
 * @covers REQ-BLM-023
 *
 * A hover on every line cost ~0.5 s of host time per annotation of a 5 000-line file
 * (measured: `setDecorations` 496–576 ms with them, 2–4 ms without). They are now attached to
 * the lines in view and a screen either side, and follow a scroll. A `TextEditor` is frozen,
 * so what it is handed is read through the blame view's `hoveredLines` test surface.
 */
describe('IT-BLM-023 — the hover follows the view', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  afterEach(async () => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  it('is on the lines in view, not on one far below until it is scrolled to', async () => {
    const file = 'blame-hover.txt';
    write(file, `${Array.from({ length: 600 }, (_, i) => `line ${i}`).join('\n')}\n`);
    git('add', file);
    git('commit', '-q', '--no-gpg-sign', '-m', 'six hundred lines');
    const extension = await api();
    await extension.repositories.rescan();
    const document = await vscode.workspace.openTextDocument(
      vscode.Uri.file(`${extension.repositories.all[0]?.root ?? ''}/${file}`));
    const editor = await vscode.window.showTextDocument(document);

    const hovered = () => new Set(extension.blame.hoveredLines(editor));
    await extension.blame.annotate(editor);
    assert.ok(hovered().has(0), 'the first line, in view, has its hover');
    assert.ok(!hovered().has(590), 'the control: a line far below the view has none');

    editor.revealRange(new vscode.Range(590, 0, 590, 0), vscode.TextEditorRevealType.AtTop);
    await waitFor(() => hovered().has(590), 'the hover to follow the scroll');
    assert.ok(!hovered().has(0), 'and the top of the file, now out of reach, no longer carries one');
  });
});
