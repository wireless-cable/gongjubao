/**
 * The graph webview (REQ-ARC-010, REQ-ARC-033, REQ-ARC-034, REQ-CMD-012).
 *
 * The commit and ref-chip menus are VS Code's own: the page writes the right-clicked row's
 * `data-vscode-context`, and the `webview/context` contributions do the rest.
 *
 *   - **Plain TypeScript and a canvas** for the rows and the lanes (REQ-ARC-034). Lit is kept off the
 *     per-frame scroll path entirely: a reconciler between a scroll event and a paint is
 *     what makes a large graph stutter, and no amount of tuning fixes it afterwards.
 *
 * The rows are absolutely positioned inside a spacer tall enough for the whole history,
 * so the scrollbar is honest about the length while only the visible slice exists in the
 * DOM. The lanes are painted onto one canvas the height of the viewport.
 */

import { LANE_COLOUR_IDS, laneColourVariable } from '../core/log/lane-colours';
import { FILTER_COLOURS, filterTint } from '../core/log/filters';
import { clampGraphScroll, fullRefsPlacement, graphColumn, rowLaneExtent, textOffset, LANE_WIDTH, type GraphColumn } from '../core/log/column';
import { WaitingIndicator, liveRegion } from './waiting';
import {
  nextSelection, selectionForMenu, NO_SELECTION,
  type SelectionState, type SelectModifiers,
} from '../core/log/selection';
import {
  FROM_WEBVIEW_KINDS, TO_WEBVIEW_KINDS, parseMessage,
  type FromWebview, type GraphRow, type GraphSettings, type ToWebview,
} from '../core/log/protocol';
import { visibleOnOneLine } from '../core/review/quote';
import { REF_CUE, compactRefs, withTagsHidden } from '../core/log/refs';
import { RefsHover, RefsOpening } from '../core/log/refs-hover';
import { CompactGraph, COMPACT_COLUMNS, bundleLinks, unpackEdges, type CompactArrow, type CompactRow } from '../core/log/order';
import { commitContext, refContext } from '../core/log/menu';
import { STASH_REF } from '../core/log/refs';
import { rowLabel } from '../core/a11y/announce';
import { mailtoHref } from '../core/git/containment';
import { COLUMNS, columnContext, normaliseLayout, visibleColumns, formatDate, dateTooltip, authorDiffers, authorTooltip, isMergeCommit, AUTHOR_MARKER } from '../core/log/columns';
import { visibleWindow, appendPage, internPeople } from '../core/log/virtual';
/** One string per person across the drawing's rows; cleared with it. */
const people = new Map<string, string>();
import { groupFiles, fileContext, onlyAffected, fileBadge } from '../core/log/files';
import type { CommitDetails } from '../core/log/protocol';
import { comparePair, selectionMode, collapseContained, signatureCopy, type SignatureBadge } from '../core/log/details';
import { fitMenu, icon, menuKeys, presentMenu, setPressed } from './icons';
import { guardSelection } from './selection';
import { textOn } from '../core/theme/contrast';
import { keepSelectAllInFields } from './select-all';
import { reportFocus } from './page-focus';
import { questions } from './question';
import type { FromQuestion } from '../core/question';
import type { PageFocus } from '../core/page-focus';
import { continuesRun, repositoryColourVar, repositoryPin } from '../core/workspace/identity';

keepSelectAllInFields();

// The selected text's colour, when the theme's own would not read.
// Only the Log draws the HEAD chip, filled with its colour; its text is black or white, whichever reads.
guardSelection((themeColour) => {
  const chip = textOn(themeColour('gitDecoration-modifiedResourceForeground'));
  if (chip) document.documentElement.style.setProperty('--ij-head-chip-foreground', chip);
  else document.documentElement.style.removeProperty('--ij-head-chip-foreground');
});

interface VsCodeApi {
  postMessage(message: FromWebview | PageFocus | FromQuestion | { type: 'questions-ready' }): void;
  getState(): PersistedState | undefined;
  setState(state: PersistedState): void;
}

/** REQ-ARC-033: what survives the view being hidden, without `retainContextWhenHidden`. */
interface PersistedState {
  readonly scrollTop: number;
  /** REQ-LOG-116: a list. A restored `selected` string (one hash) is still accepted. */
  readonly selection: readonly string[];
  readonly refsColumnWidth: number;
}

declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();
reportFocus((message) => vscode.postMessage(message));
const ROW_HEIGHT = 22;
/** Rows drawn beyond the viewport, so a fast scroll does not reveal blank space. */
const OVERSCAN = 8;

let rows: GraphRow[] = [];
let width = 1;
/** REQ-LOG-134: the compact drawing of `rows`, built as they arrive; drawn when `settings.compactGraph` is on. */
let compact = new CompactGraph();
/** The rows drawn this render, by index: compact or plain, one answer for the painter and the text offset. */
const drawnRows = new Map<number, CompactRow>();
let selectedRows: ReadonlySet<number> = new Set();
/** Whether the host's settings have arrived once: a change after that is announced (REQ-LOG-134). */
let settingsSeen = false;
// The live region exists before its first text, or the first announcement may not be read (DESIGN §8.1).
liveRegion();

/** Row `index` as the graph draws it: columns and colours, the collapsed links' arrows (REQ-LOG-134). */
function shapeOf(index: number): CompactRow | undefined {
  const known = drawnRows.get(index);
  if (known) return known;
  const row = rows[index];
  if (!row) return undefined;
  const made: CompactRow = settings.compactGraph
    ? compact.row(index, selectedRows)
    : { lane: row.lane, colour: row.lane, current: false, arrows: [],
      edges: row.edges.map((edge) => ({ fromLane: edge.fromLane, toLane: edge.toLane, colour: edge.fromLane, current: false })) };
  drawnRows.set(index, made);
  return made;
}

/** The graph's width in lanes: the compact drawing's own, or the layout's (REQ-LOG-114). */
const graphLanes = (): number => (settings.compactGraph ? Math.min(Math.max(1, compact.width()), COMPACT_COLUMNS) : width);
/** REQ-LOG-139: the row whose bundle is under the pointer, drawn in `focusBorder`; -1 for none. */
let hoveredBundle = -1;
let more = false;
/**
 * REQ-LOG-119: what the hosting service said, keyed by hash.
 *
 * Its own map rather than a field on the row, because the answers arrive *after* the rows and
 * outlive them: a page replaced by a reload keeps whatever the host had already said about the
 * commits it still holds, and nothing has to re-ask to redraw.
 */
const hostSignatures = new Map<string, 'verified' | 'unverified' | 'unknown'>();
/**
 * REQ-LOG-115: git's signature state, asked for the rows on screen.
 *
 * A page carries it only when the signature filter made git compute it; otherwise this map
 * fills as rows come into view. `asked` keeps a hash from being asked twice per drawing.
 */
const signatures = new Map<string, SignatureBadge | null>();
const asked = new Set<string>();
let signatureTimer: ReturnType<typeof setTimeout> | undefined;
const signatureOf = (row: GraphRow): SignatureBadge | null | undefined =>
  row.signature !== undefined ? row.signature : signatures.get(row.hash);
/**
 * The selected rows and the anchor a `Shift` range extends from (REQ-LOG-116).
 *
 * A list, so `Compare Versions`, which `COMMIT_MENU` gates on `selection: 'two'`, can be enabled.
 * The rules live in `core/log/selection.ts` so they can be tested without a browser.
 */
let chosen: SelectionState = NO_SELECTION;
/**
 * The row that carries `tabindex="0"` (REQ-A11Y-001).
 *
 * A grid is one tab stop, not one per row: Tab reaches the grid, arrows move inside it.
 * Rows with `role="row"` and no `tabindex` at all let Tab go from the
 * filter field straight past the log to the document body — a commit could be *seen* by
 * keyboard and never reached, which fails REQ-A11Y-001's script at its second step.
 */
let focusedHash: string | null = null;
let settings: GraphSettings = {
  compactReferences: false,
  // REQ-LOG-115: off until the extension says otherwise, which is the setting's own default.
  signatureTint: false,
  hostVerification: false,
  showTagNames: true,
  compactGraph: true,
  repositories: [],
  preferCommitDate: false,
  order: 'date',
  firstParentOnly: false,
  noMerges: false,
  hiddenColumns: [],
  collapseLinearBranches: false,
  columnLayout: { order: ['subject', 'author', 'date', 'hash'], widths: {} },
  dateFormat: 'absolute',
  groupChangedFiles: 'directory',
  previewLocation: 'right',
};

const scroller = document.getElementById('scroller') as HTMLDivElement;
const spacer = document.getElementById('spacer') as HTMLDivElement;
const canvas = document.getElementById('lanes') as HTMLCanvasElement;
const graphScroll = document.getElementById('graph-scroll') as HTMLDivElement;
const graphScrollSpacer = document.getElementById('graph-scroll-spacer') as HTMLDivElement;
// REQ-LOG-020: the header's right-click menu is VS Code's own, given which columns show; registered once —
// the header's cells are redrawn, it is not. A cell's click keeps the drawn menu (`openColumnMenu`, a drop-down).
document.getElementById('columns')?.addEventListener('contextmenu', (event) => {
  (event.currentTarget as HTMLElement).dataset.vscodeContext = JSON.stringify(columnContext(settings.hiddenColumns, settings.repositories.length > 0));
});

/**
 * REQ-LOG-114: how wide the graph is allowed to be, and how far it has been scrolled.
 *
 * Recomputed on every render because it depends on the pane's width, which changes when the
 * panel is dragged, when the details pane opens and when the window resizes — none of which
 * this webview is told about except through a render.
 */
let column: GraphColumn = graphColumn(1, 0);
let graphScrollX = 0;

/** Size the graph column for the pane as it is now, and show or hide its scrollbar. */
function measureColumn(): void {
  column = graphColumn(graphLanes(), scroller.clientWidth);
  graphScrollX = clampGraphScroll(graphScrollX, column);
  graphScroll.hidden = !column.scrollable;
  graphScroll.style.width = `${column.width}px`;
  graphScrollSpacer.style.width = `${column.lanesWidth}px`;
  // Assigned rather than left alone: a clamp that moved the offset has to move the scrollbar
  // with it, or the next `scroll` event puts the stale value straight back.
  if (Math.round(graphScroll.scrollLeft) !== Math.round(graphScrollX)) {
    graphScroll.scrollLeft = graphScrollX;
  }
}

graphScroll.addEventListener('scroll', () => {
  graphScrollX = clampGraphScroll(graphScroll.scrollLeft, column);
  // Only the canvas moves. The subject and the ref chips stay where they are, which is the
  // half of REQ-LOG-114 that a plain `overflow-x` on the scroller would have got wrong.
  paintVisible();
});

/** Rows currently in the DOM, keyed by hash, so a scroll reuses rather than rebuilds. */
const live = new Map<string, HTMLDivElement>();
/**
 * What each live row was drawn from. A reload keeps the hashes but not always the content — a
 * run collapsed under a tip, a ref moved onto a commit, a host signature come in — and a row
 * kept by hash alone goes on showing the old content (E2E-LOG-008).
 */
const drawnFrom = new WeakMap<HTMLDivElement, string>();
const drawing = (row: GraphRow): string =>
  `${JSON.stringify(row)}|${hostSignatures.get(row.hash) ?? ''}|${String(signatureOf(row))}`;

function post(message: FromWebview): void {
  vscode.postMessage(message);
}

/**
 * Restore what `setState` kept.
 *
 * Wrapped because a webview restored into a different build may hold a shape this one
 * does not understand, and losing the scroll position is a far better outcome than
 * failing to start.
 */
function restore(): PersistedState | undefined {
  try {
    return vscode.getState();
  } catch {
    return undefined;
  }
}

function persist(): void {
  try {
    vscode.setState({
      scrollTop: scroller.scrollTop,
      selection: chosen.selection,
      refsColumnWidth: 180,
    });
  } catch {
    // A webview with storage disabled still works; it just forgets where it was.
  }
}

// --- Painting -------------------------------------------------------------------------

