/**
 * The WSL companion's answers are data, checked before use — UT-ARC-045 (provisional ID; the
 * requirement follows with the documentation agent).
 *
 * @covers REQ-ARC-045
 *
 * Each refusal has its control: the same answer with that one field made valid is accepted, so a
 * test cannot pass by refusing everything.
 */

import { describe, it, expect } from 'vitest';
import { posix, join, basename } from 'node:path';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
  parseThemeAnswer, parseGrammarsAnswer, parseGrammarAnswer, COMPANION_PROTOCOL, COMPANION_ID, GrammarBudget, parseSafely,
  parseIconThemeAnswer, parseIconsAnswer, companionFonts, MAX_ICONS_ANSWER, MAX_FONTS_BASE64, capImages,
} from '../src/core/theme/companion.ts';
import { fontFaceCss, iconIdFor } from '../src/core/changes/icon-theme.ts';
import { IconsSent } from '../src/core/changes/rows.ts';
import { encodeFonts, encodeIcon, findIconTheme, readThemeFont, MAX_ICON_BYTES } from '../src/theme/icon-files.ts';
import { resolveThemeFile, uncolouredNotice, MAX_THEME_FILE_BYTES } from '../src/core/theme/token-theme.ts';

const text = (notice) => notice && notice.message.replace(/\{(\d+)\}/g, (_, index) => String(notice.args[Number(index)]));

const theme = (over = {}) => ({
  protocol: 1, kind: 'dark', id: 'Dark Modern', label: 'Dark Modern', foreground: '#CCCCCC',
  rules: [{ scope: 'keyword', settings: { foreground: '#C586C0' } }], ...over,
});
const grammars = (over = {}) => ({
  protocol: 1,
  grammars: [{ scopeName: 'source.ts', language: 'typescript', embeddedLanguages: { 'meta.embedded.block.css': 'css' }, injectTo: ['text.html.markdown'] }],
  ...over,
});
const grammar = (over = {}) => ({ protocol: 1, scopeName: 'source.ts', format: 'json', text: '{"scopeName":"source.ts"}', ...over });

