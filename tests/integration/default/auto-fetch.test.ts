import * as assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GitExecutor } from '../../../src/git/executor';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { api, git, reset, root, waitFor, withWorkspaceSettings, giveBackViews, showStub } from '../support/harness';

/**
 * The automatic fetch: it runs unasked, and it never holds the repository (REQ-SYN-002).
 *
 * @covers REQ-SYN-002
 *
 * The first case is the requirement's acceptance — a remote-tracking ref updates with no
 * user action. In the second, the automatic fetch is a mutating command,
 * so it holds the repository's queue, and it runs under a window progress with no Cancel. A
 * transport that connects and then says nothing held it for ever, and every later tick queued
 * another fetch behind it. Measured with an `ssh` that never answers.
 */
describe('IT-SYN-002 — the automatic fetch updates refs unasked and never holds the repository', function () {
  after(giveBackViews);
  this.timeout(60_000);
  beforeEach(async () => reset());

  it('updates a remote-tracking ref with no user action', async () => {
    // A branch the remote has and this clone's tracking refs do not.
    git('push', '-q', 'origin', 'HEAD:refs/heads/it-syn-002');
    git('update-ref', '-d', 'refs/remotes/origin/it-syn-002');
    try {
      await (await api()).fetcher.tick();
      assert.equal(
        git('rev-parse', '--verify', '-q', 'refs/remotes/origin/it-syn-002').trim(),
        git('rev-parse', 'HEAD').trim(),
      );
    } finally {
      git('push', '-q', 'origin', '--delete', 'it-syn-002');
      git('update-ref', '-d', 'refs/remotes/origin/it-syn-002');
    }
  });

  /** Local tags nobody pushed, made in one `update-ref --stdin` (not `git tag`: a user's tag.gpgSign would sign them). */
  const localTags = (names: readonly string[]): void => {
    execFileSync('git', ['update-ref', '--stdin'], {
      cwd: root(), input: names.map((name) => `create refs/tags/${name} HEAD\n`).join(''),
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });
  };
  const dropTags = (names: readonly string[]): void => {
    execFileSync('git', ['update-ref', '--stdin'], {
      cwd: root(), input: names.map((name) => `delete refs/tags/${name}\n`).join(''),
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
    });
  };
  const hasTag = (name: string): boolean => git('tag', '--list', name).trim() === name;
  const config = () => vscode.workspace.getConfiguration('gongjubao');

  it('leaves tag pruning to git: no local tag goes without pruneTags, one goes with it', async () => {
    localTags(['it-syn-002-local']);
    try {
      // A prune on, no pruneTags: git deletes no local tag, from the automatic fetch or from the user's.
      git('config', 'remote.origin.prune', 'true');
      await (await api()).fetcher.tick();
      assert.ok(hasTag('it-syn-002-local'), 'automatic fetch with prune, no pruneTags: still there');
      await vscode.commands.executeCommand('gongjubao.fetch');
      assert.ok(hasTag('it-syn-002-local'), 'user Fetch with prune, no pruneTags: still there');
      // The user's own pruneTags: git deletes the local tag the remote lacks (red while --no-prune-tags was passed).
      git('config', 'remote.origin.pruneTags', 'true');
      await vscode.commands.executeCommand('gongjubao.fetch');
      assert.ok(!hasTag('it-syn-002-local'), 'user Fetch with pruneTags: git pruned the tag');
    } finally {
      for (const key of ['remote.origin.prune', 'remote.origin.pruneTags']) {
        try { git('config', '--unset', key); } catch { /* not set */ }
      }
      try { dropTags(['it-syn-002-local']); } catch { /* pruned */ }
    }
  });

  it('lets remote.origin.tagOpt decide which tags come; a leftover fetchTags: never changes nothing', async () => {
    // A tag the remote has on HEAD and this clone does not: git's default tag-following brings it.
    git('push', '-q', 'origin', 'HEAD:refs/tags/it-syn-002-tag');
    dropTags(['it-syn-002-tag']);
    try {
      await withWorkspaceSettings({ 'gongjubao.fetchTags': 'never' }, async () => {
        await vscode.commands.executeCommand('gongjubao.fetch');
        assert.ok(hasTag('it-syn-002-tag'), 'fetchTags: never no longer passes --no-tags');
      });
      dropTags(['it-syn-002-tag']);
      git('config', 'remote.origin.tagOpt', '--no-tags');
      await vscode.commands.executeCommand('gongjubao.fetch');
      assert.ok(!hasTag('it-syn-002-tag'), 'the control: git\'s own tagOpt=--no-tags is honoured');
    } finally {
      try { git('config', '--unset', 'remote.origin.tagOpt'); } catch { /* not set */ }
      git('push', '-q', 'origin', ':refs/tags/it-syn-002-tag');
      try { dropTags(['it-syn-002-tag']); } catch { /* not fetched */ }
    }
  });

  /** Whether a tick fetched: a branch the remote has and the tracking refs do not, then that ref. */
  const tickFetches = async (): Promise<boolean> => {
    git('push', '-q', 'origin', 'HEAD:refs/heads/it-syn-002-off');
    git('update-ref', '-d', 'refs/remotes/origin/it-syn-002-off');
    try {
      await (await api()).fetcher.tick();
      return git('for-each-ref', 'refs/remotes/origin/it-syn-002-off').trim() !== '';
    } finally {
      git('push', '-q', 'origin', '--delete', 'it-syn-002-off');
      try { git('update-ref', '-d', 'refs/remotes/origin/it-syn-002-off'); } catch { /* not fetched */ }
    }
  };

  it('is off at an interval of 0 (autoFetch.enabled merged into the interval)', async () => {
    try {
      await config().update('autoFetch.intervalSeconds', 0, vscode.ConfigurationTarget.Global);
      assert.equal(await tickFetches(), false, 'an interval of 0 fetched');
    } finally {
      await config().update('autoFetch.intervalSeconds', undefined, vscode.ConfigurationTarget.Global);
    }
    assert.equal(await tickFetches(), true, 'the control: the default interval fetches');
  });

  it('keeps a user\'s old autoFetch.enabled: false as off, also beside an interval, until it is removed', async () => {
    await withWorkspaceSettings({ 'gongjubao.autoFetch.enabled': false }, async () => {
      assert.equal(await tickFetches(), false, 'the old false fetched');
    });
    // On main this pair fetched never: the old switch was off. The merge must not switch it on.
    await withWorkspaceSettings({ 'gongjubao.autoFetch.enabled': false, 'gongjubao.autoFetch.intervalSeconds': 600 }, async () => {
      assert.equal(await tickFetches(), false, 'an interval beside the old false fetched');
    });
    await withWorkspaceSettings({ 'gongjubao.autoFetch.intervalSeconds': 600 }, async () => {
      assert.equal(await tickFetches(), true, 'the control: the interval alone, the old key removed, fetches');
    });
  });

  /**
   * The stall's undo, in `afterEach` rather than a `finally`: when the fetch really hangs —
   * the pre-fix code, which is this test's control — mocha's timeout abandons the test body
   * and a `finally` never runs, leaving the shared scratch repository pointed at a dead
   * remote for every test after it. Measured: that is what the first control run did.
   */
  let restore: (() => void) | undefined;
  afterEach(() => {
    restore?.();
    restore = undefined;
  });

  it('cancels a fetch whose transport never answers, frees the queue, and does not pile up ticks', async () => {
    const scratch = mkdtempSync(join(tmpdir(), 'gongjubao-stall-'));
    const hang = join(scratch, 'hang.sh');
    // Ignores the host and command git appends, and never answers.
    writeFileSync(hang, '#!/bin/sh\nexec sleep 3600\n');
    chmodSync(hang, 0o755);
    const url = git('remote', 'get-url', 'origin').trim();
    restore = () => {
      git('remote', 'set-url', 'origin', url);
      try { git('config', '--unset', 'core.sshCommand'); } catch { /* already unset */ }
      try { git('update-ref', '-d', 'refs/it-syn-002/after'); } catch { /* never made */ }
      rmSync(scratch, { recursive: true, force: true });
    };
    git('remote', 'set-url', 'origin', 'ssh://example.invalid/stalled.git');
    git('config', 'core.sshCommand', hang);
    {
      const { fetcher, repositories } = await api();
      const started = Date.now();
      const first = fetcher.tick(1_500);
      // A second period while the first is still running returns at once rather than
      // queueing a second fetch behind the stalled one.
      const overlapping = Date.now();
      await fetcher.tick(1_500);
      assert.ok(Date.now() - overlapping < 500, 'the overlapping tick was skipped');

      await first;
      const took = Date.now() - started;
      assert.ok(took >= 1_400 && took < 15_000, `cancelled at the deadline, took ${took} ms`);

      // The control for "freed": a mutating command in the same repository completes. The
      // harness types the executor narrowly; it is the real one (see `repositories.git`).
      const executor = repositories.git as unknown as GitExecutor;
      const after = await executor.run(['update-ref', 'refs/it-syn-002/after', 'HEAD'], { cwd: root(), intent: 'mutate' });
      assert.equal(after.exitCode, 0, after.stderr);
    }
  });

  /**
   * Progress shows only for work the user started. The timer's fetch shows no progress at
   * all, not even the status bar's; a Fetch the user runs keeps its notification (the control).
   */
  it('the timer\'s fetch shows no progress; a user\'s Fetch shows its notification', async () => {
    const window = vscode.window as unknown as { withProgress: typeof vscode.window.withProgress };
    const saved = window.withProgress;
    const seen: { location: unknown; title: string | undefined }[] = [];
    window.withProgress = ((options: vscode.ProgressOptions, task: Parameters<typeof vscode.window.withProgress>[1]) => {
      seen.push({ location: options.location, title: options.title });
      return saved(options, task);
    }) as typeof vscode.window.withProgress;
    try {
      await (await api()).fetcher.tick();
      const fetching = (each: { title: string | undefined }) => /fetch/i.test(each.title ?? '');
      assert.deepEqual(seen.filter(fetching), [], 'the timer\'s fetch showed progress');
      seen.length = 0;
      await vscode.commands.executeCommand('gongjubao.fetch');
      assert.deepEqual(seen.filter(fetching).map((each) => each.location), [vscode.ProgressLocation.Notification], 'a user\'s Fetch: its notification');
    } finally {
      window.withProgress = saved;
    }
  });

  /**
   * *"even background fetching puts the log in a shadow and loading screen. but background
   * should be in background."* The Log, resolved against a stub view that records what it posts: an automatic
   * period that brings nothing posts nothing, and one that brings a branch redraws the rows without `busy` (the
   * webview's dim and overlay, DESIGN §8.1).
   */
  describe('the Log during an automatic fetch', () => {
    let view: { visible: boolean } | undefined;
    afterEach(() => { if (view) view.visible = false; view = undefined; });
    const resolveLog = async () => {
      const posted: { kind: string; busy: boolean | undefined; rows: number | undefined; keep?: unknown }[] = [];
      const stub = {
        visible: true,
        webview: {
          options: {}, html: '', cspSource: 'self',
          asWebviewUri: (uri: vscode.Uri) => uri,
          onDidReceiveMessage: () => ({ dispose: () => undefined }),
          postMessage: (message: { kind: string; busy?: boolean; rows?: unknown[]; keep?: unknown }) => {
            posted.push({ kind: message.kind, busy: message.busy, rows: Array.isArray(message.rows) ? message.rows.length : undefined, keep: message.keep });
            return Promise.resolve(true);
          },
        },
        onDidChangeVisibility: new vscode.EventEmitter<void>().event,
        onDidDispose: new vscode.EventEmitter<void>().event,
        show: () => undefined,
      };
      view = stub;
      const extension = await api();
      showStub(extension.graph, stub as never);
      await extension.graph.receive({ kind: 'ready' });
      await waitFor(() => posted.some((each) => each.kind === 'graph' && (each.rows ?? 0) > 0), 'the Log\'s first page');
      // The first page's own messages settle before the period starts.
      await elapse(500, 'the first page to settle');
      return { extension, posted };
    };
    /** `ms` of quiet, as IT-LOG-106 waits it: through the harness's predicate poll, not a timer. */
    const elapse = (ms: number, what: string) => { const from = performance.now(); return waitFor(() => performance.now() - from > ms, what, ms + 5_000); };
    /** What the Log posts in the 1.5 s after one automatic period (`refsMoved` waits 150 ms). */
    const afterTick = async (extension: Awaited<ReturnType<typeof api>>, posted: { kind: string }[]) => {
      const from = posted.length;
      await extension.fetcher.tick();
      await elapse(1_500, 'what the Log posts after the period');
      return posted.slice(from);
    };

    it('an automatic fetch that brings nothing posts nothing to the Log: no busy layer, no reload', async () => {
      // The scratch clone has no refs/remotes/origin/HEAD until a first fetch writes it: one period first.
      await (await api()).fetcher.tick();
      const { extension, posted } = await resolveLog();
      const before = git('for-each-ref', '--format=%(refname) %(objectname)');
      const fetchHead = join(root(), '.git', 'FETCH_HEAD');
      const stamped = statSync(fetchHead).mtimeMs;
      await elapse(20, 'a later FETCH_HEAD time');
      const after = await afterTick(extension, posted);
      // The control: the period fetched (git rewrote FETCH_HEAD) and moved no ref.
      assert.ok(statSync(fetchHead).mtimeMs > stamped, 'the period did not fetch');
      assert.equal(git('for-each-ref', '--format=%(refname) %(objectname)'), before, 'the fetch moved a ref');
      const redraw = after.filter((each) => ['busy', 'graph', 'settings'].includes(each.kind));
      assert.deepEqual(redraw, [], 'the Log redrew after a fetch that brought nothing');
    });

    it('an automatic fetch that brings a branch redraws the rows in place, without the busy layer', async () => {
      const { extension, posted } = await resolveLog();
      // A commit only the remote has: made on a side branch, pushed, then forgotten locally.
      const home = git('branch', '--show-current').trim();
      git('checkout', '-q', '-b', 'it-syn-002-bg');
      git('commit', '-q', '--allow-empty', '-m', 'it-syn-002 background');
      const pushed = git('rev-parse', 'HEAD').trim();
      git('push', '-q', 'origin', 'HEAD:refs/heads/it-syn-002-bg');
      git('checkout', '-q', home);
      try {
        git('branch', '-q', '-D', 'it-syn-002-bg');
        git('update-ref', '-d', 'refs/remotes/origin/it-syn-002-bg');
        await extension.repositories.rescan();
        await elapse(1_000, 'the rescan\'s reload to settle');
        const after = await afterTick(extension, posted);
        assert.equal(git('rev-parse', '--verify', '-q', 'refs/remotes/origin/it-syn-002-bg').trim(), pushed, 'the fetch did not bring the branch');
        assert.ok(after.some((each) => each.kind === 'graph'), `the rows were not redrawn: ${JSON.stringify(after)}`);
        assert.deepEqual(after.filter((each) => each.kind === 'busy' && (each as { busy?: boolean }).busy === true), [], 'the redraw showed the busy layer');
      } finally {
        git('push', '-q', 'origin', '--delete', 'it-syn-002-bg');
        try { git('update-ref', '-d', 'refs/remotes/origin/it-syn-002-bg'); } catch { /* not fetched */ }
      }
    });

    // #123 part 2 (d): the quiet reload keeps the user's place. The host's half: as many rows as were shown (a scroll
    // past the first page is not cut back to it), and `keep`, which tells the page to hold the row at the top of its
    // view where it is (E2E-LOG-130 has the page's half).
    it('a quiet reload sends every row that was shown, marked to keep the place', async () => {
      const config = vscode.workspace.getConfiguration('gongjubao.log');
      for (let each = 0; each < 6; each += 1) git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', `it-syn-002 keep ${each}`);
      await config.update('initialPageSize', 3, vscode.ConfigurationTarget.Global);
      try {
        const { extension, posted } = await resolveLog();
        await extension.graph.receive({ kind: 'requestMore' });
        await waitFor(() => extension.graph.shown >= 6, `a second page: ${extension.graph.shown}`);
        const shown = extension.graph.shown;
        const from = posted.length;
        git('branch', 'it-syn-002-keep');
        await waitFor(() => posted.slice(from).some((each) => each.kind === 'graph'), 'the quiet reload');
        const graph = posted.slice(from).find((each) => each.kind === 'graph');
        assert.ok((graph?.rows ?? 0) >= shown, `the reload cut ${shown} shown rows back to ${graph?.rows}`);
        assert.equal(graph?.keep, true, 'the quiet reload does not ask the page to keep its place');
      } finally {
        await config.update('initialPageSize', undefined, vscode.ConfigurationTarget.Global);
        try { git('branch', '-D', 'it-syn-002-keep'); } catch { /* not made */ }
      }
    });
  });
});
