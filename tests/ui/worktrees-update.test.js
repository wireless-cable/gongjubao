/**
 * E2E-TW-031, the update case — a Worktrees view the user had moved stays where they put it.
 *
 * @covers REQ-TW-031, REQ-TW-018
 *
 * REQ-TW-031 made the Worktrees view a column of the Git panel; a user who had moved the view keeps their
 * arrangement, across that update and every one after it. That is a question about an update, so it needs two
 * builds in one window: the window starts on the old build, the user moves the view to the Explorer with View:
 * Move View, the new build is installed over it with VS Code's CLI (`E2E_UPDATE_VSIX`, a higher version) and the
 * window reloads. The view must still be in the Explorer and not in the Git panel, and GongJuBao: Reset Layout
 * then puts it back in the Git panel. The control that an update happened is the installed version, read before
 * and after: it changes, to the new build's.
 *
 * The release run (`tools/release-local.mjs`) starts the window on the previous
 * release (`tools/previous-release.mjs`) and installs its own package over it. Skipped, naming why, when
 * `E2E_UPDATE_VSIX` is not set:
 *
 *   E2E_UPDATE_VSIX=new.vsix npm run test:ui -- --suite tests/ui/worktrees-update.test.js --vsix old.vsix
 *
 * The control: a build from before REQ-TW-031, whose Worktrees has a container of its own.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join, resolve } = require('node:path');
const { ActivityBar, InputBox, VSBrowser } = require('vscode-extension-tester');
const { skipBecause, ready, openGitPanel, runCommandByKeyboard } = require('./support/chrome');

const TIMEOUT = 30_000;
const VSIX = process.env.E2E_UPDATE_VSIX;
const RESOURCES = process.env.TEST_RESOURCES || resolve('.vscode-test', 'extest');
const driver = () => VSBrowser.instance.driver;
const fold = (value) => value.trim().toLowerCase();
// A view moved out of its container is titled with that container's name: "Worktrees" before the update
// (its own container, one view), "Git: Worktrees" after it.
const isWorktrees = (title) => /(^|: )worktrees$/.test(title);

const code = () => join(RESOURCES, 'VSCode-linux-x64', 'bin', 'code');
const extensions = () => process.env.EXTENSIONS_FOLDER || resolve('.vscode-test', 'ui-extensions');
const cli = (...args) => execFileSync(code(), [...args, `--extensions-dir=${extensions()}`,
  `--user-data-dir=${join(RESOURCES, 'settings')}`], { encoding: 'utf8', timeout: 120_000 }).trim();
/** This extension's installed version, from VS Code's CLI (`wireless-cable.gongjubao@x.y.z`). */
const installed = () => (cli('--list-extensions', '--show-versions').split('\n').find((line) => line.startsWith('wireless-cable.gongjubao@')) ?? '').split('@')[1];
// The .vsix's own version, as tools/run-ui-tests.mjs reads it.
const versionOf = (vsix) => JSON.parse(execFileSync('unzip', ['-p', vsix, 'extension/package.json'], { encoding: 'utf8' })).version;

const controls = async () => Promise.all((await new ActivityBar().getViewControls()).map(async (c) => fold((await c.getTitle()).split('(')[0])));

async function explorerSections() {
  const view = await (await new ActivityBar().getViewControl('Explorer')).openView();
  return Promise.all((await view.getContent().getSections()).map(async (section) => fold(await section.getTitle())));
}

async function panelPanes() {
  await openGitPanel();
  const seen = [];
  for (const pane of await driver().findElements({ css: '.part.panel .pane' })) {
    const title = await pane.findElement({ css: '.pane-header .title' }).getText().catch(() => '');
    const rect = await pane.getRect().catch(() => null);
    if (title && rect) seen.push({ title: fold(title), x: Math.round(rect.x), width: Math.round(rect.width) });
  }
  return seen.sort((a, b) => a.x - b.x);
}

