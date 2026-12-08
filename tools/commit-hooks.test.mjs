/**
 * REQ-CMT-095: a reviewed commit's hooks on Resume, the pure half. Tier 1, no git, no VS Code;
 * the hooks' order and inputs on real git are IT-CMT-095's.
 */
import { describe, it, expect } from 'vitest';
import { BEFORE_COMMIT, gatedCommitArgs, hookRunArgs, hookRunSupported, wrapped, wrapperScript } from '../src/core/review/commit-hooks.ts';
import { nextState } from '../src/core/review/protocol.ts';
import { dryRunAllowed, oneStepPlan } from '../src/core/review/plan.ts';

describe('UT-CMT-095 — the hooks Resume runs, the wrappers, the commit after, and the page\'s decisions', () => {
  it('runs the three hooks in git\'s order, with git\'s arguments', () => {
    expect(BEFORE_COMMIT).toEqual(['pre-commit', 'prepare-commit-msg', 'commit-msg']);
    expect(hookRunArgs('pre-commit', '/r/.git/COMMIT_EDITMSG')).toEqual(['hook', 'run', '--ignore-missing', 'pre-commit']);
    expect(hookRunArgs('prepare-commit-msg', '/r/.git/COMMIT_EDITMSG')).toEqual(['hook', 'run', '--ignore-missing', 'prepare-commit-msg', '--', '/r/.git/COMMIT_EDITMSG', 'message']);
    expect(hookRunArgs('commit-msg', '/r/.git/COMMIT_EDITMSG')).toEqual(['hook', 'run', '--ignore-missing', 'commit-msg', '--', '/r/.git/COMMIT_EDITMSG']);
  });

  it('only from git 2.36, where `git hook run` is', () => {
    expect(hookRunSupported({ major: 2, minor: 35, patch: 9 })).toBe(false);
    expect(hookRunSupported({ major: 2, minor: 36, patch: 0 })).toBe(true);
    expect(hookRunSupported(null)).toBe(false);
  });

  it('wraps every other hook, never a sample or one Resume ran, and quotes its path', () => {
    expect(wrapped(['pre-commit', 'post-commit', 'commit-msg.sample', 'reference-transaction', 'prepare-commit-msg', 'commit-msg']))
      .toEqual(['post-commit', 'reference-transaction']);
    // The commit's `-c` overrides do not reach a git run inside the hook: none inherited, so unset (hooksfix).
    expect(wrapperScript("/a b/it's/post-commit")).toBe(`#!/bin/sh\nunset GIT_CONFIG_PARAMETERS\nexec '/a b/it'\\''s/post-commit' "$@"\n`);
    expect(wrapperScript('/h/post-commit', "'core.x'='it''s'")).toBe(
      `#!/bin/sh\nGIT_CONFIG_PARAMETERS=''\\''core.x'\\''='\\''it'\\'''\\''s'\\'''; export GIT_CONFIG_PARAMETERS\nexec '/h/post-commit' "$@"\n`);
  });

  it('commits with the wrappers as the hooks folder, the events Resume ran off, the message from the hooks\' file', () => {
    expect(gatedCommitArgs(['commit', '--cleanup=strip', '--file=-', '--signoff', '--allow-empty'], '/tmp/w', '/r/.git/COMMIT_EDITMSG', ['pre-commit', 'commit-msg'])).toEqual([
      '-c', 'core.hooksPath=/tmp/w',
      '-c', 'hook.pre-commit.enabled=false', '-c', 'hook.commit-msg.enabled=false',
      'commit', '--cleanup=strip', '--file=/r/.git/COMMIT_EDITMSG', '--allow-empty',
    ]);
  });

  it('Resume only while pending; Continue only once the hooks passed; Cancel except while they run', () => {
    expect(nextState('awaiting', 'runHooks', false, 'pending')).toBe('awaiting');
    for (const gate of ['running', 'passed', 'failed', null]) expect(nextState('awaiting', 'runHooks', false, gate), String(gate)).toBe(null);
    for (const gate of ['pending', 'running', 'failed']) expect(nextState('awaiting', 'continue', false, gate), gate).toBe(null);
    expect(nextState('awaiting', 'continue', false, 'passed')).toBe('continuing');
    expect(nextState('awaiting', 'continue', false, null)).toBe('continuing');
    for (const gate of ['pending', 'passed', 'failed', null]) expect(nextState('awaiting', 'cancel', false, gate)).toBe('cancelled');
    // The hooks cannot be stopped part-way, and a cancel removes the commit's wrappers (hooksfix).
    expect(nextState('awaiting', 'cancel', false, 'running')).toBe(null);
  });

  it('offers no dry run for a commit whose hooks run on Resume', () => {
    const plan = oneStepPlan({ id: 'p', executable: 'git', argv: ['commit'], cwd: '/r', repository: { root: '/r', label: 'r' } });
    expect(dryRunAllowed(plan, true)).toBe(true);
    expect(dryRunAllowed({ ...plan, hookGate: { count: 0, prepare: async () => undefined, message: async () => null, settled: () => undefined } }, true)).toBe(false);
  });
});
