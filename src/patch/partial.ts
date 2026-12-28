import { applyArgs, PATCH_SOURCE_OPTIONS } from '../core/patch/apply';
import { gitReason, lastLine } from '../core/git/delimited';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { parsePatch, indexBlobOf, stagedBlobOf, sameIndexEntry, type FilePatch } from '../core/patch/parse';
import type { RunResult } from '../git/executor';
import { buildPatch, selectionFromRanges, hunksFromRanges, PartialSelectionRefused } from '../core/patch/build';
import { localise } from '../l10n';
import { fallbackNotice, fallbackRange } from '../core/diff/lenses';
import type { LineRange } from '../core/gutter/line-change';
import type { RepositoryManager } from '../repository/manager';
import { safeWindow } from '../notify/messages';
import { conversionOf } from '../git/conversion';
import { askedIn, askEither, changedMeanwhile, onOneLine, titled } from '../notify/question';
import { pathsNow, runUnchanged, unchanged } from '../commit/files-now';
import type { Asking } from '../core/question';

/**
 * What the view the change came from was showing, when it is known. `text` is the
 * index's text as the gutter showed it; `indexBlob` the index blob the lens was built from (an
 * unstage lens on a stale view would take the wrong line).
 */
export interface Seen { readonly text?: string; readonly indexBlob?: string }

/**
 * An editor with unsaved changes numbers its lines as the buffer
 * does, and the change's line numbers came from it, while git works on the file on disk: the
 * wrong line was taken. Refused, and said, before any git call.
 */
export function unsavedEditorOf(uri: vscode.Uri, effect: 'numbers' | 'writes' = 'numbers'): boolean {
  const document = vscode.workspace.textDocuments.find((each) => each.isDirty && each.uri.toString() === uri.toString());
  if (!document) return false;
  // dirtyname: one name for the file in both warnings, as VS Code names it to the user — relative
  // to its workspace folder, with the folder's name in a multi-root workspace (`asRelativePath`).
  // The file-level revert named it relative to its repository, which differs when the folder sits
  // inside the repository.
  const name = vscode.workspace.asRelativePath(uri);
  void safeWindow.showWarningMessage(effect === 'numbers'
    ? vscode.l10n.t('{0} has unsaved changes in an editor; save or revert them first: the change is numbered as the editor shows it, and git works on the file on disk.', name)
    : vscode.l10n.t('{0} has unsaved changes in an editor; save or revert them first, so this does not write the file under them.', name));
  return true;
}

/**
 * A file with a `filter` in `.gitattributes`, refused and said: its diff has the lines that the filter made, and the
 * editor's line numbers can point at other ones. A part of a filter's output (a pointer, an encrypted text) is no file.
 */
export async function refuseFiltered(git: Parameters<typeof conversionOf>[0], target: { root: string; path: string }): Promise<boolean> {
  const conversion = await conversionOf(git, target.root, target.path);
  if (conversion?.filter === false) return false;
  if (conversion === null) void safeWindow.showWarningMessage(vscode.l10n.t('git could not say if {0} goes through a filter (.gitattributes). Nothing was done.', target.path));
  else void safeWindow.showWarningMessage(vscode.l10n.t('{0} goes through a filter before git stores it (.gitattributes), so its lines here are not the lines that git has. A part of it cannot be staged, unstaged or rolled back. Nothing was done. Act on the whole file.', target.path));
  return true;
}

/**
 * A patch made here from a diff that was read as text, refused and said when the diff had bytes that are no UTF-8: they
 * are U+FFFD in it, which git would write into the file or the index in their place.
 */
export function refuseChangedBytes(patch: string, path: string): boolean {
  if (!patch.includes('\uFFFD')) return false;
  void safeWindow.showWarningMessage(vscode.l10n.t('{0} has text here that is not UTF-8, and this action would change that text. Nothing was done. Act on the whole file, or use git in a terminal.', path));
  return true;
}

