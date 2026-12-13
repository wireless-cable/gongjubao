/**
 * The Changes view as a webview (REQ-CMT-090…092;
 * REQ-CMT-096: no box, + and − stage, a partly staged file on a band in the modified colour, with a mark).
 *
 * On the tree page shared with Branches and Worktrees (`tree.ts`). The host
 * (`src/views/changes-page.ts`) sends the visible rows, already worded by the tree's own items; the page draws them as an ARIA tree with one tab stop (`aria-activedescendant`), and sends back what the user does:
 * a selection, an open, a Space (stage or unstage), an expand, an inline action. The right-click menu is VS Code's own, read from
 * each row's `data-vscode-context`. Every string goes in through `textContent`.
 *
 * Keys, as a VS Code tree has them: Up/Down (Shift extends), Home/End, PageUp/PageDown, Left closes or goes to
 * the parent, Right opens or goes to the first child, Enter opens, Space stages or unstages, Ctrl+A selects all, and typing
 * a name jumps to the next row starting with it.
 */

import { drawnAsAsked, type IconsUpdate, type PageIcon, type PageRow } from '../core/changes/rows';
import { icon } from './icons';
import { bandColours, bandStrength, parseColour, type Rgba } from './band';
import { element, themeColour, treePage, type TreeApi } from './tree';
import { rootIndexes } from '../core/changes/roots';
import { repositoryColourVar } from '../core/workspace/identity';

const tree = document.getElementById('changes') as HTMLDivElement;
const empty = document.getElementById('empty') as HTMLDivElement;

/** REQ-CMT-093: the theme's definitions the rows have named, each sent once; no prototype, as the ids are a theme's. */
let icons: Record<string, PageIcon> = Object.create(null);
/** REQ-CMT-104: each row's repository colour slot, by row id: the slot of the root it is in; none outside a root. */
let bars = new Map<string, number>();
/** REQ-CMT-091: the status colours of the Staged rows on its band, as `--vscode-` names (`tintBand`). */
let onBand: string[] = [];
const fontStyle = document.createElement('style');
document.head.append(fontStyle);

/**
 * Space asks for the row's next state, as a box would (REQ-CMT-096): ✓ unstages,
 * empty and – stage.
 */
function toggle(row: PageRow, api: TreeApi): void {
  if (row.mark === null) return;
  api.post({ type: 'toggle', id: row.id, checked: row.mark !== 'checked' });
}

/** A file icon theme's icon: its image, or its character in the theme's font. */
function themeIcon(definition: PageIcon): HTMLElement {
  if ('uri' in definition) {
    const image = element('img', 'theme-icon');
    image.src = definition.uri;
    image.alt = '';
    return image;
  }
  const glyph = element('span', 'theme-icon theme-font', definition.char);
  glyph.setAttribute('aria-hidden', 'true');
  glyph.style.fontFamily = `'ij-icon-${definition.font}'`;
  if (definition.color) glyph.style.color = definition.color;
  if (definition.size) glyph.style.fontSize = definition.size;
  return glyph;
}

