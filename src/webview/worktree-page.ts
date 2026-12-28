/**
 * REQ-BRN-064's page: Create Worktree, sparse by folder, with the nested repositories.
 *
 * Text only, every string through `textContent` (the review page's rule). The page keeps the form and sends it
 * whole on each change, keyed by the load's nonce; the host answers with the commands, the tally and what stops
 * Create (`src/branches/worktree-page.ts`). Mockup: docs/design/mockups/worktree-create.html, (b) and (c).
 *
 * Keys: the folder tree is a WAI-ARIA tree, one Tab stop: Up/Down move, Right opens or goes to the first child,
 * Left closes or goes to the parent, Home/End, Space checks. Escape is Cancel, Ctrl+Enter Create.
 */

import { boxOf, toggleFolder, type Box, type FolderNode, type PageState } from '../core/branches/worktree-create';
import { commandTokens } from '../core/review/page';
import { icon, iconButton } from './icons';
import { WaitingIndicator, announce } from './waiting';
import { keepSelectAllInFields } from './select-all';
import { questions } from './question';

keepSelectAllInFields();

interface Row { name: string; badge: string; state: 'done' | 'run' | 'wait' | 'fail'; words: string; text: string }
interface Result { rows: Row[]; finished: boolean; heading: string; banner: string[]; made: boolean; tally: string }
interface View { tally: string; commands: { comment: string; words: string[] }[]; problem: string }
type Labels = Record<string, string>;

interface VsCodeApi { postMessage(message: unknown): void }
declare function acquireVsCodeApi(): VsCodeApi;
const vscode = acquireVsCodeApi();

const payload = JSON.parse(document.getElementById('worktree-data')?.textContent ?? '{}') as {
  nonce: string; labels: Labels; tree: FolderNode[]; branches: string[]; state: PageState; view: View; root: string;
  /** REQ-BRN-069: Change Sparse Folders… on a worktree, with no branch or path; its nested repositories there already. */
  mode?: 'change'; locked?: string[];
};
const changing = payload.mode === 'change';
const locked = new Set(payload.locked ?? []);
const { nonce, labels, tree, branches } = payload;
let state = payload.state;
let view = payload.view;
let result: Result | null = null;
let pathEdited = state.path !== '';
/** What the path is derived from, `<base>-<branch>`: the main checkout, or `<chosen>/<name>` after Browse…. */
let base = payload.root;
/** The form was edited or Create tried: what stops Create is said from then on, not in red at the opening. */
let touched = false;
const send = (message: Record<string, unknown>) => vscode.postMessage({ ...message, nonce });
const update = (change: Partial<PageState>) => {
  touched = true;
  state = { ...state, ...change };
  const branch = (state.existing ? state.branch : state.newBranch).trim();
  if (!pathEdited) state = { ...state, path: branch === '' ? (base === payload.root ? '' : base) : `${base}-${branch.replace(/\//g, '-')}` };
  send({ kind: 'state', state });
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const created = document.createElement(tag);
  if (className) created.className = className;
  if (text !== undefined) created.textContent = text;
  return created;
}
const fill = (pattern: string, ...values: string[]) => values.reduce((text, value, index) => text.split(`{${index}}`).join(value), pattern);

// The toolbar: the tally, Cancel and Create (the review page's discs, REQ-RVW-022), drawn after the page.
const toolbar = element('div', 'tw-toolbar rv-toolbar');
toolbar.setAttribute('role', 'toolbar');
toolbar.setAttribute('aria-label', labels.title!);
const tally = element('span', 'tw-status rv-status');
const cancel = iconButton('close', '', labels.cancelTitle!, () => send({ kind: 'cancel' }));
const create = iconButton('play', '', labels.createTitle!, () => {
  if (create.getAttribute('aria-disabled') === 'true') {
    touched = true;
    render();
    return;
  }
  create.setAttribute('aria-disabled', 'true');
  send({ kind: 'create' });
});
cancel.classList.add('rv-disc', 'rv-disc-red');
create.classList.add('rv-disc', 'rv-disc-green', 'rv-primary');
cancel.setAttribute('aria-label', labels.cancelTitle!);
create.setAttribute('aria-label', labels.createTitle!);
const remove = element('button', 'wt-text', labels.remove);
remove.addEventListener('click', () => send({ kind: 'remove' }));
const openNew = element('button', 'wt-text wt-primary', labels.openNew);
openNew.addEventListener('click', () => send({ kind: 'open' }));

