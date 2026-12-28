/**
 * The icons on the diff and merge views' buttons (REQ-DIF-073, REQ-CNF-042: every action and
 * button carries an icon as well as its text).
 *
 * ponytail: drawn here as a few 16×16 strokes in `currentColor`, rather than VS Code's codicon
 * font, which no dependency of this build ships and a webview cannot borrow from the
 * workbench. Upgrade path: bundle `@vscode/codicons` (a runtime dependency: audit and an
 * activation run, per the ledger rules) and swap these for its glyphs by name.
 */

import { placeMenu, dismissesMenu, DISMISS_EVENTS, type DismissEvent } from '../core/log/placement';
import { menuStep } from '../core/log/menu';

const PATHS = {
  // REQ-BLM-030: Annotate — a margin rule and the lines beside it.
  blame: 'M3 2v12M6 4h7M6 8h7M6 12h5',
  // REQ-DIF-122: two layers, the top one (what is not staged yet) drawn whole.
  unstaged: 'M8 2l6 3-6 3-6-3zM2 9l6 3 6-3M2 12.5l6 3 6-3',
  up: 'M8 13V3M4 7l4-4 4 4',
  down: 'M8 3v10M4 9l4 4 4-4',
  left: 'M13 8H3M7 4L3 8l4 4',
  right: 'M3 8h10M9 4l4 4-4 4',
  'all-left': 'M14 8H5M8 4L4 8l4 4M2 3v10',
  'all-right': 'M2 8h9M8 4l4 4-4 4M14 3v10',
  both: 'M2 5h8M7 2l3 3-3 3M14 11H6M9 8l-3 3 3 3',
  check: 'M3 8.5l3 3 7-7',
  // REQ-LOG-134: Compact, narrow — a lane, and a long link cut to an arrow at each end.
  compact: 'M4 2v12M11 2v3M9.5 4.5l1.5 1.5 1.5-1.5M11 14v-3M9.5 11.5l1.5-1.5 1.5 1.5',
  // The merge view's Base and Merged toggles. Base forks into the two sides; Merged joins them.
  base: 'M8 2v5M8 7l-4 4v3M8 7l4 4v3',
  merged: 'M4 2v3l4 4M12 2v3l-4 4M8 9v5',
  apply: 'M2 8h7M6 5l3 3-3 3M12 3v10',
  auto: 'M8 2v3M8 11v3M2 8h3M11 8h3M4 4l2 2M10 10l2 2M12 4l-2 2M6 10l-2 2',
  save: 'M3 3h8l2 2v8H3zM5 3v3h5V3M5 13V9h6v4',
  // Save and Stage (mockup save-stage-icon): the floppy with Stage's `+`, told from Save in high contrast.
  'save-stage': 'M2 5h6l2 2v7H2zM4 5v2.5h3.5V5M4 14v-3h4v3M12.5 1.5v5M10 4h5',
  close: 'M4 4l8 8M12 4l-8 8',
  more: 'M3 8h1M7.5 8h1M12 8h1',
  caret: 'M4 6l4 4 4-4',
  // Review mode: Dry Run, Continue, Copy Command (the review-single mockup's glyphs).
  beaker: 'M6 2h4M7 2v4l-4 7.5h10L9 6V2M5 10h6',
  play: 'M5 3l8 5-8 5z',
  copy: 'M5 5h8v8H5zM3 11V3h8',
  // The dry run (the review-running and review-result mockups' glyphs).
  circle: 'M8 3a5 5 0 110 10 5 5 0 010-10z',
  // REQ-CMT-096: partly staged, a circle half filled (its left half hatched, as strokes can).
  partial: 'M8 3a5 5 0 110 10 5 5 0 010-10zM8 3v10M5.5 4v8M3.8 6v4',
  // REQ-CMT-110: Always Take Incoming, an arrow down onto a line.
  incoming: 'M8 2v8M4.5 6.5L8 10l3.5-3.5M3 13.5h10',
  sync: 'M13 8a5 5 0 01-9 3M3 8a5 5 0 019-3M12 2v3H9M4 14v-3h3',
  stop: 'M8 2a6 6 0 110 12A6 6 0 018 2zM5.5 5.5l5 5M10.5 5.5l-5 5',
  skip: 'M3 8h8M8 5l3 3-3 3M13 4v8',
  folder: 'M2 4h4l1.5 1.5H14V13H2z',
  window: 'M2 3h12v10H2zM2 6h12',
  open: 'M4 2h5l3 3v9H4zM9 2v3h3M6 9h4M6 11h3',
  diff: 'M4 2v8M2 6h4M10 6h4M4 13h8M12 2v8',
  log: 'M4 2v12M4 5h0M4 11h0M8 5h6M8 11h6',
  // The switch page's Force note (REQ-BRN-025): the warning triangle.
  // REQ-DIF-106: a speech bubble, Add Selection to Chat.
  chat: 'M2.5 3h11v7.5H8l-3 2.5v-2.5H2.5z',
  warning: 'M8 2l6.5 12h-13zM8 6.5v3.5M8 12v.5',
  // The signs behind a question that has nothing to warn of (REQ-NTF-021).
  question: 'M8 1.4a6.6 6.6 0 110 13.2A6.6 6.6 0 018 1.4zM6 6.4a2 2 0 113 1.7c-.7.4-1 .8-1 1.6M8 11.8v.2',
  info: 'M8 1.4a6.6 6.6 0 110 13.2A6.6 6.6 0 018 1.4zM8 7v4.5M8 4.5v.2',
  // The Changes page's rows: a file, a submodule pointer, the open/close chevron, and the row actions.
  file: 'M4 2h5l3 3v9H4zM9 2v3h3',
  // REQ-CMT-098, REQ-DIF-121: Open File, codicon `go-to-file`: the page, an arrow going into it.
  'go-to-file': 'M6 5V2h4.5L13 4.5V14H6v-3M10.5 2v2.5H13M1.5 8h6.5M5.5 5.5L8 8l-2.5 2.5',
  submodule: 'M2 4h4l1.5 1.5H14V13H2zM6 9h4',
  chevron: 'M6 4l4 4-4 4',
  revert: 'M3 7h7a3 3 0 010 6H6M5.5 4.5L3 7l2.5 2.5',
  archive: 'M2 3h12v3H2zM3 6v7h10V6M6.5 9h3',
  // REQ-SHV-009: a stash out of its tray (it stays), and out and gone; codicons `git-stash-apply` and `git-stash-pop`.
  'stash-apply': 'M8 2v7.5M5 6.5l3 3 3-3M2.5 10v3.5h11V10',
  'stash-pop': 'M8 10V2.5M5 5.5l3-3 3 3M2.5 10v3.5h11V10',
  add: 'M8 3v10M3 8h10',
  remove: 'M3 8h10',
  trash: 'M3 4h10M6 4V2.5h4V4M4.5 4l.7 9.5h5.6l.7-9.5',
  // A conflict row's Open in Merge View and Keep Modified (the conflict-list mockup's glyphs).
  'git-merge': 'M4.5 2.5v11M4.5 5c0 4 7 3 7 6.5M11.5 11.5a1.5 1.5 0 110 3 1.5 1.5 0 010-3zM4.5 1a1.5 1.5 0 110 3',
  keep: 'M3.5 2.5h9v11l-4.5-3-4.5 3z',
  // REQ-RWR-005: the operation header of a Modify (a pencil).
  edit: 'M10.5 2.5l3 3-8 8h-3v-3zM9 4l3 3',
  // The Branches and Worktrees rows' glyphs, by the codicon names their tree items gave.
  repo: 'M4 2h8v10H4zM4 12v2l1.5-1 1.5 1v-2M6 4.5h4',
  commit: 'M2 8h3.5M10.5 8H14M8 5.5a2.5 2.5 0 110 5 2.5 2.5 0 010-5z',
  branch: 'M5 2v9M5 11a1.5 1.5 0 110 3 1.5 1.5 0 010-3zM11 3a1.5 1.5 0 110 3 1.5 1.5 0 010-3zM11 6c0 3-6 2-6 5',
  cloud: 'M4.5 12.5a2.5 2.5 0 01-.3-5 3.5 3.5 0 016.8-1 2.8 2.8 0 01.5 6z',
  globe: 'M8 2a6 6 0 110 12A6 6 0 018 2zM2 8h12M8 2c-2 2-2 10 0 12M8 2c2 2 2 10 0 12',
  loading: 'M8 2a6 6 0 016 6',
  error: 'M8 2a6 6 0 110 12A6 6 0 018 2zM6 6l4 4M10 6l-4 4',
  history: 'M3 8a5 5 0 105-5 5 5 0 00-4 2M3 3v2.5h2.5M8 5.5V8l2 1.5',
  lock: 'M4 7.5h8V14H4zM5.5 7.5V5a2.5 2.5 0 015 0v2.5',
} as const;

