import { EditorSelection, StateEffect, StateField, type Extension, type Range as RangeValue } from '@codemirror/state';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import {
  findCount, findMatches, pushHistory, replacementFor, stepMatch,
  type FindMatch, type FindOptions, type FindRange,
} from '../core/diff/find';
import type { ChangeMap } from './change-map';

/**
 * The find widget of the diff and merge tabs (REQ-DIF-102; DESIGN.md §11.1, mockup
 * find-widget.html): VS Code's find widget, one per page, in the column it searches. Ctrl+F in another column
 * moves it there with its query and options. Replace (REQ-DIF-110) only where the text can change, Find in
 * Selection (REQ-DIF-111), the matches on the change map (REQ-DIF-112), each field's history kept per workspace.
 *
 * The page hands it a `FindTarget` per column; the widget owns the query, the options and the keys, the target
 * draws the marks and makes the edits.
 */
export interface FindTarget {
  /** The column's name, for the field (*Find in Merged*), the widget's name and the read-only note. */
  readonly name: string;
  readonly editable: boolean;
  /** The column the widget floats in, and the element under its heading the widget sits 4 px into. */
  readonly column: HTMLElement;
  readonly scroller: HTMLElement;
  lines(): readonly string[];
  /** The selected text when it lies on one line (it seeds the query), else ''. */
  selectedText(): string;
  /** REQ-DIF-111: the selection as the range (an empty one: the caret's line), kept by the target as the text changes. */
  takeRange(): void;
  dropRange(): void;
  range(): FindRange | undefined;
  /** Draws the matches, the current one (-1: none) and the range. */
  show(matches: readonly FindMatch[], current: number): void;
  /** Selects match `index` and scrolls to it. */
  reveal(match: FindMatch): void;
  clear(): void;
  focusText(): void;
  /** REQ-DIF-110: one edit (one undo step) replacing each match with its text. */
  replace?(edits: readonly { match: FindMatch; text: string }[]): void;
  /** A match Replace All leaves (inside a conflict still open, in Merged). */
  skip?(match: FindMatch): boolean;
  /** The text changed: the widget searches again. */
  onChange(listener: () => void): void;
}

export interface FindHistory { find: string[]; replace: string[] }

const SVG = 'http://www.w3.org/2000/svg';
/** The mockup's glyphs (16 px strokes in currentColor): paths, or a short text for the Aa-style toggles. */
const GLYPHS: Record<string, { paths?: string[]; text?: string; x?: number }> = {
  right: { paths: ['M6 4l4 4-4 4'] },
  down: { paths: ['M4 6l4 4 4-4'] },
  up: { paths: ['M8 13V3M4 7l4-4 4 4'] },
  next: { paths: ['M8 3v10M4 9l4 4 4-4'] },
  close: { paths: ['M4 4l8 8M12 4l-8 8'] },
  case: { text: 'Aa', x: 1.5 },
  word: { text: 'ab', x: 2.5, paths: ['M2 11v2h12v-2'] },
  regex: { paths: ['M11 3v7M8 4.8l6 3.4M14 4.8l-6 3.4', 'M3 12h2'] },
  pcase: { text: 'AB', x: 1 },
  replace: { paths: ['M3 4h6M3 7h4M10 9l3 3-3 3M3 12h10'] },
  replaceAll: { paths: ['M2 3h6M2 6h4M2 9h4M10 8l3 3-3 3M5 11h8'] },
  selection: { paths: ['M2 4h12M2 8h12M2 12h7', 'M11 10.5v4M9 12.5h4'] },
};

function glyph(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const spec = GLYPHS[name] ?? {};
  for (const d of spec.paths ?? []) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  if (spec.text) {
    const text = document.createElementNS(SVG, 'text');
    text.setAttribute('x', String(spec.x ?? 1));
    text.setAttribute('y', name === 'word' ? '9.5' : '11.5');
    text.textContent = spec.text;
    svg.append(text);
  }
  return svg;
}

function button(className: string, name: string, label: string, run: () => void): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.className = className;
  element.append(glyph(name));
  element.setAttribute('aria-label', label);
  element.title = label;
  // The mouse does not take the focus from the text field (VS Code's widget keeps typing where it was).
  element.addEventListener('mousedown', (event) => event.preventDefault());
  element.addEventListener('click', run);
  return element;
}

