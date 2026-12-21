/**
 * Which of the extension's view pages has the keyboard focus (REQ-CMD-031).
 *
 * VS Code does not set `focusedView` to a webview view while the focus is inside its page: the page is a frame that is
 * drawn over the side bar or the panel, not in the view's own element. So each page says when it gets and loses the
 * focus, and the keys of the view name `gongjubao.focusedPage` beside `focusedView`.
 *
 * Pure: the page sends the message, the host keeps the context key.
 */

export interface PageFocus {
  readonly type: 'pageFocus';
  readonly focused: boolean;
}

/** Whether a message from a page is the one above, exactly. */
export function isPageFocus(raw: unknown): raw is PageFocus {
  return typeof raw === 'object' && raw !== null
    && (raw as PageFocus).type === 'pageFocus' && typeof (raw as PageFocus).focused === 'boolean';
}

/**
 * The view whose page has the focus after `view` said `focused`, '' for none. A page that loses the focus clears only
 * its own: from one page to the other, the second's focus can arrive before the first's blur. A page that is not
 * `shown` (hidden or closed) has no focus, whatever a late message says.
 */
export function focusedAfter(current: string, view: string, focused: boolean, shown: boolean): string {
  if (focused && shown) return view;
  return current === view ? '' : current;
}
