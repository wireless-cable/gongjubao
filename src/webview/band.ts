/**
 * REQ-CMT-091: how strongly Staged's band may be tinted in the
 * user's theme. The band is the added colour mixed into the side bar; the strongest mix up to `most` at which every
 * text drawn on it that reads at 4.5:1 off the band still reads at 4.5:1 on it (WCAG 1.4.3). A text the theme
 * itself draws under 4.5:1 does not hold the band back: the band cannot fix it. In VS Code's light themes the
 * added colour sits at 4.6:1 on the side bar, so there the band all but disappears and the heading and the line
 * carry the boundary.
 */

export type Rgba = [number, number, number, number];

/** `#rgb`, `#rrggbb`, `#rrggbbaa`, `rgb(…)` or `rgba(…)`, as `getPropertyValue` gives a theme variable; else null. */
export function parseColour(value: string): Rgba | null {
  const text = value.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((each) => each + each).join('') : hex;
    const at = (index: number) => Number.parseInt(full.slice(index, index + 2), 16);
    return [at(0), at(2), at(4), full.length === 8 ? at(6) / 255 : 1];
  }
  const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)$/i.exec(text);
  return fn ? [Number(fn[1]), Number(fn[2]), Number(fn[3]), fn[4] === undefined ? 1 : Number(fn[4])] : null;
}

const over = (top: Rgba, under: Rgba): Rgba => [0, 1, 2].map((at) => top[at]! * top[3] + under[at]! * (1 - top[3])).concat(1) as Rgba;

const luminance = (colour: Rgba) => colour.slice(0, 3).map((channel) => {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}).reduce((sum, value, at) => sum + value * [0.2126, 0.7152, 0.0722][at]!, 0);

/** WCAG's contrast ratio of `text` drawn on the opaque `ground`. */
export function contrast(text: Rgba, ground: Rgba): number {
  const [high, low] = [luminance(over(text, ground)), luminance(ground)].sort((a, b) => b - a);
  return (high! + 0.05) / (low! + 0.05);
}

/** The band's colour at `strength` (0…1): the tint mixed into the side bar. */
export function bandColour(sideBar: Rgba, tint: Rgba, strength: number): Rgba {
  return over([tint[0], tint[1], tint[2], strength * tint[3]], over(sideBar, [0, 0, 0, 1]));
}

/** The strongest tint, in hundredths up to `most`, that keeps `texts` readable on the band; 0 when none does. */
export function bandStrength(sideBar: Rgba, tint: Rgba, texts: readonly Rgba[], most = 0.14): number {
  const ground = over(sideBar, [0, 0, 0, 1]);
  const held = texts.filter((text) => contrast(text, ground) >= 4.5);
  for (let hundredths = Math.round(most * 100); hundredths > 0; hundredths--) {
    const band = bandColour(sideBar, tint, hundredths / 100);
    if (held.every((text) => contrast(text, band) >= 4.5)) return hundredths / 100;
  }
  return 0;
}

/**
 * REQ-CMT-091: the status colours drawn on Staged's band, the ones that hold its strength back:
 * those of the Staged rows now shown, but a partly staged row's, which lies on a band of its own (REQ-CMT-096).
 */
export function bandColours(rows: readonly { staged: boolean; partial: boolean; status: { colour: string } | null }[]): string[] {
  return [...new Set(rows.flatMap((row) => row.staged && !row.partial && row.status ? [row.status.colour] : []))].sort();
}
