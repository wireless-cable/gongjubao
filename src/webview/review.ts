/**
 * Review mode's page: what a git command will do, before it runs.
 *
 * Built from `PlanView`, text only, every string through `textContent` (the rebase editor's rule);
 * the page answers with the plan id and the load's nonce, and the host and the executor check the
 * rest (`core/review/protocol.ts`, `core/review/plan.ts`). Mockups: docs/design/mockups/review-single.html
 * and review-multi.html.
 *
 * Keys: the title has focus first, so a stray Enter confirms nothing; Escape is
 * Cancel; Ctrl+Enter (⌘+Enter on macOS) is Continue.
 */

import { STDIN_SHOWN, type DryRunView, type FromReviewPage, type PlanView, type StepView, type ToReviewPage, type Decision, type ReviewLabels } from '../core/review/protocol';
import { commandTokens, fileRow, FILES_OPEN_UP_TO } from '../core/review/page';
import { icon, iconButton } from './icons';
import { renderDryRun, step as runStep } from './review-result';
import { WaitingIndicator, announce } from './waiting';
import { guardSelection } from './selection';

// The selected text's colour, when the theme's own would not read.
guardSelection();


interface VsCodeApi { postMessage(message: FromReviewPage): void }
declare function acquireVsCodeApi(): VsCodeApi;
const vscode = acquireVsCodeApi();

const payload = JSON.parse(document.getElementById('review-data')?.textContent ?? '{}') as { view: PlanView; labels: ReviewLabels };
let view = payload.view;
const labels = payload.labels;
const fill = (pattern: string, ...values: (string | number)[]): string =>
  values.reduce<string>((text, value, index) => text.split(`{${index}}`).join(String(value)), pattern);

/** An escape the host wrote for an invisible character (`visible`, core/review/view.ts). */
const ESCAPE = /(⟨U\+[0-9A-F]{4,6}⟩)/;

/** Text nodes only; each escape in its own span, drawn in the editor font. */
function setText(target: HTMLElement, text: string): void {
  target.replaceChildren(...text.split(ESCAPE).filter(Boolean).map((part) => {
    if (!ESCAPE.test(part)) return document.createTextNode(part);
    const escape = document.createElement('span');
    escape.className = 'rv-escape';
    escape.textContent = part;
    return escape;
  }));
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const created = document.createElement(tag);
  if (className) created.className = className;
  if (text !== undefined) setText(created, text);
  return created;
}

/** A decision is with the host: until its next view, the page answers no other but Cancel. */
let decided = false;
/** The dry run on the page, once Dry Run was chosen; its view carries the decision nonce. */
let dry: DryRunView | null = null;
function decide(decision: Decision): void {
  if (decided && decision !== 'cancel') return;
  decided = true;
  vscode.postMessage({ kind: 'decide', planId: view.planId, nonce: dry?.nonce ?? view.nonce, decision });
  // The page changes on the click, before the host has done anything; Apply on your
  // repository cannot be stopped, so its Cancel goes off too.
  if (decision !== 'cancel' && decision !== 'close') {
    working(!(dry?.can.apply === true && decision === 'continue'));
    waiting.say(labels.working);
  }
}

