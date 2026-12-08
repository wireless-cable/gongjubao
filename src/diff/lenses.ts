import { diffTabsShowing } from './tabs';
import * as vscode from 'vscode';
import { diffLenses, lineLenses } from '../core/diff/lenses';
import { SCHEME } from '../core/diff/revision';
import { parsePatch, indexBlobOf } from '../core/patch/parse';
import { localise } from '../l10n';
import { read, folderScope } from '../settings';
import type { RepositoryManager } from '../repository/manager';

/**
 * Stage and discard from inside the diff (REQ-DIF-047, REQ-DIF-049).
 *
 * A CodeLens per hunk on the modified side, plus the `N changes · M staged` header. The
 * gutter toolbars the reference implementation uses are both proposed ids, so this is the
 * stable variant's affordance; the proposed variant adds the toolbars over the *same*
 * commands (REQ-ARC-014's parity rule), which is why nothing here builds a patch — it hands
 * `gongjubao.stageChange` and `gongjubao.rollbackChange` the `(uri, changes, index)`
 * invocation REQ-EDT-007 already defined.
 *
 * **Only in a diff.** The provider is registered over `file:` documents, because that is
 * what the modified side of a working-tree comparison is, and a file document is also an
 * ordinary editor. So it answers with lenses only while some open tab is a diff whose
 * original side is ours.
 *
 * ponytail: the scope is per *document*, not per editor — a file open both in a diff tab and
 * in a plain tab shows the lenses in both. VS Code exposes no way to ask which editor a
 * `provideCodeLenses` call is for; a per-editor answer needs the active-tab check plus a
 * refresh on every tab change, and that is the upgrade path if anyone reports it.
 */
export class DiffLenses implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(private readonly repositories: RepositoryManager) {
    this.subscriptions.push(
      // Staging moves the counter and removes a hunk, and both arrive as a rescan.
      this.repositories.onDidChange(() => this.changed.fire()),
      vscode.window.tabGroups.onDidChangeTabs(() => this.changed.fire()),
    );
  }

  /** Whether this document is the modified side of a comparison this extension opened. */
  private inDiff(uri: vscode.Uri): boolean {
    const target = uri.toString();
    return diffTabsShowing(uri).some((pair) => pair.modified.toString() === target && pair.original.scheme === SCHEME);
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    if (document.uri.scheme !== 'file' || !this.inDiff(document.uri)) return [];
    const target = this.repositories.locate(document.uri);
    if (!target) return [];

    // The same `git diff` the staging command parses, so the lens and the command can never
    // disagree about which hunks exist. The counter's two numbers are git's own: everything
    // uncommitted, and the part of it that is in the index (REQ-CMT-023).
    const [unstaged, all, staged] = await Promise.all([
      this.hunksOf(target.root, ['diff', '--full-index', '--', target.path], target.path),
      this.hunksOf(target.root, ['diff', 'HEAD', '--', target.path], target.path),
      this.hunksOf(target.root, ['diff', '--full-index', '--cached', '--', target.path], target.path),
    ]);

    // REQ-DIF-049's per-line gesture, as a checkbox each. Behind a setting because it is one
    // row of chrome per changed line: welcome on a four-line hunk, not on a forty-line one.
    //
    // **Two sources, because the checkbox is a toggle and the two states live in different
    // diffs.** An unticked line is one git reports as unstaged (`git diff`); a ticked one is
    // in `git diff --cached`. In a *Staged ↔ Local* comparison only the first set has
    // line numbers that mean anything on screen, and a staged line has by definition left
    // that view — the ticked ones are for a *HEAD ↔ Local* comparison, which is where
    // both states are visible at once and a toggle reads as a toggle.
    const showLines = read<boolean>('diff.stageLineLens', folderScope(target)) ?? true;
    const perLine = showLines
      ? [
        ...(unstaged.file ? lineLenses(unstaged.file, false) : []),
        ...(staged.file ? lineLenses(staged.file, true) : []),
      ]
      : [];

    // Each Stage or Unstage lens carries the index blob its diff was
    // read from, so a lens left on screen after the index moved is refused, not applied elsewhere.
    const built = (command: string | null) => {
      const blob = command === 'gongjubao.stageChange' ? (unstaged.file ? indexBlobOf(unstaged.file, 'old') : null)
        : command === 'gongjubao.unstageChange' ? (staged.file ? indexBlobOf(staged.file, 'new') : null) : null;
      return blob ? [{ indexBlob: blob }] : [];
    };
    return [...diffLenses(unstaged.file, { changes: all.count, staged: staged.count }), ...perLine]
      .map((lens) => {
      const range = new vscode.Range(lens.line - 1, 0, lens.line - 1, 0);
      const title = localise(lens.title);
      return lens.command === null
        ? new vscode.CodeLens(range, { title, command: '' })
        : new vscode.CodeLens(range, {
          title,
          command: lens.command,
          arguments: [document.uri, [lens.change], 0, ...built(lens.command)],
        });
    });
  }

  private async hunksOf(root: string, args: readonly string[], path: string) {
    const files = parsePatch(await this.repositories.git.text(args, { cwd: root }));
    const file = files.find((candidate) => candidate.newPath === path) ?? null;
    return { file, count: file ? file.hunks.length : 0 };
  }

  dispose(): void {
    this.changed.dispose();
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}
