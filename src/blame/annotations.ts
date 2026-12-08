import { diffTabsShowing } from '../diff/tabs';
import * as vscode from 'vscode';
import {
  blameArgs, parseBlame, formatAuthor, annotationWidth, padAnnotation,
  ageFraction, timeRange, lineCountMismatch, blamedLineCount, attributedToMerge, agreeingLines,
  blameUnavailable, annotationActionLinks,
  type Blame, type BlameCommit, type ColourMode, type NameFormat,
} from '../core/blame/blame';
import {
  annotationLines, annotationFor, authorColour, authorColours, columnAnnotation,
  DEFAULT_COLUMNS, MAX_COLUMN,
  type AnnotationColumns,
  hoverWindow, annotationHeader, type AnnotationKind,
} from '../core/blame/presentation';
import { SCHEME, decodeQuery, titledRevision } from '../core/diff/revision';
import { BlamePane, type PaneRow } from './pane';
import { shallowNotice, shallowWarning } from '../core/repository/state';
import { localise } from '../l10n';
import { expandChoices } from '../core/l10n/plural';
import { isCommitHash } from '../core/log/menu';
import { blameOptions, blameOptionsChanged, onDidChangeBlameOptions, sessionHidden } from './ignore-revs';
import { BoundedCache } from '../core/cache/bounded';
import { abortOn } from '../git/operations';
import { SignatureLookup } from '../git/signatures';
import type { SignatureBadge } from '../core/log/details';
import { read, readMigrated } from '../settings';
import { preferCommitDate, blamePresentation } from '../core/renamed-settings';
import type { RepositoryManager } from '../repository/manager';
import { safeWindow } from '../notify/messages';
import { localMoment } from '../core/blame/columns';

/**
 * Per-line blame annotations (REQ-BLM-001…006, REQ-BLM-010…015).
 *
 * **This is not a pinned gutter, and REQ-BLM-002 requires saying so.** VS Code has no API
 * for a second gutter column, so the annotations are `before` attachments on each line:
 * they are part of the text flow and scroll horizontally with it. Padding them to one
 * width makes the code line up, which is most of what a gutter gives you, but the
 * compromise is real and visible, and users of other blame extensions report it. The README says this too; it is not a detail to discover.
 */
/**
 * How many documents keep their blame (REQ-PERF-010's documented bound).
 *
 * A `Blame` holds one entry per line, so a 5 000-line file is 5 000 objects and the cache is
 * the largest thing this class owns. Eight is past any plausible number of files a person is
 * reading blame in at once, and the cost of being wrong is one `git blame` re-run rather
 * than a wrong answer.
 */
const BLAME_DOCUMENTS = 8;

/**
 * One decoration type and the ranges it was drawn over (REQ-BLM-029).
 *
 * The ranges are kept because a decoration belongs to an *editor*, not to a document: putting
 * them back on a new editor needs both halves, and rebuilding them would mean a fresh `layout`
 * and a fresh set of types on every tab change.
 */
interface DrawnDecoration {
  readonly type: vscode.TextEditorDecorationType;
  /** Ranges only; the hover is added per editor, for the lines near its view. */
  readonly options: readonly vscode.DecorationOptions[];
}


/** Every visible editor showing one document. A split has two, and both are drawn. */
function editorsFor(uri: vscode.Uri): readonly vscode.TextEditor[] {
  const key = uri.toString();
  return vscode.window.visibleTextEditors.filter((editor) => editor.document.uri.toString() === key);
}

/**
 * Whether this editor is a side of a comparison on screen: a diff tab or a row of the
 * review window. A diff side has no `viewColumn` (measured in 1.142: `undefined`, where an editor in
 * a tab of its own has its group's), and `TextEditor` says nothing else about it.
 */
function inDiff(editor: vscode.TextEditor): boolean {
  return editor.viewColumn === undefined && diffTabsShowing(editor.document.uri, true).length > 0;
}

/** The blame settings that change `git blame`'s arguments, so a change means running it again. */
const BLAME_ARGUMENT_SETTINGS = ['ignoreWhitespace', 'detectMoves'] as const;

/**
 * How an annotation is drawn, from the `blame.*` settings: the editor's column and the comparison
 * views' columns (REQ-BLM-030) read the same ones.
 */
export function annotationOptions(): { mode: ColourMode; format: NameFormat; useCommitterTime: boolean; columns: { hash: boolean; time: boolean } } {
  return {
    mode: (read<string>('blame.colorMode') ?? 'order') as ColourMode,
    format: (read<string>('blame.nameFormat') ?? 'full') as NameFormat,
    // One setting for the Log and Blame; Blame's old `blame.useCommitterTime` while it is unset.
    useCommitterTime: readMigrated<boolean>('preferCommitDate', preferCommitDate('blame.useCommitterTime')),
    columns: { hash: read<boolean>('blame.showHash') ?? false, time: read<boolean>('blame.showTime') ?? false },
  };
}

export class BlameAnnotations implements vscode.Disposable {
  /**
   * The decoration types drawn for each document, keyed by its uri (REQ-BLM-027).
   *
   * **Per document, and that is the fix rather than the shape.** One flat map held every
   * annotated document's types together, and both `clear` and `render` disposed all of it — so
   * annotating a second file erased the first's annotations while its cached blame survived,
   * leaving `isAnnotated` saying yes about a document with nothing on it. Reported as
   * *"sometimes it just apears for a very short time and then is gone (but then I have to hide
   * it to be able to annotate again)"*. The flat map also silently dropped a type, undisposed,
   * whenever two documents produced the same appearance key.
   */
  private readonly decorations = new Map<string, DrawnDecoration[]>();
  private readonly active = new BoundedCache<string, Blame>(BLAME_DOCUMENTS);
  /** The roots last seen, so a state refresh is not mistaken for a repository change. */
  private roots = '';
  private readonly subscriptions: vscode.Disposable[] = [];
  private currentLineDecoration: vscode.TextEditorDecorationType | undefined;
  /** REQ-PERF-007: the blame in flight per document, so a new one can cancel it. */
  private readonly running = new Map<string, vscode.CancellationTokenSource>();
  /**
   * Documents annotated from a diff. Their annotation belongs to the diff: it is not
   * drawn on a plain editor of the same file, and it goes when the last diff showing it closes.
   */
  private readonly fromDiff = new Set<string>();
  /** REQ-BLM-025: the mode that leaves the line's own text where it is. */
  private readonly pane = new BlamePane();
  /**
   * REQ-GIT-005: annotations of a shallow clone can name the wrong commit, so while one is on
   * screen a warning says so and offers the way out.
   */
  private readonly shallowItem = vscode.window.createStatusBarItem('gongjubao.blameShallow', vscode.StatusBarAlignment.Left);

