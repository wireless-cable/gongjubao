import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, waitFor } from '../support/harness';

/** @covers REQ-GIT-030, REQ-GIT-034 */
describe('IT-GIT-030 — two workspace folders with one name', function () {
  this.timeout(60_000);

  it('a folder that is added or removed is read without a rescan by hand', async () => {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'three repositories');
    const added = realpathSync(mkdtempSync(join(tmpdir(), 'gongjubao-folder-')));
    execFileSync('git', ['init', '-q', added], { env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' } });
    const count = vscode.workspace.workspaceFolders?.length ?? 0;
    const watching = new Set<string>();
    const create = vscode.workspace.createFileSystemWatcher;
    (vscode.workspace as unknown as Record<string, unknown>).createFileSystemWatcher = (pattern: vscode.RelativePattern, ...rest: boolean[]) => {
      const watcher = create(pattern, ...rest);
      if (pattern.baseUri?.fsPath !== added || !pattern.pattern.startsWith('**')) return watcher;
      watching.add(pattern.pattern);
      const dispose = watcher.dispose.bind(watcher);
      watcher.dispose = () => { watching.delete(pattern.pattern); dispose(); };
      return watcher;
    };
    const known = () => repositories.all.find((repository) => repository.root === added);
    try {
      assert.ok(vscode.workspace.updateWorkspaceFolders(count, 0, { uri: vscode.Uri.file(added), name: 'app' }));
      await waitFor(() => known() !== undefined, 'the repository of the new folder');
      assert.equal(new Set(repositories.all.map((repository) => repository.workspacePath)).size, 4, 'another folder has the name app');
      assert.deepEqual([...watching].sort(), ['**', '**/.git'], 'the control: the folder is watched');
    } finally {
      assert.ok(vscode.workspace.updateWorkspaceFolders(count, 1));
      await waitFor(() => known() === undefined, 'the repository to go with its folder');
      (vscode.workspace as unknown as Record<string, unknown>).createFileSystemWatcher = create;
      rmSync(added, { recursive: true, force: true });
    }
    assert.deepEqual([...watching], [], 'and its watchers');
  });

  it('a change of the folders during a scan is read after it', async () => {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'three repositories');
    const first = (vscode.workspace.workspaceFolders ?? []).slice(0, 1);
    const own = Object.getOwnPropertyDescriptor(vscode.workspace, 'workspaceFolders');
    assert.ok(own?.configurable, 'the folders can be replaced');
    Object.defineProperty(vscode.workspace, 'workspaceFolders', { configurable: true, get: () => first });
    let scan: Promise<void>;
    try {
      // It has the folders when it returns its promise.
      scan = repositories.rescan();
    } finally {
      Object.defineProperty(vscode.workspace, 'workspaceFolders', own);
    }
    try {
      await scan;
      assert.equal(repositories.all.length, 1, 'the control: the scan had one folder');
      await waitFor(() => repositories.all.length === 3, 'the scan after it');
    } finally {
      await repositories.rescan();
    }
  });

  it('give their files different paths, so each file is found in its own repository', async () => {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'three repositories');
    const roots = repositories.all.map((repository) => repository.root);
    const real = vscode.workspace.workspaceFolders ?? [];
    // VS Code gives no way to have this without another workspace file: the same folders, one name.
    const folders = real.map((folder) => ({ uri: folder.uri, index: folder.index, name: 'same' }));
    const own = Object.getOwnPropertyDescriptor(vscode.workspace, 'workspaceFolders');
    assert.ok(own?.configurable, 'the folders can be replaced');
    Object.defineProperty(vscode.workspace, 'workspaceFolders', { configurable: true, get: () => folders });
    try {
      assert.equal(vscode.workspace.workspaceFolders?.[0]?.name, 'same', 'the control');
      await repositories.rescan();
      assert.equal(new Set(repositories.all.map((repository) => repository.workspacePath)).size, 3);
      for (const root of roots) {
        assert.equal(repositories.locate(vscode.Uri.file(join(root, 'a.txt')))?.root, root);
      }
    } finally {
      Object.defineProperty(vscode.workspace, 'workspaceFolders', own);
      await repositories.rescan();
    }
  });
});
