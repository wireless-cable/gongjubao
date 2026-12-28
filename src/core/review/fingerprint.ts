/**
 * Review mode: the repository's state when a plan was shown, to tell whether it moved
 * before the plan runs (on Continue, and before a dry run's Apply re-runs the plan).
 *
 * Cheap reads: HEAD, every ref and its object, the index (`ls-files -s`), the working tree's status,
 * the operation in progress (MERGE_HEAD and its kin, the rebase and sequencer state), and the
 * content of every changed file (`hash-object --stdin-paths`), so an edit to a file that was
 * already modified is seen too. The hashes compare; the status entries also name what changed.
 */

import { message, type Message } from '../l10n/message';
import { subcommandOf } from './describe';
import { sha256, type Plan, type PlanStep } from './plan';
import { visibleOnOneLine } from './view';

/** The reads a fingerprint is made from. All read-only. */
export const FINGERPRINT_READS = {
  head: ['rev-parse', '--verify', '--quiet', 'HEAD'],
  refs: ['for-each-ref', '--format=%(refname) %(objectname)'],
  index: ['ls-files', '--stage', '-z'],
  status: ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=none'],
} as const;

/** The operation's own files under the git directory; the host reads each, absent as null. */
export const OPERATION_PATHS = [
  'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'REBASE_HEAD', 'BISECT_LOG',
  'rebase-merge/done', 'rebase-merge/git-rebase-todo', 'rebase-apply/next', 'sequencer/todo',
] as const;

/** `rev-parse --git-path` for each, one path per line, in that order. */
export const OPERATION_PATHS_READ = ['rev-parse', ...OPERATION_PATHS.flatMap((path) => ['--git-path', path])];

/** `hash-object --stdin-paths`: one object id per path, for the changed files' content. */
export const CONTENT_READ = ['hash-object', '--no-filters', '--stdin-paths'];

/**
 * The input of `hash-object --stdin-paths`: one path for each line, in git's C-style quotes, because a name can start with
 * a quote, end with a return or hold a newline. git stops at the first line that it cannot read, and hashes no file after it.
 */
export const stdinPaths = (paths: readonly string[]): string =>
  paths.map((path) => `"${path.replace(/[\\"]/g, '\\$&').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"\n`).join('');

export interface Fingerprint {
  /** HEAD's object id, or null in a repository with no commit. */
  readonly head: string | null;
  /** ref name → object id, from `for-each-ref`, to name the references that changed. */
  readonly refs: Readonly<Record<string, string>>;
  readonly index: string;
  /** sha256 of the raw status output, and path → the two status letters (`XY`) for naming what changed. */
  readonly statusText: string;
  readonly status: Readonly<Record<string, string>>;
  readonly operation: string;
  readonly contents: string;
  /** A read failed or timed out: this fingerprint equals nothing, itself included (`drift`). */
  readonly unreadable: boolean;
}

/**
 * `status --porcelain=v1 -z` → path → `XY`. A rename or copy (`R`/`C` in either column) is
 * followed by its source path as one more entry, which is skipped; the destination is the path.
 */
export function parseStatus(output: string): Record<string, string> {
  const entries: Record<string, string> = {};
  const parts = output.split('\0');
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] as string;
    if (part.length < 4 || part[2] !== ' ') continue;
    const code = part.slice(0, 2);
    entries[part.slice(3)] = code;
    if (/[RC]/.test(code)) index += 1;
  }
  return entries;
}

/** `for-each-ref --format=%(refname) %(objectname)` → name → object id. A ref name has no space (check-ref-format). */
export function parseRefs(output: string): Record<string, string> {
  const refs: Record<string, string> = {};
  for (const line of output.split('\n')) {
    const space = line.lastIndexOf(' ');
    if (space > 0) refs[line.slice(0, space)] = line.slice(space + 1);
  }
  return refs;
}

/** The references added, removed or moved, by full name, sorted. */
export function changedRefs(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): { name: string; change: 'added' | 'removed' | 'moved' }[] {
  const names = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...names].filter((name) => before[name] !== after[name]).sort()
    .map((name) => ({ name, change: !Object.hasOwn(before, name) ? 'added' as const : !Object.hasOwn(after, name) ? 'removed' as const : 'moved' as const }));
}

/**
 * The changed files whose content to hash: not deleted, staged or not (`D` in either column: there
 * is no file to hash, and `hash-object` would fail), sorted.
 */
export function contentPaths(status: Readonly<Record<string, string>>): string[] {
  return Object.entries(status).filter(([, code]) => !code.includes('D')).map(([path]) => path).sort();
}

