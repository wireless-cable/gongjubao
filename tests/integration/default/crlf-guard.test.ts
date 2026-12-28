import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, waitFor, git, root, subcommandOf, cancellingPages, hideChanges } from '../support/harness';
import { ticketFor, type Plan, type PlanStep } from '../../../src/core/review/plan';

/**
 * IT-CMT-054 — the CRLF warning does what its buttons say.
 *
 * @covers REQ-CMT-054
 *
 * Found while documenting, confirmed by reading: the guard listed its choices as
 * `[Fix and Commit, Commit As Is, Cancel]`, and the adapter hides `choices[0]` because the
 * modal draws its own Cancel. So "Fix and Commit" was never offered, and the button that
 * said **Cancel committed**. Every outcome here is read from git, not from the extension.
 */
describe('IT-CMT-054 — the CRLF warning does what its buttons say', function () {
  this.timeout(30_000);

  const window = vscode.window as { showWarningMessage: typeof vscode.window.showWarningMessage };
  const original = window.showWarningMessage;
  let offered: string[] = [];

  /** Stage a file whose index blob has CRLF while the repository asks for LF. */
  async function stageCrlf(answer: string | undefined, staged = 'one\r\ntwo\r\n'): Promise<string> {
    git('config', 'core.autocrlf', 'false');
    write('crlf.txt', staged);
    git('add', '--', 'crlf.txt');
    git('config', 'core.autocrlf', 'input');
    // An unstaged edit on top, which Fix and Commit must not stage.
    write('crlf.txt', 'one\r\ntwo\r\nthree, not staged\r\n');

    offered = [];
    (window as { showWarningMessage: unknown }).showWarningMessage = async (text: string, ...rest: unknown[]) => {
      const items = rest.filter((item): item is string => typeof item === 'string');
      if (!/CRLF/.test(text)) return undefined;
      offered = items;
      return answer;
    };

    const { repositories } = await api();
    await repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'crlf commit'));
    return git('rev-parse', 'HEAD').trim();
  }

  beforeEach(async () => {
    await reset();
    await hideChanges();
  });
  afterEach(() => {
    window.showWarningMessage = original;
    try {
      git('config', '--unset', 'core.autocrlf');
    } catch {
      // Already unset: git exits 5, which is the state wanted.
    }
  });

  it('offers Fix and Commit and Commit As Is, and no second Cancel', async () => {
    await stageCrlf(undefined);
    await vscode.commands.executeCommand('gongjubao.commit');
    assert.deepEqual(offered, ['Fix and Commit', 'Commit As Is']);
  });

  it('commits nothing when the dialog is dismissed', async () => {
    const before = await stageCrlf(undefined);
    await vscode.commands.executeCommand('gongjubao.commit');
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'Cancel must not commit');
    assert.match(git('show', ':0:crlf.txt'), /\r\n/, 'the staged content is left as it was');
  });

  it('commits the CRLF content as it is on Commit As Is', async () => {
    const before = await stageCrlf('Commit As Is');
    await vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(() => git('rev-parse', 'HEAD').trim() !== before, 'the commit to land');
    assert.equal(git('cat-file', '-p', 'HEAD:crlf.txt'), 'one\r\ntwo\r\n');
  });

  it('commits LF on Fix and Commit, touching only the index', async () => {
    const before = await stageCrlf('Fix and Commit');
    await vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(() => git('rev-parse', 'HEAD').trim() !== before, 'the commit to land');
    assert.equal(git('cat-file', '-p', 'HEAD:crlf.txt'), 'one\ntwo\n', 'the committed blob is LF');
    assert.equal(readFileSync(join(root(), 'crlf.txt'), 'utf8'), 'one\r\ntwo\r\nthree, not staged\r\n',
      'the working tree is untouched');
    assert.doesNotMatch(git('cat-file', '-p', 'HEAD:crlf.txt'), /three/, 'the unstaged edit stays unstaged');
  });

  it('Fix and Commit, Cancel on the second file\'s review page: nothing committed, the first said as restaged, no error', async () => {
    git('config', 'core.autocrlf', 'false');
    write('a.txt', 'a\r\n');
    write('b.txt', 'b\r\n');
    git('add', '--', 'a.txt', 'b.txt');
    git('config', 'core.autocrlf', 'input');
    const { repositories } = await api();
    await repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit((builder) => builder.insert(new vscode.Position(0, 0), 'crlf commit'));
    const before = git('rev-parse', 'HEAD').trim();
    // The second file's `hash-object` page is cancelled; the first file's two pages are approved.
    let hashes = 0;
    const { pages, said } = await cancellingPages((argv) => argv[0] === 'hash-object' && ++hashes === 2,
      () => vscode.commands.executeCommand('gongjubao.commit'), 'Fix and Commit');
    assert.equal(pages.filter((page) => page.startsWith('hash-object')).length, 2, `the second page was reached: ${JSON.stringify(pages)}`);
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'nothing was committed');
    const lf = ['a.txt', 'b.txt'].filter((path) => !git('show', `:0:${path}`).includes('\r'));
    assert.equal(lf.length, 1, 'the first file is restaged with LF, the second is not');
    assert.ok(!said.some((text) => /could not be/.test(text)), `a cancel is not an error: ${JSON.stringify(said)}`);
    assert.ok(said.includes(`Fix and Commit was cancelled, and nothing was committed; already restaged with LF: ${lf[0]}.`), JSON.stringify(said));
  });

  it('leaves the index as it was when a later guard is dismissed after Fix and Commit', async () => {
    // Every file is "large" at this limit, so the large-file guard asks after the CRLF one.
    const settings = vscode.workspace.getConfiguration('gongjubao');
    await settings.update('warnAboutLargeFilesMb', 0.000001, vscode.ConfigurationTarget.Global);
    try {
      const before = await stageCrlf('Fix and Commit');
      const staged = git('rev-parse', ':0:crlf.txt').trim();
      await vscode.commands.executeCommand('gongjubao.commit');
      assert.equal(git('rev-parse', 'HEAD').trim(), before, 'something was committed');
      assert.equal(git('rev-parse', ':0:crlf.txt').trim(), staged, 'the index was rewritten for a commit that did not happen');
    } finally {
      await settings.update('warnAboutLargeFilesMb', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  /** Stage `bytes` at `path` exactly, bypassing autocrlf, as another tool or a mis-set config would. */
  function stageRaw(path: string, bytes: Buffer): void {
    writeFileSync(join(root(), path), bytes);
    const blob = git('hash-object', '-w', '--no-filters', '--', path).trim();
    git('update-index', '--add', '--cacheinfo', `100644,${blob},${path}`);
  }
  const committedHex = (path: string): string => execFileSync('git', ['cat-file', 'blob', `HEAD:${path}`], { cwd: root() }).toString('hex');

  it('keeps a binary file and a non-UTF-8 file byte for byte on Fix and Commit', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52, 0xff, 0xfe, 0x0d, 0x0a, 0x80]);
    const before = await stageCrlf('Fix and Commit');
    stageRaw('img.png', png);
    stageRaw('latin1.txt', Buffer.from('caf\xe9\r\nna\xefve\r\n', 'latin1'));
    await (await api()).repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(() => git('rev-parse', 'HEAD').trim() !== before, 'the commit to land');
    assert.equal(committedHex('img.png'), png.toString('hex'), 'the binary file was rewritten');
    assert.equal(committedHex('latin1.txt'), Buffer.from('caf\xe9\nna\xefve\n', 'latin1').toString('hex'), 'the latin-1 file was corrupted');
    assert.equal(git('cat-file', '-p', 'HEAD:crlf.txt'), 'one\ntwo\n');
  });

  it('keeps what a filter made, byte for byte, on Fix and Commit', async () => {
    const before = await stageCrlf('Fix and Commit');
    write('.gitattributes', 'made.txt filter=other\n');
    git('add', '--', '.gitattributes');
    stageRaw('made.txt', Buffer.from('made\r\nby a filter\r\n'));
    await (await api()).repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.commit');
    await waitFor(() => git('rev-parse', 'HEAD').trim() !== before, 'the commit to land');
    assert.equal(git('cat-file', '-p', 'HEAD:made.txt'), 'made\r\nby a filter\r\n');
    assert.equal(git('cat-file', '-p', 'HEAD:crlf.txt'), 'one\ntwo\n', 'the control');
  });

  it('commits nothing, and says so, when the rewritten blob cannot be written', async () => {
    // Content no other case writes: with a blob already in the store (the LF form from an earlier
    // case), `hash-object -w` succeeds on a read-only store and nothing is tested.
    const unique = `read-only case ${Date.now()} ${Math.random()}\r\n`;
    const before = await stageCrlf('Fix and Commit', unique);
    const probe = join(root(), '.git', 'gongjubao-lf-probe');
    writeFileSync(probe, unique.replace('\r\n', '\n'));
    const lfBlob = git('hash-object', '--no-filters', '--', probe).trim();
    assert.throws(() => git('cat-file', '-e', lfBlob), 'the control: the LF blob is not in the store yet');
    const objects = join(root(), '.git', 'objects');
    const said: string[] = [];
    const error = vscode.window.showErrorMessage;
    (vscode.window as { showErrorMessage: unknown }).showErrorMessage = async (text: string) => { said.push(text); return undefined; };
    // Every folder of the object store read-only: git writes a loose object into `objects/xx/`,
    // so making `objects` alone read-only left that open (the first version of this test).
    const folders = (dir: string): string[] => [dir, ...readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory()).flatMap((entry) => folders(join(dir, entry.name)))];
    const all = folders(objects);
    for (const dir of all) chmodSync(dir, 0o555);
    try {
      await vscode.commands.executeCommand('gongjubao.commit');
    } finally {
      for (const dir of all) chmodSync(dir, 0o755);
      (vscode.window as { showErrorMessage: unknown }).showErrorMessage = error;
    }
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'something was committed');
    assert.match(git('show', ':0:crlf.txt'), /\r\n/, 'the staged content changed');
    assert.ok(said.some((text) => text.startsWith('Fix and Commit stopped')), `no stop was said: ${JSON.stringify(said)}`);
  });

  it('shows its progress first, and reads 300 staged files in a fixed number of git runs', async () => {
    // The control on main: `show` and `check-attr` ran once per staged file (600 runs here; 61 ms
    // each on the 90 201-file stress fixture), and nothing was on screen while they did.
    const before = await stageCrlf('Commit As Is');
    for (let n = 0; n < 300; n += 1) write(`many/file-${n}.txt`, `${n}\n`);
    git('add', '--', 'many');
    const extension = await api();
    await extension.repositories.rescan();
    const seen: string[] = [];
    const progress = vscode.window.withProgress;
    (vscode.window as { withProgress: unknown }).withProgress = (options: vscode.ProgressOptions, task: never) => {
      seen.push(`progress ${options.title ?? ''}`);
      return progress(options, task);
    };
    let perFile = 0;
    const watching = extension.repositories.git.observe((record) => {
      seen.push(subcommandOf(record.args));
      // A run that names one of the 300 files: what the old check did twice per file.
      if (record.args.some((arg) => arg.includes('many/file-'))) perFile += 1;
    });
    try {
      await vscode.commands.executeCommand('gongjubao.commit');
    } finally {
      watching.dispose();
      (vscode.window as { withProgress: unknown }).withProgress = progress;
    }
    await waitFor(() => git('rev-parse', 'HEAD').trim() !== before, 'the commit to land');
    // Background refreshes may run git at any time, so the order is checked against the commit itself.
    assert.ok(seen.includes('commit'), `the control: the commit was observed: ${JSON.stringify(seen)}`);
    assert.ok(seen.includes('progress Commit') && seen.indexOf('progress Commit') < seen.indexOf('commit'),
      `no progress before the commit: ${JSON.stringify(seen)}`);
    assert.equal(perFile, 0, `${perFile} git runs named a staged file, one or two per file`);
    assert.deepEqual(offered, ['Fix and Commit', 'Commit As Is'], 'and it still found the CRLF file');
  });

  it('the progress is down while a confirmation or the review page is open, and on every way out', async () => {
    // Progress notifications open now: counted down when the extension's own task ends, not when
    // VS Code settles the call over its RPC, which may come after the next modal is asked.
    let open = 0;
    let raised = 0;
    const progress = vscode.window.withProgress;
    type Task = Parameters<typeof vscode.window.withProgress>[1];
    (vscode.window as { withProgress: unknown }).withProgress = (options: vscode.ProgressOptions, task: Task) => {
      open += 1;
      raised += 1;
      return progress(options, (report, token) => Promise.resolve(task(report, token)).finally(() => { open -= 1; }));
    };
    // The review page swapped for a recording one (the seam of IT-RVW-007): what it answers is the test's.
    const executor = (await api()).repositories.git as unknown as { reviewer: unknown };
    const real = executor.reviewer;
    let answer: 'cancel' | 'continue' | 'throw' = 'cancel';
    const atPage: number[] = [];
    executor.reviewer = {
      level: () => 'some',
      review: async (plan: Plan, executable: (step: PlanStep) => string) => {
        await new Promise((resolve) => { setImmediate(resolve); });
        atPage.push(open);
        if (answer === 'throw') throw new Error('the page broke.\nat the second line');
        return answer === 'cancel' ? 'cancel' : ticketFor(plan, executable);
      },
    };
    const errors: string[] = [];
    const error = vscode.window.showErrorMessage;
    (vscode.window as { showErrorMessage: unknown }).showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    const settings = vscode.workspace.getConfiguration('gongjubao');
    await settings.update('reviewMode', 'some', vscode.ConfigurationTarget.Global);
    const down = (what: string) => waitFor(() => open === 0, `the progress to be down after ${what}`);
    const atModal: number[] = [];
    let cancelModal = false;
    let raisedAtModal = 0;
    try {
      const before = await stageCrlf('Commit As Is');
      // The CRLF warning, a guard's modal: what is up while it asks, and Cancel on it when asked to.
      const asked = vscode.window.showWarningMessage;
      // Read a turn later: `pause` ends the progress task and asks in the same turn, and the task's
      // promise settles only after it (read at once, it was 1 at every modal).
      (vscode.window as { showWarningMessage: unknown }).showWarningMessage = async (...args: never[]) => {
        await new Promise((resolve) => { setImmediate(resolve); });
        atModal.push(open);
        raisedAtModal = raised;
        return cancelModal ? undefined : (asked as (...rest: never[]) => unknown)(...args);
      };

      // Cancel on the guard's modal: nothing committed, and no progress put up again after it.
      cancelModal = true;
      await vscode.commands.executeCommand('gongjubao.commit');
      await down('Cancel on a confirmation');
      assert.deepEqual(atModal, [0], 'a progress was up while the CRLF warning asked');
      assert.equal(raised, raisedAtModal, 'the progress came back after the confirmation was cancelled');
      assert.equal(git('rev-parse', 'HEAD').trim(), before, 'Cancel on the confirmation committed');
      cancelModal = false;

      answer = 'cancel';
      await vscode.commands.executeCommand('gongjubao.commit');
      await down('Cancel on the page');
      assert.deepEqual(atPage, [0], 'a progress was up while the page was open');
      assert.equal(git('rev-parse', 'HEAD').trim(), before, 'Cancel committed');

      answer = 'throw';
      await vscode.commands.executeCommand('gongjubao.commit');
      await down('an error');
      assert.ok(errors.includes('Could not commit: the page broke.'), `the error was not said as one sentence: ${JSON.stringify(errors)}`);
      assert.ok(errors.every((text) => !text.includes('..') && !text.includes('\n')), `a doubled stop or a second line: ${JSON.stringify(errors)}`);

      answer = 'continue';
      await vscode.commands.executeCommand('gongjubao.commit');
      await waitFor(() => git('rev-parse', 'HEAD').trim() !== before, 'the commit to land');
      await down('the commit');

      assert.deepEqual(atPage, [0, 0, 0], 'a progress was up while the page was open');
      assert.deepEqual(atModal, [0, 0, 0, 0], 'a progress was up while the CRLF warning asked');
      assert.ok(open === 0);

      // A guard's refusal: nothing staged now.
      errors.length = 0;
      await vscode.commands.executeCommand('gongjubao.commit');
      await down('a refusal');
      assert.ok(errors.length > 0, 'the refusal was not said');
      assert.equal(atPage.length, 3, 'a refused commit reached the page');
    } finally {
      executor.reviewer = real;
      (vscode.window as { withProgress: unknown }).withProgress = progress;
      (vscode.window as { showErrorMessage: unknown }).showErrorMessage = error;
      await settings.update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
    }
  });
});
