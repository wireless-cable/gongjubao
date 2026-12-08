/**
 * Initialize Repository and Clone: the object format and the ref format (REQ-GIT-051).
 *
 * Measured on git 2.56, in a fixture HOME:
 * - what `git init` uses with no option: `GIT_DEFAULT_HASH` / `GIT_DEFAULT_REF_FORMAT` if set, else
 *   `init.defaultObjectFormat` / `init.defaultRefFormat`, else `sha1` / `files`;
 * - `git init -h` (exit 129 on built 2.26.0 and 2.29.0, 0 on 2.56) lists `--object-format` from 2.29 (2.26.0
 *   lacks it) and `--ref-format` on 2.56 (2.29.0 lacks it), so the installed git is asked, not its version;
 * - `git clone` takes the remote's object format and ignores `GIT_DEFAULT_HASH`; `git ls-remote`
 *   prints ids of the remote's width, which is all the detection needs (an empty remote says nothing).
 */

import { FULL_OID, type ObjectFormat } from './object-id';

export const OBJECT_FORMATS: readonly ObjectFormat[] = ['sha1', 'sha256'];
export const REF_FORMATS: readonly string[] = ['files', 'reftable'];

export interface FormatSupport {
  /** `git init --object-format=` is known to the installed git. */
  readonly objectFormat: boolean;
  /** `--ref-format=` is known to the installed git's `init` (or `clone`, for that help). */
  readonly refFormat: boolean;
}

/** Which options the help text of `git init -h` or `git clone -h` (exit 129, on stdout) lists. */
export function formatSupport(help: string): FormatSupport {
  // git 2.56 writes the option lines as `--[no-]object-format`.
  return { objectFormat: /--(?:\[no-\])?object-format\b/.test(help), refFormat: /--(?:\[no-\])?ref-format\b/.test(help) };
}

/**
 * What git itself would pick: the environment over the config over git's own default. A value git
 * does not know is kept as it is (REQ-GIT-052); the picker simply preselects nothing for it.
 */
export function preselected(
  env: Readonly<Record<string, string | undefined>>,
  config: { readonly object: string | null; readonly ref: string | null },
): { object: string; ref: string } {
  return {
    object: env.GIT_DEFAULT_HASH || config.object || 'sha1',
    ref: env.GIT_DEFAULT_REF_FORMAT || config.ref || 'files',
  };
}

/** `git config --show-scope --get-all <key>`: what `git init` reads for an `init.*` default. */
export function initDefaultArgs(key: string): string[] {
  return ['config', '--show-scope', '--get-all', key];
}

/**
 * The value `git init` would use from `initDefaultArgs` output (`<scope>\t<value>` lines): the last one
 * set, leaving out a repository's own `local` and `worktree` scopes, which `git init` does not read
 * (measured on git 2.56 for an enclosing repository's local config). Null when none is left.
 */
export function initDefaultFrom(stdout: string): string | null {
  const values = stdout.split('\n')
    .map((line) => line.split('\t'))
    .filter(([scope, value]) => value !== undefined && scope !== 'local' && scope !== 'worktree')
    .map(([, ...value]) => value.join('\t'));
  return values.at(-1) || null;
}

export function initArgs(directory: string, formats: { object?: string; ref?: string }): string[] {
  return [
    'init',
    ...(formats.object ? [`--object-format=${formats.object}`] : []),
    ...(formats.ref ? [`--ref-format=${formats.ref}`] : []),
    '--', directory,
  ];
}

export function cloneArgs(url: string, directory: string, ref?: string): string[] {
  return ['clone', ...(ref ? [`--ref-format=${ref}`] : []), '--', url, directory];
}

/** The remote's object format from `git ls-remote` output, or null when it lists no ref. */
export function remoteObjectFormat(lsRemote: string): ObjectFormat | null {
  const id = lsRemote.split('\n', 1)[0]?.split('\t', 1)[0] ?? '';
  if (!FULL_OID.test(id)) return null;
  return id.length === 64 ? 'sha256' : 'sha1';
}

/**
 * The URL `ls-remote` is given from a neutral directory: a relative
 * local path is prefixed with the folder the clone goes into, where `git clone` resolves it; a URL
 * with a scheme or transport (`https://`, `ext::`), an scp-like `host:path` and an absolute path are
 * left as they are. Joined, not normalised: `git clone ../r` from a symlinked folder reaches the `..`
 * of the link's target, as the system resolves it, where `path.resolve` dropped the link lexically
 * and read another repository (measured, git 2.56).
 */
export function lsRemoteTarget(url: string, parent: string, isAbsolute: (path: string) => boolean, sep: string): string {
  if (isAbsolute(url) || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(url) || /^[^/\\]+:/.test(url)) return url;
  return parent.endsWith(sep) ? parent + url : parent + sep + url;
}

/** The `fd::` transport talks to file descriptors this process never opened. */
export function refusedTransport(url: string): boolean {
  return /^fd::/i.test(url);
}

/** The folder a clone of `url` lands in when none is named, as git names it (`repo.git` → `repo`). */
export function cloneFolderName(url: string): string {
  const last = url.replace(/[/\\]+$/, '').split(/[/\\:]/).pop() ?? '';
  return last.replace(/\.git$/, '') || 'repository';
}
