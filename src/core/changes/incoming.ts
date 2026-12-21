/**
 * Always Take Incoming (REQ-CMT-110, REQ-SYN-043, REQ-SYN-044): the marks of a repository, and which paths they cover.
 *
 * The list is a plain file, one mark per line, which the user can edit: a file's repository path, a folder's with a
 * `/` at the end, or `:(glob)` and a pattern. A name that the line could not give back (one that starts with `:` or
 * `#`, or has a space at an end) has `:(literal)` before it. Blank lines and `#` lines mean nothing.
 */

import { message, type Message } from '../l10n/message';
import { globOf, segmentsOf } from './path-filter';

export const INCOMING_FILE = 'info/gongjubao-take-incoming';

const GLOB = ':(glob)';
const LITERAL = ':(literal)';

/** The mark of a path (a folder's ends in `/`); null for a name with a line break, which no line can hold. */
export function pathMark(path: string): string | null {
  if (/[\r\n]/.test(path)) return null;
  return /^[:#]/.test(path) || path.trim() !== path ? `${LITERAL}${path}` : path;
}

/** The marks of a typed text, its patterns separated by commas as in the file filter; null with a line break. */
export function patternMarks(text: string): string[] | null {
  if (/[\r\n]/.test(text)) return null;
  return text.split(',').map((each) => each.trim()).filter((each) => each !== '').map((each) => `${GLOB}${each}`);
}

export function parseMarks(text: string): string[] {
  return text.split(/\r?\n/).map((line) => (line.startsWith(LITERAL) ? line : line.trim())).filter((line) => line !== '' && line !== GLOB && !line.startsWith('#'));
}

/**
 * Whether a path is covered by one of `marks`, each compiled once here. A folder's path ends in `/`, and is covered
 * only when one mark covers all that can be in it.
 */
export function incomingTest(marks: readonly string[]): (path: string) => boolean {
  const globs = marks.filter((mark) => mark.startsWith(GLOB)).map((mark) => globOf(mark.slice(GLOB.length)));
  const named = marks.filter((mark) => !mark.startsWith(GLOB)).map((mark) => (mark.startsWith(LITERAL) ? mark.slice(LITERAL.length) : mark));
  const files = new Set(named);
  const folders = named.filter((name) => name.endsWith('/'));
  return (path) => {
    if (files.has(path) || folders.some((folder) => path.startsWith(folder))) return true;
    if (globs.length === 0) return false;
    // A folder: a file in it, and one deeper, that no pattern can name.
    const probes = (path.endsWith('/') ? [`${path}\0`, `${path}\0/\0`] : [path]).map((each) => [each, segmentsOf(each)] as const);
    return globs.some((glob) => probes.every(([each, segments]) => glob(each, segments)));
  };
}

export function marksCovering(path: string, marks: readonly string[]): string[] {
  return marks.filter((mark) => incomingTest([mark])(path));
}

export function withMark(text: string, mark: string): string {
  if (parseMarks(text).includes(mark)) return text;
  return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${mark}\n`;
}

export function withoutMark(text: string, mark: string): string {
  return text.split(/(?<=\n)/).filter((line) => parseMarks(line)[0] !== mark).join('');
}

/** The pattern offered for a path: the files of its kind, or its name at any depth. */
export function suggestedPattern(path: string): string {
  const name = path.split('/').filter(Boolean).at(-1) ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 && !path.endsWith('/') ? `*${name.slice(dot)}` : name;
}

/** A file whose incoming version was taken, and the revisions that hold the local ones: none when it was deleted here. */
export interface Taken { readonly path: string; readonly versions: readonly { readonly rev: string; readonly staged: boolean }[] }

/**
 * The messages at the end of an update: the files with a copy, and those that had no local content to copy. The names
 * last, because a long text is cut at its end.
 */
export function takenMessages(taken: readonly Taken[], repository: string, named: (path: string) => string): { replaced?: Message; restored?: Message } {
  const names = (copied: boolean) => taken.filter((each) => (each.versions.length > 0) === copied).map((each) => named(each.path));
  const [replaced, restored] = [names(true), names(false)];
  return {
    ...(replaced.length === 0 ? {} : { replaced: replaced.length === 1
      ? message('Replaced your version of 1 file in {0} with the incoming one. A copy is kept for 30 days. File: {1}.', repository, replaced)
      : message('Replaced your versions of {0} files in {1} with the incoming ones. A copy of each is kept for 30 days. Files: {2}.', replaced.length, repository, replaced) }),
    ...(restored.length === 0 ? {} : { restored: restored.length === 1
      ? message('Restored 1 file in {0} that you had deleted, with the incoming version. File: {1}.', repository, restored)
      : message('Restored {0} files in {1} that you had deleted, with the incoming versions. Files: {2}.', restored.length, repository, restored) }),
  };
}

/** The marks taken off a file or folder that also covered others. */
export function wideMarksRemoved(marks: readonly string[]): Message {
  return message('Removed {0} {0,choice,1#mark|2#marks} that also covered other files: {1}.', marks.length, marks.map((mark) => mark.replace(/^:\((glob|literal)\)/, '')));
}
