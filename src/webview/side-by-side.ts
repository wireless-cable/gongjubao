/**
 * The side-by-side two-column comparison (REQ-DIF-070…075).
 *
 * Alignment, the block actions and what may be edited come from `core/diff/two-way` and
 * `core/diff/align`, which are unit-tested; this file builds the editors (CodeMirror 6) and the link column, and wires the events. Edits to the working
 * tree stay in the page until Ctrl+S; an action into the index goes to the host at once, which
 * writes it through git and sends the new versions back.
 */

import { EditorState, type Extension } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, drawSelection, highlightActiveLine } from '@codemirror/view';
import { history, selectAll } from '@codemirror/commands';
import { applyEditorKeys, baseKeymap, initialEditorKeys } from './editor-keys';
import { editorFindTarget, findKey, findMarks, pageFindWidget, type FindTarget } from './find';
import { lineChunks, mapLine, type Chunk } from '../core/diff/align';
import { SIDE_BY_SIDE_TEXT_CONTEXT } from '../core/diff/chat';
import { middleLine } from '../core/diff/scroll-sync';
import { applyWrap, wrapping } from './word-wrap';
import { editorGeometry, ownScroll, leads, lead, placeColumns, trackLeader } from './column-geometry';
import { splitLines, bandBetween, nextStop } from '../core/diff/three-way-view';
import { applyBlock, arrowTitle, canApply, joinLines, type BlockAction, type TwoWayData } from '../core/diff/two-way';
import { CodeMirrorColours, selectionTheme } from './cm-colours';
import { guardSelection } from './selection';
import { iconButton, openMenu, setPressed } from './icons';
import { editorChangeMap } from './change-map';
import { chunkBlocks } from '../core/diff/change-map';
import { lineClass } from '../core/diff/kinds';
import { marks, setMarks, decorationsFor } from './side-by-side-marks';
import { markShapes } from './mark-shapes';
import { BlameColumns } from './blame-gutter';
import type { BlameColumn } from '../core/blame/columns';
import { drawStrip, type StripSide } from './blame-strip';
import { WaitingIndicator, announce, hush } from './waiting';
import { BLAME_TEXT } from './blame-cells';
import { caretCommit } from '../core/blame/strip';
import { stageBlocks, stagedIndex, boxState, unitsOf, savedChoices, type StageBlock } from '../core/diff/stage-boxes';
import { keepSelectAllInFields } from './select-all';
import { WriteBusy } from './write-busy';
import { WRITE_TEXT_ID, writeText } from '../core/diff/write-guard';

// REQ-DIF-116: Ctrl+A outside a column selects the column last used, else the right one.
keepSelectAllInFields(() => {
  const view = views.find((each) => each.hasFocus) ?? lastFocused ?? views[1] ?? views[0];
  if (!view) return false;
  view.focus();
  return selectAll(view);
});

// The selected text's colour, when the theme's own would not read.
guardSelection();

interface VsCodeApi {
  postMessage(message: unknown): void;
}
declare function acquireVsCodeApi(): VsCodeApi;
const host = acquireVsCodeApi();

const LINK_WIDTH = 56;
const SVG = 'http://www.w3.org/2000/svg';

let data = JSON.parse(document.getElementById('side-by-side-data')?.textContent ?? 'null') as TwoWayData;
let chunks: readonly Chunk[] = data.chunks;
const root = document.getElementById('side-by-side') as HTMLElement;

// --- Syntax colours (REQ-DIF-058) -------------------------------------------------------

/** The comparison these columns show; an answer for another one is dropped. */
const generation = Number(root.dataset.generation ?? 0);
const colours = new CodeMirrorColours(root, generation, 2, (pane, from, to, asked) => {
  if (!data.tooLarge) host.postMessage({ kind: 'requestTokens', pane, from, to, generation: asked });
});

// --- The two columns -------------------------------------------------------------------

const grid = document.createElement('div');
grid.className = 'side-by-side-grid';
const toolbar = document.createElement('div');
toolbar.className = 'tw-toolbar';
const status = document.createElement('span');
status.className = 'tw-status';
// Drawn only (as on the review page): the page's one live region is waiting.ts's,
// which Diff Anyway's wait and Alt+Enter already use; the count is read out through it.
root.append(toolbar, grid);
/** REQ-DIF-118, REQ-DIF-119: Save, the writes into the index and the boxes, off while a write runs. */
const WRITE = writeText(document.getElementById(WRITE_TEXT_ID)?.textContent);
const busy = new WriteBusy(grid, WRITE, () => drawLinks());

const headings: HTMLElement[] = [];
const views: EditorView[] = [];
const link = document.createElementNS(SVG, 'svg');
link.setAttribute('class', 'tw-link');
link.setAttribute('aria-hidden', 'true');
const arrows = document.createElement('div');
arrows.className = 'side-by-side-arrows';
/** REQ-BLM-032: the blame strip around the link band; the band and its arrows sit between its two columns. */
const blameLayer = document.createElement('div');
blameLayer.className = 'side-by-side-blame blame-strip';
const band = document.createElement('div');
band.className = 'side-by-side-band';
/** The host's blame columns while Blame is shown. */
let blamePanes: readonly (BlameColumn | undefined)[] | null = null;

let dirty = false;
/** Set while the host's text is put in, which is not an edit of the user's. */
let fromHost = false;

const sideOf = (view: EditorView): 'a' | 'b' => (views.indexOf(view) === 0 ? 'a' : 'b');
const linesOf = (view: EditorView | undefined): string[] => splitLines(view?.state.doc.toString() ?? '');

/** Replace a view's text with as small a change as the old and new text allow, so undo is per action. */
function setText(view: EditorView, text: string): void {
  const old = view.state.doc.toString();
  if (old === text) return;
  let start = 0;
  while (start < old.length && start < text.length && old[start] === text[start]) start++;
  let end = 0;
  while (end < old.length - start && end < text.length - start && old[old.length - 1 - end] === text[text.length - 1 - end]) end++;
  view.dispatch({ changes: { from: start, to: old.length - end, insert: text.slice(start, text.length - end) } });
}

