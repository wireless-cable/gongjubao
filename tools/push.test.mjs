/**
 * Push: the review, the refusals, and the rejection — UT-SYN-031, UT-SYN-033, UT-SYN-034.
 *
 * @covers REQ-SYN-030, REQ-SYN-031, REQ-SYN-032, REQ-SYN-033, REQ-SYN-034, REQ-SYN-035, REQ-SYN-036
 *
 * IT-SYN-030…038 need a real remote and a host, and belong to tier 2.
 */

import { describe, it, expect } from 'vitest';
import { settingProperties } from './manifest.mjs';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  PUSH_TAG_MODES, PUSH_TAG_MODE_LABELS, tagPushArgs, pushArgs,
  parseProtectedPatterns, skippedPatternMessage, forcePushAllowed,
  forcePushConfirmation, REJECTION_ACTIONS, rejectionChoices, isNonFastForward,
  outgoingArgs, parseOutgoing, describePush, commitLines, shouldReviewPush, upstreamPushArgs,
  forceIfIncludesUnavailable, forceRefusal, forceRefusalMessage, trackingRefFor, rejectionReason, remoteLines, pushedBranch, upstreamArgs, hasUpstream, notCheckedOutRejection,
} from '../src/core/sync/push.ts';
import { batchSsh } from '../src/core/sync/push.ts';
import { buildEnvironment } from '../src/core/git/invocation.ts';
import { lastLine, progressLines } from '../src/core/git/delimited.ts';
import { collectSources } from './architecture.mjs';
import { render } from './render.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

/** @covers REQ-SYN-031 */
describe('UT-SYN-031 — pushing tags', () => {
  it('offers the two verified modes plus off, and off is the default', () => {
    expect([...PUSH_TAG_MODES]).toEqual(['off', 'currentBranch', 'all']);
    expect(pushArgs({ remote: 'origin', branch: 'main' })).not.toContain('--tags');
    expect(pushArgs({ remote: 'origin', branch: 'main' })).not.toContain('--follow-tags');
    for (const mode of PUSH_TAG_MODES) expect(PUSH_TAG_MODE_LABELS[mode]).toBeTruthy();
  });

  it('maps each to the flag the specification names for it', () => {
    expect(tagPushArgs('all')).toEqual(['--tags']);
    expect(tagPushArgs('currentBranch')).toEqual(['--follow-tags']);
    expect(tagPushArgs('off')).toEqual([]);
  });
});

