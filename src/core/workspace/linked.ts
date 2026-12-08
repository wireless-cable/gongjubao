/**
 * Opening Commit opens Git (REQ-TW-020: one direction, and a setting to turn it off).
 *
 * The workbench splits the pair across two chromes and treats them as unrelated. All this
 * extension can see of that arrangement is whether **its own** views are visible — no
 * location, no neighbours, no previously-selected container; the requirement records what was
 * probed for and did not exist. So the linkage is a state machine over visibility events, and
 * it lives here rather than in `src/layout.ts` because its two hard cases are both about
 * *not* acting:
 *
 * - a container has more than one view, and they report visibility separately. One of them
 *   going dark does not mean the container did.
 * - revealing the other half makes it fire its own event. If that event revealed this half in
 *   turn the two would ping-pong for ever, so an action is emitted only for a half that is
 *   actually changing state.
 */

/** The two halves the requirement pairs. Worktrees is a view of the Git half since REQ-TW-031. */
export type Half = 'git' | 'commit';

/** Which views live in each half, as `package.json` declares them. */
export const HALF_VIEWS: Readonly<Record<Half, readonly string[]>> = {
  git: ['gongjubao.repositories', 'gongjubao.branches', 'gongjubao.worktrees', 'gongjubao.graph'],
  commit: ['gongjubao.changes', 'gongjubao.compare', 'gongjubao.message', 'gongjubao.history'],
};

/**
 * The container each half is.
 *
 * `UT-TW-020` holds this against `package.json`, so a container renamed in the manifest and
 * not here fails a test rather than silently revealing nothing.
 *
 * There is no map of the chrome each container sits in, nor of the command that closes each
 * chrome: REQ-TW-020 closes nothing, and nothing reports where a container currently *is*.
 */
export const HALF_CONTAINER: Readonly<Record<Half, string>> = {
  git: 'gongjubao-git',
  commit: 'gongjubao-commit',
};

/** The command that reveals a half. A container has no `.focus`; this is the whole of it. */
export const revealCommand = (half: Half): string =>
  `workbench.view.extension.${HALF_CONTAINER[half]}`;

/** The other one. */
export const otherHalf = (half: Half): Half => (half === 'git' ? 'commit' : 'git');

/** Which half a view belongs to, or `undefined` for a view outside the pair. */
export function halfOf(viewId: string): Half | undefined {
  return (Object.keys(HALF_VIEWS) as Half[]).find((half) => HALF_VIEWS[half].includes(viewId));
}

export interface LinkState {
  /** Per view, because a container's views report visibility one at a time. */
  readonly views: Readonly<Record<string, boolean>>;
}

export const EMPTY: LinkState = { views: {} };

/** Whether any of a half's views is currently showing. */
export function isVisible(state: LinkState, half: Half): boolean {
  return HALF_VIEWS[half].some((view) => state.views[view] === true);
}

/**
 * What to do about the other half.
 *
 * Only `reveal`. `hide` existed and was withdrawn with REQ-TW-020's closing clause; the type
 * stays a union of one so that adding a second action is a deliberate edit here rather than a
 * string appearing in a switch.
 */
interface LinkAction {
  readonly kind: 'reveal';
  readonly half: Half;
}

/**
 * Fold one visibility event into the link.
 *
 * Returns the next state and what to do about it — never more than one action, because the
 * two cases are mutually exclusive: a half either just appeared or just went away.
 */
export function observe(
  state: LinkState,
  viewId: string,
  visible: boolean,
  /** `gongjubao.openGitWithCommit`: false decouples the pair, so nothing is revealed. */
  openGitWithCommit = true,
): { state: LinkState; actions: readonly LinkAction[] } {
  const half = halfOf(viewId);
  if (!half) return { state, actions: [] };

  const before = isVisible(state, half);
  const views = { ...state.views, [viewId]: visible };
  const next: LinkState = { ...state, views };
  const after = isVisible(next, half);
  if (before === after) return { state: next, actions: [] };

  const other = otherHalf(half);
  // **Revealing only.** A half going away does not hide the other:
  // nothing distinguishes "the user selected a different tab" from "this container
  // stopped being visible", so collapsing the Side Bar closed the Git panel — and a webview
  // closed that way is *disposed*, because REQ-ARC-033 keeps no hidden context. Measured on
  // tier 3: 26 passing / 13 failing with it, 11 / 0 without, on the same suites.
  if (!after) return { state: next, actions: [] };
  // **One direction only**: Commit brings Git, Git does not bring
  // Commit, and the setting off links nothing.
  if (half !== 'commit' || !openGitWithCommit) return { state: next, actions: [] };
  // Already there is nothing to do, and it is what stops the reveal below from bouncing back
  // when the other half fires its own event a moment later.
  if (isVisible(next, other)) return { state: next, actions: [] };
  return { state: next, actions: [{ kind: 'reveal', half: other }] };
}
