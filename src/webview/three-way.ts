/**
 * The three-pane comparison (REQ-DIF-050…055).
 *
 * Every answer — which lines are changed, where the links go, where the other panes scroll
 * to, where Next Change stops — comes from `core/diff/three-way-view`, which is unit-tested.
 * This file only builds the elements and wires the events.
 */

import { characterCode, HIDDEN_CHARACTERS, visibleText } from '../core/l10n/shown';
import { iconButton, setPressed } from './icons';
import { findKey, pageFindWidget, type FindTarget } from './find';
import type { FindMatch, FindRange } from '../core/diff/find';
import { ChangeMap } from './change-map';
import { threeWayBlocks } from '../core/diff/change-map';
import { lineClass, gapClass, classNames, edgeClass } from '../core/diff/kinds';
import { BLAME_TEXT, markNoBlame, whyTooltip } from './blame-cells';
import { drawStrip, type StripSide } from './blame-strip';
import type { BlameColumn } from '../core/blame/columns';
import {
  bandPath, changeStops, gapLines, lineKinds, nextStop, splitLines, syncedLines,
  type PaneIndex, type ThreeWayData,
} from '../core/diff/three-way-view';
import { lineAtY, middleLine, scrollTopFor } from '../core/diff/scroll-sync';
import { rowsGeometry, ownScroll, placeScroll } from './column-geometry';
import { lineToPaint, requestWindow } from '../core/theme/paint';
import { linesInView, NO_WRAP, pageWrap, sameWrap, type Wrap } from '../core/diff/word-wrap';
import { TokenColours } from './token-colours';
import { guardSelection } from './selection';
import { openLinks } from './links';
import { keepSelectAllInFields } from './select-all';
import { isKey, keysOf, selectAllOf } from './editor-keys';
import { setSelectAllKeys } from './select-all';

// REQ-DIF-116: Ctrl+A selects the text of the pane with the focus, else the middle one; the line
// numbers are `user-select: none`, so they stay out of it and out of a copy.
keepSelectAllInFields(() => {
  const scroller = scrollers.find((each) => each.contains(document.activeElement)) ?? scrollers[1];
  const lines = scroller?.querySelector('.tw-lines');
  if (!scroller || !lines) return false;
  scroller.focus({ preventScroll: true });
  window.getSelection()?.selectAllChildren(lines);
  return true;
});

// The selected text's colour, when the theme's own would not read.
guardSelection();

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): { scrollTop?: number[] } | undefined;
  setState(state: { scrollTop: number[] }): void;
}
declare function acquireVsCodeApi(): VsCodeApi;
const vscode = acquireVsCodeApi();

const LINK_WIDTH = 48;
const SVG = 'http://www.w3.org/2000/svg';

const data = JSON.parse(document.getElementById('three-way-data')?.textContent ?? 'null') as ThreeWayData;
const root = document.getElementById('three-way') as HTMLElement;

const toolbar = document.createElement('div');
toolbar.className = 'tw-toolbar';
const status = document.createElement('span');
status.className = 'tw-status';
status.setAttribute('role', 'status');
status.setAttribute('aria-live', 'polite');
const stops = changeStops(data);
// REQ-DIF-055: the tooltip names the key the binding holds, or none.
const keys = (data as unknown as { keys?: Record<string, string | undefined> }).keys ?? {};
const titled = (text: string, key: string | undefined): string => (key ? `${text} (${key})` : text);
/** REQ-BLM-030: the Blame toggle; the host keeps its state per tab and answers with the rows. */
let blameShown = false;
const blameButton = iconButton('blame', BLAME_TEXT.label, BLAME_TEXT.show, () => vscode.postMessage({ type: 'blame', show: !blameShown }));
setPressed(blameButton, false, 'blame');
blameButton.setAttribute('aria-label', BLAME_TEXT.aria);
toolbar.append(
  iconButton('up', 'Previous Change', titled('Previous Change', keys.previousChange), () => go(-1)),
  iconButton('down', 'Next Change', titled('Next Change', keys.nextChange), () => go(1)),
  blameButton,
  status,
);
status.textContent = stops.length === 0 ? 'No changes' : `${stops.length} change${stops.length === 1 ? '' : 's'}`;

const grid = document.createElement('div');
grid.className = 'tw-grid';
root.append(toolbar, grid);

