import * as assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import type { Box } from '../../../src/core/conflicts/merge3';
import type { ToQuestion } from '../../../src/core/question';
import type { PanelQuestions } from '../../../src/notify/question';
import { api as extension, dropBackupRefs, git, reset, root, skipBecause, statusOf, waitFor, whileUntrusted, withSaveParticipants, withSideBySideStyle } from '../support/harness';

/**
 * IT-NTF-025 — the questions of the merge view and of the side-by-side comparison, over the page and in the popup.
 *
 * @covers REQ-NTF-021, REQ-CNF-017, REQ-CNF-033, REQ-CNF-043, REQ-CNF-054, REQ-DIF-072, REQ-DIF-104, REQ-DIF-120
 *
 * The real pages run. The test sends what a page sends (an edit, a Save, Cancel) and answers each question with the
 * page's message. Each outcome is read from the disk, the index and what the host holds. E2E-NTF-025 presses the keys.
 */
interface MergeHost {
  questions: PanelQuestions | undefined;
  receive(message: unknown): Promise<void>;
  handOver(): Promise<vscode.Uri | undefined>;
  readonly path: string; readonly merged: string; readonly edited: boolean; readonly running: boolean; readonly boxes: readonly Box[] | undefined; readonly mergedVersion: number;
  readonly generation: number;
  paneTitles(repository: unknown): Promise<unknown>;
}
interface CompareHost {
  questions: PanelQuestions | undefined;
  receive(message: Record<string, unknown>): Promise<unknown>;
  readonly dirty: boolean; readonly typed: string | undefined; readonly shownGeneration: number; readonly texts: readonly string[];
  sides(...args: unknown[]): Promise<unknown>;
  withStage(...args: unknown[]): Promise<unknown>;
}

