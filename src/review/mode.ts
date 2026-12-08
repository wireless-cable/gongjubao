/**
 * Review mode's quick switch: the command Set Review Mode… and a status-bar item that
 * shows the level while review mode is on. The setting is machine scope; it is written to the user
 * settings (`ConfigurationTarget.Global`), where a machine setting lives.
 */

import * as vscode from 'vscode';
import { read } from '../settings';
import { localise } from '../l10n';
import { reviewLevelOf, reviewModeChoices, reviewModeStatus, type ReviewLevel } from '../core/review/scope';
import { REVIEW_SETTING } from './panel';

export const SET_REVIEW_MODE = 'gongjubao.setReviewMode';

export class ReviewModeSwitch implements vscode.Disposable {
  /** Left of the branch (100) and the operation (101) items. */
  private readonly item = vscode.window.createStatusBarItem('gongjubao.reviewMode', vscode.StatusBarAlignment.Left, 102);
  private readonly subscriptions: vscode.Disposable[];

  constructor() {
    this.item.name = vscode.l10n.t('Review Mode');
    this.item.command = SET_REVIEW_MODE;
    this.subscriptions = [
      this.item,
      vscode.commands.registerCommand('gongjubao.setReviewMode', () => this.choose()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(`gongjubao.${REVIEW_SETTING}`)) this.render();
      }),
    ];
    this.render();
  }

  /** The status-bar item's text, null while it is hidden; read by a tier-2 test, which cannot see the bar. */
  statusText: string | null = null;

  private level(): ReviewLevel {
    return reviewLevelOf(read<unknown>(REVIEW_SETTING));
  }

  private render(): void {
    const status = reviewModeStatus(this.level());
    if (!status) {
      this.item.hide();
      this.statusText = null;
      return;
    }
    this.item.text = localise(status.text);
    this.statusText = this.item.text;
    this.item.tooltip = localise(status.tooltip);
    this.item.show();
  }

  /** The pick of None, Some and All, the current one marked; the choice goes to the user settings. */
  private async choose(): Promise<void> {
    const current = this.level();
    const items = reviewModeChoices(current).map((choice) => ({
      label: localise(choice.label),
      detail: localise(choice.detail),
      ...(choice.current ? { description: vscode.l10n.t('Current') } : {}),
      level: choice.level,
    }));
    const chosen = await vscode.window.showQuickPick(items, {
      title: vscode.l10n.t('Set Review Mode'),
      placeHolder: vscode.l10n.t('Select which git commands are shown on a page before they run'),
    });
    if (!chosen || chosen.level === current) return;
    await vscode.workspace.getConfiguration('gongjubao').update(REVIEW_SETTING, chosen.level, vscode.ConfigurationTarget.Global);
  }

  dispose(): void {
    for (const each of this.subscriptions) each.dispose();
  }
}
