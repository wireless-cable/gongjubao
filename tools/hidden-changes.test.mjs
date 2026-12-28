/**
 * Hide a file or folder from the Changes tree — UT-CMT-082 (REQ-CMT-082).
 */
import { describe, it, expect } from 'vitest';
import {
  HIDDEN_FILE, parseHidden, isHidden, withHidden, withoutHidden, hiddenExcludes,
  hiddenDescription, hiddenCount, notCommitted, notStashed, hiddenStaged,
} from '../src/core/changes/hidden.ts';
import { stashPathsArgs } from '../src/core/stash/rows.ts';
import { render } from './render.mjs';

describe('UT-CMT-082 — hidden changes', () => {
  it('keeps the list in .git/info/, one path per line, a folder with its slash', () => {
    expect(HIDDEN_FILE).toBe('info/gongjubao-hidden');
    expect(parseHidden('build/\n\n# a note\nnotes/scratch.md\r\n  \n')).toEqual(['build/', 'notes/scratch.md']);
  });

  it('hides a folder\'s descendants and a file itself, nothing that only shares a prefix', () => {
    const hidden = ['build/', 'notes/scratch.md'];
    expect(isHidden('build/out.js', hidden)).toBe(true);
    expect(isHidden('build/deep/x', hidden)).toBe(true);
    expect(isHidden('notes/scratch.md', hidden)).toBe(true);
    expect(isHidden('buildx/out.js', hidden)).toBe(false);
    expect(isHidden('build', hidden)).toBe(false);
    expect(isHidden('notes/scratch.md.bak', hidden)).toBe(false);
    expect(hiddenCount(['build/a', 'src/b', 'notes/scratch.md'], hidden)).toBe(2);
  });

  it('adds and removes lines without touching the others', () => {
    expect(withHidden('', 'build/')).toBe('build/\n');
    expect(withHidden('a.txt\n', 'build/')).toBe('a.txt\nbuild/\n');
    expect(withHidden('a.txt', 'a.txt')).toBe('a.txt');
    expect(withoutHidden('# mine\nbuild/\na.txt\n', 'build/')).toBe('# mine\na.txt\n');
  });

  it('never writes a name with a line break, which would be two entries', () => {
    for (const path of ['build.log\nsrc/', 'build.log\rsrc/', 'a\r\nb']) expect(withHidden('a.txt\n', path)).toBe('a.txt\n');
  });

  it('leaves hidden paths out of Stage All and Stash All as literal excludes', () => {
    expect(hiddenExcludes(['build/', 'star*.md'])).toEqual([':(exclude,literal)build', ':(exclude,literal)star*.md']);
    expect(stashPathsArgs({ message: 'm', paths: [], exclude: ['build/'] }))
      .toEqual(['stash', 'push', '-m', 'm', '--', ':(exclude,literal)build']);
  });

  it('says how many are hidden, and what Commit and Stash All left out', () => {
    expect(render(hiddenDescription(3))).toBe('3 hidden');
    expect(render(notCommitted(3))).toBe('3 hidden changes were not committed.');
    expect(render(notCommitted(1))).toBe('1 hidden change was not committed.');
    expect(render(notStashed(2))).toBe('2 hidden changes were not stashed.');
    expect(render(hiddenStaged(2))).toBe('Commit was not started: 2 hidden changes are staged, and Commit leaves hidden changes out. Unstage or unhide them first.');
    expect(render(hiddenStaged(1))).toBe('Commit was not started: 1 hidden change is staged, and Commit leaves hidden changes out. Unstage or unhide it first.');
  });
});
