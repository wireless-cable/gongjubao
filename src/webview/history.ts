/**
 * The History view's accordion (REQ-HIS-032).
 *
 * A webview because a `TreeItem` carries no content — checked against the typings, and stated
 * in the requirement — so a diff with selectable lines cannot live in a tree row. What that
 * costs is everything the native tree gave for free, and the two that matter most are rebuilt
 * here deliberately rather than left out:
 *
 * - **REQ-A11Y-003**: the rows are a `listbox` of `option`s, each with an accessible name
 *   carrying subject, author and date, and `aria-expanded` on the one that is open. A screen
 *   reader moving down the list says who wrote each revision without opening it.
 * - **REQ-A11Y-001**: exactly one row is in the tab order, the arrows move between rows,
 *   Enter and Space activate, and Escape closes the open diff. The graph's webview learnt what
 *   a hand-built menu gets wrong about focus; the row menu is VS Code's own, opened by keyboard
 *   as well as by right-click, and VS Code returns focus to the row when it closes.
 */

import { toggleExpansion, type Expansion } from '../core/history/accordion';
import { historyContext, type FromHistory, type HistoryRow, type ToHistory } from '../core/history/protocol';
import { WaitingIndicator } from './waiting';
import { reportFocus } from './page-focus';
import type { PageFocus } from '../core/page-focus';
import { guardSelection } from './selection';
import { questions } from './question';
import type { FromQuestion } from '../core/question';

// The selected text's colour, when the theme's own would not read.
guardSelection();

interface VsCodeApi {
  postMessage(message: FromHistory | PageFocus | FromQuestion | { type: 'questions-ready' }): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();
reportFocus((message) => vscode.postMessage(message));
/** REQ-BLM-034: the mark on a revision the ignore-revs file lists (the page's words are English, as its others). */
const IGNORED_BY_BLAME = 'ignored by blame';
const list = document.getElementById('rows') as HTMLDivElement;
const tabsRow = document.getElementById('tabs') as HTMLDivElement;

/**
 * REQ-NTF-013's indicator, attached above the rows.
 *
 * Above rather than inside the list, because `render()` empties the list on every message
 * and an indicator living in there would be destroyed by the first partial result — which is
 * exactly the moment a long stream is still running and still worth reporting.
 */
const waiting = new WaitingIndicator(list, 'Loading history…');
waiting.attach(list.parentElement ?? document.body);

/**
 * The open row's diff on its way (DESIGN §8.1): an empty region, so nothing under 300 ms and then
 * the overlay with the label. The panel is made again on every render, so it is asked for by its id.
 */
const diffWaiting = new WaitingIndicator(() => (open ? document.getElementById(`diff-${open}`) : null), 'Loading changes…');
diffWaiting.attach(document.body);
let diffWaitingFor: string | null = null;

let rows: readonly HistoryRow[] = [];
/**
 * Which row's diff is open.
 *
 * **Not persisted here, and that is the fix rather than an omission.** This was
 * `vscode.getState()?.open`, on the reasoning that the page should remember its own
 * accordion across the reload REQ-ARC-033 causes. Measured in a rendered window: it does not
 * — after switching to the Explorer and back the page came up with no state, the row
 * collapsed, and the extension went on believing it was open. The extension's copy is the
 * better authority anyway, because it is the side holding the diff, so every `rows` message
 * carries it and this follows. Set optimistically on a click as well, so the panel appears
 * without waiting a round trip.
 */
let open: Expansion = null;
let focused: string | null = null;
/**
 * REQ-HIS-027: the second selected revision, for comparing two.
 *
 * A tree got this from `canSelectMany`; a webview has to mean it. Ctrl/Cmd-click marks a
 * second row without opening it, which keeps the accordion's "at most one open" rule intact —
 * selecting two revisions to compare is not the same act as reading one of them.
 */
let marked: string | null = null;
/** The diff for whichever row is open, keyed so a late reply for a closed row is dropped. All are of `path`. */
let diffs = new Map<string, { diff: string; note: string | null }>();
/** The file whose history the rows are. */
let path: string | null = null;

const post = (message: FromHistory): void => vscode.postMessage(message);

/** The row element for a hash, if it is rendered. */
const rowOf = (hash: string): HTMLElement | null =>
  list.querySelector(`[data-hash="${CSS.escape(hash)}"]`);

function activate(hash: string): void {
  const next = toggleExpansion(open, hash);
  open = next;
  if (next && !diffs.has(next)) post({ kind: 'activate', hash: next });
  render();
}

/**
 * The selected lines of the open diff, in the diff's new-file coordinates.
 *
 * Read from the rendered lines rather than from a text selection offset: each line carries the
 * number it has in the new file, so a selection that starts mid-line or crosses a hunk header
 * still reports the lines a user would name. Returns `undefined` for "no selection", which the
 * extension reads as the whole change.
 */
function selectedRanges(): Array<{ start: number; end: number }> | undefined {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return undefined;
  const numbers: number[] = [];
  for (const line of list.querySelectorAll('.diff-line')) {
    const value = Number((line as HTMLElement).dataset.newLine ?? '');
    if (!Number.isFinite(value) || value <= 0) continue;
    if (selection.containsNode(line, true)) numbers.push(value);
  }
  if (numbers.length === 0) return undefined;
  // Contiguous runs, so two separate selections stay two ranges rather than becoming one that
  // swallows everything between them.
  numbers.sort((a, b) => a - b);
  const ranges: Array<{ start: number; end: number }> = [];
  for (const value of numbers) {
    const last = ranges.at(-1);
    if (last && value === last.end + 1) last.end = value;
    else ranges.push({ start: value, end: value });
  }
  return ranges;
}

// --- The context menu ------------------------------------------------------------------

/**
 * The row menu is VS Code's own. This runs before VS Code's listener, on the way up, and writes the
 * context its `webview/context` contributions read (`data-vscode-context`): the row, the diff lines selected, the
 * second revision marked. Not `preventDefault`: that would tell VS Code the page drew its own menu.
 */
function prepareMenu(element: HTMLElement, hash: string): void {
  element.dataset.vscodeContext = JSON.stringify(historyContext({ hash, lines: selectedRanges(), other: marked }));
}

/**
 * Open VS Code's menu on a row from the keyboard (REQ-A11Y-001), as the Log does: inside an Electron webview neither
 * `Shift+F10` nor the Menu key produces a `contextmenu` event, so the page dispatches one at the row's box.
 */
function openMenuFromKeyboard(element: HTMLElement): void {
  const box = element.getBoundingClientRect();
  element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 8, clientY: box.bottom }));
}

