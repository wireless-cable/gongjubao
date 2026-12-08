/**
 * Where a menu goes, and how big it may be (REQ-CMD-033, DESIGN §7.4).
 *
 * A webview cannot draw outside its own frame. In a sidebar 300px wide, a 200px menu
 * opened near the right edge is simply cut off: *"it's often only partly visible"*. Clamping
 * fixes that case. A viewport narrower or
 * shorter than the menu itself is not fixed by clamping, and clipping is not an acceptable
 * degradation: there the menu takes the viewport's width (its labels wrap) or height (it
 * scrolls inside), less the margin; never a full-width, touch-sized sheet.
 *
 * Pure, so both the decision and the arithmetic are testable without a browser.
 */

export interface Viewport {
  readonly width: number;
  readonly height: number;
}

interface MenuSize {
  readonly width: number;
  readonly height: number;
}

/** Where the menu goes; `width` and `height` only where it must be made smaller to fit. */
interface Placement {
  readonly left: number;
  readonly top: number;
  readonly width?: number;
  readonly height?: number;
}

/** Kept clear of the frame edge so the menu never looks welded to it. */
const MARGIN = 4;

/**
 * Place a menu opened at a point; `above` is its button's top, where a drop-down opens upwards
 * when it does not fit below the button (DESIGN §7.4).
 *
 * The order matters: **size is decided before position**. Asking "where does it go" first
 * and clamping second is how a menu ends up at a negative coordinate in a viewport that
 * could never have held it.
 */
export function placeMenu(at: { x: number; y: number }, menu: MenuSize, viewport: Viewport, above?: number): Placement {
  const room = { width: viewport.width - MARGIN * 2, height: viewport.height - MARGIN * 2 };
  const width = Math.min(menu.width, room.width);
  const height = Math.min(menu.height, room.height);
  const below = at.y + height + MARGIN <= viewport.height;
  const y = !below && above !== undefined && above - height >= MARGIN ? above - height : at.y;
  return {
    left: clamp(at.x, MARGIN, viewport.width - width - MARGIN),
    top: clamp(y, MARGIN, viewport.height - height - MARGIN),
    ...(width < menu.width ? { width } : {}),
    ...(height < menu.height ? { height } : {}),
  };
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(Math.max(value, low), Math.max(low, high));
}

/**
 * The events that dismiss an open menu (REQ-CMD-032).
 *
 * Named as data rather than wired inline so the set is one list a test can assert against.
 * With only `Escape` closing it, *"the popup stays and doesn't
 * disappear"* — a menu that outlives the user's attention is a menu that has to be fought
 * rather than used.
 *
 * `scroll` is on the list because the menu is positioned against the viewport while the
 * content beneath it moves: left open during a scroll it would point at a different row
 * than the one it was opened on, which is worse than being merely stale.
 *
 * `blur` and `visibilitychange`: a click anywhere else in VS Code (the editor, another
 * view, the activity bar) lands outside the webview's frame, so no pointer event reaches the page. What
 * the page does get is its window's `blur`, or, when the view is hidden, `visibilitychange`.
 */
export const DISMISS_EVENTS = ['pointerdown', 'focusout', 'scroll', 'resize', 'blur', 'visibilitychange'] as const;
export type DismissEvent = (typeof DISMISS_EVENTS)[number];

/**
 * Whether a listed event actually dismisses the menu, or came from inside it (REQ-CMD-032).
 *
 * Three of the four have an "inside" case, and missing the third was a real accessibility
 * defect. `scroll` is on the dismiss list because the menu is positioned against the
 * viewport while the content beneath it moves — but **the menu can scroll too**, and a
 * keyboard user is exactly who makes it do so: arrowing onto an item below the fold makes
 * the browser scroll it into view, which fired `scroll`, which closed the menu under them.
 *
 * Measured in a running window without it. The log's context menu offers 22 items;
 * in the panel the menu becomes a sheet shorter than its contents, and focus walked
 * *Copy Revision Number, Create Patch, Compare with Local, Checkout Revision, Show
 * Repository at Revision* and then landed on `BODY`. Sixteen of the twenty-two entries could
 * not be reached by keyboard at all.
 *
 * `inside` is the caller's answer because each event type asks about a different node: the
 * pointer's target, the focus event's *related* target, the scroll's target. `resize` has no
 * node, so it is always a dismissal. For `blur`, inside means an element's own blur (a move
 * within the page, which `focusout` judges), not the window's; for `visibilitychange`, that the
 * page is still visible.
 */
export function dismissesMenu(event: DismissEvent, inside: boolean): boolean {
  return event === 'resize' ? true : !inside;
}
