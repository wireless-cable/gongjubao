/**
 * The commit message itself (REQ-CMT-041, REQ-CMT-042, REQ-CMT-044).
 *
 * Pure: stripping a template, appending a sign-off and measuring the subject are all
 * decided here, so the rules are provable without an editor and identical wherever they
 * are applied.
 */

import { atLeast, type GitVersion } from '../git/pathspec';
import { message, type Message } from '../l10n/message';

/** The subject ruler: a fixed 72 (no setting). */
export const DEFAULT_SUBJECT_LENGTH = 72;

/**
 * Remove the comment lines git would strip itself (REQ-CMT-041).
 *
 * `commit.template` files are full of guidance the user should see while writing and
 * must not commit. Git strips `#`-prefixed lines under its default `commit.cleanup`, and
 * so must anything that bypasses `git commit`'s own editor.
 *
 * `core.commentChar` may change the marker, so it is a parameter rather than a constant
 * (`commentStringFrom`). With `auto`, `git commit -F - --cleanup=strip` strips no line at all
 * (measured, git 2.56), so neither does this.
 */
export function stripComments(message: string, commentChar = '#'): string {
  const kept = message
    .split('\n')
    .filter((line) => commentChar === 'auto' || !line.startsWith(commentChar));

  // git's `whitespace` cleanup: collapse trailing blank lines, keep one trailing newline.
  while (kept.length > 0 && (kept.at(-1) ?? '').trim() === '') kept.pop();
  return kept.join('\n');
}

/** REQ-GIT-054: both spellings of git's comment marker, in config order. */
export const COMMENT_QUERY: readonly string[] = ['config', '-z', '--get-regexp', '^core\\.comment(char|string)$'];

/**
 * `core.commentString` is read from git 2.45 (measured on built 2.44.4 and 2.45.0: 2.44.4
 * ignores it in `commit --cleanup=strip` and in the rebase todo, 2.45.0 honours both; 2.29 and 2.26
 * ignore it too, measured). Below 2.45 only `core.commentChar` counts.
 */
export const COMMENT_STRING_SINCE = { major: 2, minor: 45 } as const;

/**
 * git's comment marker from `COMMENT_QUERY` output (`key\nvalue` records): the last one set wins,
 * whichever of `core.commentChar` and `core.commentString` it is (measured, git 2.56), and `#`
 * when neither is. `commentString` counts only when `honoursString` (git 2.45 or later). `auto`
 * (deprecated, removed in Git 3.0) is returned as it is.
 */
export function commentStringFrom(stdout: string, honoursString = true): string {
  const values = stdout.split('\0')
    .filter((record) => record.includes('\n'))
    .filter((record) => honoursString || record.slice(0, record.indexOf('\n')).toLowerCase() === 'core.commentchar')
    .map((record) => record.slice(record.indexOf('\n') + 1));
  return values.at(-1) || '#';
}

/**
 * The marker for the installed git, from `COMMENT_QUERY` output and its parsed `git --version`
 * (an unknown version does not fall back to commentChar alone). With an
 * unknown version the marker is known only when both readings agree; otherwise null, and each caller
 * decides: the rebase refuses, the message editor strips nothing and leaves it to `--cleanup=strip`.
 */
export function commentMarkerFor(config: string, version: GitVersion | null): string | null {
  if (version) return commentStringFrom(config, atLeast(version, COMMENT_STRING_SINCE));
  const honoured = commentStringFrom(config, true);
  return honoured === commentStringFrom(config, false) ? honoured : null;
}

/**
 * Why a rebase does not start with the comment marker of this configuration, or null. git writes lines `<marker> Branch <label>`
 * in the todo of a rebase that recreates merges, and 2.56 reads such a line as a command when the marker is one: with
 * `x touch f #`, it ran `touch f`, and no page shows a todo of git (measured; 2.45 and before read a comment). Each command
 * of a todo is a word, and git skips only blanks before it, so a marker that starts with another character is always safe.
 * Null `config`: it could not be read, or its read did not end. Both readings of the two keys must be safe, so that the version is not asked.
 */
