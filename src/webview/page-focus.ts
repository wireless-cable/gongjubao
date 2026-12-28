import type { PageFocus } from '../core/page-focus';
import { isTextField } from './select-all';

/**
 * Tell the host when this page has the keyboard focus, for the view's keys (REQ-CMD-031); now, and at each change.
 * Not while a text field has it: a key such as Left or Ctrl+C is the field's then, not the view's. Nor while a question is
 * open over the page.
 */
export function reportFocus(post: (message: PageFocus) => void): void {
  let last: boolean | undefined;
  const say = (focused: boolean) => {
    if (focused !== last) post({ type: 'pageFocus', focused });
    last = focused;
  };
  const now = () => say(document.hasFocus() && !isTextField(document.activeElement) && document.querySelector('dialog[open]') === null);
  window.addEventListener('focus', now);
  document.addEventListener('focusin', now);
  document.addEventListener('focusout', now);
  window.addEventListener('blur', () => say(false));
  now();
}

/**
 * Gives the focus back to the element that had it when the page gets it with no element focused. VS Code takes the focus out
 * of the page and puts it back each time the host reveals the tab, also a tab that has the focus, and the browser then
 * forgets the element. That can end after everything that the page does itself, such as the end of a question.
 */
export function keepFocus(): void {
  let last: HTMLElement | undefined;
  document.addEventListener('focusin', ({ target }) => {
    if (target instanceof HTMLElement && target.closest('dialog') === null) last = target;
  });
  window.addEventListener('focus', () => {
    // An open question takes the focus itself.
    if (document.activeElement === document.body && document.querySelector('dialog[open]') === null) last?.focus({ preventScroll: true });
  });
}