export function fingerprintOf(reads: {
  head: string; refs: string; index: string; status: string;
  /** Each of `OPERATION_PATHS`' content, or null when absent. */
  operation: readonly (string | null)[];
  /** `hash-object --stdin-paths` over `contentPaths`. */
  contents: string;
  /** Any of these reads failed or timed out. */
  unreadable?: boolean;
}): Fingerprint {
  const head = reads.head.trim();
  return {
    head: /^[0-9a-f]{40,64}$/.test(head) ? head : null,
    refs: parseRefs(reads.refs),
    index: sha256(reads.index),
    statusText: sha256(reads.status),
    status: parseStatus(reads.status),
    operation: sha256(JSON.stringify(reads.operation)),
    contents: sha256(reads.contents),
    unreadable: reads.unreadable === true,
  };
}

/** The files whose status differs, sorted. */
export function changedFiles(before: Fingerprint, after: Fingerprint): string[] {
  const paths = new Set([...Object.keys(before.status), ...Object.keys(after.status)]);
  return [...paths].filter((path) => before.status[path] !== after.status[path]).sort();
}

/**
 * Git commands that read a remote-tracking ref only where their command
 * line names it. Every other command may read one it does not name, and counts every one: through the
 * upstream or the push ref (pull, push's lease, rebase and merge without an argument or with
 * `--fork-point`, cherry, branch's `-d`), by guessing a remote branch (worktree add), by walking every
 * ref (gc, prune, repack, for-each-ref), by running other commands (a rebase's `exec` line, an alias).
 * checkout and switch guess a branch from a remote one (DWIM): `remoteRefsRead` counts that tail.
 * Hooks are left out: they are the user's own programs and may read any ref, but a fetch could land
 * a moment after Continue just as well, so counting them would not protect the step.
 */
const NAMES_ONLY = new Set(['add', 'am', 'apply', 'checkout', 'switch', 'restore', 'commit', 'stash', 'reset', 'cherry-pick', 'revert', 'tag',
  'rm', 'mv', 'clean', 'update-ref', 'symbolic-ref', 'update-index', 'read-tree', 'write-tree', 'commit-tree', 'hash-object', 'notes', 'config', 'sparse-checkout']);

/**
 * Whether a plan may read the remote-tracking ref `name`. Conservative:
 * every remote-tracking ref counts for a step run by another program than git, a command outside
 * `NAMES_ONLY`, `-` or `@{-N}` (the previous branch), `@{u}`, `@{upstream}` or `@{push}`. Otherwise a
 * ref counts when a word of any step's arguments, environment or stdin names it: the text split where
 * a ref name cannot go (check-ref-format), and each piece compared with git's spellings of it
 * (`origin/x`, `remotes/origin/x`, `refs/remotes/origin/x`, `origin` for `origin/HEAD`), or with its
 * tail (`x`, a name checkout guesses from `origin/x`) when no local branch or tag `x` exists in `refs`.
 * Recovery and display-only steps count like the others: they run too.
 * The split is at whitespace, NUL (`update-ref --stdin -z`), `~ ^ : ? * [ \`, `=`, a run of two or
 * more dots (`A..B`, `A...B`) and `@{`.
 * ponytail: a short option glued to its value (`-borigin/x`) is not split; `=` is a separator although
 * a ref name may hold one, so a remote branch whose name has `=` in it is missed where it is named;
 * `NAMES_ONLY` is by hand,
 * so a command is added to it only once it is known to read no remote ref it does not name.
 */
