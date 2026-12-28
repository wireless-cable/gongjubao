import * as vscode from 'vscode';
import {
  SCHEME,
  decodeQuery,
  encodeQuery,
  showSpec,
  END_OF_OPTIONS,
  diffTitle,
  renameProbeArgs,
  formerPath,
  type DocumentRef,
  type Revision,
  reasonFor,
  HEAD,
  WORKING,
} from '../core/diff/revision';
import type { RepositoryManager } from '../repository/manager';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { overLimit, textProblem } from '../core/diff/two-way';
import { sizeOnDisk } from './local-files';
import { READ_NO_FOLLOW, workingEntry } from '../git/working-tree';
import { withoutPeriod } from '../core/git/delimited';
import { read } from '../settings';
import { safeWindow } from '../notify/messages';

/**
 * Virtual documents for file content at a revision (REQ-DIF-001…004, REQ-DIF-012).
 *
 * A `TextDocumentContentProvider` rather than temporary files: VS Code reuses one
 * document per URI, nothing is written to disk, and documents served this way are
 * read-only, which is REQ-DIF-003 satisfied by construction rather than by guarding
 * every write.
 */
export class DiffProvider implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;

  /**
   * REQ-DIF-070: the side-by-side view, set at activation (it reads versions through this
   * provider, so it cannot be built before it). Unset, every comparison is VS Code's own.
   */
  sideBySide: { show(comparison: { repositoryRoot: string; path: string; leftPath: string; left: Revision; right: Revision; stage?: boolean; list?: boolean }): Promise<boolean>; showDocuments(left: vscode.Uri, right: vscode.Uri, title: string, roots?: { readonly left: string; readonly right: string }): Promise<boolean>; placement: vscode.ViewColumn | undefined; focusWhenReady: boolean } | undefined;

  /**
   * REQ-DIF-090: the native diffs this extension opened itself — `diff.viewer: native`, a
   * binary file — as `left|right`, so taking over every diff in VS Code does not take these.
   */
  readonly ownNative = new Set<string>();
  /**
   * REQ-DIF-124: another worktree's file as read for VS Code's own diff, served read-only under this scheme. Only
   * a URI `openFiles` made is served from here, so no URI elsewhere can make this read a file from disk.
   * ponytail: one entry per file compared, kept for the session; a few kB each.
   */
  private static readonly held = new Map<string, string>();

  constructor(private readonly repositories: RepositoryManager) {}

  static uriFor(ref: DocumentRef): vscode.Uri {
    return vscode.Uri.from({ scheme: SCHEME, path: `/${ref.path}`, query: encodeQuery(ref) });
  }

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const held = DiffProvider.held.get(uri.toString());
    if (held !== undefined) return held;
    const ref = decodeQuery(uri.path, uri.query);
    const spec = showSpec(ref.revision, ref.path);
    if (spec === null || !await this.repositories.serves(ref.repositoryRoot)) return '';

    let content = '';
    // `--no-textconv` because `.gitattributes` can name a textconv driver — a program the
    // repository chooses — and this runs on every diff. `--end-of-options` because a
    // revision may begin with `-`; see END_OF_OPTIONS.
    const result = await this.repositories.git.run(['show', '--no-textconv', END_OF_OPTIONS, spec], {
      cwd: ref.repositoryRoot,
      // A probe: see below, and see `RunOptions.probe` for the console this quietens. VS Code
      // asks for the original of **every** file opened in a repository, so this runs for
      // untracked ones too and answers by failing.
      probe: true,
      onStdout: (chunk) => (content += chunk),
    });
    // A path absent at that revision is empty, not an error: comparing an added file
    // against HEAD is a legitimate question with an empty left side.
    return result.exitCode === 0 ? content : '';
  }

  /**
   * A revision's size in bytes without reading it, or `null` when git cannot say.
   *
   * `cat-file -s` answers from the object header, so a 2 GB blob costs what a 2 byte one does.
   * A path absent at that revision is `null`, the same "nothing to read" `provideTextDocumentContent`
   * answers with `''`.
   */
  async sizeOf(ref: DocumentRef): Promise<number | null> {
    const spec = showSpec(ref.revision, ref.path);
    if (spec === null || !await this.repositories.serves(ref.repositoryRoot)) return null;
    const out = await this.repositories.git.textOrNull(['cat-file', '-s', END_OF_OPTIONS, spec], { cwd: ref.repositoryRoot, probe: true });
    const size = out === null ? Number.NaN : Number.parseInt(out.trim(), 10);
    return Number.isFinite(size) ? size : null;
  }

  /**
   * The document of a working tree path as git sees it: the file itself, a read-only document with a symbolic link's
   * own text (VS Code opens the file it points at), or an empty one when a link takes its folder out of the repository.
   * The text is in the URI too, so a link that changes gets another document.
   */
  static workingUri(root: string, path: string): vscode.Uri {
    const at = workingEntry(root, path);
    if (at !== null && 'file' in at) return vscode.Uri.file(at.file);
    const text = at === null ? '' : at.link;
    const uri = DiffProvider.uriFor({ repositoryRoot: root, path, revision: WORKING }).with({ fragment: `link ${text}` });
    DiffProvider.held.set(uri.toString(), text);
    return uri;
  }

  /** The document that should sit on one side of a comparison. */
  side(repositoryRoot: string, path: string, revision: Revision): vscode.Uri {
    if (revision.kind === 'working') return DiffProvider.workingUri(repositoryRoot, path);
    return DiffProvider.uriFor({ repositoryRoot, path, revision });
  }

  /**
   * REQ-DIF-012: follow a rename, so a file renamed between the two revisions diffs
   * against its former path instead of appearing as an add and a delete.
   */
  async followRename(repositoryRoot: string, path: string, from: Revision, to: Revision): Promise<string> {
    if (from.kind !== 'commit') return path;
    const target = to.kind === 'commit' ? to.rev : 'HEAD';

    const result = await this.repositories.git.records(renameProbeArgs(from.rev, target), { cwd: repositoryRoot });
    if (result.exitCode !== 0) return path;

    return formerPath(result.records, path) ?? path;
  }

  /** Open a two-way comparison in the native diff editor (REQ-DIF-001). */
  async openDiff(input: {
    repositoryRoot: string;
    path: string;
    left: Revision;
    right: Revision;
    /** A preview tab is reused by the next preview, which is wrong when two open at once. */
    preview?: boolean;
    /**
     * REQ-DIF-103: from the Commit view's Show Diff. The side-by-side view then shows HEAD on the left and
     * stages by checkbox; VS Code's own diff (`diff.viewer: native`) keeps `left` as given.
     */
    stage?: boolean;
    /** REQ-DIF-127: opened from a row of the Changes view, so Next Change goes on to its next file. */
    list?: boolean;
    /** The working-tree line (0-based) the side-by-side view opens at, the change under the caret. */
    line?: number;
    /** Where it opens; the active group when not given (REQ-RVW-024: beside the review page). */
    viewColumn?: vscode.ViewColumn;
    /** The side-by-side view's page takes the focus once loaded (the Log's click, which would lose it). */
    focus?: boolean;
  }): Promise<void> {
    const leftPath = await this.followRename(input.repositoryRoot, input.path, input.left, input.right);
    const left = this.side(input.repositoryRoot, leftPath, input.left);
    const right = this.side(input.repositoryRoot, input.path, input.right);

    const title = diffTitle(input.path, input.left, input.right, leftPath);

    // REQ-DIF-070: the side-by-side view unless the setting says `native`; it declines, and this
    // carries on to VS Code's own, for what it cannot show as text.
    if (this.sideBySide && read<string>('diff.viewer') !== 'native') {
      if (input.viewColumn !== undefined) this.sideBySide.placement = input.viewColumn;
      this.sideBySide.focusWhenReady = input.focus === true;
      const shown = await this.sideBySide.show(input.stage
        ? { repositoryRoot: input.repositoryRoot, path: input.path, leftPath: input.path, left: HEAD, right: WORKING, stage: true, list: input.list === true, ...(input.line === undefined ? {} : { line: input.line }) }
        : { repositoryRoot: input.repositoryRoot, path: input.path, leftPath, left: input.left, right: input.right });
      // A one-shot placement the view did not take (it declined) must not move the next comparison.
      if (input.viewColumn !== undefined) this.sideBySide.placement = undefined;
      if (shown) return;
    }

    /**
     * REQ-DIF-044: **no comparison this extension offers may fail with an unhandled error.**
     *
     * *"I get an unexpected error"* on **Show Diff** and on **Show Staged Version**, while the
     * commands themselves pass across eight routes (§29.6,
     * docs/requirements/field-batches.md). So the cause is not here, and
     * this is not a claim to have found it: it is the guard that turns whatever it is into a
     * sentence naming the comparison, rather than a stack trace naming `vscode.diff`.
     *
     * The failure this is shaped around is the one already recorded against `IT-DIF-001`
     * since WP-1.9 — `ModelService: Cannot add model because it already exists!`, now on its
     * ninth unreproduced route — which is the platform refusing a document it already holds.
     * Nothing on screen is touched when it happens, because the user asked to *open* a
     * comparison and losing what they were reading is a worse answer than not opening one.
     */
    // VS Code's editor shows an error for a file that is not there: an empty document instead (REQ-SHV-010).
    const local = right.scheme === 'file' && !existsSync(right.fsPath) ? this.emptySide(input.repositoryRoot, input.path) : right;
    await this.openNative(left, local, title, { preview: input.preview ?? true, ...(input.viewColumn !== undefined ? { viewColumn: input.viewColumn } : {}) });
  }

  /**
   * REQ-DIF-124: `path` on disk in two worktrees, the left one read-only and the right one the editable working file, in
   * the side-by-side view unless `diff.viewer` is `native` or the view declines (not text), then in VS Code's own. A
   * symbolic link is a read-only document with its target path on either side (`workingUri`).
   */
  async openFiles(input: { left: boolean; leftRoot: string; root: string; path: string; right: boolean; title: string }): Promise<void> {
    // REQ-DIF-125: a side with no file (only in one worktree) is an empty read-only document, as a deleted file's is.
    const empty = (root: string) => this.emptySide(root, input.path);
    const right = input.right ? DiffProvider.workingUri(input.root, input.path) : empty(input.root);
    const file = input.left ? DiffProvider.workingUri(input.leftRoot, input.path) : empty(input.leftRoot);
    if (this.sideBySide && read<string>('diff.viewer') !== 'native'
      && await this.sideBySide.showDocuments(file, right, input.title, { left: input.leftRoot, right: input.root })) return;
    if (file.scheme !== 'file') return this.openNative(file, right, input.title, { preview: true });
    // VS Code's editor would let the user type into and save the other worktree's file: a read-only copy of its
    // text instead, read once (it does not follow later edits). A binary file, or one over `diffEditor.maxFileSize`,
    // is not read: VS Code is handed the file itself, as the native compare of a binary is.
    const limitMb = vscode.workspace.getConfiguration('diffEditor').get<number>('maxFileSize') ?? 50;
    if (overLimit([await sizeOnDisk(file.fsPath, input.leftRoot)], limitMb)) return this.openNative(file, right, input.title, { preview: true });
    let text: string;
    try {
      text = await readFile(file.fsPath, { encoding: 'utf8', flag: READ_NO_FOLLOW });
    } catch (error) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not read {0}: {1}.', file.fsPath, withoutPeriod(reasonFor(error))));
      return;
    }
    if (textProblem([text]) !== null) return this.openNative(file, right, input.title, { preview: true });
    const left = DiffProvider.uriFor({ repositoryRoot: input.leftRoot, path: input.path, revision: WORKING });
    DiffProvider.held.set(left.toString(), text);
    this.changed.fire(left);
    await this.openNative(left, right, input.title, { preview: true });
  }

  /** An empty read-only document for a side that has no file. */
  private emptySide(root: string, path: string): vscode.Uri {
    const uri = DiffProvider.uriFor({ repositoryRoot: root, path, revision: WORKING }).with({ fragment: 'empty' });
    DiffProvider.held.set(uri.toString(), '');
    return uri;
  }

  /** VS Code's diff editor, marked as ours so REQ-DIF-090 leaves it; a refusal becomes a message (REQ-DIF-044). */
  private async openNative(left: vscode.Uri, right: vscode.Uri, title: string, options: vscode.TextDocumentShowOptions): Promise<void> {
    this.ownNative.add(nativeKey(left, right));
    try {
      await vscode.commands.executeCommand('vscode.diff', left, right, title, options);
    } catch (error) {
      void safeWindow.showErrorMessage(
        vscode.l10n.t('Could not open {0}: {1}.', title, withoutPeriod(reasonFor(error))));
    }
  }

  /**
   * REQ-DIF-005: review a whole commit in the multi-file changes editor rather than as N
   * separate tabs.
   */
  async openChanges(input: {
    repositoryRoot: string;
    title: string;
    paths: readonly string[];
    left: Revision;
    right: Revision;
  }): Promise<void> {
    const resources = await Promise.all(
      input.paths.map(async (path) => {
        const leftPath = await this.followRename(input.repositoryRoot, path, input.left, input.right);
        return [
          vscode.Uri.file(`${input.repositoryRoot}/${path}`),
          this.side(input.repositoryRoot, leftPath, input.left),
          this.side(input.repositoryRoot, path, input.right),
        ] as [vscode.Uri, vscode.Uri, vscode.Uri];
      }),
    );
    await vscode.commands.executeCommand('vscode.changes', input.title, resources);
  }

  dispose(): void {
    this.changed.dispose();
  }
}

/**
 * A comparison's identity, for `ownNative`: the URIs unencoded, because the tab reports the
 * documents through URIs revived on the other side of an IPC boundary, whose encoding of a query
 * differed from the one this side built (measured: the binary fallback was not recognised).
 */
export function nativeKey(left: vscode.Uri, right: vscode.Uri): string {
  return `${left.toString(true)}|${right.toString(true)}`;
}
