/**
 * Settings that were merged or reshaped, and what a user's value of the old keys means for the new one.
 *
 * The old keys are no longer declared, but VS Code still returns what a settings file holds for them. While the user
 * has set no value of the new key, `readMigrated` (`src/settings.ts`) asks the function here; `undefined` means the
 * old keys say nothing and the new key's default stands. Nothing is written: a settings file keeps its old keys, which
 * VS Code greys out as unknown, and setting the new key ends the fallback.
 */

/** A no longer declared key's value as the settings files hold it, `undefined` when none does. */
export type OldValue = (key: string) => unknown;

/**
 * An old `autoFetch.enabled: false` in the user or the
 * workspace settings (`leftovers` in `src/settings.ts`) keeps auto-fetch off until it is removed, an interval
 * or not. `intervalSeconds` existed beside it, so a user with both fetched never before the merge.
 */
export const autoFetchSwitchedOff = (values: readonly unknown[]): boolean => values.includes(false);

/** Each surface's own old switch, the Log's `log.preferCommitDate` and Blame's `blame.useCommitterTime`. */
export const preferCommitDate = (oldKey: 'log.preferCommitDate' | 'blame.useCommitterTime') => (old: OldValue): boolean | undefined => {
  const value = old(oldKey);
  return typeof value === 'boolean' ? value : undefined;
};

/** Across files (`-C`) includes within the file (`-M`), as the two switches did together. */
export const blameDetectMoves = (old: OldValue): 'off' | 'withinFile' | 'acrossFiles' | undefined => {
  if (old('blame.detectMovementsAcrossFiles') === true) return 'acrossFiles';
  if (old('blame.detectMovementsWithinFile') === true) return 'withinFile';
  return undefined;
};

/** `blame.currentLine: true` (the caret line's note, which was drawn beside the column) is now `currentLine`, the caret line only. */
export const blamePresentation = (old: OldValue): 'currentLine' | undefined =>
  (old('blame.currentLine') === true ? 'currentLine' : undefined);

/**
 * The two push-dialog booleans as `shouldReviewPush` applied them, "only for protected" winning
 * over "always" (unset ones at their defaults, `true` and `false`).
 */
export const pushDialog = (old: OldValue): 'protectedOnly' | 'never' | undefined => {
  if (old('showPushDialogOnlyForProtected') === true) return 'protectedOnly';
  if (old('showPushDialogForCommitAndPush') === false) return 'never';
  return undefined;
};
