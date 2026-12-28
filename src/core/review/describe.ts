/**
 * Review mode: what an operation does, in words, for the review page.
 *
 * Messages, localised by the host (`localise`); git's vocabulary stays verbatim (REQ-A11Y-022).
 * This is the skeleton: tier A, one page per git command, describes a command from its argv
 * through `SUBCOMMANDS` and says the description is generic. Tier B (an operation that builds
 * its whole plan first) adds an `OperationId` and its own sentences.
 */

import { isFullOid } from '../git/object-id';
import { message, type Message, type MessageArg } from '../l10n/message';

/** The operations a plan can name. `command` is tier A: one git command, described generically. */
export const OPERATION_IDS = [
  'command', 'pull', 'push', 'fetch', 'merge', 'rebase', 'cherry-pick', 'revert', 'commit', 'rollback',
  'checkout', 'branch', 'stash', 'apply', 'rewrite', 'publish', 'conflict', 'repository', 'file-write',
] as const;
export type OperationId = (typeof OPERATION_IDS)[number];

/** The git commands git-scm.com documents at `https://git-scm.com/docs/git-<command>`. */
export type Link =
  | { readonly kind: 'git-doc'; readonly command: string }
  | { readonly kind: 'our-doc'; readonly slug: string }
  | { readonly kind: 'diff'; readonly left: string; readonly right: string; readonly path?: string }
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'patch'; readonly step: number }
  | { readonly kind: 'ref'; readonly name: string };

export interface OperationDescription {
  readonly title: Message;
  /** What is done. */
  readonly what: Message;
  /** How, in git's steps; empty when the steps say it. */
  readonly how: Message | null;
  /** The expected end state; null where it cannot be said before running. */
  readonly result: Message | null;
  /** True for tier A: the page says the description is generic. */
  readonly generic: boolean;
  readonly links: readonly Link[];
}

interface Subcommand {
  readonly title: string;
  readonly what: string;
  readonly network?: boolean;
}

/**
 * Tier A's table: git's subcommand → a title and one sentence. A command not in it is still
 * reviewed, under `UNKNOWN`: the page never hides a command for want of words.
 */
const SUBCOMMANDS: Readonly<Record<string, Subcommand>> = {
  add: { title: 'Stage', what: 'Adds the named files\' current content to the index (the staging area).' },
  apply: { title: 'Apply a patch', what: 'Applies the patch shown below to the working tree, the index, or both.' },
  branch: { title: 'Change a branch', what: 'Creates, renames, moves or deletes a branch reference.' },
  'checkout': { title: 'Check out', what: 'Switches HEAD to another branch or commit, or restores files from one.' },
  'cherry-pick': { title: 'Cherry-pick', what: 'Applies the changes of the named commits on top of HEAD as new commits.' },
  clean: { title: 'Delete untracked files', what: 'Deletes the named untracked files from the working tree. They are not in git, so this cannot be undone with git.' },
  clone: { title: 'Clone', what: 'Copies a repository into a new folder.', network: true },
  commit: { title: 'Commit', what: 'Records the staged changes as a new commit on the current branch.' },
  fetch: { title: 'Fetch', what: 'Downloads commits and refs from a remote into the refs its refspecs name: usually the remote-tracking branches, but a local branch or tag when one is named, and --prune-tags deletes the local tags the remote does not have. Your files are not changed.', network: true },
  'hash-object': { title: 'Store a file in git', what: 'Writes a file\'s content into the repository\'s object store.' },
  init: { title: 'Create a repository', what: 'Creates a new, empty git repository.' },
  merge: { title: 'Merge', what: 'Joins another branch\'s history into the current branch.' },
  pull: { title: 'Pull', what: 'Fetches from the remote and integrates its changes into the current branch.', network: true },
  push: { title: 'Push', what: 'Sends commits and refs to a remote, updating its branches.', network: true },
  rebase: { title: 'Rebase', what: 'Replays commits on top of another base, rewriting them.' },
  remote: { title: 'Change a remote', what: 'Adds, renames, changes or removes a remote.', network: true },
  reset: { title: 'Reset', what: 'Moves the current branch, and possibly the index and the working tree, to another commit.' },
  restore: { title: 'Restore files', what: 'Restores files in the working tree or the index from another version. Changes not committed are replaced.' },
  revert: { title: 'Revert', what: 'Creates new commits that undo the changes of the named commits.' },
  rm: { title: 'Remove from git', what: 'Removes files from the index, and from the working tree unless --cached is given.' },
  stash: { title: 'Stash', what: 'Saves, applies or drops a stash of uncommitted changes.' },
  switch: { title: 'Switch branch', what: 'Switches HEAD to another branch.' },
  tag: { title: 'Change a tag', what: 'Creates or deletes a tag.' },
  'update-index': { title: 'Change the index', what: 'Writes entries into the index (the staging area) directly.' },
  'update-ref': { title: 'Change a reference', what: 'Sets or deletes a git reference directly.' },
  worktree: { title: 'Change a worktree', what: 'Adds, removes or prunes a linked working tree.' },
};

const UNKNOWN: Subcommand = { title: 'Run a git command', what: 'Runs the git command shown below.' };

/** Git's global options that take their value as the next argument (`git --git-dir /x commit`). */
const VALUE_OPTIONS = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source']);

/**
 * Git's subcommand in an argv: the first argument after the global options and their values, or
 * null when there is none. Without the value options, `--git-dir /x/.git commit`
 * read as the subcommand `/x/.git`; `isSubcommand` tells such a value from a command.
 */
export function subcommandOf(argv: readonly string[]): string | null {
  const index = subcommandAt(argv);
  return index < 0 ? null : argv[index] as string;
}

/** Where `subcommandOf` finds the subcommand in `argv`, or -1. */
export function subcommandAt(argv: readonly string[]): number {
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] as string;
    if (VALUE_OPTIONS.has(arg)) {
      index += 1;
      continue;
    }
    if (!arg.startsWith('-')) return index;
  }
  return -1;
}

/** The words that git can read as options: a file, a branch or a tag after `--` or `--end-of-options` can have the name of one. */
export function optionWords(argv: readonly string[]): readonly string[] {
  const end = argv.findIndex((arg) => arg === '--' || arg === '--end-of-options');
  return end < 0 ? argv : argv.slice(0, end);
}

/** Whether a word can be a git subcommand at all (not a path, not a value): callers fail closed on false. */
export function isSubcommand(word: string | null): word is string {
  return word !== null && /^[a-z][a-z0-9-]*$/.test(word);
}

/** Commands known to stay on this machine. Anything else is taken to reach the network. */
const LOCAL = new Set([
  ...Object.entries(SUBCOMMANDS).filter(([, entry]) => entry.network !== true).map(([name]) => name),
  'status', 'log', 'show', 'diff', 'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'for-each-ref', 'cat-file',
  'merge-base', 'blame', 'config', 'commit-graph', 'read-tree', 'symbolic-ref', 'var', 'version', 'am', 'mv',
  'notes', 'describe', 'show-ref', 'check-ignore', 'check-attr', 'diff-tree', 'diff-index', 'diff-files', 'format-patch',
  'merge-tree', 'commit-tree', 'mktree', 'write-tree', 'name-rev', 'reflog', 'sparse-checkout', 'unregister', 'list',
]);

/**
 * Whether a command reaches the network (the page says so, and a dry run never runs it). Fails
 * closed: an unknown command, `remote`, `submodule` and `maintenance` count as network, and so do
 * Scalar's `register`, `run` and `clone`.
 */
export function reachesNetwork(argv: readonly string[]): boolean {
  const sub = subcommandOf(argv);
  return !isSubcommand(sub) || !LOCAL.has(sub);
}

/** The paths after `--`, without the `:(literal)` magic the extension puts before each. */
export function pathsOf(argv: readonly string[]): string[] {
  const dash = argv.indexOf('--');
  return dash < 0 ? [] : argv.slice(dash + 1).map((path) => path.replace(/^:\(literal\)/, ''));
}

/**
 * A command's words after its subcommand: its options, the other words before `--`
 * (refs, remotes, and an option's value: a template reads only the shapes it knows), and the paths after it.
 */
export interface CommandWords {
  readonly options: readonly string[];
  readonly operands: readonly string[];
  readonly paths: readonly string[];
  /** Every word before `--`, in order, for the options that take a value (`-b <branch>`). */
  readonly raw: readonly string[];
  /** The words after `--end-of-options`: the refs and names the command operates on. */
  readonly tail: readonly string[];
}

