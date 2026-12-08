import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, git, reset, waitFor, write } from '../support/harness';

/**
 * The log's filter commands, each driven with the value its picker would have supplied.
 *
 * @covers REQ-LOG-118
 * @covers REQ-LOG-030
 *
 * **The dimensions were built; the way in was not.** `LogFilters` has carried branches, users,
 * dates, paths and text since WP-3.4, and REQ-LOG-030 has required them to combine
 * conjunctively for as long — the filters work on top of each other, not exclusively, and the
 * extension already did that. What it could not do
 * is let anyone choose an author or a date, and none of the filter commands appeared in a menu
 * or the palette.
 *
 * Each command takes its value here rather than opening its picker. That is why they take one:
 * a command whose only input is a modal cannot be exercised at all (REQ-TST-054).
 */
describe('IT-LOG-118 — filtering the log by more than one thing', function () {
  this.timeout(60_000);

  /** Rows the log is showing, which is the only honest evidence a filter did anything. */
  const rows = async (): Promise<number> => (await api()).graph.shown;

  const settle = async (expected: (count: number) => boolean, what: string): Promise<void> => {
    await waitFor(async () => expected(await rows()), what);
  };

  beforeEach(async () => {
    await reset();
    write('filtered.txt', 'one\n');
    git('add', '-A');
    git('-c', 'user.name=Filter Tester', '-c', 'user.email=filter@example.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'a commit to filter');
    await (await api()).graph.refresh();
    await settle((count) => count > 0, 'the log to show some commits');
  });

  afterEach(async () => {
    await vscode.commands.executeCommand('gongjubao.resetLogFilters');
    await reset();
  });

  it('shows nothing for an author who has never committed, and everything again after a reset', async () => {
    await vscode.commands.executeCommand('gongjubao.filterByUser', ['nobody@example.invalid']);
    await settle((count) => count === 0, 'the log to empty for an author with no commits');

    // The control for every assertion here: without it, a filter that broke the log entirely
    // would look exactly like a filter that worked.
    await vscode.commands.executeCommand('gongjubao.resetLogFilters');
    await settle((count) => count > 0, 'the log to fill again once the filter is cleared');
  });

  it('shows nothing before the repository existed', async () => {
    await vscode.commands.executeCommand('gongjubao.filterByDate', { until: '1970-01-02' });
    await settle((count) => count === 0, 'the log to empty for a date before any commit');
  });

  it('takes what git takes, not a format of its own', async () => {
    // `2 weeks ago` is git's parser, and the reason there is no date grammar in this
    // extension: VS Code has no date picker, so the box is free text and git reads it.
    await vscode.commands.executeCommand('gongjubao.filterByDate', { since: '2 weeks ago' });
    await settle((count) => count > 0, 'a relative date to be understood');
  });

  it('combines dimensions rather than replacing one with the next', async () => {
    // REQ-LOG-030's conjunction: the filters work on top of each other. Author matches and
    // date does not: the intersection is empty, which a replacing filter would not produce.
    await vscode.commands.executeCommand('gongjubao.filterByUser', ['filter@example.invalid']);
    await settle((count) => count > 0, 'the author filter to match');
    await vscode.commands.executeCommand('gongjubao.filterByDate', { until: '1970-01-02' });
    await settle((count) => count === 0, 'the two filters to intersect');
  });

  it('shows the branch it was asked for', async () => {
    const branch = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    await vscode.commands.executeCommand('gongjubao.filterByBranch', [`refs/heads/${branch}`]);
    await settle((count) => count > 0, 'the branch filter to show that branch');
  });

  it('empties for verified commits when none are signed, and fills for unverified', async () => {
    // **The one dimension git has no predicate for**, so it is applied to the commits a page
    // returned. The scratch repository commits with `--no-gpg-sign`, so every commit in it is
    // unverified — which makes both directions assertable without a key.
    await vscode.commands.executeCommand('gongjubao.filterBySignature', ['verified']);
    await settle((count) => count === 0, 'the log to empty when nothing is signed');

    await vscode.commands.executeCommand('gongjubao.filterBySignature', ['unverified']);
    await settle((count) => count > 0, 'the log to show unsigned commits');

    // Both selected is not a filter at all, which is what an empty selection means too.
    await vscode.commands.executeCommand('gongjubao.filterBySignature', ['verified', 'unverified']);
    await settle((count) => count > 0, 'both states to show everything');
  });

  it('keeps paging honest even while filtering out every row', async () => {
    // The seam that would break silently: `loaded` is the cursor `--skip` resumes from and
    // `more` is whether git had a full page to give. Deriving either from the *surviving* rows
    // would re-fetch commits already seen and stop paging on the first page with no match.
    // With `verified` on and nothing signed, every row is filtered out — and the log must
    // still know it has read the commits it read.
    await vscode.commands.executeCommand('gongjubao.filterBySignature', ['verified']);
    await settle((count) => count === 0, 'the filter to remove every row');

    // `loaded` is the cursor and `shown` is the screen: the page was read even though every
    // row of it was filtered out, which is the seam this asserts.
    assert.ok((await api()).graph.loaded > 0,
      'the page was not counted as read, so paging would re-fetch it');
    await vscode.commands.executeCommand('gongjubao.resetLogFilters');
    await settle((count) => count > 0, 'the log to recover every row once the filter is cleared');
  });

  it('reloads on request without disturbing what is shown', async () => {
    const before = await rows();
    await vscode.commands.executeCommand('gongjubao.refreshLog');
    await settle((count) => count >= before, 'the log to reload');
  });
});
