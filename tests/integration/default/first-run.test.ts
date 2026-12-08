import * as assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as vscode from 'vscode';
import { api, waitFor } from '../support/harness';

/**
 * IT-SET-020 — the welcome page opens once, on first install, and writes each setting as it
 * changes.
 *
 * @covers REQ-SET-020, REQ-DIF-055
 *
 * Against a state store of the test's own, because the real one belongs to this test host's
 * user and the host never opens the page itself. The page's half of the protocol is played
 * through `receive`; what the page shows is read off `shown`, which is what it was given.
 */
describe('IT-SET-020 — the welcome page, once, on first install', function () {
  this.timeout(30_000);
  const keys = ['diff.everywhere', 'merge.everywhere', 'diff.viewer', 'diff.threeWayViewer', 'reviewMode', 'openGitWithCommit'];
  const config = () => vscode.workspace.getConfiguration('gongjubao');
  const store = () => {
    const values = new Map<string, unknown>();
    return {
      keys: () => [...values.keys()],
      get: <T>(key: string, fallback?: T) => (values.has(key) ? values.get(key) as T : fallback),
      update: async (key: string, value: unknown) => { values.set(key, value); },
    } as unknown as vscode.Memento;
  };
  const welcomeTabs = (): vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('gongjubao.welcome'));
  let saved: string | null = null;
  let file = '';
  // The tier-2 profile sets some of these itself (`diff.viewer` is `native` there); each case
  // puts back what it found rather than clearing it.
  let found: Record<string, unknown> = {};
  beforeEach(() => {
    found = Object.fromEntries(keys.map((key) => [key, config().inspect(key)?.globalValue]));
  });

  before(async () => {
    file = (await api()).keys.userFile();
    saved = existsSync(file) ? readFileSync(file, 'utf8') : null;
  });

  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    for (const key of keys) await config().update(key, found[key], vscode.ConfigurationTarget.Global);
    if (saved === null) rmSync(file, { force: true });
    else writeFileSync(file, saved);
  });

  it('opens the page once, showing the defaults, and writes nothing for them', async () => {
    const extension = await api();
    const state = store();
    const welcome = extension.firstRunFor(state);
    assert.equal(welcomeTabs().length, 0, 'the control: no welcome page before');
    assert.equal(await welcome.ask(), true);
    await waitFor(() => welcomeTabs().length === 1, 'the welcome page');
    assert.equal(welcomeTabs()[0]?.label, 'GongJuBao Settings');
    assert.equal(welcome.shown?.reason, 'install');
    assert.deepEqual(welcome.shown?.values, Object.fromEntries(keys.map((key) => [key, config().get(key)])),
      'the page shows the values in effect');
    assert.equal(welcome.shown?.values['diff.everywhere'], true);
    assert.equal(welcome.shown?.values['merge.everywhere'], true);
    for (const key of keys) assert.equal(config().inspect(key)?.globalValue, found[key], `${key} written by opening the page`);

    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    assert.equal(await extension.firstRunFor(state).ask(), false, 'opened a second time');
    assert.equal(welcomeTabs().length, 0);
  });

  it('writes a control\'s setting at once and shows the written value', async () => {
    const welcome = (await api()).firstRunFor(store());
    await welcome.ask();
    await welcome.receive({ kind: 'set', key: 'diff.everywhere', value: false, tab: 'user' });
    await welcome.receive({ kind: 'set', key: 'diff.viewer', value: 'native', tab: 'user' });
    assert.equal(config().inspect('diff.everywhere')?.globalValue, false);
    assert.equal(config().inspect('diff.viewer')?.globalValue, 'native');
    await waitFor(() => welcome.shown?.values['diff.everywhere'] === false && welcome.shown.values['diff.viewer'] === 'native',
      'the page to show what was written');
  });

  it('refuses a key the page does not hold, and a value the setting does not take', async () => {
    const welcome = (await api()).firstRunFor(store());
    await welcome.ask();
    await welcome.receive({ kind: 'set', key: 'no.such.setting', value: true, tab: 'user' });
    await welcome.receive({ kind: 'set', key: 'git.path', value: 42, tab: 'user' });
    await welcome.receive({ kind: 'set', key: 'diff.viewer', value: 'bogus', tab: 'user' });
    await welcome.receive({ kind: 'set', key: 'merge.everywhere', value: 'false', tab: 'user' });
    // A tab the window does not have, and no tab at all.
    await welcome.receive({ kind: 'set', key: 'diff.viewer', value: 'native', tab: 'remote' });
    await welcome.receive({ kind: 'set', key: 'diff.viewer', value: 'native' });
    assert.equal(config().inspect('no.such.setting')?.globalValue, undefined);
    assert.equal(config().inspect('git.path')?.globalValue, undefined);
    assert.equal(config().inspect('diff.viewer')?.globalValue, found['diff.viewer']);
    assert.equal(config().inspect('merge.everywhere')?.globalValue, found['merge.everywhere']);
  });

  it('does not open for a user who has already set one of the everywhere-settings', async () => {
    const extension = await api();
    await config().update('merge.everywhere', true, vscode.ConfigurationTarget.Global);
    assert.equal(await extension.firstRunFor(store()).ask(), false);
    assert.equal(welcomeTabs().length, 0);
  });

  it('lists a key another binding takes under Shortcuts, and none without it', async () => {
    const extension = await api();
    writeFileSync(file, '[]');
    const state = store();
    const welcome = extension.firstRunFor(state);
    await welcome.ask();
    assert.ok(!welcome.shown?.shortcuts.some((row) => row.other === 'workbench.action.showCommands'),
      'the control: no user binding, no row for it');
    // REQ-TW-003: the reference implementation's tool-window keys are offered, each with what VS Code holds it for.
    assert.deepEqual(welcome.shown?.offered.map((row) => [row.key, row.command]),
      [['Alt+9', 'gongjubao.showGitPanel'], ['Alt+0', 'gongjubao.showCommitView']]);
    assert.ok(welcome.shown?.offered.every((row) => row.takenBy.length > 0),
      `VS Code's own bindings on Alt+9/Alt+0 not seen: ${JSON.stringify(welcome.shown?.offered)}`);
    writeFileSync(file, '[{ "key": "alt+down", "command": "workbench.action.showCommands" }]');
    await vscode.commands.executeCommand('gongjubao.openSettings');
    await config().update('diff.threeWayViewer', 'external', vscode.ConfigurationTarget.Global); // any change re-renders
    await waitFor(() => welcome.shown?.shortcuts.some((row) => row.other === 'workbench.action.showCommands' && row.key === 'Alt+Down') === true,
      'the Alt+Down conflict on the page');

    // REQ-DIF-055: what the page listed is not announced again at a later start; a state that
    // never saw the page is (the control).
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showInformationMessage;
    const told: string[] = [];
    window.showInformationMessage = async (text: string) => { told.push(text); return undefined; };
    try {
      await extension.keys.announce(state);
      assert.equal(told.length, 0, `the startup notice repeated what the welcome page listed: ${JSON.stringify(told)}`);
      await extension.keys.announce(store());
      // The notice names only the first conflict when there are several, so the control is that
      // a state which never saw the page is told at all.
      assert.equal(told.length, 1, `the control: ${JSON.stringify(told)}`);
    } finally {
      window.showInformationMessage = saved;
    }
  });

  it('opens on request with Open Settings, though first run is over', async () => {
    const extension = await api();
    const state = store();
    await state.update('gongjubao.integrationAsked', true);
    assert.equal(await extension.firstRunFor(state).ask(), false);
    await vscode.commands.executeCommand('gongjubao.openSettings');
    await waitFor(() => welcomeTabs().length === 1, 'the welcome page on request');
  });
});