const scrollers: HTMLElement[] = [];
/** REQ-DIF-113: the user's editing keys, from the host; VS Code's defaults until it has said. */
let editorKeys: Record<string, string> = { 'Ctrl-Home': 'cursorDocStart', 'Ctrl-End': 'cursorDocEnd' };
const links: SVGSVGElement[] = [];
/** REQ-BLM-032: each pair's blame strip, left blame | link band | right blame, as in the side-by-side diff. */
const strips: { readonly layer: HTMLElement; readonly band: HTMLElement }[] = [];
let blamePanes: readonly (BlameColumn | undefined)[] | null = null;
/**
 * Writes the pieces of one line, in order, into an element. A hidden character stays in the text, as the offsets of the
 * search, the links and a copy count it; the style sheet draws its code over it.
 */
function lineWriter(text: string): (into: HTMLElement, from: number, to: number) => void {
  const hidden = [...text.matchAll(HIDDEN_CHARACTERS)];
  let next = 0;
  return (into, from, to) => {
    let at = from;
    for (let found = hidden[next]; found && found.index < to; found = hidden[(next += 1)]) {
      const mark = document.createElement('span');
      mark.className = 'hidden-character';
      mark.dataset.code = characterCode(found[0].codePointAt(0) ?? 0);
      const end = Math.min(found.index + found[0].length, to);
      mark.textContent = text.slice(found.index, end);
      into.append(text.slice(at, found.index), mark);
      at = end;
    }
    if (at < to) into.append(text.slice(at, to));
  };
}

/** Each pane's line texts and the elements that show them, so a line can be repainted. */
const paneLines: string[][] = [];
const paneCells: HTMLElement[][] = [];

data.panes.forEach((pane, index) => {
  if (index > 0) {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'tw-link');
    svg.setAttribute('aria-hidden', 'true');
    links.push(svg);
    const strip = document.createElement('div');
    strip.className = 'tw-strip';
    const layer = document.createElement('div');
    layer.className = 'blame-strip';
    const band = document.createElement('div');
    band.className = 'tw-strip-band';
    band.append(svg);
    strip.append(layer, band);
    strips.push({ layer, band });
    grid.append(strip);
  }
  const column = document.createElement('section');
  // REQ-DIF-117: a pane headed read-only is tinted.
  column.className = pane.readOnly ? 'tw-pane tw-ro' : 'tw-pane';
  const title = visibleText(pane.title);
  column.setAttribute('aria-label', title);
  const heading = document.createElement('h2');
  heading.className = 'tw-head';
  heading.textContent = pane.readOnly ? `${title} (read-only)` : title;
  const scroller = document.createElement('div');
  scroller.className = 'tw-scroll';
  scroller.tabIndex = 0;
  const lines = splitLines(pane.text);
  const kinds = lineKinds(data, index as PaneIndex, lines.length);
  const body = document.createElement('div');
  body.className = 'tw-lines';
  paneLines[index] = lines;
  paneCells[index] = [];
  lines.forEach((text, line) => {
    const row = document.createElement('div');
    // REQ-DIF-123: a block's first and last row carry its rounded corners.
    const kind = kinds[line];
    row.className = classNames('tw-line', kind && `tw-${kind}`, kind && edgeClass(kinds[line - 1] !== kind, kinds[line + 1] !== kind));
    const number = document.createElement('span');
    number.className = 'tw-no';
    number.textContent = String(line + 1);
    const content = document.createElement('span');
    content.className = 'tw-text';
    lineWriter(text)(content, 0, text.length);
    paneCells[index]![line] = content;
    row.append(number, content);
    body.append(row);
  });
  // REQ-DIF-051: the insertion points, as the side-by-side view draws them.
  for (const gap of gapLines(data, index as PaneIndex)) {
    const row = body.children[Math.min(gap.line, lines.length - 1)] as HTMLElement | undefined;
    row?.classList.add(gap.line >= lines.length ? 'tw-gap-below' : 'tw-gap-above', gapClass(gap));
  }
  openLinks(body, (node, offset) => {
    const cell = node.parentElement?.closest('.tw-text');
    if (!cell) return null;
    const before = document.createRange();
    before.setStart(cell, 0);
    before.setEnd(node, offset);
    return { text: cell.textContent ?? '', column: before.toString().length };
  }, (url) => vscode.postMessage({ type: 'openLink', url }));
  scroller.append(body);
  column.append(heading, scroller);
  grid.append(column);
  scrollers.push(scroller);
});

/** A pane's rows as drawn: where each line is, not `lineHeight × line`. */
const geometry = (pane: number) => rowsGeometry(scrollers[pane] as HTMLElement, scrollers[pane]?.firstElementChild?.children ?? []);