/** What a screen reader hears (VS Code's words): `2 of 8 found for 'token'`. */
function findAnnouncement(current: number, total: number, query: string): string {
  if (query === '') return '';
  if (total === 0) return `No results found for '${query}'`;
  return `${current >= 0 ? current + 1 : '?'} of ${total} found for '${query}'`;
}

type Option = 'caseSensitive' | 'wholeWord' | 'regex' | 'preserveCase';

/** A column's heading without its file: *file — Local* and *file @ HEAD* are *Local* and *HEAD*. */
export function columnName(title: string): string {
  return title.split(/ — | @ /).pop()?.trim() || title;
}

export class FindWidget {
  readonly dom = document.createElement('div');
  private readonly toggle: HTMLButtonElement;
  private readonly findField = document.createElement('div');
  private readonly input = document.createElement('input');
  private readonly count = document.createElement('span');
  private readonly previous: HTMLButtonElement;
  private readonly next: HTMLButtonElement;
  private readonly inSelectionButton: HTMLButtonElement;
  private readonly replaceRow = document.createElement('div');
  private readonly replaceInput = document.createElement('input');
  private readonly message = document.createElement('p');
  private readonly optionButtons = new Map<Option, HTMLButtonElement>();
  private readonly options: Record<Option, boolean> = { caseSensitive: false, wholeWord: false, regex: false, preserveCase: false };
  private target: FindTarget | undefined;
  private readonly listening = new Set<FindTarget>();
  private readonly noted = new Set<FindTarget>();
  private replaceOpen = false;
  private inSelection = false;
  private matches: FindMatch[] = [];
  private current = -1;
  /** Where Up/Down are in a field's history: its length is the text being typed. */
  private readonly step = { find: -1, replace: -1 };

  constructor(private readonly history: FindHistory, private readonly saveHistory: (history: FindHistory) => void) {
    this.dom.className = 'fw';
    this.dom.setAttribute('role', 'search');
    this.toggle = button('tg', 'right', 'Toggle Replace', () => this.setReplace(!this.replaceOpen, true));
    this.toggle.setAttribute('aria-expanded', 'false');
    const findPart = document.createElement('div');
    findPart.className = 'part';
    this.input.name = 'search';
    this.input.type = 'text';
    this.input.spellcheck = false;
    this.findField.className = 'fi';
    this.message.className = 'msg';
    this.message.id = `fw-msg-${Math.random().toString(36).slice(2)}`;
    this.message.hidden = true;
    this.findField.append(this.input, this.options3());
    this.count.className = 'cnt find-count';
    this.count.setAttribute('aria-live', 'polite');
    this.previous = button('b', 'up', 'Previous Match (Shift+Enter)', () => this.go(-1));
    this.next = button('b', 'next', 'Next Match (Enter)', () => this.go(1));
    this.inSelectionButton = button('b', 'selection', 'Find in Selection (Alt+L)', () => this.setInSelection(!this.inSelection));
    this.inSelectionButton.setAttribute('aria-pressed', 'false');
    findPart.append(this.findField, this.count, this.previous, this.next, this.inSelectionButton,
      button('b', 'close', 'Close (Escape)', () => this.close()));
    this.replaceRow.className = 'part rep';
    this.replaceInput.name = 'replace';
    this.replaceInput.type = 'text';
    this.replaceInput.placeholder = 'Replace';
    this.replaceInput.setAttribute('aria-label', 'Replace');
    this.replaceInput.spellcheck = false;
    const replaceField = document.createElement('div');
    replaceField.className = 'fi';
    const replaceOptions = document.createElement('span');
    replaceOptions.className = 'opts';
    replaceOptions.append(this.option('preserveCase', 'pcase', 'Preserve Case (Alt+P)'));
    replaceField.append(this.replaceInput, replaceOptions);
    this.replaceRow.append(replaceField,
      button('b', 'replace', 'Replace (Ctrl+Shift+1)', () => this.replaceOne()),
      button('b', 'replaceAll', 'Replace All (Ctrl+Alt+Enter)', () => this.replaceAll()));
    this.replaceRow.hidden = true;
    this.dom.append(this.toggle, findPart, this.replaceRow, this.message);
    this.input.addEventListener('input', () => { this.step.find = -1; this.run(); });
    this.dom.addEventListener('keydown', (event) => this.key(event));
    this.dom.addEventListener('focusin', () => this.dom.classList.add('focused'));
  }