describe('UT-ARC-045 — the companion\'s answers are checked before use', () => {
  it('installs the companion by the id its manifest publishes', () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'companion', 'package.json'), 'utf8'));
    expect(COMPANION_ID).toBe(`${manifest.publisher}.${manifest.name}`);
  });

  it('accepts a well-formed answer of each kind (the control for every refusal below)', () => {
    expect(COMPANION_PROTOCOL).toBe(1);
    expect(parseThemeAnswer(theme()).value).toEqual({
      kind: 'dark', id: 'Dark Modern', label: 'Dark Modern', foreground: '#cccccc',
      rules: [{ scope: 'keyword', settings: { foreground: '#c586c0' } }],
    });
    expect(parseGrammarsAnswer(grammars()).value).toHaveLength(1);
    expect(parseGrammarAnswer(grammar(), 'source.ts').value).toEqual({ scopeName: 'source.ts', format: 'json', text: '{"scopeName":"source.ts"}' });
  });

  it('refuses another protocol and says which, for the version notice', () => {
    const two = parseThemeAnswer(theme({ protocol: 2 }));
    expect(two.value).toBeNull();
    expect(two.protocol).toBe(2);
    expect(text(two.reason)).toMatch(/protocol 2/);
    expect(parseThemeAnswer(theme({ protocol: undefined })).value).toBeNull();
    expect(parseThemeAnswer(theme({ protocol: '1' })).value).toBeNull();
    expect(parseGrammarsAnswer(grammars({ protocol: 0 })).protocol).toBe(0);
    expect(parseGrammarAnswer(grammar({ protocol: 3 }), 'source.ts').protocol).toBe(3);
  });

  it('refuses what the RPC revives: a $mid:2 RegExp, a Date, a URI-like class instance', () => {
    // VS Code's RPC turns { $mid: 2, source, flags } into `new RegExp(…)` on the way (1.141's qr/wt).
    const revived = new RegExp('(a+)+$', '');
    expect(parseThemeAnswer(theme({ label: revived })).value).toBeNull();
    expect(parseThemeAnswer(theme({ rules: [{ scope: revived, settings: {} }] })).value).toBeNull();
    expect(parseThemeAnswer(theme({ extra: new Date(0) })).value).toBeNull();
    class Uri { constructor() { this.scheme = 'file'; this.path = '/x'; } }
    expect(parseGrammarAnswer(grammar({ text: new Uri() }), 'source.ts').value).toBeNull();
    // The un-revived shape is plain data, and an unknown key is only ignored: the control.
    expect(parseThemeAnswer(theme({ extra: { $mid: 2, source: '(a+)+$', flags: '' } })).value).not.toBeNull();
    expect(parseThemeAnswer(Object.assign(Object.create(null), theme())).value).not.toBeNull();
    expect(parseThemeAnswer(null).value).toBeNull();
    expect(parseThemeAnswer([theme()]).value).toBeNull();
    expect(parseThemeAnswer(theme({ foreground: Number.NaN })).value).toBeNull();
    // Nesting deeper than any theme has is refused; as deep as the cap allows is plain data (the control).
    const nested = (depth) => Array.from({ length: depth }).reduce((inner) => ({ inner }), 'leaf');
    expect(parseThemeAnswer(theme({ extra: nested(40) })).value).toBeNull();
    expect(parseThemeAnswer(theme({ extra: nested(20) })).value).not.toBeNull();
  });

  it('refuses a theme whose kind, id, label, rules or foreground is out of bounds', () => {
    expect(parseThemeAnswer(theme({ kind: 'sepia' })).value).toBeNull();
    for (const kind of ['dark', 'light', 'hc-dark', 'hc-light']) expect(parseThemeAnswer(theme({ kind })).value?.kind).toBe(kind);
    expect(parseThemeAnswer(theme({ label: 'x'.repeat(201) })).value).toBeNull();
    expect(parseThemeAnswer(theme({ label: 'x'.repeat(200) })).value?.label).toHaveLength(200);
    expect(parseThemeAnswer(theme({ id: 42 })).value).toBeNull();
    // Control characters are stripped, and the limit counts what is left.
    expect(parseThemeAnswer(theme({ label: 'Dark\u0000\u001b[31m\u0085 Modern' })).value?.label).toBe('Dark[31m Modern');
    expect(parseThemeAnswer(theme({ rules: Array.from({ length: 10_001 }, () => ({ settings: {} })) })).value).toBeNull();
    expect(parseThemeAnswer(theme({ rules: Array.from({ length: 10_000 }, () => ({ settings: {} })) })).value?.rules).toHaveLength(10_000);
    expect(parseThemeAnswer(theme({ rules: 'keyword' })).value).toBeNull();
    expect(parseThemeAnswer(theme({ foreground: 'red' })).value).toBeNull();
    expect(parseThemeAnswer(theme({ foreground: null })).value?.foreground).toBeNull();
    // A rule's colour that is not a colour drops that colour, as a theme file's does (cleanRules).
    expect(parseThemeAnswer(theme({ rules: [{ scope: 's', settings: { foreground: 'url(x)' } }] })).value?.rules)
      .toEqual([{ scope: 's', settings: {} }]);
  });

  it('gives a Dark-Modern-shaped answer the rules resolveThemeFile gives the files', () => {
    const files = {
      '/ext/themes/dark_modern.json': '{ "include": "./dark_plus.json", "colors": { "editor.foreground": "#CCCCCC" }, "tokenColors": [ { "scope": "keyword", "settings": { "foreground": "#C586C0" } } ] }',
      '/ext/themes/dark_plus.json': '{ "tokenColors": [ { "scope": ["comment", "punctuation.definition.comment"], "settings": { "foreground": "#6A9955", "fontStyle": "italic" } }, { "name": "n", "scope": "string", "settings": { "foreground": "#ce9178" } } ] }',
    };
    const local = resolveThemeFile('/ext/themes/dark_modern.json', (path) => files[path] ?? null, () => true, posix.join, posix.dirname);
    // The companion sends the include chain already flattened, in the same order.
    const raw = [...JSON.parse(files['/ext/themes/dark_plus.json']).tokenColors, ...JSON.parse(files['/ext/themes/dark_modern.json']).tokenColors];
    const parsed = parseThemeAnswer(theme({ rules: raw, foreground: '#CCCCCC' }));
    expect(parsed.value?.rules).toEqual(local.rules);
    expect(parsed.value?.foreground).toBe(local.foreground);
  });

  it('refuses a grammar index that is too long, or names that are not names', () => {
    expect(parseGrammarsAnswer(grammars({ grammars: Array.from({ length: 2_001 }, (_, i) => ({ scopeName: `s.${i}` })) })).value).toBeNull();
    expect(parseGrammarsAnswer(grammars({ grammars: Array.from({ length: 2_000 }, (_, i) => ({ scopeName: `s.${i}` })) })).value).toHaveLength(2_000);
    expect(parseGrammarsAnswer(grammars({ grammars: [{ scopeName: '../../etc/passwd' }] })).value).toBeNull();
    expect(parseGrammarsAnswer(grammars({ grammars: [{ scopeName: 'source.c++' }] })).value).toHaveLength(1);
    expect(parseGrammarsAnswer(grammars({ grammars: [{ scopeName: 'source.x', language: 'a b' }] })).value).toBeNull();
    expect(parseGrammarsAnswer(grammars({ grammars: [{ scopeName: 'source.x', injectTo: ['ok', 'not ok'] }] })).value).toBeNull();
    expect(parseGrammarsAnswer(grammars({ grammars: [{ scopeName: 'x'.repeat(201) }] })).value).toBeNull();
    const embedded = (count) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`meta.e${i}`, 'css']));
    expect(parseGrammarsAnswer(grammars({ grammars: [{ scopeName: 'source.x', embeddedLanguages: embedded(101) }] })).value).toBeNull();
    expect(parseGrammarsAnswer(grammars({ grammars: [{ scopeName: 'source.x', embeddedLanguages: embedded(100) }] })).value).toHaveLength(1);
    expect(parseGrammarsAnswer(grammars({ grammars: [{ scopeName: 'source.x', embeddedLanguages: { 'meta.e': 'c s s' } }] })).value).toBeNull();
    expect(parseGrammarsAnswer(grammars({ grammars: 'source.ts' })).value).toBeNull();
    expect(parseGrammarsAnswer(grammars({ grammars: [null] })).value).toBeNull();
    expect(parseGrammarsAnswer(grammars({ grammars: [{ scopeName: 'source.x', embeddedLanguages: ['css'] }] })).value).toBeNull();
  });

  it('refuses a grammar for another scope, another format, or over 4 MiB', () => {
    expect(parseGrammarAnswer(grammar(), 'source.js').value).toBeNull();
    expect(parseGrammarAnswer(grammar({ format: 'yaml' }), 'source.ts').value).toBeNull();
    expect(parseGrammarAnswer(grammar({ format: 'plist' }), 'source.ts').value?.format).toBe('plist');
    expect(parseGrammarAnswer(grammar({ text: 'x'.repeat(MAX_THEME_FILE_BYTES + 1) }), 'source.ts').value).toBeNull();
    expect(parseGrammarAnswer(grammar({ text: 'x'.repeat(MAX_THEME_FILE_BYTES) }), 'source.ts').value).not.toBeNull();
    // Counted in UTF-8 bytes, as on disk: under the cap in characters, over it in bytes.
    expect(parseGrammarAnswer(grammar({ text: 'é'.repeat(MAX_THEME_FILE_BYTES / 2 + 1) }), 'source.ts').value).toBeNull();
  });

  it('says what is missing in the remote session, and which protocol the companion speaks', () => {
    expect(text(uncolouredNotice('companion-missing', '', 'wsl'))).toBe(
      'Syntax colours: GongJuBao runs in the remote session (wsl) and cannot read the theme and grammars VS Code shows, which are on this computer. Install the GongJuBao Companion extension locally to colour the comparison views.');
    // The control: locally there is no companion to miss.
    expect(uncolouredNotice('companion-missing', '', undefined)).toBeNull();
    expect(text(uncolouredNotice('companion-version', '2', 'wsl'))).toBe(
      'The GongJuBao Companion on this computer speaks protocol 2; this GongJuBao needs 1. Update the companion or GongJuBao.');
  });

  // The companion review, items 1, 3, 4, 5 and 7.
  it('accepts a theme without a manifest id, named by its label; a non-string id is still refused', () => {
    // Omitted, as JSON over the RPC carries it (an `undefined` value is not plain JSON and is refused).
    const { id: _omitted, ...noId } = theme({ label: 'Some Theme' });
    expect(parseThemeAnswer(noId).value?.id).toBe('Some Theme');
    expect(parseThemeAnswer(theme({ id: 42 })).value).toBeNull();
  });

  it('stops taking grammar text past 32 MiB: the ninth 4 MiB file is refused, until reset', () => {
    const budget = new GrammarBudget();
    const four = 4 * 1024 * 1024;
    for (let i = 0; i < 8; i++) expect(budget.take(four), `file ${i + 1}`).toBe(true);
    expect(budget.take(four)).toBe(false);
    expect(budget.spent).toBe(true);
    budget.reset();
    expect(budget.take(four)).toBe(true);
  });

  it('drops a rule with more than 100 scopes or a scope over 500 characters', () => {
    const scopes = Array.from({ length: 10_001 }, (_, i) => `s${i}`);
    const rules = parseThemeAnswer(theme({ rules: [{ scope: scopes, settings: { foreground: '#FFFFFF' } }, { scope: 'keyword', settings: { foreground: '#C586C0' } }] })).value?.rules;
    expect(rules?.map((rule) => rule.scope)).toEqual(['keyword']);
    expect(parseThemeAnswer(theme({ rules: [{ scope: ['x'.repeat(501)], settings: { foreground: '#FFFFFF' } }] })).value?.rules).toEqual([]);
    expect(parseThemeAnswer(theme({ rules: [{ scope: scopes.slice(0, 100), settings: { foreground: '#FFFFFF' } }] })).value?.rules).toHaveLength(1);
  });

  it('refuses an answer that throws while it is read, rather than throwing', () => {
    const hostile = { protocol: 1, get kind() { throw new Error('boom'); } };
    expect(() => parseThemeAnswer(hostile)).toThrow('boom');
    expect(parseSafely(parseThemeAnswer, hostile)).toEqual({ value: null, thrown: 'boom' });
    const odd = { protocol: 1, get kind() { throw 'not an Error'; } };
    expect(parseSafely(parseThemeAnswer, odd)).toEqual({ value: null, thrown: 'not an Error' });
  });

  it('declares the companion a UI extension activated only by its commands', () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'companion', 'package.json'), 'utf8'));
    expect(manifest.extensionKind).toEqual(['ui']);
    expect(manifest.activationEvents.length).toBeGreaterThan(0);
    expect(manifest.activationEvents.every((event) => event.startsWith('onCommand:'))).toBe(true);
  });
});

