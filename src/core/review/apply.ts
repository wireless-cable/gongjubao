/**
 * Review mode, Apply after a dry run (design §4.4). Pure.
 *
 * Apply never transplants: it re-runs the approved plan on the real repository (after the drift
 * check of `fingerprint`), replays a conflict resolved in the dry run only where the real run
 * stops on the very same conflict (`replayDecision`), and then compares what the real run left
 * with what the dry run left. Commits made at different moments have different ids, so the
 * comparison is of what they hold: HEAD's tree and branch, each ref's tree (or object, for a ref
 * that names no commit), the index as `ls-files -s` lists it, and the changed files' status and
 * content. A difference is not a warning; it is an error, with its details.
 */

import { message, type Message } from '../l10n/message';
import { isInsideRepository } from '../git/containment';
import { FINGERPRINT_READS, parseStatus } from './fingerprint';
import { stdinOf, type Plan, type PlanStep } from './plan';
import { replayArgs, type RecordedResolution } from './sandbox';

/** The reads an outcome is made from, run in the repository the plan ran in. All read-only. */
export const OUTCOME_READS = {
  tree: ['rev-parse', '--verify', '--quiet', 'HEAD^{tree}'],
  branch: ['symbolic-ref', '--quiet', 'HEAD'],
  refs: ['for-each-ref', '--format=%(refname)%00%(objecttype)%00%(objectname)%00%(tree)'],
  index: ['ls-files', '--stage', '-z'],
  status: FINGERPRINT_READS.status,
} as const;

/** `hash-object --stdin-paths` over the changed files, as the fingerprint reads them. */
export const OUTCOME_CONTENT_READ = ['hash-object', '--stdin-paths'] as const;

export interface Outcome {
  readonly tree: string | null;
  /** `refs/heads/<name>`, or null when HEAD is detached. */
  readonly branch: string | null;
  /** ref name → the commit's tree, or the object id of a ref that names no commit. */
  readonly refs: Readonly<Record<string, string>>;
  readonly index: string;
  readonly status: Readonly<Record<string, string>>;
  /** changed path → its content's blob id (not for a path deleted in the working tree). */
  readonly contents: Readonly<Record<string, string>>;
  /** A read failed or timed out: this outcome equals no other. */
  readonly unreadable: boolean;
}

/** The changed paths whose content `OUTCOME_CONTENT_READ` hashes, in this order. */
export function outcomeContentPaths(status: Readonly<Record<string, string>>): string[] {
  return Object.entries(status).filter(([, code]) => code[1] !== 'D').map(([path]) => path).sort();
}

/**
 * `paths` are the paths `contents` hashed, in order, when the host hashed fewer than
 * `outcomeContentPaths` names (it leaves out what is not a regular file).
 */
export function outcomeOf(reads: { tree: string | null; branch: string | null; refs: string; index: string; status: string; contents: string; paths?: readonly string[]; unreadable?: boolean }): Outcome {
  const refs: Record<string, string> = {};
  for (const line of reads.refs.split('\n')) {
    const [name, type, object, tree] = line.split('\0');
    if (!name || !object) continue;
    refs[name] = type === 'commit' && tree ? tree : (object as string);
  }
  const status = parseStatus(reads.status);
  const paths = reads.paths ?? outcomeContentPaths(status);
  const ids = reads.contents.split('\n').filter((line) => line !== '');
  const contents: Record<string, string> = {};
  paths.forEach((path, index) => { contents[path] = ids[index] ?? ''; });
  const tree = (reads.tree ?? '').trim();
  const branch = (reads.branch ?? '').trim();
  return { tree: tree === '' ? null : tree, branch: branch === '' ? null : branch, refs, index: reads.index, status, contents, unreadable: reads.unreadable === true };
}

/** `ls-files --stage -z` by path; the entries of an unmerged path joined. */
function indexEntries(index: string): Record<string, string> {
  const byPath: Record<string, string> = {};
  for (const record of index.split('\0')) {
    const tab = record.indexOf('\t');
    if (tab > 0) byPath[record.slice(tab + 1)] = `${byPath[record.slice(tab + 1)] ? `${byPath[record.slice(tab + 1)]} ` : ''}${record.slice(0, tab)}`;
  }
  return byPath;
}

/** The working tree before the first step, as the copy reads it and as the real repository does. */
export interface BeforeSteps {
  readonly copy: Outcome;
  readonly real: Outcome;
}

/**
 * What the dry run left (`after`), as the real repository would show it.
 *
 * No filter runs in the copy, so a file that a filter stores in another form (Git LFS) reads there as changed although no
 * step touched it. For a file with the same content in the copy as before the steps, the real repository's answer from
 * before them is the right one: what the content is, and, while the index has the same entry and the copy the same state
 * against it (a new mode changes only that), whether it differs from it.
 */
