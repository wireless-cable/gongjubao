import * as vscode from 'vscode';
import { withoutEndLines } from '../core/git/delimited';
import { debounce, type Debounced } from '../core/repository/debounce';
import {
  stripComments, toggledSignOff, withoutSignOffs, hasSignOff,
  adviseMessage, IDENT_ARGS, parseIdent, DEFAULT_SUBJECT_LENGTH, type Identity,
} from '../core/commit/message';
import {
  NOT_AMENDING, enableAmend, disableAmend, messageFor, amendWarning, type AmendState,
} from '../core/commit/amend';
import { localise } from '../l10n';
import { signingStatus, SIGNING_KEYS } from '../core/commit/signing';
import { historyArgs, parseHistory, dedupe, rememberTyped, stepTyped } from '../core/commit/history';
import { publishedCheck, commentMarker, refuseWhenUntrusted } from '../git/operations';
import type { Repository, RepositoryManager } from '../repository/manager';
import { TEMPLATE_QUERY, TEMPLATE_UNSUPPORTED, parseScopedValue, templateSource, templateQueryFailure } from '../core/commit/template';
import { containedOnDisk } from '../git/working-tree';
import { safeWindow } from '../notify/messages';

/**
 * The commit message (REQ-CMT-040…047, and REQ-CMT-001's message half).
 *
 * A real `TextDocument` with the `git-commit` language id, so the platform's spell
 * checking, the subject ruler and any user-installed linter all apply without this
 * extension reimplementing them (REQ-CMT-043). `SourceControlInputBox.validateInput` is
 * a proposed API, so guidance lives here as advice rather than as a gate (REQ-CMT-042).
 *
 * The draft is kept in workspace storage per repository, which is what makes it survive
 * a window reload (REQ-CMT-001).
 */
const DRAFT_KEY = 'gongjubao.commitDraft';
/** The messages typed in the box, per repository. */
const TYPED_KEY = 'gongjubao.typedMessages';

/**
 * Where the message lives on disk.
 *
 * Inside the git directory, so it is never a change the user could commit and never
 * reaches the working-tree watcher (REQ-GIT-014). Not git's own `COMMIT_EDITMSG`: git
 * rewrites that during a commit, and the editor would refill itself with the message that
 * had just been used.
 *
 * A file rather than an untitled document because an untitled document is one VS Code
 * asks the user to save when it closes — a question with no correct answer. The document is saved as it is typed, so it is
 * never dirty and the prompt never arises.
 */
const MESSAGE_FILE = 'gongjubao/COMMIT_EDITMSG';

/** Long enough not to write on every keystroke, short enough to survive a crash. */
const SAVE_DEBOUNCE = { wait: 400, maxWait: 2_000 };

export class CommitMessageEditor implements vscode.Disposable {
  private amend: AmendState = NOT_AMENDING;
  private document: vscode.TextDocument | undefined;
  /** REQ-GIT-054: the repository's comment marker, read when the editor opens. */
  private commentString = '#';
  private readonly subscriptions: vscode.Disposable[] = [];
  /** The identity read on open or by the last Sign Off, for `signedOff`. */
  private signer: Identity | null = null;
  /** Told when sign-off or amend may have changed: the adapter publishes their context keys. */
  onState: () => void = () => {};
  /** REQ-CMT-084: the message, amend or sign-off changed, from any side (the view, the tab, a command). */
  private readonly changes = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changes.event;
  /** Whether the comment marker and the identity have been read for the message view (`prime`). */
  private primed = false;
  private readonly save: Debounced = debounce(() => {
    // This save runs the user's save participants, so the manifest turns off, for `git-commit`,
    // the ones that rewrite text (`configurationDefaults`): trimming trailing whitespace took the
    // space just typed and glued the next word on. git's `--cleanup=strip` does that
    // tidying when the commit is made.
    void this.saveDocument();
  }, SAVE_DEBOUNCE);

  /** This editor's saves of the message, one after the other; settled when none is in flight. */
  private saving: Promise<void> = Promise.resolve();