  get isOpen(): boolean { return this.target !== undefined; }
  get openIn(): FindTarget | undefined { return this.target; }

  private options3(): HTMLElement {
    const holder = document.createElement('span');
    holder.className = 'opts';
    holder.append(this.option('caseSensitive', 'case', 'Match Case (Alt+C)'), this.option('wholeWord', 'word', 'Match Whole Word (Alt+W)'),
      this.option('regex', 'regex', 'Use Regular Expression (Alt+R)'));
    return holder;
  }

  private option(name: Option, icon: string, label: string): HTMLButtonElement {
    const element = button('opt', icon, label, () => this.flip(name));
    element.setAttribute('aria-pressed', 'false');
    this.optionButtons.set(name, element);
    return element;
  }

  /** Ctrl+F (`replace` false) or Ctrl+H in `target`'s column. */
  open(target: FindTarget, replace: boolean): void {
    if (this.target !== target) {
      this.target?.clear();
      if (this.inSelection) this.setInSelection(false);
      this.target = target;
      if (!this.listening.has(target)) {
        this.listening.add(target);
        target.onChange(() => { if (this.target === target) this.run(false); });
      }
    }
    const seed = target.selectedText();
    if (seed !== '') { this.input.value = seed; this.step.find = -1; }
    this.place();
    const replaceShown = target.editable;
    this.toggle.hidden = !replaceShown;
    if (!replaceShown) this.setReplace(false, false);
    else if (replace) this.setReplace(true, false);
    this.say(!target.editable && replace && !this.noted.has(target) ? `Replace is off: ${columnName(target.name)} is read-only.` : '', 'info');
    if (!target.editable && replace) this.noted.add(target);
    this.run();
    if (replace && replaceShown) { this.replaceInput.focus(); this.replaceInput.select(); } else { this.input.focus(); this.input.select(); }
  }

  close(): void {
    const target = this.target;
    if (!target) return;
    this.remember();
    if (this.inSelection) this.setInSelection(false);
    target.clear();
    this.dom.remove();
    this.target = undefined;
    target.focusText();
  }

  /** F3 / Shift+F3 with the focus in the text. */
  go(direction: 1 | -1): void {
    if (!this.target) return;
    this.remember();
    this.current = stepMatch(this.current, this.matches.length, direction);
    const match = this.matches[this.current];
    if (match) this.target.reveal(match);
    this.show();
  }

  setInSelection(on: boolean): void {
    if (!this.target) return;
    this.inSelection = on;
    if (on) this.target.takeRange(); else this.target.dropRange();
    this.inSelectionButton.setAttribute('aria-pressed', String(on));
    this.inSelectionButton.classList.toggle('on', on);
    this.run();
  }

  private place(): void {
    const target = this.target;
    if (!target) return;
    const name = columnName(target.name);
    this.input.placeholder = `Find in ${name}`;
    this.input.setAttribute('aria-label', `Find in ${name}`);
    this.dom.setAttribute('aria-label', `${this.replaceOpen && target.editable ? 'Find and Replace' : 'Find'} in ${name}`);
    if (this.dom.parentElement !== target.column) target.column.append(this.dom);
    // 4 px under the column's heading: the top of its text.
    this.dom.style.top = `${target.scroller.offsetTop + 4}px`;
  }

  private setReplace(open: boolean, focus: boolean): void {
    this.replaceOpen = open;
    this.replaceRow.hidden = !open;
    this.toggle.setAttribute('aria-expanded', String(open));
    this.toggle.replaceChildren(glyph(open ? 'down' : 'right'));
    this.place();
    if (focus) (open ? this.replaceInput : this.input).focus();
  }

  private flip(name: Option): void {
    this.options[name] = !this.options[name];
    const element = this.optionButtons.get(name);
    element?.setAttribute('aria-pressed', String(this.options[name]));
    element?.classList.toggle('on', this.options[name]);
    if (name !== 'preserveCase') this.run();
  }

