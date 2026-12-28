/**
 * REQ-CMT-095: in review mode, a commit's hooks that run before it (pre-commit, prepare-commit-msg,
 * commit-msg) run on the page's Resume, and the person chooses Continue or Cancel with their outcome in view. Pure:
 * the commands, the wrapper hooks folder's scripts and the final commit's arguments; the host
 * (`src/review/commit-hooks.ts`) reads the repository and writes the files.
 *
 * Each hook runs exactly once, in git's order, with git's inputs, and none is skipped (measured on git 2.56, every hook
 * logging its argv, `GIT_INDEX_FILE`, `GIT_EDITOR`, cwd and `$0`):
 * - git runs pre-commit, then `prepare-commit-msg <COMMIT_EDITMSG> message`, then `commit-msg <COMMIT_EDITMSG>`, each
 *   with `GIT_INDEX_FILE` set to the index and `GIT_EDITOR=:`, the message already carrying `--signoff`'s trailer.
 *   Resume runs the same with `git hook run`, which also runs the hooks configured as `hook.<name>.event`;
 * - `commit --no-verify` would not do for the commit after: it skips pre-commit and commit-msg but still runs
 *   prepare-commit-msg, and a prepare hook that appends a line put it in the message twice;
 * - `-c hook.<event>.enabled=false` stops the configured hooks of an event. Before git 2.98 it does not stop a hook file in
 *   the hooks folder;
 * - so the commit after runs with `core.hooksPath` at a folder of one-line wrappers (`exec '<the hook>' "$@"`) for
 *   every other hook the repository has (post-commit, reference-transaction, post-index-change, post-rewrite…), and
 *   with the configured hooks of the events Resume ran off. Measured: each hook once, in order, with the same arguments and
 *   environment; `$0` is the hook's absolute path, so a hook that sources `$(dirname "$0")/…` (husky) still finds it.
 *   The commit reads its message from the file the hooks left (`--file=<COMMIT_EDITMSG>`), as git would.
 */

import { atLeast, type GitVersion } from '../git/pathspec';

/** The hooks that run before the commit is made, in git's order: the ones Resume runs. */
export const BEFORE_COMMIT = ['pre-commit', 'prepare-commit-msg', 'commit-msg'] as const;
export type BeforeCommitHook = (typeof BEFORE_COMMIT)[number];

/** `git hook run`, and its `--ignore-missing`, arrived in git 2.36; before it the commit runs its hooks as it always did. */
export const HOOK_RUN_SINCE = { major: 2, minor: 36 } as const;

export const hookRunSupported = (version: GitVersion | null): boolean => atLeast(version, HOOK_RUN_SINCE);

/** The command Resume runs for one hook, with the arguments git gives it. */
export function hookRunArgs(hook: BeforeCommitHook, messageFile: string): string[] {
  const args = hook === 'prepare-commit-msg' ? [messageFile, 'message'] : hook === 'commit-msg' ? [messageFile] : [];
  return ['hook', 'run', '--ignore-missing', hook, ...(args.length > 0 ? ['--', ...args] : [])];
}

/** The environment git gives these hooks: the index the commit records, and no editor. */
export const hookEnvironment = (indexFile: string): Record<string, string> => ({ GIT_INDEX_FILE: indexFile, GIT_EDITOR: ':' });

/** A hook file of the hooks folder that git runs: not a `.sample`, not one Resume ran (the caller keeps files only). */
export const wrapped = (names: readonly string[]): string[] =>
  names.filter((name) => !name.endsWith('.sample') && !(BEFORE_COMMIT as readonly string[]).includes(name)).sort();

const quoted = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/**
 * A wrapper that runs `target` as git would have: same arguments, input and environment, `$0` its own path. The
 * commit's `-c` overrides reach a hook through `GIT_CONFIG_PARAMETERS`, so a git run inside one (a post-commit
 * hook's) would see the wrappers as its hooks folder: the wrapper puts back what the commit was started with
 * (`inherited`, none when undefined). The commit's own argv carries no `-c` of the user's (hooksfix).
 * ponytail: it restores only the host's `GIT_CONFIG_PARAMETERS`, so a `-c` added to the commit argv later would not
 * reach the hooks either; such a `-c` would have to be added to `inherited` here.
 */
export function wrapperScript(target: string, inherited?: string): string {
  const parameters = inherited === undefined ? 'unset GIT_CONFIG_PARAMETERS' : ['GIT_CONFIG_PARAMETERS=' + quoted(inherited), 'export GIT_CONFIG_PARAMETERS'].join('; ');
  return `#!/bin/sh\n${parameters}\nexec ${quoted(target)} "$@"\n`;
}

/**
 * The commit after Resume: the wrappers' folder as the hooks folder, the configured hooks of the events Resume ran
 * off, and the message read from the file the hooks left instead of from the input.
 */
export function gatedCommitArgs(commitArgs: readonly string[], hooksFolder: string, messageFile: string, ran: readonly BeforeCommitHook[]): string[] {
  return [
    '-c', `core.hooksPath=${hooksFolder}`,
    ...ran.flatMap((hook) => ['-c', `hook.${hook}.enabled=false`]),
    ...commitArgs.map((arg) => (arg === '--file=-' ? `--file=${messageFile}` : arg)).filter((arg) => arg !== '--signoff'),
  ];
}