// --- Rendering -------------------------------------------------------------------------

function diffElement(hash: string): HTMLElement {
  const held = diffs.get(hash);
  const panel = document.createElement('div');
  panel.className = 'diff';
  panel.id = `diff-${hash}`;
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', `Changes in ${hash.slice(0, 8)}`);
  // No text while it waits; `diffWaiting` draws the shared indicator over the empty panel.
  if (!held) return panel;
  if (held.note) {
    const note = document.createElement('p');
    note.className = 'note';
    note.textContent = held.note;
    panel.append(note);
  }
  // New-file line numbers are tracked as the hunks are walked, which is what makes a selection
  // reportable in the coordinates `selectionFromRanges` expects.
  let newLine = 0;
  for (const text of held.diff.split('\n')) {
    const line = document.createElement('div');
    line.className = 'diff-line';
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (header) {
      newLine = Number(header[1]);
      line.classList.add('hunk');
    } else if (text.startsWith('+')) {
      line.classList.add('added');
      line.dataset.newLine = String(newLine);
      newLine += 1;
    } else if (text.startsWith('-')) {
      line.classList.add('removed');
      // Anchored at the next new line, which is where a cursor sits when someone selects "the
      // deleted line" — the same anchoring `selectionFromRanges` uses on the other side.
      line.dataset.newLine = String(newLine);
    } else if (text.startsWith(' ')) {
      line.dataset.newLine = String(newLine);
      newLine += 1;
    } else {
      line.classList.add('meta');
    }
    line.textContent = text;
    panel.append(line);
  }
  return panel;
}

