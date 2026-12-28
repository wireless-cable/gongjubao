import { stashPathsArgs } from '../stash/rows';
import { message, type Message } from '../l10n/message';
import { lineChunks } from '../diff/align';
import { displayWords, pasteLine, type PasteLine } from '../review/quote';

/**
 * Local changes in the way of a branch switch, as a page (REQ-BRN-025).
 *
 * Every changed file, in two groups: *in the way* (the target changes it, so git refused) and *not in
 * the way*. Each takes one choice: **Smart** (stashed, the switch, restored), **Keep local** (left as it
 * is, which only a file the target does not change can be), **Force** (the target's version, after a
 * backup stash). The commands the page shows are built from the same steps Apply runs.
 */

export type SwitchChoice = 'smart' | 'keep' | 'force';

export interface ChangedFile {
  readonly path: string;
  /** The status letter the row shows (`M`, `A`, `D`, `?` …). */
  readonly status: string;
  readonly inTheWay: boolean;
}

/** Every changed file, the ones in the way first; each group in the order given. */
export function switchFiles(changed: readonly { path: string; status: string }[], inTheWay: readonly string[]): ChangedFile[] {
  const blocking = new Set(inTheWay);
  const files = changed.map((file) => ({ path: file.path, status: file.status, inTheWay: blocking.has(file.path) }));
  return [...files.filter((file) => file.inTheWay), ...files.filter((file) => !file.inTheWay)];
}

/** One row of a group: a changed file by its index, or an ignored file the target tracks, its index past `files`. */
export interface PageRow { readonly index: number; readonly ignored?: string }

/**
 * The page's two groups. Each ignored file the target tracks is in the way, after the files git named: git names it
 * too (`--no-overwrite-ignore`), so the page lists what the modal counted. It takes no choice (the plan's step 1 sets
 * it aside whatever the choices), so its index runs on past `files`, where no choice is kept.
 */
export function pageGroups(files: readonly { readonly inTheWay: boolean }[], ignored: readonly string[]): { inTheWay: PageRow[]; notInTheWay: PageRow[] } {
  const rows = files.map((file, index) => ({ file, row: { index } }));
  return {
    inTheWay: [...rows.filter((each) => each.file.inTheWay).map((each) => each.row), ...ignored.map((path, at) => ({ index: files.length + at, ignored: path }))],
    notInTheWay: rows.filter((each) => !each.file.inTheWay).map((each) => each.row),
  };
}

export function defaultChoice(file: ChangedFile): SwitchChoice {
  return file.inTheWay ? 'smart' : 'keep';
}

/** Keep local cannot be chosen for a file the target changes: git would refuse the switch over it. */
export function canChoose(file: ChangedFile, choice: SwitchChoice): boolean {
  return !(choice === 'keep' && file.inTheWay);
}

/**
 * Ignored files the target tracks, set aside before a switch: `git switch` overwrites them without a word
 * (git 2.56, checked), and no `--include-untracked` stash holds them. `--all` with exactly their paths.
 */
export function ignoredStashArgs(message: string, paths: readonly string[]): string[] {
  return ['stash', 'push', '--all', '-m', message, '--', ...paths.map((path) => `:(literal)${path}`)];
}

export interface SwitchStep {
  readonly role: 'ignored' | 'backup' | 'smart' | 'switch' | 'restore';
  /**
   * The argv Apply runs. The restore's ends before its stash, which is known only once the Smart
   * stash exists; Apply pops that stash by its identity (`popStash`, REQ-BRN-022).
   */
  readonly argv: readonly string[];
}

/**
 * The steps the choices run: the Force files' backup stash, the Smart files' stash, the switch and
 * the Smart stash's restore, each only when a file needs it. Keep local files are not named: the
 * switch carries them.
 */
