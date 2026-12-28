/**
 * Ignore patterns — UT-EDT-030, and the refusal REQ-EDT-031 requires.
 *
 * @covers REQ-EDT-030, REQ-EDT-031
 *
 * IT-EDT-030 (the line reaching the expected file) and IT-EDT-031 (the action being
 * unavailable in a real menu) need a running host and belong to the integration tier.
 */

import { describe, it, expect } from 'vitest';
import {
  ignorePattern, escapeSegment, appendPattern, trackedRefusal, IGNORE_TARGETS, gitignoreChoices,
} from '../src/core/ignore/pattern.ts';
import { render } from './render.mjs';

/** @covers REQ-EDT-030 */
describe('UT-EDT-030 — deriving the pattern', () => {
  it('names both files, and where each lives', () => {
    expect(IGNORE_TARGETS.gitignore).toMatchObject({ file: '.gitignore', relativeTo: 'workingTree', shared: true });
    expect(IGNORE_TARGETS.exclude).toMatchObject({ file: 'info/exclude', relativeTo: 'gitDir', shared: false });
  });

  it('anchors to the repository root, so one file is ignored and not every namesake', () => {
    expect(ignorePattern('build/out.log')).toBe('/build/out.log');
    // Without the anchor this would also ignore src/vendor/out.log, which nobody asked for.
    expect(ignorePattern('out.log')).toBe('/out.log');
  });

  it('marks a directory as one', () => {
    expect(ignorePattern('build', { directory: true })).toBe('/build/');
  });

  it('accepts a path however it was handed over', () => {
    expect(ignorePattern('./build/out.log')).toBe('/build/out.log');
    expect(ignorePattern('/build/out.log')).toBe('/build/out.log');
    expect(ignorePattern('build/')).toBe('/build');
  });

  it('reads a long run of slashes, spaces or line breaks one time', () => {
    const run = (text) => text.repeat(200_000);
    expect(ignorePattern(`a${run('/')}b`).length).toBe(200_003);
    expect(ignorePattern(`a${run(' ')}b `).endsWith('b\\ ')).toBe(true);
    for (const eol of ['\n', '\r\n']) expect(appendPattern(`a${run(eol)}b${eol}${eol}`, '/x').text.endsWith(`b${eol}/x${eol}`)).toBe(true);
    expect(appendPattern('a\r\r\n\r\n', '/x').text).toBe('a\r\r\n/x\r\n'.replace('\r\r', '\r\r'));
  });

  it('refuses a path that names nothing', () => {
    expect(() => ignorePattern('')).toThrow(/relative to the repository root/);
    expect(() => ignorePattern('/')).toThrow();
  });

  it('gives none for a name with a line break: the rest of the name would be a rule of its own', () => {
    for (const path of ['cache\n!.env', 'cache\r!.env', 'a\r\nb/c.log', '\n']) expect(ignorePattern(path)).toBeNull();
    expect(ignorePattern('cache\n!.env', { directory: true })).toBeNull();
  });

  it('escapes the characters that would turn the name into a glob', () => {
    // `[Debug]` is a character class matching one of D, e, b, u, g — not the directory.
    expect(ignorePattern('bin/[Debug]/app.exe')).toBe('/bin/\\[Debug\\]/app.exe');
    expect(ignorePattern('a*b.txt')).toBe('/a\\*b.txt');
    expect(ignorePattern('what?.txt')).toBe('/what\\?.txt');
    expect(escapeSegment('back\\slash')).toBe('back\\\\slash');
  });

  it('escapes a trailing space, which git would otherwise strip', () => {
    expect(ignorePattern('log dir/file ')).toBe('/log dir/file\\ ');
    // A space in the middle is ordinary and must not be touched.
    expect(ignorePattern('log dir/a b.txt')).toBe('/log dir/a b.txt');
  });

  it('leaves a leading # or ! harmless, because the anchor comes first', () => {
    expect(ignorePattern('#notes.txt').startsWith('/#')).toBe(true);
    expect(ignorePattern('!important.txt').startsWith('/!')).toBe(true);
  });
});

