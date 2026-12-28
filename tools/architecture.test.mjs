/**
 * The architectural rules — UT-ARC-011, UT-ARC-012, UT-ARC-013, UT-ARC-020.
 *
 * Each rule is proven both ways: a fixture that must be rejected, and one that must be
 * accepted. A rule that only ever sees clean code has not been shown to work.
 *
 * Fixtures are written to a temp directory, as REQ-TST-001 requires of tier 1.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { checkArchitecture, checkLayers, collectSources } from './architecture.mjs';
import { parseRequirements } from './spec.mjs';
import { fileURLToPath } from 'node:url';

/** The product sources, for the source-level rules at the foot of this file. */
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');

let root;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'gongjubao-arc-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Write a fixture and run every rule over it. */
function scan(files, manifest) {
  for (const [rel, source] of Object.entries(files)) {
    const path = join(root, rel);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source);
  }
  return checkArchitecture({ root, files: collectSources(join(root, 'src')), manifest });
}

const rules = (violations) => violations.map((v) => v.rule);

/** @covers REQ-ARC-011 */
describe('UT-ARC-011 — no proposed APIs', () => {
  it('rejects `enabledApiProposals` in the manifest', () => {
    mkdirSync(join(root, 'src'), { recursive: true });
    const v = scan({ 'src/a.ts': 'export const x = 1;\n' }, { enabledApiProposals: ['scmHistoryProvider'] });
    expect(rules(v)).toContain('REQ-ARC-011');
    expect(v[0].file).toBe('package.json');
  });

  it.each([
    ['SourceControlHistoryProvider', 'const p: SourceControlHistoryProvider = h;'],
    ['TabInputTextMerge', 'if (tab.input instanceof TabInputTextMerge) { use(tab); }'],
    ['SourceControl.actionButton', 'sourceControl.actionButton = button;'],
    ['SourceControlInputBox.validateInput', 'scm.inputBox.validateInput = check;'],
    ['registerTimelineProvider', 'vscode.workspace.registerTimelineProvider(id, provider);'],
  ])('rejects a reference to %s', (_name, line) => {
    expect(rules(scan({ 'src/a.ts': `declare const x: any;\n${line}\n` }, {}))).toContain('REQ-ARC-011');
  });

  it('accepts `showInputBox({ validateInput })`, which is a stable API', () => {
    const v = scan(
      { 'src/a.ts': 'vscode.window.showInputBox({ prompt: "Branch name", validateInput: (s) => null });\n' },
      {},
    );
    expect(v).toEqual([]);
  });

  it('accepts a manifest with no proposal key', () => {
    expect(scan({ 'src/a.ts': 'export const x = 1;\n' }, { name: 'gongjubao' })).toEqual([]);
  });
});

/** @covers REQ-ARC-012 */
describe('UT-ARC-012 — no undocumented commands', () => {
  it.each([
    'vscode.commands.executeCommand("_open.mergeEditor", a, b);',
    "commands.executeCommand('_workbench.secret');",
  ])('rejects %s', (line) => {
    expect(rules(scan({ 'src/a.ts': `${line}\n` }, {}))).toContain('REQ-ARC-012');
  });

  it('accepts a documented command', () => {
    expect(scan({ 'src/a.ts': 'vscode.commands.executeCommand("vscode.diff", left, right);\n' }, {})).toEqual([]);
  });

  it('does not flag an underscore-prefixed string that is not a command argument', () => {
    expect(scan({ 'src/a.ts': 'const label = "_not_a_command";\n' }, {})).toEqual([]);
  });
});

/** @covers REQ-ARC-013 */
describe('UT-ARC-013 — no CSS injected through textDecoration', () => {
  it('rejects a value smuggling extra declarations', () => {
    const source = 'const o = { textDecoration: "none; position: absolute; background-image: url(x)" };\n';
    expect(rules(scan({ 'src/a.ts': source }, {}))).toContain('REQ-ARC-013');
  });

  it('accepts a plain value', () => {
    expect(scan({ 'src/a.ts': 'const o = { textDecoration: "underline" };\n' }, {})).toEqual([]);
  });

  it('does not flag the word in a comment or an unrelated string', () => {
    const source = '// textDecoration: "a; b" is forbidden\nconst note = \'textDecoration: "a; b"\';\n';
    expect(scan({ 'src/a.ts': source }, {})).toEqual([]);
  });
});