function realign(): void {
  chunks = lineChunks(linesOf(views[0]), linesOf(views[1]));
  for (const view of views) view.dispatch({ effects: setMarks.of(decorationsFor(view.state.doc, sideOf(view), chunks, linesOf(views[sideOf(view) === 'a' ? 1 : 0]))) });
  changeMap.setBlocks(chunkBlocks(chunks, 'b'), views[1]?.state.doc.lines ?? 0);
  leftMap.setBlocks(chunkBlocks(chunks, 'a'), views[0]?.state.doc.lines ?? 0);
  readStage();
  status.textContent = chunks.length === 0 ? 'No changes' : `${chunks.length} change${chunks.length === 1 ? '' : 's'}`;
  // Not forced: typing realigns on every edit, and the 5 s limit keeps that from being read each time.
  announce(status.textContent);
  drawLinks();
  showFirstChange();
}

/** Whether the view has been placed at its first change, or the user moved before it could be. */
let placed = false;

/**
 * A fresh comparison opens at its first change, not at line 1 — once, the first
 * time there are chunks, and not after the user has scrolled, clicked or typed. The caret goes
 * where Next Change would put it; the other column follows through the scroll sync.
 */
function showFirstChange(): void {
  const view = views[1];
  const first = chunks[0];
  if (placed || !view || !first) return;
  placed = true;
  // Show Diff for This Change opens at the change under the caret (its line when none is under it).
  const line = data.line;
  if (line !== undefined) {
    const under = chunks.find((chunk) => chunk.b[0] <= line && (line < chunk.b[1] || (chunk.b[0] === chunk.b[1] && line === chunk.b[0])));
    moveTo(view, under ? under.b[0] : line, false);
    return;
  }
  moveTo(view, first.b[0], false);
}

/**
 * The caret to `line` of `view`, centred, and the other column centred on the same place through
 * the alignment — explicitly, not through the scroll sync, which the editors' own first
 * measurements could undo (E2E-DIF-055: the left column stayed at the top in one run in two).
 */
function moveTo(view: EditorView, line: number, focus: boolean): void {
  const lineFrom = (each: EditorView, at: number) => each.state.doc.line(Math.max(1, Math.min(Math.round(at) + 1, each.state.doc.lines))).from;
  const from = lineFrom(view, line);
  lead(view.scrollDOM);
  view.dispatch({ selection: { anchor: from }, effects: EditorView.scrollIntoView(from, { y: 'center' }) });
  const other = views[sideOf(view) === 'a' ? 1 : 0];
  if (other) other.dispatch({ effects: EditorView.scrollIntoView(lineFrom(other, mapLine(chunks, line, sideOf(view))), { y: 'center' }) });
  if (focus) view.focus();
}

/** REQ-DIF-073: the action, applied where its target is — the page's editor, or git's index. */
function act(chunk: Chunk, from: 'a' | 'b', action: BlockAction): void {
  if (!canApply(data, action, from)) return;
  const target: 'a' | 'b' = action === 'delete' ? from : from === 'a' ? 'b' : 'a';
  const index = target === 'a' ? 0 : 1;
  const pane = data.panes[index];
  const view = views[index];
  if (!view) return;
  const next = applyBlock({ a: linesOf(views[0]), b: linesOf(views[1]) }, chunk, from, action);
  const text = joinLines(next, view.state.doc.toString());
  if (pane.role === 'index') {
    if (busy.press(WRITE.staging)) host.postMessage({ kind: 'setIndex', text });
    return;
  }
  setText(view, text);
}

// --- REQ-DIF-103: staging by checkbox (HEAD ↔ working tree, from the Commit view) ---------

/** Each block's boxes as the index has them, in `chunks` order. */
let stageRead: StageBlock[] = [];
/** Boxes changed and not yet written, by block; written when the page loses focus or the tab closes. */
const pending = new Map<string, boolean[]>();
/** Blocks shown as one box per line; they stay so until the tab closes. */
const lineMode = new Set<string>();
/** Blocks seen already, so a partly staged block opens in line mode once and is then the user's. */
const seen = new Set<string>();
/** The line box under the pointer, shown before line mode is on. */
let hovered: { key: string; unit: number } | undefined;
const pendingNote = document.createElement('span');
pendingNote.className = 'side-by-side-pending';
pendingNote.hidden = true;

const blockKey = (chunk: Chunk): string => `${chunk.a[0]}:${chunk.a[1]}:${chunk.b[0]}:${chunk.b[1]}`;
const choiceOf = (at: number): readonly boolean[] => pending.get(blockKey(chunks[at] as Chunk)) ?? stageRead[at]?.staged ?? [];

function readStage(): void {
  const stage = data.stage;
  if (!stage) return;
  stageRead = stageBlocks(linesOf(views[0]), splitLines(stage.index), linesOf(views[1]), chunks);
  const keys = new Set(chunks.map(blockKey));
  chunks.forEach((chunk, at) => {
    const key = blockKey(chunk);
    const read = stageRead[at] as StageBlock;
    // What the index now holds is no longer pending; a block that went away takes its choice with it.
    const choice = pending.get(key);
    if (choice && !read.differently && choice.every((on, unit) => on === read.staged[unit])) pending.delete(key);
    if (!seen.has(key)) {
      seen.add(key);
      if (!read.differently && boxState(read) === 'mixed') lineMode.add(key);
    }
  });
  for (const key of pending.keys()) if (!keys.has(key)) pending.delete(key);
  sendPending();
}

/**
 * The index text the boxes ask for, to the host, which writes it on focus loss or close; null when
 * nothing can be. Only saved text is staged: a checked block with unsaved
 * edits waits, and the toolbar says to save.
 */
function sendPending(): void {
  const stage = data.stage;
  if (!stage) return;
  const shownChoices = new Map(chunks.flatMap((chunk, at) => {
    const choice = pending.get(blockKey(chunk));
    return choice ? [[at, choice] as const] : [];
  }));
  const saved = splitLines(data.panes[1].text);
  const { chosen, chunks: onDisk, held } = savedChoices(linesOf(views[0]), linesOf(views[1]), saved, chunks, shownChoices);
  pendingNote.hidden = pending.size === 0;
  pendingNote.textContent = held > 0 ? stage.text.save : stage.text.notYet;
  pendingNote.title = held > 0 ? stage.text.save : stage.text.pending;
  if (chosen.size === 0) {
    host.postMessage({ kind: 'stagePending', text: null });
    return;
  }
  const lines = stagedIndex(linesOf(views[0]), splitLines(stage.index), saved, onDisk, chosen);
  // No lines, and HEAD or the working tree has no file: the index entry goes, rather than an empty file.
  const remove = lines.length === 0 && (!stage.headExists || !stage.workExists);
  const like = stage.index !== '' ? stage.index : data.panes[1].text;
  host.postMessage({ kind: 'stagePending', text: joinLines(lines, like), remove });
}