export function asRealShows(after: Outcome, { copy, real }: BeforeSteps): Outcome {
  const [indexAfter, indexBefore] = [indexEntries(after.index), indexEntries(copy.index)];
  // A file that is not listed as changed has the content of its index entry (`<mode> <id> <stage>`).
  const contentIn = (outcome: Outcome, index: Record<string, string>, path: string) =>
    (outcome.status[path] === undefined ? index[path]?.split(' ')[1] : outcome.contents[path]);
  const status: Record<string, string> = {};
  const contents: Record<string, string> = {};
  for (const path of new Set([...Object.keys(after.status), ...Object.keys(real.status)])) {
    const content = contentIn(after, indexAfter, path);
    const untouched = content === contentIn(copy, indexBefore, path);
    const sameState = (after.status[path]?.[1] ?? ' ') === (copy.status[path]?.[1] ?? ' ');
    const code = untouched && sameState && indexAfter[path] === indexBefore[path]
      ? `${after.status[path]?.[0] ?? ' '}${real.status[path]?.[1] ?? ' '}` : after.status[path];
    if (code === undefined || code === '  ') continue;
    status[path] = code;
    const shown = untouched ? contentIn(real, indexBefore, path) : content;
    if (shown !== undefined) contents[path] = shown;
  }
  return { ...after, status, contents, unreadable: after.unreadable || copy.unreadable || real.unreadable };
}

/**
 * The files the dry run changed, from `diff --cached --name-status --no-renames -z <HEAD before>` in the copy and its
 * outcome: neither reads a file through a filter.
 */
export function changedFilesOf(staged: string, outcome: Outcome): { status: string; path: string }[] {
  const files = new Map<string, string>();
  const parts = staged.split('\0');
  for (let index = 0; index + 1 < parts.length; index += 2) files.set(parts[index + 1] as string, parts[index] as string);
  for (const [path, code] of Object.entries(outcome.status)) {
    if (code[1] === 'D') files.set(path, 'D');
    else if (code[1] !== ' ' && code[1] !== '?' && !files.has(path)) files.set(path, 'M');
  }
  return [...files].map(([path, status]) => ({ status, path })).filter((each) => replayablePath(each.path)).sort((a, b) => (a.path < b.path ? -1 : 1));
}

/** One way the real run's outcome differs from the dry run's: for the error page's debug block. */
export interface OutcomeDifference {
  readonly what: 'tree' | 'branch' | 'ref' | 'index' | 'file' | 'unreadable';
  /** The ref or path, where there is one. */
  readonly name?: string;
  readonly dryRun: string | null;
  readonly real: string | null;
}

/**
 * Where the real run's outcome differs from the dry run's, or an empty list. The index is
 * compared whole and then named by path, so the debug block says which entry differs.
 */
export function compareOutcomes(dryRun: Outcome, real: Outcome): OutcomeDifference[] {
  const out: OutcomeDifference[] = [];
  if (dryRun.unreadable || real.unreadable) out.push({ what: 'unreadable', dryRun: dryRun.unreadable ? 'unreadable' : null, real: real.unreadable ? 'unreadable' : null });
  if (dryRun.tree !== real.tree) out.push({ what: 'tree', dryRun: dryRun.tree, real: real.tree });
  if (dryRun.branch !== real.branch) out.push({ what: 'branch', dryRun: dryRun.branch, real: real.branch });
  for (const name of [...new Set([...Object.keys(dryRun.refs), ...Object.keys(real.refs)])].sort()) {
    if (dryRun.refs[name] !== real.refs[name]) out.push({ what: 'ref', name, dryRun: dryRun.refs[name] ?? null, real: real.refs[name] ?? null });
  }
  if (dryRun.index !== real.index) {
    const [a, b] = [indexEntries(dryRun.index), indexEntries(real.index)];
    const paths = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().filter((path) => a[path] !== b[path]);
    for (const path of paths) out.push({ what: 'index', name: path, dryRun: a[path] ?? null, real: b[path] ?? null });
    if (paths.length === 0) out.push({ what: 'index', dryRun: null, real: null });
  }
  for (const path of [...new Set([...Object.keys(dryRun.status), ...Object.keys(real.status)])].sort()) {
    const said = (outcome: Outcome) => (outcome.status[path] === undefined ? null : `${outcome.status[path]} ${outcome.contents[path] ?? '(deleted)'}`);
    if (said(dryRun) !== said(real)) out.push({ what: 'file', name: path, dryRun: said(dryRun), real: said(real) });
  }
  return out;
}

