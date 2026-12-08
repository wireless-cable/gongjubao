/**
 * Creating a branch (REQ-BRN-010…013).
 *
 * REQ-BRN-011 is explicit that validation runs **before any git command is issued**, so
 * `git check-ref-format` cannot be the implementation — it has to be reimplemented here,
 * and therefore it has to be right. The rules below were measured against git 2.55 with
 * `git check-ref-format --branch`, one name at a time, and that table is the test.
 */

import { message, type Message } from '../l10n/message';

/**
 * The specification's verified messages, one per condition REQ-BRN-011 names.
 *
 * `Message` rather than prose (REQ-A11Y-020): this layer cannot call `l10n.t`, and a name
 * spliced into a sentence here is a sentence a translator cannot reorder. Every entry is a
 * function returning a pattern, even the two that take no argument, so a caller never has
 * to ask which kind it got.
 *
 * The branch name is an argument and is never translated (REQ-A11Y-022). `HEAD` is
 * different: `reserved` is a sentence *about* the keyword, so it stays part of the text a
 * translator reads rather than becoming a placeholder.
 */
export const NAME_PROBLEMS = {
  empty: () => message('Specify name for the new branch'),
  reserved: () => message('HEAD is a reserved keyword'),
  invalid: (name: string) => message('Branch name {0} is not valid', name),
  exists: (name: string) => message('Branch name {0} already exists', name),
  remote: (name: string) =>
    message('Branch name {0} conflicts with remote branch with the same name', name),
  directory: (name: string) =>
    message('Branch name {0} conflicts with local branch directory with the same name', name),
} as const;

/**
 * Characters git refuses in a ref: the control range and space, plus the ones it reserves
 * for revision syntax. Written as escapes — a literal control character in a source file
 * is what made `guards.ts` read as binary to git and be skipped by every `grep`.
 */