/** A block's or a line's box changed: pending until the page loses focus. */
function choose(at: number, choice: boolean[]): void {
  const chunk = chunks[at];
  // A box drawn from the index a running write replaces is not turned.
  if (!chunk || busy.blocked()) return;
  const first = pending.size === 0;
  pending.set(blockKey(chunk), choice);
  const read = stageRead[at];
  if (read && !read.differently && choice.every((on, unit) => on === read.staged[unit])) pending.delete(blockKey(chunk));
  // DESIGN §8.1, through the page's one live region: the first box changed
  // while nothing is pending says when it is staged; later toggles and the staging itself say nothing.
  // Emptied first: the region still holds the words from the last time, and the same words are no change.
  if (first && pending.size > 0 && data.stage) {
    hush(data.stage.text.pending);
    announce(data.stage.text.pending, true);
  }
  sendPending();
  drawLinks();
}

/** The block's box: all lines staged, or none when all were. A block staged differently is checked to stage what is seen. */
function toggleBlock(at: number): void {
  const chunk = chunks[at];
  if (!chunk) return;
  const read = stageRead[at];
  const all = choiceOf(at).every(Boolean) && !(read?.differently && !pending.has(blockKey(chunk)));
  choose(at, new Array<boolean>(unitsOf(chunk)).fill(!all));
}

/** A line's box: the block turns into line boxes, and this line flips (only it checked, from nothing staged). */
function toggleUnit(at: number, unit: number): void {
  const chunk = chunks[at];
  if (!chunk) return;
  lineMode.add(blockKey(chunk));
  const read = stageRead[at];
  const choice = read?.differently && !pending.has(blockKey(chunk)) ? new Array<boolean>(unitsOf(chunk)).fill(false) : [...choiceOf(at)];
  choice[unit] = !choice[unit];
  choose(at, choice);
}

/** The block and unit a column's line belongs to, if it is changed. */
function unitAt(side: 'a' | 'b', line: number): { at: number; unit: number } | undefined {
  const at = chunks.findIndex((chunk) => line >= chunk[side][0] && line < chunk[side][1]);
  return at < 0 ? undefined : { at, unit: line - (chunks[at] as Chunk)[side][0] };
}

/** The block under the caret of a column, an empty side counting its boundary line. */
function blockAt(side: 'a' | 'b', line: number): number {
  return chunks.findIndex((chunk) => line >= chunk[side][0] && line < Math.max(chunk[side][1], chunk[side][0] + 1));
}

/**
 * Space: the caret line's box (and line mode); Ctrl+Space: the caret's block. In
 * HEAD's column only: in the working tree's, Space types.
 */
function stageKey(view: EditorView, whole: boolean): boolean {
  if (!data.stage || sideOf(view) !== 'a') return false;
  const side = sideOf(view);
  const line = caretLine(view);
  if (whole) {
    const at = blockAt(side, line);
    if (at < 0) return false;
    toggleBlock(at);
    return true;
  }
  const hit = unitAt(side, line);
  if (!hit) return false;
  toggleUnit(hit.at, hit.unit);
  return true;
}

function hover(view: EditorView, event: MouseEvent): void {
  if (!data.stage) return;
  const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
  showUnit(pos === null ? undefined : unitAt(sideOf(view), view.state.doc.lineAt(pos).number - 1));
}

/**
 * The pointer over the band, where the boxes are: the line at its height, in the column
 * the box is drawn against — the working tree's for a line it has, HEAD's for a deleted one.
 */
function hoverBand(event: MouseEvent): void {
  const [left, right] = views;
  if (!data.stage || !left || !right) return;
  const lineAt = (view: EditorView): number | undefined => {
    const pos = view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + 1, y: event.clientY });
    return pos === null ? undefined : view.state.doc.lineAt(pos).number - 1;
  };
  const kept = lineAt(right);
  let hit = kept === undefined ? undefined : unitAt('b', kept);
  if (!hit) {
    const gone = lineAt(left);
    const deleted = gone === undefined ? undefined : unitAt('a', gone);
    const chunk = deleted && chunks[deleted.at];
    if (deleted && chunk && deleted.unit >= chunk.b[1] - chunk.b[0]) hit = deleted;
  }
  showUnit(hit);
}

function showUnit(hit: { at: number; unit: number } | undefined): void {
  const next = hit ? { key: blockKey(chunks[hit.at] as Chunk), unit: hit.unit } : undefined;
  if (next?.key === hovered?.key && next?.unit === hovered?.unit) return;
  hovered = next;
  drawLinks();
}

