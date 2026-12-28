/**
 * The message for a read that the executor refused because it could not switch off the repository's programs. Most
 * callers take a failed read for an empty answer, so a view would be empty with no reason: this one place says it for
 * all of them. A notification comes on the first refusal, and a status-bar item names each folder until a read there works.
 */

import { existsSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import * as vscode from 'vscode';
import { UNTRUSTED_DRIVERS_UNKNOWN } from '../core/git/invocation';
import type { GitExecutor } from '../git/executor';
import { safeWindow } from './messages';

/** The folders that the tooltip names; the others are counted. */
const NAMED = 5;

export class RefusedReads implements vscode.Disposable {
  /** Left of the review mode (102) item. */
  private readonly item = vscode.window.createStatusBarItem('gongjubao.refusedReads', vscode.StatusBarAlignment.Left, 103);
  private readonly folders = new Set<string>();
  private readonly subscriptions: vscode.Disposable[];

  /** The status-bar item's text, null while it is hidden; read by a tier-2 test, which cannot see the bar. */
  statusText: string | null = null;
  tooltip = '';

  /** `readAgain`: the workspace is trusted now, and what the views hold was refused. */
  constructor(executor: Pick<GitExecutor, 'observe'>, readAgain: () => void) {
    this.item.name = vscode.l10n.t('Refused Git Reads');
    this.item.command = 'gongjubao.showConsole';
    this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    this.subscriptions = [
      this.item,
      executor.observe(({ cwd, args, exitCode, stderr }) => {
        if (stderr === UNTRUSTED_DRIVERS_UNKNOWN) this.refused(cwd);
        // The list of the programs works also where the read after it is refused.
        else if (exitCode === 0 && this.folders.size > 0 && !args.includes('--get-regexp') && this.folders.delete(cwd)) this.render();
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(({ removed }) => this.prune(removed.map(({ uri }) => uri))),
      vscode.workspace.onDidGrantWorkspaceTrust(() => {
        if (this.folders.size === 0) return;
        this.folders.clear();
        this.render();
        readAgain();
      }),
    ];
  }

  private refused(folder: string): void {
    // In a folder that is gone, git does not start: that is no refusal to tell.
    if (this.folders.has(folder) || !existsSync(folder)) return;
    const first = this.folders.size === 0;
    this.folders.add(folder);
    this.render();
    if (!first) return;
    const trust = vscode.l10n.t('Manage Workspace Trust');
    const reveal = vscode.l10n.t('Show Git Console');
    void safeWindow.showWarningMessage(this.reason(folder), trust, reveal).then((picked) => {
      if (picked === trust) void vscode.commands.executeCommand('workbench.trust.manage');
      if (picked === reveal) void vscode.commands.executeCommand('gongjubao.showConsole');
    });
  }

  /** Forgets each folder that is gone from the disk, or that only a `removed` workspace folder held. */
  prune(removed: readonly vscode.Uri[] = []): void {
    const within = (folder: string, uri: vscode.Uri) => {
      const path = relative(uri.fsPath, folder);
      return path === '' || (!path.startsWith('..') && !isAbsolute(path));
    };
    const before = this.folders.size;
    for (const folder of this.folders) {
      const left = removed.some((uri) => within(folder, uri)) && !(vscode.workspace.workspaceFolders ?? []).some(({ uri }) => within(folder, uri));
      if (left || !existsSync(folder)) this.folders.delete(folder);
    }
    if (this.folders.size !== before) this.render();
  }

  private reason(folders: string): string {
    return vscode.l10n.t('GongJuBao does not read {0}. The workspace or this repository is not trusted, and the programs that the repository configures could not be listed or switched off. The views can be empty.', folders);
  }

  private render(): void {
    if (this.folders.size === 0) {
      this.item.hide();
      this.statusText = null;
      return;
    }
    this.statusText = this.item.text = `$(warning) ${vscode.l10n.t('Git reads refused')}`;
    const names = [...this.folders].slice(0, NAMED).join(', ');
    const more = this.folders.size - NAMED;
    this.tooltip = this.item.tooltip = this.reason(more > 0 ? vscode.l10n.t('{0} and {1} more', names, more) : names);
    this.item.show();
  }

  dispose(): void {
    for (const each of this.subscriptions) each.dispose();
  }
}
