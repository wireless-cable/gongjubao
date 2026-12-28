import { refuseChangedBytes, refuseFiltered, unsavedEditorOf } from '../patch/partial';
import { gitReason } from '../core/git/delimited';
import { PATCH_SOURCE_OPTIONS } from '../core/patch/apply';
import * as vscode from 'vscode';
import { parsePatch, type FilePatch } from '../core/patch/parse';
import { buildPatch, changesFromRanges, selectedSpans, selectionFromRanges } from '../core/patch/build';
import {
  hunkAt, nextHunk, previousHunk, previousContent,
} from '../core/gutter/hunks';
import { DiffProvider } from '../diff/content';
import { INDEX, WORKING } from '../core/diff/revision';
import type { LineRange } from '../core/gutter/line-change';
import type { RepositoryManager } from '../repository/manager';
import { safeWindow } from '../notify/messages';

/**
 * Acting on one change in the editor (REQ-EDT-002, REQ-EDT-003, REQ-EDT-004).
 *
 * Every action takes the hunk under the caret, or the hunks a selection touches, and
 * nothing else — that is what makes them different from the file-level commands.
 */
export class ChangeActions {
  constructor(
    private readonly repositories: RepositoryManager,
    private readonly diffs: DiffProvider,
  ) {}

  /** One `git diff` over a file, parsed. `against` is empty for the unstaged diff. */
  private async diffOf(target: { root: string; path: string }, against: readonly string[]) {
    const out = await this.repositories.git.text(['diff', ...PATCH_SOURCE_OPTIONS, ...against, '--', target.path], { cwd: target.root });
    return parsePatch(out).find((candidate) => candidate.newPath === target.path);
  }

  /** The file's unstaged diff, parsed — what the gutter marks (REQ-EDT-001). */
  private async patchFor(source: vscode.TextEditor | vscode.Uri) {
    const target = this.repositories.locate(source instanceof vscode.Uri ? source : source.document.uri);
    if (!target) return undefined;
    const file = await this.diffOf(target, []);
    return file ? { target, file } : undefined;
  }

  /**
   * The change at `ranges`, staged or not (REQ-EDT-006).
   *
   * The gutter measures against the index, so a change that has been staged leaves no
   * marker and `git diff` cannot see it — which is why **Rollback This Change** did
   * nothing on a staged change and said nothing either. The unstaged diff is still tried
   * first, so what the gutter shows is what the action acts on; only when there is nothing
   * there does it fall back to `git diff HEAD`, which sees both sides at once.
   */
  private async changeAt(uri: vscode.Uri, ranges: readonly LineRange[], inHunk = false) {
    const target = this.repositories.locate(uri);
    if (!target) return undefined;

    // The same question the rollback's patch asks (`selectionFromRanges`), which anchors a removed
    // line where it was: `hunksIntersecting` anchors a deletion at the hunk's first context line,
    // so rolling back a deleted line said "The selection covers no change".
    // `inHunk`: Copy Previous Content's question, any line of a hunk (it copies the hunk's old text).
    const touches = (file: FilePatch | null) => file !== null && (inHunk
      ? ranges.some((range) => hunkAt(file, range.start) !== null)
      : selectionFromRanges(file, ranges).hunks.size > 0);
    const unstaged = await this.diffOf(target, []);
    if (unstaged && touches(unstaged)) {
      return { target, file: unstaged, staged: false };
    }

    const combined = await this.diffOf(target, ['HEAD']);
    if (combined && touches(combined)) {
      return { target, file: combined, staged: true };
    }
    return undefined;
  }

  /** REQ-EDT-003, wrapping so stepping never appears to stall. */
  async goToChange(editor: vscode.TextEditor, direction: 'next' | 'previous'): Promise<void> {
    const found = await this.patchFor(editor);
    if (!found) return;

    const line = editor.selection.active.line + 1;
    const range = direction === 'next' ? nextHunk(found.file, line) : previousHunk(found.file, line);
    if (!range) {
      void safeWindow.showInformationMessage(vscode.l10n.t('No unstaged changes in this file.'));
      return;
    }

    const position = new vscode.Position(Math.max(0, range.start - 1), 0);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }

