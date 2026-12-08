/**
 * E2E-BLM-031 — who and when, for the lines in conflict.
 *
 * @covers REQ-BLM-031
 *
 * The requirement's case: a base commit writes twelve lines, `main` and `other` each change lines
 * 10 to 12 under their own author and subject, and the merge conflicts. With Blame on, the left
 * (ours) column's lines 10 to 12 carry the main commit and the right (incoming) column's the other
 * commit; lines 1 to 9, which neither side changed since the merge base, carry nothing. That is the
 * control on the since-base rule: a plain blame annotates line 1 with the base commit. Hiding
 * removes every annotation and no line moves by more than 1 px. Each reading is logged.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { By, ActivityBar, VSBrowser } = require('vscode-extension-tester');
const { ready, leaveWebview, switchToWebviewWith, closeEditors, runCommandByKeyboard } = require('./support/chrome');
const { READ_COLUMNS, TOGGLE, BLAME, themedScreenshots } = require('./support/blame-columns');

const REPO = resolve('tests/workspaces/scratch');
const git = (...args) =>
  execFileSync('git', args, {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });
const commitAs = (name, subject) => git('-c', `user.name=${name}`, '-c', `user.email=${name.toLowerCase()}@gongjubao.invalid`,
  'commit', '-aq', '--no-gpg-sign', '-m', subject);
const readme = (changed) => writeFileSync(join(REPO, 'README.md'),
  `${Array.from({ length: 12 }, (_, index) => (index >= 9 && changed ? `${changed} ${index + 1}` : `line ${index + 1}`)).join('\n')}\n`);
const COLUMNS = '.mg-grid .side-by-side-column[role=region]';

describe('E2E-BLM-031 — the merge view annotates each side since the merge base', function () {
  this.timeout(180_000);
  const driver = () => VSBrowser.instance.driver;
  let mainCommit = '';
  let otherCommit = '';
  const read = async (label) => {
    const seen = await driver().executeScript(READ_COLUMNS, COLUMNS);
    console.log(`E2E-BLM-031 ${label}: ${JSON.stringify(seen.map((column) => column.map((row) => [row.line, row.cell?.text ?? null, row.cell?.commit?.slice(0, 8) ?? ''])))}`);
    return seen;
  };

  before(async () => {
    await ready();
    readme(null);
    commitAs('Base', 'blame: the base');
    git('checkout', '-q', '-b', 'other');
    readme('theirs');
    commitAs('Other', 'blame: the incoming change');
    otherCommit = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', 'main');
    readme('ours');
    commitAs('Mainer', 'blame: our change');
    mainCommit = git('rev-parse', 'HEAD').trim();
    try { git('merge', 'other'); } catch { /* the merge is meant to conflict */ }
    assert.equal(git('status', '--porcelain').trim(), 'UU README.md', 'the fixture is not conflicted');

    const explorer = await (await new ActivityBar().getViewControl('Explorer')).openView();
    const section = await explorer.getContent().getSection('scratch');
    await driver().wait(async () => (await section.getVisibleItems()).length > 0, 30_000, 'the Explorer never listed the workspace');
    const file = await section.findItem('README.md');
    assert.ok(file, 'README.md is not in the Explorer');
    await file.select();
    await driver().wait(async () => (await driver().findElements(
      By.css('.tabs-container .tab[aria-label^="README.md"]'))).length > 0, 30_000, 'README.md never opened');
    await runCommandByKeyboard('GongJuBao: Open in Merge View');
    await driver().wait(async () => (await driver().findElements(
      By.css('.tabs-container .tab[aria-label^="Merge README.md"]'))).length > 0, 30_000, 'the merge view never opened');
    await switchToWebviewWith(COLUMNS);
    await driver().wait(() => driver().executeScript('return document.querySelectorAll(".mg-box").length === 1;'), 15_000, 'no CONFLICT box');
  });

  after(async () => {
    await leaveWebview();
    for (const args of [['merge', '--abort'], ['checkout', '-f', 'main'], ['reset', '--hard', 'HEAD~2'], ['branch', '-D', 'other']]) {
      try { git(...args); } catch { /* already so */ }
    }
    await closeEditors();
  });

  let off = [];
  it('opens with Blame off', async () => {
    off = await read('opened');
    const pressed = await driver().executeScript(`return [...document.querySelectorAll('button')].find((each) => each.getAttribute('aria-label')?.startsWith('Blame'))?.getAttribute('aria-pressed') ?? null;`);
    assert.equal(pressed, 'false', 'no Blame toggle, or it is not off');
    assert.ok(off.every((column) => column.every((row) => row.cell === null)), 'annotations before the toggle');
  });

  it('annotates lines 10 to 12 of each side with that side\'s commit, and nothing older than the merge base', async () => {
    const toggled = await driver().executeAsyncScript(TOGGLE);
    console.log(`E2E-BLM-031 toggle on: ${JSON.stringify(toggled)}`);
    assert.equal(toggled.pressed, 'true');
    // A shape tells pressed from focused in high contrast.
    assert.equal(toggled.glyph, BLAME, 'the pressed Blame toggle keeps its own icon (REQ-DIF-101)');
    assert.match(toggled.look.after, /inset/, `the pressed Blame toggle has no bar under it: ${toggled.look.after}`);
    // The pressed toggle looks pressed (the control: before, both readings were the same).
    assert.notEqual(toggled.look.after, toggled.look.before, `Blame looks the same on and off: ${toggled.look.after}`);
    assert.match(toggled.title, /Merged: .*no blame/, 'the tooltip does not say why the merged text has none');
    assert.ok(toggled.noBlame.some((heading) => heading.startsWith('Merged')), `the merged heading does not say it has no blame: ${JSON.stringify(toggled.noBlame)}`);
    const [left, merged, right] = await read('on');
    for (const [column, commit, author, subject, name] of [[left, mainCommit, 'Mainer', 'our change', 'left'], [right, otherCommit, 'Other', 'incoming change', 'right']]) {
      const rows = column.slice(0, 12);
      for (const row of rows.slice(9)) {
        assert.equal(row.cell?.commit, commit, `${name} ${row.line} is not annotated with its side's commit`);
        assert.ok(row.cell.title.includes(subject), `${name} ${row.line}'s hover lacks the subject: ${row.cell.title}`);
      }
      assert.match(rows[9].cell.text, new RegExp(author), `${name} line 10 does not name ${author}`);
      assert.equal(rows[10].cell.text, '', 'a run shows its annotation once');
      for (const row of rows.slice(0, 9)) {
        assert.ok(!row.cell || (row.cell.text === '' && row.cell.commit === ''), `${name} ${row.line} is annotated, though its side did not change it since the base: ${JSON.stringify(row.cell)}`);
      }
    }
    assert.ok(merged.every((row) => !row.cell?.commit), 'the merged text is annotated');
    // A screenshot: the view with Blame on, in the dark, light and high-contrast themes.
    await themedScreenshots(driver(), 'e2e-blm-031-merge-annotate');
    for (const [index, column] of [left, merged, right].entries()) {
      column.forEach((row, line) => {
        const before = off[index]?.[line];
        if (before) assert.ok(Math.abs(row.top - before.top) <= 1, `column ${index} ${row.line} moved ${row.top - before.top} px`);
      });
    }
  });

  it('hiding removes every annotation, and no line moves', async () => {
    const toggled = await driver().executeAsyncScript(TOGGLE);
    assert.equal(toggled.pressed, 'false');
    assert.equal(toggled.glyph, BLAME, 'the Blame toggle off draws its own icon');
    assert.notEqual(toggled.look.after, toggled.look.before, 'Blame looks the same off and on');
    await themedScreenshots(driver(), 'e2e-blm-031-merge-annotate-off');
    assert.equal(toggled.cells, 0, 'annotations left after hiding');
    const after = await read('off again');
    after.forEach((column, index) => column.forEach((row, line) => {
      const before = off[index]?.[line];
      if (before) assert.ok(Math.abs(row.top - before.top) <= 1, `column ${index} ${row.line} moved ${row.top - before.top} px`);
    }));
  });
});
