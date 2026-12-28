/**
 * Initialize Repository and Clone: the object format and the ref format (REQ-GIT-051).
 *
 * Measured on git 2.56, in a fixture HOME:
 * - what `git init` uses with no option comes from two variables, two settings and git's own defaults. Git 2.98 has more
 *   names for them, and Git 3.0 has other defaults, so an empty `git init` is asked and no list is kept here;
 * - git 2.98 calls the ref format the ref storage format: its help lists only `--ref-storage-format`, and it still takes
 *   the old option;
 * - `git init -h` (exit 129 on built 2.26.0 and 2.29.0, 0 on 2.56) lists `--object-format` from 2.29 (2.26.0
 *   lacks it) and `--ref-format` on 2.56 (2.29.0 lacks it), so the installed git is asked, not its version;
 * - `git clone` takes the remote's object format and ignores `GIT_DEFAULT_HASH`; `git ls-remote`
 *   prints ids of the remote's width, which is all the detection needs (an empty remote says nothing).
 */

import { isInsideRepository, isPlainOnWindows } from './containment';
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
  return { objectFormat: /--(?:\[no-\])?object-format\b/.test(help), refFormat: /--(?:\[no-\])?ref-(?:storage-)?format\b/.test(help) };
}

/** Makes an empty repository in the folder `at` with the defaults of git, and nothing from a template. */
export const PROBE_INIT = (at: string): string[] => ['init', '-q', '--template=', '--', at];
/** Asks that repository for its formats. A git that does not know an option prints the option. */
export const PROBE_FORMATS: readonly string[] = ['rev-parse', '--show-object-format', '--show-ref-format'];

/**
 * What git itself picks, from the output of `PROBE_FORMATS`. Empty for a format that git did not name: the picker
 * preselects nothing for it. A format that this extension does not know is kept as it is (REQ-GIT-052).
 */
export function preselected(formats: string): { object: string; ref: string } {
  const [object = '', ref = ''] = formats.split('\n').map((line) => (line.startsWith('--') ? '' : line.trim()));
  return { object, ref };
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
  // Without the user information, as git does: in an address with no path it would be in the name.
  const last = url.replace(/:\/\/[^/\s]*@/, '://').replace(/(?<![/\\])[/\\]+$/, '').split(/[/\\:]/).pop() ?? '';
  return last.replace(/\.git$/, '') || 'repository';
}

/** The names Windows keeps for devices, with any extension. */
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|conin\$|conout\$|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3])(?:\..*)?$/i;
/** What no name on Windows has, and the characters that show nothing or turn the text around. */
const NOT_IN_A_NAME = /[\u0000-\u001f\u007f<>"|?*\u200b-\u200f\u202a-\u202e\u2066-\u206f\ufeff]/;

/**
 * Whether a clone can go into a new folder of this name: one plain name on every system, and not one that gives the files
 * of the clone a meaning for the folder around it. In a `.git` the top-level files of a repository are the configuration
 * of the parent folder, and in a `.vscode` they are its settings and tasks.
 */
export function isCloneFolderName(name: string): boolean {
  return isInsideRepository(name, true) && isPlainOnWindows(name) && !/[\\/]/.test(name)
    && !NOT_IN_A_NAME.test(name) && !WINDOWS_DEVICE.test(name) && name.toLowerCase() !== '.vscode';
}

/**
 * Whether the name that an address gives is used without a question: a folder name for a clone that does not start with a dot.
 */
export function isPlainCloneName(name: string): boolean {
  return !name.startsWith('.') && isCloneFolderName(name);
}
