/**
 * The side-by-side two-column comparison's model — UT-DIF-073 and UT-DIF-070.
 *
 * @covers REQ-DIF-073, REQ-DIF-070, REQ-DIF-074
 */

import { describe, it, expect } from 'vitest';
import {
  twoWayData, applyBlock, actionTarget, canApply, joinLines, textProblem, isEditable, paneHeading, overLimit,
} from '../src/core/diff/two-way.ts';
import { render } from './render.mjs';

const pane = (text, role) => ({ title: role, detail: role, text, role });
const lines = (text) => text.split('\n').filter((_, i, all) => i < all.length - 1 || all[i] !== '');

describe('UT-DIF-073 — block actions, as the side-by-side view\'s arrows', () => {
  const left = 'a\nold\nc\n';
  const right = 'a\nnew\nextra\nc\n';
  const data = twoWayData(pane(left, 'index'), pane(right, 'working'));
  const [chunk] = data.chunks;
  const both = { a: lines(left), b: lines(right) };

  it('finds the one changed block', () => {
    expect(data.chunks).toHaveLength(1);
    expect(chunk).toMatchObject({ a: [1, 2], b: [1, 3] });
  });

  it('replaces the other side\'s block with this one (click)', () => {
    expect(applyBlock(both, chunk, 'b', 'replace')).toEqual(['a', 'new', 'extra', 'c']);
    expect(applyBlock(both, chunk, 'a', 'replace')).toEqual(['a', 'old', 'c']);
  });

  it('deletes the block from its own side (Shift+click)', () => {
    expect(actionTarget('delete', 'b')).toBe('b');
    expect(applyBlock(both, chunk, 'b', 'delete')).toEqual(['a', 'c']);
  });

  it('inserts above or below the other side\'s block and keeps both (Ctrl+click)', () => {
    expect(applyBlock(both, chunk, 'b', 'copyUp')).toEqual(['a', 'new', 'extra', 'old', 'c']);
    expect(applyBlock(both, chunk, 'b', 'copyDown')).toEqual(['a', 'old', 'new', 'extra', 'c']);
  });

  it('never targets a commit, which is history', () => {
    const commit = twoWayData(pane(left, 'commit'), pane(right, 'working'));
    expect(canApply(commit, 'replace', 'b')).toBe(false);
    expect(canApply(commit, 'replace', 'a')).toBe(true);
    expect(canApply(commit, 'delete', 'a')).toBe(false);
    expect(isEditable('index')).toBe(true);
    expect(isEditable('empty')).toBe(false);
  });

  it('writes the lines back with the file\'s own line ending and final newline', () => {
    expect(joinLines(['a', 'b'], 'x\r\ny\r\n')).toBe('a\r\nb\r\n');
    expect(joinLines(['a', 'b'], 'x\ny')).toBe('a\nb');
    expect(joinLines([], 'x\n')).toBe('');
  });
});

describe('UT-DIF-070 — what is not text goes to VS Code\'s own diff', () => {
  it('says so for a NUL byte, as git decides binary', () => {
    expect(render(textProblem(['text', 'bin\0ary']))).toContain('binary');
    expect(textProblem(['text', 'more text'])).toBeNull();
  });

  it('is over the size bound when either side exceeds diffEditor.maxFileSize, in megabytes', () => {
    const mb = 1024 * 1024;
    expect(overLimit([10, 50 * mb + 1], 50)).toBe(true);
    expect(overLimit([50 * mb, 50 * mb], 50)).toBe(false);
    // VS Code's own reading of the setting: 0 is no limit.
    expect(overLimit([10 * 1024 * mb, 1], 0)).toBe(false);
    // A size that could not be found never refuses.
    expect(overLimit([null, null], 1)).toBe(false);
    expect(overLimit([null, 2 * mb], 1)).toBe(true);
  });
});

describe('UT-DIF-074 — each column says which version it is', () => {
  it('names the path with a short hash, Index, or Working Tree', () => {
    expect(paneHeading('src/a.ts', { kind: 'commit', rev: '1a2b3c4d5e6f7a8b9c0d1a2b3c4d5e6f7a8b9c0d' })).toBe('src/a.ts @ 1a2b3c4');
    expect(paneHeading('src/a.ts', { kind: 'commit', rev: 'HEAD' })).toBe('src/a.ts @ HEAD');
    expect(paneHeading('src/a.ts', { kind: 'index' })).toBe('src/a.ts — Staged');
    expect(paneHeading('src/a.ts', { kind: 'working' })).toBe('src/a.ts — Local');
  });
});