/**
 * Paint the lanes for the visible slice.
 *
 * Colours come from the stylesheet's resolved custom properties rather than literals, so
 * the canvas follows the theme like the DOM does (REQ-ARC-032). `getComputedStyle` is
 * read once per paint, not once per edge.
 */
function paint(first: number, last: number): void {
  const dpr = window.devicePixelRatio || 1;
  const height = scroller.clientHeight;
  // REQ-LOG-114: the canvas is the *column's* width, not the lanes'. It is a window onto a
  // graph that may be wider than it, and `graphScrollX` is where that window sits — drawing
  // the full lane width and letting it overhang would put the lanes back under the subject.
  const pixelWidth = Math.max(1, column.width);
  canvas.width = Math.ceil(pixelWidth * dpr);
  canvas.height = Math.ceil(height * dpr);
  canvas.style.width = `${pixelWidth}px`;
  canvas.style.height = `${height}px`;
  canvas.style.transform = `translateY(${scroller.scrollTop}px)`;

  const context = canvas.getContext('2d');
  if (!context) return;
  context.setTransform(dpr, 0, 0, dpr, 0, 0);
  context.clearRect(0, 0, pixelWidth, height);
  context.translate(-graphScrollX, 0);

  const style = getComputedStyle(document.body);
  const fallback = style.getPropertyValue('--vscode-editorLineNumber-foreground').trim()
    || style.getPropertyValue('--vscode-foreground').trim();

  // REQ-A11Y-010: the lane palette is contributed by this extension, so a theme can
  // override it. Resolved once per paint rather than once per edge — `getComputedStyle` is
  // already read once here, and `getPropertyValue` on a resolved style is cheap, but the
  // lane count is unbounded and the palette is not.
  //
  // The fallback matters: a contributed colour that a theme has not been rebuilt for
  // resolves to an empty string, and an empty `strokeStyle` leaves the previous colour in
  // place — a graph drawn entirely in whichever hue happened to be set last.
  const palette = LANE_COLOUR_IDS.map((_, lane) =>
    style.getPropertyValue(laneColourVariable(lane)).trim() || fallback);
  // The ring's interior for a merge node. The canvas sits *under* the rows, so this is the
  // body's own background rather than the row's — a hovered row covers the lanes entirely.
  const ringFill = style.getPropertyValue('--vscode-editor-background').trim();
  // REQ-LOG-139: the bundle is never a lane colour, so it cannot read as one more lane; hovered, the focus colour.
  const bundleColour = style.getPropertyValue('--vscode-descriptionForeground').trim() || fallback;
  const bundleHot = style.getPropertyValue('--vscode-focusBorder').trim() || bundleColour;
  const bundleWidth = (count: number): number => Math.min(1.5 * Math.sqrt(count), 6);
  const laneColour = (lane: number): string =>
    palette[Math.abs(lane) % palette.length] as string;

  context.lineWidth = 1.5;

  const centre = (lane: number) => lane * LANE_WIDTH + LANE_WIDTH / 2;
  const top = first * ROW_HEIGHT - scroller.scrollTop;

  for (let index = first; index <= last && index < rows.length; index++) {
    const row = rows[index]!;
    const shape = shapeOf(index)!;
    const y = top + (index - first) * ROW_HEIGHT + ROW_HEIGHT / 2;

    for (const edge of shape.edges) {
      // REQ-LOG-008: the segment below a collapsed row stands for the commits it hides, and
      // is dotted so it does not read as one parent link.
      context.setLineDash(row.collapsed && edge.fromLane === shape.lane ? [2, 3] : []);
      // Coloured by the lane the segment *starts* in, so a line keeps its colour as it
      // bends across — colouring by `toLane` would make one edge change hue mid-row and
      // read as two. In the compact graph (REQ-LOG-134) that is the layout's lane, not the column.
      context.strokeStyle = laneColour(edge.colour);
      // REQ-LOG-134: the current branch's line a little heavier, as the mockup draws it.
      context.lineWidth = edge.current ? 2.5 : 1.5;
      // REQ-LOG-139: segments sharing a pair of columns in the bundle, one line as wide as √n; hovered from either row.
      if (edge.count !== undefined) {
        context.strokeStyle = index === hoveredBundle || index + 1 === hoveredBundle ? bundleHot : bundleColour;
        context.lineWidth = bundleWidth(edge.count);
        context.lineCap = 'round';
      }
      context.beginPath();
      context.moveTo(centre(edge.fromLane), y);
      // A curve rather than a diagonal where the lane changes: the bend reads as one
      // line moving across, where a straight diagonal through a row of text reads as a
      // strike-through.
      if (edge.fromLane === edge.toLane) {
        context.lineTo(centre(edge.toLane), y + ROW_HEIGHT);
      } else {
        context.bezierCurveTo(
          centre(edge.fromLane), y + ROW_HEIGHT * 0.5,
          centre(edge.toLane), y + ROW_HEIGHT * 0.5,
          centre(edge.toLane), y + ROW_HEIGHT,
        );
      }
      context.stroke();
      context.lineCap = 'butt';
    }
    context.lineWidth = 1.5;
    // REQ-LOG-134: a collapsed link's two ends, each a short stub and an arrowhead pointing at the other end.
    for (const arrow of shape.arrows) {
      const x = centre(arrow.lane);
      const sign = arrow.down ? 1 : -1;
      context.setLineDash([]);
      // REQ-LOG-139: a stack in the bundle: a 4 px stub as wide as the bundle, then up to 3 heads 3 px apart.
      if (arrow.targets) {
        const colour = index === hoveredBundle ? bundleHot : bundleColour;
        context.strokeStyle = colour;
        context.fillStyle = colour;
        context.lineWidth = bundleWidth(arrow.targets.length);
        context.beginPath();
        context.moveTo(x, y);
        context.lineTo(x, y + sign * 4);
        context.stroke();
        context.lineWidth = 1.5;
        for (let head = 0; head < Math.min(arrow.targets.length, 3); head++) {
          const at = y + sign * (3 + head * 3);
          context.beginPath();
          context.moveTo(x - 4, at);
          context.lineTo(x + 4, at);
          context.lineTo(x, at + sign * 3.5);
          context.closePath();
          context.fill();
        }
        continue;
      }
      context.strokeStyle = laneColour(arrow.colour);
      context.fillStyle = laneColour(arrow.colour);
      context.beginPath();
      context.moveTo(x, y);
      context.lineTo(x, y + sign * 6);
      context.stroke();
      context.beginPath();
      context.moveTo(x - 3.5, y + sign * 5);
      context.lineTo(x + 3.5, y + sign * 5);
      context.lineTo(x, y + sign * 9.5);
      context.closePath();
      context.fill();
    }

    context.setLineDash([]);
    // A merge is a ring, an ordinary commit a filled dot. Shape, not colour alone: the lane
    // palette is already carrying lane identity, and REQ-A11Y-010 leaves it nothing to spare.
    const merge = isMergeCommit(row);
    context.beginPath();
    context.arc(centre(shape.lane), y, merge ? 4.5 : 3.5, 0, Math.PI * 2);
    // REQ-LOG-122: a commit only the upstream has is an empty circle — the dot's size with a
    // thin rim, which a merge's larger, heavier ring is not.
    if (row.incoming && !merge) {
      if (ringFill) {
        context.fillStyle = ringFill;
        context.fill();
      }
      context.strokeStyle = laneColour(shape.colour);
      context.stroke();
    } else if (merge) {
      if (ringFill) {
        context.fillStyle = ringFill;
        context.fill();
      }
      context.strokeStyle = laneColour(shape.colour);
      context.lineWidth = 2;
      context.stroke();
      // Restored for the next row's edges, which are drawn with the thinner line.
      context.lineWidth = 1.5;
    } else {
      context.fillStyle = laneColour(shape.colour);
      context.fill();
    }
  }
}

// --- Rows -----------------------------------------------------------------------------


function chipElement(kind: string, name: string): HTMLSpanElement {
  const chip = document.createElement('span');
  chip.className = 'chip';
  chip.dataset.kind = kind;
  const cue = REF_CUE[kind as keyof typeof REF_CUE];
  // REQ-LOG-003: the glyph is the non-colour cue, and the label is what a screen reader
  // reads — the colour alone is never the distinction.
  chip.dataset.name = name;
  // git allows bidirectional and zero-width characters in a name: drawn as they are, one ref can look like another.
  const shown = visibleOnOneLine(name);
  // The text is a span of its own, which takes the two lines and the ellipsis while the chip
  // centres it. A name may break after each `/` (a `<wbr>`, which adds nothing to the text), then at the space after
  // the glyph, and inside a word only when nothing else fits (DESIGN §11.10: `▶ / main`, not `▶ mai / n`).
  const text = document.createElement('span');
  text.className = 'chip-text';
  shown.split('/').forEach((part, at) => {
    if (at > 0) text.append('/', document.createElement('wbr'));
    text.append(part);
  });
  if (cue) text.prepend(`${cue.glyph} `);
  chip.append(text);
  if (cue) chip.setAttribute('aria-label', `${cue.label} ${shown}`);
  return chip;
}

/**
 * REQ-TW-005, REQ-TW-034, REQ-CMT-103: a repository's bar, in the colour its Repositories view icon has, with the
 * foreground as the fallback for a theme that leaves the slot's colour empty.
 */
function repositoryBar(slot: number): HTMLSpanElement {
  const bar = document.createElement('span');
  bar.className = 'repository-bar';
  bar.style.background = repositoryColourVar(slot);
  return bar;
}

