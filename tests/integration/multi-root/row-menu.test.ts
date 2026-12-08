import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, waitFor, subcommandOf } from '../support/harness';

/**
 * The repository row's own menu acts on the row.
 *
 * @covers REQ-TW-016
 *
 * Three repositories, no scope filter, so "the second one" is a claim that can fail. Every
 * operation behind these commands already took an optional repository; only the command
 * registrations discarded it, and the title bar's versions act on all roots. What this
 * suite is really guarding is the *shape check* — the same ids are invoked from the log
 * with a branch name or a commit hash, and a `Repository` reaching `merge(branch?)` is the
 * defect WP-3.9 and WP-3.7 both recorded.
 */
describe('IT-TW-016 — a row menu acts on the repository under the cursor', function () {
  this.timeout(60_000);

  it('fetches only the repository the row names', async () => {
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(() => repositories.all.length === 3, 'all three repositories to be discovered');

    const [first, second] = repositories.all;
    assert.ok(first && second, 'expected at least two repositories');
    assert.notEqual(first.root, second.root);

    // Observed as invocations rather than as an outcome: a fetch against an up-to-date
    // remote changes nothing on disk, so "did it fetch the right one" is only answerable
    // from what was actually spawned and where.
    const runs: { cwd: string; args: string[] }[] = [];
    const subscription = repositories.git.observe((record) =>
      runs.push({ cwd: record.cwd, args: [...record.args] }));
    try {
      // Exactly what the row menu sends: the tree element, which is the repository.
      await vscode.commands.executeCommand('gongjubao.fetch', second);
    } finally {
      subscription.dispose();
    }

    const fetches = runs.filter((run) => subcommandOf(run.args) === 'fetch');
    // The control: if nothing fetched at all, "only the second" would be vacuously true.
    assert.ok(fetches.length > 0, 'the command spawned no fetch at all, so this proves nothing');
    assert.deepEqual(
      [...new Set(fetches.map((run) => run.cwd))], [second.root],
      `fetch ran in ${JSON.stringify(fetches.map((run) => run.cwd))}, not only in ${second.root}`,
    );
  });

  it('ignores an argument that is not a repository, so a branch name cannot select one', async () => {
    // The regression pin for the reused-argument defect. `gongjubao.merge` is invoked from
    // the log with a branch name; if a string could be read as a row, the row menu and the
    // log would quietly mean different things by the same command.
    const { repositories } = await api();
    await repositories.rescan();
    const [first] = repositories.all;
    assert.ok(first);

    const runs: string[][] = [];
    const subscription = repositories.git.observe((record) => runs.push([...record.args]));
    try {
      // A hash-shaped string is not a repository. Nothing should treat it as one; the
      // command falls through to its own prompt, which is dismissed by the test host.
      await vscode.commands.executeCommand('gongjubao.fetch', '9f3a1c2');
    } finally {
      subscription.dispose();
    }

    const fetches = runs.filter((args) => subcommandOf(args) === 'fetch');
    // With the string ignored, `fetch` falls back to its default scope — every repository —
    // rather than picking one at random. Either way it must not be *one* wrong repository.
    assert.ok(fetches.length === 0 || fetches.length === repositories.all.length,
      `a string argument produced ${fetches.length} fetches across ${repositories.all.length} repositories`);
  });

  it('offers the row menu in the manifest, so the commands are reachable at all', async () => {
    const manifest = vscode.extensions.getExtension('wireless-cable.gongjubao')?.packageJSON as {
      contributes: { menus: Record<string, { command?: string; when?: string; group?: string }[]> };
    };
    const rows = (manifest.contributes.menus['view/item/context'] ?? [])
      .filter((entry) => entry.when === 'view == gongjubao.repositories');
    // **Containment, not equality, and that is a correction.** This asserted the exact set
    // and went red when a change added `gongjubao.removeRepository` to the row — a
    // *correct* addition that the assertion called a failure. It stayed red for 42 commits,
    // because nothing but CI runs the `multiRoot` label and this project's handover
    // discipline is `npm run check` plus `--label default`. Same correction `UT-TST-020` and
    // REQ-EDT-041's menu test already carry: an exact list makes adding a legitimate row a
    // build break, which trains people to edit the test rather than read it.
    //
    // What the requirement is about is that the ten operations are reachable on the row.
    const offered = new Set(rows.map((entry) => entry.command));
    for (const command of [
      'gongjubao.updateProject', 'gongjubao.fetch',
      'gongjubao.pull', 'gongjubao.push', 'gongjubao.forcePush', 'gongjubao.merge',
      'gongjubao.rebase', 'gongjubao.showBranches', 'gongjubao.createBranch',
      'gongjubao.checkoutRevision',
      // REQ-TW-017's inline branch control, asserted again below for its group.
      'gongjubao.switchBranch',
    ]) {
      assert.ok(offered.has(command), `${command} is not on the repository row`);
    }
    // And what must not be there: the row is one repository's, so an operation whose subject
    // is the workspace or a commit would be read as acting on the row and would not.
    for (const command of ['gongjubao.commit', 'gongjubao.stage', 'gongjubao.resetToHere']) {
      assert.ok(!offered.has(command), `${command} acts on something other than this row`);
    }
    assert.ok(
      rows.some((entry) => entry.command === 'gongjubao.switchBranch' && entry.group?.startsWith('inline')),
      'the branch control is not an inline row action',
    );
  });
});