/** The debug block's lines, one per difference; the values are git data, the words around them localised. */
export function differenceLines(differences: readonly OutcomeDifference[]): Message[] {
  return differences.map((each) => (each.name === undefined
    ? message('{0}: in the dry run {1}, in the real run {2}', each.what, each.dryRun ?? '-', each.real ?? '-')
    : message('{0} {1}: in the dry run {2}, in the real run {3}', each.what, each.name, each.dryRun ?? '-', each.real ?? '-')));
}

/** The error page's sentence for a difference. */
export function differenceMessage(differences: readonly OutcomeDifference[]): Message {
  return message('The real run did not end as the dry run did ({0} {0,choice,1#difference|2#differences}). Nothing was undone; the details are below.', differences.length);
}

/**
 * A resolved path from the dry run's index: `ls-files -s -z -- <paths>` after the user resolved,
 * stage 0 entries only. A path with no stage 0 entry was resolved by deleting it.
 */
export function stagedResolutions(stdout: string, paths: readonly string[]): Map<string, { mode: string; oid: string } | { deleted: true }> {
  const out = new Map<string, { mode: string; oid: string } | { deleted: true }>();
  for (const record of stdout.split('\0')) {
    const match = /^(\d{6}) ([0-9a-f]{40,64}) 0\t([\s\S]+)$/.exec(record);
    if (match) out.set(match[3] as string, { mode: match[1] as string, oid: match[2] as string });
  }
  for (const path of paths) if (!out.has(path)) out.set(path, { deleted: true });
  return out;
}

/**
 * Whether a path from git's index may be written under the working tree: relative, no `..`
 * segment, no `.git` segment. Replay writes files the sandbox's git named; this keeps a hostile
 * name from writing outside the repository or into its git directory.
 */
export function replayablePath(path: string): boolean {
  if (path.includes('\\') || !isInsideRepository(path)) return false;
  return path.split('/').every((segment) => segment !== '' && segment !== '..' && segment !== '.');
}

/**
 * Apply's plan after a dry run that stopped at step `at` and was resolved (without asking
 * again): the approved plan with, right after that step, the exact steps that replay the
 * resolution, so they are reviewed once, with the plan, and run on Apply's ticket. Built from the
 * recording alone, in its order: one `hash-object -w --stdin` per resolved file (stdin the blob,
 * held by its sha256), then one `update-index` per path (`replayArgs`), then the continuation the
 * dry run ran (`commit --no-edit`), all in the real repository's root. `blobs` maps each resolved
 * blob id to its bytes, read from the sandbox; a missing one is an error, never a guess.
 */
export function applyPlanFor(plan: Plan, at: number, resolutions: readonly RecordedResolution[], blobs: ReadonlyMap<string, Uint8Array>, continueWith: readonly PlanStep[]): Plan {
  const root = plan.repository.root;
  const step = (argv: string[], extra: Partial<PlanStep> = {}): PlanStep => ({ executable: 'git', argv, cwd: root, network: false, ...extra });
  const added: PlanStep[] = [];
  for (const record of resolutions) {
    if ('deleted' in record.resolution) continue;
    const bytes = blobs.get(record.resolution.oid);
    if (!bytes) throw new Error('a resolved blob was not recorded');
    added.push(step(['hash-object', '-w', '--stdin'], { stdin: stdinOf(bytes, 'other') }));
  }
  for (const record of resolutions) added.push(step(replayArgs(record)));
  for (const each of continueWith) added.push({ ...each, cwd: root });
  return {
    ...plan,
    id: `${plan.id}:apply`,
    steps: [...plan.steps.slice(0, at + 1), ...added, ...plan.steps.slice(at + 1)],
    afterDryRun: {
      from: at + 1,
      count: added.length,
      files: resolutions.map(({ preimage, resolution }) => ('deleted' in resolution
        ? { path: preimage.path, effect: 'remove' as const }
        : { path: preimage.path, effect: resolution.mode === '120000' ? 'link' as const : 'write' as const, mode: resolution.mode })),
    },
  };
}

/** A todo line that runs a shell command (`exec`, `x`). */
const EXEC_LINE = /^\s*(?:x|exec)(?:\s|$)/;

/**
 * The `exec` lines of the copy's rebase todo now that the approved plan's todo (`before`, as git
 * left it when the dry run stopped) did not have, each counted.
 */
export function addedExecLines(before: string | null, now: string | null): string[] {
  const left = (before ?? '').split('\n').filter((line) => EXEC_LINE.test(line)).map((line) => line.trim());
  const added: string[] = [];
  for (const line of (now ?? '').split('\n').filter((each) => EXEC_LINE.test(each)).map((each) => each.trim())) {
    const at = left.indexOf(line);
    if (at >= 0) left.splice(at, 1);
    else added.push(line);
  }
  return added;
}