describe('IT-NTF-025 — the merge view and the comparison ask their questions over the page', function () {
  this.timeout(120_000);
  const window = vscode.window as unknown as Record<string, unknown>;
  const saved = { showWarningMessage: window.showWarningMessage, showErrorMessage: window.showErrorMessage, showInformationMessage: window.showInformationMessage };
  let popups: { text: string; detail: string; buttons: string[] }[] = [];
  let told: string[] = [];
  let button: string | undefined;
  /** Holds the answer of each popup until it settles. */
  let slow: Promise<void> | undefined;
  let merge: MergeHost;
  let compare: CompareHost;
  const at = (name: string) => join(root(), name);
  const uri = (name: string) => vscode.Uri.file(at(name));
  const read = (name: string) => readFileSync(at(name), 'utf8');
  const tabs = (label: RegExp) => vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => label.test(tab.label));
  const EXIT = 'Are you sure you want to exit without applying changes?';
  const RESOLVED = 'one\nRESOLVED\nthree\n';
  const MARKED = 'one\n<<<<<<< mine\nOURS\n=======\nTHEIRS\n>>>>>>> theirs\nthree\n';
  const CHANGED = /was not started: the files or the repository changed while the question was open/;

  before(async () => {
    const parts = await extension() as unknown as { mergeEditor: MergeHost; sideBySide: CompareHost };
    merge = parts.mergeEditor;
    compare = parts.sideBySide;
  });
  beforeEach(async () => {
    await reset();
    popups = [];
    told = [];
    button = undefined;
    slow = undefined;
    const message = async (text: string, options?: { modal?: boolean; detail?: string }, ...buttons: (string | vscode.MessageItem)[]) => {
      if (options?.modal !== true) {
        told.push(text);
        return undefined;
      }
      const titles = buttons.map((each) => (typeof each === 'string' ? each : each.title));
      popups.push({ text, detail: options.detail ?? '', buttons: titles });
      await slow;
      return buttons[titles.indexOf(button ?? '')];
    };
    window.showWarningMessage = message;
    window.showInformationMessage = message;
    window.showErrorMessage = message;
  });
  afterEach(async () => {
    button = 'Exit';
    delete (compare as Partial<CompareHost>).withStage;
    for (const document of vscode.workspace.textDocuments.filter((each) => each.isDirty && each.uri.scheme === 'file')) {
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    Object.assign(window, saved);
    for (const args of [['merge', '--abort'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'incoming']]) try { git(...args); } catch { /* not there */ }
    dropBackupRefs();
    await reset();
  });

  /** `names` conflicted on their second line. */
  async function conflict(...names: string[]): Promise<void> {
    const commit = (line: string) => {
      for (const name of names) writeFileSync(at(name), `one\n${line}\nthree\n`);
      git('add', ...names);
      git('commit', '-q', '--no-gpg-sign', '-m', line);
    };
    commit('two');
    git('checkout', '-q', '-b', 'incoming');
    commit('THEIRS');
    git('checkout', '-q', 'main');
    commit('OURS');
    try { git('merge', 'incoming'); } catch { /* the conflict is the point */ }
    await (await extension()).repositories.rescan();
    await waitFor(() => names.every((name) => statusOf(name) === 'UU'), 'the conflicts');
  }
  const start = (name: string) => vscode.commands.executeCommand('gongjubao.openMergeEditor', uri(name));
  /** The merge view on `name`, its page running and the reports of its load made: the text, and 200 ms later the counter's, which both say "not edited". */
  async function open(name = 'm.txt'): Promise<void> {
    const before = merge.mergedVersion;
    await start(name);
    await waitFor(() => tabs(/^Merge /).length === 1 && merge.mergedVersion >= before + 3, 'the merge view with its reports');
    await waitFor(() => merge.questions?.canAsk === true, 'the merge page to take questions');
  }
  /** The user's work in the page: one line typed at the end. */
  const type = async (line = 'typed\n', name = 'm.txt') => {
    const text = `${merge.merged}${line}`;
    await merge.receive({ type: 'edit', path: name, text, edited: true, boxes: merge.boxes, generation: merge.generation });
    return text;
  };

  /** The question that `run` opens over the page, once it is there. */
  async function asks(view: MergeHost | CompareHost, run: () => Promise<unknown>) {
    const before = view.questions?.last;
    const done = run();
    await waitFor(() => (view.questions?.last ?? before) !== before || popups.length > 0, () => `the question over the page; told: ${told.join(' | ')}`);
    assert.deepEqual(popups, [], 'no popup');
    const questions = view.questions!;
    const { id, question } = questions.last as ToQuestion;
    const answer = async (confirm: boolean, more?: number) => {
      questions.takes({ type: 'answer', nonce: questions.nonce, id, confirm, choice: 0, checked: false, ...(more === undefined ? {} : { more }) });
      return done;
    };
    return { title: question.title, text: question.options[0]!.text.off, buttons: [question.cancel, question.confirm, ...(question.more ?? [])], safe: question.safe, answer };
  }

  it('Cancel in the merge view asks one time, before the tab closes, and loses nothing until Exit', async () => {
    await conflict('m.txt');
    await open();
    const conflicted = read('m.txt');
    const text = await type();
    const cancel = () => merge.receive({ type: 'cancel', path: 'm.txt' });
    const first = await asks(merge, cancel);
    assert.deepEqual([first.title, first.text, first.buttons, first.safe], [EXIT, 'Cancel File Merge', ['Cancel', 'Exit'], undefined]);
    assert.equal(tabs(/^Merge m\.txt/).length, 1, 'the view is there while it asks');
    await first.answer(false);
    assert.deepEqual([tabs(/^Merge m\.txt/).length, merge.merged, merge.edited], [1, text, true]);

    const second = await asks(merge, () => merge.receive({ type: 'escape', path: 'm.txt' }));
    const more = await type('typed while it asked\n');
    await second.answer(true);
    assert.match(told.join(' | '), CHANGED);
    assert.deepEqual([tabs(/^Merge m\.txt/).length, merge.merged, merge.edited], [1, more, true], 'the answer was for the text before');

    await (await asks(merge, cancel)).answer(true);
    await waitFor(() => tabs(/^Merge /).length === 0, 'the tab to close');
    assert.deepEqual(popups, [], 'the closing asks nothing more');
    assert.equal(read('m.txt'), conflicted);
  });

  it('Cancel in the merge view asks in an untrusted workspace too, as nothing is written', async () => {
    await conflict('m.txt');
    await open();
    await type();
    await whileUntrusted(async () => { await (await asks(merge, () => merge.receive({ type: 'cancel', path: 'm.txt' }))).answer(true); });
    await waitFor(() => tabs(/^Merge /).length === 0, 'the tab to close');
    assert.deepEqual([popups, told], [[], []]);
  });

  it('the X of the tab asks in the popup, and Cancel brings the view back with its text, its open conflict and its question', async () => {
    await conflict('m.txt', 'n.txt');
    await open();
    const boxes = merge.boxes;
    const text = await type();
    for (let round = 0; round < 2; round++) {
      await vscode.window.tabGroups.close(tabs(/^Merge m\.txt/));
      await waitFor(() => popups.length > 0, 'the popup');
      assert.deepEqual(popups.splice(0), [{ text: EXIT, detail: 'Cancel File Merge', buttons: ['Exit'] }]);
      await waitFor(() => tabs(/^Merge m\.txt/).length === 1 && merge.running, 'the view again');
      // What the page made of it, and not only what the host kept.
      await waitFor(() => merge.boxes !== boxes && merge.merged !== '', 'the report of the new page');
      assert.deepEqual([merge.merged, merge.edited, merge.boxes?.map((box) => box.resolved)], [text, true, boxes?.map((box) => box.resolved)]);
    }
    // The file is the one that it was opened on: a Save still goes through.
    await merge.receive({ type: 'save', path: 'm.txt', text, remaining: 1, changes: 0 });
    assert.equal(read('m.txt'), text, told.join(' | '));
    button = 'Exit';
    await type('typed again\n');
    await vscode.window.tabGroups.close(tabs(/^Merge m\.txt/));
    await waitFor(() => popups.length > 0, 'the popup');
    // Work that was still held would ask again before another file opens.
    await open('n.txt');
    assert.deepEqual([merge.path, merge.edited, tabs(/^Merge /).length, popups.length], ['n.txt', false, 1, 1], 'Exit closes it, asked one time');
  });

  it('another file does not take the merge view from unsaved work without the question, nor does one that cannot be merged', async () => {
    await conflict('m.txt', 'n.txt');
    writeFileSync(at('plain.txt'), 'plain\n');
    await open();
    const text = await type();
    const held = () => [merge.path, merge.merged, merge.edited, tabs(/^Merge m\.txt/).length];
    const all = ['m.txt', text, true, 1];

    await start('plain.txt');
    assert.match(told.splice(0).join(' | '), /plain\.txt is not conflicted/);
    assert.deepEqual(held(), all, 'after a file that the view refuses');
    await start('m.txt');
    assert.deepEqual([popups, held()], [[], all], 'the same file: the view as it is');

    const first = await asks(merge, async () => start('n.txt'));
    assert.deepEqual([first.title, first.buttons], [EXIT, ['Cancel', 'Exit']]);
    await first.answer(false);
    assert.deepEqual(held(), all);

    // Behind another editor the page is not on screen: the popup, with the same result.
    await vscode.window.showTextDocument(uri('plain.txt'), { preview: false });
    await waitFor(() => merge.questions?.canAsk === false, 'the merge view to be hidden');
    await start('n.txt');
    assert.deepEqual([popups.splice(0).map((each) => each.text), held()], [[EXIT], all]);
    await start('m.txt');
    await waitFor(() => merge.questions?.canAsk === true, 'the merge view in front again');

    const second = await asks(merge, async () => start('n.txt'));
    await second.answer(true);
    await waitFor(() => tabs(/^Merge n\.txt/).length === 1 && tabs(/^Merge /).length === 1, 'n.txt in the view');
    assert.deepEqual([merge.path, merge.edited, popups], ['n.txt', false, []]);
    assert.match(read('m.txt'), /^<{7} /m, 'm.txt is as it was');
  });

  it('a text with conflict markers is staged only by Stage Anyway, and not over a file that changed meanwhile', async () => {
    await conflict('m.txt');
    await open();
    const conflicted = read('m.txt');
    const save = () => merge.receive({ type: 'save-stage', path: 'm.txt', text: MARKED, remaining: 0, changes: 0 });
    const first = await asks(merge, save);
    assert.equal(first.title, 'The result still contains conflict markers.');
    assert.match(first.text, /^Save the file and keep it in the conflicts list until they are resolved\?\n\nLines 2, 4, and 6 of m\.txt start with a conflict marker\.$/);
    assert.deepEqual(first.buttons, ['Continue', 'Save and Keep Conflicted', 'Stage Anyway']);
    await first.answer(false);
    assert.deepEqual([read('m.txt'), statusOf('m.txt')], [conflicted, 'UU'], 'Continue writes nothing');

    const second = await asks(merge, save);
    writeFileSync(at('m.txt'), 'edited elsewhere\n');
    await second.answer(true, 0);
    assert.match(told.splice(0).join(' | '), /resolved or changed since the merge view opened/);
    assert.equal(read('m.txt'), 'edited elsewhere\n');
    writeFileSync(at('m.txt'), conflicted);

    await (await asks(merge, save)).answer(true);
    assert.deepEqual([read('m.txt'), git('ls-files', '-u', 'm.txt') !== ''], [MARKED, true], 'saved and still conflicted');
    await (await asks(merge, save)).answer(true, 0);
    assert.equal(git('show', ':0:m.txt'), MARKED, 'staged');
    assert.deepEqual(popups, []);
  });

  it('an untrusted workspace is refused before the question about conflict markers', async () => {
    await conflict('m.txt');
    await open();
    await whileUntrusted(() => merge.receive({ type: 'save-stage', path: 'm.txt', text: MARKED, remaining: 0, changes: 0 }));
    assert.equal(merge.questions?.last, undefined);
    assert.match(told.join(' | '), /Saving a merge/);
  });

  it('the switch to VS Code\'s merge editor keeps the work until Discard and Switch', async () => {
    await conflict('m.txt');
    await open();
    const text = await type();
    const first = await asks(merge, () => merge.handOver());
    assert.deepEqual([first.title, first.text, first.buttons],
      ['The merge of m.txt has resolution work that is not saved.', 'Discard it and switch to VS Code\'s merge editor?', ['Cancel', 'Discard and Switch']]);
    assert.equal(await first.answer(false), undefined);
    assert.deepEqual([tabs(/^Merge m\.txt/).length, merge.merged, merge.edited], [1, text, true]);
    const second = await asks(merge, () => merge.handOver());
    const more = await type();
    assert.equal(await second.answer(true), undefined);
    assert.match(told.join(' | '), CHANGED);
    assert.deepEqual([tabs(/^Merge m\.txt/).length, merge.merged], [1, more]);
    const file = await (await asks(merge, () => merge.handOver())).answer(true) as vscode.Uri | undefined;
    assert.equal(file?.fsPath, uri('m.txt').fsPath);
    await waitFor(() => tabs(/^Merge /).length === 0, 'the merge view to close');
    assert.deepEqual(popups, [], 'asked one time');
  });

  it('a file edited after git wrote the conflict is asked about over its own view, and read again after the answer', async () => {
    await conflict('m.txt');
    await open();
    const edited = read('m.txt').replace('OURS', 'OURS by hand');
    writeFileSync(at('m.txt'), edited);
    const first = await asks(merge, async () => start('m.txt'));
    assert.deepEqual([first.title, first.buttons], ['m.txt was edited after git wrote the conflict.', ['Cancel', 'Use the Merge View', 'Open the File']]);
    assert.match(first.text, /^The merge view starts again from the three versions git keeps, and saving from it replaces those edits\./);
    await first.answer(false);
    const second = await asks(merge, async () => start('m.txt'));
    writeFileSync(at('m.txt'), `${edited}more\n`);
    await second.answer(true);
    assert.match(told.splice(0).join(' | '), CHANGED);
    await (await asks(merge, async () => start('m.txt'))).answer(true);
    await waitFor(() => merge.questions?.canAsk === true, 'the page again');
    await merge.receive({ type: 'save', path: 'm.txt', text: RESOLVED, remaining: 0, changes: 0 });
    assert.equal(read('m.txt'), RESOLVED, told.join(' | '));
    assert.deepEqual(popups, []);
  });

  for (const view of ['merge view', 'comparison'] as const) {
    it(`a Save in the ${view} replaces the unsaved text of an editor only by Save and Replace, and only the text that it asked about`, () => withSideBySideStyle(async () => {
      const name = 'm.txt';
      if (view === 'merge view') {
        await conflict(name);
        await open();
      } else {
        writeFileSync(at(name), 'one\n');
        git('add', name);
        git('commit', '-q', '--no-gpg-sign', '-m', name);
        writeFileSync(at(name), 'two\n');
        await vscode.commands.executeCommand('gongjubao.compareWithStaged', uri(name));
        await waitFor(() => compare.questions?.canAsk === true, 'the comparison to take questions');
      }
      const host = view === 'merge view' ? merge : compare;
      const before = read(name);
      const document = await vscode.workspace.openTextDocument(uri(name));
      await waitFor(() => document.getText() === before, 'the document to hold the file');
      const editor = await vscode.window.showTextDocument(document, { preview: false, viewColumn: vscode.ViewColumn.Beside });
      await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'typed in the tab\n'));
      const save = async () => (view === 'merge view' ? merge.receive({ type: 'save', path: name, text: RESOLVED, remaining: 0, changes: 0 })
        // Built on an older text than the host holds, as a Save pressed before the typed text was drawn.
        : compare.receive({ kind: 'save', text: RESOLVED, revision: -1, generation: compare.shownGeneration }));
      const first = await asks(host, save);
      assert.deepEqual([first.title, first.text, first.buttons], ['m.txt has unsaved changes in its editor.',
        'This comparison does not show them. If you continue, the save replaces them. To get them back, use Undo in that editor.', ['Cancel', 'Save and Replace']]);
      await first.answer(false);
      assert.deepEqual([read(name), document.getText()], [before, `typed in the tab\n${before}`]);

      const second = await asks(host, save);
      await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'typed while it asked\n'));
      await second.answer(true);
      assert.match(told.splice(0).join(' | '), CHANGED);
      assert.deepEqual([read(name), document.getText()], [before, `typed while it asked\ntyped in the tab\n${before}`], 'typed meanwhile');

      const third = await asks(host, save);
      writeFileSync(at(name), 'written elsewhere\n');
      await third.answer(true);
      assert.match(told.splice(0).join(' | '), CHANGED);
      assert.equal(read(name), 'written elsewhere\n');
      writeFileSync(at(name), before);

      // Read again, or VS Code refuses the save itself: the file on the disk is newer than the document.
      await vscode.window.showTextDocument(document, { preview: false, viewColumn: vscode.ViewColumn.Beside });
      await vscode.commands.executeCommand('workbench.action.files.revert');
      await (await vscode.window.showTextDocument(document, { preview: false, viewColumn: vscode.ViewColumn.Beside })).edit((edit) => edit.insert(new vscode.Position(0, 0), 'typed last\n'));
      await (await asks(host, save)).answer(true);
      assert.equal(read(name), RESOLVED, told.join(' | '));
      assert.deepEqual(popups, []);
    }));
  }

  it('the comparison keeps its unsaved edits until Discard Edits', () => withSideBySideStyle(async () => {
    for (const name of ['one.txt', 'two.txt']) writeFileSync(at(name), 'committed\n');
    git('add', 'one.txt', 'two.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two files');
    for (const name of ['one.txt', 'two.txt']) writeFileSync(at(name), 'changed\n');
    const show = async (name: string) => vscode.commands.executeCommand('gongjubao.compareWithStaged', uri(name));
    await show('one.txt');
    await waitFor(() => compare.questions?.canAsk === true, 'the comparison to take questions');
    await compare.receive({ kind: 'dirty', dirty: true });
    const first = await asks(compare, () => show('two.txt'));
    assert.deepEqual([first.title, first.text, first.buttons], ['The comparison has unsaved edits (one.txt (Staged ↔ Local)).',
      'Discard them to show two.txt (Staged ↔ Local)?', ['Cancel', 'Discard Edits']]);
    await first.answer(false);
    assert.deepEqual([tabs(/^one\.txt \(Staged/).length, compare.dirty], [1, true]);
    // What the other file is now is read after the answer.
    const second = await asks(compare, () => show('two.txt'));
    writeFileSync(at('two.txt'), 'changed again\n');
    await second.answer(true);
    await waitFor(() => tabs(/^two\.txt \(Staged/).length === 1, 'two.txt in the tab');
    assert.deepEqual([(await extension()).sideBySide.texts[1], compare.dirty, popups], ['changed again\n', false, []]);
  }));

  /** Runs `save` and holds it in VS Code's own Save, before the file is written, until `meanwhile` ends. */
  async function during(save: () => Promise<unknown>, meanwhile: () => Promise<unknown>): Promise<void> {
    let release = () => undefined as void;
    let held = false;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    await withSaveParticipants(async () => {
      const done = save();
      try {
        await waitFor(() => held, () => `the save to be held; told: ${told.join(' | ')}`);
        await meanwhile();
      } finally {
        release();
      }
      await done;
    }, async (text) => {
      held = true;
      await hold;
      return text;
    });
  }
  const saveMerge = (type: 'save' | 'save-stage', text: string, name = 'm.txt') => merge.receive({ type, path: name, text, remaining: 0, changes: 0 });
  const isUnmerged = (name: string) => git('ls-files', '-u', name) !== '';

  it('text typed before the question about conflict markers shows is not lost with Stage Anyway', async () => {
    await conflict('m.txt');
    await open();
    // The page reports an edit up to 200 ms late, so the question can be open by then.
    const asked = await asks(merge, () => saveMerge('save-stage', MARKED));
    const text = await type();
    await asked.answer(true, 0);
    assert.deepEqual([read('m.txt'), merge.path, merge.merged, merge.edited, tabs(/^Merge m\.txt/).length], [MARKED, 'm.txt', text, true, 1]);
    assert.ok(isUnmerged('m.txt'), 'not staged without that text');
    assert.match(told.join(' | '), /Saved m\.txt\. It is still conflicted until it is staged\./);
  });

  it('text typed while Save and Stage runs keeps the view open, and the next Save and Stage takes it', async () => {
    await conflict('m.txt');
    await open();
    let text = '';
    await during(() => saveMerge('save-stage', RESOLVED), async () => { text = await type(); });
    assert.deepEqual([read('m.txt'), merge.merged, merge.edited, tabs(/^Merge m\.txt/).length], [RESOLVED, text, true, 1]);
    assert.ok(isUnmerged('m.txt'));
    await saveMerge('save-stage', `${RESOLVED}typed\n`);
    assert.equal(git('show', ':0:m.txt'), `${RESOLVED}typed\n`, told.join(' | '));
    await waitFor(() => tabs(/^Merge /).length === 0, 'the view to close');
  });

  it('another file opened while Save and Stage runs is not staged and not closed', async () => {
    await conflict('m.txt', 'n.txt');
    await open();
    const other = read('n.txt');
    await during(() => saveMerge('save-stage', RESOLVED), async () => {
      await open('n.txt');
      assert.equal(merge.path, 'n.txt');
      await type('typed\n', 'n.txt');
    });
    assert.deepEqual([read('m.txt'), read('n.txt')], [RESOLVED, other]);
    assert.deepEqual([isUnmerged('m.txt'), isUnmerged('n.txt')], [true, true], 'neither is staged');
    assert.deepEqual([merge.path, merge.edited, tabs(/^Merge n\.txt/).length], ['n.txt', true, 1]);
    assert.match(told.join(' | '), /Saved m\.txt\. It is still conflicted until it is staged\./);
    // The file of the view is still the one that it was opened on.
    await saveMerge('save', RESOLVED, 'n.txt');
    assert.equal(read('n.txt'), RESOLVED, told.join(' | '));
  });

  it('text typed while the next file is read keeps the view, asked one time', async () => {
    await conflict('m.txt', 'n.txt');
    await open();
    const own = merge.paneTitles;
    let text = '';
    merge.paneTitles = async (repository) => {
      text = await type();
      return own.call(merge, repository);
    };
    try {
      const asked = await asks(merge, () => saveMerge('save-stage', RESOLVED));
      assert.equal(asked.title, EXIT);
      await asked.answer(false);
    } finally {
      merge.paneTitles = own;
    }
    assert.deepEqual([merge.path, merge.merged, merge.edited, tabs(/^Merge m\.txt/).length, popups], ['m.txt', text, true, 1, []]);
  });

  it('a view closed while a Save runs, and back after Cancel, saves again', async () => {
    await conflict('m.txt');
    await open();
    const text = await type();
    let answer = () => undefined as void;
    slow = new Promise<void>((resolve) => { answer = resolve; });
    await during(() => saveMerge('save', RESOLVED), async () => {
      await vscode.window.tabGroups.close(tabs(/^Merge m\.txt/));
      await waitFor(() => popups.length === 1, 'the popup');
    });
    assert.equal(read('m.txt'), RESOLVED);
    answer();
    await waitFor(() => tabs(/^Merge m\.txt/).length === 1 && merge.running, 'the view again');
    assert.equal(merge.merged, text);
    await saveMerge('save', `${RESOLVED}again\n`);
    assert.equal(read('m.txt'), `${RESOLVED}again\n`, told.join(' | '));
  });

  it('an edit from a page that is not shown any more does not change the text, and one just before a reload is asked about', async () => {
    await conflict('m.txt');
    await open();
    const { generation } = merge;
    await open();
    assert.notEqual(merge.generation, generation, 'the file read again');
    const { merged } = merge;
    await merge.receive({ type: 'edit', path: 'm.txt', text: 'of the page before\n', edited: true, boxes: [], generation });
    assert.deepEqual([merge.merged, merge.edited], [merged, false]);
    await waitFor(() => merge.questions?.canAsk === true, 'the merge page to take questions');
    const own = merge.paneTitles;
    let text = '';
    merge.paneTitles = async (repository) => {
      text = await type();
      return own.call(merge, repository);
    };
    try {
      await (await asks(merge, async () => start('m.txt'))).answer(false);
    } finally {
      merge.paneTitles = own;
    }
    assert.deepEqual([merge.merged, merge.edited], [text, true]);
  });

  it('a line break in the name of a file does not start a line in the question', async function () {
    if (process.platform === 'win32') skipBecause(this, 'a Windows file name has no line break');
    const name = 'a\nb.txt';
    await conflict(name);
    await start(name);
    await waitFor(() => merge.path === name && merge.questions?.canAsk === true, 'the merge view');
    const marked = await asks(merge, () => saveMerge('save-stage', MARKED, name));
    assert.match(marked.text, /\n\nLines 2, 4, and 6 of a b\.txt start with a conflict marker\.$/);
    await marked.answer(false);
  });

  /** The comparison of the first of two changed files. */
  async function compareTwo(first = 'one.txt', second = 'two.txt'): Promise<(name: string) => Promise<unknown>> {
    for (const name of [first, second]) writeFileSync(at(name), 'committed\n');
    git('add', first, second);
    git('commit', '-q', '--no-gpg-sign', '-m', 'two files');
    for (const name of [first, second]) writeFileSync(at(name), 'changed\n');
    const show = async (name: string) => vscode.commands.executeCommand('gongjubao.compareWithStaged', uri(name));
    await show(first);
    await waitFor(() => compare.questions?.canAsk === true, 'the comparison to take questions');
    return show;
  }

  it('text typed in the comparison while the next file is read is asked about', () => withSideBySideStyle(async () => {
    const show = await compareTwo();
    const own = compare.sides;
    compare.sides = async (...args) => {
      const read = await own.apply(compare, args);
      await compare.receive({ kind: 'dirty', dirty: true });
      return read;
    };
    try {
      await (await asks(compare, () => show('two.txt'))).answer(false);
    } finally {
      delete (compare as Partial<CompareHost>).sides;
    }
    assert.deepEqual([tabs(/^one\.txt \(Staged/).length, compare.dirty], [1, true]);
  }));

  it('text typed in the comparison while the question is open is asked about again', () => withSideBySideStyle(async () => {
    const show = await compareTwo();
    await compare.receive({ kind: 'dirty', dirty: true, text: 'before\n' });
    const done = show('two.txt');
    const questions = compare.questions!;
    await waitFor(() => questions.last !== undefined, 'the question');
    const first = questions.last;
    await compare.receive({ kind: 'dirty', dirty: true, text: 'after\n' });
    questions.takes({ type: 'answer', nonce: questions.nonce, id: first!.id, confirm: true, choice: 0, checked: false });
    await waitFor(() => questions.last !== first || tabs(/^two\.txt \(Staged/).length === 1, 'the question about the new text');
    assert.deepEqual([tabs(/^one\.txt \(Staged/).length, compare.typed], [1, 'after\n']);
    questions.takes({ type: 'answer', nonce: questions.nonce, id: questions.last!.id, confirm: false, choice: 0, checked: false });
    await done;
    assert.deepEqual([tabs(/^one\.txt \(Staged/).length, compare.typed, popups], [1, 'after\n', []]);
  }));

  it('a save of the comparison that ends after another file took the tab leaves that file\'s unsaved edits', () => withSideBySideStyle(async () => {
    const show = await compareTwo();
    await during(() => compare.receive({ kind: 'save', text: 'saved\n', generation: compare.shownGeneration }), async () => {
      await show('two.txt');
      await waitFor(() => tabs(/^two\.txt \(Staged/).length === 1 && compare.questions?.canAsk === true, 'two.txt in the tab');
      await compare.receive({ kind: 'dirty', dirty: true });
    });
    assert.deepEqual([read('one.txt'), compare.dirty], ['saved\n', true]);
  }));

  it('a line break in the name of a compared file does not start a line in the question', function () {
    if (process.platform === 'win32') skipBecause(this, 'a Windows file name has no line break');
    return withSideBySideStyle(async () => {
      const show = await compareTwo('one.txt', 'a\nb.txt');
      await compare.receive({ kind: 'dirty', dirty: true });
      const asked = await asks(compare, () => show('a\nb.txt'));
      assert.equal(asked.text, 'Discard them to show a b.txt (Staged ↔ Local)?');
      await asked.answer(false);
    });
  });

  const DISCARD = [{ text: 'The comparison has unsaved edits (one.txt (Staged ↔ Local)). Discard them and close the comparison?', detail: '', buttons: ['Discard Edits'] }];
  const TYPED = 'changed\ntyped\n';
  const typeInComparison = () => compare.receive({ kind: 'dirty', dirty: true, text: TYPED, generation: compare.shownGeneration });
  const oneTabs = () => tabs(/^one\.txt \(Staged/);
  /** Closes the comparison and gives what the page that comes back tells the host, once the popup was answered with Cancel. */
  async function closeAndCancel(meanwhile = () => undefined as void): Promise<unknown> {
    const { receive } = compare;
    let said: unknown;
    compare.receive = (message) => {
      if (message.kind === 'dirty') said = message.text;
      return receive.call(compare, message);
    };
    let answer = () => undefined as void;
    slow = new Promise<void>((resolve) => { answer = resolve; });
    try {
      await vscode.window.tabGroups.close(oneTabs());
      await waitFor(() => popups.length > 0, 'the popup');
      assert.deepEqual([popups.splice(0), oneTabs().length], [DISCARD, 0]);
      meanwhile();
      answer();
      await waitFor(() => oneTabs().length === 1 && said !== undefined, 'the comparison again, with the report of its page');
    } finally {
      delete (compare as Partial<CompareHost>).receive;
    }
    return said;
  }

  it('the X of the comparison asks in the popup, and Cancel brings it back with the typed text; Discard Edits does not', () => withSideBySideStyle(async () => {
    const show = await compareTwo();
    await typeInComparison();
    for (let round = 0; round < 2; round++) assert.deepEqual([await closeAndCancel(), compare.dirty, read('one.txt')], [TYPED, true, 'changed\n']);
    button = 'Discard Edits';
    await vscode.window.tabGroups.close(oneTabs());
    await waitFor(() => popups.length > 0, 'the popup');
    // Text that was still held would ask again before another file opens.
    await show('two.txt');
    await waitFor(() => compare.questions?.canAsk === true, 'the other comparison');
    assert.deepEqual([popups, compare.dirty, oneTabs().length, read('one.txt')], [DISCARD, false, 0, 'changed\n']);
  }));

  it('a comparison that comes back tells of a file that changed meanwhile, and one whose save has the text does not ask', () => withSideBySideStyle(async () => {
    await compareTwo();
    await typeInComparison();
    assert.equal(await closeAndCancel(() => writeFileSync(at('one.txt'), 'of another program\n')), TYPED);
    await waitFor(() => told.length > 0, 'the message');
    assert.match(told.join(' | '), /one\.txt changed on disk, and this comparison has unsaved edits to it/);
    await waitFor(() => compare.questions?.canAsk === true, 'the comparison to take questions');
    await during(() => compare.receive({ kind: 'save', text: TYPED, generation: compare.shownGeneration }), async () => {
      await vscode.window.tabGroups.close(oneTabs());
      await waitFor(() => oneTabs().length === 0, 'the tab to close');
    });
    assert.deepEqual([read('one.txt'), popups, compare.dirty], [TYPED, [], false]);
  }));

  it('text of a closed comparison does not replace the unsaved edits of the file that is shown then', () => withSideBySideStyle(async () => {
    const show = await compareTwo();
    /** `two.txt` in the tab with typed text, and Cancel in the question over it: its text stays, and the closed one's goes to an editor. */
    const typeInTwo = async () => {
      await show('two.txt');
      await waitFor(() => tabs(/^two\.txt \(Staged/).length === 1 && compare.questions?.canAsk === true, 'two.txt in the tab');
      await typeInComparison();
    };
    const keepsBoth = async (one: string) => {
      const questions = compare.questions!;
      await waitFor(() => questions.last !== undefined, 'the question over the other comparison');
      assert.deepEqual([popups.splice(0), questions.last!.question.title], [DISCARD, 'The comparison has unsaved edits (two.txt (Staged ↔ Local)).']);
      questions.takes({ type: 'answer', nonce: questions.nonce, id: questions.last!.id, confirm: false, choice: 0, checked: false });
      const kept = () => vscode.workspace.textDocuments.find((each) => each.isUntitled && each.getText() === TYPED);
      await waitFor(() => kept() !== undefined && told.some((each) => /unsaved text of one\.txt .* is in a new text editor/.test(each)), 'the text in an editor');
      told = [];
      assert.deepEqual([tabs(/^two\.txt \(Staged/).length, compare.dirty, read('one.txt'), read('two.txt')], [1, true, one, 'changed\n']);
      await vscode.window.showTextDocument(kept()!);
      await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
      await compare.receive({ kind: 'dirty', dirty: false, generation: compare.shownGeneration });
    };
    // Closed while its question is open.
    await typeInComparison();
    let answer = () => undefined as void;
    slow = new Promise<void>((resolve) => { answer = resolve; });
    await vscode.window.tabGroups.close(oneTabs());
    await waitFor(() => popups.length > 0, 'the popup');
    await typeInTwo();
    answer();
    await keepsBoth('changed\n');
    // Closed while a save runs.
    await vscode.window.tabGroups.close(tabs(/^two\.txt \(Staged/));
    await show('one.txt');
    await waitFor(() => oneTabs().length === 1 && compare.questions?.canAsk === true, 'one.txt in the tab');
    await during(() => compare.receive({ kind: 'save', text: 'saved\n', generation: compare.shownGeneration }), async () => {
      await typeInComparison();
      await vscode.window.tabGroups.close(oneTabs());
      await typeInTwo();
    });
    await keepsBoth('saved\n');
  }));

  /** `run` with a rescan that `instead` replaces. */
  async function withRescan(instead: () => Promise<void>, run: () => Promise<unknown>): Promise<void> {
    const { repositories } = await extension();
    repositories.rescan = instead;
    try {
      await run();
    } finally {
      delete (repositories as Partial<typeof repositories>).rescan;
    }
  }

  it('a save or a read of the index that fails does not lose the text of a closed comparison', () => withSideBySideStyle(async () => {
    await compareTwo();
    const failed = () => Promise.reject(new Error('the read failed'));
    await withRescan(failed, () => during(() => assert.rejects(async () => compare.receive({ kind: 'save', text: 'saved\n', generation: compare.shownGeneration }), /the read failed/), async () => {
      await typeInComparison();
      compare.withStage = () => {
        delete (compare as Partial<CompareHost>).withStage;
        return failed();
      };
      await vscode.window.tabGroups.close(oneTabs());
    }));
    await waitFor(() => oneTabs().length === 1 && compare.questions?.canAsk === true, 'the comparison again');
    assert.deepEqual([popups, compare.dirty, Object.hasOwn(compare, 'withStage')], [DISCARD, true, false]);
    popups = [];
    assert.equal(await closeAndCancel(), TYPED);
    await compare.receive({ kind: 'dirty', dirty: false, generation: compare.shownGeneration });
  }));

  it('text typed while a save of the comparison runs is unsaved also before the page answers', () => withSideBySideStyle(async () => {
    await compareTwo();
    const held: unknown[] = [];
    await withRescan(async () => { held.push([compare.dirty, compare.typed, read('one.txt')]); }, () =>
      during(() => compare.receive({ kind: 'save', text: 'saved\n', generation: compare.shownGeneration }), typeInComparison));
    assert.deepEqual(held, [[true, TYPED, 'saved\n']]);
    await compare.receive({ kind: 'dirty', dirty: false, generation: compare.shownGeneration });
  }));

  /** `one.txt` saved with `saved` while its tab closes with `typed` in it and `two.txt` takes the tab. */
  async function closeDuringSave(show: (name: string) => Promise<unknown>, saved: string, typed: string): Promise<void> {
    await during(() => compare.receive({ kind: 'save', text: saved, generation: compare.shownGeneration }), async () => {
      await compare.receive({ kind: 'dirty', dirty: true, text: typed, generation: compare.shownGeneration });
      await vscode.window.tabGroups.close(oneTabs());
      await show('two.txt');
      await waitFor(() => tabs(/^two\.txt \(Staged/).length === 1 && compare.questions?.canAsk === true, 'two.txt in the tab');
    });
    assert.equal(read('one.txt'), saved);
  }
  const answerOver = (questions: PanelQuestions, confirm: boolean) =>
    questions.takes({ type: 'answer', nonce: questions.nonce, id: questions.last!.id, confirm, choice: 0, checked: false });

  it('text that a save wrote after its tab closed is not asked about, also when another file has the tab', () => withSideBySideStyle(async () => {
    const show = await compareTwo();
    await closeDuringSave(show, TYPED, TYPED);
    // The control: the close of another file with unsaved text asks, and its popup is the only one.
    await typeInComparison();
    await vscode.window.tabGroups.close(tabs(/^two\.txt \(Staged/));
    button = 'Discard Edits';
    await waitFor(() => popups.length > 0, 'the popup');
    assert.deepEqual([popups.map((each) => each.text), oneTabs().length, told], [[DISCARD[0]!.text.replace('one.txt', 'two.txt')], 0, []]);
  }));

  it('text undone before the tab closed is asked about when the save wrote the text before', () => withSideBySideStyle(async () => {
    const show = await compareTwo();
    await closeDuringSave(show, TYPED, 'changed\n');
    await waitFor(() => oneTabs().length === 1 && compare.questions?.canAsk === true, 'the comparison again');
    assert.deepEqual([popups, compare.typed, compare.dirty, told], [DISCARD, 'changed\n', true, []]);
    await compare.receive({ kind: 'dirty', dirty: false, generation: compare.shownGeneration });
  }));

  it('a file that Diff Anyway loads does not replace a comparison that came back meanwhile', () => withSideBySideStyle(async () => {
    const show = await compareTwo();
    await typeInComparison();
    let answer = () => undefined as void;
    slow = new Promise<void>((resolve) => { answer = resolve; });
    await vscode.window.tabGroups.close(oneTabs());
    await waitFor(() => popups.length > 0, 'the popup');
    await show('two.txt');
    const own = compare.sides;
    let loaded = () => undefined as void;
    const load = new Promise<void>((resolve) => { loaded = resolve; });
    compare.sides = async (...args) => {
      delete (compare as Partial<CompareHost>).sides;
      await load;
      return own.apply(compare, args);
    };
    const done = compare.receive({ kind: 'diffAnyway', generation: compare.shownGeneration });
    answer();
    await waitFor(() => oneTabs().length === 1 && compare.questions?.canAsk === true, 'the first comparison again');
    const questions = compare.questions!;
    const before = questions.last;
    loaded();
    await waitFor(() => questions.last !== before, 'the question over it');
    answerOver(questions, false);
    await done;
    assert.deepEqual([oneTabs().length, compare.typed, compare.dirty], [1, TYPED, true]);
    await compare.receive({ kind: 'dirty', dirty: false, generation: compare.shownGeneration });
  }));

  it('a comparison that comes back over another one shows its file as it is after the question', () => withSideBySideStyle(async () => {
    const show = await compareTwo();
    await typeInComparison();
    let answer = () => undefined as void;
    slow = new Promise<void>((resolve) => { answer = resolve; });
    await vscode.window.tabGroups.close(oneTabs());
    await waitFor(() => popups.length > 0, 'the popup');
    await show('two.txt');
    await waitFor(() => compare.questions?.canAsk === true, 'two.txt in the tab');
    await typeInComparison();
    const questions = compare.questions!;
    answer();
    await waitFor(() => questions.last !== undefined, 'the question over two.txt');
    writeFileSync(at('one.txt'), 'of another program\n');
    answerOver(questions, true);
    await waitFor(() => oneTabs().length === 1, 'the first comparison again');
    assert.deepEqual([compare.texts[1], compare.typed], ['of another program\n', TYPED]);
    assert.match(told.join(' | '), /one\.txt changed on disk, and this comparison has unsaved edits to it/);
    await waitFor(() => compare.questions?.canAsk === true, 'the comparison to take questions');
    await compare.receive({ kind: 'dirty', dirty: false, generation: compare.shownGeneration });
  }));

  it('closing the page is a Cancel', async () => {
    await conflict('m.txt');
    await open();
    const conflicted = read('m.txt');
    const asked = await asks(merge, () => merge.receive({ type: 'save-stage', path: 'm.txt', text: MARKED, remaining: 0, changes: 0 }));
    await vscode.window.tabGroups.close(tabs(/^Merge m\.txt/));
    await asked.answer(true, 0);
    assert.deepEqual([read('m.txt'), statusOf('m.txt')], [conflicted, 'UU']);
  });
});
