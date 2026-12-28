/**
 * The merge view's page (REQ-CNF-040…044): the three-way merge. The current branch on the left, incoming on the right (`merge.incomingSide` swaps
 * them), the merged text in the middle with a Base | Merged toggle; both side columns read-only.
 *
 * The page merges the three index stages itself (`core/conflicts/merge3`, unit-tested) and keeps
 * the merged text and every conflict's decisions in the merged editor's state: each take or deny is
 * a transaction, so CodeMirror's undo covers typing, takes and denies alike, and an unresolved
 * conflict — an orange CONFLICT box over its base text — cannot be typed into. A conflict is resolved
 * only when both of its sides are decided: take and take (in the order taken), take and deny, or
 * deny and deny (nothing). Save writes the text as it stands, each open conflict as git's markers, and the
 * view opens such a file where it was left (REQ-CNF-047); Save and Stage is refused while any CONFLICT is left.
 */

import { EditorState, type Extension, type TransactionSpec } from '@codemirror/state';
import { EditorView, Decoration, keymap, lineNumbers, drawSelection, highlightActiveLine } from '@codemirror/view';
import { history, selectAll } from '@codemirror/commands';
import { applyEditorKeys, baseKeymap, initialEditorKeys } from './editor-keys';
import { editorFindTarget, findKey, findMarks, pageFindWidget } from './find';
import type { Decision, Side } from '../core/conflicts/merge3';
import { mergeModel, resumeModel, conflictExtensions, boxes, setBox, remaining, decide, acceptAll, resolveAutomatically, conflictsLeft, nextConflict, savedText, blockChange, openBoxLines, boxLines } from './merge-state';
import { lineChunks, mapLine, type Chunk } from '../core/diff/align';
import { middleLine } from '../core/diff/scroll-sync';
import { editorGeometry, ownScroll, leads, lead, placeLine, placeColumns, trackLeader } from './column-geometry';
import { splitLines, bandBetween } from '../core/diff/three-way-view';
import { lineClass, longChangedLine, mergeKind } from '../core/diff/kinds';
import { visibleText } from '../core/l10n/shown';
import { CodeMirrorColours, hiddenCharacters, selectionTheme } from './cm-colours';
import { openEditorLinks } from './links';
import { guardSelection } from './selection';
import { iconButton, openMenu, setPressed } from './icons';
import { editorChangeMap, type ChangeMap } from './change-map';
import { baseBlocks, inOpenBox, mergeBlocks, mergedBlocks } from '../core/diff/change-map';
import { BlameColumns } from './blame-gutter';
import type { MergePageData, ToWebview, FromWebview } from '../core/conflicts/merge-page';
import { applyWrap, wrapping } from './word-wrap';
import { marks, setMarks, sideMarks, wordMarks, viewportLines, touches, conflictBoxes } from './merge-marks';
import { markShapes } from './mark-shapes';
import { keepSelectAllInFields } from './select-all';
import { WriteBusy } from './write-busy';
import { isAskingNow, questions } from './question';
import { keepFocus } from './page-focus';
import { announce } from './waiting';
import { WRITE_TEXT_ID, writeText } from '../core/diff/write-guard';

// REQ-DIF-116: Ctrl+A outside a column selects the column last used, else Merged.
keepSelectAllInFields(() => {
  const view = (findColumns.find((each) => each.view.hasFocus) ?? findColumns[lastColumn])?.view;
  if (!view) return false;
  view.focus();
  return selectAll(view);
});

// The selected text's colour, when the theme's own would not read.
guardSelection();

interface VsCodeApi { postMessage(message: unknown): void }
declare function acquireVsCodeApi(): VsCodeApi;
const host = acquireVsCodeApi();
/** REQ-ARC-031: every message the page sends is one of the protocol's. */
const send = (message: FromWebview): void => host.postMessage(message);

const SVG = 'http://www.w3.org/2000/svg';
const LINK_WIDTH = 56;

const data = JSON.parse(document.getElementById('merge-data')?.textContent ?? 'null') as MergePageData;
const root = document.getElementById('merge') as HTMLElement;
const leftSide: Side = data.leftSide;
const rightSide: Side = leftSide === 'ours' ? 'theirs' : 'ours';

// --- The merge, from the three stages (merge-state.ts) ------------------------------------------

// REQ-CNF-047: a file the view's Save wrote opens as it was saved, its open conflicts open again.
const opened = (data.resume === undefined ? null : resumeModel(data.stages, data.resume, undefined, data.markerSize)) ?? mergeModel(data.stages);
/** With the work of the view that was closed and not left. */
const model = { ...opened, ...data.kept };
const infos = model.infos;

