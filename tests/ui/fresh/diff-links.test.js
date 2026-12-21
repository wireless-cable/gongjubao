/**
 * E2E-DIF-126 — Ctrl+click on a link in a compared file's text, in a rendered window.
 *
 * @covers REQ-DIF-126
 *
 * Real pointer and key events in the side-by-side view, the three-pane view and the merge view. What is read is VS
 * Code's own question before it opens an external website, answered with Cancel.
 * The run's stand-in for `xdg-open` (tools/run-ui-tests.mjs) takes an address that opens without the question.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { By, Key, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview } = require('../support/chrome');
const { fromChangesRow } = require('../support/changes-tree');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const FILE = 'diff-links.md';
const BRANCH = 'diff-links-other';
const SHORT = 'https://short.example/a';
/** Wider than a column, so it is drawn on more than one row or cut. */
const LONG = `https://long.example/${'part/'.repeat(80)}end`;
const text = (line) => `See ${SHORT} now\n\n[title](${LONG})\n\n[here](./docs/page.md)\n\n${line}\n`;
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const commit = (message) => git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
  'commit', '-q', '--no-gpg-sign', '-am', message);
const driver = () => VSBrowser.instance.driver;
const MODIFIER = process.platform === 'darwin' ? Key.COMMAND : Key.CONTROL;

/** The middle of the third character of `needle`, from the middle of its pane, and that place's cursor. */
const PLACE = `
  const [panes, lines, pane, needle] = arguments;
  const root = document.querySelectorAll(panes)[pane];
  const line = root && [...root.querySelectorAll(lines)].find((each) => each.textContent.includes(needle));
  if (!line) return null;
  let left = line.textContent.indexOf(needle) + 2;
  const walk = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; left -= node.length, node = walk.nextNode()) {
    if (left >= node.length) continue;
    const range = document.createRange();
    range.setStart(node, left);
    range.setEnd(node, left + 1);
    const box = range.getBoundingClientRect();
    const pane = root.getBoundingClientRect();
    return { x: Math.round(box.left + box.width / 2 - pane.left - pane.width / 2), y: Math.round(box.top + box.height / 2 - pane.top - pane.height / 2),
      cursor: getComputedStyle(node.parentElement).cursor, underlined: getComputedStyle(node.parentElement).textDecorationLine };
  }
  return null;`;

/** The number of cursors of a CodeMirror pane; \`cmTile\` as in E2E-DIF-113. */
const CURSORS = 'return document.querySelectorAll(arguments[0])[arguments[1]].querySelector(".cm-content").cmTile.view.state.selection.ranges.length;';

function links(page, panes, lines) {
  const place = (pane, needle) => driver().wait(() => driver().executeScript(PLACE, panes, lines, pane, needle), TIMEOUT, `no "${needle}" in pane ${pane}`);
  const move = async (pane, needle) => {
    const { x, y } = await place(pane, needle);
    // From the pane: the page is a frame, and a place without an origin is the window's.
    await driver().actions().move({ origin: (await driver().findElements(By.css(panes)))[pane], x, y }).perform();
  };
  const cursorIs = (pane, needle, hand) => driver().wait(async () => ((await place(pane, needle)).cursor === 'pointer') === hand, 5_000,
    `the pointer over "${needle}" in pane ${pane} is ${hand ? 'not ' : ''}a hand`);
  const question = async () => {
    await leaveWebview();
    return (await driver().findElements(By.css('.monaco-dialog-box')))[0];
  };
  return {
    place,
    move,
    cursorIs,
    async click(pane, needle, modifier) {
      // The key first: the question takes the focus from the page, and the page then learns of the key from the pointer.
      if (modifier) await driver().actions().keyDown(MODIFIER).perform();
      try {
        await move(pane, needle);
        if (modifier) await cursorIs(pane, needle, !needle.startsWith('./') && !needle.startsWith('now'));
        await driver().actions().click().perform();
      } finally {
        if (modifier) await driver().actions().keyUp(MODIFIER).perform();
      }
    },
    /** VS Code's question names the whole address; answered with Cancel. */
    async asked(url) {
      const dialog = await driver().wait(question, 10_000, `nothing asked to open ${url.slice(0, 40)}`);
      const said = await dialog.getText();
      const buttons = await dialog.findElements(By.css('.monaco-button'));
      const names = await Promise.all(buttons.map((button) => button.getText()));
      await buttons[names.indexOf('Cancel')].click();
      await driver().wait(async () => !(await question()), 10_000, 'the question stayed');
      await switchToWebviewWith(page);
      assert.ok(said.replace(/\s/g, '').includes(url), `the question does not name ${url}: ${said}`);
    },
    /** A link clicked after this one asks, so a question this one raised would have been seen first. */
    async notAsked() {
      const dialog = await question();
      await switchToWebviewWith(page);
      assert.equal(dialog, undefined, 'a question was raised');
    },
    cursors: (pane) => driver().executeScript(CURSORS, panes, pane),
  };
}

