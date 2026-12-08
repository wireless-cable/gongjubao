import * as assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, waitFor, withWorkspaceSettings } from '../support/harness';

/**
 * IT-DIF-023 — the external merge tool gets each side as git stored it.
 *
 * @covers REQ-DIF-023
 *
 * The tool is `cp`, so what lands in `%4` is exactly what the extension handed over as `%1` or
 * `%2`. Latin-1 bytes are the probe: read as text they came back as U+FFFD,
 * and `%2` was the working-tree file with its markers rather than theirs.
 */
describe('IT-DIF-023 — the external merge tool, given the sides as bytes', function () {
  this.timeout(60_000);

  const OURS = Buffer.from([0x6d, 0xe9, 0x0a]); // "mé\n" in Latin-1
  const THEIRS = Buffer.from([0x74, 0xe9, 0x0a]); // "té\n"
  const file = () => join(root(), 'latin.txt');
  const settings = () => vscode.workspace.getConfiguration('gongjubao');

  async function conflicted(): Promise<void> {
    const ours = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    writeFileSync(file(), 'base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-B', 'picked');
    writeFileSync(file(), THEIRS);
    git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
    git('checkout', '-q', ours);
    writeFileSync(file(), OURS);
    git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
    try {
      git('cherry-pick', 'picked');
    } catch {
      // Stopping is the point.
    }
    await (await api()).repositories.rescan();
    await waitFor(() => git('status', '--porcelain', '--', 'latin.txt').startsWith('UU'), 'latin.txt to be unmerged');
  }

  async function mergeWith(args: string[]): Promise<Buffer> {
    await settings().update('externalTools.merge',
      [{ name: 'copy', command: 'cp', args, trustExitCode: true }], vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('gongjubao.externalMerge', vscode.Uri.file(file()));
    return readFileSync(file());
  }

  after(async () => {
    await settings().update('externalTools.merge', undefined, vscode.ConfigurationTarget.Global);
  });

  it('hands over yours as %1 and theirs as %2, byte for byte', async () => {
    await reset();
    await conflicted();
    // The control: the file really is the conflict, markers and all, before the tool runs.
    assert.match(readFileSync(file(), 'latin1'), /^<<<<<<< /m);
    assert.deepEqual(await mergeWith(['%1', '%4']), OURS);
    assert.deepEqual(await mergeWith(['%2', '%4']), THEIRS);
  });

  it('runs a configured tool with no switch to turn on, also with a leftover externalTools.enabled: false', async () => {
    await reset();
    await conflicted();
    assert.match(readFileSync(file(), 'latin1'), /^<<<<<<< /m, 'the control: the conflict before the tool runs');
    await withWorkspaceSettings({ 'gongjubao.externalTools.enabled': false }, async () => {
      assert.deepEqual(await mergeWith(['%1', '%4']), OURS);
    });
  });
});