/**
 * IT-SET-041 — the welcome page after every version change, and never after
 * a re-enable or a restart of the extension host.
 *
 * @covers REQ-SET-041, REQ-SET-042
 *
 * A state store that has seen 0.11.5 and asked before, and a FirstRun told it is now another
 * version. A re-enable, Restart Extensions and a host VS Code started again after it died (a remote
 * host, of OOM) are each a further start at the same version: none opens the page.
 */
describe('IT-SET-041 — the welcome page after every version change', function () {
  this.timeout(30_000);
  const seen = (version: string) => {
    const values = new Map<string, unknown>([['gongjubao.integrationAsked', true], ['gongjubao.welcomeVersion', version]]);
    return {
      keys: () => [...values.keys()],
      get: <T>(key: string, fallback?: T) => (values.has(key) ? values.get(key) as T : fallback),
      update: async (key: string, value: unknown) => { values.set(key, value); },
    } as unknown as vscode.Memento;
  };
  const welcomeTabs = (): vscode.Tab[] => vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.endsWith('gongjubao.welcome'));
  afterEach(async () => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  it('opens once after 0.11.5 → 0.12.0, and not on the next activation', async () => {
    const extension = await api();
    const state = seen('0.11.5');
    assert.equal(welcomeTabs().length, 0, 'the control: no welcome page before');
    assert.equal(await extension.firstRunFor(state, '0.12.0').ask(), true);
    await waitFor(() => welcomeTabs().length === 1, 'the welcome page');
    assert.equal(state.get('gongjubao.welcomeVersion'), '0.12.0', 'the version shown is recorded');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    assert.equal(await extension.firstRunFor(state, '0.12.0').ask(), false, 'it opened again on an ordinary activation');
    assert.equal(welcomeTabs().length, 0);
  });

  it('opens after a patch (0.11.5 → 0.11.6) and a pre-release (0.12.0 → 0.13.0) too', async () => {
    const extension = await api();
    assert.equal(await extension.firstRunFor(seen('0.11.5'), '0.11.6').ask(), true, 'a patch did not open it');
    await waitFor(() => welcomeTabs().length === 1, 'the welcome page after a patch');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    assert.equal(await extension.firstRunFor(seen('0.12.0'), '0.13.0').ask(), true, 'a pre-release did not open it');
    await waitFor(() => welcomeTabs().length === 1, 'the welcome page after a pre-release');
  });

  it('with "Open this page after updates" unticked, an update stays shut and so does a re-enable', async () => {
    const extension = await api();
    const state = seen('0.11.5');
    const welcome = extension.firstRunFor(state, '0.11.5');
    await welcome.open();
    await waitFor(() => welcomeTabs().length === 1, 'the welcome page');
    assert.equal(welcome.shown?.openOnUpdate, true, 'the box is not ticked by default');
    // The page's half: an untick, and a value that is not a boolean (refused).
    await welcome.receive({ kind: 'openOnUpdate', value: 'no' });
    assert.equal(state.get('gongjubao.welcomeOnUpdate'), undefined, 'a non-boolean was stored');
    await welcome.receive({ kind: 'openOnUpdate', value: false });
    assert.equal(state.get('gongjubao.welcomeOnUpdate'), false);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    assert.equal(await extension.firstRunFor(state, '0.12.0').ask(), false, 'an update opened it, unticked');
    assert.equal(await extension.firstRunFor(state, '0.12.0').ask(), false, 'a re-enable opened it');
    assert.equal(welcomeTabs().length, 0);
    // Ticked again, the next update opens it.
    await welcome.receive({ kind: 'openOnUpdate', value: true });
    assert.equal(await extension.firstRunFor(state, '0.12.1').ask(), true, 'ticked again, an update did not open it');
    await waitFor(() => welcomeTabs().length === 1, 'the welcome page after the update');
  });

  it('a re-enable, Restart Extensions or a host started again after it died opens nothing, local or remote', async () => {
    // Each is one more start of the extension at the version already shown. A second start in one window session
    // is not a re-enable: a remote host that died of OOM and was started again by VS Code must not open the page
    // a second time.
    const extension = await api();
    for (const host of [undefined, 'wsl']) {
      const state = seen('0.12.0');
      for (let start = 1; start <= 3; start++) {
        assert.equal(await extension.firstRunFor(state, '0.12.0', host).ask(), false, `${host ?? 'local'}: start ${start} opened it`);
      }
      assert.equal(welcomeTabs().length, 0);
      // The control: the same store still opens it on an update, so the starts above could have.
      assert.equal(await extension.firstRunFor(state, '0.12.1', host).ask(), true, `${host ?? 'local'}: an update did not open it`);
      await waitFor(() => welcomeTabs().length === 1, `the welcome page after the ${host ?? 'local'} update`);
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      await waitFor(() => welcomeTabs().length === 0, 'the welcome page closed');
    }
  });

  it('a local install and a WSL one of another version, sharing the global state, do not open it on every start', async () => {
    // VS Code keeps one global state per profile for the local window and every remote one; each side runs its
    // own install. Before the fix, each start read the other side's version and took it for an update.
    const extension = await api();
    const state = seen('0.11.13');
    for (let round = 1; round <= 3; round++) {
      assert.equal(await extension.firstRunFor(state, '0.11.13').ask(), false, `round ${round}: the local 0.11.13 opened it`);
      assert.equal(await extension.firstRunFor(state, '0.11.14', 'wsl').ask(), false, `round ${round}: the WSL 0.11.14 opened it`);
    }
    assert.equal(welcomeTabs().length, 0);
    // An update on one side still opens it there, marked against that side's own last version.
    const updated = extension.firstRunFor(state, '0.11.15', 'wsl');
    assert.equal(await updated.ask(), true, 'the WSL update to 0.11.15 did not open it');
    await waitFor(() => welcomeTabs().length === 1, 'the welcome page after the WSL update');
    assert.equal(updated.shown?.marks?.from, '0.11.14', 'the marks are against the other side\'s version');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    assert.equal(await extension.firstRunFor(state, '0.11.13').ask(), false, 'the WSL update opened it locally');
  });
});