// The toolbar: Dry Run at the left (hidden until the sandbox lands, and for a remote-changing plan),
// the status, Cancel and Continue at the right. It comes after the page in the document and is drawn
// on top (review.css), so from the focused title neither Tab nor Shift+Tab reaches Continue in one
// step: Shift+Tab then Enter must not approve.
const toolbar = element('div', 'tw-toolbar rv-toolbar');
toolbar.setAttribute('role', 'toolbar');
const dryRun = iconButton('beaker', labels.dryRun, labels.dryRunTitle, () => decide('dryRun'));
const spacer = element('span', 'rv-spacer');
// DESIGN §8.1: drawn, not live; its changes are read out through the page's one region (`announce`).
const status = element('span', 'tw-status rv-status');
const cancel = iconButton('close', labels.cancel, labels.cancelTitle, () => decide('cancel'));
const proceed = iconButton('play', labels.continue, labels.continueTitle, () => decide('continue'));
proceed.classList.add('rv-primary');
// REQ-RVW-022: the three decisions' icons as 20 px discs in their own theme colours, labels kept.
dryRun.classList.add('rv-disc', 'rv-disc-blue');
cancel.classList.add('rv-disc', 'rv-disc-red');
proceed.classList.add('rv-disc', 'rv-disc-green');
const separator = element('span', 'rv-sep');
separator.setAttribute('aria-hidden', 'true');
// The dry run's and Apply's buttons, shown by the dry run's view instead of Dry Run and Continue.
const copyDebug = iconButton('copy', labels.copyDebug, labels.copyDebug, () => vscode.postMessage({ kind: 'tool', planId: view.planId, tool: 'copyDebug' }));
const showConsole = iconButton('log', labels.console, labels.console, () => vscode.postMessage({ kind: 'tool', planId: view.planId, tool: 'console' }));
const apply = iconButton('check', labels.apply, labels.applyTitle, () => decide('continue'));
const resume = iconButton('play', labels.resume, labels.resumeTitle, () => decide('resume'));
const close = iconButton('close', labels.close, labels.closeTitle, () => decide('close'));
const again = iconButton('play', labels.again, labels.againTitle, () => decide('again'));
// REQ-CMT-095: Resume runs a commit's hooks; Continue waits for them, and stays off when one failed.
const runHooks = iconButton('play', labels.runHooks, labels.runHooksTitle, () => decide('runHooks'));
runHooks.classList.add('rv-disc', 'rv-disc-green');
for (const button of [copyDebug, showConsole, apply, resume, close, again, runHooks]) button.hidden = true;
toolbar.append(dryRun, copyDebug, showConsole, spacer, status, separator, cancel, runHooks, proceed, apply, resume, again, close);

const page = element('main', 'rv-page');
// DESIGN.md §8, Loading: the shared indicator, under the toolbar (review.css), the page `aria-busy`.
const waiting = new WaitingIndicator(page, labels.working, { inline: true });
document.body.append(page, toolbar);
waiting.attach(document.body);

/** The buttons that ask the host to work; each goes off while it works. */
const decisions = [dryRun, proceed, apply, resume, again, close, runHooks];
let waitingNow = false;
/**
 * Off, its tooltip naming why (DESIGN.md §8, Disabled); `release` gives the tooltip back.
 * `aria-disabled`, not `disabled`: the button Enter pressed keeps focus;
 * the toolbar drops its clicks (below).
 */
function hold(button: HTMLButtonElement, why: string): void {
  button.dataset.title ??= button.title;
  button.title = why;
  button.setAttribute('aria-disabled', 'true');
}
function release(): void {
  for (const button of [...decisions, cancel]) {
    button.removeAttribute('aria-disabled');
    if (button.dataset.title !== undefined) button.title = button.dataset.title;
    delete button.dataset.title;
  }
}
toolbar.addEventListener('click', (event) => {
  if ((event.target as Element).closest('[aria-disabled="true"]')) event.stopImmediatePropagation();
}, true);
/** The host works: every decision off, Cancel too unless it stops the work, and the wait shown (its label says what). */
function working(stoppable: boolean): void {
  for (const button of decisions) hold(button, labels.workingTitle);
  if (!stoppable) hold(cancel, labels.applyRuns);
  if (!waitingNow) waiting.start(view.planId);
  waitingNow = true;
}
function idle(): void {
  release();
  waiting.stop();
  waitingNow = false;
}

/** A fact's items, each in its own left-to-right isolate, comma-separated. */
function fact(list: HTMLElement, term: string, items: readonly string[], more = ''): void {
  if (items.length === 0) return;
  const value = element('dd');
  items.forEach((item, index) => {
    if (index > 0) value.append(document.createTextNode(', '));
    const span = element('span', 'rv-item', item);
    span.dir = 'ltr';
    value.append(span);
  });
  if (more) value.append(document.createTextNode(` ${more}`));
  list.append(element('dt', undefined, term), value);
}

/**
 * REQ-RVW-024 (docs/design/mockups/review-files.html): the plan's files, one per row, each a link to its
 * diff; more than five start folded behind their count, a button that unfolds them.
 */
