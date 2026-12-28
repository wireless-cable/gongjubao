/**
 * REQ-BRN-025's page: local changes in the way of a branch switch, one choice per file.
 *
 * The modal's **Show Files (N)…** opens it. The page holds no argv and no path it could send back: it
 * gets text (`SwitchPageView`) and answers with a file's index and a choice, keyed by this load's
 * nonce. The host keeps the choices, rebuilds the commands from them on every change (so what the
 * page shows is what Apply runs), asks `confirm` before an Apply with any Force file (its Cancel
 * keeps the page and every choice), and resolves with the choices or `cancel`. Closing the tab is
 * Cancel, as the review page's is.
 */

import * as vscode from 'vscode';
import { createNonce, webviewDocument, scriptPayload, inlineScript } from '../core/log/csp';
import {
  canChoose, isFromSwitchPage, type ChangedFile, type SwitchChoice, type SwitchDiffView, type SwitchPageView, type ToSwitchPage,
} from '../core/branches/switch-page';
import { pageFile } from '../page-files';
import type { Asking } from '../core/question';
import { PanelQuestions } from '../notify/question';

export interface SwitchPageInput {
  readonly title: string;
  readonly files: readonly ChangedFile[];
  /** Ignored files the target tracks: rows without a choice, at the indices past `files` (`pageGroups`). */
  readonly ignored: readonly string[];
  readonly choices: readonly SwitchChoice[];
  /** The page's view for `choices`: the commands, the tally and the words. */
  readonly view: (choices: readonly SwitchChoice[]) => Omit<SwitchPageView, 'choices'>;
  /** The file's diff, the target's version against your copy; an index past `files` is an ignored row's. */
  readonly diff: (index: number) => Promise<SwitchDiffView>;
  readonly openInEditor: (index: number) => Promise<void>;
  /** Asked over this page on Apply when a file is on Force; false keeps the page open with every choice. */
  readonly confirm: (choices: readonly SwitchChoice[], page: Asking) => Promise<boolean>;
  readonly copy: (choices: readonly SwitchChoice[]) => Promise<void>;
}

export type SwitchPageAnswer = { readonly choices: readonly SwitchChoice[] } | 'cancel';

export class SwitchPage {
  constructor(private readonly context: vscode.ExtensionContext, private readonly output: { warn(text: string): void }) {}

  /** A test seam: tier 2 answers the page here, as IT-RVW's do the review page's (REQ-TST-054). */
  open(input: SwitchPageInput): Promise<SwitchPageAnswer> {
    return new Promise((resolve) => {
      const scriptNonce = createNonce();
      const nonce = createNonce();
      let choices = [...input.choices];
      let settled = false;
      let asking = false;
      const panel = vscode.window.createWebviewPanel('gongjubao.switchPage', input.title, vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'out')] });
      const questions = new PanelQuestions(panel, nonce);
      const finish = (answer: SwitchPageAnswer) => {
        if (settled) return;
        settled = true;
        resolve(answer);
        panel.dispose();
      };
      panel.onDidDispose(() => finish('cancel'));
      const view = (): SwitchPageView => ({ ...input.view(choices), choices });
      const post = (message: ToSwitchPage) => void panel.webview.postMessage(message);

      panel.webview.onDidReceiveMessage(async (raw: unknown) => {
        if (questions.takes(raw)) return;
        if (!isFromSwitchPage(raw) || raw.nonce !== nonce) {
          this.output.warn('Switch page: refused a message this page did not send.');
          return;
        }
        try {
          switch (raw.kind) {
            case 'choose': {
              const file = input.files[raw.index];
              if (file && canChoose(file, raw.choice)) choices[raw.index] = raw.choice;
              post({ kind: 'view', view: view() });
              return;
            }
            case 'select':
              if (raw.index < input.files.length + input.ignored.length) post({ kind: 'diff', diff: await input.diff(raw.index) });
              return;
            case 'openInEditor':
              if (raw.index < input.files.length + input.ignored.length) await input.openInEditor(raw.index);
              return;
            case 'copy':
              await input.copy(choices);
              return;
            case 'cancel':
              finish('cancel');
              return;
            case 'apply': {
              if (asking) return;
              asking = true;
              // As they are now: the page can send another choice while the question is open.
              const asked = [...choices];
              try {
                if (asked.includes('force') && !(await input.confirm(asked, questions))) {
                  post({ kind: 'idle' });
                  return;
                }
              } finally {
                asking = false;
              }
              finish({ choices: asked });
              return;
            }
          }
        } catch (error) {
          this.output.warn(`Switch page: ${String(error)}`);
          post({ kind: 'idle' });
        }
      });

      const file = (name: string) => pageFile(this.context.extensionUri, name);
      panel.webview.html = webviewDocument({ cspSource: panel.webview.cspSource, nonce: scriptNonce, title: input.title, style: file('switch-page.css'), viewport: true },
        `<script type="application/json" id="switch-data">${scriptPayload({ view: view(), nonce })}</script>
${inlineScript(scriptNonce, file('switch-page.js'))}`);
    });
  }
}