/** The block's box and, in line mode or under the pointer, the line boxes, in one column on the band's right edge. */
function drawBoxes(at: (view: EditorView, line: number) => number, height: number, lineHeight: number): void {
  const stage = data.stage;
  const [left, right] = views;
  if (!stage || !left || !right) return;
  const say = (template: string, ...values: number[]) => values.reduce((text, value, i) => text.replace(`{${i}}`, String(value)), template);
  // The boxes are drawn again on every redraw; the one that had the focus gets it back.
  const focused = document.activeElement instanceof HTMLInputElement ? document.activeElement.dataset['box'] : undefined;
  const box = (id: string, top: number, className: string, label: string, state: 'on' | 'off' | 'mixed', changed: boolean, run: () => void, held = true) => {
    if (top <= -lineHeight || top > height) return;
    // The wrapper places the box and carries the pending dot (not drawn on the input).
    const wrap = document.createElement('span');
    wrap.className = `side-by-side-box-wrap ${className}-at${changed ? ' side-by-side-box-pending' : ''}`;
    wrap.style.top = `${held ? Math.max(0, top) : top}px`;
    const input = document.createElement('input');
    input.dataset['box'] = id;
    input.type = 'checkbox';
    input.className = `side-by-side-box ${className}`;
    input.checked = state === 'on';
    input.indeterminate = state === 'mixed';
    input.setAttribute('aria-label', label);
    input.addEventListener('change', (event) => {
      event.preventDefault();
      run();
    });
    // Off while a write runs; the click is dropped, so the box keeps what it showed.
    busy.mark(input);
    input.addEventListener('click', (event) => {
      if (busy.blocked()) event.preventDefault();
    });
    // VS Code's checkbox, drawn: a native one inverts in dark and high contrast themes.
    const mark = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    mark.setAttribute('class', 'side-by-side-box-mark');
    mark.setAttribute('viewBox', '0 0 16 16');
    mark.setAttribute('aria-hidden', 'true');
    for (const [name, d] of [['tick', 'M4 8.5l2.5 2.5 5.5-5.5'], ['dash', 'M4.5 8h7']] as const) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('class', name);
      path.setAttribute('d', d);
      mark.append(path);
    }
    wrap.append(input, mark);
    arrows.append(wrap);
    if (id === focused) input.focus();
    return input;
  };
  // Each block's box top: one row above its first line (option A).
  const blockTops = chunks.map((chunk) => (chunk.b[1] > chunk.b[0] ? at(right, chunk.b[0]) : Math.min(at(right, chunk.b[0]), at(left, chunk.a[0]))) - lineHeight);
  chunks.forEach((chunk, index) => {
    const key = blockKey(chunk);
    const read = stageRead[index];
    if (!read) return;
    const choice = choiceOf(index);
    const changed = pending.has(key);
    const blockState = changed ? boxState({ staged: choice, differently: false }) : boxState(read);
    const [from, to] = chunk.b[1] > chunk.b[0] ? [chunk.b[0] + 1, chunk.b[1]] : [chunk.a[0] + 1, chunk.a[1]];
    const lines = chunk.b[1] - chunk.b[0];
    // The line boxes in the block's column, the block's box one row
    // above its first line box, heading them. It scrolls with that row (not held at the band's top, where it
    // would cover the first line's box).
    const element = box(key, blockTops[index] as number, 'side-by-side-box-block', say(stage.text.block, from, to), blockState, changed, () => toggleBlock(index), false);
    if (element && read.differently && !changed) element.title = stage.text.differently;
    for (let unit = 0; unit < unitsOf(chunk); unit++) {
      if (!lineMode.has(key) && !(hovered?.key === key && hovered.unit === unit)) continue;
      const top = unit < lines ? at(right, chunk.b[0] + unit) : at(left, chunk.a[0] + unit);
      const label = unit < lines ? say(stage.text.line, chunk.b[0] + unit + 1) : say(stage.text.deleted, chunk.a[0] + unit + 1);
      const on = choice[unit] === true;
      const line = box(`${key}/${unit}`, top, 'side-by-side-box-line', label, on ? 'on' : 'off', changed && on !== (read.staged[unit] === true), () => toggleUnit(index, unit));
      // DESIGN 11.7: a line box on another block's box row goes to the band's left edge. Decided
      // from the rows, so it is the same whether the box shows or not, and no block box moves.
      if (line && blockTops.some((other, j) => j !== index && Math.abs(other - top) < lineHeight / 2)) {
        line.parentElement?.classList.add('side-by-side-box-aside');
        // On its own block's → row (HEAD's first row, the → at the band's left), between the → and the column.
        if (canApply(data, 'replace', 'a') && Math.abs(top - at(left, chunk.a[0])) < lineHeight / 2) line.parentElement?.classList.add('side-by-side-box-by-arrow');
      }
    }
  });
}

function drawLinks(): void {
  const [left, right] = views;
  if (!left || !right) return;
  changeMap.draw(editorGeometry(right));
  leftMap.draw(editorGeometry(left));
  const lineHeight = left.defaultLineHeight;
  const box = link.getBoundingClientRect();
  const height = box.height;
  link.setAttribute('viewBox', `0 0 ${LINK_WIDTH} ${height}`);
  link.replaceChildren();
  arrows.replaceChildren();
  // Each line's top where it is drawn, against the band column's top. Not the scroll position
  // (the text starts below the column's title and the editor's padding: every band sat a line
  // high), and not CodeMirror's height map, which holds estimates until it
  // measures in an animation frame (a window producing none showed lines drawn 19.6 px tall
  // still taken for 10). The rendered line is read; the height map serves only a line scrolled
  // out of view, which is not drawn.
  const at = (view: EditorView, line: number): number => {
    const doc = view.state.doc;
    const end = line >= doc.lines;
    const pos = end ? doc.length : doc.line(line + 1).from;
    const { node } = view.domAtPos(pos);
    const drawn = (node instanceof Element ? node : node.parentElement)?.closest('.cm-line');
    if (drawn) {
      const rect = drawn.getBoundingClientRect();
      return (end ? rect.bottom : rect.top) - box.top;
    }
    const block = view.lineBlockAt(pos);
    return view.documentTop + (end ? block.bottom : block.top) - box.top;
  };
  // The lines wholly inside the column's scrolled area, from the drawn lines.
  const shownLines = (view: EditorView): [number, number] => {
    const area = view.scrollDOM.getBoundingClientRect();
    const inside = [...view.contentDOM.querySelectorAll('.cm-line')].flatMap((line) => {
      const rect = line.getBoundingClientRect();
      return rect.top >= area.top - 0.5 && rect.bottom <= area.bottom + 0.5 ? [view.state.doc.lineAt(view.posAtDOM(line)).number - 1] : [];
    });
    return inside.length ? [Math.min(...inside), Math.max(...inside) + 1] : [0, 0];
  };
  const side = (view: EditorView): StripSide => ({
    lines: view.state.doc.lines,
    from: view.state.doc.lineAt(view.viewport.from).number - 1,
    to: view.state.doc.lineAt(view.viewport.to).number - 1,
    shown: shownLines(view),
    top: (line) => at(view, line),
    charWidth: view.defaultCharacterWidth,
  });
  // Where the copy arrows go, so a centred name keeps clear of them.
  // Where an arrow is drawn, or null for one out of view (a name must not dodge an arrow scrolled away).
  const arrowTop = (chunk: Chunk, from: 'a' | 'b'): number | null => {
    if (!canApply(data, 'replace', from) && !canApply(data, 'delete', from)) return null;
    const top = from === 'a' ? at(left, chunk.a[0]) : at(right, chunk.b[0]);
    return top < -lineHeight || top > height ? null : Math.max(0, top);
  };
  const arrowRows = chunks.flatMap((chunk) => (['a', 'b'] as const).flatMap((from) => {
    const top = arrowTop(chunk, from);
    return top === null ? [] : [{ from, top }];
  }));
  const focused = views.findIndex((view) => view.hasFocus);
  const caret = focused < 0 ? undefined : { side: focused as 0 | 1, line: caretLine(views[focused] as EditorView) };
  const [wl, wr] = drawStrip(blameLayer, blamePanes, chunks, [side(left), side(right)], grid.clientWidth, LINK_WIDTH, arrowRows, caret);
  // The strip's two 1 px edges (side-by-side.css) are outside it.
  const columns = `minmax(0, 1fr) ${wl + LINK_WIDTH + wr + 2}px minmax(0, 1fr)`;
  if (grid.style.gridTemplateColumns !== columns) grid.style.gridTemplateColumns = columns;
  band.style.left = `${wl}px`;
  for (const chunk of chunks) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', bandBetween([at(left, chunk.a[0]), at(left, chunk.a[1])], [at(right, chunk.b[0]), at(right, chunk.b[1])], LINK_WIDTH));
    path.setAttribute('class', `tw-band ${lineClass(chunk)}`);
    link.append(path);
    const arrow = (from: 'a' | 'b') => {
      const top = arrowTop(chunk, from);
      if (top === null) return;
      const button = document.createElement('button');
      button.className = `side-by-side-arrow side-by-side-from-${from}`;
      button.textContent = from === 'a' ? '→' : '←';
      button.style.top = `${top}px`;
      // An arrow whose click writes the index is drawn off while a write runs; its click goes to the column
      // across (a Shift-click deletes in its own column, refused in `act` when that one is the index).
      const off = data.panes[from === 'a' ? 1 : 0].role === 'index';
      // REQ-DIF-103: staging by checkbox keeps → alone, as "Roll back this block".
      if (data.stage) {
        button.title = data.stage.text.revert;
        button.setAttribute('aria-label', button.title);
        button.addEventListener('click', () => act(chunk, from, 'replace'));
        arrows.append(button);
        return;
      }
      button.title = arrowTitle([data.panes[0].role, data.panes[1].role], from);
      button.setAttribute('aria-label', button.title);
      if (off) busy.mark(button);
      button.addEventListener('click', (event) => {
        if (event.ctrlKey || event.metaKey) {
          openCopyMenu(chunk, from, event.clientX, event.clientY);
          return;
        }
        act(chunk, from, event.shiftKey ? 'delete' : 'replace');
      });
      arrows.append(button);
    };
    arrow('a');
    if (!data.stage) arrow('b');
  }
  drawBoxes(at, height, lineHeight);
}

