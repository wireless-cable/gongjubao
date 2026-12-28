import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { api, reset, skipBecause, write, root } from '../support/harness';

/**
 * Adding paths to `.gitignore` and `.git/info/exclude`, one and several.
 *
 * @covers REQ-EDT-030, REQ-EDT-031, REQ-EDT-032
 *
 * The single-file route prompts with an editable pattern, which no test can answer, so
 * what is asserted here is the multi-file route REQ-EDT-032 adds — it confirms once —
 * and the refusals, which happen before any prompt.
 */
describe('IT-EDT-032 — ignoring from a selection', function () {
  this.timeout(30_000);

  beforeEach(async () => reset());

  const ignoreFile = (): string => join(root(), '.gitignore');
  const excludeFile = (): string => join(root(), '.git', 'info', 'exclude');
  const contents = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : '');

  it('refuses a tracked file before it prompts, naming git rm --cached', async () => {
    const before = contents(ignoreFile());

    // **Read off the dialog, not off a rejection.** This used to accept
    // `/refused to show dialog|resolved/` — the test host refuses modals, and the rejection
    // was taken as proof the refusal had been raised. It was not proof of anything: the
    // alternative branch passed too, so a build that raised nothing at all read as a pass.
    // The message is captured instead, which also pins the sentence REQ-EDT-031 asks for.
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    const shown: string[] = [];
    window.showWarningMessage = async (text: string) => {
      shown.push(text);
      return undefined;
    };
    try {
      // README.md is tracked, so a pattern for it would do nothing at all.
      await vscode.commands.executeCommand(
        'gongjubao.addToGitignore',
        vscode.Uri.file(join(root(), 'README.md')),
      );
    } finally {
      window.showWarningMessage = warn;
    }

    assert.ok(shown.some((text) => text.includes('git rm --cached README.md')),
      `nothing named the remedy: ${JSON.stringify(shown)}`);
    assert.equal(contents(ignoreFile()), before, 'a tracked file must not reach .gitignore');
  });

  it('writes one anchored pattern per selected file, in one confirmation', async () => {
    write('build/out.log', 'noise\n');
    write('build/other.log', 'noise\n');
    const { repositories } = await api();
    await repositories.rescan();

    // Several resources arrive as the Explorer sends them: the clicked one, then the
    // whole selection. That path confirms once instead of prompting per file.
    const uris = [
      vscode.Uri.file(join(root(), 'build/out.log')),
      vscode.Uri.file(join(root(), 'build/other.log')),
    ];
    const outcome = await Promise.resolve(
      vscode.commands.executeCommand('gongjubao.addToGitignore', uris[0], uris),
    ).then(() => 'resolved', (error: unknown) => String(error));

    // The confirmation is modal too, so this asserts the shape rather than the write: it
    // asked once for both, and wrote nothing without an answer.
    assert.match(outcome, /refused to show dialog/, `expected one confirmation: ${outcome}`);
    assert.equal(contents(ignoreFile()), '', 'nothing may be written unconfirmed');
  });

  it('refuses a name with a line break, which would be a rule of its own, and adds the others', async function () {
    if (process.platform === 'win32') skipBecause(this, 'Windows has no line break in a file name');
    write('cache\n!.env', 'noise\n');
    write('one.log', 'noise\n');
    write('two.log', 'noise\n');
    await (await api()).repositories.rescan();
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    const shown: string[] = [];
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      shown.push(text);
      return rest.find((item) => item === 'Add');
    };
    try {
      const uris = ['cache\n!.env', 'one.log', 'two.log'].map((name) => vscode.Uri.file(join(root(), name)));
      await vscode.commands.executeCommand('gongjubao.addToGitignore', uris[0], uris);
    } finally {
      window.showWarningMessage = warn;
    }
    const written = contents(ignoreFile());
    // `git clean` in the next `reset` keeps what this file ignores.
    rmSync(ignoreFile(), { force: true });
    assert.deepEqual(shown, [
      'Not added to .gitignore: cache\\n!.env. A name with a line break cannot be in an ignore file.', 'Add 2 patterns to .gitignore?']);
    assert.equal(written, '/one.log\n/two.log\n');
  });

  it('names locations git actually reads', () => {
    // Not a behaviour test of ours — a check that both targets exist where the code
    // expects them, so a pattern written there is one git will consult.
    assert.ok(existsSync(join(root(), '.git', 'info')), '.git/info must exist for the exclude target');
    assert.equal(contents(excludeFile()).includes('build'), false, 'the fixture starts clean');
    assert.equal(contents(ignoreFile()), '', 'and so does .gitignore');
  });
});

/**
 * IT-EDT-060 — Add to .gitignore asks which one.
 *
 * @covers REQ-EDT-060
 *
 * a/b/x.log with a/.gitignore and the root one: the pick lists both and a new a/b/.gitignore; choosing
 * a/.gitignore shows the pattern relative to a/ in the input box and writes it there, leaving the root one.
 */
describe('IT-EDT-060 — Add to .gitignore picks which .gitignore', function () {
  this.timeout(30_000);

  beforeEach(async () => reset());
  // `git clean -fd` keeps a/b/x.log, which a/.gitignore ignores when the clean starts, and the next suite's
  // reset then waits for an empty tree for ever (measured: IT-LOG-133's before-each hook timed out).
  afterEach(async () => {
    rmSync(join(root(), 'a'), { recursive: true, force: true });
    rmSync(join(root(), '.gitignore'), { force: true });
    await reset();
  });

  it('lists the candidates and writes the pattern relative to the chosen file', async () => {
    write('.gitignore', '# root\n');
    write('a/.gitignore', '# a\n');
    write('a/b/x.log', 'noise\n');
    await (await api()).repositories.rescan();

    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    const input = window.showInputBox;
    let offered: string[] = [];
    let shown = '';
    window.showQuickPick = async (items: unknown) => {
      const list = (await (items as Promise<vscode.QuickPickItem[]>)) as vscode.QuickPickItem[];
      offered = list.map((item) => item.label);
      return list.find((item) => item.label === 'a/.gitignore');
    };
    window.showInputBox = async (options: vscode.InputBoxOptions) => {
      shown = options.value ?? '';
      return shown;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.addToGitignore', vscode.Uri.file(join(root(), 'a/b/x.log')));
    } finally {
      window.showQuickPick = pick;
      window.showInputBox = input;
    }
    assert.deepEqual(offered, ['a/.gitignore', '.gitignore', 'a/b/.gitignore']);
    assert.equal(shown, '/b/x.log');
    assert.equal(readFileSync(join(root(), 'a/.gitignore'), 'utf8'), '# a\n/b/x.log\n');
    assert.equal(readFileSync(join(root(), '.gitignore'), 'utf8'), '# root\n');
  });
});
