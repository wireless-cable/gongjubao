import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { join } from 'node:path';
import { api, reset, write, waitFor, git, root } from '../support/harness';

/**
 * Staging from inside the diff, and the alignment the native editor cannot draw.
 *
 * @covers REQ-DIF-047, REQ-DIF-048, REQ-DIF-049
 *
 * The reference implementation puts a checkbox per difference in the diff's gutter. Both
 * gutter menu ids VS Code has are proposed, so the stable variant's affordance is a CodeLens
 * per hunk — and a CodeLens is a thing tier 2 can ask for by name and then *invoke*, which is
 * closer to the click than most surfaces in this suite get.
 */

const file = (name: string): vscode.Uri => vscode.Uri.file(join(root(), name));

/** Our lenses on a document, with the platform's own provider run for us. */
async function lensesOn(uri: vscode.Uri): Promise<vscode.CodeLens[]> {
  const all = await vscode.commands.executeCommand<vscode.CodeLens[]>(
    'vscode.executeCodeLensProvider', uri);
  // The header's command id is the empty string — a CodeLens with nothing to invoke is how
  // a counter is drawn — so it is in this set on purpose.
  const ours = new Set(['', 'gongjubao.stageChange', 'gongjubao.rollbackChange',
    'gongjubao.unstageChange']);
  return (all ?? []).filter((lens) => ours.has(lens.command?.command ?? ''));
}

const titles = (lenses: readonly vscode.CodeLens[]): string[] =>
  lenses.map((lens) => lens.command?.title ?? '');