export function commentMarkerRefusal(config: string | null): Message | null {
  if (config === null) return message('Not started: git could not read core.commentChar and core.commentString, or did not finish in time. They can add a command to a rebase.');
  const marker = [true, false].map((honours) => commentStringFrom(config, honours)).find((each) => /^[ \t]*[a-z]/i.test(each) && each.toLowerCase() !== 'auto');
  return marker === undefined ? null
    : message('Not started: the comment marker "{0}" (core.commentChar or core.commentString) starts with a letter, so git can run a comment of a rebase plan as a command. Set a marker such as # or ;.', marker);
}

/**
 * The cleanup mode a non-interactive commit must ask for (REQ-CMT-041).
 *
 * Verified against git 2.55: `git commit -F -` uses `--cleanup=default`, which for a
 * message that was *not* edited means `whitespace` — and `whitespace` does not remove
 * comment lines. A template's `#` guidance would therefore be committed verbatim. Both
 * halves are applied: the message is stripped here, and git is told to strip too, so
 * neither alone is load-bearing.
 */
export const CLEANUP_ARGS: readonly string[] = ['--cleanup=strip'];

export interface Identity {
  name: string;
  email: string;
}

/** `git var GIT_AUTHOR_IDENT` — the *effective* identity, which is what REQ-CMT-044 wants. */
export const IDENT_ARGS: readonly string[] = ['var', 'GIT_AUTHOR_IDENT'];

/**
 * Parse `Name <email> 1700000000 +0000`.
 *
 * `git config --get user.name` is not enough: git also takes the identity from
 * `GIT_AUTHOR_NAME` and friends, and a repository configured that way would sign off
 * with nothing at all. `git var` resolves every source in git's own order.
 */
export function parseIdent(output: string): Identity | null {
  const open = output.indexOf('<');
  const close = output.indexOf('>', open);
  if (open < 0 || close < 0) return null;
  const name = output.slice(0, open).trim();
  const email = output.slice(open + 1, close).trim();
  if (name === '' && email === '') return null;
  return { name, email };
}

/** The trailer REQ-CMT-044 appends, in git's own form. */
export function signOffTrailer(identity: Identity): string {
  return `Signed-off-by: ${identity.name} <${identity.email}>`;
}

/**
 * REQ-CMT-044: the Sign-off toggle never writes the trailer into the message; it flips whether
 * the commit runs `--signoff`. Unticked, a trailer the user typed goes too, so the box means what it shows.
 */
export function toggledSignOff(signedOff: boolean, message: string, identity: Identity): { signOff: boolean; message: string } {
  if (!signedOff) return { signOff: true, message };
  return { signOff: false, message: hasSignOff(message, identity) ? removeSignOff(message, identity) : message };
}

/**
 * git's `find_separator` (trailer.c) with the default `trailer.separators` (`:`): where the separator of a
 * `Token: value` line is, or -1. The token is letters, digits and `-`, and white space may stand before the
 * separator (`Signed-off-by : x`).
 */
function trailerSeparator(line: string): number {
  let spaced = false;
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at]!;
    if (char === ':') return at;
    if (!spaced && /[A-Za-z0-9-]/.test(char)) continue;
    if (at > 0 && (char === ' ' || char === '\t')) {
      spaced = true;
      continue;
    }
    return -1;
  }
  return -1;
}

const isSignOffLine = (line: string): boolean => {
  const at = trailerSeparator(line);
  return at >= 1 && line.slice(0, at).trim().toLowerCase() === 'signed-off-by';
};

/**
 * Where git's trailer block starts and ends in `lines`, as `git interpret-trailers --parse` finds it (trailer.c:
 * `find_end_of_log_message` with `--no-divider`, `find_trailer_block_start`); null when the message has none. The
 * block is the last paragraph before trailing blank and comment lines, never the first paragraph (the title); a
 * `---` line is an ordinary line in it. It counts when every line is a trailer or a continuation (an indented line), or when one line starts
 * with git's own `Signed-off-by: ` or `(cherry picked from commit ` and trailers are at least a quarter of it.
 * ponytail: the keys a user configures (`trailer.<key>.*`) also count for git; they are not read here, so such
 * a block with fewer than all lines trailers and no git-made line is left whole. Upgrade path: pass the keys in.
 */
