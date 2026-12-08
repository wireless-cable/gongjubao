import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git, waitFor, signedCommits } from '../support/harness';

/**
 * Blame's hover says a line's commit is signed, as the Log does (REQ-LOG-115).
 *
 * @covers REQ-LOG-115
 *
 * The hovers are decoration `hoverMessage`s built for the lines in view, so the signature
 * is asked for there: one `%G?` lookup for the window's commits, and the hovers rebuilt when it
 * answers. The oracle is git's own `%G?` for each line's commit; the control is the unsigned line.
 */
describe('IT-LOG-115 — blame\'s hover carries the signature', function () {
  this.timeout(60_000);
  let unsign = () => undefined as void;
  beforeEach(async () => reset());
  afterEach(async () => {
    unsign();
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('shows the lock on a line from a signed commit, nothing on an unsigned one, after one lookup', async () => {
    const file = 'blame-signed.txt';
    write(file, 'unsigned line\n');
    git('add', file);
    git('commit', '-q', '--no-gpg-sign', '-m', 'unsigned');
    unsign = signedCommits(0);
    write(file, 'unsigned line\nsigned line\n');
    git('add', file);
    git('commit', '-q', '-S', '-m', 'signed');
    // The oracle: git itself says the second commit verifies and the first is unsigned.
    assert.equal(git('log', '-1', '--format=%G?').trim(), 'G');
    assert.equal(git('log', '-1', '--skip=1', '--format=%G?').trim(), 'N');

    const extension = await api();
    await extension.repositories.rescan();
    const lookups: string[][] = [];
    const watching = extension.repositories.git.observe((record) => {
      if (record.args.includes('--no-walk=unsorted') && record.args.some((arg) => arg.includes('%G?'))) lookups.push([...record.args]);
    });
    try {
      // `appendText` escapes git's text, spaces included (`&nbsp;`): read it back as words.
      const hover = (line: number) => extension.blame.hoverText(editor, line)?.replaceAll('&nbsp;', ' ');
      const document = await vscode.workspace.openTextDocument(
        vscode.Uri.file(`${extension.repositories.all[0]?.root ?? ''}/${file}`));
      const editor = await vscode.window.showTextDocument(document);
      await extension.blame.annotate(editor);

      await waitFor(() => hover(1)?.includes('Signature verified') === true,
        'the signed line\'s hover to carry the lock').catch((error: unknown) => {
        throw new Error(`${String(error)}; hover 1: ${JSON.stringify(hover(1))}; `
          + `hovered: ${JSON.stringify(extension.blame.hoveredLines(editor))}; lookups: ${JSON.stringify(lookups)}`);
      });
      assert.match(hover(1) ?? '', /`(?:[0-9a-f]{64}|[0-9a-f]{40})` · 🔒 Signature verified/);
      const unsigned = hover(0) ?? '';
      assert.ok(unsigned.includes('unsigned'), 'the control: the unsigned line has its hover');
      assert.doesNotMatch(unsigned, /🔒|🔓|⚠|Signature|signature/, 'and no signature mark');
      assert.equal(lookups.length, 1, `one lookup for the window, not one per line: ${JSON.stringify(lookups)}`);
    } finally {
      watching.dispose();
    }
  });
});