function files(list: HTMLElement, paths: readonly string[], more: number): void {
  if (paths.length === 0) return;
  const value = element('dd');
  const rows = element('ul', 'rv-flist');
  paths.forEach((path, index) => {
    const { name, dir } = fileRow(path);
    const open = element('button', 'rv-file');
    open.title = fill(labels.openDiff, path);
    const glyph = icon('open');
    if (glyph) open.append(glyph);
    const label = element('span', 'rv-name', name);
    label.dir = 'ltr';
    open.append(label);
    if (dir) {
      const folder = element('span', 'rv-dir', dir);
      folder.dir = 'ltr';
      open.append(folder);
    }
    open.addEventListener('click', () => vscode.postMessage({ kind: 'openFile', planId: view.planId, index }));
    const row = element('li');
    row.append(open);
    rows.append(row);
  });
  if (more > 0) rows.append(element('li', 'rv-more', fill(labels.moreFiles, more)));
  if (paths.length + more > FILES_OPEN_UP_TO) {
    const fold = iconButton('caret', fill(labels.fileCount, paths.length + more), fill(labels.fileCount, paths.length + more), () => {
      const open = fold.getAttribute('aria-expanded') !== 'true';
      fold.setAttribute('aria-expanded', String(open));
      rows.hidden = !open;
    });
    fold.classList.add('rv-fold');
    fold.setAttribute('aria-expanded', 'false');
    rows.hidden = true;
    rows.classList.add('rv-under');
    value.append(fold);
  }
  value.append(rows);
  list.append(element('dt', undefined, labels.files), value);
}

/** The command line, each word in its own left-to-right isolate, so no word reorders the others. */
function code(words: readonly string[], copyLabel: string, onCopy: (() => void) | null, placeholders: readonly number[] = []): HTMLElement {
  const box = element('div', 'rv-code');
  const pre = element('pre');
  pre.append(element('span', 'rv-prompt', '$ '));
  // REQ-RVW-023: each word's runs coloured by what they are; the characters are the word's own.
  const tokens = commandTokens(words);
  words.forEach((word, index) => {
    if (index > 0) pre.append(document.createTextNode(' '));
    const span = element('span', placeholders.includes(index) ? 'rv-word rv-placeholder' : 'rv-word');
    span.dir = 'ltr';
    if (placeholders.includes(index)) setText(span, word);
    else span.append(...tokens[index]!.map((run) => element('span', `rv-tk-${run.kind}`, run.text)));
    pre.append(span);
  });
  box.append(pre);
  // A display-only step has no Copy: its placeholder would paste a command that fails.
  if (onCopy) {
    const copy = iconButton('copy', '', copyLabel, onCopy);
    copy.classList.add('rv-copy');
    box.append(copy);
  }
  return box;
}

function step(each: StepView, index: number, recovery: boolean): HTMLElement {
  const item = element('li', 'rv-step');
  const head = element('div', 'rv-step-head');
  const id = `${recovery ? 'r' : 's'}${index + 1}`;
  const title = element('h3', undefined, each.title ?? fill(labels.step, index + 1));
  title.id = id;
  item.setAttribute('aria-labelledby', id);
  head.append(element('span', 'rv-num', String(index + 1)), title);
  const effects = element('span', 'rv-effects');
  if (each.network) effects.append(element('span', 'rv-effect', labels.network));
  if (each.tolerateFailure) effects.append(element('span', 'rv-effect', labels.tolerated));
  head.append(effects);
  item.append(head);
  item.append(code(each.words, fill(labels.copyStep, index + 1),
    each.displayOnly ? null : () => vscode.postMessage({ kind: 'copy', planId: view.planId, step: recovery ? view.steps.length + index : index }),
    each.placeholders ?? []));
  if (each.env.length > 0) {
    const env = element('p', 'rv-desc rv-kbd', `${labels.environment} `);
    each.env.forEach((pair, index) => {
      if (index > 0) env.append(document.createTextNode(' '));
      const span = element('span', 'rv-item', pair);
      span.dir = 'ltr';
      env.append(span);
    });
    item.append(env);
  }
  if (each.stdin) {
    const input = element('details', 'rv-output');
    input.append(element('summary', undefined, fill(labels.input, each.stdin.bytes, each.stdin.sha256)));
    const pre = element('pre', 'rv-input', each.stdin.text);
    input.append(pre);
    if (each.stdin.truncated) input.append(element('p', 'rv-kbd', fill(labels.truncated, STDIN_SHOWN)));
    item.append(input);
  }
  for (const followup of each.followups) {
    const note = element('div', 'rv-note', followup);
    note.setAttribute('role', 'note');
    item.append(note);
  }
  return item;
}