export function switchPlan(input: {
  switchArgs: readonly string[];
  files: readonly ChangedFile[];
  choices: readonly SwitchChoice[];
  messages: { backup: string; smart: string; ignored?: string };
  /**
   * Ignored files the target tracks. `git switch` overwrites them without a word (git 2.56, checked), and
   * no `--include-untracked` stash holds them, so they go first to a stash of their own, `--all` with
   * exactly their paths, whatever the choices: the one loss the page must not cause.
   */
  ignored?: readonly string[];
}): SwitchStep[] {
  const { files, choices } = input;
  // Programming errors, never shown: the page offers only what `canChoose` allows, one choice per file.
  if (choices.length !== files.length) throw new RangeError('choices');
  const refused = files.filter((file, index) => !canChoose(file, choices[index] as SwitchChoice));
  if (refused.length > 0) throw new RangeError(refused.map((file) => file.path).join(', '));
  const pathsFor = (choice: SwitchChoice): string[] => files.filter((_, index) => choices[index] === choice).map((file) => file.path);
  const force = pathsFor('force');
  const smart = pathsFor('smart');
  const steps: SwitchStep[] = [];
  const ignored = input.ignored ?? [];
  if (ignored.length > 0) {
    steps.push({ role: 'ignored', argv: ignoredStashArgs(input.messages.ignored ?? input.messages.backup, ignored) });
  }
  if (force.length > 0) steps.push({ role: 'backup', argv: stashPathsArgs({ message: input.messages.backup, paths: force, includeUntracked: true }) });
  if (smart.length > 0) steps.push({ role: 'smart', argv: stashPathsArgs({ message: input.messages.smart, paths: smart, includeUntracked: true }) });
  steps.push({ role: 'switch', argv: [...input.switchArgs] });
  if (smart.length > 0) steps.push({ role: 'restore', argv: ['stash', 'pop', '--index', '--end-of-options'] });
  return steps;
}

export interface ShownCommand {
  readonly role: SwitchStep['role'];
  /** `git` and the argv, each word shell-quoted as the modal's commands are (`displayWords`); the restore ends with its stash's placeholder. */
  readonly words: readonly string[];
  /** Indices into `words` of the placeholders, drawn unquoted as the review page does. */
  readonly placeholders: readonly number[];
}

/** What the page shows for `plan`: exactly its argv, after `git`. */
export function shownCommands(plan: readonly SwitchStep[], platform?: string): ShownCommand[] {
  const smartStep = plan.findIndex((step) => step.role === 'smart') + 1;
  return plan.map((step) => {
    // REQ-BRN-021/025, exact commands: quoted so that pasted into a shell each word is the argv's.
    const words = displayWords('git', step.argv, platform);
    if (step.role !== 'restore') return { role: step.role, words, placeholders: [] };
    return { role: step.role, words: [...words, `<step ${smartStep}’s stash>`], placeholders: [words.length] };
  });
}

/**
 * `plan` for the clipboard, one command a line and no comments: zsh runs a pasted line that starts with `#`, and cmd does too,
 * so the names in a comment would be read as a command. The restore names its stash by a plain word, which git does not know,
 * so it does nothing until the user puts the stash there.
 */
export function pastedCommands(plan: readonly SwitchStep[], platform?: string): PasteLine[] {
  const smartStep = plan.findIndex((step) => step.role === 'smart') + 1;
  return plan.map((step) => pasteLine([['git', ...step.argv, ...(step.role === 'restore' ? [`STASH_OF_STEP_${smartStep}`] : [])]], platform));
}

/** What each step's comment in the command box says (the mockup's `# 1. …` lines). */
export function stepComment(step: SwitchStep, choices: readonly SwitchChoice[], target = ''): Message {
  const count = (choice: SwitchChoice): number => choices.filter((each) => each === choice).length;
  switch (step.role) {
    case 'ignored':
      return message('The {0} ignored {0,choice,1#file|2#files} {1} tracks, which the switch would overwrite: kept in this stash, `git stash apply` brings {0,choice,1#it|2#them} back',
        step.argv.length - step.argv.indexOf('--') - 1, target);
    case 'backup':
      return message('A backup of the {0} {0,choice,1#file|2#files} Force replaces; `git stash apply` brings {0,choice,1#it|2#them} back', count('force'));
    case 'smart':
      return message('The {0} Smart {0,choice,1#file|2#files}, set aside to come back after the switch', count('smart'));
    case 'switch':
      return count('keep') === 0
        ? message('The switch')
        : message('The switch; the {0} {0,choice,1#file|2#files} kept local {0,choice,1#stays|2#stay} as {0,choice,1#it is|2#they are}', count('keep'));
    case 'restore':
      return message('The Smart files back');
  }
}

/** One line of a file's diff on the page: the target's side, your side, or both. */
export interface DiffLine {
  readonly kind: 'same' | 'removed' | 'added';
  /** One-based line numbers on the target's side (`a`) and on yours (`b`). */
  readonly a?: number;
  readonly b?: number;
  readonly text: string;
}

/**
 * A file's diff as the page draws it: hunks of changed lines with `context` lines around them, the
 * target's lines first in each block. A side that does not exist (a file only one side has) is empty.
 */
