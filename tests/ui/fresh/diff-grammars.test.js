/**
 * E2E-DIF-106 — a JSON, a YAML and an extension-grammar file are syntax-coloured in the side-by-side diff.
 *
 * @covers REQ-DIF-058
 *
 * Three languages: json, yaml and bazel. JSON and YAML are built-in grammars; bazel's came from an
 * installed extension, so the third file is `.injfix`, whose grammar is the fixture extension that
 * tools/run-ui-tests.mjs packages from tests/ui/fixtures/grammar-extension and installs in every
 * window. Asserted as E2E-DIF-058 does: a span the page painted (`.tm-<id>`) whose computed colour is
 * not its line's own. The control is the fixture's install: run without it (extras emptied), JSON and YAML passed and
 * the `.injfix` case failed.
 */

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { VSBrowser } = require('vscode-extension-tester');
const { ready, runCommandByKeyboard, closeEditors, openInEditor, switchToWebviewWith, leaveWebview } = require('../support/chrome');

const SCRATCH = join(__dirname, '..', '..', 'workspaces', 'scratch');
const TIMEOUT = 30_000;
const git = (...args) => execFileSync('git', args, {
  cwd: SCRATCH, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' },
});
const driver = () => VSBrowser.instance.driver;

/** Every painted span in the working column whose colour is not its line's, with its text. */
const PAINTED = `
  const column = document.querySelectorAll('#side-by-side .cm-editor')[1];
  if (!column) return null;
  return [...column.querySelectorAll('.cm-line span')]
    .filter((each) => /(^| )tm-\\d+( |$)/.test(each.className))
    .filter((each) => getComputedStyle(each).color !== getComputedStyle(each.closest('.cm-line')).color)
    .map((each) => each.textContent);`;

const FILES = [
  { name: 'grammars.json', before: '{\n  "name": "a",\n  "count": 1\n}\n', after: '{\n  "name": "b",\n  "count": 2\n}\n' },
  { name: 'grammars.yaml', before: '# a note\nname: a\ncount: 1\n', after: '# a note\nname: b\ncount: 2\n' },
  { name: 'grammars.injfix', before: '# a note\nrule "a"\n', after: '# a note\nrule "b"\nload "c"\n' },
];

describe('E2E-DIF-106 — JSON, YAML and an extension\'s grammar are coloured in the diff', function () {
  this.timeout(240_000);

  before(async () => {
    for (const file of FILES) writeFileSync(join(SCRATCH, file.name), file.before);
    git('add', '--', ...FILES.map((file) => file.name));
    git('-c', 'user.name=GongJuBao Tests', '-c', 'user.email=tests@gongjubao.invalid',
      'commit', '-q', '--no-gpg-sign', '-m', 'diff grammars: the files');
    for (const file of FILES) writeFileSync(join(SCRATCH, file.name), file.after);
    await ready();
  });

  after(async () => {
    await leaveWebview();
    await closeEditors();
    try { git('rm', '-q', '--cached', '--', ...FILES.map((file) => file.name)); } catch { /* already gone */ }
    try { git('commit', '-q', '--no-gpg-sign', '-m', 'diff grammars: done', '--allow-empty'); } catch { /* nothing */ }
    for (const file of FILES) rmSync(join(SCRATCH, file.name), { force: true });
  });

  for (const file of FILES) {
    it(`paints ${file.name} in colours of its own`, async () => {
      await closeEditors();
      await openInEditor(file.name, TIMEOUT);
      await runCommandByKeyboard('GongJuBao: Show Diff');
      await switchToWebviewWith('#side-by-side .cm-editor');
      try {
        const painted = await driver().wait(async () => {
          const spans = await driver().executeScript(PAINTED);
          return spans && spans.length > 0 ? spans : null;
        }, TIMEOUT, `no span of ${file.name} in a colour of its own`).catch(() => null);
        assert.ok(painted, `${file.name} is not syntax-coloured in the diff`);
      } finally {
        await leaveWebview();
      }
    });
  }
});