function openCopyMenu(chunk: Chunk, from: 'a' | 'b', x: number, y: number): void {
  openMenu({ x, y }, [['Copy up', () => act(chunk, from, 'copyUp')], ['Copy down', () => act(chunk, from, 'copyDown')]]);
}

/** REQ-DIF-053: the other column follows, through the alignment, at the middle of the view. */
function syncFrom(view: EditorView): void {
  const other = views[sideOf(view) === 'a' ? 1 : 0];
  if (!other || !leads(view.scrollDOM) || ownScroll(view.scrollDOM)) return;
  // From the lines as drawn, not `defaultLineHeight × line` (core/diff/scroll-sync).
  placeColumns(view, middleLine(editorGeometry(view)), [[other, (line) => mapLine(chunks, line, sideOf(view))]], drawLinks);
}

/** REQ-DIF-055 and the side-by-side view's Alt+Up/Down: the next change, in both columns. */
function go(direction: 1 | -1): void {
  const view = views.find((each) => each.hasFocus) ?? views[1] ?? views[0];
  if (!view) return;
  const side = sideOf(view);
  const line = view.state.doc.lineAt(view.state.selection.main.head).number - 1;
  const stop = nextStop(chunks.map((chunk) => chunk[side][0]), line, direction);
  if (stop === null) return;
  moveTo(view, stop, true);
}

/** The editor the caret was last in, for a key that arrives through VS Code. */
let lastFocused: EditorView | undefined;

const caretLine = (view: EditorView): number => view.state.doc.lineAt(view.state.selection.main.head).number - 1;

/** What the blame key last read out, so a second press is read again. */
let said: string | undefined;

/**
 * REQ-BLM-032: the blame key shows the commit of the caret's line and reads it out once
 * through the page's live region, or says why nothing opens; a caret move says nothing.
 * ponytail: `hush` then `announce` rewrites the same words; whether a screen reader repeats them is untested (none installed).
 */
function showLineCommit(): void {
  const view = views.find((each) => each.hasFocus) ?? lastFocused ?? views[0];
  if (!view) return;
  const { commit, say } = caretCommit(blamePanes && blamePanes[views.indexOf(view)], caretLine(view), BLAME_TEXT);
  // A key press is a change of state (DESIGN §8.1): forced past the 5 s limit.
  hush(said);
  said = announce(say, true) ? say : undefined;
  if (commit) host.postMessage({ kind: 'showCommit', commit });
}

/**
 * REQ-DIF-073: *Copy to right* puts the left text of the block under the
 * caret on the right, *Copy to left* the reverse — whichever column the caret is in.
 */
function copyToward(toward: 'left' | 'right'): void {
  const view = views.find((each) => each.hasFocus) ?? lastFocused ?? views[0];
  if (!view) return;
  const side = sideOf(view);
  const line = view.state.doc.lineAt(view.state.selection.main.head).number - 1;
  const chunk = chunks.find((each) => line >= each[side][0] && line < Math.max(each[side][1], each[side][0] + 1));
  if (chunk) act(chunk, toward === 'right' ? 'a' : 'b', 'replace');
}

/**
 * REQ-DIF-073: *Apply all changes from left/right* — the other side
 * becomes this one, through git when that side is the index; a commit side is never a target.
 */
function applyAll(from: 'a' | 'b'): void {
  if (!canApply(data, 'replace', from)) return;
  const index = from === 'a' ? 1 : 0;
  const target = views[index];
  const source = views[from === 'a' ? 0 : 1];
  if (!target || !source) return;
  const text = joinLines(linesOf(source), target.state.doc.toString());
  if (data.panes[index].role === 'index') {
    if (busy.press(WRITE.staging)) host.postMessage({ kind: 'setIndex', text });
    return;
  }
  setText(target, text);
}

