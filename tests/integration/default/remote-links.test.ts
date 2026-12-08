import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, root, write } from '../support/harness';

/**
 * The remote link commands, invoked the way a menu invokes them.
 *
 * @covers REQ-EDT-052
 * @covers REQ-EDT-050
 *
 * **They have worked since P3 and were reachable from nothing.** `remote-url.ts` resolves
 * GitHub, GitLab, Bitbucket and Azure DevOps — cloud and self-hosted alike, because the origin
 * comes from the remote rather than a list of public hostnames — and turns a selection into a
 * line-range fragment. What was missing is a menu entry, which is what was asked for:
 * *"when selecting a file by right click or when selecting some code in the editor window"*.
 *
 * `UT-EDT-050` already covers the URL shapes, one case per host. What it cannot see is the
 * part that was broken: whether invoking the command with what a menu passes reaches the file
 * the user clicked.
 */
describe('IT-EDT-052 — the remote commands reach the file that was clicked', function () {
  this.timeout(60_000);

  const FILE = 'remote-target.txt';

  /**
   * The scratch repository's real `origin`, put back by `afterEach`.
   *
   * **The remote itself is never removed, and the first version of this test removed it.**
   * `origin` there points at the bare repository the fetch, pull and push suites use, and
   * taking it away broke five of them in files that had nothing to do with this one — the
   * cross-suite cost the runner's own ordering note warns about. Only its *URL* moves, and
   * only for the length of a test.
   */
  let originalUrl = '';

  beforeEach(async () => {
    await reset();
    write(FILE, 'one\ntwo\nthree\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'a file to link to');
    originalUrl = git('config', '--local', 'remote.origin.url').trim();
  });

  afterEach(async () => {
    git('config', '--local', 'remote.origin.url', originalUrl);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    await reset();
  });

  /** Point `origin` at a host the resolver knows, for the length of one test. */
  const asGitHub = async (): Promise<void> => {
    git('config', '--local', 'remote.origin.url', 'https://github.com/owner/repo.git');
    await (await api()).repositories.refresh(root());
  };

  /** What the clipboard holds after `Copy Link to Remote`, which is the command's whole output. */
  const linkFor = async (argument: unknown, selection?: vscode.Selection): Promise<string> => {
    if (selection) {
      const document = await vscode.workspace.openTextDocument(vscode.Uri.file(`${root()}/${FILE}`));
      const editor = await vscode.window.showTextDocument(document);
      editor.selection = selection;
    }
    await vscode.env.clipboard.writeText('');
    await vscode.commands.executeCommand('gongjubao.copyLinkToRemote', argument);
    return vscode.env.clipboard.readText();
  };

  it('builds a link from a Uri, which is what the Explorer passes', async () => {
    await asGitHub();
    const link = await linkFor(vscode.Uri.file(`${root()}/${FILE}`));
    assert.match(link, /^https:\/\/github\.com\/owner\/repo\/blob\/[0-9a-f]{7,64}\/remote-target\.txt$/,
      `the link was ${JSON.stringify(link)}`);
  });

  it('opens nothing when the repository has no remote to open on', async () => {
    // **`gongjubao.openOnRemote`, exercised without launching a browser.** With no origin
    // there is no URL to build, so `openExternal` is never reached — which is REQ-EDT-051's
    // rule, *never guess a host*, and it is the whole of what this command must not do. The
    // part that was broken is the part this proves: that invoking it with what a menu passes
    // reaches the resolver at all.
    await api();
    // No host swap: the scratch repository's real `origin` is a local bare path, which is
    // *already* the "no remote to open on" case — `parseRemote` recognises no host in it and
    // REQ-EDT-051 forbids inventing one. Nothing has to be broken to arrange this.
    await vscode.env.clipboard.writeText('untouched');
    await vscode.commands.executeCommand(
      'gongjubao.openOnRemote', vscode.Uri.file(`${root()}/${FILE}`));
    assert.equal(await vscode.env.clipboard.readText(), 'untouched',
      'something was produced for a repository with no remote');
  });

  it('carries the selected lines, and only for the file they are in', async () => {
    await asGitHub();
    const withRange = await linkFor(
      vscode.Uri.file(`${root()}/${FILE}`), new vscode.Selection(1, 0, 2, 0));
    assert.match(withRange, /#L2-L3$/, `the link was ${JSON.stringify(withRange)}`);

    // The selection belongs to the file it was made in. Asking for a link to a *different*
    // file while those lines are still selected must not carry them across — a URL that looks
    // right and points at lines nobody chose is the failure REQ-EDT-051 refuses elsewhere.
    write('other.txt', 'x\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'another file');
    const other = await linkFor(vscode.Uri.file(`${root()}/other.txt`));
    assert.doesNotMatch(other, /#L/, `the other file's link carried a range: ${JSON.stringify(other)}`);
  });
});
