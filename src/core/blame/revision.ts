/**
 * Per-line blame of a file at a revision or in the working tree, for the columns of a comparison
 * (REQ-BLM-030, REQ-BLM-031).
 *
 * Two variants, both from the one porcelain parser (`parseBlame`):
 * - plain: `git blame --porcelain <rev> -- <path>`, or the working tree without a revision;
 * - since the merge base(s): `git blame --porcelain --root <rev> ^<base>… -- <path>`, where
 *   git stops at the bases and gives every older line to a commit marked `boundary` (measured,
 *   git 2.56). Those lines are left unannotated: in a conflict, who wrote a line before the base is
 *   not who conflicts with whom. Several bases are a criss-cross merge's (`merge-base --all`).
 *
 * Plain blame marks the root commit `boundary` too (measured), so only the since-base variant
 * reads the mark, and it passes `--root` so a root commit inside the range is not taken for one.
 * A range without a positive revision blames the **working tree**
 * (`X..X`), so a revision that is one of its bases is refused here and the
 * caller checks ancestry before asking.
 */

import { blameArgs, type Blame, type BlameOptions } from './blame';

/** What a column shows for one line. */
export interface LineBlame {
  readonly commit: string;
  readonly author: string;
  readonly authorEmail: string;
  /** Author time, seconds since the epoch. */
  readonly time: number;
  /** Committer time, for `blame.useCommitterTime`. */
  readonly committerTime: number;
  readonly summary: string;
  /** The line is not committed (working tree): git's all-zero commit. */
  readonly uncommitted: boolean;
}

/** The blame of a revision (`rev`), or of the working tree (`rev` null); `base` limits it to the commits since that one or those. */
export interface BlameSource {
  readonly rev: string | null;
  readonly base?: string | readonly string[];
}

const basesOf = (source: BlameSource): readonly string[] =>
  source.base === undefined ? [] : typeof source.base === 'string' ? [source.base] : source.base;

/**
 * A revision as it may stand before blame's terminator, which does not protect it (see
 * `blameArgs`): an object id or one of the operation heads a comparison names, never a word git
 * could read as an option.
 */
const REVISION = /^(?:[0-9a-f]{7,64}|HEAD|ORIG_HEAD|MERGE_HEAD|REBASE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD)$/;

/**
 * The command for `source`, or null when it is refused (a revision of another shape, a base without a revision, or a
 * revision that is its own base). `options` has no default: the adapter's `blameOptions` gives every blame the
 * ignore-revs file and the session list (REQ-BLM-034).
 */
export function revisionBlameArgs(path: string, source: BlameSource, options: BlameOptions): string[] | null {
  const bases = basesOf(source);
  if (source.rev !== null && !REVISION.test(source.rev)) return null;
  if (bases.length > 0 && (source.rev === null || !bases.every((base) => REVISION.test(base)) || bases.includes(source.rev))) return null;
  const args = blameArgs(path, options, source.rev ?? undefined);
  if (bases.length > 0) {
    args.splice(2, 0, '--root');
    args.splice(args.indexOf('--'), 0, ...bases.map((base) => `^${base}`));
  }
  return args;
}

/**
 * One entry per line of the blamed text, in order (index 0 is line 1); null where the line has
 * no annotation: older than the base in the since-base variant, or a line the output left out.
 */
export function lineBlames(blame: Blame, sinceBase: boolean): Array<LineBlame | null> {
  const count = blame.lines.reduce((most, line) => Math.max(most, line.line), 0);
  const rows: Array<LineBlame | null> = Array.from({ length: count }, () => null);
  for (const line of blame.lines) {
    const commit = blame.commits.get(line.hash);
    if (!commit || (sinceBase && commit.boundary)) continue;
    rows[line.line - 1] = {
      commit: line.hash,
      author: commit.author,
      authorEmail: commit.authorEmail,
      time: commit.authorTime,
      committerTime: commit.committerTime,
      summary: commit.summary,
      uncommitted: /^0+$/.test(line.hash),
    };
  }
  return rows;
}