/** @covers REQ-SYN-030, REQ-SYN-032 */
describe('UT-SYN-030 — what a push would send, and where', () => {
  it('asks the remote after a late Cancel through the user\'s ssh, so that it fails where it would ask', () => {
    expect(batchSsh('ssh', '')).toBe('ssh -o BatchMode=yes');
    expect(batchSsh('ssh -i ~/.ssh/plink_key', '')).toBe('ssh -i ~/.ssh/plink_key -o BatchMode=yes');
    expect(batchSsh('"C:\\Program Files\\PuTTY\\plink.exe" -v', 'auto')).toBe('"C:\\Program Files\\PuTTY\\plink.exe" -v -batch');
    expect(batchSsh("'/opt/my tools/TortoisePlink'", '')).toBe("'/opt/my tools/TortoisePlink' -batch");
    // The variant the user set wins over the name; a `simple` program takes no option.
    expect(batchSsh('/opt/wrap', 'putty')).toBe('/opt/wrap -batch');
    expect(batchSsh('/opt/plink', 'ssh')).toBe('/opt/plink -o BatchMode=yes');
    expect(batchSsh('/opt/wrap', 'simple')).toBe('false');
  });

  it('keeps a branch whose name starts with refs/ under refs/heads/, so it never names a tag or another branch', () => {
    // Kept as it was, `refs/tags/v9` pushed the tag and `refs/heads/zzz` the branch zzz past its protection.
    expect(pushArgs({ remote: 'origin', branch: 'refs/tags/v9' }).at(-1)).toBe('refs/heads/refs/tags/v9:refs/heads/refs/tags/v9');
    expect(pushArgs({ remote: 'origin', branch: 'refs/heads/zzz', force: true }).at(-1)).toBe('refs/heads/refs/heads/zzz:refs/heads/refs/heads/zzz');
    expect(pushArgs({ remote: 'origin', branch: 'feat', target: 'refs/tags/v1' }).at(-1)).toBe('refs/heads/feat:refs/heads/refs/tags/v1');
  });

  it('reads one branch\'s own upstream, and none for a branch named HEAD', () => {
    expect(upstreamArgs('feat')).toEqual(['for-each-ref', '--format=%(upstream:remotename)%09%(upstream:remoteref)%09%(upstream)', '--end-of-options', 'refs/heads/feat']);
    // git answers `refs/heads/HEAD` with the checked-out branch's upstream (git 2.56).
    expect(upstreamArgs('HEAD')).toBeNull();
    expect(hasUpstream('origin\trefs/heads/feat\trefs/remotes/origin/feat\n')).toBe(true);
    expect(hasUpstream('\t\t\n')).toBe(false);
    expect(hasUpstream('')).toBe(false);
  });

  it('pushes the local branch a Log chip or a Branches row names, not the checked-out one', () => {
    // A chip on `feature/x` pushed the current branch.
    expect(pushedBranch({ name: 'feature/x', ref: 'refs/heads/feature/x' })).toBe('feature/x');
    const argv = pushArgs({ remote: 'origin', branch: pushedBranch({ ref: 'refs/heads/feature/x' }), force: true });
    expect(argv.slice(-1)).toEqual(['refs/heads/feature/x:refs/heads/feature/x']);
    expect(argv).toContain('--force-with-lease');
    expect(argv).not.toContain('--force');
    // A remote-tracking ref, a tag, a repository row or nothing: the checked-out branch, as before.
    // A crafted row: `refs/heads/*` as a refspec source pushed every branch.
    for (const other of [{ ref: 'refs/remotes/origin/x' }, { ref: 'refs/tags/v1' }, { ref: 'refs/heads/' }, { ref: 'refs/heads/*' }, { ref: 'refs/heads/-x' }, { root: '/r' }, undefined]) {
      expect(pushedBranch(other)).toBeNull();
    }
  });

  it('asks git for the outgoing commits, options terminated', () => {
    const argv = outgoingArgs('origin/main..main');
    expect(argv).toContain('--end-of-options');
    // The `--` at the end: a file with the name of the branch is no other reading of it.
    expect(argv.slice(-3)).toEqual(['--end-of-options', 'origin/main..main', '--']);
  });

  it('leaves out what a remote already has when there is no tracking ref to compare with', () => {
    expect(outgoingArgs('abc123', 'origin')).toEqual(['log', '--format=%h%x00%s', '-z', '--not', '--remotes=origin', '--not', '--end-of-options', 'abc123', '--']);
    expect(outgoingArgs('abc123')).not.toContain('--not');
  });

  it('reads hash and subject from git own records', () => {
    // `git log --format=%h%x00%s -z -3` output: the second subject with a colon and two spaces in a row.
    const output = 'adeca36\x00third\x003d0d8a3\x00second: with a colon and  spaces\x00d092573\x00first commit\x00';
    expect(commitLines(output)).toEqual(['adeca36 third', '3d0d8a3 second: with a colon and  spaces', 'd092573 first commit']);
    expect(parseOutgoing(output.split('\0'))).toEqual([
      { hash: 'adeca36', subject: 'third' },
      { hash: '3d0d8a3', subject: 'second: with a colon and  spaces' },
      { hash: 'd092573', subject: 'first commit' },
    ]);
  });

  it('keeps a subject whole, whatever is in it, and an empty one in its place', () => {
    const forged = 'fix\x1fabc1235\x1f\x1e a:b | c\nabc1236 forged';
    expect(parseOutgoing(['abc1234', forged, 'abc1235', '', 'abc1236', 'last', ''])).toEqual([
      { hash: 'abc1234', subject: forged }, { hash: 'abc1235', subject: '' }, { hash: 'abc1236', subject: 'last' },
    ]);
  });

  it('leaves out what is no commit and what was cut short', () => {
    expect(parseOutgoing([''])).toEqual([]);
    expect(parseOutgoing(['Good signature\nabc1234', 'x', 'abc1235', 'y', 'abc1236'])).toEqual([{ hash: 'abc1235', subject: 'y' }]);
  });

  it('says how many commits and where they are going', () => {
    const commits = [{ hash: 'a', subject: 'x' }, { hash: 'b', subject: 'y' }];
    expect(describePush({ remote: 'origin', branch: 'main' }, commits)).toBe('2 commits to origin/main');
    expect(describePush({ remote: 'origin', branch: 'main' }, [commits[0]])).toBe('1 commit to origin/main');
    expect(describePush({ remote: 'origin', branch: 'main' }, [])).toBe('Nothing to push to origin/main.');
  });

  it('names the target ref when it differs from the local branch', () => {
    const request = { remote: 'origin', branch: 'feature/x', target: 'main' };
    expect(describePush(request, [{ hash: 'a', subject: 'x' }])).toBe('1 commit to origin/main');
    expect(pushArgs(request)).toContain('refs/heads/feature/x:refs/heads/main');
    // A typed target is a branch, never the remote's tag of that name.
    expect(pushArgs({ remote: 'origin', branch: 'feat', target: 'v1.0' }).at(-1)).toBe('refs/heads/feat:refs/heads/v1.0');
    expect(pushArgs({ remote: 'origin', branch: 'feat' }).at(-1)).toBe('refs/heads/feat:refs/heads/feat');
    expect(pushArgs({ remote: 'origin', branch: 'a'.repeat(40) }).at(-1)).toBe(`refs/heads/${'a'.repeat(40)}:refs/heads/${'a'.repeat(40)}`);
  });

  it('sets the upstream only when asked (REQ-SYN-032)', () => {
    expect(pushArgs({ remote: 'origin', branch: 'main' })).not.toContain('--set-upstream');
    expect(pushArgs({ remote: 'origin', branch: 'main', setUpstream: true })).toContain('--set-upstream');
  });

  it('terminates options before the remote and the refspec', () => {
    const argv = pushArgs({ remote: 'origin', branch: '--upload-pack=/tmp/x' });
    expect(argv.indexOf('--end-of-options')).toBeLessThan(argv.findIndex((each) => each.includes('--upload-pack=/tmp/x')));
    expect(argv.at(-1)).toBe('refs/heads/--upload-pack=/tmp/x:refs/heads/--upload-pack=/tmp/x');
  });
});