/**
 * The file icon theme, from the companion in a remote session. Its answers reach the Changes page
 * (an `<img src>`, a glyph's font, colour and size, `@font-face` rules), so each field is held to what the page
 * can use; and the companion reads only inside the contributing extension, under caps.
 */
const iconTheme = (over = {}) => ({
  protocol: 1, id: 'material-icon-theme',
  theme: { file: 'file', folder: 'folder', fileExtensions: { yml: 'yaml' }, fileNames: { 'build.bazel': 'bazel' }, light: { file: 'file_light' } },
  fonts: [{ id: 'fx', src: [{ format: 'woff', data: 'd29mRg==' }], size: '150%', weight: 'normal', style: 'normal' }],
  ...over,
});
const svg = `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`;

describe('UT-ARC-045 — the companion\'s file icon theme answers are checked before use', () => {
  it('accepts a well-formed icon theme: its associations without definitions, and its fonts as bytes', () => {
    const { value } = parseIconThemeAnswer(iconTheme(), 'material-icon-theme');
    expect(value.theme).toEqual({ file: 'file', folder: 'folder', fileExtensions: { yml: 'yaml' }, fileNames: { 'build.bazel': 'bazel' }, light: { file: 'file_light' }, iconDefinitions: {} });
    expect(value.fonts).toEqual([{ id: 'fx', src: [{ format: 'woff', data: 'd29mRg==' }], size: '150%', weight: 'normal', style: 'normal' }]);
    // The CSS is written here, from the bytes: the family name and format are the checked ones.
    const { fonts, read } = companionFonts(value.fonts);
    expect(fontFaceCss(fonts, read)).toBe("@font-face { font-family: 'ij-icon-fx'; src: url('data:font/woff;base64,d29mRg==') format('woff'); font-weight: normal; font-style: normal; }");
  });

  it('takes "no such theme on that side" as none, not as an error, and refuses one for another theme', () => {
    expect(parseIconThemeAnswer({ protocol: 1, id: null }, 'material-icon-theme')).toEqual({ value: null });
    expect(parseIconThemeAnswer(iconTheme(), 'vs-seti').value).toBe(null);
    expect(parseIconThemeAnswer(iconTheme({ protocol: 2 }), 'material-icon-theme').protocol).toBe(2);
  });

  it('keeps the light and high-contrast sections the theme has, and only those; a font without a weight writes none', () => {
    const { value } = parseIconThemeAnswer(iconTheme({ theme: { file: 'file', highContrast: { file: 'file_hc' } }, fonts: [{ id: 'fx', src: [{ format: 'woff', data: 'AA==' }] }] }), 'material-icon-theme');
    expect(value.theme).toEqual({ file: 'file', highContrast: { file: 'file_hc' }, iconDefinitions: {} });
    const { fonts, read } = companionFonts(value.fonts);
    expect(fontFaceCss(fonts, read)).toBe("@font-face { font-family: 'ij-icon-fx'; src: url('data:font/woff;base64,AA==') format('woff'); }");
  });

  it.each([
    ['an association to a non-string', { theme: { fileExtensions: { yml: 3 } } }],
    ['a name with a control character', { theme: { fileNames: { 'a\u0007': 'x' } } }],
    ['a light section that is a list', { theme: { light: [] } }],
    ['a font id that would leave its CSS string', { fonts: [{ id: "x'); } body { color: red", src: [{ format: 'woff', data: 'AA==' }] }] }],
    ['a font format CSS would not know', { fonts: [{ id: 'fx', src: [{ format: 'evil', data: 'AA==' }] }] }],
    ['font bytes that are not base64', { fonts: [{ id: 'fx', src: [{ format: 'woff', data: "AA==') ; x" }] }] }],
    ['a font weight that is not a weight', { fonts: [{ id: 'fx', src: [{ format: 'woff', data: 'AA==' }], weight: 'bold; color: red' }] }],
    ['a font with no source', { fonts: [{ id: 'fx', src: [] }] }],
    ['seventeen fonts', { fonts: Array.from({ length: 17 }, () => ({ id: 'fx', src: [{ format: 'woff', data: 'AA==' }] })) }],
    ['no associations at all', { theme: null }],
    ['a file icon that is not an id', { theme: { file: 3 } }],
    ['file extensions that are a list', { theme: { fileExtensions: ['yml'] } }],
    ['a font that is not an object', { fonts: [null] }],
    ['a font source that is not an object', { fonts: [{ id: 'fx', src: [null] }] }],
    ['a font style that is not a style', { fonts: [{ id: 'fx', src: [{ format: 'woff', data: 'AA==' }], style: 'italic; color: red' }] }],
    ['a glyph size over twice a row', { fonts: [{ id: 'fx', src: [{ format: 'woff', data: 'AA==' }], size: '300%' }] }],
    ['a glyph size that is a number', { fonts: [{ id: 'fx', src: [{ format: 'woff', data: 'AA==' }], size: 150 }] }],
  ])('refuses an icon theme with %s', (_, over) => {
    expect(parseIconThemeAnswer(iconTheme(over), 'material-icon-theme').value).toBe(null);
  });

  it('accepts icons as an image data URI of four types or a font character, and null for one the theme lacks', () => {
    const { value } = parseIconsAnswer({ protocol: 1, icons: {
      yaml: { uri: svg }, png: { uri: 'data:image/png;base64,iVBORw0KGgo=' }, ts: { char: '', font: 'fx', color: '#519ABA', size: '150%' }, none: null,
    } }, ['yaml', 'png', 'ts', 'none', 'unanswered']);
    expect(Object.fromEntries(value)).toEqual({
      yaml: { uri: svg }, png: { uri: 'data:image/png;base64,iVBORw0KGgo=' }, ts: { char: '', font: 'fx', color: '#519aba', size: '150%' }, none: null, unanswered: null,
    });
  });

  it.each([
    ['a URI that is not a data URI', { uri: 'https://example.com/x.svg' }],
    ['a data URI of HTML', { uri: `data:text/html;base64,${Buffer.from('<script>').toString('base64')}` }],
    ['a data URI that is not base64', { uri: 'data:image/svg+xml,<svg onload=alert(1)>' }],
    ['an image over the cap', { uri: `data:image/png;base64,${'A'.repeat(800_000)}` }],
    ['a colour that is not #rgb', { char: 'a', font: 'fx', color: 'red; background: url(x)' }],
    ['a size that is not a number with a unit', { char: 'a', font: 'fx', size: 'calc(1px)' }],
    ['a character that is a sentence', { char: 'abc', font: 'fx' }],
    ['a font id with a quote', { char: 'a', font: "fx'" }],
  ])('refuses an icon holding %s, and only that one: the rest of its answer is kept', (_, icon) => {
    expect(Object.fromEntries(parseIconsAnswer({ protocol: 1, icons: { x: icon, ok: { uri: svg } } }, ['x', 'ok']).value)).toEqual({ x: null, ok: { uri: svg } });
    // The control: the same answer with a well-formed icon is accepted.
    expect(parseIconsAnswer({ protocol: 1, icons: { x: { uri: svg } } }, ['x']).value.get('x')).toEqual({ uri: svg });
  });

  it('refuses icons for an id that was not asked for', () => {
    expect(parseIconsAnswer({ protocol: 1, icons: { other: { uri: svg } } }, ['x']).value).toBe(null);
    // An answer that holds no icons, or speaks another protocol, is refused whole.
    expect(parseIconsAnswer({ protocol: 1, icons: [{ uri: svg }] }, ['x']).value).toBe(null);
    expect(parseIconsAnswer({ protocol: 2, icons: { x: { uri: svg } } }, ['x'])).toMatchObject({ value: null, protocol: 2 });
  });
});

