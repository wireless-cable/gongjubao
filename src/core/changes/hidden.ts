import { fitsOnLine } from '../git/delimited';
import { message, type Message } from '../l10n/message';

/**
 * Hide a file or folder from the Changes tree (REQ-CMT-082: the list is per
 * repository in `.git/info/`, and Commit leaves hidden changes out).
 *
 * The list is a plain file, one repository-relative path per line, a folder ending in `/`; blank
 * lines and `#` lines are kept but mean nothing, so the user can edit it by hand (Open the List File).
 */
export const HIDDEN_FILE = 'info/gongjubao-hidden';

export function parseHidden(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#'));
}

/** A folder hides everything under it; a file hides itself. */
export function isHidden(path: string, hidden: readonly string[]): boolean {
  return hidden.some((each) => (each.endsWith('/') ? path.startsWith(each) : path === each));
}

export function hiddenCount(paths: readonly string[], hidden: readonly string[]): number {
  return paths.filter((path) => isHidden(path, hidden)).length;
}

/** `path` added to the list; the caller refuses one that is not `fitsOnLine`, and it is never written here. */
export function withHidden(text: string, path: string): string {
  if (!fitsOnLine(path) || parseHidden(text).includes(path)) return text;
  return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${path}\n`;
}

export function withoutHidden(text: string, path: string): string {
  return text.split(/(?<=\n)/).filter((line) => line.trim() !== path).join('');
}

/** Stage All's and Stash All's pathspecs that keep the hidden paths out (both run with pathspec magic). */
export function hiddenExcludes(hidden: readonly string[]): string[] {
  return hidden.map((path) => `:(exclude,literal)${path.replace(/\/$/, '')}`);
}

/** The Changes view's description, as *3 hidden*. */
export function hiddenDescription(count: number): Message {
  return message('{0} hidden', count);
}

export function notCommitted(count: number): Message {
  return message('{0} hidden {0,choice,1#change was|2#changes were} not committed.', count);
}

export function notStashed(count: number): Message {
  return message('{0} hidden {0,choice,1#change was|2#changes were} not stashed.', count);
}

/** Commit refuses rather than commit, or silently unstage, a hidden change that is staged. */
export function hiddenStaged(count: number): Message {
  return message('Commit was not started: {0} hidden {0,choice,1#change is|2#changes are} staged, and Commit leaves hidden changes out. Unstage or unhide {0,choice,1#it|2#them} first.', count);
}
