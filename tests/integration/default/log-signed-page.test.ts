import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, signedCommits, waitFor } from '../support/harness';

/**
 * A page of a signed repository does not verify every signature.
 *
 * @covers REQ-LOG-115
 *
 * **Measured by E, and again by B:** `%G?` runs the verifier once per *signed*
 * commit, so `git log` over 200 ssh-signed commits took 1 247 ms with it and 3 ms without — and
 * the Log asked for it on every page, though only REQ-LOG-118's filter reads it there. Unsigned
 * commits cost nothing, which is why no fixture had shown it.
 *
 * The page's format is asserted, and its git time against `VERIFIED_MS`; with the filter on,
 * the page asks for `%G?` again and the filter still finds exactly the signed commits.
 *
 * `VERIFIED_MS`: a 100 ms bound failed in `minimum` at 104 ms under load, at a commit that had passed an
 * hour before. The case is about verifying or not, 3 ms against
 * 1 247 ms, so the bound sits between them with room for load on both sides; the filtered page, which does
 * verify, must be over it (the control that the bound still tells the two apart).
 */
const VERIFIED_MS = 500;
describe('IT-PERF-114 — a page of 200 signed commits is drawn without verifying them', function () {
  this.timeout(180_000);

  let unsign = () => undefined as void;
  const pages: { args: readonly string[]; durationMs: number }[] = [];
  const format = (args: readonly string[]) => args.find((arg) => arg.startsWith('--format=')) ?? '';

  before(async () => {
    await reset();
    unsign = signedCommits(200);
    await (await api()).repositories.rescan();
  });

  after(async () => {
    await vscode.commands.executeCommand('gongjubao.resetLogFilters');
    unsign();
    await reset();
  });

  /** Reload, and the graph's own `git log` invocations while it ran. */
  async function reloadObserved(): Promise<typeof pages> {
    const extension = await api();
    pages.length = 0;
    const watching = extension.repositories.git.observe((record) => {
      if (record.args.includes('log') && record.args.includes('--date-order')) {
        pages.push({ args: [...record.args], durationMs: record.durationMs });
      }
    });
    try {
      await extension.graph.reload();
    } finally {
      watching.dispose();
    }
    return pages;
  }

  it('asks for no signature on the page, and takes its git time from the walk alone', async () => {
    // The control: git itself says these 200 are signed and good, so a page that verified them
    // would pay the verifier 200 times.
    const states = git('log', '-n', '200', '--format=%G?').split('\n').filter(Boolean);
    assert.equal(states.filter((state) => state === 'G').length, 200, `the fixture is not 200 good signatures: ${[...new Set(states)].join(',')}`);

    const [page] = await reloadObserved();
    assert.ok(page, 'the reload ran no git log page');
    assert.ok(!format(page.args).includes('%G?'), `the page asked for signatures: ${format(page.args)}`);
    assert.ok(page.durationMs <= VERIFIED_MS, `the page took ${page.durationMs} ms of git, over ${VERIFIED_MS}`);
  });

  it('asks for signatures when the signature filter is on, and finds exactly the signed commits', async () => {
    const extension = await api();
    await vscode.commands.executeCommand('gongjubao.filterBySignature', ['verified']);
    await waitFor(() => extension.graph.shown === 200, `the 200 signed commits, shown ${extension.graph.shown}`);
    const [page] = await reloadObserved();
    assert.ok(page && format(page.args).includes('%G?'), 'the filtered page did not ask for signatures');
    assert.ok(page.durationMs > VERIFIED_MS, `the verifying page took ${page.durationMs} ms of git, not over ${VERIFIED_MS}: the bound no longer tells verifying from not`);
    assert.equal(extension.graph.shown, 200);
    assert.ok(extension.graph.loaded > 200, 'the unsigned seed commit was not read, so the filter removed nothing');
  });
});