/** The plan the title last took focus for: a re-post of the same plan (notes, a fresh nonce) leaves focus where the user put it. */
let focusedFor = '';

/** `answered`: the host's answer to the page's own decision, so the title takes focus from the pressed button. */
function render(answered = false): void {
  // The plan again (Review Again after the repository moved): the dry run's buttons go.
  dry = null;
  for (const button of [copyDebug, showConsole, apply, resume, close, again, runHooks]) button.hidden = true;
  proceed.hidden = false;
  cancel.hidden = false;
  cancel.title = labels.cancelTitle;
  idle();
  toolbar.setAttribute('aria-label', fill(labels.toolbar, view.title));
  dryRun.hidden = !view.dryRun;
  status.textContent = labels.status;
  announce(labels.status, true);
  page.replaceChildren();
  const heading = element('h1', 'rv-title', view.title);
  heading.tabIndex = -1;
  page.append(heading);
  if (view.batch) page.append(element('p', 'rv-kbd', view.batch));
  page.append(element('p', 'rv-lead', view.what));
  if (view.how) page.append(element('p', 'rv-lead', view.how));
  for (const text of view.notes) {
    const note = element('div', 'rv-note', text);
    note.setAttribute('role', 'alert');
    page.append(note);
  }

  const facts = element('dl', 'rv-facts');
  fact(facts, labels.repository, [view.repository]);
  fact(facts, labels.remote, view.remote ? [view.remote] : []);
  files(facts, view.files, view.moreFiles);
  fact(facts, labels.refs, view.refs);
  fact(facts, labels.hooks, view.hooks);
  fact(facts, labels.outside, view.outside);
  page.append(facts);

  if (view.links.length > 0) {
    const links = element('ul', 'rv-links');
    links.setAttribute('aria-label', labels.help);
    view.links.forEach((label, index) => {
      const link = element('button', 'rv-link', label);
      link.addEventListener('click', () => vscode.postMessage({ kind: 'openLink', planId: view.planId, index }));
      const item = element('li');
      item.append(link);
      links.append(item);
    });
    page.append(links);
  }

  if (view.gate) renderGate(view.gate);

  page.append(element('h2', 'rv-section', labels.steps));
  const steps = element('ol', 'rv-steps');
  view.steps.forEach((each, index) => steps.append(step(each, index, false)));
  page.append(steps);
  if (view.recovery.length > 0) {
    page.append(element('h2', 'rv-section', labels.recovery));
    const recovery = element('ol', 'rv-steps');
    view.recovery.forEach((each, index) => recovery.append(step(each, index, true)));
    page.append(recovery);
  }

  page.append(element('h2', 'rv-section', labels.expected));
  const end = element('div', 'rv-end');
  end.append(element('p', undefined, view.result ?? labels.generic));
  page.append(end);
  // Also when nothing on the page has focus: a page loaded again after being hidden cannot focus its
  // title at load, and does on the host's re-post of the view (measured: E2E-RVW-006).
  if (answered || focusedFor !== view.planId || document.activeElement === document.body || document.activeElement === null) {
    focusedFor = view.planId;
    heading.focus();
  }
}

