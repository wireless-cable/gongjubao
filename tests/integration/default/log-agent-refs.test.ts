import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, giveBackViews, openLog, reset, waitFor, write } from '../support/harness';

/**
 * Agent session refs are hidden by default.
 *
 * @covers REQ-LOG-136
 *
 * VS Code's agent host (1.133 and later) keeps a checkpoint of every chat turn under `refs/agents/`. The fixture
 * makes them with the commands it runs (`agentHostCheckpointService.ts`, `agentHostGitService.ts` in
 * microsoft/vscode): `commit-tree` of a parentless *baseline checkpoint*, then a *turn N start* and a *turn N* commit
 * on it, and `update-ref` of `refs/agents/<session>/checkpoints/turn/<n>`; a peer chat's ref under
 * `refs/agents/chats/<key>/`. One more agent ref points at `main`'s tip: that commit stays, because `main` reaches it.
 * The legacy chat extension's `refs/sessions/<id>/checkpoints/turn/<n>` is hidden too; a
 * `refs/sessions/x` that is no checkpoint is the control that stays.
 */
const SESSION = 'bf229ac5-f117-496e-858b-f49147ad3c1c';
const SUBJECT = `Agent host session ${SESSION}`;
const configuration = () => vscode.workspace.getConfiguration('gongjubao.log');

describe('IT-LOG-136 — the agent host\'s checkpoint commits are not in the Log unless asked for', function () {
  this.timeout(60_000);

  const shown = async (): Promise<number> => (await api()).graph.shown;
  const refresh = async (): Promise<void> => (await api()).graph.refresh();
  let userRows = 0;

  after(giveBackViews);
  before(async () => {
    await reset();
    await openLog();
    write('agent.txt', 'one\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'a commit of the user');
    await refresh();
    await waitFor(async () => (await shown()) > 0, 'the Log to show the user\'s commits');
    userRows = await shown();

    const tree = git('rev-parse', 'HEAD^{tree}').trim();
    const baseline = git('commit-tree', tree, '-m', `${SUBJECT} - baseline checkpoint`).trim();
    git('update-ref', `refs/agents/${SESSION}/checkpoints/turn/0`, baseline);
    const start = git('commit-tree', tree, '-p', baseline, '-m', `${SUBJECT} - turn 1 start`).trim();
    const turn = git('commit-tree', tree, '-p', start, '-m', `${SUBJECT} - turn 1`).trim();
    git('update-ref', `refs/agents/${SESSION}/checkpoints/turn/1`, turn);
    git('update-ref', 'refs/agents/chats/0123456789abcdef/checkpoints/turn/1', turn);
    git('update-ref', `refs/agents/${SESSION}/checkpoints/turn/2`, 'HEAD');
    git('update-ref', 'refs/sessions/legacy-id/checkpoints/turn/1', git('commit-tree', tree, '-m', 'a legacy checkpoint').trim());
    git('update-ref', 'refs/sessions/x', git('commit-tree', tree, '-m', 'a sessions ref that is no checkpoint').trim());
    // The control on the fixture: git's own `--all` sees every commit this test hides.
    const all = git('log', '--all', '--format=%s').split('\n');
    assert.equal(all.filter((line) => line.startsWith(SUBJECT)).length, 3);
    assert.ok(all.includes('a legacy checkpoint') && all.includes('a sessions ref that is no checkpoint'));
  });

  afterEach(async () => {
    await (await api()).graph.receive({ kind: 'setFilterText', text: '', regex: false, matchCase: false });
    await configuration().update('showAgentCheckpoints', undefined, vscode.ConfigurationTarget.Global);
  });

  after(async () => {
    for (const ref of git('for-each-ref', '--format=%(refname)', 'refs/agents/', 'refs/sessions/').split('\n').filter(Boolean)) git('update-ref', '-d', ref);
    await reset();
  });

  it('shows the rows of before and the refs/sessions/x control, by default', async () => {
    await refresh();
    assert.equal(await shown(), userRows + 1, 'the agent and legacy checkpoints are not drawn; refs/sessions/x is');
  });

  it('a ref event that arrives while a reload reads the refs reloads no second time (the first case\'s flake)', async () => {
    // The gate's flake (sha256Reftable, 0 !== 3): `before` moves refs, the watcher's event lands while the first case's
    // refresh runs, its timer compares the new refs with the tips of the drawing before, and a second, quiet reload
    // starts after the refresh: `shown` is 0 when the case reads it. Held here, without a timer: the refresh waits
    // inside its reload, before it reads the tips, and the timer's step (`refsSettled`) is called directly.
    type Inside = {
      refreshAvailableActions(): Promise<void>; refsSettled(): Promise<void>; refTips(...args: unknown[]): Promise<string>;
      load(skip: number, ...rest: unknown[]): Promise<void>;
    };
    const graph = (await api()).graph as unknown as Inside;
    await refresh();
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let entered = (): void => undefined;
    const inside = new Promise<void>((resolve) => { entered = resolve; });
    const actions = graph.refreshAvailableActions;
    const load = graph.load;
    const refTips = graph.refTips;
    let firstPages = 0;
    let tipReads = 0;
    graph.refreshAvailableActions = async function (this: Inside) { entered(); await held; return actions.call(this); };
    graph.load = function (this: Inside, skip, ...rest) { if (skip === 0) firstPages += 1; return load.call(this, skip, ...rest); };
    try {
      const running = refresh();
      await inside;
      // Only from here: an event of the refs that `before` wrote can still compare until the refresh holds the Log's work.
      graph.refTips = function (this: Inside, ...args) { tipReads += 1; return refTips.apply(this, args); };
      git('update-ref', 'refs/sessions/y', 'HEAD');
      const compared = graph.refsSettled();
      assert.equal(tipReads, 0, 'the refs are not compared while a reload that will read them runs');
      release();
      await running;
      await compared;
      await waitFor(() => (graph as unknown as { diagnostics(): { workChain: { depth: number } } }).diagnostics().workChain.depth === 0,
        'the Log\'s work to be done');
      assert.equal(firstPages, 1, 'the refresh\'s own walk, and none for an event it has already read');
      assert.equal(await shown(), userRows + 1, 'refs/sessions/y is at HEAD: the rows of the first case');
    } finally {
      release();
      for (const name of ['refreshAvailableActions', 'load', 'refTips'] as const) delete (graph as Partial<Inside>)[name];
      git('update-ref', '-d', 'refs/sessions/y');
    }
  });

  it('finds none of them by their subject', async () => {
    await (await api()).graph.receive({ kind: 'setFilterText', text: SUBJECT, regex: false, matchCase: false });
    await waitFor(async () => (await shown()) === 0, 'a search for the agent subject to find nothing');
  });

  it('shows them, and only them more, with gongjubao.log.showAgentCheckpoints on', async () => {
    await configuration().update('showAgentCheckpoints', true, vscode.ConfigurationTarget.Global);
    // No refresh: the setting reloads the Log by itself.
    await waitFor(async () => (await shown()) === userRows + 5, `the Log to show ${userRows} + 5 rows`);
    await (await api()).graph.receive({ kind: 'setFilterText', text: SUBJECT, regex: false, matchCase: false });
    await waitFor(async () => (await shown()) === 3, 'a search for the agent subject to find its three commits');
  });
});