/** One editor character's width in the strip's font, measured once. */
let charWidth = 0;
function measureChar(layer: HTMLElement): number {
  if (charWidth) return charWidth;
  const probe = document.createElement('span');
  probe.textContent = '0'.repeat(100);
  probe.style.visibility = 'hidden';
  layer.append(probe);
  charWidth = probe.getBoundingClientRect().width / 100 || 7;
  probe.remove();
  return charWidth;
}

/** A pane as one side of a strip: its lines in view and their tops against the strip's `layer`. */
function stripSide(pane: number, layer: HTMLElement): StripSide {
  const scroller = scrollers[pane] as HTMLElement;
  const column = geometry(pane);
  const shift = scroller.getBoundingClientRect().top - layer.getBoundingClientRect().top - scroller.scrollTop;
  const [top, bottom] = [scroller.scrollTop, scroller.scrollTop + scroller.clientHeight];
  const from = Math.min(Math.floor(lineAtY(column, top)), Math.max(0, column.lines - 1));
  const to = Math.min(Math.ceil(lineAtY(column, bottom)), column.lines - 1);
  // The lines wholly in view: a run's name goes on its first one.
  const first = column.top(from) < top - 0.5 ? from + 1 : from;
  let end = to + 1;
  while (end > first && column.top(end) > bottom + 0.5) end -= 1;
  return { lines: column.lines, from, to, shown: [first, end], top: (line) => column.top(line) + shift, charWidth: measureChar(layer) };
}

/** REQ-DIF-052: redraw the bands from the panes' current scroll positions; REQ-BLM-032: and the blame strips. */
function draw(): void {
  maps.forEach((map, pane) => map.draw(geometry(pane)));
  // The two strips together at most 30 % of the compare, 15 % each (REQ-BLM-032).
  const widths = strips.map(({ layer, band }, pair) => {
    const panes = blameShown && blamePanes ? [blamePanes[pair], blamePanes[pair + 1]] : null;
    const [wl, wr] = drawStrip(layer, panes, data.links[pair as 0 | 1], [stripSide(pair, layer), stripSide(pair + 1, layer)], grid.clientWidth / 2, LINK_WIDTH);
    band.style.left = `${wl}px`;
    // The strip's two 1 px edges (three-way.css) are outside it.
    return wl + LINK_WIDTH + wr + 2;
  });
  const columns = `minmax(0, 1fr) ${widths[0]}px minmax(0, 1fr) ${widths[1]}px minmax(0, 1fr)`;
  if (grid.style.gridTemplateColumns !== columns) {
    grid.style.gridTemplateColumns = columns;
    requestAnimationFrame(draw);
  }
  links.forEach((svg, pair) => {
    const left = scrollers[pair] as HTMLElement;
    const right = scrollers[pair + 1] as HTMLElement;
    // The lines start below each pane's heading; the band column starts at the grid's top.
    const offset = left.getBoundingClientRect().top - svg.getBoundingClientRect().top;
    svg.replaceChildren();
    svg.setAttribute('viewBox', `0 ${-offset} ${LINK_WIDTH} ${svg.clientHeight}`);
    const [above, below] = [geometry(pair), geometry(pair + 1)];
    for (const chunk of data.links[pair as 0 | 1]) {
      const path = document.createElementNS(SVG, 'path');
      path.setAttribute('d', bandPath(chunk, (line) => above.top(line) - left.scrollTop, (line) => below.top(line) - right.scrollTop, LINK_WIDTH));
      path.setAttribute('class', `tw-band ${lineClass(chunk)}`);
      svg.append(path);
    }
  });
}

/** REQ-DIF-053: the other panes follow, at the middle of the view; a synced scroll is ignored. */
scrollers.forEach((scroller, index) => {
  scroller.addEventListener('scroll', () => {
    if (ownScroll(scroller)) return;
    // From the rows as drawn, not `lineHeight × line` (core/diff/scroll-sync).
    follow(index as PaneIndex, middleLine(geometry(index)));
  });
});

/** Every pane but `skip` (the scrolled one, by default; -1 for none) put at `line` of pane `from`, through the alignment. */
function follow(from: PaneIndex, line: number, skip: number = from): void {
  syncedLines(data, from, line).forEach((at, other) => {
    if (other === skip) return;
    placeScroll(scrollers[other] as HTMLElement, scrollTopFor(geometry(other), at));
  });
  requestAnimationFrame(() => {
    draw();
    // REQ-DIF-092: the host redraws the page as the file is typed into; it opens where it was.
    vscode.setState({ scrollTop: scrollers.map((each) => each.scrollTop) });
  });
}

