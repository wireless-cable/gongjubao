/**
 * E2E-SET-043 — the settings page edits every type of setting in place, searches and filters.
 *
 * @covers REQ-SET-043
 *
 * In the real webview. Each control is driven as a user would (click, type, Enter) and the write is read back from
 * the page: a row is drawn modified (`.mod`, "Modified in User") only when the host's `inspect()` finds the value in
 * the user settings, so the bar is the round trip. Every case resets what it wrote with the row's own Reset, and
 * the reset is checked too.
 */

const assert = require('node:assert/strict');
const { Key, VSBrowser, EditorView } = require('vscode-extension-tester');
const { ready, leaveWebview, switchToWebviewWith, closeEditors, runCommandByKeyboard, type } = require('./support/chrome');

const TIMEOUT = 15_000;
const id = (key) => `row-${key.replace(/\./g, '-')}`;

/** @covers REQ-SET-043 */
describe('E2E-SET-043 — the settings page, every control type, search and filters', function () {
  this.timeout(240_000);
  const driver = () => VSBrowser.instance.driver;
  const row = (key) => `[data-key="${key}"]:has(#${id(key)})`;
  /** The row's state on the page: modified, its source line, its error. */
  const read = (key) => driver().executeScript(`
    const control = document.getElementById(arguments[0]);
    const box = control?.closest('.s');
    return box ? { mod: box.classList.contains('mod'), src: box.querySelector('.s-src')?.textContent ?? '',
      error: box.querySelector('.s-error:not([hidden])')?.textContent ?? null,
      items: [...box.querySelectorAll('.s-item-text')].map((item) => item.textContent) } : null;`, id(key));
  const until = async (key, test, what) => {
    let last = null;
    await driver().wait(async () => { last = await read(key); return last !== null && test(last); }, TIMEOUT)
      .catch(() => { throw new Error(`${what}: ${JSON.stringify(last)}`); });
    return last;
  };
  // Found and clicked in one script: the page redraws its rows whenever a setting changes (any setting, from
  // anywhere), and a WebDriver element found before a redraw is stale at its click (seen on
  // a Reset). In one script nothing can run between the two.
  const click = async (css) => {
    await driver().wait(() => driver().executeScript(`const target = document.querySelector(arguments[0]);
      if (!target) return false; target.scrollIntoView({ block: 'center' }); target.focus(); target.click(); return true;`, css), TIMEOUT,
    `nothing to click at ${css}`);
  };
  const reset = async (key) => {
    await click(`${row(key)} .s-reset`);
    await until(key, (state) => !state.mod, `${key} still modified after Reset`);
  };
  const fieldText = async (css, text) => {
    await click(css);
    await driver().executeScript('const field = document.querySelector(arguments[0]); field.select();', css);
    await type(text + Key.ENTER);
  };

  before(async () => {
    await ready();
    await runCommandByKeyboard('GongJuBao: Open Settings');
    await switchToWebviewWith('#settings-search');
    const control = await driver().executeScript('return document.querySelectorAll("#groups .s").length;');
    assert.ok(control > 55, `only ${control} rows on the page: the control`);
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
  });

  it('a checkbox writes on and off', async () => {
    const key = 'log.compactReferences';
    assert.equal((await read(key)).mod, false, 'the control: modified before the click');
    await click(`#${id(key)}`);
    const state = await until(key, (each) => each.mod, 'the checkbox did not write');
    assert.match(state.src, /Modified in User/);
    await reset(key);
  });

  it('a list writes the value chosen', async () => {
    const key = 'blame.nameFormat';
    await driver().executeScript(`const select = document.getElementById(arguments[0]);
      select.value = [...select.options].find((option) => !option.selected).value; select.dispatchEvent(new Event('change'));`, id(key));
    await until(key, (each) => each.mod, 'the list did not write');
    await reset(key);
  });

  it('a text field writes on Enter', async () => {
    const key = 'log.issuePattern';
    await fieldText(`#${id(key)}`, '([A-Z]+-\\d+)');
    await until(key, (each) => each.mod, 'the text did not write');
    await reset(key);
  });

  it('a number field refuses what is not a number, and writes a number', async () => {
    const key = 'log.indexing.maxCommits';
    await fieldText(`#${id(key)}`, 'lots');
    const refused = await until(key, (each) => each.error !== null, 'no error for a word');
    assert.equal(refused.mod, false, 'a word was written');
    assert.match(refused.error, /must be a number/);
    await fieldText(`#${id(key)}`, '300');
    const written = await until(key, (each) => each.mod && each.error === null, 'the number did not write');
    assert.equal(await driver().executeScript('return document.getElementById(arguments[0]).value;', id(key)), '300');
    assert.equal(written.error, null);
    await reset(key);
  });

  it('a string list adds an item and removes it', async () => {
    const key = 'repositories.exclude';
    const before = (await read(key)).items;
    await fieldText(`#${id(key)}-new`, '**/e2e-set-043/**');
    const added = await until(key, (each) => each.items.includes('**/e2e-set-043/**'), 'the item was not added');
    assert.deepEqual(added.items, [...before, '**/e2e-set-043/**']);
    assert.equal(added.mod, true);
    await click(`${row(key)} .s-item:nth-child(${added.items.length}) .s-button`);
    await until(key, (each) => !each.items.includes('**/e2e-set-043/**'), 'the item was not removed');
    await reset(key);
  });

  it('a list of choices writes the boxes ticked', async () => {
    const key = 'log.hiddenColumns';
    await click(`#${id(key)}-date`);
    await until(key, (each) => each.mod, 'the box did not write');
    assert.equal(await driver().executeScript('return document.getElementById(arguments[0]).checked;', `${id(key)}-date`), true);
    await reset(key);
  });

  it('searches every word, counts the matches, filters to the modified ones, and says when nothing matches', async () => {
    await click('#settings-search');
    await type('fetch');
    await driver().wait(async () => /\d+ settings/.test(await driver().executeScript('return document.getElementById("settings-count").textContent;')), TIMEOUT);
    const found = await driver().executeScript('return [...document.querySelectorAll("#groups .s")].map((row) => row.dataset.key);');
    assert.ok(found.includes('autoFetch.intervalSeconds') && found.includes('parallelSyncJobs'), JSON.stringify(found));
    assert.ok(!found.includes('blame.colorMode'), 'a row that does not match is shown');
    assert.equal(await driver().executeScript('return !!document.getElementById("start-here");'), false, 'Start here while searching');
    await type(Key.ESCAPE);
    // Modified: one row written, the filter shows it alone.
    await click(`#${id('log.showTagNames')}`);
    await until('log.showTagNames', (each) => each.mod, 'the checkbox did not write');
    await click('.s-opt[aria-label="Show Only Modified"]');
    const modified = await driver().executeScript('return [...document.querySelectorAll("#groups .s")].map((row) => row.dataset.key);');
    assert.ok(modified.includes('log.showTagNames'), JSON.stringify(modified));
    assert.ok(!modified.includes('log.signatureTint'), `an unmodified row under Modified: ${JSON.stringify(modified)}`);
    // Off again before the reset: under Modified a reset row leaves the page.
    await click('.s-opt[aria-label="Show Only Modified"]');
    await reset('log.showTagNames');
    await click('#settings-search');
    await type('graphql');
    await driver().wait(async () => /No GongJuBao setting matches/.test(await driver().executeScript('return document.getElementById("groups").textContent;')), TIMEOUT,
      'no message for a query that matches nothing');
    await type(Key.ESCAPE);
  });

  it('opens settings.json for a list of objects', async () => {
    await click(`#${id('externalTools.diff')}`);
    await leaveWebview();
    await driver().wait(async () => (await new EditorView().getOpenEditorTitles()).some((title) => title === 'settings.json'), TIMEOUT,
      'settings.json did not open');
    await new EditorView().closeEditor('settings.json');
    await switchToWebviewWith('#settings-search');
  });
});