describe('UT-ARC-045 — the icon theme reader stays inside the extension and under its caps', () => {
  const extension = () => {
    const root = mkdtempSync(join(tmpdir(), 'icon-theme-'));
    mkdirSync(join(root, 'dist'));
    mkdirSync(join(root, 'icons'));
    writeFileSync(join(root, 'icons', 'yaml.svg'), '<svg/>');
    writeFileSync(join(root, 'icons', 'huge.png'), Buffer.alloc(MAX_ICON_BYTES + 1));
    writeFileSync(join(root, 'fx.woff'), 'wOFF');
    writeFileSync(join(root, '..', `${basename(root)}-secret.svg`), '<svg>secret</svg>');
    writeFileSync(join(root, 'dist', 'theme.json'), JSON.stringify({
      fonts: [{ id: 'fx', src: [{ path: '../fx.woff', format: 'woff' }] }],
      iconDefinitions: {
        yaml: { iconPath: './../icons/yaml.svg' }, huge: { iconPath: '../icons/huge.png' },
        outside: { iconPath: `../../${basename(root)}-secret.svg` }, ts: { fontCharacter: '\\E001', fontColor: '#519aba' },
        script: { iconPath: '../icons/yaml.svg.js' },
      },
      file: 'yaml',
    }));
    const extensions = [{ extensionPath: root, packageJSON: { contributes: { iconThemes: [{ id: 'mit', path: './dist/theme.json' }] } } }];
    return { root, extensions, cleanup: () => { rmSync(root, { recursive: true, force: true }); rmSync(join(root, '..', `${basename(root)}-secret.svg`), { force: true }); } };
  };

  it('reads the theme its id names, its images as data URIs (Material\'s ./../ paths) and its font characters', () => {
    const { extensions, cleanup } = extension();
    try {
      expect(findIconTheme(extensions, 'vs-seti')).toBe(null);
      const loaded = findIconTheme(extensions, 'mit');
      expect(encodeIcon(loaded, 'yaml')).toEqual({ uri: `data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}` });
      expect(encodeIcon(loaded, 'ts')).toEqual({ char: '', font: 'fx', color: '#519aba' });
      expect(Buffer.from(readThemeFont(loaded, '../fx.woff')).toString()).toBe('wOFF');
    } finally {
      cleanup();
    }
  });

  it('reads nothing outside the extension, over the cap, of another type, or by an id the theme lacks', () => {
    const { extensions, cleanup } = extension();
    try {
      const loaded = findIconTheme(extensions, 'mit');
      expect(encodeIcon(loaded, 'outside')).toBe(null);
      expect(encodeIcon(loaded, 'huge')).toBe(null);
      expect(encodeIcon(loaded, 'script')).toBe(null);
      expect(encodeIcon(loaded, 'missing')).toBe(null);
      expect(encodeIcon(loaded, 'constructor')).toBe(null);
      expect(readThemeFont(loaded, '../../../etc/passwd')).toBe(null);
    } finally {
      cleanup();
    }
  });
});