export type IconName = keyof typeof PATHS;

/** An inline SVG icon, hidden from assistive technology: the button's text names it. */
export function icon(name: string): SVGSVGElement | null {
  const path = PATHS[name as IconName];
  if (path === undefined) return null;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('width', '16');
  svg.setAttribute('height', '16');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('view-icon');
  const stroke = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  stroke.setAttribute('d', path);
  stroke.setAttribute('fill', 'none');
  stroke.setAttribute('stroke', 'currentColor');
  stroke.setAttribute('stroke-width', '1.5');
  stroke.setAttribute('stroke-linecap', 'round');
  stroke.setAttribute('stroke-linejoin', 'round');
  svg.append(stroke);
  return svg;
}

/**
 * A button with an icon and its text, the tooltip naming the key when one is bound. With no text it
 * is icon-only (More Actions, the Save menu). Either way `aria-label` names it, the text or else the
 * tooltip: in a webview toolbar the text is not drawn (REQ-DIF-101, three-way.css), so the label is
 * what a screen reader reads (DESIGN.md §7.3).
 */
export function iconButton(name: string, text: string, title: string, run: () => void): HTMLButtonElement {
  const element = document.createElement('button');
  element.classList.add('view-button');
  const glyph = icon(name);
  if (glyph) element.append(glyph);
  if (text) {
    const label = document.createElement('span');
    label.textContent = text;
    element.append(label);
  } else {
    element.classList.add('view-icon-only');
  }
  element.setAttribute('aria-label', text || title);
  element.title = title;
  element.addEventListener('click', run);
  return element;
}

