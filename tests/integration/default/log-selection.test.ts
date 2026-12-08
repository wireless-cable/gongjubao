import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, git, waitFor, subcommandOf, quiesce } from '../support/harness';

/**
 * Selecting two commits, and the comparison that has been waiting for it.
 *
 * @covers REQ-LOG-116, REQ-LOG-117
 *
 * Without the fix Compare Versions could not be used in the Log, because it let no more than
 * one row be selected. Measured, and the whole chain existed
 * except one link: `COMMIT_MENU` has carried **Compare Versions** with `selection: 'two'`
 * since WP-3.6, `selectionMode()` has returned a compare mode for two hashes, and the command
 * was registered — while the `select` protocol message carried one hash and the webview held
 * one selection. The rule was right and unevaluated for three phases.
 *
 * These drive the *protocol*, which is the seam the webview talks through, so what is asserted
 * is what the extension does when two hashes arrive — not what a page happens to render.
 */
describe('IT-LOG-116 — two commits selected, and what the extension does with them', function () {
  this.timeout(60_000);

  before(async () => {
    await reset();
    // **Three commits, made here.** `reset()` returns the fixture to its *seed* commit, so
    // after it the repository has exactly one commit and there is no pair to select. The
    // first run of this suite reported "no diff was run; saw show, show" for exactly that
    // reason: two hashes went in, one survived `selectionMode`'s deduplication of an
    // `undefined`, and the single-commit path ran.
    for (const step of ['one', 'two', 'three']) {
      write(`selection-${step}.txt`, `${step}\n`);
      git('add', '-A');
      git('commit', '-m', `selection fixture ${step}`);
    }
    await (await api()).graph.refresh();
    // The watcher's refresh for these commits comes about 420 ms after them (REQ-GIT-012's
    // debounce), and every refresh lists the Compare view's roots again. Landing after the Compare
    // Versions case, it ran a `diff --name-status` inside the last case's single-commit window. It
    // landed in time only when the first case was slow, which it is not when an earlier suite has
    // already resolved the Log (IT-LOG-009, IT-LOG-115, IT-LOG-121).
    await quiesce((await api()).repositories);
  });

  /** The three most recent commits, newest first — the order the log shows them in. */
  const recent = (): string[] =>
    git('log', '--format=%H', '--max-count=3').trim().split('\n');

  /**
   * Whether an invocation is the one being looked for.
   *
   * `subcommandOf` rather than `args[0]`: the executor prepends `-c` pairs — `core.quotepath`
   * and the rest of the pinned environment — so the first argument is `-c`, not the
   * subcommand. Reading `args[0]` reported "saw -c, -c" and found nothing.
   */
  const ran = (args: readonly string[], subcommand: string): boolean =>
    subcommandOf(args) === subcommand && args.includes('--name-status');

  /** Every git invocation made while `work` runs. */
  const observing = async (work: () => Promise<void>): Promise<string[][]> => {
    const seen: string[][] = [];
    const extension = await api();
    const observer = extension.repositories.git.observe((record) => seen.push([...record.args]));
    try {
      await work();
    } finally {
      observer.dispose();
    }
    return seen;
  };

  it('asks git what differs between the two, in history order', async () => {
    const extension = await api();
    await vscode.commands.executeCommand('gongjubao.graph.focus');
    await waitFor(() => extension.graph.loaded > 0, 'the log to load', 30_000);

    const [newest, , oldest] = recent();
    // Selected **newest first**, which is the order a user clicking down the log produces —
    // and the opposite of the order the comparison should run in.
    const seen = await observing(async () => {
      await extension.graph.receive({ kind: 'select', hashes: [newest, oldest] });
    });

    const diff = seen.find((args) => ran(args, 'diff'));
    assert.ok(diff, `no diff was run; saw ${seen.map((args) => subcommandOf(args)).join(', ')}`);

    // **The direction is the log's, not the click's.** `selectionMode` reads its list back to
    // front, so click order would have produced `diff <newest> <oldest>` here — "what changed
    // going backwards in time", which is not what anyone means by comparing two commits.
    const at = diff.indexOf('--end-of-options');
    assert.deepEqual(diff.slice(at + 1), [oldest, newest],
      'the older commit must be the left-hand side whichever order they were clicked');
  });

  it('gives the same answer when the two are clicked the other way round', async () => {
    const extension = await api();
    const [newest, , oldest] = recent();
    const seen = await observing(async () => {
      await extension.graph.receive({ kind: 'select', hashes: [oldest, newest] });
    });
    const diff = seen.find((args) => ran(args, 'diff'))!;
    const at = diff.indexOf('--end-of-options');
    assert.deepEqual(diff.slice(at + 1), [oldest, newest]);
  });

  it('shows one commit its own changed files, not a diff', async () => {
    // The control for both cases above: a single selection must still take the `git show`
    // path, or the two-commit behaviour would be indistinguishable from a regression that
    // sent everything through `diff`.
    const extension = await api();
    const [newest] = recent();
    const seen = await observing(async () => {
      await extension.graph.receive({ kind: 'select', hashes: [newest] });
    });
    assert.ok(seen.some((args) => ran(args, 'show')));
    assert.ok(!seen.some((args) => ran(args, 'diff')));
  });

  it('runs Compare Versions on the pair the menu was opened over', async () => {
    /**
     * **The report:** *"selecting 2 commits in the log and then selecting compare versions
     * shall compare the differences between those 2 commits. Currently it opens an input
     * asking for which commit compare it against."*
     *
     * The `invoke` message carried **one** hash, so the command saw a lone commit and fell
     * through to `pickRevision` — a quick pick, over a selection that had already named both
     * sides. This drives the message the menu now sends and asserts the diff it produces.
     */
    const extension = await api();
    const [newest, , oldest] = recent();
    const seen = await observing(async () => {
      await extension.graph.receive({
        kind: 'invoke', command: 'gongjubao.compareVersions', hash: oldest, other: newest,
      });
    });
    const diff = seen.find((args) => subcommandOf(args) === 'diff' && args.includes('--name-status'));
    assert.ok(diff, `no diff was run; saw ${seen.map((args) => subcommandOf(args)).join(', ')}`);
    const at = diff.indexOf('--end-of-options');
    // Up to the pathspec's `--`, which the Compare view's listing ends with (REQ-DIF-114).
    assert.deepEqual(diff.slice(at + 1, diff.indexOf('--', at + 1)), [oldest, newest],
      'Compare Versions must diff the two named commits, oldest first');
  });

  it('refuses a second hash that is not one', async () => {
    // REQ-ARC-030: `other` reaches `executeCommand` as an argument, so it is checked like the
    // first. Without the check a page could name a revision *expression* as the left side.
    const extension = await api();
    const [newest] = recent();
    const seen = await observing(async () => {
      await extension.graph.receive({
        kind: 'invoke', command: 'gongjubao.compareVersions', hash: newest, other: 'HEAD@{1}',
      });
    });
    assert.ok(!seen.some((args) => args.some((arg) => arg.includes('HEAD@{1}'))));
  });

  it('ignores anything in the list that is not a commit hash', async () => {
    // A webview message is untrusted input (REQ-ARC-030), and this one carries an array now.
    // A page sending a revision *expression* — `HEAD@{1}`, `main^{/regex}` — would otherwise
    // have the extension resolve a different commit than the one it names.
    const extension = await api();
    const [newest] = recent();
    const seen = await observing(async () => {
      await extension.graph.receive({
        kind: 'select',
        hashes: [newest, 'HEAD@{1}', '--upload-pack=evil', ''],
      });
    });
    // One survives the filter, so this is the single-commit path and not a comparison.
    assert.ok(seen.some((args) => ran(args, 'show')));
    assert.ok(!seen.some((args) => ran(args, 'diff')));
    assert.ok(!seen.some((args) => args.some((arg) => arg.includes('HEAD@{1}') || arg.includes('evil'))));
  });
});
