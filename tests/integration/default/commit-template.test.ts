import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { mkdirSync, writeFileSync, symlinkSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, git, reset, root, skipBecause, waitFor, write } from '../support/harness';

/**
 * IT-CMT-041 — `commit.template`: a template inside the repository pre-fills a new message,
 * with its comment lines kept for the user; one the repository points outside itself does not.
 *
 * @covers REQ-CMT-041
 *
 * The second half is S22. Measured on the old code in this host: a `.git/config`
 * naming `../outside-s22.txt` put "not yours" in the commit box (the case stops at the first
 * value; the absolute path and the symlink took the same route). The refusals run first so no draft is left for the control.
 */
describe('IT-CMT-041 — commit.template', function () {
  this.timeout(60_000);

  const outside = join(root(), '..', 'outside-s22.txt');

  /**
   * Open a new message and read what it was seeded with: the file the editor writes and then
   * opens (`.git/gongjubao/COMMIT_EDITMSG`), which is the seed itself. The document shown
   * for it is read too: the editor edits the document it still holds rather than writing under it
   * (REQ-CMT-084), so it shows the seed once the command has run.
   */
  const seeded = async (expected?: string): Promise<string> => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    await waitFor(() => vscode.window.activeTextEditor !== undefined, 'the message editor to open');
    const file = readFileSync(join(root(), '.git', 'gongjubao', 'COMMIT_EDITMSG'), 'utf8');
    if (expected !== undefined) {
      await waitFor(() => vscode.window.activeTextEditor?.document.getText().includes(expected) === true,
        `the message editor to show ${JSON.stringify(expected)}`);
    }
    return file;
  };

  const link = join(root(), 'link-s22');

  before(async () => {
    await reset();
    // A draft wins over the template (REQ-CMT-041: only a new, empty message is pre-filled), and the file
    // before this one leaves its last message typed: IT-CMT-050's refusal case. `reset` drops it only when its
    // `closeAllEditors` comes inside the 400 ms save debounce, while the document is still dirty: traced, its text
    // then went back to empty and the draft with it. A slower start let the save win, the draft stayed, and every
    // case below seeded it (gate 080f69bb, default2). Emptied here as the user would, in the message box.
    await ((await api()) as unknown as { messageView: { receive(message: unknown): Promise<void> } }).messageView.receive({ type: 'edit', text: '' });
    writeFileSync(outside, 'not yours\n');
    rmSync(link, { force: true });
  });

  after(async () => {
    // Empty the editor so the draft this file leaves behind is empty, then unset the template.
    const editor = vscode.window.activeTextEditor;
    if (editor) {
      await editor.edit((builder) => builder.delete(new vscode.Range(
        new vscode.Position(0, 0), editor.document.positionAt(editor.document.getText().length))));
    }
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    try { git('config', '--unset', 'commit.template'); } catch { /* already unset */ }
    // The link too: left dangling, it fails `check:tiers`, which stats everything under tests/.
    rmSync(link, { force: true });
    rmSync(outside, { force: true });
  });

  it('ignores a template the repository points outside itself', async () => {
    await api();
    symlinkSync(outside, link);
    for (const value of ['../outside-s22.txt', outside, 'link-s22', 'docs/../../outside-s22.txt']) {
      git('config', 'commit.template', value);
      const text = await seeded();
      assert.equal(text, '', `commit.template = ${value} seeded a message: ${JSON.stringify(text)}`);
    }
  });

  it('reads nothing through a link of the repository for a ~/ or a relative path of the user\'s own configuration', async function () {
    if (process.platform === 'win32') skipBecause(this, 'a link needs a right that the runner does not have');
    const { repositories } = await api();
    // As an unpacked repository has them: a folder `~` with a link out, and a link beside it.
    rmSync(join(root(), '~'), { recursive: true, force: true });
    mkdirSync(join(root(), '~'));
    symlinkSync(outside, join(root(), '~', 'gongjubao-no-such-template'));
    rmSync(link, { force: true });
    symlinkSync(outside, link);
    // The scope is the one part that is played: git reads the value from the local file, with the options asked for.
    const executor = repositories.git as unknown as { run(args: string[], options: { onStdout?: (chunk: string) => void }): Promise<unknown> };
    const own = executor.run;
    executor.run = (args, options) => own.call(executor, args, args.includes('--show-scope')
      ? { ...options, onStdout: (chunk) => options.onStdout?.(chunk.replace(/^local\t/, 'global\t')) } : options);
    try {
      for (const value of ['~/gongjubao-no-such-template', 'link-s22']) {
        git('config', 'commit.template', value);
        assert.equal(await seeded(), '', `commit.template = ${value} seeded a message through the link`);
      }
    } finally {
      executor.run = own;
      rmSync(join(root(), '~'), { recursive: true, force: true });
      rmSync(link, { force: true });
    }
  });

  it('pre-fills a new message from a template inside the repository, comment lines kept', async () => {
    await api();
    write('.gitmessage', 'Subject from template\n\n# Lines starting with # are dropped on commit\n');
    git('config', 'commit.template', '.gitmessage');
    const text = await seeded('Subject from template');
    assert.ok(text.includes('Subject from template'), `the template did not seed the message: ${JSON.stringify(text)}`);
    assert.ok(text.includes('# Lines starting with #'), 'the comment lines are kept for the user');
  });
});
