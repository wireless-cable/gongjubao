/**
 * E2E-A11Y-010 / E2E-A11Y-011 — the graph under each theme, and across a theme change.
 *
 * @covers REQ-TST-030, REQ-TST-031, REQ-A11Y-010, REQ-A11Y-011
 *
 * The last of REQ-TST-030's seven flows. Writing it found that **the contributed lane
 * colours were not reaching the webview at all**: VS Code publishes
 * `gongjubao.graph.lane1` as `--vscode-gongjubao-graph.lane1`, replacing only the
 * *first* dot, while the painter asked for `--vscode-gongjubao-graph-lane1`.
 * `getPropertyValue` returns an empty string for a name nobody defined, so the painter fell
 * back and every lane drew in one colour. The ids are single-dot now, so no rule can
 * disagree about them.
 *
 * **A probe found that, not this suite, and the difference matters.** What is asserted here
 * is that the ids *the manifest declares* resolve in a running VS Code — which is the half
 * no lower tier can see, because the manifest and the painter can agree perfectly with each
 * other and both be wrong about what VS Code publishes. The other half — that the painter
 * asks for the name the manifest declares — is `UT-A11Y-010`'s, and it was watched failing:
 * changing `laneColourVariable` turns it red while every assertion below stays green,
 * because this file reads the variable name it expects rather than the one the painter uses.
 * Neither tier catches both halves; the defect shipped because neither existed.
 *
 * Themes are changed with **commands, not the theme picker**. Typing a theme name into the
 * picker makes VS Code search the marketplace — measured, and the list that comes back
 * depends on the network — while `Toggle between Light/Dark Themes` needs no list at all.
 */

const assert = require('node:assert/strict');
const { VSBrowser } = require('vscode-extension-tester');
const {
  ready, openLogWebview, leaveWebview, switchToWebviewWith, runCommandByKeyboard,
} = require('./support/chrome');

/** Read what the theme gives the graph, from inside the webview. */
const READ_THEME = `
  const style = getComputedStyle(document.body);
  const canvas = document.getElementById('lanes');
  const lanes = [];
  for (let index = 1; index <= 6; index += 1) {
    lanes.push(style.getPropertyValue('--vscode-gongjubao-graphLane' + index).trim());
  }
  return {
    kind: document.body.className,
    background: style.getPropertyValue('--vscode-editor-background').trim(),
    lanes,
    pixels: canvas ? canvas.toDataURL() : null,
  };`;

describe('E2E-A11Y-010 — the graph follows the theme', function () {
  this.timeout(180_000);

  const driver = () => VSBrowser.instance.driver;

  /** Read the graph's theme state, entering and leaving the webview around it. */
  const theme = async () => {
    await switchToWebviewWith('#scroller[role="grid"]');
    const state = await driver().executeScript(READ_THEME);
    await leaveWebview();
    return state;
  };

  before(async () => {
    await ready();
    await openLogWebview();
    await leaveWebview();
  });

  after(async () => {
    // Leave the window on the theme it started in, so a later suite in the same run is not
    // reading a light workbench it did not ask for.
    if ((await theme()).kind.includes('vscode-light')) {
      await runCommandByKeyboard('Preferences: Toggle between Light/Dark Themes');
    }
  });

  it('resolves every contributed lane colour, rather than falling back', async () => {
    const { lanes } = await theme();
    assert.equal(lanes.length, 6);
    lanes.forEach((colour, index) => {
      // The assertion no lower tier can make. `UT-A11Y-010` checks that the manifest and
      // the painter name the same id; only a running VS Code says whether that id becomes a
      // custom property at all, and an empty string here is a lane painted in the fallback.
      assert.notEqual(colour, '',
        `--vscode-gongjubao-graphLane${index + 1} resolves to nothing: the id the manifest`
        + ' declares is not one VS Code publishes');
    });
  });

  it('gives the six lanes six distinct colours', async () => {
    const { lanes } = await theme();
    // REQ-A11Y-004 is satisfied by the lane's *position*, not by its colour — but a palette
    // whose entries collapse to one value is a palette that is not doing its job either.
    assert.equal(new Set(lanes).size, 6, `the palette is ${JSON.stringify(lanes)}`);
  });

  it('restyles the graph on a theme change, without a reload (REQ-A11Y-011)', async () => {
    const before = await theme();
    await runCommandByKeyboard('Preferences: Toggle between Light/Dark Themes');
    const after = await driver().wait(async () => {
      const now = await theme();
      return now.kind !== before.kind ? now : false;
    }, 30_000, 'the theme never changed');

    // Three separate things, because each can hold while the others fail. The document
    // restyles because its colours are tokens; the *canvas* only restyles because something
    // repaints it, and that is the half REQ-A11Y-011 nearly lost — lanes are painted
    // imperatively with colours resolved at paint time, so without a repaint the pixels
    // keep the old theme's hues on the new theme's background.
    assert.notEqual(after.kind, before.kind, 'the webview kept its theme class');
    assert.notEqual(after.background, before.background, 'the document did not restyle');
    assert.notEqual(after.pixels, before.pixels, 'the canvas kept the previous theme\'s pixels');

    // …and the lanes are still themed on the other side, which is what a fallback would
    // hide: a graph painted in one colour looks the same in both themes.
    for (const colour of after.lanes) assert.notEqual(colour, '');
  });

  it('renders in both light and dark, which is what the flow is named for', async () => {
    const first = await theme();
    await runCommandByKeyboard('Preferences: Toggle between Light/Dark Themes');
    const second = await driver().wait(async () => {
      const now = await theme();
      return now.kind !== first.kind ? now : false;
    }, 30_000, 'the theme never changed back');

    const kinds = [first.kind, second.kind].join(' ');
    assert.ok(/vscode-dark/.test(kinds) && /vscode-light/.test(kinds),
      `expected a dark and a light rendering, saw ${JSON.stringify([first.kind, second.kind])}`);
    for (const state of [first, second]) {
      assert.equal(new Set(state.lanes).size, 6, `the palette collapsed under ${state.kind}`);
    }
  });
});
