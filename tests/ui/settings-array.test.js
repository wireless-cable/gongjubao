/**
 * Adding an item to an array setting, by the route a user takes.
 *
 * @covers REQ-SET-001
 *
 * Reported against v0.3.0: *"adding items to Repositories: exclude doesn't work.
 * I can click OK, but it doesn't add anything"*.
 *
 * **Written to reproduce before anything is changed.** The declaration is textbook — an
 * `array` of `string` with a default and a resolving nls key, identical in the source and in
 * the shipped `.vsix`, with no duplicate key among the 68 — so a fix chosen now would be a
 * guess. This drives the Settings editor exactly as the report describes: find the setting,
 * click *Add Item*, type a glob, click *OK*, and read the rows back.
 *
 * The tier below cannot see this at all. `UT-SET-001` asserts the manifest's shape, and the
 * shape is not what is in question.
 */

const assert = require('node:assert/strict');
const { EditorView, SettingsEditor, VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard } = require('./support/chrome');

/**
 * The reporter's own glob, and it is chosen rather than invented twice over.
 *
 * It is what that report was actually trying to add, so this pins their case rather than a
 * lookalike. And nothing in any fixture is called `bazel-out`, so the row this leaves in the
 * window's user settings cannot change what a later suite discovers — the runner gives every
 * suite one window, in order, and a setting left behind travels.
 */
const GLOB = '**/bazel-out/**';

describe('E2E-SET-001 — an array setting accepts a new item', function () {
  this.timeout(180_000);

  /** @type {SettingsEditor} */
  let settings;

  before(async () => {
    await ready();
    // **Not `Workbench.openSettings()`.** It routes through `executeCommand`, which reaches
    // for the quick input's `<input>` element — WebDriver considers that not interactable,
    // and the call never returned: the hook sat for twenty minutes without reaching a single
    // assertion, past its own 180 s timeout. `runCommandByKeyboard` is this suite's own
    // answer to that, and its comment records the measurement.
    await runCommandByKeyboard('Preferences: Open Settings (UI)');
    settings = new SettingsEditor();
  });

  after(async () => {
    // The row is deliberately *not* removed: see `GLOB` for why it is harmless, and removing
    // it through the page object hung this hook past its own timeout when it was tried.
    await new EditorView().closeAllEditors().catch(() => undefined);
  });

  it('adds the glob the user typed, and keeps the default beside it', async () => {
    const setting = await settings.findSetting('Exclude', 'GongJuBao', 'Repositories');
    assert.ok(setting, 'the Settings editor does not show GongJuBao › Repositories: Exclude');

    // The default is one glob, and it is the control: a list that reads empty here would mean
    // the rows are not being read rather than that the addition failed.
    const before = await setting.getValues();
    assert.deepEqual(before, ['**/node_modules/**'],
      `the setting did not start at its declared default — saw ${JSON.stringify(before)}`);

    const row = await setting.add();
    await row.setValue(GLOB);
    await row.ok();

    // **Polled, not sampled once.** The first run of this read the rows immediately after OK
    // and found only the default — while the value had already reached `settings.json`. So
    // the question is whether the list is stale or merely slow, and one reading cannot tell
    // those apart.
    let after = [];
    await VSBrowser.instance.driver.wait(async () => {
      after = await setting.getValues();
      return after.length > 1;
    }, 10_000, () => `the list did not show the item — it holds ${JSON.stringify(after)}`);
    assert.deepEqual(after, ['**/node_modules/**', GLOB]);
  });
});
