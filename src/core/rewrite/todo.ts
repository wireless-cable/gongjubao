/**
 * The `git-rebase-todo`: reading git's, editing it, and writing it back
 * (REQ-RWR-041…044, REQ-RWR-046).
 *
 * **The rows come from git, not from us.** `git rebase -i` writes the todo first, and with
 * `--update-refs` it inserts `update-ref refs/heads/<name>` rows at the points where branches
 * are — measured on 2.55, and there is no way to work out those positions from a commit list
 * alone. Parsing git's file and editing it in place is therefore not a convenience; it is the
 * only way REQ-RWR-041's "Update Ref MUST appear only when `--update-refs` is in play" can be
 * true, and it is the same argument as REQ-RWR-047's refusal to reimplement rebase.
 *
 * Everything here is pure text, so REQ-RWR-043's "byte for byte" is testable without git.
 */

/** REQ-RWR-041's seven, with `rebase.entry.action.name.*`'s verified labels. */
export const TODO_ACTIONS = [
  { id: 'pick', verb: 'pick', label: 'Pick' },
  { id: 'reword', verb: 'reword', label: 'Reword' },
  { id: 'edit', verb: 'edit', label: 'Edit' },
  { id: 'squash', verb: 'squash', label: 'Squash' },
  { id: 'fixup', verb: 'fixup', label: 'Fixup' },
  { id: 'drop', verb: 'drop', label: 'Drop' },
  { id: 'update-ref', verb: 'update-ref', label: 'Update Ref' },
] as const;

type TodoAction = (typeof TODO_ACTIONS)[number]['id'];

/**
 * Git tests a todo line for the comment marker before it
 * reads the verb, so with `core.commentChar=f` a written `fixup <id>` row is a comment and its commit
 * is dropped without a word (measured: exit 0, one commit gone). The verb the marker would swallow,
 * or null when it swallows none; `auto` writes `#`.
 */
export function verbShadowedBy(commentString: string): string | null {
  const marker = commentString === 'auto' ? '#' : commentString;
  // Either way round: `f` begins `fixup`, and `fixup ` or `pick 1` begin rows that
  // start with the verb. Over-refusal (a `pick 1` marker when no id starts with 1) is accepted.
  return TODO_ACTIONS.map((entry) => entry.verb as string)
    .find((verb) => marker !== '' && (verb.startsWith(marker) || marker.startsWith(verb))) ?? null;
}

/**
 * The exact test git applies: a todo line whose text, after leading blanks, starts
 * with the marker is a comment. The first such line of `todo`, or null.
 */
export function swallowedLine(todo: string, commentString: string): string | null {
  const marker = commentString === 'auto' ? '#' : commentString;
  if (marker === '') return null;
  return todo.split('\n').find((line) => line.trim() !== '' && line.replace(/^[ \t]+/, '').startsWith(marker)) ?? null;
}

/** REQ-RWR-041: Pick is the default. */
export const DEFAULT_ACTION: TodoAction = 'pick';

export function actionLabel(action: TodoAction): string {
  return TODO_ACTIONS.find((entry) => entry.id === action)?.label ?? action;
}

/**
 * A row the user can act on.
 *
 * `update-ref` rows carry a `ref` and no commit; every other row carries a commit. They are
 * one type rather than two because REQ-RWR-042 reorders them together — a branch marker that
 * did not move with the rows around it would point at the wrong commit afterwards.
 */
export interface TodoRow {
  readonly action: TodoAction;
  /** Abbreviated exactly as git wrote it, since that is what goes back into the file. */
  readonly hash: string | null;
  /** For `update-ref`: the ref being tracked, e.g. `refs/heads/feature`. */
  readonly ref: string | null;
  /** Everything git wrote after the hash, `#` and all. Never parsed, only carried. */
  readonly rest: string;
  /**
   * `-C` or `-c` on a `fixup` row (an `amend!` commit under autosquash): the folded commit's message
   * replaces the group's. Kept only while the row is still a fixup (on
   * another row it would be read as the hash, and `reword -C <hash>` stops git mid-rebase).
   */
  readonly flag?: '-C' | '-c';
}

