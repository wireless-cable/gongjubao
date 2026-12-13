/**
 * E2E-CMT-101…105 — repository roots in the Changes view, in a real window (DESIGN §11.12).
 *
 * @covers REQ-CMT-101, REQ-CMT-102, REQ-CMT-103, REQ-CMT-104, REQ-CMT-105
 *
 * scratch with a second repository nested in it (`nested-sdk`, kept out of scratch by `info/exclude`). First only
 * scratch has changes: one root. Then both: two roots, in each section in B and at the top in A. Measured from the
 * page's rendered rows: the root's words, count and colours; the bar of every row under a root, without a gap and
 * without moving the indent; a repository's colour the same in the Changes view, the Log and the Repositories view;
 * the root pinned at the top while its rows scroll, moved up with its last row, and a click on the pinned copy
 * focusing the real root. Screenshots of B and A in three themes, `.vscode-test/screenshots/changes-roots-<b|a>-<theme>.png`.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { ActivityBar, VSBrowser } = require('vscode-extension-tester');
const { ready, openGitPanel, openLogWebview, leaveWebview, runCommandByKeyboard, dismissModals, closeEditors } = require('./support/chrome');
const { inPage, PAGE } = require('./support/changes-tree');
const { themedScreenshots, withTheme } = require('./support/blame-columns');

const REPO = resolve('tests/workspaces/scratch');
const NESTED = join(REPO, 'nested-sdk');
const TIMEOUT = 30_000;
const git = (cwd, ...args) => execFileSync('git', args, {
  cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;
/** Files changed in scratch and in nested-sdk: enough rows to scroll under a root. */
const HOST = 40;
const INNER = 30;

/** The Changes page's rows as drawn, with their colours and boxes; the colours as the browser computes them. */
const READ = `
  const tree = document.querySelector('${PAGE}');
  const box = tree.getBoundingClientRect();
  const read = (row) => {
    const label = row.querySelector('.label');
    const after = getComputedStyle(row, '::after');
    return {
      id: row.id, level: Number(row.getAttribute('aria-level')), kind: row.dataset.kind ?? null, label: label?.textContent ?? '',
      description: row.querySelector('.description')?.textContent ?? '', tracking: row.querySelector('.tracking')?.textContent ?? null,
      count: row.querySelector('.count')?.textContent ?? null, name: row.getAttribute('aria-label'),
      labelColour: label ? getComputedStyle(label).color : null, iconColour: row.querySelector('.glyph') ? getComputedStyle(row.querySelector('.glyph')).color : null,
      bar: row.hasAttribute('data-bar') ? { colour: after.backgroundColor, width: after.width, left: after.left } : null,
      top: row.getBoundingClientRect().top - box.top, height: row.getBoundingClientRect().height,
      padding: getComputedStyle(row).paddingLeft, labelLeft: label ? Math.round(label.getBoundingClientRect().left - box.left) : null,
      selected: row.classList.contains('selected'),
    };
  };
  const pins = document.querySelector('.pins');
  return {
    rows: [...tree.querySelectorAll('.row')].map(read), scrollTop: tree.scrollTop, height: tree.clientHeight,
    pins: pins && !pins.hidden ? [...pins.querySelectorAll('.row')].map((row) => ({ label: row.querySelector('.label')?.textContent, kind: row.dataset.kind,
      top: row.getBoundingClientRect().top - box.top, hidden: pins.getAttribute('aria-hidden') })) : [],
    focused: tree.getAttribute('aria-activedescendant'),
  };`;
const read = () => inPage(READ);
const until = async (test, what) => {
  let seen;
  await driver().wait(async () => test(seen = await read()), TIMEOUT).catch(() => assert.fail(`${what}: ${JSON.stringify(seen?.rows.map((row) => [row.level, row.kind, row.label]))}`));
  return seen;
};
const roots = (seen) => seen.rows.filter((row) => row.kind === 'repository');
/** The rows from a root to its last row. */
const under = (seen, root) => {
  const at = seen.rows.indexOf(root);
  const end = seen.rows.findIndex((row, index) => index > at && row.level <= root.level);
  return seen.rows.slice(at, end < 0 ? undefined : end);
};
const layout = async (name) => {
  await runCommandByKeyboard(name === 'repositories' ? 'GongJuBao: Show Repositories First' : 'GongJuBao: Show Sections First');
};