function buildRow(row: GraphRow): HTMLDivElement {
  const repository = row.root !== undefined ? settings.repositories[row.root] : undefined;
  const element = document.createElement('div');
  element.className = 'row';
  element.setAttribute('role', 'row');
  // REQ-A11Y-003: the row's own accessible name carries subject, author, date and refs, so a
  // screen reader moving down the list says who wrote each commit without the user stepping
  // into the row to find out.
  element.setAttribute('aria-label', rowLabel({
    subject: row.subject,
    author: row.author,
    date: formatDate(row.date, settings.dateFormat === 'relative' ? 'relative' : 'absolute'),
    hash: row.hash.slice(0, 8),
    refs: withTagsHidden(row.refs, settings.showTagNames).map((ref) => ({ kind: ref.kind, name: ref.name })),
    ...(row.incomingLabel ? { incoming: row.incomingLabel } : {}),
    ...(row.ignoredLabel ? { ignored: row.ignoredLabel } : {}),
    ...(row.undrawnLabel ? { undrawn: row.undrawnLabel } : {}),
    ...(repository ? { repository: repository.label } : {}),
  }));
  if (row.incoming) element.classList.add('incoming');
  element.dataset.hash = row.hash;
  // Where its dot is painted, for a test that reads the canvas (E2E-LOG-122).
  element.style.paddingLeft = `${column.width}px`;

  const visible = withTagsHidden(row.refs, settings.showTagNames);
  const { shown, overflow } = compactRefs(visible, settings.compactReferences);

  const chips = document.createElement('span');
  chips.className = 'refs-inline';
  for (const ref of shown) chips.append(chipElement(ref.kind, ref.name));
  if (overflow > 0) {
    const rest = document.createElement('span');
    rest.className = 'chip overflow';
    rest.textContent = `+${overflow}`;
    chips.append(rest);
  }
  /*
   * Each drawn ref in full, over the neighbouring cells while the pointer is on its chip; not a tooltip. Hidden from
   * screen readers, which have every name in the row's label and in the chips' own.
   */
  if (shown.length > 0) {
    const full = document.createElement('span');
    full.className = 'refs-full';
    full.setAttribute('aria-hidden', 'true');
    for (const ref of shown) {
      const whole = chipElement(ref.kind, ref.name);
      whole.className = 'chip-full';
      whole.removeAttribute('aria-label');
      full.append(whole);
    }
    chips.append(full);
  }

  const subject = document.createElement('span');
  subject.className = 'subject';
  subject.textContent = row.collapsed
    ? `${row.subject}  ⋯ ${row.collapsed} more`
    : row.subject;
  // REQ-BLM-034: listed as usual, with words before the subject (where a long one cannot cut
  // them off) saying blame passes over it.
  // The same for a commit with more parents than the graph draws.
  for (const label of [row.undrawnLabel, row.ignoredLabel]) {
    if (!label) continue;
    const mark = document.createElement('span');
    mark.className = 'ignored-mark';
    mark.textContent = label;
    subject.prepend(mark, ' ');
  }

  const columns = visibleColumns(settings.hiddenColumns);

  const author = document.createElement('span');
  author.className = 'author';
  // REQ-LOG-022: a commit whose author and committer differ carries a visible marker, and
  // the tooltip names both. The case is a rebase or cherry-pick, where reading only the
  // author tells you something untrue about who put the commit on this branch.
  const differs = row.committer ? authorDiffers(
    { name: row.author, email: row.authorEmail ?? '' },
    { name: row.committer, email: row.committerEmail ?? '' },
  ) : false;
  author.textContent = differs ? `${row.author}${AUTHOR_MARKER}` : row.author;
  if (row.committer) {
    author.title = authorTooltip(
      { name: row.author, email: row.authorEmail ?? '' },
      { name: row.committer, email: row.committerEmail ?? '' },
    );
  }

  const date = document.createElement('span');
  date.className = 'date';
  // REQ-LOG-023: the cell follows the setting; the tooltip is always the full timestamp.
  date.textContent = formatDate(row.date, settings.dateFormat === 'relative' ? 'relative' : 'absolute');
  date.title = dateTooltip(row.date);

  const hash = document.createElement('span');
  hash.className = 'hash';
  hash.textContent = row.hash.slice(0, 8);

  /**
   * REQ-LOG-115: the signature, beside the hash.
   *
   * A **mark with a title**, not a colour: [REQ-A11Y-004](#21-accessibility-theming-and-localisation)
   * forbids colour as the only carrier, and the optional row tint below is reinforcement for
   * this rather than the other way round. Four states, because `%G?` reports six outcomes and
   * a *bad* signature shown as merely unsigned is the one case where saying nothing is
   * dangerous.
   *
   * Unsigned gets nothing at all. It is the ordinary state of nearly every commit everywhere,
   * and a mark on almost every row is a mark that stops being read on the first screen.
   */
  const signature = signatureOf(row);
  if (signature) {
    const badge = document.createElement('span');
    badge.className = `signature ${signature}`;
    badge.textContent = signature === 'signed' ? '🔒'
      : signature === 'untrusted' ? '🔓'
      : signature === 'invalid' ? '⚠' : '?';
    badge.title = signature === 'signed' ? 'Signature verified'
      : signature === 'untrusted' ? 'Signed, but the key is not trusted here'
      : signature === 'invalid' ? 'The signature did not verify'
      : 'The signature could not be checked — usually a missing public key';
    // Announced as the words rather than as an emoji nobody's reader pronounces usefully.
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', badge.title);
    // After the hash, so every hash starts at the same x whether or not its commit is signed.
    hash.append(' ', badge);
  }
  /**
   * REQ-LOG-119: and what the **host** said, beside it rather than instead of it.
   *
   * Two marks can sit on one row and that is the point: git's answer is "this machine trusts
   * the key" and the host's is "the key is on the account that pushed it", and they disagree in
   * both directions — a commit signed by GitHub's web editor is verified there and unverifiable
   * here; a commit signed with a local key never uploaded is the reverse. Merging them would
   * have to pick one, and picking wrong is a badge claiming a check nobody ran.
   *
   * `unknown` draws nothing: not asked, not known, or no answer yet. A page that is still
   * waiting looks exactly like one that was never going to be told, which is honest — neither
   * of them knows anything.
   */
  // Only while the setting is on: a verdict kept from before it was turned off would not fit the 6.5em column.
  const host = settings.hostVerification ? hostSignatures.get(row.hash) : undefined;
  if (host === 'verified' || host === 'unverified') {
    const badge = document.createElement('span');
    badge.className = `host-signature ${host}`;
    badge.textContent = host === 'verified' ? '✔' : '•';
    badge.title = host === 'verified'
      ? 'GitHub verified this signature'
      : 'GitHub did not verify this signature';
    badge.setAttribute('role', 'img');
    badge.setAttribute('aria-label', badge.title);
    hash.append(' ', badge);
  }

  if (settings.signatureTint && signature !== undefined) {
    element.dataset.signature = signature ?? 'none';
  }

  const cells = { subject, author, date, hash };
  const ordered = orderedColumns(columns).map((column) => cells[column]);
  // The subject and its inline chips share one cell whose width does not depend on what is in
  // it, so the author, date and hash cells have the same x in every row.
  const subjectCell = document.createElement('span');
  subjectCell.className = 'subject-cell';
  // REQ-TW-005, DESIGN §11.11: with more than one repository, a Repository column first after the lanes,
  // the same width in every row; the bar in the repository's colour, its name, the path in the tooltip. Hidden from
  // screen readers, whose row label says "in <name>".
  const repositoryCell: HTMLSpanElement[] = [];
  if (repositoryColumn()) {
    const cell = document.createElement('span');
    cell.className = 'repository';
    cell.setAttribute('aria-hidden', 'true');
    if (repository) {
      const bar = repositoryBar(repository.slot);
      const name = document.createElement('span');
      name.className = 'repository-name';
      name.textContent = repository.label;
      // REQ-CMT-103: the name in the repository's colour, as its bar.
      name.style.color = repositoryColourVar(repository.slot);
      cell.title = repository.root;
      cell.append(bar, name);
    }
    repositoryCell.push(cell);
  }
  subjectCell.append(subject, chips);
  element.append(...repositoryCell, subjectCell, ...ordered);

  // REQ-A11Y-003: row and column semantics. A `role="row"` whose children are plain spans is
  // a row with no cells in it, which is what this was before — the chips are one cell, and
  // each visible column is another.
  chips.setAttribute('role', 'gridcell');
  for (const cell of [subject, ...ordered]) cell.setAttribute('role', 'gridcell');

  if (isMergeCommit(row)) element.classList.add('merge');
  if (row.refs.some((ref) => ref.kind === 'head')) element.classList.add('on-head');
  // REQ-LOG-040: the classes are the stylesheet's; which ones apply was decided by the
  // extension, where the repository-wide answers live.
  for (const highlight of row.highlights ?? []) element.classList.add(`hl-${highlight}`);
  return element;
}

/**
 * Render the visible slice.
 *
 * Plain DOM, no framework: this runs on every scroll frame. Rows already present are
 * moved rather than rebuilt, so a scroll of one row costs one node.
 */
/** The rows on screen and `overscan` either side (REQ-PERF-002): arithmetic, in the pure layer. */
function currentWindow(overscan = OVERSCAN): { first: number; last: number } {
  return visibleWindow({
    scrollTop: scroller.scrollTop,
    viewportHeight: scroller.clientHeight,
    rowHeight: ROW_HEIGHT,
    rowCount: rows.length,
    overscan,
  });
}

/** Repaint the slice that is on screen, without rebuilding a row. */
function paintVisible(): void {
  const { first, last } = currentWindow();
  paint(first, last);
}

// --- The column header (REQ-LOG-020, REQ-LOG-021) -------------------------------------

/** The visible columns after Subject, in the persisted order. */
function orderedColumns(visible: readonly string[]): Array<'author' | 'date' | 'hash'> {
  return settings.columnLayout.order.filter((column): column is 'author' | 'date' | 'hash' =>
    column !== 'subject' && visible.includes(column));
}

/** Widths as CSS variables, which the rows and the header both size their cells from. */
function applyWidths(widths: Readonly<Record<string, number>>): void {
  for (const column of COLUMNS) {
    const width = widths[column];
    if (width === undefined) document.body.style.removeProperty(`--col-${column}`);
    else document.body.style.setProperty(`--col-${column}`, `${width}px`);
  }
}

const COLUMN_TITLES: Readonly<Record<string, string>> = { repository: 'Repository', subject: 'Subject', author: 'Author', date: 'Date', hash: 'Hash' };

/** REQ-TW-005, REQ-LOG-140: the Repository column is drawn with more than one repository, unless the user hid it. */
const repositoryColumn = (): boolean => settings.repositories.length > 0 && !settings.hiddenColumns.includes('repository');

/** REQ-LOG-020: which columns show, as a menu of checkable items; Subject is not offered. */
function openColumnMenu(at: { x: number; y: number }): void {
  document.querySelectorAll('.column-menu').forEach((old) => old.remove());
  // Escape, Tab and an item give the focus back to where it was (the header cell); `presentMenu` does Tab.
  const back = document.activeElement;
  const done = (): void => {
    release();
    menu.remove();
    if (back instanceof HTMLElement && back.isConnected) back.focus();
  };
  const menu = document.createElement('div');
  // The shared menu (DESIGN §7.4): its look, its keys; `presentMenu` places and dismisses it.
  menu.className = 'menu ij-menu column-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Columns');
  // REQ-LOG-140: Repository first, only where there is one to hide (more than one repository).
  for (const column of [...(settings.repositories.length > 0 ? ['repository'] : []), ...COLUMNS.filter((each) => each !== 'subject')]) {
    const item = document.createElement('button');
    item.setAttribute('role', 'menuitemcheckbox');
    const shown = !settings.hiddenColumns.includes(column);
    item.setAttribute('aria-checked', String(shown));
    // DESIGN §7.4: the tick is the `check` glyph (section 7.3) in the 26 px check column, the label the column's name.
    item.textContent = COLUMN_TITLES[column] ?? column;
    const tick = shown ? icon('check') : null;
    if (tick) {
      tick.classList.add('menu-check');
      item.prepend(tick);
    }
    item.addEventListener('click', () => {
      post({ kind: 'toggleColumn', column });
      done();
    });
    menu.append(item);
  }
  // REQ-LOG-021: back to the default order and widths, which a drag cannot otherwise undo.
  const reset = document.createElement('button');
  reset.setAttribute('role', 'menuitem');
  reset.textContent = 'Reset Column Order and Widths';
  reset.addEventListener('click', () => {
    post({ kind: 'setColumnLayout', layout: {} });
    done();
  });
  // DESIGN §7.4: a group apart is VS Code's separator, the shared menu's `<hr>`.
  menu.append(document.createElement('hr'), reset);
  menuKeys(menu, done);
  document.body.append(menu);
  const release = presentMenu(menu, at);
  menu.querySelector('button')?.focus();
}

/** REQ-LOG-021: `column` moved to just before `target` (or to the end), then stored. */
function moveColumn(column: string, target: string | null): void {
  const order = settings.columnLayout.order.filter((each) => each !== column);
  const at = target === null ? order.length : order.indexOf(target);
  order.splice(at < 0 ? order.length : at, 0, column);
  const layout = normaliseLayout({ order: order as never, widths: settings.columnLayout.widths });
  settings = { ...settings, columnLayout: layout };
  post({ kind: 'setColumnLayout', layout });
  renderHeader();
  for (const element of live.values()) element.remove();
  live.clear();
  render();
}

