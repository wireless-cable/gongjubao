/**
 * Diff options (REQ-DIF-020, REQ-DIF-021, REQ-DIF-022).
 *
 * The enums are transcribed from the specification's verified table rather
 * than invented.
 */

/** The specification's `Ignore Changes` group: `option.ignore.policy.group.name`. */
export const IGNORE_POLICIES = ['none', 'trim', 'whitespace', 'whitespaceAndEmptyLines'] as const;
type IgnorePolicy = (typeof IGNORE_POLICIES)[number];

export const IGNORE_POLICY_LABELS: Readonly<Record<IgnorePolicy, string>> = {
  none: 'Do not ignore',
  trim: 'Trim whitespaces',
  whitespace: 'Ignore whitespaces',
  whitespaceAndEmptyLines: 'Ignore whitespaces and empty lines',
};

/**
 * The git flags for a policy.
 *
 * REQ-DIF-020 is emphatic that these change **the content of the comparison, not merely
 * its rendering** — so they go to git, and a hunk git does not report is a hunk the user
 * never sees. Rendering-only whitespace hiding would still count the file as changed,
 * which is the opposite of what "a reindentation-only commit shows no changed hunks" asks
 * for.
 *
 * Each flag was measured on git 2.55 against one file edited to add leading spaces, an
 * internal tab, and a blank line — `git diff --numstat` reporting added/removed lines:
 *
 *   (no flag)                  3  2
 *   -b                         2  1
 *   -w                         1  0
 *   -w --ignore-blank-lines    (no change reported at all)
 *
 * They are genuinely four different answers, which is why the requirement names four
 * policies rather than a boolean.
 *
 * `--ignore-space-at-eol` is deliberately **not** used for `trim`, though its name is the
 * closer match: measured on the same file it reported 3/2, identical to no flag at all,
 * because it ignores only trailing whitespace and the specification's `Trim whitespaces` trims both
 * ends. `-b` is the flag that behaves as the label promises.
 */
export function ignorePolicyArgs(policy: IgnorePolicy): string[] {
  switch (policy) {
    case 'none': return [];
    case 'trim': return ['-b'];
    case 'whitespace': return ['-w'];
    case 'whitespaceAndEmptyLines': return ['-w', '--ignore-blank-lines'];
  }
}

export function isIgnorePolicy(value: unknown): value is IgnorePolicy {
  return typeof value === 'string' && (IGNORE_POLICIES as readonly string[]).includes(value);
}

/**
 * REQ-DIF-021: the policy is remembered per surface.
 *
 * Three surfaces, because the useful default genuinely differs: reviewing a commit you
 * usually want to see everything, while reading blame you almost never want a reformat
 * commit in the way.
 *
 * Kept in workspace state rather than as three more settings. A surface's current policy
 * is a view state the user flips from a menu while reading, not a preference they would
 * write in a dotfile — and `diff.ignorePolicy` already exists as the default all three
 * start from.
 */
export const DIFF_SURFACES = ['log', 'commit', 'blame'] as const;
type DiffSurface = (typeof DIFF_SURFACES)[number];

export function surfaceStateKey(surface: DiffSurface): string {
  return `gongjubao.diff.ignorePolicy.${surface}`;
}

/** A surface's policy: what was picked for it, else `diff.ignorePolicy`, else none. */
export function policyFor(stored: unknown, configured: unknown): IgnorePolicy {
  if (isIgnorePolicy(stored)) return stored;
  return isIgnorePolicy(configured) ? configured : 'none';
}
// The five labels are the setting's `enumDescriptions` (package.nls.json), where the Settings
// editor shows them; no view does within-line highlighting yet (REQ-DIF-057 is not built).

/**
 * REQ-DIF-031's pane titles, used by both surfaces that show three versions. The reference implementation's
 * *Your version* / *Changes from server* became Yours / Theirs (DESIGN.md D1).
 */
export const PANE_TITLES = {
  ours: 'Yours',
  base: 'Base version',
  theirs: 'Theirs',
  result: 'Result',
} as const;

export type PaneRole = keyof typeof PANE_TITLES;

/** The merge tool's column headings, which name the branch: `Yours ({0})` / `Theirs ({0})`. */
export const yoursColumn = (ref: string) => `Yours (${ref})`;
export const theirsColumn = (ref: string) => `Theirs (${ref})`;
