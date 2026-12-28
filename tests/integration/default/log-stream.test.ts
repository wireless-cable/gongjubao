import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readlinkSync } from 'node:fs';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, write, giveBackViews, showStub } from '../support/harness';

/**
 * M3 — the Log reads its pages from one parked `git log`.
 *
 * @covers REQ-LOG-009
 *
 * Each page used to be its own walk with `--skip`. Now the first page starts one process that
 * reads a page ahead and parks; later pages are taken from it, and anything it cannot serve —
 * an idle timeout, a killed process — comes from `--skip`, which REQ-LOG-009's one order makes
 * identical. Twelve commits at two rows a page keep every case small.
 */
const configuration = () => vscode.workspace.getConfiguration('gongjubao.log');

/** A webview that records what the extension posts to it. */
const stubView = () => {
  const posted: Record<string, unknown>[] = [];
  const disposed = new vscode.EventEmitter<void>();
  return {
    posted,
    disposed,
    view: {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self',
        asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: Record<string, unknown>) => { posted.push(message); return Promise.resolve(true); },
      },
      onDidChangeVisibility: new vscode.EventEmitter<void>().event,
      onDidDispose: disposed.event,
      show: () => undefined,
    },
  };
};

/** This host's `git log` children in the scratch repository (other worktrees run their own). */
const liveLogs = (): number[] => {
  let out = '';
  try {
    out = execFileSync('pgrep', ['-f', 'git .*log'], { encoding: 'utf8' });
  } catch {
    return [];
  }
  return out.split('\n').filter(Boolean).map(Number).filter((pid) => {
    try {
      return readlinkSync(`/proc/${pid}/cwd`) === root();
    } catch {
      return false;
    }
  });
};

/** The rows on screen: the last full drawing and the pages appended to it. */
const rowsOf = (posted: readonly Record<string, unknown>[]) => {
  const drawn = posted.filter((message) => message.kind === 'graph' || message.kind === 'appendGraph');
  let last = -1;
  drawn.forEach((message, index) => { if (message.kind === 'graph') last = index; });
  return drawn.slice(Math.max(0, last)).flatMap((message) => message.rows as unknown[]);
};

async function pages(count: number): Promise<void> {
  const extension = await api();
  await extension.graph.reload();
  for (let i = 1; i < count; i++) await extension.graph.receive({ kind: 'requestMore', after: null });
}

describe('IT-LOG-009 — the Log\'s pages from one parked process', function () {
  after(giveBackViews);
  this.timeout(120_000);

  before(async () => {
    await reset();
    for (let i = 0; i < 12; i++) {
      write(`stream-${i}.txt`, `${i}\n`);
      git('add', '-A');
      git('commit', '-q', '--no-gpg-sign', '-m', `stream ${i}`);
    }
    // A side branch of 3 000 empty commits: more output than a pipe holds, so the stream is
    // still running — parked — after the first page instead of having finished.
    const marks = Array.from({ length: 3000 }, (_, i) => [
      'commit refs/heads/stream-history', `mark :${i + 1}`,
      `committer Fixture <f@example.com> ${1_600_000_000 + i} +0000`,
      'data 6', `bulk ${String(i % 10)}`, ...(i === 0 ? [] : [`from :${i}`]), '',
    ].join('\n')).join('\n');
    execFileSync('git', ['fast-import', '--quiet'], { cwd: root(), input: `${marks}\n` });
    await configuration().update('initialPageSize', 2, vscode.ConfigurationTarget.Global);
    await (await api()).repositories.rescan();
  });

  after(async () => {
    git('branch', '-D', 'stream-history');
    const extension = await api();
    extension.graph.streamIdleMs = 60_000;
    await configuration().update('initialPageSize', undefined, vscode.ConfigurationTarget.Global);
    await reset();
  });

  it('draws five pages exactly as the --skip route draws them', async () => {
    const extension = await api();
    const skips: string[] = [];
    const watching = extension.repositories.git.observe(({ args }) => {
      const skip = args.find((arg) => arg.startsWith('--skip='));
      if (skip && args.includes('log')) skips.push(skip);
    });
    try {
      const streamed = stubView();
      showStub(extension.graph, streamed.view);
      extension.graph.streamIdleMs = 60_000;
      await pages(5);
      assert.deepEqual(skips, [], 'the streamed pages asked git for no --skip page');

      // An idle timeout of zero ends the stream after the first page: the rest are --skip.
      const paged = stubView();
      showStub(extension.graph, paged.view);
      extension.graph.streamIdleMs = 0;
      await pages(5);
      assert.ok(skips.length >= 4, `the control: the paged run took ${skips.length} --skip pages`);

      assert.equal(rowsOf(streamed.posted).length, 10);
      assert.deepEqual(rowsOf(streamed.posted), rowsOf(paged.posted));
    } finally {
      watching.dispose();
      extension.graph.streamIdleMs = 60_000;
    }
  });

  it('leaves no git log running after a filter change, a ref change, an idle minute or disposal', async () => {
    const extension = await api();
    const stub = stubView();
    showStub(extension.graph, stub.view);
    extension.graph.streamIdleMs = 60_000;

    await pages(1);
    const parked = liveLogs();
    assert.equal(parked.length, 1, `the control: one parked stream after the first page (saw ${parked.length})`);

    // A filter change reloads, and the old stream goes with it.
    try {
      await extension.graph.receive({ kind: 'setFilterText', text: 'stream', regex: false, matchCase: false });
      await waitFor(() => !liveLogs().includes(parked[0]!), 'the stream to end on a filter change');
    } finally {
      await extension.graph.receive({ kind: 'resetFilters' });
    }

    // A ref change the drawing did not see reloads too.
    const before = liveLogs();
    git('branch', 'stream-moved');
    await waitFor(() => before.every((pid) => !liveLogs().includes(pid)), 'the stream to end on a ref change', 15_000);
    git('branch', '-D', 'stream-moved');

    // Idle: a stream nobody reads from ends by itself.
    extension.graph.streamIdleMs = 50;
    await pages(1);
    await waitFor(() => liveLogs().length === 0, 'the idle stream to end', 10_000);

    // Disposal.
    extension.graph.streamIdleMs = 60_000;
    await pages(1);
    assert.ok(liveLogs().length >= 1);
    stub.disposed.fire();
    await waitFor(() => liveLogs().length === 0, 'the stream to end with the view', 10_000);
  });

  it('carries on from --skip when the process is killed, without a lost or repeated row', async () => {
    const extension = await api();
    const stub = stubView();
    showStub(extension.graph, stub.view);
    extension.graph.streamIdleMs = 60_000;
    await pages(2);
    const [pid] = liveLogs();
    assert.ok(pid, 'the control: a parked stream to kill');
    process.kill(pid, 'SIGKILL');
    await waitFor(() => !liveLogs().includes(pid), 'the stream to die');
    for (let i = 0; i < 4; i++) await extension.graph.receive({ kind: 'requestMore', after: null });

    const hashes = (rowsOf(stub.posted) as { hash: string }[]).map((row) => row.hash);
    const order = git('log', '--date-order', '--all', '--format=%H').split('\n').filter(Boolean);
    assert.deepEqual(hashes, order.slice(0, hashes.length), 'the rows are the log, in order, none lost or repeated');
    assert.ok(hashes.length >= 12, `the scroll reached ${hashes.length} rows`);
  });
});