function renderHeader(): void {
  const header = document.getElementById('columns');
  if (!header) return;
  header.replaceChildren();
  applyWidths(settings.columnLayout.widths);
  // REQ-TW-005, DESIGN §11.11: the Repository column's title, first after the lanes, with more than one repository.
  if (repositoryColumn()) {
    const repository = document.createElement('span');
    repository.className = 'col-repository';
    repository.textContent = 'Repository';
    header.append(repository);
  }
  const subject = document.createElement('span');
  subject.className = 'col-subject';
  subject.textContent = COLUMN_TITLES.subject ?? 'Subject';
  // The lanes' width is the header's own padding, as it is the rows' (set in `render`), so every cell's width
  // rule gives the same x in both.
  header.append(subject);
  const visible = visibleColumns(settings.hiddenColumns);
  for (const column of orderedColumns(visible)) {
    const cell = document.createElement('button');
    cell.className = `col-${column}`;
    cell.textContent = COLUMN_TITLES[column] ?? column;
    cell.title = 'Drag to reorder (Alt+Left/Right) · drag the left edge to resize · right-click to show or hide columns';
    cell.draggable = true;
    cell.addEventListener('dragstart', (event) => event.dataTransfer?.setData('text/plain', column));
    cell.addEventListener('dragover', (event) => event.preventDefault());
    cell.addEventListener('drop', (event) => {
      event.preventDefault();
      const dragged = event.dataTransfer?.getData('text/plain');
      if (dragged && dragged !== column) moveColumn(dragged, column);
    });
    cell.addEventListener('click', () => {
      const box = cell.getBoundingClientRect();
      openColumnMenu({ x: box.left, y: box.bottom });
    });
    // The keyboard's way to reorder, because a drag alone is mouse-only (REQ-A11Y-001).
    cell.addEventListener('keydown', (event) => {
      if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
      event.preventDefault();
      const order = orderedColumns(visible);
      const index = order.indexOf(column);
      const swap = order[index + (event.key === 'ArrowLeft' ? -1 : 2)] ?? null;
      if (event.key === 'ArrowLeft' && index === 0) return;
      moveColumn(column, swap);
      (document.querySelector(`#columns .col-${column}`) as HTMLElement | null)?.focus();
    });
    // The cells sit right of a flexible Subject, so a column grows by dragging its left edge.
    const handle = document.createElement('span');
    handle.className = 'col-resize';
    handle.setAttribute('aria-hidden', 'true');
    handle.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      cell.draggable = false;
      const startX = event.clientX;
      const startWidth = cell.getBoundingClientRect().width;
      let width = startWidth;
      // Captured so the drag keeps reporting once the pointer leaves the 5 px handle. A pointer
      // the browser does not track (one dispatched by a script) cannot be captured, and the
      // drag then works for as long as it stays on the handle.
      try {
        handle.setPointerCapture(event.pointerId);
      } catch {
        // Not an active pointer.
      }
      const move = (moved: PointerEvent) => {
        width = Math.max(40, Math.round(startWidth - (moved.clientX - startX)));
        document.body.style.setProperty(`--col-${column}`, `${width}px`);
        // The Repository cell can give way to the widened column; the pin keeps its x and width.
        placePin(pinNow());
      };
      const up = () => {
        handle.removeEventListener('pointermove', move);
        handle.removeEventListener('pointerup', up);
        cell.draggable = true;
        const layout = normaliseLayout({
          order: settings.columnLayout.order as never,
          widths: { ...settings.columnLayout.widths, [column]: width },
        });
        settings = { ...settings, columnLayout: layout };
        post({ kind: 'setColumnLayout', layout });
        placePin(pinNow());
      };
      handle.addEventListener('pointermove', move);
      handle.addEventListener('pointerup', up);
    });
    cell.prepend(handle);
    header.append(cell);
  }
}

/** REQ-TW-034: the top run's repository name, over the Repository cell of the top row, which hides its own. */
const pin = document.createElement('div');
pin.id = 'repository-pin';
pin.setAttribute('aria-hidden', 'true');
pin.hidden = true;
scroller.append(pin);

const rootAt = (index: number): number | undefined => rows[index]?.root;

function pinNow(): { index: number; offset: number } | undefined {
  return settings.repositories.length > 0 ? repositoryPin(rootAt, scroller.scrollTop, ROW_HEIGHT, rows.length) : undefined;
}

function placePin(at: { index: number; offset: number } | undefined): void {
  const row = at && rows[at.index];
  const repository = row?.root !== undefined ? settings.repositories[row.root] : undefined;
  const cell = row && live.get(row.hash)?.querySelector<HTMLElement>('.repository');
  pin.hidden = !at || !repository || !cell;
  if (!at || !repository || !cell) return;
  // The cell's own x and width: a row's first cell moves with the lanes' width (`--lane-gap`).
  const box = cell.getBoundingClientRect();
  pin.style.left = `${box.left - scroller.getBoundingClientRect().left}px`;
  pin.style.width = `${box.width}px`;
  // In the scroller, like the lanes' canvas, so a name moved up by `offset` is cut off at the scroller's top.
  pin.style.top = `${scroller.scrollTop + at.offset}px`;
  // Keyed on all three: new settings can give the same root another label or slot.
  const key = `${repository.slot}:${repository.label}:${repository.root}`;
  if (pin.dataset.key === key) return;
  pin.dataset.key = key;
  const name = document.createElement('span');
  name.className = 'repository-name';
  name.textContent = repository.label;
  name.style.color = repositoryColourVar(repository.slot);
  pin.replaceChildren(repositoryBar(repository.slot), name);
}

function render(): void {
  // REQ-LOG-134: drawn afresh each render, for the selection as it is now (its own links are never collapsed).
  drawnRows.clear();
  if (settings.compactGraph) {
    selectedRows = new Set(chosen.selection.map((hash) => compact.indexOf(hash)).filter((at) => at >= 0));
  }
  spacer.style.height = `${rows.length * ROW_HEIGHT}px`;
  // A list now shorter than the scroll position (a reload after the rows in view were dropped) is scrolled to its end
  // by hand: the canvas, translated to `scrollTop`, keeps the scroll area that tall, so the browser never clamps it
  // and the view showed no row at all (E2E-LOG-130, which E2E-NTF-013's before-all met).
  const end = Math.max(0, rows.length * ROW_HEIGHT - scroller.clientHeight);
  if (scroller.scrollTop > end) scroller.scrollTop = end;
  // REQ-A11Y-003: the grid's row count is the whole log, not the windowed slice — a
  // virtualised list that reports its visible rows tells a screen-reader user the history is
  // twenty commits long.
  //
  // **Set on every render, not only when a row element is created.** A page that arrives
  // while the viewport already holds its rows builds nothing, so the attribute would keep
  // the count from before that page — stale by a whole page, indefinitely, in
  // exactly the situation the attribute exists for: a long history being paged in. Measured
  // by `E2E-PERF-002`, which reads it back after loading all 250 000 commits and saw
  // **249 500**. The webview's `rows` was correct throughout; only what it told a screen
  // reader was wrong, so nothing visible said so.
  scroller.setAttribute('aria-rowcount', String(rows.length));
  // Before the rows are built: `buildRow` reads the column for its padding, and a row built
  // against last render's width would sit a lane off until something else redrew it.
  measureColumn();
  const header = document.getElementById('columns');
  if (header) {
    header.style.paddingLeft = `${column.width}px`;
    // The rows are as wide as the scroller's client area: a scrollbar that takes room takes it from the header too.
    header.style.setProperty('--ij-scrollbar', `${scroller.getBoundingClientRect().width - scroller.clientWidth}px`);
  }

  // REQ-PERF-002: the window is arithmetic, and it lives in the pure layer so a test can
  // load 250 000 rows into it without a browser.
  const { first, last } = currentWindow();
  // REQ-TW-034: a run of rows from one repository names it once; the top run's name is pinned while it scrolls.
  const pinned = pinNow();

  const wanted = new Set<string>();
  for (let index = first; index <= last; index++) {
    const row = rows[index];
    if (!row) continue;
    wanted.add(row.hash);
    let element = live.get(row.hash);
    const drawn = drawing(row);
    if (!element || drawnFrom.get(element) !== drawn) {
      const fresh = buildRow(row);
      drawnFrom.set(fresh, drawn);
      if (element) {
        // Replaced in place, keeping the keyboard where it was: a reload must not lose focus.
        const focused = element === document.activeElement;
        element.replaceWith(fresh);
        // Its tab stop first: a row without `tabindex` takes no focus, and the pass below sets it only later. Without
        // a scroll: the row is not placed yet, and the browser scrolled the view to its top 0.
        if (focused) {
          fresh.tabIndex = 0;
          fresh.focus({ preventScroll: true });
        }
      } else {
        spacer.append(fresh);
      }
      live.set(row.hash, fresh);
      element = fresh;
    }
    element.style.top = `${index * ROW_HEIGHT}px`;
    // REQ-LOG-114: on every pass, not only on the pass that built the row. The column changes
    // when the pane is dragged or the details pane opens, and a row left at the old padding
    // sits with its subject under the lanes until something else happens to rebuild it.
    const indent = textOffset(rowLaneExtent(shapeOf(index)!, shapeOf(index - 1)), column);
    element.style.paddingLeft = `${indent}px`;
    // The header is padded by the whole lane column; the difference keeps this row's cells under its titles
    // (graph.css, `--lane-gap`).
    element.style.setProperty('--lane-gap', `${column.width - indent}px`);
    // The column its node is drawn in, compact or not (REQ-LOG-134): what a pointer aims at, and what the tests read.
    element.dataset.lane = String(shapeOf(index)!.lane);
    element.setAttribute('aria-selected', String(chosen.selection.includes(row.hash)));
    // REQ-A11Y-001: exactly one row is in the tab order, and it is the one the arrows last
    // left. Falling back to the first row means the grid is reachable before anything has
    // been selected, which is the state it opens in.
    element.tabIndex = row.hash === (focusedHash ?? rows[0]?.hash) ? 0 : -1;
    element.querySelector('.repository')?.classList.toggle('unnamed', continuesRun(rootAt, index) || index === pinned?.index);
  }
  placePin(pinned);

  for (const [hash, element] of live) {
    if (!wanted.has(hash)) {
      element.remove();
      live.delete(hash);
    }
  }
  keepRefsPopup();

  paint(first, last);
  requestMoreIfNeeded();
  // After the scroll settles, not on every frame of it: rows flown past are not worth a verifier run.
  clearTimeout(signatureTimer);
  signatureTimer = setTimeout(requestSignatures, SIGNATURE_SETTLE_MS);
}

/** REQ-LOG-115: how long the view holds still before its rows' signatures are asked for. */
const SIGNATURE_SETTLE_MS = 100;

/** Ask for the signatures of the rows on screen that nobody has asked about yet. */
function requestSignatures(): void {
  const { first, last } = currentWindow(0);
  const hashes = rows.slice(first, last + 1)
    .filter((row) => row.signature === undefined && !asked.has(row.hash))
    .map((row) => row.hash);
  if (hashes.length === 0) return;
  for (const hash of hashes) asked.add(hash);
  post({ kind: 'requestSignatures', hashes });
}

/**
 * Ask for the next page when the last screen has come into view (REQ-LOG-100).
 *
 * **Its own function, and called from the scroll handler as well as from `render`, because
 * paging must not wait for a paint.** The scroll handler defers its render to
 * `requestAnimationFrame`, and a frame callback only runs when the document is actually
 * being composited — not in a window that is behind another, not in a hidden panel, not
 * under a compositor that has stopped. The `frame` guard is set when the scroll arrives and
 * cleared only inside that callback, so while nothing is painting the *first* scroll
 * swallows every one after it and the log stops asking for pages entirely.
 *
 * Measured by `E2E-PERF-002`: scrolled to the end of a 250 000-commit log, the webview sat at
 * 1 000 rows for the whole two-minute wait and posted its `requestMore` the instant the test
 * left the frame — the deferred callback finally running, minutes after the scroll that
 * scheduled it. The extension side was idle throughout and had answered every page in 1.3 s.
 *
 * The decision is arithmetic over numbers already in hand, so doing it on the scroll event
 * itself costs nothing; the extension drops a duplicate request while a page is in flight.
 */
function requestMoreIfNeeded(): void {
  if (!more) return;
  const { last } = currentWindow();
  if (last >= rows.length - OVERSCAN) post({ kind: 'requestMore', after: rows.at(-1)?.hash ?? null });
}

/**
 * Repaint when the theme changes (REQ-A11Y-011).
 *
 * "Changing theme MUST restyle open webviews without a reload." The DOM does that on its
 * own — every colour in `graph.css` is a `--vscode-*` token, and VS Code rewrites those in
 * place. **The canvas does not.** Lanes are painted imperatively with colours resolved at
 * paint time, so the pixels already drawn keep the old theme's hues until something else
 * happens to trigger a render — a scroll, a filter, a new page. Switch from Dark+ to Light+
 * and the graph stays dark on a white background until you touch it.
 *
 * VS Code signals the change by swapping the class on `document.body`
 * (`vscode-dark` / `vscode-light` / `vscode-high-contrast`) and updating the custom
 * properties. There is no event for it, so the class is what gets watched.
 */