/** Alt+Shift+Left/Right pull the block under the caret (Alt+Left/Right are the contributed copy keys). */
function pushOrPull(view: EditorView, toward: 'left' | 'right', pull: boolean): boolean {
  const side = sideOf(view);
  const line = view.state.doc.lineAt(view.state.selection.main.head).number - 1;
  const chunk = chunks.find((each) => line >= each[side][0] && line < Math.max(each[side][1], each[side][0] + 1));
  if (!chunk) return false;
  const from: 'a' | 'b' = pull ? (side === 'a' ? 'b' : 'a') : side;
  const pointsRight = from === 'a';
  if ((toward === 'right') !== (pull ? !pointsRight : pointsRight)) return false;
  act(chunk, from, 'replace');
  return true;
}

/** REQ-BLM-030: the Blame toggle and the columns' blame; the host keeps the state per tab. */
const blame = new BlameColumns(2,
  (show) => host.postMessage({ kind: 'blame', show }),
  (commit) => host.postMessage({ kind: 'showCommit', commit }),
  () => [views, data.panes.map((pane) => pane.title), headings],
  (panes) => { blamePanes = panes; drawLinks(); });

function editor(index: 0 | 1): EditorView {
  const pane = data.panes[index];
  const editable = pane.role === 'working';
  const extensions: Extension[] = [
    // The links follow the editors' geometry: redrawn when CodeMirror measures it again.
    EditorView.updateListener.of((update) => { if (update.geometryChanged || update.heightChanged) drawLinks(); }),
    // The strip's outline follows the caret, and shows only while this editor has focus.
    EditorView.updateListener.of((update) => { if (blamePanes && (update.selectionSet || update.focusChanged)) drawLinks(); }),
    // REQ-DIF-106: the selection's lines, for Add Selection to Chat (the host maps them to the working tree's).
    EditorView.updateListener.of((update) => { if ((update.selectionSet || update.focusChanged) && update.view.hasFocus) postSelection(index, update.view); }),
    // REQ-DIF-107: the word wrap, set by the host.
    wrapping.of([]),
    lineNumbers(),
    // REQ-DIF-123: before the selection, so CodeMirror stacks the shapes' layer over the selection's (it numbers the
    // layers under the text downward in this order); the text stays over both.
    markShapes(setMarks),
    drawSelection(),
    selectionTheme,
    highlightActiveLine(),
    history(),
    // REQ-DIF-102: the find widget's marks; its keys are the page's (`findKey`), not CodeMirror's.
    findMarks,
    marks,
    colours.extension(index),
    // REQ-DIF-116: a read-only column still takes the focus and a caret (CodeMirror's own
    // read-only pattern), so Ctrl+A, Ctrl+C and the arrows work in it; Space stages only with `data.stage` (REQ-DIF-103).
    EditorState.readOnly.of(!editable),
    // REQ-DIF-055: Alt+Up/Down/Left/Right are contributed keybindings
    // (`gongjubao.diffView.*`), so the key a tooltip names is one VS Code knows, a user can
    // rebind and the startup check can see. The editor's own Alt+arrow commands (move line,
    // syntax-select) are taken out, or one press would move a line and also jump.
    keymap.of([
      // Alt+Enter is the contributed blame key; the editor takes no newline from it.
      { key: 'Alt-Enter', run: () => true },
      // REQ-DIF-107: Alt+Z is the contributed word wrap key; the working tree takes no `z` from it (E2E-DIF-108 typed one).
      { key: 'Alt-z', run: () => true },
      // REQ-DIF-103: Space the caret line's box, Ctrl+Space the caret's block.
      { key: 'Space', run: (view) => stageKey(view, false) },
      { key: 'Mod-Space', run: (view) => stageKey(view, true) },
      { key: 'Alt-Shift-ArrowLeft', run: (view) => pushOrPull(view, 'left', true) },
      { key: 'Alt-Shift-ArrowRight', run: (view) => pushOrPull(view, 'right', true) },
      {
        key: 'Mod-s',
        run: (view) => {
          if (!editable) return false;
          // A second Ctrl+S while the first is written is dropped, and says why; a plain file write, so an
          // add or a commit elsewhere in the repository does not stop it (REQ-DIF-119).
          if (busy.pressFile(WRITE.saving)) host.postMessage({ kind: 'save', text: view.state.doc.toString(), revision: data.revision });
          return true;
        },
      },
    ]),
    // REQ-DIF-113: the editing keys the user's Keyboard Shortcuts hold, then CodeMirror's other keys.
    initialEditorKeys(),
    keymap.of(baseKeymap),
    EditorView.updateListener.of((update) => {
      if (!update.docChanged) return;
      if (editable && !dirty && !fromHost) {
        dirty = true;
        host.postMessage({ kind: 'dirty', dirty: true });
      }
      realign();
    }),
    // REQ-DIF-116: focusable now, so a screen reader hears that the text cannot be changed.
    EditorView.contentAttributes.of({ 'aria-label': pane.title, 'aria-readonly': String(!editable) }),
  ];
  const parent = document.createElement('div');
  // REQ-DIF-117: every column but the working tree's is tinted, HEAD's too while it takes Space.
  parent.className = editable ? 'side-by-side-column' : 'side-by-side-column side-by-side-ro';
  const heading = document.createElement('div');
  heading.className = 'tw-title';
  heading.textContent = pane.title;
  heading.title = pane.detail;
  // The heading says *(read-only)* wherever the column is tinted (REQ-DIF-117: the tint is in addition to the title).
  if (!editable) heading.classList.add('side-by-side-readonly');
  headings[index] = heading;
  parent.append(heading);
  grid.append(parent);
  if (index === 0) {
    const middle = document.createElement('div');
    middle.className = 'side-by-side-link';
    band.append(link, arrows);
    middle.append(blameLayer, band);
    // A click on a name shows its commit (REQ-BLM-030).
    blameLayer.addEventListener('mousedown', (event) => {
      const commit = (event.target as Element | null)?.closest<HTMLElement>('[data-commit]')?.dataset['commit'];
      if (commit) host.postMessage({ kind: 'showCommit', commit });
    });
    // Not on the block's own box: a click on it keeps to the block (E2E-DIF-103).
    middle.addEventListener('mousemove', (event) => {
      if (!(event.target as Element | null)?.closest('.side-by-side-box-block-at')) hoverBand(event);
    });
    grid.append(middle);
  }
  const view = new EditorView({ state: EditorState.create({ doc: pane.text, extensions }), parent });
  view.dom.addEventListener('mousemove', (event) => hover(view, event));
  trackLeader(view.scrollDOM);
  view.scrollDOM.addEventListener('scroll', () => syncFrom(view));
  return view;
}

