import { message, type Message } from '../l10n/message';
import { hiddenExcludes } from '../changes/hidden';

/**
 * Stash from a row of the Changes tree, and Stash All from its title bar (REQ-CMT-083).
 *
 * A row stashes its own files: `git stash push -- :(literal)<path>…`, after `--` so a name that
 * looks like an option stays a path, and `:(literal)` because `stash push` is the one command
 * that runs without `GIT_LITERAL_PATHSPECS` (`pathspecEnvFor`): a file named `star*.txt` would
 * otherwise also stash `starX.txt`. A repository row and Stash All give no paths and stash the
 * whole repository. Kept apart from `stashPushArgs` (REQ-SHV-001's dialog), which has no paths.
 */
export function stashPathsArgs(options: { message: string; paths: readonly string[]; includeUntracked?: boolean; exclude?: readonly string[] }): string[] {
  const args = ['stash', 'push'];
  if (options.includeUntracked) args.push('--include-untracked');
  args.push('-m', options.message);
  // REQ-CMT-082: Stash All leaves the hidden paths out.
  const specs = [...options.paths.map((path) => `:(literal)${path}`), ...hiddenExcludes(options.exclude ?? [])];
  if (specs.length > 0) args.push('--', ...specs);
  return args;
}

/** What a row's stash says: the file, or how many files from which folder or repository, and the entry. */
export function stashedRow(what: { file: string } | { count: number; place: string }, ref: string): Message {
  return 'file' in what
    ? message('Stashed {0} as {1}.', what.file, ref)
    : message('Stashed {0} {0,choice,1#file|2#files} from {1} as {2}.', what.count, what.place, ref);
}

/** What Stash All says: each repository's changes are that repository's newest stash. */
export function stashedAll(repositories: readonly string[]): Message {
  return repositories.length === 1
    ? message('Stashed the changes of {0} as {1}.', repositories[0] as string, 'stash@{0}')
    : message('Stashed the changes of {0} repositories, each as {1}: {2}.', repositories.length, 'stash@{0}', repositories.join(', '));
}

/**
 * The message a row's stash and Stash All take when none is typed: `<branch>: stashed at YYYY-MM-DD HH:MM`
 * in local time (REQ-CMT-083), or `Stashed at …` on a detached HEAD. REQ-SHV-002's
 * Stash Silently keeps its UTC `silentMessage`.
 */
export function localStashMessage(branch: string | null, when: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp = `${when.getFullYear()}-${two(when.getMonth() + 1)}-${two(when.getDate())} ${two(when.getHours())}:${two(when.getMinutes())}`;
  return branch === null ? `Stashed at ${stamp}` : `${branch}: stashed at ${stamp}`;
}

/** Stash All's choice, with the git option it adds named (REQ-CMT-083, as REQ-APL-041 does for the rebase). */
export const UNTRACKED_CHOICE = { label: message('Include untracked files'), description: '--include-untracked' } as const;
export const TRACKED_CHOICE = { label: message('Tracked files only'), description: '' } as const;
