/**
 * Review mode: which git commands are reviewed, by the setting `gongjubao.reviewMode`.
 *
 * Written so the check fails closed:
 * - `none` (the default): nothing is reviewed;
 * - `all`: every write except `NOT_REVIEWED` (stash, and the read-only and unattended maintenance
 *   commands);
 * - `some`: `all` minus the staging-only writes (`STAGING`). That leaves the history-changing
 *   writes, commit, checkout and rollback, and every command not named anywhere: an unknown or
 *   unlisted subcommand is reviewed, not let through;
 * - stash is never reviewed, at any level.
 * A write run with read intent is still caught when its subcommand is a known write
 * (`WRITES_AS_READS`), and an argv whose subcommand cannot be found or is not a subcommand at all
 * (a path) is reviewed at `some` and `all`.
 *
 * The unattended writes (`EXEMPTIONS`) are exempt at every level: declared at their call site
 * as `review: { exempt: '<name>' }` and counted by `check:architecture` against
 * `tests/review-exemptions.baseline`, so a new one is a review item, not a silent hole.
 */

import { isSubcommand, optionWords, subcommandOf } from './describe';
import { message, type Message } from '../l10n/message';

export const REVIEW_LEVELS = ['none', 'some', 'all'] as const;
export type ReviewLevel = (typeof REVIEW_LEVELS)[number];

export const EXEMPTIONS = ['auto-fetch', 'commit-graph', 'backup-refs', 'rebase-plan-capture', 'dry-run-sandbox'] as const;
export type Exemption = (typeof EXEMPTIONS)[number];

/**
 * The only way to declare an exemption: `review: EXEMPT.autoFetch`. `check:architecture` counts
 * each `EXEMPT.` use per file and refuses an `exempt:` written anywhere else, so a new exempt site,
 * through a variable or not, is a review item.
 */
export const EXEMPT = Object.freeze({
  autoFetch: Object.freeze({ exempt: 'auto-fetch' as const }),
  commitGraph: Object.freeze({ exempt: 'commit-graph' as const }),
  backupRefs: Object.freeze({ exempt: 'backup-refs' as const }),
  rebasePlanCapture: Object.freeze({ exempt: 'rebase-plan-capture' as const }),
  /** Building a dry run's sandbox: its own `config --file` and `update-index --refresh`, in the copy only. */
  dryRunSandbox: Object.freeze({ exempt: 'dry-run-sandbox' as const }),
});

/** Whether an option is in the argv, as itself or as `--opt=value`. */
const has = (argv: readonly string[], ...options: string[]): boolean =>
  optionWords(argv).some((arg) => options.some((option) => arg === option || (option.startsWith('--') && arg.startsWith(`${option}=`))));

/** Never reviewed, at any level: stash, and what reads or maintains without changing the work. */
export const NOT_REVIEWED: ReadonlySet<string> = new Set([
  'stash', 'fetch', 'status', 'version', 'cat-file', 'rev-parse', 'ls-files', 'for-each-ref', 'log', 'show', 'diff',
]);

/** Writes that only stage or unstage (the index, or a blob for it): reviewed at `all`, not at `some`. */
export function isStagingOnly(sub: string, argv: readonly string[]): boolean {
  switch (sub) {
    case 'add':
    case 'update-index':
    case 'hash-object':
      return true;
    case 'restore':
      return has(argv, '--staged', '-S') && !has(argv, '--worktree', '-W');
    case 'rm':
      return has(argv, '--cached');
    case 'apply':
      return has(argv, '--cached') && !has(argv, '--index');
    default:
      return false;
  }
}

/** Subcommands that write whatever the intent says, so a write run as a read is still reviewed. */
const WRITES_AS_READS: ReadonlySet<string> = new Set([
  'merge', 'rebase', 'pull', 'cherry-pick', 'revert', 'reset', 'commit', 'am', 'push', 'checkout', 'switch', 'restore',
  'clean', 'update-ref', 'read-tree', 'branch', 'tag', 'worktree', 'apply', 'rm', 'mv', 'clone', 'init',
  'symbolic-ref', 'config', 'sparse-checkout', 'remote', 'submodule', 'notes', 'reflog', 'gc', 'prune', 'replace', 'maintenance',
]);

/**
 * A fetch that writes or deletes a local branch or tag, seen in its argv (reviewfix): a refspec that stores into
 * anything but a remote-tracking branch (`<src>:refs/heads/<b>`, the branch popup's Update of a branch not checked
 * out), and `--prune-tags`/`-P`, which deletes the local tags the remote lacks (Fetch with the tag mode `sync`).
 * Reviewed as a ref write like `update-ref`, at every intent. Any word with `:` after the subcommand counts as a
 * refspec, options included (`--refmap=…`, and one after `--end-of-options` that starts with `-`), so a URL
 * or an option's value with `:` fails closed. Not seen, by design: what the configuration makes a plain fetch
 * write (`remote.<name>.fetch`, a mirror, `fetch.pruneTags`); such a fetch stays unreviewed.
 */
function fetchWritesLocalRef(argv: readonly string[]): boolean {
  const words = argv.slice(argv.indexOf('fetch') + 1);
  return has(words, '--prune-tags', '-P')
    || words.some((arg) => arg.includes(':') && !(arg.split(':').pop() as string).startsWith('refs/remotes/'));
}

