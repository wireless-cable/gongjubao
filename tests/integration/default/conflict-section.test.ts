import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { rowContext } from '../../../src/core/tree-page';
import { api, reset, write, remove, waitFor, git, root, statusOf, dropBackupRefs, type PageMessage, hideChanges } from '../support/harness';

/**
 * The Conflicts section at the top of Changes (DESIGN.md §11.8).
 *
 * @covers REQ-CNF-034
 *
 * Tier 2 cannot click inside a webview, so it sends the page's own messages to the host (`receive`) and reads what the
 * host sent back (`posted`), as IT-CMT-090 does.
 */

async function drawn(): Promise<PageMessage> {
  const { changesPage } = await api();
  const before = changesPage.posted[changesPage.posted.length - 1];
  await changesPage.receive({ type: 'ready' });
  await waitFor(() => changesPage.posted[changesPage.posted.length - 1] !== before, 'the page to be drawn');
  return changesPage.posted[changesPage.posted.length - 1]!;
}
const rowOf = (page: PageMessage, label: string) => page.rows.find((row) => row.label === label);

/** A merge of `incoming` into main that conflicts in one.txt and two.txt (both modified) and gone.txt (deleted by them). */
async function conflicted(): Promise<void> {
  for (const file of ['one.txt', 'two.txt', 'gone.txt', 'other.txt']) write(file, 'base\n');
  git('add', '--', 'one.txt', 'two.txt', 'gone.txt', 'other.txt');
  git('commit', '-q', '--no-gpg-sign', '-m', 'base');
  git('checkout', '-q', '-B', 'incoming');
  write('one.txt', 'theirs\n');
  write('two.txt', 'theirs\n');
  remove('gone.txt');
  git('add', '-A', '--', 'one.txt', 'two.txt', 'gone.txt');
  git('commit', '-q', '--no-gpg-sign', '-m', 'theirs');
  git('checkout', '-q', 'main');
  for (const file of ['one.txt', 'two.txt', 'gone.txt']) write(file, 'ours\n');
  git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
  try {
    git('merge', 'incoming');
  } catch {
    // The conflict is the point.
  }
  write('other.txt', 'an ordinary change\n');
  await (await api()).repositories.rescan();
}

async function cleanup(): Promise<void> {
  for (const args of [['merge', '--abort'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'incoming']]) {
    try {
      git(...args);
    } catch {
      // Already in that state.
    }
  }
  dropBackupRefs();
  await reset();
}

