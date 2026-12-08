/**
 * The active theme's TextMate rules (REQ-DIF-058) — UT-DIF-058.
 */

import { describe, it, expect } from 'vitest';
import { posix } from 'node:path';
import { render } from './render.mjs';
import {
  findTheme, resolveThemeFile, customise, validColour, TOKEN_GROUPS, uncolouredNotice,
} from '../src/core/theme/token-theme.ts';
import { indexGrammars, indexGrammarSources } from '../src/core/theme/grammars.ts';

const ext = '/ext/theme-defaults';
const contributions = [
  { extensionPath: ext, id: 'Dark 2026', label: 'Dark 2026', uiTheme: 'vs-dark', path: './themes/2026-dark.json' },
  { extensionPath: ext, id: 'Dark Modern', label: 'Dark Modern', uiTheme: 'vs-dark', path: './themes/dark_modern.json' },
  { extensionPath: '/ext/solar', label: 'Solarized Fixture', uiTheme: 'vs-dark', path: './solar.json' },
];
const files = {
  [`${ext}/themes/dark_modern.json`]: `{
    // JSONC: comments and trailing commas, as theme files have them
    "include": "./dark_plus.json",
    "colors": { "editor.foreground": "#CCCCCC" },
    "tokenColors": [ { "scope": "keyword", "settings": { "foreground": "#C586C0" } }, ],
  }`,
  [`${ext}/themes/dark_plus.json`]: `{
    "tokenColors": [
      { "scope": "comment", "settings": { "foreground": "#6A9955" } },
      { "scope": "keyword", "settings": { "foreground": "#569CD6" } },
      { "scope": "string", "settings": { "foreground": "red" } }
    ]
  }`,
  [`${ext}/themes/2026-dark.json`]: `{ "tokenColors": [ { "scope": "comment", "settings": { "foreground": "#808080", "fontStyle": "italic" } } ] }`,
  '/ext/solar/solar.json': '{ "include": "../../etc/passwd.json", "tokenColors": "./solar.tmTheme" }',
};
const read = (path) => files[path] ?? null;
const within = (root) => (path) => path === root || path.startsWith(`${root}/`);
const resolve = (theme) => resolveThemeFile(
  posix.join(theme.extensionPath, theme.path), read, within(theme.extensionPath), posix.join, posix.dirname);

/** @covers REQ-DIF-058 */
describe('UT-DIF-058 — the active theme\'s rules, read as the editor reads them', () => {
  it('finds the theme by id, by label, by its old name, and falls back to the kind\'s default', () => {
    expect(findTheme(contributions, 'Dark Modern', 'dark')?.path).toBe('./themes/dark_modern.json');
    expect(findTheme(contributions, 'Solarized Fixture', 'dark')?.path).toBe('./solar.json');
    expect(findTheme(contributions, 'Default Dark Modern', 'dark')?.path).toBe('./themes/dark_modern.json');
    expect(findTheme(contributions, 'Uninstalled Theme', 'dark')?.id).toBe('Dark 2026');
    expect(findTheme([], 'Dark Modern', 'dark')).toBeNull();
  });

  it('lays the included file under the theme\'s own rules, and takes the theme\'s foreground', () => {
    const theme = resolve(contributions[1]);
    expect(theme.rules.map((rule) => [rule.scope, rule.settings.foreground])).toEqual([
      ['comment', '#6a9955'], ['keyword', '#569cd6'], ['string', undefined], ['keyword', '#c586c0'],
    ]);
    expect(theme.foreground).toBe('#cccccc');
    // The oracle the IT uses: comment is the file's own colour.
    expect(theme.rules.find((rule) => rule.scope === 'comment')?.settings.foreground).toBe('#6a9955');
  });

  it('refuses an include outside the extension and a .tmTheme, and says so — plain, not wrong', () => {
    const theme = resolve(contributions[2]);
    expect(theme.rules).toEqual([]);
    expect(theme.notes.map(render).join('\n')).toMatch(/outside its extension/);
    expect(theme.notes.map(render).join('\n')).toMatch(/\.tmTheme/);
  });

  it('stops an include loop, notes JSONC errors, and reads on as far as the file parses', () => {
    const loop = {
      '/ext/l/a.json': '{ "include": "./b.json", "tokenColors": [ { "scope": "a", "settings": { "foreground": "#010101" } } ] }',
      '/ext/l/b.json': '{ "include": "./a.json", "tokenColors": [ { "scope": "b", "settings": { "foreground": "#020202" } }, ] , }',
      '/ext/l/bad.json': '{ "tokenColors": [ { "scope": "c", "settings": { "foreground": "#030303" } } ',
    };
    const theme = resolveThemeFile('/ext/l/a.json', (path) => loop[path] ?? null, within('/ext/l'), posix.join, posix.dirname);
    expect(theme.rules.map((rule) => rule.scope)).toEqual(['b', 'a']);
    expect(theme.notes.map(render).join('\n')).toMatch(/include loop/);
    const broken = resolveThemeFile('/ext/l/bad.json', (path) => loop[path] ?? null, within('/ext/l'), posix.join, posix.dirname);
    expect(broken.notes.map(render).join('\n')).toMatch(/JSONC error/);
  });

  it('reads a missing theme file as no rules (the control for plain)', () => {
    const theme = resolveThemeFile('/ext/gone/theme.json', read, within('/ext/gone'), posix.join, posix.dirname);
    expect(theme.rules).toEqual([]);
    expect(theme.foreground).toBeNull();
    expect(theme.notes.map(render)).toEqual(['Theme file missing: /ext/gone/theme.json']);
  });

  it('lays customisations over the theme: global, then the theme\'s own block; simple keys as VS Code maps them', () => {
    const base = resolve(contributions[1]).rules;
    const custom = customise(base, {
      comments: '#111111',
      textMateRules: [{ scope: 'string', settings: { foreground: '#222222' } }],
      '[Dark Modern]': { keywords: { foreground: '#333333', fontStyle: 'bold' } },
      '[Some Other Theme]': { numbers: '#444444' },
    }, ['Dark Modern']);
    const added = custom.slice(base.length);
    expect(added).toEqual([
      { scope: [...TOKEN_GROUPS.comments], settings: { foreground: '#111111' } },
      { scope: 'string', settings: { foreground: '#222222' } },
      { scope: [...TOKEN_GROUPS.keywords], settings: { foreground: '#333333', fontStyle: 'bold' } },
    ]);
    expect(customise(base, undefined, ['Dark Modern'])).toEqual(base);
  });

  it('lets only real colours through', () => {
    expect(validColour('#ABC')).toBe('#aabbcc');
    expect(validColour('#11223344')).toBe('#11223344');
    for (const bad of ['red', 'var(--x)', '#12345', '#zzzzzz', '#fff;background:url(x)', 7]) {
      expect(validColour(bad), String(bad)).toBeNull();
    }
  });
});

