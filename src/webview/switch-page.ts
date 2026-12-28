/**
 * REQ-BRN-025's page: local changes in the way of a branch switch.
 *
 * Built from `SwitchPageView`, text only, every string through `textContent` (the review page's rule).
 * The page answers with a file's index and a choice, keyed by the load's nonce; the host keeps the
 * choices and sends the commands back (`core/branches/switch-page.ts`). Mockup:
 * docs/design/mockups/switch-page.html.
 *
 * Keys: each file's choice is a radio group (arrow keys move and choose, one Tab stop per group);
 * a file's name is a button, Enter shows its diff beside the list; Escape is Cancel.
 */

import { pageGroups, type DiffLine, type FromSwitchPage, type SwitchChoice, type SwitchDiffView, type SwitchPageView, type ToSwitchPage } from '../core/branches/switch-page';
import { commandTokens } from '../core/review/page';
import { icon, iconButton } from './icons';
import { announce } from './waiting';
import { guardSelection } from './selection';
import { questions } from './question';

// The selected text's colour, when the theme's own would not read.
guardSelection();

interface VsCodeApi { postMessage(message: unknown): void }
declare function acquireVsCodeApi(): VsCodeApi;
const vscode = acquireVsCodeApi();

const payload = JSON.parse(document.getElementById('switch-data')?.textContent ?? '{}') as { view: SwitchPageView; nonce: string };
const nonce = payload.nonce;
let view = payload.view;
let selected = -1;
let diff: SwitchDiffView | null = null;
type Unsent = FromSwitchPage extends infer Each ? Each extends FromSwitchPage ? Omit<Each, 'nonce'> : never : never;
const send = (message: Unsent) => vscode.postMessage({ ...message, nonce } as FromSwitchPage);

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const created = document.createElement(tag);
  if (className) created.className = className;
  if (text !== undefined) created.textContent = text;
  return created;
}
const fill = (pattern: string, ...values: string[]) => values.reduce((text, value, index) => text.split(`{${index}}`).join(value), pattern);

// The toolbar: the tally, Cancel and Apply (the review page's discs, REQ-RVW-022). After the page in
// the document and drawn on top (review.css), so Shift+Tab from the title does not reach Apply.
const toolbar = element('div', 'tw-toolbar rv-toolbar');
toolbar.setAttribute('role', 'toolbar');
const tally = element('span', 'tw-status rv-status sw-tally');
const cancel = iconButton('close', view.labels.cancel, view.labels.cancelTitle, () => send({ kind: 'cancel' }));
const apply = iconButton('play', view.labels.apply, view.labels.applyTitle, () => {
  if (apply.getAttribute('aria-disabled') === 'true') return;
  apply.setAttribute('aria-disabled', 'true');
  send({ kind: 'apply' });
});
cancel.classList.add('rv-disc', 'rv-disc-red');
apply.classList.add('rv-disc', 'rv-disc-green', 'rv-primary');
// Icon-only discs (REQ-DIF-101): the name and its key are the label and the tooltip.
cancel.setAttribute('aria-label', view.labels.cancelTitle);
apply.setAttribute('aria-label', view.labels.applyTitle);
// The tally at the left, the discs at the right.
toolbar.append(tally, element('span', 'rv-spacer'), cancel, apply);

const page = element('main', 'rv-page sw-page');
document.body.append(page, toolbar);
document.addEventListener('keydown', (event) => {
  // The question over the page has the keyboard.
  if ((event.target as Element).closest('dialog')) return;
  if (event.key === 'Escape' && !event.defaultPrevented) send({ kind: 'cancel' });
  // Ctrl+Enter (⌘+Enter on macOS) is Apply, as on the review page.
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    apply.click();
  }
});

// A question that the host asks over this page (REQ-NTF-021).
questions((message) => vscode.postMessage({ ...message, nonce }), page);
vscode.postMessage({ type: 'questions-ready', nonce });

/** Text with its `backticked` runs as <code>, as the review page draws a command in a note. */
function withCode(target: HTMLElement, text: string): HTMLElement {
  text.split('`').forEach((part, index) => target.append(index % 2 === 1 ? element('code', undefined, part) : document.createTextNode(part)));
  return target;
}

const CHOICES: readonly SwitchChoice[] = ['smart', 'keep', 'force'];
const label = (choice: SwitchChoice) => view.labels[choice];

/** One file's choice: a radio group, arrow keys move and choose (WAI-ARIA radio group), a roving Tab stop. */
function radios(index: number): HTMLElement {
  const file = view.files[index]!;
  const group = element('span', 'sw-seg');
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', fill(view.labels.choiceFor, [file.folder, file.name].filter(Boolean).join('/')));
  const offered = CHOICES.filter((choice) => !(choice === 'keep' && file.inTheWay));
  for (const choice of CHOICES) {
    const button = element('button', `sw-choice sw-${choice}`, label(choice));
    button.type = 'button';
    button.setAttribute('role', 'radio');
    button.dataset.choice = choice;
    const checked = view.choices[index] === choice;
    button.setAttribute('aria-checked', String(checked));
    button.tabIndex = checked ? 0 : -1;
    if (!offered.includes(choice)) {
      button.setAttribute('aria-disabled', 'true');
      button.title = view.labels.keepOff;
    } else button.title = view.labels[`${choice}Title`];
    button.addEventListener('click', () => { if (offered.includes(choice)) choose(index, choice); });
    button.addEventListener('keydown', (event) => {
      const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
      if (step === 0) return;
      event.preventDefault();
      const at = offered.indexOf(view.choices[index]!);
      choose(index, offered[(at + step + offered.length) % offered.length]!);
    });
    group.append(button);
  }
  return group;
}

