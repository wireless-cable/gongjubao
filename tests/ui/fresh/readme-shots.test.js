/**
 * The README's screenshots: each main view on a fixture repository, saved as a PNG in the folder that
 * `E2E_README_SHOTS` names (`npm run shots` names docs/images/). Skipped when it is not set, so a test run never
 * writes them.
 *
 * Fixture content only: the scratch repository with a made-up history, made-up names and `.invalid` addresses.
 * Dark theme (VS Code's default). Read every image before you commit it: no home path, real name, e-mail
 * address or host name may show.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { ActivityBar, By, Key, VSBrowser } = require('vscode-extension-tester');
const {
  skipBecause, ready, openLogWebview, leaveWebview, switchToWebviewWith, runCommandByKeyboard,
  closeEditors, closeMergeView, openBranchesPopup, dismiss, rightClickRowContaining, dragSideBar, closingKeys,
} = require('../support/chrome');
const { pickFromOpenMenu, openMenuLabels, closeOpenMenu } = require('../support/native-menu');

const SHOTS = process.env.E2E_README_SHOTS ? resolve(process.env.E2E_README_SHOTS) : '';
const REPO = join(__dirname, '..', '..', 'workspaces', 'scratch');
const SETTINGS = join(process.env.TEST_RESOURCES || join(tmpdir(), 'test-resources'), 'settings', 'User', 'settings.json');
const TIMEOUT = 30_000;
const driver = () => VSBrowser.instance.driver;

/** The made-up people of the fixture history. */
const PEOPLE = {
  ana: ['Ana Example', 'ana@example.invalid'],
  ben: ['Ben Sample', 'ben@example.invalid'],
  chen: ['Chen Fixture', 'chen@example.invalid'],
};
let clock = Date.parse('2026-03-02T09:00:00Z');