  /**
   * The message saved when dirty, after this editor's save of it still running. A save started while
   * another one of the same document runs (this editor's, Ctrl+S, `files.autoSave`) makes VS Code cancel
   * the running one but not its write; a save started that way before the message was emptied left the
   * emptied document called clean while the file kept the message, and the next reload put the message
   * back for the next Commit to take with nothing typed. So the message is saved only after an edit,
   * whose text any save running then writes or is followed by.
   */
  private saveDocument(): Promise<void> {
    // A save queued and not started yet saves the text as it is when it starts, so it serves this call too:
    // behind a save that hangs, the queue holds one save, not one per debounced save.
    if (this.queuedSave) return this.queuedSave;
    const run = this.saving.then(async () => {
      this.queuedSave = undefined;
      if (this.document?.isDirty) await this.document.save();
    });
    this.queuedSave = run;
    this.saving = run.catch(() => undefined);
    return run;
  }

  /** The saves of the message VS Code has reported, whoever started them. */
  private saves = 0;

  /**
   * Whether VS Code holds no unsaved text in the document, asked of VS Code itself: a save does nothing there
   * when the document is clean. `isDirty` alone does not say so. When a save ends, the extension host calls the
   * document clean until its next change, also when keys typed while the save was writing are not saved yet. The
   * file written then, beneath a dirty document, made VS Code refuse each later save as newer on disk.
   * Such typing is saved by this call; its save event starts the repair and the refused edit's retry again.
   */
  private async cleanInVsCode(document: Pick<vscode.TextDocument, 'isClosed' | 'isDirty' | 'save'>): Promise<boolean> {
    if (document.isClosed || document.isDirty) return false;
    const saves = this.saves;
    return await document.save() && this.saves === saves && !document.isClosed && !document.isDirty;
  }

  /** The save `saveDocument` queued that has not started yet. */
  private queuedSave: Promise<void> | undefined;