/**
 * @covers REQ-ARC-024
 *
 * A spec-level assertion rather than an AST rule: REQ-ARC-024's acceptance is that no
 * requirement depends on non-Git change tracking. VS Code's own Local History and
 * Timeline occupy that role, and a second change journal competing with them is the
 * thing being ruled out. The guard is against a *future* requirement quietly
 * reintroducing one, so it asserts the current set stays clean.
 */
describe('UT-ARC-024 — no Local History clone', () => {
  it('leaves REQ-ARC-024 as the only requirement that mentions a non-Git change journal', () => {
    const mentions = [...parseRequirements().values()]
      .filter((r) => /local history|change journal/i.test(r.body))
      .map((r) => r.id);
    expect(mentions).toEqual(['REQ-ARC-024']);
  });
});

/**
 * @covers REQ-GIT-022
 *
 * `git rev-parse` echoes `--end-of-options` back on stdout — on success, not only on
 * failure. Measured on git 2.55:
 *
 *   $ git rev-parse --end-of-options feat
 *   --end-of-options
 *   a57a72c…                                      exit 0
 *
 * It is plumbing, and prints back arguments it does not consume; every other command this
 * extension passes the flag to swallows it silently — `for-each-ref`, `rev-list`, `log`,
 * `branch --list`, `diff`, `show-ref` and `merge-base` were each checked. `--verify` makes
 * it print exactly the SHA, and nothing at all for a ref that is not there.
 *
 * Three call sites read the result as a revision and got `"--end-of-options\n<sha>"`:
 * REQ-BRN-031's Restore built an invalid `git branch` and failed with "not a valid object
 * name", and Update Info's changed-file list was always empty. A source-level rule rather
 * than a unit test because the argv is inline in the adapters, where tier 1 cannot reach
 * it — and because the way this returns is somebody adding a fourth one.
 */
describe('UT-GIT-022 — rev-parse needs --verify wherever options are terminated', () => {
  it('finds no rev-parse that terminates options without --verify', () => {
    const offenders = [];
    for (const file of collectSources(SRC)) {
      const text = readFileSync(file, 'utf8');
      text.split('\n').forEach((line, index) => {
        if (!line.includes("'rev-parse'")) return;
        if (!line.includes("'--end-of-options'")) return;
        if (line.includes("'--verify'")) return;
        offenders.push(`${file}:${index + 1}`);
      });
    }
    expect(offenders).toEqual([]);
  });

  it('is looking at real sources, and would catch one', () => {
    // The control. Without it the assertion above passes just as happily over an empty
    // file list, which is how a gate comes to report success over nothing.
    const files = collectSources(SRC);
    expect(files.length).toBeGreaterThan(50);
    const bad = "await git.text(['rev-parse', '--end-of-options', ref]);";
    expect(bad.includes("'rev-parse'") && bad.includes("'--end-of-options'") && !bad.includes("'--verify'")).toBe(true);
  });
});

/**
 * Every webview's inline script must be JavaScript a browser will run.
 *
 * Deliberately untagged. It does not test REQ-CNF-010 or REQ-RWR-040 — it tests a
 * precondition for either being satisfiable at all — and tagging it would report those
 * requirements as covered by a file that never opens their surfaces.
 *
 * The defect it exists for: a webview's script is written as a **template literal inside a
 * `.ts` file**, so `tsc` type-checks the file around it and nothing whatsoever checks the
 * string. `(firstFocusable as HTMLElement).focus()` therefore shipped verbatim to the
 * browser, which stopped at `as` with a SyntaxError and executed **none of the file**. Two
 * panels had it — the merge view and the interactive rebase editor — so both
 * rendered an empty container, silently, in every build since they were written.
 *
 * Nothing below tier 3 could see it. `tsc` passes, the architecture rules pass, the unit
 * tests exercise the pure builders the script was going to render, and a tier-2 test that
 * asserts the panel exists passes too — the panel does exist. Only the rendered DOM is
 * empty. That is the shape REQ-TST-031 warns about, and the reason it insists webview tests
 * reach inside the frame.
 *
 * The check is `new Function`, which is V8's own parser and therefore the same judgement
 * the webview will make. `${…}` interpolations are replaced with a literal `0` first: their
 * *values* are not knowable here, but every one of them sits in an expression position, so
 * a placeholder preserves the syntax around it — which is all this is reading.
 */
