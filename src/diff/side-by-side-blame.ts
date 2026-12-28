import * as vscode from 'vscode';
import { SCHEME, decodeQuery } from '../core/diff/revision';
import { columnSource, NO_BLAME, type BlameColumn, type ColumnSource } from '../core/blame/columns';
import { newestOnly } from '../core/blame/strip';
import { blameColumn } from '../blame/revision-blame';
import { localise } from '../l10n';
import type { GitExecutor } from '../git/executor';
import type { RepositoryManager } from '../repository/manager';

/** REQ-BLM-030: what a comparison's column blames, in which repository, at which path. */
export interface ColumnBlame {
  readonly root: string | null;
  readonly path: string;
  readonly source: ColumnSource;
}

/** A compared document's blame: a revision document its revision, a file in a repository its working tree. */
export async function documentBlame(repositories: RepositoryManager, uri: vscode.Uri): Promise<ColumnBlame> {
  if (uri.scheme === SCHEME) {
    const ref = decodeQuery(uri.path, uri.query);
    return { root: await repositories.serves(ref.repositoryRoot) ? ref.repositoryRoot : null, path: ref.path, source: columnSource(ref.revision) };
  }
  const located = uri.scheme === 'file' ? repositories.locate(uri) : undefined;
  return located
    ? { root: located.root, path: located.path, source: columnSource({ kind: 'working' }) }
    : { root: null, path: uri.path, source: columnSource(null) };
}

/**
 * Each column's gutter, or why it has none (an empty side has none either). Off, git is not asked:
 * only the reasons go to the page, so the toggle's tooltip names them before it is pressed.
 */
export async function columnBlames(git: GitExecutor, columns: readonly ColumnBlame[], texts: readonly string[], show: boolean): Promise<BlameColumn[]> {
  return Promise.all(columns.map(async ({ root, path, source }, index): Promise<BlameColumn> => {
    const effective: ColumnSource = texts[index] === '' ? { why: NO_BLAME.empty } : root === null ? { why: NO_BLAME.outside } : source;
    if ('why' in effective) return { why: localise(effective.why) };
    // The working tree's and the index's column are blamed on the text they show (`--contents -`), unsaved edits included.
    return show && root !== null ? blameColumn(git, root, path, effective, effective.blame.rev === null ? texts[index] : undefined) : { rows: [], width: 0 };
  }));
}

/** A revision comparison's two columns: each blames its own revision of its own path. */
export function comparisonBlame(root: string, left: { path: string; revision: { kind: string; rev?: string } }, right: { path: string; revision: { kind: string; rev?: string } }): [ColumnBlame, ColumnBlame] {
  return [left, right].map(({ path, revision }) => ({ root, path, source: columnSource(revision) })) as [ColumnBlame, ColumnBlame];
}

/**
 * One tab's Blame toggle (REQ-BLM-030: off, or `diff.showBlame`, when the tab opens; the tab's
 * own after that) and the last blame it gave its page, which a tier-2 test reads.
 */
export class TabBlame {
  show = false;
  last: { show: boolean; panes: readonly BlameColumn[] } | undefined;
  private readonly newest = newestOnly();
  /** The newest ask's answer, stored or dropped: what an overtaken ask waits for. */
  private latest: Promise<unknown> = Promise.resolve();

  /**
   * The page's blame for these columns, or undefined when `still()` says the tab moved on or a newer ask overtook it.
   * An ask for a comparison no longer shown is not made at all: a refresh of the one shown before, read
   * before Show Diff replaced it, asked after the new one, would overtake it and then be dropped itself, so the page would keep
   * the old comparison's columns. An overtaken ask resolves only once the newer one is stored, so whoever awaited it
   * (the toggle's message) sees the tab's blame as it now is.
   */
  async answer(git: GitExecutor, columns: readonly ColumnBlame[], texts: readonly string[], still: () => boolean): Promise<{ show: boolean; panes: readonly BlameColumn[] } | undefined> {
    if (!still()) return undefined;
    const settled = this.ask(git, columns, texts, still);
    this.latest = settled;
    const answer = await settled;
    if (answer !== null) return answer;
    for (let newer = this.latest; ; newer = this.latest) {
      await newer;
      if (newer === this.latest) return undefined;
    }
  }

  /** One ask: its answer once stored, undefined when dropped, null when a newer ask overtook it. */
  private async ask(git: GitExecutor, columns: readonly ColumnBlame[], texts: readonly string[], still: () => boolean): Promise<{ show: boolean; panes: readonly BlameColumn[] } | undefined | null> {
    const panes = await this.newest(() => columnBlames(git, columns, texts, this.show));
    if (!panes) return null;
    if (!still()) return undefined;
    this.last = { show: this.show, panes };
    return this.last;
  }
}
