/**
 * UT-GIT-040 — a git read that does not answer is said, with core.fsmonitor named.
 *
 * @covers REQ-GIT-040
 */
import { describe, it, expect } from 'vitest';
import { GIT_DEADLINE_MS, gitDeadlineMs, testDeadline, statusDidNotAnswer, logDidNotAnswer, parseConfigOrigin } from '../src/core/git/deadline.ts';
import { render } from './render.mjs';

describe('UT-GIT-040 — what a stalled git read says', () => {
  it('names the deadline, and core.fsmonitor with its file when it is set', () => {
    expect(GIT_DEADLINE_MS).toBe(30_000);
    expect(render(statusDidNotAnswer())).toBe('git status did not answer in 30 s');
    expect(render(statusDidNotAnswer({ value: '/hooks/fsmon.sh', origin: '/repo/.git/config' })))
      .toBe('git status did not answer in 30 s (core.fsmonitor is /hooks/fsmon.sh, set in /repo/.git/config)');
    expect(render(logDidNotAnswer())).toContain('git did not answer in 30 s');
  });

  it('keeps 30 s outside a test host; a test host can shorten it and restore it', () => {
    expect(testDeadline(false)).toBeUndefined();
    expect(gitDeadlineMs()).toBe(30_000);
    const set = testDeadline(true);
    try {
      set(2_000);
      expect(gitDeadlineMs()).toBe(2_000);
      expect(render(statusDidNotAnswer())).toBe('git status did not answer in 2 s');
    } finally {
      set();
    }
    expect(gitDeadlineMs()).toBe(GIT_DEADLINE_MS);
  });

  it('reads `git config --show-origin` and nothing when the key is unset', () => {
    expect(parseConfigOrigin('file:/repo/.git/config\t/hooks/fsmon.sh\n'))
      .toEqual({ value: '/hooks/fsmon.sh', origin: '/repo/.git/config' });
    expect(parseConfigOrigin('file:/home/u/.gitconfig\ttrue\n')).toEqual({ value: 'true', origin: '/home/u/.gitconfig' });
    expect(parseConfigOrigin('')).toBeUndefined();
  });
});
