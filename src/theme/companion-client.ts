import * as vscode from 'vscode';
import {
  COMPANION_ID, GrammarBudget, MAX_ICONS_ASKED, parseGrammarAnswer, parseGrammarsAnswer, parseIconThemeAnswer, parseIconsAnswer, parseSafely, parseSignatureKeysAnswer,
  parseThemeAnswer, type CompanionGrammar, type CompanionGrammarEntry, type CompanionIconTheme, type CompanionSignatureKeys, type CompanionTheme, type Parsed,
} from '../core/theme/companion';
import type { PageIcon } from '../core/changes/rows';
import { uncolouredNotice } from '../core/theme/token-theme';
import { localise } from '../l10n';
import { safeWindow } from '../notify/messages';

/** How long a question may take: a missing companion's first call can take up to 30 s on VS Code 1.141. */
const TIMEOUT_MS = 15_000;
/** How long an installed companion may take to be found by its command. */
const INSTALL_WAIT_MS = 10_000;


/** The commands a companion may lack, by the version that added them, and what this window does without them. */
type Optional = 'icons' | 'keys';
const OPTIONAL: Readonly<Record<Optional, { topic: string; since: string; instead: string }>> = {
  icons: { topic: 'File icons', since: '1.1', instead: 'the Changes page draws its own icons in this remote window.' },
  keys: { topic: 'Signature keys', since: '1.2', instead: 'the key files on this computer are not used in this remote window.' },
};

/** Where the companion's `.vsix` is published, for an editor whose extension gallery does not have it. */
const RELEASES = 'https://github.com/wireless-cable/gongjubao/releases/latest';

/**
 * GongJuBao's side of the WSL companion (REQ-ARC-045, WP-5.67).
 *
 * In a remote session (`vscode.env.remoteName`) the theme and the grammars VS Code shows are on the
 * local side, where GongJuBao does not run. The GongJuBao Companion runs there and answers
 * three commands; every answer is checked by `src/core/theme/companion.ts` before use and is
 * otherwise data. An unknown command (`command '…' not found`, VS Code 1.142's renderer) means no
 * companion: said once per session with Install (from the extension gallery, else the release page) and a
 * button to its gallery page, and the local path (today's notices) is used until `forget()`. Another protocol is said once; anything else invalid is logged and plain.
 */
export class CompanionClient implements vscode.Disposable {
  /** Test seam (tier 2): a remote name, so a local test host asks the companion as WSL would. */
  forceRemote: string | undefined;
  // ponytail: absent stays true until a theme or grammar extension changes (`forget`), so a companion
  // installed later is seen after a reload. Upgrade path: forget on any
  // extension change.
  private absent = false;
  /** Grammar text taken from the companion since the last `forget`. */
  private readonly budget = new GrammarBudget();
  private budgetSaid = false;
  private missingSaid = false;
  private versionSaid = false;
  private readonly reask = new vscode.EventEmitter<void>();
  /** Fires after Install worked, so the theme, grammars and icons ask the companion again without a reload. */
  readonly onDidInstall = this.reask.event;
  /**
   * A companion older than the command has none: 1.1 added the icon commands, 1.2 the
   * signature keys. What it does answer still works.
   */
  private readonly unsupported = new Set<Optional>();

  constructor(
    private readonly output: vscode.LogOutputChannel,
    private readonly run: (command: string, ...args: unknown[]) => Thenable<unknown> = vscode.commands.executeCommand,
  ) {}

  /** The remote session's name when the companion is to be asked, else undefined. */
  get remote(): string | undefined {
    return this.forceRemote ?? vscode.env.remoteName;
  }

  /** Whether to ask at all: a remote session with no companion known to be absent. */
  get asking(): boolean {
    return this.remote !== undefined && !this.absent;
  }

  /** A theme or grammar extension changed: absent may no longer be true. */
  forget(): void {
    this.absent = false;
    this.unsupported.clear();
    this.budget.reset();
  }

  theme(): Promise<CompanionTheme | null> {
    return this.ask('gongjubaoCompanion.theme', [], parseThemeAnswer, 'theme');
  }

  grammars(): Promise<readonly CompanionGrammarEntry[] | null> {
    return this.ask('gongjubaoCompanion.grammars', [], parseGrammarsAnswer, 'grammars');
  }

  async grammar(scopeName: string): Promise<CompanionGrammar | null> {
    if (this.budget.spent) return null;
    const grammar = await this.ask('gongjubaoCompanion.grammar', [scopeName], (answer) => parseGrammarAnswer(answer, scopeName), `grammar ${scopeName}`);
    if (this.budget.take(grammar?.text?.length ?? 0)) return grammar;
    if (!this.budgetSaid) {
      this.budgetSaid = true;
      this.output.warn('Syntax colours: the GongJuBao Companion\'s grammars passed 32 MiB; the rest are not loaded until the themes or grammars change.');
    }
    return null;
  }

  /**
   * The file icon theme `id` as the companion reads it on the local side, or null (no companion,
   * one without the icon commands, no such theme there, or an answer refused).
   */
  async iconTheme(id: string): Promise<CompanionIconTheme | null> {
    return this.ask('gongjubaoCompanion.iconTheme', [], (answer) => parseIconThemeAnswer(answer, id), 'icon theme', { optional: 'icons' });
  }

  /** The definitions of `ids` in the companion's active icon theme, each null when it has none; null when not answered. */
  async icons(ids: readonly string[]): Promise<ReadonlyMap<string, PageIcon | null> | null> {
    const asked = ids.slice(0, MAX_ICONS_ASKED);
    return this.ask('gongjubaoCompanion.icons', [asked], (answer) => parseIconsAnswer(answer, asked), 'icons', { optional: 'icons' });
  }