/** @covers REQ-EDT-030 */
describe('UT-EDT-030 — writing the pattern into the file', () => {
  it('appends to a file that already has content, keeping what is there', () => {
    const result = appendPattern('node_modules/\nout/\n', '/build/out.log');
    expect(result.added).toBe(true);
    expect(result.text).toBe('node_modules/\nout/\n/build/out.log\n');
    expect(result.line).toBe(2);
  });

  it('writes the first line of an ignore file that does not exist yet', () => {
    const result = appendPattern('', '/out.log');
    expect(result).toEqual({ text: '/out.log\n', added: true, line: 0 });
  });

  it('adds the newline a file without a trailing one is missing', () => {
    expect(appendPattern('out/', '/x').text).toBe('out/\n/x\n');
  });

  it('does not write a pattern that is already there', () => {
    const result = appendPattern('node_modules/\n/out.log\n', '/out.log');
    expect(result.added).toBe(false);
    expect(result.text).toBe('node_modules/\n/out.log\n');
    // It still says where the pattern is, so the editor can show it.
    expect(result.line).toBe(1);
  });

  it('follows the file it is appending to, rather than the platform', () => {
    const result = appendPattern('node_modules/\r\nout/\r\n', '/x');
    expect(result.text).toBe('node_modules/\r\nout/\r\n/x\r\n');
    expect(result.text.split('\n').every((line) => line === '' || line.endsWith('\r'))).toBe(true);
  });

  it('collapses the blank lines at the end rather than growing them', () => {
    expect(appendPattern('out/\n\n\n', '/x').text).toBe('out/\n/x\n');
  });

});

/** @covers REQ-EDT-030 */
describe('UT-EDT-030 — the two targets are distinct and complete', () => {

  it('says which one is shared, since that is the whole reason for the choice', () => {
    expect(IGNORE_TARGETS.gitignore.audience).toMatch(/everyone/);
    expect(IGNORE_TARGETS.exclude.audience).toMatch(/never committed/);
  });
});

/** @covers REQ-EDT-031 */
describe('UT-EDT-031 — refusing a tracked file', () => {
  it('names the command that would make ignoring it work', () => {
    const message = render(trackedRefusal(['src/app.ts']));
    expect(message).toContain('git rm --cached src/app.ts');
    expect(message).toContain('tracked');
  });

  it('refuses a whole selection in one sentence, listing the paths', () => {
    // The plural branch used to live in the adapter as a ternary, where the REQ-A11Y-020
    // lint — which only sees literals in an argument position — could not reach it.
    const message = render(trackedRefusal(['a.ts', 'b.ts', 'c.ts']));
    expect(message).toContain('3 of the selected files');
    expect(message).toContain('a.ts, b.ts, and c.ts');
    expect(message).not.toContain('git rm --cached');
  });
});

/** @covers REQ-EDT-060 */
describe('UT-EDT-060 — which .gitignore takes the pattern', () => {
  const existing = (...files) => (file) => files.includes(file);
  it('lists the existing ones from the file\'s folder up, then a new one in the folder; the pattern relative to each', () => {
    expect(gitignoreChoices('a/b/x.log', existing('a/.gitignore', '.gitignore'))).toEqual([
      { file: 'a/.gitignore', existing: true, relative: 'b/x.log' },
      { file: '.gitignore', existing: true, relative: 'a/b/x.log' },
      { file: 'a/b/.gitignore', existing: false, relative: 'x.log' },
    ]);
  });
  it('offers new ones at the root and in the folder when none exists', () => {
    expect(gitignoreChoices('a/x.log', existing())).toEqual([
      { file: '.gitignore', existing: false, relative: 'a/x.log' },
      { file: 'a/.gitignore', existing: false, relative: 'x.log' },
    ]);
  });
  it('has one target for a file at the root, so nothing to pick', () => {
    expect(gitignoreChoices('x.log', existing())).toEqual([{ file: '.gitignore', existing: false, relative: 'x.log' }]);
    expect(gitignoreChoices('x.log', existing('.gitignore'))).toEqual([{ file: '.gitignore', existing: true, relative: 'x.log' }]);
  });
});
