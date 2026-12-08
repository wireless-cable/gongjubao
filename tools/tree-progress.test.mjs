/**
 * UT-LOG-130 — a tree view's progress bar only for a load past the clock (DESIGN §8.1).
 *
 * @covers REQ-LOG-130
 *
 * *"A load that ends within 300 ms MUST NOT dim or animate (no flicker on quick refreshes)."* A tree
 * view cannot be dimmed, so its whole indicator is its progress bar: shown once the load has lasted
 * 300 ms (`TREE_PROGRESS_AFTER_MS`), for as long as the load runs after that, and never for a quicker one.
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { afterClock, TREE_PROGRESS_AFTER_MS as SPINNER_AFTER_MS } from '../src/core/notify/after-clock.ts';

describe('UT-LOG-130 — a tree view\'s progress bar only for a load past the clock', () => {
  afterEach(() => vi.useRealTimers());
  /** A load the test ends by hand, at a time it chose on the fake clock. */
  const deferred = () => {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
    return { promise, resolve, reject };
  };

  it('is REQ-LOG-130\'s 300 ms', () => expect(SPINNER_AFTER_MS).toBe(300));

  it('shows nothing for a load that ends before the clock (the control: the work still answers)', async () => {
    vi.useFakeTimers();
    const shown = [];
    const load = deferred();
    const answer = afterClock(load.promise, (until) => shown.push(until));
    await vi.advanceTimersByTimeAsync(SPINNER_AFTER_MS - 1);
    load.resolve('rows');
    expect(await answer).toBe('rows');
    await vi.advanceTimersByTimeAsync(SPINNER_AFTER_MS * 3);
    expect(shown).toEqual([]);
  });

  it('shows the bar from the clock until the load ends, and passes its answer and its failure on', async () => {
    vi.useFakeTimers();
    let ended = false;
    const shown = [];
    const load = deferred();
    const answer = afterClock(load.promise, (until) => { shown.push('shown'); void until.then(() => { ended = true; }); });
    await vi.advanceTimersByTimeAsync(SPINNER_AFTER_MS - 1);
    expect(shown).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(shown).toEqual(['shown']);
    await vi.advanceTimersByTimeAsync(500);
    expect(ended).toBe(false);
    load.resolve('rows');
    expect(await answer).toBe('rows');
    await vi.advanceTimersByTimeAsync(0);
    expect(ended).toBe(true);
    // A load that fails ends the bar too, and the caller still sees the failure.
    let failedEnded = false;
    const failing = deferred();
    const caught = afterClock(failing.promise, (until) => { void until.then(() => { failedEnded = true; }); }).catch((error) => error.message);
    await vi.advanceTimersByTimeAsync(SPINNER_AFTER_MS + 10);
    failing.reject(new Error('git failed'));
    expect(await caught).toBe('git failed');
    await vi.advanceTimersByTimeAsync(0);
    expect(failedEnded).toBe(true);
  });
});
