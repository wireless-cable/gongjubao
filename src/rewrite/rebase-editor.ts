import * as vscode from 'vscode';
import { createNonce, webviewDocument, scriptPayload } from '../core/log/csp';
import { isTypedMessage } from '../core/log/protocol';
import {
  TODO_ACTIONS, REBASE_TITLE, REBASE_COLUMNS, START_REBASING, VIEW_GIT_COMMANDS, RESET_PLAN,
  buildTodo, moveRow, resetPlan, isDefaultPlan, isTodoAction, rewordOverridden,
  DISCARD_PLAN_PROMPT, DISCARD, CONTINUE_REBASING,
  CANCEL_REWORD_PROMPT, CANCEL_REWORD_TITLE, KEEP_EDITING,
  type TodoRow,
} from '../core/rewrite/todo';
import { safeWindow } from '../notify/messages';
import { pageFile } from '../page-files';

/**
 * The interactive rebase editor (REQ-RWR-040…045).
 *
 * A webview rather than a QuickPick, because REQ-RWR-042 requires **drag** reordering and a
 * QuickPick cannot do it. The columns, the buttons and the dialog strings are the specification's,
 * verified in §14.5.
 *
 * The plan lives here, in the extension host, and the webview only reports gestures. That
 * keeps the bytes REQ-RWR-043 shows and the bytes the sequencer writes the *same object* —
 * a webview that owned the plan would be a second copy of it, and "matches byte for byte"
 * would then be a claim about two things rather than one.
 */
export class RebaseEditor {
  private panel: vscode.WebviewPanel | undefined;
  private rows: TodoRow[] = [];
  private original: readonly TodoRow[] = [];
  private messages = new Map<string, string>();
  private resolve: ((value: RebasePlan | undefined) => void) | undefined;

  constructor(private readonly context: vscode.ExtensionContext) {}

