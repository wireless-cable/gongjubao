/**
 * REQ-CMT-095: a reviewed commit's hooks on the page's Resume, the host's half (`core/review/commit-hooks`
 * for the reasons and the commands). Only when the page is shown, git is 2.36 or later, and the repository's hooks folder
 * has pre-commit, prepare-commit-msg or commit-msg; otherwise null, and the commit runs its hooks as it always did.
 */

import { mkdtemp, readFile, readdir, rm, stat, writeFile, access, constants } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseVersion } from '../core/git/pathspec';
import { BEFORE_COMMIT, gatedCommitArgs, hookEnvironment, hookRunArgs, hookRunSupported, wrapped, wrapperScript } from '../core/review/commit-hooks';
import type { Plan, PlanStep } from '../core/review/plan';
import type { GitExecutor } from '../git/executor';
import { message as phrase } from '../core/l10n/message';

export interface CommitHookGate {
  /** The hooks' steps, before the commit's. */
  readonly steps: PlanStep[];
  /** The commit's arguments: the message from the file the hooks left. */
  readonly commitArgs: string[];
  readonly hookGate: NonNullable<Plan['hookGate']>;
  /** Whether Resume ran every hook and none failed: the commit runs only then. */
  passed(): boolean;
  /** Removes the wrappers' folder: after the commit, whatever its outcome, and on a cancel. */
  dispose(): Promise<void>;
}

/**
 * `found`: the hooks the page lists (`planHooks`). When any of the three has a hook file, Resume runs all three events
 * (`git hook run --ignore-missing`, which runs an event's configured hooks too) and the commit has all three off: a
 * hook configured only as `hook.<name>.event` for an event without a file would otherwise run at the commit, after
 * the page's commit-msg (hooksfix). ponytail: configured hooks alone, with no hook file, do not open the step; their
 * events run at the commit as git runs them. Read `git hook list <event>` to add them.
 */
export async function commitHookGate(
  git: GitExecutor, root: string, found: readonly string[], commitArgs: readonly string[], message: string, signoff: boolean,
): Promise<CommitHookGate | null> {
  const hooks = BEFORE_COMMIT.some((hook) => found.includes(hook)) ? [...BEFORE_COMMIT] : [];
  if (!git.reviewing(root) || hooks.length === 0 || !commitArgs.includes('--file=-')) return null;
  if (!hookRunSupported(parseVersion(await git.text(['--version'], { cwd: root })))) return null;
  const paths = (await git.textOrNull(['rev-parse', '--path-format=absolute', '--git-path', 'COMMIT_EDITMSG', '--git-path', 'index', '--git-path', 'hooks'], { cwd: root }))
    ?.trim().split('\n');
  if (paths?.length !== 3) return null;
  const [messageFile, indexFile, hooksFolder] = paths as [string, string, string];
  const wrappers = await mkdtemp(join(tmpdir(), 'gongjubao-hooks-'));
  const env = hookEnvironment(indexFile);
  // All three events, in git's order; `git hook run` also runs their configured hooks.
  const steps: PlanStep[] = hooks.map((hook) => ({
    title: phrase('Run the {0} hook', hook), executable: 'git', argv: hookRunArgs(hook, messageFile), cwd: root, env, network: false,
    mayBeFollowedBy: [{ when: phrase('the hook fails'), then: 'stops' as const }],
  }));
  let passed = false;
  return {
    steps,
    commitArgs: gatedCommitArgs(commitArgs, wrappers, messageFile, hooks),
    hookGate: {
      count: steps.length,
      async prepare() {
        // git's message file as git writes it before the hooks (measured): the message with its blank lines and
        // trailing spaces cleaned and a final newline, comments kept (`git stripspace`), and `--signoff`'s trailer.
        const cleaned = await git.text(['stripspace'], { cwd: root, stdin: message });
        await writeFile(messageFile, signoff ? await signedOff(git, root, cleaned) : cleaned);
        const base = isAbsolute(hooksFolder) ? hooksFolder : join(root, hooksFolder);
        const names = await readdir(base).catch(() => [] as string[]);
        for (const name of wrapped(names)) {
          const target = join(base, name);
          // A file git would run: executable, and not a folder (a folder named like a hook is no hook to git).
          const file = await stat(target).then((each) => each.isFile(), () => false);
          if (file && await access(target, constants.X_OK).then(() => true, () => false)) {
            await writeFile(join(wrappers, name), wrapperScript(target, process.env.GIT_CONFIG_PARAMETERS), { mode: 0o755 });
          }
        }
      },
      async message() {
        return readFile(messageFile, 'utf8').catch(() => null);
      },
      settled(value: boolean) { passed = value; },
    },
    passed: () => passed,
    dispose: () => rm(wrappers, { recursive: true, force: true }),
  };
}

/** The message with the committer's `Signed-off-by:` trailer, added as `commit --signoff` adds it (never twice in a row). */
async function signedOff(git: GitExecutor, root: string, message: string): Promise<string> {
  const ident = (await git.text(['var', 'GIT_COMMITTER_IDENT'], { cwd: root })).replace(/>.*$/s, '>');
  return git.text(['interpret-trailers', '--if-exists', 'addIfDifferentNeighbor', '--trailer', `Signed-off-by: ${ident}`], { cwd: root, stdin: message });
}
