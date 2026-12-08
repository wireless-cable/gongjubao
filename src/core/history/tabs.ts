/**
 * The History view's tabs (REQ-HIS-022, REQ-HIS-023).
 *
 * One **following** tab that tracks the active editor, plus a bounded set of **pinned**
 * tabs for histories the user asked for by name.
 *
 * This supersedes REQ-HIS-013, which required a single reused view. That requirement was
 * withdrawn — see its entry — because it optimised for one of two real needs and forbade
 * the other: following the editor and keeping a chosen file's history on screen cannot both
 * be done by one view.
 */

type TabKind = 'following' | 'pinned';

export interface HistoryTab {
  readonly kind: TabKind;
  /** Repository-relative path, or `null` for a following tab with no editor open. */
  readonly path: string | null;
  /** A range makes this a selection history (REQ-HIS-010). */
  readonly range?: { readonly start: number; readonly end: number };
  /** Monotonic counter, for evicting the least recently used. */
  readonly touched: number;
}

export interface TabState {
  readonly tabs: readonly HistoryTab[];
  /** Index into `tabs`. */
  readonly active: number;
  readonly clock: number;
}

/**
 * The starting state.
 *
 * The following tab exists from the first moment and never leaves — REQ-HIS-023 makes it
 * permanent, and a view whose only tab can be closed has a state with nothing in it.
 */
export function initialTabs(): TabState {
  return { tabs: [{ kind: 'following', path: null, touched: 0 }], active: 0, clock: 0 };
}

const sameTarget = (tab: HistoryTab, path: string, range?: { start: number; end: number }) =>
  tab.path === path
  && (tab.range?.start ?? null) === (range?.start ?? null)
  && (tab.range?.end ?? null) === (range?.end ?? null);

/** REQ-HIS-022: the following tab tracks the active editor. Pinned tabs never move. */
export function follow(state: TabState, path: string | null): TabState {
  const tabs = state.tabs.map((tab) => (tab.kind === 'following' ? { ...tab, path } : tab));
  return { ...state, tabs };
}

/** REQ-HIS-023: how many requested histories stay pinned (no setting). */
export const MAX_PINNED_TABS = 3;

/**
 * REQ-HIS-023: pin a history the user asked for.
 *
 * Re-requesting an already-pinned target **raises its tab** rather than opening a second —
 * which is the part of the withdrawn REQ-HIS-013 that was right and is kept.
 *
 * Past the cap the **least recently used** pinned tab is replaced. Refusing would make the
 * cap a wall the user has to clear by hand; growing would make it not a cap. The following
 * tab is never a candidate for eviction.
 */
export function pin(
  state: TabState,
  path: string,
  cap: number,
  range?: { start: number; end: number },
): TabState {
  const clock = state.clock + 1;
  const existing = state.tabs.findIndex((tab) => tab.kind === 'pinned' && sameTarget(tab, path, range));
  if (existing >= 0) {
    const tabs = state.tabs.map((tab, index) => (index === existing ? { ...tab, touched: clock } : tab));
    return { tabs, active: existing, clock };
  }

  const opened: HistoryTab = { kind: 'pinned', path, touched: clock, ...(range ? { range } : {}) };
  const pinned = state.tabs.filter((tab) => tab.kind === 'pinned');
  // A cap below one is a configuration mistake, not an instruction to have no pinned tabs
  // at all — the user asked for this history, and honouring the number over the request
  // would lose it silently.
  const limit = Math.max(1, Math.floor(cap));

  let tabs = [...state.tabs];
  if (pinned.length >= limit) {
    const oldest = pinned.reduce((least, tab) => (tab.touched < least.touched ? tab : least));
    tabs = tabs.filter((tab) => tab !== oldest);
  }
  tabs = [...tabs, opened];
  return { tabs, active: tabs.indexOf(opened), clock };
}

/**
 * Close a tab.
 *
 * The following tab has no close affordance in the UI, and this refuses it a second time:
 * a command, a keybinding or a middle click can all reach a close that the chrome does not
 * offer, and REQ-HIS-023 says it is permanent rather than merely hard to shut.
 */
export function close(state: TabState, index: number): TabState {
  const tab = state.tabs[index];
  if (!tab || tab.kind === 'following') return state;
  const tabs = state.tabs.filter((_, at) => at !== index);
  return { ...state, tabs, active: Math.min(state.active, tabs.length - 1) };
}

export function activate(state: TabState, index: number): TabState {
  if (index < 0 || index >= state.tabs.length) return state;
  const clock = state.clock + 1;
  const tabs = state.tabs.map((tab, at) => (at === index ? { ...tab, touched: clock } : tab));
  return { tabs, active: index, clock };
}

/** REQ-HIS-022: tracking stops while a pinned tab is in front. */
export function isFollowing(state: TabState): boolean {
  return state.tabs[state.active]?.kind === 'following';
}

/**
 * Whether a view that follows the active editor should resolve it again (REQ-HIS-034).
 *
 * **The case this exists for is a startup race.** `locate` cannot name a file's repository
 * until discovery has produced one, and on a window reload the History view follows the
 * restored editor while the first scan is still running — so it follows *nothing*. Neither of
 * the two things that would ask it again ever happens: the editor VS Code restored is already
 * active and does not change, and the view's visibility does not change either. Reported from
 * the field as *"the already opened files will not show the file history"*.
 *
 * **Narrow on purpose.** The repository set changes on every rescan, and a `git log --follow`
 * per change would be REQ-HIS-022's cost with none of its reason. Only the state the race
 * leaves behind qualifies: tracking, an editor to resolve, and no subject — which is to say
 * the last attempt found nothing, so trying again can only improve on it.
 */
export function shouldRefollow(input: {
  tracking: boolean;
  hasSubject: boolean;
  hasActiveEditor: boolean;
}): boolean {
  return input.tracking && input.hasActiveEditor && !input.hasSubject;
}