const boxDecorations = conflictBoxes(data.labels, leftSide, infos);

// --- Decisions ---------------------------------------------------------------------------------

function apply(spec: TransactionSpec | null): void {
  if (spec) merged.dispatch(spec);
  afterChange();
}

function decideOne(n: number, side: Side, decision: Decision): void {
  apply(decide(merged.state, infos, n, side, decision));
}

function acceptAllFrom(side: Side): void {
  apply(acceptAll(merged.state, infos, side));
}

function autoResolve(): void {
  const { spec, count } = resolveAutomatically(merged.state, infos);
  if (spec) merged.dispatch(spec);
  afterChange();
  say(`Resolved ${count} conflict${count === 1 ? '' : 's'} automatically.`, true);
}

// --- The columns -------------------------------------------------------------------------------

const generation = Number(root.dataset.generation ?? 0);
const colours = new CodeMirrorColours(root, generation, 4, (pane, from, to, asked) =>
  send({ type: 'requestTokens', pane, from, to, generation: asked }));

const toolbar = document.createElement('div');
toolbar.className = 'tw-toolbar mg-toolbar';
const status = document.createElement('span');
status.className = 'tw-status';
// Drawn only (as on the side-by-side page): the page's one live region is waiting.ts's, which the
// write indicator brings in; the status is read out through it (`say`).
const grid = document.createElement('div');
grid.className = 'mg-grid';
root.append(toolbar, grid);
/** REQ-DIF-118, REQ-DIF-119: Save, Save and Stage, the save menu and Ctrl+S, off while a write runs. */
const WRITE = writeText(document.getElementById(WRITE_TEXT_ID)?.textContent);
const busy = new WriteBusy(grid, WRITE);

/** REQ-BLM-031: the Blame toggle, kept by the page; on, the host is asked for each column's blame. */
const blame = new BlameColumns(4, (show) => {
  if (show) send({ type: 'blame' });
  blame.apply(show);
}, (commit) => send({ type: 'showCommit', commit }), () => [[left.view, merged, right.view, baseColumn.view],
  [data.headings[leftSide], data.headings.merged, data.headings[rightSide], data.headings.base],
  [left, middle, right, baseColumn].map((each) => each.element.querySelector('.tw-title'))]);

function column(title: string, readOnly: boolean, extra: Extension[], text: string, pane: number): { view: EditorView; element: HTMLElement } {
  const element = document.createElement('div');
  element.className = 'side-by-side-column';
  // REQ-A11Y-003: each column a labelled region; the toolbar's status is the live counter.
  element.setAttribute('role', 'region');
  element.setAttribute('aria-label', visibleText(title));
  const heading = document.createElement('div');
  heading.className = 'tw-title';
  heading.textContent = visibleText(title);
  if (readOnly) heading.classList.add('side-by-side-readonly');
  // REQ-DIF-117: the read-only columns tinted.
  if (readOnly) element.classList.add('side-by-side-ro');
  element.append(heading);
  const view = new EditorView({
    state: EditorState.create({
      doc: text,
      extensions: [
        blame.extension(pane), wrapping.of([]), lineNumbers(), markShapes(setMarks), drawSelection(), selectionTheme, hiddenCharacters, highlightActiveLine(), findMarks, marks, colours.extension(pane),
        // REQ-DIF-116: read-only, yet it takes the focus, so Ctrl+A and Ctrl+C work in it.
        EditorState.readOnly.of(readOnly),
        EditorView.contentAttributes.of({ 'aria-label': visibleText(title), 'aria-readonly': String(readOnly) }),
        EditorView.updateListener.of((update) => {
          if (update.viewportChanged) schedulePaint();
          else if (update.geometryChanged || update.heightChanged) drawLinks();
        }),
        ...extra,
      ],
    }),
    parent: element,
  });
  openEditorLinks(view, (url) => send({ type: 'openLink', url }));
  trackLeader(view.scrollDOM);
  view.scrollDOM.addEventListener('scroll', () => syncFrom(view));
  return { view, element };
}

