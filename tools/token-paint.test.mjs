/**
 * The page's half of syntax colouring: the host's spans checked and turned into classes.
 */
import { describe, it, expect } from 'vitest';
import { spanClass, lineSpansToPaint, colourProperties, colourRules, requestWindow } from '../src/core/theme/paint.ts';
import { parseColour, over, ratio, readableOn, highlightRules, highlightBackgrounds } from '../src/core/theme/contrast.ts';
/** `text` composited over an opaque `behind`, and the ratio of the two. */
const contrast = (text, behind) => {
  const ground = over(parseColour(behind), [0, 0, 0, 1]);
  return ratio(over(parseColour(text), ground), ground);
};


/** @covers REQ-DIF-058 */
describe('UT-DIF-058 — the spans a pane paints, checked on the page', () => {
  it('names a colour id and the four font-style bits, and nothing else', () => {
    expect(spanClass(5, 0)).toBe('tm-5');
    expect(spanClass(5, 1 | 2)).toBe('tm-5 tm-i tm-b');
    expect(spanClass(7, 4 | 8)).toBe('tm-7 tm-u tm-s');
    // C's note on H1: a style is a bitmask; anything past the four bits names no class.
    expect(spanClass(3, 16)).toBe('tm-3');
  });

  it('keeps integer spans inside the line and inside the colour map, and drops the rest', () => {
    const quads = [0, 3, 2, 0, 4, 8, 3, 2, /* past the line */ 6, 12, 2, 0, /* id 0 */ 0, 1, 0, 0,
      /* outside the map */ 0, 1, 9, 0, /* not integers */ 0.5, 1, 2, 0, 0, 1, '2', 0, /* reversed */ 3, 1, 2, 0];
    expect(lineSpansToPaint(quads, 10, 5)).toEqual([
      { from: 0, to: 3, className: 'tm-2' },
      { from: 4, to: 8, className: 'tm-3 tm-b' },
    ]);
    expect(lineSpansToPaint('0,3,2,0', 10, 5)).toEqual([]);
    expect(lineSpansToPaint([0, 3, 2], 10, 5)).toEqual([]);
  });

  it('turns only well-formed colours into custom properties', () => {
    expect(colourProperties(['', '#d4d4d4', '#569CD6ff', 'red', 'url(x)', '#12345', 7, '#abcdef; color: red']))
      .toEqual([['--tm-1', '#d4d4d4'], ['--tm-2', '#569CD6ff']]);
    expect(colourProperties('#fff')).toEqual([]);
  });

  it('writes one rule per colour id from integers alone, bounded', () => {
    const rules = colourRules(4);
    expect(rules).toContain('.tm-3 { color: var(--tm-3, inherit); }');
    expect(rules.some((rule) => rule.startsWith('.tm-4 '))).toBe(false);
    expect(colourRules(1e9).length).toBeLessThan(5000);
  });

  it('asks for the visible lines and a screen each side, inside the document and the 2 000-line cap', () => {
    expect(requestWindow(100, 140, 1000, 40)).toEqual({ from: 60, to: 180 });
    expect(requestWindow(0, 30, 20, 30)).toEqual({ from: 0, to: 20 });
    expect(requestWindow(0, 5000, 10000, 0)).toEqual({ from: 0, to: 2000 });
  });
});

