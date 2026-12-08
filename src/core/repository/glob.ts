/**
 * Exclusion-glob matching for discovery (REQ-GIT-001, REQ-GIT-002).
 *
 * A small matcher rather than a dependency: the patterns are workspace-relative
 * directory excludes such as `**\/node_modules/**`, and REQ-SET-004 keeps the runtime
 * dependency tree empty anyway.
 */

const SPECIAL = /[.+^${}()|[\]\\]/g;

/**
 * `**` crosses separators, `*` and `?` do not. A trailing `/**` also matches the
 * directory itself, so `**\/node_modules/**` excludes `node_modules` and everything
 * under it — which is what a user means by it.
 */
export function globToRegExp(pattern: string): RegExp {
  let out = '';
  let i = 0;

  while (i < pattern.length) {
    const char = pattern[i] as string;

    if (char === '*') {
      const isDouble = pattern[i + 1] === '*';
      if (isDouble) {
        const followedBySlash = pattern[i + 2] === '/';
        if (followedBySlash) {
          out += '(?:[^/]*(?:/|$))*';
          i += 3;
        } else {
          out += '.*';
          i += 2;
        }
        continue;
      }
      out += '[^/]*';
      i += 1;
      continue;
    }

    if (char === '?') {
      out += '[^/]';
      i += 1;
      continue;
    }

    out += char.replace(SPECIAL, '\\$&');
    i += 1;
  }

  // A pattern ending in `/**` should also match the directory itself.
  if (pattern.endsWith('/**')) out = `${out}|${globToRegExp(pattern.slice(0, -3)).source.slice(1, -1)}`;

  return new RegExp(`^(?:${out})$`);
}

export class ExcludeMatcher {
  private readonly patterns: RegExp[];

  constructor(globs: readonly string[]) {
    this.patterns = globs.filter((g) => g.trim().length > 0).map(globToRegExp);
  }

  /** `path` is POSIX-separated and relative to the workspace folder. */
  matches(path: string): boolean {
    const normalised = path.replace(/\\/g, '/').replace(/^\.\//, '');
    return this.patterns.some((re) => re.test(normalised));
  }

  get empty(): boolean {
    return this.patterns.length === 0;
  }
}
