import { gitReason } from '../core/git/delimited';
import { parseVersion, type GitVersion } from '../core/git/version';
import { renderMessage } from '../core/l10n/render';
import {
  branchSource, createPlan, sparseUnavailable, type BranchSource, type CreateForm, type PlannedCommand,
} from '../core/branches/worktree-create';
import type { GitExecutor } from '../git/executor';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { added, changePlan, leavingPaths, narrows, skipWorktreePaths, statusPaths, wholeAboveCone, type ChangeForm } from '../core/branches/sparse-change';

/**
 * Create Worktree's runner (REQ-BRN-061; REQ-BRN-064): the commands `createPlan` builds from the
 * form, run in order, each one's outcome kept for the page's progress rows and its result.
 */

export interface CreateOutcome {
  readonly args: readonly string[];
  readonly cwd: string;
  /** The nested repository the command made, if it made one. */
  readonly nested?: string;
  readonly ok: boolean;
  /** git's reason, when it failed. */
  readonly reason?: string;
  /** How a plain nested repository got the branch (`detached` when it was already checked out). */
  readonly source?: BranchSource;
  /** The commit a nested repository made is at, short, for its result row. */
  readonly head?: string;
}

/** Where each plain nested repository kept will take the branch from, read from its own refs. */
export async function readSources(git: GitExecutor, form: Pick<CreateForm, 'nested' | 'branch'>): Promise<Map<string, BranchSource>> {
  const sources = new Map<string, BranchSource>();
  for (const nested of form.nested.filter((each) => each.keep && each.kind === 'plain')) {
    const has = async (ref: string) => (await git.textOrNull(['rev-parse', '--verify', '--quiet', '--end-of-options', ref], { cwd: nested.root })) !== null;
    const local = await has(`refs/heads/${form.branch}`);
    const listed = (await git.textOrNull(['worktree', 'list', '--porcelain'], { cwd: nested.root })) ?? '';
    sources.set(nested.path, branchSource({
      local,
      checkedOut: listed.split('\n').includes(`branch refs/heads/${form.branch}`),
      remote: await has(`refs/remotes/origin/${form.branch}`),
    }));
  }
  return sources;
}

/** The git version that sparse checkout is gated by (`SPARSE_SINCE`); null when git does not say. */
export async function gitVersionAt(git: GitExecutor, cwd: string): Promise<GitVersion | null> {
  return parseVersion((await git.textOrNull(['--version'], { cwd })) ?? '');
}

/**
 * Run the plan. A step on the worktree itself that fails stops the rest, since everything after it needs it; a
 * nested repository that fails is reported and the others still run. Nothing is rolled back: a
 * partial result is kept and reported, with Remove This Worktree…. Below git 2.35 a sparse form runs nothing.
 */
export async function runCreate(
  git: GitExecutor, form: CreateForm,
  /** Before each command and once at the end (`running` null): the page's progress rows. */
  progress?: (plan: readonly PlannedCommand[], outcomes: readonly CreateOutcome[], running: number | null) => void,
  /** Cancel while it runs: stops after the running step, keeping what is made. */
  stopped: () => boolean = () => false,
): Promise<CreateOutcome[]> {
  const off = form.folders !== null ? sparseUnavailable(await gitVersionAt(git, form.root)) : null;
  // Past the page's own gate only (it shows the localised sentence), so the English text is enough here.
  if (off) {
    const refused = [{ args: [], cwd: form.root, ok: false, reason: renderMessage(off, (pattern) => pattern, 'en') }];
    progress?.([], refused, null);
    return refused;
  }
  const sources = await readSources(git, form);
  return runPlan(git, createPlan(form, sources), form.path, sources, progress, stopped);
}

/**
 * Run a plan built by `createPlan` or `changePlan` (REQ-BRN-069), in the worktree at `path`: a step on the worktree
 * itself that fails stops the rest; a nested repository that fails is reported and the others still run.
 */
export async function runPlan(
  git: GitExecutor, plan: readonly PlannedCommand[], path: string, sources: ReadonlyMap<string, BranchSource>,
  progress?: (plan: readonly PlannedCommand[], outcomes: readonly CreateOutcome[], running: number | null) => void,
  stopped: () => boolean = () => false,
): Promise<CreateOutcome[]> {
  const outcomes: CreateOutcome[] = [];
  for (const [index, command] of plan.entries()) {
    if (stopped()) break;
    progress?.(plan, outcomes, index);
    const result = await git.run(command.args, { cwd: command.cwd, intent: 'mutate' });
    const ok = result.exitCode === 0;
    const head = ok && command.nested !== undefined
      ? (await git.textOrNull(['rev-parse', '--short', 'HEAD'], { cwd: `${path}/${command.nested}` }))?.trim()
      : undefined;
    outcomes.push({
      args: command.args, cwd: command.cwd, ok,
      ...(command.nested !== undefined ? { nested: command.nested } : {}),
      ...(ok ? {} : { reason: gitReason(result) }),
      ...(command.nested !== undefined && sources.has(command.nested) ? { source: sources.get(command.nested)! } : {}),
      ...(head ? { head } : {}),
    });
    if (!ok && command.nested === undefined) break;
  }
  progress?.(plan, outcomes, null);
  return outcomes;
}