const button = (label: string, title: string, run: () => void) => {
  const element = document.createElement('button');
  element.textContent = label;
  element.title = title;
  element.addEventListener('click', run);
  return element;
};

/** REQ-DIF-055 and REQ-DIF-073: each toolbar action, its icon, its text, and the command whose key its tooltip names. */
const ACTIONS: Record<string, { icon: string; text: string; run: () => void }> = {
  previousChange: { icon: 'up', text: 'Previous Change', run: () => go(-1) },
  nextChange: { icon: 'down', text: 'Next Change', run: () => go(1) },
  copyToLeft: { icon: 'left', text: 'Copy to Left', run: () => copyToward('left') },
  copyToRight: { icon: 'right', text: 'Copy to Right', run: () => copyToward('right') },
  applyAllFromLeft: { icon: 'all-right', text: 'Apply All Changes from Left', run: () => applyAll('a') },
  applyAllFromRight: { icon: 'all-left', text: 'Apply All Changes from Right', run: () => applyAll('b') },
};
/**
 * REQ-DIF-106: a column's selection as whole lines, 0-based. A selection ending at the start of a line (a line
 * selected to its end with Shift+Down) does not take that line.
 */
function postSelection(pane: 0 | 1, view: EditorView): void {
  const { from, to } = view.state.selection.main;
  const doc = view.state.doc;
  const first = doc.lineAt(from).number - 1;
  const end = doc.lineAt(to);
  const last = to > from && to === end.from && end.number - 1 > first ? end.number - 2 : end.number - 1;
  host.postMessage({ kind: 'selection', pane, from: first, to: last });
}

/** REQ-DIF-106: Add Selection to Chat, shown only while the host says chat is there. */
const CHAT_TEXT = 'Add Selection to Chat';
const chatButton = iconButton('chat', '', CHAT_TEXT, () => host.postMessage({ kind: 'addToChat' }));
chatButton.addEventListener('mousedown', (event) => event.preventDefault());
chatButton.style.display = 'none';

const actionButtons = new Map<string, HTMLButtonElement>();
for (const [name, action] of Object.entries(ACTIONS)) {
  const element = iconButton(action.icon, action.text, action.text, action.run);
  // Keep the caret where it was: a click on the toolbar must not take the editor's focus.
  element.addEventListener('mousedown', (event) => event.preventDefault());
  actionButtons.set(name, element);
  toolbar.append(element);
}
/**
 * REQ-DIF-122: the staging view's two modes, beside Blame: pressed, only the changes not staged yet
 * (Staged ↔ Local); not pressed, all changes since HEAD with the boxes. The host keeps it per tab.
 */
const modeButton = iconButton('unstaged', '', '', () => {
  if (data.stageMode) host.postMessage({ kind: 'stageMode', unstaged: !data.stageMode.unstaged });
});
modeButton.addEventListener('mousedown', (event) => event.preventDefault());
function showMode(): void {
  const mode = data.stageMode;
  modeButton.style.display = mode ? '' : 'none';
  if (!mode) return;
  setPressed(modeButton, mode.unstaged, 'unstaged');
  modeButton.setAttribute('aria-label', mode.text.aria);
  modeButton.title = mode.unstaged ? mode.text.all : mode.text.only;
}
showMode();
toolbar.append(chatButton, blame.button, modeButton, status);
busy.attach(toolbar);
// The toolbar's copies and Apply Alls whose target column is git's index.
const TARGET: Record<string, 0 | 1> = { copyToLeft: 0, copyToRight: 1, applyAllFromLeft: 1, applyAllFromRight: 0 };
for (const [name, element] of actionButtons) {
  const target = TARGET[name];
  if (target !== undefined && data.panes[target].role === 'index') busy.control(element);
}

/** The keys the host read from the bindings: a tooltip names one only when it is bound. */
function showKeys(keys: Record<string, string | undefined> | undefined): void {
  for (const [name, element] of actionButtons) {
    const key = keys?.[name];
    const text = ACTIONS[name]?.text ?? name;
    element.title = key ? `${text} (${key})` : text;
  }
  // The blame key is named in the Blame toggle's tooltip, from its binding.
  const key = keys?.['showLineCommit'];
  blame.hint = key ? BLAME_TEXT.keyHint.replace('{0}', key) : '';
  blame.apply(undefined);
  busy.markAll();
}
views.push(editor(0), editor(1));
// The badge right after the Local column's title, not in the toolbar.
headings[1]?.append(pendingNote);
/** REQ-DIF-059: the change map at the right column's edge, its scrollbar; a pick places the left column too. */
const changeMap = editorChangeMap(views[1] as EditorView, (line) => {
  placed = true;
  placeColumns(views[1] as EditorView, line, [[views[0] as EditorView, (at) => mapLine(chunks, at, 'b')]], drawLinks);
});
/** The left column's own map, of its side's chunks, its scrollbar; a pick places the right column too. */
const leftMap = editorChangeMap(views[0] as EditorView, (line) => {
  placed = true;
  placeColumns(views[0] as EditorView, line, [[views[1] as EditorView, (at) => mapLine(chunks, at, 'a')]], drawLinks);
});
views.forEach((view) => view.contentDOM.addEventListener('focus', () => { lastFocused = view; }));
// REQ-DIF-102: one find widget for the page, in the column whose text has the focus; with the page
// focused and no column (a diff opened from the Log), the column last used, else the working tree's.
const finder = pageFindWidget((history) => host.postMessage({ kind: 'findHistory', history }));
const findTargets: FindTarget[] = views.map((view, index) => editorFindTarget(view, data.panes[index]?.title ?? '', view.dom.parentElement as HTMLElement,
  { changeMap: index === 1 ? changeMap : leftMap }));