  constructor(private readonly repositories: RepositoryManager) {
    this.shallowItem.name = vscode.l10n.t('Shallow repository');
    this.shallowItem.text = `$(warning) ${localise(shallowNotice())}`;
    this.shallowItem.tooltip = localise(shallowWarning('blame'));
    this.shallowItem.command = 'gongjubao.unshallowRepository';
    this.shallowItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    this.subscriptions.push(
      // REQ-BLM-011, REQ-BLM-034: the session list, the ignore-revs file or git's arguments changed.
      onDidChangeBlameOptions(() => void this.rerun()),
      this.pane,
      this.shallowItem,
      this.annotationsChanged.event(() => this.showShallow()),
      vscode.window.onDidChangeActiveTextEditor(() => this.showShallow()),
      repositories.onDidChange(() => this.showShallow()),
      // REQ-BLM-014: once the document is modified the annotations are stale. Cleared
      // rather than recomputed on every keystroke — a blame per character would be
      // unusable, and a wrong annotation left visible is what the requirement forbids.
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.contentChanges.length > 0) this.clear(event.document.uri);
      }),
      vscode.window.onDidChangeTextEditorSelection((event) => {
        if (this.presentation === 'currentLine') void this.renderCurrentLine(event.textEditor);
      }),
      /**
       * REQ-BLM-029: a document that is annotated may acquire an editor that is not.
       *
       * The symptom: *"when annotating a file, then opening
       * another file … then closing this new file, the first file will be without annotations
       * again … but through vscode, I can only 'disable the annotations'"*. The context key was
       * right and the drawing was gone, which is the signature of a lost association rather
       * than of anything being cleared.
       */
      vscode.window.onDidChangeVisibleTextEditors(() => this.reapplyVisible()),
      // An annotation made in a diff does not outlive the diff.
      vscode.window.tabGroups.onDidChangeTabs(() => {
        for (const key of [...this.fromDiff]) if (diffTabsShowing(vscode.Uri.parse(key)).length === 0) this.clear(vscode.Uri.parse(key));
      }),
      // The hovers follow the view. Debounced, because a scroll fires this per frame.
      vscode.window.onDidChangeTextEditorVisibleRanges(({ textEditor }) => {
        const drawn = this.decorations.get(textEditor.document.uri.toString());
        if (!drawn) return;
        clearTimeout(this.scrolled.get(textEditor));
        this.scrolled.set(textEditor, setTimeout(() => {
          this.scrolled.delete(textEditor);
          const current = this.decorations.get(textEditor.document.uri.toString());
          if (current) this.apply(textEditor, current);
        }, 50));
      }),
      // REQ-PERF-010: cleared when the repositories change. The event also fires on every
      // state refresh — a save, a commit, a fetch — and clearing there would re-run
      // `git blame` on the open file constantly, which is a performance regression written
      // into a performance requirement. So it compares the roots and clears only when the
      // set of them actually differs.
      repositories.onDidChange((all) => {
        const roots = all.map((repository) => repository.root).join('\n');
        if (roots === this.roots) return;
        this.roots = roots;
        this.active.clear();
        this.signatureLookup?.reset();
      }),
      /**
       * REQ-BLM-005 and REQ-BLM-023: a changed option applies to what is on screen now, not on
       * the next annotate. Display options redraw from the blame
       * already held; options that change git's own arguments run blame again.
       */
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (!event.affectsConfiguration('gongjubao.blame') && !event.affectsConfiguration('gongjubao.preferCommitDate')) return;
        const rerun = BLAME_ARGUMENT_SETTINGS.some((key) => event.affectsConfiguration(`gongjubao.blame.${key}`));
        // Git's arguments changed: every blame asks again, the comparisons' strips too (REQ-BLM-034).
        if (rerun) {
          blameOptionsChanged();
          return;
        }
        for (const editor of vscode.window.visibleTextEditors) {
          const key = editor.document.uri.toString();
          const blame = this.active.get(key);
          if (!blame) continue;
          this.render(editor, blame);
        }
      }),
    );
  }

  /** When each running blame began, for Dump Diagnostics. */
  private readonly runningSince = new Map<string, number>();

  /** Dump Diagnostics: the blames running and the documents annotated. */
  diagnostics(): unknown {
    const now = Date.now();
    return {
      running: [...this.runningSince].map(([uri, since]) => ({ uri, ageMs: now - since })),
      annotated: [...this.active.keys()],
    };
  }

  /** The revision each annotated document was blamed at, so a re-run keeps it. */
  private readonly revisions = new Map<string, string | undefined>();

  /**
   * REQ-BLM-010: which blame each annotated document holds, for its header and its
   * tint, and REQ-BLM-013's line counts when the blame and the document disagree.
   */
  private readonly kinds = new Map<string, { kind: AnnotationKind; mismatch?: { annotated: number; inDocument: number } }>();
  /** The kind an annotate tab is opened for, read when its blame lands. */
  private readonly pendingKinds = new Map<string, AnnotationKind>();
  private readonly headersChanged = new vscode.EventEmitter<void>();

  /** The header line of an annotated document, localised; undefined when it is not annotated. */
  headerFor(uri: vscode.Uri): string | undefined {
    const held = this.kinds.get(uri.toString());
    if (!held || !this.active.has(uri.toString())) return undefined;
    return annotationHeader(held.kind, held.mismatch).map(localise).join(' — ');
  }

  /**
   * The header as a line above the file: a CodeLens on line 1, with no command. VS Code has no
   * other way to put text above an editor's first line; the column cannot hold it, since every
   * row of the column belongs to a line of the file.
   *
   * ponytail: a user with `editor.codeLens` off sees no header, only the tint. Upgrade path: the
   * header in the editor's title through a contributed `editor/title` entry, if one is wanted.
   */
  readonly headerLenses: vscode.CodeLensProvider = {
    onDidChangeCodeLenses: this.headersChanged.event,
    provideCodeLenses: (document) => {
      const header = this.headerFor(document.uri);
      return header === undefined
        ? []
        : [new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), { title: header, command: '' })];
    },
  };

  /**
   * Where the annotations go (REQ-BLM-025).
   *
   * A setting rather than a rebuild, which the requirement says in those words: *"the mode in
   * use MUST be a setting"*. `column` stays the default because REQ-BLM-002 mandates that
   * column and a default that silently opens a second editor group is not a bug fix.
   * `currentLine` (REQ-BLM-015) is the caret's line only; it is a value here, where
   * `blame.currentLine` was a setting of its own, which a user's settings file still turns on while
   * this one is unset.
   */
  private get presentation(): 'column' | 'pane' | 'currentLine' {
    const value = readMigrated<string>('blame.presentation', blamePresentation);
    return value === 'pane' || value === 'currentLine' ? value : 'column';
  }


  /**
   * REQ-BLM-001: toggle annotation for the active editor.
   *
   * REQ-PERF-007 requires blame to be cancellable throughout, and a cancellation nobody can
   * ask for is not one — so this is where the affordance lives. `ProgressLocation.Window` is
   * the status bar rather than a notification, which is what `HistoryView.load` uses for the
   * same reason: a blame of a short file finishes before anyone reads it, and a modal for that
   * would be worse than no progress at all.
   */
  /**
   * REQ-BLM-023: the whole commit, on hover, whatever the column is showing.
   *
   * *"Show the time and hash when you hover over the name and date."* The column is the
   * width the code pays for and the hover is free, so everything taken out of the one goes
   * into the other — and it carries the hash and the timestamp **whether or not**
   * `blame.showHash` and `blame.showTime` are on, because a setting that hid a fact
   * everywhere would be a setting that loses it.
   */
  private hoverFor(commit: BlameCommit, file: vscode.Uri, line: number): vscode.MarkdownString {
    // Local, in the form every blame date takes.
    const moment = (seconds: number) => { const { date, time } = localMoment(seconds); return `${date} ${time}`; };
    // Git's text goes in through `appendText`, which escapes it: REQ-ARC-030's rule about
    // untrusted content reaches a hover as much as a webview, and a commit subject written as
    // a command link must stay text — more so now the hover runs commands of its own.
    const hover = new vscode.MarkdownString();
    hover.appendMarkdown('**');
    hover.appendText(commit.summary);
    hover.appendMarkdown(`**\n\n\`${commit.hash}\``);
    // REQ-LOG-115: the signature beside the hash, as the Log shows it — once known.
    const signature = this.signatures.known(commit.hash);
    if (signature) hover.appendText(` · ${signatureWords(signature)}`);
    hover.appendMarkdown('\n\n');
    hover.appendText(`${commit.author} <${commit.authorEmail}> · ${moment(commit.authorTime)}`);
    if (commit.committerTime !== commit.authorTime) {
      hover.appendMarkdown('\n\n');
      hover.appendText(`Committed ${moment(commit.committerTime)}`);
    }
    // REQ-BLM-010: the annotation's own actions, for this line's commit. Not for a line not
    // committed yet: git blames it on the all-zero hash, which none of them can act on.
    if (!/^0+$/.test(commit.hash)) {
      const links = annotationActionLinks(commit.hash, file.toString(), line);
      hover.appendMarkdown(`\n\n---\n\n${links.map((link) => `[${link.title}](${link.href})`).join(' · ')}`);
      // Trusted for exactly these commands and no other, so the links run and nothing else can.
      hover.isTrusted = { enabledCommands: links.map((link) => link.id) };
    } else {
      hover.isTrusted = false;
    }
    hover.supportHtml = false;
    return hover;
  }

  /**
   * REQ-BLM-024: everything the annotation identifies, as text to put on the clipboard.
   *
   * The full hash rather than the abbreviation the column shows, and the author's address —
   * this is the form somebody pastes into a bug report or a `git show`, which is why it is a
   * separate action from **Copy Revision Number** rather than a longer version of it.
   */
  detailsAt(uri: vscode.Uri, hash: string): string | null {
    const commit = this.active.get(uri.toString())?.commits.get(hash);
    if (!commit) return null;
    const when = new Date(commit.authorTime * 1000).toISOString();
    return [
      commit.hash,
      `${commit.author} <${commit.authorEmail}>`,
      when,
      commit.summary,
    ].join('\n');
  }

  /** REQ-BLM-020: whether this editor shows annotations; a diff's are not a plain editor's. */
  shows(editor: vscode.TextEditor): boolean {
    const key = editor.document.uri.toString();
    return this.active.has(key) && (!this.fromDiff.has(key) || inDiff(editor));
  }

  /** REQ-BLM-020: whether this extension is annotating that document right now. */
  isAnnotated(uri: vscode.Uri): boolean {
    return this.active.has(uri.toString());
  }

  /**
   * The documents with annotations drawn, for a test that cannot read a decoration
   * (REQ-BLM-027).
   *
   * There is no API for asking an editor what is decorating it, and the invariant the field
   * report broke is precisely that this and `isAnnotated` agree for **every** document rather
   * than only for the most recently rendered one.
   */
  get drawnDocuments(): string[] {
    return [...this.decorations.keys()];
  }

  /** Whether the shallow warning is showing, for a test (REQ-GIT-005). */
  get shallowWarningShown(): boolean {
    return this.shallowShown;
  }
  private shallowShown = false;

  private showShallow(): void {
    const editor = vscode.window.activeTextEditor;
    const shown = editor !== undefined && this.active.has(editor.document.uri.toString())
      && this.repositories.locate(editor.document.uri)?.repository.state.shallow === true;
    this.shallowShown = shown;
    if (shown) this.shallowItem.show();
    else this.shallowItem.hide();
  }

  private readonly annotationsChanged = new vscode.EventEmitter<void>();
  /** Fires when annotations appear or disappear, so the context key can follow. */
  readonly onDidChangeAnnotations = this.annotationsChanged.event;

  async toggle(editor: vscode.TextEditor, revision?: string): Promise<void> {
    const key = editor.document.uri.toString();
    // From the other kind of editor (plain after a diff's annotation, or the reverse) it re-annotates rather than hides.
    if (this.active.has(key) && revision === undefined && this.fromDiff.has(key) === inDiff(editor)) {
      this.clear(editor.document.uri);
      return;
    }
    await safeWindow.withProgress(
      {
        location: vscode.ProgressLocation.Window,
        title: vscode.l10n.t('Blaming {0}…', editor.document.uri.path.split('/').at(-1) ?? ''),
        cancellable: true,
      },
      (_progress, token) => this.annotate(editor, revision, token),
    );
  }

  /**
   * REQ-BLM-001, REQ-PERF-007: annotate the file, cancellably.
   *
   * **The cancellation is the half of REQ-PERF-007 that was missing entirely.** The budget
   * clause — 2 000 ms on a 5 000-line file — is unmet and measured elsewhere; *"and MUST be
   * cancellable throughout"* was not implemented at all. `git blame` on a long file in a large
   * repository is seconds of work, and until now nothing could stop it: the user waited, and a
   * second annotate queued behind the first.
   *
   * Two things make it cancellable rather than merely interruptible. The token reaches
   * `GitExecutor` as an `AbortSignal`, which kills the **process group** — `git blame` spawns
   * nothing today, but the executor's own contract is the one to use rather than a narrower
   * one that stops working when it does. And the run is registered per document, so a second
   * annotate of the same file cancels the first instead of racing it: two blames of one
   * document can only disagree, and the later request is the one the user meant.
   */
  async annotate(
    editor: vscode.TextEditor,
    revision?: string,
    token?: vscode.CancellationToken,
  ): Promise<void> {
    // A revision tab (REQ-BLM-010) is not in the working tree: its repository, path
    // and revision are in its address.
    const uri = editor.document.uri;
    const ref = uri.scheme === SCHEME ? decodeQuery(uri.path, uri.query) : undefined;
    if (ref && ref.revision.kind === 'commit') revision ??= ref.revision.rev;
    const target = ref ? { root: ref.repositoryRoot, path: ref.path } : this.repositories.locate(uri);
    if (!target) {
      // REQ-BLM-028: the command completed successfully having done nothing, and the progress
      // indicator it runs inside appeared and vanished within a frame. Which of the two
      // reasons it was decides whether waiting is worth anything.
      void safeWindow.showInformationMessage(
        localise(blameUnavailable(this.repositories.scanning)));
      return;
    }
    if (revision !== undefined && !isCommitHash(revision)) return;

    const key = editor.document.uri.toString();
    if (inDiff(editor)) this.fromDiff.add(key);
    else this.fromDiff.delete(key);
    // Supersede rather than queue: the previous blame of this document is now answering a
    // question nobody is asking.
    this.running.get(key)?.cancel();
    const cancellation = new vscode.CancellationTokenSource();
    this.running.set(key, cancellation);
    this.runningSince.set(key, Date.now());
    token?.onCancellationRequested(() => cancellation.cancel());

    try {
      await this.annotateWith(editor, target, revision, cancellation.token);
    } finally {
      if (this.running.get(key) === cancellation) {
        this.running.delete(key);
        this.runningSince.delete(key);
      }
      cancellation.dispose();
    }
  }

  /** REQ-PERF-007: the work, with a token threaded through every await that can be long. */
  private async annotateWith(
    editor: vscode.TextEditor,
    target: { root: string; path: string },
    revision: string | undefined,
    token: vscode.CancellationToken,
  ): Promise<void> {
    const options = await blameOptions(this.repositories.git, target.root);
    if (token.isCancellationRequested) return;
    const stdout = await this.repositories.git.text(
      blameArgs(target.path, options, revision),
      { cwd: target.root, signal: abortOn(token) },
    );
    // A cancelled run has no answer, and `text` returns `''` for a killed process — which
    // would otherwise parse to an empty blame and clear the annotations the user was reading.
    if (token.isCancellationRequested) return;
    const blame = parseBlame(stdout);

    // REQ-BLM-013: a mismatch is reported and **not** cleared. Rendering every
    // line anyway would attribute lines to the wrong commit with nothing to say so; clearing
    // took the annotation away. A line whose number and text agree keeps its commit, every
    // other line is blank, and the header gives the counts and the likely cause.
    const document = editor.document;
    const inDocument = blamedLineCount(document.lineCount, document.lineAt(document.lineCount - 1).text);
    const mismatch = lineCountMismatch(blame.lines.length, inDocument, target.path);
    const key = document.uri.toString();
    const shown: Blame = mismatch
      ? { ...blame, lines: agreeingLines(blame.lines, Array.from({ length: inDocument }, (_, i) => document.lineAt(i).text)) }
      : blame;
    if (mismatch) void safeWindow.showWarningMessage(localise(mismatch));

    const kind: AnnotationKind = this.pendingKinds.get(key) ?? this.kinds.get(key)?.kind
      ?? (revision === undefined ? { kind: 'working' } : { kind: 'revision', hash: revision, date: '' });
    this.pendingKinds.delete(key);
    this.kinds.set(key, mismatch ? { kind, mismatch: { annotated: blame.lines.length, inDocument } } : { kind });
    this.active.set(key, shown);
    this.revisions.set(key, revision);
    this.annotationsChanged.fire();
    this.headersChanged.fire();
    this.render(editor, shown);
  }

  private render(editor: vscode.TextEditor, blame: Blame): void {
    // REQ-BLM-015: the caret's line only, neither the column nor the pane.
    if (this.presentation === 'currentLine') {
      this.disposeDecorations(editor.document.uri);
      void this.pane.close(editor.document.uri);
      void this.renderCurrentLine(editor);
      return;
    }
    this.currentLineDecoration?.dispose();
    this.currentLineDecoration = undefined;
    const revisionTint = (this.kinds.get(editor.document.uri.toString())?.kind.kind ?? 'working') !== 'working';
    // REQ-BLM-021 and REQ-BLM-023: one annotation per run, and only the columns asked for.
    const { mode, format, useCommitterTime, columns } = annotationOptions();
    const { oldest, newest } = timeRange(blame.commits, useCommitterTime);
    /**
     * REQ-BLM-026: the identity flush left, the moment flush right, in one bounded column.
     *
     * The width is the **narrowest that fits**, capped at `MAX_COLUMN`, not the cap itself:
     * every character of the column is subtracted from the code beside it, so a file whose
     * names and dates fit in twenty-eight characters gets twenty-eight. `annotationWidth` then
     * pads the run marks to match, which is REQ-BLM-002's one width for every row.
     */
    const parts = (hash: string) =>
      this.annotationParts(blame, hash, format, useCommitterTime, columns);
    const natural = blame.lines.reduce((widest, line) => {
      const { left, right } = parts(line.hash);
      return Math.max(widest, [...left].length + 1 + [...right].length);
    }, 1);
    const columnWidth = Math.min(natural, MAX_COLUMN);
    const texts = annotationLines(blame.lines, (hash) => columnAnnotation(parts(hash), columnWidth),
      this.presentation === 'pane');
    // REQ-BLM-002: one width for every row, so the code lines up.
    const width = annotationWidth(texts);

    /**
     * REQ-BLM-026: a colour per author, distinct **within this file**.
     *
     * `authorColour` alone is stable and collides, and the two authors who collide are exactly
     * the two the reader is trying to tell apart. Seeded by it, resolved here, in order of
     * first appearance down the file — so a face keeps its colour where the palette allows and
     * never shares one while a colour is free.
     */
    const colours = authorColours(
      blame.lines.map((line) => blame.commits.get(line.hash)?.authorEmail ?? '').filter(Boolean),
    );
    // The author's text colour, not the Log's lane colour it is chosen by. The lane
    // colours are VS Code's chart colours, which read at 1.5:1 to 3.8:1 on the built-in light
    // themes (orange is translucent in most); `blameAuthorN` names, per theme kind, a theme
    // colour of the same hue that clears REQ-A11Y-005's 4.5:1 on the band (measured, UT-A11Y-005).
    const colourOf = (commit: BlameCommit): string =>
      (colours.get(commit.authorEmail.trim().toLowerCase()) ?? authorColour(commit.authorEmail)).replace('graphLane', 'blameAuthor');

    /**
     * REQ-BLM-025: the same annotations, in a pane, with the file's own editor untouched.
     *
     * The rows are built from exactly what the column would have shown — same runs, same
     * columns, same colours — because the mode is about *where* the annotation is, not what
     * it says. Padding is dropped: nothing follows the text in a pane, so a uniform width
     * would only add trailing spaces to a document.
     */
    if (this.presentation === 'pane') {
      // Whatever the column had drawn for *this* document is now wrong about where it is.
      this.disposeDecorations(editor.document.uri);
      void this.pane.show(editor, blame.lines.map((line, index): PaneRow => {
        const commit = blame.commits.get(line.hash);
        return {
          text: texts[index] ?? '',
          colour: mode === 'author' && commit ? colourOf(commit) : null,
          shade: mode === 'hide' || mode === 'author' || !commit
            ? null
            : ageFraction(useCommitterTime ? commit.committerTime : commit.authorTime, oldest, newest),
          ...(commit ? { hover: this.hoverFor(commit, editor.document.uri, line.line) } : {}),
        };
      }));
      return;
    }
    // Back in the column: a pane left over from the other mode is describing a layout the
    // user has just turned off.
    void this.pane.close(editor.document.uri);

    // One decoration type per distinct appearance, reused across every line that shares
    // it: VS Code applies one type to many ranges cheaply, and creating one per line does
    // not scale on a long file.
    //
    // The grouping carries `text` and `shade` as fields rather than encoding them into the
    // key. An earlier version keyed on `${text} ${shade}` and split the key back on a
    // space — and the annotation text is full of spaces, so every row would have rendered
    // as its first token alone.
    interface Appearance {
      readonly text: string;
      readonly shade: number;
      /** REQ-BLM-022: the author's own colour id, in Colour by Author. */
      readonly colour: string | null;
      /**
       * REQ-BLM-023: the hover carries the full identity whatever the columns show.
       *
       * `DecorationOptions` rather than plain ranges, because a decoration *type* has one
       * `hoverMessage` for every range it covers — and these types are shared by every line
       * that renders the same way, which for a continuation mark is every run in the file.
       * Per-range options is the only way for the hover to be about the line it is on.
       */
      readonly options: vscode.DecorationOptions[];
    }
    const byAppearance = new Map<string, Appearance>();
    const commitAt = new Map<number, BlameCommit>();

    blame.lines.forEach((line, index) => {
      const commit = blame.commits.get(line.hash);
      const shade = mode === 'hide' || !commit
        ? 0
        : mode === 'author'
          ? authorShade(commit.authorEmail)
          : ageFraction(useCommitterTime ? commit.committerTime : commit.authorTime, oldest, newest);
      /**
       * REQ-BLM-022: *"each Author name shall be a different color … each Author with the
       * same name shall be the same color."*
       *
       * A contributed colour id rather than a shade, so it is the theme's colour and not one
       * computed here — [REQ-A11Y-010](#21-accessibility-theming-and-localisation) allows no
       * literal colours. The age tint stays for Colour by Order, which is a *gradient* and
       * has no palette to draw from; this replaces the foreground in Colour by Author, where
       * six distinguishable hues say more than six shades of grey.
       */
      const colour = mode === 'author' && commit ? colourOf(commit) : null;
      const text = padAnnotation(texts[index] ?? '', width);
      const key = `${text}\u001f${shade.toFixed(2)}\u001f${colour ?? ''}`;
      const existing = byAppearance.get(key);
      const option: vscode.DecorationOptions = { range: new vscode.Range(line.line - 1, 0, line.line - 1, 0) };
      if (commit) commitAt.set(line.line - 1, commit);
      if (existing) existing.options.push(option);
      else byAppearance.set(key, { text, shade, colour, options: [option] });
    });

    this.disposeDecorations(editor.document.uri);
    const drawn: DrawnDecoration[] = [];
    for (const appearance of byAppearance.values()) {
      const type = vscode.window.createTextEditorDecorationType({
        before: {
          contentText: appearance.text,
          /**
           * **A column with an edge, rather than text glued to the code** (REQ-BLM-002).
           *
           * The ask: *"it should be a panel
           * style … and the code should be right from all of it, not in the same area."* The
           * annotation already occupies its own uniform-width column — every row is padded to
           * one width, so the code starts at the same column on every line — and what was
           * missing is that it did not look like one.
           *
           * What makes it a column is the pair: **a uniform width** — every row padded with
           * non-breaking spaces, which is what `padAnnotation` had to be corrected to do — and
           * **a ground of its own**, the theme's widget background — `editorGutter.background`
           * was the obvious pick and is invisible, because in most themes it *is* the editor's
           * background — so the block reads as a
           * panel and the `1em` margin is the gap between it and the code. The colour is a
           * `ThemeColor`, never a literal: REQ-ARC-032's rule is about stylesheets and the
           * same reasoning applies here, where a fixed colour would be invisible in one theme
           * and shouting in another.
           *
           * **No border, and not for want of trying.** A right-edge divider needs a per-side
           * border, and a decoration attachment takes only the CSS `border` shorthand — the
           * `textDecoration: 'none; border-right: …'` trick that the rest of the ecosystem uses
           * to smuggle declarations is refused by this project's own architecture gate
           * (REQ-ARC-013), and rightly: a field that says what it is for should mean it.
           *
           * **The ceiling, and it is the platform's.** This is still a `before` attachment,
           * which is part of the line's content: it scrolls horizontally with the text. A
           * column to the *left of the line numbers* — the other half of the drawing — is not
           * something VS Code offers at all; the glyph margin there is sized at
           * `glyphMarginDecorationLaneCount * lineHeight` and holds icons, not text. The mode
           * that truly never touches the code is `blame.presentation: pane` (REQ-BLM-025).
           */
          margin: '0 1em 0 0',
          /**
           * The box spans the whole line, so a run's rows join into one band with
           * no gap between them. A `width` or `height` makes VS Code draw the attachment as an
           * inline-block (read in 1.141's `getCSSTextForModelDecorationClassName`), and `100%`
           * is then the height of the line's own block, which VS Code sets to the line height.
           */
          height: '100%',
          color: new vscode.ThemeColor(appearance.colour ?? 'editorLineNumber.foreground'),
          // Age tint. Alpha over the editor's own background rather than a fixed colour,
          // so it stays legible in every theme — REQ-ARC-032's rule reaches decorations.
          //
          // Not in Colour by Author: the author's hue is the carrier there, and a background
          // wash behind six different foregrounds is what takes one of them below
          // REQ-A11Y-005's contrast.
          // The column's own ground, so it reads as a panel beside the code rather than as
          // part of it — replaced by the age tint in Colour by Order, which *is* a background.
          // REQ-BLM-010: a revision's column has a tint of its own, whatever the colour
          // mode, so a tab blamed at a revision never reads as the working tree's.
          ...(revisionTint
            ? { backgroundColor: new vscode.ThemeColor('gongjubao.blameRevisionBackground') }
          // In Colour by Author the run's band is its author's hue, faint
          // (`gongjubao.blameBandN`, contributed beside `graphLaneN`). The widget background
          // it replaces is one shade off the editor's in VS Code's own dark theme, so a band
          // drawn in it was there and could not be seen.
            : mode === 'author' && appearance.colour
            ? { backgroundColor: new vscode.ThemeColor(appearance.colour.replace('blameAuthor', 'blameBand')) }
            : mode === 'hide' || mode === 'author'
            ? { backgroundColor: new vscode.ThemeColor('editorWidget.background') }
            : { backgroundColor: `rgba(127,127,127,${(0.25 * (1 - appearance.shade)).toFixed(2)})` }),
        },
        /**
         * An empty line's indent guides were drawn inside the column. VS Code places a guide there
         * from column 1's measured left (`indentGuides.ts`). On an empty line that holds only a `before`
         * attachment, column 1 maps to a part that does not exist (`viewLineRenderer.ts`: the parts are the
         * attachments, column 1 is the one after the last `before`), so the measurement fails and the guide
         * lands at 0, under the annotation. An `after` attachment gives column 1 a part to the right of the
         * column. It holds a zero-width space, so nothing shows and no line gets wider.
         */
        after: { contentText: '​' },
      });
      drawn.push({ type, options: appearance.options });
    }
    this.decorations.set(editor.document.uri.toString(), drawn);
    // Built on first need, then kept, so a scroll back costs nothing.
    const uri = editor.document.uri;
    // A hover is rebuilt once its commit's signature arrives; until then it is asked for.
    const built = new Map<number, { hover: vscode.MarkdownString; signature: SignatureBadge | null | undefined }>();
    const unsigned = this.unknownSignatures.get(uri.toString()) ?? new Set<string>();
    this.unknownSignatures.set(uri.toString(), unsigned);
    this.hovers.set(uri.toString(), (line) => {
      const commit = commitAt.get(line);
      if (!commit) return undefined;
      const signature = this.signatures.known(commit.hash);
      if (signature === undefined && !/^0+$/.test(commit.hash)) unsigned.add(commit.hash);
      let cached = built.get(line);
      if (!cached || cached.signature !== signature) {
        built.set(line, cached = { hover: this.hoverFor(commit, uri, line + 1), signature });
      }
      return cached.hover;
    });
    // **Every editor showing this document, not the one that asked** (REQ-BLM-029). With the
    // file open in a split, decorating only the caller takes them off the other pane — the
    // shape of REQ-BLM-027's mistake, one level down.
    for (const showing of editorsFor(editor.document.uri)) this.apply(showing, drawn);
  }

  /** Put the types this document already has onto one editor (REQ-BLM-029). */
  private apply(editor: vscode.TextEditor, drawn: readonly DrawnDecoration[]): void {
    const key = editor.document.uri.toString();
    if (this.fromDiff.has(key) && !inDiff(editor)) return;
    const hoverAt = this.hovers.get(key);
    const near = hoverWindow(editor.visibleRanges.map((range) => ({ start: range.start.line, end: range.end.line })));
    const lines: number[] = [];
    for (const { type, options } of drawn) {
      editor.setDecorations(type, hoverAt === undefined ? options : options.map((option) => {
        const line = option.range.start.line;
        const hoverMessage = near(line) ? hoverAt(line) : undefined;
        if (!hoverMessage) return option;
        lines.push(line);
        return { ...option, hoverMessage };
      }));
    }
    this.hovered.set(editor, lines);
    // One signature lookup for the window's commits the hovers above did not know.
    const unknown = this.unknownSignatures.get(key);
    const root = unknown && unknown.size > 0 ? this.repositories.locate(editor.document.uri)?.root : undefined;
    if (unknown && root !== undefined) {
      void this.signatures.request([...unknown], () => root);
      unknown.clear();
    }
    const seen = this.appliedTo.get(key) ?? new WeakSet<vscode.TextEditor>();
    seen.add(editor);
    this.appliedTo.set(key, seen);
  }

  /**
   * Which editors this extension has drawn a document's annotations on (REQ-BLM-029).
   *
   * A `WeakSet` per document, so an editor VS Code has thrown away is not held alive by the
   * record of having been decorated — and enumeration is not wanted anyway. The only question
   * anyone asks of it is *"does this editor carry them"*, which is the invariant the field
   * report broke: `isAnnotated` said yes about a document whose visible editor had nothing.
   */
  private readonly appliedTo = new Map<string, WeakSet<vscode.TextEditor>>();
  /** Each annotated document's hover, by 0-based line. */
  private readonly hovers = new Map<string, (line: number) => vscode.MarkdownString | undefined>();
  /** Per document, the hover window's commits whose signature nobody has asked about yet. */
  private readonly unknownSignatures = new Map<string, Set<string>>();
  /**
   * REQ-LOG-115: `%G?` for the commits in the hover window, one lookup per window, shared
   * code with the Log (`SignatureLookup`). An answer re-applies the visible annotations, which
   * rebuilds exactly the hovers whose signature changed. Kept until the repositories change —
   * ponytail: a key imported into the keyring shows on the next window reload, not at once.
   */
  private signatureLookup: SignatureLookup | undefined;
  private get signatures(): SignatureLookup {
    return this.signatureLookup ??= new SignatureLookup(this.repositories.git, () => this.reapplyVisible());
  }

  /** REQ-LOG-137: the signature keys changed, so git's answers may have; the visible hovers ask again. */
  forgetSignatures(): void {
    this.signatureLookup?.reset();
    this.reapplyVisible();
  }

  /**
   * For a test: the hover text this extension handed one line of an editor, if any. A
   * decoration's `hoverMessage` cannot be read back through any VS Code API.
   */
  hoverText(editor: vscode.TextEditor, line: number): string | undefined {
    return this.hovered.get(editor)?.includes(line) ? this.hovers.get(editor.document.uri.toString())?.(line)?.value : undefined;
  }
  /** One pending re-apply per editor while it scrolls. */
  private readonly scrolled = new Map<vscode.TextEditor, NodeJS.Timeout>();
  /** The lines the last apply gave a hover, per editor. */
  private readonly hovered = new WeakMap<vscode.TextEditor, readonly number[]>();

  /**
   * Which lines of that editor carry a hover now, for a test. A `TextEditor` is frozen,
   * so nothing can watch what `setDecorations` is handed, and no API reports a decoration's
   * hover — the same reason `decorates` exists.
   */
  hoveredLines(editor: vscode.TextEditor): readonly number[] {
    return this.hovered.get(editor) ?? [];
  }

  /** REQ-BLM-029: whether this extension has drawn on that editor, for a test with no DOM. */
  decorates(editor: vscode.TextEditor): boolean {
    return this.appliedTo.get(editor.document.uri.toString())?.has(editor) ?? false;
  }

  /**
   * Re-decorate editors that have appeared for an annotated document (REQ-BLM-029).
   *
   * **Nothing is disposed here and nothing is rebuilt.** `setDecorations` binds ranges to a
   * *(decoration type, editor instance)* pair rather than to a document, and VS Code hands out
   * a new `TextEditor` for a file whenever the tab layout changes around it — measured:
   * annotate a file, open a second tab, close it, and the editor object for the first is a
   * different one, with the types alive, the blame cached and the context key still saying
   * annotated. The association is the only thing lost, so re-establishing it is all this does.
   *
   * Cheap enough for an event that fires on every tab change: the types and their ranges are
   * the ones already built, so this is a `setDecorations` per appearance and no `git blame`,
   * no layout and no allocation.
   */
  private reapplyVisible(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      const drawn = this.decorations.get(editor.document.uri.toString());
      if (drawn) this.apply(editor, drawn);
    }
  }

  /**
   * The two halves of one annotation (REQ-BLM-026).
   *
   * The identity — the hash, when that column is on, and the author — and the moment, the date
   * and optionally the time. `annotationFor` joins them into a sentence, which is what the
   * current-line annotation still wants; the column wants them apart so it can push one to each
   * edge.
   */
  private annotationParts(
    blame: Blame,
    hash: string,
    format: NameFormat,
    useCommitterTime: boolean,
    columns: AnnotationColumns,
  ): { left: string; right: string } {
    const commit = blame.commits.get(hash);
    if (!commit) return { left: '', right: '' };
    const { date, time } = localMoment(useCommitterTime ? commit.committerTime : commit.authorTime);
    return {
      left: [
        columns.hash ? commit.hash.slice(0, 8) : '',
        formatAuthor(commit.author, commit.authorEmail, format),
      ].filter(Boolean).join(' '),
      // The local date, and its local time of day only with showTime (REQ-BLM-023).
      right: [date, columns.time ? time : ''].filter(Boolean).join(' '),
    };
  }

  private annotationText(
    blame: Blame,
    hash: string,
    format: NameFormat,
    useCommitterTime: boolean,
    columns: AnnotationColumns = DEFAULT_COLUMNS,
  ): string {
    const commit = blame.commits.get(hash);
    if (!commit) return '';
    // Local, the time of day only with showTime (REQ-BLM-023).
    const { date, time } = localMoment(useCommitterTime ? commit.committerTime : commit.authorTime);
    return annotationFor(commit, { name: formatAuthor(commit.author, commit.authorEmail, format), date, time }, columns);
  }

  /** REQ-BLM-015: the caret's line only, subdued, off by default. */
  private async renderCurrentLine(editor: vscode.TextEditor): Promise<void> {
    this.currentLineDecoration?.dispose();
    this.currentLineDecoration = undefined;
    const blame = this.active.get(editor.document.uri.toString());
    if (!blame) return;

    const line = blame.lines.find((candidate) => candidate.line === editor.selection.active.line + 1);
    if (!line) return;
    const format = (read<string>('blame.nameFormat') ?? 'full') as NameFormat;
    this.currentLineDecoration = vscode.window.createTextEditorDecorationType({
      after: {
        contentText: `   ${this.annotationText(blame, line.hash, format, false)}`,
        color: new vscode.ThemeColor('editorCodeLens.foreground'),
        fontStyle: 'italic',
      },
    });
    editor.setDecorations(this.currentLineDecoration, [
      new vscode.Range(line.line - 1, 0, line.line - 1, 0),
    ]);
  }

  /**
   * REQ-BLM-010 (the reference implementation's way): the file as it was at `hash`, in a read-only tab
   * beside this one, annotated as of it. This editor and its annotation are not touched.
   */
  async annotateRevision(editor: vscode.TextEditor, hash: string): Promise<void> {
    const target = this.targetOf(editor);
    if (!target || !isCommitHash(hash)) return;
    const date = (await this.repositories.git.text(
      ['show', '-s', '--format=%as', '--end-of-options', hash], { cwd: target.root })).trim();
    await this.openAnnotated(target.root, target.path, hash, { kind: 'revision', hash, date }, editor.document.languageId);
  }

  /**
   * REQ-BLM-010: the file at git's *previous* revision of this line's commit — the parent it came
   * from, under the name it had there — in a tab of its own. Where git names none (a boundary or
   * root commit) it says so and opens nothing; hiding the commit is a separate command.
   */
  async annotatePreviousRevision(editor: vscode.TextEditor, hash: string): Promise<void> {
    const target = this.targetOf(editor);
    const previous = this.active.get(editor.document.uri.toString())?.commits.get(hash)?.previous;
    if (!target || !previous || !isCommitHash(previous.hash)) {
      void safeWindow.showInformationMessage(
        vscode.l10n.t('{0} has no previous revision of this file to blame.', hash.slice(0, 8)));
      return;
    }
    await this.openAnnotated(target.root, previous.path || target.path, previous.hash,
      { kind: 'previous', of: hash, hash: previous.hash }, editor.document.languageId);
  }

  /** Where an editor's file lives: the working tree's repository, or a revision tab's address. */
  private targetOf(editor: vscode.TextEditor): { root: string; path: string } | undefined {
    const uri = editor.document.uri;
    if (uri.scheme !== SCHEME) return this.repositories.locate(uri);
    const ref = decodeQuery(uri.path, uri.query);
    return { root: ref.repositoryRoot, path: ref.path };
  }

  private async openAnnotated(root: string, path: string, rev: string, kind: AnnotationKind, languageId: string): Promise<void> {
    const titled = titledRevision({ repositoryRoot: root, path, revision: { kind: 'commit', rev } });
    const uri = vscode.Uri.from({ scheme: SCHEME, path: titled.path, query: titled.query });
    let document = await vscode.workspace.openTextDocument(uri);
    // The title's ` @ <hash>` hides the extension VS Code would pick the language by.
    if (document.languageId !== languageId) document = await vscode.languages.setTextDocumentLanguage(document, languageId);
    const shown = await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: false });
    this.pendingKinds.set(uri.toString(), kind);
    await this.annotate(shown, rev);
  }

  /** REQ-BLM-011: session-only exclusion, and one action to restore them all. */
  hideRevision(hash: string): void {
    // The shared list's change re-runs every annotation on screen and every comparison's strip.
    if (isCommitHash(hash)) sessionHidden.add([hash]);
  }

  /**
   * REQ-BLM-034: the same exclusion from a Log or History row, where no editor is in hand: every
   * annotated editor on screen is blamed again, as `rerun` does.
   */
  hideRevisions(hashes: readonly string[]): void {
    sessionHidden.add(hashes.filter(isCommitHash));
  }

  /**
   * Blame every annotated editor on screen again, each at the revision it shows (REQ-BLM-034):
   * the ignore-revs file changed, and an annotation drawn before it names the ignored commit.
   */
  async rerun(): Promise<void> {
    await Promise.all(vscode.window.visibleTextEditors.map((editor) => {
      const key = editor.document.uri.toString();
      return this.active.has(key) ? this.annotate(editor, this.revisions.get(key)) : undefined;
    }));
  }

  restoreHiddenRevisions(): void {
    sessionHidden.clear();
  }

  /** REQ-BLM-012: which lines came through a merge, so the sources can be offered. */
  async mergeAttributedLines(uri: vscode.Uri): Promise<string[]> {
    const blame = this.active.get(uri.toString());
    const target = this.repositories.locate(uri);
    if (!blame || !target) return [];
    const counts = new Map<string, number>();
    for (const hash of new Set(blame.lines.map((line) => line.hash))) {
      const parents = await this.repositories.git.text(
        ['log', '-1', '--format=%P', '--end-of-options', hash], { cwd: target.root },
      );
      counts.set(hash, parents.trim().split(/\s+/).filter(Boolean).length);
    }
    return [...counts.keys()].filter((hash) => attributedToMerge(hash, counts));
  }

  /** The commit holding a given line, for the annotation's own actions. */
  commitAt(uri: vscode.Uri, line: number): string | null {
    const hash = this.active.get(uri.toString())?.lines.find((entry) => entry.line === line)?.hash ?? null;
    // `git blame` attributes an uncommitted line to the all-zero hash. That is "no commit",
    // not a commit: copied, annotated at or hidden, it names something that does not exist.
    return hash === null || /^0+$/.test(hash) ? null : hash;
  }

  clear(uri: vscode.Uri): void {
    void this.pane.close(uri);
    this.active.delete(uri.toString());
    this.kinds.delete(uri.toString());
    this.fromDiff.delete(uri.toString());
    this.annotationsChanged.fire();
    this.headersChanged.fire();
    // REQ-BLM-027: this document's, and no other's.
    this.disposeDecorations(uri);
    this.currentLineDecoration?.dispose();
    this.currentLineDecoration = undefined;
  }

  /** REQ-BLM-027: one document's types, or every document's when the extension goes away. */
  private disposeDecorations(uri?: vscode.Uri): void {
    const keys = uri ? [uri.toString()] : [...this.decorations.keys()];
    for (const key of keys) {
      for (const { type } of this.decorations.get(key) ?? []) type.dispose();
      this.decorations.delete(key);
      this.appliedTo.delete(key);
      this.hovers.delete(key);
    }
  }

  dispose(): void {
    // REQ-PERF-007: a blame still running when the extension goes away is cancelled with it.
    for (const cancellation of this.running.values()) cancellation.cancel();
    this.running.clear();
    for (const timer of this.scrolled.values()) clearTimeout(timer);
    this.scrolled.clear();
    this.disposeDecorations();
    this.currentLineDecoration?.dispose();
    for (const subscription of this.subscriptions) subscription.dispose();
    this.active.clear();
  }
}

