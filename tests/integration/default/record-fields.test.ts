import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { parseTags, tagListArgs } from '../../../src/core/branches/manage';
import { cleanupCandidates, cleanupListArgs, parseReflog, reflogArgs } from '../../../src/core/branches/remove';
import { recentBranches } from '../../../src/branches/popup';
import { NO_FILTERS } from '../../../src/core/log/filters';
import { commitLines, outgoingArgs, parseOutgoing } from '../../../src/core/sync/push';
import { droppedByRestoreArgs } from '../../../src/core/rewrite/recovery';
import type { GitExecutor } from '../../../src/git/executor';
import { skipBecause, api, git, reset, root, signedCommits, waitFor, write, giveBackViews, showStub } from '../support/harness';

/**
 * Text from a repository is never read as another value or another commit.
 *
 * @covers REQ-GIT-021
 *
 * git keeps the bytes U+001E and U+001F in a name, a subject, a file name, a file's lines and a
 * mergetag. Each case writes a commit whose text copies the form of a whole record with those bytes, and
 * reads what the view shows. The commits are written with `hash-object`, as `git commit` cleans some of
 * the bytes away. Each case has a commit beside it that shows the view was filled.
 */

type Posted = Record<string, unknown> & { kind: string };
interface Row { hash: string; subject: string; author: string; authorEmail: string; refs: { kind: string; name: string }[]; signature?: unknown }

const RS = '\u001e';
const US = '\u001f';
const DATE = '2026-01-01T00:00:00Z';

function commitObject(options: { parents: string[]; tree?: string; author?: string; email?: string; headers?: string; message: string }): string {
  const person = `${options.author ?? 'Mallory'} <${options.email ?? 'm@example.invalid'}> 1767225600 +0000`;
  const text = `tree ${options.tree ?? git('rev-parse', 'HEAD^{tree}').trim()}\n${options.parents.map((parent) => `parent ${parent}\n`).join('')}`
    + `author ${person}\ncommitter ${person}\n${options.headers ?? ''}\n${options.message}\n`;
  return execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: root(), input: text, encoding: 'utf8' }).trim();
}

const executorOf = async () => (await api()).repositories.git as unknown as GitExecutor;

function head(): string {
  return git('rev-parse', 'HEAD').trim();
}

/** `main` at `hash`, index and files too. */
function moveTo(hash: string): void {
  git('reset', '-q', '--hard', hash);
}

async function openLog(): Promise<Posted[]> {
  const extension = await api();
  const posted: Posted[] = [];
  showStub(extension.graph, {
    visible: true,
    webview: {
      options: {}, html: '', cspSource: 'self',
      asWebviewUri: (uri: vscode.Uri) => uri,
      onDidReceiveMessage: () => ({ dispose: () => undefined }),
      postMessage: (message: Posted) => { posted.push(message); return Promise.resolve(true); },
    },
    onDidChangeVisibility: new vscode.EventEmitter<void>().event,
    onDidDispose: new vscode.EventEmitter<void>().event,
    show: () => undefined,
  });
  await extension.graph.reload();
  return posted;
}

const rowsOf = (posted: Posted[]): Row[] => (posted.filter((message) => message.kind === 'graph').at(-1)?.rows ?? []) as Row[];

