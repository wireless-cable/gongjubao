import type { GitExecutor } from '../git/executor';
import { NO_BLAME, type BlameColumn } from '../core/blame/columns';
import { blameColumn, blankColumn, commitOf } from '../blame/revision-blame';
import { localise } from '../l10n';

/** The merge view's columns by git side; the page puts each under its heading (REQ-CNF-040). */
export type MergeBlame = Readonly<Record<'ours' | 'theirs' | 'base' | 'merged', BlameColumn>>;

/**
 * The merge view's blame (REQ-BLM-031):
 * each side since the merge base, the base column at the base, the merged text none.
 *
 * Every column is blamed from the commit that produced its index stage, and only after its text is
 * checked to be that commit's: `<commit>:<path>` must be the stage's blob (`:1` base, `:2` ours,
 * `:3` theirs), or the column says why it has none, never another file's names. That is what makes
 * a cherry-pick (base `:1` = the picked commit's parent), a rebase pick (the same), a revert (`:1` =
 * the reverted commit, `:3` = its parent), a side renamed and a stash pop (no incoming head) come out
 * right. The base is the commit whose blob `:1` is — a merge base, the incoming head's parent or the
 * incoming head itself; a criss-cross merge's virtual base is none of them, and its sides are blamed
 * since all its merge bases (`merge-base --all`). A side whose
 * commit is a base or older has changed nothing since: its rows are empty and git is not asked,
 * since `git blame X ^X` blames the working tree.
 */
export async function mergeBlame(git: GitExecutor, root: string, path: string, incoming: string | undefined): Promise<MergeBlame> {
  const text = async (args: string[]) => (await git.textOrNull(args, { cwd: root }))?.trim() || null;
  const blobAt = (spec: string) => text(['rev-parse', '--verify', '--quiet', '--end-of-options', spec]);
  const why = (reason: (typeof NO_BLAME)[keyof typeof NO_BLAME]): BlameColumn => ({ why: localise(reason) });
  const [stageBase = null, stageOurs = null, stageTheirs = null] = await Promise.all([1, 2, 3].map((stage) => blobAt(`:${stage}:${path}`)));
  const ours = await commitOf(git, root, 'HEAD');
  const theirs = incoming === undefined ? null : await commitOf(git, root, incoming);

  // The base: the candidate whose version of the file is stage 1.
  const mergeBases = ours && theirs
    ? (await text(['merge-base', '--all', '--end-of-options', ours, theirs]))?.split('\n').filter(Boolean) ?? []
    : [];
  const parent = theirs ? await commitOf(git, root, `${theirs}^`) : null;
  let base: string | null = null;
  if (stageBase) {
    for (const candidate of [...mergeBases, parent, theirs]) {
      if (candidate && await blobAt(`${candidate}:${path}`) === stageBase) { base = candidate; break; }
    }
  }
  const bases = base ? [base] : mergeBases;
  const virtual = stageBase !== null && base === null && mergeBases.length > 1;
  // Two heads with no merge base in a shallow clone: the history between them is cut off, and a
  // plain blame would give every line to the shallow tip. Unrelated histories
  // in a full clone are blamed plainly: there every line is its side's own.
  const shallow = theirs !== null && mergeBases.length === 0 && await text(['rev-parse', '--is-shallow-repository']) === 'true';

  const side = async (commit: string | null, stage: string | null, missing: BlameColumn): Promise<BlameColumn> => {
    if (!commit) return missing;
    if (!stage) return why(NO_BLAME.empty);
    const blob = await blobAt(`${commit}:${path}`);
    if (blob === null) return why(NO_BLAME.renamed);
    if (blob !== stage) return why(NO_BLAME.notItsCommit);
    if (shallow) return why(NO_BLAME.shallow);
    if (bases.length === 0) return blameColumn(git, root, path, { blame: { rev: commit } });
    for (const each of bases) {
      // `--is-ancestor` exits 0 when the side is the base or older: nothing changed since.
      if ((await git.run(['merge-base', '--is-ancestor', '--end-of-options', commit, each], { cwd: root })).exitCode === 0) return blankColumn(0);
    }
    return blameColumn(git, root, path, { blame: { rev: commit, base: bases } });
  };

  return {
    ours: await side(ours, stageOurs, why(NO_BLAME.failed)),
    theirs: await side(theirs, stageTheirs, why(NO_BLAME.noIncoming)),
    base: !stageBase ? why(NO_BLAME.empty) : base ? await blameColumn(git, root, path, { blame: { rev: base } }) : why(virtual ? NO_BLAME.virtualBase : theirs === null ? NO_BLAME.noBase : NO_BLAME.renamed),
    merged: why(NO_BLAME.merged),
  };
}