new MutationObserver(() => render()).observe(document.body, {
  attributes: true,
  attributeFilter: ['class'],
});

let frame = 0;
scroller.addEventListener('scroll', () => {
  // Before the frame guard: see `requestMoreIfNeeded` for why paging cannot be left to a
  // callback that only runs while something is painting.
  requestMoreIfNeeded();
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    render();
    persist();
  });
});

window.addEventListener('resize', () => render());

// --- Selection and the context menu ----------------------------------------------------

function apply(state: SelectionState): void {
  chosen = state;
  post({ kind: 'select', hashes: state.selection });
  render();
  persist();
}

/** Activate a row, with whatever modifiers the event carried (REQ-LOG-116). */
function activate(hash: string, modifiers: SelectModifiers): void {
  apply(nextSelection(chosen, hash, modifiers, rows.map((row) => row.hash)));
}

/**
 * REQ-LOG-134: the arrow under the pointer, if a click landed on one: in the graph's part of the row, in an arrow's
 * column, on the half of the row the arrow points into.
 */
function arrowAt(row: HTMLDivElement, event: MouseEvent): CompactArrow | null {
  const at = graphPoint(row, event);
  return at?.shape.arrows.find((arrow) => arrow.lane === at.lane && arrow.down === at.below) ?? null;
}

/** The compact row under the pointer and the drawn column it is in, or null outside the row's graph column. */
function graphPoint(row: HTMLDivElement, event: MouseEvent): { index: number; shape: CompactRow; lane: number; below: boolean } | null {
  if (!settings.compactGraph) return null;
  const index = compact.indexOf(row.dataset.hash ?? '');
  const shape = shapeOf(index);
  if (!shape) return null;
  const box = row.getBoundingClientRect();
  const x = event.clientX - box.left;
  const y = event.clientY - box.top;
  // Inside the row's graph column only: a click with no position (`element.click()`, a key's activation) is at the
  // page's corner, which read as column 0's upward arrow and jumped (E2E-NTF-013 in the gate of dd10e490).
  if (x < 0 || x >= column.width || y < 0 || y > box.height) return null;
  return { index, shape, lane: Math.floor((x + graphScrollX) / LANE_WIDTH), below: y >= box.height / 2 };
}

/** A commit's subject for the bundle's tooltip and menu, or its short hash when it is not loaded. */
const subjectOf = (hash: string): string => rows[compact.indexOf(hash)]?.subject ?? hash.slice(0, 8);

/** REQ-LOG-139: the pointer on a row's bundle draws it in `focusBorder` and names it in the row's tooltip. */
function hoverBundle(row: HTMLDivElement | null, event: MouseEvent): void {
  const at = row ? graphPoint(row, event) : null;
  const links = at && at.lane === COMPACT_COLUMNS - 1 ? bundleLinks(at.shape) : null;
  const next = links ? at!.index : -1;
  if (row && links) {
    const title = links.to === undefined
      ? `${links.count} links grouped · click to choose one`
      : `${links.count} links to ${subjectOf(links.to)} grouped · click to choose one`;
    if (row.title !== title) row.title = title;
  } else if (row?.title.endsWith(' · click to choose one')) {
    row.removeAttribute('title');
  }
  if (next === hoveredBundle) return;
  hoveredBundle = next;
  paintVisible();
}
scroller.addEventListener('mousemove', (event) => hoverBundle((event.target as HTMLElement).closest('.row'), event));
scroller.addEventListener('mouseleave', (event) => hoverBundle(null, event));

/**
 * REQ-LOG-139: the commits a stack of the bundle's arrows points at, as a drawn menu at the pointer: at most 8, then
 * *Show N more…*, which asks the host for a Quick Pick of them all. An item goes there as an arrow's click does.
 */
function openBundleMenu(arrow: CompactArrow, at: { x: number; y: number }, row: HTMLDivElement): void {
  bundleMenuRelease?.();
  document.querySelectorAll('.bundle-menu').forEach((old) => old.remove());
  const targets = [...new Map(arrow.targets!.map((target) => [target.to, target])).values()];
  const done = (): void => {
    release();
    menu.remove();
    if (row.isConnected) row.focus();
  };
  const go = (hash: string): void => {
    done();
    post({ kind: 'goToRevision', revision: hash });
  };
  const menu = document.createElement('div');
  menu.className = 'menu ij-menu bundle-menu';
  menu.setAttribute('role', 'menu');
  // Named by the commit every link of the stack shares at this end; the items are their other ends.
  const subject = arrow.near === undefined ? null : subjectOf(arrow.near);
  menu.setAttribute('aria-label', subject === null ? 'Links' : `Links to ${subject}`);
  const title = document.createElement('div');
  title.className = 'bundle-menu-title';
  title.setAttribute('aria-hidden', 'true');
  title.textContent = subject === null ? `${targets.length} links · go to` : `${targets.length} links to ${subject} · go to`;
  menu.append(title);
  for (const target of targets.slice(0, 8)) {
    const item = document.createElement('button');
    item.setAttribute('role', 'menuitem');
    const name = subjectOf(target.to);
    item.setAttribute('aria-label', `Go to ${name}, ${target.to.slice(0, 8)}`);
    const dot = document.createElement('span');
    dot.className = 'bundle-dot';
    dot.style.background = `var(${laneColourVariable(target.colour)})`;
    const label = document.createElement('span');
    label.className = 'bundle-subject';
    label.textContent = name;
    const hash = document.createElement('span');
    hash.className = 'bundle-hash';
    hash.textContent = target.to.slice(0, 8);
    item.append(dot, label, hash);
    item.addEventListener('click', () => go(target.to));
    menu.append(item);
  }
  if (targets.length > 8) {
    const all = document.createElement('button');
    all.setAttribute('role', 'menuitem');
    all.textContent = `Show ${targets.length - 8} more…`;
    all.addEventListener('click', () => {
      done();
      post({ kind: 'pickRevision', revisions: targets.map((target) => ({ hash: target.to, subject: subjectOf(target.to) })) });
    });
    menu.append(document.createElement('hr'), all);
  }
  menuKeys(menu, done);
  document.body.append(menu);
  // No opener: a click anywhere outside the menu, the same row included, closes it. The row has the focus first, so
  // Tab gives it back there.
  row.focus({ preventScroll: true });
  const release = presentMenu(menu, at, () => menu.remove());
  bundleMenuRelease = release;
  menu.querySelector('button')?.focus();
}
/** The open bundle menu's `release`, so a second click on a stack drops the first menu's listeners. */
let bundleMenuRelease: (() => void) | null = null;

scroller.addEventListener('click', (event) => {
  const row = (event.target as HTMLElement).closest('.row') as HTMLDivElement | null;
  if (!row?.dataset.hash) return;
  // REQ-LOG-134: a click on a collapsed link's arrow goes to its other end, as a hash in a message does
  // (REQ-LOG-052): selected and revealed, loaded first when it is further down.
  const jump = arrowAt(row, event);
  if (jump !== null) {
    // REQ-LOG-139: a stack with more than one commit at its other ends asks which.
    if (jump.targets?.some((target) => target.to !== jump.to)) openBundleMenu(jump, { x: event.clientX, y: event.clientY }, row);
    else post({ kind: 'goToRevision', revision: jump.to });
    return;
  }
  // `metaKey` as well as `ctrlKey`: on macOS the toggle is Cmd, and a Ctrl-click there is a
  // right-click, which arrives as `contextmenu` and is handled below.
  activate(row.dataset.hash, {
    toggle: event.ctrlKey || event.metaKey,
    extend: event.shiftKey,
  });
});



/**
 * Arrow keys move within the grid; Enter selects (REQ-A11Y-001).
 *
 * Delegated to the scroller so it keeps working across the virtualised rebuild, which
 * replaces row elements as the list scrolls.
 */
/**
 * Open VS Code's menu on a row from the keyboard (REQ-A11Y-001): a `contextmenu` event at the row's
 * box, which the handler below gives its context and VS Code's webview script turns into its menu. Measured: inside
 * an Electron webview neither `Shift+F10` nor the Menu key produces one, so a menu reachable only by right-click
 * would need a mouse.
 */
function openCommitMenu(row: HTMLDivElement): void {
  const box = row.getBoundingClientRect();
  row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: box.left + 8, clientY: box.bottom }));
}

/** REQ-LOG-131: each branch's tip and whether its upstream has it (`tips`), for the row's `logTip`. */
let tips = new Map<string, string>();

scroller.addEventListener('keydown', (event) => {
  const row = (event.target as HTMLElement).closest('.row') as HTMLDivElement | null;
  if (!row?.dataset.hash) return;

  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    // REQ-A11Y-001: the keyboard reaches every part of the selection the mouse does.
    // `Ctrl`/`Cmd`+`Space` toggles, `Shift`+`Enter` extends — adding mouse multi-select
    // without these would make Compare Versions a function that needs a pointer, which is
    // exactly the defect this requirement exists to fix, moved one step along.
    activate(row.dataset.hash, {
      toggle: event.ctrlKey || event.metaKey,
      extend: event.shiftKey,
    });
    return;
  }

  // REQ-A11Y-001: the context menu has a keyboard opening of its own, and the page owns it
  // rather than waiting for the browser to synthesise a `contextmenu` event from the key.
  // Measured: inside an Electron webview neither `Shift+F10` nor the Menu key produces one,
  // so a menu reachable only by right-click is a function that needs a mouse.
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    event.preventDefault();
    openCommitMenu(row);
    return;
  }

  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (step === 0) return;
  event.preventDefault();
  const at = rows.findIndex((candidate) => candidate.hash === row.dataset.hash);
  const next = rows[at + step];
  if (!next) return;

  focusedHash = next.hash;
  // The target may be outside the rendered window, so the scroll comes first and the focus
  // after the render it triggers — focusing an element that does not exist yet is a no-op
  // that looks like the arrow key did nothing.
  scroller.scrollTop = Math.min(
    Math.max(scroller.scrollTop, (at + step + 1) * ROW_HEIGHT - scroller.clientHeight),
    (at + step) * ROW_HEIGHT,
  );
  render();
  live.get(next.hash)?.focus();
});

/**
 * Place a chip's whole name (`.refs-full`) before it shows, so it stays inside the row. The strip is laid out while
 * hidden; the stylesheet shows it while the pointer is on the chips and a name is marked `on`. The keyboard does not
 * open it: the row's label has every name. One row, on a pointer event: nothing on the scroll path.
 */
function placeFullRefs(row: Element | null | undefined, only: HTMLElement | null): void {
  const full = row?.querySelector<HTMLElement>('.refs-full');
  if (!row || !full?.parentElement) return;
  for (const whole of full.querySelectorAll<HTMLElement>('.chip-full')) {
    whole.classList.toggle('on', whole.dataset.name === only?.dataset.name && whole.dataset.kind === only?.dataset.kind);
  }
  const box = row.getBoundingClientRect();
  const style = getComputedStyle(row);
  // From the first chip, which in the references column starts left of its cell (`--lane-gap`).
  const cellLeft = full.parentElement.getBoundingClientRect().left;
  const chipLeft = full.parentElement.firstElementChild?.getBoundingClientRect().left ?? cellLeft;
  const place = fullRefsPlacement(chipLeft,
    box.left + parseFloat(style.paddingLeft), box.right - parseFloat(style.paddingRight));
  full.style.left = `${place.left + chipLeft - cellLeft}px`;
  full.style.maxWidth = `${place.maxWidth}px`;
  // A long name lies over `+N`, which stays on top, not drawn, so that the pointer can still reach it.
  const more = full.parentElement.querySelector('.chip.overflow');
  more?.classList.toggle('covered', full.getBoundingClientRect().right > more.getBoundingClientRect().left + 1);
}

scroller.addEventListener('pointerover', (event) => {
  const target = event.target as HTMLElement;
  const cell = target.closest('.refs-inline');
  // Inside the strip nothing changes: it lies under the pointer once shown, and its name is the chip's.
  if (!cell || target.closest('.refs-full')) return;
  placeFullRefs(cell.closest('.row'), target.closest<HTMLElement>('.chip[data-name]'));
});

