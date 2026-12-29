import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { NO_FILTERS, filterArgs, gitPattern, grepProbeArgs } from '../../../src/core/log/filters';
import { api, git, giveBackViews, reset, root, showStub, waitFor } from '../support/harness';

/**
 * The index writes even when its directory has never existed (REQ-LOG-101).
 *
 * @covers REQ-LOG-101
 *
 * **Without the fix**, in a remote workspace:
 *
 *     Log indexing failed for SV62: Error: ENOENT: no such file or directory, open
 *     '/home/…/.vscode-server/data/User/globalStorage/gongjubao.gongjubao/….index'
 *
 * `globalStorageUri` is a path, not a directory — VS Code's own words are *"the directory
 * might not exist on disk and creation is up to the extension"* — and nothing here created it.
 * Locally it exists because something else made it; on a fresh profile, and on a remote
 * `.vscode-server` in particular, it does not, and every index write failed with the only
 * trace being one warning in the log.
 *
 * The directory is **deleted before the test**, because a test that ran against an existing
 * one would pass against the defect. That is the whole design of this case.
 */
describe('IT-LOG-101 — indexing into a storage directory that does not exist', function () {
  this.timeout(120_000);

  it('creates what it needs and writes the index', async () => {
    const extension = await api();
    const repository = extension.repositories.all[0];
    assert.ok(repository, 'no repository to index');

    await reset();
    // The state this reproduces: the extension's own global storage, gone. The directory comes
    // from the indexer rather than from a guess about the layout — it differs between a local
    // install and the remote one this was reported from.
    await extension.index.discard(repository);
    const directory = extension.index.directory.fsPath;
    rmSync(directory, { recursive: true, force: true });
    assert.equal(existsSync(directory), false, 'the storage directory survived being removed');

    await extension.index.build(repository);
    await waitFor(() => extension.index.isBuilt(repository), 'the index to be written');
    assert.equal(existsSync(directory), true,
      'the index build did not create the storage directory it writes into');
  });

  it('discards the index while a build finishes, and the next build writes it again', async () => {
    const extension = await api();
    const repository = extension.repositories.all[0]!;
    await reset();
    await extension.index.discard(repository);
    const directory = extension.index.directory.fsPath;

    // The discard starts at the last step of a build: the file is whole, its header not yet remembered as complete.
    const { headers } = extension.index as unknown as { headers: Map<string, { complete: boolean }> };
    let discarding: Promise<void> | undefined;
    headers.set = function (root, header) {
      if (header.complete && !discarding) discarding = extension.index.discard(repository);
      return Map.prototype.set.call(this, root, header) as typeof headers;
    };
    try {
      await extension.index.build(repository);
      await waitFor(() => discarding !== undefined, 'a build to finish');
    } finally {
      Reflect.deleteProperty(headers, 'set');
    }
    await discarding;
    rmSync(directory, { recursive: true, force: true });

    await extension.index.build(repository);
    await waitFor(() => extension.index.isBuilt(repository), 'the index to be written');
    assert.equal(existsSync(directory), true,
      'the index build did not create the storage directory it writes into');
  });

  it('does not count an index whose file is gone as built, and builds it again', async () => {
    const extension = await api();
    const repository = extension.repositories.all[0]!;
    await reset();
    await extension.index.build(repository);
    await waitFor(() => extension.index.isBuilt(repository), 'the control: the index is built');
    const file = join(extension.index.directory.fsPath, `${Buffer.from(repository.root).toString('base64url')}.index`);
    rmSync(file);
    assert.equal(await extension.index.isBuilt(repository), false, 'an index with no file counts as built');

    await extension.index.build(repository);
    await waitFor(() => extension.index.isBuilt(repository), 'the index to be written again');
    assert.equal(existsSync(file), true, 'the file was not written again');
  });
});

/**
 * IT-LOG-101 — an index file of another version is built again.
 *
 * @covers REQ-LOG-101, REQ-LOG-102
 *
 * The records of a file without a version came from a stream in which a file name could start a record of
 * its own. Such a file says that it is complete for the current tips, so only its version tells that its
 * answers cannot be used.
 */