  /**
   * REQ-LOG-137: the key files the companion's own settings name, read on the local side. The
   * question carries no path; `named` is this side's reading of those settings, and an answer entry for
   * another path is dropped. Null when not answered.
   */
  async signatureKeys(named: { readonly allowedSigners: string; readonly gpgKeys: readonly string[] }): Promise<CompanionSignatureKeys | null> {
    return this.ask('gongjubaoCompanion.signatureKeys', [], (answer) => parseSignatureKeysAnswer(answer, named), 'signature keys', { optional: 'keys' });
  }

  /**
   * Ask `command`. `optional`: a command a companion may lack (an older version): its absence is said once and
   * stops these questions until `forget`, and does not mark the companion absent.
   */
  private async ask<T>(command: string, args: unknown[], parse: (answer: unknown) => Parsed<T>, what: string,
    { optional }: { optional?: Optional } = {}): Promise<T | null> {
    if (!this.asking || (optional && this.unsupported.has(optional))) return null;
    const topic = optional ? OPTIONAL[optional].topic : 'Syntax colours';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let answer: unknown;
    try {
      answer = await Promise.race([
        Promise.resolve(this.run(command, ...args)),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), TIMEOUT_MS); }),
      ]);
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      if (/not found/.test(text) && optional) {
        this.unsupported.add(optional);
        this.output.warn(`${topic}: no GongJuBao Companion ${OPTIONAL[optional].since} or later answers ${what}; ${OPTIONAL[optional].instead}`);
      } else if (/not found/.test(text)) {
        this.absent = true;
        this.missing();
      } else {
        this.output.warn(`${topic}: the GongJuBao Companion did not answer ${what} (${text}); plain this time, asked again on the next change.`);
      }
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
    const parsed = parseSafely(parse, answer);
    if ('thrown' in parsed) {
      this.output.warn(`${topic}: the GongJuBao Companion's ${what} answer could not be read (${parsed.thrown}).`);
      return null;
    }
    if (parsed.reason === undefined) return parsed.value;
    if (parsed.protocol !== undefined) this.version(parsed.protocol);
    else this.output.warn(`${topic}: ${localise(parsed.reason)}`);
    return null;
  }

  /**
   * Once per session: no companion answered, so the views stay plain. Install installs it from VS Code's extension
   * gallery (a `ui` extension goes to the local side); the store button opens its page there. Either falls back to the
   * release page when the gallery does not have it (an editor on another gallery).
   */
  private missing(): void {
    if (this.missingSaid) return;
    this.missingSaid = true;
    const notice = uncolouredNotice('companion-missing', '', this.remote);
    if (!notice) return;
    const text = localise(notice);
    this.output.warn(text);
    const install = vscode.l10n.t('Install');
    const store = vscode.l10n.t('Show in Marketplace');
    void safeWindow.showInformationMessage(text, install, store, vscode.l10n.t('Not now')).then(async (picked) => {
      if (picked !== install && picked !== store) return;
      const command = picked === install ? 'workbench.extensions.installExtension' : 'extension.open';
      try {
        await this.run(command, COMPANION_ID);
      } catch (error) {
        // VS Code asks whether to trust the publisher first; declining it rejects with `Canceled`, which is no failure.
        if (error instanceof Error && (error.name === 'Canceled' || error.message === 'Canceled')) return;
        this.output.warn(`${picked === install ? 'Installing' : 'Opening'} the GongJuBao Companion (${COMPANION_ID}) from this editor's extension gallery failed (${error instanceof Error ? error.message : String(error)}); its release page opens instead.`);
        void vscode.env.openExternal(vscode.Uri.parse(RELEASES));
        return;
      }
      if (picked !== install) return;
      if (!(await this.registered())) return this.notStarted();
      this.output.info(`The GongJuBao Companion (${COMPANION_ID}) is installed; the views ask it again.`);
      this.forget();
      this.reask.fire();
    });
  }

  /**
   * The install resolves before the local extension host has the companion: its command is "not found" for a moment.
   * Asks the theme until it is found, for at most `INSTALL_WAIT_MS`. Each ask also starts the companion (`onCommand`).
   */
  private async registered(): Promise<boolean> {
    const until = Date.now() + INSTALL_WAIT_MS;
    for (let pause = 250; ; pause = Math.min(pause * 2, 2_000)) {
      try {
        await this.run('gongjubaoCompanion.theme');
        return true;
      } catch (error) {
        if (!/not found/.test(error instanceof Error ? error.message : String(error))) return true;
      }
      if (Date.now() + pause > until) return false;
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }

  /** Installed, yet still not found after `INSTALL_WAIT_MS`: its extension host has not loaded it, which a reload does. */
  private notStarted(): void {
    const text = vscode.l10n.t('The GongJuBao Companion is installed but does not answer yet. Reload the window to colour the comparison views.');
    this.output.warn(text);
    const reload = vscode.l10n.t('Reload Window');
    void safeWindow.showInformationMessage(text, reload).then((picked) => {
      if (picked === reload) void vscode.commands.executeCommand('workbench.action.reloadWindow');
    });
  }

  dispose(): void {
    this.reask.dispose();
  }

  private version(protocol: number): void {
    if (this.versionSaid) return;
    this.versionSaid = true;
    const notice = uncolouredNotice('companion-version', String(protocol), this.remote);
    if (!notice) return;
    const text = localise(notice);
    this.output.warn(text);
    void safeWindow.showInformationMessage(text);
  }
}