interface ParsedTodo {
  readonly rows: readonly TodoRow[];
  /** The trailing comment block, kept so what we write back looks like what git wrote. */
  readonly comments: readonly string[];
  /** REQ-RWR-046: git writes a literal `noop` line when there is nothing to rebase. */
  readonly noop: boolean;
  /** Command lines that are not one of the seven, which the caller refuses. */
  readonly unrepresented: readonly string[];
}

const VERBS = new Map<string, TodoAction>(
  TODO_ACTIONS.flatMap((entry) => [
    [entry.verb, entry.id] as const,
    // git's own single-letter aliases, which a user-configured todo may already contain.
    [entry.verb[0] as string, entry.id] as const,
  ]),
);

/**
 * Read the todo git handed the sequence editor.
 *
 * Unknown verbs — `exec`, `break`, `label`, `merge` — are deliberately *not* represented.
 * This editor offers the seven REQ-RWR-041 names, and silently reinterpreting an `exec` line
 * as something else would change what the user's rebase does. They are carried through the
 * comment block instead, so a todo containing one is refused rather than mangled.
 */
export function parseTodo(text: string, commentString = '#'): ParsedTodo {
  // REQ-GIT-054: git writes the todo's comments with core.commentChar / core.commentString, and with
  // `auto` it writes `#` (measured, git 2.56).
  const comment = commentString === 'auto' ? '#' : commentString;
  const rows: TodoRow[] = [];
  const comments: string[] = [];
  const unrepresented: string[] = [];
  let noop = false;

  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    if (trimmed.startsWith(comment)) {
      comments.push(line);
      continue;
    }
    if (trimmed === 'noop') {
      noop = true;
      continue;
    }

    const [verb, second, ...rest] = trimmed.split(/\s+/);
    const action = VERBS.get(verb ?? '');
    if (action === undefined || second === undefined) {
      // Not one of ours: kept verbatim so nothing is silently reinterpreted.
      comments.push(line);
      unrepresented.push(line);
      continue;
    }
    if (action === 'update-ref') {
      rows.push({ action, hash: null, ref: second, rest: rest.join(' ') });
      continue;
    }
    if (action === 'fixup' && (second === '-C' || second === '-c')) {
      const [hash, ...subject] = rest;
      if (hash === undefined) {
        comments.push(line);
        unrepresented.push(line);
        continue;
      }
      rows.push({ action, hash, ref: null, rest: subject.join(' '), flag: second });
      continue;
    }
    rows.push({ action, hash: second, ref: null, rest: rest.join(' ') });
  }

  return { rows, comments, noop, unrepresented };
}

/**
 * The exact bytes git will receive (REQ-RWR-043).
 *
 * `drop` rows are written as `drop`, not deleted. git accepts both, and keeping the line
 * means the todo shown to the user is the todo git reads — which is the entire point of
 * REQ-RWR-043. A generator that showed one thing and wrote another would defeat the check
 * it exists to provide.
 *
 * A trailing newline, because every todo git writes ends with one and a file that does not
 * is a file that differs from git's own for no reason.
 */
export function buildTodo(rows: readonly TodoRow[]): string {
  const lines = rows.map((row) => {
    const subject = row.rest === '' ? '' : ` ${row.rest}`;
    if (row.action === 'update-ref') return `update-ref ${row.ref}${subject}`;
    const flag = row.action === 'fixup' && row.flag ? ` ${row.flag}` : '';
    return `${verbOf(row.action)}${flag} ${row.hash}${subject}`;
  });
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

/**
 * Whether a value is one of the seven this editor offers (REQ-RWR-041).
 *
 * The rebase editor's webview sends an action back as a string, which is checked, not cast.
 * A cast is a claim, not a check (see `verbOf`).
 */
export function isTodoAction(value: unknown): value is TodoAction {
  return typeof value === 'string' && TODO_ACTIONS.some((entry) => entry.id === value);
}

/**
 * The verb git reads, and **only** for an action this editor offers.
 *
 * No `?? action` fallback: an unrecognised id would be
 * written into the todo verbatim, and the todo is a file git executes — `exec <command>` is
 * one of its verbs, run through a shell. Nothing legitimate reaches the fallback, because
 * `parseTodo` only ever produces the seven, so it is thrown rather than defaulted: a
 * generator that emits whatever it is handed is one careless call site away from being the
 * whole vulnerability.
 */
function verbOf(action: TodoAction): string {
  const entry = TODO_ACTIONS.find((candidate) => candidate.id === action);
  if (!entry) throw new Error(`${String(action)} is not a rebase action`);
  return entry.verb;
}

/**
 * REQ-RWR-042: move one row, and the result is the todo order.
 *
 * Out-of-range indices return the list unchanged rather than throwing — a drag that ends
 * outside the list is a gesture the user abandoned, not an error to report.
 */
export function moveRow(rows: readonly TodoRow[], from: number, to: number): TodoRow[] {
  const next = [...rows];
  if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) return next;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as TodoRow);
  return next;
}

