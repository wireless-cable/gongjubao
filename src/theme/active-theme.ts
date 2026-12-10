import type { CompanionClient } from './companion-client';
import type { CompanionTheme } from '../core/theme/companion';
import * as vscode from 'vscode';
import { dirname, join, relative } from 'node:path';
import { contributions, readExtensionFile } from './extension-files';
import {
  findTheme, resolveThemeFile, customise, uncolouredNotice,
  type ThemeKind, type ThemeRule,
} from '../core/theme/token-theme';
import { containedOnDisk } from '../git/working-tree';
import { localise } from '../l10n';
import { safeWindow } from '../notify/messages';

/** The active theme as TextMate rules, with the id it was resolved for. */
export interface ActiveTokenTheme {
  /** Changes whenever the rules may have: theme, customisations, installed extensions. */
  readonly id: string;
  readonly rules: readonly ThemeRule[];
  readonly foreground: string | null;
}

const KINDS: Record<number, ThemeKind> = {
  [vscode.ColorThemeKind.Light]: 'light',
  [vscode.ColorThemeKind.Dark]: 'dark',
  [vscode.ColorThemeKind.HighContrast]: 'hc-dark',
  [vscode.ColorThemeKind.HighContrastLight]: 'hc-light',
};

/**
 * The active colour theme's token rules (REQ-DIF-058), resolved once and kept until the
 * theme, `workbench.colorTheme`, `editor.tokenColorCustomizations` or the set of installed
 * extensions changes. A theme that cannot be read resolves to no rules: plain text, logged.
 */
export class ActiveThemeService implements vscode.Disposable {
  private cached: ActiveTokenTheme | undefined;
  private generation = 0;
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly subscriptions: vscode.Disposable[];

  /**
   * WSL companion (REQ-ARC-045): the local side's theme for this generation, once asked —
   * `pending` while the question is out, `none` when no companion answered (today's path then).
   */
  private companion: { generation: number; state: 'pending' | 'none' | CompanionTheme } | undefined;

  constructor(private readonly output: vscode.LogOutputChannel, private readonly client?: CompanionClient) {
    const forget = () => {
      this.cached = undefined;
      this.companion = undefined;
      this.client?.forget();
      this.generation += 1;
      this.changed.fire();
    };
    this.subscriptions = [
      vscode.window.onDidChangeActiveColorTheme(forget),
      vscode.extensions.onDidChange(forget),
      ...(client ? [client.onDidInstall(forget)] : []),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('workbench.colorTheme') || event.affectsConfiguration('editor.tokenColorCustomizations')) forget();
      }),
      this.changed,
    ];
  }

  get theme(): ActiveTokenTheme {
    this.cached ??= this.resolve();
    return this.cached;
  }

  /** Themes already reported this session, so a recolour does not repeat the line or the notice. */
  private readonly reported = new Set<string>();

  /**
   * No theme to colour with where the extension runs. Said once per theme in the
   * output channel; in a remote session, also once as a notice, because the views then stay plain
   * for every language and the reason is not visible anywhere else.
   */
  private uncoloured(name: string): void {
    if (this.reported.has(name)) return;
    this.reported.add(name);
    const notice = uncolouredNotice('theme', name, vscode.env.remoteName);
    if (!notice) return;
    const text = localise(notice);
    this.output.warn(text);
    if (vscode.env.remoteName) void safeWindow.showInformationMessage(text);
  }

  /**
   * In a remote session, the companion's theme: none while the question is out (the views stay
   * plain for that moment), then `onDidChange` recolours them with the answer. Null when the
   * companion is not asked or did not answer, so the local path below runs.
   */
  private fromCompanion(): ActiveTokenTheme | null {
    const known = this.companion?.generation === this.generation ? this.companion.state : undefined;
    if (known === 'none' || !this.client || (known === undefined && !this.client.asking)) return null;
    if (known === undefined) {
      const generation = this.generation;
      this.companion = { generation, state: 'pending' };
      void this.client?.theme().then((theme) => {
        if (this.generation !== generation) return;
        this.companion = { generation, state: theme ?? 'none' };
        this.cached = undefined;
        this.changed.fire();
      });
    }
    const state = this.companion?.generation === this.generation ? this.companion.state : undefined;
    if (state === 'none' || state === undefined) return null;
    const id = `companion:${state === 'pending' ? 'pending' : state.id}#${this.generation}`;
    if (state === 'pending') return { id, rules: [], foreground: null };
    // `editor.tokenColorCustomizations` is applied here, as for a local theme.
    const customizations = vscode.workspace.getConfiguration('editor').get<unknown>('tokenColorCustomizations');
    return { id, rules: customise(state.rules, customizations, [state.id, state.label]), foreground: state.foreground };
  }

  private resolve(): ActiveTokenTheme {
    const remote = this.fromCompanion();
    if (remote) return remote;
    const setting = vscode.workspace.getConfiguration('workbench').get<string>('colorTheme');
    const kind = KINDS[vscode.window.activeColorTheme.kind] ?? 'dark';
    const found = findTheme(contributions(vscode.extensions.all), setting, kind);
    const id = `${found?.id ?? found?.label ?? 'none'}#${this.generation}`;
    if (!found) {
      this.uncoloured(setting ?? 'default');
      return { id, rules: [], foreground: null };
    }
    const root = found.extensionPath;
    const resolved = resolveThemeFile(
      join(root, found.path),
      (path) => readExtensionFile(root, path),
      (path) => containedOnDisk(root, relative(root, path)) !== null,
      join, dirname,
    );
    for (const note of resolved.notes) this.output.info(localise(note));
    const names = [found.id, found.label].filter((name): name is string => typeof name === 'string');
    const customizations = vscode.workspace.getConfiguration('editor').get<unknown>('tokenColorCustomizations');
    // Listed but not readable here — a client-side theme seen from a remote session is the case.
    if (resolved.rules.length === 0 && resolved.foreground === null) this.uncoloured(found.label);
    return { id, rules: customise(resolved.rules, customizations, names), foreground: resolved.foreground };
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}