/** The focus to put back once the host's view comes in: the group's checked radio. */
let refocus: number | null = null;
function choose(index: number, choice: SwitchChoice): void {
  refocus = index;
  send({ kind: 'choose', index, choice });
}

/** A row's file: a changed one, or past them an ignored one the target tracks (`pageGroups`). */
const fileAt = (index: number) => view.files[index] ?? view.ignored[index - view.files.length]!;
const isIgnored = (index: number) => index >= view.files.length;

function row(index: number): HTMLElement {
  const file = fileAt(index);
  const item = element('li', index === selected ? 'sw-row sw-open' : 'sw-row');
  const open = element('button', 'sw-file');
  open.type = 'button';
  open.dataset.index = String(index);
  const glyph = icon('open');
  if (glyph) open.append(glyph);
  open.append(element('span', 'sw-name', file.name));
  if (file.folder) open.append(element('span', 'rv-dir sw-dir', file.folder));
  open.addEventListener('click', () => select(index));
  if (!isIgnored(index)) {
    item.append(open, element('span', `sw-st sw-st-${file.status.toLowerCase()}`, file.status), radios(index));
    return item;
  }
  // No choice: step 1 sets it aside whatever the others are; the row says so in place of the radio group, after an
  // empty status column (mockup a080c171). The short text on the row, the sentence its name.
  item.classList.add('sw-row-ignored');
  const ign = element('span', 'sw-ign');
  ign.title = view.labels.ignoredAside;
  ign.setAttribute('aria-label', view.labels.ignoredAside);
  const aside = element('span', 'sw-aside', view.labels.ignoredShort);
  aside.title = view.labels.ignoredAside;
  aside.setAttribute('aria-label', view.labels.ignoredAside);
  ign.append(element('span', 'sw-ignored', view.labels.ignored), aside);
  item.append(open, element('span', 'sw-st'), ign);
  return item;
}

function group(title: string, note: string, inTheWay: boolean, all: readonly SwitchChoice[]): HTMLElement {
  const section = element('section', 'sw-group');
  const head = element('div', 'sw-ghead');
  head.append(element('h2', 'sw-gtitle', title));
  if (note) head.append(element('span', 'sw-why', note));
  const links = element('span', 'sw-all', view.labels.all);
  for (const choice of all) {
    const each = element('button', 'sw-link', label(choice));
    each.type = 'button';
    each.addEventListener('click', () => view.files.forEach((file, index) => {
      if (file.inTheWay === inTheWay && view.choices[index] !== choice) send({ kind: 'choose', index, choice });
    }));
    // (`view.files` only: an ignored row takes no choice.)
    links.append(' ', each);
  }
  head.append(links);
  const list = element('ul', 'sw-list');
  const groups = pageGroups(view.files, view.ignored.map((file) => [file.folder, file.name].filter(Boolean).join('/')));
  for (const each of inTheWay ? groups.inTheWay : groups.notInTheWay) list.append(row(each.index));
  section.append(head, list);
  return section;
}

function select(index: number): void {
  selected = index;
  send({ kind: 'select', index });
  render();
}

function lines(side: 'a' | 'b', hunks: readonly DiffLine[][]): HTMLElement {
  const pre = element('div', 'sw-code');
  hunks.forEach((hunk, at) => {
    if (at > 0) pre.append(element('div', 'sw-gap', '⋯'));
    for (const line of hunk) {
      const mine = side === 'a' ? line.kind !== 'added' : line.kind !== 'removed';
      const each = element('div', mine ? (line.kind === 'same' ? 'sw-line' : line.kind === 'removed' ? 'sw-line sw-del' : 'sw-line sw-ins') : 'sw-line sw-pad');
      each.append(element('span', 'sw-ln', mine ? String(line[side] ?? '') : ''), element('span', 'sw-sign', mine && line.kind !== 'same' ? (line.kind === 'added' ? '+' : '−') : ' '),
        element('span', 'sw-text', mine ? line.text : ''));
      pre.append(each);
    }
  });
  return pre;
}

function inline(hunks: readonly DiffLine[][]): HTMLElement {
  const pre = element('div', 'sw-code');
  hunks.forEach((hunk, at) => {
    if (at > 0) pre.append(element('div', 'sw-gap', '⋯'));
    for (const line of hunk) {
      const each = element('div', line.kind === 'same' ? 'sw-line' : line.kind === 'removed' ? 'sw-line sw-del' : 'sw-line sw-ins');
      each.append(element('span', 'sw-ln', String(line.b ?? line.a ?? '')), element('span', 'sw-sign', line.kind === 'same' ? ' ' : line.kind === 'added' ? '+' : '−'),
        element('span', 'sw-text', line.text));
      pre.append(each);
    }
  });
  return pre;
}

