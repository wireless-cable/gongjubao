import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { REFRESH_DEBOUNCE } from '../../../src/core/repository/debounce';
import { api, reset, subcommandOf, waitFor, withEventLoopLag } from '../support/harness';

/**
 * A refresh is one git process (REQ-PERF-013).
 *
 * @covers REQ-PERF-013
 *
 * **Found by the stress pass.** `refreshState` ran five invocations per
 * repository — `status`, `symbolic-ref HEAD`, `rev-parse --verify HEAD`,
 * `rev-parse --is-shallow-repository`, `rev-parse --is-bare-repository` — on every rescan, and
 * a rescan runs on every `.git` change. On the 61-repository workspace that was 4 320 of the
 * pass's 5 598 git invocations, and `child_process.spawn`'s *synchronous* half costs **4.9 ms**
 * of extension-host main thread each: twenty-one seconds of blocked host for four answers
 * already present in the status output.
 *
 * **The count is asserted, and the wall time is not.** A millisecond budget on a machine of
 * unknown load is a flaky test; *"a refresh runs one git process"* is a fact about the code
 * that the executor's own observer reads exactly, and it is the thing that regresses — nothing
 * stops a sixth probe being added to `refreshState` except this.
 */
describe('IT-PERF-013 — refreshing a repository runs one git process', function () {
  this.timeout(60_000);

  before(async () => {
    await reset();
  });

  it('runs exactly one invocation per repository in a rescan', async () => {
    const extension = await api();
    const before = extension.repositories.all.length;
    // The control: with no repository there is nothing to count and any number passes.
    assert.ok(before >= 1, 'no repository is open, so this test cannot fail');
    // **Only the rescan's processes, so the Log is hidden.** The observer sees every git process, and a
    // visible Log answers a ref event with its own `for-each-ref` 150 ms later. Under load (sha256Reftable,
    // four windows) the reset's last ref event can come late, and that listing then lands inside this
    // count: "ran 3 git processes: for-each-ref, rev-parse, status".
    await vscode.commands.executeCommand('workbench.action.closePanel');
    // A timer it set while visible now finds it hidden and runs no git (`refsMoved`).
    await waitFor(() => !extension.graph.visible, 'the Log to be hidden');
    // **Only the rescan's own refresh.** A watcher event of an earlier write (the reset's, or the suite
    // before's) can still be on its way, and its debounced status then lands inside the count: "ran 2
    // statuses". So the count starts once no refresh has been scheduled or running for longer than the
    // debounce window, in which such an event would have scheduled one.
    // A status shorter than one poll is seen through the observer.
    let busy = Date.now();
    const stirring = extension.repositories.git.observe(() => { busy = Date.now(); });
    try {
      await waitFor(() => {
        if (extension.repositories.refreshing) busy = Date.now();
        return Date.now() - busy > REFRESH_DEBOUNCE.maxWait;
      }, 'the repository to be idle', 15_000);
    } finally {
      stirring.dispose();
    }

    const invocations: string[][] = [];
    const watching = extension.repositories.git.observe((record) => {
      invocations.push([...record.args]);
    });
    try {
      await extension.repositories.rescan();
    } finally {
      watching.dispose();
    }

    // **Only this repository's own state.** A rescan also writes the registry and may touch
    // other surfaces; what REQ-PERF-013 bounds is the per-repository refresh, and `status` is
    // the one invocation it is allowed.
    // `subcommandOf` rather than `args[0]`: every invocation carries this extension's `-c`
    // configuration pairs in front of the subcommand (REQ-GIT-020).
    const statuses = invocations.filter((args) => subcommandOf(args) === 'status');
    assert.equal(statuses.length, before,
      `a rescan of ${before} repositories ran ${statuses.length} statuses`);

    // The four that are gone, named rather than counted, so a regression says which came back.
    const gone = invocations.filter((args) =>
      subcommandOf(args) === 'symbolic-ref'
      || (subcommandOf(args) === 'rev-parse' && args.some((arg) =>
        arg === 'HEAD' || arg === '--is-shallow-repository' || arg === '--is-bare-repository')));
    assert.deepEqual(gone, [],
      `a refresh asked git for something the status output already carries: ${
        gone.map((args) => args.join(' ')).join(' | ')}`);

    // The whole budget, so an invocation added anywhere in the refresh path is visible here
    // rather than only the four that were removed.
    assert.ok(invocations.length <= before * 2,
      `a rescan of ${before} repositories ran ${invocations.length} git processes: ${
        invocations.map(subcommandOf).join(', ')}`);
  });

  it('spreads a burst of commands across turns rather than starting them all at once', async () => {
    /**
     * **The bound that no caller could provide.** Every one of them bounds *itself* —
     * `mapWithConcurrency` holds eight repositories, the log runs one page at a time — and
     * none can see the others. Measured on the first rescan of the 61-repository stress
     * workspace: the refresh's processes and the log indexer's first build landed in one turn,
     * ~305 of them and **353 ms** of blocked host, with every bound involved respected.
     *
     * **Sixty at once, and the number was chosen by watching the control rather than by
     * taste.** Twenty was tried first and does not discriminate: twenty processes at ~5 ms is
     * about 100 ms with the cap lifted, which passes a ceiling loose enough not to flake. Sixty
     * is the size of the burst the defect actually produced, and it separates cleanly — under
     * 100 ms with the cap, past 250 ms without it.
     */
    const extension = await api();
    const [repository] = extension.repositories.all;
    assert.ok(repository, 'no repository to run commands in');
    const git = extension.repositories.git;
    const burst = async (): Promise<number> => (await withEventLoopLag(() => Promise.all(
      Array.from({ length: 60 }, () => git.run(['rev-parse', 'HEAD'], { cwd: repository.root }))))).maxLagMs;

    /**
     * **Against a control in the same run, not against a wall clock.** A fixed 100 ms held
     * on a quiet machine and failed under load at 182 ms (minimum) and 113 ms
     * (sha256Reftable), four VS Code windows at once on 16 cores: the lag timer also counts the
     * time the host is not scheduled at all, which no cap can change. So the burst runs again with
     * the cap lifted, under the same load, and the cap must cut the stall to under a quarter.
     * Measured quiet, three runs: 6–21 ms capped, 390–412 ms lifted; and with the control left
     * capped (the probe that this can fail) 14–19 ms, where halving still passed one run in three
     * and a quarter fails all three. The best of three capped bursts, because a stall from being
     * descheduled lands on one burst, not on all three.
     */
    const capped = [await burst(), await burst(), await burst()];
    const executor = git.constructor as unknown as { SPAWNS_PER_TURN: number };
    const cap = executor.SPAWNS_PER_TURN;
    assert.equal(cap, 2, 'the cap is not where this test lifts it, so the control below would measure nothing');
    executor.SPAWNS_PER_TURN = Number.POSITIVE_INFINITY;
    let uncapped: number;
    try {
      uncapped = await burst();
    } finally {
      executor.SPAWNS_PER_TURN = cap;
    }
    const best = Math.min(...capped);
    assert.ok(best * 4 < uncapped,
      `sixty concurrent commands blocked the extension host for ${best.toFixed(0)} ms at best of three (${
        capped.map((each) => each.toFixed(0)).join(', ')}), against ${uncapped.toFixed(0)} ms with the cap lifted`);
  });

  it('still reads the branch, the head and the shallow flag out of that one process', async () => {
    // The four probes were removed because the status output already carries their answers —
    // so what matters is that the *state* is unchanged, not merely that the processes are gone.
    const extension = await api();
    const [repository] = extension.repositories.all;
    assert.ok(repository, 'no repository to read the state of');
    assert.equal(repository.state.branch, 'main');
    assert.equal(repository.state.hasCommits, true);
    assert.equal(repository.state.detached, false);
    assert.equal(repository.state.shallow, false);
  });
});
