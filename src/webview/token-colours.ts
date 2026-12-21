/**
 * Syntax colours on a comparison page (REQ-DIF-058): the part both the side-by-side view and the
 * three-pane view share — checking the host's answer, following its theme, and keeping the
 * colour rules — so the two pages cannot drift apart on what they accept.
 */

import { bracketRules, colourProperties, colourRules } from '../core/theme/paint';
import { highlightRules } from '../core/theme/contrast';

/** One answer, checked: the lines it covers and each coloured line's raw quads. */
export interface Accepted {
  readonly pane: number;
  readonly from: number;
  readonly to: number;
  readonly partial: boolean;
  readonly lines: ReadonlyMap<number, unknown>;
  /** The theme changed with this answer: every colour held before belongs to the old one. */
  readonly retheme: boolean;
}

export class TokenColours {
  private theme = '';
  /** How many colour ids the current map has; a span's id must be below it. */
  colours = 0;
  private readonly sheet = new CSSStyleSheet();
  private map: unknown[] = [];

  constructor(private readonly root: HTMLElement, /** The comparison shown; an answer for another one is dropped. */ public generation: number, private readonly panes: number) {
    // Rules through CSSOM, not `<style>` text; the colours themselves are custom properties.
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, this.sheet];
    // The highlight backgrounds are the theme's, and VS Code rewrites them on <html>'s style.
    let last = document.documentElement.getAttribute('style') ?? '';
    new MutationObserver(() => {
      const now = document.documentElement.getAttribute('style') ?? '';
      if (now !== last) { last = now; this.paint(); }
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['style'] });
  }

  /**
   * The colour rules, the contrast rule (a token colour moved to 3:1 where it sits on a diff highlight), and the
   * bracket rules (REQ-DIF-123).
   */
  private paint(): void {
    const style = getComputedStyle(document.documentElement);
    const theme = (name: string) => style.getPropertyValue(`--vscode-${name}`).trim();
    this.sheet.replaceSync([...colourRules(this.colours), ...highlightRules(this.map, theme), ...bracketRules(theme)].join('\n'));
  }

  /** The host's `tokens` message, or null when it is not one this page asked for. */
  accept(message: { pane?: unknown; generation?: unknown; answer?: unknown }): Accepted | null {
    const { pane, answer } = message;
    if (message.generation !== this.generation || !Number.isInteger(pane) || (pane as number) < 0
      || (pane as number) >= this.panes || typeof answer !== 'object' || answer === null) return null;
    const { theme, colorMap, from, to, partial, lines } = answer as Record<string, unknown>;
    if (typeof theme !== 'string' || !Number.isInteger(from) || !Number.isInteger(to) || !Array.isArray(lines)) return null;
    const retheme = theme !== this.theme;
    if (retheme) {
      this.theme = theme;
      for (const [name, value] of colourProperties(colorMap)) this.root.style.setProperty(name, value);
      this.colours = Array.isArray(colorMap) ? colorMap.length : 0;
      this.map = Array.isArray(colorMap) ? colorMap : [];
      this.paint();
    }
    const covered = new Map<number, unknown>();
    for (const entry of lines) {
      const { line, spans, brackets } = (entry ?? {}) as { line?: unknown; spans?: unknown; brackets?: unknown };
      if (Number.isInteger(line) && (line as number) >= (from as number) && (line as number) < (to as number)) covered.set(line as number, { spans, brackets });
    }
    return { pane: pane as number, from: from as number, to: to as number, partial: partial === true, lines: covered, retheme };
  }
}
