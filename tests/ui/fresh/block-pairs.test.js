/**
 * E2E-DIF-108 — a changed block's lines paired by likeness, only what changed marked.
 *
 * @covers REQ-DIF-108, REQ-DIF-100
 *
 * The block: its first line deleted, the next three shifted left, a variable renamed in them. Paired by their offset
 * in a changed block, each re-indented line would be compared with the line that moved up into its place and nearly
 * all of it marked as changed. So each line is compared with the line it became: in the two-column diff the marks are the indentation and the renamed variable only, and the
 * deleted line is marked whole. The rest of each line keeps the block's quieter line colour (REQ-DIF-100).
 * The merge view, the same block in a merge: ours changed it, theirs did not, so the merged text has the new block
 * and Theirs' column the old one against it; Theirs' column is marked the same way (a block of unequal lengths
 * is marked too).
 * Screenshots in Dark Modern, Light Modern and High Contrast, under `.vscode-test/screenshots/`.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, closeEditors, openInEditor, switchToWebviewWith, leaveWebview, compareWithStaged, closeMergeView, runCommandByKeyboard } = require('../support/chrome');
const { themedScreenshots } = require('../support/blame-columns');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const FILE = 'block-pairs.txt';
const OLD = 'function total(items) {\n  let sum = 0;\n    // add each price\n    for (const item of items) {\n      sum += item.price;\n    }\n  return sum;\n}\n';
const NEW = 'function total(items) {\n  let sum = 0;\n  for (const entry of items) {\n    sum += entry.price;\n  }\n  return sum;\n}\n';

const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;

/** Each column's changed lines: the line's text and the text of each mark on it, in order. */
const MARKS = `return [...document.querySelectorAll('#side-by-side .cm-content')].map((column) => [...column.querySelectorAll('.cm-line.tw-replace')]
  .map((line) => [line.textContent, line.matches('.tw-text-removed, .tw-text-inserted') ? [line.textContent] // a line in no pair: marked as a whole line
    : [...line.querySelectorAll('.tw-text-removed, .tw-text-inserted')].map((mark) => mark.textContent)]));`;

describe('E2E-DIF-108 — a changed block\'s lines paired by likeness, only what changed marked', function () {
  this.timeout(180_000);

  before(async () => {
    writeFileSync(join(SCRATCH, FILE), OLD);
    git('add', FILE);
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'block pairs: a file to compare');
    writeFileSync(join(SCRATCH, FILE), NEW);
    await ready();
    await closeEditors();
    await openInEditor(FILE, 30_000);
    await compareWithStaged(FILE);
    await switchToWebviewWith('#side-by-side .cm-editor');
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', FILE); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'block pairs: done', '--allow-empty'); } catch { /* nothing */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('marks the indentation and the renamed variable of each moved line, and the deleted line whole', async () => {
    const seen = await driver().wait(async () => {
      const now = await driver().executeScript(MARKS);
      return now[0].length === 4 && now[1].length === 3 ? now : false;
    }, 30_000, 'the block was not drawn as four lines against three');
    console.log(`E2E-DIF-108 marks: ${JSON.stringify(seen)}`);
    // The shots first, so a red run shows what was drawn.
    await leaveWebview();
    await themedScreenshots(driver(), 'dif108-block');
    await switchToWebviewWith('#side-by-side .cm-editor');
    assert.deepEqual(seen, [
      [
        ['    // add each price', ['    // add each price']],
        ['    for (const item of items) {', ['    ', 'item']],
        ['      sum += item.price;', ['      ', 'item']],
        ['    }', ['    ']],
      ],
      [
        ['  for (const entry of items) {', ['  ', 'entry']],
        ['    sum += entry.price;', ['    ', 'entry']],
        ['  }', ['  ']],
      ],
    ]);
  });
});

describe('E2E-DIF-108 — the merge view marks the re-indented block with a renamed variable the same way', function () {
  this.timeout(180_000);
  const MERGE_FILE = 'block-merge.txt';
  const BRANCH = 'block-merge-other';
  let start;
  const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', 'commit', '-q', '--no-gpg-sign', '-am', message);

  before(async () => {
    start = git('rev-parse', 'HEAD').trim();
    // Theirs' column holds the old block as a changed block against the merged text (the Base column, hidden, holds it too:
    // only a line drawn as changed is read). The block changed by ours only, and one line both changed (the conflict that opens the merge view).
    writeFileSync(join(SCRATCH, MERGE_FILE), `${OLD}end = 1\n`);
    git('add', MERGE_FILE);
    commit('block merge: base');
    git('checkout', '-q', '-b', BRANCH);
    writeFileSync(join(SCRATCH, MERGE_FILE), `${OLD}end = 2\n`);
    commit('block merge: theirs');
    git('checkout', '-q', '-');
    writeFileSync(join(SCRATCH, MERGE_FILE), `${NEW}end = 3\n`);
    commit('block merge: ours');
    try { git('merge', BRANCH); } catch { /* the conflict is the point */ }
    assert.match(git('status', '--porcelain'), /^UU block-merge\.txt$/m, 'the fixture did not conflict');
    await ready();
    await leaveWebview();
    await closeEditors();
    await openInEditor(MERGE_FILE, 30_000);
    await runCommandByKeyboard('GongJuBao: Open in Merge View');
    await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
  });

  after(async () => {
    await closeMergeView('after E2E-DIF-108');
    for (const args of [['merge', '--abort'], ['reset', '-q', '--hard', start], ['branch', '-D', BRANCH]]) {
      try { git(...args); } catch { /* already so */ }
    }
    await closeEditors();
  });

  it('marks Theirs\' old block against the merged new one: the indentation and the variable, the deleted line whole', async () => {
    const old = OLD.split('\n').slice(2, 6);
    const read = `const want = arguments[0];
      return want.map((text) => { const line = [...document.querySelectorAll('.mg-grid .cm-line.tw-replace')].find((each) => each.textContent === text);
        return line ? [text, line.matches('.tw-text-inserted, .tw-text-removed') ? [text] : [...line.querySelectorAll('.tw-text-inserted, .tw-text-removed')].map((mark) => mark.textContent)] : [text, null]; });`;
    const seen = await driver().wait(async () => {
      const now = await driver().executeScript(read, old);
      return now.every(([, marks]) => marks !== null) ? now : false;
    }, 30_000, 'Theirs\' column does not show the old block');
    console.log(`E2E-DIF-108 merge marks: ${JSON.stringify(seen)}`);
    await leaveWebview();
    await themedScreenshots(driver(), 'dif108-merge');
    await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
    assert.deepEqual(seen, [
      ['    // add each price', ['    // add each price']],
      ['    for (const item of items) {', ['    ', 'item']],
      ['      sum += item.price;', ['      ', 'item']],
      ['    }', ['    ']],
    ]);
  });
});