function trailerBlock(lines: readonly string[], comment: string): { start: number; end: number } | null {
  const isComment = (line: string) => comment !== '' && line.startsWith(comment);
  const blank = (line: string) => line.trim() === '';
  // `--no-divider`: git commit and `--signoff` do not stop at a `---` line, and `log %(trailers)` reads below it;
  // only `interpret-trailers` stops there by default.
  let end = lines.length;
  while (end > 0 && (blank(lines[end - 1]!) || isComment(lines[end - 1]!))) end -= 1;
  let title = 0;
  while (title < end && (isComment(lines[title]!) || !blank(lines[title]!))) title += 1;
  let trailers = 0;
  let others = 0;
  let continuations = 0;
  let recognised = false;
  for (let at = end - 1; at >= title; at -= 1) {
    const line = lines[at]!;
    if (isComment(line)) {
      others += continuations;
      continuations = 0;
    } else if (blank(line)) {
      others += continuations;
      return (recognised && trailers * 3 >= others) || (trailers > 0 && others === 0) ? { start: at + 1, end } : null;
    } else if (line.startsWith('Signed-off-by: ') || line.startsWith('(cherry picked from commit ')) {
      trailers += 1;
      continuations = 0;
      recognised = true;
    } else if (trailerSeparator(line) >= 1 && !/^\s/.test(line)) {
      trailers += 1;
      continuations = 0;
    } else if (/^\s/.test(line)) {
      continuations += 1;
    } else {
      others += 1 + continuations;
      continuations = 0;
    }
  }
  return null;
}

/**
 * REQ-CMT-044: a message that comes into the field (an old draft, Up and Down,
 * Insert from History, Amend's or Modify's commit) without its `Signed-off-by` trailers, under any name and in
 * any case, so the box alone decides whether the commit is signed off. Only git's trailer block is touched, as
 * `git interpret-trailers --parse` finds it: a `Signed-off-by:` line in the body (a paragraph, an indented
 * example, a fenced block, a paragraph with text after it) is text, and stays. An indented line below a removed trailer is its continuation and goes with it; an indented line
 * is never removed on its own. When nothing of the block is left, the blank line before it goes too.
 */
export function withoutSignOffs(message: string, comment = '#'): string {
  const lines = message.split('\n');
  const block = trailerBlock(lines, comment);
  if (block === null) return message;
  const kept: string[] = [];
  let dropping = false;
  let removed = false;
  for (const line of lines.slice(block.start, block.end)) {
    if (/^\s/.test(line) && line.trim() !== '') {
      if (!dropping) kept.push(line);
      continue;
    }
    dropping = isSignOffLine(line);
    if (dropping) removed = true;
    else kept.push(line);
  }
  if (!removed) return message;
  const before = lines.slice(0, block.start);
  if (kept.length === 0) while (before.length > 0 && before.at(-1)!.trim() === '') before.pop();
  return [...before, ...kept, ...lines.slice(block.end)].join('\n');
}

export function removeSignOff(message: string, identity: Identity): string {
  const trailer = signOffTrailer(identity);
  const kept = message.split('\n').filter((line) => line.trim() !== trailer);
  while (kept.length > 0 && (kept.at(-1) ?? '').trim() === '') kept.pop();
  return kept.join('\n');
}

export function hasSignOff(message: string, identity: Identity): boolean {
  const trailer = signOffTrailer(identity);
  return message.split('\n').some((line) => line.trim() === trailer);
}

// --- Subject and body guidance (REQ-CMT-042) ---------------------------------------

interface MessageAdvice {
  /** 1-based line the ruler sits on — the subject. */
  subjectLine: 1;
  subjectLength: number;
  /** Over the configured limit. Advisory: a commit is never blocked by it. */
  subjectTooLong: boolean;
  /** A body follows the subject with no blank line between. */
  missingBlankLine: boolean;
}

/**
 * Measure a message against the conventions (REQ-CMT-042).
 *
 * Advice, never a gate: the requirement is explicit that a commit ignoring either hint
 * must still go through. `SourceControlInputBox.validateInput` is a proposed API anyway,
 * which is why this lives in our own editor.
 */
export function adviseMessage(message: string, subjectLength = DEFAULT_SUBJECT_LENGTH): MessageAdvice {
  const lines = stripComments(message).split('\n');
  const subject = lines[0] ?? '';
  const second = lines[1];

  return {
    subjectLine: 1,
    subjectLength,
    subjectTooLong: subject.length > subjectLength,
    missingBlankLine: second !== undefined && second.trim() !== '',
  };
}

/** The subject a commit will actually carry, for a summary line. */
export function subjectOf(message: string): string {
  return stripComments(message).split('\n')[0] ?? '';
}
