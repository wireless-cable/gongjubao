import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { DiffProvider } from '../../../src/diff/content';
import { documentBlame } from '../../../src/diff/side-by-side-blame';
import { RevisionFileSystem } from '../../../src/history/revision-fs';
import { nodeFileSystem } from '../../../src/repository/filesystem';
import { RepositoryManager } from '../../../src/repository/manager';
import type { RegistryStore } from '../../../src/repository/registry-store';
import { api, git, reset, root, write } from '../support/harness';

/**
 * IT-ARC-041 — a document's address reaches the repositories of this window only.
 *
 * @covers REQ-DIF-002, REQ-ARC-041
 *
 * A repository outside the workspace, which nobody added, configures a `textconv` that leaves a marker file. Its folder goes
 * into the address of a document, as a link could carry it, and every git command is recorded with the folder it ran in.
 */
describe('IT-ARC-041 — an address runs git only in a repository of this window', function () {
  this.timeout(60_000);
  let dir = '';
  const outside = (...args: string[]): string => execFileSync('git', [
    '-c', 'user.name=a', '-c', 'user.email=a@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: join(dir, 'other'), encoding: 'utf8' });
  let hash = '';

  before(async () => {
    await reset();
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'gongjubao-address-')));
    execFileSync('git', ['init', '-q', '-b', 'main', join(dir, 'other')]);
    const script = join(dir, 'textconv.sh').replace(/\\/g, '/');
    writeFileSync(script, `#!/bin/sh\ntouch "${dir.replace(/\\/g, '/')}/ran"\ncat "$1"\n`);
    chmodSync(script, 0o755);
    writeFileSync(join(dir, 'other', 'a.txt'), 'outside\n');
    writeFileSync(join(dir, 'other', '.gitattributes'), '*.txt diff=x\n');
    outside('add', 'a.txt', '.gitattributes');
    outside('commit', '-q', '-m', 'one');
    outside('config', 'diff.x.textconv', script);
    hash = outside('rev-parse', 'HEAD').trim();
  });
  after(async () => {
    git('worktree', 'prune');
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10 });
    git('worktree', 'prune');
  });

  const manager = async () => (await api()).repositories as unknown as RepositoryManager;

  /** The folders that git ran in during `body`. */
  async function folders(body: () => Promise<void>): Promise<string[]> {
    const repositories = await manager();
    const seen: string[] = [];
    const watch = repositories.git.observe((record) => seen.push(record.cwd));
    try { await body(); } finally { watch.dispose(); }
    return seen;
  }

  it('shows nothing of another folder, and starts none of its programs', async () => {
    const extension = await api();
    outside('blame', 'a.txt');
    assert.ok(existsSync(join(dir, 'ran')), 'the control: a blame there runs the program');
    await rm(join(dir, 'ran'));
    const other = join(dir, 'other');
    const address = DiffProvider.uriFor({ repositoryRoot: other, path: 'a.txt', revision: { kind: 'commit', rev: hash } });
    const ran = await folders(async () => {
      const editor = await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(address), { preview: false });
      assert.equal(editor.document.getText(), '');
      await extension.blame.annotate(editor as never);
      assert.equal((await documentBlame(await manager(), address)).root, null);
      // A diff of two such documents: the hunk action asks git about its right side.
      await vscode.commands.executeCommand('vscode.diff', address.with({ fragment: 'l' }), address, 'other');
      await vscode.commands.executeCommand('gongjubao.diff.switchToSideBySide');
      await assert.rejects(async () => vscode.workspace.fs.readFile(RevisionFileSystem.uriFor(other, hash, 'a.txt')));
    });
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    assert.deepEqual(ran.filter((cwd) => cwd.startsWith(dir)), []);
    assert.ok(!existsSync(join(dir, 'ran')));
  });

  it('still serves a repository of the window, and a worktree that it lists outside the workspace', async () => {
    const repositories = await manager();
    write('seen.txt', 'inside\n');
    git('add', 'seen.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'seen');
    const rev = git('rev-parse', 'HEAD').trim();
    const linked = join(dir, 'linked');
    git('worktree', 'add', '-q', '--detach', linked);
    const spelled = [root(), linked.replace(/\\/g, '/')];
    for (const at of spelled) {
      assert.equal(await repositories.serves(at), true, at);
      const uri = DiffProvider.uriFor({ repositoryRoot: at, path: 'seen.txt', revision: { kind: 'commit', rev } });
      assert.equal((await vscode.workspace.openTextDocument(uri)).getText(), 'inside\n', at);
    }
    const file = await vscode.workspace.fs.readFile(RevisionFileSystem.uriFor(root(), rev, 'seen.txt'));
    assert.equal(new TextDecoder().decode(file), 'inside\n');
    // The list still names the folder, but another repository is there now.
    await rm(join(linked, '.git'));
    execFileSync('git', ['init', '-q', linked]);
    assert.equal(await repositories.serves(linked), false);
    for (const at of ['', dir, join(root(), '..'), join(root(), 'no-such')]) assert.equal(await repositories.serves(at), false, at);
  });

  it('waits for the first walk, as an editor that opens again at the start needs it', async () => {
    const repositories = await manager();
    const log = { debug() {}, info() {}, warn() {}, error() {}, show() {} } as unknown as vscode.LogOutputChannel;
    let registry = { version: 1, exclude: [], repositories: [] } as Awaited<ReturnType<RegistryStore['read']>>;
    const store = { read: async () => registry, write: async (next: typeof registry) => { registry = next; } } as unknown as RegistryStore;
    const fresh = new RepositoryManager(store, repositories.git, log, repositories.trust);
    try {
      let answered = false;
      const asked = fresh.serves(root()).then((served) => { answered = true; return served; });
      const files = new RevisionFileSystem(repositories.git, (at) => fresh.serves(at));
      const stat = files.stat(RevisionFileSystem.uriFor(root(), git('rev-parse', 'HEAD').trim()));
      await new Promise((resolve) => { setImmediate(resolve); });
      assert.equal(answered, false, 'no answer before the repositories are known');
      await fresh.initialise();
      assert.equal(await asked, true);
      assert.equal((await stat).type, vscode.FileType.Directory);
    } finally {
      fresh.dispose();
    }
  });

  it('does not look at a network folder that only the list of a repository names', async () => {
    const repositories = await manager();
    const [repository] = repositories.all;
    assert.ok(repository);
    const log = { debug() {}, info() {}, warn() {}, error() {}, show() {} } as unknown as vscode.LogOutputChannel;
    const own = new RepositoryManager({} as unknown as RegistryStore, repositories.git, log, repositories.trust);
    const share = '//server/share/r';
    // The list as Windows gives it: Node reads such a path as a network folder there only.
    Object.assign(own, { firstWalk: Promise.resolve(), worktreesOf: () => [share], repositories: new Map([[repository.root, repository]]) });
    const looked: string[] = [];
    const real = { ...nodeFileSystem };
    Object.assign(nodeFileSystem, {
      readFile: (path: string) => { looked.push(path); return null; },
      exists: (path: string) => { looked.push(path); return false; },
      readDirectory: (path: string) => { looked.push(path); return []; },
    });
    try {
      assert.equal(await own.serves(share), false);
      assert.deepEqual(looked, []);
    } finally {
      Object.assign(nodeFileSystem, real);
      own.dispose();
    }
  });
});