const sideText = (side: Side) => data.stages[side];
const left = column(data.headings[leftSide], true, [], sideText(leftSide), 0);
let edited = data.kept !== undefined;
/** Edits so far; `saved` clears `edited` only if none came since that Save. */
let changes = 0;
let reporting: ReturnType<typeof setTimeout> | undefined;
const middle = column(data.headings.merged, false, [
  history(), conflictExtensions(model), boxDecorations,
  // REQ-DIF-107: Alt+Z is the contributed word wrap key; Merged takes no `z` from it.
  keymap.of([{ key: 'Alt-z', run: () => true }]),
  // REQ-DIF-113: the editing keys the user's Keyboard Shortcuts hold, then CodeMirror's other keys.
  // Undo and redo among them, stopped on the editor: VS Code answered them a second time with the browser's own
  // undo, which CodeMirror read back as a new edit (E2E-CNF-041), and that was the window-capture handler's job.
  initialEditorKeys(),
  keymap.of(baseKeymap),
  EditorView.updateListener.of((update) => {
    const decided = update.transactions.some((each) => each.effects.some((effect) => effect.is(setBox)));
    if (!update.docChanged && !decided) return;
    // One side decided (a take or deny that leaves the box open) changes no text but is work to keep too.
    edited = true;
    changes++;
    // DESIGN.md E2: typing realigns once it pauses; a take, a deny, an undo or a block copy at once.
    afterChange(update.transactions.some((each) => each.isUserEvent('input') || each.isUserEvent('delete')) ? 150 : 0);
  }),
], model.text, 1);
const merged = middle.view;
const right = column(data.headings[rightSide], true, [], sideText(rightSide), 2);
const baseColumn = column(data.headings.base, true, [], data.stages.base, 3);

const linkLeft = document.createElementNS(SVG, 'svg');
const linkRight = document.createElementNS(SVG, 'svg');
const arrowsLeft = document.createElement('div');
const arrowsRight = document.createElement('div');
const link = (svg: SVGSVGElement, arrows: HTMLElement) => {
  const holder = document.createElement('div');
  holder.className = 'side-by-side-link';
  svg.setAttribute('class', 'tw-link');
  svg.setAttribute('aria-hidden', 'true');
  arrows.className = 'side-by-side-arrows';
  holder.append(svg, arrows);
  return holder;
};
grid.append(left.element, link(linkLeft, arrowsLeft), middle.element, baseColumn.element, link(linkRight, arrowsRight), right.element);
/**
 * REQ-DIF-059: each column's change map, its only vertical scrollbar, in the order of `findColumns`.
 * Made before Base is hidden, so its strip measures the native bar like the others.
 */
const [leftMap, mergedMap, changeMap, baseMap] = [left.view, merged, right.view, baseColumn.view].map((view) => editorChangeMap(view, (line) => placeOthers(view, line))) as [ChangeMap, ChangeMap, ChangeMap, ChangeMap];
const maps = [leftMap, mergedMap, changeMap, baseMap];
baseColumn.element.classList.add('mg-hidden');

// --- Alignment, tints, bands and the arrows ------------------------------------------------------

let chunksLeft: readonly Chunk[] = [];
let chunksRight: readonly Chunk[] = [];
const linesOf = (view: EditorView) => splitLines(view.state.doc.toString());

/** The side's lines inside an open conflict. */
function conflictLines(side: Side): Set<number> {
  const lines = new Set<number>();
  for (const box of merged.state.field(boxes)) {
    if (box.resolved) continue;
    const [start, end] = infos[box.n]?.range[side] ?? [0, 0];
    for (let line = start; line < end; line++) lines.add(line);
  }
  return lines;
}

