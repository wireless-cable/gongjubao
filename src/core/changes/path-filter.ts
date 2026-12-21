/**
 * The Changes view's file filter (REQ-CMT-106): which paths a typed pattern shows, what the view says of it, and which
 * files an action on "all" takes while it is on.
 *
 * Not `repository/glob.ts`: that one builds a regular expression, which backtracks badly on a pattern such as
 * `*a*a*a*b`, and it has no `[…]`. Here a star goes back to one place only, so a path costs at most its length times
 * the pattern's.
 */

import { message, type Message } from '../l10n/message';
import type { ChangeEntry } from './tree';

/** The longest pattern taken from the page. */
export const MAX_FILTER = 200;

const STAR = Symbol('star');
/** One character of a path segment, or a star. */
type Token = typeof STAR | ((char: string) => boolean);

/** Whether `items` match `pattern`, whose stars take any number of items. Greedy: only the last star is tried again. */
function wild<P, T>(pattern: readonly P[], items: readonly T[], star: (part: P) => boolean, one: (part: P, item: T) => boolean): boolean {
  let part = 0;
  let item = 0;
  let last = -1;
  let from = 0;
  while (item < items.length) {
    if (part < pattern.length && star(pattern[part]!)) {
      last = part++;
      from = item;
    } else if (part < pattern.length && one(pattern[part]!, items[item]!)) {
      part++;
      item++;
    } else if (last >= 0) {
      part = last + 1;
      item = ++from;
    } else return false;
  }
  while (part < pattern.length && star(pattern[part]!)) part++;
  return part === pattern.length;
}

/** A path segment's pattern: `*`, `?`, `[a-z]`, `[!a]`; a `[` that is never closed is a `[`. */
function tokens(text: string): Token[] {
  const chars = [...text];
  const out: Token[] = [];
  for (let at = 0; at < chars.length; at++) {
    const char = chars[at]!;
    if (char === '*') { out.push(STAR); continue; }
    if (char === '?') { out.push(() => true); continue; }
    if (char === '[') {
      const negated = chars[at + 1] === '!' || chars[at + 1] === '^';
      const first = at + (negated ? 2 : 1);
      // A `]` first in the brackets is one of the characters.
      const end = chars.indexOf(']', first + 1);
      if (end > 0) {
        const ranges: [string, string][] = [];
        for (let i = first; i < end; i++) {
          if (chars[i + 1] === '-' && i + 2 < end) { ranges.push([chars[i]!, chars[i + 2]!]); i += 2; } else ranges.push([chars[i]!, chars[i]!]);
        }
        out.push((each) => ranges.some(([low, high]) => each >= low && each <= high) !== negated);
        at = end;
        continue;
      }
    }
    out.push((each) => each === char);
  }
  return out;
}

export type PathTest = (path: string, segments: readonly string[][]) => boolean;

function testOf(pattern: string): PathTest {
  // A plain word: a part of the path.
  return /[*?[]/.test(pattern) ? globOf(pattern) : (path) => path.includes(pattern);
}

/** One pattern, compiled: the filter's rules as they are spelled, without its plain words and commas. */
export function globOf(pattern: string): PathTest {
  const matches = (segment: readonly Token[], name: readonly string[]) => wild(segment, name, (token) => token === STAR, (token, char) => token !== STAR && token(char));
  if (!pattern.includes('/')) {
    // As a `.gitignore` line without a slash: a file or a folder of that name, at any depth.
    const name = tokens(pattern);
    return (_path, segments) => segments.some((segment) => matches(name, segment));
  }
  // From the repository root; `folder/` is all that is in it.
  const parts = `${pattern.replace(/^\//, '')}${pattern.endsWith('/') ? '**' : ''}`.split('/').map((part) => (part === '**' ? null : tokens(part)));
  return (_path, segments) => wild(parts, segments, (part) => part === null, (part, segment) => part !== null && matches(part, segment));
}

/** A path as a `PathTest` takes it. */
export function segmentsOf(path: string): string[][] {
  return path.split('/').map((segment) => [...segment]);
}

/**
 * Whether a repository path is shown under the typed text: any of its patterns, separated by commas, upper and lower
 * case alike. null when the text holds no pattern, which filters nothing.
 */
export function pathFilter(text: string | null): ((path: string) => boolean) | null {
  const tests = (text ?? '').toLowerCase().split(',').map((each) => each.trim()).filter((each) => each !== '').map(testOf);
  if (tests.length === 0) return null;
  return (path) => {
    const lower = path.toLowerCase();
    const segments = segmentsOf(lower);
    return tests.some((test) => test(lower, segments));
  };
}

/** The view's words: the shown files against all, and the staged files Commit takes though they are not shown. */
export function filterCounts(all: readonly ChangeEntry[], shown: readonly ChangeEntry[]): Message[] {
  const staged = (entries: readonly ChangeEntry[]) => entries.filter((entry) => entry.side === 'staged').length;
  const hidden = staged(all) - staged(shown);
  return [
    message('{0} of {1} {1,choice,1#file|2#files}', shown.length, all.length),
    ...(hidden > 0 ? [message('{0} staged {0,choice,1#file|2#files} hidden', hidden)] : []),
  ];
}

/** Stage All with the file filter or Filter by Conflicted File on leaves the files that it hides. */
export function stageAllLeft(count: number): Message {
  return message('A filter is on: {0} changed {0,choice,1#file|2#files} that it hides {0,choice,1#was|2#were} not staged.', count);
}

/** What Stage All stages while the filter is on: the shown files with something not staged; `tracked`: no unversioned one. */
export function shownToStage(shown: readonly ChangeEntry[], tracked: boolean): string[] {
  return shown.filter((entry) => entry.side !== 'ignored' && (entry.side !== 'staged' || entry.partial !== undefined)
    && !(tracked && entry.side === 'unversioned')).map((entry) => entry.path);
}
