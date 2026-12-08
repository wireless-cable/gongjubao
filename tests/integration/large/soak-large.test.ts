import * as assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { skipBecause, api, root, waitFor } from '../support/harness';

/** `BLAME_FILE_PATH` in `tools/fixtures/catalogue.mjs`, which is `files[0]`. */
const BLAME_FILE = 'src/d0/d0/file-0.ts';

/**
 * IT-GIT-043 — IT-GIT-042's actions on the `large` reference repository, the Git view hidden mid-reload.
 *
 * @covers REQ-GIT-040
 *
 * IT-GIT-042 cycles a user's actions on a 1 200-commit history and hides the Git view only once
 * the Log has settled. This runs on 250 000 commits, so a page takes seconds, and each round also
 * starts a Log reload (Refresh Log) and hides the Git view while it runs, twice, and focuses the
 * Message view; with review mode `some`. Bounds: after each, the Log is live, not busy, its chain
 * empty and rows loaded within 30 s; no `git status` runs 10 s; never busy with an empty chain.
 * Selecting a worktree is left to IT-LOG-106, which covers the scope it sets.
 *
 * Off by default, like IT-GIT-042: `GONGJUBAO_SOAK=1`, `GONGJUBAO_SOAK_ROUNDS` (50),
 * `GONGJUBAO_SOAK_OUT` (a JSON line per round). Nothing in the repository changes; no `reset()`.
 */
describe('IT-GIT-043 — IT-GIT-042\'s actions on the large repository, the Git view hidden mid-reload', function () {
  const rounds = Number(process.env.GONGJUBAO_SOAK_ROUNDS ?? 50);
  const out = process.env.GONGJUBAO_SOAK_OUT ?? join(tmpdir(), 'gongjubao-soak-large.jsonl');
  this.timeout(rounds * 5 * 60_000 + 10 * 60_000);

  before(function () {
    if (process.env.GONGJUBAO_SOAK !== '1') skipBecause(this, 'soak off: GONGJUBAO_SOAK is not 1');
  });
  after(async () => {
    await vscode.workspace.getConfiguration('gongjubao').update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
  });

  it('comes back within 30 s after every mid-reload hide, and holds no status 10 s', async () => {
    const extension = await api();
    await waitFor(() => extension.repositories.all.length === 1, 'the large repository', 120_000);
    await vscode.workspace.getConfiguration('gongjubao').update('reviewMode', 'some', vscode.ConfigurationTarget.Global);
    const file = vscode.Uri.file(join(root(), BLAME_FILE));

    const log = () => extension.diagnostics().log as {
      visible: boolean | null; pageLive: boolean; busy: boolean; loaded: number;
      workChain: { depth: number; currentMs: number | null };
    };
    const longStatus = () => ((extension.diagnostics().git as { running: Array<{ argv: string[]; ageMs: number }> }).running)
      .filter((each) => each.argv.includes('status') && each.ageMs > 10_000);
    const settled = () => { const now = log(); return now.visible === true && now.pageLive && !now.busy && now.workChain.depth === 0; };
    const failures: string[] = [];
    const time = async (what: string, round: number, predicate: () => boolean, limitMs: number): Promise<number | null> => {
      const started = Date.now();
      try {
        await waitFor(predicate, what, limitMs);
        return Date.now() - started;
      } catch {
        failures.push(`round ${round}: ${what} not within ${limitMs} ms`);
        appendFileSync(out, `${JSON.stringify({ round, failed: what, snapshot: extension.diagnostics() })}\n`);
        return null;
      }
    };
    /** Starts a Log reload, and hides the Git view at once, while it is running. */
    const reloadAndHide = async () => {
      await vscode.commands.executeCommand('gongjubao.graph.focus');
      void vscode.commands.executeCommand('gongjubao.refreshLog');
      await vscode.commands.executeCommand('workbench.action.closePanel');
      // Hidden while the reload runs: shown again once the Log says it is busy (a reload done sooner is shown at once).
      await waitFor(() => log().busy || log().workChain.depth > 0, 'the reload to start', 5_000).catch(() => undefined);
      await vscode.commands.executeCommand('gongjubao.graph.focus');
    };

    for (let round = 1; round <= rounds; round++) {
      const editor = await vscode.window.showTextDocument(file);
      await extension.blame.annotate(editor);
      await vscode.commands.executeCommand('gongjubao.showDiff', file);
      await vscode.commands.executeCommand('gongjubao.compareWithLocal', file);

      const live = () => settled() && log().loaded > 0;
      await reloadAndHide();
      const firstMs = await time('the Log to come back after a hide mid-reload', round, live, 30_000);
      await reloadAndHide();
      const secondMs = await time('the Log to come back after a second hide mid-reload', round, live, 30_000);

      await vscode.commands.executeCommand('gongjubao.message.focus');
      await vscode.commands.executeCommand('gongjubao.graph.focus');
      const reshowMs = await time('the Log to be live again after the Message view', round, live, 30_000);

      const longest = longStatus();
      if (longest.length > 0) failures.push(`round ${round}: git status running ${longest[0]?.ageMs} ms`);
      const now = log();
      const busyEmptyChain = now.busy && now.workChain.depth === 0;
      if (busyEmptyChain) failures.push(`round ${round}: the Log is busy with an empty work chain`);
      const dumped = round % 10 === 0;
      if (dumped) await vscode.commands.executeCommand('gongjubao.dumpDiagnostics');
      appendFileSync(out, `${JSON.stringify({
        round, firstMs, secondMs, reshowMs, loaded: now.loaded, busyEmptyChain,
        ...(dumped || busyEmptyChain ? { snapshot: extension.diagnostics() } : {}),
      })}\n`);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
    appendFileSync(out, `${JSON.stringify({ done: true, rounds, failures })}\n`);
    assert.deepEqual(failures, [], `${failures.length} bound(s) broken; see ${out}`);
  });
});