describe('E2E-DIF-126 — Ctrl+click opens a link of the text in the diff and merge views', function () {
  this.timeout(240_000);
  let main;

  before(async () => {
    main = git('rev-parse', '--abbrev-ref', 'HEAD').trim();
    writeFileSync(join(SCRATCH, FILE), text('base'));
    git('add', FILE);
    commit('diff links: base');
    await ready();
    await closeEditors();
  });

  afterEach(async () => {
    await leaveWebview();
    await closeEditors().catch(() => undefined);
  });

  after(async () => {
    try { git('merge', '--abort'); } catch { /* none */ }
    try { git('checkout', '-q', '--force', main); git('branch', '-D', BRANCH); } catch { /* none */ }
    try { git('rm', '-q', '-f', '--', FILE); commit('diff links: done'); } catch { /* already gone */ }
    rmSync(join(SCRATCH, FILE), { force: true });
  });

  it('in both columns of the side-by-side view, with the whole address of a link wider than the column', async () => {
    writeFileSync(join(SCRATCH, FILE), text('local'));
    await openInEditor(FILE, TIMEOUT);
    await runCommandByKeyboard('GongJuBao: Show Diff');
    const page = '#side-by-side .cm-editor';
    await switchToWebviewWith(page);
    const view = links(page, page, '.cm-line');
    // The theme underlines a Markdown link's address, whether or not it is a web address.
    await driver().wait(async () => (await view.place(1, './docs')).underlined === 'underline', TIMEOUT, 'the relative address is not underlined');
    // Not a link: a click without the key, and the key on other text, do what they did.
    await view.click(1, SHORT, false);
    await view.cursorIs(1, SHORT, false);
    assert.equal(await view.cursors(1), 1);
    // The key pressed and let go under a pointer that rests on the link.
    await driver().actions().keyDown(MODIFIER).perform();
    await view.cursorIs(1, SHORT, true).finally(() => driver().actions().keyUp(MODIFIER).perform());
    await view.cursorIs(1, SHORT, false);
    await view.click(1, 'now', true);
    assert.equal(await view.cursors(1), 2, 'Ctrl+click beside a link adds a cursor');
    await view.click(1, './docs', true);
    assert.equal(await view.cursors(1), 3, 'Ctrl+click on a relative address adds a cursor');
    await view.notAsked();
    for (const pane of [0, 1]) {
      const before = await view.cursors(pane);
      await view.click(pane, SHORT, true);
      await view.asked(SHORT);
      await view.click(pane, LONG.slice(0, 20), true);
      await view.asked(LONG);
      assert.equal(await view.cursors(pane), before, 'Ctrl+click on a link added a cursor');
    }
    await view.move(1, SHORT);
    await view.cursorIs(1, SHORT, false);
  });

  it('in each pane of the three-pane view', async () => {
    writeFileSync(join(SCRATCH, FILE), text('staged'));
    git('add', FILE);
    writeFileSync(join(SCRATCH, FILE), text('local'));
    await fromChangesRow(FILE, 'Compare HEAD, Staged and Local Version', TIMEOUT);
    const page = '#three-way .tw-pane';
    await switchToWebviewWith(page);
    const view = links(page, page, '.tw-text');
    await view.click(0, SHORT, false);
    await view.click(0, './docs', true);
    await view.notAsked();
    for (const pane of [0, 1, 2]) {
      await view.click(pane, SHORT, true);
      await view.asked(SHORT);
    }
    await view.click(2, LONG.slice(0, 20), true);
    await view.asked(LONG);
    git('checkout', '-q', 'HEAD', '--', FILE);
  });

  it('in each column of the merge view', async () => {
    git('checkout', '-q', '-B', BRANCH);
    writeFileSync(join(SCRATCH, FILE), text('theirs'));
    commit('diff links: theirs');
    git('checkout', '-q', main);
    writeFileSync(join(SCRATCH, FILE), text('ours'));
    commit('diff links: ours');
    try { git('merge', BRANCH); } catch { /* the conflict is the point */ }
    await openInEditor(FILE, TIMEOUT);
    const resolve = By.xpath("//*[normalize-space(text())='Resolve in Merge Editor']");
    await driver().wait(() => driver().findElement(resolve).then((button) => button.click()).then(() => true, () => false), TIMEOUT,
      'Resolve in Merge Editor to take a click');
    const page = '.mg-grid .side-by-side-column[role=region]:not(.mg-hidden) .cm-editor';
    await switchToWebviewWith(page);
    const view = links(page, page, '.cm-line');
    for (const pane of [0, 1, 2]) {
      await view.click(pane, SHORT, true);
      await view.asked(SHORT);
      assert.equal(await view.cursors(pane), 1, 'Ctrl+click on a link added a cursor');
    }
  });
});