/** REQ-CMT-095: the hooks' section, and Resume and Continue by the hooks' state. */
function renderGate(gate: NonNullable<PlanView['gate']>): void {
  runHooks.hidden = gate.state !== 'pending' && gate.state !== 'running';
  proceed.classList.toggle('rv-primary', gate.state === 'passed');
  runHooks.classList.toggle('rv-primary', gate.state === 'pending');
  if (gate.state === 'running') {
    // The hooks cannot be stopped part-way: Cancel waits for them too.
    working(false);
    waiting.say(labels.working);
  } else if (gate.state === 'pending') hold(proceed, labels.gateWaits);
  else if (gate.state === 'failed') hold(proceed, labels.gateBlocked);
  page.append(element('h2', 'rv-section', labels.gateHeading));
  const said = gate.state === 'passed' ? labels.gatePassed : gate.state === 'failed' ? labels.gateFailed : fill(labels.gatePending, gate.names.join(', '));
  // The dry run's result banners (review.css): green edge for passed, the error colours for failed.
  const sentence = element('div', gate.state === 'failed' ? 'rv-banner rv-banner-stop rv-gate-failed' : gate.state === 'passed' ? 'rv-banner rv-banner-ok rv-gate-passed' : 'rv-lead rv-gate-pending', said);
  if (gate.state === 'passed' || gate.state === 'failed') sentence.setAttribute('role', 'alert');
  page.append(sentence);
  if (gate.hooks.length > 0) {
    const runs = element('ol', 'rv-steps rv-gate');
    gate.hooks.forEach((each, index) => runs.append(runStep(element, labels, each, index)));
    page.append(runs);
  }
  if (gate.changed.length > 0) {
    const changed = element('dl', 'rv-facts');
    fact(changed, labels.gateChanged, gate.changed);
    page.append(changed);
  }
  if (gate.message !== null) {
    const box = element('details', 'rv-output');
    box.open = true;
    box.append(element('summary', undefined, labels.gateMessage));
    box.append(element('pre', 'rv-input', gate.message));
    page.append(box);
  }
}

/** The dry run's view: the toolbar's buttons by what may be chosen now, the page by `renderDryRun`. */
function renderDry(next: DryRunView): void {
  const phaseChanged = dry?.phase !== next.phase;
  dry = next;
  const answered = decided;
  decided = false;
  release();
  toolbar.setAttribute('aria-label', next.title);
  status.textContent = next.status;
  announce(next.status, true);
  dryRun.hidden = true;
  proceed.hidden = true;
  cancel.hidden = next.can.close;
  cancel.title = labels.stopTitle;
  // Apply stays in its place while the dry run runs or waits on a conflict, off (below).
  apply.hidden = !['running', 'stopped', 'done', 'applying'].includes(next.phase);
  apply.title = labels.applyTitle;
  resume.hidden = !next.can.resume;
  again.hidden = !next.can.again;
  close.hidden = !next.can.close;
  copyDebug.hidden = next.debug === null;
  showConsole.hidden = !next.can.close;
  for (const [button, primary] of [[apply, next.can.apply], [resume, next.can.resume], [again, next.can.again], [close, next.can.close]] as const) button.classList.toggle('rv-primary', primary);
  // The dry run and Apply run between these views: the page stays busy (Cancel stops a dry run only).
  if (next.phase === 'running' || next.phase === 'applying') {
    working(next.phase === 'running');
    waiting.say(labels.working);
  }
  else idle();
  // Off, its tooltip saying why: `aria-disabled`, so it stays in the Tab order and the toolbar drops its
  // clicks (DESIGN §8.1). After `idle`, whose `release` would give it back; while the page works,
  // `working` has already held it with its own reason.
  if (!next.can.apply && apply.getAttribute('aria-disabled') !== 'true') hold(apply, labels.applyWait);
  const heading = renderDryRun(page, next, labels, element, (message) => vscode.postMessage(message));
  // The title takes focus when the phase changes, so a screen reader hears the new state first.
  if (answered || phaseChanged || document.activeElement === document.body || document.activeElement === null) heading.focus();
}

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault();
    decide(dry?.can.close ? 'close' : 'cancel');
  } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    if (!dry && view.gate?.state === 'pending') decide('runHooks');
    else if (!dry && view.gate && view.gate.state !== 'passed') return;
    else if (!dry) decide('continue');
    else if (dry.can.apply) decide('continue');
    else if (dry.can.resume) decide('resume');
    else if (dry.can.again) decide('again');
  }
});

window.addEventListener('message', (event: MessageEvent<ToReviewPage>) => {
  const message = event.data;
  if (typeof message !== 'object' || message === null) return;
  if (message.kind === 'plan' && message.view.planId === view.planId) {
    view = message.view;
    const answered = decided;
    decided = false;
    render(answered);
  } else if (message.kind === 'dryRun' && message.view.planId === view.planId) {
    renderDry(message.view);
  } else if (message.kind === 'status' && message.planId === view.planId) {
    // The copy's count changes every second on screen and is read out at most every 5 s (`announce`).
    // In the waiting indicator, which already says the page is working.
    waiting.say(message.text);
  }
});

render();
vscode.postMessage({ kind: 'ready' });
