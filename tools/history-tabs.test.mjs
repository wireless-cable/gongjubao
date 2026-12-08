/**
 * The History view's tabs — UT-HIS-022, UT-HIS-023.
 *
 * REQ-HIS-023 supersedes the withdrawn REQ-HIS-013.
 */

import { describe, it, expect } from 'vitest';
import {
  initialTabs, follow, pin, close, activate, isFollowing, shouldRefollow,
} from '../src/core/history/tabs.ts';

const kinds = (state) => state.tabs.map((tab) => tab.kind);
const paths = (state) => state.tabs.map((tab) => tab.path);

/** @covers REQ-HIS-022 */
describe('UT-HIS-022 — the following tab tracks the active editor', () => {
  it('starts with exactly one tab, and it is the following one', () => {
    const state = initialTabs();
    expect(kinds(state)).toEqual(['following']);
    expect(state.tabs[0].path).toBeNull();
    expect(isFollowing(state)).toBe(true);
  });

  it('shows an empty state rather than disappearing when no editor is open', () => {
    // REQ-HIS-023 makes it permanent, so "no editor" is a tab with no path — not no tab.
    expect(follow(initialTabs(), null).tabs).toHaveLength(1);
  });

  it('moves with the editor', () => {
    const state = follow(follow(initialTabs(), 'a.ts'), 'b.ts');
    expect(paths(state)).toEqual(['b.ts']);
  });

  it('never moves a pinned tab', () => {
    // The whole point of pinning: following the editor must not drag a chosen history
    // along with it. This is the half the withdrawn REQ-HIS-013 could not do.
    const pinned = pin(initialTabs(), 'pinned.ts', 3);
    const after = follow(pinned, 'other.ts');
    expect(paths(after)).toEqual(['other.ts', 'pinned.ts']);
  });

  it('stops tracking while a pinned tab is in front', () => {
    expect(isFollowing(pin(initialTabs(), 'x.ts', 3))).toBe(false);
    expect(isFollowing(activate(pin(initialTabs(), 'x.ts', 3), 0))).toBe(true);
  });
});

/** @covers REQ-HIS-023 */
describe('UT-HIS-023 — a bounded set of pinned tabs', () => {
  const three = () => {
    let state = initialTabs();
    for (const path of ['a.ts', 'b.ts', 'c.ts']) state = pin(state, path, 3);
    return state;
  };

  it('pins up to the cap', () => {
    const state = three();
    expect(kinds(state)).toEqual(['following', 'pinned', 'pinned', 'pinned']);
    expect(paths(state)).toEqual([null, 'a.ts', 'b.ts', 'c.ts']);
  });

  it('replaces the least recently used past the cap — the acceptance, verbatim', () => {
    const fourth = pin(three(), 'd.ts', 3);
    expect(paths(fourth)).toEqual([null, 'b.ts', 'c.ts', 'd.ts']);
    expect(kinds(fourth).filter((kind) => kind === 'pinned')).toHaveLength(3);
  });

  it('evicts by use, not by age of opening', () => {
    // `a.ts` was opened first but touched most recently, so `b.ts` is the one that goes.
    const used = activate(three(), 1);
    const fourth = pin(used, 'd.ts', 3);
    expect(paths(fourth)).toContain('a.ts');
    expect(paths(fourth)).not.toContain('b.ts');
  });

  it('raises an already-pinned tab rather than opening a second', () => {
    // This is the part of the withdrawn REQ-HIS-013 that was right, and is kept.
    const again = pin(three(), 'a.ts', 3);
    expect(paths(again)).toEqual([null, 'a.ts', 'b.ts', 'c.ts']);
    expect(again.active).toBe(1);
  });

  it('never evicts the following tab', () => {
    let state = initialTabs();
    for (const path of ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']) state = pin(state, path, 2);
    expect(kinds(state)).toEqual(['following', 'pinned', 'pinned']);
  });

  it('refuses to close the following tab, however it is asked', () => {
    // It has no close affordance in the chrome, but a command, a keybinding or a middle
    // click can all reach a close the chrome does not offer. Permanent means permanent.
    const state = three();
    expect(close(state, 0)).toBe(state);
    expect(kinds(close(state, 0))).toContain('following');
  });

  it('closes a pinned tab', () => {
    const after = close(three(), 2);
    expect(paths(after)).toEqual([null, 'a.ts', 'c.ts']);
  });

  it('keeps a selection history distinct from the whole file', () => {
    // REQ-HIS-010's range history opens as a pinned tab like any other — and lines 10-20
    // of a file is not the same history as the file.
    let state = pin(initialTabs(), 'a.ts', 3);
    state = pin(state, 'a.ts', 3, { start: 10, end: 20 });
    expect(state.tabs.filter((tab) => tab.kind === 'pinned')).toHaveLength(2);
    // And re-requesting the same range raises that one rather than opening a third.
    const again = pin(state, 'a.ts', 3, { start: 10, end: 20 });
    expect(again.tabs.filter((tab) => tab.kind === 'pinned')).toHaveLength(2);
  });

  it('treats a cap below one as a mistake, not as an instruction', () => {
    // The user asked for this history; honouring a nonsense number over the request would
    // lose it silently.
    const state = pin(initialTabs(), 'a.ts', 0);
    expect(paths(state)).toEqual([null, 'a.ts']);
  });
});

/**
 * UT-HIS-034 — a file open before discovery finished is followed once it can be.
 *
 * @covers REQ-HIS-034
 */
describe('UT-HIS-034 — re-following when the repositories arrive late', () => {
  const state = (over = {}) => ({ tracking: true, hasSubject: false, hasActiveEditor: true, ...over });

  it('re-follows when the follow found nothing and there is an editor to resolve', () => {
    // The reload race itself: the view followed while `locate` could not name a repository,
    // so it has no subject, and the editor VS Code restored is still sitting there.
    expect(shouldRefollow(state())).toBe(true);
  });

  it('does not re-follow once a subject is held', () => {
    // The repository set changes on every rescan. Re-running `git log --follow` for a view
    // that is already showing the right file is REQ-HIS-022's cost with none of its reason.
    expect(shouldRefollow(state({ hasSubject: true }))).toBe(false);
  });

  it('does not re-follow for a view nobody is looking at', () => {
    expect(shouldRefollow(state({ tracking: false }))).toBe(false);
  });

  it('does not re-follow with no editor to resolve', () => {
    // Nothing to find: without this the view would republish on every rescan to say so.
    expect(shouldRefollow(state({ hasActiveEditor: false }))).toBe(false);
  });
});
