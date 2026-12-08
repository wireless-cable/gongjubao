/**
 * The default arrangement's decisions, without a workbench (REQ-TW-018).
 *
 * The adapter half — the commands that open and reset the container — is `src/layout.ts`,
 * which imports `vscode` and therefore cannot be loaded by tier 1 (REQ-TST-001). Everything
 * here is a rule, so it lives where a unit test can reach it.
 */

/** Where the "this profile has been arranged" flag is kept in `globalState`. */
export const ARRANGED_KEY = 'gongjubao.layout.arranged';

/**
 * The container id VS Code derives from `contributes.viewsContainers.panel`.
 *
 * Read out of a running host with `getCommands(true)`, not guessed. The first version of
 * the opener appended `.focus` to it — which is the pattern for a *view*; a container has
 * no such command — so it silently opened nothing and the panel stayed empty.
 */
export const GIT_CONTAINER = 'workbench.view.extension.gongjubao-git';

/**
 * Whether the default arrangement should be applied now.
 *
 * REQ-TW-018's second half is as binding as its first: a user who moves a view keeps it
 * moved, so this is true exactly once per profile. Anything other than a clean `true` is
 * read as "not yet" — `globalState` is JSON on disk and can come back as anything, and a
 * stray value that meant "already done" would leave a profile no one could ever arrange.
 */
export function shouldArrange(flag: unknown): boolean {
  return flag !== true;
}