  /**
   * Show the editor and wait for the user to start or cancel.
   *
   * Resolves with the todo and the reworded messages, in todo order, or `undefined` if the
   * user backed out.
   */
  async edit(rows: readonly TodoRow[], base: string): Promise<RebasePlan | undefined> {
    this.rows = [...rows];
    this.original = rows;
    this.messages = new Map();

    const panel = vscode.window.createWebviewPanel(
      'gongjubao.rebaseEditor',
      `${REBASE_TITLE} — ${base}`,
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'out')] },
    );
    this.panel = panel;

    return new Promise<RebasePlan | undefined>((resolve) => {
      this.resolve = resolve;
      panel.webview.onDidReceiveMessage((event) => void this.handle(event));
      // REQ-RWR-045: closing the panel is a cancellation like any other, and an edited plan
      // is confirmed before it is thrown away.
      panel.onDidDispose(() => void this.cancelled());
      this.render();
    });
  }

  private render(): void {
    const panel = this.panel;
    if (!panel) return;
    const nonce = createNonce();
    // Every commit subject goes in as text, never as markup: the script assigns
    // `textContent`, so a commit message containing `<script>` is a message. That is only half of it — the
    // payload is embedded *in* a script element, and `JSON.stringify` would have let a
    // subject containing `</script>` close it. `scriptPayload` is the other half.
    const payload = scriptPayload({
      rows: this.rows.map((row) => ({
        action: row.action,
        hash: row.hash ?? row.ref ?? '',
        subject: row.rest.replace(/^#\s*/, ''),
        isRef: row.ref !== null,
        reworded: row.hash !== null && this.messages.has(row.hash),
      })),
      actions: TODO_ACTIONS.map((entry) => ({ id: entry.id, label: entry.label })),
      columns: REBASE_COLUMNS,
      buttons: { start: START_REBASING, view: VIEW_GIT_COMMANDS, reset: RESET_PLAN },
    });

    panel.webview.html = webviewDocument({ cspSource: panel.webview.cspSource, nonce, title: REBASE_TITLE, style: pageFile(this.context.extensionUri, 'webview.css') }, `<div id="rebase"></div>
<script nonce="${nonce}">
const vscodeApi = acquireVsCodeApi();
const data = ${payload};
const root = document.getElementById('rebase');

function post(type, payload) { vscodeApi.postMessage(Object.assign({ type }, payload)); }

const table = document.createElement('table');
table.className = 'rebase-plan';
const head = document.createElement('tr');
for (const column of data.columns) {
  const cell = document.createElement('th');
  cell.textContent = column;
  head.appendChild(cell);
}
table.appendChild(head);

data.rows.forEach((row, index) => {
  const tr = document.createElement('tr');
  tr.draggable = true;
  tr.tabIndex = 0;
  tr.dataset.index = String(index);
  if (row.isRef) tr.className = 'update-ref';

  const action = document.createElement('td');
  if (row.isRef) {
    action.textContent = 'Update Ref';
  } else {
    const select = document.createElement('select');
    for (const choice of data.actions) {
      if (choice.id === 'update-ref') continue;
      const option = document.createElement('option');
      option.value = choice.id;
      option.textContent = choice.label;
      if (choice.id === row.action) option.selected = true;
      select.appendChild(option);
    }
    select.addEventListener('change', () => post('action', { index: index, action: select.value }));
    action.appendChild(select);
  }
  tr.appendChild(action);

  const hash = document.createElement('td');
  hash.textContent = row.hash;
  hash.className = 'hash';
  tr.appendChild(hash);

  const subject = document.createElement('td');
  subject.textContent = row.subject + (row.reworded ? ' (edited)' : '');
  tr.appendChild(subject);

  tr.addEventListener('dragstart', (event) => {
    event.dataTransfer.setData('text/plain', String(index));
  });
  tr.addEventListener('dragover', (event) => event.preventDefault());
  tr.addEventListener('drop', (event) => {
    event.preventDefault();
    post('move', { from: Number(event.dataTransfer.getData('text/plain')), to: index });
  });
  // REQ-RWR-042: by keyboard as well as by drag. Alt is used because the bare arrows have
  // to keep moving the focus, which is how a keyboard user reaches the row to move.
  tr.addEventListener('keydown', (event) => {
    if (!event.altKey) return;
    if (event.key === 'ArrowUp') { event.preventDefault(); post('move', { from: index, to: index - 1 }); }
    if (event.key === 'ArrowDown') { event.preventDefault(); post('move', { from: index, to: index + 1 }); }
  });
  table.appendChild(tr);
});
root.appendChild(table);

const bar = document.createElement('div');
bar.className = 'rebase-actions';
for (const [type, label] of [['start', data.buttons.start], ['view', data.buttons.view], ['reset', data.buttons.reset]]) {
  const button = document.createElement('button');
  button.textContent = label;
  button.addEventListener('click', () => post(type, {}));
  bar.appendChild(button);
}
root.appendChild(bar);

// REQ-A11Y-002: focus lands on a sensible first element, and Escape leaves. Without this the
// panel opens with focus nowhere in particular, which for a keyboard user means tabbing in
// from the workbench before anything can be done.
//
// No type assertion here, and that is not a style choice: this script is a *string* in a
// TypeScript file, so nothing compiles it. A cast shipped verbatim to the browser, which
// stopped at the word "as" with a SyntaxError and ran none of the file; the panel then
// rendered an empty container and said nothing. tools/architecture.test.mjs parses every
// embedded script now. No backticks in this comment either, for the reason stated above it.
const firstFocusable = table.querySelector('tr[tabindex]');
if (firstFocusable) firstFocusable.focus();

// REQ-A11Y-002: Escape dismisses the innermost transient surface. Focus is not trapped —
// nothing here intercepts Tab — so Escape is the way out rather than the only way out.
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    post('escape', {});
  }
});
</script>`);
  }

  private async handle(raw: unknown): Promise<void> {
    // REQ-ARC-031: a message is data from a page, not a call from a colleague.
    if (!isTypedMessage(raw)) return;
    const event = raw as { type: string; index?: number; action?: string; from?: number; to?: number };
    switch (event.type) {
      case 'action': {
        const index = event.index ?? -1;
        const row = this.rows[index];
        if (!row) return;
        // Checked, not cast. This was `event.action as TodoAction`, and `buildTodo` wrote an
        // unrecognised verb straight through into the todo — which git executes, `exec`
        // included. The CSP is what made it unreachable rather than exploitable; a message
        // handler that trusts its own panel is a promise about a page, not a boundary.
        if (!isTodoAction(event.action)) return;
        const action = event.action;
        this.rows[index] = { ...row, action };
        // REQ-RWR-045: a reword needs its message now, because git will ask for it while the
        // rebase is running and there is nobody to answer then.
        if (action === 'reword' && row.hash !== null) await this.askForMessage(row);
        this.render();
        return;
      }
      case 'move':
        this.rows = moveRow(this.rows, event.from ?? -1, event.to ?? -1);
        this.render();
        return;
      case 'reset':
        // REQ-RWR-044: every row back to Pick, in the original order.
        this.rows = resetPlan(this.original);
        this.messages.clear();
        this.render();
        return;
      case 'view':
        await this.showTodo();
        return;
      case 'start': {
        const lost = rewordOverridden(this.rows);
        if (lost !== null) {
          void safeWindow.showWarningMessage(vscode.l10n.t('The new message of {0} would be replaced by the amend! commit folded into it (fixup -C or -c). Set that row to Fixup, or {0} back to Pick.', lost));
          return;
        }
        this.finish({ todo: buildTodo(this.rows), messages: this.orderedMessages() });
        return;
      }
      case 'escape':
        // REQ-A11Y-002: Escape leaves, through the same disposal path as closing the tab —
        // so REQ-RWR-045's "confirm before discarding an edited plan" still applies.
        this.panel?.dispose();
        return;
      default:
        return;
    }
  }

  /** REQ-RWR-043: the exact bytes, read-only, before anything runs. */
  private async showTodo(): Promise<void> {
    const document = await vscode.workspace.openTextDocument({
      content: buildTodo(this.rows),
      language: 'git-rebase',
    });
    await vscode.window.showTextDocument(document, { preview: true, viewColumn: vscode.ViewColumn.Beside });
  }

  private async askForMessage(row: TodoRow): Promise<void> {
    const hash = row.hash as string;
    const value = this.messages.get(hash) ?? row.rest.replace(/^#\s*/, '');
    const edited = await vscode.window.showInputBox({
      title: vscode.l10n.t('Reword {0}', hash),
      value,
      prompt: vscode.l10n.t('The message this commit will carry.'),
    });
    if (edited === undefined) {
      // REQ-RWR-045's `Cancel Reword` / `Keep Editing`, but only when there is typed text to
      // lose. Asking about an untouched field would be a dialog with no content.
      if (this.messages.has(hash)) {
        const picked = await safeWindow.showWarningMessage(
          CANCEL_REWORD_PROMPT, { modal: true, detail: CANCEL_REWORD_TITLE }, KEEP_EDITING,
        );
        if (picked === KEEP_EDITING) {
          await this.askForMessage(row);
          return;
        }
        this.messages.delete(hash);
      }
      // The row falls back to Pick: a reword with no message is not a plan git can run.
      const index = this.rows.findIndex((entry) => entry.hash === hash);
      if (index >= 0) this.rows[index] = { ...(this.rows[index] as TodoRow), action: 'pick' };
      return;
    }
    this.messages.set(hash, edited);
  }

  /** The edited message of each `reword` row, by hash; a row without one keeps git's. */
  private orderedMessages(): [string, string][] {
    return this.rows.flatMap((row): [string, string][] => {
      const edited = row.action === 'reword' && row.hash !== null ? this.messages.get(row.hash) : undefined;
      return edited === undefined ? [] : [[row.hash as string, edited]];
    });
  }

  /** REQ-RWR-045: a non-default plan is confirmed before it is discarded. */
  private async cancelled(): Promise<void> {
    if (this.resolve === undefined) return;
    if (isDefaultPlan(this.rows, this.original) && this.messages.size === 0) {
      this.finish(undefined);
      return;
    }
    const picked = await safeWindow.showWarningMessage(
      DISCARD_PLAN_PROMPT, { modal: true }, DISCARD, CONTINUE_REBASING,
    );
    if (picked === CONTINUE_REBASING) {
      // Reopening is the only way back: the panel is already gone by the time this resolves.
      const rows = this.rows;
      const plan = await this.edit(this.original, '');
      this.rows = rows;
      this.finish(plan);
      return;
    }
    this.finish(undefined);
  }

  private finish(plan: RebasePlan | undefined): void {
    const resolve = this.resolve;
    this.resolve = undefined;
    this.panel?.dispose();
    this.panel = undefined;
    resolve?.(plan);
  }
}

interface RebasePlan {
  /** The exact bytes for `git-rebase-todo` (REQ-RWR-043). */
  readonly todo: string;
  /** Reworded messages, by the hash of their `reword` row. */
  readonly messages: readonly (readonly [string, string])[];
}
