import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, rowsFor, waitFor, git } from '../support/harness';

/**
 * IT-CMT-093 — the Changes page takes its icons from the user's file icon theme, in a real window.
 *
 * @covers REQ-CMT-093
 *
 * The theme is `tests/fixtures/icon-theme`, loaded as a development extension by `.vscode-test.mjs`; UT-CMT-093
 * resolves the same theme without a window. Here the setting, the colour theme and the contributing extension are
 * VS Code's own.
 */
describe('IT-CMT-093 — icons from the file icon theme', function () {
  this.timeout(60_000);

  const workbench = () => vscode.workspace.getConfiguration('workbench');
  type Drawn = { rows: Array<{ label: string; themeIcon: string | null }>; icons: Record<string, { uri?: string; char?: string; font?: string; color?: string }>; fontFaces: string };

  /** The page's next draw after `change`, once it satisfies `ready`. */
  async function drawnAfter(change: () => Thenable<void> | Promise<void>, ready: (message: Drawn) => boolean, what: string): Promise<Drawn> {
    const { changesPage } = await api();
    await change();
    let last: Drawn | undefined;
    await waitFor(async () => {
      const before = changesPage.posted[changesPage.posted.length - 1];
      await changesPage.receive({ type: 'ready' });
      await waitFor(() => changesPage.posted[changesPage.posted.length - 1] !== before, 'the page to be drawn');
      last = changesPage.posted[changesPage.posted.length - 1] as unknown as Drawn;
      return ready(last);
    }, what);
    return last!;
  }
  const icon = (message: Drawn, label: string) => message.rows.find((row) => row.label === label)?.themeIcon;

  before(async () => {
    await reset();
    for (const name of ['rows.test.ts', 'rows.ts', 'README.md', 'notes.md']) write(name, 'base\n');
    git('add', '--', 'rows.test.ts', 'rows.ts', 'README.md', 'notes.md');
    git('commit', '-q', '--no-gpg-sign', '-m', 'icon base');
    for (const name of ['rows.test.ts', 'rows.ts', 'README.md', 'notes.md']) write(name, 'changed\n');
    const { repositories, changes } = await api();
    await repositories.rescan();
    await waitFor(() => rowsFor(changes, 'notes.md').length === 1 && rowsFor(changes, 'rows.test.ts').length === 1, 'the four rows');
  });

  after(async () => {
    await workbench().update('iconTheme', undefined, vscode.ConfigurationTarget.Global);
    await workbench().update('colorTheme', undefined, vscode.ConfigurationTarget.Global);
  });

  it('resolves each row by file name, extension and language, inlining images and fonts', async () => {
    await workbench().update('colorTheme', 'Default Dark Modern', vscode.ConfigurationTarget.Global);
    const drawn = await drawnAfter(() => workbench().update('iconTheme', 'gongjubao-fixture-icons', vscode.ConfigurationTarget.Global),
      (message) => icon(message, 'rows.ts') === '_ts', 'the fixture theme on the rows');
    assert.equal(icon(drawn, 'rows.test.ts'), '_test_ts', 'the longest extension first');
    assert.equal(icon(drawn, 'README.md'), '_readme', 'a file name before its extension');
    assert.equal(icon(drawn, 'notes.md'), '_md', 'the language VS Code gives .md');
    assert.match(drawn.icons._readme?.uri ?? '', /^data:image\/svg\+xml;base64,/, 'an image travels as a data URI');
    assert.deepEqual(drawn.icons._ts, { char: '', font: 'fx', color: '#519aba', size: '150%' });
    assert.match(drawn.fontFaces, /@font-face \{ font-family: 'ij-icon-fx'; src: url\('data:font\/woff;base64,/, 'the font travels as its bytes');
  });

  it('takes the light section in a light colour theme', async () => {
    await workbench().update('iconTheme', 'gongjubao-fixture-icons', vscode.ConfigurationTarget.Global);
    const drawn = await drawnAfter(() => workbench().update('colorTheme', 'Default Light Modern', vscode.ConfigurationTarget.Global),
      (message) => icon(message, 'rows.ts') === '_ts_light', 'the light section on rows.ts');
    assert.equal(drawn.icons._ts_light?.color, '#3d6a80');
    assert.equal(icon(drawn, 'rows.test.ts'), '_test_ts', 'what the light section leaves out comes from the theme');
  });

  it('draws its own glyphs when the setting is null', async () => {
    const drawn = await drawnAfter(() => workbench().update('iconTheme', null, vscode.ConfigurationTarget.Global),
      (message) => message.rows.every((row) => row.themeIcon === null), 'no theme icon on any row');
    assert.deepEqual(Object.keys(drawn.icons), [], 'no icon definitions (the map has no prototype since M3)');
    assert.equal(drawn.fontFaces, '');
  });
});