// --- The popup of a commit's refs (REQ-LOG-004) ------------------------------------------

interface RefsPopup {
  readonly element: HTMLElement;
  readonly hover: RefsHover;
  readonly hash: string;
  /** The refs it lists, to tell a row drawn again from a row that changed. */
  readonly refs: string;
  /** The `+N` it belongs to, and where that was. */
  readonly top: number;
  anchor: HTMLElement;
}
let refsPopup: RefsPopup | null = null;

const refsOf = (hash: string): GraphRow['refs'] =>
  withTagsHidden(rows[compact.indexOf(hash)]?.refs ?? [], settings.showTagNames);

function closeRefsPopup(): void {
  refsPopup?.hover.stop();
  refsPopup?.element.remove();
  refsPopup = null;
}

/**
 * Every ref of the commit, one on each line, beside its `+N`. Only the pointer opens it and nothing in it takes the
 * focus: the row's label has every name. `RefsHover` says when it closes.
 */
function openRefsPopup(anchor: HTMLElement): void {
  const hash = anchor.closest<HTMLElement>('.row')?.dataset.hash;
  // A row drawn again while the popup waited has another chip, which the pointer enters anew.
  if (hash === undefined || !anchor.isConnected) return;
  closeRefsPopup();
  const refs = refsOf(hash);
  const element = document.createElement('div');
  element.className = 'menu ij-menu refs-popup';
  element.setAttribute('role', 'list');
  element.setAttribute('aria-label', 'Branches and tags');
  for (const ref of refs) {
    const chip = chipElement(ref.kind, ref.name);
    chip.setAttribute('role', 'listitem');
    // The glyph, the text's first node, is drawn by the stylesheet here, so that a name is selected and copied alone.
    const text = chip.querySelector<HTMLElement>('.chip-text');
    if (text) text.dataset.glyph = text.firstChild?.textContent ?? '';
    text?.firstChild?.remove();
    element.append(chip);
  }
  element.addEventListener('click', (event) => {
    // As on the chip in the row: the commit is selected. Not at the end of selecting text.
    if (!(event.target as Element).closest('.chip') || getSelection()?.isCollapsed === false) return;
    activate(hash, { toggle: event.ctrlKey || event.metaKey, extend: event.shiftKey });
    live.get(hash)?.focus({ preventScroll: true });
  });
  element.addEventListener('contextmenu', (event) => {
    if (markRefContext(event.target as Element)) refsPopup?.hover.menuOpened();
    // Between the names there is no ref to act on.
    else event.preventDefault();
  });
  document.body.append(element);
  const box = anchor.getBoundingClientRect();
  fitMenu(element, { x: box.left, y: box.bottom }, box.top);
  refsPopup = { element, hash, anchor, refs: JSON.stringify(refs), top: box.top, hover: new RefsHover(closeRefsPopup) };
}

/**
 * After a render: a row that was only drawn again (its signature arrived) keeps its popup; a commit that moved, went
 * away or has other refs closes it.
 */
function keepRefsPopup(): void {
  if (!refsPopup) return;
  const anchor = live.get(refsPopup.hash)?.querySelector<HTMLElement>('.chip.overflow');
  if (anchor && anchor.getBoundingClientRect().top === refsPopup.top
    && JSON.stringify(refsOf(refsPopup.hash)) === refsPopup.refs) refsPopup.anchor = anchor;
  else closeRefsPopup();
}

const refsOpening = new RefsOpening<HTMLElement>(openRefsPopup);
document.addEventListener('pointerover', (event) => {
  const target = event.target as Element;
  const more = target.closest<HTMLElement>('.row .chip.overflow');
  refsOpening.over(more === refsPopup?.anchor ? null : more);
  refsPopup?.hover.over(more === refsPopup.anchor || refsPopup.element.contains(target));
});
document.documentElement.addEventListener('pointerleave', () => {
  refsOpening.over(null);
  refsPopup?.hover.leftPage();
});
window.addEventListener('blur', () => refsPopup?.hover.focused(false));
window.addEventListener('focus', () => refsPopup?.hover.focused(true));
window.addEventListener('resize', closeRefsPopup);
scroller.addEventListener('scroll', () => {
  refsOpening.over(null);
  closeRefsPopup();
});
window.addEventListener('pointerdown', (event) => {
  const target = event.target as Node;
  if (refsPopup && !refsPopup.element.contains(target) && !refsPopup.anchor.contains(target)) closeRefsPopup();
}, true);
window.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || !refsPopup) return;
  // This Escape is the popup's: the selection stays (REQ-LOG-110).
  event.stopPropagation();
  closeRefsPopup();
}, true);

/** REQ-LOG-092: a ref chip offers that ref's actions, not the commit's. False when `target` is not on one. */
function markRefContext(target: Element): boolean {
  const chip = target.closest<HTMLElement>('.chip, .chip-full');
  // The stash is no branch, so its chip has the row's menu.
  if (!chip?.dataset.kind || !chip.dataset.name || chip.dataset.name === STASH_REF) return false;
  chip.dataset.vscodeContext = JSON.stringify(refContext(chip.dataset.name, chip.dataset.kind));
  return true;
}

/**
 * VS Code's own menu: this listener runs before VS Code's, on the way up, and writes the context its
 * `webview/context` contributions read (`data-vscode-context`). Not `preventDefault`: that would tell VS Code the
 * page drew its own menu.
 */
scroller.addEventListener('contextmenu', (event) => {
  const target = event.target as HTMLElement;
  const row = target.closest('.row') as HTMLDivElement | null;
  if (!row?.dataset.hash) return;

  // The chip's context is the nearer, so it wins over the row's.
  if (markRefContext(target)) return;

  // **Keeps a selection the row is part of**, which is what makes "select two, right-click
  // either one, Compare Versions" work. Replacing it here would put the menu's own count
  // back at one and hide the entry the user opened the menu for.
  apply(selectionForMenu(chosen, row.dataset.hash, rows.map((each) => each.hash)));
  const hash = row.dataset.hash;
  const shown = rows.find((each) => each.hash === hash);
  row.dataset.vscodeContext = JSON.stringify(commitContext({
    hash,
    selection: chosen.selection,
    merge: shown ? isMergeCommit(shown) : false,
    tip: tips.get(hash) ?? null,
    // REQ-DIF-042, REQ-LOG-117: Compare Versions compares the pair oldest first, whichever was picked first.
    compare: comparePair(selectionMode(chosen.selection), rows.map((each) => each.hash)),
  }));
});

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  // Escape clears the selection (REQ-LOG-110); VS Code's menus take their own Escape.
  if (chosen.selection.length > 0) apply(NO_SELECTION);
});

// --- The extension's half of the conversation -------------------------------------------

window.addEventListener('message', (event: MessageEvent<unknown>) => {
  // The question's own (`questions` below).
  if (/^question/.test(String((event.data as { type?: unknown } | null)?.type))) return;
  const message = parseMessage(event.data, TO_WEBVIEW_KINDS);
  if (!message) {
    // REQ-ARC-031: logged and discarded. A restored webview can outlive the build that
    // wrote it and post a kind this one has never heard of; throwing here would kill the
    // message pump and the graph would go quietly dead.
    post({ kind: 'log', message: `discarded an unknown message: ${describe(event.data)}` });
    return;
  }

  // The host leaves out the pass-through segments the row above implies; put back before anything reads them.
  const sent = message as ToWebview;
  const known = sent.kind === 'graph' || sent.kind === 'appendGraph' ? { ...sent, rows: unpackEdges(sent.rows) } : sent;
  switch (known.kind) {
    case 'graph': {
      // A reload nobody asked for keeps the row at the top of the view where it was, even
      // when new commits arrive above it; at the very top the view stays at the top, where the new commits are.
      // The first row drawn at or below the view's top edge, read from the rows on screen.
      const edge = scroller.getBoundingClientRect().top - 1;
      const first = [...scroller.querySelectorAll<HTMLElement>('.row')]
        .filter((element) => element.getBoundingClientRect().top >= edge)
        .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)[0];
      const anchor = known.keep === true && scroller.scrollTop > 0 ? first?.dataset.hash : undefined;
      const top = anchor === undefined ? -1 : rows.findIndex((row) => row.hash === anchor);
      // A reload: the host forgot its answers too, so a changed keyring is read afresh.
      signatures.clear();
      asked.clear();
      people.clear();
      rows = [...known.rows];
      compact = new CompactGraph();
      hoveredBundle = -1;
      compact.append(rows);
      internPeople(rows as unknown as Parameters<typeof internPeople>[0], people);
      width = known.width;
      more = known.more;
      render();
      const at = anchor === undefined ? -1 : rows.findIndex((row) => row.hash === anchor);
      if (top >= 0 && at >= 0 && at !== top) {
        // The same row, moved by as many rows as arrived above it.
        scroller.scrollTop += (at - top) * ROW_HEIGHT;
        render();
      }
      break;
    }
    case 'hostSignatures':
      // REQ-LOG-119: an update that arrives after the rows, never with them.
      for (const [hash, state] of known.entries) hostSignatures.set(hash, state);
      render();
      break;
    case 'signatures':
      for (const [hash, badge] of known.entries) signatures.set(hash, badge);
      render();
      break;
    case 'appendGraph':
      // In place; a spread would copy every row already loaded for each 1 000-row slice.
      internPeople(known.rows as unknown as Parameters<typeof internPeople>[0], people);
      appendPage(rows, known.rows);
      compact.append(known.rows);
      width = Math.max(width, known.width);
      more = known.more;
      render();
      break;
    case 'settings':
      applySettings(known.settings);
      break;
    case 'selection': {
      // The extension selecting a row on the user's behalf — REQ-LOG-080's reveal. One row,
      // deliberately: it is a jump to a place, not a multi-select the user built.
      if (known.hash === null) {
        chosen = NO_SELECTION;
        render();
        break;
      }
      // Brought into view, and selected as a click selects it, so its details show
      // — the row was marked and left wherever it was, often pages below.
      const at = rows.findIndex((row) => row.hash === known.hash);
      if (at >= 0) scroller.scrollTop = Math.max(0, at * ROW_HEIGHT - scroller.clientHeight / 2);
      // REQ-LOG-138: the keyboard's row and the screen reader's selected row are this one too. The focus
      // moves only when it is in the grid or nowhere (a removed chip, the toolbar redrawn), never out of a field.
      const lost = document.activeElement === null || document.activeElement === document.body || scroller.contains(document.activeElement);
      focusedHash = known.hash;
      // Kept over a filter change: a multi-selection that holds the row stays as it is.
      if (known.keep === true && chosen.selection.includes(known.hash)) render();
      else apply({ selection: [known.hash], anchor: known.hash });
      if (lost) live.get(known.hash)?.focus({ preventScroll: true });
      break;
    }
    case 'busy':
      document.body.dataset.busy = String(known.busy);
      // REQ-LOG-120: *"maybe with a visual indicator for that it's currently updating"*, as REQ-LOG-130's
      // indicator: the badge at once, the rows dimmed under the overlay from 300 ms.
      if (known.busy) rowsWaiting.start('rows');
      else rowsWaiting.stop();
      break;
    case 'details':
      // DESIGN §8.1: the badge, the dim and the overlay go in the frame the details arrive.
      detailsWaiting.stop();
      filesWaiting.stop();
      shownDetails = known.details;
      contained = null;
      renderDetails(known.details);
      break;
    case 'contained':
      // REQ-LOG-051: only for the commit still shown; a late answer for another is dropped.
      if (shownDetails?.hash === known.hash) {
        contained = { refs: known.refs, expanded: false };
        renderDetails(shownDetails);
      }
      break;
    case 'waiting':
      // REQ-NTF-013. The pane's own wait, not the graph's — `busy` is the page-loading one
      // and drives `data-busy`. Without it, a selected commit shows an empty pane with nothing to
      // say it is working.
      if (known.waiting) {
        detailsWaiting.start(known.key);
        filesWaiting.start(`${known.key}:files`);
      } else {
        detailsWaiting.stop();
        filesWaiting.stop();
      }
      break;
    case 'filters':
      renderFilters(known.chips, known.empty, known.unborn, known.withheld, known.reason);
      break;
    case 'tips':
      tips = new Map(known.tips);
      break;
    case 'focusFilter':
      // REQ-LOG-082: Ctrl+L. The input may not exist yet on a cold start.
      (document.getElementById('filter-text') as HTMLInputElement | null)?.focus();
      break;
    case 'error':
      post({ kind: 'log', message: known.message });
      break;
  }
});

