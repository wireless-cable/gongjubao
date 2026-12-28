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
 * a name jumps to the next row starting with it. Ctrl+F opens the file filter; Escape closes it.
 *
 * REQ-SHV-009: above the rows, the tabs Changes and Stashes. Both draw their rows in the one tree; the host sends those of
 * the open tab.
 */

import { drawnAsAsked, type IconsUpdate, type ChangesTab, type PageIcon, type PageRow, type PageTexts, type ToPage, type ToTabs } from '../core/changes/rows';
import { renderMessage } from '../core/l10n/render';
import { MAX_FILTER } from '../core/changes/path-filter';
import { icon } from './icons';
import { bandColours, bandStrength, parseColour, type Rgba } from './band';
import { element, themeColour, treePage, type TreeApi } from './tree';
import { questions } from './question';
import { rootIndexes } from '../core/changes/roots';
import { repositoryColourVar } from '../core/workspace/identity';

const tree = document.getElementById('changes') as HTMLDivElement;
const empty = document.getElementById('empty') as HTMLDivElement;
const words = JSON.parse(document.getElementById('page-text')!.textContent) as PageTexts;
/** REQ-SHV-009: what the open tab shows, the rows or the empty page. */
const panel = element('div', 'panel');
panel.id = 'panel';
tree.before(panel);
panel.append(tree, empty);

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

/*
 * REQ-CMT-106: the file filter's field, above the strip and the rows. The host filters (`path-filter.ts`) and sends the
 * rows; the page keeps what is typed, so a redraw never takes a character back. Enter and Down go to the rows; Escape,
 * in the field or on the rows, shows every file again.
 */
const filterField = element('div', 'filter-field');
filterField.setAttribute('role', 'search');
filterField.hidden = true;
const filterInput = element('input');
filterInput.type = 'text';
filterInput.maxLength = MAX_FILTER;
filterInput.spellcheck = false;
filterInput.placeholder = words.filter;
filterInput.title = words.filterHint;
filterInput.setAttribute('aria-label', words.filterLabel);
const filterClose = element('button', 'action');
filterClose.type = 'button';
filterClose.title = words.clearHint;
filterClose.setAttribute('aria-label', words.clear);
const cross = icon('close');
if (cross) filterClose.append(cross);
filterField.append(filterInput, filterClose);
document.body.prepend(filterField);

/** The list takes the focus once the next rows are drawn: hidden behind the empty page, it cannot take it now. */
let listNext = false;
let filterTimer: ReturnType<typeof setTimeout> | undefined;
function sendFilter(text: string | null): void {
  clearTimeout(filterTimer);
  page.post({ type: 'filter', text });
}
function closeFilter(): void {
  filterInput.value = '';
  filterField.hidden = true;
  sendFilter(null);
  if (tree.hidden) listNext = true;
  else tree.focus();
}
function openFilter(): void {
  filterField.hidden = false;
  filterInput.focus();
  filterInput.select();
  sendFilter(filterInput.value);
}
filterInput.addEventListener('input', () => {
  clearTimeout(filterTimer);
  filterTimer = setTimeout(() => sendFilter(filterInput.value), 150);
});
filterClose.addEventListener('click', closeFilter);
filterField.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') closeFilter();
  else if (event.target === filterInput && (event.key === 'Enter' || event.key === 'ArrowDown')) {
    sendFilter(filterInput.value);
    tree.focus();
  } else return;
  event.preventDefault();
});
tree.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !filterField.hidden) closeFilter();
});

/** The host's word on the filter: after a command, or to a new page. */
function filterFromHost(message: Pick<ToPage, 'filter' | 'focusFilter'>): void {
  if (message.filter === undefined) return;
  clearTimeout(filterTimer);
  // An open field keeps what is typed and not yet sent.
  if (filterField.hidden || message.filter === null) filterInput.value = message.filter ?? '';
  // The field and the empty page's Clear Filter go, so the focus they had goes to the list.
  if (message.filter === null && (filterField.contains(document.activeElement) || empty.contains(document.activeElement))) listNext = true;
  filterField.hidden = message.filter === null;
  if (message.focusFilter) openFilter();
}

/*
 * REQ-SHV-009: the tabs, an ARIA tab list with one tab stop: Left, Right, Home and End go to a tab and open it, Down goes
 * to the rows. The host says which is open, with the counts, and sends its rows after that.
 */
const tabList = element('div', 'tabs');
tabList.setAttribute('role', 'tablist');
tabList.setAttribute('aria-label', words.tabs);
tabList.hidden = true;
const TABS: readonly ChangesTab[] = ['changes', 'stashes'];
const tabs = TABS.map((name) => {
  const title = words[name];
  const tab = element('button', 'tab', title);
  tab.type = 'button';
  tab.id = `tab-${name}`;
  tab.dataset.tab = name;
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-controls', panel.id);
  const badge = element('span', 'badge');
  tab.append(badge);
  tab.addEventListener('click', () => page.post({ type: 'tab', tab: name }));
  return { name, title, tab, badge };
});
tabList.append(...tabs.map(({ tab }) => tab));
tabList.addEventListener('keydown', (event) => {
  const at = tabs.findIndex(({ tab }) => tab === document.activeElement);
  const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: tabs.length - 1 }[event.key];
  if (event.key === 'ArrowDown') (tree.hidden ? empty.querySelector('button') : tree)?.focus();
  else if (to !== undefined) {
    const next = tabs[(to + tabs.length) % tabs.length]!;
    next.tab.focus();
    page.post({ type: 'tab', tab: next.name });
  } else return;
  event.preventDefault();
});
document.body.prepend(tabList);