/**
 * One commit's change to one file, or the selected lines of it, applied or reverted into the
 * working tree only (REQ-LOG-112, REQ-APL-024, REQ-HIS-032): the Log's file menu and the History's
 * row menu both run this, so the same act refuses, asks and reports the same way.
 *
 * Refused over an editor with unsaved changes to the file (its next save would
 * overwrite what git wrote), checked with `git apply --check`, confirmed over `page` (nothing here undoes it), applied unstaged, the one repository refreshed **before** the
 * status bar says so (REQ-HIS-033).
 */
export async function applyCommitChange(
  repositories: RepositoryManager,
  change: { root: string; hash: string; path: string; patch: string; reverse: boolean; lines: boolean },
  page?: Asking,
): Promise<void> {
  const { root, hash, path, patch, reverse, lines } = change;
  if (refuseChangedBytes(patch, path)) return;
  if (lines && await refuseFiltered(repositories.git, { root, path })) return;
  if (unsavedEditorOf(vscode.Uri.file(join(root, path)), 'writes')) return;
  const { git } = repositories;
  const now = () => pathsNow(git, root, [path]);
  const before = await now();
  const options = { cwd: root, intent: 'mutate' as const, stdin: patch };

  const checked = await git.run(applyArgs(1, { check: true, reverse }), options);
  // Cancel on a review page ran nothing and is not an error (the check is a write's run too).
  if (checked.cancelled) return;
  if (checked.exitCode !== 0) {
    // git's own words: they name the file and the line, which a paraphrase would lose.
    void safeWindow.showErrorMessage(reverse
      ? vscode.l10n.t('Cannot revert {0}: {1}', path, lastLine(checked.stderr))
      : vscode.l10n.t('Cannot apply {0}: {1}', path, lastLine(checked.stderr)));
    return;
  }
  const short = hash.slice(0, 12);
  const confirm = reverse ? vscode.l10n.t('Revert') : vscode.l10n.t('Apply');
  const shown = onOneLine(path);
  const title = lines
    ? (reverse
      ? vscode.l10n.t('Revert the selected lines of the changes {0} made to {1}?', short, shown)
      : vscode.l10n.t('Apply the selected lines of the changes {0} made to {1} to the working tree?', short, shown))
    : (reverse
      ? vscode.l10n.t('Revert the changes {0} made to {1}?', short, shown)
      : vscode.l10n.t('Apply the changes {0} made to {1} to the working tree?', short, shown));
  const asked = { ...titled(title, vscode.l10n.t('The file on disk changes, and this cannot be undone here.')), buttons: [confirm], repository: { git, root } };
  if (await askEither(page, askedIn(repositories.all, root, asked)) !== confirm) return;
  // `.gitattributes` can have changed while the question was open.
  if (lines && await refuseFiltered(repositories.git, { root, path })) return;

  let edited = false;
  const applied = await runUnchanged(git, applyArgs(1, { reverse }), options, async (seen) => {
    edited = unsavedEditorOf(vscode.Uri.file(join(root, path)), 'writes');
    return !edited && unchanged(before, await now(), seen);
  });
  if (applied === null) {
    if (!edited) changedMeanwhile(confirm);
    return;
  }
  if (applied.cancelled) return;
  if (applied.exitCode !== 0) {
    void safeWindow.showErrorMessage(reverse
      ? vscode.l10n.t('Could not revert {0}: {1}', path, lastLine(applied.stderr))
      : vscode.l10n.t('Could not apply {0}: {1}', path, lastLine(applied.stderr)));
    return;
  }
  await repositories.refresh(root);
  // REQ-HIS-033: a write that appears to do nothing is one people repeat.
  void vscode.window.setStatusBarMessage(reverse
    ? vscode.l10n.t('Reverted this change in {0}', path)
    : vscode.l10n.t('Applied this change to {0}', path), 4000);
}

/**
 * Staging part of a file (REQ-CMT-030, REQ-CMT-031, REQ-CMT-032).
 *
 * Driven from the editor's own selection rather than a bespoke preview: the diff editor
 * already shows the hunks, and a command over the selection is how a user stages part of
 * a file without leaving it.
 */
export class PartialStaging {
  constructor(private readonly repositories: RepositoryManager) {}

