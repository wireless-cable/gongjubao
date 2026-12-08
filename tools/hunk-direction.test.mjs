/**
 * UT-DIF-045, UT-DIF-046 — which way a hunk goes, and what the checks mean.
 *
 * @covers REQ-DIF-045, REQ-DIF-046
 */

import { describe, it, expect } from 'vitest';
import {
  ancestryArgs, actionFor, hunkVerdict, alreadyMessage, olderFirst,
} from '../src/core/diff/hunk-direction.ts';

describe('UT-DIF-045 — the action a comparison offers', () => {
  it('offers Revert when the right-hand side is already in HEAD', () => {
    expect(actionFor('a1b2c3d', true)).toBe('revert');
  });

  it('offers Apply when it is not — ahead of HEAD, or another branch', () => {
    expect(actionFor('a1b2c3d', false)).toBe('apply');
  });

  it('offers neither decision when the right-hand side is not a commit', () => {
    // A comparison against the working tree or the index. Guessing would be worse than
    // saying nothing, so the menu keeps the behaviour it had before REQ-DIF-045: both.
    expect(actionFor(null, false)).toBe('none');
    expect(actionFor(null, true)).toBe('none');
    expect(actionFor('', true)).toBe('none');
  });

  it('puts --end-of-options before the ref, which is the point of using it', () => {
    // A branch named `--all` reaches this from a diff URI, not from a menu. The guard is
    // only a guard if nothing can be read as a flag after it.
    const args = ancestryArgs('--all');
    expect(args).toEqual(['merge-base', '--is-ancestor', '--end-of-options', '--all', 'HEAD']);
    expect(args.indexOf('--end-of-options')).toBeLessThan(args.indexOf('--all'));
  });

  it('asks the ancestry question of a named revision, not only of HEAD', () => {
    // The ordering sweep asks "is b older than a", which is the same question against a
    // second revision rather than HEAD. One builder, so the guard cannot be there for one
    // caller and missing for the other.
    expect(ancestryArgs('--all', 'feature')).toEqual(
      ['merge-base', '--is-ancestor', '--end-of-options', '--all', 'feature']);
  });

  it('puts the older revision on the left, whichever order it was picked in', () => {
    // REQ-DIF-045 reads the right-hand side as the newer one. Picking the newer revision
    // first used to leave it on the left, so the menu offered Apply for content the working
    // tree already held.
    expect(olderFirst('new', 'old', true)).toEqual(['old', 'new']);
  });

  it('keeps the given order when neither revision is the other\'s ancestor', () => {
    // Two tips of diverged branches. There is no older one to find, and inventing an order
    // is worse than keeping the one that was asked for.
    expect(olderFirst('mine', 'theirs', false)).toEqual(['mine', 'theirs']);
  });
});

describe('UT-DIF-046 — what the two checks mean together', () => {
  it('proceeds when the patch fits the way it was asked to go', () => {
    expect(hunkVerdict(true, false)).toBe('proceed');
    // Forward wins even where both fit: a no-op hunk is not a reason to refuse.
    expect(hunkVerdict(true, true)).toBe('proceed');
  });

  it('calls it already done when only the reverse fits', () => {
    expect(hunkVerdict(false, true)).toBe('already');
  });

  it('keeps git words when the patch fits in neither direction', () => {
    // The file has moved on for some other reason, and git names the file and the line.
    expect(hunkVerdict(false, false)).toBe('refused');
  });

  it('says which of the two already happened', () => {
    expect(alreadyMessage('apply').message).toBe('This change is already applied.');
    expect(alreadyMessage('revert').message).toBe('This change is already reverted.');
    // Whole sentences with no arguments to interpolate — REQ-A11Y-020 forbids assembling
    // a user-visible string from fragments.
    expect(alreadyMessage('apply').args).toEqual([]);
  });
});