export function diffHunks(target: readonly string[], yours: readonly string[], context = 3): DiffLine[][] {
  const chunks = lineChunks(target, yours);
  const hunks: DiffLine[][] = [];
  let hunk: DiffLine[] = [];
  let a = 0;
  let b = 0;
  const same = (from: number, to: number) => {
    for (let i = from; i < to; i++) hunk.push({ kind: 'same', a: i + 1, b: b + (i - a) + 1, text: target[i] as string });
  };
  chunks.forEach((chunk, index) => {
    const gapStart = a;
    const gapEnd = chunk.a[0];
    if (hunk.length === 0) same(Math.max(gapStart, gapEnd - context), gapEnd);
    else if (gapEnd - gapStart > context * 2) {
      same(gapStart, gapStart + context);
      hunks.push(hunk);
      hunk = [];
      same(gapEnd - context, gapEnd);
    } else same(gapStart, gapEnd);
    b = chunk.b[0];
    a = chunk.a[0];
    for (let i = chunk.a[0]; i < chunk.a[1]; i++) hunk.push({ kind: 'removed', a: i + 1, text: target[i] as string });
    for (let i = chunk.b[0]; i < chunk.b[1]; i++) hunk.push({ kind: 'added', b: i + 1, text: yours[i] as string });
    a = chunk.a[1];
    b = chunk.b[1];
    if (index === chunks.length - 1) {
      same(a, Math.min(target.length, a + context));
      hunks.push(hunk);
    }
  });
  return hunks;
}

/** The page's words and one file row; text only, localised by the host (DESIGN.md E7). */
export interface SwitchFileView {
  readonly name: string;
  readonly folder: string;
  readonly status: string;
  readonly inTheWay: boolean;
}

export interface SwitchPageView {
  readonly title: string;
  readonly lead: string;
  readonly facts: readonly (readonly [string, string])[];
  readonly files: readonly SwitchFileView[];
  /** Ignored files the target tracks: rows in the way with no choice, set aside by step 1 (`pageGroups`). */
  readonly ignored: readonly SwitchFileView[];
  readonly choices: readonly SwitchChoice[];
  readonly commands: readonly (ShownCommand & { readonly comment: string })[];
  readonly tally: string;
  readonly labels: Readonly<Record<
    'toolbar' | 'cancel' | 'cancelTitle' | 'apply' | 'applyTitle' | 'inTheWay' | 'inTheWayNote' | 'notInTheWay' | 'all'
    | 'smart' | 'smartTitle' | 'keep' | 'keepTitle' | 'keepOff' | 'force' | 'forceTitle' | 'choiceFor'
    | 'commandsHeading' | 'commandsNote' | 'copy' | 'pickFile' | 'openInEditor' | 'targetSide' | 'yourSide' | 'inlineSides'
    | 'forceNote' | 'noFile' | 'binary' | 'working' | 'ignored' | 'ignoredAside' | 'ignoredShort' | 'ignoredNote',
    string>>;
}

export interface SwitchDiffView {
  readonly index: number;
  readonly path: string;
  readonly hunks: readonly DiffLine[][];
  /** Said in place of the hunks: the target has no such file, it is binary, or it could not be read. */
  readonly note?: string;
}

export type ToSwitchPage =
  | { readonly kind: 'view'; readonly view: SwitchPageView }
  | { readonly kind: 'diff'; readonly diff: SwitchDiffView }
  | { readonly kind: 'idle' };

export type FromSwitchPage =
  | { readonly kind: 'choose'; readonly nonce: string; readonly index: number; readonly choice: SwitchChoice }
  | { readonly kind: 'select'; readonly nonce: string; readonly index: number }
  | { readonly kind: 'openInEditor'; readonly nonce: string; readonly index: number }
  | { readonly kind: 'apply'; readonly nonce: string }
  | { readonly kind: 'cancel'; readonly nonce: string }
  | { readonly kind: 'copy'; readonly nonce: string };

const CHOICES: readonly string[] = ['smart', 'keep', 'force'];

/** A message the page could have sent, and nothing else (the host checks the nonce too). */
export function isFromSwitchPage(raw: unknown): raw is FromSwitchPage {
  if (typeof raw !== 'object' || raw === null) return false;
  const each = raw as Record<string, unknown>;
  if (typeof each.nonce !== 'string') return false;
  const index = Number.isInteger(each.index) && (each.index as number) >= 0;
  switch (each.kind) {
    case 'choose': return index && CHOICES.includes(each.choice as string);
    case 'select': case 'openInEditor': return index;
    case 'apply': case 'cancel': case 'copy': return true;
    default: return false;
  }
}
