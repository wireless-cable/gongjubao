/**
 * The find widget of the diff and merge tabs — UT-DIF-102, UT-DIF-110, UT-DIF-111 (REQ-DIF-102).
 */
import { describe, it, expect } from 'vitest';
import { findMatches, findCount, stepMatch, replacementFor, preserveCase, pushHistory } from '../src/core/diff/find.ts';

const plain = { caseSensitive: false, wholeWord: false, regex: false };
const at = (found) => (Array.isArray(found) ? found.map(({ line, from, to }) => ({ line, from, to })) : found);

/** @covers REQ-DIF-102 */
describe('UT-DIF-102 — the find widget: matches, options, count, next and previous, history', () => {
  const lines = ['a needle', 'Needle and needle', 'none', 'needles'];

  it('finds every match, ignoring case unless asked', () => {
    expect(at(findMatches(lines, 'needle', plain))).toEqual([
      { line: 0, from: 2, to: 8 }, { line: 1, from: 0, to: 6 }, { line: 1, from: 11, to: 17 }, { line: 3, from: 0, to: 6 },
    ]);
    expect(at(findMatches(lines, 'needle', { ...plain, caseSensitive: true })).length).toBe(3);
  });

  it('matches whole words only with Match Whole Word, letters and digits beyond ASCII included', () => {
    expect(at(findMatches(lines, 'needle', { ...plain, wholeWord: true })).map((each) => each.line)).toEqual([0, 1, 1]);
    expect(at(findMatches(['café', 'caféine'], 'café', { ...plain, wholeWord: true }))).toEqual([{ line: 0, from: 0, to: 4 }]);
  });

  it('takes the query as text unless Use Regular Expression is on, and says why a pattern is invalid', () => {
    expect(findMatches(lines, '', plain)).toEqual([]);
    expect(at(findMatches(['a.b', 'axb'], '.', plain))).toEqual([{ line: 0, from: 1, to: 2 }]);
    expect(at(findMatches(['a.b', 'axb'], 'a.b', { ...plain, regex: true })).length).toBe(2);
    const invalid = findMatches(lines, 'a(', { ...plain, regex: true });
    expect(invalid).toHaveProperty('error');
    expect(invalid.error).toMatch(/Invalid regular expression/);
    // An empty match is no result and does not stall.
    expect(findMatches(['abc'], 'x*', { ...plain, regex: true })).toEqual([]);
  });

  it('counts up to the limit and no further, on one line or across lines', () => {
    expect(findMatches(['aaaa', 'aa'], 'a', plain, undefined, 3).length).toBe(3);
    expect(at(findMatches(['aa', 'aa', 'aa'], 'a', plain, undefined, 3))).toEqual([
      { line: 0, from: 0, to: 1 }, { line: 0, from: 1, to: 2 }, { line: 1, from: 0, to: 1 },
    ]);
    expect(findMatches(['aaaa', 'aa'], 'a', plain).length).toBe(6);
  });

  it('counts the matches, and says where the current one is', () => {
    expect(findCount(-1, 3)).toBe('3 results');
    expect(findCount(0, 3)).toBe('1 of 3');
    expect(findCount(-1, 1)).toBe('1 result');
    expect(findCount(-1, 0)).toBe('No results');
  });

  it('steps to the next and previous match, wrapping at both ends', () => {
    expect(stepMatch(-1, 3, 1)).toBe(0);
    expect(stepMatch(2, 3, 1)).toBe(0);
    expect(stepMatch(0, 3, -1)).toBe(2);
    expect(stepMatch(-1, 3, -1)).toBe(2);
    expect(stepMatch(-1, 0, 1)).toBe(-1);
  });

  it('keeps a field\'s history newest last, without copies, at most 50', () => {
    expect(pushHistory(['a', 'b'], 'a')).toEqual(['b', 'a']);
    expect(pushHistory(['a'], '')).toEqual(['a']);
    expect(pushHistory(Array.from({ length: 50 }, (_, i) => String(i)), 'new').length).toBe(50);
  });
});

/** @covers REQ-DIF-110 */
describe('UT-DIF-110 — the replacement', () => {
  const [match] = findMatches(['let fooBar = 1'], '(foo)(Bar)', { ...plain, regex: true });

  it('takes $1, $& and $$ with Use Regular Expression on, and the text as it is without', () => {
    expect(replacementFor('$2$1 $& $$', match, { regex: true, preserveCase: false })).toBe('Barfoo fooBar $');
    expect(replacementFor('$2$1', match, { regex: false, preserveCase: false })).toBe('$2$1');
  });

  it('takes a group that did not match as empty, and leaves a number past the groups as it was typed', () => {
    const [optional] = findMatches(['let foo = 1'], '(foo)(Bar)?', { ...plain, regex: true });
    expect(optional.groups).toEqual(['foo', 'foo', '']);
    expect(replacementFor('[$2|$1|$3|$12]', optional, { regex: true, preserveCase: false })).toBe('[|foo|$3|$12]');
  });

  it('keeps the match\'s case with Preserve Case', () => {
    expect(preserveCase('pin', 'NEEDLE')).toBe('PIN');
    expect(preserveCase('Pin', 'needle')).toBe('pin');
    expect(preserveCase('pin', 'Needle')).toBe('Pin');
    expect(preserveCase('pIn', 'nEeDlE')).toBe('pIn');
    expect(preserveCase('', 'NEEDLE')).toBe('');
    expect(preserveCase('pin', '')).toBe('pin');
    // In the widget the replacement is made first, then given the match's case.
    const [upper] = findMatches(['FOOBAR'], '(foo)(bar)', { ...plain, regex: true });
    expect(replacementFor('$2x', upper, { regex: true, preserveCase: true })).toBe('BARX');
    expect(replacementFor('pin', findMatches(['NEEDLE'], 'needle', plain)[0], { regex: false, preserveCase: true })).toBe('PIN');
  });
});

/** @covers REQ-DIF-111 */
describe('UT-DIF-111 — Find in Selection limits the matches to the range', () => {
  const lines = Array.from({ length: 40 }, (_, i) => ([4, 19, 34].includes(i) ? `a needle on line ${i + 1}` : `line ${i + 1}`));

  it('counts only the matches wholly inside the range', () => {
    expect(at(findMatches(lines, 'needle', plain, { fromLine: 0, fromCh: 0, toLine: 9, toCh: 7 })).length).toBe(1);
    expect(at(findMatches(lines, 'needle', plain)).length).toBe(3);
    // A match cut by the range's end is out.
    expect(findMatches(['a needle'], 'needle', plain, { fromLine: 0, fromCh: 0, toLine: 0, toCh: 5 })).toEqual([]);
  });
});