/** REQ-BRN-069: whether the worktree at `path` is sparse, and its cone set as git lists it (nested repositories included). */
export async function sparseState(git: GitExecutor, path: string): Promise<{ sparse: boolean; listed: string[] }> {
  const sparse = (await git.textOrNull(['config', '--get', 'core.sparseCheckout'], { cwd: path }))?.trim() === 'true';
  const listed = sparse ? ((await git.textOrNull(['sparse-checkout', 'list'], { cwd: path })) ?? '').split('\n').filter(Boolean) : [];
  return { sparse, listed };
}

/**
 * Sparse with patterns that are not cone mode (`core.sparseCheckoutCone` not `true`): Change Sparse Folders… cannot
 * keep them, and `set --cone` with them failed and left the worktree in cone mode (gifix, measured on git 2.56). Also a
 * worktree that says cone but lists patterns (a line starting `/` or `!`, as one left half-flipped by that failure):
 * git then disables cone matching, and Apply failed with `specify directories rather than patterns`.
 */
export async function nonCone(git: GitExecutor, path: string): Promise<boolean> {
  const value = async (key: string) => (await git.textOrNull(['config', '--get', key], { cwd: path }))?.trim();
  const [sparse, cone] = [await value('core.sparseCheckout'), await value('core.sparseCheckoutCone')];
  if (sparse !== 'true') return false;
  if (cone !== 'true') return true;
  const listed = (await git.textOrNull(['sparse-checkout', 'list'], { cwd: path })) ?? '';
  return listed.split('\n').some((line) => line.startsWith('/') || line.startsWith('!'));
}

/** REQ-BRN-069: the files with work in them that Apply would take off the disk; Apply is refused while there are any. */
export async function workLeaving(git: GitExecutor, form: ChangeForm): Promise<string[]> {
  if (!narrows(form)) return [];
  const status = await git.textOrNull(['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--ignored=matching'], { cwd: form.path });
  // A status git could not give is not "nothing there": everything is taken as leaving, so Apply stays refused.
  if (status === null) return ['(git status failed)'];
  // A skip-worktree file is not in git status, and `set --cone` deleted one with local edits when the worktree was
  // made sparse (gifix, measured on git 2.56): each one on the disk counts as work, as a modified file does.
  const flagged = await git.textOrNull(['ls-files', '-v', '-z'], { cwd: form.path });
  if (flagged === null) return ['(git ls-files failed)'];
  const skipped = skipWorktreePaths(flagged).filter((path) => lstatSync(join(form.path, path), { throwIfNoEntry: false }) !== undefined);
  let paths = [...statusPaths(status), ...skipped];
  // An ignored folder reported whole, with part of the cone in it, is listed file by file (a nested repository as its folder).
  for (const folder of wholeAboveCone(paths, form)) {
    const inside = await git.textOrNull(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', folder], { cwd: form.path });
    if (inside === null) return [`${folder} (git ls-files failed)`];
    paths = [...paths.filter((path) => path !== folder), ...inside.split('\0').filter(Boolean)];
  }
  return leavingPaths(paths, form);
}

/** REQ-BRN-069: Apply, after the guard: the change's commands, run as Create's are; nothing run when work would leave. */
export async function runChange(
  git: GitExecutor, form: ChangeForm,
  progress?: (plan: readonly PlannedCommand[], outcomes: readonly CreateOutcome[], running: number | null) => void,
  stopped: () => boolean = () => false,
): Promise<CreateOutcome[] | { refused: string[] }> {
  const off = sparseUnavailable(await gitVersionAt(git, form.root));
  if (off) return { refused: [renderMessage(off, (pattern) => pattern, 'en')] };
  if (await nonCone(git, form.path)) return { refused: ['(the worktree has non-cone sparse patterns)'] };
  const work = await workLeaving(git, form);
  if (work.length > 0) return { refused: work };
  const sources = await readSources(git, { nested: added(form), branch: form.branch });
  return runPlan(git, changePlan(form, sources), form.path, sources, progress, stopped);
}
