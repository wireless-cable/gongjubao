import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git, subcommandOf } from '../support/harness';

/**
 * IT-DIF-020 — Ignore Changes reaches git when the Log lists a commit's files.
 *
 * @covers REQ-DIF-020
 *
 * Without the fix the policy was stored and read by nothing, so the
 * Log asked git the same question under every policy. With `-w`, a reindentation-only file
 * drops out of git's `--name-status` (measured on git 2.55), which is the requirement's
 * acceptance. Read from the git processes the Log runs.
 */
describe('IT-DIF-020 — Ignore Changes reaches git when the Log lists a commit\'s files', function () {
  this.timeout(30_000);
  beforeEach(async () => reset());
  async function setPolicy(policy: string): Promise<void> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    window.showQuickPick = async (items: ReadonlyArray<{ policy: string }>) => items.find((item) => item.policy === policy);
    try {
      await vscode.commands.executeCommand('gongjubao.setIgnorePolicy');
    } finally {
      window.showQuickPick = pick;
    }
  }
  afterEach(async () => setPolicy('none'));

  async function listFiles(policy: string): Promise<string[][]> {
    const extension = await api();
    await setPolicy(policy);
    const head = git('rev-parse', 'HEAD').trim();
    const seen: string[][] = [];
    const watching = extension.repositories.git.observe((record) => seen.push([...record.args]));
    try {
      await extension.graph.receive({ kind: 'select', hashes: [head] });
    } finally {
      watching.dispose();
    }
    return seen.filter((args) => ['show', 'diff'].includes(subcommandOf(args)) && args.includes('--name-status'));
  }

  it('passes -w under Ignore whitespaces, and nothing under Do not ignore', async () => {
    write('indent.txt', 'a\nb\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'flat');
    write('indent.txt', '    a\n    b\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'reindent only');
    await (await api()).repositories.rescan();

    const ignoring = await listFiles('whitespace');
    assert.ok(ignoring.length > 0, 'the control: the Log asked git for the files');
    assert.ok(ignoring.every((args) => args.includes('-w')), JSON.stringify(ignoring));

    const plain = await listFiles('none');
    assert.ok(plain.length > 0);
    assert.ok(plain.every((args) => !args.includes('-w')), JSON.stringify(plain));
  });
});
