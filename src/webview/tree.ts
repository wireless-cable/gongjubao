/**
 * A tree page (Changes, Branches and Worktrees): the host (`src/views/tree-page.ts`) sends
 * the visible rows, already worded by the tree's own items; this draws them as an ARIA tree with one tab stop
 * (`aria-activedescendant`), and sends back what the user does: a selection, an open, an expand, a row action. The
 * right-click menu is VS Code's own, read from each row's `data-vscode-context`. Every string goes in through
 * `textContent`.
 *
 * Keys, as a VS Code tree has them: Up/Down (Shift extends), Home/End, PageUp/PageDown, Left closes or goes to the
 * parent, Right opens or goes to the first child, and typing a name jumps to the next row starting with it.
 * - `select` (Changes): a click or an arrow selects, Enter opens, Ctrl+A selects all; Space is the page's own.
 * - `choose` and `single` (Branches; Worktrees): a click, Space or Enter chooses a row or, chosen,
 *   unchooses it; Ctrl+click and Ctrl+Space add or remove one; Shift extends; arrows move only the focus; Escape
 *   unchooses every row. A chosen row is shaded; the focus is only the ring, so the two never look alike.
 */

import { choose, keptPlace, pinAt, pinParents, rowContext, type FromTreePage, type RowAction, type PickMode, type ToTreePage, type TreeRow } from '../core/tree-page';
import { icon } from './icons';
import { reportFocus } from './page-focus';
import { repositoryPin } from '../core/workspace/identity';
import { liveRegion } from './waiting';

interface VsCodeApi { postMessage(message: unknown): void }
declare function acquireVsCodeApi(): VsCodeApi;

export interface TreeApi {
  post(message: unknown): void;
  /** Focus a row; `only` makes it the whole selection, as a plain click or arrow key does in `select`. */
  focus(id: string, only: boolean): void;
}

/** A page's own parts of a row, around the shared twistie, glyph, label, description and actions. */
export interface TreeHooks<R extends TreeRow> {
  /** After the twistie (the Changes view's box). */
  lead?(row: R, api: TreeApi): HTMLElement[];
  /** Instead of the row's glyph (the user's file icon theme). */
  glyph?(row: R): HTMLElement | null;
  /** Before the label (an operation header's repository). */
  before?(row: R): HTMLElement[];
  /** After the description (a root's *↓ ↑*). */
  after?(row: R): HTMLElement[];
  /** After the actions (the status letter). */
  trail?(row: R): HTMLElement[];
  /** Classes and properties of the row element. */
  dress?(row: R, item: HTMLDivElement): void;
  /** Space on the focused row in `select` mode. */
  space?(row: R, api: TreeApi): void;
  /** Each rows message, before it is drawn. */
  received?(message: ToTreePage<R>): void;
  /**
   * Whether the focused row, gone from a redraw, left because the user asked (REQ-CMT-097): only then does the selection
   * go on to the next row. Without it, it always does.
   */
  asked?(gone: R): boolean;
  /** The selected rows, in row order, after each change of the selection or the rows. */
  selection?(rows: R[]): void;
  /** Each time a row's element takes its selection; `together`: it is one of several selected rows. */
  marked?(item: HTMLDivElement, together: boolean): void;
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const created = document.createElement(tag);
  if (className) created.className = className;
  if (text !== undefined) created.textContent = text;
  return created;
}

/** A theme colour id as the CSS variable VS Code gives the page. */
export const themeColour = (id: string) => `var(--vscode-${id.replace(/\./g, '-')})`;

/** A row's height (`tree.css`), the rows drawn past either edge of the view, and up to how many rows are all drawn. */
const ROW = 22;
const OVERSCAN = 30;
const WHOLE = 200;
/** REQ-CMT-105: below 5 rows of height nothing is pinned. */
const PIN_FROM = 5 * ROW;

