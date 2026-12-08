/**
 * Review mode's page, the dry run and its Apply: drawn from `DryRunView`, text only,
 * through the page's `element` (every string `textContent`, an invisible character's escape in its
 * own span), each path and command word in its own left-to-right isolate. Mockups:
 * docs/design/mockups/review-running.html and review-result.html.
 */

import type { DryRunView, FromReviewPage, ReviewLabels, RunStepView } from '../core/review/protocol';
import { icon, iconButton } from './icons';

type Element = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string) => HTMLElementTagNameMap[K];

/** A path or a word, isolated left to right. */
function isolated(element: Element, className: string, text: string): HTMLElement {
  const span = element('span', className, text);
  span.dir = 'ltr';
  return span;
}

function command(element: Element, words: readonly string[]): HTMLElement {
  const box = element('div', 'rv-code');
  const pre = element('pre');
  pre.append(element('span', 'rv-prompt', '$ '));
  words.forEach((word, index) => {
    if (index > 0) pre.append(document.createTextNode(' '));
    pre.append(isolated(element, 'rv-word', word));
  });
  box.append(pre);
  return box;
}

const ICON: Record<RunStepView['state'], string> = {
  waiting: 'circle', running: 'sync', done: 'check', failed: 'stop', conflict: 'stop', skipped: 'skip', refused: 'stop',
};

export function step(element: Element, labels: ReviewLabels, each: RunStepView, index: number): HTMLElement {
  const item = element('li', `rv-step rv-run-${each.state}`);
  const id = `d${index + 1}`;
  item.setAttribute('aria-labelledby', id);
  if (each.state === 'running' || each.state === 'conflict') item.setAttribute('aria-current', 'step');
  const head = element('div', 'rv-step-head');
  const title = element('h3', undefined, each.title ?? labels.step.split('{0}').join(String(index + 1)));
  title.id = id;
  const state = element('span', `rv-state rv-state-${each.state}`);
  const glyph = icon(ICON[each.state]);
  if (glyph) state.append(glyph);
  state.append(element('span', undefined, ` ${labels.states[each.state]}`));
  if (each.detail) state.append(element('span', 'rv-time', ` ${each.detail}`));
  const effects = element('span', 'rv-effects');
  effects.append(state);
  head.append(element('span', 'rv-num', String(index + 1)), title, effects);
  item.append(head, command(element, each.words));
  if (each.output) {
    const output = element('details', 'rv-output');
    output.append(element('summary', undefined, labels.output));
    const code = element('div', 'rv-code');
    code.append(element('pre', undefined, each.output));
    output.append(code);
    item.append(output);
  }
  return item;
}

/** A list of paths with their actions (open in the copy, diff with yours). */
function files(element: Element, label: string, rows: readonly { status: string; path: string }[], actions: readonly { label: string; glyph: string; act: (index: number) => void; when?: (index: number) => boolean }[]): HTMLElement {
  const list = element('ul', 'rv-files');
  list.setAttribute('aria-label', label);
  rows.forEach((row, index) => {
    const item = element('li');
    item.append(element('span', 'rv-st', row.status), isolated(element, 'rv-path', row.path));
    const acts = element('span', 'rv-acts');
    for (const action of actions) {
      if (action.when && !action.when(index)) continue;
      const button = element('button', 'rv-link', action.label);
      const drawn = icon(action.glyph);
      if (drawn) button.prepend(drawn);
      button.addEventListener('click', () => action.act(index));
      acts.append(button);
    }
    item.append(acts);
    list.append(item);
  });
  return list;
}

