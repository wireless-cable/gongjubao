import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, write, rowsFor, waitFor, git } from '../support/harness';

/**
 * IT-ARC-045 — the Changes page takes its file icon theme from the WSL companion.
 *
 * @covers REQ-ARC-045, REQ-CMT-093
 *
 * In WSL an icon theme (Material, for example) can be installed on the Windows side, which GongJuBao in the
 * remote cannot read; the page drew its own glyphs. Here both extensions and the fixture theme run in one host,
 * and the seam `companion.forceRemote` makes GongJuBao ask the companion as in a remote session; the
 * companion answers from the same disk, so the rows must take the icons the local path gives them (IT-CMT-093's,
 * the control). A companion without the two new commands (1.0) leaves the colours working and the icons local.
 */
describe('IT-ARC-045 — the Changes page\'s file icons through the WSL companion', function () {
  this.timeout(60_000);

  const workbench = () => vscode.workspace.getConfiguration('workbench');
  type Drawn = { rows: Array<{ label: string; themeIcon: string | null }>; icons: Record<string, { uri?: string; char?: string; font?: string; color?: string }>; fontFaces: string };
  type Companion = {
    forceRemote: string | undefined; asking: boolean;
    iconTheme?(id: string): Promise<unknown>; icons?(ids: readonly string[]): Promise<unknown>; theme(): Promise<unknown>;
    run: (command: string, ...args: unknown[]) => Thenable<unknown>;
    forget(): void;
  };
  const seam = async () => (await api()) as unknown as { companion: Companion };

  /** The page's draw after `change`, once it satisfies `ready` (as IT-CMT-093 reads it). */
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
  /** Switch the theme off and on, which makes the icons be read again. */
  const reread = async () => {
    await workbench().update('iconTheme', null, vscode.ConfigurationTarget.Global);
    await workbench().update('iconTheme', 'gongjubao-fixture-icons', vscode.ConfigurationTarget.Global);
  };

  let run: Companion['run'];
  before(async () => {
    await reset();
    for (const name of ['rows.ts', 'README.md']) write(name, 'base\n');
    git('add', '--', 'rows.ts', 'README.md');
    git('commit', '-q', '--no-gpg-sign', '-m', 'icon base');
    for (const name of ['rows.ts', 'README.md']) write(name, 'changed\n');
    const { repositories, changes } = await api();
    await repositories.rescan();
    await waitFor(() => rowsFor(changes, 'rows.ts').length === 1 && rowsFor(changes, 'README.md').length === 1, 'the two rows');
    await workbench().update('colorTheme', 'Default Dark Modern', vscode.ConfigurationTarget.Global);
    run = (await seam()).companion.run;
  });

  afterEach(async () => {
    const { companion } = await seam();
    companion.run = run;
    companion.forceRemote = undefined;
    companion.forget();
    await workbench().update('iconTheme', undefined, vscode.ConfigurationTarget.Global);
  });
  after(async () => { await workbench().update('colorTheme', undefined, vscode.ConfigurationTarget.Global); });

  it('answers the icon theme with its associations and font bytes, and icons by id with no path read', async () => {
    await workbench().update('iconTheme', 'gongjubao-fixture-icons', vscode.ConfigurationTarget.Global);
    const theme = await vscode.commands.executeCommand<{ protocol: number; id: string; theme: Record<string, unknown>; fonts: { id: string; src: { format: string; data: string }[] }[] }>('gongjubaoCompanion.iconTheme');
    assert.equal(theme.protocol, 1);
    assert.equal(theme.id, 'gongjubao-fixture-icons');
    assert.deepEqual(theme.theme.fileExtensions, { ts: '_ts', 'test.ts': '_test_ts' });
    assert.equal(theme.theme.iconDefinitions, undefined, 'no definitions: those come by id');
    assert.equal(theme.fonts[0]?.id, 'fx');
    assert.match(theme.fonts[0]?.src[0]?.data ?? '', /^[A-Za-z0-9+/]+=*$/);
    const icons = await vscode.commands.executeCommand<{ icons: Record<string, unknown> }>('gongjubaoCompanion.icons', ['_readme', '_ts', 'nope', '../package.json']);
    assert.match((icons.icons._readme as { uri: string }).uri, /^data:image\/svg\+xml;base64,/);
    assert.deepEqual(icons.icons._ts, { char: '', font: 'fx', color: '#519aba', size: '150%' });
    assert.equal(icons.icons.nope, null);
    assert.equal(icons.icons['../package.json'], null);
  });

  it('draws the rows with the companion\'s icons in a remote session, as the local path draws them', async () => {
    const local = await drawnAfter(() => workbench().update('iconTheme', 'gongjubao-fixture-icons', vscode.ConfigurationTarget.Global),
      (message) => icon(message, 'rows.ts') === '_ts' && message.icons._ts !== undefined, 'the local path\'s icons (the control)');
    const { companion } = await seam();
    const asked: string[] = [];
    companion.run = (command, ...args) => { asked.push(command); return run(command, ...args); };
    companion.forceRemote = 'wsl-test';
    const remote = await drawnAfter(reread,
      (message) => icon(message, 'rows.ts') === '_ts' && message.icons._ts !== undefined && message.icons._readme !== undefined, 'the companion\'s icons');
    assert.ok(asked.includes('gongjubaoCompanion.iconTheme') && asked.includes('gongjubaoCompanion.icons'), `asked: ${asked.join(', ')}`);
    assert.equal(icon(remote, 'README.md'), icon(local, 'README.md'));
    assert.deepEqual(remote.icons._ts, local.icons._ts);
    assert.equal(remote.icons._readme?.uri, local.icons._readme?.uri);
    assert.equal(remote.fontFaces, local.fontFaces, 'the same @font-face, written here from the companion\'s bytes');
  });

  it('with a companion that lacks the icon commands (1.0): colours still asked, icons from this side', async () => {
    const { companion } = await seam();
    companion.run = (command, ...args) => (command.startsWith('gongjubaoCompanion.icon')
      ? Promise.reject(new Error(`command '${command}' not found`)) : run(command, ...args));
    companion.forceRemote = 'wsl-test';
    const drawn = await drawnAfter(reread, (message) => icon(message, 'rows.ts') === '_ts' && message.icons._ts !== undefined, 'this side\'s icons');
    assert.ok(drawn.icons._ts);
    assert.equal(companion.asking, true, 'the companion is not taken for absent');
    assert.ok(await companion.theme(), 'and its theme is still asked and answered');
  });
});