/** @covers REQ-SYN-033 */
describe('UT-SYN-033 — protected branches', () => {
  it('protects the branches the requirement s acceptance names', () => {
    const patterns = ['main', 'release/*'];
    expect(forcePushAllowed('main', patterns)).toBe(false);
    expect(forcePushAllowed('release/1.0', patterns)).toBe(false);
    expect(forcePushAllowed('feature/x', patterns)).toBe(true);
  });

  it('ships a default that protects something', () => {
    const declared = settingProperties(manifest)['gongjubao.protectedBranches'];
    expect(declared.default.length).toBeGreaterThan(0);
    expect(forcePushAllowed('main', declared.default)).toBe(false);
  });

  it('skips a broken pattern individually and keeps the rest', () => {
    // The requirement is explicit: never silently drop the whole list. One typo in a
    // settings file must not quietly unprotect `main`.
    const { valid, invalid } = parseProtectedPatterns(['main', '', 'release/**']);
    expect(valid).toEqual(['main']);
    expect(invalid.map((problem) => problem.pattern)).toEqual(['', 'release/**']);
    expect(forcePushAllowed('main', ['main', '', 'release/**'])).toBe(false);
  });

  it('reports each skipped pattern in the specification\'s words', () => {
    const [problem] = parseProtectedPatterns(['release/**']).invalid;
    expect(render(skippedPatternMessage(problem))).toMatch(
      /^Skipped invalid protected branch pattern 'release\/\*\*': /,
    );
  });

  it('treats a branchless state as unprotected rather than as protected', () => {
    // Detached HEAD has no branch name; there is nothing to match, and refusing every
    // force push there would be a refusal with no reason to give.
    expect(forcePushAllowed(null, ['main'])).toBe(true);
  });
});