/** The open quick pick's title and rows, for a failure message. */
const quickPick = () => driver().executeScript(`return { title: document.querySelector('.quick-input-widget .quick-input-title')?.textContent ?? '',
  rows: [...document.querySelectorAll('.quick-input-widget .quick-input-list .monaco-list-row')].map((row) => row.getAttribute('aria-label')) };`);

/**
 * Pick `label` in the open quick pick, or fail naming the picker and its rows. `selectQuickPick` alone pages
 * down without end through a list that never holds the label: a run then waits out the stall guard's
 * 180 s and reads as "a VS Code that hangs at its start", while the picker on screen is another one.
 */
async function pick(label) {
  const input = await InputBox.create(TIMEOUT);
  await input.setText(label);
  await driver().wait(async () => (await quickPick()).rows.some((row) => fold(row ?? '').startsWith(fold(label))), TIMEOUT)
    .catch(async () => { throw new Error(`the quick pick has no "${label}": ${JSON.stringify(await quickPick())}`); });
  await input.selectQuickPick(label);
}

describe('E2E-TW-031 — after the update, a Worktrees view the user had moved stays where they put it', function () {
  this.timeout(300_000);

  before(function () {
    if (!VSIX) skipBecause(this, 'E2E_UPDATE_VSIX not set: the release runs this case on its own, from the previous release');
  });

  it('keeps the moved view in the Explorer across the update, and Reset Layout puts it in the Git panel', async () => {
    await ready();
    const from = installed();
    const to = versionOf(VSIX);
    console.log(`      updating ${from} -> ${to}`);
    assert.ok(from && from !== to, `the control: the window must start on another build than E2E_UPDATE_VSIX's (${from} -> ${to})`);

    // **The editor group is focused first, so no view is**. View: Move View preselects the focused view, and
    // on VS Code 1.138 that preselection accepts it at once: a window that starts with the Repositories
    // tree focused (the window's restored state) skips the first picker, "View: Move Repositories" asks
    // for a destination, and "Worktrees" matches none of its rows. View: Move Focused View is no way round it: its
    // precondition is a focused view, which the palette's own input is not, so the palette never lists it.
    await runCommandByKeyboard('View: Focus Active Editor Group');
    await runCommandByKeyboard('View: Move View');
    await pick('Worktrees');
    await pick('Explorer');
    await driver().wait(async () => (await explorerSections()).some(isWorktrees), TIMEOUT, 'Move View never put Worktrees in the Explorer');

    console.log(cli('--install-extension', VSIX, '--force'));
    assert.equal(installed(), to, 'the control: the update installed the new build');
    await runCommandByKeyboard('Developer: Reload Window');
    await driver().sleep(3000);
    await VSBrowser.instance.waitForWorkbench(60_000);
    await ready();

    const after = { controls: await controls(), explorer: await explorerSections(), panel: await panelPanes() };
    console.log(`      after the update: ${JSON.stringify(after)}`);
    assert.ok(after.explorer.some(isWorktrees), `the moved view left the Explorer: ${JSON.stringify(after)}`);
    assert.ok(!after.panel.some((pane) => pane.title === 'worktrees'), `the moved view is (also) in the Git panel: ${JSON.stringify(after)}`);
    assert.ok(!after.controls.includes('worktrees'), `a Worktrees container is still in the activity bar: ${JSON.stringify(after)}`);

    await runCommandByKeyboard('GongJuBao: Reset Layout');
    await driver().wait(async () => (await panelPanes()).some((pane) => pane.title === 'worktrees'), TIMEOUT, 'Reset Layout never put Worktrees in the Git panel')
      .catch(async (error) => { throw new Error(`${error.message}: ${JSON.stringify({ panel: await panelPanes(), explorer: await explorerSections() })}`); });
    const reset = { explorer: await explorerSections(), panel: await panelPanes() };
    console.log(`      after Reset Layout: ${JSON.stringify(reset)}`);
    assert.ok(!reset.explorer.some(isWorktrees), `Reset Layout left Worktrees in the Explorer: ${JSON.stringify(reset)}`);
  });
});
