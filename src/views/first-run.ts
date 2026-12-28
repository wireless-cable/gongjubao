import * as vscode from 'vscode';
import { createNonce, inlineScript, scriptPayload, webviewDocument } from '../core/log/csp';
import { findConflicts, labelFor, type Binding, type Conflict } from '../core/commands/keys';
import { welcomeAfterUpdate } from '../core/welcome/version';
import { accepts, defaultsOf, marksBetween, onTab, placeOf, rowsOf, type ConfigurationGroup, type Marks, type Place, type Row, type Tab } from '../core/welcome/settings';
import { refuseWhenUntrusted } from '../git/operations';
import { readFileSync } from 'node:fs';
import { pageFile } from '../page-files';

const ASKED = 'gongjubao.integrationAsked';
/** REQ-SET-041: the version the page last saw activate, kept in the extension's own state, not a setting. */
const LAST_VERSION = 'gongjubao.welcomeVersion';
/** REQ-SET-042: the page's "Open this page after updates", on unless unticked; global state. */
const ON_UPDATE = 'gongjubao.welcomeOnUpdate';
/** REQ-SET-043: the settings' defaults at the version last seen, and the marks the last update gave (global state). */
const DEFAULTS = 'gongjubao.settingsDefaults';
const MARKS = 'gongjubao.settingsMarks';

/**
 * Start here (REQ-SET-020; REQ-SET-042): the settings that change most how GongJuBao
 * behaves, at the top of the page; each is also in its own group.
 */
export const START_HERE: readonly string[] = ['diff.everywhere', 'merge.everywhere', 'diff.viewer', 'diff.threeWayViewer', 'reviewMode', 'openGitWithCommit'];

/**
 * The reference implementation's keys for the two tool windows (REQ-TW-003). VS Code already uses them, so they are
 * not bound; the page offers them, with what holds each, and the user binds one in Keyboard
 * Shortcuts if they want it.
 */
export const OFFERED_KEYS: readonly Binding[] = [
  { key: 'alt+9', command: 'gongjubao.showGitPanel' },
  { key: 'alt+0', command: 'gongjubao.showCommitView' },
];

/** Where the Shortcuts group comes from: A's `KeyLabels` (REQ-DIF-055). */
export interface ShortcutSource {
  conflicts(): Promise<readonly Conflict[]>;
  defaults(): Promise<readonly Binding[]>;
  user(): readonly Binding[];
  /** Record conflicts as shown, so the startup notice does not repeat them. */
  remember?(state: vscode.Memento, conflicts: readonly Conflict[]): Promise<void>;
}

type FromWelcome =
  | { kind: 'set'; key: string; value: unknown; tab: unknown }
  | { kind: 'reset'; key: string; tab: unknown }
  | { kind: 'json'; tab: unknown }
  | { kind: 'vscodeSettings'; query: unknown }
  | { kind: 'openOnUpdate'; value: unknown }
  | { kind: 'rebind'; index: number; side: 'ours' | 'other' }
  | { kind: 'bind'; index: number };

/** Why the page opened: its banner says so (the mockup's frames 1, 4 and 5). */
export type Reason = 'install' | 'update' | 'open';

/** The manifest the page lists, and its `%key%` text: the running extension's own (REQ-SET-043). */
export interface Manifest {
  readonly configuration: readonly ConfigurationGroup[];
  readonly text: (raw: string) => string;
}

/** The manifest of the extension at `uri`: `package.json`'s settings, with `package.nls.json` for their text. */
export function manifestAt(packageJSON: { contributes?: { configuration?: unknown } }, uri: vscode.Uri): Manifest {
  const configuration = packageJSON.contributes?.configuration;
  let nls: Record<string, string> = {};
  try { nls = JSON.parse(readFileSync(vscode.Uri.joinPath(uri, 'package.nls.json').fsPath, 'utf8')) as Record<string, string>; } catch { /* resolved already */ }
  return {
    configuration: (Array.isArray(configuration) ? configuration : configuration ? [configuration] : []) as ConfigurationGroup[],
    text: (raw) => raw.replace(/^%(.+)%$/, (whole, key: string) => nls[key] ?? whole),
  };
}

