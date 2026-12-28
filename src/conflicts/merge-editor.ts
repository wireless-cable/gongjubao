import * as vscode from 'vscode';
import { gitReason, withoutPeriod } from '../core/git/delimited';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createNonce, webviewDocument, scriptPayload, inlineScript } from '../core/log/csp';
import { isTypedMessage } from '../core/log/protocol';
import { stageArgs, strayMarkerLines, looksBinary, markerShape, redoArgs, WIDEST_MARKER } from '../core/conflicts/markers';
import { markerSizeAt } from './marker-size';
import { resumeModel } from '../core/conflicts/merge3';
import { mergeTitle, MERGE_PANES, incomingSideOf, sideAt, sideActions, EXIT_WITHOUT_APPLYING, CANCEL_FILE_MERGE, MARKERS_LEFT, MARKERS_LEFT_PROMPT, SAVE_KEEP_CONFLICTED, CONTINUE_MERGING, strayMarkerDetail } from '../core/conflicts/merge-session';
import { localise } from '../l10n';
import { blameTextElement } from '../blame/toggle-text';
import { findHistoryElement, receiveFindHistory } from '../diff/find-history';
import { receiveOpenLink } from '../diff/open-link';
import { message } from '../core/l10n/message';
import { containedPath } from '../core/git/containment';
import { containedOnDisk, isLink, writeNoFollow } from '../git/working-tree';
import { conversionOf } from '../git/conversion';
import { read } from '../settings';
import { refuseWhenUntrusted } from '../git/operations';
import type { Repository, RepositoryManager } from '../repository/manager';
import { siblingDocuments, type TokenService } from '../theme/tokens';
import { DiffProvider } from '../diff/content';
import { saidMoved, saveAsVsCode } from '../diff/local-files';
import { longLineText } from '../diff/side-by-side';
import type { WordWrap, WrapTab } from '../diff/word-wrap';
import type { EditorKeys } from '../diff/editor-keys';
import type { CommentTokens } from '../core/commands/keys';
import type { Wrap } from '../core/diff/word-wrap';
import { isBoxes, type MergePageData, type ToWebview, type FromWebview } from '../core/conflicts/merge-page';
import { safeWindow } from '../notify/messages';
import { askEither, changedMeanwhile, onOneLine, PanelQuestions, titled, type EitherQuestion } from '../notify/question';
import { showCommitFromPage } from '../blame/revision-blame';
import { onDidChangeBlameOptions } from '../blame/ignore-revs';
import { newestOnly } from '../core/blame/strip';
import { mergeBlame } from './merge-blame';
import { repositoryPathOf, type ChangeEntry } from '../core/changes/tree';
import { conflictedEntries } from '../core/repository/status';
import { operationNoun } from '../core/conflicts/framing';
import { keepCopy, type Continued, type Progress } from './operations';
import { pageFile } from '../page-files';
import { writeTextElement, writeWord } from '../diff/write-text';
import { WriteGuard, type WriteState } from '../core/diff/write-guard';
import { afterClock } from '../core/notify/after-clock';

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/**
 * The merge view (REQ-CNF-040…044): the three-way merge — the current branch left, the merged text in the middle (Base | Merged toggle),
 * incoming right; each conflict a red CONFLICT box resolved by a take or deny on both sides.
 *
 * The three sides come from the **index** stages (`:2` ours, `:1` base, `:3` theirs), never
 * from the working file's markers, so the conflict style changes nothing. The page holds the
 * merged text and its decisions (`core/conflicts/merge3`, inside CodeMirror's state, so undo
 * covers typing, takes and denies alike); this host reads the stages, answers colour requests
 * and writes, stages or cancels what the page sends.
 */
export class MergeEditor implements WrapTab {
  private panel: vscode.WebviewPanel | undefined;
  private path = '';
  private repository: Repository | undefined;
  /** The merged text as the page last reported it, and whether the user changed anything since the open or the last Save. */
  private merged = '';
  private edited = false;
  /** The conflict boxes of `merged`, undefined when the page did not send them. */
  private boxes: NonNullable<MergePageData['kept']>['boxes'] | undefined;
  /** The questions over the page (REQ-NTF-021). */
  questions: PanelQuestions | undefined;
  /** The page's script runs, so it answers `report`. */
  private running = false;
  private onReported: (() => void) | undefined;
  /**
   * The open-time check: the unmerged index entries and the working file's hash as they were at open; a Save that
   * finds either changed (another program resolved or edited the file) is refused.
   */
  private opened: { readonly unmerged: string; file: string | null } | undefined;

  /** REQ-CNF-033: the conflicted files the view may open, in the tree's order. Set by the extension. */
  nextToMerge: (repository: Repository) => readonly ChangeEntry[] = () => [];
  /** REQ-CNF-032: the walk found nothing the view takes; the conflicts list offers each file's own actions. */
  nothingToMerge: (repository: Repository) => Promise<void> = async () => undefined;
  /** REQ-CNF-050: the last conflict is staged; the operation's Continue. Set by the extension. */
  lastStaged: (repository: Repository, progress?: Progress) => Promise<Continued> = async () => false;
  /** A Save is being written; another one meanwhile is dropped. */
  private writing = false;