  private findOptions(): FindOptions {
    return { caseSensitive: this.options.caseSensitive, wholeWord: this.options.wholeWord, regex: this.options.regex };
  }

  /** The query again: from the start, or (`reset` false, after an edit) keeping the current match's place. */
  private run(reset = true): void {
    const target = this.target;
    if (!target) return;
    const found = findMatches(target.lines(), this.input.value, this.findOptions(), this.inSelection ? target.range() : undefined);
    if (!Array.isArray(found)) {
      this.matches = [];
      this.current = -1;
      this.findField.classList.add('bad');
      this.input.setAttribute('aria-invalid', 'true');
      this.input.setAttribute('aria-describedby', this.message.id);
      this.say(found.error, 'err');
    } else {
      this.findField.classList.remove('bad');
      this.input.removeAttribute('aria-invalid');
      this.input.removeAttribute('aria-describedby');
      if (this.message.classList.contains('err')) this.say('', 'err');
      const before = this.matches[this.current];
      this.matches = found;
      this.current = reset || !before ? -1 : Math.min(found.findIndex((each) => each.line > before.line || (each.line === before.line && each.from >= before.from)), found.length - 1);
    }
    this.show();
  }

  private show(): void {
    const target = this.target;
    if (!target) return;
    target.show(this.matches, this.current);
    const query = this.input.value;
    const total = this.matches.length;
    this.count.textContent = query === '' ? '' : findCount(this.current, total);
    this.count.classList.toggle('none', query !== '' && total === 0);
    this.count.setAttribute('aria-label', findAnnouncement(this.current, total, query));
    for (const each of [this.previous, this.next]) {
      const off = total === 0;
      each.setAttribute('aria-disabled', String(off));
      each.classList.toggle('off', off);
    }
  }

  private say(text: string, kind: 'err' | 'info'): void {
    this.message.textContent = text;
    this.message.hidden = text === '';
    this.message.className = `msg ${kind}`;
  }

  private replaceOne(): void {
    const target = this.target;
    if (!target?.replace || !target.editable) return;
    this.remember();
    // No current match: VS Code's Replace takes the next one.
    if (this.current < 0) this.go(1);
    const match = this.matches[this.current];
    if (!match) return;
    if (target.skip?.(match)) { this.go(1); return; }
    const at = this.current;
    target.replace([{ match, text: replacementFor(this.replaceInput.value, match, { regex: this.options.regex, preserveCase: this.options.preserveCase }) }]);
    // The text changed under the matches: search again and go on from where the replaced one was.
    this.run();
    this.current = this.matches.length === 0 ? -1 : at % this.matches.length;
    const next = this.matches[this.current];
    if (next) target.reveal(next);
    this.show();
  }

  private replaceAll(): void {
    const target = this.target;
    if (!target?.replace || !target.editable) return;
    this.remember();
    const kept = this.matches.filter((match) => target.skip?.(match) ?? false);
    const edits = this.matches.filter((match) => !kept.includes(match)).map((match) => ({
      match, text: replacementFor(this.replaceInput.value, match, { regex: this.options.regex, preserveCase: this.options.preserveCase }),
    }));
    if (edits.length > 0) target.replace(edits);
    this.run();
    if (kept.length > 0) this.say(`Replaced ${edits.length}; ${kept.length} left inside ${kept.length === 1 ? 'a conflict' : 'conflicts'} still open.`, 'info');
  }

  /** The fields' text into their history (kept per workspace, by the page's host). */
  private remember(): void {
    const find = pushHistory(this.history.find, this.input.value);
    const replace = this.replaceOpen ? pushHistory(this.history.replace, this.replaceInput.value) : this.history.replace;
    if (find.join('\n') === this.history.find.join('\n') && replace.join('\n') === this.history.replace.join('\n')) return;
    this.history.find = find;
    this.history.replace = replace;
    this.step.find = -1;
    this.step.replace = -1;
    this.saveHistory({ find, replace });
  }