function render(): void {
  // **Whether focus was ours, before the DOM it was in is thrown away.** `render` rebuilds
  // every row, so a row that had focus is destroyed and focus falls to `<body>` — a keyboard
  // user loses their place whenever the view updates, which REQ-A11Y-001 does not allow. It
  // happens on the ordinary path: activating a row renders once, and the diff arriving from
  // the extension renders again. Only restored when it was one of *our* rows: stealing focus
  // from wherever the user has since gone would be a worse defect than losing it.
  const hadFocus = document.activeElement instanceof HTMLElement
    && document.activeElement.classList.contains('row')
    ? document.activeElement.dataset.hash ?? null
    : null;

  tabsRow.replaceChildren();
  list.replaceChildren();

  // REQ-HIS-023: each tab is the Log's filter chip (`.filter-chip`, base.css), all on one line; a long
  // path gives way at its start, so the file name stays, and the full text is the tooltip and the accessible name.
  for (const [index, tab] of tabs.entries()) {
    const chip = document.createElement('span');
    chip.className = tab.active ? 'filter-chip active' : 'filter-chip';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tab';
    const text = tab.kind === 'following' ? `Following${tab.label ? `: ${tab.label}` : ''}` : tab.label;
    button.title = text;
    button.setAttribute('aria-pressed', String(tab.active));
    button.addEventListener('click', () => post({ kind: 'selectTab', index }));
    if (tab.kind === 'following') {
      const prefix = document.createElement('span');
      prefix.className = 'tab-prefix';
      prefix.textContent = tab.label ? 'Following: ' : 'Following';
      button.append(prefix);
    }
    if (tab.label) {
      // `direction: rtl` puts the ellipsis at the start (history.css); the `bdi` keeps the path's own order.
      const path = document.createElement('span');
      path.className = 'tab-path';
      const inner = document.createElement('bdi');
      inner.textContent = tab.label;
      path.append(inner);
      button.append(path);
    }
    chip.append(button);
    // DESIGN §11.9: the chip's padding selects the tab too; the ✕ is a button of its own and keeps its click.
    chip.addEventListener('click', (event) => { if (event.target === chip) button.click(); });
    if (tab.kind === 'pinned') {
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'tab-close';
      close.textContent = '✕';
      close.setAttribute('aria-label', `Close ${tab.label}`);
      close.addEventListener('click', () => post({ kind: 'closeTab', index }));
      chip.append(close);
    }
    tabsRow.append(chip);
  }

  if (emptyMessage !== null) {
    const message = document.createElement('p');
    message.className = 'empty';
    message.textContent = emptyMessage;
    list.append(message);
    if (trust !== undefined) {
      const button = document.createElement('button');
      button.textContent = trust;
      button.addEventListener('click', () => post({ kind: 'trustWithheld' }));
      message.append(' ', button);
    }
    return;
  }

  for (const row of rows) {
    const element = document.createElement('div');
    element.className = 'row';
    element.dataset.hash = row.hash;
    element.setAttribute('role', 'option');
    element.setAttribute('aria-selected', String(row.hash === open || row.hash === marked));
    if (row.hash === marked) element.classList.add('marked');
    // REQ-A11Y-001: exactly one row in the tab order, and it is the one the arrows last left.
    element.tabIndex = row.hash === (focused ?? rows[0]?.hash) ? 0 : -1;
    // REQ-A11Y-003: the whole row in one accessible name, so a reader moving down the list
    // hears who wrote each revision without stepping into it.
    element.setAttribute('aria-label',
      `${row.subject}, ${row.author}, ${row.date}, ${row.hash.slice(0, 8)}`
      + (row.rename ? `, renamed from ${row.rename.from}` : '')
      + (row.ignored ? `, ${IGNORED_BY_BLAME}` : ''));

    if (!row.terminal) {
      element.setAttribute('aria-expanded', String(row.hash === open));
      if (row.hash === open) element.setAttribute('aria-controls', `diff-${row.hash}`);
      element.addEventListener('click', (event) => {
        focused = row.hash;
        if (event.ctrlKey || event.metaKey) {
          // Marked, not opened: two revisions selected for comparison, which REQ-HIS-032's
          // one-open rule has nothing to say about.
          marked = marked === row.hash ? null : row.hash;
          render();
          return;
        }
        activate(row.hash);
      });
      element.addEventListener('contextmenu', () => {
        focused = row.hash;
        // The context first: opening the row redraws the list, and the selected lines are the open diff's.
        prepareMenu(element, row.hash);
        // Right-clicking a closed row opens it first: the menu acts on the change being
        // reviewed, and offering it over a row whose diff nobody has seen is a trap.
        if (open !== row.hash) activate(row.hash);
      });
    }

    const subject = document.createElement('span');
    subject.className = 'subject';
    subject.textContent = row.subject;
    if (row.ignored) {
      const mark = document.createElement('span');
      mark.className = 'ignored-mark';
      mark.textContent = IGNORED_BY_BLAME;
      // Before the subject, where a long one cannot cut it off.
      subject.prepend(mark, ' ');
    }
    const meta = document.createElement('span');
    meta.className = 'meta';
    meta.textContent = `${row.author} · ${row.date} · ${row.hash.slice(0, 8)}`;
    element.append(subject, meta);
    if (row.rename) {
      const marker = document.createElement('span');
      marker.className = 'rename';
      marker.textContent = '→';
      marker.title = `Renamed ${row.rename.from} → ${row.rename.to}`;
      element.append(marker);
    }
    list.append(element);

    if (row.hash === open && !row.terminal) list.append(diffElement(row.hash));
  }
  const waitFor = open !== null && !diffs.has(open) && document.getElementById(`diff-${open}`) ? open : null;
  if (waitFor !== diffWaitingFor) {
    diffWaitingFor = waitFor;
    if (waitFor) diffWaiting.start(`diff:${waitFor}`);
    else diffWaiting.stop();
  }

  /**
   * REQ-PERF-012 and REQ-LOG-102: a bounded answer says it is bounded.
   *
   * The first screen asks git for a thousand revisions, because an unbounded
   * `git log --follow` on a long-lived file is eighteen seconds. A list that stopped at a
   * thousand and said nothing would be a partial history presented as a whole one — the
   * user would read "this file has 1 000 revisions" and be wrong.
   *
   * A button rather than an infinite scroll: each step is another walk of the repository,
   * and one that starts because the user reached the bottom is one they did not ask for.
   */
  if (truncated) {
    const more = document.createElement('button');
    more.type = 'button';
    more.className = 'more';
    more.textContent = `Showing the first ${rows.length} revisions — load more`;
    more.addEventListener('click', () => post({ kind: 'loadMore' }));
    list.append(more);
  }

  if (hadFocus !== null) rowOf(hadFocus)?.focus();
}

