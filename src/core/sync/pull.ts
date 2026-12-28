/**
 * Pull, its options, and what happens when the working tree is dirty
 * (REQ-SYN-010, REQ-SYN-011).
 *
 * Pure. The options are the interesting part: REQ-SYN-010 requires each to be described
 * "in prose, not as bare flag names", and the mapping from a described choice to a git
 * flag is exactly what a user cannot check for themselves — the requirement's acceptance
 * is that every option maps to the documented flag, read off the Git console.
 */

import { message, type Message } from '../l10n/message';
import { optionLikeOperand } from './operands';

interface PullOption {
  id: string;
  /** The git flag it becomes. */
  flag: string;
  /** What the user reads. */
  title: string;
  /** What it does, in prose — REQ-SYN-010 forbids offering the flag name alone. */
  description: string;
  /** Options that cannot be chosen with it, and why the pairing is meaningless. */
  conflictsWith?: readonly string[];
}

/**
 * REQ-SYN-010's six, in the order the dialog offers them, and REQ-SYN-042's `autostash`.
 *
 * `autostash` sits beside `rebase` because they are the pair REQ-SYN-042 makes the default,
 * and because the order here is the order of the flags in `pullArgs` — the acceptance reads
 * `pull --progress --rebase --autostash` off the Git console, in that order.
 */
export const PULL_OPTIONS: readonly PullOption[] = [
  {
    id: 'rebase',
    flag: '--rebase',
    title: 'Rebase instead of merging',
    description: 'Replay your local commits on top of the fetched ones, so the history stays a straight line and no merge commit is made.',
    conflictsWith: ['noFf', 'squash', 'ffOnly'],
  },
  {
    id: 'autostash',
    flag: '--autostash',
    // Measured on git 2.55 against a clone that was behind with a dirty tracked file, for
    // all four of `--rebase`, `--ff-only`, `--no-ff` and `--squash`: each stashed, pulled,
    // reported *"Applied autostash."*, left `git stash list` empty and left the dirty file
    // as it was. So it conflicts with nothing, and that is a measurement rather than an
    // assumption about a flag that reads as if it were rebase's.
    title: 'Stash local changes and put them back',
    description: 'Set your uncommitted work aside for the length of the pull and restore it afterwards, instead of refusing to pull while the working tree is dirty.',
  },
  {
    id: 'ffOnly',
    flag: '--ff-only',
    title: 'Only if it is a fast-forward',
    description: 'Refuse to pull at all unless your branch has no commits of its own, so nothing is ever merged or rebased without you asking.',
    conflictsWith: ['rebase', 'noFf'],
  },
  {
    id: 'noFf',
    flag: '--no-ff',
    title: 'Always make a merge commit',
    description: 'Record a merge even when the change could have been fast-forwarded, so the branch that was pulled is visible in the history.',
    conflictsWith: ['rebase', 'ffOnly', 'squash'],
  },
  {
    id: 'squash',
    flag: '--squash',
    title: 'Squash into one set of changes',
    description: 'Bring the incoming work in as staged changes with no commit and no merge recorded, leaving you to commit it as one.',
    conflictsWith: ['rebase', 'noFf'],
  },
  {
    id: 'noCommit',
    flag: '--no-commit',
    title: 'Stop before committing the merge',
    description: 'Merge and stage the result, but leave the commit to you — so you can inspect or amend what came in first.',
  },
  {
    id: 'noVerify',
    flag: '--no-verify',
    title: 'Skip commit hooks',
    description: 'Do not run this repository\'s commit-msg and pre-commit hooks for the merge commit.',
  },
];

/**
 * What the pull dialog offers before the user touches it (REQ-SYN-042).
 *
 * Users ask for `--autostash --rebase --fast-forward`. The third flag is not
 * sent: `--ff-only` **wins over** `--rebase` and refuses a diverged pull outright — measured
 * on git 2.55 — so the two cannot both be defaults, and `--ff` beside `--rebase` is accepted
 * and does nothing, because a rebase already fast-forwards where it can. A flag that does
 * nothing and looks like it does something is worse than an absent one.
 */
