/**
 * The three-pane comparison (section 8.5): the model the page draws, the page's
 * stylesheet, and the external diff tool's arguments.
 *
 * @covers REQ-DIF-050, REQ-DIF-051, REQ-DIF-052, REQ-DIF-053, REQ-DIF-054, REQ-DIF-055, REQ-DIF-060
 */
import { characterCode, HIDDEN_CHARACTERS, visibleText } from '../src/core/l10n/shown.ts';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  threeWayData, lineKinds, gapLines, changeStops, nextStop, syncedLines, bandPath, splitLines,
} from '../src/core/diff/three-way-view.ts';
import { substituteArgs } from '../src/core/diff/external.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const pane = (title, text, readOnly = true) => ({ title, text, readOnly });

// HEAD → Staged adds a line; Staged → Local changes another.
const data = threeWayData([
  pane('HEAD', 'one\ntwo\nthree\n'),
  pane('Staged', 'one\nadded\ntwo\nthree\n'),
  pane('Local', 'one\nadded\ntwo\nTHREE\n', false),
]);

describe('UT-DIF-050 — three named columns, one version each', () => {
  it('keeps the titles, the texts and which column is writable', () => {
    expect(data.panes.map((p) => p.title)).toEqual(['HEAD', 'Staged', 'Local']);
    expect(data.panes.map((p) => p.readOnly)).toEqual([true, true, false]);
  });

  it('shows a file\'s lines without an empty last line for its final newline', () => {
    expect(splitLines('a\nb\n')).toEqual(['a', 'b']);
    expect(splitLines('a\r\nb')).toEqual(['a', 'b']);
    expect(splitLines('')).toEqual([]);
  });
});

describe('UT-DIF-051 — each line coloured as the side-by-side view colours it', () => {
  it('finds the block between each pair of columns', () => {
    expect(data.links[0]).toEqual([{ kind: 'insert', a: [1, 1], b: [1, 2] }]);
    expect(data.links[1]).toEqual([{ kind: 'replace', a: [3, 4], b: [3, 4] }]);
  });

  it('marks added lines on the right of a pair, and replaced lines on both sides', () => {
    expect(lineKinds(data, 0, 3)).toEqual([undefined, undefined, undefined]);
    expect(lineKinds(data, 1, 4)).toEqual([undefined, 'insert', undefined, 'replace']);
    expect(lineKinds(data, 2, 4)).toEqual([undefined, undefined, undefined, 'replace']);
  });

  it('marks a removed line on the left of a pair as deleted', () => {
    const removed = threeWayData([pane('a', 'x\ny\n'), pane('b', 'x\n'), pane('c', 'x\n')]);
    expect(lineKinds(removed, 0, 2)).toEqual([undefined, 'delete']);
  });

  it('marks where a block is empty on a side, as the side-by-side view draws the insertion point', () => {
    // HEAD lacks Staged's added line 1, so HEAD's line 1 carries the mark above it.
    // REQ-DIF-105: in the colour of the kind, here the line Staged added.
    expect(gapLines(data, 0)).toEqual([{ line: 1, kind: 'insert' }]);
    expect(gapLines(data, 1)).toEqual([]);
    const removed = threeWayData([pane('a', 'x\ny\n'), pane('b', 'x\n'), pane('c', 'x\n')]);
    expect(gapLines(removed, 1)).toEqual([{ line: 1, kind: 'delete' }]);
  });

  it('calls a middle line changed on both sides a conflict, in the conflict view only', () => {
    const both = [pane('ours', 'a\nOURS\nc\n'), pane('base', 'a\nb\nc\n'), pane('theirs', 'a\nTHEIRS\nc\n')];
    expect(lineKinds(threeWayData(both, true), 1, 3)[1]).toBe('conflict');
    expect(lineKinds(threeWayData(both, false), 1, 3)[1]).toBe('replace');
  });
});

describe('UT-DIF-052 — a link band joins a block\'s lines on both sides', () => {
  /** Lines 10 px apart, scrolled by `top`. */
  const rows = (top) => (line) => line * 10 - top;
  it('runs from the left range to the right range, curved, and closes', () => {
    const d = bandPath({ kind: 'replace', a: [2, 4], b: [5, 6] }, rows(0), rows(0), 48);
    expect(d).toBe('M0,20 C24,20 24,50 48,50 L48,60 C24,60 24,40 0,40 Z');
  });

  it('follows each pane\'s own scroll position', () => {
    expect(bandPath({ kind: 'replace', a: [2, 3], b: [2, 3] }, rows(15), rows(5), 48)).toMatch(/^M0,5 .* 48,15 /);
  });

  it('narrows to a line where one side is empty', () => {
    const d = bandPath({ kind: 'insert', a: [1, 1], b: [1, 3] }, rows(0), rows(0), 48);
    expect(d).toMatch(/^M0,10 /);
    expect(d).toMatch(/ 0,10 Z$/);
  });
});