/** @covers REQ-DIF-058 */
describe('UT-DIF-058 — a token colour that would not read on a highlight', () => {
  const hsl = (hex) => {
    const [r, g, b] = parseColour(hex).slice(0, 3).map((c) => c / 255);
    const max = Math.max(r, g, b); const min = Math.min(r, g, b); const d = max - min;
    const h = d === 0 ? 0 : max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: h * 60, l: (max + min) / 2 };
  };

  it('leaves a colour that already reads', () => {
    expect(readableOn('#d4d4d4', ['#1e1e1e'])).toBe('#d4d4d4');
  });

  it('lightens a grey comment on a dark highlight to 4.5:1, and no further than needed', () => {
    const behind = '#373d29';
    expect(contrast('#6a9955', behind)).toBeLessThan(4.5);
    const shifted = readableOn('#6a9955', [behind]);
    expect(contrast(shifted, behind)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(shifted, behind)).toBeLessThan(4.8);
    // The hue is kept, so a comment still reads as a comment.
    expect(Math.abs(hsl(shifted).h - hsl('#6a9955').h)).toBeLessThan(4);
    expect(hsl(shifted).l).toBeGreaterThan(hsl('#6a9955').l);
  });

  it('darkens on a light highlight', () => {
    const behind = '#dbe8c8';
    const shifted = readableOn('#a0a0a0', [behind]);
    expect(contrast(shifted, behind)).toBeGreaterThanOrEqual(4.5);
    expect(hsl(shifted).l).toBeLessThan(hsl('#a0a0a0').l);
  });

  it('reads on every background it is given, the worst one deciding', () => {
    const shifted = readableOn('#808080', ['#1e1e1e', '#4b1818']);
    expect(Math.min(contrast(shifted, '#1e1e1e'), contrast(shifted, '#4b1818'))).toBeGreaterThanOrEqual(4.5);
  });

  it('keeps the hue in every part of the colour wheel', () => {
    const behind = '#373d29';
    for (const colour of ['#7a4a20', '#6a7020', '#2a6a40', '#206a6a', '#3a40a0', '#7a3a8a', '#8a3050']) {
      const shifted = readableOn(colour, [behind]);
      expect(contrast(colour, behind), colour).toBeLessThan(4.5);
      expect(contrast(shifted, behind), colour).toBeGreaterThanOrEqual(4.5);
      expect(Math.abs(hsl(shifted).h - hsl(colour).h), colour).toBeLessThan(4);
    }
  });

  it('takes the other end when the first cannot reach 4.5:1 and the other does better', () => {
    // Two greys either side of the mid-point, a little dark on average: white, the lightest it can be, stays under
    // 4.5:1 on the lighter one; black reads on both.
    const grounds = ['rgb(116.3, 116.3, 116.3)', 'rgb(118.85, 118.85, 118.85)'];
    const worst = (text) => Math.min(...grounds.map((ground) => contrast(text, ground)));
    expect(worst('#ffffff')).toBeLessThan(4.5);
    expect(worst('#000000')).toBeGreaterThan(worst('#ffffff'));
    expect(readableOn('#808080', grounds)).toBe('#000000');
  });

  it('keeps the first end when neither reaches 4.5:1 and the other does no better', () => {
    // A little light on average: black, the first end, does better than white, so black it stays.
    const grounds = ['rgb(115.8, 115.8, 115.8)', 'rgb(119.6, 119.6, 119.6)'];
    const worst = (text) => Math.min(...grounds.map((ground) => contrast(text, ground)));
    expect(worst('#000000')).toBeLessThan(4.5);
    expect(worst('#ffffff')).toBeLessThan(worst('#000000'));
    expect(readableOn('#808080', grounds)).toBe('#000000');
  });

  it('composites a translucent colour over what is behind it, and refuses what it cannot read', () => {
    expect(parseColour('#abc')).toEqual([0xaa, 0xbb, 0xcc, 1]);
    expect(parseColour('#abc8')).toEqual([0xaa, 0xbb, 0xcc, 0x88 / 255]);
    expect(parseColour(' RGBA(1, 2, 3, 0.5) ')).toEqual([1, 2, 3, 0.5]);
    expect(parseColour('rgb(1 2 3 / 0.25)')).toEqual([1, 2, 3, 0.25]);
    for (const bad of ['rgb(1, 2)', 'rgb(1, 2, x)', '#abcde', 'red']) expect(parseColour(bad), bad).toBeNull();

    expect(contrast('#ffffff80', '#000000')).toBeCloseTo(contrast('#808080', '#000000'), 1);
    expect(parseColour('color(srgb 1 0 0)')).toBeNull();
    expect(readableOn('not a colour', ['#000000'])).toBe('not a colour');
  });

  it('moves a token on a diff highlight to 3:1 only, so a token that already reads at 3:1 keeps its own colour (REQ-DIF-123)', () => {
    // Dark Modern: const #569cd6 on an added line (#383e2a) reads at 3.77:1 and stays; on added characters (#4c5a2a,
    // 2.54:1) it moves to 3:1, not to 4.5:1 (#abceeb).
    const modern = { 'editor-background': '#1f1f1f', 'diffEditor-insertedTextBackground': '#9ccc2c33', 'diffEditor-removedTextBackground': '#ff000033' };
    const rules = highlightRules(['', '#cccccc', '#569cd6'], (name) => modern[name] ?? '');
    expect(rules.some((rule) => rule.startsWith('.tw-insert .tm-2'))).toBe(false);
    const chars = rules.find((rule) => rule.startsWith('.tw-text-inserted .tm-2'));
    const drawn = /color: (#[0-9a-f]{6})/.exec(chars)[1];
    expect(contrast(drawn, '#4c5a2a')).toBeGreaterThanOrEqual(3);
    expect(contrast(drawn, '#4c5a2a')).toBeLessThan(3.3);
  });

  it('writes a rule for a token only where it is under 3:1, for each highlight (Dark+ values)', () => {
    const dark = { 'editor-background': '#1e1e1e', 'diffEditor-insertedLineBackground': '#9bb95533', 'diffEditor-removedLineBackground': '#ff000033',
      'editorGutter-modifiedBackground': '#1b81a8', 'editorGutter-addedBackground': '#487e02', 'editorGutter-deletedBackground': '#f14c4c',
      'diffEditor-insertedTextBackground': '#9ccc2c33', 'diffEditor-removedTextBackground': '#ff000033', 'mergeEditor-conflict.unhandledFocused.border': '#ffa600' };
    const rules = highlightRules(['', '#d4d4d4', '#6a9955', '#ffffff'], (name) => dark[name] ?? '');
    expect(rules.some((rule) => rule.includes('.tm-3'))).toBe(false);
    const comment = rules.filter((rule) => rule.includes('.tm-2'));
    expect(comment.length).toBeGreaterThan(0);
    for (const rule of comment) expect(rule).toMatch(/^[.\w\- ,]+ \{ color: #[0-9a-f]{6}; \}$/);
    expect(comment.some((rule) => rule.startsWith('.tw-text-inserted .tm-2, .tm-2 .tw-text-inserted, .tw-text-inserted.tm-2'))).toBe(true);
  });

  it('paints a highlight from the layers that are colours, skipping a theme colour that is not set', () => {
    // No theme colour at all: every highlight is the black every layer is painted over.
    expect(highlightBackgrounds(() => '').map((each) => each.background)).toEqual(Array(6).fill('#000000'));
    // The editor's background alone shows through the highlights whose own colours are not set.
    const only = highlightBackgrounds((name) => (name === 'editor-background' ? '#1e1e1e' : ''));
    expect(only.map((each) => each.background)).toEqual(Array(6).fill('#1e1e1e'));
  });
});