describe('UT-ARC-045 — budgets, glyphs, prototype names, this side\'s theme', () => {
  const glyph = (over) => parseIconsAnswer({ protocol: 1, icons: { x: { char: 'a', font: 'fx', ...over } } }, ['x']).value.get('x');

  it('holds one icons answer to a total, past which the rest are null, and the fonts to a total', () => {
    const big = `data:image/png;base64,${'A'.repeat(600_000)}`;
    const count = Math.ceil(MAX_ICONS_ANSWER / big.length) + 2;
    const ids = Array.from({ length: count }, (_, i) => `i${i}`);
    const value = parseIconsAnswer({ protocol: 1, icons: Object.fromEntries(ids.map((id) => [id, { uri: big }])) }, ids).value;
    const kept = [...value.values()].filter(Boolean);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(count);
    expect(kept.reduce((sum, icon) => sum + icon.uri.length, 0)).toBeLessThanOrEqual(MAX_ICONS_ANSWER);
    const data = 'A'.repeat(Math.ceil((4 * 1024 * 1024) / 3) * 4);
    const fonts = Array.from({ length: Math.ceil(MAX_FONTS_BASE64 / data.length) + 1 }, (_, i) => ({ id: `f${i}`, src: [{ format: 'woff', data }] }));
    expect(parseIconThemeAnswer(iconTheme({ fonts }), 'material-icon-theme').value).toBe(null);
    // The control: one such font is taken.
    expect(parseIconThemeAnswer(iconTheme({ fonts: fonts.slice(0, 1) }), 'material-icon-theme').value).not.toBe(null);
  });

  it('sends the page each definition and the fonts once, again only when they change or the page reloads', () => {
    const sent = new IconsSent();
    const a = { uri: svg };
    const b = { char: 'b', font: 'fx' };
    const theme1 = {};
    expect(sent.take({ a }, 'css', theme1)).toEqual({ icons: { a }, iconsReset: true, fontFaces: 'css' });
    expect(sent.take({ a }, 'css', theme1)).toEqual({ icons: {} });
    expect(sent.take({ a, b }, 'css', theme1)).toEqual({ icons: { b } });
    expect(sent.take({ a, b }, '', theme1)).toEqual({ icons: {}, fontFaces: '' });
    // Another theme: the page drops the first one's definitions, even for an id both have.
    const theme2 = {};
    expect(sent.take({ a }, 'css2', theme2)).toEqual({ icons: { a }, iconsReset: true, fontFaces: 'css2' });
    expect(sent.take({ a }, 'css2', theme2)).toEqual({ icons: {} });
    // The page reloaded (its `ready`): everything again.
    sent.reset();
    expect(sent.take({ a }, 'css2', theme2)).toEqual({ icons: { a }, iconsReset: true, fontFaces: 'css2' });
  });

  it.each(['999px', '999.999em', '250%', '3em', '3rem', '40px'])('refuses a glyph size of %s, larger than twice a row', (size) => {
    expect(glyph({ size })).toBe(null);
    expect(parseIconThemeAnswer(iconTheme({ fonts: [{ id: 'fx', src: [{ format: 'woff', data: 'AA==' }], size }] }), 'material-icon-theme').value).toBe(null);
  });

  it.each(['150%', '200%', '14px', '32px', '1.2em', '2rem'])('accepts a glyph size of %s (the control)', (size) => {
    expect(glyph({ size })).toEqual({ char: 'a', font: 'fx', size });
  });

  it.each([
    ['ALM', '\u061c'], ['LRM', '\u200e'], ['RLM', '\u200f'], ['LRE', '\u202a'], ['RLO', '\u202e'], ['LRI', '\u2066'], ['PDI', '\u2069'],
    ['zero width space', '\u200b'], ['zero width joiner', 'a\u200d'], ['word joiner', '\u2060'], ['BOM', '\ufeff'], ['line separator', '\u2028'],
    ['a lone high surrogate', '\ud800'], ['a lone low surrogate', 'a\udc00'],
  ])('refuses a glyph holding %s', (_, char) => {
    expect(glyph({ char })).toBe(null);
  });

  it.each([['a tag character', '\u{e0001}'], ['a soft hyphen', '\u00ad'], ['a Hangul filler', '\u3164'], ['a variation selector', 'a\ufe0f']])('M3: refuses a glyph holding %s, a default-ignorable character', (_, char) => {
    expect(glyph({ char })).toBe(null);
  });

  it('M3: sends a definition whose id is __proto__ as its own key', () => {
    const icons = JSON.parse(`{"__proto__":{"uri":"${svg}"},"ok":{"uri":"${svg}"}}`);
    const update = new IconsSent().take(icons, '', {});
    expect(Object.keys(update.icons).sort()).toEqual(['__proto__', 'ok']);
    expect(Object.getPrototypeOf(update.icons)).toBe(null);
  });

  it('M2: the companion caps its icons answer as GongJuBao does', () => {
    const big = { uri: `data:image/png;base64,${'A'.repeat(600_000)}` };
    const pairs = capImages(Array.from({ length: 20 }, (_, i) => [`i${i}`, big]));
    const kept = pairs.filter(([, icon]) => icon !== null);
    expect(kept.length).toBe(Math.floor(MAX_ICONS_ANSWER / big.uri.length));
    expect(pairs.length).toBe(20);
  });

  it.each([['a private use character', '\ue001'], ['an astral character', '\u{1f600}'], ['two letters', 'ab']])('accepts a glyph of %s (the control)', (_, char) => {
    expect(glyph({ char })).toEqual({ char, font: 'fx' });
  });

  it('a file or folder named constructor or __proto__ takes the theme\'s default, never a prototype member', () => {
    const answer = JSON.parse('{"protocol":1,"id":"t","fonts":[],"theme":{"file":"_f","folder":"_d","folderExpanded":"_do","fileNames":{"readme.md":"_r"},"fileExtensions":{"ts":"_ts"},"languageIds":{"markdown":"_md"},"folderNames":{"src":"_s"},"light":{"fileNames":{"x":"_x"}}}}');
    const remote = parseIconThemeAnswer(answer, 't').value.theme;
    const local = { ...answer.theme, iconDefinitions: {} };
    for (const theme of [remote, local]) {
      for (const variant of ['dark', 'light']) {
        for (const name of ['constructor', '__proto__', 'a.constructor', 'x.__proto__', 'tostring', 'hasOwnProperty']) {
          expect(iconIdFor(theme, variant, { kind: 'file', name })).toBe('_f');
          expect(iconIdFor(theme, variant, { kind: 'folder', name, expanded: false })).toBe('_d');
          expect(iconIdFor(theme, variant, { kind: 'folder', name, expanded: true })).toBe('_do');
        }
        expect(iconIdFor(theme, variant, { kind: 'file', name: 'plain.txt', languageId: 'constructor' })).toBe('_f');
        // The control: real names still resolve.
        expect(iconIdFor(theme, variant, { kind: 'file', name: 'README.md' })).toBe('_r');
        expect(iconIdFor(theme, variant, { kind: 'file', name: 'a.ts' })).toBe('_ts');
      }
    }
  });

  it('one malformed icon in an answer is null, the rest are kept', () => {
    const value = parseIconsAnswer({ protocol: 1, icons: { bad: { char: 'a', font: "x'}" }, good: { uri: svg } } }, ['bad', 'good']).value;
    expect(Object.fromEntries(value)).toEqual({ bad: null, good: { uri: svg } });
  });

  it('N5 and the smaller item: an unasked id is quoted at most 64 characters long', () => {
    const notice = parseIconsAnswer({ protocol: 1, icons: { ['x'.repeat(10_000)]: null } }, ['a']).reason;
    expect(text(notice).length).toBeLessThan(200);
  });

  const hostile = (definitions, fonts) => {
    const root = mkdtempSync(join(tmpdir(), 'icon-hostile-'));
    writeFileSync(join(root, 'fx.woff'), 'wOFF');
    writeFileSync(join(root, 'theme.json'), JSON.stringify({ fonts, iconDefinitions: definitions, file: 'a' }));
    const loaded = findIconTheme([{ extensionPath: root, packageJSON: { contributes: { iconThemes: [{ id: 'h', path: 'theme.json' }] } } }], 'h');
    return { loaded, cleanup: () => rmSync(root, { recursive: true, force: true }) };
  };

  it('this side\'s own theme goes through the same checks: a bad glyph is null, an escape out of range does not throw', () => {
    const { loaded, cleanup } = hostile({
      badEscape: { fontCharacter: '\\FFFFFF' }, inject: { fontCharacter: 'A', fontId: "x'}body{display:none}" },
      colour: { fontCharacter: 'A', fontColor: 'red;background:url(https://evil.invalid/)' }, size: { fontCharacter: 'A', fontSize: '999px;position:fixed' },
      bidi: { fontCharacter: '\\202E' }, ok: { fontCharacter: '\\E001', fontColor: '#519aba' },
    }, [{ id: 'fx', src: [{ path: 'fx.woff', format: 'woff' }], size: '150%' }]);
    try {
      for (const id of ['badEscape', 'inject', 'colour', 'size', 'bidi']) expect(encodeIcon(loaded, id), id).toBe(null);
      expect(encodeIcon(loaded, 'ok')).toEqual({ char: '\ue001', font: 'fx', color: '#519aba', size: '150%' });
    } finally {
      cleanup();
    }
  });

  it.each([
    ['fonts that are a string', 'fx'], ['fonts that are an object', { id: 'fx' }], ['a font with no src', [{ id: 'fx' }]],
    ['a font whose id leaves its CSS string', [{ id: "x'; } * { display: none } @font-face { font-family: 'y", src: [{ path: 'fx.woff', format: 'woff' }] }]],
    ['a font format that writes CSS', [{ id: 'fx', src: [{ path: 'fx.woff', format: "woff'), url(https://evil.invalid/leak) format('woff" }] }]],
    ['a font weight that writes CSS', [{ id: 'fx', src: [{ path: 'fx.woff', format: 'woff' }], weight: 'bold; } .row { visibility: hidden }' }]],
  ])('this side\'s theme with %s writes no @font-face and does not throw', (_, fonts) => {
    const { loaded, cleanup } = hostile({}, fonts);
    try {
      const { fonts: list, read } = companionFonts(encodeFonts(loaded));
      expect(fontFaceCss(list, read)).toBe('');
    } finally {
      cleanup();
    }
  });

  it('this side\'s well-formed fonts give the @font-face the companion\'s bytes give (the control)', () => {
    const { loaded, cleanup } = hostile({}, [{ id: 'fx', src: [{ path: 'fx.woff', format: 'woff' }], weight: 'normal' }]);
    try {
      const { fonts: list, read } = companionFonts(encodeFonts(loaded));
      expect(fontFaceCss(list, read)).toBe("@font-face { font-family: 'ij-icon-fx'; src: url('data:font/woff;base64,d09GRg==') format('woff'); font-weight: normal; }");
    } finally {
      cleanup();
    }
  });
});
