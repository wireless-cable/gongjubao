import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readlinkSync } from 'node:fs';
import * as vscode from 'vscode';
import { api, waitFor, giveBackViews, showStub } from '../support/harness';

/**
 * M14 — a multi-root Log reads its pages from one parked `git log` per repository.
 *
 * @covers REQ-TW-021
 *
 * Each page used to ask every repository for its first skip + limit commits and merge them
 * (~1.1 s of walk setup per repository per page on `large`). Now the first page starts one
 * stream per repository (up to eight), and later pages are merged head by head from them —
 * the same merge as the paged route, so the rows are identical. Each repository gets a side
 * branch of 3 000 commits whose dates interleave with the others', so the streams park and the
 * merge really alternates.
 */
const configuration = () => vscode.workspace.getConfiguration('gongjubao.log');
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });

const stubView = () => {
  const posted: Record<string, unknown>[] = [];
  return {
    posted,
    view: {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self',
        asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: Record<string, unknown>) => { posted.push(message); return Promise.resolve(true); },
      },
      onDidChangeVisibility: new vscode.EventEmitter<void>().event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    },
  };
};

const rowsOf = (posted: readonly Record<string, unknown>[]) => {
  const drawn = posted.filter((message) => message.kind === 'graph' || message.kind === 'appendGraph');
  let last = -1;
  drawn.forEach((message, index) => { if (message.kind === 'graph') last = index; });
  return drawn.slice(Math.max(0, last)).flatMap((message) => message.rows as unknown[]);
};

/** This host's `git log` children in these roots, with their argv. */
const gitLogs = (roots: readonly string[]): { pid: number; argv: string[] }[] => {
  let out = '';
  try {
    out = execFileSync('pgrep', ['-f', 'git .*log'], { encoding: 'utf8' });
  } catch {
    return [];
  }
  return out.split('\n').filter(Boolean).map(Number).flatMap((pid) => {
    try {
      if (!roots.includes(readlinkSync(`/proc/${pid}/cwd`))) return [];
      return [{ pid, argv: readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').filter(Boolean) }];
    } catch {
      return [];
    }
  });
};

/**
 * The page streams among them: `--decorate=full`, as the walk filter below counts page reads. A second page load is
 * one too, so it still fails the count. A fourth `git log` failed IT-TW-021 once in three multiRoot runs and not in
 * ten more; its argv was not captured, so the message now names every `git log` child.
 */
const liveLogs = (roots: readonly string[]): number[] =>
  gitLogs(roots).filter((each) => each.argv.includes('--decorate=full')).map((each) => each.pid);

describe('IT-TW-021 — the multi-root Log\'s pages from parked processes', function () {
  after(giveBackViews);
  this.timeout(180_000);
  let roots: string[] = [];

  before(async () => {
    const { scope, repositories } = await api();
    scope.clear();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'three repositories');
    roots = repositories.all.map((repository) => repository.root);
    roots.forEach((root, r) => {
      const marks = Array.from({ length: 3000 }, (_, i) => {
        const when = `${2_000_000_000 + i * 3 + r} +0000`;
        return [
          'commit refs/heads/m14-history', `mark :${i + 1}`,
          `author Fixture <f@example.com> ${when}`, `committer Fixture <f@example.com> ${when}`,
          'data 4', `m${r}-${i % 10}`, ...(i === 0 ? [] : [`from :${i}`]), '',
        ].join('\n');
      }).join('\n');
      execFileSync('git', ['fast-import', '--quiet'], { cwd: root, input: `${marks}\n` });
    });
    await configuration().update('initialPageSize', 2, vscode.ConfigurationTarget.Global);
    await repositories.rescan();
  });

  after(async () => {
    for (const root of roots) git(root, 'branch', '-D', 'm14-history');
    const extension = await api();
    extension.graph.streaming = true;
    extension.graph.streamIdleMs = 60_000;
    await configuration().update('initialPageSize', undefined, vscode.ConfigurationTarget.Global);
    await extension.repositories.rescan();
  });

  async function pages(count: number): Promise<void> {
    const extension = await api();
    await extension.graph.reload();
    for (let i = 1; i < count; i++) await extension.graph.receive({ kind: 'requestMore', after: null });
  }

  it('draws five pages exactly as the paged route draws them, with no walk after the first', async () => {
    const extension = await api();
    const streamed = stubView();
    showStub(extension.graph, streamed.view);
    extension.graph.streaming = true;
    await extension.graph.reload();
    const walks: string[][] = [];
    // Only walks started from here on: observers hear of a run when it ends, and a walk the first
    // page started (or a stream it ended) can end later on a loaded machine (IT-TW-021's flake).
    // And only page reads (`--decorate=full`): the commit index's `log --stdin` and a signature
    // lookup run on their own clock and read no page (mrflake, the note on IT-TW-021).
    const started = Date.now();
    const watching = extension.repositories.git.observe(({ args, durationMs }) => {
      if (args.includes('log') && args.includes('--decorate=full') && Date.now() - durationMs >= started) walks.push([...args]);
    });
    try {
      for (let i = 1; i < 5; i++) await extension.graph.receive({ kind: 'requestMore', after: null });
      assert.deepEqual(walks, [], 'pages two to five finished no git log of their own');
    } finally {
      watching.dispose();
    }
    // The streams are parked, one per repository.
    assert.equal(liveLogs(roots).length, 3, `one parked stream per repository: ${JSON.stringify(gitLogs(roots))}`);

    const paged = stubView();
    showStub(extension.graph, paged.view);
    extension.graph.streaming = false;
    await pages(5);
    extension.graph.streaming = true;

    const rows = rowsOf(streamed.posted) as { hash: string; subject: string }[];
    assert.equal(rows.length, 10);
    assert.deepEqual(rows, rowsOf(paged.posted));
    // The control that the merge alternates: the ten newest rows come from all three side branches.
    assert.deepEqual(new Set(rows.map((row) => row.subject.slice(0, 2))), new Set(['m0', 'm1', 'm2']));
  });

  it('ends every repository\'s stream on a reload', async () => {
    const extension = await api();
    showStub(extension.graph, stubView().view);
    extension.graph.streaming = true;
    await pages(2);
    const parked = liveLogs(roots);
    assert.equal(parked.length, 3, `the control: three parked streams (saw ${parked.length})`);
    extension.graph.streaming = false;
    await extension.graph.reload();
    await waitFor(() => parked.every((pid) => !liveLogs(roots).includes(pid)), 'every stream to end on the reload');
    extension.graph.streaming = true;
  });
});
