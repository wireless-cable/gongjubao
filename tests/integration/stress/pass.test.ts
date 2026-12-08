import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as vscode from 'vscode';
import { join } from 'node:path';
import { api, root, waitFor, withCommandLatency, withEventLoopLag } from '../support/harness';

/**
 * The stress pass: 91 573 directories, 61 repositories, every surface driven at once.
 *
 * @covers REQ-TST-055
 *
 * On a huge repository (about 90 000 directories, nested repositories), the views, logs and
 * actions are driven hard and the results recorded: everything stays responsive, and nothing
 * blocks the extension or VS Code.
 *
 * Its own label and its own workspace, because the two reference repositories stress opposite
 * things: `large` is one repository with 250 000 commits, this is 91 573 directories with 61
 * repositories of tens of commits each. A number from a workspace that was both would not say
 * which of the two produced it.
 *
 * **Nothing here mutates the workspace.** The runner keeps it between runs behind a marker,
 * and a test that committed or cleaned would make the next run's measurement a different
 * measurement — the same rule the `large` suite carries, for the same reason.
 *
 * Every measurement is printed as well as asserted. The assertions are deliberately loose
 * where the requirement is loose, because the *numbers* are the deliverable here: they are
 * reported, and a number past a budget is reported, not only asserted.
 */

/** REQ-PERF-008's rule. */
const STALL_BUDGET_MS = 50;
/**
 * What the pass **fails** on, as against what it reports (REQ-PERF-013).
 *
 * The rule is 50 ms and that is what is printed and aimed at. What is asserted is three times
 * it, and the gap is deliberate: this runs on whatever machine happens to have it, and a hard
 * 50 ms on a loaded one is a test that fails for reasons the code cannot fix.
 *
 * It is still a real gate, because it is set below what the defect actually measured. Before
 * REQ-PERF-013's per-turn spawn cap these were **365 ms** for a rescan and **308 ms** for the
 * log's first pages; after it, 42 ms and 28 ms. Anything that puts a process burst back into
 * one turn lands well past this line.
 */
const STALL_CEILING_MS = 150;
/** REQ-TST-055: "no interaction leaves the UI unresponsive for more than 1 s". */
const LATENCY_BUDGET_MS = 1_000;

/** What `ps` says about git processes still running against this workspace. */
const gitProcesses = (): string[] => {
  const out = execFileSync('ps', ['-eo', 'args'], { encoding: 'utf8' });
  return out.split('\n').filter((line) => /(^|\/)git\b/.test(line) && line.includes(root()));
};

