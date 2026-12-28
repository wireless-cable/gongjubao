import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, waitFor, giveBackViews, showStub } from '../support/harness';
import { ISSUE_TIME_LIMIT_MS } from '../../../src/log/issue-match';

/**
 * IT-LOG-052 — a commit message's hashes and issue ids are links, and a hash is followed.
 *
 * @covers REQ-LOG-052
 *
 * The links were computed and posted with the details and never drawn; the page draws
 * them now and sends `goToRevision` for a hash, which this test sends in its place.
 */
describe('IT-LOG-052 — a hash in a commit message goes to that commit', function () {
  after(giveBackViews);
  this.timeout(60_000);
  type Posted = Record<string, unknown> & { kind: string };
  const config = () => vscode.workspace.getConfiguration('gongjubao.log');

  beforeEach(async () => reset());
  afterEach(async () => {
    await config().update('issuePattern', undefined, vscode.ConfigurationTarget.Global);
    await config().update('issueUrl', undefined, vscode.ConfigurationTarget.Global);
    await reset();
  });

  it('links the hash and the issue, selects the commit a hash names, and refuses anything else', async () => {
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'the commit being referred to');
    const target = git('rev-parse', 'HEAD').trim();
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', `follows up ${target.slice(0, 10)}, fixes ABC-42`);
    const referring = git('rev-parse', 'HEAD').trim();
    await config().update('issuePattern', 'ABC-(\\d+)', vscode.ConfigurationTarget.Global);
    await config().update('issueUrl', 'https://issues.example/ABC-{id}', vscode.ConfigurationTarget.Global);

    const extension = await api();
    const posted: Posted[] = [];
    showStub(extension.graph, {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self', asWebviewUri: (uri: unknown) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: Posted) => { posted.push(message); return Promise.resolve(true); },
      },
      onDidChangeVisibility: () => ({ dispose: () => undefined }),
      onDidDispose: () => ({ dispose: () => undefined }),
      show: () => undefined,
    });
    await extension.graph.receive({ kind: 'ready' });
    await waitFor(() => posted.some((message) => message.kind === 'graph'), 'the rows');

    await extension.graph.receive({ kind: 'requestDetails', hashes: [referring] });
    await waitFor(() => posted.some((message) => message.kind === 'details' && message.details !== null), 'the details');
    const details = (posted.filter((message) => message.kind === 'details').at(-1) as unknown as {
      details: { links: { kind: string; target: string }[] };
    }).details;
    assert.deepEqual(details.links.map((link) => [link.kind, link.target]).sort(), [
      ['commit', target.slice(0, 10)],
      ['issue', 'https://issues.example/ABC-42'],
    ]);

    await extension.graph.receive({ kind: 'goToRevision', revision: target.slice(0, 10) });
    await waitFor(() => posted.some((message) => message.kind === 'selection' && message.hash === target), 'the linked commit to be selected');

    const before = posted.length;
    await extension.graph.receive({ kind: 'goToRevision', revision: 'main^{/the commit}' });
    assert.equal(posted.slice(before).filter((message) => message.kind === 'selection').length, 0,
      'a revision expression is not followed');
  });

  it('stops a catastrophic issue pattern at the time limit on the host: no issue links, one warning (webfollow)', async () => {
    const subject = `${'x'.repeat(30)}!`;
    git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', subject);
    const slow = git('rev-parse', 'HEAD').trim();
    // The control, in this host: the plain path on fewer characters already runs past the limit.
    const plainStarted = performance.now();
    [...`${'x'.repeat(25)}!`.matchAll(/(x+)+$/g)];
    assert.ok(performance.now() - plainStarted > ISSUE_TIME_LIMIT_MS, 'the control: plain matching exceeds the limit');
    await config().update('issuePattern', '(x+)+$', vscode.ConfigurationTarget.Global);
    await config().update('issueUrl', 'https://issues.example/{id}', vscode.ConfigurationTarget.Global);

    const extension = await api();
    const manager = extension.repositories as unknown as { warn: (text: string) => void };
    const warn = manager.warn;
    const warned: string[] = [];
    manager.warn = (text: string) => { warned.push(text); warn.call(manager, text); };
    const posted: Posted[] = [];
    try {
      showStub(extension.graph, {
        visible: true,
        webview: {
          options: {}, html: '', cspSource: 'self', asWebviewUri: (uri: unknown) => uri,
          onDidReceiveMessage: () => ({ dispose: () => undefined }),
          postMessage: (message: Posted) => { posted.push(message); return Promise.resolve(true); },
        },
        onDidChangeVisibility: () => ({ dispose: () => undefined }),
        onDidDispose: () => ({ dispose: () => undefined }),
        show: () => undefined,
      });
      await extension.graph.receive({ kind: 'ready' });
      await waitFor(() => posted.some((message) => message.kind === 'graph'), 'the rows');
      for (let round = 0; round < 2; round++) {
        const started = performance.now();
        await extension.graph.receive({ kind: 'requestDetails', hashes: [slow] });
        await waitFor(() => posted.some((message) => message.kind === 'details' && (message.details as { hash?: string } | null)?.hash === slow), 'the details');
        // Unbounded, thirty characters backtrack for minutes; the limit plus the details' git reads.
        assert.ok(performance.now() - started < ISSUE_TIME_LIMIT_MS + 2_000, `details took ${performance.now() - started} ms`);
        const details = (posted.filter((message) => message.kind === 'details').at(-1) as unknown as { details: { links: { kind: string }[] } }).details;
        assert.deepEqual(details.links.filter((link) => link.kind === 'issue'), [], 'no issue links from a stopped pattern');
        posted.length = 0;
      }
    } finally {
      manager.warn = warn;
    }
    assert.equal(warned.filter((text) => text.includes('log.issuePattern')).length, 1, `one warning for the pattern: ${JSON.stringify(warned)}`);
  });
});
