import * as vscode from 'vscode';
import { blameTextElement } from '../blame/toggle-text';
import { findHistoryElement, receiveFindHistory } from './find-history';
import { receiveOpenLink } from './open-link';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createNonce, webviewDocument, scriptPayload, inlineScript } from '../core/log/csp';
import { PANE_TITLES, yoursColumn, theirsColumn, type PaneRole } from '../core/diff/options';
import { isCommitHash } from '../core/log/menu';
import { containedPath } from '../core/git/containment';
import { threeWayData, type ThreeWayPane } from '../core/diff/three-way-view';
import type { RepositoryManager } from '../repository/manager';
import { siblingDocuments, type TokenAnswer, type TokenService } from '../theme/tokens';
import { DiffProvider } from './content';
import type { Revision } from '../core/diff/revision';
import { safeWindow } from '../notify/messages';
import { read } from '../settings';
import { paneSource } from '../core/blame/columns';
import { showCommitFromPage } from '../blame/revision-blame';
import { onDidChangeBlameOptions } from '../blame/ignore-revs';
import { TabBlame, type ColumnBlame } from './side-by-side-blame';
import type { WordWrap, WrapTab } from './word-wrap';
import type { EditorKeys } from './editor-keys';
import type { Wrap } from '../core/diff/word-wrap';
import { pageFile } from '../page-files';

const ROLES = ['ours', 'base', 'theirs'] as const;

/**
 * The three-pane comparison (REQ-DIF-030, REQ-DIF-031, section 8.5's REQ-DIF-050…055, 061).
 *
 * A webview, and REQ-ARC-012 is the reason rather than a preference: VS Code's own merge
 * editor cannot be addressed by an extension — it cannot be opened on chosen contents, and
 * its panes cannot be labelled — so a three-pane comparison has to be built rather than
 * borrowed. It follows the side-by-side view: aligned columns, links between changed
 * blocks, scrolling together; the page is `src/webview/three-way.ts` and every answer it
 * draws comes from `core/diff/three-way-view`.
 *
 * One surface serves both callers the requirement names: `Compare HEAD, Staged and Local
 * Versions` (REQ-CMT-022) and conflict resolution (section 16). They differ only in which
 * three texts they hand over and what the panes are called, which is why the roles are
 * parameters rather than two implementations.
 */
export class ThreeWayView implements WrapTab {
  private panel: vscode.WebviewPanel | undefined;
  /** What the tab shows, so it can be read again when the file changes (REQ-DIF-092). */
  private shown: Parameters<ThreeWayView['show']> | undefined;
  /** The three texts on screen, in pane order; read by a tier-2 test, which cannot see the page. */
  texts: readonly string[] = [];
  /** Told what the tab now shows: a file's HEAD, Staged and Local versions, or something else (undefined). */
  onShow: ((staged: { root: string; path: string } | undefined) => void) | undefined;
  /** Told when the tab is closed. */
  onClose: (() => void) | undefined;
  /** Told when the tab comes into view, which is when a waiting swap can happen (REQ-DIF-092). */
  onVisible: (() => void) | undefined;
  /** Where the next tab opens, set for a swap: that column, without taking focus or coming forward. */
  placement: vscode.ViewColumn | undefined;

