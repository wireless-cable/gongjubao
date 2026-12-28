import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { signatureBadge } from '../../../src/core/log/details';
import { api, git, reset, signedCommits, giveBackViews, showStub } from '../support/harness';

/**
 * The Log's rows learn their signature after they are drawn (REQ-LOG-115).
 *
 * @covers REQ-LOG-115
 *
 * **Found doing M2:** the rows posted to the webview never carried a signature,
 * so the lock beside the hash was never drawn. The page no longer asks `%G?` (M2: 1 247 ms for
 * 200 signed commits), so the webview names the rows on screen and the host answers them.
 *
 * The oracle is git itself: each answer equals `signatureBadge` of the commit's own `%G?`. The
 * control is the page: it carries no signature, so without the lookup there is no badge.
 */
describe('IT-LOG-115 — the Log answers the signatures of the rows on screen', function () {
  after(giveBackViews);
  this.timeout(180_000);

  let unsign = () => undefined as void;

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

  before(async () => {
    await reset();
    unsign = signedCommits(60);
    await (await api()).repositories.rescan();
  });

  after(async () => {
    unsign();
    await reset();
  });

  it('posts git\'s own answer for the rows asked about, once, and nothing on the page itself', async () => {
    const extension = await api();
    const stub = stubView();
    showStub(extension.graph, stub.view);
    await extension.graph.reload();

    const rows = stub.posted.filter((message) => message.kind === 'graph')
      .flatMap((message) => message.rows as { hash: string; signature?: unknown }[]);
    assert.ok(rows.length > 60, `the page holds ${rows.length} rows, not the 60 signed and the seed`);
    // The control: the page carries no signature, so a badge can only come from the lookup.
    assert.ok(rows.every((row) => row.signature === undefined), 'the page carried signatures itself');

    // A screen's worth: the 50 newest (signed) and the oldest (the unsigned seed), plus one
    // that is not a hash and one that is not in this Log, which must be dropped.
    const asked = [...rows.slice(0, 50), rows.at(-1)!].map((row) => row.hash);
    const lookups: string[][] = [];
    const watching = extension.repositories.git.observe((record) => {
      if (record.args.includes('--no-walk=unsorted') && record.args.some((arg) => arg.includes('%G?'))) {
        lookups.push([...record.args]);
      }
    });
    try {
      await extension.graph.lookUpSignatures([...asked, 'HEAD@{1}', 'f'.repeat(40)]);
    } finally {
      watching.dispose();
    }

    assert.equal(lookups.length, 1, `${lookups.length} git processes for one screen`);
    assert.ok(!lookups[0]!.includes('HEAD@{1}') && !lookups[0]!.includes('f'.repeat(40)),
      `the lookup passed on what it should have dropped: ${lookups[0]!.join(' ')}`);
    const answered = new Map(stub.posted.filter((message) => message.kind === 'signatures')
      .flatMap((message) => message.entries as [string, string | null][]));
    for (const hash of asked) {
      const expected = signatureBadge(git('log', '-1', '--format=%G?', hash).trim());
      assert.equal(answered.get(hash), expected, `${hash.slice(0, 7)}: posted ${answered.get(hash)}, git says ${expected}`);
    }
    assert.equal(answered.get(asked[0]!), 'signed', 'the newest commit is not signed, so the oracle proved nothing');
    assert.equal(answered.get(asked.at(-1)!), null, 'the unsigned seed was given a badge');

    // Asked again: answered from what is known, without another verifier run.
    const again: string[][] = [];
    const second = extension.repositories.git.observe((record) => {
      if (record.args.includes('--no-walk=unsorted')) again.push([...record.args]);
    });
    try {
      await extension.graph.lookUpSignatures(asked.slice(0, 5));
    } finally {
      second.dispose();
    }
    assert.equal(again.length, 0, 'the same rows were verified twice in one drawing');
  });
});
