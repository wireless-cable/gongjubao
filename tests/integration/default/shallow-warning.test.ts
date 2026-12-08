import * as assert from 'node:assert/strict';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, git, root, waitFor } from '../support/harness';

/**
 * IT-GIT-005 — a shallow clone warns on the Log and while blame is shown.
 *
 * @covers REQ-GIT-005
 *
 * The warning existed as text and went only to the output channel, once, at activation.
 * The repository is made shallow the way `git clone --depth` leaves it, a commit
 * named in `.git/shallow`, and made whole again after, so the control is the same
 * repository without the file.
 */
describe('IT-GIT-005 — a shallow clone warns on the Log and while blame is shown', function () {
  this.timeout(30_000);
  const shallowFile = () => join(root(), '.git', 'shallow');

  async function shallow(on: boolean): Promise<void> {
    if (on) writeFileSync(shallowFile(), `${git('rev-parse', 'HEAD').trim()}\n`);
    else rmSync(shallowFile(), { force: true });
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all[0]?.state.shallow === on, `the repository to read as ${on ? '' : 'not '}shallow`);
  }

  beforeEach(async () => reset());
  afterEach(async () => {
    await shallow(false);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('says so in the Log\'s header, and stops saying it when the history is whole', async () => {
    const { graph } = await api();
    await vscode.commands.executeCommand('gongjubao.graph.focus');
    await shallow(false);
    await waitFor(() => graph.notice === undefined, 'no notice on a full clone (control)');
    await shallow(true);
    await waitFor(() => /Shallow clone/.test(graph.notice ?? ''), 'the shallow notice');
    await shallow(false);
    await waitFor(() => graph.notice === undefined, 'the notice to go');
  });

  it('shows the warning while a file is annotated, and only then', async () => {
    const { blame } = await api();
    await shallow(true);
    const file = git('ls-files').split('\n').filter(Boolean)[0] as string;
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(join(root(), file)));
    assert.equal(blame.shallowWarningShown, false, 'not before annotating');
    await vscode.commands.executeCommand('gongjubao.annotate');
    await waitFor(() => blame.isAnnotated(editor.document.uri), 'the annotations');
    await waitFor(() => blame.shallowWarningShown, 'the shallow warning');
    await vscode.commands.executeCommand('gongjubao.annotate');
    await waitFor(() => !blame.isAnnotated(editor.document.uri), 'the annotations to clear');
    assert.equal(blame.shallowWarningShown, false, 'gone with the annotations');
  });

  it('Unshallow Repository fetches the missing history, and says so when nothing is shallow', async () => {
    // REQ-GIT-005's action. The control first: with no shallow repository it says so and
    // leaves git alone.
    const window = vscode.window as unknown as Record<string, unknown>;
    const info = window.showInformationMessage;
    const said: string[] = [];
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await shallow(false);
      await vscode.commands.executeCommand('gongjubao.unshallowRepository');
      assert.deepEqual(said, ['No shallow repository is open.']);

      // Made shallow by hand at HEAD, whose history the fixture's origin holds in full.
      await shallow(true);
      assert.equal(git('rev-parse', '--is-shallow-repository').trim(), 'true');
      // REQ-GIT-070's confirmation comes first; answered here.
      const warn = window.showWarningMessage;
      window.showWarningMessage = async (_text: string, ...rest: unknown[]) => rest.find((item) => item === 'Unshallow');
      try {
        await vscode.commands.executeCommand('gongjubao.unshallowRepository');
      } finally {
        window.showWarningMessage = warn;
      }
      assert.equal(git('rev-parse', '--is-shallow-repository').trim(), 'false');
      const { repositories } = await api();
      await waitFor(() => repositories.all[0]?.state.shallow === false, 'the repository to read as whole');
    } finally {
      window.showInformationMessage = info;
    }
  });
});

/**
 * IT-GIT-070 — Unshallow in the repository context menu.
 *
 * @covers REQ-GIT-070
 *
 * Made shallow as IT-GIT-005 does, at HEAD, with the fixture's origin holding the history. The
 * menu itself is VS Code's: what the extension owns is the row's context value and the manifest's
 * `when`, both asserted, and the command run with the row as its argument, as the menu runs it.
 */