describe('IT-DIF-047 — the diff stages the change it is showing', function () {
  this.timeout(60_000);

  beforeEach(async () => reset());

  /** Three changes far enough apart that git keeps them three hunks. */
  async function threeChanges(): Promise<vscode.Uri> {
    const lines = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`);
    write('lensed.txt', `${lines.join('\n')}\n`);
    git('add', '--', 'lensed.txt');
    git('commit', '-m', 'lensed');

    const changed = [...lines];
    changed[4] = 'line 5 CHANGED';
    changed[29] = 'line 30 CHANGED';
    changed[54] = 'line 55 CHANGED';
    write('lensed.txt', `${changed.join('\n')}\n`);
    const { repositories } = await api();
    await repositories.rescan();
    return file('lensed.txt');
  }

  /** The diff has to be open: a lens in a plain editor is not what this requirement asks for. */
  async function openDiff(uri: vscode.Uri): Promise<void> {
    await vscode.commands.executeCommand('gongjubao.showDiff', uri);
    await waitFor(
      () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).some((tab) =>
        tab.input instanceof vscode.TabInputTextDiff
        && tab.input.modified.toString() === uri.toString()),
      'the diff to open',
    );
  }

  it('carries stage and discard on every change, and counts what git counts', async () => {
    const uri = await threeChanges();
    await openDiff(uri);

    const lenses = await lensesOn(uri);
    // **A subsequence, not the whole list**, since the per-line checkboxes landed: they
    // interleave with the hunk rows by line number, and an exact list makes adding a
    // *correct* affordance a failure. Same correction `UT-TST-020` and REQ-EDT-041's menu
    // test already carry. What REQ-DIF-047 is about is the header and a Stage/Discard pair
    // per change.
    const hunkRows = titles(lenses).filter((title) => title !== '$(circle-large-outline)');
    assert.deepEqual(hunkRows, [
      '3 changes · 0 staged',
      'Stage', 'Rollback', 'Stage', 'Rollback', 'Stage', 'Rollback',
    ]);
    // REQ-DIF-049: one checkbox per changed line, and this fixture changes three lines.
    assert.equal(titles(lenses).filter((title) => title === '$(circle-large-outline)').length, 3);
    // The header is a count and not an action: REQ-CMT-023 says the index is the model, so
    // there is nothing to toggle here that git does not already answer.
    assert.equal(lenses[0]?.command?.command, '');
    // Zero-based, and on the changed line itself — 5, 30 and 55 — rather than three lines
    // of context above each of them.
    assert.deepEqual(
      lenses.filter((lens) => lens.command?.title !== '$(circle-large-outline)')
        .slice(1).map((lens) => lens.range.start.line),
      [4, 4, 29, 29, 54, 54],
    );
  });

  it('stages exactly the change its lens sits on, and the count moves by one', async () => {
    const uri = await threeChanges();
    await openDiff(uri);

    const stageFirst = (await lensesOn(uri))
      .find((lens) => lens.command?.command === 'gongjubao.stageChange');
    assert.ok(stageFirst, 'no Stage lens to click');
    await vscode.commands.executeCommand(
      stageFirst.command!.command, ...(stageFirst.command!.arguments ?? []));

    // git's answer, not ours: the first change is in the index and the other two are not.
    await waitFor(
      () => git('diff', '--cached', '--', 'lensed.txt').includes('line 5 CHANGED'),
      'the first change to reach the index',
    );
    const staged = git('diff', '--cached', '--', 'lensed.txt');
    assert.ok(!staged.includes('line 30 CHANGED'), 'the second change was staged too');
    assert.ok(!staged.includes('line 55 CHANGED'), 'the third change was staged too');
    assert.ok(git('diff', '--', 'lensed.txt').includes('line 30 CHANGED'), 'the rest left the working tree');

    await waitFor(async () => titles(await lensesOn(uri))[0] === '3 changes · 1 staged',
      'the header to count the staged change');
  });

  it('offers nothing outside a diff, which is what makes the case above non-vacuous', async () => {
    // The control. The provider answers over `file:` documents, because that is what the
    // modified side of a comparison is — so a test that never closed the diff would pass
    // against a provider with no scoping at all.
    const uri = await threeChanges();
    await openDiff(uri);
    assert.ok((await lensesOn(uri)).length > 0, 'no lenses with the diff open');

    // The document stays open as an ordinary editor. Closing it outright would make the
    // provider unreachable rather than silent, and `executeCodeLensProvider` answers a
    // closed document with "Illegal argument" — which is not the same claim at all.
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri));
    await vscode.window.tabGroups.close(
      vscode.window.tabGroups.all.flatMap((group) => group.tabs)
        .filter((tab) => tab.input instanceof vscode.TabInputTextDiff));
    await waitFor(async () => (await lensesOn(uri)).length === 0, 'the lenses to stand down');
  });
});

describe('IT-DIF-049 — staging is by selection', function () {
  this.timeout(60_000);

  beforeEach(async () => reset());

  /** One hunk, five added lines, so a selection can take part of a change rather than a change. */
  async function fiveAdded(): Promise<vscode.TextEditor> {
    write('selected.txt', 'head\ntail\n');
    git('add', '--', 'selected.txt');
    git('commit', '-m', 'selected');
    write('selected.txt', 'head\na\nb\nc\nd\ne\ntail\n');
    const { repositories } = await api();
    await repositories.rescan();
    return vscode.window.showTextDocument(await vscode.workspace.openTextDocument(file('selected.txt')));
  }

  it('stages exactly the selected lines and splits the hunk in the index', async () => {
    const editor = await fiveAdded();
    // Lines 3 and 4 of seven — `b` and `c`, two of the five added.
    editor.selection = new vscode.Selection(2, 0, 3, 1);
    await vscode.commands.executeCommand('gongjubao.stageSelectedRanges');

    await waitFor(() => git('diff', '--cached', '--', 'selected.txt').includes('+b'),
      'the selection to reach the index');
    const staged = git('diff', '--cached', '--', 'selected.txt');
    assert.ok(staged.includes('+c'), staged);
    for (const line of ['+a', '+d', '+e']) {
      assert.ok(!staged.includes(line), `${line} was staged and was not selected:\n${staged}`);
    }
    // And the other three are still the working tree's, which is the half a "did it stage"
    // assertion alone would miss.
    const unstaged = git('diff', '--', 'selected.txt');
    for (const line of ['+a', '+d', '+e']) assert.ok(unstaged.includes(line), unstaged);
  });

  it('falls back to the whole change under the caret, and says which it took', async () => {
    const editor = await fiveAdded();
    const shown: string[] = [];
    const original = vscode.window.showInformationMessage;
    (vscode.window as { showInformationMessage: unknown }).showInformationMessage =
      (text: string, ...rest: unknown[]) => {
        shown.push(text);
        return (original as (...args: unknown[]) => Thenable<undefined>)(text, ...rest);
      };

    try {
      editor.selection = new vscode.Selection(3, 0, 3, 0);
      await vscode.commands.executeCommand('gongjubao.stageSelectedRanges');

      await waitFor(() => git('diff', '--cached', '--', 'selected.txt').includes('+a'),
        'the whole change under the caret to reach the index');
      const staged = git('diff', '--cached', '--', 'selected.txt');
      for (const line of ['+a', '+b', '+c', '+d', '+e']) assert.ok(staged.includes(line), staged);
      // REQ-DIF-049: an empty selection must never quietly stage more than was pointed at.
      // Waited for, not read at once: the message follows the rescan, which follows the index
      // write the wait above saw; a rescan may run longer.
      await waitFor(() => shown.some((text) => /No selection, so the change at lines 2–6 was staged\./.test(text)),
        `the message naming the extent that was staged: ${JSON.stringify(shown)}`);
    } finally {
      (vscode.window as { showInformationMessage: unknown }).showInformationMessage = original;
    }
  });
});

describe('IT-DIF-048 — the alignment this editor cannot draw', function () {
  this.timeout(30_000);

  it('has no diffEditor setting for the gap, which is why the requirement documents instead', () => {
    // REQ-DIF-048's canary, on the REQ-ARC-041 precedent. The whole `diffEditor.*` surface
    // was read against 1.136.1 and none of it touches alignment; the day one does, this goes
    // red and the real requirement becomes writable.
    const section = vscode.workspace.getConfiguration('diffEditor');
    const flatten = (value: unknown, prefix: string): string[] =>
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => typeof item !== 'function')
        .flatMap(([key, item]) => (item !== null && typeof item === 'object' && !Array.isArray(item)
          ? flatten(item, `${prefix}${key}.`)
          : [`${prefix}${key}`]));
    const settings = flatten(section, '');

    // The control: a registry this cannot read looks exactly like a registry with nothing
    // in it, and a canary that scanned nothing would pass for ever. `renderIndicators` is a
    // registered `diffEditor` boolean — `"diffEditor.renderIndicators":{type:"boolean",…}`
    // in 1.136.1 — so its absence means the read failed, not that VS Code dropped it.
    assert.ok(settings.includes('renderIndicators'), `diffEditor.* was not readable: ${settings.join(', ')}`);
    assert.ok(settings.includes('hideUnchangedRegions.enabled'), settings.join(', '));

    // **`diagonalFill` is a theme colour, not a setting**, and REQ-DIF-048 says otherwise.
    // `registerColor("diffEditor.diagonalFill", …)` is its only occurrence in the 1.136.1
    // bundle, and it is absent from the configuration registry — so `diffEditor.diagonalFill:
    // false` in `settings.json` does nothing at all. The walkthrough documents the colour
    // customisation instead; this pins the fact the correction rests on.
    assert.ok(!settings.includes('diagonalFill'),
      'diffEditor.diagonalFill is now a setting — REQ-DIF-048 can be taken literally again');

    const named = settings.filter((key) => /gap|filler|align|padding/i.test(key));
    assert.deepEqual(named, [], `a diffEditor setting now names alignment: ${named.join(', ')}`);
  });

  it('names both settings in the walkthrough rather than writing them', async () => {
    const extension = vscode.extensions.getExtension('wireless-cable.gongjubao');
    const steps = extension?.packageJSON.contributes?.walkthroughs?.[0]?.steps ?? [];
    const step = steps.find((candidate: { id?: string }) => candidate.id === 'diffSettings');
    assert.ok(step, 'the walkthrough has no step for the diff');

    const media = vscode.Uri.joinPath(extension!.extensionUri, step.media.markdown);
    const prose = Buffer.from(await vscode.workspace.fs.readFile(media)).toString('utf8');
    assert.match(prose, /diffEditor\.diagonalFill/);
    assert.match(prose, /diffEditor\.hideUnchangedRegions\.enabled/);
    // And it says which of the two is which, because the requirement got that wrong and a
    // reader following it into `settings.json` would set a key nothing reads.
    assert.match(prose, /workbench\.colorCustomizations/);

    // REQ-DIF-048 MUST NOT write either: they govern every diff in the editor.
    const configured = vscode.workspace.getConfiguration('diffEditor');
    const written = configured.inspect('hideUnchangedRegions.enabled');
    assert.equal(written?.globalValue, undefined, 'hideUnchangedRegions.enabled was written into the user\'s settings');
    assert.equal(written?.workspaceValue, undefined, 'hideUnchangedRegions.enabled was written into the workspace settings');
    const colours = vscode.workspace.getConfiguration('workbench').inspect('colorCustomizations');
    for (const scope of [colours?.globalValue, colours?.workspaceValue]) {
      assert.ok(!Object.keys((scope ?? {}) as Record<string, unknown>).includes('diffEditor.diagonalFill'),
        'the diagonal fill colour was written for the user');
    }
  });
});