/**
 * A toggle's state: `aria-pressed`. An icon toggle (`name` its icon) keeps its icon and shows pressed by
 * the bar under it (three-way.css, REQ-DIF-101). A text-only toggle (Regex, Match Case:
 * `name` '') gets the `check` before its text while pressed (DESIGN.md §7.2: in high contrast the
 * pressed outline is the focus ring's colour, so a shape tells pressed from focused).
 */
export function setPressed(button: HTMLElement, pressed: boolean, name: string): void {
  button.setAttribute('aria-pressed', String(pressed));
  if (name) return;
  const old = button.querySelector(':scope > svg.view-icon');
  const check = pressed && !old ? icon('check') : null;
  if (check) button.prepend(check);
  else if (!pressed) old?.remove();
}

/**
 * A drop-down under `anchor`, or at a point (the merge view's … and Save menus, the diff's copy menu); Escape, a
 * click elsewhere and the rest of REQ-CMD-032 close it, and it stays inside the window (REQ-CMD-033). Its rows
 * are VS Code's menu's (REQ-CMD-034, DESIGN §7.4): the label, and the bound key on the right, no icon and no tooltip.
 */
export function openMenu(anchor: HTMLElement | { x: number; y: number }, items: readonly (readonly [label: string, run: () => void, key?: string | undefined])[]): void {
  // The opener toggles: a second click on it closes its menu.
  const toggled = openedFrom !== null && openedFrom === anchor && document.querySelector('.side-by-side-menu') !== null;
  document.querySelectorAll('.side-by-side-menu').forEach((old) => old.remove());
  openedRelease?.();
  openedFrom = null;
  if (toggled) return;
  const menu = document.createElement('div');
  // The look is the shared `.ij-menu` (base.css, DESIGN §7.4); `.side-by-side-menu` only places it.
  menu.className = 'ij-menu side-by-side-menu';
  menu.setAttribute('role', 'menu');
  for (const [text, run, key] of items) {
    const item = document.createElement('button');
    item.type = 'button';
    item.setAttribute('role', 'menuitem');
    item.textContent = text;
    if (key) {
      const shortcut = document.createElement('span');
      shortcut.className = 'menu-key';
      shortcut.textContent = key;
      item.append(shortcut);
      item.setAttribute('aria-keyshortcuts', key);
    }
    item.addEventListener('click', () => {
      menu.remove();
      run();
    });
    menu.append(item);
  }
  menuKeys(menu, () => {
    menu.remove();
    // DESIGN §7.4: focus back to the opener; a menu opened at a point has none, and stays as it was.
    if (anchor instanceof HTMLElement) anchor.focus();
  });
  // In the page first: its size is what decides where it fits.
  document.body.append(menu);
  const rect = anchor instanceof HTMLElement ? anchor.getBoundingClientRect() : null;
  openedRelease = presentMenu(menu, rect ? { x: rect.left, y: rect.bottom } : anchor as { x: number; y: number }, undefined, rect ? anchor as HTMLElement : null);
  openedFrom = rect ? anchor as HTMLElement : null;
  (menu.querySelector('button') as HTMLButtonElement | null)?.focus();
}

/**
 * DESIGN §7.4, every drawn menu's keys: `menuStep` over its buttons, the focused one wholly in view, and Escape runs
 * `done`. Escape stops here: the page's own Escape clears the Log's selection or closes the merge view.
 */
export function menuKeys(menu: HTMLElement, done: () => void): void {
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      done();
      return;
    }
    const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button')];
    const next = menuStep(event.key, buttons.indexOf(document.activeElement as HTMLButtonElement), buttons.length);
    if (next === null) return;
    event.preventDefault();
    buttons[next]?.focus();
    buttons[next]?.scrollIntoView({ block: 'nearest' });
  });
}