describe('every embedded webview script parses as JavaScript', () => {
  const EMBEDDED = /<script nonce="\$\{nonce\}">([\s\S]*?)<\/script>/g;
  const scripts = collectSources(SRC).flatMap((file) => {
    const text = readFileSync(file, 'utf8');
    return [...text.matchAll(EMBEDDED)].map((match) => ({
      file,
      line: text.slice(0, match.index).split('\n').length,
      body: match[1].replace(/\$\{[^}]*\}/g, '0'),
    }));
  });

  // The control. Every assertion below is a loop over `scripts`, and a loop over nothing
  // passes — which is exactly how this check would rot the day the markup changes shape.
  it('finds the panels that embed one', () => {
    // The three-pane comparison's script is a bundle of its own (`out/three-way.js`,
    // REQ-DIF-050) and so is the merge view's (`out/merge.js`), which tsc and esbuild check
    // instead of this; the rebase editor's remains.
    expect(scripts.length).toBeGreaterThanOrEqual(1);
  });

  it.each(scripts.map((script) => [`${script.file.split('/src/')[1]}:${script.line}`, script]))(
    '%s', (_name, script) => {
      expect(() => new Function(script.body)).not.toThrow();
    },
  );

  // …and the rule is shown to work by rejecting the real defect, rather than only by
  // accepting the fixed sources.
  it('rejects the TypeScript cast that shipped in two of them', () => {
    const broken = "const el = document.querySelector('button');\nif (el) (el as HTMLElement).focus();\n";
    expect(() => new Function(broken)).toThrow(/Unexpected identifier/);
  });
});

/**
 * One import for each case of the layer check: name, file, source, and a part of the message (null: the import is allowed).
 */