const page = element('main', 'rv-page wt-page');
document.body.append(page, toolbar);
// While Create runs (DESIGN §8.1's inline form, the review page's): the bar from 10 s, the running row's icon turning.
const waiting = new WaitingIndicator(page, labels.title, { inline: true });
waiting.attach(document.body);
document.addEventListener('keydown', (event) => {
  // The question over the page has the keyboard.
  if ((event.target as Element).closest('dialog')) return;
  if (event.key === 'Escape' && !event.defaultPrevented) send({ kind: 'cancel' });
  if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && result === null) {
    event.preventDefault();
    create.click();
  }
});
// A question that the host asks over this page (REQ-NTF-021).
questions((message) => send({ ...message }), page);
send({ type: 'questions-ready' });

// ---- (b) the form ----

let uid = 0;
function radio(name: string, checked: boolean, text: string, hint: string, onPick: () => void, ...after: HTMLElement[]): HTMLElement {
  const line = element('span', 'wt-opt');
  const input = element('input');
  input.type = 'radio';
  input.name = name;
  input.id = `wt-${++uid}`;
  input.checked = checked;
  input.addEventListener('change', () => { if (input.checked) onPick(); });
  const label = element('label', undefined, text);
  label.htmlFor = input.id;
  line.append(input, label, ...after);
  if (hint) line.append(element('span', 'wt-hint', hint));
  return line;
}
function select(values: readonly string[], value: string, label: string, onPick: (value: string) => void): HTMLSelectElement {
  const box = element('select', 'wt-field');
  box.setAttribute('aria-label', label);
  for (const each of values) box.append(new Option(each, each, false, each === value));
  box.addEventListener('change', () => onPick(box.value));
  return box;
}
function text(value: string, label: string, onInput: (value: string) => void, className = 'wt-field mono'): HTMLInputElement {
  const box = element('input', className);
  box.type = 'text';
  box.value = value;
  box.spellcheck = false;
  box.setAttribute('aria-label', label);
  box.addEventListener('input', () => onInput(box.value));
  return box;
}

function form(): HTMLElement {
  if (changing) return element('div');
  const list = element('dl', 'wt-form');
  const branch = element('dd');
  branch.append(
    radio('branch', state.existing, labels.existing!, '', () => { update({ existing: true }); render(); },
      select(branches, state.branch, labels.existing!, (value) => update({ branch: value }))),
    radio('branch', !state.existing, labels.new!, labels.newHint!, () => { update({ existing: false }); render(); },
      text(state.newBranch, labels.new!, (value) => update({ newBranch: value })),
      element('span', undefined, labels.from),
      select(branches, state.from, labels.from!, (value) => update({ from: value }))),
  );
  const path = element('dd');
  const line = element('span', 'wt-opt');
  const browse = element('button', 'wt-text', labels.browse);
  browse.title = labels.browseTitle!;
  browse.addEventListener('click', () => send({ kind: 'browse' }));
  line.append(text(state.path, labels.path!, (value) => {
    pathEdited = value !== '';
    update({ path: value });
  }, 'wt-field mono wide'), browse);
  path.append(line, element('span', 'wt-hint', labels.pathHint));
  const checkout = element('dd');
  const sparse = radio('checkout', state.sparse, labels.sparse!, labels.sparseHint!, () => { update({ sparse: true }); render(); });
  // Below git 2.35 sparse is not offered (REQ-BRN-064); the hint says why.
  if (labels.sparseOff) sparse.querySelector('input')!.disabled = true;
  checkout.append(
    sparse,
    radio('checkout', !state.sparse, labels.full!, labels.fullHint!, () => { update({ sparse: false }); render(); }),
  );
  list.append(element('dt', undefined, labels.branch), branch, element('dt', undefined, labels.path), path,
    element('dt', undefined, labels.checkout), checkout);
  return list;
}

// ---- (b) the folder tree ----

