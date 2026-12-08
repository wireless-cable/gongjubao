import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, waitFor } from '../support/harness';

/**
 * IT-ARC-045 — GongJuBao colours with the WSL companion's theme and grammars.
 *
 * @covers REQ-ARC-045
 *
 * Both extensions run in one local test host (the `companion` label). The seam
 * `companion.forceRemote` makes GongJuBao ask the companion as it does in a remote session; the
 * companion then answers from the same disk, so the colours must equal the local path's (the
 * control that the two paths agree). Only a run in WSL shows the cross-host routing.
 */
describe('IT-ARC-045 — GongJuBao colours with the WSL companion\'s theme and grammars', function () {
  this.timeout(60_000);
  const workbench = vscode.workspace.getConfiguration('workbench');
  const editor = vscode.workspace.getConfiguration('editor');
  let saved: string | undefined;

  const seam = async () => (await api()) as unknown as {
    companion: { forceRemote: string | undefined; theme(): Promise<unknown>; grammar(scopeName: string): Promise<unknown> };
    tokenTheme: { theme: { id: string } };
    tokens: {
      tokens(document: vscode.TextDocument, version: number, from: unknown, to: unknown): Promise<{ lines: { line: number; spans: number[] }[]; colorMap: string[] } | null>;
      /** Private: forgotten so the next index is built as a fresh WSL session builds it. */
      grammars: { forget(): void };
    };
  };
  /** The theme service forgets on this setting; set and cleared, it re-resolves with no change. */
  const reresolve = async () => {
    await editor.update('tokenColorCustomizations', {}, vscode.ConfigurationTarget.Global);
    await editor.update('tokenColorCustomizations', undefined, vscode.ConfigurationTarget.Global);
  };
  const coloured = async (document: vscode.TextDocument) => {
    const answer = await (await seam()).tokens.tokens(document, document.version, 0, document.lineCount);
    assert.ok(answer, 'answered for the current version');
    return answer.lines.map((line) => ({ line: line.line, colours: line.spans.filter((_, i) => i % 4 === 2).map((id) => answer.colorMap[id]) }));
  };

  before(() => { saved = workbench.inspect<string>('colorTheme')?.globalValue; });
  afterEach(async () => {
    const extension = await seam();
    // The #58 case's shadows, if any.
    delete (extension.companion as { theme?: unknown }).theme;
    delete (extension.companion as { grammar?: unknown }).grammar;
    extension.companion.forceRemote = undefined;
    extension.tokens.grammars.forget();
    await reresolve();
  });
  after(async () => { await workbench.update('colorTheme', saved, vscode.ConfigurationTarget.Global); });

  it('answers the theme command with plain JSON, protocol 1, and the active theme\'s rules', async () => {
    await workbench.update('colorTheme', 'Dark Modern', vscode.ConfigurationTarget.Global);
    const answer = await vscode.commands.executeCommand<{ protocol: number; kind: string; label: string; rules: unknown[] }>('gongjubaoCompanion.theme');
    assert.equal(answer.protocol, 1);
    assert.equal(answer.kind, 'dark');
    assert.equal(answer.label, 'Dark Modern');
    assert.ok(answer.rules.length > 10, `rules: ${answer.rules.length}`);
  });

  it('colours a TypeScript document through the companion exactly as the local path does, and recolours on a switch', async () => {
    await workbench.update('colorTheme', 'Dark Modern', vscode.ConfigurationTarget.Global);
    const document = await vscode.workspace.openTextDocument({ language: 'typescript', content: '// a note\nconst x = "s";\n' });
    const local = await coloured(document);
    assert.ok(local.length > 0, 'the control: the local path colours it');
    const extension = await seam();
    extension.companion.forceRemote = 'wsl-test';
    await reresolve();
    await waitFor(() => /^companion:(?!pending)/.test(extension.tokenTheme.theme.id), 'the companion\'s theme');
    assert.deepEqual(await coloured(document), local, 'the same colours through the companion');
    await workbench.update('colorTheme', 'Light Modern', vscode.ConfigurationTarget.Global);
    await waitFor(() => /^companion:(?!pending).*Light/.test(extension.tokenTheme.theme.id), 'the companion\'s Light Modern');
    assert.notDeepEqual(await coloured(document), local, 'recoloured with Light Modern');
  });

  /**
   * In WSL the first diff after activation stayed plain. The first theme is
   * `companion:pending` (no rules); its answer came while the grammar was still being fetched,
   * the request then tokenised in the pending theme into a fresh cache entry, and the re-ask on
   * the theme change found those empty lines done. The companion's answers are ordered here so the
   * theme lands while the grammar is out.
   */
  it('#58: a document first asked about while the companion\'s theme is pending is coloured once it arrives', async () => {
    await workbench.update('colorTheme', 'Dark Modern', vscode.ConfigurationTarget.Global);
    const content = '# a note\n$x = "s"\nfunction Get-It { param($a) return $a }\n';
    const local = await coloured(await vscode.workspace.openTextDocument({ language: 'powershell', content }));
    assert.ok(local.length > 0, 'the control: the local path colours PowerShell');
    const extension = await seam();
    const client = extension.companion;
    // The theme answer lands inside the grammar's round trip, every time, by order rather than by
    // the clock: the theme waits until the grammar is asked, the grammar until the theme has landed.
    // A warm companion answered the theme before the first request otherwise, and the race did not happen.
    const { theme, grammar } = Object.getPrototypeOf(client) as { theme(): Promise<unknown>; grammar(scopeName: string): Promise<unknown> };
    let asked!: () => void;
    const grammarAsked = new Promise<void>((resolve) => { asked = resolve; });
    client.theme = async () => { await grammarAsked; return theme.call(client); };
    client.grammar = async (scopeName: string) => {
      asked();
      await waitFor(() => /^companion:(?!pending)/.test(extension.tokenTheme.theme.id), 'the companion\'s theme, during the grammar');
      return grammar.call(client, scopeName);
    };
    client.forceRemote = 'wsl-test';
    extension.tokens.grammars.forget();
    await reresolve();
    const document = await vscode.workspace.openTextDocument({ language: 'powershell', content });
    assert.match(extension.tokenTheme.theme.id, /^companion:pending/, 'the precondition: asked while the theme is pending');
    await coloured(document);
    await waitFor(() => /^companion:(?!pending)/.test(extension.tokenTheme.theme.id), 'the companion\'s theme');
    const again = await coloured(document);
    assert.ok(again.length > 0, 'coloured after the theme arrived (plain for the session before #58)');
    assert.deepEqual(again, local, 'the same colours as the local path');
  });

  it('gives a grammar by its scope name only, and nothing for a path, a non-string or an unknown scope', async () => {
    const ts = await vscode.commands.executeCommand<{ protocol: number; scopeName: string; format: string; text: string | null }>('gongjubaoCompanion.grammar', 'source.ts');
    assert.equal(ts.protocol, 1);
    assert.equal(ts.scopeName, 'source.ts');
    assert.ok(ts.text && ts.text.length > 1000, 'the TypeScript grammar\'s text');
    if (ts.format === 'json') assert.equal((JSON.parse(ts.text) as { scopeName?: string }).scopeName, 'source.ts');
    for (const bad of ['../x', 42, 'source.nothing', '/etc/passwd']) {
      const answer = await vscode.commands.executeCommand<{ text: string | null }>('gongjubaoCompanion.grammar', bad);
      assert.equal(answer.text, null, JSON.stringify(bad));
    }
    const listed = await vscode.commands.executeCommand<{ grammars: { scopeName: string; path?: unknown }[] }>('gongjubaoCompanion.grammars');
    assert.ok(listed.grammars.some((entry) => entry.scopeName === 'source.ts'));
    assert.ok(listed.grammars.every((entry) => entry.path === undefined), 'no path crosses');
  });
});