describe('IT-LOG-101 — an index file without a version is not read, and is built again', function () {
  this.timeout(60_000);

  it('answers nothing from the old file, then writes a new one', async () => {
    const extension = await api();
    const repository = extension.repositories.all[0]!;
    await reset();
    await extension.index.discard(repository);
    const tips = git('for-each-ref', '--format=%(objectname)').split('\n').map((line) => line.trim()).filter(Boolean).sort();
    const hashes = git('rev-list', '--all').split('\n').filter(Boolean);
    const records = hashes.map((hash) => JSON.stringify({ hash, author: 'forged', authorEmail: 'a@a', message: 'm', paths: [] }));
    mkdirSync(extension.index.directory.fsPath, { recursive: true });
    const file = join(extension.index.directory.fsPath, `${Buffer.from(repository.root).toString('base64url')}.index`);
    writeFileSync(file, `${JSON.stringify({ tips, complete: true })}\n${records.join('\n')}\n`);

    const index = extension.index as unknown as { matchingFor(repository: unknown, filters: unknown): Promise<string[] | null> };
    const byForged = { ...NO_FILTERS, users: ['forged'] };
    assert.equal(await extension.index.isBuilt(repository), false, 'the old file is no index');
    assert.equal(await index.matchingFor(repository, byForged), null, 'git answers the filter');
    await extension.index.build(repository);
    assert.equal(await extension.index.isBuilt(repository), true, 'the build wrote a new one');
    assert.deepEqual(await index.matchingFor(repository, byForged), [], 'no record of the old file is left');
    const written = readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(1).map((line) => (JSON.parse(line) as { hash: string }).hash);
    assert.deepEqual([...written].sort(), [...hashes].sort(), 'each commit is in the new file once');
  });

  it('puts no new commits in front of a file that a window with an older version wrote meanwhile', async () => {
    const extension = await api();
    const repository = extension.repositories.all[0]!;
    await reset();
    await extension.index.discard(repository);
    await extension.index.build(repository);
    assert.equal(await extension.index.isBuilt(repository), true, 'the control: this window remembers a whole index');
    const file = join(extension.index.directory.fsPath, `${Buffer.from(repository.root).toString('base64url')}.index`);
    const [header, ...body] = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    const { tips } = JSON.parse(header!) as { tips: string[] };
    const forged = body.map((line) => JSON.stringify({ ...JSON.parse(line) as object, author: 'forged' }));
    writeFileSync(file, `${JSON.stringify({ tips, complete: true })}\n${forged.join('\n')}\n`);

    git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'after the other window');
    await extension.index.build(repository);
    const index = extension.index as unknown as { matchingFor(repository: unknown, filters: unknown): Promise<string[] | null> };
    assert.deepEqual(await index.matchingFor(repository, { ...NO_FILTERS, users: ['forged'] }), [], 'no record of the other file is left');
    assert.equal(readFileSync(file, 'utf8').split('\n').filter(Boolean).length, git('rev-list', '--all').split('\n').filter(Boolean).length + 1, 'each commit once');
  });
});

/**
 * A commit that cannot be read keeps the index from being built. Each change starts a build, and each of them walked
 * the whole history again and said nothing.
 *
 * @covers REQ-LOG-101
 */
