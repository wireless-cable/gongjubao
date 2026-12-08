import * as assert from 'node:assert/strict';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, git, reset, root, shownTitles, waitFor, write } from '../support/harness';

/**
 * File history's branch scope (REQ-HIS-003): the current branch by default, every branch on
 * request, and a commit sought outside the scope said rather than hidden.
 *
 * Without the fix `setScope` was reachable only from `revealCommit`, and `revealCommit` from
 * nothing: there was no way to ask for every branch, and Show History from the Log's file
 * list forgot which commit the file was chosen in.
 */

const window = vscode.window as unknown as Record<string, unknown>;

/** `scoped.txt` committed on `main`, then changed on `elsewhere`, which `main` does not contain. */
function twoBranches(): { onMain: string; elsewhere: string } {
  write('scoped.txt', 'on main\n');
  git('add', '--', 'scoped.txt');
  git('commit', '-q', '--no-gpg-sign', '-m', 'scoped on main');
  const onMain = git('rev-parse', 'HEAD').trim();
  git('checkout', '-q', '-b', 'elsewhere');
  write('scoped.txt', 'elsewhere\n');
  git('commit', '-q', '--no-gpg-sign', '-am', 'scoped elsewhere');
  const elsewhere = git('rev-parse', 'HEAD').trim();
  git('checkout', '-q', 'main');
  return { onMain, elsewhere };
}

/** Flip the scope from the title bar; the command resolves to the scope it set. */
const toggle = async (): Promise<unknown> => vscode.commands.executeCommand('gongjubao.toggleHistoryAllBranches');

async function cleanUp(): Promise<void> {
  if (await toggle() !== 'currentBranch') await toggle();
  git('checkout', '-q', '--force', 'main');
  try {
    git('branch', '-D', 'elsewhere');
  } catch {
    // Not created.
  }
  await reset();
}

const file = (): vscode.Uri => vscode.Uri.file(join(root(), 'scoped.txt'));
const hashes = async (): Promise<string[]> => (await api()).history.rows().map((row) => row.hash);

/**
 * IT-HIS-003 — the current branch by default; every branch from the title-bar toggle.
 *
 * @covers REQ-HIS-003
 */
describe('IT-HIS-003 — file history is the current branch until every branch is asked for', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => cleanUp());

  it('leaves out the other branch\'s commit, shows it after the toggle, and leaves it out again', async () => {
    const { onMain, elsewhere } = twoBranches();
    await vscode.commands.executeCommand('gongjubao.showHistory', file());
    await waitFor(async () => (await hashes()).some((hash) => onMain.startsWith(hash)), 'main\'s commit in the history');
    assert.ok(!(await hashes()).some((hash) => elsewhere.startsWith(hash)), 'the default scope is the current branch');

    // The title bar offers the other scope, one title at a time.
    const shown = () => shownTitles('view/title', 'gongjubao.history', ['gongjubao.toggleHistoryAllBranches', 'gongjubao.showCurrentBranchInHistory']);
    assert.deepEqual(await shown(), ['Show All Branches in History']);
    assert.equal(await toggle(), 'allBranches');
    await waitFor(async () => (await hashes()).some((hash) => elsewhere.startsWith(hash)), 'the other branch\'s commit');
    assert.deepEqual(await shown(), ['Show Current Branch in History']);

    assert.equal(await vscode.commands.executeCommand('gongjubao.showCurrentBranchInHistory'), 'currentBranch');
    await waitFor(async () => !(await hashes()).some((hash) => elsewhere.startsWith(hash)), 'the current branch only again');
    assert.deepEqual(await shown(), ['Show All Branches in History']);
  });
});

/**
 * IT-HIS-004 — a commit the Log names, outside the scope, is said and the scope offered.
 *
 * @covers REQ-HIS-003
 */
describe('IT-HIS-004 — Show History for a commit outside the current branch says so and offers every branch', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => cleanUp());

  async function showHistoryFor(hash: string, answer: (buttons: string[]) => string | undefined): Promise<string[]> {
    const said: string[] = [];
    const saved = window.showWarningMessage;
    window.showWarningMessage = async (text: string, ...buttons: string[]) => {
      said.push(text);
      return answer(buttons);
    };
    try {
      await vscode.commands.executeCommand('gongjubao.showHistory', file(), hash);
    } finally {
      window.showWarningMessage = saved;
    }
    return said;
  }

  it('says nothing for a commit the current branch contains (the control)', async () => {
    const { onMain } = twoBranches();
    assert.deepEqual(await showHistoryFor(onMain, () => undefined), []);
  });

  it('names the commit and the file, and widening shows the commit', async () => {
    const { elsewhere } = twoBranches();
    const said = await showHistoryFor(elsewhere, (buttons) => buttons.find((button) => /all branches/i.test(button)));
    assert.equal(said.length, 1);
    assert.ok(said[0]?.includes(elsewhere.slice(0, 8)), String(said[0]));
    assert.ok(said[0]?.includes('scoped.txt'), String(said[0]));
    assert.ok((await hashes()).some((hash) => elsewhere.startsWith(hash)), 'the sought commit is now among the rows');
  });

  it('leaves the scope alone when the offer is dismissed', async () => {
    const { elsewhere } = twoBranches();
    assert.equal((await showHistoryFor(elsewhere, () => undefined)).length, 1);
    assert.ok(!(await hashes()).some((hash) => elsewhere.startsWith(hash)), 'still the current branch only');
  });
});