let mergedLines: readonly string[] = [];
/** REQ-DIF-129: the status's sentence for a changed line too long to compare within itself, or empty. */
let longLine = '';
function realign(): void {
  if (!ready) return;
  mergedLines = linesOf(merged);
  const [leftLines, rightLines] = [linesOf(left.view), linesOf(right.view)];
  chunksLeft = lineChunks(leftLines, mergedLines);
  chunksRight = lineChunks(rightLines, mergedLines);
  // REQ-DIF-129: a changed line too long to compare within is marked whole; the status says so.
  const long = longChangedLine(chunksLeft, leftLines, mergedLines) ?? longChangedLine(chunksRight, rightLines, mergedLines);
  const sentence = long === null || !data.longLine ? '' : data.longLine.replace('{0}', String(long));
  if (sentence !== longLine) {
    longLine = sentence;
    say(conflictsLeft(merged.state));
  }
  paintSides();
  const open = openBoxLines(merged.state);
  const conflicts = (side: Side) => merged.state.field(boxes).flatMap((box) => { const range = infos[box.n]?.range[side]; return range ? [{ range, resolved: box.resolved }] : []; });
  // A side column maps its differences from Merged and its conflicts; Merged maps both pairs'
  // differences and every conflict box, in its own lines; Base what each side changed from it and every conflict.
  leftMap.setBlocks(mergeBlocks(chunksLeft, open, conflicts(leftSide)), left.view.state.doc.lines);
  changeMap.setBlocks(mergeBlocks(chunksRight, open, conflicts(rightSide)), right.view.state.doc.lines);
  mergedMap.setBlocks(mergedBlocks([chunksLeft, chunksRight], open,
    merged.state.field(boxes).map((box) => ({ range: boxLines(merged.state, box), resolved: box.resolved }))), merged.state.doc.lines);
  const baseConflicts = merged.state.field(boxes).flatMap((box) => { const range = infos[box.n]?.baseRange; return range ? [{ range, resolved: box.resolved }] : []; });
  baseMap.setBlocks(baseBlocks(basePairs, baseConflicts.filter((each) => !each.resolved).map((each) => each.range), baseConflicts), baseColumn.view.state.doc.lines);
  drawLinks();
}

/** DESIGN.md E2: the side columns' marks, for the lines in their viewports. */
function paintSides(): void {
  for (const [view, side, chunks] of [[left.view, leftSide, chunksLeft], [right.view, rightSide, chunksRight]] as const) {
    const lines = viewportLines(view);
    const open = conflictLines(side);
    view.dispatch({ effects: setMarks.of(Decoration.set([
      ...sideMarks(view.state.doc, lines, open, chunks),
      ...wordMarks(view.state.doc, lines, chunks, mergedLines, open)], true)) });
  }
}

let realignTimer: ReturnType<typeof setTimeout> | undefined;
let paintFrame: number | undefined;
/** A viewport moved: repaint after this update (a view cannot be dispatched to inside one). */
function schedulePaint(): void {
  if (!ready || paintFrame !== undefined) return;
  paintFrame = requestAnimationFrame(() => {
    paintFrame = undefined;
    paintSides();
    drawLinks();
  });
}

/** A line's top as drawn, against the link column's top (the side-by-side view's measure). */
function top(view: EditorView, line: number, box: DOMRect): number {
  const doc = view.state.doc;
  const end = line >= doc.lines;
  const pos = end ? doc.length : doc.line(line + 1).from;
  const block = view.lineBlockAt(pos);
  return view.documentTop + (end ? block.bottom : block.top) - box.top;
}

/** Set once every column exists; a geometry event before that has nothing to draw against. */
let ready = false;