/** @covers REQ-DIF-058 */
describe('UT-DIF-058 — the installed extensions\' grammars, indexed', () => {
  const extensions = [
    { extensionPath: '/ext/typescript-basics', contributes: {
      languages: [{ id: 'typescript' }],
      grammars: [
        { language: 'typescript', scopeName: 'source.ts', path: './syntaxes/TypeScript.tmLanguage.json',
          embeddedLanguages: { 'meta.embedded.block.sql': 'sql', 'meta.tag.html': 42 } },
        { scopeName: 'documentation.injection.ts', path: './syntaxes/jsdoc.json', injectTo: ['source.ts', 'source.js'] },
      ],
    } },
    { extensionPath: '/ext/other', contributes: {
      grammars: [
        { language: 'typescript', scopeName: 'source.ts', path: './late.json' },
        { scopeName: 'markdown.injection', path: './md.json', injectTo: 'not an array' },
        { scopeName: 7, path: './bad.json' },
        'not a grammar',
      ],
    } },
    { extensionPath: '/ext/no-contributions', contributes: undefined },
  ];
  const index = indexGrammars(extensions);

  it('resolves typescript to source.ts, from the first extension that contributes it', () => {
    expect(index.scopeFor('typescript')).toBe('source.ts');
    expect(index.grammar('source.ts')).toMatchObject({ extensionPath: '/ext/typescript-basics', path: './syntaxes/TypeScript.tmLanguage.json' });
  });

  it('keeps its embedded languages, string values only, and the grammars injected into it', () => {
    expect(index.grammar('source.ts')?.embeddedLanguages).toEqual({ 'meta.embedded.block.sql': 'sql' });
    expect(index.injectionsInto('source.ts')).toEqual(['documentation.injection.ts']);
    expect(index.injectionsInto('source.js')).toEqual(['documentation.injection.ts']);
    expect(index.grammar('markdown.injection')?.injectTo).toEqual([]);
  });

  it('has nothing for a language no extension colours — plain text (the control)', () => {
    expect(index.scopeFor('unknownext')).toBeNull();
    expect(index.grammar('source.nothing')).toBeNull();
    expect(index.injectionsInto('source.nothing')).toEqual([]);
  });

  it('numbers languages stably, from one', () => {
    expect(index.languageNumber('typescript')).toBe(1);
    expect(index.languageNumber('sql')).toBe(2);
    expect(index.languageNumber('typescript')).toBe(1);
  });
});

