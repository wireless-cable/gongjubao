/**
 * REQ-CMT-084: the message view's page (`src/commit/message-view.ts`), its own bundle so its two
 * menus, Commit's and Generate's, are the shared one: `presentMenu` places and dismisses them (a click elsewhere in
 * VS Code included), `menuStep` moves through them (DESIGN §7.4).
 *
 * Every value goes in as a property or `textContent`, never as markup: the message can hold anything.
 */

import { menuStep } from '../core/log/menu';
import { presentMenu } from './icons';

interface Payload {
  readonly labels: Readonly<Record<string, string>>;
  readonly icons: Readonly<Record<string, readonly string[]>>;
}
interface PageState {
  readonly text: string;
  readonly seq: number;
  readonly amend: boolean;
  /** REQ-RWR-005: a Modify waits for Amend (Amend locked on, the button reads Amend, no Commit and Push menu). */
  readonly modifying: boolean;
  readonly signedOff: boolean;
  readonly subjectLength: number;
  readonly generate: { readonly offered: boolean; readonly running: boolean; readonly tip: string; readonly error: string | null };
  readonly forceOff: string | null;
}
type ToPage =
  | ({ type: 'state' } & PageState)
  | { type: 'generating'; text: string }
  | { type: 'generated'; text: string; replace: boolean };

declare function acquireVsCodeApi(): { postMessage(message: unknown): void };
const vscodeApi = acquireVsCodeApi();
const data = JSON.parse(document.getElementById('message-data')?.textContent ?? '{}') as Payload;
const label = (name: string): string => data.labels[name] ?? '';
const root = document.getElementById('msg') as HTMLElement;
const SVG = 'http://www.w3.org/2000/svg';
function icon(name: string): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of data.icons[name] ?? []) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
// The field fills the view; Generate in its top right corner (a field action).
const at = document.createElement('div');
at.className = 'field-at';
const field = document.createElement('textarea');
field.setAttribute('aria-label', label('field'));
field.spellcheck = true;
const action = document.createElement('button');
action.className = 'fa';
action.type = 'button';
const wait = document.createElement('span');
wait.className = 'wait';
wait.setAttribute('aria-hidden', 'true');
const ring = document.createElement('span');
ring.className = 'ring';
const badge = document.createElement('span');
badge.className = 'badge';
badge.textContent = label('generating');
wait.append(ring, badge);
wait.hidden = true;
// Generate as a split, as Commit is: the sparkle, a rule, the caret with Select Model and Default Prompt.
const fsplit = document.createElement('span');
fsplit.className = 'fsplit';
const frule = document.createElement('span');
frule.className = 'sep';
const fmore = document.createElement('button');
fmore.type = 'button';
fmore.className = 'fmore';
fmore.setAttribute('aria-haspopup', 'menu');
fmore.setAttribute('aria-expanded', 'false');
fmore.setAttribute('aria-label', label('generateMore'));
fmore.title = label('generateMore');
fmore.append(icon('caret'));
fsplit.append(action, frule, fmore);
const fmenu = document.createElement('div');
fmenu.className = 'ij-menu';
fmenu.setAttribute('role', 'menu');
fmenu.setAttribute('aria-label', label('generateMenu'));
fmenu.hidden = true;
at.append(field, fsplit, fmenu, wait);
const error = document.createElement('div');
error.className = 'err';
error.setAttribute('role', 'alert');
error.hidden = true;
const errorText = document.createElement('span');
const links = document.createElement('span');
links.className = 'links';
function link(text: string, type: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'link';
  button.textContent = text;
  button.addEventListener('click', () => vscodeApi.postMessage({ type }));
  return button;
}
links.append(link(label('retry'), 'generate'), link(label('selectModel'), 'selectModel'), link(label('showLog'), 'showLog'));
error.append(errorText, links);
const controls = document.createElement('div');
controls.className = 'ctl';
function box(text: string, type: string): { wrap: HTMLLabelElement; input: HTMLInputElement } {
  const wrap = document.createElement('label');
  const input = document.createElement('input');
  input.type = 'checkbox';
  wrap.append(input, document.createTextNode(' ' + text));
  input.addEventListener('change', () => {
    // The host runs the same toggle as the command and answers with the state it came to.
    input.checked = !input.checked;
    vscodeApi.postMessage({ type });
  });
  return { wrap, input };
}
const amend = box(label('amend'), 'amend');
const signOff = box(label('signOff'), 'signOff');
const count = document.createElement('span');
count.className = 'count';
count.title = label('length');
// Commit as a split button (DESIGN.md 7.2): the main part, a rule, the caret with its menu.
const split = document.createElement('span');
split.className = 'split';
const commit = document.createElement('button');
commit.type = 'button';
commit.className = 'main';
commit.textContent = label('commit');
const rule = document.createElement('span');
rule.className = 'sep';
const more = document.createElement('button');
more.type = 'button';
more.className = 'more';
more.setAttribute('aria-haspopup', 'menu');
more.setAttribute('aria-expanded', 'false');
more.setAttribute('aria-label', label('more'));
more.title = label('more');
more.append(icon('caret'));
split.append(commit, rule, more);
const menu = document.createElement('div');
menu.className = 'ij-menu';
menu.setAttribute('role', 'menu');
menu.setAttribute('aria-label', label('commitMenu'));
menu.hidden = true;
function item(text: string, message: unknown): HTMLButtonElement {
  const entry = document.createElement('button');
  entry.type = 'button';
  entry.setAttribute('role', 'menuitem');
  entry.tabIndex = -1;
  entry.textContent = text;
  entry.addEventListener('click', () => {
    if (entry.getAttribute('aria-disabled') === 'true') return;
    // The focus back to the caret, not to the body.
    (menu.contains(entry) ? commitMenu : generateMenu).close(true);
    vscodeApi.postMessage(message);
  });
  return entry;
}
const push = item(label('push'), { type: 'commit', then: 'push' });
push.dataset['then'] = 'push';
const forcePush = item(label('forcePush'), { type: 'commit', then: 'forcePush' });
forcePush.dataset['then'] = 'forcePush';
menu.append(push, forcePush);
fmenu.append(item(label('menuModel'), { type: 'selectModel' }), item(label('menuPrompt'), { type: 'defaultPrompt' }));
const end = document.createElement('span');
end.className = 'end';
end.append(count, split, menu);
controls.append(amend.wrap, signOff.wrap, end);
root.append(at, error, controls);