export function treePage<R extends TreeRow>(tree: HTMLElement, empty: HTMLElement, hooks: TreeHooks<R> = {}): TreeApi {
  const vscode = acquireVsCodeApi();
  reportFocus((message) => vscode.postMessage(message));
  const post = (message: FromTreePage | Record<string, unknown>) => vscode.postMessage(message);

  let rows: R[] = [];
  let actionTable: Record<string, RowAction[]> = {};
  let mode: PickMode = 'select';
  let selected = new Set<string>();
  let focused: string | null = null;
  /** Shift-extension starts here. */
  let anchor: string | null = null;
  // REQ-TW-033: the filter in words, on a tinted strip above the rows (tree.css); a change is read out.
  const filterStrip = element('div', 'filtered');
  filterStrip.hidden = true;
  tree.before(filterStrip);
  let filterShown: string | null | undefined;

  const domId = (id: string) => `row-${encodeURIComponent(id)}`;
  const indexOf = (id: string | null) => rows.findIndex((row) => row.id === id);
  const choosing = () => mode !== 'select';

  /**
   * Past `WHOLE` rows only the rows in view and `OVERSCAN` either side are elements, between two spacers
   * that keep the scroll height (5 000 rows were 80 000 elements, drawn again on every key). The rows in `drawn` are
   * `rows[start…]`.
   */
  let start = 0;
  let drawn: HTMLDivElement[] = [];
  const above = element('div', 'pad');
  const below = element('div', 'pad');
  for (const pad of [above, below]) pad.setAttribute('role', 'none');

  /**
   * REQ-CMT-105: the rows pinned at the top while their rows scroll (`row.pin`), outside the tree so a reader and a
   * query of the tree's rows meet each row once. `parents[i]`: the pinnable row that holds row `i`, or -1 (`pinParents`).
   */
  const pins = element('div', 'pins');
  pins.setAttribute('aria-hidden', 'true');
  pins.hidden = true;
  tree.after(pins);
  let parents: number[] = [];
  let pinKey = '';

  /** What a frame reads of the layout, before it writes anything. */
  interface Measure { top: number; height: number; width: number; box: DOMRect }
  const measure = (): Measure => ({ top: tree.scrollTop, height: tree.clientHeight, width: tree.clientWidth, box: tree.getBoundingClientRect() });

  /** The pinned rows for the scroll position: each pinnable row whose rows are at its place, moved up with its last row. */
  function pinned(view: Measure): { index: number; y: number }[] {
    if (parents.length === 0 || tree.hidden || view.height < PIN_FROM) return [];
    const shown: { index: number; y: number }[] = [];
    for (let depth = 0; ; depth++) {
      const at = repositoryPin((index) => pinAt(rows, parents, index, depth), view.top + depth * ROW, ROW, rows.length);
      if (!at) break;
      const index = pinAt(rows, parents, at.index, depth)!;
      if (depth > 0 && parents[index] !== shown[depth - 1]!.index) break;
      shown.push({ index, y: Math.min(depth * ROW + at.offset, depth > 0 ? shown[depth - 1]!.y + ROW : 0) });
    }
    return shown;
  }

  /** Writes only: the pinned copies for a measured frame. */
  function pin(view: Measure): void {
    const shown = pinned(view);
    pins.hidden = shown.length === 0;
    if (shown.length === 0) {
      pinKey = '';
      pins.replaceChildren();
      return;
    }
    pins.style.top = `${view.box.top}px`;
    pins.style.left = `${view.box.left}px`;
    pins.style.width = `${view.width}px`;
    pins.style.height = `${Math.max(...shown.map(({ y }) => y + ROW))}px`;
    const key = shown.map(({ index }) => rows[index]!.id).join('\0');
    if (key !== pinKey) {
      pinKey = key;
      pins.replaceChildren(...shown.map(({ index }) => {
        const copy = rowElement(rows[index]!);
        copy.removeAttribute('id');
        copy.removeAttribute('role');
        return copy;
      }));
    }
    [...pins.children].forEach((copy, at) => {
      const { index, y } = shown[at]!;
      (copy as HTMLElement).style.top = `${y}px`;
      mark(copy as HTMLDivElement, rows[index]!);
      // The focus ring is the row's in the list, never its pinned copy's.
      copy.classList.remove('focused');
    });
  }

  /**
   * One frame for a scroll, a resize or a restyle: every layout read first (`measure`), then the writes (the slice in
   * view past `WHOLE` rows, the pinned rows), so no write forces a layout before a read.
   */
  let queued = false;
  function schedule(): void {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      const view = measure();
      if (rows.length > WHOLE) {
        const first = Math.floor(view.top / ROW);
        const last = first + Math.ceil(view.height / ROW);
        if ((first < start + OVERSCAN / 2 && start > 0) || (last > start + drawn.length - OVERSCAN / 2 && start + drawn.length < rows.length)) {
          slice(view);
          drawn.forEach((item, index) => mark(item, rows[start + index]!));
        }
      }
      if (parents.length > 0 || !pins.hidden) pin(view);
    });
  }

  /** REQ-CMT-105: how far the pinned rows above row `at` cover it, so a focused row is scrolled out from under them. */
  const covered = (at: number): number => {
    if (parents.length === 0 || tree.clientHeight < PIN_FROM) return 0;
    let above = 0;
    for (let index = parents[at] ?? -1; index >= 0; index = parents[index]!) above++;
    return above * ROW;
  };

  /** The rows again, from a rows message: the slice in view, then, with `reveal`, the focused row brought into it. */
  function draw(reveal: boolean): void {
    tree.dataset.mode = mode;
    slice();
    restyle(reveal);
  }

  function slice(view?: Pick<Measure, 'top' | 'height'>): void {
    if (rows.length <= WHOLE) {
      start = 0;
      drawn = rows.map(rowElement);
      tree.replaceChildren(...drawn);
      return;
    }
    const { top, height } = view ?? { top: tree.scrollTop, height: tree.clientHeight };
    const first = Math.floor(top / ROW);
    start = Math.max(0, first - OVERSCAN);
    const end = Math.min(rows.length, first + Math.ceil(height / ROW) + 1 + OVERSCAN);
    above.style.height = `${start * ROW}px`;
    below.style.height = `${(rows.length - end) * ROW}px`;
    drawn = rows.slice(start, end).map(rowElement);
    tree.replaceChildren(above, ...drawn, below);
  }

  /**
   * The selection and the focus, on the rows' elements as they are: a key or a click redraws no row. `reveal` scrolls
   * the focused row into view; a redraw the user did not move the focus in leaves the scroll position alone.
   */
  function restyle(reveal = true): void {
    // First: what the page draws for a selection can take height from the rows, and the focused row is to be in view then.
    hooks.selection?.(rows.filter((row) => selected.has(row.id)));
    const at = indexOf(focused);
    if (reveal && at >= 0 && tree.clientHeight > 0) {
      const top = at * ROW;
      if (top < tree.scrollTop + covered(at)) tree.scrollTop = Math.max(0, top - covered(at));
      else if (top + ROW > tree.scrollTop + tree.clientHeight) tree.scrollTop = top + ROW - tree.clientHeight;
      if (at < start || at >= start + drawn.length) slice();
    }
    drawn.forEach((item, index) => mark(item, rows[start + index]!));
    tree.setAttribute('aria-activedescendant', at >= 0 && focused !== null ? domId(focused) : '');
    schedule();
  }

  tree.addEventListener('scroll', schedule);

  /** What the selection and the focus set on a row's element. */
  function mark(item: HTMLDivElement, row: R): void {
    item.setAttribute('aria-selected', String(selected.has(row.id)));
    // `listMultiSelection` as a tree sets it, for the menus' `when` clauses: several chosen, this row among them.
    const together = selected.size > 1 && selected.has(row.id);
    item.dataset.vscodeContext = JSON.stringify({ ...row.context, ...rowContext(row.id, row.viewItem), listMultiSelection: together });
    hooks.marked?.(item, together);
    item.classList.toggle('selected', selected.has(row.id));
    item.classList.toggle('focused', row.id === focused);
  }

  function rowElement(row: R): HTMLDivElement {
    const item = element('div', 'row');
    item.id = domId(row.id);
    item.setAttribute('role', 'treeitem');
    item.setAttribute('aria-level', String(row.level));
    item.setAttribute('aria-posinset', String(row.position));
    item.setAttribute('aria-setsize', String(row.siblings));
    item.setAttribute('aria-label', row.name);
    if (row.expanded !== null) item.setAttribute('aria-expanded', String(row.expanded));
    item.title = row.tooltip;
    item.style.setProperty('--level', String(row.level - 1));
    hooks.dress?.(row, item);

    const twistie = element('span', 'twistie');
    if (row.expanded !== null) {
      const chevron = icon('chevron');
      if (chevron) twistie.append(chevron);
      twistie.classList.toggle('open', row.expanded);
      twistie.addEventListener('click', (event) => {
        event.stopPropagation();
        expand(row, !row.expanded);
      });
    }
    item.append(twistie, ...(hooks.lead?.(row, api) ?? []));
    const own = hooks.glyph?.(row);
    if (own) item.append(own);
    else if (row.icon) {
      const glyph = icon(row.icon);
      if (glyph) {
        glyph.classList.add('glyph');
        // `loading~spin` on the native tree: a row still being asked turns, so the view never looks stuck.
        if (row.icon === 'loading') glyph.classList.add('spin');
        if (row.iconColour) glyph.style.color = themeColour(row.iconColour);
        item.append(glyph);
      }
    }
    const label = element('span', row.highlight ? 'label highlight' : 'label', row.label);
    if (row.labelColour) label.style.color = themeColour(row.labelColour);
    item.append(...(hooks.before?.(row) ?? []), label);
    if (row.description) item.append(element('span', 'description', row.description));
    item.append(...(hooks.after?.(row) ?? []), element('span', 'spacer'));

    const actions = element('span', 'actions');
    // Own keys only: the table came through JSON, so `constructor` would read Object's.
    for (const action of Object.hasOwn(actionTable, row.viewItem) ? actionTable[row.viewItem]! : []) {
      const button = element('button', 'action');
      button.type = 'button';
      button.tabIndex = -1;
      button.title = action.title;
      button.setAttribute('aria-label', action.title);
      button.dataset.command = action.command;
      const glyph = action.text ? null : icon(action.icon);
      if (action.text) {
        button.classList.add('text');
        button.textContent = action.text;
      } else if (glyph) button.append(glyph);
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        post({ type: 'action', command: action.command, id: row.id });
      });
      actions.append(button);
    }
    item.append(actions, ...(hooks.trail?.(row) ?? []));

    item.addEventListener('click', (event) => {
      if (choosing()) {
        pick(row, event.ctrlKey || event.metaKey, event.shiftKey);
        return;
      }
      if (event.shiftKey) extendTo(row.id);
      else if (event.ctrlKey || event.metaKey) {
        if (selected.has(row.id)) selected.delete(row.id); else selected.add(row.id);
        focus(row.id, false);
      } else {
        focus(row.id, true);
        post({ type: 'open', id: row.id });
      }
    });
    // A right-click on a row outside the selection selects it, as in a tree, so the menu acts on that row. A chosen
    // row filters the Log, so a right-click there only focuses: the menu acts on the row without refiltering.
    item.addEventListener('contextmenu', () => {
      focus(row.id, !choosing() && !selected.has(row.id));
    });
    return item;
  }

  /**
   * A click, Space or Enter in `choose` and `single` mode. A row that cannot be chosen (a section, a
   * folder) opens or closes instead, or runs its own command (Retry).
   */
  function pick(row: R, add: boolean, extend: boolean): void {
    toggled = null;
    focused = row.id;
    if (!row.choosable) {
      if (row.expanded !== null) expand(row, !row.expanded);
      else if (row.opens) post({ type: 'open', id: row.id });
      restyle();
      return;
    }
    if (extend && mode === 'choose') {
      extendTo(row.id);
      return;
    }
    selected = new Set(choose([...selected], row.id, mode as Exclude<PickMode, 'select'>, add));
    anchor = row.id;
    restyle();
    sendSelection();
  }

  function sendSelection(): void {
    // In row order; a chosen row in a closed folder stays chosen, after them.
    const shown = rows.filter((row) => selected.has(row.id)).map((row) => row.id);
    post({ type: 'select', ids: [...shown, ...[...selected].filter((id) => !shown.includes(id))], focus: focused });
  }

  function focus(id: string, only: boolean): void {
    toggled = null;
    focused = id;
    if (only) {
      selected = new Set([id]);
      anchor = id;
    }
    restyle();
    if (only || !choosing()) sendSelection();
  }

  function extendTo(id: string): void {
    toggled = null;
    const from = indexOf(anchor ?? focused ?? id);
    const to = indexOf(id);
    const [low, high] = from <= to ? [from, to] : [to, from];
    selected = new Set(rows.slice(Math.max(low, 0), high + 1).filter((row) => !choosing() || row.choosable).map((row) => row.id));
    focused = id;
    restyle();
    sendSelection();
  }

  /**
   * The row last opened or closed, until a redraw draws it so, or until the user moves the focus or the selection: that
   * redraw keeps it where it is on screen.
   */
  let toggled: { id: string; open: boolean } | null = null;
  function expand(row: R, open: boolean): void {
    toggled = { id: row.id, open };
    post({ type: 'expand', id: row.id, open });
  }

  const api: TreeApi = { post, focus };

  let typed = '';
  let typedAt = 0;

  tree.addEventListener('keydown', (event) => {
    const at = indexOf(focused);
    const row = rows[at];
    const move = (index: number) => {
      toggled = null;
      const target = rows[Math.min(Math.max(index, 0), rows.length - 1)];
      if (!target) return;
      if (event.shiftKey && (!choosing() || mode === 'choose')) extendTo(target.id);
      else if (choosing()) {
        focused = target.id;
        restyle();
      } else focus(target.id, true);
    };
    const page = Math.max(1, Math.floor(tree.clientHeight / 22) - 1);
    switch (event.key) {
      case 'ArrowDown': move(at < 0 ? 0 : at + 1); break;
      case 'ArrowUp': move(at < 0 ? 0 : at - 1); break;
      case 'Home': move(0); break;
      case 'End': move(rows.length - 1); break;
      case 'PageDown': move(at + page); break;
      case 'PageUp': move(at - page); break;
      case 'ArrowRight':
        if (!row) return;
        if (row.expanded === false) expand(row, true);
        else if (row.expanded === true) move(at + 1);
        break;
      case 'ArrowLeft': {
        if (!row) return;
        if (row.expanded === true) { expand(row, false); break; }
        const parent = rows.slice(0, at).reverse().find((each) => each.level < row.level);
        if (parent) {
          if (choosing()) {
            focused = parent.id;
            restyle();
          } else focus(parent.id, true);
        }
        break;
      }
      case 'Enter':
      case ' ':
        if (!row) return;
        if (choosing()) pick(row, event.ctrlKey || event.metaKey, false);
        else if (event.key === 'Enter') post({ type: 'open', id: row.id });
        else hooks.space?.(row, api);
        break;
      case 'Escape':
        if (!choosing() || selected.size === 0) return;
        selected = new Set();
        restyle();
        sendSelection();
        break;
      default:
        if (!choosing() && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
          selected = new Set(rows.map((each) => each.id));
          restyle();
          sendSelection();
          break;
        }
        // Type to jump: the next row whose label starts with what was typed in the last second.
        if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
          typed = Date.now() - typedAt > 1000 ? event.key : typed + event.key;
          typedAt = Date.now();
          const order = [...rows.slice(at + (typed.length === 1 ? 1 : 0)), ...rows.slice(0, at + (typed.length === 1 ? 1 : 0))];
          const hit = order.find((each) => each.label.toLowerCase().startsWith(typed.toLowerCase()));
          if (hit) {
            if (choosing()) {
              focused = hit.id;
              restyle();
            } else focus(hit.id, true);
          }
          break;
        }
        return;
    }
    event.preventDefault();
  });

  // Focused from nothing (a click into the page), the first row in view, not the first row: going to the top
  // scrolled the page away from where the user was.
  tree.addEventListener('focus', () => {
    if (focused !== null || !rows[0]) return;
    const inView = rows[Math.min(Math.ceil(tree.scrollTop / ROW), rows.length - 1)]!;
    if (choosing()) {
      focused = rows.find((each) => selected.has(each.id))?.id ?? inView.id;
      restyle();
    } else focus(inView.id, true);
  });

  window.addEventListener('message', (event: MessageEvent<ToTreePage<R>>) => {
    const message = event.data;
    if (message?.type !== 'rows') return;
    // REQ-CMT-097: the place the user is at, before the rows change under it.
    const before = rows.map((row) => row.id);
    const scrolled = tree.scrollTop;
    const wasSelected = focused !== null && selected.has(focused);
    const previous = rows;
    rows = message.rows;
    parents = rows.some((row) => row.pin) ? pinParents(rows) : [];
    pinKey = '';
    actionTable = message.actions;
    mode = message.mode;
    hooks.received?.(message);
    tree.setAttribute('aria-label', message.filtered ? `${message.label}, ${message.filtered}` : message.label);
    filterStrip.hidden = message.filtered === null;
    filterStrip.textContent = filterStrip.title = message.filtered ?? '';
    if (filterShown !== undefined && filterShown !== message.filtered) liveRegion().textContent = message.filtered ?? 'Not filtered';
    filterShown = message.filtered;
    // What is still there stays selected and focused, as a tree keeps it by id across a refresh; the host's own
    // selection (a reveal) replaces it.
    const ids = new Map(rows.map((row, index) => [row.id, index]));
    if (message.selected) {
      selected = new Set(message.selected);
      if (message.focus !== undefined) focused = message.focus;
      anchor = focused;
    }
    // A staged file's row is gone from where it was (its staged row is another one, above): the rows in view stay where
    // they are on screen, and the focus, and with it the selection, is the row now in its place, not the top's.
    const kept = message.selected || before.length === 0 ? null
      : keptPlace(before, ids, Math.floor(scrolled / ROW), Math.floor((scrolled + tree.clientHeight - 1) / ROW), focused, toggled?.id ?? null);
    if (toggled && rows.every((row) => row.id !== toggled!.id || row.expanded === toggled!.open)) toggled = null;
    const moved = kept !== null && kept.focus !== focused && wasSelected && kept.focus !== null && !choosing()
      && (hooks.asked === undefined || previous.some((row) => row.id === focused && hooks.asked!(row)));
    if (kept) focused = kept.focus;
    if (moved) selected = new Set([focused!]);
    selected = new Set([...selected].filter((id) => ids.has(id) || choosing()));
    if (focused !== null && !ids.has(focused)) focused = null;
    tree.hidden = message.empty !== null;
    empty.hidden = message.empty === null;
    if (message.empty) {
      const text = element('p', undefined, message.empty.text);
      const links = message.empty.links.map((link) => {
        const button = element('button', 'link', link.label);
        button.type = 'button';
        button.addEventListener('click', () => post({ type: 'link', command: link.command }));
        return button;
      });
      empty.replaceChildren(text, ...(message.empty.detail ? [element('p', 'detail', message.empty.detail)] : []), ...links);
    }
    // A refresh, an open or a close keeps the scroll position; only a focused row that was in view stays in view.
    draw(kept === null || kept.follow);
    if (kept && !tree.hidden) {
      tree.scrollTop = scrolled + kept.shift * ROW;
      if (rows.length > WHOLE) slice();
      restyle(kept.follow);
      if (moved) sendSelection();
    }
  });

  window.addEventListener('resize', schedule);
  post({ type: 'ready' });
  return api;
}