describe('IT-GIT-070 — Unshallow in the repository context menu', function () {
  this.timeout(60_000);
  const shallowFile = () => join(root(), '.git', 'shallow');
  async function shallow(on: boolean): Promise<void> {
    if (on) writeFileSync(shallowFile(), `${git('rev-parse', 'HEAD').trim()}\n`);
    else rmSync(shallowFile(), { force: true });
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all[0]?.state.shallow === on, `the repository to read as ${on ? '' : 'not '}shallow`);
  }
  /** Run the row's Unshallow with the confirmation answered `answer`; the questions asked. */
  async function fromRow(answer: string | undefined): Promise<string[]> {
    const { repositories } = await api();
    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    const asked: string[] = [];
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => { asked.push(text); return rest.find((item) => item === answer); };
    try {
      await vscode.commands.executeCommand('gongjubao.unshallowRepository', repositories.all[0]);
    } finally {
      window.showWarningMessage = warn;
    }
    return asked;
  }
  beforeEach(async () => reset());
  afterEach(async () => shallow(false));

  it('asks which repository when the row is not a shallow one, instead of taking the first', async () => {
    // A stale row (a repository that is no longer shallow, or no
    // longer open) must not become shallow[0] without a word. The one shallow repository is offered instead.
    await shallow(true);
    const window = vscode.window as unknown as Record<string, unknown>;
    const [pick, warn] = [window.showQuickPick, window.showWarningMessage];
    const offered: unknown[] = [];
    const asked: string[] = [];
    window.showQuickPick = async (items: unknown) => { offered.push(await items); return undefined; };
    window.showWarningMessage = async (text: string) => { asked.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.unshallowRepository', { root: `${root()}-not-open` });
    } finally {
      window.showQuickPick = pick;
      window.showWarningMessage = warn;
    }
    console.log(`IT-GIT-070 c9: ${JSON.stringify({ offered, asked })}`);
    assert.deepEqual(offered, [[root()]], `the shallow repositories were not offered: ${JSON.stringify({ offered, asked })}`);
    assert.deepEqual(asked, [], 'it went on to confirm a repository nobody picked');
  });

  it('marks a shallow repository\'s row for the menu entry, and only a shallow one', async () => {
    const { repositories } = await api();
    const repositoriesView = (await api()).repositoriesView as unknown as { getTreeItem(repository: unknown): vscode.TreeItem };
    const manifest = vscode.extensions.all.find((each) => each.packageJSON?.name === 'gongjubao')?.packageJSON;
    const entry = (manifest?.contributes?.menus?.['view/item/context'] ?? [])
      .find((each: { command?: string }) => each.command === 'gongjubao.unshallowRepository');
    assert.equal(entry?.when, 'view == gongjubao.repositories && viewItem =~ /:shallow$/');
    await shallow(false);
    assert.doesNotMatch(String(repositoriesView.getTreeItem(repositories.all[0]!).contextValue), /:shallow$/, 'a full clone: no entry (the control)');
    await shallow(true);
    assert.match(String(repositoriesView.getTreeItem(repositories.all[0]!).contextValue), /:shallow$/);
  });

  it('asks first, saying the download can be large, and leaves everything as it was when declined', async () => {
    await shallow(true);
    const refs = git('for-each-ref');
    const asked = await fromRow(undefined);
    assert.match(asked.join('\n'), /whole history, which can be large/, JSON.stringify(asked));
    assert.equal(git('rev-parse', '--is-shallow-repository').trim(), 'true', 'still shallow');
    assert.equal(git('for-each-ref'), refs, 'no ref changed');
  });

  it('unshallows the clicked repository, with no question which, and leaves its full history', async () => {
    // Three commits on a branch the origin holds too, so there is history to bring back.
    const start = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    git('checkout', '-q', '-B', 'unshallow-fixture');
    for (const n of [1, 2, 3]) git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', `deep ${n}`);
    git('push', '-q', 'origin', 'unshallow-fixture');
    try {
      await unshallowFromRow();
    } finally {
      git('checkout', '-q', start);
      git('branch', '-D', 'unshallow-fixture');
      git('push', '-q', 'origin', '--delete', 'unshallow-fixture');
    }
  });

  async function unshallowFromRow(): Promise<void> {
    const full = git('rev-list', '--count', 'HEAD').trim();
    assert.ok(Number(full) > 1, `history to bring back (${full})`);
    await shallow(true);
    assert.equal(git('rev-list', '--count', 'HEAD').trim(), '1', 'the control: shallow, one commit visible');
    const asked = await fromRow('Unshallow');
    assert.equal(asked.length, 1, `one question, the confirmation: ${JSON.stringify(asked)}`);
    assert.equal(git('rev-parse', '--is-shallow-repository').trim(), 'false');
    assert.equal(git('rev-list', '--count', 'HEAD').trim(), full, 'the full history');
  }
});