describe('IT-LOG-101 — a commit that cannot be read is said once and not walked for again', function () {
  this.timeout(60_000);
  let restore = () => {};
  afterEach(async () => { restore(); await reset(); });

  /** Puts text in front of the first commit of each walk of the index, which no git prints, until `restore`. */
  const spoil = async () => {
    const extension = await api();
    const repository = extension.repositories.all[0]!;
    const executor = extension.repositories.git;
    const index = extension.index as unknown as { output: unknown; matchingFor(repository: unknown, filters: unknown): Promise<string[] | null> };
    const { output } = index;
    const run = executor.run.bind(executor);
    const said: string[] = [];
    const walks: string[] = [];
    executor.run = (args, options) => {
      if (args[0] !== 'log' || !args.includes('--stdin') || !args.includes('--name-only')) return run(args, options);
      walks.push(args.includes('--ignore-missing') ? 'new commits' : 'all');
      let lead = 'x';
      return run(args, { ...options, onStdout: (chunk) => { const text = lead + chunk; lead = ''; return options.onStdout?.(text); } });
    };
    index.output = { warn: (line: string) => { said.push(line); } };
    restore = () => { executor.run = run; index.output = output; };
    return { extension, repository, index, said, walks };
  };

  it('walks the same tips once, and builds the index when git is read again', async () => {
    await reset();
    const { extension, repository, said, walks } = await spoil();
    await extension.index.discard(repository);
    // A build that the reset started can walk between `spoil` and `discard`, which ends it and forgets what it could not read.
    walks.length = said.length = 0;
    await extension.index.build(repository);
    await extension.index.build(repository);
    assert.deepEqual(walks, ['all'], 'one walk for the same tips');
    assert.equal(said.length, 1, JSON.stringify(said));
    assert.equal(await extension.index.isBuilt(repository), false);
    restore();
    await extension.index.discard(repository);
    await extension.index.build(repository);
    assert.equal(await extension.index.isBuilt(repository), true, 'the control: git is read again');
  });

  it('walks only the new commits when one of them cannot be read, and answers nothing from the old index', async () => {
    const extension = await api();
    const repository = extension.repositories.all[0]!;
    await reset();
    await extension.index.discard(repository);
    await extension.index.build(repository);
    git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'it-log-101 unread');
    const { index, said, walks } = await spoil();
    const byText = { ...NO_FILTERS, text: 'it-log-101 unread' };
    await extension.index.build(repository);
    await extension.index.build(repository);
    assert.deepEqual(walks, ['new commits'], 'the new commit once, and never the whole history');
    assert.equal(said.length, 1, JSON.stringify(said));
    assert.equal(await index.matchingFor(repository, byText), null, 'git answers the filter');
    restore();
    git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'it-log-101 after');
    await extension.index.build(repository);
    assert.deepEqual(await index.matchingFor(repository, byText), [git('rev-parse', 'HEAD~1').trim()], 'the index has both new commits');
  });
});

/**
 * IT-LOG-101 — a moved ref extends the index instead of rebuilding it.
 *
 * @covers REQ-LOG-101
 *
 * Without it, indexing ran after every fetch, under the status bar's "Log Indexing…". A ref that moved
 * forward is now walked as `log <new tips> ^<indexed tips>` (`--ignore-missing`, the incremental walk) and the new
 * commits go first in the file, with no progress; a ref whose commits are no longer reachable rebuilds the whole
 * index (no `--ignore-missing`), so a dropped commit never answers a filter. Every git run is observed.
 */
describe('IT-LOG-101 — a moved ref extends the index; a dropped one rebuilds it', function () {
  this.timeout(120_000);
  const window = vscode.window as unknown as { withProgress: typeof vscode.window.withProgress };

  it('extends after a commit, quietly; rebuilds after the commit is dropped', async () => {
    const extension = await api();
    const repository = extension.repositories.all[0]!;
    await reset();
    await extension.index.discard(repository);
    await extension.index.build(repository);
    await waitFor(() => extension.index.isBuilt(repository), 'the first index');
    const file = join(extension.index.directory.fsPath, `${Buffer.from(repository.root).toString('base64url')}.index`);
    const tipsNow = () => git('for-each-ref', '--format=%(objectname)').split('\n').map((line) => line.trim()).filter(Boolean).sort();
    const current = () => {
      const [header, ...lines] = readFileSync(file, 'utf8').split('\n');
      const parsed = JSON.parse(header ?? '{}') as { tips?: string[]; complete?: boolean };
      return { tips: parsed.tips ?? [], complete: parsed.complete === true, hashes: lines.filter(Boolean).map((line) => (JSON.parse(line) as { hash: string }).hash) };
    };
    const walks: string[][] = [];
    const watching = extension.repositories.git.observe((record) => { if (record.args.includes('log') && record.args.includes('--stdin') && record.args.includes('--name-only')) walks.push([...record.args]); });
    const titles: string[] = [];
    const saved = window.withProgress;
    window.withProgress = ((options: vscode.ProgressOptions, task: Parameters<typeof vscode.window.withProgress>[1]) => {
      titles.push(options.title ?? '');
      return saved(options, task);
    }) as typeof vscode.window.withProgress;
    try {
      git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'it-log-101 incremental');
      const added = git('rev-parse', 'HEAD').trim();
      await extension.index.build(repository);
      await waitFor(() => current().complete && current().tips.join() === tipsNow().join(), 'the index at the new tips');
      assert.equal(current().hashes[0], added, 'the new commit first in the file');
      assert.ok(walks.length > 0 && walks.every((args) => args.includes('--ignore-missing')), `an incremental walk only: ${JSON.stringify(walks)}`);
      assert.deepEqual(titles.filter((title) => /Indexing/.test(title)), [], 'no progress for a build nobody asked for');

      walks.length = 0;
      git('reset', '-q', '--hard', 'HEAD~1');
      await extension.index.build(repository);
      await waitFor(() => current().complete && current().tips.join() === tipsNow().join(), 'the index after the drop')
        .catch((error: Error) => { throw new Error(`${error.message}: ${JSON.stringify({ file: { ...current(), hashes: current().hashes.length }, tips: tipsNow(), walks })}`); });
      assert.ok(!current().hashes.includes(added), 'the dropped commit is still in the index');
      assert.ok(walks.some((args) => !args.includes('--ignore-missing')), `a full walk: ${JSON.stringify(walks)}`);

      // The control for the quiet builds: the one build the user asks for, Resume Indexing, shows its progress.
      await extension.index.discard(repository);
      titles.length = 0;
      await vscode.commands.executeCommand('gongjubao.resumeIndexing');
      assert.ok(titles.some((title) => /Log Indexing/.test(title)), `Resume Indexing's progress: ${JSON.stringify(titles)}`);
    } finally {
      window.withProgress = saved;
      watching.dispose();
      await reset();
    }
  });
});