treePage<PageRow>(tree, empty, {
  asked: drawnAsAsked,
  dress(row, item) {
    if (row.mark !== null) item.setAttribute('aria-checked', row.mark === 'mixed' ? 'mixed' : String(row.mark === 'checked'));
    item.dataset.kind = row.kind;
    item.classList.toggle('staged', row.staged);
    item.classList.toggle('divider', row.divider);
    // REQ-CMT-096: a file staged and changed again, on its own ground (`changes.css`).
    item.classList.toggle('partial', row.partial);
    // Its band's strength is the one for the status colour it draws (`tintBand`).
    if (row.partial && row.status) item.style.setProperty('--partial-band', `var(--partial-band-${row.status.colour.replace(/\./g, '-')}, 0%)`);
    // The name in its status colour, as the native tree and VS Code's SCM view draw it.
    if (row.status) item.style.setProperty('--status', themeColour(row.status.colour));
    // REQ-CMT-103, REQ-CMT-104: the bar of the root a row is in; a root's icon and name in the same colour.
    const slot = bars.get(row.id);
    if (slot !== undefined) {
      item.dataset.bar = '';
      item.style.setProperty('--repository', repositoryColourVar(slot));
    }
  },
  before(row) {
    return row.prefix ? [element('span', 'prefix', row.prefix)] : [];
  },
  after(row) {
    if (!row.tracking) return [];
    return [element('span', 'tracking', row.tracking)];
  },
  glyph(row) {
    const themed = row.themeIcon !== null && Object.hasOwn(icons, row.themeIcon) ? icons[row.themeIcon] : undefined;
    return themed ? themeIcon(themed) : null;
  },
  trail(row) {
    // REQ-CMT-102: a root's count, in the status letter's column.
    if (row.count !== null && row.kind === 'repository') return [element('span', 'count', String(row.count))];
    if (!row.status) return [];
    const status = element('span', 'status', row.status.badge);
    status.style.color = themeColour(row.status.colour);
    status.title = row.status.label;
    if (!row.partial) return [status];
    // REQ-CMT-096: a small mark beside the letter, so the yellow is not the only sign; its hover is the
    // row's, *(partly staged)*, and a screen reader hears it in the row's name.
    const mark = element('span', 'partial-mark');
    const glyph = icon('partial');
    if (glyph) mark.append(glyph);
    return [mark, status];
  },
  space: toggle,
  received(message) {
    const roots = rootIndexes(message.rows);
    bars = new Map(message.rows.flatMap((row, index) => {
      // A row in a root has its root's; an operation header or action row above the sections (B), its own.
      const slot = roots[index]! >= 0 ? message.rows[roots[index]!]!.slot : row.slot;
      return slot === null || slot === undefined ? [] : [[row.id, slot] as const];
    }));
    const update = message as unknown as IconsUpdate;
    if (update.iconsReset) icons = Object.create(null);
    Object.assign(icons, update.icons);
    if (update.fontFaces !== undefined && fontStyle.textContent !== update.fontFaces) fontStyle.textContent = update.fontFaces;
    // REQ-CMT-091: Staged's band follows the statuses in it, set before the rows are drawn.
    const now = bandColours(message.rows).map((id) => id.replace(/\./g, '-'));
    if (now.join() !== onBand.join()) { onBand = now; tintBand(); }
  },
});

/** REQ-CMT-096: the status colours a partly staged row can draw, each with a band strength of its own (`--partial-band-…`). */
const PARTIAL_STATUSES = ['added', 'modified', 'deleted', 'renamed'].map((each) => `gitDecoration-${each}ResourceForeground`);

/**
 * REQ-CMT-091: Staged's band as strong as the theme allows (`band.ts`), again on every
 * theme change (VS Code rewrites the variables on `<html>` and the theme's name on `<body>`) and when the statuses in Staged change.
 * Only the texts drawn on it hold it back: the foreground, the description and the status
 * colours of the Staged rows shown now (`onBand`), so it is visible with only modified files staged and fades back when,
 * in High Contrast, a deleted one is. A partly staged row (REQ-CMT-096) draws only the foreground, the description, its
 * mark in the modified colour and its own status colour, so only those hold its band back.
 */
function tintBand(): void {
  const style = getComputedStyle(document.documentElement);
  const colour = (name: string) => parseColour(style.getPropertyValue(`--vscode-${name}`));
  const texts = (names: readonly string[]) => names.map(colour).filter((each): each is Rgba => each !== null);
  const sideBar = colour('sideBar-background');
  const percent = (name: string, drawn: readonly Rgba[]) => {
    const tint = colour(name);
    return Math.round((sideBar && tint ? bandStrength(sideBar, tint, drawn) : 0) * 100);
  };
  const modified = 'gitDecoration-modifiedResourceForeground';
  const common = ['foreground', 'descriptionForeground'];
  const partial = PARTIAL_STATUSES.map((status) => `--partial-band-${status}: ${percent(modified, texts([...common, modified, status]))}%;`);
  // In a style of its own: VS Code rewrites `<html>`'s variables on a theme change. REQ-CMT-096: a partly staged row's band is the same, in the modified colour.
  bandStyle.textContent = `#changes { --band: ${percent('gitDecoration-addedResourceForeground', texts([...common, ...onBand]))}%; ${partial.join(' ')} }`;
}
const bandStyle = document.createElement('style');
document.head.append(bandStyle);
tintBand();
const themeWatch = new MutationObserver(tintBand);
themeWatch.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-vscode-theme-id'] });

