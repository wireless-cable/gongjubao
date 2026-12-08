/**
 * UT-RWR-064 — a pushed commit: Modify and Drop go on after a warning, every other rewrite still refuses, and a push
 * rejected because of the rewrite does not offer the update that would undo it.
 */
import { describe, it, expect } from 'vitest';
import { render } from './render.mjs';
import { mayRewrite, REWRITE_ACTIONS, pushedWarning } from '../src/core/rewrite/guard.ts';
import { rewrittenSincePush, rewrittenRejection } from '../src/core/sync/push.ts';

const pushed = { abbreviated: 'd7184cd0', branch: 'work', parents: 1, onCurrentBranch: true, pushed: true, protectedPatterns: ['main'], operation: 'none', dirty: false, mergesAbove: 0 };

/** @covers REQ-RWR-064 */
describe('UT-RWR-064 — Modify and Drop of a pushed commit warn; the rest refuse', () => {
  it('allows Modify and Drop with the pushed mark, and refuses every other rewrite as before', () => {
    expect(mayRewrite(REWRITE_ACTIONS.modify, pushed)).toEqual({ allowed: true, pushed: true });
    expect(mayRewrite(REWRITE_ACTIONS.drop, pushed)).toEqual({ allowed: true, pushed: true });
    expect(mayRewrite(REWRITE_ACTIONS.drop, { ...pushed, pushed: false })).toEqual({ allowed: true });
    for (const id of Object.keys(REWRITE_ACTIONS).filter((each) => each !== 'modify' && each !== 'drop')) {
      const verdict = mayRewrite(REWRITE_ACTIONS[id], pushed);
      expect(verdict.allowed, id).toBe(false);
      expect(render(verdict.reason), id).toContain('is already on the upstream');
    }
  });

  it('still refuses on a protected branch, before the pushed rule, and still refuses during an operation', () => {
    expect(render(mayRewrite(REWRITE_ACTIONS.drop, { ...pushed, branch: 'main' }).reason)).toBe('Cannot Drop Commits: main is protected');
    expect(render(mayRewrite(REWRITE_ACTIONS.modify, { ...pushed, operation: 'merge' }).reason)).toBe('Cannot Modify Commit during merge');
    expect(mayRewrite(REWRITE_ACTIONS.modify, { ...pushed, parents: 2 }).allowed).toBe(false);
  });

  it('words the warning as the mockup does', () => {
    // The modal's title is the fact, the rest its detail.
    const warned = (kind, later) => { const { text, detail } = pushedWarning(kind, 'd7184cd0', 'origin/main', later); return [render(text), render(detail)]; };
    expect(warned('modify', 2)).toEqual(['d7184cd0 is already on origin/main.', 'Modifying it rewrites it and the 2 commits after it; publishing the result needs a force push to origin/main, which overwrites what the remote has and breaks anyone who has already pulled it.']);
    expect(warned('drop', 1)).toEqual(['d7184cd0 is already on origin/main.', 'Dropping it rewrites the 1 commit after it; publishing the result needs a force push to origin/main, which overwrites what the remote has and breaks anyone who has already pulled it.']);
    expect(warned('modify', 0)[1]).toMatch(/^Modifying it rewrites it; publishing/);
  });

  it('takes a rejection for the branch\'s own rewrite only when the remote-tracking tip is a place the branch was and left', () => {
    const reflog = 'aaaa\nbbbb\ncccc\n';
    expect(rewrittenSincePush(reflog, 'bbbb', false)).toBe(true);
    // The remote moved on (a commit this branch never had): an ordinary rejection.
    expect(rewrittenSincePush(reflog, 'dddd', false)).toBe(false);
    // Still contained: nothing was rewritten.
    expect(rewrittenSincePush(reflog, 'bbbb', true)).toBe(false);
    expect(rewrittenSincePush(reflog, null, false)).toBe(false);
    expect(rewrittenSincePush('', 'bbbb', false)).toBe(false);
    expect(render(rewrittenRejection('work', 'origin', 'work'))).toBe('work was rewritten here after it was pushed, so origin/work still has the old commits. Updating would bring them back; publish the rewrite with a force push, or leave it as it is.');
  });
});
