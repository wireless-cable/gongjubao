/**
 * Selected text that reads in every theme (REQ-A11Y-005).
 *
 * `selection.css` paints a selection in the theme's editor.selectionBackground, and the selected
 * text in `--ij-selection-foreground` when it is set. This sets it: the theme's
 * editor.selectionForeground when it has one; otherwise, when editor.foreground on the selection
 * (composited over editor.background) is under 3:1, black or white, whichever reads better;
 * otherwise nothing, and the syntax colours stay.
 * Run at load and on every theme change.
 */

import { parseColour as parse, over, ratio, textOn } from '../core/theme/contrast';

export interface SelectionColours {
  readonly background: string;
  readonly foreground: string;
  readonly selectionBackground: string;
  readonly selectionForeground: string;
}

/** The selected text's colour, or null to leave the text its own colours. */
export function selectedTextColour(theme: SelectionColours): string | null {
  if (theme.selectionForeground.trim()) return theme.selectionForeground.trim();
  const selection = parse(theme.selectionBackground);
  const page = parse(theme.background);
  const text = parse(theme.foreground);
  if (!selection || !page || !text) return null;
  const behind = over(selection, over(page, [0, 0, 0, 1]));
  if (ratio(text, behind) >= 3) return null;
  return textOn(`rgb(${behind.slice(0, 3).join(', ')})`);
}

/**
 * Sets or clears `--ij-selection-foreground` on :root from the theme's variables, now and on every theme change.
 * `also` runs beside it with the same reader, for a page's own theme-derived property (the Log's HEAD chip).
 */
export function guardSelection(also?: (themeColour: (name: string) => string) => void): void {
  const root = document.documentElement;
  const apply = () => {
    const style = getComputedStyle(root);
    const themeColour = (name: string) => style.getPropertyValue(`--vscode-${name}`);
    const colour = selectedTextColour({
      background: themeColour('editor-background'),
      foreground: themeColour('editor-foreground'),
      selectionBackground: themeColour('editor-selectionBackground'),
      selectionForeground: themeColour('editor-selectionForeground'),
    });
    if (colour) root.style.setProperty('--ij-selection-foreground', colour);
    else root.style.removeProperty('--ij-selection-foreground');
    also?.(themeColour);
  };
  apply();
  // VS Code rewrites the theme's variables on <html>'s style and the theme kind on <body>'s class.
  // Our own write to <html>'s style is seen too; `apply` then writes the same value, which is no change.
  let last = '';
  new MutationObserver(() => {
    const now = `${root.getAttribute('style') ?? ''}\n${document.body?.className ?? ''}`;
    if (now === last) return;
    apply();
    last = `${root.getAttribute('style') ?? ''}\n${document.body?.className ?? ''}`;
  }).observe(root, { attributes: true, attributeFilter: ['style'], subtree: false });
  if (document.body) new MutationObserver(apply).observe(document.body, { attributes: true, attributeFilter: ['class'] });
}
