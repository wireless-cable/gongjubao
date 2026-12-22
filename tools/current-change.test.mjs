/**
 * UT-DIF-128 — the current change's tag: the state as its box draws it, the word, and what Space does.
 *
 * @covers REQ-DIF-128
 *
 * Pure, `spaceTag` of `src/core/diff/stage-boxes.ts`. The words are the host's; here they are tokens, so the test sees
 * which one is picked.
 */
import { describe, it, expect } from 'vitest';
import { spaceTag } from '../src/core/diff/stage-boxes.ts';

const TEXT = {
  notStaged: 'NOT', staged: 'ON', linesStaged: '{0}/{1}', differently: 'DIFF',
  stage: 'STAGE', unstage: 'UNSTAGE', stageRest: 'REST', line: 'LINE', change: 'C {0}/{1}', says: 'SPACE {0}', saveFirst: 'SAVE', wait: 'WAIT',
};

describe('UT-DIF-128 — the current change\'s tag', () => {
  it('says not staged and that Space stages, for an empty box', () => {
    expect(spaceTag({ staged: [false, false], differently: false }, TEXT)).toEqual({ glyph: 'off', word: 'NOT', action: 'STAGE' });
  });

  it('says staged and that Space unstages, for a ticked box', () => {
    expect(spaceTag({ staged: [true, true, true], differently: false }, TEXT)).toEqual({ glyph: 'on', word: 'ON', action: 'UNSTAGE' });
  });

  it('counts the staged lines and says that Space stages the rest, for a partly ticked box', () => {
    expect(spaceTag({ staged: [true, false, false], differently: false }, TEXT)).toEqual({ glyph: 'mixed', word: '1/3', action: 'REST' });
  });

  it('says staged differently and that Space stages what is seen', () => {
    expect(spaceTag({ staged: [true, true], differently: true }, TEXT)).toEqual({ glyph: 'mixed', word: 'DIFF', action: 'STAGE' });
  });

  it('has no tag for a block of no lines, which has nothing to stage (not "staged")', () => {
    expect(spaceTag({ staged: [], differently: false }, TEXT)).toBeUndefined();
  });

  it('has no glyph without a box (Unstaged Changes Only): not staged, Space stages', () => {
    expect(spaceTag(undefined, TEXT)).toEqual({ glyph: null, word: 'NOT', action: 'STAGE' });
  });
});
