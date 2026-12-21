/**
 * UT-CMT-110 — Always Take Incoming: the list of marks, what each covers, and the words of the messages.
 *
 * @covers REQ-CMT-110, REQ-SYN-044
 */
import { describe, it, expect, vi } from 'vitest';
import { marksCovering, parseMarks, pathMark, incomingTest, patternMarks, suggestedPattern, takenMessages, wideMarksRemoved, withMark, withoutMark } from '../src/core/changes/incoming.ts';
import { renderMessage } from '../src/core/l10n/render.ts';

// Each pattern that is compiled goes through here.
const compiled = vi.hoisted(() => []);
vi.mock('../src/core/changes/path-filter.ts', async (original) => {
  const real = await original();
  return { ...real, globOf: (pattern) => { compiled.push(pattern); return real.globOf(pattern); } };
});
const takesIncoming = (path, marks) => incomingTest(marks)(path);
const en = (value) => renderMessage(value, (pattern) => pattern, 'en');

describe('UT-CMT-110 — the marks of Always Take Incoming', () => {
  it('gives back every name it can hold, and refuses one with a line break', () => {
    for (const path of ['a.txt', 'two words.txt', ' lead', 'trail ', '#hash', ':(glob)*', 'gen/', ' odd/']) {
      const marks = parseMarks(withMark('', pathMark(path)));
      expect(marks).toHaveLength(1);
      expect(takesIncoming(path, marks), path).toBe(true);
      expect(takesIncoming(`x${path}`, marks), path).toBe(false);
    }
    expect(pathMark('a\nb')).toBeNull();
  });

  it('covers a file by its whole path, a folder with all in it, case included', () => {
    expect(takesIncoming('gen/deep/a.txt', ['gen/'])).toBe(true);
    expect(takesIncoming('gen/deep/', ['gen/'])).toBe(true);
    expect(takesIncoming('generated/a.txt', ['gen/'])).toBe(false);
    expect(takesIncoming('gen', ['gen/'])).toBe(false);
    expect(takesIncoming('sub/a.txt', ['a.txt'])).toBe(false);
    expect(takesIncoming('A.txt', ['a.txt'])).toBe(false);
    // Only names with a wildcard are patterns.
    expect(takesIncoming('abc', ['a*c'])).toBe(false);
  });

  it('covers by a pattern, with a folder only when all in it is covered', () => {
    expect(takesIncoming('deep/b.lock', [...patternMarks('*.lock')])).toBe(true);
    expect(takesIncoming('b.LOCK', [...patternMarks('*.lock')])).toBe(false);
    expect(takesIncoming('b.locks', [...patternMarks('*.lock')])).toBe(false);
    expect(takesIncoming('deep/', [...patternMarks('*.lock')])).toBe(false);
    expect(takesIncoming('gen/', [...patternMarks('gen/**')])).toBe(true);
    expect(takesIncoming('gen/', [...patternMarks('gen/*')])).toBe(false);
    // A plain word is a whole name, not a part of one: a mark never covers more than it says.
    expect(takesIncoming('my-package.json', [...patternMarks('package.json')])).toBe(false);
    expect(takesIncoming('app/package.json', [...patternMarks('package.json')])).toBe(true);
  });

  it('keeps the user\'s own lines, adds a mark once, and takes off only that one', () => {
    const text = '# mine\na.txt\n\ngen/';
    expect(withMark(text, 'a.txt')).toBe(text);
    expect(withMark(text, 'b.txt')).toBe('# mine\na.txt\n\ngen/\nb.txt\n');
    expect(withoutMark(text, 'a.txt')).toBe('# mine\n\ngen/');
    expect(parseMarks('a.txt\r\n:(glob)\r\n  \r\n#x')).toEqual(['a.txt']);
    expect(marksCovering('gen/a.txt', ['gen/', 'gen/a.txt', ':(glob)*.txt', 'b'])).toEqual(['gen/', 'gen/a.txt', ':(glob)*.txt']);
  });

  it('compiles each pattern once, whatever the number of paths', () => {
    compiled.length = 0;
    const marks = Array.from({ length: 100 }, (_, at) => `:(glob)*.x${at}`);
    const takes = incomingTest(marks);
    const paths = Array.from({ length: 200 }, (_, at) => `src/${at}.x${at}`);
    expect(paths.filter(takes)).toHaveLength(100);
    expect(compiled).toHaveLength(100);
  });

  it('splits a typed text at its commas, and refuses a line break', () => {
    expect(patternMarks(' *.lock, gen/** ,')).toEqual([':(glob)*.lock', ':(glob)gen/**']);
    expect(patternMarks(' , ')).toEqual([]);
    expect(patternMarks('a\nb')).toBeNull();
  });

  it('offers the files of a kind, or the name', () => {
    expect(['a/b.lock', 'Makefile', '.env', 'src/gen.d/', ''].map(suggestedPattern)).toEqual(['*.lock', 'Makefile', '.env', 'gen.d', '']);
  });

  it('names each file, and says which had nothing to copy', () => {
    const held = [{ rev: 'S', staged: false }];
    const said = (...taken) => Object.fromEntries(Object.entries(takenMessages(taken, 'app', (path) => path)).map(([key, each]) => [key, en(each)]));
    expect(said({ path: 'a', versions: held }, { path: 'b', versions: [] })).toEqual({
      replaced: 'Replaced your version of 1 file in app with the incoming one. A copy is kept for 30 days. File: a.',
      restored: 'Restored 1 file in app that you had deleted, with the incoming version. File: b.',
    });
    expect(said({ path: 'a', versions: held }, { path: 'c', versions: held })).toEqual({
      replaced: 'Replaced your versions of 2 files in app with the incoming ones. A copy of each is kept for 30 days. Files: a and c.' });
    expect(said({ path: 'a', versions: [] }, { path: 'c', versions: [] })).toEqual({
      restored: 'Restored 2 files in app that you had deleted, with the incoming versions. Files: a and c.' });
    expect(en(wideMarksRemoved(['gen/', ':(glob)*.lock']))).toBe('Removed 2 marks that also covered other files: gen/ and *.lock.');
  });
});