/** A short, safe description of something that is not one of our messages. */
function describe(value: unknown): string {
  if (typeof value !== 'object' || value === null) return typeof value;
  const kind = (value as { kind?: unknown }).kind;
  return typeof kind === 'string' ? kind : 'object without a kind';
}

const restored = restore();
if (restored) {
  // Tolerant of the pre-WP-5.23 shape: a webview restored from state written by an older
  // build carries `selected` as a string. The note at the top of `protocol.ts` is about
  // exactly this — a restored page can outlive the build that wrote its state.
  const older = (restored as unknown as { selected?: string | null }).selected;
  const list = restored.selection ?? (typeof older === 'string' ? [older] : []);
  chosen = list.length > 0 ? { selection: list, anchor: list[list.length - 1] ?? null } : NO_SELECTION;
  // Applied after the first render, because there is nothing to scroll to yet.
  queueMicrotask(() => {
    scroller.scrollTop = restored.scrollTop;
    render();
  });
}

post({ kind: 'ready' });
// After a question whose row is gone, the focus goes to the row of the keyboard.
scroller.tabIndex = -1;
scroller.addEventListener('focus', () => (live.get(focusedHash ?? '') ?? scroller.querySelector<HTMLElement>('.row[tabindex="0"]'))?.focus({ preventScroll: true }));
questions((message) => vscode.postMessage(message), scroller);
vscode.postMessage({ type: 'questions-ready' });
export { FROM_WEBVIEW_KINDS };

// --- The details pane (REQ-LOG-050…053, REQ-LOG-060…063, REQ-LOG-070) ------------------

/**
 * The details pane, built with plain DOM.
 *
 * Lit drives the menus and the toolbar; this is rebuilt only when the selection changes,
 * which is not the per-frame path REQ-ARC-034 keeps a reconciler out of. Plain DOM here
 * keeps the escaping rules obvious: every string goes in through `textContent`, so a
 * commit message is text and never markup.
 */
/**
 * REQ-LOG-130, DESIGN §8.1: the Log's three regions each carry their own indicator. The rows say
 * *Updating…* over the rows they keep while the page refreshes (a first load, with no rows, gets the
 * overlay with the label); the details and the changed files, made again on every render, are asked for
 * when their wait starts, and the changed files only once there are some to dim.
 */
const rowsWaiting = new WaitingIndicator(scroller, 'Updating…', { content: () => rows.length > 0 });
rowsWaiting.attach(document.body);
const detailsWaiting = new WaitingIndicator(() => {
  const pane = detailsPane();
  return pane.querySelector<HTMLElement>('.details-info') ?? pane;
}, 'Loading commit details…');
detailsWaiting.attach(document.body);
const filesWaiting = new WaitingIndicator(() => document.querySelector<HTMLElement>('#details .files'), 'Loading changed files…');
filesWaiting.attach(document.body);

/** The pane, created on first use and reused after. */
function detailsPane(): HTMLElement {
  const existing = document.getElementById('details');
  if (existing) return existing;
  const pane = document.createElement('div');
  pane.id = 'details';
  // REQ-LOG-113: into `#panes`, beside the scroller. Appended to the body it was
  // positioned against the body, and so was drawn over the toolbar.
  (document.getElementById('panes') ?? document.body).append(pane);
  return pane;
}

/** What the pane shows, so a toggle inside it can draw it again. */
let shownDetails: CommitDetails | null = null;
/** REQ-LOG-051: the answer for `shownDetails`, once asked for; reset with every selection. */
let contained: { refs: readonly string[]; expanded: boolean } | null = null;
/** REQ-LOG-063: every file even when the Log is filtered by paths. Off: only those under them. */
let showAllFiles = false;
/** REQ-LOG-062: a merge commit's files per parent rather than combined. */
let changesToParents = false;

/** A button that reads as a link, for an action inside the pane. */
function linkButton(text: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.className = 'link-button';
  button.textContent = text;
  button.addEventListener('click', onClick);
  return button;
}

/**
 * REQ-LOG-051: the refs that contain this commit, asked for only when the user does — the
 * query walks history from every ref. Six, then "Show All (n more)".
 */
function containedRow(details: CommitDetails): HTMLDivElement {
  const value = document.createElement('span');
  const row = fieldRow('Contained', value, 'contained');
  if (!contained) {
    value.append(linkButton('Show', () => {
      value.textContent = 'searching…';
      post({ kind: 'requestContained', hash: details.hash });
    }));
    return row;
  }
  if (contained.refs.length === 0) {
    value.textContent = 'no branch or tag';
    return row;
  }
  const { shown, hidden } = collapseContained(contained.refs, contained.expanded);
  value.textContent = shown.map(visibleOnOneLine).join(', ');
  if (hidden > 0) {
    value.append(' ', linkButton(`Show All (${hidden} more)`, () => {
      if (contained) contained = { ...contained, expanded: true };
      renderDetails(details);
    }));
  }
  return row;
}

function renderDetails(details: CommitDetails | null): void {
  const pane = detailsPane();
  pane.replaceChildren();
  // REQ-LOG-070: placement persists, and the stylesheet reads it from here.
  document.body.dataset.preview = settings.previewLocation;

  // REQ-LOG-110: clearing the selection restores the row layout. Emptying the pane is not
  // enough — the stylesheet reserves its width from `data-preview` alone, so the rows
  // would stay narrow around an invisible pane. `data-details` is what the layout keys on,
  // and REQ-LOG-109's column rules key on it too.
  document.body.dataset.details = details ? 'open' : 'closed';
  if (!details) return;
  // REQ-LOG-130: the commit's fields and message are one region and the changed files another,
  // so each can wait under its own indicator.
  const info = document.createElement('div');
  info.className = 'details-info';
  pane.append(info);

  if (details.selectionCount > 2) {
    // REQ-LOG-053: a summary count and the union of changed files, and no Compare Versions.
    const summary = document.createElement('div');
    summary.className = 'summary';
    summary.textContent = `${details.selectionCount} commits selected`;
    info.append(summary);
  } else if (details.compare) {
    // **Both hashes.** Sending only `right` left the command with one commit and no second
    // side, so it asked for the other revision by hand — over a selection that had already
    // named it. `compare` is already in log order (REQ-LOG-117), oldest first.
    const { left, right } = details.compare;
    const compare = document.createElement('button');
    compare.textContent = 'Compare Versions';
    compare.addEventListener('click', () => {
      post({ kind: 'invoke', command: 'gongjubao.compareVersions', hash: left, other: right });
    });
    info.append(compare);
  }

  if (details.selectionCount <= 2) {
    // REQ-LOG-107: the abbreviated hash alone, and activating it copies all forty
    // characters. REQ-LOG-108 keeps the full value reachable, so the tooltip carries it
    // too — shortening a display is a presentation choice, losing the data is not.
    info.append(action('Commit', details.abbreviated, details.hash, details.hash));

    // The name alone, as a link to the address. The address is still in the tooltip.
    // `mailtoHref` returns null for anything that is not a plain address, and `link`
    // then renders the name as text — an author address comes from a commit, so in
    // somebody else's repository it is attacker-controlled.
    info.append(link('Author', details.author.name, mailtoHref(details.author.email),
      `${details.author.name} <${details.author.email}>\n${details.author.date}`));
    if (authorDiffers(details.author, details.committer)) {
      info.append(link('Committer', details.committer.name, mailtoHref(details.committer.email),
        `${details.committer.name} <${details.committer.email}>\n${details.committer.date}`));
    }
    info.append(field('Date', details.author.date));

    // REQ-LOG-050: an unsigned commit shows nothing here rather than a false negative —
    // `signature` is null, and null renders no row at all.
    if (details.signature) {
      const row = action('Signature', details.signature.label, signatureCopy(details.signature),
        [details.signature.label, signatureCopy(details.signature)].filter(Boolean).join('\n'));
      // REQ-LOG-107 and A11Y: the state is carried by the phrase *and* the colour, never
      // by the colour alone.
      row.querySelector('.value')?.classList.add(`sig-${details.signature.state}`);
      info.append(row);
    }
    info.append(field('Root', details.root));
    info.append(containedRow(details));

    const message = document.createElement('pre');
    message.className = 'message';
    // REQ-LOG-052: hashes go to that commit; issue ids to their URL — an http(s) one only, as
    // the URL template is a setting and the id comes from someone's commit message.
    let at = 0;
    for (const link of [...details.links].sort((a, b) => a.start - b.start)) {
      if (link.start < at) continue;
      message.append(details.message.slice(at, link.start));
      const text = details.message.slice(link.start, link.end);
      if (link.kind === 'commit') {
        message.append(linkButton(text, () => post({ kind: 'goToRevision', revision: link.target })));
      } else if (/^https?:\/\//i.test(link.target)) {
        const anchor = document.createElement('a');
        anchor.href = link.target;
        anchor.textContent = text;
        anchor.title = link.target;
        message.append(anchor);
      } else {
        message.append(text);
      }
      at = link.end;
    }
    message.append(details.message.slice(at));
    info.append(message);
  }

  const files = document.createElement('div');
  files.className = 'files';
  const grouping = settings.groupChangedFiles === 'flat' ? 'flat' : 'directory';
  // REQ-LOG-063: filtered by paths, the pane shows the files under them unless asked not to.
  const restrict = (list: CommitDetails['files']) =>
    showAllFiles ? [...list] : onlyAffected(list, details.filteredPaths);
  if (details.filteredPaths.length > 0) {
    const bar = document.createElement('div');
    bar.className = 'summary files-scope';
    const affected = onlyAffected(details.files, details.filteredPaths).length;
    bar.append(showAllFiles
      ? `All ${details.files.length} files. `
      : `${affected} of ${details.files.length} files, under the filtered paths. `);
    bar.append(linkButton(showAllFiles ? 'Show Only Affected' : 'Show All', () => {
      showAllFiles = !showAllFiles;
      renderDetails(details);
    }));
    files.append(bar);
  }
  // REQ-LOG-062: a merge commit offers its changes against each parent separately.
  if (details.byParent.length > 1) {
    const bar = document.createElement('div');
    bar.className = 'summary files-parents';
    bar.append(linkButton(changesToParents ? 'Show Combined Changes' : 'Show Changes to Parents', () => {
      changesToParents = !changesToParents;
      renderDetails(details);
    }));
    files.append(bar);
  }
  if (changesToParents && details.byParent.length > 1) {
    for (const section of details.byParent) {
      const heading = document.createElement('div');
      heading.className = 'file-parent';
      heading.setAttribute('role', 'heading');
      heading.setAttribute('aria-level', '3');
      heading.textContent = `Changes to ${section.abbreviated}`;
      files.append(heading);
      appendFileNodes(files, groupFiles(restrict(section.files), grouping), details.hash, 0, section.parent);
    }
  } else {
    appendFileNodes(files, groupFiles(restrict(details.files), grouping), details.hash, 0);
  }
  pane.append(files);
}


/**
 * A field whose displayed value is short and whose full value is one activation away
 * (REQ-LOG-107, REQ-LOG-108).
 *
 * A button rather than a styled span: it is operable by keyboard because it does something,
 * and a control that does something and cannot be tabbed to is not finished.
 */
function action(label: string, shown: string, copy: string, tooltip: string): HTMLDivElement {
  const value = document.createElement('button');
  value.className = 'value copyable';
  value.textContent = shown;
  value.title = `${tooltip}\n\nClick to copy`;
  value.addEventListener('click', () => {
    post({ kind: 'copy', text: copy });
    const was = value.textContent;
    value.textContent = 'Copied';
    // Restored rather than left saying "Copied" for ever: the label is the value, and a
    // field that stops showing its value is worse than one with no feedback.
    window.setTimeout(() => { value.textContent = was; }, 1200);
  });
  return fieldRow(label, value);
}

