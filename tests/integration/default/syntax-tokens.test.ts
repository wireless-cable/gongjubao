import * as assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api } from '../support/harness';
import { GrammarRegistry } from '../../../src/theme/grammars';
import type { CompanionClient } from '../../../src/theme/companion-client';

/**
 * Syntax colours as the editor gives them (REQ-DIF-058): a document's lines coloured by the
 * installed grammar in the active theme.
 *
 * @covers REQ-DIF-058
 *
 * The oracle is the theme's own file, read here independently of the service: the colour its
 * `comment` rule gives. Two built-in themes, so a recolour on switching is seen too.
 */

/** The `comment` colour in one of the built-in base theme files, lower-cased. */
function commentColour(file: string): string {
  const themes = join(vscode.extensions.getExtension('vscode.theme-defaults')!.extensionPath, 'themes');
  const theme = JSON.parse(readFileSync(join(themes, file), 'utf8')) as { tokenColors: { scope?: unknown; settings: { foreground?: string } }[] };
  const rule = theme.tokenColors.find((each) => each.scope === 'comment');
  assert.ok(rule?.settings.foreground, `${file} has a comment rule`);
  return rule.settings.foreground.toLowerCase();
}

async function colourOfFirstSpan(document: vscode.TextDocument): Promise<string | undefined> {
  const answer = await (await api()).tokens.tokens(document, document.version, 0, document.lineCount);
  assert.ok(answer, 'answered for the current version');
  const first = answer.lines.find((line) => line.line === 0);
  return first ? answer.colorMap[first.spans[2]!] : undefined;
}

describe('IT-DIF-058 — syntax colours read from the installed grammar and theme', function () {
  this.timeout(60_000);
  const settings = vscode.workspace.getConfiguration('workbench');
  let saved: string | undefined;

  before(() => { saved = settings.inspect<string>('colorTheme')?.globalValue; });
  after(async () => { await settings.update('colorTheme', saved, vscode.ConfigurationTarget.Global); });

  it('a TypeScript comment has the colour the active theme file gives comment, and recolours on a switch', async () => {
    const document = await vscode.workspace.openTextDocument({ language: 'typescript', content: '// a note\nconst x = 1;\n' });

    await settings.update('colorTheme', 'Dark Modern', vscode.ConfigurationTarget.Global);
    assert.equal(await colourOfFirstSpan(document), commentColour('dark_vs.json'));

    await settings.update('colorTheme', 'Light Modern', vscode.ConfigurationTarget.Global);
    assert.equal(await colourOfFirstSpan(document), commentColour('light_vs.json'));
  });

  it('a language no extension colours gets no spans (the control)', async () => {
    const document = await vscode.workspace.openTextDocument({ language: 'plaintext', content: '// a note\n' });
    const answer = await (await api()).tokens.tokens(document, document.version, 0, document.lineCount);
    assert.deepEqual(answer?.lines, []);
  });

  it('a stale version and a hostile range get nothing, and a huge range is clamped', async () => {
    const document = await vscode.workspace.openTextDocument({ language: 'typescript', content: 'let a = 1;\n'.repeat(3000) });
    const tokens = (await api()).tokens;
    assert.equal(await tokens.tokens(document, document.version + 1, 0, 10), null);
    assert.equal(await tokens.tokens(document, document.version, '0' as unknown, 10), null);
    const answer = await tokens.tokens(document, document.version, -1, 1e9);
    assert.ok(answer);
    assert.equal(answer.from, 0);
    assert.ok(answer.to <= 2000, `clamped to 2000 lines, got ${answer.to}`);
  });
});

/**
 * In a WSL session with the Bazel extension installed on the WSL side, starlark must still have a grammar. When the
 * companion answers, its list (the UI host's extensions) must not be the whole index: this side's extensions are
 * read too. A registry built here with a
 * stub companion whose list has JSON and not TypeScript, which a built-in extension on this side contributes.
 */
describe('IT-DIF-058 — in a remote session, a grammar only this side has colours its language', function () {
  this.timeout(60_000);

  it('TypeScript from this side\'s file; JSON still asked of the companion', async () => {
    const asked: string[] = [];
    const client = {
      asking: true,
      onDidInstall: () => new vscode.Disposable(() => undefined),
      grammars: async () => [{ scopeName: 'source.json', language: 'json', embeddedLanguages: {}, injectTo: [] }],
      grammar: async (scopeName: string) => {
        asked.push(scopeName);
        return { scopeName, format: 'json' as const, text: JSON.stringify({ scopeName, patterns: [] }) };
      },
    };
    const output = vscode.window.createOutputChannel('IT-DIF-058 remote', { log: true });
    const own = vscode.extensions.getExtension('wireless-cable.gongjubao');
    assert.ok(own, 'this extension, for its onig.wasm');
    const registry = new GrammarRegistry(own.extensionPath, output, client as unknown as CompanionClient);
    try {
      // The control: TypeScript is contributed on this side, by a built-in extension.
      assert.ok(vscode.extensions.all.some((each) => JSON.stringify((each.packageJSON as { contributes?: unknown }).contributes ?? {}).includes('"source.ts"')),
        'no extension on this side contributes source.ts');
      const typescript = await registry.grammarFor('typescript');
      assert.ok(typescript, 'no grammar for typescript, which this side has and the companion does not');
      assert.ok(!asked.includes('source.ts'), `the companion was asked for this side's grammar: ${JSON.stringify(asked)}`);
      const json = await registry.grammarFor('json');
      assert.ok(json, 'no grammar for json, from the companion');
      assert.ok(asked.includes('source.json'), `the companion's grammar was not asked of it: ${JSON.stringify(asked)}`);
    } finally {
      registry.dispose();
      output.dispose();
    }
  });
});