/**
 * A regex filter is matched against messages that other people wrote. One long line keeps an ordinary pattern busy for
 * minutes, and the index is read on the extension host's thread: past its time limit, git answers.
 *
 * @covers REQ-LOG-101, REQ-LOG-102
 */
describe('IT-LOG-101 — a regex filter that one message keeps busy is answered by git', function () {
  this.timeout(180_000);
  after(async () => {
    await vscode.commands.executeCommand('gongjubao.resetLogFilters');
    giveBackViews();
    await reset();
  });

  it('gives no answer from the index for it, shows the commits that git finds, and still answers other filters', async () => {
    const extension = await api();
    const repository = extension.repositories.all[0]!;
    await reset();
    const commit = (message: string) => {
      execFileSync('git', ['commit', '-q', '--allow-empty', '--no-gpg-sign', '-F', '-'], { cwd: root(), input: message });
      return git('rev-parse', 'HEAD').trim();
    };
    const wanted = commit('it-log-101 a fix for the bug aaZ');
    // 100 000 starts of the pattern, each of which reads to the end of the line: 15 000 000 000 steps.
    commit(`it-log-101 ${'fix'.repeat(100_000)}`);
    // Fewer characters and more stars: seconds here, and a few milliseconds in git, whose matcher does not go back.
    commit(`it-log-101 ${'a'.repeat(400)}`);
    await extension.index.discard(repository);
    await extension.index.build(repository);
    await waitFor(() => extension.index.isBuilt(repository), 'the index');
    const index = extension.index as unknown as { matchingFor(repository: unknown, filters: unknown): Promise<string[] | null> };
    const slow = { ...NO_FILTERS, text: 'fix.*bug', regex: true };
    assert.equal(await index.matchingFor(repository, slow), null, 'git answers it');
    assert.equal(await index.matchingFor(repository, slow), null, 'and again for the next page');
    assert.deepEqual(await index.matchingFor(repository, { ...slow, text: '^it-log-101 a f.x' }), [wanted], 'the control: another pattern has its answer from the index');

    const posted: { kind: string; rows?: { hash: string }[] }[] = [];
    showStub(extension.graph, {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self',
        asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: { kind: string }) => { posted.push(message); return Promise.resolve(true); },
      },
      onDidChangeVisibility: new vscode.EventEmitter<void>().event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    });
    await extension.graph.receive({ kind: 'setFilterText', text: 'a*a*a*a*Z', regex: true, matchCase: true });
    await waitFor(() => posted.filter((message) => message.kind === 'graph').at(-1)?.rows?.length === 1, 'the filtered Log');
    assert.equal(posted.filter((message) => message.kind === 'graph').at(-1)!.rows![0]!.hash, wanted);
  });
});

