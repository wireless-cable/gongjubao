/**
 * The keys this extension binds, as the views' tooltips name them (REQ-DIF-055):
 * read from the manifest and the user's `keybindings.json`, never typed beside a
 * button, so a key a tooltip names is a key that is bound — and a key the user moved is the one
 * the tooltip shows.
 */

import * as vscode from 'vscode';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseBindings, effectiveKeys, labelFor, findConflicts, contributedBindings, type Binding, type Conflict } from './core/commands/keys';
import { safeWindow } from './notify/messages';

/** VS Code's default keybindings, built-ins and every extension's contributions, as JSON. */
const DEFAULTS = vscode.Uri.parse('vscode://defaultsettings/keybindings.json');
/** The conflicts already announced, so each is announced once (REQ-DIF-055). */
const ANNOUNCED = 'gongjubao.keyConflicts.announced';

/** One conflict, as the announced list records it. */
const conflictId = (conflict: Conflict): string => `${conflict.ours.key}|${conflict.ours.command}|${conflict.other.command}`;

export class KeyLabels {
  /** This extension's own keybindings, from the manifest. */
  readonly ours: Binding[];

  constructor(private readonly context: vscode.ExtensionContext) {
    this.ours = parseBindings(JSON.stringify(context.extension.packageJSON?.contributes?.keybindings ?? []));
  }

  /**
   * The user's keybindings file: `<user dir>/keybindings.json`, beside `globalStorage/`.
   *
   * ponytail: the default profile's file. A user on another VS Code profile keeps theirs under
   * `User/profiles/<id>/`, which no API names; their rebinding is then not reflected in a
   * tooltip. Upgrade path: an API for the active profile's keybindings, should VS Code add one.
   */
  userFile(): string {
    return join(dirname(dirname(this.context.globalStorageUri.fsPath)), 'keybindings.json');
  }

  /** The user's bindings, read each time (a small file; the views ask once per render). */
  user(): Binding[] {
    try {
      return parseBindings(readFileSync(this.userFile(), 'utf8'));
    } catch {
      return [];
    }
  }

  /** `Alt+Down`, or `undefined` when the command has no key. */
  readonly label = (command: string): string | undefined => {
    const key = effectiveKeys(command, this.ours, this.user())[0];
    return key === undefined ? undefined : labelFor(key);
  };

  /** VS Code's default keybindings; none when the document cannot be read. */
  async defaults(): Promise<Binding[]> {
    try {
      return parseBindings((await vscode.workspace.openTextDocument(DEFAULTS)).getText());
    } catch {
      return [];
    }
  }

  /** The other extensions' bindings, the ones that can outrank ours (`contributedBindings`). */
  extensions(): Binding[] {
    return contributedBindings(vscode.extensions.all.map((extension) => ({
      id: extension.id,
      isBuiltin: (extension.packageJSON as { isBuiltin?: boolean } | undefined)?.isBuiltin === true,
      contributes: (extension.packageJSON as { contributes?: unknown } | undefined)?.contributes,
    })), this.context.extension.id, process.platform);
  }

  /**
   * REQ-DIF-055: every binding — another extension's or the user's — that takes one of this
   * extension's keys where ours is active. One function, for the startup notice and for the welcome page's list
   * (REQ-SET-020). VS Code's own and its built-in extensions' bindings rank below ours and never take a key from us,
   * so they are not told (they were: four on a stock window, all harmless).
   */
  async conflicts(): Promise<Conflict[]> {
    return findConflicts(this.ours, [...this.extensions(), ...this.user()]);
  }

  /**
   * Record conflicts as told, so `announce` does not tell them again: the welcome page lists the
   * first start's conflicts itself (REQ-DIF-055, REQ-SET-020) and calls this with what it showed.
   */
  async remember(state: vscode.Memento, conflicts: readonly Conflict[]): Promise<void> {
    const seen = new Set(state.get<string[]>(ANNOUNCED, []));
    for (const conflict of conflicts) seen.add(conflictId(conflict));
    await state.update(ANNOUNCED, [...seen]);
  }

  /**
   * Announce, once each, the conflicts not announced before: the key, our command, and the
   * command that holds it, with an action opening Keyboard Shortcuts at that entry.
   */
  async announce(state: vscode.Memento): Promise<void> {
    const seen = new Set(state.get<string[]>(ANNOUNCED, []));
    const fresh = (await this.conflicts()).filter((conflict) => !seen.has(conflictId(conflict)));
    if (fresh.length === 0) return;
    await this.remember(state, fresh);
    const first = fresh[0] as Conflict;
    const text = fresh.length === 1
      ? vscode.l10n.t('{0} is bound to both {1} and {2}. Change either in Keyboard Shortcuts.',
        labelFor(first.ours.key), first.ours.command, first.other.command)
      : vscode.l10n.t('{0} of GongJuBao\'s keys are also bound elsewhere, starting with {1} ({2}). Change either in Keyboard Shortcuts.',
        fresh.length, labelFor(first.ours.key), first.other.command);
    const open = vscode.l10n.t('Open Keyboard Shortcuts');
    if (await safeWindow.showInformationMessage(text, open) === open) {
      await vscode.commands.executeCommand('workbench.action.openGlobalKeybindings', first.other.command);
    }
  }
}
