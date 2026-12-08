/**
 * E2E-LOG-134 — the compact graph in a real Log.
 *
 * @covers REQ-LOG-134
 *
 * A side commit whose parent is nine rows down, and HEAD's branch eight commits long beside it. The graph is a canvas,
 * so what is read is what the rows say about it: each row's `data-lane` (the column its node is drawn in) and its
 * text's `padding-left`, which follows the lanes that row draws (REQ-LOG-114). Compact on: the rows between the side
 * link's two ends are indented one lane, HEAD's commits are in column 0, and a click on the arrow selects the parent.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, openLogWebview, leaveWebview, openGitPanel, runCommandByKeyboard, watchPanel, notePanel, panelLog } = require('./support/chrome');

const TIMEOUT = 30_000;
const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const SIDE = 'compact/side';
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
const git = (...args) => execFileSync('git', args, { cwd: SCRATCH, encoding: 'utf8', env });
/** A commit dated `at` seconds from now, so the Log's date order is the order written here. */
const dated = (at, ...args) => {
  const date = `@${Math.floor(Date.now() / 1000) + 86_400 + at} +0000`;
  return execFileSync('git', ['-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid', ...args], {
    cwd: SCRATCH, encoding: 'utf8', env: { ...env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  }).trim();
};

describe('E2E-LOG-134 — the compact graph: long links as arrows, the current branch in column 0', function () {
  this.timeout(240_000);
  const driver = () => VSBrowser.instance.driver;
  const evaluate = (script) => driver().executeScript(script);

  let start = '';
  let branch = '';
  let side = '';
  /** main's eight new commits, newest first. */
  let mains = [];

  /** Each row's column and text indent, by hash. */
  const read = () => evaluate(`
    return Object.fromEntries([...document.querySelectorAll('.row')].map((row) => [row.dataset.hash,
      { lane: Number(row.dataset.lane), indent: parseFloat(row.style.paddingLeft), selected: row.getAttribute('aria-selected') }]));`);
  const until = async (test, what) => {
    let seen;
    try {
      await driver().wait(async () => test(seen = await read()), TIMEOUT);
    } catch {
      throw new Error(`${what}: ${JSON.stringify(seen)}`);
    }
    return seen;
  };
  const pressed = () => evaluate("return document.getElementById('compact-graph')?.getAttribute('aria-pressed') ?? null;");
  const between = (seen) => mains.slice(1, 7).map((hash) => seen[hash]);

  /**
   * What was on screen when the Log did not come back, for a timeout's message: the panel's tabs,
   * its views, every webview frame and what its page holds.
   */
  const onScreen = async () => {
    await driver().switchTo().defaultContent();
    const texts = async (css) => Promise.all((await driver().findElements({ css })).map((each) => each.getText().catch(() => '?')));
    const seen = {
      checked: await texts('.part.panel .composite-bar .action-item.checked .action-label'),
      panes: await texts('.part.panel .pane-header .title'),
      expanded: await texts('.part.panel .pane-header.expanded .title'),
      notifications: await texts('.notifications-toasts .notification-list-item-message'),
      frames: [],
    };
    for (const host of await driver().findElements({ css: 'iframe.webview' })) {
      const frame = { visible: await host.isDisplayed().catch(() => null) };
      try {
        await driver().switchTo().frame(host);
        const inner = (await driver().findElements({ css: 'iframe#active-frame' }))[0];
        frame.inner = !!inner;
        if (inner) {
          await driver().switchTo().frame(inner);
          Object.assign(frame, await evaluate(`return { title: document.title, ready: document.readyState, children: document.body?.childElementCount ?? null,
            grid: !!document.querySelector('#scroller[role="grid"]'), rows: document.querySelectorAll('.row').length, busy: document.body?.dataset.busy ?? null };`));
        }
      } catch (error) {
        frame.error = String(error.message ?? error).slice(0, 120);
      }
      await driver().switchTo().defaultContent();
      seen.frames.push(frame);
    }
    return seen;
  };

  /** Re-read the repository the way E2E-LOG-114 does: another panel tab and back is a reload. */
  const reloadLog = async () => {
    await driver().switchTo().defaultContent();
    for (const tab of await driver().findElements({ css: '.part.panel .composite-bar .action-label' })) {
      if ((await tab.getText().catch(() => '')).trim().toUpperCase() === 'TERMINAL') {
        await notePanel('reloadLog: click TERMINAL');
        await tab.click();
        break;
      }
    }
    await driver().wait(async () => {
      const chosen = await driver().findElements({ css: '.part.panel .composite-bar .action-item.checked .action-label' });
      // Terminal shown, not merely Git unchecked: mid-switch no tab is checked. A click on Git now would be ignored by
      // VS Code, too soon after this switch, so `openGitPanel` switches back by command, not by the tab.
      return (chosen[0] ? (await chosen[0].getText().catch(() => '')).trim().toUpperCase() : '') === 'TERMINAL';
    }, TIMEOUT, 'the panel never showed the Terminal tab');
    await notePanel('reloadLog: TERMINAL checked');
    await openGitPanel();
    await openLogWebview();
  };

  before(async () => {
    await ready();
    start = git('rev-parse', 'HEAD').trim();
    branch = git('symbolic-ref', '--short', 'HEAD').trim();
    // Newest first in the Log: the side commit, main's eight, then where both started.
    for (let n = 1; n <= 8; n++) dated(n, 'commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', `compact main ${n}`);
    mains = git('rev-list', '-8', 'HEAD').trim().split('\n');
    side = dated(100, 'commit-tree', `${start}^{tree}`, '-p', start, '-m', 'compact side');
    git('update-ref', `refs/heads/${SIDE}`, side);
    await watchPanel();
    await openGitPanel();
    try {
      await reloadLog();
    } catch (error) {
      console.log(`DIAG E2E-LOG-134 panel: ${JSON.stringify(await panelLog())}`);
      console.log(`DIAG E2E-LOG-134 reload: ${JSON.stringify(await onScreen())}`);
      throw error;
    }
    await until((seen) => seen[side] && mains.every((hash) => seen[hash]) && seen[start], 'the fixture\'s rows');
    // Nothing selected, which the cases below assume. The page keeps a selection across reloads, and a
    // selected end of the side link (`start`, HEAD before the fixture, as E2E-LOG-090 left it) keeps the link whole.
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));");
    await until((seen) => Object.values(seen).every((row) => row.selected !== 'true'), 'a row stayed selected after Escape');
  });

  after(async () => {
    await openLogWebview().then(() => evaluate(`
      const button = document.getElementById('compact-graph');
      if (button && button.getAttribute('aria-pressed') !== 'true') button.click();`)).catch(() => undefined);
    await leaveWebview();
    git('checkout', '-q', branch);
    git('reset', '-q', '--soft', start);
    try { git('branch', '-D', SIDE); } catch { /* already gone */ }
    await reloadLog().catch(() => undefined);
    await leaveWebview();
  });

  it('is pressed by default, after Match Case past a separator', async () => {
    const bar = await evaluate(`return [...document.getElementById('toolbar').children].map((each) => each.id || each.className || each.textContent);`);
    const at = bar.indexOf('compact-graph');
    assert.ok(at > 1, JSON.stringify(bar));
    assert.equal(bar[at - 1], 'toolbar-separator', JSON.stringify(bar));
    assert.equal(await pressed(), 'true');
  });

  it('keeps the toolbar one row, at this pane\'s width, at 300 px and wide; narrow, the toggles keep their names', async () => {
    // The toolbar's rows, at the body width given (none: the pane's own).
    const layout = (width) => evaluate(`
      document.body.style.width = ${JSON.stringify(width)};
      const bar = document.getElementById('toolbar');
      const controls = [...bar.children].filter((each) => each.getClientRects().length > 0);
      const shown = (button) => [...button.children].filter((each) => getComputedStyle(each).display !== 'none').map((each) => each.getAttribute('class') ?? '');
      const toggles = [...bar.querySelectorAll('button[aria-pressed]')];
      const seen = {
        width: Math.round(bar.getBoundingClientRect().width),
        height: Math.round(bar.getBoundingClientRect().height),
        // Controls of different heights are centred on one row: a row is a run of centres within 8 px of each other.
        rows: controls.map((each) => { const r = each.getBoundingClientRect(); return (r.top + r.bottom) / 2; }).sort((a, b) => a - b)
          .filter((centre, index, all) => index === 0 || centre - all[index - 1] > 8).length,
        labels: toggles.map((each) => shown(each).filter((name) => name.startsWith('toggle-'))[0] ?? null),
        names: toggles.map((each) => each.getAttribute('aria-label')),
        titles: toggles.map((each) => each.title),
        sizes: controls.map((each) => (each.id || each.getAttribute('class') || each.tagName) + ':' + Math.round(each.getBoundingClientRect().width)),
      };
      document.body.style.width = '';
      return seen;`);
    const names = ['Regex', 'Match Case', 'Compact Graph'];
    // Screenshots: the window with the toolbar at the pane's width and at 300 px (not committed).
    const out = resolve('.vscode-test', 'screenshots');
    mkdirSync(out, { recursive: true });
    for (const [label, width] of [['pane', ''], ['300', '300px']]) {
      await evaluate(`document.body.style.width = ${JSON.stringify(width)};`);
      writeFileSync(join(out, `log134-toolbar-${label}.png`), await driver().takeScreenshot(), 'base64');
      await evaluate("document.body.style.width = '';");
    }
    console.log(`E2E-LOG-134 toolbar screenshots: ${join(out, 'log134-toolbar-pane.png')} ${join(out, 'log134-toolbar-300.png')}`);
    // 550 px: a content box just wider than the 520 px breakpoint (the toolbar pads 8 px a side); the words must fit one row.
    for (const width of ['', '300px', '550px', '900px']) {
      const seen = await layout(width);
      assert.equal(seen.rows, 1, `the toolbar wrapped at ${width || 'the pane\'s width'}: ${JSON.stringify(seen)}`);
      assert.deepEqual(seen.names, names, JSON.stringify(seen));
      assert.deepEqual(seen.titles.map((title) => title.split(':')[0]), names, JSON.stringify(seen));
      if (width === '300px') assert.deepEqual(seen.labels, names.map(() => 'toggle-short'), JSON.stringify(seen));
      if (width === '550px' || width === '900px') assert.deepEqual(seen.labels, names.map(() => 'toggle-long'), JSON.stringify(seen));
    }
    // With a filter chip (the page's own `filters` message, as the host sends it): still one row, the chip's ✕ shown
    // and its whole text its name, cut short only where it has to be.
    const CHIP = 'by GongJuBao Tests, Somebody Else';
    const chip = (chips) => evaluate(`window.postMessage({ kind: 'filters', chips: ${JSON.stringify(chips)}, empty: false }, '*');`);
    await chip([{ dimension: 'user', label: CHIP }]);
    try {
      await driver().wait(async () => evaluate("return !!document.querySelector('#toolbar .filter-chip');"), TIMEOUT, 'the chip was not drawn');
      for (const width of ['', '300px', '900px']) {
        const seen = await layout(width);
        const drawn = await evaluate(`
          document.body.style.width = ${JSON.stringify(width)};
          const chip = document.querySelector('#toolbar .filter-chip');
          const label = chip.querySelector('.chip-label');
          const box = chip.getBoundingClientRect(), bar = document.getElementById('toolbar').getBoundingClientRect();
          // DESIGN §11.11: the label's characters the user can read, one at a time from the start. A cut text keeps its
          // glyphs where they were laid out and paints the ellipsis over the last ones, so a glyph is read only when it
          // ends before the ellipsis' own width at the box's right edge (a width test passes a cut text such as b…).
          const pen = document.createElement('canvas').getContext('2d');
          pen.font = getComputedStyle(label).font;
          const cut = label.scrollWidth > label.clientWidth;
          const limit = label.getBoundingClientRect().right - (cut ? pen.measureText('…').width : 0) + 0.5;
          let shown = 0;
          for (let at = 0; at < label.firstChild.length; at++) {
            const glyph = document.createRange();
            glyph.setStart(label.firstChild, at);
            glyph.setEnd(label.firstChild, at + 1);
            const r = glyph.getBoundingClientRect();
            if (r.width <= 0 || r.right > limit) break;
            shown = at + 1;
          }
          const seen = { text: chip.textContent, cut: label.scrollWidth > label.clientWidth, inside: box.right <= bar.right + 1, width: Math.round(box.width),
            label: Math.round(label.getBoundingClientRect().width), shown, visible: label.textContent.slice(0, shown) };
          document.body.style.width = '';
          return seen;`);
        assert.equal(seen.rows, 1, `the toolbar wrapped with a chip at ${width || 'the pane\'s width'}: ${JSON.stringify({ seen, drawn })}`);
        assert.equal(drawn.text, `${CHIP} ✕`, JSON.stringify(drawn));
        assert.ok(drawn.inside, `the chip ran past the toolbar: ${JSON.stringify(drawn)}`);
        if (width === '900px') assert.equal(drawn.cut, false, `a wide toolbar cut the chip short: ${JSON.stringify(drawn)}`);
        // DESIGN §11.11: a lone ✕ reads as *close*; the chip keeps at least three characters of its label.
        assert.ok(drawn.shown >= 3, `the chip shows less than three characters at ${width || 'the pane\'s width'}: ${JSON.stringify({ seen, drawn })}`);
      }
    } finally {
      await chip([]);
    }
  });

  it('draws the side link as two arrows: the rows between it are one lane wide, HEAD\'s commits in column 0', async () => {
    const seen = await until((now) => between(now).every((row) => row.indent === 14), 'the rows between the side link\'s ends at one lane');
    for (const hash of mains) assert.equal(seen[hash].lane, 0, `main's ${hash.slice(0, 7)} is not in column 0: ${JSON.stringify(seen[hash])}`);
    assert.equal(seen[side].lane, 0, 'the side commit, alone on its row');
  });

  it('a click on the arrow under main\'s newest commit selects the side link\'s parent', async () => {
    // The arrow is drawn in the second column, pointing down from the middle of the row.
    const clicked = await evaluate(`
      const row = document.querySelector('.row[data-hash="${mains[0]}"]');
      const canvas = document.getElementById('lanes');
      const box = row.getBoundingClientRect();
      const x = canvas.getBoundingClientRect().left + 14 + 7;
      row.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: box.top + box.height * 0.75 }));
      return true;`);
    assert.ok(clicked);
    await until((now) => now[start]?.selected === 'true', 'the parent was not selected');
  });

  it('keeps the selected commit\'s own link whole', async () => {
    // The control: collapsed with a commit between its ends selected (the parent, selected above, is one of its ends
    // and keeps it whole too), so a whole link below is the side commit's selection's doing.
    await evaluate(`document.querySelector('.row[data-hash="${mains[3]}"]').click();`);
    await until((now) => now[mains[3]]?.selected === 'true' && between(now).every((row) => row.indent === 14),
      'the side link was not collapsed with a commit between its ends selected');
    await evaluate(`document.querySelector('.row[data-hash="${side}"]').click();`);
    await until((now) => now[side]?.selected === 'true' && between(now).every((row) => row.indent === 28),
      'the side link was not drawn whole with the side commit selected');
  });

  it('Compact off draws every lane again and says so; Log: Toggle Compact Graph turns it back on', async () => {
    await evaluate("document.getElementById('compact-graph').click();");
    const off = await until((now) => now[mains[0]]?.lane === 1, 'Compact off did not give main its own lane back');
    assert.ok(between(off).every((row) => row.indent === 28), JSON.stringify(between(off)));
    assert.equal(await pressed(), 'false');
    assert.equal(await evaluate("return document.querySelector('[role=status]')?.textContent ?? null;"), 'Compact graph off');
    await leaveWebview();
    await runCommandByKeyboard('Log: Toggle Compact Graph');
    await openLogWebview();
    await until((now) => now[mains[0]]?.lane === 0, 'the command did not turn Compact back on');
    assert.equal(await pressed(), 'true');
  });

  it('after a checkout of the side branch, its line is column 0 and the selection stays', async () => {
    await evaluate(`document.querySelector('.row[data-hash="${mains[3]}"]').click();`);
    // The control: main's line is column 0 before the checkout, where the plain layout puts it in lane 1.
    await until((now) => now[mains[3]]?.selected === 'true' && now[mains[0]]?.lane === 0, 'main was not column 0 with the row selected');
    git('checkout', '-q', SIDE);
    // The reload the checkout causes, not one the test asks for.
    const seen = await until((now) => now[side]?.lane === 0 && now[mains[0]]?.lane === 1, 'column 0 did not move to the side branch');
    assert.equal(seen[mains[3]].selected, 'true', 'the selection was lost');
  });
});