const git = (...args) => execFileSync('git', args, {
  cwd: REPO,
  encoding: 'utf8',
  env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
/** A commit by `who`, five hours after the one before. */
const commitAs = (who, ...args) => {
  clock += 5 * 3600 * 1000;
  const [name, email] = PEOPLE[who];
  const date = new Date(clock).toISOString();
  execFileSync('git', ['commit', '-q', '--no-gpg-sign', ...args], {
    cwd: REPO,
    env: {
      ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email, GIT_COMMITTER_DATE: date,
    },
  });
};
const write = (file, text) => {
  mkdirSync(join(REPO, file, '..'), { recursive: true });
  writeFileSync(join(REPO, file), text);
};
const change = (who, message, files) => {
  for (const [file, text] of Object.entries(files)) write(file, text);
  git('add', '-A');
  commitAs(who, '-m', message);
};

const REPORT = (format, extra = '') => `import { Entry } from './parse';

export function report(entries: Entry[]): string {
  const lines = entries.map((entry) => \`\${entry.name}: \${entry.value}\`);
  return [\`Report of \${new Date().${format}}\`, ...lines].join('\\n');
}
${extra}`;

/** The fixture history: two merged branches, a tag, a branch to rebase and a branch that conflicts. */
function buildHistory() {
  change('ana', 'Add a parser for the settings file', {
    'src/parse.ts': 'export interface Entry { name: string; value: string }\n\nexport function parse(text: string): Entry[] {\n  return text.split(\'\\n\').filter(Boolean).map((line) => {\n    const [name, value] = line.split(\'=\');\n    return { name: name.trim(), value: value.trim() };\n  });\n}\n',
  });
  change('ben', 'Add the report command', { 'src/report.ts': REPORT('toDateString()') });
  git('checkout', '-q', '-b', 'feature/search');
  change('chen', 'Add the search command', { 'src/search.ts': 'export function search(items: string[], word: string): string[] {\n  return items.filter((item) => item.includes(word));\n}\n' });
  change('chen', 'Search: match whole words only', { 'src/search.ts': 'export function search(items: string[], word: string): string[] {\n  const whole = new RegExp(`\\\\b${word}\\\\b`);\n  return items.filter((item) => whole.test(item));\n}\n' });
  git('checkout', '-q', 'main');
  change('ana', 'Fix the date format in the report', { 'src/report.ts': REPORT('toISOString()') });
  git('merge', '-q', '--no-ff', '--no-edit', 'feature/search');
  commitAs('ben', '--amend', '--no-edit', '--reset-author');
  git('checkout', '-q', '-b', 'fix/notes');
  change('chen', 'Correct the setup steps in the notes', { 'docs/notes.md': 'notes\n\nRun `npm ci`, then `npm test`.\n' });
  git('checkout', '-q', 'main');
  change('ben', 'Count the entries in the report footer', {
    'src/report.ts': REPORT('toISOString()', '\nexport function footer(entries: Entry[]): string {\n  return `${entries.length} entries`;\n}\n'),
  });
  git('tag', 'v1.2.0');
  git('merge', '-q', '--no-ff', '--no-edit', 'fix/notes');
  commitAs('ana', '--amend', '--no-edit', '--reset-author');
  git('push', '-q', 'origin', 'main');
  // A branch with four commits, for the interactive rebase.
  git('checkout', '-q', '-b', 'feature/export');
  change('chen', 'Export: add the CSV writer', { 'src/export.ts': 'export function csv(rows: string[][]): string {\n  return rows.map((row) => row.join(\',\')).join(\'\\n\');\n}\n' });
  change('chen', 'Export: add a header row', { 'src/export.ts': 'export function csv(rows: string[][], header: string[]): string {\n  return [header, ...rows].map((row) => row.join(\',\')).join(\'\\n\');\n}\n' });
  change('ana', 'Export: quote fields that hold a comma', { 'src/export.ts': 'const field = (text: string) => (text.includes(\',\') ? `"${text}"` : text);\n\nexport function csv(rows: string[][], header: string[]): string {\n  return [header, ...rows].map((row) => row.map(field).join(\',\')).join(\'\\n\');\n}\n' });
  change('chen', 'Export: fix a typo in a comment', { 'src/export.ts': '// One CSV line for each row.\nconst field = (text: string) => (text.includes(\',\') ? `"${text}"` : text);\n\nexport function csv(rows: string[][], header: string[]): string {\n  return [header, ...rows].map((row) => row.map(field).join(\',\')).join(\'\\n\');\n}\n' });
  git('checkout', '-q', 'main');
  // Two branches that change the same lines, for the merge view.
  git('checkout', '-q', '-b', 'feature/limits');
  change('ben', 'Limit the report to 100 entries', {
    'src/report.ts': REPORT('toISOString()', '\nexport function footer(entries: Entry[]): string {\n  return `${Math.min(entries.length, 100)} of ${entries.length} entries`;\n}\n'),
  });
  git('checkout', '-q', 'main');
  change('ana', 'Name the footer in the report', {
    'src/report.ts': REPORT('toISOString()', '\nexport function footer(entries: Entry[]): string {\n  return `Total: ${entries.length} entries`;\n}\n'),
  });
}

/** The window as it is now, saved as `<name>.png`; the panel hidden unless `panel`. */
async function shoot(name, panel = false) {
  await leaveWebview();
  const shown = await driver().executeScript("const part = document.querySelector('.part.panel'); return !!part && part.offsetHeight > 0;");
  if (shown !== panel) await runCommandByKeyboard('View: Toggle Panel Visibility');
  await driver().sleep(1000);
  writeFileSync(join(SHOTS, `${name}.png`), await driver().takeScreenshot(), 'base64');
}

/** The window as it is now, saved as `<name>.png`, with nothing toggled: for a quick input or a menu that is open. */
async function snap(name) {
  await leaveWebview();
  await driver().sleep(800);
  writeFileSync(join(SHOTS, `${name}.png`), await driver().takeScreenshot(), 'base64');
}

/** Merge the settings `extra` into the window's user settings, and give the window time to read them. */
async function setSettings(extra) {
  writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(readFileSync(SETTINGS, 'utf8')), ...extra }, null, 2));
  await driver().sleep(2500);
}

/** `src/<file>` opened from the Explorer, its tab in front. */
async function openSource(file) {
  const explorer = await (await new ActivityBar().getViewControl('Explorer')).openView();
  const section = await explorer.getContent().getSection('scratch');
  await section.openItem('src', file);
  const tab = By.css(`.tabs-container .tab[aria-label^="${file}"]`);
  await driver().wait(async () => (await driver().findElements(tab)).length > 0, TIMEOUT, `${file} never opened as an editor`);
  await (await driver().findElement(tab)).click();
}

/** Collapse (`true`) or expand the panel's Repositories, Branches and Worktrees views, so the Log has the width. */
async function otherPanelViews(collapse) {
  await leaveWebview();
  await driver().executeScript(`
    for (const header of document.querySelectorAll('.part.panel .pane-header')) {
      if (!/^(Repositories|Branches|Worktrees)/i.test(header.textContent.trim())) continue;
      if ((header.getAttribute('aria-expanded') === 'true') === arguments[0]) header.click();
    }`, collapse);
  await driver().sleep(500);
}