  constructor(
    private readonly repositories: RepositoryManager,
    private readonly storage: vscode.Memento,
    /** REQ-CI-003: where a feature this git cannot carry says so. */
    private readonly output?: { warn(message: string): void },
  ) {
    this.subscriptions.push(
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('gongjubao.signOffCommits')) this.changed();
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document !== this.document) return;
        // Text typed in the tab (or read from disk) is newer than an edit the document refused: it wins, and the
        // refused text is not put back over it. A change without content changes is only the dirty state.
        if (event.contentChanges.length > 0) this.unapplied = undefined;
        void this.saveDraft(event.document.getText());
        this.changed();
        // Keeps the document clean, so closing it never asks to save.
        this.save.trigger();
      }),
      vscode.workspace.onDidSaveTextDocument((document) => {
        if (document !== this.document) return;
        this.saves += 1;
        void this.matchFile(document);
        this.retryUnapplied();
      }),
    );
  }

  private get repository(): Repository | undefined {
    return this.repositories.all[0];
  }

  private draftKey(repository: Repository): string {
    return `${DRAFT_KEY}:${repository.root}`;
  }

  private async saveDraft(text: string): Promise<void> {
    const repository = this.repository;
    if (repository) await this.storage.update(this.draftKey(repository), text);
    this.changes.fire();
  }

  private changed(): void {
    this.onState();
    this.changes.fire();
  }

  /**
   * Whether the message's document is shown in a tab: the only time it is edited. The
   * document outlives its tab (VS Code keeps the model), and VS Code opens every dirty file that has
   * no editor 800 ms after it turns dirty (its TextFileEditorTracker): an edit from the view, Amend or
   * Sign-off left it dirty until the debounced save, and typing on in the view opened the tab.
   */
  private get inTab(): boolean {
    const uri = this.document && !this.document.isClosed ? this.document.uri.toString() : undefined;
    return uri !== undefined && vscode.window.tabGroups.all.some((group) => group.tabs.some(
      (tab) => tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === uri));
  }

  /**
   * REQ-CMT-084: the message as it stands, wherever it is edited: the tab's document while the tab is
   * open, the draft otherwise. The message view and Commit read this one text.
   */
  get text(): string {
    if (this.document && this.inTab) return this.unapplied ?? this.document.getText();
    const repository = this.repository;
    return repository ? this.loadDraft(repository) : '';
  }

  /**
   * REQ-CMT-084: the message view's edit; the tab, when open, takes it too. Not saved here: the
   * document's change listener saves the draft and the file on the same debounce as typing in the
   * tab, so a keystroke in the view never runs the save participants on its own.
   */
  async setText(text: string): Promise<void> {
    if (text === this.text) return;
    if (!this.inTab) {
      await this.saveDraft(text);
      return;
    }
    await this.edit(text);
  }

  /**
   * REQ-CMT-084: what `open` reads for the tab, read for the message view without opening one:
   * the comment marker (what Commit strips) and the identity (which sign-off the box shows).
   */
  async prime(): Promise<void> {
    const repository = this.repository;
    if (this.primed || !repository) return;
    this.primed = true;
    await this.unsignDraft(repository);
    this.commentString = await commentMarker(this.repositories.git, repository.root) ?? 'auto';
    this.signer = await this.identity(repository);
    this.changed();
  }

  private loadDraft(repository: Repository): string {
    return this.storage.get<string>(this.draftKey(repository), '');
  }

  private saidUnsupported = false;

  /** REQ-CMT-041: a new, empty message starts from `commit.template`. */
  private async seedText(repository: Repository): Promise<string> {
    const draft = this.loadDraft(repository);
    if (draft.trim() !== '') return draft;

    let out = '';
    const result = await this.repositories.git.run([...TEMPLATE_QUERY], {
      cwd: repository.root,
      onStdout: (chunk) => (out += chunk),
    });
    // Unset, or a git without `--show-scope` (before 2.26): no template rather than a guess —
    // and the second case is said once (REQ-CI-003: disabled with a stated reason).
    if (result.exitCode !== 0 && templateQueryFailure(result.exitCode, result.stderr) === 'unsupported' && !this.saidUnsupported) {
      this.saidUnsupported = true;
      this.output?.warn(TEMPLATE_UNSUPPORTED);
    }
    const template = result.exitCode === 0 ? parseScopedValue(out) : null;
    if (!template) return '';

    // The repository's own template, and a relative one, may only name a file inside it — as a path, and
    // then on disk, where a symlink in the tree could still point out. See `templateSource`.
    const source = templateSource(template.scope, template.value);
    const file = source.kind === 'user'
      ? source.path
      : source.kind === 'repository' ? containedOnDisk(repository.root, source.relative) : null;
    if (file === null) {
      void safeWindow.showWarningMessage(
        `The \`commit.template\` setting points outside the working tree (${template.value}), so it has been ignored. ` +
          'A relative path, or one that the repository sets, may only name a file inside the working tree.',
      );
      return '';
    }

    try {
      const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(file));
      return new TextDecoder().decode(bytes);
    } catch {
      return '';
    }
  }

  /** Where this repository's message file lives. */
  private fileFor(repository: Repository): vscode.Uri {
    return vscode.Uri.file(`${repository.gitDir}/${MESSAGE_FILE}`);
  }

  /** Open the message as an editor document (REQ-CMT-043). */
  async open(): Promise<void> {
    const repository = this.repository;
    if (!repository) return;
    // The file goes under the git directory, which an untrusted
    // repository's `.git` file can point anywhere, and the commit it is for is refused there anyway.
    if (refuseWhenUntrusted('Editing the commit message', undefined, { git: this.repositories.git, root: repository.root })) return;

    // An unknown marker (unparsable `git --version`) strips nothing here, as `auto` does: the commit's
    // own `--cleanup=strip` then removes what the installed git counts as a comment.
    this.commentString = await commentMarker(this.repositories.git, repository.root) ?? 'auto';
    await this.unsignDraft(repository);
    const content = messageFor(this.amend, await this.seedText(repository));
    const file = this.fileFor(repository);
    // After a window reload VS Code can hold the message with its unsaved typing before this editor knows the
    // document. One that holds this text is taken as it is, and saved below, not written beneath.
    const loaded = vscode.workspace.textDocuments.find((each) => each.isDirty && each.uri.toString() === file.toString() && each.getText() === content);
    if (loaded && loaded !== this.document) [this.document, this.unapplied] = [loaded, undefined];
    // A document still loaded (its tab closed, the model kept) is edited rather than written under:
    // a file changed on disk beneath it refuses its next save ("File Modified Since"), which the
    // message view's debounced saves met first (REQ-CMT-084).
    if (this.document && !this.document.isClosed && this.document.uri.toString() === file.toString()) {
      // Edited here although no tab shows it yet: the tab opens on it next.
      if (this.document.getText() !== content) {
        await this.saving;
        await this.edit(content);
      }
      await this.saveDocument();
    } else {
      await vscode.workspace.fs.writeFile(file, new TextEncoder().encode(content));
      this.document = await vscode.workspace.openTextDocument(file);
      // Text the previous document refused belongs to that file (another repository's message).
      this.unapplied = undefined;
    }
    // The basename is git's, so the language usually follows on its own; said explicitly
    // because REQ-CMT-043 is about the language id, not about the file name.
    if (this.document.languageId !== 'git-commit') {
      this.document = await vscode.languages.setTextDocumentLanguage(this.document, 'git-commit');
    }
    await vscode.window.showTextDocument(this.document, { preview: false });
    // The identity read now, so a sign-off already in the message (typed, or from a draft) is known
    // and the menu offers Remove Sign-off for it rather than Add (paired titles).
    this.signer = await this.identity(repository);
    this.primed = true;
    this.changed();

    const advice = adviseMessage(content, DEFAULT_SUBJECT_LENGTH);
    if (advice.subjectTooLong) {
      // Advice, never a gate: REQ-CMT-042 forbids blocking a commit over it.
      void vscode.window.setStatusBarMessage(
        vscode.l10n.t('Subject is longer than {0} characters', advice.subjectLength), 4000,
      );
    }
  }

  /** The message a commit would carry, comments removed (REQ-CMT-041). */
  get committableMessage(): string {
    return stripComments(this.text, this.commentString);
  }

  get amendState(): AmendState {
    return this.amend;
  }

  /**
   * Whether the message carries the sign-off line, by the identity read on open or by the last
   * Sign Off: which of Add Sign-off and Remove Sign-off the menu shows.
   */
  get signedOff(): boolean {
    return this.signOffAtCommit || (this.signer !== null && hasSignOff(this.text, this.signer));
  }

  /** The box's choice; null until clicked or set by Amend (the settings' then). */
  private signOffChoice: boolean | null = null;

  /**
   * The box's starting state: `gongjubao.signOffCommits`, for the repository the message is for,
   * off by default. Only this setting: VS Code's `git.alwaysSignOff` is not read.
   */
  private get alwaysSignOff(): boolean {
    const repository = this.repository;
    if (repository === undefined) return false;
    return vscode.workspace.getConfiguration('gongjubao', vscode.Uri.file(repository.root)).get<boolean>('signOffCommits', false) === true;
  }

  /**
   * The trailer is git's to add at commit
   * time (`git commit --signoff`, which does not repeat a final one) and never stands in the message field.
   */
  get signOffAtCommit(): boolean {
    return this.signOffChoice ?? this.alwaysSignOff;
  }

  private async identity(repository: Repository): Promise<Identity | null> {
    // A failed `git var` prints nothing, and `parseIdent` answers null for that, so the
    // exit code adds nothing here.
    return parseIdent(await this.repositories.git.text([...IDENT_ARGS], { cwd: repository.root }));
  }

  /** REQ-CMT-044, and never twice. */
  async toggleSignOff(): Promise<void> {
    const repository = this.repository;
    if (!repository) return;

    const identity = await this.identity(repository);
    if (!identity) {
      void safeWindow.showWarningMessage(vscode.l10n.t('git has no author identity configured, so there is nothing to sign off with.'));
      return;
    }

    this.signer = identity;
    // The box only says whether git adds the trailer; unticked, one the user typed goes too.
    const toggled = toggledSignOff(this.signedOff, this.text, identity);
    this.signOffChoice = toggled.signOff;
    if (toggled.message !== this.text) await this.replace(toggled.message);
    this.changed();
  }

  /**
   * An amended or modified commit's message without any sign-off line, under
   * any name; the box follows the setting, as for a new commit, so the amend is signed off only when the box is
   * ticked (`--signoff` adds the trailer back once).
   */
  private unsigned(message: string): string {
    this.signOffChoice = null;
    return withoutSignOffs(message);
  }

  /**
   * A stored draft without its sign-off lines when it comes into a field: when the message is
   * first read for the view, and each time the tab opens on it. A trailer saved with an old draft does not tick
   * the box or commit as text.
   */
  private async unsignDraft(repository: Repository): Promise<void> {
    const draft = this.loadDraft(repository);
    const stripped = withoutSignOffs(draft);
    if (stripped !== draft) await this.saveDraft(stripped);
  }

  /** REQ-RWR-005: a Modify Commit waits for Amend; Amend stays on until it ends. */
  private modifying = false;

  get modifyingState(): boolean {
    return this.modifying;
  }

  /** REQ-RWR-005: the modified commit's message, with Amend ticked and locked; the draft kept for `stopModifying`. */
  async startModifying(commitMessage: string): Promise<void> {
    const draft = this.amend.enabled ? disableAmend(this.amend).message : this.text;
    this.amend = enableAmend(draft, this.unsigned(withoutEndLines(commitMessage)));
    this.modifying = true;
    await this.replace(this.amend.headMessage);
    this.changed();
  }

  /** REQ-RWR-005: the Modify has ended; Amend off and the draft back. */
  async stopModifying(): Promise<void> {
    if (!this.modifying) return;
    this.modifying = false;
    const { state, message } = disableAmend(this.amend);
    this.amend = state;
    this.signOffChoice = null;
    await this.replace(message);
    this.changed();
  }

  /** REQ-CMT-045, restoring the draft when switched off. */
  async toggleAmend(): Promise<void> {
    const repository = this.repository;
    if (!repository) return;
    if (this.modifying) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Amend stays on while a commit is modified: Amend finishes the Modify, Abort in Changes undoes it.'));
      this.changed();
      return;
    }

    if (this.amend.enabled) {
      const { state, message } = disableAmend(this.amend);
      this.amend = state;
      this.signOffChoice = null;
      await this.replace(message);
      this.changed();
      return;
    }

    const head = await this.repositories.git.text(['log', '-1', '--format=%B'], { cwd: repository.root });
    this.amend = enableAmend(this.text, this.unsigned(withoutEndLines(head)));
    await this.replace(this.amend.headMessage);
    this.changed();

    const warning = amendWarning(await publishedCheck(this.repositories.git, repository));
    // REQ-CMT-046: persistent, not a toast that disappears before it is read.
    if (warning) {
      void safeWindow.showWarningMessage(
        localise(warning), { modal: false }, vscode.l10n.t('Understood'));
    }
  }

  /** Where Up and Down are in the typed messages; the draft and the text last shown. */
  private browsing: { index: number; draft: string; shown: string } | undefined;

  private typed(repository: Repository): string[] {
    return this.storage.get<string[]>(`${TYPED_KEY}:${repository.root}`, []);
  }

  /** A message Commit was run with, kept for Up and Down whether or not it was committed. */
  async remember(text: string): Promise<void> {
    const repository = this.repository;
    if (repository) await this.storage.update(`${TYPED_KEY}:${repository.root}`, rememberTyped(this.typed(repository), text));
    this.browsing = undefined;
  }

  /**
   * Up and Down in the message box step through the messages typed there,
   * newest first; Down past the newest brings back what was being typed. Typing in between starts
   * again from the newest.
   */
  async step(direction: 'older' | 'newer'): Promise<void> {
    const repository = this.repository;
    if (!repository) return;
    const typed = this.typed(repository);
    const at = this.browsing?.shown === this.text ? this.browsing : { index: -1, draft: this.text, shown: this.text };
    const index = stepTyped(typed.length, at.index, direction);
    if (index === at.index) return;
    // A remembered message comes in without its sign-off lines; the draft being typed is left as it is.
    const shown = index === -1 ? at.draft : withoutSignOffs(typed[index] ?? at.draft);
    this.browsing = { index, draft: at.draft, shown };
    await this.setText(shown);
    this.changed();
  }

  /** REQ-CMT-040: reuse a recent message. */
  async insertFromHistory(): Promise<void> {
    const repository = this.repository;
    if (!repository) return;

    const { records } = await this.repositories.git.records(historyArgs(30), { cwd: repository.root });
    const messages = dedupe(parseHistory(records));
    if (messages.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('This repository has no commits yet.'));
      return;
    }

    const picked = await vscode.window.showQuickPick(
      messages.map((message) => {
        const item: vscode.QuickPickItem & { message: typeof message } = {
          label: message.subject,
          description: message.hash.slice(0, 7),
          message,
        };
        const rest = message.body.split('\n').slice(1).join(' ').trim();
        if (rest !== '') item.detail = rest;
        return item;
      }),
      {
        title: vscode.l10n.t('Recent commit messages'),
        placeHolder: vscode.l10n.t('Select a message (most recent first)'),
      },
    );
    // An old commit's sign-off lines stay out; the box decides.
    if (picked) await this.replace(withoutSignOffs(picked.message.body));
  }

  /** REQ-CMT-047: what git will actually do, read from git's own configuration. */
  async signingStatus(): Promise<ReturnType<typeof signingStatus> | undefined> {
    const repository = this.repository;
    if (!repository) return undefined;
    const [gpgsign, format, signingKey] = await Promise.all(
      SIGNING_KEYS.map((key) => this.repositories.git.configValue(repository.root, key)),
    );
    return signingStatus({ gpgsign: gpgsign ?? null, format: format ?? null, signingKey: signingKey ?? null });
  }

  /**
   * Consume the message a commit has just used.
   *
   * Without this the text stays in the editor after a successful commit, which reads as
   * "nothing happened".
   */
  async clear(): Promise<void> {
    this.amend = NOT_AMENDING;
    this.signOffChoice = null;
    this.changed();
    const repository = this.repository;
    if (!repository) return;

    await this.saveDraft('');

    // The typing's pending save is dropped and a running one waited for, but no save is started before
    // the edit (see `saveDocument`): a save of a running one's version is what left the file stale. An edit
    // refused because the version changed meanwhile is built again (`editNow`).
    this.save.cancel();
    await this.saving;

    // Through the document rather than the file. Writing the file empties it on disk, but
    // the open document reloads asynchronously, and a commit that reads its text in the
    // meantime still sees the message that was supposedly consumed.
    if (this.document) await this.replace('');
  }

  private async replace(text: string): Promise<void> {
    // REQ-CMT-084: with no tab open the draft is the message, and the message view shows it.
    if (!this.document || !this.inTab) {
      await this.saveDraft(text);
      return;
    }
    await this.edit(text);
    await this.saveDraft(text);
    await this.saveDocument();
  }

  /**
   * A clean message document whose file holds other text is written to its file, encoded as VS Code saves it
   * (the document's encoding, BOM included). VS Code calls a document clean when an edit brings its text back
   * to what was last saved, also while a save of other text is still writing: emptying the message during a
   * save that Ctrl+S or `files.autoSave` started left the document empty and clean and the file with the
   * consumed message, which the next reload put back.
   *
   * It writes only when the bytes differ and VS Code confirms that the document is clean (`cleanInVsCode`); after a
   * normal save they are equal and nothing is written. Typing after the read makes the document dirty and
   * nothing is written; the next save writes the new text. A key typed in the moment between the last check and the
   * write still meets VS Code's "file is newer" question on the next save; the editor and the draft keep the text.
   */
  private matchFile(document: Pick<vscode.TextDocument, 'uri' | 'isClosed' | 'isDirty' | 'encoding' | 'getText' | 'save'>): Promise<void> {
    // In the queue of this editor's saves: run beside the next one, it read the file before that save wrote, found the
    // document clean after it, and wrote the file itself; a write VS Code did not make left a prefix of the typing in the
    // file, or the next save refused as newer on disk, and nothing typed after it was saved.
    // One queued and not started yet reads the file when it starts, so it serves this save of the same document too.
    if (this.queuedMatch?.document === document) return this.queuedMatch.run;
    const run = this.saving.then(() => {
      this.queuedMatch = undefined;
      return this.matchFileNow(document);
    });
    this.queuedMatch = { document, run };
    this.saving = run.catch(() => undefined);
    return run;
  }

  /** The `matchFile` queued that has not started yet. */
  private queuedMatch: { readonly document: object; readonly run: Promise<void> } | undefined;

  private async matchFileNow(document: Pick<vscode.TextDocument, 'uri' | 'isClosed' | 'isDirty' | 'encoding' | 'getText' | 'save'>): Promise<void> {
    const bytes = await vscode.workspace.fs.readFile(document.uri);
    if (document.isClosed || document.isDirty) return;
    const wanted = await vscode.workspace.encode(document.getText(), { encoding: document.encoding });
    if (Buffer.from(bytes).equals(wanted) || !await this.cleanInVsCode(document)) return;
    await vscode.workspace.fs.writeFile(document.uri, wanted);
  }

  /** The edits in flight, one after the other (IT-CMT-050: two `replace('')` after a commit raced). */
  private editing: Promise<void> = Promise.resolve();

  /**
   * The text of the last edit the document refused every time, until the document takes it: what the user typed
   * or a command set, and what `text` reads, so the view, Commit and the next edit see it. Before, it was dropped
   * while the document was dirty, and the view put the document's older text back into the field.
   */
  private unapplied: string | undefined;

  /** The refused text tried again when the document is saved, which is when a refusal's cause ends. */
  private retryUnapplied(): void {
    if (this.unapplied === undefined) return;
    if (this.document?.getText() === this.unapplied) {
      this.unapplied = undefined;
      return;
    }
    const run = this.editing.then(() => (this.unapplied === undefined ? undefined : this.editNow(this.unapplied)));
    this.editing = run.catch(() => undefined);
  }

  /** The whole document replaced by `text`, unsaved; after any edit already under way. */
  private edit(text: string): Promise<void> {
    const run = this.editing.then(() => this.editNow(text));
    this.editing = run.catch(() => undefined);
    return run;
  }

  /**
   * An edit built against a version the editor has since replaced is refused ("has changed in the
   * meantime"), and `applyEdit` says so by returning false. It is built again against the version now
   * there. It is never written beneath a dirty document instead: the document kept its text, the next save
   * wrote that back and its change event put it in the draft, so the next Commit took the message the last
   * one had used (IT-CMT-050, sha256Reftable2).
   */
  private async editNow(text: string): Promise<void> {
    const document = this.document;
    if (!document) return;
    this.unapplied = undefined;
    // Three tries; a document refusing every one is written beneath only while clean (it reloads). The text is
    // kept in `unapplied` either way and tried again on the document's next save; text typed meanwhile replaces it.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (document.getText() === text) return;
      const edit = new vscode.WorkspaceEdit();
      const end = document.lineAt(document.lineCount - 1).range.end;
      edit.replace(document.uri, new vscode.Range(0, 0, end.line, end.character), text);
      if (await vscode.workspace.applyEdit(edit)) return;
    }
    if (document.getText() === text) return;
    this.unapplied = text;
    if (await this.cleanInVsCode(document)) await vscode.workspace.fs.writeFile(document.uri, new TextEncoder().encode(text));
  }

  dispose(): void {
    this.save.cancel();
    this.changes.dispose();
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
  }
}
