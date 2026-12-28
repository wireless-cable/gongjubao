import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, skipBecause, waitFor } from '../support/harness';
import { runUnchanged } from '../../../src/commit/files-now';
import { GitExecutor } from '../../../src/git/executor';
import type { Plan, ReviewActions, ReviewAnswer } from '../../../src/core/review/plan';
import type { DryRunView, FromReviewPage, ToReviewPage } from '../../../src/core/review/protocol';
import { DryRun } from '../../../src/review/dry-run';
import { ReviewPanel } from '../../../src/review/panel';

/**
 * Review mode: the dry run behind the review page, end to end on real git. The page
 * is played by a reviewer that drives the host's session (`DryRun`) as the page's buttons do: Dry
 * Run, Continue the Dry Run after a conflict resolved in the copy, Apply, Close. A feature's git
 * command at review level `some` gets back what Apply ran and runs nothing again; the copy is gone
 * afterwards; and each case asks exactly one page.
 */
describe('review mode: the dry run and its Apply behind the page', function () {
  this.timeout(60_000);
  const env = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };
  const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  let base = '';
  let path = '';
  let made = 0;

  function repository(conflict: boolean): string {
    made += 1;
    const root = join(base, `repo${made}`);
    sh(base, 'init', '-q', '-b', 'main', root);
    writeFileSync(join(root, 'f.txt'), 'a\nb\nc\n');
    sh(root, 'add', '.');
    sh(root, 'commit', '-qm', 'base');
    sh(root, 'checkout', '-qb', 'other');
    if (conflict) writeFileSync(join(root, 'f.txt'), 'a\nB-T\nc\n');
    else writeFileSync(join(root, 'g.txt'), 'theirs\n');
    sh(root, 'add', '.');
    sh(root, 'commit', '-qm', 'theirs');
    sh(root, 'checkout', '-q', 'main');
    writeFileSync(join(root, 'f.txt'), 'a\nB-O\nc\n');
    sh(root, 'commit', '-qam', 'ours');
    return root;
  }

  /** An executor at `some` whose page is `play`, with the views the session posted. */
  function gated(play: (session: DryRun, views: DryRunView[], plan: Plan) => Promise<ReviewAnswer>) {
    const storage = join(base, 'storage');
    const views: DryRunView[] = [];
    const pages: Plan[] = [];
    let executor: GitExecutor;
    const reviewer: ReviewActions = {
      level: () => 'some',
      review: async (plan, executable, _signal, gate) => {
        pages.push(plan);
        if (!gate) return 'cancel';
        const session = new DryRun(executor, plan, executable, gate, storage, (view) => views.push(view), () => 'nonce', 'test');
        try {
          return await play(session, views, plan);
        } finally {
          await session.dispose();
        }
      },
    };
    executor = new GitExecutor(path, undefined, () => true, reviewer, () => false);
    executor.sandboxStorage(storage);
    return { executor, views, pages, storage };
  }
  const last = (views: DryRunView[]) => views.at(-1) as DryRunView;
  const sandboxes = (storage: string) => (existsSync(join(storage, 'sandbox')) ? readdirSync(join(storage, 'sandbox')) : []);

  before(async () => {
    base = mkdtempSync(join(tmpdir(), 'gongjubao-dryrun-page-'));
    path = ((await api()).repositories.git as unknown as GitExecutor).path;
  });
  after(() => rmSync(base, { recursive: true, force: true }));

  /** @covers REQ-RVW-011 */
  describe('IT-RVW-011 — the dry run\'s result page: what the dry run changed, Apply once, the copy removed', () => {
  it('as expected: the dry run lists what it changed, Apply runs the merge once, and the copy is removed', async () => {
    const root = repository(false);
    const before = sh(root, 'rev-parse', 'HEAD').trim();
    const { executor, views, pages, storage } = gated(async (session, seen) => {
      await session.start();
      const done = last(seen);
      assert.equal(done.phase, 'done', JSON.stringify(done.banner));
      assert.deepEqual(done.files, [{ status: 'A', path: 'g.txt' }]);
      assert.equal(done.alsoRuns, null);
      assert.ok(done.copy && /Commands you run yourself in the opened copy are not/.test(done.isolation), 'the copy and the N2 sentence are shown');
      assert.deepEqual(done.can, { apply: true, resume: false, close: false, again: false });
      assert.equal(sh(root, 'rev-parse', 'HEAD').trim(), before, 'the dry run did not touch the repository');
      const answer = await session.apply();
      assert.ok('finish' in answer, JSON.stringify(last(seen)));
      return { applied: answer.finish };
    });
    const result = await executor.run(['merge', '--no-edit', 'other'], { cwd: root, intent: 'mutate' });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(sh(root, 'rev-list', '--count', 'HEAD').trim(), '4', 'merged once');
    assert.equal(pages.length, 1);
    assert.ok(views.some((view) => view.phase === 'running'));
    assert.deepEqual(sandboxes(storage), [], 'the copy is gone');
  });

  it('offers no Apply when the list of the changed files cannot be read', async () => {
    const root = repository(false);
    const { executor } = gated(async (session, seen) => {
      const run = executor.run.bind(executor);
      executor.run = (args, options) => (args[0] === 'diff' && args.includes('--name-status')
        ? Promise.resolve({ exitCode: 128, commandLine: 'git', stderr: '', cancelled: false, durationMs: 0 }) : run(args, options));
      await session.start();
      const view = last(seen);
      assert.equal(view.phase, 'failed', JSON.stringify(view.banner));
      assert.equal(view.can.apply, false);
      assert.match(view.banner.join(' '), /could not read its result/);
      return 'cancel';
    });
    await executor.run(['merge', '--no-edit', 'other'], { cwd: root, intent: 'mutate' });
  });

  it('runs no filter in the copy, also not to read the result, and the files of the filter do not count as changed', async () => {
    made += 1;
    const root = join(base, `repo${made}`);
    const marker = join(base, `filter-ran-${made}`);
    sh(base, 'init', '-q', '-b', 'main', root);
    // The filter's program is a file of the repository, and what it stores is not what is in the working tree.
    sh(root, 'config', 'filter.up.clean', 'sh ./tool.sh');
    sh(root, 'config', 'filter.up.smudge', 'tr a-z A-Z');
    writeFileSync(join(root, 'tool.sh'), 'tr A-Z a-z\n');
    writeFileSync(join(root, '.gitattributes'), '*.up filter=up\n');
    writeFileSync(join(root, 'still.up'), 'STILL\n');
    writeFileSync(join(root, 'edited.up'), 'EDITED\n');
    sh(root, 'add', '.');
    sh(root, 'commit', '-qm', 'base');
    sh(root, 'checkout', '-qb', 'other');
    writeFileSync(join(root, 'tool.sh'), `touch '${marker}'\ntr A-Z a-z\n`);
    writeFileSync(join(root, 'new.up'), 'NEW\n');
    sh(root, 'add', '.');
    sh(root, 'commit', '-qm', 'theirs');
    sh(root, 'checkout', '-q', 'main');
    writeFileSync(join(root, 'edited.up'), 'EDITED TWICE\n');
    rmSync(marker, { force: true });
    const { executor } = gated(async (session, seen) => {
      await session.start();
      const done = last(seen);
      assert.equal(done.phase, 'done', JSON.stringify(done.banner));
      assert.equal(existsSync(marker), false, 'the program of the other branch did not run');
      assert.deepEqual(done.files, [{ status: 'M', path: 'edited.up' }, { status: 'A', path: 'new.up' }, { status: 'M', path: 'tool.sh' }]);
      // The control: a git in the copy without the isolation runs it.
      sh(done.copy as string, 'hash-object', 'still.up');
      assert.ok(existsSync(marker));
      const answer = await session.apply();
      assert.ok('finish' in answer, JSON.stringify(last(seen)));
      return { applied: answer.finish };
    });
    const result = await executor.run(['merge', '--no-edit', 'other'], { cwd: root, intent: 'mutate' });
    assert.equal(result.exitCode, 0, result.stderr);
  });
  });

  /** @covers REQ-RVW-012, REQ-NTF-021 */
  describe('IT-RVW-012 — Apply after a dry run makes the comparison of the question before it', () => {
    for (const edited of [true, false]) {
      it(edited ? 'an ignored file edited while the page is open, which the dry run does not compare, stops it' : 'without an edit it runs once', async () => {
        const root = repository(false);
        writeFileSync(join(root, '.git/info/exclude'), 'mine\n');
        writeFileSync(join(root, 'mine'), 'as the question said\n');
        const before = sh(root, 'rev-parse', 'HEAD').trim();
        let compared = 0;
        const { executor } = gated(async (session, seen) => {
          await session.start();
          assert.equal(last(seen).phase, 'done', JSON.stringify(last(seen).banner));
          if (edited) writeFileSync(join(root, 'mine'), 'my edit\n');
          const answer = await session.apply();
          const ran = 'finish' in answer ? answer.finish : answer.stay;
          return ran ? { applied: ran } : 'cancel';
        });
        const result = await runUnchanged(executor, ['merge', '--no-edit', 'other'], { cwd: root }, async () => {
          compared += 1;
          return readFileSync(join(root, 'mine'), 'utf8') === 'as the question said\n';
        });
        assert.equal(compared, 1);
        if (edited) assert.equal(result, null);
        else assert.equal(result?.exitCode, 0);
        assert.equal(sh(root, 'rev-parse', 'HEAD').trim() === before, edited);
      });
    }
  });

  /** @covers REQ-RVW-014 */
  describe('IT-RVW-014 — a conflict resolved in the copy, marked there, replayed by Apply', () => {
  it('a conflict: resolved in the copy, the dry run goes on, Apply will also run the replay, and the merge is committed', async () => {
    const root = repository(true);
    const { executor, pages } = gated(async (session, seen) => {
      await session.start();
      const stopped = last(seen);
      assert.equal(stopped.phase, 'stopped');
      assert.deepEqual(stopped.conflicts, [{ path: 'f.txt', resolved: false }]);
      assert.deepEqual(stopped.can, { apply: false, resume: true, close: false, again: false });
      const tree = (stopped.copy as string);
      writeFileSync(join(tree, 'f.txt'), 'a\nB-RESOLVED\nc\n');
      sh(tree, 'add', '--', 'f.txt');
      await session.resume();
      const done = last(seen);
      assert.equal(done.phase, 'done', JSON.stringify(done.banner));
      assert.deepEqual(done.alsoRuns?.steps.map((words) => words.slice(1, 3).join(' ')), ['hash-object -w', 'update-index --cacheinfo', 'commit --no-edit']);
      assert.equal(done.alsoRuns?.files.length, 1);
      assert.match(done.alsoRuns?.files[0] ?? '', /f\.txt/);
      const answer = await session.apply();
      assert.ok('finish' in answer, JSON.stringify(last(seen).banner));
      return { applied: answer.finish };
    });
    const result = await executor.run(['merge', '--no-edit', 'other'], { cwd: root, intent: 'mutate' });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(readFileSync(join(root, 'f.txt'), 'utf8'), 'a\nB-RESOLVED\nc\n');
    assert.equal(sh(root, 'status', '--porcelain').trim(), '');
    assert.equal(sh(root, 'log', '-1', '--format=%P').trim().split(' ').length, 2, 'a merge commit');
    assert.equal(pages.length, 1, 'one page: Apply\'s plan went through the gate, not a page of its own');
  });

  it('Mark as Resolved: refused while the file has conflict markers, then stages it in the copy on the dry run\'s ticket, with no page', async () => {
    const root = repository(true);
    const { executor, pages } = gated(async (session, seen) => {
      await session.start();
      const tree = last(seen).copy as string;
      await session.file('conflicts', 0, 'resolve');
      const refused = last(seen);
      assert.deepEqual(refused.conflicts, [{ path: 'f.txt', resolved: false }], 'markers left: not marked');
      assert.ok(refused.banner.some((line) => /f\.txt still has conflict markers/.test(line)), JSON.stringify(refused.banner));
      assert.match(sh(tree, 'ls-files', '-u', '--', 'f.txt'), /f\.txt/, 'not staged');
      writeFileSync(join(tree, 'f.txt'), 'a\nB-MARKED\nc\n');
      await session.file('conflicts', 0, 'resolve');
      const marked = last(seen);
      assert.deepEqual(marked.conflicts, [{ path: 'f.txt', resolved: true }]);
      assert.equal(sh(tree, 'ls-files', '-u').trim(), '', 'staged in the copy: no conflict left');
      assert.match(sh(tree, 'ls-files', '-s', '--', 'f.txt'), / 0\tf\.txt/);
      await session.resume();
      assert.equal(last(seen).phase, 'done', JSON.stringify(last(seen).banner));
      const answer = await session.apply();
      assert.ok('finish' in answer, JSON.stringify(last(seen).banner));
      return { applied: answer.finish };
    });
    const result = await executor.run(['merge', '--no-edit', 'other'], { cwd: root, intent: 'mutate' });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(readFileSync(join(root, 'f.txt'), 'utf8'), 'a\nB-MARKED\nc\n', 'Apply replayed what was marked');
    assert.equal(pages.length, 1, 'Mark as Resolved asked nothing');
  });

  it('Continue the Dry Run with a file still in conflict says which, stays stopped and runs nothing', async () => {
    const root = repository(true);
    const { executor } = gated(async (session, seen) => {
      await session.start();
      const tree = last(seen).copy as string;
      const head = sh(tree, 'rev-parse', 'HEAD').trim();
      await session.resume();
      const still = last(seen);
      assert.equal(still.phase, 'stopped', JSON.stringify(still.banner));
      assert.ok(still.banner.some((line) => /f\.txt still has a conflict: resolve it, then Continue the Dry Run/.test(line)), JSON.stringify(still.banner));
      assert.deepEqual(still.can, { apply: false, resume: true, close: false, again: false });
      assert.equal(sh(tree, 'rev-parse', 'HEAD').trim(), head, 'no commit in the copy');
      assert.ok(existsSync(join(tree, '.git', 'MERGE_HEAD')), 'the merge in the copy is still stopped');
      return 'cancel';
    });
    const result = await executor.run(['merge', '--no-edit', 'other'], { cwd: root, intent: 'mutate' });
    assert.equal(result.cancelled, true);
  });
  });

  /** @covers REQ-RVW-013 */
  describe('IT-RVW-013 — an Apply that differs is an error page, in words', () => {
  it('an Apply that differs: the page says what differs, with debug information, and the feature gets what ran', async () => {
    const root = repository(false);
    writeFileSync(join(root, '.git', 'hooks', 'post-merge'), '#!/bin/sh\necho hooked > hooked.txt\n');
    chmodSync(join(root, '.git', 'hooks', 'post-merge'), 0o755);
    const { executor } = gated(async (session, seen) => {
      await session.start();
      const answer = await session.apply();
      const differs = last(seen);
      assert.equal(differs.phase, 'differs');
      // In words: no status code on the page; the raw entries are in the debug block.
      assert.equal(differs.differences.length, 1, JSON.stringify(differs.differences));
      const parts = differs.differences[0]?.parts ?? [];
      assert.match(parts.map((part) => part.text).join(''), /^hooked\.txt: in the dry run, no change; in your repository, a new file not yet added \([0-9a-f]{8}\)\.$/);
      // The git data apart from the words, the path and the short id.
      assert.deepEqual(parts.filter((part) => part.data).map((part) => part.text.replace(/^[0-9a-f]{8}$/, '<id>')), ['hooked.txt', '<id>']);
      assert.equal(differs.differences[0]?.diff, false, 'no copy of it to compare with');
      assert.ok(differs.differences.every((each) => !/\?\?|\b[AMDU]{1,2} /.test(each.parts.map((part) => part.text).join(''))), JSON.stringify(differs.differences));
      assert.ok(differs.banner.some((line) => line === 'Hooks ran on Apply and not in the dry run: post-merge.'), JSON.stringify(differs.banner));
      assert.match(differs.debug ?? '', /repository {2}/);
      assert.match(differs.debug ?? '', /hooked\.txt/);
      assert.deepEqual(differs.can, { apply: false, resume: false, close: true, again: false });
      assert.ok('stay' in answer && answer.stay);
      return { applied: answer.stay };
    });
    const result = await executor.run(['merge', '--no-edit', 'other'], { cwd: root, intent: 'mutate' });
    assert.equal(result.exitCode, 0);
    assert.ok(existsSync(join(root, 'hooked.txt')));
  });
  });

  /**
   * The review page's host (`ReviewPanel`) with its webview played by the test: each page records
   * what the host posted, and `send` delivers a message as the page's script would, resolved once
   * the host has handled it. A feature's merge runs through an executor whose review is the panel.
   */
  function onPages() {
    const storage = join(base, `panel-storage${made}`);
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.createWebviewPanel;
    const pages: { posted: ToReviewPage[]; html: () => string; send: (raw: FromReviewPage) => Promise<void>; dispose: () => void; alive: () => boolean }[] = [];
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
      pages.push({ posted, html: () => webview.html, send: async (raw) => { await receive(raw); }, dispose, alive: () => alive });
      return { webview, onDidDispose: (listener: () => void) => { closed = listener; return { dispose: () => undefined }; }, dispose };
    };
    // The real extension's folder: the page reads its script and stylesheet from out/ (REQ-ARC-035).
    const context = { extensionUri: vscode.extensions.getExtension('wireless-cable.gongjubao')!.extensionUri, globalStorageUri: vscode.Uri.file(storage), extension: { packageJSON: { version: 'test' } } } as unknown as vscode.ExtensionContext;
    let executor: GitExecutor;
    const panel = new ReviewPanel(context, () => executor, { warn: () => undefined });
    executor = new GitExecutor(path, undefined, () => true, { level: () => 'some', review: (...args) => panel.review(...args) }, () => false);
    executor.sandboxStorage(storage);
    const page = () => pages.at(-1) as (typeof pages)[number];
    const first = () => JSON.parse(/id="review-data">(.*?)<\/script>/s.exec(page().html())?.[1] ?? '{}').view as { planId: string; nonce: string };
    const views = () => page().posted.flatMap((each) => (each.kind === 'dryRun' ? [each.view] : []));
    const nonce = () => {
      const latest = page().posted.at(-1);
      return latest && latest.kind !== 'status' ? latest.view.nonce : first().nonce;
    };
    const phase = () => views().at(-1)?.phase;
    const decide = (decision: 'continue' | 'cancel' | 'dryRun' | 'again' | 'close') => page().send({ kind: 'decide', planId: first().planId, nonce: nonce(), decision });
    const resolve = (index: number, stale = false) => page().send({ kind: 'file', planId: first().planId, nonce: stale ? 'an-earlier-load' : nonce(), list: 'conflicts', index, action: 'resolve' });
    const merge = (conflict = false, check: { signal?: AbortSignal; onStart?: () => Promise<void> } = {}) => {
      const root = repository(conflict);
      return { root, done: executor.run(['merge', '--no-edit', 'other'], { cwd: root, intent: 'mutate', ...check }) };
    };
    return { executor, pages, page, views, phase, decide, resolve, merge, storage, restore: () => { window.createWebviewPanel = saved; } };
  }

  /** @covers REQ-RVW-005 */
  describe('IT-RVW-005 — the page names the references that moved while it was open', () => {
    it('a remote-tracking ref moved, by its full name; nothing runs until Continue again', async () => {
      const on = onPages();
      // The page's first read of the refs is in flight when it opens: the ref moves only after it ended.
      const prototype = GitExecutor.prototype as unknown as { textOrNull: (args: readonly string[], options: { cwd: string }) => Promise<string | null> };
      const textOrNull = prototype.textOrNull;
      let refsRead = 0;
      prototype.textOrNull = async function (this: unknown, args, options) {
        const text = await textOrNull.call(this, args, options);
        if (args[0] === 'for-each-ref' && options.cwd.startsWith(base)) refsRead += 1;
        return text;
      };
      try {
        const { root, done } = on.merge();
        await waitFor(() => on.pages.length === 1 && refsRead >= 1, 'the review page and its first read of the refs');
        const head = sh(root, 'rev-parse', 'HEAD').trim();
        sh(root, 'update-ref', 'refs/remotes/origin/main', head);
        await on.decide('continue');
        const noted = on.page().posted.at(-1);
        assert.equal(noted?.kind, 'plan', JSON.stringify(noted));
        if (noted?.kind !== 'plan') return;
        assert.deepEqual(noted.view.notes, [
          'The repository changed while this page was open. Check the steps again, then Continue.',
          'Changed references: refs/remotes/origin/main (added).',
        ]);
        assert.equal(sh(root, 'rev-parse', 'HEAD').trim(), head, 'nothing ran on the first Continue');
        await on.decide('continue');
        const result = await done;
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(sh(root, 'rev-list', '--count', 'HEAD').trim(), '4', 'merged once, on the second Continue');
      } finally {
        prototype.textOrNull = textOrNull;
        on.restore();
      }
    });
  });

  /** @covers REQ-RVW-005 */
  describe('IT-RVW-005 — an edit is seen beside a file that git reads only with care, and a failed read is said', () => {
    /** The page of a merge beside a changed `f.txt` and `other`, opened when its read of their content ended. */
    async function opened(other: string, mode: number) {
      const on = onPages();
      const prototype = GitExecutor.prototype as unknown as { textOrNull: (args: readonly string[], options: { cwd: string }) => Promise<string | null> };
      const textOrNull = prototype.textOrNull;
      let read = 0;
      prototype.textOrNull = async function (this: unknown, args, options) {
        const text = await textOrNull.call(this, args, options);
        if (args[0] === 'hash-object' && options.cwd.startsWith(base)) read += 1;
        return text;
      };
      const root = repository(false);
      writeFileSync(join(root, 'f.txt'), 'changed before the page\n');
      writeFileSync(join(root, other), 'x\n');
      chmodSync(join(root, other), mode);
      /** What the command gets as named by the page. */
      const named: string[] = [];
      const done = on.executor.run(['merge', '--no-edit', 'other'], { cwd: root, intent: 'mutate', onStart: async (seen) => { named.push(...(seen?.keys() ?? [])); } });
      const restore = () => { prototype.textOrNull = textOrNull; on.restore(); };
      await waitFor(() => on.pages.length === 1 && read >= 1, 'the review page and its first read of the content');
      /** The notes of the page after Continue, which ran nothing. */
      const held = async () => {
        const head = sh(root, 'rev-parse', 'HEAD').trim();
        await on.decide('continue');
        assert.equal(sh(root, 'rev-parse', 'HEAD').trim(), head, 'the merge ran on this Continue');
        const noted = on.page().posted.at(-1);
        return noted?.kind === 'plan' ? noted.view.notes : [];
      };
      /** Continue, which runs the merge. */
      const runs = async () => {
        await on.decide('continue');
        assert.equal((await done).exitCode, 0);
        assert.equal(sh(root, 'rev-list', '--merges', '--count', 'HEAD').trim(), '1', 'merged once');
      };
      return { root, named, held, runs, restore };
    }

    for (const [name, edited] of [['"a name that starts with a quote', 'f.txt'], ['a name that ends with a return\r', 'f.txt'], ['a name\nof two lines', 'a name\nof two lines']] as const) {
      it(`beside ${JSON.stringify(name)}, an edit of ${JSON.stringify(edited)}`, async function () {
        if (process.platform === 'win32') skipBecause(this, 'Windows does not allow such a name');
        const page = await opened(name, 0o644);
        try {
          writeFileSync(join(page.root, edited), 'edited while the page was open\n');
          assert.deepEqual(await page.held(), [
            'The repository changed while this page was open. Check the steps again, then Continue.', 'The content of changed files is different.',
          ]);
          await page.runs();
        } finally {
          page.restore();
        }
      });
    }

    it('a move of HEAD that the page names is known to the command, beside a file without the permission to read it', async function () {
      if (process.platform === 'win32' || process.getuid?.() === 0) skipBecause(this, 'the permission does not stop this user');
      const page = await opened('locked', 0o000);
      try {
        assert.deepEqual(await page.held(), failed);
        sh(page.root, 'commit', '-q', '--allow-empty', '-m', 'moved');
        assert.match((await page.held()).join('\n'), /HEAD moved from/);
        await page.runs();
        assert.deepEqual(page.named, ['head', 'refs/heads/main']);
      } finally {
        page.restore();
      }
    });
    const failed = ['Could not check whether the repository changed while this page was open. Check it yourself, then Continue.'];
    for (const later of [0o000, 0o644]) {
      it(`a file without the permission to read it${later === 0 ? '' : ', which comes back'}: said one time, then Continue runs`, async function () {
        if (process.platform === 'win32' || process.getuid?.() === 0) skipBecause(this, 'the permission does not stop this user');
        const page = await opened('locked', 0o000);
        try {
          chmodSync(join(page.root, 'locked'), later);
          assert.deepEqual(await page.held(), failed);
          await page.runs();
        } finally {
          page.restore();
        }
      });
    }
  });

  /** @covers REQ-RVW-012 */
  describe('IT-RVW-012 — on the page: Apply\'s answer survives closing the tab, and Review Again after the repository moved', () => {
    it('the tab closed while Apply runs hands the feature what Apply ran, not a cancel, once Apply ends', async () => {
      const on = onPages();
      try {
        const { root, done } = on.merge();
        // A hook that holds the real merge (hooks never run in the copy, so the dry run is quick).
        const started = join(base, `hook-started-${made}`);
        const ended = join(base, `hook-ended-${made}`);
        writeFileSync(join(root, '.git', 'hooks', 'pre-merge-commit'), `#!/bin/sh\ntouch '${started}'\nsleep 2\ntouch '${ended}'\n`);
        chmodSync(join(root, '.git', 'hooks', 'pre-merge-commit'), 0o755);
        await waitFor(() => on.pages.length === 1, 'the review page');
        await on.decide('dryRun');
        assert.equal(on.phase(), 'done', JSON.stringify(on.views().at(-1)?.banner));
        const applying = on.decide('continue');
        await waitFor(() => existsSync(started), 'Apply to reach the hook');
        on.page().dispose();
        const answered = done.then((result) => ({ result, hookEnded: existsSync(ended) }));
        await applying;
        const { result, hookEnded } = await answered;
        assert.ok(hookEnded, 'answered only once Apply ended, not when the tab closed');
        assert.equal(result.cancelled, false, JSON.stringify(result));
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(sh(root, 'log', '-1', '--format=%P').trim().split(' ').length, 2, 'the merge commit Apply made');
        assert.equal(sh(root, 'rev-list', '--count', 'HEAD').trim(), '4', 'merged once, not run again');
        await waitFor(() => sandboxes(on.storage).length === 0, 'the copy to be removed');
      } finally {
        on.restore();
      }
    });

    it('says that nothing ran when the comparison of the caller stops Apply', async () => {
      const on = onPages();
      try {
        const stop = new AbortController();
        const { root, done } = on.merge(false, { signal: stop.signal, onStart: async () => stop.abort() });
        const head = sh(root, 'rev-parse', 'HEAD').trim();
        await waitFor(() => on.pages.length === 1, 'the review page');
        await on.decide('dryRun');
        await on.decide('continue');
        assert.deepEqual([on.phase(), on.views().at(-1)?.banner], ['applyFailed', ['Apply ran nothing: the files or the repository changed, or it was cancelled.']]);
        await on.decide('close');
        assert.equal((await done).cancelled, true);
        assert.equal(sh(root, 'rev-parse', 'HEAD').trim(), head);
      } finally {
        on.restore();
      }
    });

    it('Review Again: the plan for the repository as it is now, dry-run again and applied; nothing ran on the moved repository before', async () => {
      const on = onPages();
      try {
        const { root, done } = on.merge();
        await waitFor(() => on.pages.length === 1, 'the review page');
        await on.decide('dryRun');
        writeFileSync(join(root, 'f.txt'), 'edited after the dry run\n');
        const head = sh(root, 'rev-parse', 'HEAD').trim();
        await on.decide('continue');
        const drifted = on.views().at(-1);
        assert.equal(drifted?.phase, 'drifted', JSON.stringify(drifted?.banner));
        assert.deepEqual(drifted?.can, { apply: false, resume: false, close: false, again: true });
        assert.ok(drifted?.banner.some((line) => /^Review Again shows the steps for your repository as it is now/.test(line)), JSON.stringify(drifted?.banner));
        assert.equal(sh(root, 'rev-parse', 'HEAD').trim(), head, 'Apply ran nothing');
        await on.decide('again');
        const again = on.page().posted.at(-1);
        assert.equal(again?.kind, 'plan', JSON.stringify(again));
        if (again?.kind !== 'plan') return;
        assert.deepEqual(again.view.notes, ['Your repository changed since the dry run. Check the steps again, then Continue or Dry Run.']);
        await waitFor(() => sandboxes(on.storage).length === 0, 'the first copy to be removed');
        await on.decide('dryRun');
        assert.equal(on.phase(), 'done', JSON.stringify(on.views().at(-1)?.banner));
        await on.decide('continue');
        const result = await done;
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(sh(root, 'rev-list', '--count', 'HEAD').trim(), '4', 'merged once');
        assert.equal(readFileSync(join(root, 'f.txt'), 'utf8'), 'edited after the dry run\n', 'the edit is kept');
        await waitFor(() => sandboxes(on.storage).length === 0, 'the second copy to be removed');
      } finally {
        on.restore();
      }
    });
  });

  /** @covers REQ-RVW-015 */
  describe('IT-RVW-015 — the copy is removed on Cancel and on Apply', () => {
    it('Cancel while the dry run still runs: the run stops, nothing reaches the repository, and the copy is removed', async () => {
      const on = onPages();
      try {
        const { root, done } = on.merge();
        const head = sh(root, 'rev-parse', 'HEAD').trim();
        await waitFor(() => on.pages.length === 1, 'the review page');
        const dry = on.decide('dryRun');
        await on.decide('cancel');
        assert.equal((await done).cancelled, true);
        await dry;
        await waitFor(() => sandboxes(on.storage).length === 0, 'the copy to be removed', 10_000);
        assert.equal(sh(root, 'rev-parse', 'HEAD').trim(), head);
      } finally {
        on.restore();
      }
    });

    it('Apply through the page: the feature gets what ran and the copy is removed', async () => {
      const on = onPages();
      try {
        const { root, done } = on.merge();
        await waitFor(() => on.pages.length === 1, 'the review page');
        await on.decide('dryRun');
        assert.equal(sandboxes(on.storage).length, 1, 'the control: the copy exists');
        await on.decide('continue');
        const result = await done;
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(sh(root, 'rev-list', '--count', 'HEAD').trim(), '4');
        await waitFor(() => sandboxes(on.storage).length === 0, 'the copy to be removed', 10_000);
      } finally {
        on.restore();
      }
    });
  });

  /** @covers REQ-RVW-013 */
  describe('IT-RVW-013 — on the page: the feature is answered when Apply ends, and a closed page\'s outcome is said', () => {
    const hooked = (root: string, hooks: Record<string, string>) => {
      for (const [name, body] of Object.entries(hooks)) {
        writeFileSync(join(root, '.git', 'hooks', name), `#!/bin/sh\n${body}\n`);
        chmodSync(join(root, '.git', 'hooks', name), 0o755);
      }
    };

    it('B5: an Apply that differs answers the feature at once, its progress ends, and the page stays open until Close', async () => {
      const on = onPages();
      try {
        const { root, done } = on.merge();
        hooked(root, { 'post-merge': 'echo hooked > hooked.txt' });
        let answered = false;
        void done.then(() => { answered = true; });
        await waitFor(() => on.pages.length === 1, 'the review page');
        await on.decide('dryRun');
        await on.decide('continue');
        assert.equal(on.phase(), 'differs');
        await waitFor(() => answered, 'the feature to be answered while the page is open', 5_000);
        assert.equal((await done).exitCode, 0);
        assert.ok(on.page().alive(), 'the result page stays open');
        await on.decide('close');
        assert.equal(on.page().alive(), false, 'Close closes it');
        await waitFor(() => sandboxes(on.storage).length === 0, 'the copy to be removed');
      } finally {
        on.restore();
      }
    });

    it('git integrity\'s 4: the tab closed while an Apply that differs runs: the outcome is said in a notification, with the Git console', async () => {
      const on = onPages();
      const window = vscode.window as unknown as Record<string, unknown>;
      const saved = window.showWarningMessage;
      const said: { text: string; actions: unknown[] }[] = [];
      window.showWarningMessage = async (text: string, ...actions: unknown[]) => { said.push({ text, actions }); return undefined; };
      try {
        const { root, done } = on.merge();
        const started = join(base, `differs-started-${made}`);
        hooked(root, { 'pre-merge-commit': `touch '${started}'\nsleep 1`, 'post-merge': 'echo hooked > hooked.txt' });
        await waitFor(() => on.pages.length === 1, 'the review page');
        await on.decide('dryRun');
        const applying = on.decide('continue');
        await waitFor(() => existsSync(started), 'Apply to reach the hook');
        on.page().dispose();
        await applying;
        assert.equal((await done).exitCode, 0, 'the feature gets what ran');
        await waitFor(() => said.length === 1, 'the notification');
        assert.match(said[0]?.text ?? '', /^The real run did not end as the dry run did/);
        assert.deepEqual(said[0]?.actions, ['Show Git Console']);
      } finally {
        window.showWarningMessage = saved;
        on.restore();
      }
    });
  });

  /** @covers REQ-RVW-014 */
  describe('IT-RVW-014 — Mark as Resolved only from the page\'s current load, and never for a path git reads as magic', () => {
    it('git integrity\'s 1: a resolve with an earlier load\'s nonce stages nothing; the current one stages it', async () => {
      const on = onPages();
      try {
        const { done } = on.merge(true);
        await waitFor(() => on.pages.length === 1, 'the review page');
        await on.decide('dryRun');
        assert.equal(on.phase(), 'stopped');
        const tree = on.views().at(-1)?.copy as string;
        writeFileSync(join(tree, 'f.txt'), 'a\nB-MARKED\nc\n');
        await on.resolve(0, true);
        assert.match(sh(tree, 'ls-files', '-u'), /f\.txt/, 'the stale load staged nothing');
        await on.resolve(0);
        assert.equal(sh(tree, 'ls-files', '-u').trim(), '', 'the current load staged it');
        assert.deepEqual(on.views().at(-1)?.conflicts, [{ path: 'f.txt', resolved: true }]);
        await on.decide('cancel');
        assert.equal((await done).cancelled, true);
      } finally {
        on.restore();
      }
    });

    it('git integrity\'s 2: a conflict in a path that starts with ":" is not marked, and the page says to stage it by hand', async () => {
      made += 1;
      const root = join(base, `repo${made}`);
      sh(base, 'init', '-q', '-b', 'main', root);
      writeFileSync(join(root, ':x.txt'), 'a\nb\nc\n');
      sh(root, 'add', '--', ':(literal):x.txt');
      sh(root, 'commit', '-qm', 'base');
      sh(root, 'checkout', '-qb', 'other');
      writeFileSync(join(root, ':x.txt'), 'a\nB-T\nc\n');
      sh(root, 'commit', '-qam', 'theirs');
      sh(root, 'checkout', '-q', 'main');
      writeFileSync(join(root, ':x.txt'), 'a\nB-O\nc\n');
      sh(root, 'commit', '-qam', 'ours');
      const { executor } = gated(async (session, seen) => {
        await session.start();
        const stopped = last(seen);
        assert.deepEqual(stopped.conflicts, [{ path: ':x.txt', resolved: false }], JSON.stringify(stopped.banner));
        const tree = stopped.copy as string;
        writeFileSync(join(tree, ':x.txt'), 'a\nB-MARKED\nc\n');
        await session.file('conflicts', 0, 'resolve');
        const after = last(seen);
        assert.ok(after.banner.includes(':x.txt can\'t be marked from here; stage it in the copy by hand.'), JSON.stringify(after.banner));
        assert.deepEqual(after.conflicts, [{ path: ':x.txt', resolved: false }]);
        assert.match(sh(tree, 'ls-files', '-u'), /:x\.txt/, 'nothing staged');
        return 'cancel';
      });
      const result = await executor.run(['merge', '--no-edit', 'other'], { cwd: root, intent: 'mutate' });
      assert.equal(result.cancelled, true);
    });
  });

  /**
   * The page goes busy on the click (tier 3, E2E-RVW-020) and leaves it on the host's next
   * view; so the host answers every decision with a view, a refused one included, and says how far
   * the copy is while it is made (measured: 13–18 s for 100 000 files).
   *
   * @covers REQ-RVW-008
   */
  describe('IT-RVW-020 — the host answers every decision, and the copy says how far it is', () => {
    it('the copy\'s progress reaches the page as status, up to every file, before the first step runs', async () => {
      const on = onPages();
      try {
        const { root, done } = on.merge();
        writeFileSync(join(root, 'untracked.txt'), 'copied too\n');
        await waitFor(() => on.pages.length === 1, 'the review page');
        await on.decide('dryRun');
        assert.equal(on.phase(), 'done');
        const posted = on.page().posted;
        const said = posted.flatMap((each) => (each.kind === 'status' ? [each.text] : []));
        assert.equal(said.at(-1), 'Copying the repository: 2 of 2 files', JSON.stringify(said));
        const lastStatus = posted.map((each) => each.kind).lastIndexOf('status');
        // The banner, not a step's state: the views share the session's steps array, and only the page's copy is a snapshot.
        const copied = posted.findIndex((each) => each.kind === 'dryRun' && each.view.banner[0] === 'Running on a copy of the repository.');
        assert.ok(lastStatus >= 0 && lastStatus < copied, `the copy is said while it is made (${lastStatus}, ${copied})`);
        await on.decide('cancel');
        assert.equal((await done).cancelled, true);
      } finally {
        on.restore();
      }
    });

    it('a decision the host refuses, or one with an earlier load\'s nonce, is answered with the view again', async () => {
      const on = onPages();
      try {
        const { done } = on.merge();
        await waitFor(() => on.pages.length === 1, 'the review page');
        const planId = (JSON.parse(/id="review-data">(.*?)<\/script>/s.exec(on.page().html())?.[1] ?? '{}') as { view: { planId: string } }).view.planId;
        // A stale load's Continue on the plan: refused, and the plan comes back with the current nonce.
        await on.page().send({ kind: 'decide', planId, nonce: 'an-earlier-load', decision: 'continue' });
        const plan = on.page().posted.at(-1);
        assert.equal(plan?.kind, 'plan', 'the plan again');
        await on.decide('dryRun');
        assert.equal(on.phase(), 'done');
        // `again` is for a repository that moved since the dry run; here it is refused.
        const before = on.page().posted.length;
        await on.decide('again');
        assert.equal(on.page().posted.length, before + 1, 'one answer');
        const again = on.page().posted.at(-1);
        assert.ok(again?.kind === 'dryRun' && again.view.phase === 'done', JSON.stringify(again));
        await on.decide('cancel');
        assert.equal((await done).cancelled, true);
      } finally {
        on.restore();
      }
    });
  });
});
