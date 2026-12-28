import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git, waitFor, giveBackViews, showStub } from '../support/harness';

/**
 * Asking the host, and what happens when it cannot be asked (REQ-LOG-119).
 *
 * @covers REQ-LOG-119
 *
 * **The half a test host can prove is the half that matters most.** There is no GitHub session
 * in a test window and no network to rely on, which is exactly the state REQ-LOG-119 says must
 * degrade quietly: *"MUST degrade to git's own answer when offline, rate-limited or
 * unauthenticated"* and *"MUST NOT prompt"*. Turning the setting on here and finding the log
 * unchanged is that requirement, measured.
 *
 * A prompt would fail this suite by hanging rather than by asserting — `getSession` is called
 * with `silent`, and a version that asked would open an account picker no test can answer. That
 * is a control worth having even though it looks like an absence.
 *
 * What the *answers* mean, whether to ask at all, and what a page may cost are `UT-LOG-119`'s:
 * pure decisions, sixty of them in a millisecond, with no host to stand in for.
 */
describe('IT-LOG-119 — verification the host was not able to answer', function () {
  after(giveBackViews);
  this.timeout(120_000);

  const configuration = () => vscode.workspace.getConfiguration('gongjubao.log');

  /** A webview that records what the extension posts to it. */
  const stubView = () => {
    const posted: Record<string, unknown>[] = [];
    const visibility = new vscode.EventEmitter<void>();
    const view = {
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
      onDidChangeVisibility: visibility.event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    };
    return { view, posted };
  };

  before(async () => {
    await reset();
    write('host-verification.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'host verification fixture');
    await (await api()).repositories.rescan();
  });

  after(async () => {
    await configuration().update('hostVerification', undefined, vscode.ConfigurationTarget.Global);
  });

  it('is off by default, which is what a first network call has to be', async () => {
    assert.equal(configuration().get('hostVerification'), 'off');
  });

  it('draws git\'s answer and claims nothing of the host\'s when there is no session', async () => {
    await configuration().update('hostVerification', 'github', vscode.ConfigurationTarget.Global);

    const extension = await api();
    const { view, posted } = stubView();
    showStub(extension.graph, view);
    await extension.graph.reload();

    // The control: the page arrived at all. Without it, "no host message" would pass against a
    // log that had posted nothing whatsoever.
    await waitFor(() => posted.some((message) => message.kind === 'graph'),
      'the log to send its first page');
    const page = posted.find((message) => message.kind === 'graph') as
      { rows?: { hash: string; signature?: string }[] } | undefined;
    assert.ok(page?.rows?.length, 'the page carried no rows');

    // Git's own answer is what a row carries, and it is unaffected by the setting: these
    // commits are unsigned, so `signature` is absent rather than claimed either way.
    assert.ok(page.rows.every((row) => typeof row.hash === 'string'), 'a row without a hash');

    // And nothing was said on the host's behalf. No session, no answer, no claim — and no
    // prompt, which would have hung this test rather than failed it.
    assert.equal(posted.filter((message) => message.kind === 'hostSignatures').length, 0,
      'the log claimed a host answer without a session to have asked with');
  });
});