  /**
   * The same, over ranges someone else worked out (REQ-EDT-007).
   *
   * The inline change widget has no selection to read; it knows its own change and
   * nothing else.
   */
  async rollbackRanges(uri: vscode.Uri, ranges: readonly LineRange[]): Promise<void> {
    // A stale buffer: its line numbers, git's file: refused before any git call.
    if (unsavedEditorOf(uri)) return;
    const found = await this.changeAt(uri, ranges);
    if (!found) {
      void safeWindow.showInformationMessage(vscode.l10n.t('The selection covers no change.'));
      return;
    }

    if (await refuseFiltered(this.repositories.git, found.target)) return;

    // The question names the lines that go: the change the widget is
    // on and not the git hunks around it.
    const selection = changesFromRanges(found.file, ranges);
    const spans = selectedSpans(found.file, selection);
    const list = spans.lines.map(([from, to]) => (from === to ? `${from}` : `${from}–${to}`)).join(', ');
    const single = spans.lines.length === 1 && spans.lines[0]?.[0] === spans.lines[0]?.[1];
    const parts = [
      ...(spans.lines.length > 0 ? [single ? vscode.l10n.t('line {0}', list) : vscode.l10n.t('lines {0}', list)] : []),
      // A replaced line is named by its new number; the removed lines only when nothing replaces them.
      ...(spans.restored > 0 && spans.lines.length === 0 ? [spans.restored === 1
        // "after line 0" read oddly for a deletion at the top.
        ? (spans.after === 0 ? vscode.l10n.t('the removed first line') : vscode.l10n.t('the removed line after line {0}', spans.after))
        : (spans.after === 0 ? vscode.l10n.t('the {0} removed lines at the top', spans.restored) : vscode.l10n.t('the {0} removed lines after line {1}', spans.restored, spans.after))] : []),
    ];
    const count = parts.join(vscode.l10n.t(' and '));
    // REQ-EDT-006: a staged change is rolled back out of the index and the working tree
    // together, and the question says so — undoing half of it is a state the user did not
    // ask for and would have to discover.
    const detail = found.staged
      ? ' It is staged, so this removes it from the index and reverts the file in one act.'
      : '';
    const picked = await safeWindow.showWarningMessage(
      vscode.l10n.t('Roll back {0} in {1}?{2} This cannot be undone.', count, found.target.path, detail),
      { modal: true },
      'Rollback',
    );
    if (picked !== 'Rollback') return;

    // Applied in reverse, which is the only way to undo a hunk without touching the rest
    // of the file. `--index` extends that to the index, so a staged change goes from both.
    // The change the widget is on, not the whole git hunk (which merges changes
    // within its context of each other), reverse-projected because it is applied --reverse.
    const patch = buildPatch([found.file], new Map([[found.file.newPath, selection]]), true);
    if (refuseChangedBytes(patch, found.target.path) || await refuseFiltered(this.repositories.git, found.target)) return;
    const result = await this.repositories.git.run(
      ['apply', '--reverse', '--whitespace=nowarn', ...(found.staged ? ['--index'] : []), '-'],
      { cwd: found.target.root, intent: 'mutate', stdin: patch },
    );
    // Cancel on its review page ran nothing and is not an error.
    if (result.cancelled) return;
    if (result.exitCode !== 0) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not roll back: {0}.', gitReason(result)));
      return;
    }
    await this.repositories.refresh(found.target.root);
  }

  /**
   * REQ-EDT-002: Show Diff for This Change: the staging view (HEAD ↔ working
   * tree by checkbox), opened at the caret's line; `diff.viewer: native` keeps Staged ↔ Local.
   */
  async showDiffForChange(editor: vscode.TextEditor): Promise<void> {
    const found = await this.patchFor(editor);
    if (!found) return;
    await this.diffs.openDiff({
      repositoryRoot: found.target.root,
      path: found.target.path,
      left: INDEX,
      right: WORKING,
      stage: true,
      line: editor.selection.active.line,
    });
  }

  /** REQ-EDT-002: Copy Previous Content — what the hunk under the caret replaced. */
  async copyPreviousContent(editor: vscode.TextEditor): Promise<void> {
    // REQ-EDT-006: a staged change has no marker and no unstaged diff, but it still
    // replaced something, and the caret can still be inside it.
    const line = editor.selection.active.line + 1;
    const found = await this.changeAt(editor.document.uri, [{ start: line, end: line }], true);
    if (!found) {
      void safeWindow.showInformationMessage(vscode.l10n.t('The caret is not inside a change.'));
      return;
    }

    const hunk = hunkAt(found.file, line);
    if (!hunk) {
      void safeWindow.showInformationMessage(vscode.l10n.t('The caret is not inside a change.'));
      return;
    }
    await vscode.env.clipboard.writeText(previousContent(hunk));
    void vscode.window.setStatusBarMessage(vscode.l10n.t('Previous content copied'), 3000);
  }
}