/**
 * The blame command surface (REQ-BLM-001…015).
 *
 * Registered here rather than inside `activate`, which had grown to 783 lines of
 * registration and read as one function doing forty jobs. This slice is self-contained:
 * every command below needs the annotations, the commit under the caret, and a way to
 * reveal a commit in the log — nothing else in the activation sequence, and nothing else
 * in the activation sequence needs it. `registerComparisons` in `diff/comparisons.ts` is
 * the same shape and the precedent for it.
 */
export function registerBlame(
  manager: RepositoryManager,
  reveal: (hash: string) => Promise<void>,
): { blame: BlameAnnotations; disposables: vscode.Disposable[] } {
  const blame = new BlameAnnotations(manager);
  const lineOf = () => (vscode.window.activeTextEditor?.selection.active.line ?? 0) + 1;
  const commitUnderCaret = () => {
    const editor = vscode.window.activeTextEditor;
    return editor ? blame.commitAt(editor.document.uri, lineOf()) : null;
  };
  /** The visible editor showing a file a command was handed (a Uri, or its string form). */
  const editorFor = (file: unknown): vscode.TextEditor | undefined => {
    const wanted = file instanceof vscode.Uri ? file.toString() : typeof file === 'string' ? file : null;
    return wanted === null ? undefined
      : vscode.window.visibleTextEditors.find((each) => each.document.uri.toString() === wanted);
  };

  // The instance is handed back as well as disposed, because REQ-PERF-007's budget is a
  // property of `annotate` and `registerTextEditorCommand` does not propagate the handler's
  // promise — `executeCommand('gongjubao.annotate')` resolves when the (empty) edit
  // applies, not when blame has rendered, so a test timing it would measure nothing.
  const disposables = [
    blame,
    vscode.languages.registerCodeLensProvider([{ scheme: 'file' }, { scheme: SCHEME }], blame.headerLenses),
    // An optional file: the Log opens one and asks for it to be annotated, and "the active
    // editor" was not always that file — VS Code 1.133 could still report an editor from a
    // closed multi-file review.
    vscode.commands.registerTextEditorCommand('gongjubao.annotate', (editor, _edit, file?: unknown) =>
      blame.toggle(editorFor(file) ?? editor)),
    /**
     * In the line-number menu, where other extensions' entries sit beside
     * ours, Blame reads *GongJuBao: Blame*. A menu item takes its command's title (VS Code's
     * menu item schema has `command`, `alt`, `when` and `group`, no title; checked on 1.143.1), so
     * the menu names this second id, hidden from the palette, with the same handler.
     */
    vscode.commands.registerTextEditorCommand('gongjubao.annotateFromMenu', (editor, _edit, file?: unknown) =>
      blame.toggle(editorFor(file) ?? editor)),
    // The same for the toggle's other half in that menu, *GongJuBao: Hide Blame*.
    vscode.commands.registerTextEditorCommand(
      'gongjubao.hideAnnotationsFromMenu', (editor) => blame.toggle(editor)),
    // From the hover's links (REQ-BLM-010) these name the file and the commit; from the menu
    // or the palette they take the commit under the caret.
    vscode.commands.registerTextEditorCommand('gongjubao.annotateRevision', (editor, _edit, file?: unknown, hash?: unknown) => {
      const target = editorFor(file) ?? editor;
      const revision = isCommitHash(hash) ? hash : commitUnderCaret();
      return revision ? blame.annotateRevision(target, revision) : Promise.resolve();
    }),
    vscode.commands.registerTextEditorCommand('gongjubao.annotatePreviousRevision', (editor, _edit, file?: unknown, hash?: unknown) => {
      const target = editorFor(file) ?? editor;
      const revision = isCommitHash(hash) ? hash : commitUnderCaret();
      return revision ? blame.annotatePreviousRevision(target, revision) : Promise.resolve();
    }),
    vscode.commands.registerTextEditorCommand('gongjubao.hideRevision', () => {
      const hash = commitUnderCaret();
      if (hash) blame.hideRevision(hash);
    }),
    // The session list is the window's (REQ-BLM-034), so restoring it needs no text editor: a comparison may be the active tab.
    vscode.commands.registerCommand('gongjubao.restoreHiddenRevisions', () => blame.restoreHiddenRevisions()),
    // REQ-BLM-012: rather than presenting a merge as the author, say which lines came
    // through one and let the user go to the sources.
    vscode.commands.registerCommand('gongjubao.showMergeSources', async () => {
      const editor = vscode.window.activeTextEditor;
      if (!editor) return;
      const merges = await blame.mergeAttributedLines(editor.document.uri);
      if (merges.length === 0) {
        void safeWindow.showInformationMessage(vscode.l10n.t('No line here is attributed through a merge.'));
        return;
      }
      const picked = await vscode.window.showQuickPick(merges.map((hash) => hash.slice(0, 8)), {
        title: vscode.l10n.t('Show merge sources'),
        placeHolder: expandChoices(
          vscode.l10n.t('{0} {0,choice,1#commit|2#commits} attributed through a merge', merges.length),
          [merges.length]),
      });
      const full = merges.find((hash) => hash.startsWith(picked ?? '\u0000'));
      if (full) await reveal(full);
    }),
    vscode.commands.registerCommand('gongjubao.showCommitDetails', async (hash?: unknown) => {
      const revision = typeof hash === 'string' ? hash : commitUnderCaret();
      if (revision) await reveal(revision);
    }),
    /**
     * REQ-BLM-020: the toggle's other half.
     *
     * The same handler — `toggle` already toggles — under a second id, because a menu entry's
     * title is fixed by the manifest and cannot depend on a context key. Two entries gated on
     * `gongjubao.blameVisible` is how a toggle names the state it moves to, which is what
     * the requirement asks for and what a single *Annotate* entry cannot do.
     */
    vscode.commands.registerTextEditorCommand(
      'gongjubao.hideAnnotations', (editor) => blame.toggle(editor)),
    /**
     * REQ-BLM-024: *"get an option to copy the commit details or the hash when right clicking
     * the blame section in a line."*
     *
     * **On the line, not on the annotation**, and that limit is the platform's. The
     * annotation is a `before` decoration attached to the first character — it is not an
     * element, and VS Code contributes no context menu to a decoration — so a right-click on
     * it opens the *editor's* menu. These live on the editor and line-number menus instead,
     * gated on annotations being visible, and act on the line under the caret. §29.6 of
     * docs/requirements/field-batches.md records it.
     */
    vscode.commands.registerCommand('gongjubao.copyCommitDetails', async () => {
      const editor = vscode.window.activeTextEditor;
      const hash = commitUnderCaret();
      const details = editor && hash ? blame.detailsAt(editor.document.uri, hash) : null;
      if (!details) {
        void safeWindow.showInformationMessage(
          vscode.l10n.t('There is no annotation on this line to copy.'));
        return;
      }
      await vscode.env.clipboard.writeText(details);
      void vscode.window.setStatusBarMessage(vscode.l10n.t('Copied'), 2000);
    }),
  ];
  return { blame, disposables };
}

/** A stable shade per author, for Colour by Author. */
function authorShade(email: string): number {
  let hash = 0;
  for (const character of email) hash = (hash * 31 + character.codePointAt(0)!) % 997;
  return hash / 997;
}

/** REQ-LOG-115: the Log's words for a signature (`src/webview/main.ts`), with its marks. */
function signatureWords(signature: SignatureBadge): string {
  switch (signature) {
    case 'signed': return `🔒 ${vscode.l10n.t('Signature verified')}`;
    case 'untrusted': return `🔓 ${vscode.l10n.t('Signed, but the key is not trusted here')}`;
    case 'invalid': return `⚠ ${vscode.l10n.t('The signature did not verify')}`;
    case 'unknown': return `? ${vscode.l10n.t('The signature could not be checked — usually a missing public key')}`;
  }
}