describe('E2E-CMT-101…105 — repository roots in the Changes view', function () {
  this.timeout(600_000);
  let start;
  let exclude;

  before(async () => {
    await ready();
    start = git(REPO, 'rev-parse', 'HEAD').trim();
    exclude = readFileSync(join(REPO, '.git', 'info', 'exclude'), 'utf8');
    writeFileSync(join(REPO, '.git', 'info', 'exclude'), `${exclude}\nnested-sdk/\n`);
    mkdirSync(NESTED, { recursive: true });
    git(NESTED, 'init', '-q', '-b', 'main');
    writeFileSync(join(NESTED, 'base.txt'), 'base\n');
    git(NESTED, 'add', 'base.txt');
    git(NESTED, '-c', 'user.name=T', '-c', 'user.email=t@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'nested base');
    mkdirSync(join(REPO, 'roots'), { recursive: true });
    for (let i = 0; i < HOST; i++) writeFileSync(join(REPO, 'roots', `host-${String(i).padStart(2, '0')}.txt`), `${i}\n`);
    await (await new ActivityBar().getViewControl('Commit')).openView();
  });

  after(async () => {
    await leaveWebview().catch(() => undefined);
    await layout('sections').catch(() => undefined);
    await dismissModals('after E2E-CMT-101');
    git(REPO, 'reset', '-q', '--hard', start);
    rmSync(join(REPO, 'roots'), { recursive: true, force: true });
    rmSync(NESTED, { recursive: true, force: true });
    writeFileSync(join(REPO, '.git', 'info', 'exclude'), exclude);
    await closeEditors();
  });

  it('E2E-CMT-102: one repository with changes is one root: its name, branch and count; no file row names it', async () => {
    const seen = await until((now) => roots(now).length === 1 && now.rows.filter((row) => row.kind === 'file').length === HOST, 'one root over 40 files');
    const [root] = roots(seen);
    console.log(`      the root: ${JSON.stringify(root)}`);
    assert.equal(root.level, 2, 'B: under its section');
    assert.equal(root.label, 'workspace');
    assert.equal(root.description, `(${git(REPO, 'branch', '--show-current').trim()})`);
    assert.equal(root.count, String(HOST));
    // The workspace's upstream state is what earlier suites left: say what git says, not a fixed "none".
    let tracking = [];
    try {
      const [behind, ahead] = git(REPO, 'rev-list', '--left-right', '--count', '@{upstream}...HEAD').trim().split(/\s+/).map(Number);
      tracking = [...(behind > 0 ? [`${behind} behind`] : []), ...(ahead > 0 ? [`${ahead} ahead`] : [])];
    } catch { /* no upstream: no ahead or behind */ }
    assert.equal(root.name, ['workspace', `branch ${git(REPO, 'branch', '--show-current').trim()}`, ...tracking, `${HOST} unversioned files`].join(', '));
    assert.equal(root.labelColour, root.iconColour, 'the name and the icon in one colour');
    assert.notEqual(root.labelColour, seen.rows.find((row) => row.kind === 'section').labelColour, 'the name in the repository\'s colour, not the text\'s');
    for (const file of seen.rows.filter((row) => row.kind === 'file')) {
      assert.ok(!/workspace|nested-sdk/.test(file.description), `${file.label} names its repository: ${file.description}`);
      assert.ok(!/workspace|nested-sdk/.test(file.name), `${file.label}'s name says its repository: ${file.name}`);
    }
  });

  it('E2E-CMT-101: B with two repositories puts a root under each section; A puts the roots first, each with its sections', async () => {
    for (let i = 0; i < INNER; i++) writeFileSync(join(NESTED, `inner-${String(i).padStart(2, '0')}.txt`), `${i}\n`);
    writeFileSync(join(NESTED, 'base.txt'), 'base changed\n');
    git(NESTED, 'add', 'base.txt');
    const b = await until((now) => roots(now).length === 3, 'B: a root for nested-sdk under Staged and Unversioned Files, and workspace\'s');
    assert.deepEqual(b.rows.filter((row) => row.level <= 2).map((row) => [row.level, row.kind, row.label]), [
      [1, 'section', 'Staged (1)'], [2, 'repository', 'nested-sdk'],
      [1, 'section', `Unversioned Files (${HOST + INNER})`], [2, 'repository', 'nested-sdk'], [2, 'repository', 'workspace'],
    ]);
    await themedScreenshots(driver(), 'changes-roots-b');
    await layout('repositories');
    const a = await until((now) => now.rows[0]?.kind === 'repository', 'A: roots at the top');
    assert.deepEqual(a.rows.filter((row) => row.level <= 2).map((row) => [row.level, row.kind, row.label]), [
      [1, 'repository', 'nested-sdk'], [2, 'section', 'Staged (1)'], [2, 'section', `Unversioned Files (${INNER})`],
      [1, 'repository', 'workspace'], [2, 'section', `Unversioned Files (${HOST})`],
    ]);
    assert.equal(roots(a)[0].count, String(INNER + 1), 'A: every change of the repository');
    await themedScreenshots(driver(), 'changes-roots-a');
  });

  it('E2E-CMT-104: every row under a root has the repository\'s 3 px bar, without a gap, the indent as without it', async () => {
    for (const name of ['repositories', 'sections']) {
      if (name === 'sections') {
        await layout('sections');
        await until((now) => now.rows[0]?.kind === 'section', 'B again');
      }
      const seen = await read();
      for (const root of roots(seen)) {
        const run = under(seen, root);
        for (const row of run) {
          assert.ok(row.bar, `${name}: ${row.label} under ${root.label} has no bar`);
          assert.equal(row.bar.colour, root.labelColour, `${name}: ${row.label}'s bar is not ${root.label}'s colour`);
          assert.equal(row.bar.width, '3px');
          assert.equal(row.bar.left, '0px');
          assert.equal(row.padding, `${8 + (row.level - 1) * 8}px`, `${name}: ${row.label}'s indent moved`);
        }
        run.slice(1).forEach((row, index) => assert.equal(row.top, run[index].top + run[index].height, `${name}: a gap above ${row.label}`));
      }
      // A section row in B is in no root: no bar.
      if (name === 'sections') assert.ok(seen.rows.filter((row) => row.kind === 'section').every((row) => row.bar === null), 'a bar on a section in B');
    }
  });

  it('E2E-CMT-103: a repository has one colour in the Changes view, the Log and the Repositories view, in three themes', async () => {
    const THEMES = ['Default Dark Modern', 'Default Light Modern', 'Default High Contrast'];
    for (const theme of THEMES) {
      await withTheme(driver(), theme, async () => {
        const changes = Object.fromEntries(roots(await read()).map((root) => [root.label, [root.labelColour, root.iconColour, root.bar?.colour]]));
        await openLogWebview();
        let log;
        try {
          log = await driver().wait(() => driver().executeScript(`
            const out = {};
            for (const cell of document.querySelectorAll('#scroller .row .repository')) {
              const name = cell.querySelector('.repository-name');
              const bar = cell.querySelector('.repository-bar');
              if (name && bar && name.textContent) out[name.textContent] = [getComputedStyle(name).color, getComputedStyle(bar).backgroundColor];
            }
            return Object.keys(out).length >= 2 ? out : null;`), TIMEOUT, 'the Log\'s Repository column');
        } finally {
          await leaveWebview();
        }
        await openGitPanel();
        const repositories = await driver().wait(() => driver().executeScript(`
          const pane = [...document.querySelectorAll('.pane')].find((each) => (each.querySelector('.pane-header')?.getAttribute('aria-label') ?? '').startsWith('Repositories'));
          if (!pane) return null;
          const out = {};
          for (const row of pane.querySelectorAll('.monaco-list-row')) {
            const name = row.querySelector('.label-name');
            const icon = row.querySelector('.custom-view-tree-node-item-icon');
            if (name && icon) out[name.textContent] = [getComputedStyle(name).color, getComputedStyle(icon).color];
          }
          return Object.keys(out).length >= 2 ? out : null;`), TIMEOUT, 'the Repositories view\'s rows');
        console.log(`      ${theme}: ${JSON.stringify({ changes, log, repositories })}`);
        for (const name of ['workspace', 'nested-sdk']) {
          const colour = changes[name][0];
          assert.deepEqual(changes[name], [colour, colour, colour], `${theme}: ${name}'s name, icon and bar in the Changes view`);
          assert.deepEqual(log[name], [colour, colour], `${theme}: ${name}'s name and bar in the Log`);
          assert.deepEqual(repositories[name], [colour, colour], `${theme}: ${name}'s name and icon in the Repositories view`);
        }
        assert.notEqual(changes.workspace[0], changes['nested-sdk'][0], `${theme}: two repositories, one colour`);
        await (await new ActivityBar().getViewControl('Commit')).openView();
      });
    }
  });

  it('E2E-CMT-105: a root stays pinned at the top while its rows scroll, goes up with its last row, and a click focuses it', async () => {
    for (const name of ['repositories', 'sections']) {
      await layout(name);
      await until((now) => now.rows[0]?.kind === (name === 'repositories' ? 'repository' : 'section'), `${name} drawn`);
      const seen = await read();
      assert.ok(seen.height >= 110, `the list is ${seen.height} px high: too low to pin`);
      // nested-sdk's longest root: in both layouts, rows of another root follow it, so its last row can reach the top.
      const root = roots(seen).filter((row) => row.label === 'nested-sdk').sort((a, b) => under(seen, b).length - under(seen, a).length)[0];
      const run = under(seen, root);
      const at = seen.rows.indexOf(root);
      const last = at + run.length - 1;
      // The depth of the pinned rows above the root's rows: in B its section too.
      const depth = name === 'sections' ? 2 : 1;
      const scroll = (rows) => inPage(`document.querySelector('${PAGE}').scrollTop = arguments[0]; return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));`, rows * 22);
      await scroll(at + 10.5);
      let now = await read();
      assert.deepEqual(now.pins.map((pin) => pin.label).slice(-1), ['nested-sdk'], `${name}: pinned at row ${at + 10.5}: ${JSON.stringify(now.pins)}`);
      assert.equal(now.pins.at(-1).top, (depth - 1) * 22, `${name}: the root's pinned row is at its place`);
      assert.equal(now.pins[0].hidden, 'true', 'the pinned rows are hidden from a screen reader');
      // Half a row before its last row leaves the place under the pins: moved up by half a row.
      await scroll(last - (depth - 1) + 0.5);
      now = await read();
      assert.equal(now.pins.at(-1)?.label, 'nested-sdk', `${name}: pinned at the root's last row`);
      assert.equal(now.pins.at(-1).top, (depth - 1) * 22 - 11, `${name}: the pinned root goes up with its last row`);
      await scroll(at + 10.5);
      await inPage(`[...document.querySelectorAll('.pins .row')].at(-1).querySelector('.label').click();`);
      now = await driver().wait(async () => {
        const after = await read();
        return after.focused === root.id ? after : null;
      }, TIMEOUT, `${name}: a click on the pinned root did not focus the root`);
      const real = now.rows.find((row) => row.id === root.id);
      assert.equal(real.top, (depth - 1) * 22, `${name}: the real root is not at the top, under the pins above it`);
      await scroll(0);
    }
  });
});