function drawLinks(): void {
  if (!ready) return;
  maps.forEach((map, index) => map.draw(editorGeometry([left.view, merged, right.view, baseColumn.view][index] as EditorView)));
  const showBase = !baseColumn.element.classList.contains('mg-hidden');
  for (const [svg, arrows, view, side, chunks, from] of [
    [linkLeft, arrowsLeft, left.view, leftSide, chunksLeft, 'a'],
    [linkRight, arrowsRight, right.view, rightSide, chunksRight, 'b'],
  ] as const) {
    const box = svg.getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${LINK_WIDTH} ${box.height}`);
    svg.replaceChildren();
    arrows.replaceChildren();
    if (showBase) continue;
    const near = (sideLine: number, mergedLine: number): [number, number] => [top(view, sideLine, box), top(merged, mergedLine, box)];
    const band = (a: [number, number], b: [number, number], kind: string) => {
      const path = document.createElementNS(SVG, 'path');
      const [ya0, yb0] = near(a[0], b[0]);
      const [ya1, yb1] = near(a[1], b[1]);
      path.setAttribute('d', from === 'a' ? bandBetween([ya0, ya1], [yb0, yb1], LINK_WIDTH) : bandBetween([yb0, yb1], [ya0, ya1], LINK_WIDTH));
      path.setAttribute('class', `tw-band ${kind}`);
      svg.append(path);
      return Math.min(ya0, yb0);
    };
    const button = (text: string, title: string, y: number, offset: number, pressed: boolean, run: () => void) => {
      if (y < -20 || y > box.height) return;
      const element = document.createElement('button');
      element.className = `side-by-side-arrow ${from === 'a' ? 'side-by-side-from-a' : 'side-by-side-from-b'}`;
      element.textContent = text;
      element.title = title;
      element.setAttribute('aria-label', title);
      element.setAttribute('aria-pressed', String(pressed));
      element.style.top = `${Math.max(0, y + offset)}px`;
      element.addEventListener('mousedown', (event) => event.preventDefault());
      element.addEventListener('click', run);
      arrows.append(element);
    };
    const open = openBoxLines(merged.state);
    // DESIGN.md E2: bands and arrows only for what is in view on one side or the other.
    const shown = viewportLines(view);
    const shownMerged = viewportLines(merged);
    const inView = (a: readonly [number, number], b: readonly [number, number]) => touches(a[0], a[1], shown) || touches(b[0], b[1], shownMerged);
    // The conflicts: a take arrow and a deny control on this side of each open one.
    for (const each of merged.state.field(boxes)) {
      if (each.resolved) continue;
      const info = infos[each.n];
      if (!info) continue;
      const first = merged.state.doc.lineAt(each.from).number - 1;
      const last = each.to > each.from ? merged.state.doc.lineAt(each.to).number : first;
      if (!inView(info.range[side], [first, last])) continue;
      const y = band(info.range[side], [first, last], 'tw-conflict');
      const labels = data.labels[side];
      button(from === 'a' ? '▶' : '◀', keyed(labels.take, from === 'a' ? data.keys.takeLeft : data.keys.takeRight), y, 0, each[side] === 'take', () => decideOne(each.n, side, 'take'));
      button('✕', labels.deny, y, 20, each[side] === 'deny', () => decideOne(each.n, side, 'deny'));
    }
    // A one-sided difference outside the conflicts: a take arrow that copies this side's block in.
    for (const chunk of chunks) {
      if (!inView(chunk.a, chunk.b)) continue;
      if (inOpenBox(chunk, open)) continue;
      const y = band([chunk.a[0], chunk.a[1]], [chunk.b[0], chunk.b[1]], lineClass(mergeKind(chunk)));
      button(from === 'a' ? '▶' : '◀', `${data.labels[side].take}: copy this block into the merged text`, y, 0, false, () => takeBlock(chunk, side));
    }
  }
}

/** A take arrow outside a conflict: this side's block replaces the merged block it lines up with. */
function takeBlock(chunk: Chunk, side: Side): void {
  const source = side === leftSide ? left.view : right.view;
  const sideLines = linesOf(source).slice(chunk.a[0], chunk.a[1]);
  merged.dispatch({ changes: blockChange(merged.state.doc, merged.state.lineBreak, chunk.b[0], chunk.b[1], sideLines) });
}

/** The columns scroll together, through the alignment (REQ-DIF-053's rule). */
function syncFrom(view: EditorView): void {
  if (!ready || !leads(view.scrollDOM) || ownScroll(view.scrollDOM)) return;
  // From the lines as drawn (a CONFLICT box is as tall as on screen), not
  // `defaultLineHeight × line`; core/diff/scroll-sync keeps it monotonic and clamped.
  placeOthers(view, middleLine(editorGeometry(view)));
}

/** Every column but `view` put at `line` of `view`, through the alignment. */
function placeOthers(view: EditorView, line: number): void {
  const toMerged = view === left.view ? mapLine(chunksLeft, line, 'a') : view === right.view ? mapLine(chunksRight, line, 'a') : line;
  const same = (at: number) => at;
  placeColumns(view, toMerged, [[left.view, (at) => mapLine(chunksLeft, at, 'b')], [right.view, (at) => mapLine(chunksRight, at, 'b')], [merged, same], [baseColumn.view, same]], drawLinks);
}

// --- Navigation and the toolbar --------------------------------------------------------------------

let current: number | null = null;
/** The toolbar's status, read out through the page's live region: at once after a key or a click (`force`), else at most every 5 s. */
function say(text: string, force = false): void {
  // REQ-DIF-129: a line too long to compare within is named after the count.
  status.textContent = [text, longLine].filter(Boolean).join(' · ');
  status.title = longLine;
  announce(status.textContent, force);
}


/** The count the status last said, so a change of it is read out at once and typing that keeps it is not. */
let saidCount: number | null = null;

/** After a change: the counter at once, the alignment after `delay` ms (DESIGN.md E2), the host's copy after 200. */
function afterChange(delay = 0): void {
  if (!ready) return;
  // A new count is a change of state, read out at once; the same count after typing is not read again.
  const count = remaining(merged.state);
  say(conflictsLeft(merged.state), count !== saidCount);
  saidCount = count;
  save.hidden = remaining(merged.state) === 0;
  clearTimeout(realignTimer);
  realignTimer = setTimeout(realign, delay);
  clearTimeout(reporting);
  // On the page for tier 3 (REQ-CNF-043): whether a report is still to go, and whether the host was told "edited",
  // so a test that closes the view knows if the host will ask "exit without applying changes?" after the panel goes.
  document.body.dataset.reporting = 'pending';
  reporting = setTimeout(report, 200);
}
function report(): void {
  clearTimeout(reporting);
  send({ type: 'edit', path: data.path, text: merged.state.sliceDoc(), edited, boxes: merged.state.field(boxes), generation });
  document.body.dataset.edited = String(edited);
  delete document.body.dataset.reporting;
}
/** An edit that waits for its report goes to the host at once. */
function flush(): void {
  if (edited && document.body.dataset.reporting === 'pending') report();
}
// The page cannot report once it is closed: a click on the tab's X takes the focus first, and a key that closes the tab has a modifier.
window.addEventListener('blur', flush);
document.addEventListener('keydown', (event) => { if (event.ctrlKey || event.metaKey) flush(); }, true);
/** The host asks before it closes the view, so it has every edit first. */
function leave(type: 'cancel' | 'escape'): void {
  flush();
  send({ type, path: data.path });
}
/** A Save sends the last edit first, so the host's "edited" is up to date when it is cleared by the write. */
function sendSave(message: { type: 'save' | 'save-stage'; text: string }): void {
  // A second press while one is written is dropped, and says why; the page is busy at once.
  if (!busy.press(WRITE.saving)) return;
  flush();
  send({ ...message, path: data.path, remaining: remaining(merged.state), changes });
}

/** REQ-CNF-042: the previous or next open conflict, saying when it wrapped. */
function go(direction: 1 | -1): void {
  const found = nextConflict(merged.state, current, direction);
  if (!found) {
    // The answer to the key: nothing to go to, read out at once.
    say(conflictsLeft(merged.state), true);
    return;
  }
  if (found.wrapped) say(direction === 1 ? 'Wrapped to the first conflict' : 'Wrapped to the last conflict', true);
  current = found.box.n;
  lead(merged.scrollDOM);
  merged.dispatch({ selection: { anchor: found.box.from }, effects: EditorView.scrollIntoView(found.box.from, { y: 'center' }) });
  merged.focus();
}

/** The conflict the caret is in or last went to, else the first open one. */
function underCaret(): number | null {
  const open = merged.state.field(boxes).filter((box) => !box.resolved);
  const caret = merged.state.selection.main.head;
  return (open.find((box) => caret >= box.from && caret <= box.to) ?? open.find((box) => box.n === current) ?? open[0])?.n ?? null;
}

function take(which: 'left' | 'right' | 'both'): void {
  const n = underCaret();
  if (n === null) {
    say('All conflicts resolved', true);
    return;
  }
  current = n;
  if (which === 'left' || which === 'both') decideOne(n, leftSide, 'take');
  if (which === 'right' || which === 'both') decideOne(n, rightSide, 'take');
}

const keyed = (text: string, key: string | undefined) => (key ? `${text} (${key})` : text);
const tool = (icon: string, text: string, title: string, run: () => void, className?: string) => {
  const element = iconButton(icon, text, title, run);
  element.addEventListener('mousedown', (event) => event.preventDefault());
  if (className) element.classList.add(className);
  return element;
};

toolbar.append(
  tool('up', 'Prev Conflict', keyed('Previous conflict', data.keys.previous), () => go(-1)),
  tool('down', 'Next Conflict', keyed('Next conflict', data.keys.next), () => go(1)),
);
const file = document.createElement('div');
file.className = 'mg-file';
const name = document.createElement('span');
name.textContent = visibleText(data.path);
const more = tool('more', '', 'More Actions', () => openMenu(more, [
  [data.labels[leftSide].all, () => acceptAllFrom(leftSide)],
  [data.labels[rightSide].all, () => acceptAllFrom(rightSide)],
  ['Resolve Automatically', autoResolve],
  [`Accept Both (${data.labels[leftSide].name} first)`, () => take('both'), data.keys.takeBoth],
]));
more.setAttribute('aria-haspopup', 'menu');
file.append(name, more);
const toggle = document.createElement('div');
toggle.className = 'mg-toggle';
const baseButton = tool('base', 'Base', 'Show the merge base in the middle, read-only', () => showBase(true));
const mergedButton = tool('merged', 'Merged', 'Show the merged text', () => showBase(false));
toggle.append(baseButton, mergedButton);
// Both through `setPressed`, so only the pressed one shows the check.
setPressed(baseButton, false, 'base');
setPressed(mergedButton, true, 'merged');
const cancel = tool('close', 'Cancel', 'Close without writing the file', () => leave('cancel'));
const saveStage = tool('save-stage', 'Save and Stage', 'Write the merged file and stage it (git add); refused while a CONFLICT is left',
  () => sendSave({ type: 'save-stage', text: merged.state.sliceDoc() }), 'mg-primary');
/** REQ-CNF-043, REQ-CNF-047: Save writes the open conflicts as git's markers, so the view resumes from the file. */
const saveAsIs = () => sendSave({ type: 'save',
  text: savedText(merged.state, infos, { ours: data.headings.ours, theirs: data.headings.theirs, base: data.headings.base }, data.diff3, data.markerSize) });
const saveMenu = tool('caret', '', 'More save options', () => {
  if (!busy.blocked()) openMenu(saveMenu, [['Save', saveAsIs]]);
}, 'mg-primary');
saveMenu.setAttribute('aria-haspopup', 'menu');
// REQ-CNF-047: Save in sight while a CONFLICT is left, when Save and Stage is refused.
const save = tool('save', 'Save', 'Write the merged file without staging it, each open CONFLICT as markers, to go on later', saveAsIs);
toolbar.append(file, toggle, blame.button, status, cancel, busy.control(save), busy.control(saveStage), busy.control(saveMenu));
// Just before Base | Merged, drawn left of it over the file's empty end, out of the flow (merge.css), so
// no control moves when it shows.
busy.attach(toggle, toggle.firstChild);

function showBase(base: boolean): void {
  baseColumn.element.classList.toggle('mg-hidden', !base);
  middle.element.classList.toggle('mg-hidden', base);
  setPressed(baseButton, base, 'base');
  setPressed(mergedButton, !base, 'merged');
  // A hidden column has no scroll position (display: none), so the syncs while it was hidden missed
  // it: put the column just shown level with the left one, which is always shown.
  placeLine(base ? baseColumn.view : merged, mapLine(chunksLeft, middleLine(editorGeometry(left.view)), 'a'));
  drawLinks();
}

// REQ-DIF-102: one find widget for the page, in the column whose text has the focus, else Merged.
// Replace in Merged only; Replace All leaves the matches inside a conflict still open (REQ-DIF-110).
const finder = pageFindWidget((history) => send({ type: 'findHistory', history }));
const findColumns = [left, middle, right, baseColumn];
const findTargets = findColumns.map((each, index) => editorFindTarget(each.view,
  [data.headings[leftSide], data.headings.merged, data.headings[rightSide], data.headings.base][index] ?? '', each.element,
  { changeMap: maps[index] as ChangeMap,
    ...(each === middle ? { skip: (from: number, to: number) => merged.state.field(boxes).some((box) => !box.resolved && from < Math.max(box.to, box.from + 1) && to > box.from) } : {}),
  }));
let lastColumn = 1;
// A click in a column names it, also on its heading or gutter, where the text takes no focus.
findColumns.forEach((each, index) => {
  each.view.contentDOM.addEventListener('focus', () => { lastColumn = index; });
  each.element.addEventListener('mousedown', (event) => { if (!(event.target as Element | null)?.closest('.fw')) lastColumn = index; });
});
document.addEventListener('keydown', (event) => {
  const at = findColumns.findIndex((each) => each.view.hasFocus);
  findKey(finder, event, findTargets[at >= 0 ? at : lastColumn]);
}, true);

document.addEventListener('keydown', (event) => {
  // Held down, it would open the question and close it again.
  if (event.key === 'Escape' && !event.repeat && !document.querySelector('.side-by-side-menu')) leave('escape');
});

// REQ-CNF-043: Ctrl+S (Cmd+S) is the view's own Save, wherever the focus is in the page: Save and Stage
// when no CONFLICT is left (which closes the view and walks on, REQ-CNF-033), else Save (REQ-CNF-047). Stopped here,
// in the capture phase, so VS Code's frame never runs its own Save on the file behind the view as well.
// ponytail: the key is fixed, not read from the user's binding of workbench.action.files.save; read it if one rebinds Save.
// The second key of a chord (Ctrl+K Ctrl+S, Keyboard Shortcuts) is VS Code's, as before (E2E-CNF-042).
let chord = false;
document.addEventListener('keydown', (event) => {
  if (['Control', 'Meta', 'Shift', 'Alt'].includes(event.key)) return;
  const second = chord;
  chord = (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k';
  if (second || !(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's') return;
  event.preventDefault();
  event.stopPropagation();
  if (event.repeat || isAskingNow()) return;
  if (remaining(merged.state) === 0) sendSave({ type: 'save-stage', text: merged.state.sliceDoc() });
  else saveAsIs();
}, true);

// REQ-ARC-031: typed by the protocol, still checked; an unknown kind falls through.
window.addEventListener('message', (event: MessageEvent<unknown>) => {
  const message = event.data as ToWebview;
  switch (message?.type) {
    case 'key':
      // A command that a menu or a key starts while a question is open does nothing behind it.
      if (isAskingNow()) return;
      if (message.action === 'previous') go(-1);
      else if (message.action === 'next') go(1);
      else if (message.action === 'takeLeft') take('left');
      else if (message.action === 'takeRight') take('right');
      else if (message.action === 'takeBoth') take('both');
      return;
    case 'retheme':
      colours.retheme();
      return;
    case 'tokens':
      colours.receive(event.data as { pane?: unknown; generation?: unknown; answer?: unknown });
      return;
    case 'blame':
      blame.apply(undefined, [message.panes[leftSide], message.panes.merged, message.panes[rightSide], message.panes.base]);
      return;
    case 'keys':
      applyEditorKeys([left.view, merged, right.view, baseColumn.view], message.keys, message.comment);
      return;
    case 'wrap':
      applyWrap([left.view, merged, right.view, baseColumn.view], message.wrap, placeOthers);
      return;
    case 'report':
      flush();
      send({ type: 'reported' });
      return;
    case 'fileSaved':
      // Answered from the page's own state, in its own order of events: a take the user made before this
      // message is counted, so a save VS Code made on the focus change of that click never reloads over it.
      flush();
      send({ type: 'fileSavedAnswer', path: data.path, edited });
      return;
    case 'busy':
      busy.host(message.label, message.reason, message.tree, message.refused);
      return;
    case 'saved':
      // The file holds the view's state now: Cancel asks again only after the next edit.
      // The count comes back with the Save that wrote: a second click while one was in flight is
      // dropped by the host, and its count must not clear an edit that was never written.
      if (message.changes === changes) {
        // The save participants changed the text (formatOnSave): the page takes the file as saved, as one
        // edit of the changed middle, so it stays one undo step and the boxes map through it. Not over an edit made since.
        if (typeof message.text === 'string' && message.text !== merged.state.sliceDoc()) {
          const now = merged.state.sliceDoc();
          const next = message.text;
          let from = 0;
          while (from < now.length && from < next.length && now[from] === next[from]) from++;
          let end = 0;
          while (end < now.length - from && end < next.length - from && now[now.length - 1 - end] === next[next.length - 1 - end]) end++;
          merged.dispatch({ changes: { from, to: now.length - end, insert: next.slice(from, next.length - end) } });
          changes = message.changes;
          edited = false;
          report();
        }
        edited = false;
        document.body.dataset.edited = 'false';
      }
      return;
    default:
  }
});

// The merged text before any colour request, so the host colours what the page shows.
report();
[left.view, merged, right.view, baseColumn.view].forEach((view, index) => colours.attach(index, view));
// Base and the sides are read-only, so Base's pairs are made once; its map follows the resolutions in realign().
const basePairs = [lineChunks(linesOf(baseColumn.view), linesOf(left.view)), lineChunks(linesOf(baseColumn.view), linesOf(right.view))];
ready = true;
window.addEventListener('resize', drawLinks);
blame.apply(data.showBlame);
if (data.showBlame) send({ type: 'blame' });
afterChange();
// A question that the host asks over this page (REQ-NTF-021).
const nonce = root.dataset.questions;
keepFocus();
questions((message) => host.postMessage({ ...message, nonce }), merged, toolbar);
host.postMessage({ type: 'questions-ready', nonce });
// REQ-DIF-107: the host answers with the word wrap.
send({ type: 'ready' });
requestAnimationFrame(() => {
  const first = merged.state.field(boxes).find((box) => !box.resolved);
  // REQ-DIF-055: the view opens at its first conflict, the caret on it.
  if (first) {
    current = first.n;
    lead(merged.scrollDOM);
    merged.dispatch({ selection: { anchor: first.from }, effects: EditorView.scrollIntoView(first.from, { y: 'center' }) });
  }
});