/**
 * REQ-DIF-059: each pane's change map, its only vertical scrollbar, a click or a drag
 * putting that place at the middle of every pane. Each pane maps every change of the file in its own
 * lines: its own differences, and the far pair's carried over through the alignment (`threeWayBlocks`).
 */
const maps = scrollers.map((scroller, pane) => {
  const map = new ChangeMap(scroller.parentElement as HTMLElement, scroller, (line) => follow(pane as PaneIndex, line, -1));
  map.setBlocks(threeWayBlocks(data.links, pane as PaneIndex), paneLines[pane]?.length ?? 0);
  return map;
});
vscode.getState()?.scrollTop?.forEach((top, index) => {
  if (scrollers[index]) (scrollers[index] as HTMLElement).scrollTop = top;
});

/** REQ-DIF-055: the middle pane's line at the top third is "where we are". */
let current = -1;
function go(direction: 1 | -1): void {
  const stop = nextStop(stops, current, direction);
  if (stop === null) {
    status.textContent = direction === 1 ? 'No more changes below' : 'No more changes above';
    return;
  }
  current = stop;
  const middle = scrollers[1] as HTMLElement;
  middle.scrollTop = Math.max(0, geometry(1).top(stop) - middle.clientHeight / 3);
  status.textContent = `Change ${stops.indexOf(stop) + 1} of ${stops.length}`;
}

// A fresh view opens at its first change. A redraw (REQ-DIF-092) has the scroll
// position the user left, in the state restored above, and keeps it.
if (!vscode.getState()) go(1);

// REQ-DIF-102: the page's one find widget, in the pane whose text has the focus. The matches are
// drawn with the CSS Custom Highlight API, so the lines' own elements (and their syntax colours) stay as they are.
// Every pane is read only: no Replace (REQ-DIF-110).
const finder = pageFindWidget((history) => vscode.postMessage({ type: 'findHistory', history }));
const highlights = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
const Highlighter = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
/** The find widget's matches drawn in the one pane it searches. */
let repaintFind: (() => void) | undefined;

