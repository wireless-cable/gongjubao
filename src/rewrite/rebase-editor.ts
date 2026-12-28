import * as vscode from 'vscode';
import { createNonce, inlineScript, webviewDocument, scriptPayload } from '../core/log/csp';
import { isTypedMessage } from '../core/log/protocol';
import {
  TODO_ACTIONS, REBASE_TITLE, REBASE_COLUMNS, START_REBASING, VIEW_GIT_COMMANDS, RESET_PLAN,
  buildTodo, moveRow, resetPlan, isDefaultPlan, isTodoAction, rewordOverridden,
  DISCARD_PLAN_PROMPT, DISCARD, CONTINUE_REBASING,
  CANCEL_REWORD_PROMPT, CANCEL_REWORD_TITLE, KEEP_EDITING,
  type TodoRow,
} from '../core/rewrite/todo';
import { safeWindow, shownMessage } from '../notify/messages';
import { askEither, PanelQuestions } from '../notify/question';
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
  /** Marks the answers of the panel's page. It stays the same when the page is drawn again. */
  private nonce = '';
  questions: PanelQuestions | undefined;
  private rows: TodoRow[] = [];
  private original: readonly TodoRow[] = [];
  private base = '';
  private messages = new Map<string, string>();
  private resolve: ((value: RebasePlan | undefined) => void) | undefined;
  private busy = false;

  constructor(private readonly context: vscode.ExtensionContext) {}

  /**
   * Show the editor and wait for the user to start or cancel.
   *
   * Resolves with the todo and the reworded messages, in todo order, or `undefined` if the
   * user backed out, or when the editor is open already.
   */
  async edit(rows: readonly TodoRow[], base: string): Promise<RebasePlan | undefined> {
    if (this.showOpen()) return undefined;
    this.busy = true;
    this.original = rows;
    this.base = base;
    try {
      return await this.show([...rows], new Map());
    } finally {
      this.busy = false;
    }
  }

  /** Brings the editor to the front when a plan is open in it: it holds one plan at a time, and another would leave the first without an answer. */
  showOpen(): boolean {
    if (this.busy) this.panel?.reveal();
    return this.busy;
  }

  private show(rows: TodoRow[], messages: Map<string, string>): Promise<RebasePlan | undefined> {
    this.rows = rows;
    this.messages = messages;

    const panel = vscode.window.createWebviewPanel(
      'gongjubao.rebaseEditor',
      `${REBASE_TITLE} — ${this.base}`,
      vscode.ViewColumn.Active,
      { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'out')] },
    );
    this.panel = panel;
    this.nonce = createNonce();
    const questions = new PanelQuestions(panel, this.nonce);
    this.questions = questions;

    return new Promise<RebasePlan | undefined>((resolve) => {
      this.resolve = resolve;
      panel.webview.onDidReceiveMessage((event) => { if (!questions.takes(event)) void this.handle(event); });
      // REQ-RWR-045: closing the panel is a cancellation like any other, and an edited plan
      // is confirmed before it is thrown away.
      panel.onDidDispose(() => { if (this.panel === panel) void this.cancelled(); });
      this.render();
    });
  }

  private render(): void {
    const panel = this.panel;
    if (!panel) return;
    // The page that runs now goes away: it cannot ask until the new one says that it runs.
    this.questions?.gone();
    const nonce = createNonce();
    // Every commit subject goes in as text, never as markup: the script (`src/webview/rebase.ts`) assigns
    // `textContent`, so a commit message containing `<script>` is a message. That is only half of it — the
    // payload is embedded *in* a script element, and `JSON.stringify` would have let a
    // subject containing `</script>` close it. `scriptPayload` is the other half.
    const payload = scriptPayload({
      nonce: this.nonce,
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
<script type="application/json" id="rebase-data">${payload}</script>
${inlineScript(nonce, pageFile(this.context.extensionUri, 'rebase.js'))}`);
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
        // so REQ-RWR-045's "confirm before discarding an edited plan" still applies. Asked over the page, which stays.
        if (this.edited && !(await this.discards())) return;
        this.finish(undefined);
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
    const { text, accepted } = await this.typeMessage(hash, value);
    // Also the text left with Escape: Keep Editing shows it again, and so does the plan when the tab is closed meanwhile.
    if (accepted || text !== value) this.messages.set(hash, text);
    if (!accepted) {
      // REQ-RWR-045's `Cancel Reword` / `Keep Editing`, but only when there is typed text to
      // lose. Asking about an untouched field would be a dialog with no content.
      if (this.messages.has(hash)) {
        const panel = this.panel;
        const picked = await askEither(this.questions, {
          message: CANCEL_REWORD_PROMPT, detail: CANCEL_REWORD_TITLE, page: { title: CANCEL_REWORD_TITLE, text: CANCEL_REWORD_PROMPT },
          buttons: [CANCEL_REWORD_TITLE], cancel: KEEP_EDITING, local: true, repository: null,
        });
        // The tab was closed meanwhile, which has a question of its own.
        if (this.panel !== panel) return;
        if (picked !== CANCEL_REWORD_TITLE) {
          await this.askForMessage(row);
          return;
        }
        this.messages.delete(hash);
      }
      // The row falls back to Pick: a reword with no message is not a plan git can run.
      const index = this.rows.findIndex((entry) => entry.hash === hash);
      if (index >= 0) this.rows[index] = { ...(this.rows[index] as TodoRow), action: 'pick' };
    }
  }

  /** `showInputBox` does not give the text that the user typed and left with Escape. */
  private typeMessage(hash: string, value: string): Promise<{ text: string; accepted: boolean }> {
    const box = vscode.window.createInputBox();
    box.title = vscode.l10n.t('Reword {0}', hash);
    box.prompt = shownMessage(vscode.l10n.t('The message this commit will carry.'));
    box.value = value;
    return new Promise((resolve) => {
      box.onDidAccept(() => {
        resolve({ text: box.value, accepted: true });
        box.hide();
      });
      box.onDidHide(() => {
        resolve({ text: box.value, accepted: false });
        box.dispose();
      });
      box.show();
    });
  }

  /** The edited message of each `reword` row, by hash; a row without one keeps git's. */
  private orderedMessages(): [string, string][] {
    return this.rows.flatMap((row): [string, string][] => {
      const edited = row.action === 'reword' && row.hash !== null ? this.messages.get(row.hash) : undefined;
      return edited === undefined ? [] : [[row.hash as string, edited]];
    });
  }

  private get edited(): boolean {
    return !isDefaultPlan(this.rows, this.original) || this.messages.size > 0;
  }

  /** REQ-RWR-045: a non-default plan is confirmed before it is discarded. */
  private async discards(): Promise<boolean> {
    return (await askEither(this.questions, { message: DISCARD_PLAN_PROMPT, buttons: [DISCARD], cancel: CONTINUE_REBASING, local: true, repository: null })) === DISCARD;
  }

  /** The tab was closed: the question is in the popup, and Continue Rebasing opens the plan again as it was. */
  private async cancelled(): Promise<void> {
    const resolve = this.resolve;
    if (resolve === undefined) return;
    this.resolve = undefined;
    this.panel = undefined;
    resolve(this.edited && !(await this.discards()) ? await this.show(this.rows, this.messages) : undefined);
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