  /** Up (older) or Down (newer) in a field's history; past the newest, the field empties (VS Code's). */
  private stepHistory(field: 'find' | 'replace', direction: -1 | 1): void {
    const list = this.history[field];
    if (list.length === 0) return;
    const input = field === 'find' ? this.input : this.replaceInput;
    const at = this.step[field] < 0 ? list.length : this.step[field];
    const next = Math.max(0, Math.min(list.length, at + direction));
    this.step[field] = next;
    input.value = list[next] ?? '';
    input.select();
    if (field === 'find') this.run();
  }

  private key(event: KeyboardEvent): void {
    const key = event.key;
    const lower = key.toLowerCase();
    const inReplace = event.target === this.replaceInput;
    const mod = event.ctrlKey || event.metaKey;
    let handled = true;
    if (key === 'Escape') this.close();
    else if (key === 'Enter' && mod && event.altKey) this.replaceAll();
    else if (key === 'Enter' && inReplace && !event.shiftKey) this.replaceOne();
    else if (key === 'Enter') this.go(event.shiftKey ? -1 : 1);
    else if (key === 'F3') this.go(event.shiftKey ? -1 : 1);
    else if (mod && event.shiftKey && (key === '1' || key === '!' || event.code === 'Digit1')) this.replaceOne();
    else if (event.altKey && !mod && lower === 'c') this.flip('caseSensitive');
    else if (event.altKey && !mod && lower === 'w') this.flip('wholeWord');
    else if (event.altKey && !mod && lower === 'r') this.flip('regex');
    else if (event.altKey && !mod && lower === 'p') this.flip('preserveCase');
    else if (event.altKey && !mod && lower === 'l') this.setInSelection(!this.inSelection);
    else if (mod && !event.altKey && !event.shiftKey && lower === 'f') { this.input.focus(); this.input.select(); }
    else if (mod && !event.altKey && !event.shiftKey && lower === 'h') {
      if (this.target?.editable) { this.setReplace(true, true); this.replaceInput.select(); }
    } else if ((key === 'ArrowUp' || key === 'ArrowDown') && !mod && (event.target === this.input || inReplace)) {
      this.stepHistory(inReplace ? 'replace' : 'find', key === 'ArrowUp' ? -1 : 1);
    } else handled = false;
    if (!handled) return;
    event.preventDefault();
    event.stopPropagation();
  }
}

/**
 * The page's keys while the focus is in the text (REQ-DIF-102): Ctrl+F and Ctrl+H open the widget in `target`,
 * F3/Shift+F3 step (opening it first), Alt+L toggles Find in Selection and Escape closes it. True when taken.
 */
export function findKey(widget: FindWidget, event: KeyboardEvent, target: FindTarget | undefined): boolean {
  // The widget's own keys, and those of a question over the page.
  if (!target || (event.target as Element | null)?.closest?.('.fw, dialog')) return false;
  const mod = event.ctrlKey || event.metaKey;
  const lower = event.key.toLowerCase();
  if (mod && !event.altKey && !event.shiftKey && (lower === 'f' || lower === 'h')) widget.open(target, lower === 'h');
  else if (event.key === 'F3' && !mod && !event.altKey) {
    if (widget.openIn !== target) widget.open(target, false);
    widget.go(event.shiftKey ? -1 : 1);
    target.focusText();
  } else if (event.altKey && !mod && lower === 'l' && widget.isOpen) widget.setInSelection(true);
  else if (event.key === 'Escape' && widget.isOpen) widget.close();
  else return false;
  event.preventDefault();
  event.stopPropagation();
  return true;
}

// --- A CodeMirror column --------------------------------------------------------------------------------------------

const setMarks = StateEffect.define<DecorationSet>();
const setRange = StateEffect.define<{ from: number; to: number } | null>();
const match = Decoration.mark({ class: 'cm-searchMatch' });
const currentMatch = Decoration.mark({ class: 'cm-searchMatch cm-searchMatch-selected' });
const rangeLine = Decoration.line({ class: 'cm-findRange' });