function diffPane(): HTMLElement {
  const pane = element('section', 'sw-diff');
  pane.setAttribute('aria-label', view.labels.pickFile);
  if (selected < 0 || !diff || diff.index !== selected) {
    pane.append(element('p', 'sw-empty', view.labels.pickFile));
    return pane;
  }
  const head = element('div', 'sw-dhead');
  head.append(element('span', 'sw-path', diff.path));
  const editor = element('button', 'sw-link', view.labels.openInEditor);
  editor.type = 'button';
  const index = selected;
  editor.addEventListener('click', () => send({ kind: 'openInEditor', index }));
  head.append(editor);
  pane.append(head);
  if (isIgnored(selected)) {
    const note = element('p', 'rv-note sw-note sw-note-ignored');
    note.append(withCode(element('span'), view.labels.ignoredNote));
    pane.append(note);
  } else if (view.choices[selected] === 'force') {
    const note = element('p', 'rv-note sw-note');
    const warning = icon('warning');
    if (warning) note.append(warning);
    // One text box beside the icon: the note is a flex row, and each text run would be a column of its own.
    note.append(withCode(element('span'), view.labels.forceNote));
    pane.append(note);
  }
  if (diff.note) pane.append(element('p', 'sw-empty', diff.note));
  const sides = element('div', 'sw-sides');
  for (const [side, name] of [['a', view.labels.targetSide], ['b', view.labels.yourSide]] as const) {
    const column = element('div', 'sw-side');
    column.append(element('div', 'sw-side-h', name), lines(side, diff.hunks));
    sides.append(column);
  }
  const narrow = element('div', 'sw-inline');
  narrow.append(element('div', 'sw-side-h', view.labels.inlineSides), inline(diff.hunks));
  pane.append(sides, narrow);
  return pane;
}

function commands(): HTMLElement {
  const section = element('section', 'sw-commands');
  const heading = element('h2', 'rv-section', view.labels.commandsHeading);
  heading.append(' ', element('span', 'sw-count', `— ${view.labels.commandsNote}`));
  const box = element('div', 'rv-code');
  const pre = element('pre');
  for (const each of view.commands) {
    pre.append(element('span', 'sw-comment', `# ${each.comment}`));
    // One box per argument and plain spaces between them, the only places a line breaks.
    const line = element('span', 'cmd');
    line.append(element('span', 'rv-prompt', '$ '));
    const tokens = commandTokens(each.words);
    each.words.forEach((word, index) => {
      if (index > 0) line.append(' ');
      const placeholder = each.placeholders.includes(index);
      const span = element('span', placeholder ? 'arg rv-word rv-placeholder' : 'arg rv-word');
      span.dir = 'ltr';
      if (placeholder) span.textContent = word;
      else span.append(...tokens[index]!.map((run) => element('span', `rv-tk-${run.kind}`, run.text)));
      line.append(span);
    });
    pre.append(line);
  }
  const copy = iconButton('copy', '', view.labels.copy, () => send({ kind: 'copy' }));
  copy.classList.add('rv-copy');
  box.append(pre, copy);
  section.append(heading, box);
  return section;
}

function render(): void {
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.index : undefined;
  tally.textContent = view.tally;
  const title = element('h1', 'rv-title', view.title);
  title.tabIndex = -1;
  const facts = element('dl', 'rv-facts');
  for (const [term, value] of view.facts) facts.append(element('dt', undefined, term), element('dd', undefined, value));
  const blocking = view.files.filter((file) => file.inTheWay).length;
  const files = element('div', 'sw-files');
  // (The in-the-way group also lists the ignored rows; `blocking` counts the changed files only.)
  files.append(group(view.labels.inTheWay, view.labels.inTheWayNote, true, ['smart', 'force']));
  if (blocking < view.files.length) files.append(group(view.labels.notInTheWay, '', false, ['keep', 'smart']));
  const split = element('div', 'sw-split');
  split.append(files, diffPane());
  page.replaceChildren(title, element('p', 'rv-lead', view.lead), facts, split, commands());
  if (refocus !== null) {
    // The host lists the in-the-way files first (`switchFiles`), so a file's index is its place on the page.
    page.querySelectorAll<HTMLElement>('.sw-seg')[refocus]?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    refocus = null;
  } else if (focused !== undefined) page.querySelector<HTMLElement>(`.sw-file[data-index="${focused}"]`)?.focus();
}

window.addEventListener('message', (event: MessageEvent<ToSwitchPage>) => {
  const message = event.data;
  if (!('kind' in message)) return;
  if (message.kind === 'view') {
    const before = view.tally;
    view = message.view;
    render();
    if (view.tally !== before) announce(view.tally, true);
  } else if (message.kind === 'diff') {
    diff = message.diff;
    render();
  }
  apply.removeAttribute('aria-disabled');
});

render();
page.querySelector<HTMLElement>('.rv-title')?.focus();