/** The dry run or Apply, drawn into `page`. */
export function renderDryRun(page: HTMLElement, view: DryRunView, labels: ReviewLabels, element: Element, post: (message: FromReviewPage) => void): HTMLElement {
  page.replaceChildren();
  page.setAttribute('aria-busy', String(view.phase === 'running' || view.phase === 'applying'));
  const heading = element('h1', 'rv-title', view.title);
  heading.tabIndex = -1;
  page.append(heading);

  const banner = element('div', `rv-banner rv-banner-${view.tone}`);
  banner.setAttribute('role', view.tone === 'stop' ? 'alert' : 'status');
  // The tone said by an icon too, so high contrast tells stop from done.
  const mark = icon(view.tone === 'stop' ? 'stop' : view.tone === 'ok' ? 'check' : 'beaker');
  if (mark) {
    mark.classList.add('rv-banner-icon');
    banner.append(mark);
  }
  const text = element('div');
  view.banner.forEach((line, index) => {
    const paragraph = element('p', undefined, index === 0 ? undefined : line);
    if (index === 0) paragraph.append(element('b', undefined, line));
    text.append(paragraph);
    // While it runs, where the copy is: plain, in the editor font, isolated left to right.
    if (index === 0 && view.copy && view.phase === 'running') {
      const where = element('p', 'rv-kbd');
      where.append(isolated(element, 'rv-path', view.copy));
      text.append(where);
    }
  });
  if (view.copy) {
    const links = element('ul', 'rv-links');
    links.setAttribute('aria-label', labels.theCopy);
    for (const [action, label, glyph] of [['window', labels.openWindow, 'window'], ['reveal', labels.reveal, 'folder'], ['path', labels.copyPath, 'copy']] as const) {
      const button = element('button', 'rv-link', label);
      const drawn = icon(glyph);
      if (drawn) button.prepend(drawn);
      button.addEventListener('click', () => post({ kind: 'theCopy', planId: view.planId, action }));
      const item = element('li');
      item.append(button);
      links.append(item);
    }
    text.append(links, element('p', 'rv-kbd', view.isolation));
  }
  banner.append(text);
  page.append(banner);

  const steps = element('ol', 'rv-steps');
  view.steps.forEach((each, index) => steps.append(step(element, labels, each, index)));
  page.append(steps);

  if (view.conflicts.length > 0) {
    page.append(element('h2', 'rv-section', labels.conflicts));
    page.append(files(element, labels.conflicts, view.conflicts.map((each) => ({ status: each.resolved ? '✓' : '!', path: each.path })), [
      { label: labels.open, glyph: 'open', act: (index) => post({ kind: 'file', planId: view.planId, nonce: view.nonce, list: 'conflicts', index, action: 'open' }) },
      {
        label: labels.resolved, glyph: 'check', when: (index) => view.conflicts[index]?.resolved !== true,
        act: (index) => post({ kind: 'file', planId: view.planId, nonce: view.nonce, list: 'conflicts', index, action: 'resolve' }),
      },
    ]));
  }
  if (view.files.length > 0) {
    page.append(element('h2', 'rv-section', labels.changed));
    page.append(files(element, labels.changed, view.files, [
      { label: labels.open, glyph: 'open', act: (index) => post({ kind: 'file', planId: view.planId, nonce: view.nonce, list: 'files', index, action: 'open' }) },
      { label: labels.diff, glyph: 'diff', act: (index) => post({ kind: 'file', planId: view.planId, nonce: view.nonce, list: 'files', index, action: 'diff' }) },
    ]));
  }
  if (view.alsoRuns) {
    page.append(element('h2', 'rv-section', labels.alsoRuns));
    const also = element('ul', 'rv-also');
    also.setAttribute('aria-label', labels.alsoRuns);
    for (const words of view.alsoRuns.steps) {
      const item = element('li');
      item.append(command(element, words));
      also.append(item);
    }
    for (const write of view.alsoRuns.files) also.append(element('li', 'rv-write', write));
    page.append(also);
  }
  if (view.differences.length > 0) {
    page.append(element('h2', 'rv-section', labels.differs));
    const list = element('ul', 'rv-diffs');
    view.differences.forEach((each, index) => {
      // The sentence in the UI font; each piece of git data in the editor font, isolated left to right.
      const item = element('li');
      for (const part of each.parts) item.append(part.data ? isolated(element, 'rv-path', part.text) : document.createTextNode(part.text));
      if (each.diff) {
        const button = element('button', 'rv-link', labels.diffDryRun);
        const drawn = icon('diff');
        if (drawn) button.prepend(drawn);
        button.addEventListener('click', () => post({ kind: 'file', planId: view.planId, nonce: view.nonce, list: 'differences', index, action: 'diff' }));
        item.append(document.createTextNode(' '), button);
      }
      list.append(item);
    });
    page.append(list);
  }
  if (view.debug) {
    page.append(element('h2', 'rv-section', labels.debug));
    const box = element('div', 'rv-code');
    box.append(element('pre', undefined, view.debug));
    const copy = iconButton('copy', '', labels.copyDebug, () => post({ kind: 'tool', planId: view.planId, tool: 'copyDebug' }));
    copy.classList.add('rv-copy');
    box.append(copy);
    page.append(box);
  }
  return heading;
}
