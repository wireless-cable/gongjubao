import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git, waitFor } from '../support/harness';

/**
 * The annotation column aligns, is bounded, and tells its people apart (REQ-BLM-026), and one
 * document's annotations are its own (REQ-BLM-027, REQ-BLM-028).
 *
 * @covers REQ-BLM-026, REQ-BLM-027, REQ-BLM-028
 *
 * The name is left-aligned and the date and time right-aligned, in at most 40 characters; each
 * author has a distinct colour per file; and the annotation stays once drawn, rather than
 * appearing for a moment and going, after which it had to be hidden before it could be shown again.
 *
 * **Read out of the pane rather than out of a decoration**, for the reason `IT-BLM-025` gives
 * at length: there is no API for asking an editor what is decorating it, and the tier-3 window
 * could not be relied on to render. The pane is built from *exactly* what the column would
 * have shown — same runs, same columns, same widths — so the text asserted here is the text
 * drawn there.
 */
describe('IT-BLM-026 — the column aligns, and each file its own annotations', function () {
  this.timeout(120_000);

  const NBSP = ' ';
  const FILE = 'column-annotations.txt';
  const OTHER = 'column-annotations-other.txt';
  const configuration = () => vscode.workspace.getConfiguration('gongjubao.blame');

  /**
   * **This file's pane, not the first one open.** `BlamePane` puts the source uri in the
   * query, and a pane document from another suite in this label outlives its tab — taking the
   * first `gongjubao-blame` document read another test's annotations, with another test's
   * authors and settings in them.
   */
  const paneFor = (source: vscode.Uri): vscode.TextDocument | undefined =>
    vscode.workspace.textDocuments.find((document) =>
      document.uri.scheme === 'gongjubao-blame' && document.uri.query === source.toString());

  const open = async (name: string): Promise<vscode.TextEditor> => {
    const extension = await api();
    const document = await vscode.workspace.openTextDocument(
      vscode.Uri.file(`${extension.repositories.all[0]?.root ?? ''}/${name}`));
    return vscode.window.showTextDocument(document);
  };

  before(async () => {
    await reset();
    // **Two authors, and one of them with a long name.** The alignment is only visible where
    // the names differ in length — with one author every row is the same shape whether the
    // halves are pushed apart or merely concatenated.
    const filler = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, at) => `line ${from + at}`).join('\n');
    for (const name of [FILE, OTHER]) {
      write(name, `${filler(1, 10)}\n`);
      git('add', name);
      git('-c', 'user.name=Bartholomew Featherstonehaugh',
        '-c', 'user.email=bartholomew@gongjubao.invalid',
        'commit', '-q', '--no-gpg-sign', `-m`, `column: ${name} first author`);
      write(name, `${filler(1, 20)}\n`);
      git('add', name);
      git('-c', 'user.name=Bo', '-c', 'user.email=bo@gongjubao.invalid',
        'commit', '-q', '--no-gpg-sign', '-m', `column: ${name} second author`);
    }
    await configuration().update('presentation', 'pane', vscode.ConfigurationTarget.Global);
    // Set rather than assumed: the widths asserted below are the widths of *these* columns, and
    // a sibling suite leaving either of these on would change every one of them.
    await configuration().update('showHash', false, vscode.ConfigurationTarget.Global);
    await configuration().update('showTime', false, vscode.ConfigurationTarget.Global);
  });

  after(async () => {
    await configuration().update('presentation', undefined, vscode.ConfigurationTarget.Global);
    await configuration().update('showHash', undefined, vscode.ConfigurationTarget.Global);
    await configuration().update('showTime', undefined, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('puts the names flush left and the dates flush right, in one bounded column', async () => {
    const extension = await api();
    const editor = await open(FILE);
    await extension.blame.annotate(editor);
    // The control: blame landed at all. Without it every assertion below is satisfied by a
    // column that was never filled in.
    assert.ok(extension.blame.commitAt(editor.document.uri, 1), 'blame did not attribute line 1');
    await waitFor(() => paneFor(editor.document.uri) !== undefined, 'the blame pane to open');
    const rows = paneFor(editor.document.uri)?.getText().split('\n') ?? [];

    const annotated = rows.filter((row) => /\d{4}/.test(row));
    assert.ok(annotated.length >= 2,
      `only ${annotated.length} of ${rows.length} rows carry an annotation, so there is nothing to align`);

    // **One width**, which is what makes the dates share a column rather than trailing
    // whatever length a name happened to be.
    const widths = new Set(annotated.map((row) => [...row].length));
    assert.equal(widths.size, 1,
      `the annotations are ${[...widths].join(', ')} characters wide, so they are not a column`);

    // Bounded: 40 characters, and a maximum rather than a width.
    const [width] = [...widths];
    assert.ok((width ?? 0) <= 40, `the column is ${width} characters wide, past the 40 maximum`);

    // Left is the name, right is the date, and non-breaking spaces between them — a run of
    // ordinary spaces collapses to one in a decoration attachment, so a column padded with
    // them is a column only in the arithmetic.
    for (const row of annotated) {
      assert.match(row, /^[^ ]/, `an annotation starts with filler rather than a name: ${row}`);
      // The date, and the time when `blame.dateFormat` carries one — which is the *right*
      // half either way, and what the report asked to be flush right.
      assert.match(row, /\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/,
        `an annotation does not end in its date: ${row}`);
      assert.ok(row.includes(NBSP), `an annotation has no filler between its halves: ${row}`);
    }

    // The long name is the one that gives way where both halves cannot fit; the date never is.
    assert.ok(annotated.some((row) => row.startsWith('Bo')),
      `no row carries the short author's name: ${annotated.join(' | ')}`);
  });

  it('dates the column in local time, with the time of day only while showTime is on', async () => {
    const DATED = 'column-annotations-dated.txt';
    write(DATED, 'one\n');
    git('add', DATED);
    // 23:30 UTC: a day later on any clock at least 30 minutes east of UTC.
    git('-c', 'user.name=Di', '-c', 'user.email=di@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign',
      '--date=2023-11-14T23:30:00Z', '-m', 'column: dated');
    const at = new Date('2023-11-14T23:30:00Z');
    const two = (n: number) => String(n).padStart(2, '0');
    const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
    const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
    // The control: on a clock where the local date is the UTC date, this test could not fail.
    assert.notEqual(day, '2023-11-14', `this machine's clock (${at.getTimezoneOffset()} min) cannot tell local from UTC`);
    const extension = await api();
    const editor = await open(DATED);
    await extension.blame.annotate(editor);
    await waitFor(() => paneFor(editor.document.uri) !== undefined, 'the blame pane to open');
    const row = () => paneFor(editor.document.uri)?.getText().split('\n').find((each) => /\d{4}/.test(each)) ?? '';
    console.log(`IT-BLM-026 dated, showTime off: ${row()}`);
    // The control: without the fix it wrote "2023-11-14 23:30", the UTC date and a time of day with showTime off.
    assert.ok(row().endsWith(day), `not the local date alone: ${row()}`);
    try {
      await configuration().update('showTime', true, vscode.ConfigurationTarget.Global);
      await waitFor(() => row().endsWith(`${day} ${time}`), `the local time once with showTime on: ${row()}`);
      console.log(`IT-BLM-026 dated, showTime on: ${row()}`);
    } finally {
      await configuration().update('showTime', false, vscode.ConfigurationTarget.Global);
    }
  });

  it('clearing one file leaves the other annotated and drawn', async () => {
    const extension = await api();
    // Back into the column, which is the mode the defect was reported in — a pane is keyed by
    // its file's uri and was never the thing being disposed.
    await configuration().update('presentation', 'column', vscode.ConfigurationTarget.Global);
    try {
      const first = await open(FILE);
      await extension.blame.annotate(first);
      const second = await open(OTHER);
      await extension.blame.annotate(second);

      const drawn = () => extension.blame.drawnDocuments;
      // The control: both were drawn. Before the fix, annotating the second disposed the
      // first's decoration types here, and this is the assertion that caught it.
      assert.ok(drawn().includes(first.document.uri.toString()),
        'the first file lost its annotations when the second was annotated');
      assert.ok(drawn().includes(second.document.uri.toString()),
        'the second file was never annotated');

      extension.blame.clear(first.document.uri);

      assert.equal(drawn().includes(first.document.uri.toString()), false,
        'clearing the first file left its annotations drawn');
      assert.ok(drawn().includes(second.document.uri.toString()),
        'clearing the first file disposed the second file\'s annotations');
      // REQ-BLM-020's context key must agree with what is on screen, for **both** documents —
      // when it did not, the next toggle cleared a file that had nothing on it and the user
      // had to press the command twice.
      assert.equal(extension.blame.isAnnotated(first.document.uri), false);
      assert.equal(extension.blame.isAnnotated(second.document.uri), true);
    } finally {
      await configuration().update('presentation', 'pane', vscode.ConfigurationTarget.Global);
    }
  });

  it('annotating a file outside every repository draws nothing and does not throw', async () => {
    // REQ-BLM-028's other half — that it *says* which reason — is `UT-BLM-028`'s, because a
    // notification cannot be read back from the extension host. What is asserted here is that
    // the path taken is the declining one: no annotation, no decoration, no exception.
    const extension = await api();
    const outside = await vscode.workspace.openTextDocument({ content: 'not in a repository\n' });
    const editor = await vscode.window.showTextDocument(outside);
    await extension.blame.annotate(editor);
    assert.equal(extension.blame.isAnnotated(outside.uri), false);
    assert.equal(extension.blame.drawnDocuments.includes(outside.uri.toString()), false);
  });
});
