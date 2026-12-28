import { join } from 'node:path';

/**
 * REQ-TST-065: a run that says it uses the upcoming git (`GONGJUBAO_GIT_NEXT`, tools/git-next.mjs) uses it in the extension
 * and in the tests. A PATH that got lost on the way would give the results of the git of the system under the name of the
 * other one. `used` is the path of the git that each of them found; throws with the first that is another git.
 */
export function mustUseUpcomingGit(prefix: string | undefined, used: () => Readonly<Record<string, string>>): void {
  if (!prefix || prefix === 'system') return;
  for (const [who, path] of Object.entries(used())) {
    if (path !== join(prefix, 'bin', 'git')) throw new Error(`REQ-TST-065: ${who} must run the upcoming git in ${prefix}, not ${path}`);
  }
}