describe('IT-TST-055 — a stress pass over 91 573 directories', function () {
  this.timeout(600_000);

  /** Printed at the end as one table, because the numbers are what this suite is for. */
  const measurements: Array<[string, string]> = [];
  const record = (what: string, value: string) => {
    measurements.push([what, value]);
    console.log(`  ${what.padEnd(46)} ${value}`);
  };

  after(() => {
    console.log('\n  stress pass — measurements');
    for (const [what, value] of measurements) console.log(`  ${what.padEnd(46)} ${value}`);
  });

  it('is the workspace REQ-TST-055 describes, at its stated size', () => {
    // The control for everything below: a stress pass over a workspace that turned out to be
    // small would pass every budget and prove nothing.
    const directories = Number(execFileSync('bash',
      ['-c', `find ${JSON.stringify(root())} -type d | wc -l`], { encoding: 'utf8' }).trim());
    const inner = Number(execFileSync('bash',
      ['-c', `find ${JSON.stringify(root())} -mindepth 2 -name .git -type d | wc -l`],
      { encoding: 'utf8' }).trim());
    record('directories on disk', directories.toLocaleString('en'));
    record('repositories inside the host tree', String(inner));
    assert.ok(directories > 85_000, `the workspace has ${directories} directories, not ~90 000`);
    assert.equal(inner, 60, `the host tree holds ${inner} inner repositories, not 60`);
  });

  it('carries the binary this pass needs to be slow, not merely large', () => {
    // The repository must be slow to load and answer, as one with many binary blobs is, so
    // that functions are pressed while others are still running. A directory count alone does not
    // give that: the walk is slow and every git command over it is not.
    const size = Number(execFileSync('bash',
      ['-c', `du -sm ${JSON.stringify(root())} | cut -f1`], { encoding: 'utf8' }).trim());
    const blobs = Number(execFileSync('bash',
      ['-c', `find ${JSON.stringify(root())}/assets -name '*.bin' | wc -l`], { encoding: 'utf8' }).trim());
    record('workspace on disk', `${(size / 1024).toFixed(1)} GB`);
    record('binary blobs', String(blobs));
    assert.equal(blobs, 200, `the workspace carries ${blobs} binary blobs, not 200`);
    assert.ok(size > 1_000, `the workspace is ${size} MB, which is not the slow repository asked for`);
  });

  it('discovers at scale without blocking the host, and says what it left out', async () => {
    const extension = await api();
    await extension.ready;

    const { maxLagMs, maxGcMs, gcPauses, elapsedMs } =
      await withEventLoopLag(() => extension.repositories.rescan());
    record('rescan, wall time', `${elapsedMs.toFixed(0)} ms`);
    record('rescan, worst event-loop stall', `${maxLagMs.toFixed(0)} ms`);
    // **Whose stall is it.** A pause is either work this extension is doing or the runtime
    // reclaiming what it allocated, and the two have opposite fixes.
    record('rescan, worst GC pause', `${maxGcMs.toFixed(0)} ms, over ${gcPauses} collections`);
    record('repositories discovered', String(extension.repositories.all.length));

    /**
     * **The stall ceiling, asserted.**
     *
     * Without REQ-PERF-013's spawn cap it measures 436 ms, and 365 ms with a discovery walk
     * that yields: the walk is not what blocks. Asserted rather than reported, so a return
     * of the stall fails.
     */
    if (maxLagMs >= STALL_BUDGET_MS) {
      record('⚠ stall past REQ-PERF-008', `${maxLagMs.toFixed(0)} ms — a finding, reported rather than tolerated`);
    }
    assert.ok(maxLagMs < STALL_CEILING_MS,
      `discovery blocked the extension host for ${maxLagMs.toFixed(0)} ms`);

    // **All of them, and this number is the acceptance of REQ-GIT-039.** It read 34 when the
    // default ceiling was 50 000 against a 97 498-directory tree: the walk spent its budget and
    // 27 repositories were not there. The default is 200 000 now, and the pass asserts what it
    // used to print.
    assert.equal(extension.repositories.all.length, 61,
      `discovery found ${extension.repositories.all.length} of the 61 repositories on disk`);
  });

  it('answers every surface while every surface is being driven at once', async () => {
    const extension = await api();
    const first = extension.repositories.all[0];
    assert.ok(first, 'no repository to drive');

    // Ten rounds of everything at once: a rescan, the changes tree, the log, the scope, and
    // a refresh: contention rather than a clean lane.
    const spam = async () => {
      for (let round = 0; round < 10; round += 1) {
        await Promise.all([
          extension.repositories.rescan(),
          extension.repositories.refresh(first.root),
          extension.graph.reload(),
          Promise.resolve(extension.changes.getChildren()),
          Promise.resolve(extension.scope.set({ kind: 'repositories', roots: [first.workspacePath] })),
          Promise.resolve(extension.scope.clear()),
        ]);
      }
    };

    const { worstMs, probes, elapsedMs } = await withCommandLatency(spam);
    record('ten rounds of every surface, wall time', `${(elapsedMs / 1000).toFixed(1)} s`);
    record('worst unrelated-command latency', `${worstMs.toFixed(0)} ms, over ${probes} probes`);

    // REQ-TST-055's latency bound. Stated against the round trip of *somebody else's* command, which
    // is what "the UI is unresponsive" means from outside this extension.
    assert.ok(worstMs < LATENCY_BUDGET_MS,
      `an unrelated command waited ${worstMs.toFixed(0)} ms while the surfaces were driven`);
  });

  it('keeps the main thread turning while the log pages', async () => {
    const extension = await api();
    const { maxLagMs, maxGcMs, gcPauses, elapsedMs } = await withEventLoopLag(async () => {
      await extension.graph.reload();
      // Page as a scroll does, five times over.
      for (let page = 0; page < 5; page += 1) {
        await extension.graph.receive({ kind: 'requestMore', after: null });
      }
    });
    record('log, first page plus five more', `${elapsedMs.toFixed(0)} ms`);
    record('log, worst event-loop stall', `${maxLagMs.toFixed(0)} ms`);
    record('log, worst GC pause', `${maxGcMs.toFixed(0)} ms, over ${gcPauses} collections`);
    record('log rows loaded', String(extension.graph.loaded));

    // REQ-PERF-008's 50 ms, and the stall ceiling.
    if (maxLagMs >= STALL_BUDGET_MS) {
      record('⚠ stall past REQ-PERF-008', `${maxLagMs.toFixed(0)} ms — a finding, reported rather than tolerated`);
    }
    assert.ok(maxLagMs < STALL_CEILING_MS,
      `the log's first pages blocked the extension host for ${maxLagMs.toFixed(0)} ms`);
  });

  it('answers a blame of a 2 MB binary while the rest is running', async () => {
    // A function pressed while another is still
    // running, and the binary is what makes "still running" true rather than theoretical.
    const extension = await api();
    const first = extension.repositories.all[0];
    assert.ok(first, 'no repository to drive');

    const blob = vscode.Uri.file(join(root(), 'assets', 'batch-0', 'blob-0.bin'));
    const document = await vscode.workspace.openTextDocument(blob).then(
      (opened) => opened, () => null);
    // A 2 MB binary may be refused by the editor, which is itself the honest answer: what is
    // being measured is that asking does not wedge the host, not that it succeeds.
    record('the 2 MB blob opened as a document', document ? 'yes' : 'no — the editor refused it');

    const { worstMs, probes, elapsedMs } = await withCommandLatency(async () => {
      await Promise.all([
        extension.repositories.rescan(),
        extension.graph.reload(),
        document
          ? vscode.window.showTextDocument(document, { preview: true })
            .then((editor) => extension.blame.annotate(editor), () => undefined)
          : Promise.resolve(),
        Promise.resolve(extension.changes.getChildren()),
      ]);
    });
    record('blame on a binary + rescan + log, wall time', `${(elapsedMs / 1000).toFixed(1)} s`);
    record('worst unrelated-command latency, that round', `${worstMs.toFixed(0)} ms, over ${probes} probes`);
    assert.ok(worstMs < LATENCY_BUDGET_MS,
      `an unrelated command waited ${worstMs.toFixed(0)} ms while a binary was blamed`);
  });

  /**
   * The History view shows history on a monorepo whose repositories are all discovered.
   *
   * Driven here rather than in `default` because the difference is
   * scale: 61 repositories being discovered, refreshed and indexed at once is the state the
   * view has to produce rows in, and one repository is not.
   */
  it('shows a file its history while every repository is being refreshed', async () => {
    const extension = await api();
    const first = extension.repositories.all[0];
    assert.ok(first, 'no repository to ask about');

    const file = join(root(), 'area-0', 'team-0', 'module-0', 'owner.txt');
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
    await vscode.window.showTextDocument(document);

    // Under load, deliberately: a rescan and a log page in flight is the state described.
    const busy = Promise.all([extension.repositories.rescan(), extension.graph.reload()]);
    await extension.history.show(vscode.Uri.file(file));
    await busy;

    await waitFor(() => extension.history.rows().some((row) => row.hash !== ''),
      'the history view to post a revision for a file that has one', 60_000);
    record('history rows for a tracked file', String(extension.history.rows().length));
  });

  it('leaves no git process behind', async () => {
    const extension = await api();
    await extension.repositories.rescan();
    // Waited for rather than sampled once: a process that is on its way out is not an orphan,
    // and REQ-ARC-025 is about the ones that never leave.
    await waitFor(() => gitProcesses().length === 0, 'every git process against this workspace to exit')
      .catch(() => undefined);
    const survivors = gitProcesses();
    record('git processes still running afterwards', String(survivors.length));
    assert.equal(survivors.length, 0,
      `${survivors.length} git process(es) outlived the pass:\n${survivors.join('\n')}`);
  });
});