const FORBIDDEN = /[\u0000-\u0020~^:?*[\\\u007f]/;

/**
 * `git check-ref-format --branch` semantics, for a branch name.
 *
 * Measured, not remembered. Against git 2.55: `feature/x`, `ok-name_1` and `über/ä` are
 * valid; `HEAD`, `feature/`, `a..b`, `-lead`, `with space`, a backslash, `~ ^ : ? * [`,
 * `.dotstart`, `end.lock`, `a@{b`, `trail.` and `double//slash` are not. `HEAD` is
 * rejected only in `--branch` mode — `refs/heads/HEAD` passes the plain check — which is
 * why it is a rule of its own here rather than part of the format check.
 */
export function isValidBranchName(name: string): boolean {
  if (name === '') return false;
  if (name.startsWith('-')) return false;
  if (name.startsWith('/') || name.endsWith('/') || name.includes('//')) return false;
  if (name.endsWith('.')) return false;
  if (name.includes('..') || name.includes('@{')) return false;
  if (FORBIDDEN.test(name)) return false;

  for (const component of name.split('/')) {
    if (component === '') return false;
    if (component.startsWith('.')) return false;
    if (component.endsWith('.lock')) return false;
  }
  return true;
}

/**
 * The typed text made a name git takes. A space becomes `-` and every other character
 * git refuses becomes `_`; `..` and `//` fold to one, `@{` becomes `@_`, and a leading space or `/` is
 * dropped. A component's leading `.` and the name's leading `-` become `_`, as does `.lock` once a `/`
 * closes its component. The rules that a name still being typed breaks on its way (`a.` on the way
 * to `a.b`, `x.lock` to `x.locks`, `feature/`) wait for `accepting`: a trailing `/` or `.` is
 * dropped, a trailing `.lock` becomes `_lock`. `@` alone is not refused by `--branch` (measured on
 * 2.25 and 2.56), and `HEAD` keeps its own message (REQ-BRN-011). Idempotent, so it can run on every
 * key, and on pasted text as on typed.
 */
export function fixBranchName(typed: string, accepting = false): string {
  let name = typed
    .replace(/^[ /]+/, '')
    .replace(/ /g, '-')
    .replace(/[\u0000-\u001f~^:?*[\\\u007f]/g, '_')
    .replace(/\.{2,}/g, '.')
    .replace(/\/{2,}/g, '/')
    .replace(/@\{/g, '@_')
    .replace(/(^|\/)\./g, '$1_')
    .replace(/^-/, '_')
    .replace(/\.lock(?=\/)/g, '_lock');
  if (!accepting) return name;
  for (let last = ''; last !== name;) {
    last = name;
    name = name.replace(/[/.]$/, '').replace(/\.lock$/, '_lock');
  }
  return name;
}

/** The New Branch box as its value changes: the last value seen and the extension's write in flight. */
export interface NameBox {
  last: string;
  /** The write in flight: the value it was computed from (`over`) and the value written. */
  pending: { readonly over: string; readonly wrote: string } | null;
}

/**
 * E2E-BRN-012: what the box is to be rewritten to (REQ-BRN-014) when it changes to `value`, or
 * undefined. A write reaches the box a round trip after the key, and replaces what the box holds then:
 * keys typed in between were lost (`e2e-my branch: x` became `e2e-my--x`). The box reports each value in
 * order, the write's own included, so the value seen just before that echo is what the write replaced.
 * The keys typed after `over` are put back after the written text, by one more write, until nothing is
 * left to write. Values seen while a write is in flight are not written: the echo covers them.
 *
 * ponytail: only keys typed at the end are put back; an edit in the middle of the box or a deletion made
 * while a write is in flight is replaced by the write. Upgrade path: none in the QuickPick API, which
 * has no compare-and-set and no cursor.
 */
export function nameBoxWrite(box: NameBox, value: string): string | undefined {
  const { last, pending } = box;
  box.last = value;
  if (pending !== null && value !== pending.wrote) return undefined;
  const lost = pending !== null && last.startsWith(pending.over) ? last.slice(pending.over.length) : '';
  const fixed = fixBranchName(value + lost);
  box.pending = fixed === value ? null : { over: value, wrote: fixed };
  return box.pending?.wrote;
}

interface NameContext {
  /** Local branch names that already exist. */
  existing: readonly string[];
  /** Remote-tracking names, without the remote prefix — `foo` for `origin/foo`. */
  remotes: readonly string[];
}

/**
 * Why a name cannot be used, or null when it can (REQ-BRN-011).
 *
 * Each condition gets its own message. "Invalid" for all six would be technically true and
 * useless: the point is that the user learns which rule they hit.
 */
export function branchNameProblem(name: string, context: NameContext): Message | null {
  const trimmed = name.trim();
  if (trimmed === '') return NAME_PROBLEMS.empty();
  if (trimmed === 'HEAD') return NAME_PROBLEMS.reserved();
  if (!isValidBranchName(trimmed)) return NAME_PROBLEMS.invalid(trimmed);
  if (context.existing.includes(trimmed)) return NAME_PROBLEMS.exists(trimmed);
  if (context.remotes.includes(trimmed)) return NAME_PROBLEMS.remote(trimmed);

  // Git stores `feature/x` as a file at `refs/heads/feature/x`, so a branch called
  // `feature` and a branch called `feature/x` cannot both exist — one is a file where the
  // other needs a directory. Both directions are the same collision.
  for (const other of context.existing) {
    if (trimmed.startsWith(`${other}/`) || other.startsWith(`${trimmed}/`)) {
      return NAME_PROBLEMS.directory(trimmed);
    }
  }
  return null;
}

/**
 * Completions drawn from the prefixes of existing branches (REQ-BRN-012).
 *
 * Prefixes only, and only ones shared by more than one branch: suggesting `feature/` when
 * a single `feature/x` exists is suggesting the name the user already has.
 */
export function suggestPrefixes(existing: readonly string[], typed: string): string[] {
  const counts = new Map<string, number>();
  for (const name of existing) {
    const slash = name.indexOf('/');
    if (slash <= 0) continue;
    const prefix = `${name.slice(0, slash)}/`;
    counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
  }

  const needle = typed.trim().toLowerCase();
  return [...counts.entries()]
    .filter(([prefix, count]) => count > 1 && prefix.toLowerCase().startsWith(needle) && prefix !== typed)
    .map(([prefix]) => prefix)
    .sort();
}

export interface CreateRequest {
  name: string;
  /** A branch, tag or hash to start from; HEAD when absent (REQ-BRN-013). */
  startPoint?: string;
  checkout?: boolean;
  /** Set the new branch to track its start point (REQ-BRN-010). */
  track?: boolean;
  /** Replace a branch of that name (REQ-BRN-010's "Overwrite existing branch"). */
  overwrite?: boolean;
}

/**
 * `git branch` or `git checkout -b`, per the request (REQ-BRN-010, REQ-BRN-013).
 *
 * Overwriting is `-B` when checking out and `--force` when not, which is git's own
 * spelling of the same intent in the two commands.
 */
export function createArgs(request: CreateRequest): string[] {
  const tracking = request.track === true ? ['--track'] : request.track === false ? ['--no-track'] : [];
  if (request.checkout) {
    // `-b` takes the name as its value, so the name goes right after it, where parse-options reads
    // whatever comes next as that value (a leading `-` included, which git then refuses as a branch
    // name). `--end-of-options` goes before the start point. `checkout -b --end-of-options <name>`
    // makes `--end-of-options` the branch name and fails.
    // A branch is changed with `git switch`, whose `-c`/`-C` are checkout's `-b`/`-B`.
    // `--no-overwrite-ignore`: a start point other than HEAD may track an ignored file here, which a
    // plain switch overwrites without a word; refused, nothing is lost.
    return ['switch', '--no-overwrite-ignore', request.overwrite ? '-C' : '-c', request.name, ...tracking, '--end-of-options', request.startPoint ?? 'HEAD'];
  }
  const args = [...(request.overwrite ? ['branch', '--force'] : ['branch']), ...tracking, '--end-of-options', request.name];
  if (request.startPoint) args.push(request.startPoint);
  return args;
}

/** REQ-BRN-013: the dialog names where the branch is starting from. */
export function createTitle(startPoint: string | null): Message {
  return startPoint === null
    ? message('New Branch')
    : message('Create Branch from {0}', startPoint);
}

/**
 * The overwrite confirmation's detail, from the
 * branch's tip (`short`, `subject`) and the subjects of its commits that no other branch and not the
 * new start point holds, newest first. The subjects are the repository's own text, passed as is.
 */
export function overwriteDetail(short: string, subject: string, lost: readonly string[]): Message {
  if (lost.length === 0) return message('It points to {0} {1} now; its commits are on other branches too.', short, subject);
  const listed = lost.slice(0, 5).join('\n');
  return lost.length > 5
    ? message('It points to {0} {1} now. {2,choice,1#1 commit on it is|2#{2} commits on it are} on no other branch:\n{3}\n… and {4} more', short, subject, lost.length, listed, lost.length - 5)
    : message('It points to {0} {1} now. {2,choice,1#1 commit on it is|2#{2} commits on it are} on no other branch:\n{3}', short, subject, lost.length, listed);
}

/** `git branch --unset-upstream`, for REQ-BRN-010's "Unset upstream branch". */
export function unsetUpstreamArgs(name: string): string[] {
  return ['branch', '--unset-upstream', '--end-of-options', name];
}