const LAYER_CASES = [
  // Each form of an import.
  ['a value import', 'src/core/x.ts', "import * as vscode from 'vscode';", 'src/core imports no package'],
  ['a side-effect import', 'src/core/x.ts', "import 'vscode';", 'src/core imports no package'],
  ['a type-only import', 'src/core/x.ts', "import type { T } from 'node:path';", 'src/core imports no package'],
  ['an inline type import', 'src/core/x.ts', "import { type T } from 'node:path';", 'src/core imports no package'],
  ['a named re-export', 'src/core/x.ts', "export { y } from 'vscode';", 'src/core imports no package'],
  ['a type-only re-export', 'src/core/x.ts', "export type { T } from 'vscode';", 'src/core imports no package'],
  ['a star re-export', 'src/core/x.ts', "export * from 'vscode';", 'src/core imports no package'],
  ['a namespace re-export', 'src/core/x.ts', "export * as v from 'vscode';", 'src/core imports no package'],
  ['a dynamic import', 'src/core/x.ts', "export const v = import('vscode');", 'src/core imports no package'],
  ['a dynamic import in a function', 'src/core/x.ts', "export async function f() {\n  return (await import('vscode')).l10n;\n}", 'src/core imports no package'],
  ['a dynamic import in parentheses', 'src/core/x.ts', "export const v = import(('vscode'));", 'src/core imports no package'],
  ['a deferred dynamic import', 'src/core/x.ts', "export const v = import.defer('vscode');", 'src/core imports no package'],
  ['a deferred import', 'src/core/x.ts', "import defer * as v from 'vscode';", 'src/core imports no package'],
  ['a require call', 'src/core/x.ts', "export const v = require('vscode');", 'src/core imports no package'],
  ['an optional require call', 'src/core/x.ts', "export const v = require?.('vscode');", 'src/core imports no package'],
  ['a require call in parentheses', 'src/core/x.ts', "export const v = (require)(('vscode'));", 'src/core imports no package'],
  ['an import-equals', 'src/core/x.ts', "import v = require('vscode');", 'src/core imports no package'],
  ['a type-only import-equals', 'src/core/x.ts', "import type v = require('vscode');", 'src/core imports no package'],
  ['an import type', 'src/core/x.ts', "export type T = import('vscode').Uri;", 'src/core imports no package'],
  ['a typeof import type', 'src/core/x.ts', "export type T = typeof import('vscode');", 'src/core imports no package'],
  ['an import in a declared module', 'src/core/x.ts', "declare module 'm' {\n  import { Uri } from 'vscode';\n}", 'src/core imports no package'],
  // What is not an import with a literal specifier.
  ['a dynamic import of a variable', 'src/core/x.ts', 'export const f = (name: string) => import(name);', null],
  ['a dynamic import of a template', 'src/core/x.ts', 'export const v = import(`vscode`);', null],
  ['a require of a template', 'src/core/x.ts', 'export const v = require(`vscode`);', null],
  ['a require without an argument', 'src/core/x.ts', 'export const v = require();', null],
  ['a method with the name require', 'src/core/x.ts', "export const v = module.require('vscode');", null],
  ['require.resolve', 'src/core/x.ts', "export const v = require.resolve('vscode');", null],
  ['the name of a declared module', 'src/core/x.ts', "declare module 'vscode' {}", null],
  ['an import-equals of a namespace', 'src/core/x.ts', 'import v = A.B;', null],
  ['an export without a module', 'src/core/x.ts', 'const v = 1;\nexport { v };', null],
  ['a comment and a string', 'src/core/x.ts', "// import 'vscode';\n/** @type {import('vscode')} */\nexport const v = \"import 'vscode'\";", null],
  // The files that the check reads.
  ['a declaration file', 'src/core/x.d.ts', "import 'vscode';", 'src/core imports no package'],
  ['a folder with the name out', 'src/core/out/x.ts', "import 'vscode';", 'src/core imports no package'],
  ['a .tsx file', 'src/core/x.tsx', "import 'vscode';", null],
  ['a .mts file', 'src/core/x.mts', "import 'vscode';", null],
  ['a .js file', 'src/core/x.js', "import 'vscode';", null],
  ['a file in node_modules', 'src/core/node_modules/m/x.ts', "import 'vscode';", null],
  ['a file outside src', 'companion/src/x.ts', "import 'node:child_process';", null],
  // src/core.
  ['core: another layer', 'src/core/a/x.ts', "import '../../git/executor';", 'src/core imports only src/core'],
  ['core: src/webview', 'src/core/x.ts', "import '../webview/main';", 'src/core imports only src/core'],
  ['core: a folder that starts with core', 'src/core/x.ts', "import '../core-two/x';", 'src/core imports only src/core'],
  ['core: child_process', 'src/core/x.ts', "import 'node:child_process';", 'child_process is imported only by'],
  ['core: @codemirror', 'src/core/x.ts', "import '@codemirror/view';", 'src/core imports no package'],
  ['core: core', 'src/core/a/x.ts', "import '../b/y';\nexport * from '..';", null],
  ['core: node:crypto', 'src/core/x.ts', "import 'node:crypto';", null],
  ['core: node:util', 'src/core/x.ts', "import 'node:util';", null],
  ['core: jsonc-parser', 'src/core/x.ts', "import 'jsonc-parser';", null],
  // src/webview.
  ['webview: a feature', 'src/webview/x.ts', "import '../views/changes';", 'src/webview imports only'],
  ['webview: a package', 'src/webview/x.ts', "import 'lit';", 'src/webview imports no package'],
  ['webview: vscode', 'src/webview/x.ts', "import 'vscode';", 'src/webview imports no package'],
  ['webview: the bare @codemirror scope', 'src/webview/x.ts', "import '@codemirror/';", 'src/webview imports no package'],
  ['webview: @codemirror', 'src/webview/x.ts', "import '@codemirror/view';", null],
  ['webview: webview and core', 'src/webview/x.ts', "import './icons';\nimport '../core/log/protocol';", null],
  // The host and src/extension.ts.
  ['host: src/webview', 'src/diff/x.ts', "import '../webview/side-by-side';", 'the host does not import src/webview'],
  ['extension: src/webview', 'src/extension.ts', "import './webview/main';", 'the host does not import src/webview'],
  ['host: src/extension.ts', 'src/views/x.ts', "import type { A } from '../extension';", 'nothing imports src/extension.ts'],
  ['host: src/extension.ts, with .ts', 'src/views/x.ts', "import '../extension.ts';", 'nothing imports src/extension.ts'],
  ['host: src/extension.ts, with .js', 'src/views/x.ts', "import '../extension.js';", 'nothing imports src/extension.ts'],
  ['host: src/extension.ts, with .mjs', 'src/views/x.ts', "import '../extension.mjs';", 'nothing imports src/extension.ts'],
  ['core: src/extension.ts', 'src/core/x.ts', "import '../extension';", 'nothing imports src/extension.ts'],
  ['extension: itself', 'src/extension.ts', "import './extension';", null],
  ['host: vscode, a package, a feature and core', 'src/diff/x.ts', "import 'vscode';\nimport 'node:fs';\nimport '../views/x';\nimport '../core/x';", null],
  // Processes.
  ['host: node:child_process', 'src/log/x.ts', "import 'node:child_process';", 'child_process is imported only by'],
  ['host: child_process', 'src/log/x.ts', "import 'child_process';", 'child_process is imported only by'],
  ['the executor: child_process', 'src/git/executor.ts', "import 'node:child_process';", null],
  ['the external tools: child_process', 'src/diff/external-tools.ts', "import 'child_process';", null],
  ['the signature trust: child_process', 'src/log/signature-trust.ts', "import 'node:child_process';", null],
];