const marksField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (value, transaction) => {
    let next = value.map(transaction.changes);
    for (const effect of transaction.effects) if (effect.is(setMarks)) next = effect.value;
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

/** REQ-DIF-111: the range, in document offsets, carried through edits. */
const rangeField = StateField.define<{ from: number; to: number } | null>({
  create: () => null,
  update: (value, transaction) => {
    let next = value && { from: transaction.changes.mapPos(value.from, -1), to: transaction.changes.mapPos(value.to, 1) };
    for (const effect of transaction.effects) if (effect.is(setRange)) next = effect.value;
    return next;
  },
  provide: (field) => EditorView.decorations.compute([field], (state) => {
    const range = state.field(field);
    if (!range) return Decoration.none;
    const first = state.doc.lineAt(range.from).number;
    const last = state.doc.lineAt(range.to).number;
    const lines: RangeValue<Decoration>[] = [];
    for (let line = first; line <= last; line += 1) lines.push(rangeLine.range(state.doc.line(line).from));
    return Decoration.set(lines);
  }),
});

/** The columns' find marks (in place of `@codemirror/search`, whose keys ran beside the widget's). */
export const findMarks: Extension = [marksField, rangeField];

/**
 * `view` as a find target. `changeMap` is the column's strip, if it has one; else it gets a find-only strip while
 * the widget is in it (REQ-DIF-112).
 */
export function editorFindTarget(view: EditorView, name: string, column: HTMLElement, options: {
  changeMap?: ChangeMap; skip?: (from: number, to: number) => boolean;
} = {}): FindTarget {
  const listeners: (() => void)[] = [];
  const offset = (found: FindMatch, end: boolean): number => view.state.doc.line(found.line + 1).from + (end ? found.to : found.from);
  // An edit: the target tells the widget, which searches again.
  const watcher = EditorView.updateListener.of((update) => { if (update.docChanged) for (const listener of listeners) listener(); });
  view.dispatch({ effects: StateEffect.appendConfig.of(watcher) });
  return {
    name,
    get editable() { return !view.state.readOnly; },
    column,
    scroller: view.dom,
    lines: () => view.state.doc.toString().split('\n'),
    selectedText: () => {
      const { from, to } = view.state.selection.main;
      const text = view.state.sliceDoc(from, to);
      return text.includes('\n') ? '' : text;
    },
    takeRange: () => {
      const { from, to, empty } = view.state.selection.main;
      const line = view.state.doc.lineAt(from);
      view.dispatch({ effects: setRange.of(empty ? { from: line.from, to: line.to } : { from, to }) });
    },
    dropRange: () => view.dispatch({ effects: setRange.of(null) }),
    range: () => {
      const range = view.state.field(rangeField, false);
      if (!range) return undefined;
      const start = view.state.doc.lineAt(range.from);
      const end = view.state.doc.lineAt(range.to);
      return { fromLine: start.number - 1, fromCh: range.from - start.from, toLine: end.number - 1, toCh: range.to - end.from };
    },
    show: (matches, current) => {
      const marks = matches.map((found, index) => (index === current ? currentMatch : match).range(offset(found, false), offset(found, true)));
      view.dispatch({ effects: setMarks.of(Decoration.set(marks, true)) });
      options.changeMap?.setFinds(matches.map((found) => found.line), current >= 0 ? matches[current]?.line ?? null : null, view.state.doc.lines);
    },
    reveal: (found) => view.dispatch({
      selection: EditorSelection.single(offset(found, false), offset(found, true)),
      effects: EditorView.scrollIntoView(offset(found, false), { y: 'center' }),
    }),
    clear: () => {
      view.dispatch({ effects: setMarks.of(Decoration.none) });
      options.changeMap?.setFinds([], null, view.state.doc.lines);
    },
    focusText: () => view.focus(),
    replace: (edits) => view.dispatch({
      changes: edits.map(({ match: found, text }) => ({ from: offset(found, false), to: offset(found, true), insert: text })),
      userEvent: 'input.replace',
    }),
    skip: (found) => options.skip?.(offset(found, false), offset(found, true)) ?? false,
    onChange: (listener) => { listeners.push(listener); },
  };
}

/** The page's one widget, its history read from the host's `find-history` element and sent back through `save`. */
export function pageFindWidget(save: (history: FindHistory) => void): FindWidget {
  let kept: Partial<FindHistory> = {};
  try {
    kept = JSON.parse(document.getElementById('find-history')?.textContent ?? '{}') as Partial<FindHistory>;
  } catch { /* none kept */ }
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((each): each is string => typeof each === 'string') : []);
  return new FindWidget({ find: list(kept.find), replace: list(kept.replace) }, save);
}