/** REQ-RWR-044: every row back to Pick, in the original order. */
export function resetPlan(original: readonly TodoRow[]): TodoRow[] {
  // `update-ref` rows keep their action: `Pick` is not one of the things they can be, and
  // resetting one to `pick` would produce `pick refs/heads/main`, which git rejects.
  return original.map((row) => (row.action === 'update-ref' ? row : { ...row, action: DEFAULT_ACTION }));
}

/**
 * A reword row directly followed by a `fixup -C` or `-c` row (in its fixup or
 * squash group) gets the amend! commit's message instead, so the edited message would be lost.
 * The hash of the first such reword row, or `null`.
 */
export function rewordOverridden(rows: readonly TodoRow[]): string | null {
  for (let index = 0; index < rows.length; index += 1) {
    if (rows[index]?.action !== 'reword') continue;
    for (let next = index + 1; next < rows.length; next += 1) {
      const row = rows[next] as TodoRow;
      if (row.action !== 'fixup' && row.action !== 'squash') break;
      if (row.action === 'fixup' && row.flag !== undefined) return rows[index]?.hash ?? null;
    }
  }
  return null;
}

/** Whether the plan still says what git proposed — REQ-RWR-045 only confirms if it does not. */
export function isDefaultPlan(rows: readonly TodoRow[], original: readonly TodoRow[]): boolean {
  if (rows.length !== original.length) return false;
  return rows.every((row, index) => {
    const was = original[index] as TodoRow;
    return row.hash === was.hash && row.ref === was.ref && row.action === was.action;
  });
}

/** REQ-RWR-046's verified explanation. */
export const NOOP_PROMPT =
  "There are no commits to rebase because the current branch is directly below the base branch, or they point to the same commit (the 'noop' situation). Do you want to continue (this will reset the current branch to the base branch)?";
export const NOOP_TITLE = 'Git Rebase';

/** REQ-RWR-045's verified strings. */
export const CANCEL_REWORD_TITLE = 'Cancel Reword';
export const CANCEL_REWORD_PROMPT = 'Entered commit message will be lost';
export const KEEP_EDITING = 'Keep Editing';
export const DISCARD_PLAN_PROMPT = 'Discard changes and cancel rebase?';
export const DISCARD = 'Discard';
export const CONTINUE_REBASING = 'Continue Rebasing';

/** REQ-RWR-040's verified dialog chrome. */
export const REBASE_TITLE = 'Rebasing Commits';
export const REBASE_COLUMNS = ['Action', 'Hash', 'Subject'] as const;
export const START_REBASING = 'Start Rebasing';
export const VIEW_GIT_COMMANDS = 'View Git Commands';
export const RESET_PLAN = 'Reset';

/**
 * REQ-RWR-040: the editor lists exactly the commits after the chosen base.
 *
 * `updateRefs` defaults to *not* passing the flag. `rebase.updateRefs` is a documented git
 * config key and, measured on 2.55, git inserts `update-ref` rows from it with no flag at
 * all — so the honest default is to let the user's own configuration decide. The parameter
 * exists because the tier-2 suite has to force the flag on to prove REQ-RWR-047's acceptance
 * on a machine whose config does not set it.
 */
export function rebaseArgs(base: string | null, updateRefs = false): string[] {
  // `null`: the selected commit is a root, which has no `^` to rebase onto; `--root` takes every commit (rootsweep).
  // `--no-autostash`: git's autostash gives the staging back unstaged; a dirty tree is the guard's,
  // which offers Stash and Continue. The plan capture runs these arguments too, so it never stashes either.
  return ['rebase', '-i', '--no-autostash', ...(updateRefs ? ['--update-refs'] : []), ...(base === null ? ['--root'] : ['--end-of-options', base])];
}