export function remoteRefsRead(plan: Pick<Plan, 'steps' | 'recovery'>, refs: Readonly<Record<string, string>>): (name: string) => boolean {
  const steps: readonly PlanStep[] = [...plan.steps, ...(plan.recovery ?? [])];
  const words = new Set<string>();
  for (const step of steps) {
    const command = subcommandOf(step.argv);
    if (step.executable !== 'git' || command === null || !NAMES_ONLY.has(command) || step.argv.includes('-')) return () => true;
    for (const text of [...step.argv, ...Object.values(step.env ?? {}), step.stdin?.text ?? '']) {
      if (/@\{(u|upstream|push|-\d+)\}/i.test(text)) return () => true;
      for (const word of text.split(/[\s\0~^:?*[\\=]|\.\.+|@\{/)) if (word !== '') words.add(word);
    }
  }
  return (name) => [...words].some((word) => name === word || name === `refs/${word}` || name === `refs/remotes/${word}` || name === `refs/remotes/${word}/HEAD`
    || (word !== 'HEAD' && name.endsWith(`/${word}`) && !Object.hasOwn(refs, `refs/heads/${word}`) && !Object.hasOwn(refs, `refs/tags/${word}`)));
}

/** The references that the page names in one sentence; it counts the others. */
const NAMED_REFS = 3;

/** The references that moved, of those that count for `plan`: a remote-tracking one only when the plan may read it (`remoteRefsRead`). */
function movedRefs(before: Fingerprint, after: Fingerprint, plan?: Pick<Plan, 'steps' | 'recovery'>): ReturnType<typeof changedRefs> {
  const reads = plan ? remoteRefsRead(plan, before.refs) : () => true;
  return changedRefs(before.refs, after.refs).filter(({ name }) => !name.startsWith('refs/remotes/') || reads(name));
}

/**
 * The changes that the page named before the last Continue: `head`, `index`, `operation` or the full name of a reference, with its
 * value when the page opened and the value that the page last named ('' for none). The names and values are those of `Now`.
 */
export type Seen = Map<string, { readonly from: string; readonly to: string }>;

/**
 * Adds to `seen` what `drift` names between two fingerprints. The files are not in it: the page names some of them only, and none
 * for a change of content, so it cannot say which file the user knows about. A change that no page named, between two that were
 * named, starts it again: its `from` is then not the value from before the page.
 */
export function addSeen(seen: Seen, before: Fingerprint, after: Fingerprint, plan?: Pick<Plan, 'steps' | 'recovery'>): void {
  if (before.unreadable || after.unreadable) return;
  const add = (name: string, from: string, to: string) => {
    if (from === to) return;
    const earlier = seen.get(name);
    seen.set(name, { from: earlier?.to === from ? earlier.from : from, to });
  };
  add('head', before.head ?? '', after.head ?? '');
  add('index', before.index, after.index);
  add('operation', before.operation, after.operation);
  for (const { name } of movedRefs(before, after, plan).slice(0, NAMED_REFS)) add(name, before.refs[name] ?? '', after.refs[name] ?? '');
}

/**
 * The pair with every part that git could read: when the content of the changed files is not known on one side, it is taken
 * as the same on both. For a page that says so itself.
 */
export function readPart(before: Fingerprint, after: Fingerprint): [Fingerprint, Fingerprint] {
  const unread = before.unreadable || after.unreadable;
  return [{ ...before, unreadable: false, ...(unread ? { contents: after.contents } : {}) }, { ...after, unreadable: false }];
}

/**
 * What moved, as sentences, or an empty list. With the plan the page shows, a remote-tracking ref
 * (`refs/remotes/…`) that a fetch moved counts only when the plan may read it (`remoteRefsRead`).
 */
export function drift(before: Fingerprint, after: Fingerprint, plan?: Pick<Plan, 'steps' | 'recovery'>): Message[] {
  const said: Message[] = [];
  // A failed read is never "unchanged": empty output on both sides would hash the same.
  if (before.unreadable || after.unreadable) said.push(message('The repository could not be read completely, so it cannot be shown unchanged.'));
  if (before.head !== after.head) said.push(message('HEAD moved from {0} to {1}.', short(before.head), short(after.head)));
  const refs = movedRefs(before, after, plan);
  if (refs.length > 0) said.push(refsChanged(refs));
  if (before.operation !== after.operation) said.push(message('A merge, rebase, cherry-pick or revert started, stopped or moved on.'));
  if (before.index !== after.index) said.push(message('The staged changes are different.'));
  const files = changedFiles(before, after);
  if (files.length > 0) said.push(message('Files changed: {0}', files.slice(0, 10)));
  else if (before.statusText !== after.statusText || before.contents !== after.contents) said.push(message('The content of changed files is different.'));
  return said;
}

/**
 * Each reference by its full name, escaped (DESIGN.md), three named and the rest counted,
 * as `unstagedRefusal` does.
 */
function refsChanged(refs: readonly { name: string; change: 'added' | 'removed' | 'moved' }[]): Message {
  const item = ({ name, change }: { name: string; change: string }): Message =>
    message(change === 'added' ? '{0} (added)' : change === 'removed' ? '{0} (removed)' : '{0} (moved)', visibleOnOneLine(name));
  const named = refs.slice(0, NAMED_REFS).map(item);
  const extra = refs.length - named.length;
  return message('Changed references: {0}.', extra === 0 ? named : [...named, message('{0} more', extra)]);
}

const short = (head: string | null): string => (head === null ? 'none' : head.slice(0, 7));