  /** The column the tab is showing in; undefined when it is closed or behind another tab. */
  get column(): vscode.ViewColumn | undefined {
    return this.panel?.visible ? this.panel.viewColumn : undefined;
  }
  /** Set while redrawing for a change to the file: the tab is not brought forward over the editor being typed into. */
  private quiet = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly repositories: RepositoryManager,
    private readonly tokens?: TokenService,
  ) {
    // A new theme recolours the panes; the page asks again.
    // On the tokeniser's own event: VS Code's theme event can come before the tokeniser has
    // the new theme, and a page that asks then is answered in the old one.
    this.themed = tokens?.onDidChangeTheme(() => {
      void this.panel?.webview.postMessage({ type: 'retheme', generation: this.generation });
    }) ?? { dispose: () => undefined };
  }

  private readonly themed: vscode.Disposable;
  /** The document behind each pane, which the tokeniser colours. */
  private uris: readonly vscode.Uri[] = [];
  /** Bumped whenever the tab is drawn again, so a late colour answer is dropped. */
  private generation = 0;
  /** The page's generation; read by a tier-2 test, which plays the page. */
  get shownGeneration(): number {
    return this.generation;
  }

  /**
   * Open the three versions of a path.
   *
   * `ours`, `base` and `theirs` are revisions — `:path`-style index stages included — and
   * `null` means the file on disk. `root` is the repository the path belongs to
   * (REQ-DIF-061); it took the first repository discovered, which in a multi-root workspace
   * read the versions of a different file.
   */
  async show(
    path: string,
    versions: { ours: string | null; base: string | null; theirs: string | null },
    labels: Partial<Record<PaneRole, string>> = {},
    options: { root?: string; conflicts?: boolean; readOnly?: Partial<Record<PaneRole, boolean>> } = {},
  ): Promise<void> {
    this.shown = [path, versions, labels, options];
    const repository = options.root !== undefined
      ? this.repositories.all.find((candidate) => candidate.root === options.root)
      : this.repositories.all.length === 1 ? this.repositories.all[0] : undefined;
    const contained = containedPath(path);
    if (!contained) return;
    if (!repository) {
      // REQ-DIF-041: never silent. Several repositories and no root named which one.
      void safeWindow.showInformationMessage(vscode.l10n.t(
        'Which repository {0} belongs to is not known here; open the comparison from the file itself.', contained));
      return;
    }

    const version = async (revision: string | null): Promise<string> => {
      if (revision === null) {
        // The editor's text when the file is open, unsaved edits included (REQ-DIF-092).
        const open = vscode.workspace.textDocuments.find((document) => document.uri.scheme === 'file'
          && document.uri.fsPath === join(repository.root, contained));
        if (open) return open.getText();
        try {
          return await readFile(join(repository.root, contained), 'utf8');
        } catch {
          return '';
        }
      }
      // `:path` with no revision is the index — git's own spelling, and the reason this
      // takes revision strings rather than a union of cases. Written as a positive test
      // because `isCommitHash` is a type guard, and negating it narrows a `string` to
      // `never`, which the compiler rightly refuses to let anything be done with.
      const indexSide = revision === '' || revision.startsWith(':');
      if (!indexSide && revision !== 'HEAD' && !isCommitHash(revision)) return '';
      let content = '';
      const result = await this.repositories.git.run(
        ['show', '--end-of-options', `${revision}:${contained}`],
        { cwd: repository.root, onStdout: (chunk) => (content += chunk) },
      );
      // A version that does not exist at that revision is empty, not an error: a file
      // added on one side of a merge genuinely has no base.
      return result.exitCode === 0 ? content : '';
    };

    const texts = await Promise.all(ROLES.map((role) => version(versions[role])));
    // A conflicted file has no stage 0 to show as Staged: git keeps stages 1-3 instead. Show
    // our side (stage 2) and say so, rather than an empty column.
    const notes: Partial<Record<PaneRole, string>> = {};
    for (const [index, role] of ROLES.entries()) {
      if (versions[role] === ':0' && texts[index] === '' && await this.unmerged(repository.root, contained)) {
        texts[index] = await version(':2');
        notes[role] = ' — conflicted, our side';
      }
    }
    // A redraw for a change (the quiet one) that changed nothing leaves the page as it is.
    if (this.quiet && this.panel && texts.length === this.texts.length && texts.every((text, index) => text === this.texts[index])) return;
    // Each pane's text as a document the tokeniser can colour — the file, or the blob as an
    // `gongjubao-git` document: `:1`-`:3` are git's stage spellings, `:0` and `''` the index.
    const shownRevisions = ROLES.map((role) => (notes[role] !== undefined ? ':2' : versions[role]));
    this.uris = shownRevisions.map((revision): vscode.Uri => {
      if (revision === null) return vscode.Uri.file(join(repository.root, contained));
      const as: Revision = revision === '' || revision === ':0' ? { kind: 'index' } : { kind: 'commit', rev: revision };
      return DiffProvider.uriFor({ repositoryRoot: repository.root, path: contained, revision: as });
    });
    const data = threeWayData(
      ROLES.map((role, index) => ({
        title: (labels[role] ?? PANE_TITLES[role]) + (notes[role] ?? ''),
        text: texts[index] as string,
        // REQ-DIF-050: a revision is history and cannot be written; the file on disk can.
        readOnly: options.readOnly?.[role] ?? versions[role] !== null,
      })) as [ThreeWayPane, ThreeWayPane, ThreeWayPane],
      options.conflicts ?? false,
    );

    const placement = this.panel ? undefined : this.placement;
    this.placement = undefined;
    const panel = this.panel ?? vscode.window.createWebviewPanel(
      'gongjubao.threeWay',
      `Three versions of ${contained}`,
      placement === undefined ? vscode.ViewColumn.Active : { viewColumn: placement, preserveFocus: true },
      {
        enableScripts: true,
        localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'out')],
      },
    );
    // Reused rather than accumulating tabs, for the same reason the history view is one
    // view: three comparisons of the same file in three tabs helps nobody.
    if (panel !== this.panel) {
      // REQ-BLM-030: a new tab starts from `diff.showBlame`, and keeps its own.
      this.blame.show = read<boolean>('diff.showBlame') === true;
      panel.onDidDispose(() => {
        this.panel = undefined;
        this.onClose?.();
      });
      panel.webview.onDidReceiveMessage((raw: unknown) => void this.receive(raw));
      panel.onDidChangeViewState(() => { if (panel.visible) this.onVisible?.(); });
    }
    this.panel = panel;
    this.texts = texts;
    // REQ-BLM-030: a revision pane blames its revision, the file on disk and the index (Staged) the
    // text they show; a conflict stage (`:1`-`:3`) holds no commit; an empty pane none.
    this.columns = shownRevisions.map((revision): ColumnBlame => ({ root: repository.root, path: contained,
      source: paneSource(revision) }));
    panel.title = `Three versions of ${contained}`;
    this.generation++;
    // REQ-DIF-055: the tooltips name the keys the bindings hold, read now.
    const keys = {
      previousChange: this.keyLabel('gongjubao.diffView.previousChange'),
      nextChange: this.keyLabel('gongjubao.diffView.nextChange'),
    };
    panel.webview.html = this.html(panel.webview, scriptPayload({ ...data, keys }));
    if (!this.quiet && placement === undefined) panel.reveal();
    const local = versions.ours === 'HEAD' && versions.base === ':0' && versions.theirs === null && !options.conflicts;
    this.onShow?.(local ? { root: repository.root, path: contained } : undefined);
  }

  /** REQ-DIF-055: the key a command is bound to, as a tooltip names it; set by the extension. */
  keyLabel: (command: string) => string | undefined = () => undefined;

  /** REQ-DIF-055: Previous/Next Change from a contributed key, for the tab in front only. */
  key(direction: 1 | -1): void {
    if (this.panel?.active) void this.panel.webview.postMessage({ type: 'key', direction });
  }

  /** REQ-DIF-107: the word wrap shared by the three tab kinds; set by the extension. */
  wordWrap: WordWrap | undefined;
  get wrapActive(): boolean {
    return this.panel?.active === true;
  }
  /** The right pane's file (all three are one path's versions). */
  async wrapScope(): Promise<vscode.ConfigurationScope | undefined> {
    const uri = this.panel ? this.uris[2] : undefined;
    return uri && vscode.workspace.openTextDocument(uri).then((document) => document, () => uri);
  }
  postWrap(wrap: Wrap): void {
    void this.panel?.webview.postMessage({ type: 'wrap', wrap });
  }
  /** REQ-DIF-113: the user's editing keys, shared by the three tab kinds; set by the extension. */
  editorKeys: EditorKeys | undefined;
  postKeys(keys: Record<string, string>): void {
    void this.panel?.webview.postMessage({ type: 'keys', keys });
  }

  /** Read the versions again and redraw when they changed; the page keeps its scroll position. */
  async refresh(): Promise<void> {
    if (!this.panel || !this.shown) return;
    this.quiet = true;
    try {
      await this.show(...this.shown);
    } finally {
      this.quiet = false;
    }
  }

  close(): void {
    this.panel?.dispose();
  }

  /**
   * The page's messages; public so a tier-2 test can be the page. Only `requestTokens` is acted
   * on, and everything in it is checked first: the pane is 0, 1 or 2, the generation
   * is this drawing's, and the range is clamped by the tokeniser.
   */
  async receive(raw: unknown): Promise<{ pane: number; answer: TokenAnswer } | void> {
    if (typeof raw !== 'object' || raw === null || receiveFindHistory(raw) || receiveOpenLink(raw)) return;
    const { type, pane, generation, from, to } = raw as Record<string, unknown>;
    if (type === 'ready') {
      void this.wordWrap?.send(this);
      void this.editorKeys?.send(this);
      return this.postBlame();
    }
    if (type === 'blame') {
      this.blame.show = (raw as { show?: unknown }).show === true;
      return this.postBlame();
    }
    if (type === 'showCommit') return showCommitFromPage((raw as { commit?: unknown }).commit);
    if (type !== 'requestTokens' || !this.tokens || generation !== this.generation) return;
    if (pane !== 0 && pane !== 1 && pane !== 2) return;
    const uri = this.uris[pane];
    if (!uri) return;
    const document = await vscode.workspace.openTextDocument(uri).then((opened) => opened, () => undefined);
    if (!document || generation !== this.generation) return;
    // The other panes, so a pane of the same file without a shebang takes the language of one with it.
    const others = await siblingDocuments(this.uris.filter((each) => each !== uri));
    const answer = await this.tokens.tokens(document, document.version, from, to, others);
    if (answer && generation === this.generation) {
      void this.panel?.webview.postMessage({ type: 'tokens', pane, generation, answer });
      // For a tier-2 test that plays the page: the page itself asks too, so only this return is the test's answer.
      return { pane, answer };
    }
  }

  /** REQ-BLM-030: this tab's Blame toggle (`blame.last` is read by a tier-2 test), and what each pane blames. */
  readonly blame = new TabBlame();
  private columns: ColumnBlame[] = [];
  /** REQ-BLM-034: the ignore-revs file, the session list or git's arguments changed; strips on screen ask again. */
  private readonly blameOptionsWatch = onDidChangeBlameOptions(() => {
    if (this.blame.show && this.panel) void this.postBlame();
  });

  private async postBlame(): Promise<void> {
    const generation = this.generation;
    const answer = await this.blame.answer(this.repositories.git, this.columns, this.texts, () => generation === this.generation);
    if (answer) void this.panel?.webview.postMessage({ type: 'blame', ...answer });
  }

  dispose(): void {
    this.blameOptionsWatch.dispose();
    this.themed.dispose();
    this.panel?.dispose();
  }

  /** Whether the path has conflict stages in the index (`ls-files -u` lists only those). */
  private async unmerged(root: string, path: string): Promise<boolean> {
    let out = '';
    await this.repositories.git.run(['ls-files', '-u', '--', path], { cwd: root, onStdout: (chunk) => (out += chunk) });
    return out.trim() !== '';
  }

  private html(webview: vscode.Webview, payload: string): string {
    const nonce = createNonce();
    const asset = (file: string) => pageFile(this.context.extensionUri, file);
    // The data travels as JSON in a non-executing script element: `scriptPayload` escapes
    // `<`, so a version containing `</script>` cannot end the element early.
    return webviewDocument({ cspSource: webview.cspSource, nonce, title: 'Three versions', style: asset('three-way.css') }, `<div id="three-way" data-generation="${this.generation}"></div>
<script type="application/json" id="three-way-data">${payload}</script>
${blameTextElement()}
${findHistoryElement()}
${inlineScript(nonce, asset('three-way.js'))}`);
  }

  /** REQ-DIF-031: the merge tool's column headings, which name the branch. */
  static columns(ours: string, theirs: string): { yours: string; theirs: string } {
    return { yours: yoursColumn(ours), theirs: theirsColumn(theirs) };
  }
}