function paneFindTarget(pane: number): FindTarget | undefined {
  const scroller = scrollers[pane];
  const column = scroller?.parentElement;
  if (!scroller || !column) return undefined;
  let matches: readonly FindMatch[] = [];
  let selected: FindMatch | undefined;
  let range: FindRange | undefined;
  const rows = (): HTMLElement[] => [...scroller.querySelectorAll<HTMLElement>('.tw-line')];
  const lineOf = (node: Node | null): number => {
    const cell = (node instanceof Element ? node : node?.parentElement)?.closest('.tw-line');
    return cell ? rows().indexOf(cell as HTMLElement) : -1;
  };
  const textRange = (match: FindMatch): Range | undefined => {
    const cell = paneCells[pane]?.[match.line];
    if (!cell) return undefined;
    // The cell's text may be split into coloured spans: walk its text nodes to the offsets.
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    const made = document.createRange();
    let at = 0;
    let started = false;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const length = node.textContent?.length ?? 0;
      if (!started && match.from <= at + length) { made.setStart(node, match.from - at); started = true; }
      if (started && match.to <= at + length) { made.setEnd(node, match.to - at); return made; }
      at += length;
    }
    return undefined;
  };
  // The current match's outline: one box over its client rects, in the scroller's content coordinates.
  const outline = document.createElement('div');
  outline.className = 'find-current-box';
  // The ranges again, from the text as it is now: the syntax colours redraw a line's text, and a
  // range over the old text collapses and draws nothing.
  const repaint = (): void => {
    if (!highlights || !Highlighter) return;
    highlights.set('find-match', new Highlighter(...matches.map(textRange).filter((each): each is Range => each !== undefined)));
    const current = selected && textRange(selected);
    if (current) highlights.set('find-match-current', new Highlighter(current)); else highlights.delete('find-match-current');
    const rects = current ? [...current.getClientRects()] : [];
    if (rects.length === 0) { outline.remove(); return; }
    const origin = scroller.getBoundingClientRect();
    const left = Math.min(...rects.map((each) => each.left));
    const top = Math.min(...rects.map((each) => each.top));
    Object.assign(outline.style, {
      left: `${left - origin.left + scroller.scrollLeft}px`,
      top: `${top - origin.top + scroller.scrollTop}px`,
      width: `${Math.max(...rects.map((each) => each.right)) - left}px`,
      height: `${Math.max(...rects.map((each) => each.bottom)) - top}px`,
    });
    if (!outline.isConnected) scroller.append(outline);
  };
  const drawRange = (): void => {
    rows().forEach((row, line) => row.classList.toggle('find-range', range !== undefined && line >= range.fromLine && line <= range.toLine));
  };
  const lines = (): readonly string[] => paneLines[pane] ?? [];
  return {
    name: data.panes[pane]?.title ?? '',
    editable: false,
    column,
    scroller,
    lines,
    selectedText: () => {
      const selection = window.getSelection();
      const text = selection && scroller.contains(selection.anchorNode) ? selection.toString() : '';
      return text.includes('\n') ? '' : text;
    },
    takeRange: () => {
      const selection = window.getSelection();
      const inside = selection && scroller.contains(selection.anchorNode);
      const ends = inside ? [lineOf(selection.anchorNode), lineOf(selection.focusNode)].filter((each) => each >= 0) : [];
      // No selection: the line of the current match, else the first line in view.
      const fallback = selected?.line ?? Math.max(0, rows().findIndex((row) => row.getBoundingClientRect().bottom > scroller.getBoundingClientRect().top));
      const first = ends.length > 0 ? Math.min(...ends) : fallback;
      const last = ends.length > 0 ? Math.max(...ends) : fallback;
      range = { fromLine: first, fromCh: 0, toLine: last, toCh: lines()[last]?.length ?? 0 };
      drawRange();
    },
    dropRange: () => { range = undefined; drawRange(); },
    range: () => range,
    show: (found, current) => {
      matches = found;
      selected = current >= 0 ? found[current] : undefined;
      const all = rows();
      for (const row of all) row.classList.remove('find-match', 'find-match-current');
      for (const match of found) all[match.line]?.classList.add('find-match');
      if (selected) all[selected.line]?.classList.add('find-match-current');
      repaintFind = repaint;
      repaint();
      // REQ-DIF-112: the matches on the pane's change map.
      maps[pane]?.setFinds(found.map((match) => match.line), selected?.line ?? null, lines().length);
    },
    reveal: (match) => {
      selected = match;
      rows()[match.line]?.scrollIntoView({ block: 'center' });
    },
    clear: () => {
      matches = [];
      selected = undefined;
      outline.remove();
      highlights?.delete('find-match');
      highlights?.delete('find-match-current');
      for (const row of rows()) row.classList.remove('find-match', 'find-match-current');
      if (repaintFind === repaint) repaintFind = undefined;
      maps[pane]?.setFinds([], null, lines().length);
    },
    focusText: () => scroller.focus(),
    onChange: () => undefined,
  };
}
const findTargets = scrollers.map((_, pane) => paneFindTarget(pane));

document.addEventListener('keydown', (event) => {
  const pane = scrollers.findIndex((scroller) => scroller.contains(document.activeElement));
  const open = finder.openIn;
  if (findKey(finder, event, pane >= 0 ? findTargets[pane] : open ?? findTargets[scrollers.length - 1])) return;
  // REQ-DIF-113: the side-by-side view's Ctrl+D/Ctrl+E are gone, so Ctrl+D means what VS Code says
  // everywhere; Alt+Up/Down are the change keys (contributed, REQ-DIF-055). With no caret here, of the user's editing
  // keys only Go to Top / Go to Bottom apply: the pane with the focus, else the middle one, and the others follow.
  const run = Object.entries(editorKeys).find(([key]) => isKey(event, key))?.[1];
  if (run !== 'cursorDocStart' && run !== 'cursorDocEnd') return;
  event.preventDefault();
  event.stopPropagation();
  const scroller = scrollers[pane >= 0 ? pane : 1];
  if (scroller) scroller.scrollTop = run === 'cursorDocStart' ? 0 : scroller.scrollHeight;
  // In the capture phase, as `keepSelectAllInFields` (select-all.ts): stopped before the document, VS Code's frame
  // does not forward the key to the workbench as well.
}, true);

// --- Syntax colours (REQ-DIF-058) ------------------------------------------------------

const generation = Number(root.dataset.generation ?? 0);
const colours = new TokenColours(root, generation, 3);