  /**
   * Stage exactly what the selection covers, or the whole hunks it touches.
   *
   * REQ-DIF-049 makes the selection the primary gesture and names what an *empty* one does:
   * a caret is a position and not an extent, so it falls back to the whole hunk under it —
   * and says which, because an empty selection staging more than the user pointed at
   * silently is the mistake the fallback would otherwise introduce.
   */
  async stageSelection(editor: vscode.TextEditor, wholeHunks: boolean): Promise<void> {
    const empty = editor.selections.every((selection) => selection.isEmpty);
    await this.stageRanges(
      editor.document.uri,
      editor.selections.map((selection) => ({
        start: selection.start.line + 1,
        end: selection.end.line + 1,
      })),
      wholeHunks || empty,
      empty,
    );
  }

  /**
   * The same, over ranges someone else worked out (REQ-EDT-007).
   *
   * The inline change widget knows which change it is on and says so in its own
   * coordinates; it has no selection and no editor to take one from.
   */
  async stageRanges(
    uri: vscode.Uri,
    ranges: readonly LineRange[],
    wholeHunks: boolean,
    announce = false,
    seen: Seen = {},
  ): Promise<void> {
    const target = this.repositories.locate(uri);
    if (!target) return;
    if (unsavedEditorOf(uri)) return;

    const files = parsePatch(await this.repositories.git.text(['diff', ...PATCH_SOURCE_OPTIONS, '--full-index', '--', target.path], { cwd: target.root }));
    const file = files.find((candidate) => candidate.newPath === target.path);
    if (!file) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Nothing unstaged in this file.'));
      return;
    }
    if (file.binary) {
      void safeWindow.showWarningMessage(vscode.l10n.t('A binary file cannot be staged in part; stage the whole file.'));
      return;
    }

