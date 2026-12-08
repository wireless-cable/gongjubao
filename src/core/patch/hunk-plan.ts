/**
 * Apply/Revert This Hunk's decision, apart from the editor (REQ-DIF-043).
 *
 * The caret is read **where the command was invoked**, before git runs: read after the awaited
 * `git diff`, it was wherever it had moved by then — VS Code's diff editor moves it to the first
 * change once its own diff finishes, which under load lands after the user (or a test) put it
 * somewhere. And a `git diff` that failed is said to have failed, with its exit code, rather
 * than read as an empty diff and answered "no change under the cursor".
 */

import { hunkPatchFor } from './build';

export type HunkPlan =
  | { readonly kind: 'patch'; readonly patch: string }
  | { readonly kind: 'none' }
  | { readonly kind: 'git-failed'; readonly exitCode: number; readonly stderr: string };

export interface DiffResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * @param ranges read once, now, before `diff` is awaited: 1-based, inclusive.
 * @param side which side's numbering the ranges use (the left pane is `old`).
 */
export async function planHunk(
  path: string,
  ranges: () => ReadonlyArray<{ start: number; end: number }>,
  side: 'new' | 'old',
  diff: () => Promise<DiffResult>,
): Promise<HunkPlan> {
  const invoked = ranges();
  const result = await diff();
  if (result.exitCode !== 0) return { kind: 'git-failed', exitCode: result.exitCode, stderr: result.stderr };
  const patch = hunkPatchFor(result.stdout, path, invoked, side);
  return patch === null ? { kind: 'none' } : { kind: 'patch', patch };
}
