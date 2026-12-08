import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, renameSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, waitFor } from '../support/harness';

interface Row { label: string; root: string; changed: string[]; error?: string; skipped?: { message: string } }

/**
 * Pull All Repositories over three roots.
 *
 * @covers REQ-SYN-012
 *
 * The acceptance's own shape: one root behind its upstream, one without an upstream and one
 * whose pull fails; the first is pulled, the second skipped and the third's error reported,
 * in one summary, and neither of the other two stops the first.
 */
describe('IT-SYN-012 — Pull All Repositories', function () {
  this.timeout(60_000);

  const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  const NAMES = ['app', 'sdk', 'docs'] as const;

  const folder = (name: string): string => {
    const found = vscode.workspace.workspaceFolders?.find((candidate) => candidate.name === name);
    assert.ok(found, `the ${name} folder should be open`);
    return found.uri.fsPath;
  };
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV });
  const head = (name: string): string => git(folder(name), 'rev-parse', 'HEAD').trim();

  /** Somebody else pushes a file to one root's remote. */
  function pushFromElsewhere(name: string, file: string): string {
    const clone = mkdtempSync(join(tmpdir(), `gongjubao-${name}-`));
    try {
      execFileSync('git', ['clone', '-q', `${folder(name)}-remote.git`, clone], { env: ENV });
      git(clone, 'config', 'user.email', 'away@gongjubao.invalid');
      git(clone, 'config', 'user.name', 'Somebody Else');
      writeFileSync(join(clone, file), `${file}\n`);
      git(clone, 'add', file);
      git(clone, 'commit', '-q', '-m', `add ${file}`);
      git(clone, 'push', '-q', 'origin', 'HEAD:main');
      return git(clone, 'rev-parse', 'HEAD').trim();
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  }

  /** sdk's remote moved away (its pull fails), docs without an upstream; put back after. */
  async function withSdkFailingAndDocsUntracked<T>(run: () => Promise<T>): Promise<T> {
    const remote = `${folder('sdk')}-remote.git`;
    renameSync(remote, `${remote}.moved`);
    git(folder('docs'), 'branch', '--unset-upstream');
    const { repositories } = await api();
    await repositories.rescan();
    try {
      return await run();
    } finally {
      if (existsSync(`${remote}.moved`)) renameSync(`${remote}.moved`, remote);
      git(folder('docs'), 'branch', '--set-upstream-to=origin/main');
    }
  }

  beforeEach(async () => {
    for (const name of NAMES) {
      git(folder(name), 'fetch', '-q', 'origin');
      git(folder(name), 'reset', '--hard', '-q', 'origin/main');
      git(folder(name), 'clean', '-fdq');
    }
    const { repositories } = await api();
    await repositories.rescan();
  });

  it('has three roots, each tracking a remote of its own', () => {
    // The control: "skipped: no upstream" must be this test's doing, not the fixture's.
    assert.equal(vscode.workspace.workspaceFolders?.length, 3);
    for (const name of NAMES) assert.equal(git(folder(name), 'rev-parse', '--abbrev-ref', '@{upstream}').trim(), 'origin/main');
  });

  it('pulls one, reports the failed one and skips the one without an upstream, in the view\'s order', async () => {
    const wanted = pushFromElsewhere('app', 'pulled.txt');
    const sdkBefore = head('sdk');

    const rows = await withSdkFailingAndDocsUntracked(
      async () => await vscode.commands.executeCommand<Row[]>('gongjubao.pullAll'),
    );

    const { repositories } = await api();
    assert.deepEqual(rows.map((row) => row.root), repositories.all.map((repository) => repository.root));
    const row = (name: string): Row => {
      const found = rows.find((candidate) => candidate.label === name);
      assert.ok(found, `a row for ${name}`);
      return found;
    };
    assert.equal(head('app'), wanted, 'app pulled, whatever came before or after it');
    assert.deepEqual(row('app').changed, ['pulled.txt']);
    assert.ok(row('sdk').error, 'sdk failed, with git\'s reason');
    assert.equal(head('sdk'), sdkBefore);
    assert.equal(row('docs').skipped?.message, 'skipped: no upstream');
  });

  it('pulls each root with its own folder\'s pullDefault', async () => {
    // `pullDefault` is resource-scoped: the Settings editor offers a value per folder. Read with no scope, app's
    // `branchDefault` was ignored and every root pulled with --rebase --autostash.
    const app = vscode.workspace.workspaceFolders?.find((candidate) => candidate.name === 'app');
    assert.ok(app);
    const scoped = vscode.workspace.getConfiguration('gongjubao', app.uri);
    await scoped.update('pullDefault', 'branchDefault', vscode.ConfigurationTarget.WorkspaceFolder);
    const { repositories } = await api();
    const pulls = new Map<string, string>();
    const watching = repositories.git.observe((record) => { if (record.args.includes('pull')) pulls.set(record.cwd, record.args.join(' ')); });
    try {
      await waitFor(() => scoped.inspect('pullDefault')?.workspaceFolderValue === 'branchDefault', 'the folder value');
      await vscode.commands.executeCommand('gongjubao.pullAll');
      // The executor tells its observers a moment after the child has closed.
      await waitFor(() => pulls.size === 3, 'the three pulls to be reported');
    } finally {
      watching.dispose();
      await scoped.update('pullDefault', undefined, vscode.ConfigurationTarget.WorkspaceFolder);
      // The file only, never the folder: see `withWorkspaceSettings` in the harness.
      rmSync(join(folder('app'), '.vscode', 'settings.json'), { force: true });
    }
    const argv = (name: string): string => {
      const found = [...pulls].find(([cwd]) => cwd === folder(name));
      assert.ok(found, `a pull in ${name}: ${JSON.stringify([...pulls])}`);
      return found[1];
    };
    assert.match(argv('sdk'), /--rebase/, 'the control: the default ticks rebase');
    assert.doesNotMatch(argv('app'), /--rebase/, 'app\'s folder value, branchDefault, ticks nothing');
  });

  it('offers All Repositories first in the picker Pull opens', async () => {
    const wanted = pushFromElsewhere('docs', 'picked.txt');
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    let offered: string[] = [];
    window.showQuickPick = async (items: Promise<vscode.QuickPickItem[]> | vscode.QuickPickItem[]) => {
      const list = await items;
      offered = list.map((item) => item.label);
      return list[0];
    };
    try {
      await vscode.commands.executeCommand('gongjubao.pull');
    } finally {
      window.showQuickPick = pick;
    }
    assert.equal(offered[0], 'All Repositories');
    assert.equal(offered.length, 4);
    await waitFor(() => head('docs') === wanted, 'docs to be pulled by All Repositories');
  });
});