const open = new Set(tree.filter((top) => top.children.some((child) => child.nested !== undefined)).map((top) => top.path));
let focusPath = tree[0]?.path ?? '';
const checkedSet = () => new Set(state.checked);
const unkeptSet = () => new Set(state.unkept);
const ARIA: Record<Box, string> = { on: 'true', implied: 'true', part: 'mixed', off: 'false' };

function checkbox(box: Box): HTMLElement {
  const mark = element('span', `wt-cb ${box}`);
  const glyph = box === 'on' || box === 'implied' ? icon('check') : box === 'part' ? icon('dash') ?? document.createTextNode('–') : null;
  if (glyph) mark.append(glyph);
  return mark;
}

/** The rows a keyboard walks: the tops, and the children of the open ones. */
function visible(): { node: FolderNode; level: number; parent: string | null }[] {
  return tree.flatMap((top) => [{ node: top, level: 1, parent: null },
    ...(open.has(top.path) ? top.children.map((node) => ({ node, level: 2, parent: top.path })) : [])]);
}

function toggle(node: FolderNode): void {
  if (node.nested !== undefined) {
    // In the worktree already: Delete Worktree… removes a nested one, not this page.
    if (locked.has(node.path)) return;
    const unkept = unkeptSet();
    if (unkept.has(node.path)) unkept.delete(node.path);
    else unkept.add(node.path);
    update({ unkept: [...unkept] });
  } else if (state.sparse) update({ checked: [...toggleFolder(tree, checkedSet(), node.path)] });
  render();
}

function folders(): HTMLElement {
  const box = element('div', `wt-tree${state.sparse ? '' : ' off'}`);
  box.setAttribute('role', 'tree');
  box.setAttribute('aria-label', labels.treeLabel!);
  box.setAttribute('aria-multiselectable', 'true');
  const note = element('p', 'wt-tnote', labels.treeNote);
  const rows = visible();
  const checked = checkedSet();
  const unkept = unkeptSet();
  const items = rows.map(({ node, level }) => {
    const state_ = boxOf(node, checked, unkept);
    const item = element('div', `wt-node${node.nested ? ' repo' : ''}`);
    item.setAttribute('role', 'treeitem');
    item.setAttribute('aria-level', String(level));
    item.setAttribute('aria-checked', ARIA[state_]);
    item.dataset.path = node.path;
    item.tabIndex = node.path === focusPath ? 0 : -1;
    item.style.paddingLeft = `${8 + (level - 1) * 18}px`;
    if (!state.sparse && node.nested === undefined) item.setAttribute('aria-disabled', 'true');
    const twisty = element('span', 'wt-tw');
    if (node.children.length > 0) {
      item.setAttribute('aria-expanded', String(open.has(node.path)));
      const chevron = icon('caret');
      if (chevron) twisty.append(chevron);
      if (!open.has(node.path)) twisty.classList.add('closed');
      twisty.addEventListener('click', (event) => {
        event.stopPropagation();
        if (open.has(node.path)) open.delete(node.path); else open.add(node.path);
        render();
      });
    }
    const name = node.nested ? node.path.slice(node.path.lastIndexOf('/') + 1 || 0) : node.path.slice(node.path.lastIndexOf('/') + 1);
    item.append(twisty, checkbox(state_), element('span', 'wt-nm', `${name}/`));
    if (node.nested) {
      item.append(element('span', 'wt-badge', node.nested === 'submodule' ? labels.submodule : labels.nestedRepository),
        element('span', 'wt-what', state_ === 'off' ? labels.unchecked : locked.has(node.path) ? labels.present : node.nested === 'submodule' ? labels.submoduleWhat : labels.nestedWhat));
      if (locked.has(node.path)) item.setAttribute('aria-disabled', 'true');
    } else if (state_ === 'on' && level === 1 && node.children.length > 0 && !open.has(node.path)) {
      item.append(element('span', 'wt-what', labels.everything));
    } else if (state_ === 'implied') {
      const kept = node.children.filter((child) => child.nested !== undefined && !unkept.has(child.path)).map((child) => child.path);
      item.append(element('span', 'wt-what', fill(labels.neededFor!, kept.join(', '))));
    }
    item.addEventListener('click', () => {
      focusPath = node.path;
      toggle(node);
    });
    return item;
  });
  box.addEventListener('keydown', (event) => {
    const at = rows.findIndex((row) => row.node.path === focusPath);
    const row = rows[at];
    if (!row) return;
    let next = at;
    switch (event.key) {
      case 'ArrowDown': next = Math.min(rows.length - 1, at + 1); break;
      case 'ArrowUp': next = Math.max(0, at - 1); break;
      case 'Home': next = 0; break;
      case 'End': next = rows.length - 1; break;
      case 'ArrowRight':
        if (row.node.children.length > 0 && !open.has(row.node.path)) { open.add(row.node.path); render(); event.preventDefault(); return; }
        if (row.node.children.length > 0) next = at + 1;
        break;
      case 'ArrowLeft':
        if (row.node.children.length > 0 && open.has(row.node.path)) { open.delete(row.node.path); render(); event.preventDefault(); return; }
        if (row.parent !== null) next = rows.findIndex((each) => each.node.path === row.parent);
        break;
      case ' ':
        event.preventDefault();
        toggle(row.node);
        return;
      default: return;
    }
    event.preventDefault();
    focusPath = rows[next]!.node.path;
    render();
  });
  const legend = element('div', 'wt-legend');
  for (const [box_, text_] of [['on', labels.legendOn], ['part', labels.legendPart], ['implied', labels.legendImplied], ['off', labels.legendOff]] as const) {
    const each = element('span');
    each.append(checkbox(box_), document.createTextNode(text_!));
    legend.append(each);
  }
  box.append(note, ...items, legend);
  return box;
}