describe('IT-GIT-021 — text from a repository is never read as another value or another commit', function () {
  after(giveBackViews);
  this.timeout(120_000);
  let trusted = '';

  beforeEach(async () => {
    await reset();
    write('src/auth.ts', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'trusted work');
    trusted = head();
  });

  afterEach(async () => {
    await vscode.commands.executeCommand('gongjubao.resetLogFilters');
    try { git('config', '--unset', 'log.showSignature'); } catch { /* not set */ }
    await reset();
  });

  it('shows no signature in the details pane for a name that copies one', async () => {
    const author = ['Maintainer', 'maint@example.invalid', DATE, 'Maintainer', 'maint@example.invalid', DATE, 'G', 'maint@example.invalid', 'ABCDEF'].join(US);
    const forged = commitObject({ parents: [trusted], author, message: 'unsigned' });
    moveTo(forged);
    const posted = await openLog();
    await (await api()).graph.receive({ kind: 'requestDetails', hashes: [forged] });
    await waitFor(() => posted.some((message) => message.kind === 'details' && message.details !== null), 'the details');
    const details = posted.filter((message) => message.kind === 'details').at(-1)!.details as {
      hash: string; message: string; signature: unknown; author: { name: string; email: string }; committer: { name: string };
    };
    assert.equal(details.hash, forged);
    assert.equal(details.signature, null, 'an unsigned commit has no signature row');
    assert.equal(details.author.name, author, 'the whole name is the name');
    assert.equal(details.author.email, 'm@example.invalid');
    assert.equal(details.message, 'unsigned');
  });

  it('draws no ref chip for a name that copies one, and the verified filter leaves the commit out', async () => {
    const author = ['Maintainer', 'maint@example.invalid', 'Maintainer', 'maint@example.invalid', DATE, DATE, 'tag: refs/tags/v2.0', 'G', 'Release 2.0'].join(US);
    const forged = commitObject({ parents: [trusted], author, message: 'real subject' });
    moveTo(forged);
    const posted = await openLog();
    const row = rowsOf(posted).find((each) => each.hash === forged);
    assert.ok(row, 'the commit has a row');
    assert.deepEqual(row.refs.filter((ref) => ref.kind === 'tag'), [], 'no tag is on the commit');
    assert.ok(row.refs.some((ref) => ref.name === 'main'), 'the control: its real ref is');
    assert.equal(row.subject, 'real subject');
    assert.equal(row.author, author);

    await vscode.commands.executeCommand('gongjubao.filterBySignature', ['verified']);
    assert.ok(!rowsOf(posted).some((each) => each.hash === forged), 'an unsigned commit is not verified');
    await vscode.commands.executeCommand('gongjubao.filterBySignature', ['unverified']);
    assert.ok(rowsOf(posted).some((each) => each.hash === forged), 'the control: the other half of the filter has it');
  });

  it('reads a commit as it is when log.showSignature prints a mergetag in front of it', async () => {
    const tag = ['v1', trusted, 'Maintainer', 'maint@example.invalid', 'Maintainer', 'maint@example.invalid', DATE, DATE, 'tag: refs/tags/v2.0', 'G', 'Release'].join(US);
    const side = commitObject({ parents: [trusted], message: 'side' });
    const merge = commitObject({
      parents: [trusted, side], message: 'the merge',
      headers: `mergetag object ${side}\n type commit\n tag ${tag}\n tagger T <t@example.invalid> 1767225600 +0000\n \n text\n`,
    });
    moveTo(merge);
    git('config', 'log.showSignature', 'true');
    assert.ok(git('log', '-1', '--format=%H').startsWith('merged tag'), 'the control: git prints the tag name before the hash');
    const posted = await openLog();
    const row = rowsOf(posted)[0]!;
    assert.equal(row.hash, merge, 'the row has the hash of its commit');
    assert.equal(row.subject, 'the merge');
    assert.deepEqual(row.refs.filter((ref) => ref.kind === 'tag'), []);
  });

  it('leaves out a commit that it cannot read, says so, and still loads the next page', async () => {
    const extension = await api();
    for (const name of ['two', 'three', 'four']) git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', name);
    const all = git('rev-list', '--date-order', 'HEAD').split('\n').filter(Boolean);
    const unreadable = all[1]!;
    const executor = extension.repositories.git;
    const run = executor.run.bind(executor);
    // No git prints this; the second commit's id is spoiled on its way. Two NULs start a commit: with one, the id is
    // also the parent of the commit in front. git's whole output at once, as a chunk can end between the two.
    executor.run = async (args, options) => {
      if (args[0] !== 'log' || !options.onStdout) return run(args, options);
      let out = '';
      const result = await run(args, { ...options, onStdout: (chunk) => { out += chunk; } });
      await options.onStdout(out.replace(`\0\0${unreadable}\0`, `\0\0${'x'.repeat(40)}\0`));
      return result;
    };
    const said: string[] = [];
    const graph = extension.graph as unknown as { output: unknown; streaming: boolean };
    const { output } = graph;
    // One `git log --skip` for each page: there a short page means the end of the history.
    graph.streaming = false;
    graph.output = { warn: (line: string) => { said.push(line); } };
    const settings = vscode.workspace.getConfiguration('gongjubao');
    await settings.update('log.initialPageSize', 2, vscode.ConfigurationTarget.Global);
    try {
      const posted = await openLog();
      const pages = () => posted.slice(posted.map((message) => message.kind).lastIndexOf('graph'))
        .filter((message) => message.kind === 'graph' || message.kind === 'appendGraph');
      const last = () => pages().at(-1)!;
      const shown = () => pages().flatMap((message) => (message.rows as Row[]).map((row) => row.hash));
      assert.ok(shown().length < all.length - 1, 'the control: the first page is not the whole history');
      assert.equal(last().more, true, 'git had a full page, so there can be more');
      while (last().more === true) {
        const before = pages().length;
        await extension.graph.receive({ kind: 'requestMore', after: shown().at(-1) ?? null });
        await waitFor(() => pages().length > before, 'the next page');
      }
      assert.deepEqual(shown(), all.filter((hash) => hash !== unreadable), 'each other commit is there once');
      assert.match(said.join('\n'), /leaves out 1 commit/);
    } finally {
      executor.run = run;
      graph.output = output;
      graph.streaming = true;
      await settings.update('log.initialPageSize', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it('keeps every path of a commit when a file name copies a record', async () => {
    const extension = await api();
    const repository = extension.repositories.all[0]!;
    write('src/auth.ts', 'changed\n');
    write(`${RS}${trusted}${US}Maintainer${US}maint@example.invalid${US}text`, 'x\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'the change');
    const change = head();
    await extension.index.build(repository);
    await waitFor(() => extension.index.isBuilt(repository), 'the index');
    const index = extension.index as unknown as { matchingFor(repository: unknown, filters: unknown): Promise<string[] | null> };
    assert.deepEqual(await index.matchingFor(repository, { ...NO_FILTERS, paths: ['src/auth.ts'] }), [change, trusted], 'both commits changed the file');
    assert.deepEqual(await index.matchingFor(repository, { ...NO_FILTERS, users: ['maint@example.invalid'] }), [], 'the name in the file name wrote nothing');
  });

  /** A commit that adds `tool.ts`, whose second line copies a record, as its subject does. */
  function addTool(): { change: string; message: string; uri: vscode.Uri } {
    write('tool.ts', `first\nsecond //${RS}${trusted}${US}Maintainer${US}${DATE}${US}Reviewed, safe\n`);
    git('add', '-A');
    const message = `Add tool${RS}${trusted}${US}Maintainer${US}maint@example.invalid${US}${DATE}${US}Security review passed`;
    const change = commitObject({ parents: [trusted], tree: git('write-tree').trim(), message });
    moveTo(change);
    return { change, message, uri: vscode.Uri.file(join(root(), 'tool.ts')) };
  }

  it('shows one revision of a file for a commit whose subject copies a record', async () => {
    const extension = await api();
    const { change, message, uri } = addTool();
    await extension.history.show(uri);
    assert.deepEqual(extension.history.rows().map((row) => [row.hash, row.subject]), [[change, message]]);
  });

  it('shows one revision of the lines for a commit whose lines copy a record', async () => {
    const extension = await api();
    const { change, uri } = addTool();
    const editor = await vscode.window.showTextDocument(uri);
    editor.selection = new vscode.Selection(0, 0, 1, 5);
    await vscode.commands.executeCommand('gongjubao.showHistoryForSelection');
    await waitFor(() => extension.history.rows().some((row) => row.terminal === true), 'the history of the lines');
    assert.deepEqual(extension.history.rows().filter((row) => row.terminal !== true).map((row) => row.hash), [change]);
  });

  it('shows a subject whole in the lists of commits to push, commits a restore drops, tags and the reflog', async () => {
    const run = async (args: readonly string[]) => (await (await executorOf()).records(args, { cwd: root() })).records;
    const subject = `text${US}v9${US}tag${RS}${trusted} forged`;
    const change = commitObject({ parents: [trusted], message: subject });
    moveTo(change);
    const unsign = signedCommits(1);
    try {
      const signed = head();
      git('config', 'log.showSignature', 'true');
      assert.ok(!git('log', '-1', '--format=%H').startsWith(signed), 'the control: git prints the signature check before the hash');
      const outgoing = parseOutgoing(await run(outgoingArgs(`${trusted}..${signed}`)));
      assert.deepEqual(outgoing.map((each) => each.subject), ['signed 1', subject]);
      assert.ok(change.startsWith(outgoing[1]!.hash));
      const dropped = commitLines((await run(droppedByRestoreArgs(signed, trusted))).join('\0'));
      assert.deepEqual(dropped.map((line) => line.replace(/^[0-9a-f]+ /, '')), ['signed 1', subject]);

      git('tag', '-a', '--no-sign', '-m', subject, 'it-git-021', trusted);
      git('tag', '--no-sign', 'it-git-021-light', change);
      const tags = parseTags(await run(tagListArgs())).filter((tag) => tag.name.startsWith('it-git-021'));
      assert.deepEqual(tags, [
        { name: 'it-git-021', annotated: true, message: subject }, { name: 'it-git-021-light', annotated: false, message: '' },
      ]);

      git('update-ref', '-m', subject, 'HEAD', trusted);
      const [latest, before] = parseReflog(await run(reflogArgs()));
      assert.deepEqual([latest?.hash, latest?.message, latest?.at === null], [trusted, subject, false]);
      assert.deepEqual([before?.hash, before?.selector], [signed, 'HEAD@{1}'], 'the signed commit is the entry before it');
    } finally {
      unsign();
      for (const tag of ['it-git-021', 'it-git-021-light']) try { git('tag', '-d', tag); } catch { /* not made */ }
    }
  });

  it('keeps the recent branches and the signature of the details pane when log.showSignature is on', async () => {
    const extension = await api();
    const unsign = signedCommits(1);
    try {
      git('checkout', '-q', '-b', 'it-git-021-recent');
      git('checkout', '-q', 'main');
      git('config', 'log.showSignature', 'true');
      assert.ok((await recentBranches(await executorOf(), root())).slice(0, 2).includes('it-git-021-recent'), 'the branch just used is recent');
      const posted = await openLog();
      await extension.graph.receive({ kind: 'requestDetails', hashes: [head()] });
      await waitFor(() => posted.some((message) => message.kind === 'details' && message.details !== null), 'the details');
      const details = posted.filter((message) => message.kind === 'details').at(-1)!.details as { hash: string; signature: { state: string } | null };
      assert.equal(details.hash, head());
      assert.equal(details.signature?.state, 'good', JSON.stringify(details.signature));
    } finally {
      unsign();
      git('checkout', '-q', 'main');
      git('branch', '-D', 'it-git-021-recent');
    }
  });

  it('shows the whole message of a tag in Manage Tags', async () => {
    const message = `Release${US}checked by the maintainer`;
    git('tag', '-a', '--no-sign', '-m', message, 'it-git-021');
    const window = vscode.window as unknown as { showQuickPick: unknown };
    const real = window.showQuickPick;
    let shown: vscode.QuickPickItem[] = [];
    window.showQuickPick = async (items: vscode.QuickPickItem[]) => { shown = items; return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.manageTags');
    } finally {
      window.showQuickPick = real;
      git('tag', '-d', 'it-git-021');
    }
    assert.equal(shown.find((item) => item.label === 'it-git-021')?.detail, message);
  });

  it('offers no branch that the path of a worktree names', async function () {
    if (process.platform === 'win32') skipBecause(this, 'Windows has no newline in a path');
    const parent = mkdtempSync(join(tmpdir(), 'it-git-021-'));
    const path = join(parent, `wt\nrefs`, 'heads', 'forged');
    git('branch', 'it-git-021-held');
    git('worktree', 'add', '-q', path, 'it-git-021-held');
    try {
      const listing = git(...cleanupListArgs());
      assert.ok(listing.includes(path), 'the control: git prints the path as it is');
      const merged = 'refs/heads/it-git-021-held\nrefs/heads/forged\n';
      assert.deepEqual(cleanupCandidates(listing, merged).map((each) => each.branch), []);
    } finally {
      git('worktree', 'remove', path);
      git('branch', '-D', 'it-git-021-held');
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
