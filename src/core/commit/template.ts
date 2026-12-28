import { containedPath } from '../git/containment';

/**
 * Where `commit.template` may point (REQ-CMT-041; REQ-ARC-041).
 *
 * A template the *repository* sets names any file it likes, and its contents land in the
 * commit box, in `workspaceState`, and in the commit if the user proceeds — a `.git/config`
 * in a copied or unpacked folder pointing at `~/.aws/credentials` is a one-line file read.
 * One the user set in their own configuration is their own business and is honoured as is, unless it is relative: git
 * resolves that against the working tree, so the file it names is the repository's.
 *
 * The two are told apart by git's **scope**, not by the origin path: `--show-origin` prints
 * the local file relative to the working tree (`file:.git/config`, measured on git 2.56), so a
 * check against an absolute `gitDir` never matched and the guard this replaces had never
 * fired. `system` and `global` are the user's; `local`, `worktree`, `command` and anything
 * git adds later are the repository's, and an `[include]` inherits the scope of the file that
 * included it.
 *
 * `--type=path`, so that git expands `~/`: as text it would name a folder `~` in the working tree.
 */
export const TEMPLATE_QUERY: readonly string[] = ['config', '--type=path', '--show-scope', '--show-origin', '--get', 'commit.template'];

const USER_SCOPES: readonly string[] = ['system', 'global'];

/** Absolute on either platform: `/x`, `\x` or `C:\x`. */
const ABSOLUTE = /^(?:[a-zA-Z]:)?[\\/]/;

/** `<scope>\tfile:<origin>\t<value>`, as `TEMPLATE_QUERY` prints it; null when there is none. */
export function parseScopedValue(out: string): { scope: string; value: string } | null {
  const [scope = '', , ...rest] = out.trim().split('\t');
  const value = rest.join('\t').trim();
  return scope === '' || value === '' ? null : { scope, value };
}

type TemplateSource =
  /** The user's own setting, an absolute path. */
  | { readonly kind: 'user'; readonly path: string }
  /** A file of the repository, and inside it as a path; the adapter still checks symlinks on disk. */
  | { readonly kind: 'repository'; readonly relative: string }
  | { readonly kind: 'refused' };

export function templateSource(scope: string, value: string): TemplateSource {
  if (ABSOLUTE.test(value)) return USER_SCOPES.includes(scope) ? { kind: 'user', path: value } : { kind: 'refused' };
  const relative = containedPath(value);
  return relative ? { kind: 'repository', relative } : { kind: 'refused' };
}

/**
 * Why `TEMPLATE_QUERY` failed: `unset` is the ordinary answer (exit 1, nothing to read);
 * `unsupported` is a git before 2.26, which has no `--show-scope` and exits 129 naming the
 * option — REQ-CI-003 asks that a feature an old git cannot carry is disabled with a stated
 * reason, so the adapter says so rather than reading nothing silently.
 */
export function templateQueryFailure(exitCode: number | null, stderr: string): 'unset' | 'unsupported' {
  return exitCode === 129 || /unknown option/i.test(stderr) ? 'unsupported' : 'unset';
}

export const TEMPLATE_UNSUPPORTED =
  'commit.template ignored: this git is older than 2.26 and cannot report which configuration scope set it.';
