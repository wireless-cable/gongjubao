/**
 * UT-CMT-093 — the Changes page's icons come from the user's file icon theme.
 *
 * @covers REQ-CMT-093
 *
 * Pure, on `src/core/changes/icon-theme.ts` and the fixture `tests/fixtures/icon-theme/theme.json`: a file is
 * resolved as VS Code resolves it (its name, then its extensions longest first, then its language, then the
 * theme's `file`), a folder by its name, then `rootFolder`, then `folder`/`folderExpanded`; a light or high
 * contrast theme's section is asked before the base. A theme's language id comes from the languages the
 * extensions contribute (by file name, then by extension).
 */

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { parse } from 'jsonc-parser';
import { iconIdFor, languageOf, fontFaceCss } from '../src/core/changes/icon-theme.ts';

const theme = parse(readFileSync(new URL('../tests/fixtures/icon-theme/theme.json', import.meta.url), 'utf8'));
const file = (name, languageId) => ({ kind: 'file', name, languageId });
const folder = (name, expanded = false, root = false) => ({ kind: 'folder', name, expanded, root });

describe('UT-CMT-093 — a row\'s icon from the file icon theme', () => {
  it('resolves a file by its name, then its extensions longest first, then its language, then the default', () => {
    expect(iconIdFor(theme, 'dark', file('README.md', 'markdown'))).toBe('_readme');
    expect(iconIdFor(theme, 'dark', file('rows.test.ts', 'typescript'))).toBe('_test_ts');
    expect(iconIdFor(theme, 'dark', file('rows.ts', 'typescript'))).toBe('_ts');
    expect(iconIdFor(theme, 'dark', file('notes.md', 'markdown'))).toBe('_md');
    expect(iconIdFor(theme, 'dark', file('Makefile', undefined))).toBe('_file');
  });

  it('asks the light section first in a light theme, the base for what it does not name', () => {
    expect(iconIdFor(theme, 'light', file('rows.ts', 'typescript'))).toBe('_ts_light');
    expect(iconIdFor(theme, 'light', file('rows.test.ts', 'typescript'))).toBe('_test_ts');
    expect(iconIdFor(theme, 'highContrast', file('rows.ts', 'typescript'))).toBe('_ts');
  });

  it('resolves a folder by its name, then rootFolder, then folder or folderExpanded', () => {
    expect(iconIdFor(theme, 'dark', folder('src'))).toBe('_src');
    expect(iconIdFor(theme, 'dark', folder('lib'))).toBe('_folder');
    expect(iconIdFor(theme, 'dark', folder('lib', true))).toBe('_folder_open');
    expect(iconIdFor(theme, 'dark', folder('repo', false, true))).toBe('_root');
  });

  it('answers nothing for a theme with no default', () => {
    expect(iconIdFor({ iconDefinitions: {} }, 'dark', file('a.ts'))).toBeUndefined();
  });

  it('finds a file\'s language by its file name, then its extension, case-insensitively', () => {
    const languages = [
      { id: 'makefile', filenames: ['Makefile'] },
      { id: 'typescript', extensions: ['.ts', '.cts'] },
      { id: 'jsonc', filenames: ['tsconfig.json'], extensions: ['.jsonc'] },
      { id: 'json', extensions: ['.json'] },
    ];
    expect(languageOf(languages, 'Makefile')).toBe('makefile');
    expect(languageOf(languages, 'A.TS')).toBe('typescript');
    expect(languageOf(languages, 'tsconfig.json')).toBe('jsonc');
    expect(languageOf(languages, 'package.json')).toBe('json');
    expect(languageOf(languages, 'notes')).toBeUndefined();
  });

  it('writes the theme\'s fonts as @font-face rules from their bytes, never from a URL', () => {
    const css = fontFaceCss(theme.fonts, (path) => (path === './fx.woff' ? Buffer.from('wOFFfixture') : undefined));
    expect(css).toBe("@font-face { font-family: 'ij-icon-fx'; src: url('data:font/woff;base64,d09GRmZpeHR1cmU=') format('woff'); font-weight: normal; font-style: normal; }");
  });
});
