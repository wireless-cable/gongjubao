/**
 * The line an ignore action writes, and where it writes it (REQ-EDT-030).
 *
 * Pure: deriving the pattern is the part that can be wrong in ways a user only discovers
 * later — a `[` in a filename silently turning the line into a character class, a
 * trailing space git strips, a path that matches a file of the same name three
 * directories down. It is separated from the writing so it can be tested exhaustively
 * under plain Node (REQ-ARC-020).
 */

import { fitsOnLine } from '../git/delimited';
import { message, type Message } from '../l10n/message';
import { withoutEndSlashes } from '../workspace/paths';

export type IgnoreTargetId = 'gitignore' | 'exclude';

interface IgnoreTarget {
  id: IgnoreTargetId;
  /** How the action names the file, in menus and in messages. */
  label: string;
  /** The file's path, relative to `relativeTo`. */
  file: string;
  /** Which root `file` is relative to: the working tree, or the git directory. */
  relativeTo: 'workingTree' | 'gitDir';
  /** Committed, and so shared with everyone who clones — or private to this checkout. */
  shared: boolean;
  /** Said in the confirmation, so the choice between the two is an informed one. */
  audience: string;
}

export const IGNORE_TARGETS: Record<IgnoreTargetId, IgnoreTarget> = {
  gitignore: {
    id: 'gitignore',
    label: '.gitignore',
    file: '.gitignore',
    relativeTo: 'workingTree',
    shared: true,
    audience: 'committed, so everyone who clones this repository gets it',
  },
  exclude: {
    id: 'exclude',
    label: '.git/info/exclude',
    file: 'info/exclude',
    relativeTo: 'gitDir',
    shared: false,
    audience: 'private to this checkout, and never committed',
  },
};

/**
 * The folder a target's file lives in: the work tree for `.gitignore`, the git directory for `info/exclude`.
 * A link check on the file uses the same folder as its base: a submodule's git directory lies outside its work tree.
 */
export function ignoreFileBase(targetId: IgnoreTargetId, root: string, gitDir: string): string {
  return IGNORE_TARGETS[targetId].relativeTo === 'gitDir' ? gitDir : root;
}

/**
 * Characters that mean something other than themselves in a gitignore pattern.
 *
 * `*` and `?` are wildcards, `[` opens a character class, and `\` escapes. They are
 * escaped wherever they appear. `#` and `!` only matter as the first character of a
 * line — a comment and a negation — and a trailing space is stripped by git unless it
 * is escaped, which is why `dir /` and `dir\ /` are different patterns.
 */
const SPECIAL = /[\\*?[\]]/g;

/** Escape one path segment so git matches it literally. */
export function escapeSegment(segment: string): string {
  return segment.replace(SPECIAL, (character) => `\\${character}`);
}

interface PatternOptions {
  /** A directory pattern ends in `/`, so it cannot also match a file of that name. */
  directory?: boolean;
}

/**
 * The pattern for one path, relative to the working tree root.
 *
 * Anchored with a leading `/`: an un-anchored `out.log` ignores every `out.log` in the
 * repository, which is almost never what someone right-clicking one file meant. The
 * anchor is what makes the written line say exactly the path the user pointed at.
 *
 * Both targets take the same form — `.git/info/exclude` is read with the same syntax and
 * the same root as a `.gitignore` at the top of the working tree.
 *
 * Null for a name with a line break: the format has no escape for it, and what follows it would be a rule of its own.
 */
export function ignorePattern(path: string, options: PatternOptions = {}): string | null {
  if (!fitsOnLine(path)) return null;
  const trimmed = withoutEndSlashes(path.replace(/^\.\//, '').replace(/^\/+/, ''));
  if (trimmed === '') throw new Error('An ignore pattern needs a path relative to the repository root.');

  const body = trimmed.split('/').map(escapeSegment).join('/');
  const suffix = options.directory ? '/' : '';
  // A trailing space survives only if escaped; without this, `/log dir` silently becomes
  // `/log dir` with the space stripped and matches nothing.
  return `/${body.replace(/(?<! ) +$/, (spaces) => spaces.replace(/ /g, '\\ '))}${suffix}`;
}

interface AppendResult {
  /** The whole file as it should now be written. */
  text: string;
  /** False when the pattern was already there, so nothing needs writing. */
  added: boolean;
  /** Where the pattern ended up, zero-based, so the editor can reveal it. */
  line: number;
}

/**
 * Append a pattern to an ignore file, idempotently.
 *
 * Line endings follow the file rather than the platform: appending an LF line to a file
 * a Windows user wrote with CRLF produces a file with one odd line, which shows up as a
 * whole-file diff the first time anything renormalises it.
 */
export function appendPattern(text: string, pattern: string): AppendResult {
  const lines = text.split(/\r?\n/);
  const existing = lines.findIndex((line) => line.trim() === pattern);
  if (existing >= 0) return { text, added: false, line: existing };

  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const body = text === '' ? '' : text.replace(/(?<!\n\r?)(?:\r?\n)+$/, '') + eol;
  return { text: `${body}${pattern}${eol}`, added: true, line: body === '' ? 0 : body.split(/\r?\n/).length - 1 };
}

/**
 * REQ-EDT-031: why the action is refused on a file git already tracks.
 *
 * Takes the whole selection, because the plural case is the same refusal and had been
 * written out again in the adapter — where, being a ternary rather than a literal, the
 * REQ-A11Y-020 lint could not see it and it went untranslated. One place, two patterns: the
 * single-file case can name the command that fixes it, and the list cannot.
 *
 * The paths go in as a **list**, not as `join(', ')`. That is what the renderer's
 * `Intl.ListFormat` is for, and the separator is not a comma in every language.
 */
export function trackedRefusal(paths: readonly string[]): Message {
  if (paths.length === 1) {
    return message(
      '`{0}` is tracked by git, so ignoring it has no effect: git only consults the ignore'
      + ' files for paths it is not already tracking. Remove it from the index first —'
      + ' `git rm --cached {0}` — and commit that, then the pattern will apply.',
      paths[0] as string);
  }
  return message(
    '{0} of the selected files are tracked by git, so ignoring them has no effect until they'
    + ' are removed from the index: {1}',
    paths.length, paths);
}

/** One place Add to .gitignore can write: the file, whether it exists, the path relative to its folder. */
interface GitignoreChoice {
  file: string;
  existing: boolean;
  relative: string;
}

/**
 * REQ-EDT-060: the .gitignore files that could take repository-relative `path`: each existing one from its
 * folder up to the root (nearest first), then a new one at the root and in its folder where none exists.
 */
export function gitignoreChoices(path: string, exists: (file: string) => boolean): GitignoreChoice[] {
  const segments = path.split('/').slice(0, -1);
  const folders = segments.map((_, at) => segments.slice(0, segments.length - at).join('/')).concat('');
  const choice = (folder: string): GitignoreChoice => {
    const file = folder === '' ? '.gitignore' : `${folder}/.gitignore`;
    return { file, existing: exists(file), relative: folder === '' ? path : path.slice(folder.length + 1) };
  };
  const all = folders.map(choice);
  return [...all.filter((each) => each.existing), ...[all[all.length - 1]!, all[0]!].filter((each, at, both) => !each.existing && both.indexOf(each) === at)];
}