/** @covers REQ-SET-040 */
describe('IT-SET-040 — the welcome page sets the review mode', function () {
  this.timeout(30_000);
  const config = () => vscode.workspace.getConfiguration('gongjubao');
  const store = () => {
    const values = new Map<string, unknown>();
    return {
      keys: () => [...values.keys()],
      get: <T>(key: string, fallback?: T) => (values.has(key) ? values.get(key) as T : fallback),
      update: async (key: string, value: unknown) => { values.set(key, value); },
    } as unknown as vscode.Memento;
  };
  let found: unknown;
  beforeEach(() => { found = config().inspect('reviewMode')?.globalValue; });
  afterEach(async () => {
    await config().update('reviewMode', found, vscode.ConfigurationTarget.Global);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  });

  it('offers None, Some and All, each with the setting\'s description, and shows the value in effect', async () => {
    const welcome = (await api()).firstRunFor(store());
    await welcome.open();
    const control = welcome.shown?.rows.find((setting) => setting.key === 'reviewMode');
    assert.ok(control, 'the page has a review mode control');
    assert.deepEqual(control.choices?.map((choice) => choice.value), ['none', 'some', 'all']);
    assert.ok(control.choices?.every((choice) => choice.label.length > 10), 'each choice carries its description');
    assert.equal(welcome.shown?.values.reviewMode, config().get('reviewMode'));
  });

  it('writes the user setting at once, and the status bar follows', async () => {
    const extension = await api();
    const welcome = extension.firstRunFor(store());
    await welcome.open();
    await welcome.receive({ kind: 'set', key: 'reviewMode', value: 'some', tab: 'user' });
    assert.equal(config().inspect('reviewMode')?.globalValue, 'some');
    await waitFor(() => extension.reviewMode.statusText?.includes('Review: Some') === true, 'the status bar to show Review: Some');
    await welcome.receive({ kind: 'set', key: 'reviewMode', value: 'none', tab: 'user' });
    await waitFor(() => extension.reviewMode.statusText === null, 'the status bar item to hide at None');
    await welcome.receive({ kind: 'set', key: 'reviewMode', value: 'bogus', tab: 'user' });
    assert.equal(config().inspect('reviewMode')?.globalValue, 'none', 'a value the setting does not take is refused');
  });
});

