/**
 * Exclusion-glob matching for discovery (REQ-GIT-001, REQ-GIT-002).
 *
 * A small matcher rather than a dependency: the patterns are workspace-relative
 * directory excludes such as `**\/node_modules/**`, and REQ-SET-004 keeps the runtime
 * dependency tree empty anyway.
 */

import { withSlashes } from '../workspace/paths';

const STAR = -1;
const ONE = -2;
const ANY = -3;
/** `**` and its slash: `DIRS` at the start of a segment, `WITHIN` inside one that it takes. */
const DIRS = -4;
const WITHIN = -5;
const SLASH = 47;

/**
 * `**` crosses separators, `*` and `?` do not. A trailing `/**` also matches the
 * directory itself, so `**\/node_modules/**` excludes `node_modules` and everything
 * under it — which is what a user means by it.
 */
export function globTest(pattern: string): (path: string) => boolean {
  while (pattern.endsWith('/**/**')) pattern = pattern.slice(0, -3);
  const matches = compile(pattern);
  if (!pattern.endsWith('/**')) return matches;
  const directory = compile(pattern.slice(0, -3));
  return (path) => matches(path) || directory(path);
}

/**
 * The places in the pattern that the path can have reached are kept together, one character of the path after the other.
 * So a path costs at most its length times the pattern's. A regular expression tries each way on its own, and a folder's
 * own setting `*a*a*a…b` kept it busy for hours on one long name.
 */
function compile(pattern: string): (path: string) => boolean {
  const slots: number[] = [];
  for (let i = 0; i < pattern.length; i += 1) {
    if (pattern.startsWith('**/', i)) {
      slots.push(DIRS, WITHIN);
      i += 2;
    } else if (pattern.startsWith('**', i)) {
      slots.push(ANY);
      i += 1;
    } else slots.push(pattern[i] === '*' ? STAR : pattern[i] === '?' ? ONE : pattern.charCodeAt(i));
  }
  const end = slots.length;
  const mark = new Int32Array(end + 1);
  let round = 0;
  // Typed arrays, as the walk asks this for each directory: with ordinary ones it takes three times as long.
  let now = new Int32Array(end + 1);
  let next = new Int32Array(end + 1);
  let count = 0;
  /** `slot` is reached, and so is each one behind a wildcard that takes nothing. */
  const reach = (slot: number): void => {
    while (mark[slot] !== round) {
      mark[slot] = round;
      next[count++] = slot;
      const kind = slots[slot];
      if (kind === STAR || kind === ANY) slot += 1;
      else if (kind === DIRS) slot += 2;
      else return;
    }
  };
  /** Go on to the next character; how many places the path had reached. */
  const step = (): number => {
    const reached = count;
    [now, next] = [next, now];
    count = 0;
    round += 1;
    return reached;
  };
  return (path) => {
    mark.fill(0);
    round = 1;
    count = 0;
    reach(0);
    for (let i = 0; i < path.length && count > 0; i += 1) {
      const char = path.charCodeAt(i);
      const reached = step();
      for (let at = 0; at < reached; at += 1) {
        const slot = now[at]!;
        const kind = slots[slot];
        if (kind === char || (kind === ONE && char !== SLASH)) reach(slot + 1);
        else if (kind === ANY || (kind === STAR && char !== SLASH)) reach(slot);
        else if (kind === DIRS) reach(char === SLASH ? slot : slot + 1);
        else if (kind === WITHIN) reach(char === SLASH ? slot - 1 : slot);
      }
    }
    // The last segment that `**/` takes needs no slash.
    const reached = step();
    for (let at = 0; at < reached; at += 1) reach(slots[now[at]!] === WITHIN ? now[at]! + 1 : now[at]!);
    return mark[end] === round;
  };
}

export class ExcludeMatcher {
  private readonly patterns: ((path: string) => boolean)[];

  constructor(globs: readonly string[]) {
    this.patterns = globs.filter((g) => g.trim().length > 0).map(globTest);
  }

  /** `path` is POSIX-separated and relative to the workspace folder. */
  matches(path: string): boolean {
    const normalised = withSlashes(path).replace(/^\.\//, '');
    return this.patterns.some((matches) => matches(normalised));
  }

  get empty(): boolean {
    return this.patterns.length === 0;
  }
}