const TARGET: Record<Tab, vscode.ConfigurationTarget> = {
  user: vscode.ConfigurationTarget.Global,
  remote: vscode.ConfigurationTarget.Global,
  workspace: vscode.ConfigurationTarget.Workspace,
};
const SETTINGS_FILE: Record<Tab, string> = {
  user: 'workbench.action.openSettingsJson',
  remote: 'workbench.action.openRemoteSettingsFile',
  workspace: 'workbench.action.openWorkspaceSettingsFile',
};

/**
 * REQ-SET-020, then REQ-SET-043: the settings page, which grew out of the welcome page. It opens by
 * itself once per user the first time the extension activates and after an update (REQ-SET-041/042), never after a
 * re-enable or a restart of the extension host, and on request (*Open Settings*).
 *
 * Kept in global state, so another workspace does not open it again, and marked *before* the
 * page opens: a window closed with the page up must not mean opening it next time. A user who
 * has set either everywhere-setting has decided, and does not get it on install — which is also how a test
 * profile or a team's shared settings keeps it away. Each control writes its setting as it
 * changes; closing the page writes nothing. Not opened in the test host; the tests call `ask` against their own
 * state.
 */
export class FirstRun implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private conflicts: readonly Conflict[] = [];
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly rows: readonly Row[];
  private reason: Reason = 'open';
  /** What the page was last given; read by a tier-2 test, which cannot see the page. */
  shown: {
    values: Record<string, unknown>;
    shortcuts: readonly { key: string; ours: string; other: string }[];
    offered: readonly { key: string; command: string; takenBy: readonly string[] }[];
    openOnUpdate: boolean;
    rows: readonly Row[];
    tabs: readonly Tab[];
    places: Readonly<Record<string, Readonly<Partial<Record<Tab, Place>>>>>;
    marks: Marks | null;
    reason: Reason;
  } | undefined;

  constructor(
    private readonly state: vscode.Memento,
    private readonly extension: { readonly version: string; readonly uri: vscode.Uri; readonly manifest: Manifest; readonly host?: string | undefined },
    private readonly keys?: ShortcutSource,
  ) {
    this.rows = rowsOf(extension.manifest.configuration, extension.manifest.text);
    this.subscriptions.push(vscode.workspace.onDidChangeConfiguration((event) => {
      if (this.panel && event.affectsConfiguration('gongjubao')) void this.render(false);
    }));
  }

  /**
   * The first-run rule (REQ-SET-020) and after an update (REQ-SET-041/042): true when the page was opened. A
   * re-enable or a restart of the extension host is an ordinary activation. Records
   * the settings' defaults at this version, and the marks against the last ones (REQ-SET-043).
   */
  async ask(): Promise<boolean> {
    const last = this.state.get<string>(this.onThisSide(LAST_VERSION));
    await this.state.update(this.onThisSide(LAST_VERSION), this.extension.version);
    await this.recordDefaults();
    if (this.state.get<boolean>(ASKED)) {
      // REQ-SET-042: an update opens it only while the box is ticked.
      if (!welcomeAfterUpdate(last, this.extension.version) || this.state.get<boolean>(ON_UPDATE) === false) return false;
      await this.open('update');
      return true;
    }
    await this.state.update(ASKED, true);
    const settings = vscode.workspace.getConfiguration('gongjubao');
    if (['diff.everywhere', 'merge.everywhere']
      .some((key) => settings.inspect(key)?.globalValue !== undefined)) return false;
    await this.open('install');
    return true;
  }

  /**
   * REQ-SET-041: VS Code keeps one global state per profile for the local window and every remote
   * one, while each side runs its own install, often of another version (Windows and WSL). The version and defaults
   * last seen are kept per side, the local one under the plain key, so one side's start is never the other's update.
   * ponytail: the side is `env.remoteName`, so two remotes of one kind (two SSH hosts) still share; key by host if that is reported.
   */
  private onThisSide(key: string): string {
    return this.extension.host === undefined ? key : `${key}@${this.extension.host}`;
  }

  /** On a version change, the marks against the defaults recorded at the last one; they stay until the next. */
  private async recordDefaults(): Promise<void> {
    const recorded = this.state.get<{ version: string; defaults: Record<string, unknown> }>(this.onThisSide(DEFAULTS));
    if (recorded?.version === this.extension.version) return;
    if (recorded) await this.state.update(this.onThisSide(MARKS), marksBetween(recorded.version, recorded.defaults, this.extension.version, this.rows));
    await this.state.update(this.onThisSide(DEFAULTS), { version: this.extension.version, defaults: defaultsOf(this.rows) });
  }

  /** Open the page, or bring it forward (*Open Settings*). */
  async open(reason: Reason = 'open'): Promise<void> {
    this.reason = reason;
    if (this.panel) {
      this.panel.reveal();
      await this.render(true);
      return;
    }
    const panel = vscode.window.createWebviewPanel('gongjubao.welcome', vscode.l10n.t('GongJuBao Settings'),
      vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(this.extension.uri, 'out')] });
    this.panel = panel;
    panel.onDidDispose(() => { this.panel = undefined; });
    panel.webview.onDidReceiveMessage((raw: unknown) => void this.receive(raw));
    await this.render(true);
  }

  private tabs(): Tab[] {
    return [vscode.env.remoteName ? ['user', 'remote'] as Tab[] : ['user'] as Tab[], vscode.workspace.workspaceFolders?.length ? ['workspace'] as Tab[] : []].flat();
  }

  private places(): Record<string, Partial<Record<Tab, Place>>> {
    const settings = vscode.workspace.getConfiguration('gongjubao');
    const remote = vscode.env.remoteName !== undefined;
    return Object.fromEntries(this.rows.map((row) => {
      const inspected = settings.inspect(row.key) ?? {};
      return [row.key, Object.fromEntries(this.tabs().filter((tab) => onTab(row, tab)).map((tab) => [tab, placeOf(row, inspected, tab, remote)]))];
    }));
  }

  /** The page's messages; public so a tier-2 test can be the page (REQ-ARC-030: checked all the same). */
  async receive(raw: unknown): Promise<void> {
    if (typeof raw !== 'object' || raw === null) return;
    const message = raw as FromWelcome;
    const tab = (value: unknown): Tab | undefined => this.tabs().find((each) => each === value);
    if (message.kind === 'set' || message.kind === 'reset') {
      const row = this.rows.find((entry) => entry.key === message.key);
      const where = tab(message.tab);
      if (!row || !where || !onTab(row, where)) return;
      const place = placeOf(row, vscode.workspace.getConfiguration('gongjubao').inspect(row.key) ?? {}, where, vscode.env.remoteName !== undefined);
      if (place.blocked) return;
      if (message.kind === 'set' && !accepts(row, message.value)) return;
      if (where === 'workspace' && refuseWhenUntrusted('Changing a workspace setting')) return;
      await vscode.workspace.getConfiguration('gongjubao')
        .update(row.key, message.kind === 'set' ? message.value : undefined, TARGET[where]);
      return;
    }
    if (message.kind === 'json') {
      const where = tab(message.tab);
      // VS Code makes the workspace's file when there is none.
      if (where === 'workspace' && refuseWhenUntrusted('Changing a workspace setting')) return;
      if (where) await vscode.commands.executeCommand(SETTINGS_FILE[where]);
      return;
    }
    if (message.kind === 'vscodeSettings') {
      const query = typeof message.query === 'string' ? message.query.slice(0, 200) : '';
      await vscode.commands.executeCommand('workbench.action.openSettings', `@ext:wireless-cable.gongjubao ${query}`.trim());
      return;
    }
    if (message.kind === 'openOnUpdate') {
      if (typeof message.value === 'boolean') await this.state.update(ON_UPDATE, message.value);
      return;
    }
    if (message.kind === 'rebind') {
      const conflict = Number.isInteger(message.index) ? this.conflicts[message.index] : undefined;
      if (!conflict || (message.side !== 'ours' && message.side !== 'other')) return;
      await vscode.commands.executeCommand('workbench.action.openGlobalKeybindings', conflict[message.side].command);
      return;
    }
    if (message.kind === 'bind') {
      const offered = Number.isInteger(message.index) ? OFFERED_KEYS[message.index] : undefined;
      if (offered) await vscode.commands.executeCommand('workbench.action.openGlobalKeybindings', offered.command);
    }
  }

  /** Draw the page (`whole`), or send it the values again after a settings change, keeping its search and focus. */
  private async render(whole: boolean): Promise<void> {
    const panel = this.panel;
    if (!panel) return;
    const conflicts = this.keys ? await this.keys.conflicts().catch(() => []) : [];
    if (this.keys?.remember && conflicts.length > 0) await this.keys.remember(this.state, conflicts);
    const others = this.keys ? [...await this.keys.defaults().catch(() => []), ...this.keys.user()] : [];
    this.conflicts = conflicts;
    const settings = vscode.workspace.getConfiguration('gongjubao');
    const values = Object.fromEntries(START_HERE.map((key) => [key, settings.get(key)]));
    const shortcuts = this.conflicts.map((conflict) => ({
      key: labelFor(conflict.ours.key), ours: conflict.ours.command, other: conflict.other.command,
    }));
    const taken = findConflicts(OFFERED_KEYS, others);
    const offered = OFFERED_KEYS.map((binding) => ({
      key: labelFor(binding.key),
      command: binding.command,
      takenBy: taken.filter((conflict) => conflict.ours === binding).map((conflict) => conflict.other.command),
    }));
    const openOnUpdate = this.state.get<boolean>(ON_UPDATE) !== false;
    const places = this.places();
    const marks = this.state.get<Marks>(this.onThisSide(MARKS)) ?? null;
    const tabs = this.tabs();
    this.shown = { values, shortcuts, offered, openOnUpdate, rows: this.rows, tabs, places, marks, reason: this.reason };
    if (!whole) {
      await panel.webview.postMessage({ kind: 'places', places, shortcuts, offered });
      return;
    }
    const remote = vscode.env.remoteName;
    const payload = {
      version: this.extension.version,
      reason: this.reason,
      openOnUpdate,
      rows: this.rows,
      start: START_HERE,
      tabs,
      places,
      marks,
      shortcuts,
      offered,
      labels: {
        title: vscode.l10n.t('GongJuBao Settings'),
        welcome: vscode.l10n.t('Welcome to GongJuBao'),
        updated: vscode.l10n.t('GongJuBao updated'),
        tagline: vscode.l10n.t('Git for VS Code: commit graph, staging across repositories, blame, side-by-side diffs and merges, and history rewriting with guards.'),
        intro: vscode.l10n.t('Every GongJuBao setting is on this page. A change is saved at once to the tab you are on; closing the page keeps what is shown. Open it again with GongJuBao: Open Settings.'),
        whatsNew: vscode.l10n.t('{0} new settings and {1} new defaults since {2}. They are marked below.'),
        showNew: vscode.l10n.t('Show Only What\'s New'),
        openOnUpdate: vscode.l10n.t('Open this page after updates'),
        search: vscode.l10n.t('Search {0} GongJuBao settings'),
        count: vscode.l10n.t('{0} settings'),
        none: vscode.l10n.t('No GongJuBao setting matches \u201c{0}\u201d.'),
        searchAll: vscode.l10n.t('Search all of VS Code\'s settings'),
        modified: vscode.l10n.t('Modified'),
        modifiedTitle: vscode.l10n.t('Show Only Modified'),
        newOnly: vscode.l10n.t('New'),
        newTitle: vscode.l10n.t('Show Only New in This Version'),
        clear: vscode.l10n.t('Clear Search'),
        user: vscode.l10n.t('User'),
        remote: remote ? vscode.l10n.t('Remote [{0}]', remote) : '',
        workspace: vscode.l10n.t('Workspace'),
        openJson: vscode.l10n.t('Open Settings (JSON)'),
        openVsCode: vscode.l10n.t('Open in VS Code\'s Settings'),
        groups: vscode.l10n.t('Groups'),
        startTitle: vscode.l10n.t('Start here'),
        startNote: vscode.l10n.t('The settings that change most how GongJuBao behaves. Each also appears in its own group below.'),
        ofCount: vscode.l10n.t('{0} of {1}'),
        machine: vscode.l10n.t('This machine'),
        machineTitle: vscode.l10n.t('Machine setting: kept per machine, never in a workspace; in a remote window it is the remote machine\'s'),
        resource: vscode.l10n.t('Per folder'),
        resourceTitle: vscode.l10n.t('Resource setting: User, Workspace, or each folder of a multi-root workspace'),
        newIn: vscode.l10n.t('New in {0}'),
        defaultChanged: vscode.l10n.t('Default changed: {0} \u2192 {1}'),
        default: vscode.l10n.t('Default'),
        defaultIs: vscode.l10n.t('Default: {0}'),
        modifiedIn: vscode.l10n.t('Modified in {0}'),
        effective: vscode.l10n.t('Effective here: {0}, from {1}'),
        alsoSet: vscode.l10n.t('also set in {0}'),
        remoteNote: vscode.l10n.t('{0} is a machine setting. In this {1} window it is read from and saved to the Remote settings, not your User settings, so it is set on the Remote tab.'),
        openRemote: vscode.l10n.t('Open the Remote tab'),
        workspaceNote: vscode.l10n.t('{0} is a machine setting: it is never read from a workspace.'),
        reset: vscode.l10n.t('Reset'),
        resetTitle: vscode.l10n.t('Reset Setting on this tab'),
        nullLabel: vscode.l10n.t('None (null)'),
        addItem: vscode.l10n.t('Add Item'),
        removeItem: vscode.l10n.t('Remove Item'),
        newItem: vscode.l10n.t('New item'),
        editJson: vscode.l10n.t('Edit in settings.json'),
        items: vscode.l10n.t('{0} items'),
        notNumber: vscode.l10n.t('Value must be a number. Not saved.'),
        atLeast: vscode.l10n.t('Value must be {0} or more. Not saved.'),
        atMost: vscode.l10n.t('Value must be {0} or less. Not saved.'),
        saved: vscode.l10n.t('{0} saved to {1}'),
        on: vscode.l10n.t('on'),
        off: vscode.l10n.t('off'),
        empty: vscode.l10n.t('empty'),
        shortcutsTitle: vscode.l10n.t('Shortcuts'),
        noConflicts: vscode.l10n.t('None of GongJuBao\'s keys is taken by another binding.'),
        conflictsIntro: vscode.l10n.t('These keys are bound by GongJuBao and by something else in the same place. Change one side in Keyboard Shortcuts.'),
        changeOurs: vscode.l10n.t('Change GongJuBao\'s'),
        changeOther: vscode.l10n.t('Change the other'),
        offeredIntro: vscode.l10n.t('The tool-window keys below are not bound, because VS Code uses them. Bind one in Keyboard Shortcuts if you want it.'),
        takenBy: vscode.l10n.t('now:'),
        free: vscode.l10n.t('free'),
        bind: vscode.l10n.t('Bind…'),
      },
    };
    const nonce = createNonce();
    // The page's script and stylesheet inline, never by URL.
    const file = (name: string) => pageFile(this.extension.uri, name);
    panel.webview.html = webviewDocument({ cspSource: panel.webview.cspSource, nonce, title: payload.labels.title, style: file('settings-page.css'), viewport: true },
      `<script type="application/json" id="settings-data">${scriptPayload(payload)}</script>
<div id="page"></div>
${inlineScript(nonce, file('settings-page.js'))}`);
  }

  dispose(): void {
    this.panel?.dispose();
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}
