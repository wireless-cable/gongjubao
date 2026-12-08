/**
 * E2E-LOG-001 — a merge commit does not look like every other row.
 *
 * @covers REQ-LOG-001
 *
 * `UT-LOG-001` proves the arithmetic: `isMergeCommit` reads the second parent off the
 * layout's own edges. What only a rendered window can answer is whether that reached the
 * surface — whether the row carries `.merge`, whether the stylesheet actually dims a
 * dimmed row, and whether the canvas draws a *ring* rather than a dot. A unit test cannot
 * see any of those, and the change shipped with none of them covered.
 *
 * **The merge is built here and removed again.** The scratch repository is linear, and
 * other suites in this window count its rows; a merge left behind would change what they
 * see. `commit-tree` writes the fixture without touching the working tree — two objects
 * and one ref, against a checkout-and-merge that would leave the index dirty for whatever
 * runs next.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, openGitPanel, openLogWebview, leaveWebview } = require('./support/chrome');

const SCRATCH = join(__dirname, '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const REF = 'refs/heads/merge-fixture';
const MERGE_SUBJECT = 'merge fixture: the side branch';
const SIDE_SUBJECT = 'merge fixture: the side commit';

const git = (...args) =>
  execFileSync('git', args, {
    cwd: SCRATCH,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
  });

/** @covers REQ-LOG-001 */
describe('E2E-LOG-001 — merge commits are distinguishable', function () {
  this.timeout(180_000);

  const driver = () => VSBrowser.instance.driver;
  const evaluate = (script) => driver().executeScript(script);

  /**
   * Make the log re-read the repository.
   *
   * `GraphView` refreshes when its view becomes visible, so leaving the Git tab and coming
   * back is a reload. This suite runs after the flows `REQ-TST-030` names, so the log is
   * already open on a history built before this fixture existed — without the reload the
   * merge row is simply not there, and the failure reads as "the row is missing" rather
   * than "the log was never told".
   */
  const reloadLog = async () => {
    await driver().switchTo().defaultContent();
    for (const tab of await driver().findElements({ css: '.part.panel .composite-bar .action-label' })) {
      if ((await tab.getText().catch(() => '')).trim().toUpperCase() === 'TERMINAL') {
        await tab.click();
        break;
      }
    }
    // REQ-TST-023: waited on, not slept through.
    await driver().wait(async () => {
      const chosen = await driver().findElements(
        { css: '.part.panel .composite-bar .action-item.checked .action-label' });
      const label = chosen[0] ? (await chosen[0].getText().catch(() => '')).trim().toUpperCase() : '';
      // Terminal shown, not merely Git unchecked: mid-switch no tab is checked, and Git clicked then was undone by the
      // Terminal's own activation landing after it (E2E-LOG-134's DIAG in the gate of 7c05b1c3: TERMINAL checked, no Log).
      return label === 'TERMINAL';
    }, TIMEOUT, 'the panel never showed the Terminal tab');
    await openGitPanel();
  };

  before(async () => {
    await ready();
    const head = git('rev-parse', 'HEAD').trim();
    const author = ['-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid'];
    // The same tree for both, so the merge introduces no change and the fixture cannot
    // affect any suite that reads a diff. The topology is the whole point of it.
    const side = git(...author, 'commit-tree', `${head}^{tree}`, '-p', head, '-m', SIDE_SUBJECT).trim();
    const merge = git(...author, 'commit-tree', `${head}^{tree}`,
      '-p', head, '-p', side, '-m', MERGE_SUBJECT).trim();
    git('update-ref', REF, merge);

    await reloadLog();
    await openLogWebview();
    await driver().wait(async () => await evaluate(
      `return [...document.querySelectorAll('.row .subject')]`
      + `.some((s) => s.textContent.includes(${JSON.stringify(MERGE_SUBJECT)}));`),
      TIMEOUT, 'the merge commit never appeared in the log');
  });

  after(async () => {
    await leaveWebview().catch(() => undefined);
    git('update-ref', '-d', REF);
  });

  it('marks the merge row and leaves an ordinary commit unmarked', async () => {
    const marked = await evaluate(
      `const find = (text) => [...document.querySelectorAll('.row')]`
      + `  .find((r) => (r.querySelector('.subject') || {}).textContent?.includes(text));`
      + `const merge = find(${JSON.stringify(MERGE_SUBJECT)});`
      + `const side = find(${JSON.stringify(SIDE_SUBJECT)});`
      + `return { merge: merge ? merge.classList.contains('merge') : null,`
      + `         side: side ? side.classList.contains('merge') : null };`);

    // Both rows must exist. Without this a selector that matched nothing would report
    // `null` for each and the comparison below would pass against no rows at all.
    assert.notEqual(marked.merge, null, 'the merge row was not in the DOM');
    assert.notEqual(marked.side, null, 'the ordinary row was not in the DOM');

    assert.equal(marked.merge, true, 'the merge row does not carry .merge');
    assert.equal(marked.side, false, 'an ordinary commit was marked as a merge');
  });

  it('dims the subject and author of a merge row', async () => {
    const colours = await evaluate(
      `const find = (text) => [...document.querySelectorAll('.row')]`
      + `  .find((r) => (r.querySelector('.subject') || {}).textContent?.includes(text));`
      + `const read = (row) => ({`
      + `  subject: getComputedStyle(row.querySelector('.subject')).color,`
      + `  author: getComputedStyle(row.querySelector('.author')).color });`
      + `return { merge: read(find(${JSON.stringify(MERGE_SUBJECT)})),`
      + `         side: read(find(${JSON.stringify(SIDE_SUBJECT)})) };`);

    // The control: a theme that resolved `--vscode-disabledForeground` to nothing would
    // leave both rows the same colour, and "they differ" is the only claim worth making —
    // the exact value is the theme's business, not this test's.
    assert.ok(colours.side.subject, 'no colour resolved for an ordinary subject at all');
    assert.notEqual(colours.merge.subject, colours.side.subject,
      `the merge subject is ${colours.merge.subject}, the same as an ordinary row`);
    assert.notEqual(colours.merge.author, colours.side.author,
      `the merge author is ${colours.merge.author}, the same as an ordinary row`);
  });

  it('draws the merge node as a ring and an ordinary node as a filled dot', async () => {
    /*
     * Read off the canvas, because that is the only place the shape exists — there is no
     * element to query and no style to compute.
     *
     * **The measure is colour, not opacity.** The first version of this test counted opaque
     * pixels and failed against correct code: the ring's interior is filled with
     * `--vscode-editor-background` so the lanes cannot show through it, and an opaque fill
     * is exactly as opaque as a dot. What makes the node hollow is that its centre is the
     * *background* colour while a filled node's centre is its lane colour.
     *
     * The node is found as the widest run of opaque pixels across the row's centre line,
     * which avoids having to know the row's lane. Its midpoint is the centre of the node.
     */
    const probe = await evaluate(
      `const canvas = document.querySelector('#lanes');`
      + `const scroller = document.querySelector('#scroller');`
      + `const ctx = canvas.getContext('2d');`
      + `const dpr = window.devicePixelRatio || 1;`
      + `const find = (text) => [...document.querySelectorAll('.row')]`
      + `  .find((r) => (r.querySelector('.subject') || {}).textContent?.includes(text));`
      + `const node = (row) => {`
      + `  const y = Math.round((row.offsetTop + row.offsetHeight / 2 - scroller.scrollTop) * dpr);`
      + `  if (y < 0 || y >= canvas.height) return { width: -1 };`
      + `  const data = ctx.getImageData(0, y, canvas.width, 1).data;`
      + `  let best = 0, bestStart = 0, run = 0;`
      + `  for (let x = 0; x < canvas.width; x++) {`
      + `    if (data[x * 4 + 3] > 128) {`
      + `      run++;`
      + `      if (run > best) { best = run; bestStart = x - run + 1; }`
      + `    } else { run = 0; }`
      + `  }`
      + `  const mid = bestStart + Math.floor(best / 2);`
      + `  return { width: Math.round(best / dpr),`
      + `           centre: [data[mid * 4], data[mid * 4 + 1], data[mid * 4 + 2]] };`
      + `};`
      + `const bg = getComputedStyle(document.body).backgroundColor`
      + `  .match(/\\d+/g).slice(0, 3).map(Number);`
      + `return { bg, merge: node(find(${JSON.stringify(MERGE_SUBJECT)})),`
      + `         side: node(find(${JSON.stringify(SIDE_SUBJECT)})) };`);

    const near = (a, b) => a.every((value, i) => Math.abs(value - b[i]) <= 8);

    // Both nodes have to have been found before either colour means anything: a canvas that
    // read back empty gives a width of 0 and a centre of [0,0,0], and black happens to be
    // some themes' background — which would let "the centre is the background" pass against
    // a probe that never saw the graph. An ordinary dot is 7px across.
    assert.ok(probe.side.width >= 5,
      `found no filled node to measure — widest opaque run was ${probe.side.width}px`);
    assert.ok(probe.merge.width >= 5,
      `found no merge node to measure — widest opaque run was ${probe.merge.width}px`);

    // The control for the colour comparison itself: an ordinary node's centre must *differ*
    // from the background, or "the merge centre matches the background" is a claim the probe
    // would make about any two pixels it read.
    assert.ok(!near(probe.side.centre, probe.bg),
      `an ordinary node's centre is ${probe.side.centre}, indistinguishable from the `
      + `background ${probe.bg} — the probe is not reading the node`);

    assert.ok(near(probe.merge.centre, probe.bg),
      `the merge node's centre is ${probe.merge.centre}, not the background ${probe.bg} — `
      + `it is drawn filled rather than as a ring`);

    // And the ring is the larger circle of the two, which is the other half of telling them
    // apart at a glance.
    assert.ok(probe.merge.width > probe.side.width,
      `the merge node is ${probe.merge.width}px across against the ordinary ${probe.side.width}px`);
  });
});
