/**
 * The one path space every surface addresses files in (REQ-GIT-030).
 *
 * Paths are workspace-relative and POSIX-separated, so `app/vendor/sdk/client.ts` is
 * that string everywhere — displayed, copied, compared, sent to a command — and never
 * `client.ts` carrying an implicit repository prefix.
 */

/**
 * Normalise a path for comparison: POSIX separators, no trailing slash, no `./`, and `.` and
 * `..` segments collapsed. Without the last, `/w/app/../other/x` was a path inside
 * `/w/app` to everything that compares paths. A `..` with nothing left to climb out of stays,
 * so a relative path that leaves its base still says so; an absolute one stops at the root.
 */
export function normalisePath(path: string): string {
  // Each step only when its character is there: the resolver normalises once per changed file
  // on every refresh, and three unconditional regex passes were most of its cost.
  const posix = path.includes('\\') ? path.replace(/\\/g, '/') : path;
  const trimmed = posix.endsWith('/') ? posix.replace(/\/+$/, '') : posix;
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
export function comparablePath(path: string, caseSensitive: boolean): string {
  const normalised = normalisePath(path);
  return caseSensitive ? normalised : normalised.toLowerCase();
}

/**
 * Whether `child` is `parent` or lies beneath it.
 *
 * The segment boundary matters: `app-legacy/x` is not inside `app`, though it shares the
 * prefix. Getting this wrong attributes files to the wrong repository.
 */
export function contains(parent: string, child: string, caseSensitive = true): boolean {
  const p = comparablePath(parent, caseSensitive);
  const c = comparablePath(child, caseSensitive);
  // The workspace root contains everything in it — and nothing that climbs out of it.
  if (p === '') return !leavesBase(c);
  if (c === p) return true;
  return c.startsWith(`${p}/`);
}

/**
 * Whether the absolute file-system path `child` is `parent` or lies beneath it, in either separator.
 * A Windows path (a drive or UNC root) compares without case, as NTFS names do; a POSIX path with case.
 * A `${parent}/` prefix test never matched `C:\…` paths, so every path on Windows was outside.
 */
export function isWithin(parent: string, child: string): boolean {
  return contains(parent, child, !/^([A-Za-z]:|[\\/]{2})/.test(parent));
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

