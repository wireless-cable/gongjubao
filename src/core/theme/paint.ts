/**
 * The page's half of syntax colouring (REQ-DIF-058): the host's spans, checked and turned
 * into what a CodeMirror pane paints.
 *
 * The host sends numbers only and this re-checks every one of them, because a webview
 * message is untrusted input whoever sent it: an answer that is not integers, a span past its
 * line or a colour id outside the map is dropped, not drawn. Colours become CSS custom
 * properties only if they are `#rrggbb` or `#rrggbbaa`. Class names are built from integers and
 * four fixed font-style names, never from text.
 */

/** vscode-textmate's FontStyle bits, the only style a span can carry. */
const FONT_STYLES = [[1, 'tm-i'], [2, 'tm-b'], [4, 'tm-u'], [8, 'tm-s']] as const;

const COLOUR = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

/** One span to paint: a character range of a line and its classes. */
export interface PaintedSpan {
  readonly from: number;
  readonly to: number;
  readonly className: string;
}

/** The classes for a colour id and a style bitmask: `tm-<id>` and one class per set bit. */
export function spanClass(colour: number, style: number): string {
  return [`tm-${colour}`, ...FONT_STYLES.filter(([bit]) => (style & bit) !== 0).map(([, name]) => name)].join(' ');
}

/**
 * One line's quads `[from, to, colour, style, …]` as spans within a line of `length`
 * characters. Anything that is not an integer in range is skipped, and so is colour id 0
 * (vscode-textmate leaves it unused) or one outside `colours`.
 */
export function lineSpansToPaint(quads: unknown, length: number, colours: number): PaintedSpan[] {
  if (!Array.isArray(quads)) return [];
  const spans: PaintedSpan[] = [];
  for (let at = 0; at + 3 < quads.length; at += 4) {
    const quad = quads.slice(at, at + 4) as unknown[];
    if (!quad.every(Number.isInteger)) continue;
    const [f, t, c, s] = quad as [number, number, number, number];
    if (f < 0 || f >= t || t > length || c < 1 || c >= colours || s < 0 || s > 15) continue;
    spans.push({ from: f, to: t, className: spanClass(c, s) });
  }
  return spans;
}

/**
 * The colour map as custom properties, `--tm-<id>`, for the ids whose colour is well formed.
 * A malformed entry gets no property, so its spans fall back to the editor's foreground.
 */
export function colourProperties(colorMap: unknown): [string, string][] {
  if (!Array.isArray(colorMap)) return [];
  const properties: [string, string][] = [];
  colorMap.forEach((colour, id) => {
    if (id > 0 && typeof colour === 'string' && COLOUR.test(colour)) properties.push([`--tm-${id}`, colour]);
  });
  return properties;
}

/** The rules that connect a class to its property, one per colour id, built from integers only. */
export function colourRules(count: number): string[] {
  const rules = ['.tm-i { font-style: italic; }', '.tm-b { font-weight: bold; }',
    '.tm-u { text-decoration: underline; }', '.tm-s { text-decoration: line-through; }',
    '.tm-u.tm-s { text-decoration: underline line-through; }'];
  for (let id = 1; id < Math.min(count, 4096); id++) rules.push(`.tm-${id} { color: var(--tm-${id}, inherit); }`);
  return rules;
}

/** What a pane asks for, clamped to its document and to a 2 000-line window. */
export function requestWindow(first: number, last: number, lineCount: number, screen: number): { from: number; to: number } {
  const from = Math.max(0, Math.floor(first) - screen);
  const to = Math.min(lineCount, Math.ceil(last) + screen, from + 2000);
  return { from, to: Math.max(from, to) };
}