/**
 * A caret and its menu: opened by click or Alt+Down, closed by a second click; the shared keys inside (menuStep), Escape
 * out, Tab out through `presentMenu`, which also places and dismisses it (a click elsewhere in VS Code
 * closes it; the caret is its opener, so the caret's own click toggles it). `up` opens it above `under`.
 */
function dropdown(caret: HTMLButtonElement, list: HTMLElement, under: HTMLElement, up: boolean): { close(refocus: boolean): void } {
  const items = (): HTMLButtonElement[] => [...list.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  let release: (() => void) | null = null;
  function open(): void {
    list.hidden = false;
    caret.setAttribute('aria-expanded', 'true');
    // Measured once shown: right-aligned with the caret, above or below `under`.
    const box = under.getBoundingClientRect();
    const right = caret.getBoundingClientRect().right;
    release = presentMenu(list, { x: right - list.offsetWidth, y: up ? box.top - 4 - list.offsetHeight : box.bottom + 4 }, () => close(false), caret);
    items()[0]?.focus();
  }
  function close(refocus: boolean): void {
    release?.();
    release = null;
    if (list.hidden) return;
    list.hidden = true;
    caret.setAttribute('aria-expanded', 'false');
    if (refocus) caret.focus();
  }
  caret.addEventListener('click', () => (list.hidden ? open() : close(true)));
  caret.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' && event.altKey) { event.preventDefault(); open(); }
  });
  list.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') { event.preventDefault(); close(true); return; }
    const all = items();
    const next = menuStep(event.key, all.indexOf(document.activeElement as HTMLButtonElement), all.length);
    if (next === null) return;
    event.preventDefault();
    all[next]?.focus();
    all[next]?.scrollIntoView({ block: 'nearest' });
  });
  return { close };
}
const commitMenu = dropdown(more, menu, split, true);
const generateMenu = dropdown(fmore, fmenu, fmore, false);
// Null until the host's first state: this page's HTML was written when the view was first resolved,
// so a reloaded or re-shown page must not trust the sequence (or text) it was written with.
let seq: number | null = null;
let running = false;
let offered = false;
function setAction(): void {
  action.replaceChildren(icon(running ? 'close' : 'sparkle'));
}
function show(state: PageState): void {
  // Text the host has not caught up with is not taken back: only once it has seen this page's
  // last edit, or when it changed the text itself (a command, the tab, a commit).
  if (seq === null) seq = state.seq;
  if (!running && state.seq === seq && field.value !== state.text) field.value = state.text;
  amend.input.checked = state.amend;
  amend.input.disabled = state.modifying;
  commit.textContent = state.modifying ? label('amend') : label('commit');
  more.hidden = state.modifying;
  rule.hidden = state.modifying;
  signOff.input.checked = state.signedOff;
  count.textContent = state.subjectLength > 0 ? String(state.subjectLength) : '';
  const generate = state.generate;
  if (running !== generate.running) {
    running = generate.running;
    setAction();
  }
  offered = generate.offered;
  field.readOnly = running;
  wait.hidden = !running;
  action.setAttribute('aria-label', running ? label('cancel') : generate.tip);
  action.title = running ? label('cancel') : generate.tip;
  // Off, not gone, and focusable so its tooltip can be read (DESIGN.md 8.1).
  action.setAttribute('aria-disabled', String(!running && !offered));
  commit.disabled = running;
  more.disabled = running;
  fmore.disabled = running;
  const appears = error.hidden && generate.error !== null;
  error.hidden = generate.error === null;
  errorText.textContent = generate.error ?? '';
  // The box opens under the field, often below the fold of a short view; brought into view when it appears.
  if (appears) error.scrollIntoView({ block: 'nearest' });
  forcePush.setAttribute('aria-disabled', String(state.forceOff !== null));
  forcePush.title = state.forceOff ?? '';
}
setAction();
field.addEventListener('input', () => {
  seq = (seq ?? 0) + 1;
  vscodeApi.postMessage({ type: 'edit', text: field.value, seq });
});
// Up on the first line and Down on the last step through the messages typed here,
// as a shell's history does; anywhere else they move the caret as usual.
field.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && running) { event.preventDefault(); vscodeApi.postMessage({ type: 'cancel' }); return; }
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || field.selectionStart !== field.selectionEnd) return;
  const older = event.key === 'ArrowUp' && !field.value.slice(0, field.selectionStart).includes('\n');
  const newer = event.key === 'ArrowDown' && !field.value.slice(field.selectionEnd).includes('\n');
  if (!older && !newer) return;
  event.preventDefault();
  vscodeApi.postMessage({ type: 'history', step: older ? 'older' : 'newer' });
});
action.addEventListener('click', () => {
  if (running) vscodeApi.postMessage({ type: 'cancel' });
  else if (offered) vscodeApi.postMessage({ type: 'generate' });
});
action.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && running) { event.preventDefault(); vscodeApi.postMessage({ type: 'cancel' }); }
});
commit.addEventListener('click', () => vscodeApi.postMessage({ type: 'commit' }));
// The text before the run, for the undoable replacement at its end.
let before: string | null = null;
window.addEventListener('message', (event: MessageEvent<ToPage | null>) => {
  const message = event.data;
  if (!message) return;
  if (message.type === 'state') show(message);
  if (message.type === 'generating') {
    // Streamed into the read-only field.
    if (before === null) before = field.value;
    field.value = message.text;
    field.scrollTop = field.scrollHeight;
  }
  if (message.type === 'generated') {
    // Back to the text before the run, then the result put in as one edit: Ctrl+Z gives the earlier text back.
    field.readOnly = false;
    field.value = before ?? field.value;
    before = null;
    if (message.replace) {
      field.focus();
      field.select();
      if (!document.execCommand('insertText', false, message.text)) {
        field.value = message.text;
        field.dispatchEvent(new Event('input'));
      }
    } else {
      field.value = message.text;
    }
  }
});
vscodeApi.postMessage({ type: 'ready' });