  /** REQ-DIF-055: the key a command is bound to, as a tooltip names it. Set by the extension. */
  keyLabel: (command: string) => string | undefined = () => undefined;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly repositories: RepositoryManager,
    /** `ConflictOperations.paneTitlesFor`, which reads what produced the conflict. */
    private readonly paneTitles: (repository: Repository) => Promise<{ ours?: string; theirs?: string; oursCommit?: string; theirsCommit?: string; incoming?: string }> = async () => ({}),
    private readonly tokens?: TokenService,
    /** Where `keepCopy` names what it kept. */
    private readonly log?: vscode.LogOutputChannel,
  ) {
    this.themed = tokens?.onDidChangeTheme(() => {
      this.post({ type: 'retheme', generation: this.generation });
    }) ?? { dispose: () => undefined };
    // REQ-DIF-119: another GongJuBao write in this file's repository turns the view's Save off.
    this.queueWatch = repositories.git.onRepositoryBusy((root, lock) => {
      if (root === this.repository?.root) this.guard.lock(lock);
    });
  }

  private readonly queueWatch: { dispose(): void };

  /** REQ-DIF-118: one Save at a time, none while another GongJuBao git command runs in the repository. */
  readonly guard = new WriteGuard((state) => this.postBusy(state),
    () => vscode.l10n.t('Waiting: another git command runs in {0}', this.repository?.identity.label ?? ''),
    () => (this.repository === undefined ? null : this.repositories.git.busyAt(this.repository.root)));

  /** For tier 2: each busy state posted to the page, in order. */
  readonly busyPosts: WriteState[] = [];

  private postBusy(state: WriteState): void {
    this.busyPosts.push(state);
    // The last hundred are enough for a test; a long session keeps no more.
    if (this.busyPosts.length > 100) this.busyPosts.splice(0, this.busyPosts.length - 100);
    // A closed tab's webview throws on access; its state is not needed (the next page asks for it).
    try {
      this.post({ type: 'busy', ...state });
    } catch {
      // Disposed.
    }
  }

  /** REQ-CNF-053, for tier 2: the `--continue` after the last file, while it runs. */
  continuing: Promise<unknown> | undefined;

  private readonly themed: vscode.Disposable;
  /** The document behind each column the page colours: 0 left, 1 merged, 2 right, 3 base. */
  private uris: readonly (vscode.Uri | 'merged' | null)[] = [];
  /** The merged text's version for the tokeniser, bumped at every edit. */
  private mergedVersion = 0;
  /** Bumped at every render, so a late colour answer for an earlier page is dropped. */
  private generation = 0;
  /** What the page was given; read by a tier-2 test, which cannot see the page. */
  lastData: MergePageData | undefined;

  /**
   * VS Code saving the file under merge in this window (its text tab, Save All, a save participant) is
   * not another program's change. Only `onDidSaveTextDocument` says a write was VS Code's; a disk change without it
   * is still refused by the open-time check. Such a save never stages and never continues: those stay with the view's Save and Stage.
   */
  private readonly savedByVsCode = vscode.workspace.onDidSaveTextDocument((document) => void this.adoptSave(document));

  dispose(): void {
    this.queueWatch.dispose();
    this.savedByVsCode.dispose();
    this.blameOptionsWatch.dispose();
    this.themed.dispose();
  }

  /**
   * Opens the view on `path`: `refused` with the reason said, `declined` when the user kept their
   * own edits (the file is opened in the editor). `reuse`: the walk's next file comes in the open
   * tab (REQ-CNF-033). `fromFile`: the open file again, as it is on the disk.
   *
   * The open view stays as it is until another file can take its place, and until the user leaves its unsaved work. The
   * file that it already holds with unsaved work is only brought to the front.
   */
  async open(path: string, repository: Repository, reuse = false, fromFile = false): Promise<'opened' | 'refused' | 'declined'> {
    const contained = containedPath(path);
    if (contained === null) return 'refused';
    // The user chose to read the file again and to lose the work of the view (`savedAnswer`).
    const discards = fromFile && this.edited;
    if (!fromFile && this.holds(repository, contained)) {
      await this.reported();
      if (this.edited && this.holds(repository, contained)) {
        this.panel?.reveal();
        return 'opened';
      }
    }

    const opened = await this.openable(repository, contained, fromFile);
    if (typeof opened === 'string') return opened;
    const { stages } = opened;
    const titles = await this.paneTitles(repository);
    if (!discards && !(await this.leave())) return 'declined';
    this.incoming = titles.incoming;
    const incoming = incomingSideOf(read<string>('merge.incomingSide'));
    // The side's name first, then what the operation calls it and its ref and commit
    // (`Yours · main · 3f2a91c`, mockup merge-narrow).
    const heading = (side: 'ours' | 'theirs'): string =>
      [MERGE_PANES[side], titles[side], titles[side === 'ours' ? 'oursCommit' : 'theirsCommit']].filter(Boolean).join(' · ');
    const keyed = (command: string) => this.keyLabel(command);
    const data: MergePageData = {
      path: contained,
      leftSide: sideAt('left', incoming),
      stages,
      headings: { ours: heading('ours'), theirs: heading('theirs'), merged: vscode.l10n.t('Merged'), base: MERGE_PANES.base },
      labels: { ours: sideActions('ours'), theirs: sideActions('theirs') },
      keys: {
        previous: keyed('gongjubao.merge.previousConflict'),
        next: keyed('gongjubao.merge.nextConflict'),
        takeLeft: keyed('gongjubao.merge.acceptLeft'),
        takeRight: keyed('gongjubao.merge.acceptRight'),
        takeBoth: keyed('gongjubao.merge.acceptBoth'),
      },
      showBlame: read<boolean>('diff.showBlame') === true,
      diff3: opened.diff3,
      markerSize: opened.markerSize,
      longLine: longLineText(),
      ...(opened.resume === undefined ? {} : { resume: opened.resume }),
    };
    this.show(repository, data, { unmerged: opened.unmerged, file: opened.file }, reuse);
    return 'opened';
  }

  /** Whether the open view merges `path` of `repository`. */
  private holds(repository: Repository, path: string): boolean {
    return this.panel !== undefined && this.path === path && this.repository?.root === repository.root;
  }

  /** `data` on the tab, in place of what it holds. No wait in here: the state and the page are of one file always. */
  private show(repository: Repository, data: MergePageData, opened: { unmerged: string; file: string | null }, reuse: boolean): void {
    const { path: contained, stages, kept } = data;
    // The user left the work of the view before, so its closing asks nothing.
    this.edited = false;
    let panel = reuse ? this.panel : undefined;
    if (panel) {
      panel.title = mergeTitle(contained);
      this.questions?.gone();
    } else {
      this.panel?.dispose();
      const created = vscode.window.createWebviewPanel('gongjubao.mergeEditor', mergeTitle(contained), vscode.ViewColumn.Active,
        { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'out')] });
      panel = created;
      this.panel = created;
      const questions = this.questions = new PanelQuestions(created, createNonce());
      created.webview.onDidReceiveMessage((event) => { if (!questions.takes(event)) void this.handle(event); });
      created.onDidDispose(() => void this.closed(created));
    }
    this.path = contained;
    this.repository = repository;
    this.opened = opened;
    this.lastData = data;
    // The merged text comes with the page's first `edit`, posted before it asks for any colours.
    this.merged = kept?.text ?? '';
    this.boxes = kept?.boxes;
    this.edited = kept !== undefined;
    this.running = false;
    this.onReported?.();

    const root = repository.root;
    const stage = (rev: string) => DiffProvider.uriFor({ repositoryRoot: root, path: contained, revision: { kind: 'commit', rev } });
    const leftStage = data.leftSide === 'ours' ? ':2' : ':3';
    const rightStage = data.leftSide === 'ours' ? ':3' : ':2';
    this.uris = [stage(leftStage), 'merged', stage(rightStage), stages.base === '' ? null : stage(':1')];
    this.generation++;
    this.mergedVersion++;
    const nonce = createNonce();
    const file = (name: string) => pageFile(this.context.extensionUri, name);
    panel.webview.html = webviewDocument({ cspSource: panel.webview.cspSource, nonce, title: mergeTitle(contained), style: file('merge.css') },
      `<div id="merge" data-generation="${this.generation}" data-questions="${this.questions?.nonce ?? ''}"></div>
<script type="application/json" id="merge-data">${scriptPayload(data)}</script>
${blameTextElement()}
${writeTextElement()}
${findHistoryElement()}
${inlineScript(nonce, file('merge.js'))}`);
  }

  /** The page reports an edit up to 200 ms after it: this waits until the host has every edit made so far. */
  private async reported(): Promise<void> {
    if (!this.panel || !this.running) return;
    await new Promise<void>((resolve) => {
      // A page that does not answer in this time: the last report is what the host knows.
      const late = setTimeout(resolve, 1000);
      this.onReported = () => { clearTimeout(late); resolve(); };
      this.post({ type: 'report' });
    });
  }

  /** Whether the user leaves the work of the open view: asked only when something was changed (REQ-CNF-043). */
  private async leave(): Promise<boolean> {
    const { panel } = this;
    if (!panel) return true;
    await this.reported();
    if (!this.edited) return true;
    const version = this.mergedVersion;
    const asked = this.exitQuestion();
    if (await askEither(this.questions, asked) !== asked.buttons[0] || this.panel !== panel) return false;
    if (this.mergedVersion === version) return true;
    changedMeanwhile(asked.buttons[0]!);
    return false;
  }

  /** Only what the view holds is lost, so an untrusted workspace asks too. */
  private exitQuestion(): EitherQuestion {
    return { message: vscode.l10n.t(EXIT_WITHOUT_APPLYING), detail: vscode.l10n.t(CANCEL_FILE_MERGE), buttons: [vscode.l10n.t('Exit')], local: true, repository: null };
  }

  /**
   * REQ-CNF-032, REQ-CNF-033: the first of `paths` the view takes. A refused file
   * (binary, deleted on one side, no longer unmerged) is passed over, its warning saying why;
   * the user keeping their own edits ends the walk.
   */
  private async walk(paths: readonly string[], repository: Repository, reuse: boolean): Promise<'opened' | 'declined' | 'none'> {
    for (const path of paths) {
      const result = await this.open(path, repository, reuse);
      if (result !== 'refused') return result;
    }
    return 'none';
  }

  /** REQ-CNF-032: the row's walk, from `first`; with nothing the view takes, the conflicts list. */
  async startWalk(first: string, repository: Repository): Promise<void> {
    const rest = this.nextToMerge(repository).map(repositoryPathOf).filter((path) => path !== first);
    if (await this.walk([first, ...rest], repository, false) === 'none') await this.nothingToMerge(repository);
  }

  /**
   * Whether the view may open on `path`, and its stages. Refused, with the reason said, for a
   * file that is not unmerged (a failed `show :2:` read as '' and Save wrote an empty file
   * over the working copy), a side that deleted it (taking it staged an empty file), and a
   * binary stage (the UTF-8 round trip corrupts it). A file this view's Save left partly merged
   * resumes from the file (REQ-CNF-047); any other edit after git wrote the conflict asks first:
   * the view starts from the stages, and Save would replace the edits.
   */
  private async openable(repository: Repository, path: string, fromFile = false): Promise<{ unmerged: string; stages: { base: string; ours: string; theirs: string }; diff3: boolean; markerSize: number; file: string | null; resume?: string } | 'refused' | 'declined'> {
    const unmerged = await this.unmergedEntries(repository, path);
    if (!unmerged) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} is not conflicted, so there is nothing to merge: the merge view opens only a file git left unmerged.', path));
      return 'refused';
    }
    // REQ-CNF-040: ours `:2`, base `:1`, theirs `:3`; an add/add conflict has no base.
    const [ours, base, theirs] = await Promise.all([
      this.text(repository, stageArgs(2, path)),
      this.text(repository, stageArgs(1, path)),
      this.text(repository, stageArgs(3, path)),
    ]);
    if (ours === null || theirs === null) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} was deleted on one side. Keep or remove it with Accept Yours or Accept Theirs in the conflicts list.', path));
      return 'refused';
    }
    if ([ours, base ?? '', theirs].some(looksBinary)) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} is not text, so the merge view cannot merge it. Take one side with Accept Yours or Accept Theirs in the conflicts list.', path));
      return 'refused';
    }
    // The three versions are as git stores them, and Save writes the merge to the disk, where `git add` converts it again.
    const conversion = await conversionOf(this.repositories.git, repository.root, path);
    if (conversion === null || conversion.filter || conversion.encoding) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} goes through a filter or an encoding between git and the disk (.gitattributes), so the merge view cannot merge it. Take one side with Accept Yours or Accept Theirs in the conflicts list, or use Open in External Merge Tool.', path));
      return 'refused';
    }
    const stages = { ours, base: base ?? '', theirs };
    const style = (await this.text(repository, ['config', '--get', 'merge.conflictStyle']))?.trim();
    const diff3 = style === 'diff3' || style === 'zdiff3';
    // The size git wrote this file's markers at, and the one a leftover marker line is read at.
    const markerSize = await markerSizeAt(this.repositories.git, repository.root, path);
    // A size read at the cap would make Save write markers narrower than git's.
    if (markerSize >= WIDEST_MARKER) {
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} sets a conflict-marker-size of {1} or more, wider than the merge view can write. Resolve it in the editor.', path, WIDEST_MARKER));
      return 'refused';
    }
    // The hash the open-time check holds the Save to is of the bytes read here, the ones the questions below were about,
    // not of a file read again after them (another program's edit while the dialog was up would pass).
    const bytes = this.readFile(repository, path);
    const disk = bytes?.toString('utf8') ?? null;
    const file = bytes === null ? null : sha256(bytes);
    const redone = disk === null ? null : await this.redo(repository, stages, style, markerSize);
    // `fromFile`: a save VS Code made of the file is the view's text now, even one that kept git's marker shape.
    if (disk !== null && redone !== null && (fromFile || markerShape(disk, markerSize) !== markerShape(redone, markerSize))) {
      // REQ-CNF-047: a partial Save of this view's opens where it was left, its open
      // conflicts open again; the file is the merged text, so a Save from it replaces nothing of the user's.
      if (resumeModel(stages, disk, undefined, markerSize)) return { unmerged, stages, diff3, markerSize, file, resume: disk };
      const view = vscode.l10n.t('Use the Merge View');
      const other = vscode.l10n.t('Open the File');
      // Over the page only when it holds this file: over another one it would read as that one's.
      const picked = await askEither(this.holds(repository, path) ? this.questions : undefined, {
        message: vscode.l10n.t('{0} was edited after git wrote the conflict.', onOneLine(path)),
        detail: vscode.l10n.t('The merge view starts again from the three versions git keeps, and saving from it replaces those edits. Open the File keeps them and opens it in the editor.'),
        buttons: [view, other], local: true, repository: null,
      });
      if (picked === other) await vscode.window.showTextDocument(vscode.Uri.file(join(repository.root, path)));
      if (picked !== view) return 'declined';
      if (await this.unmergedEntries(repository, path) !== unmerged || this.hashOfFile(repository, path) !== file) {
        changedMeanwhile(view);
        return 'declined';
      }
    }
    return { unmerged, stages, diff3, markerSize, file };
  }

  /** `ls-files -u` for the path: its unmerged index entries, empty when it has none. */
  private async unmergedEntries(repository: Repository, path: string): Promise<string> {
    return (await this.text(repository, ['ls-files', '-u', '-z', '--', path])) ?? '';
  }

  /** The working file's bytes, or null when there is none to read (or it is not ours to read). */
  private readFile(repository: Repository, path: string): Buffer | null {
    const file = containedOnDisk(repository.root, path);
    try {
      return file === null || lstatSync(file).isSymbolicLink() ? null : readFileSync(file);
    } catch {
      return null;
    }
  }

  private hashOfFile(repository: Repository, path: string): string | null {
    const file = containedOnDisk(repository.root, path);
    try {
      return file === null ? null : sha256(readFileSync(file));
    } catch {
      return null;
    }
  }

  /**
   * The conflicted file git would write from these stages, in the repository's
   * `merge.conflictStyle` (`style`, `git merge-file -p`), or null when it cannot be made. The stages go to
   * a private temporary directory, removed afterwards.
   */
  private async redo(repository: Repository, stages: { base: string; ours: string; theirs: string }, style: string | undefined, markerSize: number): Promise<string | null> {
    const directory = mkdtempSync(join(tmpdir(), 'gongjubao-merge-'));
    try {
      const files = (['ours', 'base', 'theirs'] as const).map((side) => {
        const file = join(directory, side);
        writeFileSync(file, stages[side], { encoding: 'utf8', mode: 0o600 });
        return file;
      });
      let out = '';
      const result = await this.repositories.git.run(
        redoArgs(style, markerSize, files),
        { cwd: repository.root, onStdout: (chunk) => (out += chunk) });
      // merge-file exits with the number of conflicts; only a negative or a signal is a failure.
      return result.exitCode >= 0 && result.exitCode < 128 ? out : null;
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }

  /** One column's colours (REQ-CNF-044); everything in the request is checked. */
  private async answerTokens(request: Record<string, unknown>): Promise<void> {
    const { pane, generation, from, to } = request;
    if (!this.tokens || generation !== this.generation || !Number.isInteger(pane) || !this.repository) return;
    const uri = this.uris[pane as number];
    if (!uri) return;
    const document = await vscode.workspace.openTextDocument(uri === 'merged'
      ? vscode.Uri.file(join(this.repository.root, this.path)) : uri).then((opened) => opened, () => undefined);
    if (!document || generation !== this.generation) return;
    // The other columns and the file, so a column without a shebang takes the language of one with it.
    const file = vscode.Uri.file(join(this.repository.root, this.path));
    const others = await siblingDocuments([file, ...this.uris.filter((each): each is vscode.Uri => each !== uri && each instanceof vscode.Uri)]);
    const answer = uri === 'merged'
      ? await this.tokens.tokensOfText(document, `merge:${this.repository.root}:${this.path}`, this.mergedVersion, this.merged, from, to, others)
      : await this.tokens.tokens(document, document.version, from, to, others);
    if (answer && generation === this.generation) {
      this.post({ type: 'tokens', pane: pane as number, generation: generation as number, answer });
    }
  }

  /** The operation's incoming head, in full (REQ-BLM-031). */
  private incoming: string | undefined;
  /** The last blame posted to the page; read by a tier-2 test, which cannot see the page. */
  lastBlame: Extract<ToWebview, { type: 'blame' }>['panes'] | undefined;

  /** REQ-BLM-034: the ignore-revs file, the session list or git's arguments changed; a blame the page asked for is sent again. */
  private readonly blameOptionsWatch = onDidChangeBlameOptions(() => {
    if (this.lastBlame && this.panel) void this.postBlame();
  });
  private readonly newestBlame = newestOnly();

  /** REQ-BLM-031: each column's blame by git side (`merge-blame.ts`); the page puts each under its heading. */
  private async postBlame(): Promise<void> {
    const repository = this.repository;
    if (!repository) return;
    const generation = this.generation;
    const panes = await this.newestBlame(() => mergeBlame(this.repositories.git, repository.root, this.path, this.incoming));
    if (!panes || generation !== this.generation) return;
    this.lastBlame = panes;
    this.post({ type: 'blame', panes });
  }

  /** REQ-ARC-031: every message to the page is one of the protocol's. */
  private post(message: ToWebview): void {
    void this.panel?.webview.postMessage(message);
  }

  /** The page's messages, from a tier-2 test standing in for the page; checked all the same. */
  async receive(raw: unknown): Promise<void> {
    await this.handle(raw);
  }

  private async handle(raw: unknown): Promise<void> {
    // REQ-ARC-031: a message is data from a page, not a call from a colleague.
    if (!isTypedMessage(raw)) return;
    if (receiveFindHistory(raw) || receiveOpenLink(raw)) return;
    // REQ-BLM-031: a click on an annotation; only an object id runs anything.
    if (raw.type === 'showCommit') return showCommitFromPage((raw as { commit?: unknown }).commit);
    if (!this.repository) return;
    const event = raw as { type: string; path?: unknown; text?: unknown; boxes?: unknown; generation?: unknown; edited?: unknown; remaining?: unknown; changes?: unknown };
    // Typed by the protocol; every field is still checked, and an unknown kind falls through.
    switch (event.type as FromWebview['type']) {
      case 'ready':
        this.running = true;
        // The page starts idle; it follows the host from here (a Save running, another command's lock).
        this.guard.lock(this.repositories.git.busyAt(this.repository.root));
        this.postBusy(this.guard.state);
        await this.wordWrap?.send(this);
        await this.editorKeys?.send(this);
        return;
      case 'requestTokens':
        await this.answerTokens(raw as Record<string, unknown>);
        return;
      case 'edit':
        // A late edit from the page before, of the walk's previous file or of this one before a reload, is not this page's text.
        if (typeof event.text !== 'string' || event.path !== this.path || event.generation !== this.generation) return;
        this.merged = event.text;
        this.boxes = isBoxes(event.boxes) ? event.boxes : undefined;
        this.edited = event.edited === true;
        this.mergedVersion++;
        return;
      case 'reported':
        this.onReported?.();
        return;
      case 'save':
      case 'save-stage': {
        // For the file open now, and one Save at a time. In the walk the tab is reused,
        // and a second click arriving while the first is written, or after the next file opened,
        // would otherwise write the first file's text into the next one and stage it.
        if (typeof event.text !== 'string' || event.path !== this.path) return;
        const remaining = Number.isInteger(event.remaining) && (event.remaining as number) >= 0 ? event.remaining as number : null;
        const changes = Number.isInteger(event.changes) ? event.changes as number : -1;
        const text = event.text;
        // The page went busy on the press; refused while a Save runs, while a save made in VS Code is
        // adopted, or while another command holds the repository, with the reason (not queued: its text is the
        // page's state at the press, and the Save running may open the next file).
        await this.guard.press(writeWord('saving'), async () => {
          this.writing = true;
          try {
            if (remaining !== null) await this.write(text, event.type === 'save-stage', remaining, changes);
          } finally {
            this.writing = false;
          }
        });
        return;
      }
      case 'blame':
        await this.postBlame();
        return;
      case 'fileSavedAnswer':
        if (event.path !== this.path || typeof event.edited !== 'boolean') return;
        await this.savedAnswer(event.edited);
        return;
      case 'cancel':
      case 'escape':
        if (event.path !== this.path) return;
        // Asked while the page is there; the closing then asks nothing.
        if (!(await this.leave())) return;
        this.edited = false;
        this.panel?.dispose();
        return;
      default:
    }
  }

  /** REQ-DIF-107: the word wrap shared by the three tab kinds; set by the extension. */
  wordWrap: WordWrap | undefined;
  get wrapActive(): boolean {
    return this.panel?.active === true;
  }
  /** The conflicted file. */
  async wrapScope(): Promise<vscode.ConfigurationScope | undefined> {
    if (!this.panel || !this.repository) return undefined;
    const uri = vscode.Uri.file(join(this.repository.root, this.path));
    return vscode.workspace.openTextDocument(uri).then((document) => document, () => uri);
  }
  postWrap(wrap: Wrap): void {
    this.post({ type: 'wrap', wrap });
  }
  /** REQ-DIF-113: the user's editing keys, shared by the three tab kinds; set by the extension. */
  editorKeys: EditorKeys | undefined;
  postKeys(keys: Record<string, string>, comment: CommentTokens | undefined): void {
    this.post({ type: 'keys', keys, comment });
  }

  /** REQ-DIF-055, REQ-CNF-042: a contributed key reaches the view in front through its command. */
  async key(type: 'next' | 'previous' | 'accept', which?: 'left' | 'right' | 'both'): Promise<void> {
    if (!this.panel?.active) return;
    const action = type === 'accept' ? (which === 'left' ? 'takeLeft' : which === 'right' ? 'takeRight' : 'takeBoth') : type;
    this.post({ type: 'key', action });
  }

  /**
   * REQ-CNF-043: *Save and Stage* writes and runs `git add`, refused while a CONFLICT is left;
   * *Save* writes the text as it stands, each open conflict as git's markers (REQ-CNF-047), leaves
   * the file unmerged and the tab open.
   */
  private async write(text: string, stage: boolean, remaining: number, changes: number): Promise<void> {
    // The user can close the view or open another file in it during each wait below: all of this is about the file and
    // the view at the press. The page sent its last edit before the Save; one after it is not saved by this write.
    const { repository, path, opened, questions, generation, mergedVersion: version, lastData } = this;
    if (!repository || !opened) return;
    const here = () => this.panel !== undefined && this.generation === generation;
    const stages = lastData?.stages ?? { base: '', ours: '', theirs: '' };
    const saidSaved = () => void safeWindow.showInformationMessage(vscode.l10n.t('Saved {0}. It is still conflicted until it is staged.', path));
    if (stage && remaining > 0) {
      void safeWindow.showWarningMessage(localise(message(
        '{0,choice,1#1 conflict left|2#{0} conflicts left}: resolve every CONFLICT before Save and Stage.', remaining)));
      return;
    }
    // REQ-ARC-041: a write outside git asks about trust itself, and before its question.
    const at = { git: this.repositories.git, root: repository.root };
    if (refuseWhenUntrusted('Saving a merge', undefined, at)) return;
    // Markers in the text (typed, or carried in from a side) are not staged without asking.
    // A half-edited block: any line that starts like a marker of any size and none of the stages has, not only a whole
    // block, so a half-edited block's `=======` and `>>>>>>>` lines are never staged; the line is named.
    const stray = stage ? strayMarkerLines(text, stages, lastData?.markerSize) : [];
    if (stray.length > 0) {
      const keep = vscode.l10n.t(SAVE_KEEP_CONFLICTED);
      // A marker-sized line the stages do not have can be the user's own (a `=======` in a fenced code block).
      const anyway = vscode.l10n.t('Stage Anyway');
      // ponytail: the first five lines named and the rest counted; the user finds them in the merged column.
      const lines = localise(strayMarkerDetail(stray, onOneLine(path)));
      const [title, text] = [vscode.l10n.t(MARKERS_LEFT), vscode.l10n.t(MARKERS_LEFT_PROMPT)];
      const picked = await askEither(questions, {
        message: titled(title, text).message, detail: lines, page: { title, text: `${text}\n\n${lines}` },
        buttons: [keep, anyway], cancel: vscode.l10n.t(CONTINUE_MERGING), repository: at,
      });
      if ((picked !== keep && picked !== anyway) || !here()) return;
      stage = picked === anyway;
    }
    const file = containedOnDisk(repository.root, path);
    // A conflicted symlink: writing would go through the link into the file it points at, and
    // `git add` would then stage the untouched link. Asked first: a link that leads nowhere has no place on disk either.
    if (isLink(join(repository.root, path))) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Saving the merge was not started: {0} is a symbolic link, and the text would be written into the file it points at. Nothing was changed.', path));
      return;
    }
    if (file === null) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Saving the merge was not started: {0} leaves the repository. Nothing was changed.', path));
      return;
    }
    // Still unmerged, with the same index entries, and the working file as it was at open.
    // Another program's resolution or edit in between is not overwritten.
    const unmerged = await this.unmergedEntries(repository, path);
    if (!unmerged || unmerged !== opened.unmerged || this.hashOfFile(repository, path) !== opened.file) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Saving the merge was not started: {0} was resolved or changed since the merge view opened. Nothing was changed, and your text stays in the merge view. To merge the file as it is now, copy your text, close the merge view, and open it again.', path));
      return;
    }
    // The conflicted file as it was, markers and all.
    if (this.log && !(await keepCopy(this.repositories.git, repository.root, file, 'Before a save from the merge view', this.log))) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not keep a copy of {0}; nothing was done.', path));
      return;
    }
    if (!here()) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Saving the merge was not started: the merge view of {0} was closed. Nothing was changed.', path));
      return;
    }
    // REQ-CNF-054: with no conflict left, VS Code's Save, so formatOnSave and the other save participants
    // run as for any save of the file. A text that still holds markers is written as it is: a formatter must not change
    // them, and most cannot read them.
    const asVsCode = remaining === 0 && strayMarkerLines(text, stages, lastData?.markerSize).length === 0;
    const allowed = () => containedOnDisk(repository.root, path) !== null && !isLink(file);
    try {
      if (!asVsCode) {
        // Asked again: git ran since the checks above.
        if (!allowed()) return saidMoved(path);
        writeNoFollow(file, text);
      }
      // The page never shows the editor's unsaved text: that is replaced only when the user says so.
      else if (await saveAsVsCode(file, text, undefined, allowed, {
        page: questions, same: async () => await this.unmergedEntries(repository, path) === unmerged, at,
      }) !== 'saved') return;
    } catch (error) {
      // EISDIR, EACCES: shown, not an unhandled rejection inside the message handler.
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not save {0}: {1}.', path, withoutPeriod((error as Error).message)));
      return;
    }
    // The file is the view's state now. A second Save is not refused by the open-time check,
    // and closing asks only about an edit after this one.
    // Changed in place: a view that was closed meanwhile and that Cancel opens again holds the same object.
    opened.file = this.hashOfFile(repository, path);
    if (here() && this.mergedVersion === version) this.edited = false;
    // The page shows the file as saved, formatted or not.
    // Compared as the page holds text: `\n` line ends (VS Code keeps the file's CRLF), no byte order mark.
    const plain = (each: string) => each.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const saved = asVsCode ? plain(readFileSync(file, 'utf8')) : plain(text);
    if (here()) this.post(saved === plain(text) ? { type: 'saved', changes } : { type: 'saved', changes, text: saved });
    if (stage) {
      // Work done since the press is not in the file, and a staged file takes no other Save from the view: not staged then.
      await this.reported();
      if (!here() || this.edited) return saidSaved();
      this.guard.say(writeWord('staging'));
      const result = await this.repositories.git.run(['add', '--', path], { cwd: repository.root, intent: 'mutate' });
      // Cancel on its review page staged nothing and is not an error: the file is saved, as with Save.
      if (result.cancelled) return saidSaved();
      if (result.exitCode !== 0) {
        void safeWindow.showErrorMessage(vscode.l10n.t('Could not stage {0}: {1}.', path, gitReason(result)));
        return;
      }
    } else {
      saidSaved();
    }
    this.guard.say(writeWord('refreshing'));
    await this.repositories.rescan();
    // As the rescan left it: a rescan makes new `Repository` objects, and the one held is stale.
    const now = this.repositories.atRoot(repository.root) ?? repository;
    if (here()) this.repository = now;
    // Save keeps the tab open, as Save does in every VS Code editor.
    if (!stage) return;
    // Another view, or one with work done while git staged the file: it stays as it is.
    await this.reported();
    if (!here() || this.edited) return;
    // REQ-CNF-033: Save and Stage opens the next file in this tab, passing over one the view
    // refuses; the last file ends it. Only refused files left: the conflicts list, which offers
    // their own actions. However the view was opened (from a file's
    // own row it closed after Save and Stage, the walk was only the Resolve Conflicts row's).
    const rest = this.nextToMerge(now).map(repositoryPathOf).filter((each) => each !== path);
    const walked = rest.length > 0 ? await this.walk(rest, now, true) : 'none';
    // Also when the user kept what was typed while the next file was read.
    if (walked === 'opened' || !here() || this.edited) return;
    this.panel?.dispose();
    if (walked === 'none' && rest.length > 0) await this.nothingToMerge(now);
    // REQ-CNF-050: the last conflict staged, the operation continues without a click; what
    // stops it (unstaged files, the next conflict, a failure) is Continue's to say. Not awaited: a
    // refusal waits on its notification, and this view must not stay busy meanwhile.
    else if (rest.length === 0 && now.state.operation !== 'none' && conflictedEntries(now.state.status).length === 0) {
      // A continue that ended the operation says so, briefly; a stop or a failure says
      // itself, and so does a refusal's way on (never beside its own message).
      const noun = operationNoun(now.state.operation);
      // REQ-CNF-053: the view is closed, so the status bar says the continue runs, from 300 ms after git
      // started (after a review page) until its rescan ended (before a question about unstaged files).
      const continuing = this.lastStaged(now, (running) => {
        let shown: Thenable<unknown> | undefined;
        void afterClock(running, (until) => {
          shown = safeWindow.withProgress({
            location: vscode.ProgressLocation.Window,
            title: localise(message('Continuing {0} in {1}…', noun, now.identity.label)),
          }, () => until);
        });
        // Settled once the item is gone, or at once when the continue ended before the clock.
        return running.then(() => shown);
      });
      this.continuing = continuing;
      continuing.then((finished) => {
        if (finished === 'finished') void vscode.window.setStatusBarMessage(localise(message('Continued {0} in {1}.', noun, now.identity.label)), 5000);
      }, (error: unknown) => void safeWindow.showErrorMessage(
        vscode.l10n.t('Could not continue in {0}: {1}.', now.identity.label, error instanceof Error ? error.message : String(error))));
    }
  }

  /** The hash of a file VS Code saved with other text, while the page is asked whether it holds unsaved work. */
  private savedPending: string | undefined;

  /**
   * VS Code saved the file under merge. The same bytes change nothing. A text equal to the merged column
   * becomes the baseline the open-time check uses, so Save and Stage still works. Any other text: the page is asked whether it holds
   * unsaved work (`fileSaved`), and its answer decides (`savedAnswer`). The page answers in its own order of events, so
   * a take made before the question arrived is counted even when its report was still in its 200 ms debounce
   * (`files.autoSave` `onFocusChange` saved on the click's focus change, before the
   * report). Nothing here stages or continues.
   */
  private async adoptSave(document: vscode.TextDocument): Promise<void> {
    const repository = this.repository;
    const path = this.path;
    if (!this.panel || !repository || !this.opened || this.writing || document.uri.scheme !== 'file') return;
    const file = containedOnDisk(repository.root, path);
    if (file === null || document.uri.fsPath !== vscode.Uri.file(file).fsPath) return;
    // Held from here: a Save from the page meanwhile is refused with the reason, and this never clears
    // another's hold.
    await this.guard.hold(writeWord('refreshing'), async () => {
      this.writing = true;
      try {
        const bytes = this.readFile(repository, path);
        if (bytes === null) return;
        const hash = sha256(bytes);
        if (!this.opened || hash === this.opened.file) return;
        const unmerged = await this.unmergedEntries(repository, path);
        // The index as at open, and still this file's view: another program's resolution is not built on.
        if (!this.panel || !this.opened || this.path !== path || unmerged !== this.opened.unmerged) return;
        if (bytes.toString('utf8') === this.merged) {
          this.opened = { ...this.opened, file: hash };
          return;
        }
        this.savedPending = hash;
        this.post({ type: 'fileSaved' });
      } finally {
        this.writing = false;
      }
    });
  }

  /**
   * The page's answer. With no unsaved work, the view opens again from the file (REQ-CNF-047's resume, or
   * its question). With unsaved work, it is kept, the saved file becomes the baseline (the user decides; a later Save
   * is not refused for it), and the user is asked whether to reload.
   */
  private async savedAnswer(edited: boolean): Promise<void> {
    const hash = this.savedPending;
    this.savedPending = undefined;
    const repository = this.repository;
    const path = this.path;
    if (hash === undefined || !this.panel || !repository || !this.opened || this.writing) return;
    // Saved again, or written by someone else, since the question: that write is judged on its own.
    if (this.hashOfFile(repository, path) !== hash) return;
    if (!edited) {
      await this.reload(path);
      return;
    }
    this.opened = { ...this.opened, file: hash };
    const reload = vscode.l10n.t('Reload from File');
    // The keeping choice first, VS Code's primary button; closing the warning keeps the decisions too.
    const keep = vscode.l10n.t('Keep Merge View Decisions');
    const picked = await safeWindow.showWarningMessage(
      vscode.l10n.t('{0} was saved in VS Code while the merge view holds decisions not saved yet. Reload the merge view from the file, or keep its decisions (its next Save writes over the file)?', path),
      keep, reload);
    if (picked === reload) await this.reload(path);
  }

  /** The view opened again from the file, holding the write lock, on the repository as it is now. */
  private async reload(path: string): Promise<void> {
    const repository = this.repository;
    if (this.path !== path || !this.panel || !repository || this.writing) return;
    await this.guard.hold(writeWord('refreshing'), async () => {
      this.writing = true;
      try {
        // Declined (Open the File) or refused: the view of a file that is another one now is closed, unless it holds work.
        if (await this.open(path, repository, true, true) !== 'opened' && !this.edited) this.panel?.dispose();
      } finally {
        this.writing = false;
      }
    });
  }

  /**
   * REQ-DIF-104: Switch to VS Code's Merge Editor. The file the view is merging, once the view is closed — after
   * *Discard and Switch* when it holds resolution work — or undefined when nothing is to switch.
   */
  async handOver(): Promise<vscode.Uri | undefined> {
    const panel = this.panel;
    if (!panel?.active || !this.repository) return undefined;
    const file = vscode.Uri.file(join(this.repository.root, this.path));
    await this.reported();
    if (this.panel !== panel) return undefined;
    if (this.edited) {
      const version = this.mergedVersion;
      const discardAndSwitch = vscode.l10n.t('Discard and Switch');
      const picked = await askEither(this.questions, {
        ...titled(vscode.l10n.t('The merge of {0} has resolution work that is not saved.', onOneLine(this.path)), vscode.l10n.t('Discard it and switch to VS Code\'s merge editor?')),
        buttons: [discardAndSwitch], local: true, repository: null,
      });
      if (picked !== discardAndSwitch || this.panel !== panel) return undefined;
      if (this.mergedVersion !== version) {
        changedMeanwhile(discardAndSwitch);
        return undefined;
      }
    }
    // Discarded already: closing does not ask again (REQ-CNF-043).
    this.edited = false;
    panel.dispose();
    return file;
  }

  /**
   * REQ-CNF-043: closing the tab leaves the file as it was, asking first only when something was changed. VS Code closes the
   * tab before it says so, so this asks in the popup, and Cancel opens the view again with its text and its decisions.
   */
  private async closed(panel: vscode.WebviewPanel): Promise<void> {
    if (this.panel !== panel) return;
    const { repository, path, opened, merged: text, boxes, lastData: data, edited } = this;
    this.panel = undefined;
    this.questions = undefined;
    // Nothing of the closed view is kept: its text, its column documents, its page data.
    this.merged = '';
    this.boxes = undefined;
    this.edited = false;
    this.uris = [];
    this.lastData = undefined;
    this.onReported?.();
    if (!edited || !repository) return;
    const asked = this.exitQuestion();
    if (await askEither(undefined, asked) === asked.buttons[0]) return;
    const now = this.repositories.atRoot(repository.root) ?? repository;
    if (data && opened && boxes) this.show(now, { ...data, kept: { text, boxes } }, opened, false);
    else await this.open(path, now);
  }

  private async text(repository: Repository, args: string[]): Promise<string | null> {
    let out = '';
    const result = await this.repositories.git.run(args, { cwd: repository.root, onStdout: (chunk) => (out += chunk) });
    return result.exitCode === 0 ? out : null;
  }
}