/** @covers REQ-ARC-020 */
describe('UT-ARC-020 — layer imports', () => {
  it.each(LAYER_CASES)('%s in %s', (_name, file, code, message) => {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src/allowed.ts'), 'export {};\n');
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), `${code}\n`);
    expect(checkLayers(root)).toEqual(message === null ? [] : [
      { rule: 'REQ-ARC-020', file, line: expect.any(Number), message: expect.stringContaining(message) },
    ]);
  });

  it('gives the line of the module name', () => {
    mkdirSync(join(root, 'src/core'), { recursive: true });
    writeFileSync(join(root, 'src/core/x.ts'), "import 'node:util';\nimport {\n  Uri,\n} from 'vscode';\n");
    expect(checkLayers(root).map((v) => v.line)).toEqual([4]);
  });

  it('refuses a root without a file to check', () => {
    const none = [{ rule: 'REQ-ARC-020', file: 'src', line: 0, message: expect.stringContaining('no .ts file') }];
    expect(checkLayers(root)).toEqual(none);
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src/x.js'), "import 'vscode';\n");
    expect(checkLayers(root)).toEqual(none);
  });

  it.each([
    ['fails', "import 'vscode';", 1],
    ['passes', "import 'node:util';", 0],
  ])('npm run check:architecture %s on a file with %s', async (_name, code, status) => {
    for (const dir of ['src/core', 'tests']) mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, 'package.json'), '{}');
    writeFileSync(join(root, 'tests/review-exemptions.baseline'), '');
    writeFileSync(join(root, 'src/core/x.ts'), `${code}\n`);
    const { argv } = process;
    const exit = vi.spyOn(process, 'exit').mockImplementation((n) => { throw new Error(`exit ${n}`); });
    const lines = [];
    for (const method of ['log', 'error']) vi.spyOn(console, method).mockImplementation((line) => lines.push(line));
    try {
      process.argv = [argv[0], 'check-architecture.mjs', root];
      vi.resetModules();
      const run = import('./check-architecture.mjs');
      if (status) await expect(run).rejects.toThrow('exit 1');
      else await run;
    } finally {
      process.argv = argv;
      vi.restoreAllMocks();
    }
    expect(exit).toHaveBeenCalledTimes(status);
    expect(lines.join('\n')).toContain(status ? 'REQ-ARC-020  src/core/x.ts:1' : 'architecture checks passed — 1 source file(s)');
  });
});
