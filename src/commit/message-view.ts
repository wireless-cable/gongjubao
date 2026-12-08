import * as vscode from 'vscode';
import { createNonce, webviewDocument, scriptPayload, inlineScript } from '../core/log/csp';
import { subjectOf } from '../core/commit/message';
import type { CommitMessageEditor } from './message-editor';
import type { CommitMessageGenerator } from './generate';
import { pageFile } from '../page-files';

/** What the page may send (REQ-ARC-031: checked against this set, never interpolated). */
type FromPage =
  | { type: 'ready' }
  | { type: 'edit'; text: string; seq?: number }
  | { type: 'commit'; then?: 'push' | 'forcePush' }
  | { type: 'generate' }
  | { type: 'cancel' }
  | { type: 'selectModel' }
  | { type: 'showLog' }
  | { type: 'defaultPrompt' }
  | { type: 'amend' }
  | { type: 'signOff' }
  | { type: 'history'; step: 'older' | 'newer' };

function isFromPage(raw: unknown): raw is FromPage {
  if (typeof raw !== 'object' || raw === null) return false;
  const message = raw as { type?: unknown; text?: unknown; seq?: unknown };
  switch (message.type) {
    case 'ready': case 'amend': case 'signOff': case 'generate': case 'cancel': case 'selectModel': case 'showLog': case 'defaultPrompt': return true;
    case 'commit': {
      const then = (raw as { then?: unknown }).then;
      return then === undefined || then === 'push' || then === 'forcePush';
    }
    case 'edit': return typeof message.text === 'string' && (message.seq === undefined || typeof message.seq === 'number');
    case 'history': return (raw as { step?: unknown }).step === 'older' || (raw as { step?: unknown }).step === 'newer';
    default: return false;
  }
}

/**
 * REQ-CMT-084: the message view, between Changes and History.
 *
 * A second face of `CommitMessageEditor`'s one message: what is typed here is the draft, or the
 * tab's document while the tab is open, and the tab's edits, Amend, Sign-off and a commit come
 * back here. Amend and Sign-off are checkboxes that run the same toggles as their commands, so the
 * two never disagree. The text lives in the extension, not the page, so a reload or a collapse
 * loses nothing. VS Code lets any view be collapsed; this one opens expanded and is not reopened
 * against the user.
 */