export function commandWords(argv: readonly string[]): CommandWords | null {
  const sub = subcommandOf(argv);
  if (!isSubcommand(sub)) return null;
  const dash = argv.indexOf('--');
  const words = argv.slice(argv.indexOf(sub) + 1, dash < 0 ? argv.length : dash);
  const end = words.indexOf('--end-of-options');
  const before = end < 0 ? words : words.slice(0, end);
  return {
    // A lone `-` is stdin, not an option.
    options: before.filter((word) => word.startsWith('-') && word !== '-'),
    operands: [...before.filter((word) => !word.startsWith('-') || word === '-'), ...(end < 0 ? [] : words.slice(end + 1))],
    paths: pathsOf(argv),
    raw: words,
    tail: end < 0 ? [] : words.slice(end + 1),
  };
}

/** Up to three paths as a list, the rest counted: a list git data fills (REQ-A11Y-022). */
function some(paths: readonly string[]): MessageArg {
  return paths.length <= 3 ? paths : message('{0} and {1} more', paths.slice(0, 3), paths.length - 3);
}

const only = (words: CommandWords, ...options: string[]) => words.options.every((option) => options.includes(option));
const has = (words: CommandWords, option: string) => words.options.includes(option);

/** `git push`'s result, from the Push dialog's command (`pushArgs`): one remote and one `<src>:<dst>`. */
function pushBranchResult(words: CommandWords): Message | null {
  const [remote, refspec, ...rest] = words.operands;
  const lease = attached(words, '--force-with-lease=');
  if (!okOptions(words, '--progress', '--tags', '--follow-tags', '--set-upstream', '--force-with-lease', '--force-if-includes', /^--force-with-lease=/)) return null;
  const at = refspec?.lastIndexOf(':') ?? -1;
  if (!remote || !refspec || rest.length > 0 || at <= 0) return null;
  const [source, target] = [refspec.slice(0, at), refspec.slice(at + 1)];
  // `<ref>:<commit>`; a ref name has no colon.
  const [leased, expected] = lease?.split(':') ?? [];
  if (lease !== undefined && (leased !== target || !expected)) return null;
  const moved = expected
    ? message('{0} on {1} points at {2}, even where that drops commits it had, unless it is no longer at {3} (force with lease). Your branches and files do not change.', target, remote, source, shortRev(expected))
    : has(words, '--force-with-lease')
    ? message('{0} on {1} points at {2}, even where that drops commits it had, unless it changed since your last fetch (force with lease). Your branches and files do not change.', target, remote, source)
    : message('{0} on {1} points at {2}, if that only adds commits to it; otherwise git refuses and nothing changes. Your branches and files do not change.', target, remote, source);
  const more = [
    ...(has(words, '--set-upstream') ? [message('{0} then tracks {1} on {2}.', source, target, remote)] : []),
    ...(has(words, '--tags') ? [message('Every tag is pushed too.')] : has(words, '--follow-tags') ? [message('The annotated tags on the pushed commits are pushed too.')] : []),
  ];
  return more.reduce((text, sentence) => message('{0} {1}', text, sentence), moved);
}

const okOptions = (words: CommandWords, ...allowed: (string | RegExp)[]) =>
  words.options.every((option) => allowed.some((each) => (typeof each === 'string' ? each === option : each.test(option))));