/** A line's text again, as plain text and coloured pieces: `textContent` only, never markup. */
function paintLine(pane: number, line: number, quads: unknown): void {
  const cell = paneCells[pane]?.[line];
  const text = paneLines[pane]?.[line];
  if (!cell || text === undefined) return;
  const write = lineWriter(text);
  cell.replaceChildren();
  let at = 0;
  for (const span of lineToPaint(quads, text.length, colours.colours)) {
    if (span.from < at) continue;
    write(cell, at, span.from);
    const coloured = document.createElement('span');
    coloured.className = span.className;
    write(coloured, span.from, span.to);
    cell.append(coloured);
    at = span.to;
  }
  write(cell, at, text.length);
}

// --- Word wrap (REQ-DIF-107) ---------------------------------------------------------------

let wrapShown: Wrap = NO_WRAP;
/** The host's wrap, checked: each pane stays at the line in its middle, which a wrap moves. */
function wrapPanes(raw: unknown): void {
  const wrap = pageWrap(raw);
  if (!wrap || sameWrap(wrap, wrapShown)) return;
  wrapShown = wrap;
  const middles = scrollers.map((_, pane) => middleLine(geometry(pane)));
  grid.dataset['wrap'] = wrap.mode;
  grid.style.setProperty('--tw-wrap-column', `${wrap.column}ch`);
  scrollers.forEach((scroller, pane) => placeScroll(scroller, scrollTopFor(geometry(pane), middles[pane] ?? 0)));
  requestAnimationFrame(draw);
  requestTokens(0);
}

let requestTimer: ReturnType<typeof setTimeout> | undefined;
/** Ask for every pane's lines on screen and a screen either side, once the scrolling stops. */
function requestTokens(delay = 100): void {
  clearTimeout(requestTimer);
  requestTimer = setTimeout(() => {
    scrollers.forEach((_, pane) => {
      // REQ-DIF-107: from the lines as drawn; a wrapped line is taller than one.
      const { first, last } = linesInView(geometry(pane));
      const window = requestWindow(first, last, paneLines[pane]?.length ?? 0, last - first);
      vscode.postMessage({ type: 'requestTokens', pane, from: window.from, to: window.to, generation });
    });
  }, delay);
}

/** The host's answer: the strips between the panes name each pair's blame (REQ-BLM-032), or are emptied. */
function showBlame(show: boolean, panes: readonly (BlameColumn | undefined)[] | null): void {
  blameShown = show;
  blamePanes = panes;
  setPressed(blameButton, show, 'blame');
  blameButton.title = whyTooltip(show, panes, data.panes.map((pane) => pane.title));
  markNoBlame([...document.querySelectorAll('#three-way .tw-head')], show, panes);
  requestAnimationFrame(draw);
}
// REQ-BLM-031: a click on an annotation shows its commit.
grid.addEventListener('click', (event) => {
  const commit = (event.target as Element | null)?.closest<HTMLElement>('.blame-cell')?.dataset['commit'];
  if (commit) vscode.postMessage({ type: 'showCommit', commit });
});

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  const message = event.data as { type?: unknown; pane?: unknown; generation?: unknown; answer?: unknown; direction?: unknown };
  if (message.type === 'blame') {
    const answer = event.data as { show?: unknown; panes?: BlameColumn[] | null };
    showBlame(answer.show === true, answer.panes ?? null);
    return;
  }
  if (message.type === 'key') {
    if (message.direction === 1 || message.direction === -1) go(message.direction);
    return;
  }
  if (message.type === 'retheme') {
    requestTokens(50);
    return;
  }
  if (message.type === 'keys') {
    editorKeys = keysOf((event.data as { keys?: unknown }).keys);
    setSelectAllKeys(selectAllOf(editorKeys));
    return;
  }
  if (message.type === 'wrap') {
    wrapPanes((event.data as { wrap?: unknown }).wrap);
    return;
  }
  if (message.type !== 'tokens') return;
  const accepted = colours.accept(message);
  if (!accepted) return;
  for (let line = accepted.from; line < accepted.to; line++) paintLine(accepted.pane, line, accepted.lines.get(line));
  if (finder.openIn === findTargets[accepted.pane]) repaintFind?.();
  // The tokeniser's budget ran out first: the rest of the window is asked for again.
  if (accepted.partial) requestTokens(0);
});
scrollers.forEach((scroller) => scroller.addEventListener('scroll', () => requestTokens()));
requestTokens(0);

window.addEventListener('resize', draw);
requestAnimationFrame(draw);
vscode.postMessage({ type: 'ready', changes: stops.length });