// ---- the code box (the review and switch pages') ----

function commands(): HTMLElement {
  const section = element('section', 'wt-commands');
  const heading = element('h2', 'rv-section', labels.commandsHeading);
  heading.append(' ', element('span', 'wt-count', `— ${labels.commandsNote}`));
  const box = element('div', 'rv-code');
  const pre = element('pre');
  for (const each of view.commands) {
    pre.append(element('span', 'wt-comment', `# ${each.comment}`));
    if (each.words.length === 0) continue;
    // One box per argument, plain spaces between them: the only places a line breaks.
    const line = element('span', 'cmd');
    line.append(element('span', 'rv-prompt', '$ '));
    const tokens = commandTokens(each.words);
    each.words.forEach((_word, index) => {
      if (index > 0) line.append(' ');
      const span = element('span', 'arg rv-word');
      span.dir = 'ltr';
      span.append(...tokens[index]!.map((run) => element('span', `rv-tk-${run.kind}`, run.text)));
      line.append(span);
    });
    pre.append(line);
  }
  const copy = iconButton('copy', '', labels.copy!, () => send({ kind: 'copy' }));
  copy.classList.add('rv-copy');
  box.append(pre, copy);
  // What Create changes outside the new folder.
  section.append(heading, box);
  if (labels.configNote) section.append(element('p', 'wt-hint wt-config', labels.configNote));
  return section;
}

// ---- (c) progress and result ----

const STATE_ICON = { done: 'check', run: 'sync', wait: 'circle', fail: 'close' } as const;
function progress(): HTMLElement[] {
  const shown = result!;
  const heading = element('h1', 'rv-title', shown.heading);
  heading.tabIndex = -1;
  const parts: HTMLElement[] = [heading];
  if (shown.banner.length > 0) {
    const banner = element('div', 'rv-banner rv-banner-stop');
    banner.setAttribute('role', 'alert');
    const mark = icon('stop');
    if (mark) { mark.classList.add('rv-banner-icon'); banner.append(mark); }
    const words = element('div');
    shown.banner.forEach((line, index) => {
      const paragraph = element('p');
      const target = index === 0 ? element('b') : paragraph;
      line.split('`').forEach((part, at) => target.append(at % 2 === 1 ? element('code', undefined, part) : document.createTextNode(part)));
      if (index === 0) paragraph.append(target);
      words.append(paragraph);
    });
    banner.append(words);
    parts.push(banner);
  }
  const list = element('ul', 'wt-repos');
  for (const row of shown.rows) {
    const item = element('li', `wt-${row.state}`);
    const glyph = icon(STATE_ICON[row.state]);
    const mark = element('span', 'wt-st');
    if (glyph) mark.append(glyph);
    const name = element('span', 'wt-nm');
    name.append(element('b', undefined, row.name));
    if (row.badge) name.append(element('span', 'wt-badge', row.badge));
    const res = element('span', 'wt-res');
    res.append(element('span', `rv-state rv-state-${row.state === 'run' ? 'running' : row.state === 'wait' ? 'waiting' : row.state === 'fail' ? 'failed' : 'done'}`, row.words));
    if (row.text) res.append(element('span', row.state === 'fail' ? 'wt-err' : 'wt-hint', row.text));
    if (row.state === 'fail') {
      // The whole of git's output is in the console; the row has its cause.
      const show = element('button', 'rv-link wt-console', labels.console);
      show.addEventListener('click', () => send({ kind: 'console', name: row.name }));
      res.append(show);
    }
    item.append(mark, name, res);
    list.append(item);
  }
  parts.push(list);
  return parts;
}

