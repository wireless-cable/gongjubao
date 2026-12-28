/**
 * Review mode: what a page says about a plan that only the
 * repository can tell — which of its steps' hooks exist, and a remote's URL. Read only when the plan
 * is shown on a page (`GitExecutor.reviewing`), so at level none a feature spawns what it did.
 */

import { access, constants } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { hooksFor } from '../core/review/hooks';
import type { PlanStep } from '../core/review/plan';
import type { GitExecutor } from '../git/executor';

/**
 * The hooks the steps may run that this repository has: a file in git's hooks folder
 * (`core.hooksPath` included, as `rev-parse --git-path hooks` resolves it) that git may execute.
 */
export async function planHooks(git: GitExecutor, root: string, steps: readonly Pick<PlanStep, 'argv'>[]): Promise<string[]> {
  if (!git.reviewing(root)) return [];
  const names = [...new Set(steps.flatMap((step) => hooksFor(step.argv)))];
  const folder = (await git.textOrNull(['rev-parse', '--git-path', 'hooks'], { cwd: root }))?.trim();
  if (!folder) return [];
  const base = isAbsolute(folder) ? folder : join(root, folder);
  const found = await Promise.all(names.map((name) => access(join(base, name), constants.X_OK).then(() => name, () => null)));
  return found.filter((name): name is string => name !== null);
}

/** A remote's URL for the page (redacted there); empty when no page is shown or it cannot be read. */
export async function remoteUrl(git: GitExecutor, root: string, remote: string): Promise<string> {
  if (!git.reviewing(root)) return '';
  return (await git.textOrNull(['remote', 'get-url', '--end-of-options', remote], { cwd: root }))?.trim() ?? '';
}