describe('IT-CNF-034 — the Conflicts section at the top of Changes', function () {
  this.timeout(60_000);
  beforeEach(async () => {
    await reset();
    await hideChanges();
    await conflicted();
  });
  afterEach(cleanup);

  it('lists the conflicted files above Staged with their type, and leaves Unstaged the ordinary change', async () => {
    const page = await drawn();
    const top = page.rows.filter((row) => row.level === 1).map((row) => row.viewItem);
    assert.deepEqual(top.filter((item) => item.startsWith('section.')), ['section.conflicts', 'section.unstaged'], JSON.stringify(top));
    const conflicts = page.rows.find((row) => row.viewItem === 'section.conflicts')!;
    assert.equal(conflicts.label, 'Conflicts (3)');
    assert.deepEqual(['one.txt', 'two.txt', 'gone.txt'].map((label) => [label, rowOf(page, label)?.viewItem]),
      [['one.txt', 'file.conflicted'], ['two.txt', 'file.conflicted'], ['gone.txt', 'file.conflicted.deletion']]);
    assert.match(rowOf(page, 'one.txt')!.name, /both modified/);
    assert.match(rowOf(page, 'gone.txt')!.name, /deleted by them/);
    assert.deepEqual(page.actions['file.conflicted']?.map((action) => action.command),
      ['gongjubao.showLocalVersion', 'gongjubao.openMergeEditor', 'gongjubao.acceptYours', 'gongjubao.acceptTheirs']);
    assert.deepEqual(page.actions['file.conflicted.deletion']?.map((action) => action.command), ['gongjubao.keepModified', 'gongjubao.keepDeleted']);
  });

  it('has no box on the section, so one click cannot stage every conflicted file, markers and all; a file keeps its own', async () => {
    const page = await drawn();
    const section = page.rows.find((row) => row.viewItem === 'section.conflicts')!;
    assert.equal(section.mark, null, 'no box on Conflicts');
    assert.equal(rowOf(page, 'one.txt')?.mark, 'unchecked', 'one.txt keeps its box');
    const { changesPage } = await api();
    await changesPage.receive({ type: 'toggle', id: section.id, checked: true });
    await (await api()).repositories.rescan();
    for (const file of ['one.txt', 'two.txt', 'gone.txt']) {
      assert.notEqual(git('ls-files', '-u', '--', file).trim(), '', `a toggle sent for the section anyway leaves ${file} unmerged`);
    }
  });

  it('takes theirs for the whole selection from one row\'s action, and the section goes once the last file is resolved', async () => {
    const { changesPage } = await api();
    const page = await drawn();
    const one = rowOf(page, 'one.txt')!;
    const two = rowOf(page, 'two.txt')!;
    await changesPage.receive({ type: 'select', ids: [one.id, two.id], focus: two.id });
    await vscode.commands.executeCommand('gongjubao.acceptTheirs', rowContext(two.id, two.viewItem));
    await waitFor(() => statusOf('one.txt') === 'M ' && statusOf('two.txt') === 'M ', 'both taken from theirs and staged');
    assert.equal(git('show', ':one.txt'), 'theirs\n');
    assert.equal(git('show', ':two.txt'), 'theirs\n');
    const after = await drawn();
    const gone = rowOf(after, 'gone.txt')!;
    assert.equal(after.rows.find((row) => row.viewItem === 'section.conflicts')?.label, 'Conflicts (1)');
    await changesPage.receive({ type: 'action', id: gone.id, command: 'gongjubao.keepModified' });
    // Ours is HEAD's, so once resolved the file is clean.
    await waitFor(() => git('ls-files', '-u', '--', 'gone.txt') === '' && statusOf('gone.txt') === '', 'Keep Modified kept our file and staged it');
    assert.equal(git('show', ':gone.txt'), 'ours\n');
    await waitFor(async () => !(await drawn()).rows.some((row) => row.viewItem === 'section.conflicts'), 'the section to go');
    // Accept and Keep on the last conflicted file do not continue; the merge waits for Continue.
    assert.notEqual(git('rev-parse', '--verify', '--quiet', 'MERGE_HEAD').trim(), '', 'still merging');
    const top = (await drawn()).rows.map((row) => row.viewItem);
    assert.deepEqual(top.slice(0, 2), ['operation', 'action.continue'], JSON.stringify(top));
  });

  it('keeps the deletion with Keep Deleted', async () => {
    const { changesPage } = await api();
    const gone = rowOf(await drawn(), 'gone.txt')!;
    await changesPage.receive({ type: 'action', id: gone.id, command: 'gongjubao.keepDeleted' });
    await waitFor(() => statusOf('gone.txt') === 'D ', 'Keep Deleted staged the deletion');
  });
});