document.addEventListener('keydown', (event) => {
  const view = views.find((each) => each.hasFocus) ?? lastFocused ?? views[1] ?? views[0];
  findKey(finder, event, view && findTargets[views.indexOf(view)]);
}, true);
// REQ-DIF-106 and REQ-CMD-012: right-click in a column is VS Code's own menu, which offers Add Selection to
// Chat beside its Cut, Copy and Paste while chat is there (the `webview/context` entry's `when`).
views.forEach((view) => { view.dom.dataset.vscodeContext = JSON.stringify(SIDE_BY_SIDE_TEXT_CONTEXT); });
// The user moved first: the view stays where they put it.
for (const view of views) {
  for (const type of ['mousedown', 'keydown', 'wheel', 'touchstart'] as const) {
    view.dom.addEventListener(type, () => { placed = true; }, { passive: true });
  }
}
realign();
views.forEach((view, index) => colours.attach(index, view));
window.addEventListener('resize', drawLinks);

// --- Too large to read ----------------------------------------------------------------

// The host read neither side: one is over `diffEditor.maxFileSize`. The columns underneath are
// empty, so the notice covers them, centred, with the one way on — and the host refuses a save
// from this state, since an empty column saved would empty the file.
/** Set while the too-large notice is shown; the host's answer to a Diff Anyway that could not load. */
let anywayFailed: (() => void) | undefined;
if (data.tooLarge) {
  const notice = document.createElement('div');
  notice.className = 'side-by-side-too-large';
  notice.setAttribute('role', 'alert');
  const text = document.createElement('p');
  text.textContent = data.tooLarge.message;
  const { loading, waiting: label } = data.tooLarge;
  // DESIGN §8.1: the load shows the page's wait indicator, inline on the notice; the host replaces the
  // page with the comparison, which ends it, or says the load failed.
  const waiting = new WaitingIndicator(notice, label, { inline: true });
  const anyway = button(data.tooLarge.button, data.tooLarge.message, () => {
    // Off while the sides load, not `disabled`: it keeps the focus and says why (DESIGN §8.1).
    if (anyway.getAttribute('aria-disabled') === 'true') return;
    anyway.setAttribute('aria-disabled', 'true');
    anyway.setAttribute('aria-description', loading);
    anyway.title = loading;
    waiting.start('diffAnyway');
    host.postMessage({ kind: 'diffAnyway' });
  });
  notice.append(text, anyway);
  waiting.attach(notice);
  // The button back, and the notice (role="alert") says so; another click tries again.
  anywayFailed = () => {
    waiting.stop();
    anyway.removeAttribute('aria-disabled');
    anyway.removeAttribute('aria-description');
    anyway.title = data.tooLarge?.message ?? '';
    text.textContent = data.tooLarge?.failed ?? '';
  };
  root.append(notice);
  anyway.focus();
}

// --- The host's answers ------------------------------------------------------------------

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  const message = event.data as { kind?: string; data?: TwoWayData; action?: string; keys?: Record<string, string | undefined> };
  if (message.kind === 'key') {
    if (message.action === 'showLineCommit') showLineCommit();
    else ACTIONS[message.action ?? '']?.run();
    return;
  }
  if (message.kind === 'busy') {
    const state = event.data as { label?: unknown; reason?: unknown; tree?: unknown; refused?: unknown };
    busy.host(state.label, state.reason, state.tree, state.refused);
    return;
  }
  if (message.kind === 'anywayFailed') {
    anywayFailed?.();
    return;
  }
  if (message.kind === 'handover' || message.kind === 'openFile') {
    // REQ-DIF-104: what a switch to VS Code's diff editor carries over — the unsaved working column, the top line.
    // REQ-DIF-121: Open File takes the top line too.
    const working = data.panes.findIndex((pane) => pane.role === 'working');
    const view = views[working] ?? views[1];
    const line = view ? view.state.doc.lineAt(view.lineBlockAtHeight(view.scrollDOM.scrollTop).from).number : 1;
    host.postMessage(message.kind === 'openFile' ? { kind: 'openFile', line }
      : { kind: 'handover', text: dirty && views[working] ? views[working].state.doc.toString() : null, line });
    return;
  }
  if (message.kind === 'retheme') {
    colours.retheme();
    return;
  }
  if (message.kind === 'keys') {
    const keys = event.data as { keys?: unknown; comment?: unknown };
    applyEditorKeys(views, keys.keys, keys.comment);
    return;
  }
  if (message.kind === 'wrap') {
    applyWrap(views, (event.data as { wrap?: unknown }).wrap, (view, line) => {
      const other = views[sideOf(view) === 'a' ? 1 : 0];
      if (other) placeColumns(view, line, [[other, (at) => mapLine(chunks, at, sideOf(view))]], drawLinks);
    });
    return;
  }
  if (message.kind === 'blame') {
    const answer = event.data as { show?: unknown; panes?: BlameColumn[] | null };
    blame.apply(answer.show === true, answer.panes ?? null);
    return;
  }
  if (message.kind === 'tokens') {
    colours.receive(event.data as { pane?: unknown; generation?: unknown; answer?: unknown });
    return;
  }
  if (message.kind !== 'data' || !message.data) return;
  showKeys(message.keys);
  const chat = (event.data as { chat?: { available?: unknown; key?: unknown } }).chat;
  chatButton.style.display = chat?.available === true ? '' : 'none';
  chatButton.title = typeof chat?.key === 'string' ? `${CHAT_TEXT} (${chat.key})` : CHAT_TEXT;
  data = message.data;
  showMode();
  data.panes.forEach((pane, index) => {
    const view = views[index];
    const heading = headings[index];
    if (heading) {
      heading.textContent = pane.title;
      heading.title = pane.detail;
      if (index === 1) heading.append(pendingNote);
    }
    if (!view) return;
    if (pane.role === 'working' && dirty) {
      // The working tree's column keeps what is being typed — until the host's text is the
      // same, which is what a save looks like from here.
      const same = splitLines(view.state.doc.toString()).join('\n') === splitLines(pane.text).join('\n');
      if (!same) return;
      dirty = false;
      host.postMessage({ kind: 'dirty', dirty: false });
      return;
    }
    fromHost = true;
    setText(view, pane.text);
    fromHost = false;
  });
  realign();
});

// REQ-DIF-103: what is pending is written when the page loses focus; the host
// writes it too when the tab goes to the back or closes, which the page cannot report.
window.addEventListener('blur', () => { if (pending.size) host.postMessage({ kind: 'stageNow' }); });
document.addEventListener('visibilitychange', () => { if (document.hidden && pending.size) host.postMessage({ kind: 'stageNow' }); });

host.postMessage({ kind: 'ready' });
