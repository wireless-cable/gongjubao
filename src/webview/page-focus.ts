import type { PageFocus } from '../core/page-focus';
import { isTextField } from './select-all';

/**
 * Tell the host when this page has the keyboard focus, for the view's keys (REQ-CMD-031); now, and at each change.
 * Not while a text field has it: a key such as Left or Ctrl+C is the field's then, not the view's.
 */
export function reportFocus(post: (message: PageFocus) => void): void {
  let last: boolean | undefined;
  const say = (focused: boolean) => {
    if (focused !== last) post({ type: 'pageFocus', focused });
    last = focused;
  };
  const now = () => say(document.hasFocus() && !isTextField(document.activeElement));
  window.addEventListener('focus', now);
  document.addEventListener('focusin', now);
  document.addEventListener('focusout', now);
  window.addEventListener('blur', () => say(false));
  now();
}
