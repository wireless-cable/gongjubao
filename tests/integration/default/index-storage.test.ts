import * as assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, waitFor } from '../support/harness';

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
 * IT-LOG-101 — an index written before M4 still loads.
 *
 * @covers REQ-LOG-101
 *
 * M4 kept the file format: a header line, then one JSON record per line. The only change is
 * that a finished header carries a space before its closing brace, so the old header — no
 * space — must still read as complete. A header with no `complete` key at all reads as
 * unfinished; with unchanged tips the next build resumes after every record it holds and
 * finishes at once, and with changed tips it rebuilds.
 */
describe('IT-LOG-101 — an index written by the previous build loads', function () {
  this.timeout(60_000);

  it('reads the old header as complete and answers from it', async () => {
    const extension = await api();
    const repository = extension.repositories.all[0]!;
    await reset();
    await extension.index.discard(repository);
    const tips = git('for-each-ref', '--format=%(objectname)').split('\n').map((line) => line.trim()).filter(Boolean).sort();
    const hashes = git('rev-list', '--all').split('\n').filter(Boolean);
    const records = hashes.map((hash) => JSON.stringify({ hash, author: 'a', authorEmail: 'a@a', message: 'm', paths: [] }));
    mkdirSync(extension.index.directory.fsPath, { recursive: true });
    const file = join(extension.index.directory.fsPath, `${Buffer.from(repository.root).toString('base64url')}.index`);
    writeFileSync(file, `${JSON.stringify({ tips, complete: true })}\n${records.join('\n')}\n`);

    assert.equal(await extension.index.isBuilt(repository), true, 'the pre-M4 header reads as complete');
    // And a build sees nothing to do: the file is left exactly as written.
    const before = readFileSync(file, 'utf8');
    await extension.index.build(repository);
    assert.equal(readFileSync(file, 'utf8'), before);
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
