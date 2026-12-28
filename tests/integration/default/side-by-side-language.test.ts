import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, withSideBySideStyle, write, giveBackViews, showStub } from '../support/harness';

/**
 * The columns take the file's language from where VS Code takes it, not from the
 * extension alone: the first line (a shebang), `files.associations`, and a language the user set
 * on the file's document.
 *
 * @covers REQ-DIF-058
 *
 * The test plays the page, as IT-DIF-058 does, and asks both columns of a working-tree
 * comparison for their first line of code, the working column first (the page asks both; the
 * view loads the file's document for it). The control is a `.sh` file, coloured by its extension.
 * The shebang and `files.associations` cases were coloured before #204 too (both documents get
 * their language from VS Code); a shebang only the working copy has, and a language the user set,
 * were not on the staged side.
 */
describe('IT-DIF-058 — the columns take the language from where VS Code takes it', function () {
  this.timeout(60_000);
  const file = (name: string) => vscode.Uri.file(join(root(), name));

  before(async () => {
    await reset();
    write('control.sh', 'echo one # a note\n');
    write('run', '#!/bin/bash\necho one # a note\n');
    write('settings.cfgx', '// a note\nconst x = 1;\n');
    write('chosen', '// a note\nconst x = 1;\n');
    write('later', 'echo one # a note\n');
    git('add', '.');
    git('commit', '-q', '--no-gpg-sign', '-m', 'languages');
    write('control.sh', 'echo two # a note\n');
    write('run', '#!/bin/bash\necho two # a note\n');
    write('settings.cfgx', '// a note\nconst x = 2;\n');
    write('chosen', '// a note\nconst x = 2;\n');
    write('later', '#!/bin/bash\necho one # a note\n');
    await vscode.workspace.getConfiguration('files').update('associations', { '*.cfgx': 'typescript' }, vscode.ConfigurationTarget.Global);
  });

  after(async () => {
    await vscode.workspace.getConfiguration('files').update('associations', undefined, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  /** Whether each column colours its first line of code (after a shebang), the staged one first. */
  async function coloured(name: string, staged = 0, working = 0): Promise<boolean[]> {
    const extension = await api();
    return withSideBySideStyle(async () => {
      await vscode.commands.executeCommand('gongjubao.compareWithStaged', file(name));
      const text = (await vscode.workspace.fs.readFile(file(name))).toString();
      await waitFor(() => extension.sideBySide.texts.length === 2 && extension.sideBySide.texts[1] === text, `the side-by-side view of ${name}`);
      const generation = extension.sideBySide.shownGeneration;
      const result: boolean[] = [];
      for (const pane of [1, 0] as const) {
        const answered = await extension.sideBySide.receive({ kind: 'requestTokens', pane, from: 0, to: 2, generation });
        assert.equal(answered?.pane, pane, `no answer for column ${pane} of ${name}`);
        const line = pane === 0 ? staged : working;
        result[pane] = answered!.answer.lines.some((each) => each.line === line);
      }
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      return result;
    });
  }

  it('colours a `.sh` file by its extension (the control)', async () => {
    assert.deepEqual(await coloured('control.sh'), [true, true]);
  });

  it('colours a script without an extension by its shebang, on both sides', async () => {
    assert.deepEqual(await coloured('run', 1, 1), [true, true]);
  });

  it('colours the staged side of a script whose shebang only the working copy has, in the file\'s language', async () => {
    assert.deepEqual(await coloured('later', 0, 1), [true, true]);
  });

  it('colours a file that `files.associations` maps to a language, on both sides', async () => {
    assert.deepEqual(await coloured('settings.cfgx'), [true, true]);
  });

  it('colours both sides in the language the user set on the file', async () => {
    const document = await vscode.workspace.openTextDocument(file('chosen'));
    await vscode.languages.setTextDocumentLanguage(document, 'typescript');
    assert.deepEqual(await coloured('chosen'), [true, true]);
  });
});

/**
 * A bash file without the .sh extension, measured by a probe without the fix and with a first,
 * partial one: a shebang on one side only. A revision has no editor, so VS Code gives it
 * a language from its path and its own first line only. Each column now takes, when it is plain text,
 * the language of the file's own document (opened to ask), and then of another column of the same file.
 */
describe('IT-DIF-058 — a side without a shebang takes the language of the file and of the side with one', function () {
  after(giveBackViews);
  this.timeout(60_000);
  const SHEBANG = '#!/bin/bash\n';
  const body = (n: string) => `if [ -n "$HOME" ]; then echo ${n} # a note; fi\n`;
  let second = '';
  let posted: Record<string, unknown>[] = [];
  // The stub the Log was resolved against, hidden at the end: left visible, a later case that hides
  // the Log (IT-PERF-013) waits for it in vain.
  let resolved: { visible: boolean } | undefined;

  before(async () => {
    await reset();
    // Name → [commit 1, commit 2 (also the index), working copy].
    const cases: Record<string, [string, string, string]> = {
      gained: [body('one'), SHEBANG + body('two'), SHEBANG + body('two')],
      lost: [SHEBANG + body('one'), body('two'), body('two')],
      'tools/onlyfile': [body('one'), body('two'), SHEBANG + body('two')],
      threefile: [body('one'), body('two'), SHEBANG + body('two')],
      lostfile: [SHEBANG + body('one'), SHEBANG + body('two'), body('two')],
      nowhere: [body('one'), body('two'), body('two') + body('three')],
    };
    for (const [name, [one]] of Object.entries(cases)) write(name, one);
    git('add', '.');
    git('commit', '-q', '--no-gpg-sign', '-m', 'one');
    for (const [name, [, two]] of Object.entries(cases)) write(name, two);
    git('add', '.');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two');
    second = git('rev-parse', 'HEAD').trim();
    for (const [name, [, , working]] of Object.entries(cases)) write(name, working);
    const extension = await api();
    await extension.repositories.rescan();
    posted = [];
    const view = {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self', asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: Record<string, unknown>) => { posted.push(message); return Promise.resolve(true); },
      },
      onDidChangeVisibility: new vscode.EventEmitter<void>().event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    };
    showStub(extension.graph, view);
    resolved = view;
    await extension.graph.receive({ kind: 'ready' });
    await waitFor(() => posted.some((message) => message.kind === 'graph'), 'the first page of rows');
  });

  after(async () => {
    if (resolved) resolved.visible = false;
    resolved = undefined;
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  /** Whether each side-by-side column colours anything in its first lines, the left one first. */
  async function columns(open: () => PromiseLike<unknown>, right: string): Promise<boolean[]> {
    const extension = await api();
    return withSideBySideStyle(async () => {
      await open();
      await waitFor(() => extension.sideBySide.texts.length === 2 && extension.sideBySide.texts[1] === right, 'the side-by-side view');
      const generation = extension.sideBySide.shownGeneration;
      const result: boolean[] = [];
      for (const pane of [0, 1] as const) {
        const answered = await extension.sideBySide.receive({ kind: 'requestTokens', pane, from: 0, to: 3, generation });
        assert.equal(answered?.pane, pane, `no answer for column ${pane}`);
        result[pane] = answered!.answer.lines.length > 0;
      }
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      return result;
    });
  }
  const commitDiff = async (path: string) =>
    columns(() => api().then((extension) => extension.graph.receive({ kind: 'openFileDiff', hash: second, path })),
      git('show', `${second}:${path}`));

  it('a commit diff colours the side whose revision has no shebang, after the shebang came', async () => {
    assert.deepEqual(await commitDiff('gained'), [true, true]);
  });

  it('a commit diff colours the side whose revision has no shebang, after the shebang went', async () => {
    assert.deepEqual(await commitDiff('lost'), [true, true]);
  });

  it('a commit diff in a subfolder colours both revisions when only the file on disk has the shebang, not loaded before', async () => {
    assert.ok(!vscode.workspace.textDocuments.some((document) => document.uri.path.endsWith('/tools/onlyfile')), 'the control: the file is not loaded');
    assert.deepEqual(await commitDiff('tools/onlyfile'), [true, true]);
  });

  it('the three-pane view colours HEAD and the index when only the file has the shebang', async () => {
    const extension = await api();
    await extension.threeWay.show('threefile', { ours: 'HEAD', base: ':0', theirs: null }, {}, { root: root() });
    await waitFor(() => extension.threeWay.texts.length === 3, 'the three-pane view');
    for (const pane of [0, 1, 2]) {
      const answered = await extension.threeWay.receive({ type: 'requestTokens', pane, from: 0, to: 3, generation: extension.threeWay.shownGeneration });
      assert.equal(answered?.pane, pane, `no answer for pane ${pane}`);
      assert.ok(answered.answer.lines.length > 0, `pane ${pane} is plain`);
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('Changes colours the working copy that lost its shebang, as the staged side has one', async () => {
    assert.deepEqual(await columns(() => vscode.commands.executeCommand('gongjubao.compareWithStaged', vscode.Uri.file(join(root(), 'lostfile'))),
      body('two')), [true, true]);
  });

  it('leaves a file plain when no side and no file has a language (the control)', async () => {
    // VS Code's language detection guessed `shellscript` for this body about 1 s after the file document
    // opened (measured, no text editor needed), so a slow run coloured the working column. Off for the control.
    const editor = vscode.workspace.getConfiguration('workbench.editor');
    await editor.update('languageDetection', false, vscode.ConfigurationTarget.Global);
    try {
      assert.deepEqual(await columns(() => vscode.commands.executeCommand('gongjubao.compareWithStaged', vscode.Uri.file(join(root(), 'nowhere'))),
        body('two') + body('three')), [false, false]);
    } finally {
      await editor.update('languageDetection', undefined, vscode.ConfigurationTarget.Global);
    }
  });
});