describe('IT-CNF-035 — the operation header at the top of Changes, and its Abort', function () {
  this.timeout(60_000);
  beforeEach(async () => {
    await reset();
    await hideChanges();
  });
  afterEach(async () => {
    for (const args of [['cherry-pick', '--abort'], ['rebase', '--abort'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'incoming'], ['branch', '-D', 'topic']]) {
      try {
        git(...args);
      } catch {
        // Already in that state.
      }
    }
    dropBackupRefs();
    await reset();
  });

  /** `incoming` changes one.txt one way, main another. */
  function sides(): string {
    write('one.txt', 'base\n');
    git('add', '--', 'one.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-B', 'incoming');
    write('one.txt', 'theirs\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'Theirs: one line');
    const theirs = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', 'main');
    write('one.txt', 'ours\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
    return theirs;
  }
  const header = async () => (await drawn()).rows[0];

  it('names a cherry-pick\'s commit and subject, names the sides in the Accept tooltips, and aborts after the confirmation', async () => {
    const theirs = sides();
    try {
      git('cherry-pick', theirs);
    } catch {
      // The conflict is the point.
    }
    await (await api()).repositories.rescan();
    await waitFor(async () => (await header())?.viewItem === 'operation', 'the header');
    const page = await drawn();
    const row = page.rows[0]!;
    assert.equal(row.label, `Cherry-picking ${theirs.slice(0, 8)} · Theirs: one line`);
    assert.deepEqual(page.actions.operation?.map((action) => action.command), ['gongjubao.abortOperation']);
    const accept = page.actions['file.conflicted'] as Array<{ command: string; title: string }>;
    const head = git('rev-parse', 'HEAD').trim().slice(0, 8);
    assert.equal(accept.find((action) => action.command === 'gongjubao.acceptYours')?.title, `Accept Yours (main · ${head})`);
    assert.equal(accept.find((action) => action.command === 'gongjubao.acceptTheirs')?.title, `Accept Theirs (${theirs.slice(0, 8)} · Theirs: one line)`);

    const window = vscode.window as unknown as Record<string, unknown>;
    const warn = window.showWarningMessage;
    const asked: string[] = [];
    let answer: string | undefined;
    window.showWarningMessage = async (text: string) => { asked.push(text); return answer; };
    try {
      const { changesPage } = await api();
      await changesPage.receive({ type: 'action', id: row.id, command: 'gongjubao.abortOperation' });
      assert.equal(asked.length, 1, 'the existing confirmation is asked');
      assert.match(asked[0]!, /^Abort Cherry-Pick will /);
      assert.equal(git('rev-parse', '--verify', '--quiet', 'CHERRY_PICK_HEAD').trim() !== '', true, 'declined: still cherry-picking');
      answer = 'Abort Cherry-Pick';
      await changesPage.receive({ type: 'action', id: row.id, command: 'gongjubao.abortOperation' });
    } finally {
      window.showWarningMessage = warn;
    }
    await waitFor(() => {
      try {
        git('rev-parse', '--verify', '--quiet', 'CHERRY_PICK_HEAD');
        return false;
      } catch {
        return true;
      }
    }, 'the cherry-pick to be aborted');
    await waitFor(async () => (await header())?.viewItem !== 'operation', 'the header to go');
  });

  it('names the branch being rebased, where onto, and git\'s step', async () => {
    write('one.txt', 'base\n');
    write('two.txt', 'base\n');
    git('add', '--', 'one.txt', 'two.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-B', 'topic');
    write('one.txt', 'topic\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'topic one');
    write('two.txt', 'topic\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'topic two');
    git('checkout', '-q', 'main');
    write('one.txt', 'main\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'main one');
    git('checkout', '-q', 'topic');
    try {
      git('rebase', 'main');
    } catch {
      // The conflict is the point.
    }
    await (await api()).repositories.rescan();
    await waitFor(async () => (await header())?.viewItem === 'operation', 'the header');
    const row = (await drawn()).rows[0]!;
    assert.equal(row.label, 'Rebasing topic onto main');
    assert.match(row.name, /1 of 2/);
  });
});

/** @covers REQ-CNF-036 */
describe('IT-CNF-036 — staging a conflicted file that still has conflict markers asks first', function () {
  this.timeout(60_000);
  type Window = Record<string, unknown>;
  const window = vscode.window as unknown as Window;
  const warn = window.showWarningMessage;
  const create = vscode.window.createWebviewPanel;
  let asked: string[] = [];
  let answer: string | undefined;
  let panels = 0;
  const unmerged = (file: string) => git('ls-files', '-u', '--', file).trim() !== '';
  beforeEach(async () => {
    await reset();
    await hideChanges();
    await conflicted();
    asked = [];
    answer = undefined;
    panels = 0;
    window.showWarningMessage = async (text: string) => { asked.push(text); return answer; };
    window.createWebviewPanel = (...args: Parameters<typeof create>) => {
      if (args[0] === 'gongjubao.mergeEditor') panels += 1;
      return create(...args);
    };
  });
  afterEach(async () => {
    window.createWebviewPanel = create;
    window.showWarningMessage = async () => 'Exit';
    try {
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    } finally {
      window.showWarningMessage = warn;
    }
    await cleanup();
  });

  it('asks before the box stages a file with markers; declined, nothing is staged; Stage Anyway stages it as it is', async () => {
    const { changesPage } = await api();
    const one = rowOf(await drawn(), 'one.txt')!;
    await changesPage.receive({ type: 'toggle', id: one.id, checked: true });
    assert.deepEqual(asked, ['one.txt still has 1 conflict. Stage it anyway?']);
    assert.equal(unmerged('one.txt'), true, 'declined: one.txt is still conflicted');
    answer = 'Stage Anyway';
    await changesPage.receive({ type: 'toggle', id: rowOf(await drawn(), 'one.txt')!.id, checked: true });
    await waitFor(() => !unmerged('one.txt'), 'Stage Anyway staged one.txt');
    assert.match(git('show', ':one.txt'), /^<<<<<<< /m, 'staged as it is, markers and all');
  });

  it('asks once for a selection through Stage, and Open in Merge View opens the merge view and stages nothing', async () => {
    const { changesPage } = await api();
    const page = await drawn();
    const one = rowOf(page, 'one.txt')!;
    const two = rowOf(page, 'two.txt')!;
    await changesPage.receive({ type: 'select', ids: [one.id, two.id], focus: two.id });
    answer = 'Open in Merge View';
    await vscode.commands.executeCommand('gongjubao.stage', rowContext(two.id, two.viewItem));
    assert.deepEqual(asked, ['2 files still have conflicts: one.txt and two.txt. Stage them anyway?']);
    await waitFor(() => panels === 1, 'the merge view to open');
    assert.equal(unmerged('one.txt') && unmerged('two.txt'), true, 'Open in Merge View stages nothing');
  });

  it('asks at the file\'s conflict-marker-size: a file with 10-character markers left is not staged unasked', async () => {
    // Measured on git 2.56: with `one.txt conflict-marker-size=10` git writes 10-character markers, which a
    // 7-character reading does not see, so the file was staged, markers and all, without the question.
    const attributes = git('rev-parse', '--path-format=absolute', '--git-path', 'info/attributes').trim();
    mkdirSync(dirname(attributes), { recursive: true });
    writeFileSync(attributes, 'one.txt conflict-marker-size=10\n');
    try {
      git('merge', '--abort');
      try { git('merge', 'incoming'); } catch { /* the conflict is the point */ }
      await (await api()).repositories.rescan();
      assert.match(readFileSync(join(root(), 'one.txt'), 'utf8'), /^<{10} /m, 'the control: git wrote 10-character markers');
      const { changesPage } = await api();
      await changesPage.receive({ type: 'toggle', id: rowOf(await drawn(), 'one.txt')!.id, checked: true });
      assert.deepEqual(asked, ['one.txt still has 1 conflict. Stage it anyway?']);
      assert.equal(unmerged('one.txt'), true, 'declined: one.txt is still conflicted');
    } finally {
      rmSync(attributes, { force: true });
    }
  });

  it('asks when the merge itself sets conflict-marker-size: git wrote 7-character markers, check-attr says 10', async () => {
    // Measured on git 2.44 and 2.56 (merge-ort): a merge that adds the attribute
    // writes 7-character markers, and check-attr answers 10 afterwards; read at 10 only, the file was staged unasked.
    git('merge', '--abort');
    git('checkout', '-q', 'incoming');
    write('.gitattributes', 'one.txt conflict-marker-size=10\n');
    git('add', '--', '.gitattributes');
    git('commit', '-q', '--no-gpg-sign', '-m', 'attributes');
    git('checkout', '-q', 'main');
    try { git('merge', 'incoming'); } catch { /* the conflict is the point */ }
    await (await api()).repositories.rescan();
    assert.equal(git('check-attr', 'conflict-marker-size', '--', 'one.txt').trim(), 'one.txt: conflict-marker-size: 10',
      'the control: git reads the attribute the merge added');
    assert.match(readFileSync(join(root(), 'one.txt'), 'utf8'), /^<{7,10} /m, 'the control: git wrote markers');
    const { changesPage } = await api();
    await changesPage.receive({ type: 'toggle', id: rowOf(await drawn(), 'one.txt')!.id, checked: true });
    assert.deepEqual(asked, ['one.txt still has 1 conflict. Stage it anyway?']);
    assert.equal(unmerged('one.txt'), true, 'declined: one.txt is still conflicted');
  });

  /** Base and HEAD set m.txt's size to 10, the incoming branch drops it or sets 12. */
  async function resized(incoming: string | null): Promise<void> {
    git('merge', '--abort');
    write('.gitattributes', 'm.txt conflict-marker-size=10\n');
    write('m.txt', 'h\nx\nt\n');
    git('add', '--', '.gitattributes', 'm.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'size 10');
    git('checkout', '-q', '-B', 'resized');
    write('m.txt', 'h\nT\nt\n');
    if (incoming === null) git('rm', '-q', '--', '.gitattributes');
    else write('.gitattributes', incoming);
    git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
    git('checkout', '-q', 'main');
    write('m.txt', 'h\nO\nt\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
    try { git('merge', 'resized'); } catch { /* the conflict is the point */ }
    await (await api()).repositories.rescan();
  }

  for (const [name, incoming] of [['the incoming branch drops the size', null], ['the incoming branch sets 12', 'm.txt conflict-marker-size=12\n']] as const) {
    it(`asks at the width git wrote, not the size the merge leaves (${name})`, async () => {
      try {
        await resized(incoming);
        // Measured: merge-ort (git 2.44, 2.56) writes 10, check-attr then reads 7 or 12.
        assert.match(readFileSync(join(root(), 'm.txt'), 'utf8'), /^<{7,} /m, 'the control: git wrote markers');
        const { changesPage } = await api();
        await changesPage.receive({ type: 'toggle', id: rowOf(await drawn(), 'm.txt')!.id, checked: true });
        assert.deepEqual(asked, ['m.txt still has 1 conflict. Stage it anyway?']);
        assert.equal(unmerged('m.txt'), true, 'declined: m.txt is still conflicted');
      } finally {
        try { git('merge', '--abort'); } catch { /* none */ }
        git('checkout', '-q', '--force', 'main');
        git('branch', '-D', 'resized');
      }
    });
  }

  it('stages a conflicted file whose markers are gone without asking (the control)', async () => {
    const { changesPage } = await api();
    write('one.txt', 'resolved by hand\n');
    const one = rowOf(await drawn(), 'one.txt')!;
    await changesPage.receive({ type: 'toggle', id: one.id, checked: true });
    await waitFor(() => !unmerged('one.txt'), 'one.txt staged');
    assert.deepEqual(asked, []);
  });
});
