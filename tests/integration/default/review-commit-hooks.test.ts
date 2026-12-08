import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { closeSync, constants, openSync, writeSync } from 'node:fs';
import { mkdirSync } from 'node:fs';
import { chmodSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { api, reset, write, git, root, waitFor, quiesce } from '../support/harness';
import type { FromReviewPage, PlanView, ToReviewPage } from '../../../src/core/review/protocol';

/**
 * REQ-CMT-095: in review mode a commit whose repository has hooks that run before it first says so; Resume
 * runs them on the repository, the page shows each one's outcome, what they changed and the message they left; Continue
 * commits only after they passed, Cancel commits nothing; and each hook runs exactly once. The page's webview is played
 * by the test (the host is the real one); its buttons in the three themes are tier 3's (E2E-CMT-095).
 *
 * @covers REQ-CMT-095
 */
describe('IT-CMT-095 — a reviewed commit runs its hooks on Resume, then Continue or Cancel', function () {
  this.timeout(90_000);
  const setting = () => vscode.workspace.getConfiguration('gongjubao');
  const hooksDir = () => join(root(), '.git', 'hooks');
  const log = () => join(root(), '.git', 'hook-log');
  const ran = (): string[] => (existsSync(log()) ? readFileSync(log(), 'utf8').trim().split('\n').filter(Boolean) : []);
  const hook = (name: string, body: string) => {
    writeFileSync(join(hooksDir(), name), `#!/bin/sh\necho ${name} >> '${log()}'\n${body}\n`);
    chmodSync(join(hooksDir(), name), 0o755);
  };
  /**
   * This commit's wrappers' folder, read from the commit step the page shows (`-c core.hooksPath=<folder>`). Not a listing
   * of every `gongjubao-hooks-*` in the shared temporary folder before and after: another test run on the machine (the
   * landing gate runs several side by side) makes and removes its own there, and the listings differed (the gate of
   * 56f0ca3e, the `minimum` label). Checked to exist, so the "removed" assertion after it can fail.
   */
  const wrappersOf = (view: PlanView): string => {
    const folder = /core\.hooksPath=['"]?([^'"\s]+)/.exec(view.steps.flatMap((step) => step.words).join(' '))?.[1];
    if (!folder?.includes('gongjubao-hooks-')) assert.fail(`no wrappers' folder in the commit step: ${JSON.stringify(view.steps.map((step) => step.words))}`);
    assert.ok(existsSync(folder), `the wrappers' folder ${folder} is not there while the page is open`);
    return folder;
  };
  const installed = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'lib.sh', 'reference-transaction'];
  let restore = () => undefined as void;

  beforeEach(async () => reset());
  afterEach(async () => {
    restore();
    for (const name of installed) rmSync(join(hooksDir(), name), { recursive: true, force: true });
    try { git('config', '--remove-section', 'hook.configured'); } catch { /* not set */ }
    rmSync(log(), { force: true });
    rmSync(join(root(), 'by-hook.txt'), { force: true });
    await setting().update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
    await reset();
  });

  const head = () => git('rev-parse', 'HEAD').trim();

  /** The review page with its webview played by the test: what the host posted, and the page's messages. */
  function pages() {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.createWebviewPanel;
    const opened: { posted: ToReviewPage[]; html: () => string; send: (raw: FromReviewPage) => Promise<void>; alive: () => boolean }[] = [];
    window.createWebviewPanel = () => {
      let receive: (raw: unknown) => unknown = () => undefined;
      let closed: () => void = () => undefined;
      let alive = true;
      const posted: ToReviewPage[] = [];
      const webview = {
        html: '', cspSource: 'test', asWebviewUri: (uri: vscode.Uri) => uri,
        postMessage: async (sent: ToReviewPage) => { posted.push(sent); return true; },
        onDidReceiveMessage: (listener: (raw: unknown) => unknown) => { receive = listener; return { dispose: () => undefined }; },
      };
      const dispose = () => { if (alive) { alive = false; closed(); } };
      opened.push({ posted, html: () => webview.html, send: async (raw) => { await receive(raw); }, alive: () => alive });
      return { webview, onDidDispose: (listener: () => void) => { closed = listener; return { dispose: () => undefined }; }, dispose, reveal: () => undefined };
    };
    restore = () => { window.createWebviewPanel = saved; };
    const page = () => opened.at(-1) as (typeof opened)[number];
    const first = () => JSON.parse(/id="review-data">(.*?)<\/script>/s.exec(page().html())?.[1] ?? '{}').view as PlanView;
    const view = (): PlanView => {
      const latest = page().posted.filter((each) => each.kind === 'plan').at(-1);
      return latest && latest.kind === 'plan' ? latest.view : first();
    };
    const decide = (decision: 'continue' | 'cancel' | 'runHooks') =>
      page().send({ kind: 'decide', planId: first().planId, nonce: view().nonce, decision });
    return { opened, page, view, decide };
  }

  /** Stage a change and write the message, then start Commit (it waits on the page). */
  const commitWith = async (text: string): Promise<{ done: Thenable<unknown> }> => {
    write('hooked.txt', `edited ${Date.now()}\n`);
    git('add', 'hooked.txt');
    const extension = await api();
    await extension.repositories.rescan();
    await quiesce(extension.repositories);
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'the commit message editor did not open');
    await editor.edit((builder) => builder.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), text));
    await editor.document.save();
    await setting().update('reviewMode', 'some', vscode.ConfigurationTarget.Global);
    // Wrapped: an async function returning the command's promise would wait for it, and it waits on the page.
    return { done: vscode.commands.executeCommand('gongjubao.commit') };
  };

  it('passing hooks: says they will run, runs each once on Resume, shows what they did, and Continue commits', async () => {
    // (b) husky: each hook finds its helper beside itself, from `$0`.
    writeFileSync(join(hooksDir(), 'lib.sh'), `echo "lib for $(basename "$0")" >> '${log()}'\n`);
    hook('pre-commit', '. "$(dirname "$0")/lib.sh"\necho generated > by-hook.txt\necho "pre-commit says hello"');
    // (a) `--no-verify` would still run this one: the line would be in the message twice.
    hook('prepare-commit-msg', 'echo "Appended-By: hook" >> "$1"');
    hook('commit-msg', 'grep -q "^Appended-By: hook$" "$1"');
    hook('post-commit', '. "$(dirname "$0")/lib.sh"');
    const before = head();
    const on = pages();
    const committing = await commitWith('hooked subject\n\nbody\n');
    await waitFor(async () => on.opened.length === 1 && on.page().html() !== '', 'the review page');
    const folder = wrappersOf(on.view());
    const pending = on.view().gate;
    assert.ok(pending, 'the page has the hooks step');
    assert.equal(pending.state, 'pending');
    assert.deepEqual(pending.names, ['pre-commit', 'prepare-commit-msg', 'commit-msg']);
    assert.deepEqual(ran(), [], 'no hook ran before Resume');

    // Continue before Resume does nothing.
    await on.decide('continue');
    assert.equal(head(), before);
    assert.deepEqual(ran(), []);

    await on.decide('runHooks');
    const passed = on.view().gate;
    assert.equal(passed?.state, 'passed', JSON.stringify(passed));
    assert.deepEqual(passed.hooks.map((each) => each.state), ['done', 'done', 'done']);
    assert.match(passed.hooks[0]?.output ?? '', /pre-commit says hello/);
    assert.equal(head(), before, 'Resume made no commit');
    assert.deepEqual(ran(), ['pre-commit', 'lib for pre-commit', 'prepare-commit-msg', 'commit-msg']);
    // (d) what the hooks changed, by the fingerprint taken again.
    assert.ok(passed.changed.some((each) => each.includes('by-hook.txt')), JSON.stringify(passed.changed));
    assert.match(passed.message ?? '', /^hooked subject\n\nbody\n+Appended-By: hook\n$/);

    await on.decide('continue');
    await committing.done;
    assert.notEqual(head(), before, 'Continue committed');
    const body = git('log', '-1', '--format=%B');
    assert.equal(body.split('\n').filter((line) => line === 'Appended-By: hook').length, 1, body);
    assert.equal(git('log', '-1', '--format=%s').trim(), 'hooked subject');
    // Each hook once; post-commit through the wrapper, still finding lib.sh beside itself.
    assert.deepEqual(ran(), ['pre-commit', 'lib for pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit', 'lib for post-commit']);
    // (c) the wrappers' folder is gone.
    assert.equal(existsSync(folder), false, 'the wrappers\' folder is removed');
  });

  it('a failing hook: shows its output, the rest skipped, Continue stays off, Cancel commits nothing', async () => {
    hook('pre-commit', 'echo "lint failed: x.ts" >&2\nexit 1');
    hook('commit-msg', '');
    const before = head();
    const on = pages();
    const committing = await commitWith('refused subject\n');
    await waitFor(async () => on.opened.length === 1 && on.page().html() !== '', 'the review page');
    const folder = wrappersOf(on.view());
    assert.equal(on.view().gate?.state, 'pending');
    await on.decide('runHooks');
    const failed = on.view().gate;
    assert.equal(failed?.state, 'failed', JSON.stringify(failed));
    // All three events once one has a hook file (hooksfix): prepare-commit-msg's configured hooks run on Resume too.
    assert.deepEqual(failed.names, ['pre-commit', 'prepare-commit-msg', 'commit-msg']);
    assert.deepEqual(failed.hooks.map((each) => each.state), ['failed', 'skipped', 'skipped']);
    assert.match(failed.hooks[0]?.output ?? '', /lint failed: x\.ts/);
    assert.deepEqual(ran(), ['pre-commit'], 'commit-msg did not run');

    await on.decide('continue');
    assert.equal(head(), before, 'Continue is refused after a failed hook');
    assert.ok(on.page().alive(), 'the page stays open');
    await on.decide('cancel');
    await committing.done;
    assert.equal(head(), before, 'nothing committed');
    assert.equal(existsSync(folder), false, 'the wrappers\' folder is removed on a cancel');
  });

  it('a commit whose hook fails at the commit itself still removes the wrappers\' folder', async () => {
    // A post-commit cannot fail a commit; a pre-commit that passes on Resume then refuses: the index locked by the test
    // makes the commit itself fail after the hooks passed.
    hook('pre-commit', '');
    const before = head();
    const on = pages();
    const committing = await commitWith('locked subject\n');
    await waitFor(async () => on.opened.length === 1 && on.page().html() !== '', 'the review page');
    const folder = wrappersOf(on.view());
    await on.decide('runHooks');
    assert.equal(on.view().gate?.state, 'passed');
    writeFileSync(join(root(), '.git', 'index.lock'), '');
    const window = vscode.window as unknown as Record<string, unknown>;
    const savedError = window.showErrorMessage;
    window.showErrorMessage = async () => undefined;
    try {
      await on.decide('continue');
      await committing.done;
    } finally {
      window.showErrorMessage = savedError;
      rmSync(join(root(), '.git', 'index.lock'), { force: true });
    }
    assert.equal(head(), before, 'the commit failed');
    assert.equal(existsSync(folder), false, 'the wrappers\' folder is removed after a failed commit');
  });

  it('commits only the message the page showed: a message file changed after Resume is shown again first', async () => {
    hook('commit-msg', 'echo "Checked-By: hook" >> "$1"');
    const before = head();
    const on = pages();
    const committing = await commitWith('shown subject\n');
    await waitFor(async () => on.opened.length === 1 && on.page().html() !== '', 'the review page');
    await on.decide('runHooks');
    assert.equal(on.view().gate?.message, 'shown subject\nChecked-By: hook\n');
    // Something else writes git's message file after the page showed it.
    writeFileSync(join(root(), '.git', 'COMMIT_EDITMSG'), 'swapped subject\n');
    await on.decide('continue');
    assert.equal(head(), before, 'Continue committed a message the page never showed');
    assert.ok(on.page().alive(), 'the page stays open');
    assert.equal(on.view().gate?.message, 'swapped subject\n', 'the page shows the message Continue would commit');
    assert.equal(on.view().notes.length, 1, JSON.stringify(on.view().notes));
    await on.decide('continue');
    await committing.done;
    assert.equal(git('log', '-1', '--format=%B').trim(), 'swapped subject', 'the second Continue commits what is now shown');
  });

  it('runs the hooks once when Resume arrives twice before they start', async () => {
    hook('pre-commit', '');
    hook('commit-msg', '');
    const on = pages();
    const committing = await commitWith('twice subject\n');
    await waitFor(async () => on.opened.length === 1 && on.page().html() !== '', 'the review page');
    // Both reach the host before either has read the repository (the first awaits its fingerprint).
    await Promise.all([on.decide('runHooks'), on.decide('runHooks')]);
    assert.equal(on.view().gate?.state, 'passed');
    assert.deepEqual(ran(), ['pre-commit', 'commit-msg'], 'each hook ran once');
    await on.decide('cancel');
    await committing.done;
  });

  it('refuses Cancel while the hooks run, and takes it once they ended', async () => {
    // The hook blocks on a FIFO until the test writes to it: no timing involved.
    const fifo = join(root(), '.git', 'hook-gate');
    execFileSync('mkfifo', [fifo]);
    // The test holds the FIFO open read-write from the start, so the hook's open never waits and its `read` waits
    // only for the line the test writes; nothing written before the hook reads is lost.
    const writer = openSync(fifo, constants.O_RDWR | constants.O_NONBLOCK);
    let released = false;
    const release = () => { if (!released) { released = true; writeSync(writer, 'go\n'); } };
    let resumed: Promise<void> | undefined;
    try {
      hook('pre-commit', `read line < '${fifo}'`);
      const before = head();
      const on = pages();
      const committing = await commitWith('held subject\n');
      await waitFor(async () => on.opened.length === 1 && on.page().html() !== '', 'the review page');
      const folder = wrappersOf(on.view());
      resumed = on.decide('runHooks');
      await waitFor(async () => ran().includes('pre-commit'), 'the hook to start');
      await on.decide('cancel');
      assert.ok(on.page().alive(), 'Cancel closed the page while the hook ran');
      assert.equal(on.view().gate?.state, 'running');
      release();
      await resumed;
      assert.equal(on.view().gate?.state, 'passed');
      await on.decide('cancel');
      await committing.done;
      assert.equal(head(), before);
      assert.equal(existsSync(folder), false, 'the wrappers\' folder is removed');
    } finally {
      // The hook reads its line before the writer goes, whatever failed above.
      release();
      await resumed?.catch(() => undefined);
      closeSync(writer);
      rmSync(fifo, { force: true });
    }
  });

  it('runs a configured hook of an event without a hook file on Resume, not again at the commit', async () => {
    hook('pre-commit', '');
    git('config', 'hook.configured.event', 'prepare-commit-msg');
    git('config', 'hook.configured.command', `echo configured >> '${log()}'`);
    const on = pages();
    const committing = await commitWith('configured subject\n');
    await waitFor(async () => on.opened.length === 1 && on.page().html() !== '', 'the review page');
    await on.decide('runHooks');
    assert.equal(on.view().gate?.state, 'passed', JSON.stringify(on.view().gate));
    // git appends the event's arguments to a configured command: the first word is the hook.
    const words = () => ran().map((line) => line.split(' ')[0]);
    assert.deepEqual(words(), ['pre-commit', 'configured'], 'Resume ran the configured hook');
    await on.decide('continue');
    await committing.done;
    assert.equal(git('log', '-1', '--format=%s').trim(), 'configured subject');
    assert.deepEqual(words(), ['pre-commit', 'configured'], 'the configured hook ran again at the commit');
  });

  it('a git run inside a post-commit hook does not see the commit\'s overrides', async () => {
    hook('pre-commit', '');
    hook('post-commit', `echo "hooksPath=$(git config --get core.hooksPath)" >> '${log()}'\necho "hooks=$(git rev-parse --git-path hooks)" >> '${log()}'`);
    const on = pages();
    const committing = await commitWith('nested subject\n');
    await waitFor(async () => on.opened.length === 1 && on.page().html() !== '', 'the review page');
    await on.decide('runHooks');
    await on.decide('continue');
    await committing.done;
    assert.equal(git('log', '-1', '--format=%s').trim(), 'nested subject');
    assert.deepEqual(ran(), ['pre-commit', 'post-commit', 'hooksPath=', 'hooks=.git/hooks'], 'the post-commit hook\'s git saw the wrappers\' folder');
  });

  it('a folder named like a hook gets no wrapper, and the commit runs', async () => {
    hook('pre-commit', '');
    // A folder git does not run: wrapped, the commit's reference-transaction would fail it.
    mkdirSync(join(hooksDir(), 'reference-transaction'));
    const on = pages();
    const committing = await commitWith('folder subject\n');
    await waitFor(async () => on.opened.length === 1 && on.page().html() !== '', 'the review page');
    await on.decide('runHooks');
    await on.decide('continue');
    await committing.done;
    assert.equal(git('log', '-1', '--format=%s').trim(), 'folder subject', 'the commit failed');
  });

  it('a Resume that throws shows the hooks failed, and Cancel still answers', async () => {
    hook('pre-commit', '');
    const before = head();
    const on = pages();
    const committing = await commitWith('unwritable subject\n');
    await waitFor(async () => on.opened.length === 1 && on.page().html() !== '', 'the review page');
    const folder = wrappersOf(on.view());
    // git's message file made a folder once the page is up: Resume's write of the message throws (EISDIR).
    const messageFile = join(root(), '.git', 'COMMIT_EDITMSG');
    rmSync(messageFile, { force: true });
    mkdirSync(messageFile);
    try {
      await on.decide('runHooks');
      const failed = on.view().gate;
      assert.equal(failed?.state, 'failed', JSON.stringify(failed));
      assert.match(failed.hooks[0]?.output ?? '', /EISDIR/);
      assert.deepEqual(failed.hooks.map((each) => each.state), ['failed', 'skipped', 'skipped']);
      assert.deepEqual(ran(), [], 'a hook ran');
      await on.decide('cancel');
      await committing.done;
      assert.equal(head(), before);
      assert.equal(existsSync(folder), false, 'the wrappers\' folder is removed');
    } finally {
      rmSync(messageFile, { recursive: true, force: true });
    }
  });

  it('no hooks: the page has no hooks step and Continue commits as before (the control)', async () => {
    const before = head();
    const on = pages();
    const committing = await commitWith('plain subject\n');
    await waitFor(async () => on.opened.length === 1 && on.page().html() !== '', 'the review page');
    assert.equal(on.view().gate, null);
    await on.decide('continue');
    await committing.done;
    assert.notEqual(head(), before);
    assert.equal(git('log', '-1', '--format=%s').trim(), 'plain subject');
  });
});