/** Click the Log row whose text holds `text`, so its details show. */
async function selectLogRow(text) {
  const row = await driver().wait(async () => {
    const rows = await driver().findElements(By.css('.row'));
    for (const each of rows) if ((await each.getText().catch(() => '')).includes(text)) return each;
    return false;
  }, TIMEOUT, `no Log row holds "${text}"`);
  await driver().executeScript('arguments[0].scrollIntoView({ block: "center" });', row);
  await row.click();
}

describe('README screenshots (when E2E_README_SHOTS names a folder)', function () {
  this.timeout(600_000);
  let start = '';
  let original = '';

  before(async function () {
    if (!SHOTS) skipBecause(this, 'README screenshots off: E2E_README_SHOTS not set');
    mkdirSync(SHOTS, { recursive: true });
    await ready();
    // A window size that stays readable at the README's width.
    await driver().manage().window().setRect({ x: 0, y: 0, width: 1440, height: 900 }).catch(() => undefined);
    original = readFileSync(SETTINGS, 'utf8');
    writeFileSync(SETTINGS, JSON.stringify({ ...JSON.parse(original), 'gongjubao.blame.presentation': 'column' }, null, 2));
    start = git('rev-parse', 'HEAD').trim();
    buildHistory();
    await closeEditors();
  });

  after(async () => {
    if (!SHOTS) return;
    await leaveWebview();
    for (const args of [['merge', '--abort'], ['checkout', '-q', '-f', 'main'], ['reset', '-q', '--hard', start], ['clean', '-fdq'],
      ['branch', '-q', '-D', 'feature/search', 'fix/notes', 'feature/export', 'feature/limits'], ['tag', '-d', 'v1.2.0']]) {
      try { git(...args); } catch { /* already so */ }
    }
    await closeMergeView('after the README screenshots');
    writeFileSync(SETTINGS, original);
  });

  it('the Log: the commit graph and a merge commit\'s details', async () => {
    await openLogWebview();
    await driver().wait(async () => (await driver().findElements(By.css('.row'))).length >= 10, TIMEOUT, 'the Log never listed the history');
    await leaveWebview();
    await runCommandByKeyboard('View: Toggle Maximized Panel');
    await otherPanelViews(true);
    await openLogWebview();
    await selectLogRow("Merge branch 'feature/search'");
    await shoot('log', true);
    await otherPanelViews(false);
    await runCommandByKeyboard('View: Toggle Maximized Panel');
    // The other shots have the whole window; the branches popup closes if the palette runs after it opens.
    await runCommandByKeyboard('View: Toggle Panel Visibility');
  });

  it('the branches popup', async () => {
    await openBranchesPopup();
    await driver().sleep(500);
    await shoot('branches');
    await dismiss();
  });

  it('blame in a column before each line', async () => {
    await openSource('report.ts');
    await runCommandByKeyboard('GongJuBao: Blame');
    await driver().wait(() => driver().executeScript(`
      return [...document.querySelectorAll('.editor-instance .view-line span')].some((span) => {
        const content = getComputedStyle(span, '::before').content;
        return content && /Ana|Ben/.test(content);
      });`), TIMEOUT, 'no blame annotation appeared');
    await shoot('blame');
    await runCommandByKeyboard('GongJuBao: Hide Blame');
  });

  it('the History view of a file', async () => {
    await openSource('report.ts');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await runCommandByKeyboard('GongJuBao: Show History');
    await switchToWebviewWith('#rows[role="listbox"]');
    await driver().wait(async () => (await driver().findElements(By.css('.row'))).length >= 3, TIMEOUT, 'the History view listed no revisions');
    await (await driver().findElements(By.css('.row')))[1].click();
    await leaveWebview();
    await dragSideBar(350);
    await driver().sleep(1000);
    await shoot('history');
    await dragSideBar(-350);
    await closeEditors();
  });

  it('the interactive rebase editor', async () => {
    git('checkout', '-q', 'feature/export');
    await openLogWebview();
    await driver().wait(async () => (await driver().getPageSource()).includes('Export: add the CSV writer'), TIMEOUT, 'the Log never listed the branch');
    await rightClickRowContaining('Export: add the CSV writer');
    await leaveWebview();
    await pickFromOpenMenu('Interactively Rebase from Here…', 'the first export commit');
    await driver().wait(async () => (await driver().findElements(By.css('.tabs-container .tab[aria-label^="Rebasing Commits"]'))).length > 0,
      TIMEOUT, 'the rebase editor never opened');
    await switchToWebviewWith('table.rebase-plan');
    await shoot('rebase');
    await closeEditors();
    git('checkout', '-q', 'main');
  });

  it('the three-way merge view on a conflict', async () => {
    try { git('merge', 'feature/limits'); } catch { /* the conflict is the point */ }
    assert.equal(git('status', '--porcelain').trim(), 'UU src/report.ts', 'the merge did not stop on the conflict');
    await openSource('report.ts');
    await runCommandByKeyboard('GongJuBao: Open in Merge View');
    await driver().wait(async () => (await driver().findElements(By.css('.tabs-container .tab[aria-label^="Merge src/report.ts"]'))).length > 0,
      TIMEOUT, 'the merge view never opened');
    await switchToWebviewWith('.mg-grid .side-by-side-column[role=region]');
    await driver().wait(() => driver().executeScript("return document.querySelectorAll('.mg-box').length > 0;"), TIMEOUT, 'no conflict box');
    await shoot('merge');
    await closeMergeView('after the merge screenshot');
    git('merge', '--abort');
  });

  it('the Commit view and the side-by-side diff', async () => {
    await openSource('report.ts');
    write('src/report.ts', REPORT('toISOString()', '\nexport function footer(entries: Entry[]): string {\n  const count = entries.length;\n  return `Total: ${count} ${count === 1 ? \'entry\' : \'entries\'}`;\n}\n'));
    write('src/export.ts', 'export function csv(rows: string[][]): string {\n  return rows.map((row) => row.join(\';\')).join(\'\\n\');\n}\n');
    git('add', 'src/export.ts');
    write('docs/usage.md', '# Usage\n\nRun the report with `report <file>`.\n');
    await runCommandByKeyboard('GongJuBao: Show Diff');
    await switchToWebviewWith('#side-by-side .cm-editor');
    await leaveWebview();
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await switchToWebviewWith('#changes[role="tree"]');
    await driver().wait(async () => (await driver().findElements(By.css('.row'))).length >= 3, TIMEOUT, 'the Changes page listed no changes');
    await shoot('commit');
  });

  it('review mode: the page that shows a commit before it runs', async () => {
    await setSettings({ 'gongjubao.reviewMode': 'some' });
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await switchToWebviewWith('.msg textarea');
    await driver().executeScript("const f = document.querySelector('.msg textarea'); f.value = 'Export: use semicolons'; f.dispatchEvent(new Event('input'));");
    await driver().findElement(By.css('.msg .split .main')).click();
    await leaveWebview();
    const page = By.css('.tabs-container .tab[aria-label^="Review: "]');
    await driver().wait(async () => (await driver().findElements(page)).length > 0, TIMEOUT, 'the review page never opened');
    await switchToWebviewWith('.rv-toolbar');
    await snap('review');
    await closingKeys(Key.ESCAPE);
    await leaveWebview();
    await setSettings({ 'gongjubao.reviewMode': 'none' });
  });

  it('stash: the Stash Changes prompt', async () => {
    await runCommandByKeyboard('GongJuBao: Stash Changes…');
    await driver().sleep(1500);
    await snap('stash');
    await dismiss();
  });

  it('sync: the Push prompt, with one commit ahead of the remote', async () => {
    git('add', 'src/export.ts');
    commitAs('ben', '-m', 'Export: use semicolons');
    await runCommandByKeyboard('GongJuBao: Push…');
    await driver().sleep(1500);
    await snap('sync');
    await dismiss();
  });

  it('conflicts: the Commit view while a merge waits on a file', async () => {
    git('reset', '-q', '--hard', 'HEAD');
    git('clean', '-fdq');
    try { git('merge', 'feature/limits'); } catch { /* the conflict is the point */ }
    assert.equal(git('status', '--porcelain').trim(), 'UU src/report.ts', 'the merge did not stop on the conflict');
    await (await new ActivityBar().getViewControl('Commit')).openView();
    await switchToWebviewWith('#changes[role="tree"]');
    await driver().wait(async () => (await driver().findElements(By.css('.row'))).length >= 1, TIMEOUT, 'the Changes page listed no conflict');
    await snap('conflicts');
    git('merge', '--abort');
  });

  it('history rewriting: the menu of a commit in the Log', async () => {
    await openLogWebview();
    await driver().wait(async () => (await driver().findElements(By.css('.row'))).length >= 10, TIMEOUT, 'the Log never listed the history');
    await leaveWebview();
    await runCommandByKeyboard('View: Toggle Panel Visibility');
    await runCommandByKeyboard('View: Toggle Maximized Panel');
    await otherPanelViews(true);
    await openLogWebview();
    await rightClickRowContaining('Fix the date format in the report');
    await leaveWebview();
    await openMenuLabels('a commit of the Log');
    await snap('rewrite');
    await closeOpenMenu();
    await otherPanelViews(false);
    await runCommandByKeyboard('View: Toggle Maximized Panel');
    await runCommandByKeyboard('View: Toggle Panel Visibility');
  });
});