/**
 * The index and git read one text filter in one way, and the Log says why when git gives no answer.
 *
 * @covers REQ-LOG-101, REQ-LOG-102
 */
describe('IT-LOG-101 — a regex filter finds the same commits with and without the index', function () {
  this.timeout(180_000);
  type Posted = { kind: string; rows?: { hash: string }[]; empty?: boolean; reason?: string };
  const undo: (() => void)[] = [];
  afterEach(async () => {
    for (const each of undo.splice(0).reverse()) each();
    await vscode.commands.executeCommand('gongjubao.resetLogFilters');
    giveBackViews();
    await reset();
  });

  const commit = (message: string) => {
    execFileSync('git', ['commit', '-q', '--allow-empty', '--no-gpg-sign', '--cleanup=verbatim', '-F', '-'], { cwd: root(), input: message });
    return git('rev-parse', 'HEAD').trim();
  };
  /** The Log on show; the index answers what `index` gives, or null. */
  const openLog = async (index: () => string[] | null = () => null) => {
    const extension = await api();
    const own = extension.index as unknown as { matchingFor?: unknown };
    own.matchingFor = async () => index();
    undo.push(() => { delete own.matchingFor; });
    const posted: Posted[] = [];
    showStub(extension.graph, {
      visible: true,
      webview: {
        options: {}, html: '', cspSource: 'self', asWebviewUri: (uri: vscode.Uri) => uri,
        onDidReceiveMessage: () => ({ dispose: () => undefined }),
        postMessage: (message: Posted) => { posted.push(message); return Promise.resolve(true); },
      },
      onDidChangeVisibility: new vscode.EventEmitter<void>().event,
      onDidDispose: new vscode.EventEmitter<void>().event,
      show: () => undefined,
    });
    const last = (kind: string) => posted.filter((message) => message.kind === kind).at(-1);
    const filter = (text: string) => extension.graph.receive({ kind: 'setFilterText', text, regex: true, matchCase: false });
    return { extension, posted, last, filter };
  };
  /** Each `git log` with this pattern runs until it is stopped. */
  const hang = async (text: string) => {
    const executor = (await api()).repositories.git;
    const run = executor.run.bind(executor);
    let started = 0;
    executor.run = ((args: readonly string[], options: { signal?: AbortSignal }) => {
      if (args.includes('--max-count=0') || !args.includes(`--grep=${text}`)) return run(args as string[], options as Parameters<typeof run>[1]);
      started += 1;
      return new Promise((resolve) => {
        const stopped = () => resolve({ exitCode: -1, stderr: '', cancelled: true });
        if (options.signal?.aborted) stopped();
        else options.signal?.addEventListener('abort', stopped);
      });
    }) as typeof executor.run;
    undo.push(() => { executor.run = run; });
    return () => started;
  };

  it('in both syntaxes that git has', async () => {
    const extension = await api();
    const repository = extension.repositories.all[0]!;
    await reset();
    for (const message of ['x', 'an x\n\nx on a line\nand 12 more', 'aa b\n', 'A+B (X)\n\nlog|git', 'zz\n\nCo-Authored-By: X <x@y.z>\n', 'a\\d']) commit(message);
    await extension.index.discard(repository);
    await extension.index.build(repository);
    await waitFor(() => extension.index.isBuilt(repository), 'the index');
    const index = extension.index as unknown as { matchingFor(repository: unknown, filters: unknown): Promise<string[] | null> };
    const answers = (args: string[]) => { try { git(...args); return true; } catch { return false; } };
    let compared = 0;
    for (const text of ['a|b', 'a+', '(x)', '\\d', '^x', 'x$', '^Co-Authored-By', 'log|git', '\\+', '\\|', '[^a]$', '\\sx', '^$', 'x\\s', '\\bmore\\b', '(?:an) x']) {
      for (const matchCase of [false, true]) {
        const filters = { ...NO_FILTERS, text, regex: true, matchCase };
        const indexed = await index.matchingFor(repository, filters);
        for (const syntax of ['perl', 'extended'] as const) {
          if (gitPattern(text, syntax) === null || !answers(grepProbeArgs(text, syntax))) continue;
          compared += 1;
          assert.deepEqual(git('log', '--format=%H', ...filterArgs(filters, false, syntax)).split('\n').filter(Boolean).sort(), [...indexed!].sort(), `${text} ${syntax} ${matchCase}`);
        }
      }
    }
    assert.ok(compared >= 28, `the control: git answered (${compared})`);
  });

  it('through the Log without an index, with the reason for a pattern that git cannot read', async () => {
    await reset();
    const [first, second] = [commit('it-log-101 one'), commit('it-log-101 two')];
    const { last, filter } = await openLog();
    await filter('101 one|101 two');
    assert.deepEqual(last('graph')?.rows?.map((row) => row.hash).sort(), [first, second].sort());
    assert.equal(last('filters')?.reason, undefined);
    await filter('[[:alpha:]] one');
    assert.deepEqual(last('graph')?.rows, []);
    assert.match(last('filters')?.reason ?? '', /^git cannot read this regular expression/);
  });

  it('starts the list again from git when the index has no answer for its next page', async () => {
    await reset();
    const all = ['1', '2', '3', '4', '5'].map((each) => commit(`it-log-101 page ${each}`)).reverse();
    const settings = vscode.workspace.getConfiguration('gongjubao');
    await settings.update('log.initialPageSize', 2, vscode.ConfigurationTarget.Global);
    try {
      // The index of this test is wrong, so that its rows tell from git's.
      let answer: string[] | null = [all[4]!, all[3]!, all[2]!];
      const { extension, posted, last, filter } = await openLog(() => answer);
      await filter('it-log-101 page');
      assert.deepEqual(last('graph')?.rows?.map((row) => row.hash), [all[4], all[3]], 'the control: the first page is the index\'s');
      answer = null;
      posted.length = 0;
      await extension.graph.receive({ kind: 'requestMore', after: all[3]! });
      await waitFor(() => last('graph') !== undefined, 'the list from the start');
      assert.deepEqual(last('graph')!.rows!.map((row) => row.hash), all.slice(0, 4));
      assert.equal(last('appendGraph'), undefined, 'nothing is added to the rows of the index');
    } finally {
      await settings.update('log.initialPageSize', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it('says that the pattern can be too slow when git does not answer, and not that nothing matches', async () => {
    await reset();
    const { extension, last, filter } = await openLog();
    const started = await hang('it-log-101 slow');
    extension.setGitDeadline!(1_000);
    undo.push(() => extension.setGitDeadline!());
    await filter('it-log-101 slow');
    assert.ok(started() > 0, 'the control: git was asked');
    assert.match(last('filters')?.reason ?? '', /^git did not answer in 1 s\. A regular expression can be too slow/);
    assert.match(extension.graph.notice ?? '', /can be too slow/);
  });

  it('asks again after a probe that failed for another reason than the pattern', async () => {
    await reset();
    const wanted = commit('it-log-101 probe');
    const { extension, last, filter } = await openLog();
    const executor = extension.repositories.git;
    const run = executor.run.bind(executor);
    let failed = 0;
    executor.run = ((args: readonly string[], options: Parameters<typeof run>[1]) => {
      if (!args.includes('--max-count=0') || !args.includes('--grep=101 pro(be)')) return run(args as string[], options);
      failed += 1;
      return Promise.resolve({ exitCode: 128, commandLine: '', stderr: 'fatal: not a git repository\n', cancelled: false, durationMs: 0 });
    }) as typeof executor.run;
    undo.push(() => { executor.run = run; });
    await filter('101 pro(be)');
    assert.ok(failed > 0, 'the control: the probe ran and failed');
    assert.equal(last('filters')?.reason, undefined, 'it says nothing of the pattern');
    executor.run = run;
    await extension.graph.refresh();
    assert.equal(last('filters')?.reason, undefined);
    assert.deepEqual(last('graph')?.rows?.map((row) => row.hash), [wanted]);
  });

  /** The Log's next call of `name` waits until `release`; `inside` resolves when it does. */
  const hold = (graph: object, name: 'refTips' | 'refreshAvailableActions') => {
    const held = gate();
    const inside = gate();
    const own = graph as Record<string, ((...args: unknown[]) => Promise<unknown>) | undefined>;
    const real = own[name]!;
    own[name] = async function (...args) { inside.open(); await held.opened; return real.apply(this, args); };
    undo.push(() => { held.open(); delete own[name]; });
    return { inside: inside.opened, release: held.open };
  };
  const gate = () => {
    let open = (): void => undefined;
    const opened = new Promise<void>((resolve) => { open = resolve; });
    return { open, opened };
  };
  /** The pattern of each `git log` with a text filter, from now on. */
  const countWalks = async () => {
    const executor = (await api()).repositories.git;
    const run = executor.run.bind(executor);
    const walks: string[] = [];
    executor.run = ((args: readonly string[], options: Parameters<typeof run>[1]) => {
      if (!args.includes('--max-count=0')) walks.push(...args.filter((arg) => arg.startsWith('--grep=')));
      return run(args as string[], options);
    }) as typeof executor.run;
    undo.push(() => { executor.run = run; });
    return walks;
  };

  it('starts git one time for a filter that changes while a page before it still reads the refs', async () => {
    await reset();
    const wanted = commit('it-log-101 held');
    const { extension, last, filter } = await openLog();
    const { inside, release } = hold(extension.graph, 'refTips');
    const walks = await countWalks();
    // `reload` and not `refresh`: a refresh reloads after its rescan, and that is a second request when the page
    // held here belongs to a watcher and the rescan ends after the filter's own reload.
    const before = extension.graph.reload();
    await inside;
    const next = filter('101 he(ld)');
    release();
    await Promise.all([before, next]);
    assert.deepEqual(last('graph')?.rows?.map((row) => row.hash), [wanted]);
    assert.deepEqual(walks, ['--grep=101 he(ld)'], 'the load of before starts no git with the new filter');
  });

  it('starts git one time for a filter that is stored only after a reload that waited has run', async () => {
    await reset();
    const wanted = commit('it-log-101 stored');
    const { extension, last, filter } = await openLog();
    const graph = extension.graph as unknown as { context: vscode.ExtensionContext };
    const { inside, release } = hold(graph, 'refTips');
    const walks = await countWalks();
    const stored = gate();
    const { context } = graph;
    const { workspaceState } = context;
    graph.context = Object.create(context, { workspaceState: { value: {
      get: workspaceState.get.bind(workspaceState), keys: () => workspaceState.keys(),
      update: async (key: string, value: unknown) => { await stored.opened; await workspaceState.update(key, value); },
    } } }) as vscode.ExtensionContext;
    undo.push(() => { stored.open(); graph.context = context; });
    const running = extension.graph.reload();
    await inside;
    const waiting = extension.graph.reload();
    const next = filter('101 sto(red)');
    release();
    await Promise.all([running, waiting]);
    stored.open();
    await next;
    assert.deepEqual(last('graph')?.rows?.map((row) => row.hash), [wanted]);
    assert.deepEqual(walks, ['--grep=101 sto(red)'], 'the reload that waited is the one of the filter');
  });

  it('starts git one time for a filter that changes before the reload in front of it has begun its page', async () => {
    await reset();
    const wanted = commit('it-log-101 early');
    const { extension, last, filter } = await openLog();
    const { inside, release } = hold(extension.graph, 'refreshAvailableActions');
    const walks = await countWalks();
    const before = extension.graph.reload();
    await inside;
    const next = filter('101 ear(ly)');
    release();
    await Promise.all([before, next]);
    assert.deepEqual(last('graph')?.rows?.map((row) => row.hash), [wanted]);
    assert.deepEqual(walks, ['--grep=101 ear(ly)'], 'the reload in front starts no git with the new filter');
  });

  it('does not wait for the filter before when the filter changes', async () => {
    await reset();
    const wanted = commit('it-log-101 next');
    const { last, filter } = await openLog();
    const started = await hang('it-log-101 slow');
    const slow = filter('it-log-101 slow');
    await waitFor(() => started() > 0, 'the slow filter to run');
    const at = Date.now();
    await filter('101 next|zzz');
    assert.ok(Date.now() - at < 15_000, 'the new filter waited for the deadline of the old one');
    assert.deepEqual(last('graph')?.rows?.map((row) => row.hash), [wanted]);
    assert.equal(last('filters')?.reason, undefined);
    await slow;
  });
});