const title = element('h1', 'rv-title', labels.title);
title.tabIndex = -1;
const problem = element('p', 'wt-problem');
problem.setAttribute('role', 'status');
let formPart: HTMLElement | null = null;
let treePart: HTMLElement | null = null;
let commandsPart: HTMLElement | null = null;

/** The form is drawn once, so typing is never redrawn under the caret; the host's answers redraw the rest. */
function render(): void {
  if (result !== null) {
    tally.textContent = result.tally;
    toolbar.replaceChildren(tally, element('span', 'rv-spacer'), ...(result.finished ? (result.made ? [remove, openNew] : []) : [cancel]));
    page.replaceChildren(...progress());
    return;
  }
  tally.textContent = view.tally;
  problem.textContent = touched ? view.problem : '';
  if (view.problem) {
    create.setAttribute('aria-disabled', 'true');
    create.title = `${labels.createTitle}: ${view.problem}`;
  } else {
    create.removeAttribute('aria-disabled');
    create.title = labels.createTitle!;
  }
  if (toolbar.childElementCount === 0) toolbar.append(tally, element('span', 'rv-spacer'), cancel, create);
  if (formPart === null) {
    formPart = form();
    page.replaceChildren(title, element('p', 'rv-lead', labels.lead), formPart, problem);
  }
  const inTree = treePart?.contains(document.activeElement) ?? false;
  const nextTree = folders();
  if (treePart) treePart.replaceWith(nextTree); else page.append(nextTree);
  treePart = nextTree;
  const nextCommands = commands();
  if (commandsPart) commandsPart.replaceWith(nextCommands); else page.append(nextCommands);
  commandsPart = nextCommands;
  if (inTree) treePart.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]')?.focus();
  // The branch line not chosen is greyed; its fields stay usable, and picking one takes that line.
  const [existingLine, newLine] = formPart.querySelectorAll('dd:first-of-type > .wt-opt');
  existingLine?.classList.toggle('wt-off', !state.existing);
  newLine?.classList.toggle('wt-off', state.existing);
  const path = formPart.querySelector<HTMLInputElement>('.wt-field.wide');
  if (path && path.value !== state.path) path.value = state.path;
}

window.addEventListener('message', (event: MessageEvent<{ kind: string; view?: View; result?: Result; base?: string }>) => {
  const message = event.data;
  if (message.kind === 'path' && typeof message.base === 'string' && result === null) {
    // Browse…: the folder chosen is kept, and the name still follows the branch until Path is typed in.
    base = message.base;
    pathEdited = false;
    update({});
    render();
  } else if (message.kind === 'view' && message.view && result === null) {
    const before = view.tally;
    view = message.view;
    render();
    if (view.tally !== before) announce(view.tally, true);
  } else if (message.kind === 'progress' && message.result) {
    const first = result === null;
    result = message.result;
    if (result.finished) waiting.stop();
    else if (first) waiting.start('create');
    render();
    if (!result.finished) waiting.say(result.tally);
    if (first) page.querySelector<HTMLElement>('.rv-title')?.focus();
    announce(result.tally, true);
  }
});

render();
page.querySelector<HTMLElement>('.rv-title')?.focus();
