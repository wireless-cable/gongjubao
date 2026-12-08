import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { skipBecause, api, waitFor } from '../support/harness';

/**
 * IT-GIT-042 — a user's actions, a few hundred times, and the Git view keeps refreshing.
 *
 * @covers REQ-GIT-040
 *
 * A window can stop refreshing after some use — annotations, diffs, switching away
 * from the Git view and back — where no single action reproduces it. This cycles those actions:
 * Annotate, Show Diff, Compare with Local, the Git view hidden and shown, Show Commit Details
 * from blame, and Dump Diagnostics every 20 rounds. After each round the Log must have finished
 * refreshing within 5 s (live page, not busy, an empty work chain, rows loaded) and no `git status`
 * may have run longer than 10 s. A Log that is busy with an empty work chain is the shape a
 * swallowed rejection leaves, and is recorded with the whole snapshot.
 *
 * Off by default: an hour of work. `GONGJUBAO_SOAK=1` runs it, `GONGJUBAO_SOAK_ROUNDS` sets the
 * rounds (200), and each round's numbers go to `GONGJUBAO_SOAK_OUT` (a JSON line per round).
 */
describe('IT-GIT-042 — a user\'s actions, cycled, leave the Git view refreshing', function () {
  const rounds = Number(process.env.GONGJUBAO_SOAK_ROUNDS ?? 200);
  /** Rounds go on until this many minutes have passed, when it is set (B2: an hour). */
  const minutes = Number(process.env.GONGJUBAO_SOAK_MINUTES ?? 0);
  const out = process.env.GONGJUBAO_SOAK_OUT ?? join(tmpdir(), 'gongjubao-soak.jsonl');
  this.timeout(Math.max(rounds, minutes * 60) * 60_000);

  before(function () {
    if (process.env.GONGJUBAO_SOAK !== '1') skipBecause(this, 'soak off: GONGJUBAO_SOAK is not 1');
  });

  it('refreshes the Git view within 5 s and holds no repository busy for 10 s, every round', async () => {
    const extension = await api();
    await waitFor(() => extension.repositories.all.length === 3, 'the three repositories', 30_000);
    const app = extension.repositories.all.find((each) => each.root.endsWith('/app'));
    assert.ok(app, 'the app repository');
    const file = vscode.Uri.file(join(app.root, 'src', 'app.ts'));
    // A history that pages: the fixture's three commits never reach a second page, and the parked
    // stream and its paging are suspects for a stall. 1 200 empty commits on top of the seed; Show Commit
    // Details on line 1 (the seed) then pages through all of them every round.
    const git = (...args: string[]) => execFileSync('git', args, { cwd: app.root, encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
    if (Number(git('rev-list', '--count', 'HEAD').trim()) < 1_000) {
      const stream = Array.from({ length: 1_200 }, (_, index) => [
        'commit refs/heads/main', `committer Soak <soak@t.invalid> ${1_700_000_000 + index} +0000`,
        `data ${`soak ${index}`.length}`, `soak ${index}`, index === 0 ? 'from refs/heads/main^0' : '', '',
      ].filter((line, at) => line !== '' || at === 5).join('\n')).join('\n');
      execFileSync('git', ['fast-import', '--quiet'], { cwd: app.root, input: `${stream}\n` });
      git('reset', '-q', '--hard', 'main');
    }
    await extension.repositories.rescan();
    const log = () => extension.diagnostics().log as {
      visible: boolean | null; pageLive: boolean; busy: boolean; loaded: number;
      workChain: { depth: number; currentMs: number | null };
    };
    const longStatus = () => ((extension.diagnostics().git as { running: Array<{ argv: string[]; ageMs: number }> }).running)
      .filter((each) => each.argv.includes('status') && each.ageMs > 10_000);
    const failures: string[] = [];
    const time = async (what: string, round: number, predicate: () => boolean, limitMs: number): Promise<number> => {
      const started = Date.now();
      try {
        await waitFor(predicate, what, limitMs);
      } catch {
        failures.push(`round ${round}: ${what} not within ${limitMs} ms`);
        const snapshot = extension.diagnostics();
        appendFileSync(out, `${JSON.stringify({ round, failed: what, snapshot })}\n`);
      }
      return Date.now() - started;
    };

    const started = Date.now();
    const more = (round: number) => (minutes > 0 ? Date.now() - started < minutes * 60_000 : round <= rounds);
    let round = 0;
    for (round = 1; more(round); round++) {
      const editor = await vscode.window.showTextDocument(file);
      await extension.blame.annotate(editor);
      const hash = extension.blame.commitAt(file, 1);
      await vscode.commands.executeCommand('gongjubao.showDiff', file);
      await vscode.commands.executeCommand('gongjubao.compareWithLocal', file);
      await vscode.commands.executeCommand('workbench.action.closePanel');
      await vscode.commands.executeCommand('gongjubao.graph.focus');
      const refreshMs = await time('the Git view to refresh', round,
        () => { const now = log(); return now.visible === true && now.pageLive && !now.busy && now.workChain.depth === 0 && now.loaded > 0; },
        5_000);
      if (hash) await vscode.commands.executeCommand('gongjubao.showCommitDetails', hash);
      const settledMs = await time('no git status running 10 s', round, () => longStatus().length === 0, 10_000);
      const now = log();
      const busyEmptyChain = now.busy && now.workChain.depth === 0;
      if (busyEmptyChain) failures.push(`round ${round}: the Log is busy with an empty work chain`);
      let dumped = false;
      if (round % 20 === 0) {
        await vscode.commands.executeCommand('gongjubao.dumpDiagnostics');
        dumped = true;
      }
      appendFileSync(out, `${JSON.stringify({
        round, refreshMs, settledMs, busyEmptyChain, loaded: now.loaded, dumped,
        ...(dumped || busyEmptyChain ? { snapshot: extension.diagnostics() } : {}),
      })}\n`);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    }
    appendFileSync(out, `${JSON.stringify({ done: true, rounds: round - 1, minutes: (Date.now() - started) / 60_000, failures: failures.length })}\n`);
    assert.deepEqual(failures, [], `${failures.length} of ${round - 1} rounds broke a bound; see ${out}`);
  });
});