/** @covers REQ-DIF-058, REQ-ARC-045 */
describe('UT-DIF-058 — in a remote session, the companion\'s grammars and this side\'s, merged', () => {
  // The companion lists the UI host's grammars (no paths: they are asked for by scope); this side's extensions
  // list theirs with a directory. Starlark is installed only on this side (a Bazel extension installed in WSL).
  const companion = [
    { scopeName: 'source.ts', language: 'typescript', embeddedLanguages: {}, injectTo: [] },
    { scopeName: 'documentation.injection.ts', embeddedLanguages: {}, injectTo: ['source.ts'] },
  ];
  const local = [
    { extensionPath: '/wsl/bazel', contributes: { grammars: [
      { language: 'starlark', scopeName: 'source.starlark', path: './syntaxes/starlark.tmLanguage.json' },
      { scopeName: 'source.starlark.injection', path: './syntaxes/inj.json', injectTo: ['source.ts', 'source.starlark'] },
    ] } },
    { extensionPath: '/wsl/typescript', contributes: { grammars: [
      { language: 'typescript', scopeName: 'source.ts', path: './ts.json' },
      { scopeName: 'documentation.injection.ts', path: './jsdoc.json', injectTo: ['source.ts'] },
    ] } },
  ];
  const index = indexGrammarSources(companion, local);

  it('colours a language only this side has, from this side\'s file', () => {
    expect(index.scopeFor('starlark')).toBe('source.starlark');
    expect(index.grammar('source.starlark')).toMatchObject({ origin: 'local', extensionPath: '/wsl/bazel', path: './syntaxes/starlark.tmLanguage.json' });
  });

  it('keeps the companion\'s grammar for a scope both sides have (the control: the UI host\'s is what the editor shows)', () => {
    expect(index.scopeFor('typescript')).toBe('source.ts');
    expect(index.grammar('source.ts')).toMatchObject({ origin: 'companion' });
  });

  it('injects across both sides, each scope once', () => {
    expect(index.injectionsInto('source.ts')).toEqual(['documentation.injection.ts', 'source.starlark.injection']);
    expect(index.injectionsInto('source.starlark')).toEqual(['source.starlark.injection']);
  });

  it('is the companion\'s list alone when this side has nothing more', () => {
    const alone = indexGrammarSources(companion, []);
    expect(alone.scopeFor('starlark')).toBeNull();
    expect(alone.grammar('source.ts')).toMatchObject({ origin: 'companion' });
  });
});

/** @covers REQ-DIF-058 */
describe('UT-DIF-058 — why the views are not coloured, in a remote session', () => {
  const text = (notice) => notice && notice.message.replace(/\{(\d+)\}/g, (_, index) => String(notice.args[Number(index)]));

  it('names the remote session and the way to install the theme there', () => {
    const said = text(uncolouredNotice('theme', 'Catppuccin Mocha', 'wsl'));
    expect(said).toContain('Catppuccin Mocha');
    expect(said).toContain('remote session: wsl');
    expect(said).toContain('remote.extensionKind');
  });

  it('says a built-in theme cannot be installed on the remote side, and offers no setting', () => {
    const said = text(uncolouredNotice('theme', 'Dark 2026', 'wsl'));
    expect(said).toContain('Dark 2026 is built into VS Code and cannot be installed');
    expect(said).toContain('remote session: wsl');
    // The control: main recommended remote.extensionKind here, which cannot install a built-in.
    expect(said).not.toContain('remote.extensionKind');
    // An old name VS Code maps to a built-in, and an unset setting (the kind's built-in default).
    for (const name of ['Default Dark Modern', 'default']) {
      expect(text(uncolouredNotice('theme', name, 'wsl'))).not.toContain('remote.extensionKind');
    }
    // The control for the list: a Marketplace theme keeps the advice.
    expect(text(uncolouredNotice('theme', 'Catppuccin Mocha', 'wsl'))).toContain('remote.extensionKind');
  });

  it('says a built-in language\'s grammar cannot be installed on the remote side', () => {
    const said = text(uncolouredNotice('grammar', 'shellscript', 'wsl'));
    expect(said).toContain('no grammar for shellscript');
    expect(said).toContain('built-in grammars cannot be installed there');
    expect(said).not.toContain('remote.extensionKind');
  });

  it('with the companion, says neither side has the grammar, and promises nothing about installing', () => {
    const said = text(uncolouredNotice('grammar-both', 'starlark', 'wsl'));
    expect(said).toBe('Syntax colours: no grammar for starlark, neither on this computer nor where GongJuBao runs (remote session: wsl); text stays plain.');
    // The control: without the companion the remote-side sentence stands.
    expect(text(uncolouredNotice('grammar', 'starlark', 'wsl'))).toContain('a grammar from an extension installed on the remote side is used');
    expect(uncolouredNotice('grammar-both', 'starlark', undefined)).toBeNull();
  });

  it('says the old local sentence for a theme that is not installed at all', () => {
    expect(text(uncolouredNotice('theme', 'Gone', undefined))).toBe('Syntax colours: no theme named Gone is installed; text stays plain.');
  });

  it('reports a grammar only in a remote session; locally a language without one is plain text (the control)', () => {
    expect(uncolouredNotice('grammar', 'json', undefined)).toBeNull();
    const said = text(uncolouredNotice('grammar', 'json', 'ssh-remote'));
    expect(said).toContain('no grammar for json');
    expect(said).toContain('remote session: ssh-remote');
  });
});
