/**
 * Colour contrast, as WCAG measures it: the selection guard (`webview/selection.ts`) and
 * the token colours on a diff highlight (`webview/token-colours.ts`).
 */

export type Rgba = [number, number, number, number];

/** `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb(…)` or `rgba(…)`; anything else is null. */
export function parseColour(text: string): Rgba | null {
  const value = text.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(value)?.[1];
  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join('') : hex;
    const at = (i: number) => Number.parseInt(full.slice(i, i + 2), 16);
    return [at(0), at(2), at(4), full.length === 8 ? at(6) / 255 : 1];
  }
  const fn = /^rgba?\(([^)]*)\)$/.exec(value)?.[1];
  if (!fn) return null;
  const parts = fn.split(/[\s,/]+/).filter(Boolean).map(Number);
  if (parts.length < 3 || parts.some((each) => !Number.isFinite(each))) return null;
  return [parts[0] as number, parts[1] as number, parts[2] as number, parts[3] ?? 1];
}

/** `top` painted over `under`. */
export const over = (top: Rgba, under: Rgba): Rgba =>
  [0, 1, 2].map((i) => (top[i] as number) * top[3] + (under[i] as number) * (1 - top[3])).concat(1) as Rgba;

const luminance = (colour: Rgba): number => {
  const [r, g, b] = [0, 1, 2].map((i) => {
    const c = (colour[i] as number) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** The contrast ratio of two opaque colours, 1 to 21. */
export const ratio = (a: Rgba, b: Rgba): number => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
};

const hex = (colour: Rgba): string => `#${colour.slice(0, 3).map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

function toHsl([r, g, b]: Rgba): [number, number, number] {
  const [rr, gg, bb] = [r / 255, g / 255, b / 255];
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === rr ? ((gg - bb) / d + 6) % 6 : max === gg ? (bb - rr) / d + 2 : (rr - gg) / d + 4;
  return [h * 60, s, l];
}

function fromHsl(h: number, s: number, l: number): Rgba {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255, 1];
}

/** The minimum ratio needed for normal text (WCAG 1.4.3 AA). */
export const READABLE = 4.5;

/**
 * The ratio a token is moved to on a diff highlight (REQ-DIF-058 as amended by REQ-DIF-123): WCAG's minimum for
 * large text and graphical objects, so most tokens keep the theme's own colour, as in VS Code's diff.
 */
export const ON_HIGHLIGHT = 3;

/**
 * `colour` as it is when it reads at `target` (4.5:1 unless given) on every one of
 * `backgrounds`; otherwise its lightness moved, its hue and saturation kept (a comment still reads as a
 * comment), just far enough to reach the target on the worst of them. Lighter on a dark background, darker on
 * a light one; where that end cannot reach it, the other end if it does better. Unparseable input comes
 * back as it was.
 */
export function readableOn(colour: string, backgrounds: readonly string[], target = READABLE): string {
  const token = parseColour(colour);
  const grounds = backgrounds.map(parseColour).filter((each): each is Rgba => each !== null).map((each) => over(each, [0, 0, 0, 1]));
  if (!token || grounds.length === 0) return colour;
  const flat = over(token, grounds[0] as Rgba);
  const worst = (c: Rgba) => Math.min(...grounds.map((ground) => ratio(c, ground)));
  if (worst(flat) >= target) return colour;
  const [h, s, l] = toHsl(flat);
  // The lightness, from `l` towards `end`, where the ratio first reaches the target (a bisection; the ratio
  // against one background is monotonic along that path once past the background's own lightness).
  // Aimed a little past it, so the colour still reaches it once rounded to whole channels.
  const aim = target + 0.05;
  const towards = (end: number): Rgba => {
    let [near, far] = [l, end];
    if (worst(fromHsl(h, s, far)) < aim) return fromHsl(h, s, far);
    for (let step = 0; step < 24; step++) {
      const mid = (near + far) / 2;
      if (worst(fromHsl(h, s, mid)) >= aim) far = mid;
      else near = mid;
    }
    return fromHsl(h, s, far);
  };
  const darkGround = grounds.reduce((sum, ground) => sum + luminance(ground), 0) / grounds.length < 0.18;
  const first = parseColour(hex(towards(darkGround ? 1 : 0))) as Rgba;
  if (worst(first) >= target) return hex(first);
  const second = parseColour(hex(towards(darkGround ? 0 : 1))) as Rgba;
  return hex(worst(second) > worst(first) ? second : first);
}

/** `colour` at `percent` of its opacity: what `color-mix(in srgb, colour p%, transparent)` paints. */
const mixed = (colour: string, percent: number): string => {
  const parsed = parseColour(colour);
  return parsed ? `rgba(${parsed[0]}, ${parsed[1]}, ${parsed[2]}, ${parsed[3] * percent / 100})` : '';
};

/** Layers bottom to top, painted into one opaque colour; a layer that is not a colour is skipped. */
function painted(layers: readonly string[]): string {
  let colour: Rgba = [0, 0, 0, 1];
  for (const layer of layers) {
    const parsed = parseColour(layer);
    if (parsed) colour = over(parsed, colour);
  }
  return hex(colour);
}

/**
 * The diff highlights a token colour sits on, as `three-way.css` paints them (the side-by-side,
 * three-way and merge pages share the classes), each as the selectors it applies to and its opaque
 * colour over the editor's background. `theme(name)` reads `--vscode-<name>`.
 */
export function highlightBackgrounds(theme: (name: string) => string): { selectors: string[]; background: string }[] {
  const editor = theme('editor-background');
  const either = (name: string, fallback: string) => theme(name) || theme(fallback);
  const removed = either('diffEditor-removedLineBackground', 'diffEditor-removedTextBackground');
  const inserted = either('diffEditor-insertedLineBackground', 'diffEditor-insertedTextBackground');
  const line = (selectors: string[], background: string) => ({ selectors: selectors.map((each) => `${each} .tm-N`), background: painted([editor, background]) });
  // A changed character's mark nests inside or outside the token's span, or is one span with it; a whole line in no
  // pair is the line itself. Either way the text colour is drawn in a layer under the line, and the side's line colour
  // lies over it (REQ-DIF-123, `mark-shapes.ts`).
  const text = (kind: string, over: string, own: string) => ({
    selectors: [`.tw-text-${kind} .tm-N`, `.tm-N .tw-text-${kind}`, `.tw-text-${kind}.tm-N`],
    background: painted([editor, theme(own), over]),
  });
  return [
    line(['.tw-delete', '.tw-old'], removed),
    line(['.tw-insert', '.tw-new'], inserted),
    line(['.tw-line.tw-replace'], mixed(theme('editorGutter-modifiedBackground'), 22)),
    line(['.tw-conflict'], mixed(theme('mergeEditor-conflict.unhandledFocused.border'), 14)),
    // After the lines, so a changed character's rule wins over its line's (same or higher specificity, later).
    text('removed', removed, 'diffEditor-removedTextBackground'),
    text('inserted', inserted, 'diffEditor-insertedTextBackground'),
  ];
}

/** The rules that move each token colour (`colorMap[id]`, as `--tm-<id>`) to `ON_HIGHLIGHT` on each highlight where it is under. */
export function highlightRules(colorMap: readonly unknown[], theme: (name: string) => string): string[] {
  const rules: string[] = [];
  for (const { selectors, background } of highlightBackgrounds(theme)) {
    colorMap.forEach((colour, id) => {
      if (id === 0 || typeof colour !== 'string' || !/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(colour)) return;
      const readable = readableOn(colour, [background], ON_HIGHLIGHT);
      if (readable !== colour) rules.push(`${selectors.map((each) => each.replaceAll('tm-N', `tm-${id}`)).join(', ')} { color: ${readable}; }`);
    });
  }
  return rules;
}

/** Black or white, whichever reads better on `background`; null when it is not a colour. */
export function textOn(background: string): '#000000' | '#ffffff' | null {
  const parsed = parseColour(background);
  if (!parsed) return null;
  const behind = over(parsed, [0, 0, 0, 1]);
  return ratio([0, 0, 0, 1], behind) >= ratio([255, 255, 255, 1], behind) ? '#000000' : '#ffffff';
}