export const PULL_DEFAULTS = ['rebaseAutostash', 'branchDefault'] as const;
export type PullDefault = (typeof PULL_DEFAULTS)[number];

/**
 * The options ticked when the dialog opens.
 *
 * **`branchDefault` ticks nothing, and that is the whole of it.** This machine's own
 * `~/.gitconfig` carries `pull.rebase = true` and `rebase.autoStash = true`, which is how the
 * first probe of REQ-SYN-042 came back *"Created autostash"* with no flag passed — a user who
 * has already configured their answer must not have it overridden by a default they never
 * saw. Saying nothing is exactly what defers, which is REQ-SYN-021's reasoning for Update
 * Project and the same reasoning here.
 *
 * Ticked rather than appended after the fact: a default the user can see in the dialog and
 * untick is a default, and one added to the argv behind a dialog that showed nothing is a
 * surprise.
 */
export function defaultPullOptions(preference: PullDefault): string[] {
  switch (preference) {
    case 'rebaseAutostash':
      return ['rebase', 'autostash'];
    case 'branchDefault':
      return [];
  }
}

/**
 * REQ-SYN-012: one repository's pull in Pull All Repositories: the Pull button's default flags
 * and no operand, so git pulls the branch's own upstream (an operand would reach its fetch).
 */
export function pullAllArgs(preference: PullDefault): string[] {
  const chosen = new Set(defaultPullOptions(preference));
  return ['pull', '--progress', ...PULL_OPTIONS.filter((option) => chosen.has(option.id)).map((option) => option.flag)];
}

interface PullRequest {
  remote: string;
  branch: string;
  options?: readonly string[];
}

/** Options that cannot be combined, as pairs, so a dialog can say which. */
export function conflictingOptions(chosen: readonly string[]): Array<[string, string]> {
  const set = new Set(chosen);
  const pairs: Array<[string, string]> = [];
  for (const option of PULL_OPTIONS) {
    if (!set.has(option.id)) continue;
    for (const other of option.conflictsWith ?? []) {
      if (!set.has(other)) continue;
      // One pair, not two: [a,b] and [b,a] are the same complaint.
      if (option.id < other) pairs.push([option.id, other]);
    }
  }
  return pairs;
}

/**
 * `git pull` for one request (REQ-SYN-010), or null when the remote would reach git's internal
 * fetch as an option (`optionLikeOperand`): `--end-of-options` is kept, but pull does not honour
 * it for what it forwards, so it is not what protects them.
 *
 * The branch goes as `refs/heads/<branch>`, so it can begin with neither `-` (an option to that
 * fetch) nor `+` (a refspec's force mark: a remote can advertise `refs/heads/+main`, and
 * `pull origin +main` force-fetched and merged `main`).
 */
export function pullArgs(request: PullRequest): string[] | null {
  if (optionLikeOperand(request.remote) !== null) return null;
  const chosen = new Set(request.options ?? []);
  const flags = PULL_OPTIONS.filter((option) => chosen.has(option.id)).map((option) => option.flag);
  // A full ref the user typed in the dialog (`refs/tags/v1`) is already qualified.
  const branch = request.branch.startsWith('refs/') ? request.branch : `refs/heads/${request.branch}`;
  return ['pull', '--progress', ...flags, '--end-of-options', request.remote, branch];
}

/**
 * The three choices when local changes are in the way (REQ-SYN-011, REQ-BRN-021).
 *
 * The specification's verified wording, with the operation substituted: the dialog is
 * `Git {0} Problem`, and the buttons are `Smart {0}`, `Force {0}` and `Don't {0}`. Same
 * three for pull as for checkout, because the situation is the same one and a user who
 * has learned it once should not have to learn it again.
 */