    if (await refuseFiltered(this.repositories.git, target)) return;
    const selection = wholeHunks ? hunksFromRanges(file, ranges) : selectionFromRanges(file, ranges);
    if (selection.hunks.size === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('The selection covers no change.'));
      return;
    }

    const patch = this.patchOrRefuse(() => buildPatch([file], new Map([[file.newPath, selection]])));
    if (patch === null || patch === '' || refuseChangedBytes(patch, target.path)) return;

    const result = await this.applyToIndex(target.root, target.path, file, 'old', seen, ['apply', '--cached', '--whitespace=nowarn', '-'], patch);
    // Cancel on its review page ran nothing and is not an error.
    if (result.cancelled) return;
    if (result.exitCode !== 0) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not stage the selection: {0}.', gitReason(result)));
      return;
    }
    // REQ-DIF-049: said only after the staging succeeded, and naming the hunk's own extent
    // rather than the caret's line — the two differ by however much context the hunk carries.
    if (announce) {
      const hunk = fallbackRange(file, ranges[0]?.start ?? 0);
      if (hunk) void safeWindow.showInformationMessage(localise(fallbackNotice(hunk)));
    }
    await this.repositories.refresh(target.root);
  }

  /**
   * Apply `patch` to the index only if the index entry is still the blob the patch was
   * built from (`side` of the diff's `index` line), and still the text the view was showing
   * (`shown`, the gutter's original document) when one is known. The text is compared as the
   * content provider reads it (`git show :<path>`, the same decoding) with CRLF folded to LF,
   * since VS Code may normalise a model's line endings; that cannot hide a moved line. Read and applied in one queue slot (`runPlanned`), so no mutation of ours
   * runs between; another program's still can, and git's own context check is then the last line.
   * Otherwise a change shown against an index that had moved since would match by its context
   * wherever it now fitted.
   */
  private applyToIndex(root: string, path: string, file: FilePatch, side: 'old' | 'new', seen: Seen,
    args: string[], patch: string): Promise<RunResult> {
    const built = indexBlobOf(file, side);
    const { text: shown, indexBlob: expected } = seen;
    return this.repositories.git.runPlanned(root, args.join(' '), async (read) => {
      // The executor runs git with GIT_LITERAL_PATHSPECS, so the path is literal as it is.
      const now = stagedBlobOf((await read(['ls-files', '-s', '--', path])) ?? '');
      // Line breaks folded (CRLF, and a lone CR VS Code shows as one) and a leading BOM dropped:
      // VS Code may normalise or strip either, and neither moves a line.
      const plain = (text: string) => text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      // `:0:<path>`, not `:<path>`: a path such as `0:z.txt` reads as a stage number otherwise.
      const showing = shown === undefined ? true : plain((await read(['show', '--no-textconv', '--end-of-options', `:0:${path}`])) ?? '\0') === plain(shown);
      if (!sameIndexEntry(built, now) || (expected !== undefined && !sameIndexEntry(expected, now)) || !showing) {
        return { exitCode: 1, commandLine: '', cancelled: false, durationMs: 0,
          stderr: vscode.l10n.t('the staged version of {0} changed since this change was read, so nothing was done. Look at it again.', path) };
      }
      // The attributes were read before the patch was made: a filter that came since would make other lines.
      if ((await conversionOf({ textOrNull: (each) => read(each) }, root, path))?.filter !== false) {
        return { exitCode: 1, commandLine: '', cancelled: false, durationMs: 0,
          stderr: vscode.l10n.t('the filter of {0} (.gitattributes) changed meanwhile, so nothing was done', path) };
      }
      return { args, stdin: patch };
    });
  }

  /**
   * Part of a change with no line to pair with (more lines removed than added, or the
   * reverse) has no exact patch; it is refused, never approximated.
   */
  private patchOrRefuse(build: () => string): string | null {
    try {
      return build();
    } catch (error) {
      if (!(error instanceof PartialSelectionRefused)) throw error;
      void safeWindow.showInformationMessage(vscode.l10n.t(
        'That part of the change has no line on the other side to pair with, so it cannot be taken alone: select the whole change.'));
      return null;
    }
  }

  /**
   * Take part of a file back out of the index (REQ-CMT-031, in reverse).
   *
   * The mirror of `stageRanges`, and deliberately the *same* four steps: read a diff, select
   * the lines in it, build one patch, apply it. Two differences, and both are in the two
   * arguments rather than in a second implementation — the diff is `--cached` (HEAD against
   * the index, which is what "already staged" means) and the apply is `--reverse`.
   *
   * REQ-CMT-032's guarantee holds for the same reason it holds there: nothing touches the
   * working tree, so it is byte-identical throughout by construction.
   */
  async unstageRanges(
    uri: vscode.Uri,
    ranges: readonly LineRange[],
    wholeHunks: boolean,
    seen: Seen = {},
  ): Promise<void> {
    const target = this.repositories.locate(uri);
    if (!target) return;
    if (unsavedEditorOf(uri)) return;

    const files = parsePatch(await this.repositories.git.text(
      ['diff', ...PATCH_SOURCE_OPTIONS, '--full-index', '--cached', '--', target.path], { cwd: target.root }));
    const file = files.find((candidate) => candidate.newPath === target.path);
    if (!file) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Nothing staged in this file.'));
      return;
    }
    if (file.binary) {
      void safeWindow.showWarningMessage(vscode.l10n.t('A binary file cannot be unstaged in part; unstage the whole file.'));
      return;
    }

    if (await refuseFiltered(this.repositories.git, target)) return;
    const selection = wholeHunks ? hunksFromRanges(file, ranges) : selectionFromRanges(file, ranges);
    if (selection.hunks.size === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('The selection covers nothing that is staged.'));
      return;
    }

    // Reverse-projected: applied with --reverse, the patch is matched against the index.
    const patch = this.patchOrRefuse(() => buildPatch([file], new Map([[file.newPath, selection]]), true));
    if (patch === null || patch === '' || refuseChangedBytes(patch, target.path)) return;

    const result = await this.applyToIndex(target.root, target.path, file, 'new', seen, ['apply', '--cached', '--reverse', '--whitespace=nowarn', '-'], patch);
    // Cancel on its review page ran nothing and is not an error.
    if (result.cancelled) return;
    if (result.exitCode !== 0) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not unstage the selection: {0}.', gitReason(result)));
      return;
    }
    await this.repositories.refresh(target.root);
  }
}