export class MessageView implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewId = 'gongjubao.message';
  private view: vscode.WebviewView | undefined;
  /** The page's last edit this side has taken, echoed so the page never takes back older text. */
  private seq = 0;
  /** Tier 2: what was posted to the page, in order (the page's own view of it is out of reach). */
  readonly posted: unknown[] = [];
  private readonly subscriptions: vscode.Disposable[] = [];
  /** The page's messages, one at a time: two edits applied at once race on the tab's document. */
  private queue: Promise<void> = Promise.resolve();
  /** REQ-TW-020: the view is one of the Commit half's, so it reports its visibility as History does. */
  private readonly visibility = new vscode.EventEmitter<boolean>();
  readonly onDidChangeVisibility = this.visibility.event;
  get visible(): boolean {
    return this.view?.visible ?? false;
  }

  /** A run of Generate, while it lasts; the text it replaces, put back by Cancel. */
  private generating: { cancel: vscode.CancellationTokenSource; before: string } | undefined;
  /** The last Generate's failure, shown under the field until the next run or edit. */
  private generateError: string | null = null;
  /** Whether any chat model is offered, read again when VS Code's list changes. */
  private modelsOffered = false;

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly message: CommitMessageEditor,
    /** Public for tier 2, which hands in its own model source. */
    readonly generator?: CommitMessageGenerator,
    /** The branch Commit goes to when it is protected (the force item is off there), else null. */
    private readonly protectedBranch: () => string | null = () => null,
    onRepositoryChange?: vscode.Event<unknown>,
  ) {
    this.subscriptions.push(message.onDidChange(() => this.publish()));
    if (onRepositoryChange) this.subscriptions.push(onRepositoryChange(() => this.publish()));
    if (generator) {
      this.subscriptions.push(generator.models.onDidChange(() => void this.readModels()));
      void this.readModels();
    }
  }

  /** Tier 2 swaps the model source in, then reads it again. */
  async readModels(): Promise<void> {
    this.modelsOffered = (await this.generator?.usable().then((models) => models.length > 0, () => false)) ?? false;
    this.publish();
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    view.webview.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, 'out')] };
    view.webview.html = this.html(view.webview);
    view.webview.onDidReceiveMessage((raw: unknown) => {
      if (!isFromPage(raw)) {
        console.warn('gongjubao: discarded an unrecognised message view message');
        return;
      }
      // Cancel is not queued: the run it stops is the message in front of it.
      if (raw.type === 'cancel') {
        void this.receive(raw);
        return;
      }
      this.queue = this.queue.then(() => this.receive(raw)).catch((error: unknown) => console.warn('gongjubao: message view', error));
    });
    view.onDidChangeVisibility(() => this.visibility.fire(view.visible));
    view.onDidDispose(() => {
      if (this.view === view) this.view = undefined;
      this.visibility.fire(false);
    });
    this.visibility.fire(view.visible);
    void this.message.prime();
  }

  /** The page's messages; public for tier 2, which cannot type into a webview. */
  async receive(message: FromPage): Promise<void> {
    switch (message.type) {
      case 'ready':
        await this.message.prime();
        this.publish();
        return;
      case 'edit':
        if (message.seq !== undefined) this.seq = message.seq;
        if (this.generating) return;
        this.generateError = null;
        await this.message.setText(message.text);
        this.publish();
        return;
      case 'commit':
        // The main part is always plain Commit; push only from its menu.
        if (this.generating) return;
        // REQ-RWR-005: while a Modify waits, the button is its Amend, and nothing pushes.
        if (this.message.modifyingState) {
          await vscode.commands.executeCommand('gongjubao.commit');
          return;
        }
        await vscode.commands.executeCommand(message.then === 'push' ? 'gongjubao.commitAndPush'
          : message.then === 'forcePush' ? 'gongjubao.commitAndForcePush' : 'gongjubao.commit');
        return;
      case 'generate':
        await this.generate();
        return;
      case 'cancel':
        this.generating?.cancel.cancel();
        return;
      case 'selectModel':
        await vscode.commands.executeCommand('gongjubao.selectCommitMessageModel');
        return;
      case 'showLog':
        this.generator?.showLog();
        return;
      case 'defaultPrompt':
        // The instruction is a setting; its editor has the reset, and empty is the built-in one.
        await vscode.commands.executeCommand('workbench.action.openSettings', '@id:gongjubao.commitMessagePrompt');
        return;
      case 'amend':
        await this.message.toggleAmend();
        return;
      case 'signOff':
        await this.message.toggleSignOff();
        return;
      case 'history':
        await this.message.step(message.step);
        return;
    }
  }

  /**
   * REQ-CMT-048: write the message with the chosen model, streamed to the page; the earlier text
   * comes back on Cancel or a failure. Also the command's, with the view closed (the text is set the same way).
   */
  async generate(): Promise<void> {
    if (!this.generator || this.generating) return;
    const run = { cancel: new vscode.CancellationTokenSource(), before: this.message.text };
    this.generating = run;
    this.generateError = null;
    this.publish();
    try {
      // Choosing the model is inside the run, so its failure is said under the field too, not
      // dropped at the queue's console.warn; a dismissed pick is no failure and says nothing.
      const model = await this.generator.model();
      if (!model) {
        await this.readModels();
        return;
      }
      const { text, outcome } = await this.generator.generate(model, this.message.amendState.enabled,
        (part) => this.post({ type: 'generating', text: part }), run.cancel.token);
      if (run.cancel.token.isCancellationRequested) {
        this.post({ type: 'generated', text: run.before, replace: false });
        return;
      }
      // An answer with nothing left once cleaned emptied the field without a word. What
      // came instead is told apart, and every run's line is in the Output channel that Show Log opens.
      if (text === '') {
        this.post({ type: 'generated', text: run.before, replace: false });
        this.generateError = outcome === 'reasoned'
          ? vscode.l10n.t('{0} only reasoned and gave no message. Try again, or select another model. Show Log has the model\'s reply.', model.name)
          : outcome === 'nothing'
            ? vscode.l10n.t('{0} sent nothing back, not even token usage. Try again, or select another model. Show Log has the model\'s reply.', model.name)
            : vscode.l10n.t('{0} gave no message text. Try again, or select another model. Show Log has the model\'s reply.', model.name);
        return;
      }
      // The page replaces its text as an edit of its own, so Ctrl+Z there gives the earlier text back.
      this.post({ type: 'generated', text, replace: true });
      await this.message.setText(text);
    } catch (error) {
      this.post({ type: 'generated', text: run.before, replace: false });
      if (!run.cancel.token.isCancellationRequested) {
        this.generateError = vscode.l10n.t('Could not generate the commit message: {0}', error instanceof Error ? error.message : String(error));
      }
    } finally {
      run.cancel.dispose();
      this.generating = undefined;
      this.publish();
    }
  }

  private generateState(): { offered: boolean; running: boolean; tip: string; error: string | null } {
    const offered = this.generator !== undefined && this.modelsOffered;
    const scope = this.generator?.scope() === 'staged'
      ? vscode.l10n.t('Reads staged changes')
      : vscode.l10n.t('Reads all changes, nothing is staged');
    return {
      offered,
      running: this.generating !== undefined,
      tip: offered
        ? vscode.l10n.t('Generate Commit Message ({0})', scope)
        // The button stays, off, and says why.
        : vscode.l10n.t('Generate Commit Message: no language model is available. Install an extension that provides one, such as GitHub Copilot.'),
      error: this.generateError,
    };
  }

  private state() {
    const text = this.message.text;
    const branch = this.protectedBranch();
    return {
      type: 'state' as const,
      text,
      seq: this.seq,
      amend: this.message.amendState.enabled,
      // REQ-RWR-005: Amend locked on, the button reads Amend, no Commit and Push menu.
      modifying: this.message.modifyingState,
      signedOff: this.message.signedOff,
      subjectLength: subjectOf(text).length,
      generate: this.generateState(),
      // REQ-SYN-033: no force push to a protected branch, so the item is off and says why.
      forceOff: branch === null ? null : vscode.l10n.t('{0} is a protected branch; it is not force pushed.', branch),
    };
  }

  private post(message: unknown): void {
    this.posted.push(message);
    if (this.posted.length > 200) this.posted.splice(0, this.posted.length - 200);
    void this.view?.webview.postMessage(message);
  }

  private publish(): void {
    this.post(this.state());
  }

  private html(webview: vscode.Webview): string {
    const nonce = createNonce();
    const payload = scriptPayload({
      labels: {
        field: vscode.l10n.t('Commit message'),
        commit: vscode.l10n.t('Commit'),
        more: vscode.l10n.t('More Commit Actions'),
        push: vscode.l10n.t('Commit and Push'),
        forcePush: vscode.l10n.t('Commit and Force Push (with Lease)…'),
        amend: vscode.l10n.t('Amend'),
        signOff: vscode.l10n.t('Sign-off'),
        length: vscode.l10n.t('Subject length'),
        cancel: vscode.l10n.t('Cancel (Escape)'),
        generating: vscode.l10n.t('Generating…'),
        retry: vscode.l10n.t('Retry'),
        selectModel: vscode.l10n.t('Select Commit Message Model…'),
        showLog: vscode.l10n.t('Show Log'),
        generateMore: vscode.l10n.t('More Generate Actions'),
        menuModel: vscode.l10n.t('Select Model…'),
        menuPrompt: vscode.l10n.t('Default Prompt…'),
        commitMenu: vscode.l10n.t('More commit actions'),
        generateMenu: vscode.l10n.t('Generate options'),
      },
      // The codicons as src/webview/icons.ts draws them (16 px strokes); sparkle is new (DESIGN.md 7.2).
      icons: {
        sparkle: ['M7 2l1.3 3.7L12 7l-3.7 1.3L7 12 5.7 8.3 2 7l3.7-1.3z', 'M12.5 10.5l.5 1.5 1.5.5-1.5.5-.5 1.5-.5-1.5-1.5-.5 1.5-.5z'],
        close: ['M4 4l8 8M12 4l-8 8'],
        caret: ['M4 6l4 4 4-4'],
      },
    });
    // The page is src/webview/message.ts (its own bundle, for the shared menu). Every value goes in as a
    // property or `textContent`, never as markup: the message can hold anything, `<script>` included (`scriptPayload`
    // keeps `</script>` from closing the element).
    return webviewDocument({ cspSource: webview.cspSource, nonce, title: vscode.l10n.t('Message'), style: pageFile(this.extensionUri, 'message.css') }, `<div class="msg" id="msg"></div>
<script type="application/json" id="message-data">${payload}</script>
${inlineScript(nonce, pageFile(this.extensionUri, 'message.js'))}`);
  }

  dispose(): void {
    this.visibility.dispose();
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
  }
}
