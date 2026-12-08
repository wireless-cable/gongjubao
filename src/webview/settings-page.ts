/**
 * The settings page (REQ-SET-043): every GongJuBao setting on one page, grown from the welcome page.
 * Mockup: docs/design/mockups/settings-page.html. The host (`src/views/first-run.ts`) gives the rows, the value of
 * each on each tab and where the value in effect comes from; the page draws them, searches and filters them, and
 * sends one `set` per change. Every string through `textContent`.
 *
 * Keys: Ctrl+F (Cmd+F) focuses the search; Escape in it clears it, again leaves it. Text and number fields save on
 * Enter or when they lose focus.
 */

import { matches, titleOf, type Marks, type Place, type Row, type Tab } from '../core/welcome/settings';
import { announce } from './waiting';
import { keepSelectAllInFields } from './select-all';

keepSelectAllInFields();

interface VsCodeApi { postMessage(message: unknown): void }
declare function acquireVsCodeApi(): VsCodeApi;
const vscode = acquireVsCodeApi();

type Labels = Record<string, string>;
interface Shortcut { key: string; ours: string; other: string }
interface Offered { key: string; command: string; takenBy: string[] }
type Places = Record<string, Partial<Record<Tab, Place>>>;

const payload = JSON.parse(document.getElementById('settings-data')?.textContent ?? '{}') as {
  version: string; reason: 'install' | 'update' | 'open'; openOnUpdate: boolean; rows: Row[]; start: string[];
  tabs: Tab[]; places: Places; marks: Marks | null; shortcuts: Shortcut[]; offered: Offered[]; labels: Labels;
};
const { rows, labels, marks } = payload;
let { places, shortcuts, offered } = payload;
let tab: Tab = payload.tabs[0] ?? 'user';
let query = '';
let modifiedOnly = false;
let newOnly = false;
/** The key last changed here, announced as saved when the host's values come back. */
let pending: string | null = null;

const fill = (pattern: string, ...values: (string | number)[]) =>
  values.reduce<string>((text, value, index) => text.split(`{${index}}`).join(String(value)), pattern);

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const created = document.createElement(tag);
  if (className) created.className = className;
  if (text !== undefined) created.textContent = text;
  return created;
}

const button = (text: string, className: string, run: () => void, title?: string) => {
  const made = element('button', className, text);
  made.type = 'button';
  if (title) made.title = title;
  made.addEventListener('click', run);
  return made;
};

const tabName = (where: Tab | 'default') => where === 'default' ? labels.default! : labels[where]!;
const shown = (value: unknown): string => {
  if (value === true) return labels.on!;
  if (value === false) return labels.off!;
  if (value === null || value === undefined) return 'null';
  if (value === '') return labels.empty!;
  if (Array.isArray(value)) return value.length === 0 ? '[]' : value.map((item) => typeof item === 'string' ? item : JSON.stringify(item)).join(', ');
  return typeof value === 'string' ? value : JSON.stringify(value);
};