/** The value after an option written with a space (`-b <branch>`, `--message <m>`). */
const valueOf = (words: CommandWords, ...flags: string[]) => {
  const at = words.raw.findIndex((word) => flags.includes(word));
  return at < 0 ? undefined : words.raw[at + 1];
};
/** The value of an option written `--name=value`. */
const attached = (words: CommandWords, prefix: string) => words.options.find((option) => option.startsWith(prefix))?.slice(prefix.length);
/** A full hash as git's short one; anything else (a name, `HEAD~2`) as it was given. */
const shortRev = (rev: string) => (isFullOid(rev) ? rev.slice(0, 7) : rev);
const isZero = (rev: string) => isFullOid(rev) && /^0+$/.test(rev);
/** A branch or tag by its short name. */
const named = (ref: string) => ref.replace(/^refs\/(heads|tags)\//, '');
const join = (first: Message, ...more: Message[]) => more.reduce((text, sentence) => message('{0} {1}', text, sentence), first);

const addResult = (words: CommandWords): Message | null => {
  if (words.paths.length === 0) return null;
  if (only(words)) {
    return message('The index (staging area) has the current content of {0}; the next commit will include it. The files themselves do not change.', some(words.paths));
  }
  // Stage All / Stage All Tracked: `.` and the nested repositories left out.
  if (words.paths[0] !== '.' || has(words, '--all') === has(words, '--update') || !only(words, '--all', '--update')) return null;
  const left = words.paths.slice(1).map((path) => path.replace(/^:\(exclude,literal\)/, ''));
  const base = has(words, '--all')
    ? message('Every change in the working tree is staged: new files, edits and deletions. The next commit will include them. The files themselves do not change.')
    : message('Every change to a file git already tracks is staged: edits and deletions. New (untracked) files are left out. The next commit will include them. The files themselves do not change.');
  return left.length === 0 ? base : join(base, message('Left out: {0}.', some(left)));
};

const rmResult = (words: CommandWords): Message | null => {
  if (words.paths.length === 0 || words.operands.length > 0) return null;
  if (has(words, '--cached') && only(words, '--cached', '-r')) {
    return message('{0} will be left out of the next commit (removed from the index); the files themselves stay in the folder.', some(words.paths));
  }
  if (has(words, '-f') && only(words, '-f')) {
    return message('{1,choice,1#The file|2#The files} {0} {1,choice,1#is|2#are} deleted from the folder and removed from the index, even where {1,choice,1#it has|2#they have} changes that were not committed: those changes are lost.', some(words.paths), words.paths.length);
  }
  return null;
};

const updateIndexResult = (words: CommandWords): Message | null => {
  const info = valueOf(words, '--cacheinfo');
  if (info !== undefined) {
    const [mode, oid, ...path] = info.split(',');
    if (!okOptions(words, '--cacheinfo', '--add') || words.paths.length > 0 || !mode || !oid || path.length === 0) return null;
    const set = message('The index records {0} with the content {1} (mode {2}) without reading the file; the file in the folder does not change.', path.join(','), shortRev(oid), mode);
    return has(words, '--add') ? join(set, message('It is added to the index if it was not there.')) : set;
  }
  if (words.paths.length === 0 || words.operands.length > 0) return null;
  if (has(words, '--force-remove') && only(words, '--force-remove')) {
    return message('{0} will be left out of the next commit (removed from the index); a file still in the folder stays there.', some(words.paths));
  }
  if (has(words, '--add') && only(words, '--add')) {
    return message('The index has the current content of {0}, added to the index if it was not there. The files themselves do not change.', some(words.paths));
  }
  return null;
};

const hashObjectResult = (words: CommandWords): Message | null => {
  if (!has(words, '-w') || !has(words, '--stdin') || !okOptions(words, '-w', '--stdin', '--no-filters') || words.paths.length > 0) return null;
  const stored = message('The text given on standard input is stored in the repository as a new object. No branch, the index or file changes; nothing refers to the object yet.');
  return has(words, '--no-filters') ? join(stored, message('It is stored as it is, without line-ending or other conversion.')) : stored;
};

/** The patch comes from standard input (`-`, or nothing); `--include` names the files of it to use. */
function applyResult(words: CommandWords): Message | null {
  if (!okOptions(words, '--cached', '--reverse', '-R', '--index', '--check', '--whitespace=nowarn', '--include', /^-p\d+$/) || words.paths.length > 0) return null;
  const files: string[] = [];
  const operands: string[] = [];
  words.raw.forEach((word, at, all) => {
    if (word === '--include') return;
    if (all[at - 1] === '--include') files.push(word);
    else if (!word.startsWith('-') || word === '-') operands.push(word);
  });
  if (operands.length > 1 || (operands.length === 1 && operands[0] !== '-')) return null;
  const reverse = has(words, '--reverse') || has(words, '-R');
  const cached = has(words, '--cached');
  const base = has(words, '--check')
    ? message('Nothing changes: git only checks whether the patch below would apply.')
    : cached
      ? reverse
        ? message('The lines in the patch below are unstaged: the index loses them, and the files themselves do not change.')
        : message('The lines in the patch below are staged: the index takes them, and the files themselves do not change.')
      : has(words, '--index')
        ? reverse
          ? message('The changes in the patch below are undone in the files in the folder and in the index (the patch is applied backwards).')
          : message('The changes in the patch below are applied to the files in the folder and to the index.')
        : reverse
          ? message('The changes in the patch below are undone in the files in the folder (the patch is applied backwards); the index does not change.')
          : message('The changes in the patch below are applied to the files in the folder; the index does not change.');
  return files.length === 0 ? base : join(base, message('Only the changes to {0} are used; the other files in the patch are not touched.', some(files)));
}

const restoreResult = (words: CommandWords): Message | null => {
  if (words.paths.length === 0 || words.operands.length > 0) return null;
  if (has(words, '--staged') && only(words, '--staged')) {
    return message('{0} {1,choice,1#is|2#are} unstaged: the index has the last commit\'s version again, and the files themselves keep your changes.', some(words.paths), words.paths.length);
  }
  // Get Version (file history): one file back to an older version.
  const source = attached(words, '--source=');
  if (source && has(words, '--worktree') && okOptions(words, '--worktree', '--overlay', /^--source=/)) {
    return message('{0} in the folder {1,choice,1#is|2#are} replaced by {1,choice,1#its|2#their} version in {2}: your uncommitted changes in {1,choice,1#it|2#them} are lost. The index and the branch do not change.', some(words.paths), words.paths.length, shortRev(source));
  }
  return null;
};

const checkoutResult = (words: CommandWords): Message | null => {
  // Resolving a conflict: one side's version of each file, not staged yet.
  const side = has(words, '--ours') ? 'ours' : has(words, '--theirs') ? 'theirs' : null;
  if (side && only(words, `--${side}`) && words.paths.length > 0 && words.operands.length === 0) {
    return side === 'ours'
      ? message('{0} {1,choice,1#takes|2#take} the "ours" side of the conflict (the branch you are on in a merge; the branch rebased onto in a rebase), replacing the conflicted content. {1,choice,1#It is|2#They are} not staged yet.', some(words.paths), words.paths.length)
      : message('{0} {1,choice,1#takes|2#take} the "theirs" side of the conflict (the branch merged in during a merge; your own commit being replayed in a rebase), replacing the conflicted content. {1,choice,1#It is|2#They are} not staged yet.', some(words.paths), words.paths.length);
  }
  return switchResult(words);
};

/** `switch` and `checkout` onto one ref, and `switch -c|-C` onto a new branch. */
function switchResult(words: CommandWords): Message | null {
  if (words.paths.length > 0 || !okOptions(words, '--no-overwrite-ignore', '--no-guess', '--detach', '-c', '-C', '--track', '--no-track')) return null;
  const carried = message('Local changes that do not clash are carried along; if one is in the way, git refuses and nothing changes.');
  const created = valueOf(words, '-c', '-C');
  if (created !== undefined) {
    if (has(words, '-c') === has(words, '-C') || has(words, '--detach') || words.tail.length !== 1) return null;
    const start = shortRev(words.tail[0] as string);
    const branch = has(words, '-C')
      ? message('The branch {0} is created at {1}, or moved there if it exists already (its old commits are then reachable only through the reflog), and checked out: the files in the folder change to match {1}.', created, start)
      : message('The new branch {0} starts at {1} and is checked out: the files in the folder change to match {1}.', created, start);
    const upstream = has(words, '--track')
      ? message('{0} tracks {1} as its upstream.', created, start)
      : has(words, '--no-track') ? message('{0} has no upstream branch.', created) : null;
    return join(branch, ...(upstream ? [upstream] : []), carried);
  }
  // `operands`, not `tail`: `checkout` takes no `--end-of-options` (git 2.25 to 2.29 refuse it, `notOptions`).
  if (has(words, '-c') || has(words, '-C') || has(words, '--track') || has(words, '--no-track') || words.operands.length !== 1) return null;
  const target = shortRev(words.operands[0] as string);
  return has(words, '--detach')
    ? join(message('HEAD is detached at {0}: the files in the folder change to match that commit, and no branch is current.', target), carried)
    : join(message('You are switched to {0}: the files in the folder change to match it, and HEAD follows (a branch becomes the current branch; a commit or a tag leaves HEAD detached).', target), carried);
}

function branchResult(words: CommandWords): Message | null {
  const names = words.tail;
  if (words.paths.length > 0 || names.length === 0) return null;
  if (has(words, '--unset-upstream')) {
    return only(words, '--unset-upstream') && names.length === 1
      ? message('{0} no longer has an upstream branch (its tracking setting is removed). Commits and files do not change.', names[0] as string)
      : null;
  }
  if (has(words, '-d') || has(words, '-D')) {
    if (!only(words, has(words, '-d') ? '-d' : '-D')) return null;
    return has(words, '-d')
      ? message('{0} {1,choice,1#is|2#are} deleted if fully merged (into the upstream branch, or into HEAD when there is none); otherwise git refuses and nothing changes. Files and other branches do not change.', some(names.map(named)), names.length)
      : message('{0} {1,choice,1#is|2#are} deleted even if not merged. Commits only on {1,choice,1#it|2#them} become unreachable (the reflog can still find them for a while). Files and other branches do not change.', some(names.map(named)), names.length);
  }
  if (has(words, '-m')) {
    return only(words, '-m') && names.length === 2
      ? message('The branch {0} is renamed {1}, with its upstream setting and reflog. Commits and files do not change. Git refuses if {1} exists already.', names[0] as string, names[1] as string)
      : null;
  }
  if (!okOptions(words, '--force', '--track', '--no-track') || names.length > 2) return null;
  const [name, start] = names as [string, string?];
  const force = has(words, '--force');
  const where = start === undefined ? null : shortRev(start);
  const made = force
    ? where === null
      ? message('{0} is created at the current commit, or moved there if it exists already (its old commits are then reachable only through the reflog). No file changes; git refuses if {0} is checked out.', name)
      : message('{0} is created at {1}, or moved there if it exists already (its old commits are then reachable only through the reflog). No file changes; git refuses if {0} is checked out.', name, where)
    : where === null
      ? message('The branch {0} is created at the current commit; it is not checked out and no file changes. Git refuses if {0} exists already.', name)
      : message('The branch {0} is created at {1}; it is not checked out and no file changes. Git refuses if {0} exists already.', name, where);
  if (where === null) return made;
  return has(words, '--track') ? join(made, message('{0} tracks {1} as its upstream.', name, where))
    : has(words, '--no-track') ? join(made, message('{0} has no upstream branch.', name))
      : made;
}

function tagResult(words: CommandWords): Message | null {
  const [name, commit] = words.tail;
  if (words.paths.length > 0 || name === undefined || words.tail.length > 2) return null;
  if (has(words, '--delete')) {
    return only(words, '--delete') && commit === undefined
      ? message('The local tag {0} is deleted; the commit it pointed at stays. A copy of the tag on a remote is not touched.', name)
      : null;
  }
  if (!okOptions(words, '--force', '--annotate', '--message')) return null;
  const at = commit === undefined ? null : shortRev(commit);
  const note = has(words, '--annotate') ? valueOf(words, '--message') : undefined;
  const made = note !== undefined
    ? at === null ? message('The annotated tag {0} is created at the current commit, carrying your message.', name) : message('The annotated tag {0} is created at {1}, carrying your message.', name, at)
    : at === null ? message('The tag {0} is created at the current commit.', name) : message('The tag {0} is created at {1}.', name, at);
  const exists = has(words, '--force')
    ? message('A tag {0} that exists already is replaced.', name)
    : message('Git refuses if a tag {0} exists already.', name);
  return join(made, exists, message('Nothing is pushed; branches and files do not change.'));
}

function updateRefResult(words: CommandWords): Message | null {
  if (words.paths.length > 0 || !okOptions(words, '--no-deref', '-d')) return null;
  const [ref, second, third] = words.tail;
  const untouched = message('Commits, the index and the files do not change.');
  if (ref === undefined || words.tail.length > 3) return null;
  if (has(words, '-d')) {
    if (third !== undefined) return null;
    const gone = has(words, '--no-deref') ? message('The reference {0} itself is deleted (not what it points at)', ref) : message('The reference {0} is deleted', ref);
    return join(second === undefined ? message('{0}.', gone) : message('{0}, only if it is still at {1}; otherwise git refuses and nothing changes.', gone, shortRev(second)), untouched);
  }
  if (second === undefined) return null;
  const fresh = third !== undefined && (third === '' || isZero(third));
  const moved = third === undefined
    ? message('The reference {0} is set to {1} (created if it does not exist).', ref, shortRev(second))
    : fresh
      ? message('The reference {0} is created at {1}, only if it does not exist yet; otherwise git refuses and nothing changes.', ref, shortRev(second))
      : message('The reference {0} is moved to {1}, only if it is still at {2}; otherwise git refuses and nothing changes.', ref, shortRev(second), shortRev(third));
  const detached = has(words, '--no-deref') && ref === 'HEAD'
    ? [message('HEAD itself is overwritten with the commit, not the branch it names, so HEAD ends up detached.')] : [];
  return join(moved, ...detached, untouched);
}

const readTreeResult = (words: CommandWords): Message | null =>
  words.paths.length === 0 && has(words, '-m') && has(words, '-u') && only(words, '-m', '-u') && words.tail.length === 2
    ? message('The index and the files in the folder move from {0} to {1}: files that differ between them take {1}\'s version, and your other local changes are kept. If a local change is in the way, git refuses and nothing changes. No branch moves.', shortRev(words.tail[0] as string), shortRev(words.tail[1] as string))
    : null;

const resetResult = (words: CommandWords): Message | null => {
  const modes = ['--soft', '--mixed', '--hard', '--keep'].filter((mode) => has(words, mode));
  const [mode] = modes;
  // `operands`: `reset` takes no `--end-of-options` (git 2.25 to 2.29 refuse it, `notOptions`).
  if (modes.length !== 1 || !mode || !only(words, mode) || words.paths.length > 0 || words.operands.length !== 1) return null;
  const target = shortRev(words.operands[0] as string);
  switch (mode) {
    case '--soft': return message('HEAD (the current branch) moves to {0}. The index and the files do not change, so the changes of the commits after {0} show as staged.', target);
    case '--mixed': return message('HEAD (the current branch) moves to {0} and the index is reset to match it. The files do not change, so the changes of the commits after {0} show as unstaged.', target);
    case '--hard': return message('HEAD (the current branch) moves to {0}, and the index and the files in the folder are reset to match it: every change not committed is lost.', target);
    default: return message('HEAD (the current branch) moves to {0}, and the index and the files are updated to match it, keeping local changes that do not clash. If one does, git refuses and nothing changes.', target);
  }
};

/** `--continue` (and rebase's `--skip`) of an operation in progress. */
const continueResult = (words: CommandWords, text: Message): Message | null =>
  words.paths.length === 0 && words.tail.length === 0 && words.operands.length === 0 && only(words, '--continue') && has(words, '--continue') ? text : null;

const mergeResult = (words: CommandWords): Message | null => {
  const done = continueResult(words, message('The merge in progress is finished: a merge commit is made from the files you resolved and staged.'));
  if (done || has(words, '--continue')) return done;
  if (words.paths.length > 0 || words.tail.length !== 1 || !okOptions(words, '-m', '--no-ff', '--ff-only', '--squash', '--no-commit', '--no-verify', '--allow-unrelated-histories')) return null;
  const from = words.tail[0] as string;
  const conflicts = message('Where both sides changed the same lines, the merge stops with conflicts for you to resolve.');
  if (has(words, '--squash')) {
    if (has(words, '--no-ff') || has(words, '--ff-only') || has(words, '--no-commit')) return null;
    return join(message('The changes of {0} are staged together with your files, as one change: no commit is made and no merge is recorded, so HEAD does not move.', from), conflicts);
  }
  if (has(words, '--ff-only')) {
    if (has(words, '--no-ff') || has(words, '--no-commit')) return null;
    return message('The current branch moves forward to {0}. If it cannot (each has commits the other lacks), git refuses and nothing changes.', from);
  }
  const base = has(words, '--no-ff')
    ? message('{0} is merged into the current branch with a merge commit, even where moving forward would have been enough.', from)
    : message('{0} is merged into the current branch: it moves forward if it has not diverged from {0}, otherwise a merge commit joins the two.', from);
  const parts = [conflicts];
  if (has(words, '--no-commit')) {
    parts.push(has(words, '--no-ff')
      ? message('The merge commit is not made: the result is staged and you commit it yourself.')
      : message('Where a merge commit would be needed it is not made: the result is staged and you commit it yourself; where the branch can just move forward, it does.'));
  }
  if (has(words, '--no-verify')) parts.push(message('The pre-merge-commit and commit-msg hooks are skipped.'));
  if (has(words, '--allow-unrelated-histories')) parts.push(message('Histories without a common ancestor are merged too.'));
  return join(base, ...parts);
};

const rebaseResult = (words: CommandWords): Message | null => {
  if (has(words, '--continue')) {
    return continueResult(words, message('The rebase in progress carries on: the files you resolved and staged go into the commit being replayed, then the remaining commits are replayed. It stops again at the next conflict.'));
  }
  if (has(words, '--skip')) {
    return only(words, '--skip') && words.tail.length === 0 && words.operands.length === 0
      ? message('The commit being replayed is left out of the rebase: its changes are not applied. The rebase carries on with the next commit.') : null;
  }
  const [upstream, branch] = words.tail;
  if (words.paths.length > 0 || upstream === undefined || words.tail.length > 2
    || !okOptions(words, '--onto', '--update-refs', '--rebase-merges', '--keep-empty', '--autosquash', '--no-update-refs', '--no-autosquash', '--no-autostash')) return null;
  const onto = has(words, '--onto') ? valueOf(words, '--onto') : undefined;
  if (has(words, '--onto') && !onto) return null;
  const base = onto === undefined
    ? branch === undefined
      ? message('The commits of the current branch that are not in {0} are replayed on top of {0}, one by one, as new commits with new hashes; the branch then points at the last of them.', upstream)
      : message('{1} is checked out, then its commits that are not in {0} are replayed on top of {0}, one by one, as new commits with new hashes; {1} then points at the last of them.', upstream, branch)
    : branch === undefined
      ? message('The commits of the current branch after {0} are replayed on top of {1}, one by one, as new commits with new hashes; the branch then points at the last of them.', upstream, onto)
      : message('{2} is checked out, then its commits after {0} are replayed on top of {1}, one by one, as new commits with new hashes; {2} then points at the last of them.', upstream, onto, branch);
  const more = [
    ...(has(words, '--update-refs') ? [message('Other branches that point at replayed commits are moved along.')] : []),
    ...(has(words, '--rebase-merges') ? [message('Merge commits are recreated rather than flattened.')] : []),
    ...(has(words, '--keep-empty') ? [message('Commits that are empty are kept.')] : []),
    ...(has(words, '--autosquash') ? [message('Commits marked fixup! or squash! are folded into the commit they name.')] : []),
  ];
  return join(base, ...more, message('Where a replayed commit conflicts, the rebase stops for you to resolve it; Abort puts everything back as it was.'));
};

const cherryPickResult = (words: CommandWords): Message | null => {
  if (has(words, '--continue')) {
    return continueResult(words, message('The cherry-pick in progress is finished: its commit is made from the files you resolved and staged, then any remaining commits are picked.'));
  }
  if (words.paths.length > 0 || words.tail.length === 0 || !okOptions(words, '-x', '--allow-empty', '--empty=drop')) return null;
  const picked = message('{0} {1,choice,1#is|2#are} applied on top of HEAD (the current branch) as {1,choice,1#a new commit|2#new commits} with new hashes; the originals stay where they are.', some(words.tail.map(shortRev)), words.tail.length);
  return join(picked,
    ...(has(words, '-x') ? [message('Each new commit\'s message ends with a line naming the commit it was picked from.')] : []),
    ...(has(words, '--allow-empty') ? [message('A commit with no changes is kept as an empty commit instead of making git stop.')] : []),
    ...(has(words, '--empty=drop') ? [message('A commit whose changes are in the branch already is left out.')] : []),
    message('Where a commit conflicts, the cherry-pick stops for you to resolve it.'));
};

const revertResult = (words: CommandWords): Message | null => {
  if (has(words, '--continue')) {
    return continueResult(words, message('The revert in progress is finished: its commit is made from the files you resolved and staged, then any remaining commits are reverted.'));
  }
  if (words.paths.length > 0 || words.tail.length === 0 || !okOptions(words, '-m', '--no-commit')) return null;
  const parent = valueOf(words, '-m');
  if (has(words, '-m') && !parent) return null;
  const named_ = some(words.tail.map(shortRev));
  const made = has(words, '--no-commit')
    ? message('The changes that undo {0} are applied to the index and the files, as staged changes; no commit is made.', named_)
    : message('{0} {1,choice,1#gets|2#each get} a new commit on the current branch that undoes its changes; the originals stay in the history.', named_, words.tail.length);
  return join(made, ...(parent ? [message('For a merge commit, the undo is measured against its parent number {0}.', parent)] : []), message('Where the undo conflicts, the revert stops for you to resolve it.'));
};

/** `git push`: the Push dialog's branch push, a branch or tag delete, and a tag push. */
function pushResult(words: CommandWords): Message | null {
  const [remote, ref, ...rest] = words.tail;
  if (has(words, '--delete')) {
    const expected = attached(words, '--force-with-lease=')?.split(':').at(-1);
    if (!okOptions(words, '--delete', /^--force-with-lease=/) || expected === undefined || !remote || !ref || rest.length > 0) return null;
    if (expected === '') return message('Git does not delete {0} on {1}: this repository does not know its commit there. Nothing changes.', named(ref), remote);
    return /^refs\/tags\//.test(ref)
      ? message('The tag {0} is deleted on {1}, only if it is still at {2} there; otherwise git refuses and nothing changes. Your local tag and files do not change.', named(ref), remote, shortRev(expected))
      : /^refs\/heads\//.test(ref)
        ? message('The branch {0} is deleted on {1}, only if it is still at {2} there; otherwise git refuses and nothing changes. Your local branches and files do not change.', named(ref), remote, shortRev(expected))
        : null;
  }
  const lease = attached(words, '--force-with-lease=');
  if (lease !== undefined && ref?.startsWith('refs/tags/') && remote && rest.length === 0 && okOptions(words, /^--force-with-lease=/)) {
    const old = lease.slice(lease.lastIndexOf(':') + 1);
    return message('The tag {0} on {1} is moved to point at your tag\'s commit, only if it is still at {2} there; otherwise git refuses and nothing changes. Your local tags and files do not change.', named(ref), remote, shortRev(old));
  }
  if (ref?.startsWith('refs/tags/') && !ref.includes(':') && remote && rest.length === 0 && okOptions(words, '--progress')) {
    return message('The tag {0} is on {1} now, pointing at the commit of your tag. If {1} has a tag of that name pointing elsewhere, git refuses and nothing changes. Your local tags and files do not change.', named(ref), remote);
  }
  return pushBranchResult(words);
}

const pullResult = (words: CommandWords): Message | null => {
  if (words.paths.length > 0) return null;
  if (words.operands.length === 0) {
    // The branch popup's Update, which only moves forward.
    if (words.options.length === 1 && has(words, '--ff-only')) {
      return message('The current branch moves forward to the new commits of its upstream branch if that is possible without a merge; otherwise git refuses and nothing changes. Nothing is pushed.');
    }
    // Update Project.
    if (!only(words, '--progress', '--rebase', '--no-rebase')) return null;
    return has(words, '--rebase')
      ? message('The current branch has the new commits of its upstream branch, and your own commits are replayed on top of them (rebase), so they get new hashes. Nothing is pushed.')
      : has(words, '--no-rebase')
        ? message('The current branch has the new commits of its upstream branch, joined by a merge commit where both have moved. Nothing is pushed.')
        : message('The current branch has the new commits of its upstream branch; where both have moved, your git configuration (pull.rebase) decides between a merge and a rebase. Nothing is pushed.');
  }
  // Pull a named branch into the current one (the branch popup).
  const [remote, ref, ...rest] = words.tail;
  if (!remote || !ref || rest.length > 0 || !only(words, '--progress', '--rebase', '--no-rebase') || has(words, '--rebase') === has(words, '--no-rebase')) return null;
  return has(words, '--rebase')
    ? message('{0} is fetched from {1} and the current branch is rebased onto it: your commits are replayed on top of it, so they get new hashes. Nothing is pushed.', named(ref), remote)
    : message('{0} is fetched from {1} and merged into the current branch, with a merge commit where both have moved. Nothing is pushed.', named(ref), remote);
};

const remoteResult = (words: CommandWords): Message | null => {
  const action = words.raw.find((word) => !word.startsWith('-'));
  const [first, second, extra] = words.tail;
  if (words.paths.length > 0 || first === undefined || extra !== undefined) return null;
  switch (action) {
    case 'add':
      return only(words) && second !== undefined ? message('A remote named {0} for {1} is added to this repository\'s configuration. Nothing is downloaded and no branch changes.', first, second) : null;
    case 'rename':
      return only(words) && second !== undefined ? message('The remote {0} is renamed {1}, and so are its remote-tracking branches ({0}/… becomes {1}/…) and the settings that name it. Nothing is downloaded.', first, second) : null;
    case 'set-url':
      if (second === undefined || !okOptions(words, '--push')) return null;
      return has(words, '--push')
        ? message('The URL that {0} is pushed to becomes {1}; fetching keeps its own URL. Nothing is downloaded or sent.', first, second)
        : message('The URL of the remote {0} becomes {1}. Nothing is downloaded or sent.', first, second);
    case 'remove':
      return only(words) && second === undefined ? message('The remote {0} is removed from this repository, with its remote-tracking branches and settings. The repository on the remote itself is not touched.', first) : null;
    case 'prune':
      if (second !== undefined || !okOptions(words, '--dry-run')) return null;
      return has(words, '--dry-run')
        ? message('Nothing changes: git lists the remote-tracking branches of {0} whose branch no longer exists there.', first)
        : message('The remote-tracking branches of {0} whose branch no longer exists there are deleted. Your own branches and files do not change.', first);
    default: return null;
  }
};

const worktreeResult = (words: CommandWords): Message | null => {
  const action = words.raw.find((word) => !word.startsWith('-'));
  if (words.paths.length > 0) return null;
  if (action === 'prune') {
    if (words.raw.length !== 1 + words.options.length || !okOptions(words, '--dry-run', '--verbose')) return null;
    return has(words, '--dry-run')
      ? message('Nothing changes: git lists the records of working folders whose folder no longer exists.')
      : message('The records of linked working folders whose folder no longer exists are deleted. No folder that exists is touched.');
  }
  const [path, start, extra] = words.tail;
  if (path === undefined || extra !== undefined) return null;
  if (action === 'remove') {
    if (!okOptions(words, '--force') || start !== undefined) return null;
    return has(words, '--force')
      ? message('The working folder {0} is deleted, even if it has changes that were not committed: those changes are lost. Its branch and commits stay.', path)
      : message('The working folder {0} is deleted if it has no changes that were not committed; otherwise git refuses and nothing changes. Its branch and commits stay.', path);
  }
  if (action !== 'add' || start === undefined || !okOptions(words, '--no-checkout', '--detach', '--track', '-b', '-q')) return null;
  const branch = valueOf(words, '-b');
  if (has(words, '-b') && !branch) return null;
  const made = has(words, '--detach')
    ? message('A new working folder {0} is created with the commit of {1} checked out, detached from any branch.', path, shortRev(start))
    : branch === undefined
      ? message('A new working folder {0} is created with {1} checked out.', path, shortRev(start))
      : has(words, '--track')
        ? message('A new working folder {0} is created with a new branch {1} that starts at {2} and tracks it.', path, branch, shortRev(start))
        : message('A new working folder {0} is created with a new branch {1} that starts at {2}.', path, branch, shortRev(start));
  return join(made, ...(has(words, '--no-checkout') ? [message('No files are written into it yet.')] : []), message('Your current folder, branch and files do not change.'));
};

// `--cone` must be there: without it an older git reads core.sparseCheckoutCone (false unless set) and takes
// the words as patterns, which keeps no top-level file (measured on 2.26 and 2.36; 2.56 defaults to cone).
const sparseCheckoutResult = (words: CommandWords): Message | null =>
  words.raw.find((word) => !word.startsWith('-')) === 'set' && words.paths.length === 0 && words.tail.length > 0 && has(words, '--cone') && only(words, '--cone')
    ? message('This working folder keeps only the files directly in its top folder and the folders {0} with everything in them; other files are removed from the folder but stay in git.', some(words.tail))
    : null;

const submoduleResult = (words: CommandWords): Message | null =>
  words.raw.find((word) => !word.startsWith('-')) === 'update' && words.paths.length > 0 && has(words, '--init') && only(words, '--init')
    ? message('The submodule {0} is set up and, if it is not in the folder yet, cloned from its remote; it is checked out at the commit this repository records for it. Other files and branches do not change.', some(words.paths))
    : null;

const initResult = (words: CommandWords): Message | null => {
  if (words.paths.length !== 1 || words.operands.length > 0 || !okOptions(words, /^--(object|ref)-format=/)) return null;
  const [directory] = words.paths as [string];
  const object = attached(words, '--object-format=');
  const ref = attached(words, '--ref-format=');
  return join(message('{0} becomes a git repository: a .git folder is made in it (the folder too, if it does not exist). Files already there are not touched, and nothing is committed.', directory),
    ...(object ? [message('Its object format is {0}.', object)] : []),
    ...(ref ? [message('Its reference format is {0}.', ref)] : []));
};

const cloneResult = (words: CommandWords): Message | null => {
  if (words.paths.length !== 2 || words.operands.length > 0 || !okOptions(words, /^--ref-format=/)) return null;
  const [url, directory] = words.paths as [string, string];
  const ref = attached(words, '--ref-format=');
  const cloned = message('The repository at {0} is copied into the new folder {1}: its branches are kept as remote-tracking branches of a remote named origin, and its default branch is checked out.', url, directory);
  return ref ? join(cloned, message('The new repository\'s reference format is {0}.', ref)) : cloned;
};

const maintenanceResult = (words: CommandWords): Message | null =>
  words.raw.length === 1 && words.raw[0] === 'stop' && words.paths.length === 0
    ? message('The schedule of background maintenance is switched off for your user account, not only for this repository (it is not removed from the list of maintained repositories, so starting maintenance again resumes it). Your repository\'s branches and files do not change.')
    : null;

/**
 * The expected result of a one-command page, per subcommand, from the command's own words.
 * A template returns null for a shape it does not know (an option it was not written for, no paths, a list
 * of paths read from standard input), and the page keeps its generic text. The sentences are the
 * documentation agent's to word.
 */
const RESULTS: Readonly<Record<string, (words: CommandWords) => Message | null>> = {
  add: addResult,
  apply: applyResult,
  branch: branchResult,
  checkout: checkoutResult,
  'cherry-pick': cherryPickResult,
  clone: cloneResult,
  'hash-object': hashObjectResult,
  init: initResult,
  maintenance: maintenanceResult,
  merge: mergeResult,
  pull: pullResult,
  push: pushResult,
  'read-tree': readTreeResult,
  rebase: rebaseResult,
  remote: remoteResult,
  reset: resetResult,
  restore: restoreResult,
  revert: revertResult,
  rm: rmResult,
  'sparse-checkout': sparseCheckoutResult,
  submodule: submoduleResult,
  switch: switchResult,
  tag: tagResult,
  'update-index': updateIndexResult,
  'update-ref': updateRefResult,
  worktree: worktreeResult,
};

/** Tier A: one git command, described from its argv. */
export function describeCommand(argv: readonly string[]): OperationDescription {
  const sub = subcommandOf(argv);
  const entry = (sub !== null && SUBCOMMANDS[sub]) || UNKNOWN;
  const words = commandWords(argv);
  return {
    title: message(entry.title),
    what: message(entry.what),
    how: null,
    result: (sub !== null && words && Object.hasOwn(RESULTS, sub) && RESULTS[sub]?.(words)) || null,
    generic: true,
    links: sub !== null && SUBCOMMANDS[sub] ? [{ kind: 'git-doc', command: sub }] : [],
  };
}

/** A link's target address, for the ones that are addresses; the rest the host opens itself. */
export function linkAddress(link: Link, release: string): string | null {
  switch (link.kind) {
    case 'git-doc':
      return /^[a-z][a-z-]*$/.test(link.command) ? `https://git-scm.com/docs/git-${link.command}` : null;
    case 'our-doc':
      return /^[a-z][a-z0-9-]*$/.test(link.slug)
        ? `https://github.com/wireless-cable/gongjubao/blob/${encodeURIComponent(release)}/docs/functions/REFERENCE.md#${link.slug}`
        : null;
    default:
      return null;
  }
}

/** Pull (REQ-SYN-010, REQ-SYN-011): what the options make of it, and what is set aside around it. */
export interface PullDescribed {
  readonly remote: string;
  readonly branch: string;
  /** The branch it integrates into; null on a detached HEAD. */
  readonly into: string | null;
  /** `PULL_OPTIONS` ids, as chosen. */
  readonly options: readonly string[];
  /** Smart Pull (everything set aside and put back) or Force Pull (the files in the way set aside). */
  readonly setAside?: 'smart' | 'force';
}

export function describePull(pull: PullDescribed): OperationDescription {
  const from = `${pull.remote}/${pull.branch}`;
  const into = pull.into ?? 'HEAD';
  const chosen = new Set(pull.options);
  // Measured on git 2.56: `--squash` stages and leaves HEAD (with --ff-only too); `--no-commit` is moot
  // for a rebase and for fast-forward only, still fast-forwards where it can, and stops a merge before its commit.
  const squash = chosen.has('squash') && !chosen.has('rebase');
  const noCommit = !squash && chosen.has('noCommit') && !chosen.has('rebase') && !chosen.has('ffOnly');
  const integrated = chosen.has('rebase')
    ? message('Your commits on {0} are replayed on top of the fetched ones (rebase), so they get new commit ids.', into)
    : squash
      ? message('The changes of the fetched commits are staged as one change: no commit is made and no merge is recorded, so {0} does not move. You commit them yourself.', into)
      : chosen.has('ffOnly')
        ? message('{0} moves forward to the fetched commits only if it can without a merge (fast-forward only); otherwise git stops and changes nothing.', into)
        : chosen.has('noFf')
          ? message('The fetched commits are joined to {0} by a merge commit, even where a fast-forward would do.', into)
          : message('{0} moves forward to the fetched commits where it can; otherwise your git configuration (pull.rebase) decides between a merge and a rebase.', into);
  const integrate = noCommit
    ? join(integrated, chosen.has('noFf')
      ? message('The merge commit is not made: the result is staged and you commit it yourself.')
      : message('Where a merge commit would be needed it is not made: the result is staged and you commit it yourself; where the branch can just move forward, it does.'))
    : integrated;
  // What lands, where it is not the commits themselves; null keeps each variant's own sentence.
  const landed = squash
    ? message('{0} has the changes of {1} staged as one change, not committed.', into, from)
    : noCommit
      ? chosen.has('noFf')
        ? message('{0} has the merge of {1} staged, not committed.', into, from)
        : message('{0} has the commits of {1}; where a merge was needed, it is staged, not committed.', into, from)
      : null;
  if (pull.setAside === 'smart') {
    return {
      title: message('Set your changes aside, pull {0}, put them back', from),
      what: message('Saves all your uncommitted changes, untracked files included, in a stash; pulls {0} into {1}; then puts the changes back from that stash.', from, into),
      how: message('{0} Afterwards that same stash is applied with --index, so what was staged comes back staged. If git cannot restore the staging, or an untracked file is in the way, the stash is kept and you are told.', integrate),
      result: landed ? join(landed, message('Your changes are as they were. Nothing is pushed.')) : message('{0} has the commits of {1}, and your changes are as they were. Nothing is pushed.', into, from),
      generic: false,
      links: [{ kind: 'ref', name: from }, { kind: 'git-doc', command: 'pull' }, { kind: 'git-doc', command: 'stash' }],
    };
  }
  if (pull.setAside === 'force') {
    return {
      title: message('Set the files in the way aside and pull {0}', from),
      what: message('Saves your changes to the files git named, staged and unstaged, in a stash, and pulls {0} into {1}.', from, into),
      how: integrate,
      result: landed
        ? join(landed, message('Your changes to those files are in the new stash, which `git stash apply` brings back. Nothing is pushed.'))
        : message('{0} has the commits of {1}. Your changes to those files are in the new stash, which `git stash apply` brings back. Nothing is pushed.', into, from),
      generic: false,
      links: [{ kind: 'ref', name: from }, { kind: 'git-doc', command: 'pull' }, { kind: 'git-doc', command: 'stash' }],
    };
  }
  return {
    title: message('Pull {0} into {1}', from, into),
    what: squash
      ? message('Fetches {0} from {1} and stages its changes in {2}, without committing.', pull.branch, pull.remote, into)
      : message('Fetches {0} from {1} and brings its commits into {2}.', pull.branch, pull.remote, into),
    how: integrate,
    result: landed ? join(landed, message('Nothing is pushed.')) : message('{0} has the commits of {1}. Nothing is pushed.', into, from),
    generic: false,
    links: [{ kind: 'ref', name: from }, { kind: 'git-doc', command: 'pull' }],
  };
}

/** Rollback (REQ-CMT-060): the files put back, and whether added files are deleted. */
export function describeRollback(rollback: { readonly files: number; readonly deletes: boolean }): OperationDescription {
  return {
    title: message('Roll back {0} {0,choice,1#file|2#files}', rollback.files),
    what: rollback.deletes
      ? message('Puts the {0} {0,choice,1#file|2#files} back as the last commit has them, and deletes the local copies of the added ones.', rollback.files)
      : message('Puts the {0} {0,choice,1#file|2#files} back as the last commit has them; added files are unstaged and stay on disk.', rollback.files),
    how: null,
    result: rollback.deletes
      ? message('The files show no changes. Their changes, and the deleted copies, are not kept anywhere: this cannot be undone.')
      : message('The files show no changes; added files are untracked. Their changes are not kept anywhere: this cannot be undone.'),
    generic: false,
    links: [{ kind: 'git-doc', command: 'restore' }, ...(rollback.deletes ? [{ kind: 'git-doc', command: 'clean' } as const] : [])],
  };
}

/** A rollback step's heading, from the command `rollbackSteps` built. */
export function rollbackStepTitle(argv: readonly string[]): Message {
  if (argv[0] === 'clean') return message('Delete the added files');
  if (argv[0] === 'rm') return message('Unstage the added files');
  const staged = argv.includes('--staged');
  const worktree = argv.includes('--worktree');
  return staged && worktree
    ? message('Put the files back as the last commit has them')
    : staged ? message('Unstage the staged changes') : message('Put the working tree back as the index has it');
}

/** Commit, amend and Commit and Push (REQ-CMT-050, REQ-CMT-045, REQ-CMT-075). */
export function describeCommit(commit: {
  readonly branch: string | null;
  readonly files: number;
  readonly amend: boolean;
  /** The remote and its branch when the push runs straight after, without the push dialog. */
  readonly push: { readonly remote: string; readonly branch: string } | null;
}): OperationDescription {
  const on = commit.branch ?? 'HEAD';
  const title = commit.push
    ? (commit.amend ? message('Amend the last commit on {0} and push it to {1}/{2}', on, commit.push.remote, commit.push.branch) : message('Commit on {0} and push to {1}/{2}', on, commit.push.remote, commit.push.branch))
    : (commit.amend ? message('Amend the last commit on {0}', on) : message('Commit on {0}', on));
  const what = commit.amend
    ? message('Replaces the last commit on {0} with one that has the {1} staged {1,choice,0#files|1#file|2#files} and the message shown below.', on, commit.files)
    : message('Records the {0} staged {0,choice,0#files|1#file|2#files} as a new commit on {1}, with the message shown below.', commit.files, on);
  return {
    title,
    what,
    how: commit.push ? message('Then pushes {0} to {1}/{2}. If the push fails, the commit stays.', on, commit.push.remote, commit.push.branch) : null,
    result: commit.push
      ? message('{0} has the new commit, and so has {1}/{2}.', on, commit.push.remote, commit.push.branch)
      : commit.amend
        ? message('{0} has the amended commit; the commit it replaces stays reachable through the reflog. Nothing is pushed.', on)
        : message('{0} has the new commit. Nothing is pushed.', on),
    generic: false,
    links: [{ kind: 'git-doc', command: 'commit' }, ...(commit.push ? [{ kind: 'git-doc', command: 'push' } as const] : [])],
  };
}

/** Checkout and Smart Checkout (REQ-BRN-020…022): what is checked out, and what is set aside around it. */
export function describeCheckout(checkout: {
  readonly ref: string;
  /** The tracking branch created for a remote branch (REQ-BRN-020). */
  readonly create?: string;
  /** Smart Checkout (everything set aside and put back) or Discard and Check Out (everything set aside). */
  readonly setAside?: 'smart' | 'force';
  /** The remote branch the local one is reset to first (REQ-BRN-020's diverged local branch). */
  readonly resetTo?: string;
  /** The git command that does it, for the documentation link: `switch` for a branch. */
  readonly command?: 'switch' | 'checkout';
}): OperationDescription {
  const { ref } = checkout;
  const switches = checkout.create
    ? message('Creates the branch {0}, tracking {1}, and switches HEAD and the working tree to it.', checkout.create, ref)
    : message('Switches HEAD and the working tree to {0}.', ref);
  const links: Link[] = [{ kind: 'ref', name: ref }, { kind: 'git-doc', command: checkout.command ?? 'checkout' }];
  if (checkout.setAside === 'smart') {
    return {
      title: message('Set your changes aside, check out {0}, put them back', ref),
      what: message('Saves all your uncommitted changes, untracked files included, in a stash; checks out {0}; then puts the changes back from that stash.', ref),
      how: message('{0} Afterwards that same stash is applied with --index, so what was staged comes back staged. If git cannot restore the staging, or an untracked file is in the way, the stash is kept and you are told.', switches),
      result: message('HEAD is on {0}, and your changes are as they were. Nothing is pushed.', ref),
      generic: false,
      links: [...links, { kind: 'git-doc', command: 'stash' }],
    };
  }
  if (checkout.setAside === 'force') {
    return {
      title: message('Set your changes aside and check out {0}', ref),
      what: message('Saves every uncommitted change, untracked files included, in a stash (the ignored files the checkout would overwrite in a second one), then checks out {0}.', ref),
      how: switches,
      result: message('HEAD is on {0}. Your changes are in the new stash, which `git stash apply` brings back. Nothing is pushed.', ref),
      generic: false,
      links: [...links, { kind: 'git-doc', command: 'stash' }],
    };
  }
  if (checkout.resetTo) {
    return {
      title: message('Reset {0} to {1} and check it out', ref, checkout.resetTo),
      what: message('Moves the local branch {0} to {1}, then switches HEAD and the working tree to it.', ref, checkout.resetTo),
      how: null,
      result: message('HEAD is on {0}, at the commit of {1}. The commits {0} had that {1} does not stay reachable through the reflog. Nothing is pushed.', ref, checkout.resetTo),
      generic: false,
      links: [...links, { kind: 'ref', name: checkout.resetTo }, { kind: 'git-doc', command: 'branch' }],
    };
  }
  return {
    title: checkout.create ? message('Check out {0} as the new branch {1}', ref, checkout.create) : message('Check out {0}', ref),
    what: switches,
    how: null,
    result: message('HEAD is on {0}. Uncommitted changes git can carry over stay as they are; nothing is pushed.', checkout.create ?? ref),
    generic: false,
    links,
  };
}

/** Add Commits to Remote Branch (REQ-SYN-039): copies pushed from a temporary worktree. */
export function describePublish(publish: { readonly commits: number; readonly remote: string; readonly branch: string }): OperationDescription {
  const target = `${publish.remote}/${publish.branch}`;
  return {
    title: message('Copy {0} {0,choice,1#commit|2#commits} onto {1} and push', publish.commits, target),
    what: message('Copies the {0} {0,choice,1#commit|2#commits} onto {1} in a temporary worktree under the extension\'s storage, and pushes the result to {2}.', publish.commits, target, publish.remote),
    how: message('The worktree is detached at {0}, so no local branch is made; the commits are cherry-picked into it and pushed from its HEAD. Afterwards, or after a failed step, the worktree is removed (a cherry-pick in it is aborted first).', target),
    result: message('{0} on the remote has copies of the commits, with new hashes; your HEAD, branches and files are as they were.', target),
    generic: false,
    links: [{ kind: 'ref', name: target }, { kind: 'git-doc', command: 'cherry-pick' }, { kind: 'git-doc', command: 'push' }, { kind: 'git-doc', command: 'worktree' }],
  };
}

/** The history rewrites (REQ-RWR-004, REQ-RWR-020, REQ-RWR-030, REQ-RWR-040, REQ-RWR-050, REQ-RWR-051). */
export type RewriteKind = 'reword' | 'squash' | 'fixup' | 'into' | 'drop' | 'extract' | 'dropSelected' | 'rebase' | 'rebaseOnto' | 'undo' | 'modify' | 'modifyStage' | 'modifyAmend' | 'modifyContinue' | 'modifyDrop';

/** A history rewrite: what it does to which commits, and that its recovery puts HEAD back. */
export function describeRewrite(rewrite: {
  readonly kind: RewriteKind;
  readonly commit: string;
  readonly branch: string | null;
  readonly count?: number;
  /** The plan detaches HEAD and replays the later commits (`RewritePlan.returnTo`); false for an amend of HEAD. */
  readonly replays?: boolean;
}): OperationDescription {
  const on = rewrite.branch ?? 'HEAD';
  const { commit } = rewrite;
  const count = rewrite.count ?? 1;
  // "After them" for a fold of several commits.
  const several = count > 1 && (rewrite.kind === 'squash' || rewrite.kind === 'fixup' || rewrite.kind === 'into');
  const replays = several
    ? message('The commits after them are replayed on top, so they get new hashes. If a step fails, the rebase is aborted and {0} is checked out again; nothing you have not committed is overwritten.', on)
    : message('The commits after it are replayed on top, so they get new hashes. If a step fails, the rebase is aborted and {0} is checked out again; nothing you have not committed is overwritten.', on);
  const text: Record<RewriteKind, { title: Message; what: Message }> = {
    reword: { title: message('Edit the message of {0}', commit), what: message('Gives {0} on {1} the message shown below; its changes stay as they are.', commit, on) },
    squash: { title: message('Squash {0} commits on {1}', count, on), what: message('Folds the {0} commits ending at {1} into one commit with the message shown below.', count, commit) },
    fixup: { title: message('Fixup {0} commits on {1}', count, on), what: message('Folds the {0} commits ending at {1} into the oldest of them, keeping its message only.', count, commit) },
    into: { title: message('Squash {0} commits into the oldest on {1}', count, on), what: message('Folds the {0} commits ending at {1} into the oldest of them, with the message shown below.', count, commit) },
    drop: { title: message('Drop {0} {0,choice,1#commit|2#commits} from {1}', count, on), what: count === 1
      ? message('Removes {0} from {1}; its changes are gone from the branch.', commit, on)
      : message('Removes the {0} commits ending at {1} from {2}; their changes are gone from the branch.', count, commit, on) },
    extract: { title: message('Move {0} {0,choice,1#file|2#files} out of {1} into a new commit', count, commit), what: message('Splits {0}: the selected files\' changes become a new commit right after it, with the message shown below.', commit) },
    dropSelected: { title: message('Remove {0} {0,choice,1#file\'s|2#files\'} changes from {1}', count, commit), what: message('Rewrites {0} without the selected files\' changes.', commit) },
    rebase: { title: message('Rebase {0} interactively', on), what: message('Replays the commits above {0} as the plan you edited says: picked, reworded, squashed, dropped or reordered.', commit) },
    rebaseOnto: { title: message('Rebase {0} onto {1} with the plan you edited', on, commit), what: message('Replays the commits of {0} that {1} does not have on top of {1}, as the plan you edited says: picked, reworded, squashed, dropped or reordered.', on, commit) },
    undo: { title: message('Undo {0}', commit), what: message('Takes {0} off {1}; its changes stay in the working tree, unstaged.', commit, on) },
    // REQ-RWR-005.
    modify: { title: message('Modify {0} on {1}', commit, on), what: message('Stops a rebase at {0} and puts HEAD on its parent with every change of {0} staged, for you to change and Amend; the working tree stays as it is.', commit) },
    modifyStage: { title: message('Stage the changes of {0} on {1}', commit, on), what: message('Moves HEAD to the parent of {0} and keeps every change of {0} staged; the working tree stays as it is.', commit) },
    modifyAmend: { title: message('Amend {0} on {1}', commit, on), what: message('Commits the staged changes in place of {0}, with its author and date and the message shown below. The later commits are replayed next, in a step of their own.', commit) },
    modifyContinue: { title: message('Replay the commits after {0} on {1}', commit, on), what: message('Continues the rebase of the Modify: the commits after {0} are replayed onto the amended commit.', commit) },
    modifyDrop: { title: message('Drop {0} from {1} and replay the commits after it', commit, on), what: message('Nothing is staged, so {0} is left out: the rebase continues without it.', commit) },
  };
  return {
    ...text[rewrite.kind],
    how: rewrite.kind === 'rebase' || rewrite.kind === 'rebaseOnto'
      ? message('git runs the plan from the rebase editor; it stops on a conflict or an edit row, and Continue or Abort is yours.')
      : rewrite.kind === 'modify'
        ? message('git stops at {0} and waits: Amend in the commit message view replays the later commits, Abort puts the branch back as it was.', commit)
      : rewrite.kind === 'modifyContinue' || rewrite.kind === 'modifyDrop'
        ? message('git rebase --continue replays the later commits, so those get new hashes; it stops on a conflict, and Continue or Abort is yours.')
      : rewrite.kind === 'modifyStage' || rewrite.kind === 'modifyAmend' ? null
      : rewrite.kind === 'drop'
        ? message('git rebase replays the commits after them onto their parent, so those get new hashes; it stops on a conflict, and Continue or Abort is yours.')
        : rewrite.replays === true ? replays : null,
    result: message('{0} has the rewritten history; the old commits stay reachable through the reflog, and the Restore button on the finished message puts every branch back. Nothing is pushed.', on),
    generic: false,
    links: rewrite.kind === 'undo'
      ? [{ kind: 'git-doc', command: 'reset' }, { kind: 'git-doc', command: 'update-ref' }]
      : [{ kind: 'git-doc', command: 'rebase' }, ...(rewrite.kind === 'rebase' || rewrite.kind === 'rebaseOnto' ? [] : [{ kind: 'git-doc' as const, command: 'commit' }])],
  };
}

/** A rewrite step's heading, from its command (`core/rewrite`'s plans). */
export function rewriteStepTitle(argv: readonly string[]): Message {
  const sub = subcommandOf(argv);
  const words = optionWords(argv);
  // Paths are what follows `--`; a revision form ends in a bare `--` (`checkout <branch> --`, `reset --mixed <rev> --`).
  const dash = argv.indexOf('--');
  const paths = dash >= 0 && dash < argv.length - 1;
  if (sub === 'checkout' && words.includes('--detach')) return message('Detach HEAD at the commit to rewrite');
  // A restore's (`pivotRestore`): `checkout <commit> -- <paths>`, `reset --no-quiet <commit> --`, `clean -f -q`.
  if (sub === 'checkout' && paths && dash > 1) return message('Put the selected files back as the commit has them');
  if (sub === 'checkout' && paths) return message('Put the selected files back as the parent has them');
  if (sub === 'checkout') return message('Check the branch out again');
  if (sub === 'reset' && words.includes('--soft')) return message('Move HEAD to the parent, keeping the changes staged');
  if (sub === 'reset' && paths) return message('Unstage the selected files');
  if (sub === 'reset' && words.includes('--mixed')) return message('Move the branch to the parent, keeping the changes in the working tree');
  if (sub === 'reset' && words.includes('--no-quiet')) return message('Move HEAD back to the commit, keeping the files as they are');
  if (sub === 'reset') return message('Unstage everything, keeping the files as they are');
  if (sub === 'update-ref' && words.includes('-d')) return message('Delete the branch, which leaves it with no commit');
  if (sub === 'update-ref') return message('Keep the commit under a backup reference');
  if (sub === 'clean' && words.includes('-q')) return message('Delete the copies of the selected files the commit deleted');
  if (sub === 'clean') return message('Delete the selected files the commit added');
  if (sub === 'add') return message('Stage the selected files');
  if (sub === 'commit') return words.includes('--amend') ? message('Amend the commit with the new message') : message('Commit');
  if (sub === 'rebase' && words.includes('--abort')) return message('Abort the rebase');
  if (sub === 'rebase' && words.includes('-i')) return message('Rebase as the plan says');
  return message('Replay the later commits and move the branch onto them');
}
