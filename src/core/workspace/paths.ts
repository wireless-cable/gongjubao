/**
 * The one path space every surface addresses files in (REQ-GIT-030).
 *
 * Paths are workspace-relative and POSIX-separated, so `app/vendor/sdk/client.ts` is
 * that string everywhere — displayed, copied, compared, sent to a command — and never
 * `client.ts` carrying an implicit repository prefix.
 */

/** Whether `\` separates the parts of a path here. A webview has no `process`; the paths it gets are the host's. */
const WINDOWS = (globalThis as { process?: { platform?: string } }).process?.platform === 'win32';

/**
 * `path` with `/` between its parts. Only Windows has `\` as a separator: elsewhere it is a character of a name, and
 * `a\b.txt` read as `a/b.txt` is another file.
 */
export function withSlashes(path: string, windows = WINDOWS): string {
  return windows && path.includes('\\') ? path.replace(/\\/g, '/') : path;
}

/**
 * `path` without the slashes at its end. The lookbehind lets a match start only at the first slash of a run: `/\/+$/`
 * starts again at each one, and a path of 100 000 slashes and one more character took seconds.
 */
export const withoutEndSlashes = (path: string): string => path.replace(/(?<!\/)\/+$/, '');

/** The same for an absolute path, which says by itself that it is one of Windows: it starts with a drive or a UNC root. */
export const rootWithSlashes = (path: string): string => withSlashes(path, hasWindowsRoot(path) || WINDOWS);
const hasWindowsRoot = (path: string) => /^([A-Za-z]:|[\\/]{2})/.test(path);

/**
 * Whether `path` is absolute on `platform`: a drive or UNC path on Windows, a leading `/` elsewhere. `C:git` and `\git`
 * are not: Windows reads them from the current folder and from the current drive.
 */
export function isAbsoluteOn(path: string, platform: string): boolean {
  return platform === 'win32' ? /^(?:[A-Za-z]:[\\/]|[\\/]{2})/.test(path) : path.startsWith('/');
}

/**
 * Normalise a path for comparison: POSIX separators, no trailing slash, no `./`, and `.` and
 * `..` segments collapsed. Without the last, `/w/app/../other/x` was a path inside
 * `/w/app` to everything that compares paths. A `..` with nothing left to climb out of stays,
 * so a relative path that leaves its base still says so; an absolute one stops at the root.
 */
export function normalisePath(path: string, windows = WINDOWS): string {
  // Each step only when its character is there: the resolver normalises once per changed file
  // on every refresh, and three unconditional regex passes were most of its cost.
  const posix = withSlashes(path, windows);
  const trimmed = posix.endsWith('/') ? withoutEndSlashes(posix) : posix;
  const plain = trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
  // A dot segment starts the path or follows a slash; `src/.eslintrc` takes the slow path too.
  if (!plain.startsWith('.') && !plain.includes('/.')) return plain;
  const out: string[] = [];
  for (const segment of plain.split('/')) {
    if (segment === '.') continue;
    if (segment === '..') {
      const last = out.at(-1);
      if (last !== undefined && last !== '..' && last !== '') {
        out.pop();
        continue;
      }
      if (last === '' && out.length === 1) continue; // `/..` is `/`
    }
    out.push(segment);
  }
  // `/x/..` gives '', as `/` itself does once its trailing slash is trimmed.
  return out.join('/');
}

/** Whether a normalised relative path climbs out of its base. */
export function leavesBase(normalised: string): boolean {
  return normalised === '..' || normalised.startsWith('../');
}

/** Case-insensitive on the platforms whose filesystems are. */
export function comparablePath(path: string, caseSensitive: boolean, windows = WINDOWS): string {
  const normalised = normalisePath(path, windows);
  return caseSensitive ? normalised : normalised.toLowerCase();
}

/**
 * Whether `child` is `parent` or lies beneath it.
 *
 * The segment boundary matters: `app-legacy/x` is not inside `app`, though it shares the
 * prefix. Getting this wrong attributes files to the wrong repository.
 */
export function contains(parent: string, child: string, caseSensitive = true, windows = WINDOWS): boolean {
  const p = comparablePath(parent, caseSensitive, windows);
  const c = comparablePath(child, caseSensitive, windows);
  // The workspace root contains everything in it — and nothing that climbs out of it.
  if (p === '') return !leavesBase(c);
  if (c === p) return true;
  return c.startsWith(`${p}/`);
}

/**
 * Whether the absolute file-system path `child` is `parent` or lies beneath it.
 * A Windows path (a drive or UNC root) compares in either separator and without case, as NTFS names do; a POSIX path as it is.
 * A `${parent}/` prefix test never matched `C:\…` paths, so every path on Windows was outside.
 */
export function isWithin(parent: string, child: string): boolean {
  const windows = hasWindowsRoot(parent);
  return contains(parent, child, !windows, windows);
}

/** `relativeTo('app', 'app/src/main.ts')` → `src/main.ts`. */
export function relativeTo(base: string, path: string, caseSensitive = true): string | null {
  if (!contains(base, path, caseSensitive)) return null;
  const b = normalisePath(base);
  const p = normalisePath(path);
  if (b === '') return p;
  if (b === (caseSensitive ? p : p.toLowerCase())) return '';
  return p.slice(b.length + 1);
}

/** Depth in segments, used to rank nesting: `app/vendor/sdk` is deeper than `app`. */
export function depth(path: string): number {
  const normalised = normalisePath(path);
  return normalised === '' ? 0 : normalised.split('/').length;
}


/**
 * The first segment of the paths of each workspace folder, by the folders' names, when several are open. One for each
 * folder: two folders with one name would share their paths, and an action on a file of one would act on the other's.
 * A name can be any text (`name` in the workspace file), and it is one segment here.
 */
export function folderPrefixes(names: readonly string[], caseSensitive: boolean): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    const segment = name.replace(/[\\/]/g, '_').replace(/^\.{0,2}$/, '_$&');
    for (let count = 1; ; count += 1) {
      const prefix = count === 1 ? segment : `${segment} (${count})`;
      const key = comparablePath(prefix, caseSensitive);
      if (used.has(key)) continue;
      used.add(key);
      return prefix;
    }
  });
}