export const LOCAL_CHANGE_CHOICES = ['smart', 'force', 'cancel'] as const;
export type LocalChangeChoice = (typeof LOCAL_CHANGE_CHOICES)[number];

interface LocalChangePrompt {
  /** One sentence, drawn bold by the modal. */
  message: Message;
  /** The files, then what Smart runs: the modal's plain detail text. */
  detail: Message;
  /** The part of `detail` after the files: what Smart runs, or empty. */
  commands: Message;
  /**
   * Button titles, in order, with the cancel choice last.
   *
   * Still plain strings, deliberately. `choiceFromButton` matches the value VS Code hands
   * back against these, so translating them means translating both sides with the same
   * bundle or matching on prose that has moved. That is an id-based rewrite of the choice,
   * not part of taking prose out of this layer, so it is left as it is rather than
   * half-done.
   */
  buttons: [smart: string, force: string, cancel: string];
}

/** How many files the modal names; Show Files (N)… holds them all. */
const NAMED = 5;

/**
 * The message is one sentence; the detail names the first five files,
 * how many more Show Files holds, and the exact commands Smart runs, each after `$ `.
 */
export function localChangePrompt(operation: string, files: readonly string[], commands: readonly string[] = []): LocalChangePrompt {
  // The paths are git data, one per line. Not a `MessageArg` list: this is a vertical listing,
  // not a sentence's "a, b and c".
  const named = files.slice(0, NAMED).join('\n');
  const runs = commands.length === 0 ? message('') : message('{0}\n{1}',
    operation === 'Pull'
      ? message('Smart Pull stashes them, pulls, and restores them:')
      : message('Smart Checkout stashes them, switches, and restores them:'),
    commands.map((line) => `$ ${line}`).join('\n'));
  return {
    // `operation.toLowerCase()` is safe only because `operation` is an English verb the
    // caller passes as a literal — "Pull", "Checkout". When those become messages this
    // needs `reset.ts`'s treatment: a separate lower-case message per operation, because
    // lowercasing a translated word is wrong in German and unsafe in Turkish.
    message: message('Your local changes to {0} {0,choice,1#file|2#files} would be overwritten by {1}.',
      files.length, operation.toLowerCase()),
    detail: message('{0}{1}{2}', named,
      files.length > NAMED ? message('\n…and {0} more (Show Files)', files.length - NAMED) : message(''),
      commands.length === 0 ? message('') : message('\n\n{0}', runs)),
    commands: runs,
    buttons: [`Smart ${operation}`, `Force ${operation}`, `Don't ${operation}`],
  };
}

/** Which choice a button title means, so the caller matches on a value and not on prose. */
export function choiceFromButton(operation: string, picked: string | undefined): LocalChangeChoice {
  if (picked === `Smart ${operation}`) return 'smart';
  if (picked === `Force ${operation}`) return 'force';
  return 'cancel';
}

/**
 * The paths git named as being in the way, parsed from its refusal: **every** block, the local
 * changes and the untracked files alike (git 2.56 writes one `error: … would be overwritten by …:`
 * block for each kind). Reading only the first left the untracked files in the way, and the second
 * pull or checkout was refused again.
 */
export function overwrittenPaths(stderr: string): string[] {
  const paths: string[] = [];
  let listing = false;
  for (const raw of stderr.split('\n')) {
    const line = raw.trim();
    if (/would be overwritten by/i.test(line)) {
      listing = true;
      continue;
    }
    if (line === '' || /^(Please|Aborting|error:|fatal:|hint:)/i.test(line)) {
      listing = false;
      continue;
    }
    // Only the one tab git puts before each name: a name may begin or end with spaces. A name with a newline in it cannot be read back from this text at all; the caller's
    // check that something was really set aside is what guards that case.
    const path = raw.replace(/^\t/, '');
    if (listing && !paths.includes(path)) paths.push(path);
  }
  return paths;
}