/** @covers REQ-SYN-034, REQ-SYN-035 */
describe('UT-SYN-034 — force push is safe by default', () => {
  it('says before the question that git older than 2.30 has no --force-if-includes', () => {
    const said = forceIfIncludesUnavailable({ major: 2, minor: 29, patch: 3 });
    expect(said).not.toBeNull();
    expect(render(said)).toBe('Force push uses --force-if-includes, which needs git 2.30 or later; this is git 2.29.3. Turn off gongjubao.useSafeForcePush to force push with --force-with-lease alone.');
    expect(forceIfIncludesUnavailable({ major: 2, minor: 30, patch: 0 })).toBeNull();
    expect(forceIfIncludesUnavailable({ major: 3, minor: 0, patch: 0 })).toBeNull();
    // An unknown version is not a reason: git says so itself.
    expect(forceIfIncludesUnavailable(null)).toBeNull();
  });

  it('uses --force-with-lease --force-if-includes, and never plain --force', () => {
    expect(pushArgs({ remote: 'o', branch: 'b', force: true })).toEqual(expect.arrayContaining(['--force-with-lease', '--force-if-includes']));
    expect(pushArgs({ remote: 'o', branch: 'b', force: true })).not.toContain('--force');
    // With the setting off: the lease alone, still never `--force` (ARCHITECTURE.md §6 rule 5).
    expect(pushArgs({ remote: 'o', branch: 'b', force: true, safeForce: false })).toContain('--force-with-lease');
    expect(pushArgs({ remote: 'o', branch: 'b', force: true, safeForce: false })).not.toContain('--force');
    expect(pushArgs({ remote: 'o', branch: 'b', force: true, safeForce: false })).not.toContain('--force-if-includes');
    // The commit that was agreed to: only there, as git ignores `--force-if-includes` beside it.
    expect(pushArgs({ remote: 'o', branch: 'b', target: 't', force: true, safeForce: false, expected: 'abc' })).toContain('--force-with-lease=refs/heads/t:abc');
    expect(pushArgs({ remote: 'o', branch: 'b', force: true, expected: 'abc' })).toEqual(expect.arrayContaining(['--force-with-lease', '--force-if-includes']));
  });

  it('ships the safe default in the manifest too', () => {
    expect(settingProperties(manifest)['gongjubao.useSafeForcePush'].default).toBe(true);
  });

  it('forces nothing unless force was asked for', () => {
    const argv = pushArgs({ remote: 'o', branch: 'b' }).join(' ');
    expect(argv).not.toContain('--force');
  });

  it('names the remote and the branch in the confirmation (REQ-SYN-035)', () => {
    const message = render(forcePushConfirmation('origin', 'feature/x', true));
    expect(message).toContain('origin');
    expect(message).toContain('feature/x');
    expect(message).toContain('It may overwrite commits at the remote');
    expect(message).toMatch(/Are you sure you want to proceed\?$/);
  });

  it('says which of the two it is about to do, because they differ', () => {
    // Measured against git 2.55: with the remote moved and unfetched,
    // `--force-with-lease` was refused with "! [rejected] main -> main (stale info)",
    // and after a fetch the same push reported "(forced update)". Plain `--force`
    // overwrites either way.
    expect(render(forcePushConfirmation('o', 'b', true))).toContain('--force-with-lease --force-if-includes');
    expect(render(forcePushConfirmation('o', 'b', true))).toContain('does not include');
    expect(render(forcePushConfirmation('o', 'b', false))).toContain('without --force-if-includes');
    // With a commit in the lease a fetch changes nothing.
    expect(render(forcePushConfirmation('o', 'b', false, true))).toContain('refuses if the remote branch is at another commit');
    expect(render(forcePushConfirmation('o', 'b', false, true))).not.toMatch(/fetch|\{/);
  });
});

/** @covers REQ-SYN-036 */
describe('UT-SYN-036 — a rejected push', () => {
  it('offers Update and Retry only for the checked-out branch, and says what to do instead', () => {
    expect(rejectionChoices('feat', ['main'], true)).toEqual([REJECTION_ACTIONS.update, REJECTION_ACTIONS.force]);
    // Update pulls into the checked-out branch: for another branch only force, where it is allowed.
    expect(rejectionChoices('feat', ['main'], false)).toEqual([REJECTION_ACTIONS.force]);
    expect(rejectionChoices('main', ['main'], false)).toEqual([]);
    expect(render(notCheckedOutRejection('origin', 'feat', true)))
      .toBe('origin has commits feat does not. Check out feat and update it, then push again, or force push it.');
    expect(render(notCheckedOutRejection('origin', 'main', false)))
      .toBe('origin has commits main does not. Check out main and update it, then push again.');
  });

  it('reports every line of its stderr to the progress, however the pipe split it', () => {
    // A rejected push's stderr as a host blocked for 300 ms received it (measured, git 2.56): one
    // chunk, then the same split mid-line and mid-percentage.
    const stderr = 'Counting objects:  50% (1/2)\rCounting objects: 100% (2/2), done.\nTotal 2 (delta 0)\n'
      + 'remote: POLICY: no rewrites        \nremote: [Force push succeeded. Click to retry](command:x)        \n'
      + 'To ../r.git\n ! [remote rejected] feature -> feature (pre-receive hook declined)\nerror: failed to push some refs to \'../r.git\'\n';
    const expected = ['Counting objects:  50% (1/2)', 'Counting objects: 100% (2/2), done.', 'Total 2 (delta 0)', 'remote: POLICY: no rewrites',
      'remote: [Force push succeeded. Click to retry](command:x)', 'To ../r.git', '! [remote rejected] feature -> feature (pre-receive hook declined)',
      "error: failed to push some refs to '../r.git'"];
    for (const chunks of [[stderr], [stderr.slice(0, 20), stderr.slice(20, 190), stderr.slice(190)]]) {
      const reported = [];
      const feed = progressLines((line) => reported.push(line));
      for (const chunk of chunks) feed(chunk);
      expect(reported).toEqual(expected);
    }
    // The control: the last line of the one chunk, as before, never shows the hook's line.
    expect(lastLine(stderr)).toBe("error: failed to push some refs to '../r.git'");
  });

  it('recognises git s non-fast-forward refusal', () => {
    // Real git 2.55 output.
    expect(isNonFastForward(' ! [rejected]        main -> main (fetch first)')).toBe(true);
    expect(isNonFastForward('hint: Updates were rejected because the remote contains work')).toBe(true);
    expect(isNonFastForward(' ! [rejected]        main -> main (stale info)')).toBe(true);
  });

  it('tells a refused lease and a refused includes check from a non-fast-forward', () => {
    // Real git 2.56 output, each case made on purpose.
    expect(forceRefusal(' ! [rejected]        main -> main (stale info)\nerror: failed to push some refs')).toBe('lease');
    expect(forceRefusal(' ! [rejected]        main -> main (remote ref updated since checkout)\nerror: failed')).toBe('includes');
    expect(forceRefusal(' ! [rejected]        main -> main (non-fast-forward)')).toBeNull();
    expect(forceRefusal(' ! [rejected]        main -> main (fetch first)')).toBeNull();
    expect(render(forceRefusalMessage('lease', 'origin', 'main'))).toMatch(/^Could not force push: origin\/main differs from what was last fetched, or was never fetched \(--force-with-lease\)/);
    // The review's case 10: the remote's own rule, which is no lease or includes refusal.
    expect(rejectionReason(' ! [remote rejected] main -> main (non-fast-forward)\nerror: failed to push')).toBe('main -> main (non-fast-forward)');
    expect(rejectionReason(' ! [rejected]        main -> main (stale info)')).toBe('main -> main (stale info)');
    expect(rejectionReason('fatal: could not read from remote repository')).toBeNull();
    // A server can write very many empty lines: they are read one time, not again from each line.
    expect(rejectionReason(`${'\n'.repeat(200_000)}x\n ! [rejected] main -> main (fetch first)`)).toBe('main -> main (fetch first)');
    // The review's case 12, as git 2.56 prints it: a pre-receive hook's own lines, padded.
    const hook = 'remote: POLICY: no rewrites on main        \nremote: second line        \nTo ../r.git\n ! [remote rejected] main -> main (pre-receive hook declined)\n';
    expect(remoteLines(hook)).toEqual(['POLICY: no rewrites on main', 'second line']);
    expect(rejectionReason(hook)).toBe('main -> main (pre-receive hook declined)');
    // Control characters (a colouring hook) go, and a flood stops at 10 lines.
    expect(remoteLines('remote: \u001b[31mred\u001b[0m\n')).toEqual(['red']);
    expect(remoteLines(Array.from({ length: 30 }, (_, i) => `remote: line ${i}`).join('\n'))).toHaveLength(10);
    expect(remoteLines('error: failed to push some refs')).toEqual([]);
  });

  it('finds the tracking ref by git\'s mapping, not by assuming refs/remotes/<remote>/<branch>', () => {
    const standard = '+refs/heads/*:refs/remotes/origin/*\n';
    // A fetch refspec that maps origin's main to refs/remotes/up/main: git's upstream says so.
    expect(trackingRefFor('origin\trefs/heads/main\trefs/remotes/up/main', 'origin', 'main', '+refs/heads/*:refs/remotes/up/*')).toBe('refs/remotes/up/main');
    // Another target than the upstream: where the refspec puts it.
    expect(trackingRefFor('origin\trefs/heads/main\trefs/remotes/origin/main', 'origin', 'other', standard)).toBe('refs/remotes/origin/other');
    expect(trackingRefFor('', 'origin', 'other', '+refs/heads/*:refs/remotes/mirror/*')).toBe('refs/remotes/mirror/other');
    expect(trackingRefFor('', 'origin', 'team/a$&b', '+refs/heads/team/*:refs/remotes/t/*/x')).toBe('refs/remotes/t/a$&b/x');
    expect(trackingRefFor('', 'origin', 'main', '+refs/heads/dev:refs/remotes/origin/dev\nrefs/heads/main:refs/remotes/one')).toBe('refs/remotes/one');
    // No refspec has it, or one leaves it out: no guess, as that name can hold a branch of another remote.
    expect(trackingRefFor('', 'fork', 'main', '')).toBeNull();
    expect(trackingRefFor('', 'origin', 'other', '+refs/heads/dev:refs/remotes/origin/dev')).toBeNull();
    expect(trackingRefFor('', 'origin', 'tmp/a', `${standard}^refs/heads/tmp/*\n`)).toBeNull();
    expect(trackingRefFor('', 'origin', 'main', 'refs/heads/main')).toBeNull();
  });

  it('does not mistake another failure for one', () => {
    expect(isNonFastForward('fatal: could not read from remote repository')).toBe(false);
    expect(isNonFastForward('')).toBe(false);
  });

  it('offers update and force, in that order, on an ordinary branch', () => {
    expect(rejectionChoices('feature/x', ['main'])).toEqual([
      REJECTION_ACTIONS.update, REJECTION_ACTIONS.force,
    ]);
  });

  it('offers no force at all on a protected branch', () => {
    // REQ-SYN-033 makes it unavailable, not warned about — so it is absent from the
    // choices, not present and refused when picked.
    expect(rejectionChoices('main', ['main'])).toEqual([REJECTION_ACTIONS.update]);
    expect(rejectionChoices('release/1.0', ['release/*'])).toEqual([REJECTION_ACTIONS.update]);
  });

  it('never makes force the only choice, so nothing can auto-force', () => {
    // The requirement forbids auto-forcing "under any setting". Update is always first
    // and always present; a caller that takes choices[0] can only ever update.
    for (const branch of ['main', 'feature/x', null]) {
      expect(rejectionChoices(branch, ['main'])[0]).toBe(REJECTION_ACTIONS.update);
    }
  });
});

/** @covers REQ-SYN-037 */
describe('UT-SYN-037 — whether Commit-and-Push stops to review', () => {
  it('pushes the branch to the ref it tracks, in full, never a bare push', () => {
    expect(upstreamPushArgs('feat', 'origin\trefs/remotes/origin/feat')).toEqual(['push', '--progress', '--end-of-options', 'origin', 'refs/heads/feat:refs/heads/feat']);
    expect(upstreamPushArgs('feat', 'up/stream\trefs/remotes/up/stream/other\n')).toEqual(['push', '--progress', '--end-of-options', 'up/stream', 'refs/heads/feat:refs/heads/other']);
    // A triangular workflow: git pushes to the fork, so does this.
    expect(upstreamPushArgs('main', 'fork\trefs/remotes/fork/main')?.slice(3)).toEqual(['fork', 'refs/heads/main:refs/heads/main']);
    // No push target git would use (measured: push.default=nothing, or the push remote not fetched,
    // gives an empty %(push)): the review instead.
    for (const none of ['', '\t', 'origin\t', 'fork\t', '.\trefs/heads/main', 'origin\trefs/remotes/fork/main', 'origin\trefs/remotes/origin/']) {
      expect(upstreamPushArgs('feat', none)).toBeNull();
    }
  });

  it('reviews by default, which is what the shipped setting says', () => {
    const properties = settingProperties(manifest);
    expect(properties['gongjubao.commitAndPush.pushDialog'].enum).toEqual(['always', 'protectedOnly', 'never']);
    expect(properties['gongjubao.commitAndPush.pushDialog'].default).toBe('always');
    expect(properties['gongjubao.showPushDialogForCommitAndPush']).toBeUndefined();
    expect(properties['gongjubao.showPushDialogOnlyForProtected']).toBeUndefined();
    expect(shouldReviewPush('always', false)).toBe(true);
    expect(shouldReviewPush('always', true)).toBe(true);
  });

  it('reviews only a protected branch under protectedOnly, and none under never', () => {
    expect(shouldReviewPush('protectedOnly', false)).toBe(false);
    expect(shouldReviewPush('protectedOnly', true)).toBe(true);
    expect(shouldReviewPush('never', false)).toBe(false);
    expect(shouldReviewPush('never', true)).toBe(false);
  });
});

/** @covers REQ-SYN-040, REQ-SYN-041 */
describe('UT-SYN-040 — credentials are the platform s business, not ours', () => {
  const sources = collectSources(join(ROOT, 'src'));
  const text = sources.map((file) => readFileSync(file, 'utf8')).join('\n');

  it('never prompts for a secret in an input box', () => {
    // `showInputBox({ password: true })` is the only way this extension could ask for one,
    // and REQ-SYN-040 forbids prompting for a password at all — git's credential helper
    // and VS Code's authentication providers are where that belongs.
    // The one exception is REQ-EDT-057: a host API token for Open Pull Request, which
    // no git credential helper or VS Code provider holds for Bitbucket Server, kept in VS Code's secret storage only.
    const PULL_REQUESTS = join(ROOT, 'src', 'history', 'pull-request.ts');
    // Any value but `false`, quoted keys, and the shorthand `{ password }`.
    const masked = [/password\s*['"]?\s*:(?!\s*false)/g, /\bpassword\s*[,}]/g];
    const others = sources.filter((file) => file !== PULL_REQUESTS).map((file) => readFileSync(file, 'utf8')).join('\n');
    for (const pattern of masked) expect(others).not.toMatch(pattern);
    const exception = readFileSync(PULL_REQUESTS, 'utf8');
    expect(masked.flatMap((pattern) => exception.match(pattern) ?? [])).toHaveLength(1);
    expect(exception).toMatch(/this\.secrets\.store\(/);
    expect(exception).not.toMatch(/globalState|workspaceState|writeFile/);
    // The value typed is read once, checked, and handed to the secret storage, and goes nowhere else.
    const uses = [...exception.matchAll(/^.*\bentered\b.*$/gm)].map((line) => line[0].trim());
    expect(uses).toEqual([
      'const entered = await safeWindow.showInputBox({',
      'if (!entered?.trim()) return;',
      'await this.secrets.store(tokenKey(origin), entered.trim());',
    ]);
    // The stored token is read once and handed to `apiRequest`, which puts it in the Authorization header and nowhere else.
    expect([...exception.matchAll(/^(?!\s*(?:\*|\/\/)).*\bsecret\b(?! storage).*$/gm)].map((line) => line[0].trim())).toEqual([
      'const secret = await this.secrets.get(tokenKey(origin));',
      'const request = secret ? apiRequest(location, sha, secret) : null;',
    ]);
    const core = readFileSync(join(ROOT, 'src', 'core', 'history', 'pull-request.ts'), 'utf8');
    expect([...core.matchAll(/^(?!\s*(?:\*|\/\/|\/\*\*)).*\btoken\b.*$/gm)].map((line) => line[0].trim())).toEqual([
      "export function apiRequest(location: PullRequestLocation, sha: string, token: string): { url: string; headers: Record<string, string> } | null {",
      "authorization: location.host === 'gitea' ? `token ${token}` : `Bearer ${token}`,",
    ]);
  });

  it('stores nothing credential-shaped', () => {
    // The acceptance is that no credential material reaches globalState, workspaceState
    // or a file we own. What we do store is enumerable, so it is enumerated.
    const keys = [...text.matchAll(/(?:globalState|workspaceState|storage)\.update\(\s*([^,]+),/g)]
      .map((match) => match[1].trim());
    for (const key of keys) {
      expect(key, key).not.toMatch(/pass|secret|token|credential|auth/i);
    }
    // And the one key that does exist is the commit draft.
    expect(text).toContain('gongjubao.commitDraft');
  });

  it('asks git for no credential helper of its own', () => {
    // Setting one would be storing credentials by another name.
    // `credential.helper=` with nothing after it is the *untrusted* config disabling one,
    // which is the opposite of storing credentials — so this looks for an actual value.
    expect(text).not.toMatch(/credential\.helper=[^'"\s,)]/);
  });
});

/** @covers REQ-SYN-041 */
describe('UT-SYN-041 — a missing credential fails, it does not hang', () => {
  it('sets GIT_TERMINAL_PROMPT=0 on every invocation, whatever its intent', () => {
    // Without it a private remote with no helper blocks the child process for ever, on a
    // prompt written to a terminal nobody is looking at.
    expect(buildEnvironment({}, 'read').GIT_TERMINAL_PROMPT).toBe('0');
    expect(buildEnvironment({}, 'mutate').GIT_TERMINAL_PROMPT).toBe('0');
  });

  it('cannot be overridden by a call site passing its own environment', () => {
    // Overrides are merged after the defaults, so this asserts the one thing that would
    // undo it — and pins the behaviour if that order ever changes.
    const env = buildEnvironment({}, 'read', { GIT_TERMINAL_PROMPT: '1' });
    expect(env.GIT_TERMINAL_PROMPT, 'a call site must not be able to re-enable prompting').toBe('0');
  });
});
