import { isWithin } from '../workspace/paths';

/**
 * The answer for `path`: that of the innermost folder of `answers` that holds it, undefined when none does. An answer is for
 * its folder and everything in it.
 */
export function answerFor(answers: ReadonlyMap<string, boolean>, path: string): boolean | undefined {
  let found: string | undefined;
  for (const folder of answers.keys()) if (isWithin(folder, path) && folder.length > (found?.length ?? -1)) found = folder;
  return found === undefined ? undefined : answers.get(found);
}