/** Read-only uses of those subcommands, which a read may run without a page (and an untrusted read may run). */
export function readOnlyUse(sub: string, argv: readonly string[]): boolean {
  switch (sub) {
    case 'branch':
    case 'tag':
      return has(argv, '--list', '-l', '--contains', '--merged', '--no-merged', '--points-at', '--show-current') || argv.length === 1;
    case 'worktree':
      return argv[1] === 'list';
    case 'apply':
      return has(argv, '--check', '--stat', '--numstat', '--summary')
        // As git reads them, shortened too (`--ap`), and the option that writes an index of its own.
        && !argv.some((arg) => /^--(?:ap|bu|ca|ind)/.test(arg));
    case 'read-tree':
      return !has(argv, '-u', '-m', '--reset');
    case 'symbolic-ref':
      // `symbolic-ref HEAD` reads; with a value, or `--delete` (shortened or bundled too: `--del`, `-qd`), it writes.
      return !argv.some((arg) => /^-(?:-|[a-z]*)d/.test(arg)) && argv.filter((arg) => !arg.startsWith('-')).length <= 2;
    case 'config':
      return has(argv, '--get', '--get-all', '--get-regexp', '--list', '-l', '--get-urlmatch', '--get-color', '--get-colorbool')
        || (argv[1] === 'get' || argv[1] === 'list');
    case 'remote':
      // `remote prune --dry-run` only lists what would go (Prune Remote's preview, REQ-BRN-051).
      return argv.length === 1 || has(argv, '-v', '--verbose') || argv[1] === 'get-url' || argv[1] === 'show'
        || (argv[1] === 'prune' && has(argv, '--dry-run', '-n'));
    case 'submodule':
      return argv.length === 1 || argv[1] === 'status' || argv[1] === 'summary';
    case 'sparse-checkout':
      return argv[1] === 'list';
    case 'notes':
      return argv.length === 1 || argv[1] === 'list' || argv[1] === 'show';
    case 'reflog':
      return !['expire', 'delete', 'drop', 'write'].includes(argv[1] ?? '');
    case 'replace':
      return has(argv, '-l', '--list');
    default:
      return false;
  }
}

/**
 * An operation's own way out (`--abort`, `--quit`) only restores, and must always run: a page that
 * could cancel `rebase --abort` would leave `rebase-merge/`, a detached HEAD and conflicted files
 * behind. `--skip` and `--continue` move the operation on
 * and are reviewed.
 */
const WAYS_OUT: ReadonlySet<string> = new Set(['rebase', 'merge', 'cherry-pick', 'revert', 'am']);

export function isReviewed(argv: readonly string[], level: ReviewLevel, intent: 'read' | 'mutate'): boolean {
  if (level === 'none') return false;
  const sub = subcommandOf(argv);
  // No subcommand: `git --version` as a read is not a write; as a write, or a path where the
  // subcommand should be, it fails closed.
  if (!isSubcommand(sub)) return intent === 'mutate' || sub !== null;
  if (sub === 'stash') return false;
  if (sub === 'fetch' && fetchWritesLocalRef(argv)) return true;
  if (WAYS_OUT.has(sub) && has(argv, '--abort', '--quit')) return false;
  if (intent === 'read') return WRITES_AS_READS.has(sub) && !readOnlyUse(sub, argv) && !(level === 'some' && isStagingOnly(sub, argv));
  if (NOT_REVIEWED.has(sub)) return false;
  return level === 'all' || !isStagingOnly(sub, argv);
}

/** The setting's value, read safely: anything else is `none`. */
export function reviewLevelOf(value: unknown): ReviewLevel {
  return (REVIEW_LEVELS as readonly unknown[]).includes(value) ? value as ReviewLevel : 'none';
}

/** Each level in words: its name and the setting's own description of it (`enumDescriptions`). */
const LEVEL_WORDS: Readonly<Record<ReviewLevel, { readonly name: Message; readonly detail: Message }>> = {
  none: { name: message('None'), detail: message('Run every command at once (no review)') },
  some: { name: message('Some'), detail: message('Review what changes history, commits, checkouts and rollbacks; staging runs at once') },
  all: { name: message('All'), detail: message('Review every command that writes, staging included') },
};

/** Set Review Mode…: one choice per level, in the setting's order, the current one marked. */
export function reviewModeChoices(current: ReviewLevel): { readonly level: ReviewLevel; readonly label: Message; readonly detail: Message; readonly current: boolean }[] {
  return REVIEW_LEVELS.map((level) => ({ level, label: LEVEL_WORDS[level].name, detail: LEVEL_WORDS[level].detail, current: level === current }));
}

/** The status-bar item for a level: `Review: Some` or `Review: All`; none at `none`, which is the default. */
export function reviewModeStatus(level: ReviewLevel): { readonly text: Message; readonly tooltip: Message } | null {
  if (level === 'none') return null;
  return {
    text: message('$(eye) Review: {0}', LEVEL_WORDS[level].name),
    tooltip: message('Review mode: {0}. Click to change it.', LEVEL_WORDS[level].detail),
  };
}