describe('UT-DIF-053 — the columns scroll together through the changes', () => {
  it('maps the middle of one column to the corresponding place in the others', () => {
    // Line 3 of Staged ("three") is line 2 of HEAD and line 3 of Local.
    expect(syncedLines(data, 1, 3)).toEqual([2, 3, 3]);
    expect(syncedLines(data, 0, 2)).toEqual([2, 3, 3]);
    expect(syncedLines(data, 2, 3)).toEqual([2, 3, 3]);
  });
});

describe('UT-DIF-054 — the editor\'s font and only theme colours', () => {
  const css = readFileSync(join(ROOT, 'src', 'webview', 'three-way.css'), 'utf8');

  it('sets the columns in the editor font', () => {
    for (const property of ['--vscode-editor-font-family', '--vscode-editor-font-size', '--vscode-editor-font-weight']) {
      expect(css).toContain(`var(${property})`);
    }
  });

  it('names no font of its own and no colour literal', () => {
    expect(css).not.toMatch(/font-family:\s*(?![\s]|var\()/);
    // `rgb(from var(--…) r g b / 1)` is a theme colour at full strength, not a literal.
    expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\((?!from var\(--vscode-)|hsla?\(/i);
  });
});

describe('UT-DIF-054 — a hidden character is found, and ordinary writing is not', () => {
  const codes = (text) => [...text.matchAll(HIDDEN_CHARACTERS)].map((found) => characterCode(found[0].codePointAt(0)));

  it('finds what changes the direction, and what cannot be seen', () => {
    expect(codes('if (admin\u202e \u2066// check\u2069')).toEqual(['⟨U+202E⟩', '⟨U+2066⟩', '⟨U+2069⟩']);
    expect(codes('a\u200bb\u2060c\ufeffd\u00ade')).toEqual(['⟨U+200B⟩', '⟨U+2060⟩', '⟨U+FEFF⟩', '⟨U+00AD⟩']);
    expect(codes('a\u0000b\u001b[8mc\rd\u0085e\u2028f')).toEqual(['⟨U+0000⟩', '⟨U+001B⟩', '⟨U+000D⟩', '⟨U+0085⟩', '⟨U+2028⟩']);
    expect(codes('\u3164 \u115f \u2800 \u{e0041}')).toEqual(['⟨U+3164⟩', '⟨U+115F⟩', '⟨U+2800⟩', '⟨U+E0041⟩']);
    // Between Latin letters neither a joiner nor a selector has a use.
    expect(codes('ad\u200dmin x\ufe0f')).toEqual(['⟨U+200D⟩', '⟨U+FE0F⟩']);
  });

  it('leaves right-to-left text, joined letters, emoji, Han variants and tabs as they are', () => {
    for (const text of ['שלום עולם', 'مرحبا بالعالم', 'می\u200cخواهم', 'क्\u200dष', '\ta\tb', '葛\u{e0100}',
      '\u2764\ufe0f \u{1f469}\u200d\u{1f4bb} \u{1f469}\u{1f3fd}\u200d\u{1f4bb} \u{1f3f3}\ufe0f\u200d\u{1f308} 1\ufe0f\u20e3']) {
      expect(codes(text), text).toEqual([]);
    }
  });

  it('is a code in a name too, which is one line, and a wide or a no-break space stays', () => {
    expect(visibleText('a\u202eb\nc\td')).toBe('a⟨U+202E⟩b⟨U+000A⟩c⟨U+0009⟩d');
    expect(visibleText('a\u3000b\u00a0c שלום \u2764\ufe0f')).toBe('a\u3000b\u00a0c שלום \u2764\ufe0f');
  });
});

describe('UT-DIF-055 — Next and Previous Change stop at each block, and say when there are no more', () => {
  it('stops at the first line of every block, once each, in order', () => {
    expect(changeStops(data)).toEqual([1, 3]);
  });

  it('moves forward and back, and ends rather than wrapping', () => {
    const stops = changeStops(data);
    expect(nextStop(stops, -1, 1)).toBe(1);
    expect(nextStop(stops, 1, 1)).toBe(3);
    expect(nextStop(stops, 3, 1)).toBeNull();
    expect(nextStop(stops, 3, -1)).toBe(1);
    expect(nextStop(stops, 1, -1)).toBeNull();
  });
});

describe('UT-DIF-060 — an external diff tool, when chosen', () => {
  it('passes HEAD as %1, Local as %2 and Staged as %3, in the order the tool names them', () => {
    const args = ['-L', 'HEAD', '-L', 'Staged', '-L', 'Local', '%1', '%3', '%2'];
    expect(substituteArgs(args, { left: '/t/HEAD-a', right: '/r/a', base: '/t/Staged-a' }))
      .toEqual(['-L', 'HEAD', '-L', 'Staged', '-L', 'Local', '/t/HEAD-a', '/t/Staged-a', '/r/a']);
  });
});