/** A description's Markdown, as text: `code` in code, **bold** in bold, a link as its words. */
function description(markdown: string): HTMLElement {
  const out = element('div', 's-d');
  // VS Code's `#gongjubao.key#` reference to another setting, shown as that setting's title in code.
  markdown = markdown.replace(/#gongjubao\.([\w.]+)#/g, (_, key: string) => `\`${titleOf(key)}\``);
  for (const part of markdown.split(/(`[^`]+`|\*\*[^*]+\*\*)/)) {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 1) out.append(element('code', undefined, part.slice(1, -1)));
    else if (part.startsWith('**') && part.endsWith('**') && part.length > 3) out.append(element('b', undefined, part.slice(2, -2)));
    else out.append(document.createTextNode(part.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')));
  }
  return out;
}

const set = (row: Row, value: unknown) => {
  pending = row.key;
  vscode.postMessage({ kind: 'set', key: row.key, value, tab });
};

const isNew = (row: Row) => marks !== null && marks.added.includes(row.key);
const changedDefault = (row: Row) => marks?.changed[row.key];

// ---------- One row ----------

function control(row: Row, place: Place, id: string): HTMLElement {
  const box = element('div', 's-ctl');
  const disabled = place.blocked !== null;
  const value = place.value;
  const describe = (input: HTMLElement) => {
    input.id = id;
    input.setAttribute('aria-label', row.title);
    input.setAttribute('aria-describedby', `${id}-d`);
    if (disabled) input.setAttribute('disabled', '');
  };
  const nullBox = (field: HTMLInputElement) => {
    if (!row.nullable) return;
    const none = element('input');
    none.type = 'checkbox';
    none.id = `${id}-null`;
    none.checked = value === null;
    field.disabled = disabled || value === null;
    none.disabled = disabled;
    none.addEventListener('change', () => {
      field.disabled = none.checked;
      if (none.checked) set(row, null);
      else field.focus();
    });
    const label = element('label', undefined, labels.nullLabel);
    label.htmlFor = none.id;
    box.append(none, label);
  };
  switch (row.kind) {
    case 'boolean': {
      const input = element('input');
      input.type = 'checkbox';
      input.checked = value === true;
      describe(input);
      input.addEventListener('change', () => set(row, input.checked));
      box.append(input);
      break;
    }
    case 'enum': {
      const select = element('select', 's-field');
      for (const choice of row.choices ?? []) {
        const option = element('option', undefined, choice.value);
        option.value = choice.value;
        option.selected = choice.value === value;
        select.append(option);
      }
      describe(select);
      select.addEventListener('change', () => set(row, select.value));
      box.append(select);
      const chosen = row.choices?.find((choice) => choice.value === value)?.label;
      if (chosen) box.append(element('span', 's-hint', chosen));
      break;
    }
    case 'string':
    case 'number': {
      const input = element('input', `s-field${row.kind === 'number' ? ' num' : ''}`);
      input.type = 'text';
      if (row.kind === 'number') input.inputMode = 'decimal';
      input.value = value === null || value === undefined ? '' : String(value);
      describe(input);
      const error = element('div', 's-error');
      error.id = `${id}-error`;
      error.setAttribute('role', 'alert');
      error.hidden = true;
      const save = () => {
        const text = input.value;
        if (row.kind === 'string') {
          if (text !== value) set(row, text);
          return;
        }
        const number = text.trim() === '' ? Number.NaN : Number(text);
        const range = !Number.isFinite(number) ? '' : row.minimum !== null && number < row.minimum
          ? fill(labels.atLeast!, row.minimum) : row.maximum !== null && number > row.maximum ? fill(labels.atMost!, row.maximum) : null;
        const bad = range !== null;
        error.hidden = !bad;
        error.textContent = range === '' ? labels.notNumber! : range ?? '';
        input.setAttribute('aria-invalid', String(bad));
        if (!bad && number !== value) set(row, number);
      };
      input.addEventListener('change', save);
      input.addEventListener('keydown', (event) => { if (event.key === 'Enter') save(); });
      box.append(input);
      nullBox(input);
      box.append(error);
      break;
    }
    case 'stringList': {
      const items = Array.isArray(value) ? (value as unknown[]).map(String) : [];
      const list = element('div', 's-list');
      list.id = id;
      list.setAttribute('role', 'group');
      list.setAttribute('aria-label', row.title);
      list.setAttribute('aria-describedby', `${id}-d`);
      items.forEach((item, index) => {
        const line = element('div', 's-item');
        line.append(element('span', 's-item-text', item));
        if (!disabled) line.append(button(labels.removeItem!, 's-button small', () => set(row, items.filter((_, at) => at !== index)), `${labels.removeItem} ${item}`));
        list.append(line);
      });
      if (!disabled) {
        const add = element('div', 's-item s-add');
        const input = element('input', 's-field');
        input.type = 'text';
        input.id = `${id}-new`;
        input.placeholder = labels.newItem!;
        input.setAttribute('aria-label', `${row.title}: ${labels.newItem}`);
        const append = () => { if (input.value.trim() !== '') set(row, [...items, input.value]); };
        input.addEventListener('keydown', (event) => { if (event.key === 'Enter') append(); });
        add.append(input, button(labels.addItem!, 's-button', append));
        list.append(add);
      }
      box.append(list);
      break;
    }
    case 'enumList': {
      const chosen = Array.isArray(value) ? (value as string[]) : [];
      const group = element('div', 's-checks');
      group.id = id;
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', row.title);
      group.setAttribute('aria-describedby', `${id}-d`);
      for (const choice of row.choices ?? []) {
        const input = element('input');
        input.type = 'checkbox';
        input.id = `${id}-${choice.value}`;
        input.checked = chosen.includes(choice.value);
        input.disabled = disabled;
        input.addEventListener('change', () => set(row, (row.choices ?? []).map((each) => each.value)
          .filter((each) => each === choice.value ? input.checked : chosen.includes(each))));
        const label = element('label', undefined, choice.value);
        label.htmlFor = input.id;
        group.append(input, label);
      }
      box.append(group);
      break;
    }
    case 'json': {
      const open = button(labels.editJson!, 's-button', () => vscode.postMessage({ kind: 'json', tab }));
      describe(open);
      open.removeAttribute('disabled');
      box.append(open);
      if (Array.isArray(value)) box.append(element('span', 's-hint', fill(labels.items!, value.length)));
      break;
    }
  }
  if (disabled) box.classList.add('off');
  return box;
}

function sourceLine(place: Place): string {
  const parts: string[] = [];
  if (place.modified) parts.push(fill(labels.modifiedIn!, tabName(tab)));
  if (place.effective) parts.push(fill(labels.effective!, shown(place.effective.value), tabName(place.effective.from)));
  const others = place.alsoSet.filter((where) => where !== place.effective?.from);
  if (others.length > 0) parts.push(fill(labels.alsoSet!, others.map(tabName).join(', ')));
  return parts.length === 0 ? labels.default! : parts.join(' · ');
}

function settingRow(row: Row, prefix: string): HTMLElement | null {
  const place = places[row.key]?.[tab];
  if (!place) return null;
  const id = `${prefix}-${row.key.replace(/\./g, '-')}`;
  const box = element('div', `s${place.modified ? ' mod' : ''}`);
  box.dataset.key = row.key;
  const head = element('div', 's-hd');
  head.append(element('h3', 's-ttl', row.title));
  if (row.scope === 'machine') head.append(Object.assign(element('span', 'chip', labels.machine), { title: labels.machineTitle! }));
  if (row.scope === 'resource') head.append(Object.assign(element('span', 'chip', labels.resource), { title: labels.resourceTitle! }));
  if (isNew(row)) head.append(element('span', 'chip new', fill(labels.newIn!, marks!.to)));
  // Only where the user has not set it (DESIGN §11.3): a value of their own does not change with the default.
  const changed = place.modified ? undefined : changedDefault(row);
  if (changed) head.append(element('span', 'chip new', fill(labels.defaultChanged!, shown(changed[0]), shown(changed[1]))));
  const source = element('span', 's-src', sourceLine(place));
  source.id = `${id}-src`;
  head.append(source);
  if (place.modified && !place.blocked) {
    head.append(button(labels.reset!, 's-button small s-reset', () => {
      pending = row.key;
      vscode.postMessage({ kind: 'reset', key: row.key, tab });
    }, labels.resetTitle));
  }
  box.append(head);
  const text = description(row.description);
  text.id = `${id}-d`;
  box.append(text, control(row, place, id));
  if (place.blocked) {
    const note = element('div', 's-note');
    note.setAttribute('role', 'note');
    if (place.blocked === 'remote') {
      note.append(element('span', undefined, fill(labels.remoteNote!, row.title, labels.remote!.replace(/^[^[]*\[|\]$/g, ''))), ' ');
      note.append(button(labels.openRemote!, 's-link', () => choose('remote')));
    } else {
      note.append(element('span', undefined, fill(labels.workspaceNote!, row.title)));
    }
    box.append(note);
  }
  return box;
}

// ---------- The page ----------

const page = document.getElementById('page')!;

function banner(): HTMLElement {
  const top = element('header', 'w-banner');
  const title = element('h1', undefined, payload.reason === 'update' ? labels.updated : payload.reason === 'install' ? labels.welcome : labels.title);
  title.append(element('span', 'w-version', payload.reason === 'update' && marks ? `${marks.from} → ${marks.to}` : `v${payload.version}`));
  top.append(title, element('p', 'w-tagline', labels.tagline));
  const news = marks ? marks.added.length + Object.keys(marks.changed).length : 0;
  if (payload.reason === 'update' && marks && news > 0) {
    top.append(element('p', undefined, fill(labels.whatsNew!, marks.added.length, Object.keys(marks.changed).length, marks.from)));
  } else {
    top.append(element('p', 'w-intro', labels.intro));
  }
  const acts = element('div', 'w-acts');
  const box = element('input');
  box.type = 'checkbox';
  box.id = 'open-on-update';
  box.checked = payload.openOnUpdate;
  box.addEventListener('change', () => vscode.postMessage({ kind: 'openOnUpdate', value: box.checked }));
  const label = element('label', 'w-on-update', labels.openOnUpdate);
  label.htmlFor = box.id;
  acts.append(box, label);
  if (payload.reason === 'update' && marks && marks.added.length + Object.keys(marks.changed).length > 0) {
    acts.append(button(labels.showNew!, 's-button primary', () => { newOnly = true; draw(); }));
  }
  top.append(acts);
  return top;
}

const searchInput = element('input', 's-search-input');
const count = element('span', 's-count');
const toggle = (text: string, title: string, read: () => boolean, flip: () => void) => {
  const made = button(text, 's-opt', () => { flip(); draw(); }, title);
  made.setAttribute('aria-label', title);
  const show = () => made.setAttribute('aria-pressed', String(read()));
  show();
  return { made, show };
};
const modifiedToggle = toggle(labels.modified!, labels.modifiedTitle!, () => modifiedOnly, () => { modifiedOnly = !modifiedOnly; });
const newToggle = toggle(labels.newOnly!, labels.newTitle!, () => newOnly, () => { newOnly = !newOnly; });
const tabButtons = new Map<Tab, HTMLButtonElement>();

function choose(next: Tab): void {
  tab = next;
  draw();
  tabButtons.get(next)?.focus();
}

function bar(): HTMLElement {
  const top = element('div', 's-bar');
  const search = element('div', 's-search');
  search.setAttribute('role', 'search');
  searchInput.type = 'text';
  searchInput.id = 'settings-search';
  searchInput.placeholder = fill(labels.search!, rows.length);
  searchInput.setAttribute('aria-label', searchInput.placeholder);
  searchInput.setAttribute('aria-describedby', 'settings-count');
  count.id = 'settings-count';
  count.setAttribute('aria-live', 'polite');
  let timer: ReturnType<typeof setTimeout> | undefined;
  searchInput.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => { query = searchInput.value; draw(); }, 150);
  });
  searchInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    if (searchInput.value === '') { searchInput.blur(); return; }
    searchInput.value = '';
    query = '';
    draw();
  });
  const clear = button('×', 's-opt', () => { searchInput.value = ''; query = ''; modifiedOnly = false; newOnly = false; draw(); searchInput.focus(); }, labels.clear);
  clear.setAttribute('aria-label', labels.clear!);
  search.append(searchInput, count, modifiedToggle.made, newToggle.made, clear);
  const tabs = element('div', 's-tabs');
  tabs.setAttribute('role', 'tablist');
  payload.tabs.forEach((each, index) => {
    const made = button(labels[each]!, 's-tab', () => choose(each));
    made.setAttribute('role', 'tab');
    made.id = `tab-${each}`;
    made.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
      if (step === 0) return;
      event.preventDefault();
      choose(payload.tabs[(index + step + payload.tabs.length) % payload.tabs.length]!);
    });
    tabButtons.set(each, made);
    tabs.append(made);
  });
  const tools = element('span', 's-tools');
  tools.append(button('{ }', 's-opt', () => vscode.postMessage({ kind: 'json', tab }), labels.openJson),
    button('⚙', 's-opt', () => vscode.postMessage({ kind: 'vscodeSettings', query }), labels.openVsCode));
  for (const made of tools.querySelectorAll('button')) made.setAttribute('aria-label', made.title);
  tabs.append(tools);
  top.append(search, tabs);
  return top;
}

const toc = element('nav', 's-toc');
toc.setAttribute('aria-label', labels.groups!);
const groupsBox = element('div', 's-rows');
groupsBox.id = 'groups';
groupsBox.setAttribute('role', 'tabpanel');

function shortcutsSection(): HTMLElement {
  const keys = element('section', 's-group');
  keys.id = 'group-shortcuts';
  keys.append(element('h2', 'gh', labels.shortcutsTitle));
  keys.append(element('p', 'w-note', shortcuts.length === 0 ? labels.noConflicts : labels.conflictsIntro));
  shortcuts.forEach((shortcut, index) => {
    const row = element('div', 'w-row');
    row.append(element('kbd', undefined, shortcut.key), element('span', undefined, `${shortcut.ours}  /  ${shortcut.other}`),
      button(labels.changeOurs!, 's-button', () => vscode.postMessage({ kind: 'rebind', index, side: 'ours' })),
      button(labels.changeOther!, 's-button', () => vscode.postMessage({ kind: 'rebind', index, side: 'other' })));
    keys.append(row);
  });
  keys.append(element('p', 'w-note', labels.offeredIntro));
  offered.forEach((offer, index) => {
    const row = element('div', 'w-row');
    row.append(element('kbd', undefined, offer.key),
      element('span', undefined, `${offer.command}  (${offer.takenBy.length ? `${labels.takenBy} ${offer.takenBy.join(', ')}` : labels.free})`),
      button(labels.bind!, 's-button', () => vscode.postMessage({ kind: 'bind', index })));
    keys.append(row);
  });
  return keys;
}

function draw(): void {
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement.id : '';
  const caret = document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'text'
    ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] as const : null;
  for (const [each, made] of tabButtons) {
    made.setAttribute('aria-selected', String(each === tab));
    made.tabIndex = each === tab ? 0 : -1;
  }
  groupsBox.setAttribute('aria-labelledby', `tab-${tab}`);
  modifiedToggle.show();
  newToggle.show();
  const filtering = query.trim() !== '' || modifiedOnly || newOnly;
  const visible = (row: Row) => {
    const place = places[row.key]?.[tab];
    return place !== undefined && matches(row, query) && (!modifiedOnly || place.modified)
      && (!newOnly || isNew(row) || changedDefault(row) !== undefined);
  };
  groupsBox.replaceChildren();
  toc.replaceChildren();
  const link = (text: string, target: string, n: string) => {
    const made = button('', 's-toc-item', () => document.getElementById(target)?.scrollIntoView({ block: 'start' }));
    made.append(document.createTextNode(text), ' ', element('span', 'n', n));
    toc.append(made);
  };
  if (!filtering) {
    const start = element('section', 's-group');
    start.id = 'start-here';
    start.append(element('h2', 'gh', labels.startTitle), element('p', 'w-note', labels.startNote));
    for (const key of payload.start) {
      const row = rows.find((each) => each.key === key);
      const made = row ? settingRow(row, 'start') : null;
      if (made) start.append(made);
    }
    groupsBox.append(start, shortcutsSection());
    link(labels.startTitle!, 'start-here', String(payload.start.length));
    link(labels.shortcutsTitle!, 'group-shortcuts', '');
  }
  let total = 0;
  const titles = [...new Set(rows.map((row) => row.group))];
  titles.forEach((title, index) => {
    const all = rows.filter((row) => row.group === title && places[row.key]?.[tab] !== undefined);
    const found = all.filter(visible);
    if (found.length === 0) return;
    total += found.length;
    const section = element('section', 's-group');
    section.id = `group-${index}`;
    const n = filtering ? fill(labels.ofCount!, found.length, all.length) : String(all.length);
    const head = element('h2', 'gh', title);
    head.append(' ', element('span', 'n', n));
    section.append(head);
    for (const row of found) section.append(settingRow(row, 'row')!);
    groupsBox.append(section);
    link(title, section.id, n);
  });
  count.textContent = filtering ? fill(labels.count!, total) : '';
  if (filtering && total === 0) {
    const empty = element('div', 's-empty');
    empty.append(element('span', undefined, fill(labels.none!, query.trim())), ' ',
      button(labels.searchAll!, 's-link', () => vscode.postMessage({ kind: 'vscodeSettings', query })));
    groupsBox.append(empty);
  }
  const again = focused ? document.getElementById(focused) : null;
  if (again && again !== document.activeElement) {
    again.focus();
    if (caret && again instanceof HTMLInputElement) again.setSelectionRange(caret[0], caret[1]);
  }
}

const body = element('div', 's-body');
body.append(toc, groupsBox);
page.append(banner(), bar(), body);
draw();

window.addEventListener('message', (event: MessageEvent) => {
  const message = event.data as { kind?: string; places?: Places; shortcuts?: Shortcut[]; offered?: Offered[] };
  if (message.kind !== 'places' || !message.places) return;
  // One write can raise more than one configuration event with the same values (E2E-SET-043 hit a Reset button
  // replaced under its click): only a change is drawn, so the rows stay the same elements otherwise.
  const same = JSON.stringify([message.places, message.shortcuts, message.offered]) === JSON.stringify([places, shortcuts, offered]);
  if (same) { pending = null; return; }
  places = message.places;
  shortcuts = message.shortcuts ?? shortcuts;
  offered = message.offered ?? offered;
  draw();
  if (pending) {
    const row = rows.find((each) => each.key === pending);
    if (row) announce(fill(labels.saved!, row.title, tabName(tab)), true);
    pending = null;
  }
});

document.addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'f') {
    event.preventDefault();
    searchInput.focus();
    searchInput.select();
  }
});