let tabs: readonly { label: string; kind: 'following' | 'pinned'; active: boolean }[] = [];
let emptyMessage: string | null = null;
let trust: string | undefined;
/** REQ-PERF-012: whether the history shown is a bounded first page rather than all of it. */
let truncated = false;

// --- Keyboard --------------------------------------------------------------------------

list.addEventListener('keydown', (event) => {
  const current = (event.target as HTMLElement).closest('.row') as HTMLElement | null;
  if (!current) return;
  const order = [...list.querySelectorAll('.row')] as HTMLElement[];
  const index = order.indexOf(current);
  const move = (to: number): void => {
    const next = order[Math.max(0, Math.min(order.length - 1, to))];
    if (!next) return;
    focused = next.dataset.hash ?? null;
    event.preventDefault();
    render();
    rowOf(focused ?? '')?.focus();
  };

  switch (event.key) {
    case 'ArrowDown': move(index + 1); return;
    case 'ArrowUp': move(index - 1); return;
    case 'Home': move(0); return;
    case 'End': move(order.length - 1); return;
    case 'Enter':
    case ' ': {
      event.preventDefault();
      const hash = current.dataset.hash;
      if (hash) {
        focused = hash;
        activate(hash);
        rowOf(hash)?.focus();
      }
      return;
    }
    case 'ContextMenu': {
      if (!current.dataset.hash) return;
      event.preventDefault();
      openMenuFromKeyboard(current);
      return;
    }
    case 'F10':
      if (!event.shiftKey || !current.dataset.hash) return;
      event.preventDefault();
      openMenuFromKeyboard(current);
      return;
    case 'Escape':
      if (open) {
        event.preventDefault();
        activate(open);
        rowOf(current.dataset.hash ?? '')?.focus();
      }
      return;
    default:
  }
});

window.addEventListener('message', (event: MessageEvent<ToHistory>) => {
  const message = event.data;
  if (message.kind === 'waiting') {
    // REQ-NTF-013. The indicator owns its own clock: the extension says when a wait begins
    // and ends, and everything between those two points is this page's arithmetic.
    if (message.waiting) waiting.start(message.key);
    else waiting.stop();
    return;
  }
  if (message.kind === 'rows') {
    rows = message.rows;
    tabs = message.tabs;
    emptyMessage = message.empty;
    trust = message.trust;
    truncated = message.truncated;
    /**
     * **The extension says which row is open, and this page believes it.**
     *
     * Not the other way round: a page that holds the expansion, persists it through
     * `setState`, and drops it whenever the incoming list does not contain it is wrong both
     * ways in a rendered window. The state does not survive the reload REQ-ARC-033
     * causes, and the list arrives in *chunks* — `load()` empties `entries` and refills it —
     * so "not in this list" means "not yet" far more often than it means "gone".
     *
     * The narrow cost is a publish already in flight when the user clicks: it carries the
     * previous value and undoes the click until the next one, which during a streaming load
     * is a few milliseconds. `render` draws a diff only under a row it actually finds, so an
     * `open` the current chunk has not reached yet simply shows nothing rather than dangling.
     */
    open = message.open;
    // One commit can be in the history of two files. The host sends the open row's diff of this one after the rows.
    if (message.path !== path) diffs.clear();
    path = message.path;
    // The open row's diff is **kept** whatever the list currently holds, for that same
    // reason: dropping it on a partial list is how the restored diff was lost after every
    // reload — the diff had already arrived and the next chunk threw it away.
    diffs = new Map([...diffs].filter(([hash]) => hash === open || rows.some((row) => row.hash === hash)));
    if (focused !== null && !rows.some((row) => row.hash === focused)) focused = null;
    if (marked !== null && !rows.some((row) => row.hash === marked)) marked = null;
    render();
    return;
  }
  if (message.kind === 'diff') {
    if (message.path !== path) return;
    diffs.set(message.hash, { diff: message.diff, note: message.note });
    if (open === message.hash) render();
  }
});

render();
// After a question whose row is gone, the focus goes to the row that Tab goes to.
questions((message) => vscode.postMessage(message), { focus: () => list.querySelector<HTMLElement>('[role="option"][tabindex="0"]')?.focus() });
vscode.postMessage({ type: 'questions-ready' });