/** The button `openMenu`'s open menu came from, so a second click on it closes the menu. */
let openedFrom: HTMLElement | null = null;
let openedRelease: (() => void) | null = null;

/**
 * Put a menu or popup that is in the page at a point, wholly inside the page (REQ-CMD-033); with `above`, the top of
 * what it belongs to, it goes over that when it does not fit below.
 */
export function fitMenu(element: HTMLElement, at: { x: number; y: number }, above?: number): void {
  const viewport = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };
  const fit = () => placeMenu(at, { width: element.offsetWidth, height: element.offsetHeight }, viewport, above);
  Object.assign(element.style, { width: '', maxHeight: '', overflowY: '' });
  let placement = fit();
  // Narrower than the menu: the view's width, the labels wrap, and the height is measured again.
  if (placement.width !== undefined) {
    element.style.width = `${placement.width}px`;
    placement = { ...fit(), width: placement.width };
  }
  // Shorter than the menu: the view's height, and the rows scroll inside it.
  if (placement.height !== undefined) Object.assign(element.style, { maxHeight: `${placement.height}px`, overflowY: 'auto' });
  element.style.left = `${placement.left}px`;
  element.style.top = `${placement.top}px`;
}

/**
 * Position an open menu wholly inside the page (REQ-CMD-033), and make it dismissible
 * (REQ-CMD-032): `dismiss` runs on a dismissal (by default the menu is removed). Returns `release`, which
 * stops listening; a caller that closes the menu itself (Escape, an item) calls it.
 *
 * `opener`, the button that toggles the menu, is not "outside": its pointer down and the focus moving to it
 * leave the menu to the button's own click, which closes it (otherwise a second click on
 * a caret reopens its menu). Tab, either way, closes the menu and gives the focus back to the opener, or to
 * whatever had it when the menu opened (DESIGN §7.4), rather than walking the items.
 *
 * Every webview menu goes through here (the Log's two, and `openMenu`'s in the diff and merge views, where the
 * merge view's Save menu ran off the window's right edge), so none can acquire one behaviour and not
 * the other — which is how the Log's file menu ended up with `Escape` and nothing else.
 */
export function presentMenu(
  element: HTMLElement,
  at: { x: number; y: number },
  dismiss: () => void = () => element.remove(),
  opener: HTMLElement | null = null,
): () => void {
  const before = document.activeElement;
  // A drop-down that does not fit below its button opens above it (DESIGN §7.4).
  fitMenu(element, at, opener?.getBoundingClientRect().top);

  const within = (node: Node | null): boolean => node !== null && (element.contains(node) || (opener?.contains(node) ?? false));
  const release = (): void => {
    for (const name of DISMISS_EVENTS) window.removeEventListener(name, close, true);
    element.removeEventListener('keydown', tab);
    element.removeEventListener('pointermove', point);
  };
  // DESIGN §7.4: the pointer moves the focus, so the pointer's row and the keys' row are one lit row; an off item
  // is not focused by the pointer, its look stays as it was.
  const point = (event: PointerEvent): void => {
    const row = (event.target as Element | null)?.closest?.("[role^='menuitem']");
    if (row instanceof HTMLElement && element.contains(row) && row !== document.activeElement && row.getAttribute('aria-disabled') !== 'true') row.focus({ preventScroll: true });
  };
  const tab = (event: KeyboardEvent): void => {
    if (event.key !== 'Tab') return;
    event.preventDefault();
    event.stopPropagation();
    release();
    dismiss();
    const back = opener ?? before;
    if (back instanceof HTMLElement && back.isConnected) back.focus();
  };
  const close = (event: Event) => {
    // Which node "inside" means depends on the event: the pointer's target, the focus
    // event's *related* target, the scroll's target. `dismissesMenu` holds the rule.
    const inside =
      event.type === 'focusout' ? within((event as FocusEvent).relatedTarget as Node | null)
      // The window's own blur is the click elsewhere in VS Code; an element's is a move in the page.
      : event.type === 'blur' ? event.target !== window
      : event.type === 'visibilitychange' ? document.visibilityState === 'visible'
      : within(event.target as Node | null);
    if (!dismissesMenu(event.type as DismissEvent, inside)) return;
    release();
    // Not at once: removing a focused item fires its `focusout` inside that removal, and removing it again
    // there threw NotFoundError out of the item's own click, before its action ran (Save did
    // nothing). A microtask later the removal is done, and this one is a no-op.
    queueMicrotask(dismiss);
  };
  // On the window, capturing: `resize` and `blur` are the window's own events, which a listener on the
  // document never saw; every other one passes the window on its way down.
  for (const name of DISMISS_EVENTS) window.addEventListener(name, close, true);
  element.addEventListener('keydown', tab);
  element.addEventListener('pointermove', point);
  return release;
}
