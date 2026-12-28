import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { parseCherry } from '../../../src/core/log/navigate';
import { api, git, reset, write, giveBackViews, showStub } from '../support/harness';

/**
 * "Not Cherry-Picked Commits" greys what the chosen source branch already has (REQ-LOG-040).
 *
 * @covers REQ-LOG-040
 *
 * Without the fix the source branch was a field declared `null` that nothing assigned, so the
 * highlighter could never grey anything. The source is now asked for when the highlighter is
 * turned on, and kept per repository.
 *
 * The oracle is `git cherry <source> main`'s already-there commits. The control is the same
 * highlighter with the source pick cancelled: nothing greyed.
 */
describe('IT-LOG-040 — Not Cherry-Picked Commits greys what the chosen branch already has', function () {
  after(giveBackViews);
  this.timeout(120_000);

  /** A webview that records what the extension posts to it. */
  const stubView = () => {
    const posted: Record<string, unknown>[] = [];
    return {
      posted,
      view: {
        visible: true,
        webview: {
          options: {},
          html: '',
          cspSource: 'self',
          asWebviewUri: (uri: vscode.Uri) => uri,
          onDidReceiveMessage: () => ({ dispose: () => undefined }),
          postMessage: (message: Record<string, unknown>) => {
            posted.push(message);
            return Promise.resolve(true);
          },
        },
        onDidChangeVisibility: new vscode.EventEmitter<void>().event,
        onDidDispose: new vscode.EventEmitter<void>().event,
        show: () => undefined,
      },
    };
  };

  /** Toggle the highlighters to `ids`, answering the source pick with `source` (undefined: cancel). */
  async function highlight(ids: readonly string[], source?: string): Promise<string[]> {
    const original = vscode.window.showQuickPick;
    const offered: string[] = [];
    let call = 0;
    (vscode.window as { showQuickPick: unknown }).showQuickPick = async (items: readonly { id?: string; label: string }[]) => {
      call++;
      if (call === 1) return items.filter((item) => item.id !== undefined && ids.includes(item.id));
      offered.push(...items.map((item) => item.label));
      return items.find((item) => item.label === source);
    };
    try {
      await vscode.commands.executeCommand('gongjubao.toggleHighlighter');
    } finally {
      (vscode.window as { showQuickPick: unknown }).showQuickPick = original;
    }
    return offered;
  }

  /** The greyed rows of the last first page posted. */
  const greyed = (posted: Record<string, unknown>[]): string[] => {
    const rows = (posted.filter((message) => message.kind === 'graph').at(-1)?.rows ?? []) as { hash: string; highlights: string[] }[];
    return rows.filter((row) => row.highlights.includes('notCherryPicked')).map((row) => row.hash);
  };

  before(async () => {
    await reset();
    // `picked.txt` reaches `source` by cherry-pick; `kept.txt` does not.
    const base = git('rev-parse', 'HEAD').trim();
    for (const name of ['picked', 'kept']) {
      write(`${name}.txt`, `${name}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `cherry ${name}`);
    }
    git('branch', 'source', base);
    git('checkout', '-q', 'source');
    // A commit of its own first: picked onto the same parent in the same second, the pick
    // would be the very same commit object, and `source` would contain it rather than a copy.
    write('source.txt', 'source\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'cherry source only');
    git('cherry-pick', '--no-gpg-sign', 'main~1');
    git('checkout', '-q', 'main');
    await (await api()).repositories.rescan();
  });

  after(async () => {
    await highlight([]);
    git('branch', '-D', 'source');
    await reset();
  });

  it('greys nothing with no source chosen, then exactly what git cherry says is already there', async () => {
    const extension = await api();
    const stub = stubView();
    showStub(extension.graph, stub.view);

    const offered = await highlight(['notCherryPicked'], undefined);
    assert.ok(offered.includes('source') && !offered.includes('main'), `offered ${offered.join(', ')}: the other branches, not the current one`);
    assert.deepEqual(greyed(stub.posted), [], 'the control: no source chosen, yet rows were greyed');

    // Off and on again is how the source is chosen or changed.
    await highlight([]);
    await highlight(['notCherryPicked'], 'source');
    const expected = parseCherry(git('cherry', 'source', 'main')).alreadyThere;
    assert.equal(expected.length, 1, `git cherry should find the one picked commit: ${expected.join(', ')}`);
    assert.deepEqual(greyed(stub.posted), expected);

    // Another highlighter toggled beside it does not ask again.
    assert.deepEqual(await highlight(['notCherryPicked', 'mergeCommits']), [], 'the source was asked for again');
    assert.deepEqual(greyed(stub.posted), expected, 'the stored source was not used');
  });
});