/**
 * IT-SET-043 — the settings page holds every setting, writes each type to the tab it is on, and marks what an update
 * brought.
 *
 * @covers REQ-SET-043
 *
 * The page's half is played through `receive`, what it was given is read off `shown`. Every setting the cases write
 * is put back as found, on both layers.
 */
describe('IT-SET-043 — the settings page, every setting, per tab', function () {
  this.timeout(30_000);
  const keys = ['log.indexing.maxCommits', 'warnAboutLargeFilesMb', 'protectedBranches', 'log.hiddenColumns', 'log.issuePattern', 'warnAboutDetachedHead', 'reviewMode', 'externalTools.diff'];
  const config = () => vscode.workspace.getConfiguration('gongjubao');
  const store = (entries: [string, unknown][] = []) => {
    const values = new Map<string, unknown>(entries);
    return {
      keys: () => [...values.keys()],
      get: <T>(key: string, fallback?: T) => (values.has(key) ? values.get(key) as T : fallback),
      update: async (key: string, value: unknown) => { values.set(key, value); },
    } as unknown as vscode.Memento;
  };
  let found: Record<string, [unknown, unknown]> = {};
  beforeEach(() => {
    found = Object.fromEntries(keys.map((key) => [key, [config().inspect(key)?.globalValue, config().inspect(key)?.workspaceValue]]));
  });
  afterEach(async () => {
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    for (const key of keys) {
      await config().update(key, found[key]![0], vscode.ConfigurationTarget.Global);
      // Only where it changed: a machine setting cannot be written to the workspace at all, not even as undefined.
      if (config().inspect(key)?.workspaceValue !== found[key]![1]) await config().update(key, found[key]![1], vscode.ConfigurationTarget.Workspace);
    }
  });

  it('lists every declared setting with its text, and the tabs of this window', async () => {
    const welcome = (await api()).firstRunFor(store());
    await welcome.open();
    const manifest = vscode.extensions.getExtension('wireless-cable.gongjubao')!.packageJSON as { contributes: { configuration: { properties: Record<string, { tags?: string[] }> }[] } };
    // A setting tagged `advanced` (seven, such as log.initialPageSize) is left out, as the Settings editor does.
    const declared = manifest.contributes.configuration.flatMap((group) => Object.entries(group.properties))
      .filter(([, declaredAs]) => !declaredAs.tags?.includes('advanced')).map(([key]) => key);
    assert.deepEqual(welcome.shown?.rows.map((row) => `gongjubao.${row.key}`), declared);
    assert.ok(declared.length > 60, `only ${declared.length} settings read: the control`);
    const unresolved = welcome.shown?.rows.filter((row) => row.description.startsWith('%') || row.group.startsWith('%')).map((row) => row.key);
    assert.deepEqual(unresolved, [], 'a description or group title left as its %key%');
    assert.deepEqual(welcome.shown?.tabs, ['user', 'workspace'], 'a local window with a folder: User and Workspace');
    assert.equal(welcome.shown?.places['reviewMode']?.['workspace']?.blocked, 'machine');
  });

  it('writes each type to the user settings, and refuses what the setting does not take', async () => {
    const welcome = (await api()).firstRunFor(store());
    await welcome.open();
    await welcome.receive({ kind: 'set', key: 'log.indexing.maxCommits', value: 200, tab: 'user' });
    await welcome.receive({ kind: 'set', key: 'protectedBranches', value: ['main', 'release/*'], tab: 'user' });
    await welcome.receive({ kind: 'set', key: 'log.hiddenColumns', value: ['date'], tab: 'user' });
    await welcome.receive({ kind: 'set', key: 'log.issuePattern', value: '([A-Z]+-\\d+)', tab: 'user' });
    assert.equal(config().inspect('log.indexing.maxCommits')?.globalValue, 200);
    // No listed setting takes null since `warnAboutLargeFilesMb` is tagged `advanced`; UT-SET-043 checks null.
    assert.deepEqual(config().inspect('protectedBranches')?.globalValue, ['main', 'release/*']);
    assert.deepEqual(config().inspect('log.hiddenColumns')?.globalValue, ['date']);
    assert.equal(config().inspect('log.issuePattern')?.globalValue, '([A-Z]+-\\d+)');
    await waitFor(() => welcome.shown?.places['log.indexing.maxCommits']?.['user']?.modified === true
      && welcome.shown.places['log.indexing.maxCommits']?.['user']?.value === 200, 'the page to be given the written value');
    // Refused: a string for a number, null where it is not allowed, a value outside the enum, a duplicate, settings.json's own.
    await welcome.receive({ kind: 'set', key: 'log.indexing.maxCommits', value: '300', tab: 'user' });
    await welcome.receive({ kind: 'set', key: 'log.indexing.maxCommits', value: null, tab: 'user' });
    await welcome.receive({ kind: 'set', key: 'log.hiddenColumns', value: ['subject'], tab: 'user' });
    await welcome.receive({ kind: 'set', key: 'log.hiddenColumns', value: ['date', 'date'], tab: 'user' });
    await welcome.receive({ kind: 'set', key: 'externalTools.diff', value: [], tab: 'user' });
    assert.equal(config().inspect('log.indexing.maxCommits')?.globalValue, 200);
    assert.deepEqual(config().inspect('log.hiddenColumns')?.globalValue, ['date']);
    assert.deepEqual(config().inspect('externalTools.diff')?.globalValue, found['externalTools.diff']![0]);
    // Reset on User takes the value away.
    await welcome.receive({ kind: 'reset', key: 'log.indexing.maxCommits', tab: 'user' });
    assert.equal(config().inspect('log.indexing.maxCommits')?.globalValue, undefined);
    // A setting the page does not list (tagged `advanced`) is not written from it.
    await welcome.receive({ kind: 'set', key: 'log.initialPageSize', value: 200, tab: 'user' });
    assert.equal(config().inspect('log.initialPageSize')?.globalValue, undefined);
  });

  it('writes the Workspace tab to the workspace, says on User which value applies, and keeps machine settings out', async () => {
    const welcome = (await api()).firstRunFor(store());
    await welcome.open();
    await welcome.receive({ kind: 'set', key: 'warnAboutDetachedHead', value: false, tab: 'user' });
    await welcome.receive({ kind: 'set', key: 'warnAboutDetachedHead', value: true, tab: 'workspace' });
    assert.equal(config().inspect('warnAboutDetachedHead')?.globalValue, false);
    assert.equal(config().inspect('warnAboutDetachedHead')?.workspaceValue, true);
    await waitFor(() => JSON.stringify(welcome.shown?.places['warnAboutDetachedHead']?.['user']) === JSON.stringify({
      value: false, modified: true, blocked: null, effective: { value: true, from: 'workspace' }, alsoSet: ['workspace'],
    }), `User's place to name the workspace's value: ${JSON.stringify(welcome.shown?.places['warnAboutDetachedHead'])}`);
    await welcome.receive({ kind: 'reset', key: 'warnAboutDetachedHead', tab: 'workspace' });
    assert.equal(config().inspect('warnAboutDetachedHead')?.workspaceValue, undefined);
    await welcome.receive({ kind: 'set', key: 'reviewMode', value: 'all', tab: 'workspace' });
    assert.equal(config().inspect('reviewMode')?.workspaceValue, undefined, 'a machine setting written to the workspace');
  });

  it('marks what is new and what has a new default since the version last seen, and keeps the marks on demand', async () => {
    const extension = await api();
    const manifest = vscode.extensions.getExtension('wireless-cable.gongjubao')!.packageJSON as { contributes: { configuration: { properties: Record<string, { default?: unknown }> }[] } };
    const defaults: Record<string, unknown> = Object.fromEntries(manifest.contributes.configuration
      .flatMap((group) => Object.entries(group.properties)).map(([key, value]) => [key.replace(/^gongjubao\./, ''), value.default]));
    delete defaults['history.rangeWarningThreshold'];
    defaults['parallelSyncJobs'] = 7;
    const state = store([['gongjubao.integrationAsked', true], ['gongjubao.welcomeVersion', '0.11.5'],
      ['gongjubao.settingsDefaults', { version: '0.11.5', defaults }]]);
    const welcome = extension.firstRunFor(state, '0.12.0');
    assert.equal(await welcome.ask(), true);
    assert.equal(welcome.shown?.reason, 'update');
    assert.deepEqual(welcome.shown?.marks?.added, ['history.rangeWarningThreshold']);
    assert.deepEqual(Object.keys(welcome.shown?.marks?.changed ?? {}), ['parallelSyncJobs']);
    assert.equal(welcome.shown?.marks?.from, '0.11.5');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    // An ordinary activation at the same version, then the page on demand: the marks stay until the next update.
    const again = extension.firstRunFor(state, '0.12.0');
    assert.equal(await again.ask(), false);
    await again.open();
    assert.equal(again.shown?.reason, 'open');
    assert.deepEqual(again.shown?.marks?.added, ['history.rangeWarningThreshold']);
    // An install records the defaults and marks nothing.
    const fresh = store();
    const installed = extension.firstRunFor(fresh, '0.12.0');
    await installed.ask();
    await installed.open();
    assert.equal(installed.shown?.marks, null);
    assert.equal(fresh.get<{ version: string }>('gongjubao.settingsDefaults')?.version, '0.12.0', 'the install did not record the defaults');
  });
});