/** A field whose value is a link — the author's name, addressed to their email. */
function link(label: string, shown: string, href: string | null, tooltip: string): HTMLDivElement {
  // Plain text when there is no safe href: a name that is not a link is a small loss,
  // and a link the user did not mean to follow is not.
  const value = document.createElement(href ? 'a' : 'span');
  value.className = 'value';
  value.textContent = shown;
  if (href && value instanceof HTMLAnchorElement) value.href = href;
  value.title = tooltip;
  return fieldRow(label, value);
}

function field(label: string, value: string): HTMLDivElement {
  const content = document.createElement('span');
  content.textContent = value;
  return fieldRow(label, content);
}

/** A detail-pane row: `div.field` (plus `extra`), its `span.field-name` label, then `value`. */
function fieldRow(label: string, value: HTMLElement, extra?: string): HTMLDivElement {
  const row = document.createElement('div');
  row.className = extra ? `field ${extra}` : 'field';
  const name = document.createElement('span');
  name.className = 'field-name';
  name.textContent = label;
  row.append(name, value);
  return row;
}

function appendFileNodes(
  parent: HTMLElement,
  nodes: ReturnType<typeof groupFiles>,
  hash: string,
  depth: number,
  /** REQ-LOG-062: the parent these files are against, when shown per parent. */
  against?: number,
): void {
  for (const node of nodes) {
    const element = document.createElement('div');
    element.className = node.kind === 'directory' ? 'file-directory' : 'file-entry';
    element.style.paddingLeft = `${depth * 12}px`;
    parent.append(element);
    if (node.kind === 'directory') {
      element.textContent = node.name;
      appendFileNodes(parent, node.children, hash, depth + 1, against);
      continue;
    }

    // REQ-LOG-132 (docs/design/mockups/log-files.html): the name in a box in its status colour, the box the
    // link; a rename's old name in a dashed box before it (not a link: one tab stop per file); the letter
    // after it in grey, so colour is never the only cue. REQ-LOG-105: the box opens the diff, by click,
    // Enter or Space (a button), and the row's menu stays the row's.
    const file = node.file;
    const badge = fileBadge(file);
    const open = () => post({ kind: 'openFileDiff', hash, path: file.path, ...(against ? { parent: against } : {}) });
    if (badge.from !== null) {
      const at = file.path.lastIndexOf('/');
      const sameFolder = at >= 0 ? badge.from.startsWith(file.path.slice(0, at + 1)) && !badge.from.slice(at + 1).includes('/') : !badge.from.includes('/');
      const old = document.createElement('span');
      old.className = `fl-box fl-${badge.tone} fl-old`;
      old.textContent = sameFolder ? badge.from.slice(at + 1) : badge.from;
      const arrow = document.createElement('span');
      arrow.className = 'fl-arrow';
      arrow.textContent = '→';
      element.append(old, arrow);
    }
    const box = document.createElement('button');
    box.className = `fl-box fl-${badge.tone}`;
    box.textContent = node.name;
    box.title = file.path;
    // On the row, which the box's click (Enter and Space on the button too) reaches: one open per activation.
    element.addEventListener('click', open);
    const letter = document.createElement('span');
    letter.className = 'fl-letter';
    letter.textContent = badge.letter;
    element.append(box, letter);
    // REQ-LOG-061: the per-file menu is VS Code's own; the right-click writes the file's context, and
    // the `webview/context` entries hide what the file makes meaningless. Not `preventDefault` (see `scroller`'s).
    element.addEventListener('contextmenu', () => {
      element.dataset.vscodeContext = JSON.stringify(fileContext({ hash, path: file.path, status: file.status, parent: against }));
    });
    // REQ-A11Y-001: the keyboard opens the same menu, as on a commit row (`openCommitMenu`).
    element.addEventListener('keydown', (event) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      event.preventDefault();
      openCommitMenu(element);
    });
  }
}

// --- Filter chips and the empty state (REQ-LOG-030, REQ-LOG-031, REQ-LOG-032) ----------

/**
 * The toolbar: the text field with its two toggles, the active chips, and the empty state.
 *
 * Plain DOM again. This is rebuilt when the filters change, not per scroll frame, so it is
 * off the path REQ-ARC-034 keeps a reconciler out of.
 */
function renderFilters(
  chips: readonly { dimension: string; label: string }[],
  empty: boolean,
  unborn?: string,
  withheld?: { readonly text: string; readonly button: string },
  reason = 'No commits matching filters',
): void {
  let bar = document.getElementById('toolbar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'toolbar';
    bar.className = 'toolbar';
    document.body.prepend(bar);
  }
  bar.replaceChildren();

  const text = document.createElement('input');
  text.id = 'filter-text';
  text.type = 'text';
  // The verified placeholder and tooltip, recorded in the specification.
  text.placeholder = 'Text or hash';
  text.title = 'Filter by Commit Message or Hashes';
  text.value = filterText;

  const regex = toggle('Regex', filterRegex, (on) => { filterRegex = on; applyText(text.value); }, '.*');
  const matchCase = toggle('Match Case', filterMatchCase, (on) => {
    filterMatchCase = on;
    applyText(text.value);
  }, 'Aa');
  text.addEventListener('change', () => applyText(text.value));
  // REQ-LOG-134 (DESIGN §11.4): Compact after Match Case, past a separator, the same kind of toggle.
  const separator = document.createElement('span');
  separator.className = 'toolbar-separator';
  separator.setAttribute('role', 'separator');
  // Drawn at once, not after the setting's round trip: the toggle read off while the graph still drew compact, and
  // E2E-LOG-114 measured that graph (3 of 5 runs under load).
  const compactToggle = toggle('Compact Graph', settings.compactGraph, (on) => {
    applySettings({ ...settings, compactGraph: on });
    post({ kind: 'setSetting', name: 'compactGraph', value: on });
  }, icon('compact') ?? 'C');
  compactToggle.id = 'compact-graph';
  compactToggle.title = 'Compact Graph: long links as arrows, the current branch first';
  bar.append(text, regex, matchCase, separator, compactToggle);

  // REQ-TW-033: filtered, the toolbar and the column header take the filter type's tint (graph.css), and
  // each chip its type's colour; the toolbar's name says the filters, and a change is read out.
  const colour = (id: string) => `var(--vscode-${id.replace('.', '-')})`;
  const tint = filterTint(chips as readonly { dimension: keyof typeof FILTER_COLOURS }[]);
  if (tint) {
    document.body.dataset.filtered = '';
    document.body.style.setProperty('--ij-filter-tint', colour(tint));
  } else {
    delete document.body.dataset.filtered;
    document.body.style.removeProperty('--ij-filter-tint');
  }
  const said = chips.length === 0 ? 'Not filtered' : `Filtered: ${chips.map((chip) => chip.label).join('; ')}`;
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', `Log filters. ${said}`);
  if (filterState !== undefined && filterState !== said) liveRegion().textContent = said;
  filterState = said;

  for (const chip of chips) {
    const element = document.createElement('button');
    element.className = 'chip filter-chip';
    const own = FILTER_COLOURS[chip.dimension as keyof typeof FILTER_COLOURS];
    if (own) {
      element.dataset.dimension = chip.dimension;
      element.style.setProperty('--ij-filter', colour(own));
    }
    // The label in a span of its own: a narrow toolbar cuts it short with an ellipsis and keeps the ✕ (graph.css).
    const label = document.createElement('span');
    label.className = 'chip-label';
    label.textContent = chip.label;
    element.append(label, ' ✕');
    element.title = `Remove this filter`;
    element.addEventListener('click', () => post({ kind: 'removeFilter', dimension: chip.dimension }));
    bar.append(element);
  }

  const existing = document.getElementById('empty-state');
  existing?.remove();
  if (unborn !== undefined) {
    // REQ-GIT-005: a repository with no commits yet says so, with nothing to reset.
    const state = document.createElement('div');
    state.id = 'empty-state';
    state.className = 'empty';
    state.textContent = unborn;
    spacer.append(state);
    return;
  }
  if (withheld) {
    const state = document.createElement('div');
    state.id = 'empty-state';
    state.className = 'empty';
    state.textContent = `${withheld.text}  `;
    const trust = document.createElement('button');
    trust.textContent = withheld.button;
    trust.addEventListener('click', () => post({ kind: 'trustWithheld' }));
    state.append(trust);
    spacer.append(state);
    return;
  }
  if (!empty) return;
  // REQ-LOG-032: the pane says which of the two empty states this is, and offers the way
  // out. An empty log under a filter is not an empty repository.
  const state = document.createElement('div');
  state.id = 'empty-state';
  state.className = 'empty';
  state.textContent = `${reason}  `;
  const reset = document.createElement('button');
  reset.textContent = 'Reset filters';
  reset.addEventListener('click', () => post({ kind: 'resetFilters' }));
  state.append(reset);
  spacer.append(state);
}

let filterText = '';
/** REQ-TW-033: the filter state last said, so only a change is read out. */
let filterState: string | undefined;
let filterRegex = false;
let filterMatchCase = false;

function applyText(value: string): void {
  filterText = value;
  post({ kind: 'setFilterText', text: value, regex: filterRegex, matchCase: filterMatchCase });
}

/**
 * DESIGN §11.11: the Repository column is as wide as its widest name and the bar (graph.css caps it at 8em and 20% of
 * the row), so it is one width in every row and the header. Measured once per settings, with the page's own font.
 */
function repositoryWidth(): void {
  if (settings.repositories.length === 0) {
    document.body.style.removeProperty('--col-repository');
    return;
  }
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return;
  context.font = getComputedStyle(document.body).font;
  const widest = Math.max(...settings.repositories.map((repository) => context.measureText(repository.label).width),
    context.measureText('Repository').width - 8);
  // The 3 px bar, the 5 px gap after it and a pixel of rounding.
  document.body.style.setProperty('--col-repository', `${Math.ceil(widest) + 9}px`);
}

/** The host's settings, or the Compact toggle's change ahead of them; drawn again. */
function applySettings(next: typeof settings): void {
  // REQ-LOG-134: "Compact graph on/off", said once when it changes, not on the first settings of the page.
  if (settingsSeen && next.compactGraph !== settings.compactGraph) {
    liveRegion().textContent = next.compactGraph ? 'Compact graph on' : 'Compact graph off';
  }
  settingsSeen = true;
  settings = next;
  repositoryWidth();
  // DESIGN §11.10: with the host's verdicts on, the Hash column's default width holds a third mark.
  document.body.dataset.hostVerification = String(settings.hostVerification);
  // REQ-LOG-134: the palette's Log: Toggle Compact Graph changes the setting; the toolbar's toggle follows it.
  const compactToggle = document.getElementById('compact-graph');
  if (compactToggle) setPressed(compactToggle as HTMLButtonElement, settings.compactGraph, '');
  for (const element of live.values()) element.remove();
  live.clear();
  renderHeader();
  render();
}

/**
 * A toolbar toggle. `short` is what it shows in a narrow Log (REQ-LOG-134: the toolbar stays one row at 300 px once
 * Compact joined it; graph.css swaps the two by the toolbar's width); its name and tooltip stay `label`.
 */
function toggle(label: string, on: boolean, onChange: (on: boolean) => void, short: string | Node): HTMLButtonElement {
  const button = document.createElement('button');
  const text = document.createElement('span');
  text.className = 'toggle-long';
  text.textContent = label;
  const brief = document.createElement('span');
  brief.className = 'toggle-short';
  brief.append(short);
  button.append(text, brief);
  button.setAttribute('aria-label', label);
  button.title = label;
  // The check while pressed, so Dark High Contrast tells on from off by a shape.
  setPressed(button, on, '');
  button.addEventListener('click', () => {
    const next = button.getAttribute('aria-pressed') !== 'true';
    setPressed(button, next, '');
    onChange(next);
  });
  return button;
}