function showTabs(message: ToTabs): void {
  tabList.hidden = message.open === null;
  if (message.open === null) panel.removeAttribute('role');
  else panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', `tab-${message.open ?? 'changes'}`);
  // Another tab's rows start at the top; its own selection, which comes with them, is scrolled into view.
  if (document.body.dataset.tab !== (message.open ?? 'changes')) tree.scrollTop = 0;
  document.body.dataset.tab = message.open ?? 'changes';
  for (const { name, title, tab, badge } of tabs) {
    const open = name === message.open;
    tab.setAttribute('aria-selected', String(open));
    tab.tabIndex = open ? 0 : -1;
    const count = message[name];
    badge.hidden = count === 0;
    badge.textContent = String(count);
    tab.setAttribute('aria-label', count === 0 ? title : `${title}, ${count}`);
  }
}
window.addEventListener('message', (event: MessageEvent<ToTabs | null>) => {
  if (event.data?.type === 'tabs') showTabs(event.data);
});

/*
 * REQ-SHV-011: while files of a stash are selected, how many, and Apply Selected Files, below the rows. The button runs the
 * action of a selected file's row, which the host gives to the whole selection.
 */
const applyBar = element('div', 'apply-bar');
applyBar.setAttribute('role', 'group');
applyBar.setAttribute('aria-label', words.bar);
applyBar.hidden = true;
const applyCount = element('span', 'apply-count');
applyCount.setAttribute('aria-live', 'polite');
const applyButton = element('button', 'apply-button');
applyButton.type = 'button';
applyBar.append(applyCount, applyButton);
document.body.append(applyBar);
let applyId = '';
applyButton.addEventListener('click', () => {
  page.post({ type: 'action', command: 'gongjubao.applyStashedFiles', id: applyId });
  tree.focus();
});

const page = treePage<PageRow>(tree, empty, {
  selection(rows) {
    const files = rows.filter((row) => row.viewItem.startsWith('stashFile'));
    applyBar.hidden = files.length === 0;
    applyId = files[0]?.id ?? '';
    const count = files.length === 0 ? '' : renderMessage({ message: words.selected, args: [files.length] }, (pattern) => pattern, document.documentElement.lang || 'en');
    // A live region: only a new count is read out.
    if (applyCount.textContent !== count) applyCount.textContent = count;
    applyButton.textContent = files.length === 1 ? words.applyFile : words.applyFiles;
  },
  marked(item, together) {
    const apply = item.querySelector<HTMLElement>('[data-command="gongjubao.applyStashedFiles"]');
    if (!apply) return;
    apply.title = together ? words.applyFiles : words.applyFile;
    apply.setAttribute('aria-label', apply.title);
  },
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
    if (row.age !== undefined) return [element('span', 'age', row.age)];
    // REQ-CMT-102: a root's count, in the status letter's column.
    if (row.count !== null && row.kind === 'repository') return [element('span', 'count', String(row.count))];
    // REQ-CMT-110: the sign of Always Take Incoming; a screen reader hears it in the row's name.
    const signs: HTMLElement[] = [];
    if (row.incoming) {
      const sign = element('span', 'incoming-mark');
      const glyph = icon('incoming');
      if (glyph) sign.append(glyph);
      sign.title = words.incoming;
      signs.push(sign);
    }
    // A folder has no letter: its empty column keeps its sign under the files'.
    if (!row.status) return signs.length > 0 ? [...signs, element('span', 'status')] : signs;
    const status = element('span', 'status', row.status.badge);
    status.style.color = themeColour(row.status.colour);
    status.title = row.status.label;
    if (row.tags?.length) {
      return [...row.tags.map(({ text, colour }) => {
        const tag = element('span', 'tag', text);
        tag.style.color = themeColour(colour);
        return tag;
      }), status];
    }
    if (!row.partial) return [...signs, status];
    // REQ-CMT-096: a small mark beside the letter, so the yellow is not the only sign; its hover is the
    // row's, *(partly staged)*, and a screen reader hears it in the row's name.
    const mark = element('span', 'partial-mark');
    const glyph = icon('partial');
    if (glyph) mark.append(glyph);
    return [...signs, mark, status];
  },
  space: toggle,
  received(message) {
    filterFromHost(message as unknown as ToPage);
    if (listNext) {
      listNext = false;
      // After this message's rows are drawn.
      queueMicrotask(() => tree.focus());
    }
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

// REQ-NTF-021: a confirmation that the host asks inside this view.
questions(page.post, tree, tabList);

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