/** Why the dry run is not continued: the todo in the copy runs a command the plan did not. */
export function execAddedRefusal(lines: readonly string[]): Message {
  return message('Continue the Dry Run was not started: the rebase plan in the copy now has commands the reviewed plan did not: {0}. Remove them from the copy\'s plan, or Cancel.', lines);
}

/** Why the dry run is not continued: what the todo in the copy runs is not known. */
export function todoUnreadableRefusal(): Message {
  return message('Continue the Dry Run was not started: the rebase plan in the copy is not a regular file, or it is too large.');
}

/** What a status entry says, in words; `null` is a path the run left as committed. */
function sideOf(entry: string | null, code: (data: string) => string): Message {
  if (entry === null) return message('no change');
  // Porcelain XY by position: either letter may be a space (` M`, `M `), so splitting on spaces misread both.
  const status = entry.slice(0, 2);
  const id = entry.slice(3);
  const short = code(id.slice(0, 8));
  if (status === '??') return message('a new file not yet added ({0})', short);
  if (status.includes('U') || status === 'AA' || status === 'DD') return message('in conflict');
  if (status.includes('D')) return message('deleted');
  if (status.startsWith('A')) return message('added ({0})', short);
  if (status[0] === ' ') return message('changed and not staged ({0})', short);
  return message('changed and staged ({0})', short);
}

/**
 * One difference as a sentence for the page; the raw values stay in the debug block
 * (`differenceLines`). Every piece of git data in it (a path, a ref, a branch, a short id) passes
 * through `code`, so the page can draw it apart from the words (the sentence in
 * the UI font, the data in the editor font).
 */
export function differenceSentence(each: OutcomeDifference, code: (data: string) => string = (data) => data): Message {
  const short = (value: string | null) => (value === null ? '-' : code(value.slice(0, 8)));
  switch (each.what) {
    case 'file': return message('{0}: in the dry run, {1}; in your repository, {2}.', code(each.name ?? ''), sideOf(each.dryRun, code), sideOf(each.real, code));
    case 'tree': return message('The files of the last commit differ: {0} in the dry run, {1} in your repository.', short(each.dryRun), short(each.real));
    case 'branch': return message('The current branch differs: {0} in the dry run, {1} in your repository.', each.dryRun === null ? '-' : code(each.dryRun), each.real === null ? '-' : code(each.real));
    case 'ref': return message('{0} differs: {1} in the dry run, {2} in your repository.', code(each.name ?? ''), short(each.dryRun), short(each.real));
    case 'index': return each.name ? message('What is staged for {0} differs.', code(each.name)) : message('What is staged differs.');
    case 'unreadable': return message('A read failed, so the result could not be compared.');
  }
}

/**
 * Whether `applyPlan` is `plan` with only a dry run's replay added (`applyPlanFor`): the same steps,
 * in order, around one added range of `hash-object -w --stdin`, `update-index --cacheinfo` or
 * `--force-remove` and a plain continuation, every one in the repository's root, with no environment
 * (the executor issues Apply's ticket only for such a plan).
 */
export function isApplyPlanOf(plan: Plan, applyPlan: Plan): boolean {
  const added = applyPlan.afterDryRun;
  // The recovery is the plan's own, the very object; a recovery added to Apply's plan would be ticketed too.
  if (!added || applyPlan.repository.root !== plan.repository.root || applyPlan.recovery !== plan.recovery) return false;
  const kept = [...applyPlan.steps.slice(0, added.from), ...applyPlan.steps.slice(added.from + added.count)];
  if (kept.length !== plan.steps.length || kept.some((step, index) => step !== plan.steps[index])) return false;
  const root = plan.repository.root;
  return applyPlan.steps.slice(added.from, added.from + added.count).every((step) => {
    if (step.cwd !== root || Object.keys(step.env ?? {}).length > 0 || step.network) return false;
    const [command, ...rest] = step.argv;
    if (command === 'hash-object') return rest.join(' ') === '-w --stdin' && step.stdin !== undefined;
    if (step.stdin !== undefined) return false;
    if (command === 'update-index') return (rest[0] === '--cacheinfo' && rest.length === 2) || (rest[0] === '--force-remove' && rest[1] === '--' && rest.length === 3);
    return (command === 'commit' && rest.join(' ') === '--no-edit') || (['merge', 'rebase', 'cherry-pick', 'revert', 'am'].includes(command as string) && rest.join(' ') === '--continue');
  });
}
