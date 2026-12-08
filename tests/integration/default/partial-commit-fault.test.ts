import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, git, root, quiesce } from '../support/harness';
import { hunkPatchFor } from '../../../src/core/patch/build';

/**
 * IT-CMT-032 — a partial commit that fails leaves the working tree byte-identical.
 *
 * @covers REQ-CMT-032
 *
 * Fault injection, as the requirement names it: one of two changes in a file is staged, a
 * pre-commit hook refuses, and the commit is attempted through the extension. The working
 * tree must be the bytes it was, the index must still hold exactly the staged half, and HEAD
 * must not move. Partial staging writes only the index, and committing writes nothing else,
 * so this holds by construction; `commitAtomically` and its plan, which no command reached,
 * were deleted and this is what the requirement keeps.
 */
describe('IT-CMT-032 — a refused partial commit leaves the working tree as it was', function () {
  this.timeout(60_000);
  const hook = () => join(root(), '.git', 'hooks', 'pre-commit');
  beforeEach(async () => reset());
  afterEach(async () => {
    rmSync(hook(), { force: true });
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  /** One of two changes staged; returns what must not change. */
  async function halfStaged(): Promise<{ fileBefore: Buffer; stagedBefore: string; headBefore: string }> {
    const lines = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`);
    write('partial.txt', `${lines.join('\n')}\n`);
    git('add', '--', 'partial.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'thirty lines');
    lines[2] = 'staged change';
    // A carriage return on the unstaged line, so "byte-identical" is about bytes, not text.
    lines[25] = 'unstaged change\r';
    write('partial.txt', `${lines.join('\n')}\n`);
    // Stage only the first hunk, the way the extension's partial staging does: through the index.
    const diff = git('diff', '--', 'partial.txt');
    const patch = hunkPatchFor(diff, 'partial.txt', [{ start: 3, end: 3 }]);
    assert.ok(patch, 'a patch for the first hunk');
    execFileSync('git', ['apply', '--cached', '-'], { cwd: root(), input: patch });

    const fileBefore = readFileSync(join(root(), 'partial.txt'));
    const stagedBefore = git('diff', '--cached');
    const headBefore = git('rev-parse', 'HEAD').trim();
    assert.match(stagedBefore, /staged change/);
    assert.doesNotMatch(stagedBefore, /unstaged change/, 'the control: only half is staged');

    return { fileBefore, stagedBefore, headBefore };
  }

  /** Commit through the extension with a message, every dialog answered with nothing. */
  async function commitThroughTheExtension(): Promise<void> {
    const extension = await api();
    await extension.repositories.rescan();
    await quiesce(extension.repositories);
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'the staged half'));
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { error: window.showErrorMessage, warn: window.showWarningMessage };
    window.showErrorMessage = async () => undefined;
    window.showWarningMessage = async () => undefined;
    try {
      await vscode.commands.executeCommand('gongjubao.commit');
    } finally {
      Object.assign(window, { showErrorMessage: saved.error, showWarningMessage: saved.warn });
    }
  }

  it('commits exactly the staged half without the hook (the control)', async () => {
    const { headBefore } = await halfStaged();
    await commitThroughTheExtension();
    assert.notEqual(git('rev-parse', 'HEAD').trim(), headBefore, 'the same flow commits when nothing refuses it');
    const committed = git('show', 'HEAD:partial.txt');
    assert.match(committed, /staged change/);
    assert.doesNotMatch(committed, /unstaged change/);
  });

  it('keeps the file\'s bytes, the staged half and HEAD when the hook refuses', async () => {
    const { fileBefore, stagedBefore, headBefore } = await halfStaged();
    writeFileSync(hook(), '#!/bin/sh\nexit 1\n');
    chmodSync(hook(), 0o755);
    await commitThroughTheExtension();

    assert.equal(git('rev-parse', 'HEAD').trim(), headBefore, 'the hook refused, so no commit');
    assert.ok(readFileSync(join(root(), 'partial.txt')).equals(fileBefore), 'the working tree is byte-identical');
    assert.equal(git('diff', '--cached'), stagedBefore, 'the index still holds exactly the staged half');
  });
});
