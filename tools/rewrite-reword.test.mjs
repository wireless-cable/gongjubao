import { describe, it, expect } from 'vitest';
import {
  rewordPlan, rewordRefusal, messageArgs, rewordNotification,
  protectedRewordRefusal, INITIAL_COMMIT_PROMPT, DETACHED_REFUSAL,
  REWORD_UNDO, REWORD_EDIT_AGAIN,
} from '../src/core/rewrite/reword.ts';
import {
  combinedMessage, fixupMessage, squashIntoMessage, validateSelection, squashPlan,
  SQUASH_MESSAGE_PROMPT,
} from '../src/core/rewrite/squash.ts';
import { extractPlan, dropSelectedPlan, extractedMessage, withChangesBelow, leadingDirectories, inTheWay, hiddenEdits } from '../src/core/rewrite/partial.ts';
import { render } from './render.mjs';

const head = 'a'.repeat(40);
const older = 'b'.repeat(40);
const base = {
  hash: head, abbreviated: 'aaaaaaa', head, branch: 'feature',
  protectedPatterns: [], parents: 1,
};
const commit = (hash, message, extra = {}) => ({
  hash, abbreviated: hash.slice(0, 7), message, parents: 1, onCurrentBranch: true, ...extra,
});

/** @covers REQ-RWR-020 */
describe('UT-RWR-020 — amend for HEAD, a non-interactive rebase for anything older', () => {
  // The git-integrity check of drp, N2: with `rebase.updateRefs` (git 2.38) a replay also moved another branch
  // pointing into the replayed commits; every replay builder takes `--no-update-refs` when git knows it.
  it('replays with --no-update-refs when git knows it, and without it otherwise', () => {
    const context = { hash: 'b'.repeat(40), abbreviated: 'bbbbbbb', head: 'a'.repeat(40), branch: 'feature' };
    const rebase = (plan) => plan.steps.find((step) => step.args[0] === 'rebase')?.args;
    expect(rebase(rewordPlan(context, 'm', true))).toEqual(['rebase', '--no-autostash', '--no-update-refs', '--onto', 'HEAD', '--end-of-options', 'b'.repeat(40), 'feature']);
    expect(rebase(rewordPlan(context, 'm'))).toEqual(['rebase', '--no-autostash', '--onto', 'HEAD', '--end-of-options', 'b'.repeat(40), 'feature']);
  });

  it('amends when the commit is HEAD', () => {
    const plan = rewordPlan(base, 'new message');
    expect(plan.steps).toHaveLength(1);
    // `--only`: a staged change elsewhere stays staged and out of the commit.
    expect(plan.steps[0].args).toEqual(['commit', '--amend', '--only', '--file=-', '--cleanup=verbatim']);
    expect(plan.steps[0].stdin).toBe('new message');
  });

  it('detaches, amends and replays for an older commit', () => {
    // Measured on git 2.55; the third command reattaches HEAD to the branch by itself, and
    // every other commit's tree hash came back byte-identical.
    const plan = rewordPlan({ ...base, hash: older, abbreviated: 'bbbbbbb' }, 'new message');
    expect(plan.steps.map((step) => step.args)).toEqual([
      ['checkout', '--no-overwrite-ignore', '--detach', older, '--'],
      ['commit', '--amend', '--only', '--file=-', '--cleanup=verbatim'],
      ['rebase', '--no-autostash', '--onto', 'HEAD', '--end-of-options', older, 'feature'],
    ]);
  });

  it('carries a way back for the window where HEAD is off its branch', () => {
    // Steps two and three run detached. A failure there strands the user somewhere they
    // did not ask to be, so the plan says how to get back rather than leaving it to the
    // caller to remember.
    const plan = rewordPlan({ ...base, hash: older }, 'm');
    // Never `checkout --force`, which wiped uncommitted work; the branch is checked out
    // again, without force, only if HEAD is detached then (`returnTo`).
    expect(plan.recovery).toEqual([['rebase', '--abort']]);
    expect(plan.returnTo).toBe('feature');
    expect(JSON.stringify(plan)).not.toContain('--force');
    // The amend path never detaches, so it needs none — asserted so the two cannot be
    // given the same recovery by accident.
    expect(rewordPlan(base, 'm').recovery).toEqual([]);
  });

  it('passes the message on stdin rather than in argv', () => {
    // A commit message is arbitrary user text. `-m` would put every character of it through
    // whatever the platform does to argv.
    const plan = rewordPlan({ ...base, hash: older }, 'subject\n\nbody');
    expect(plan.steps.some((step) => step.args.includes('-m'))).toBe(false);
    expect(plan.steps.find((step) => step.stdin !== undefined).stdin).toBe('subject\n\nbody');
  });

  it('reads the existing message so Undo has something to restore', () => {
    expect(messageArgs(older)).toEqual(['log', '-1', '--format=%B', '--end-of-options', older]);
  });
});

/** @covers REQ-RWR-021 */
describe('UT-RWR-021 — reword refuses on a protected branch, naming both', () => {
  it('quotes the reference implementation verbatim', () => {
    expect(render(protectedRewordRefusal('abc1234', 'main')))
      .toBe("Cannot edit selected commit(s): commit abc1234 was pushed to protected branch 'main'");
  });

  it('names the commit and the branch in the refusal', () => {
    const reason = render(rewordRefusal({ ...base, branch: 'main' }, true));
    expect(reason).toContain('aaaaaaa');
    expect(reason).toContain('main');
  });

  it('allows an unprotected branch', () => {
    // The control: without it every assertion above passes on a function that refuses all.
    expect(rewordRefusal(base, false)).toBeNull();
  });

  it('refuses an older commit when HEAD is detached, because there is no branch to replay', () => {
    expect(rewordRefusal({ ...base, hash: older, branch: null }, false)).toEqual(DETACHED_REFUSAL);
    // But HEAD itself is just an amend, which needs no branch at all.
    expect(rewordRefusal({ ...base, branch: null }, false)).toBeNull();
  });
});

/** @covers REQ-RWR-022 */
describe('UT-RWR-022 — a reword can be undone', () => {
  it('offers both of the reference implementation\'s notification actions', () => {
    expect(REWORD_UNDO).toBe('Undo');
    expect(REWORD_EDIT_AGAIN).toBe('Edit again');
    expect(render(rewordNotification('abc1234'))).toContain('abc1234');
  });
});

/** @covers REQ-RWR-023 */
describe('UT-RWR-023 — the initial commit is confirmed separately', () => {
  it('uses the reference implementation\'s verified prompt', () => {
    expect(INITIAL_COMMIT_PROMPT).toBe('Are you sure you want to edit the initial commit?');
  });
});

/** @covers REQ-RWR-030 */
describe('UT-RWR-030 — which messages survive is what tells the three apart', () => {
  it('replays with --no-update-refs when git knows it', () => {
    const range = { oldest: '1'.repeat(40), newest: '3'.repeat(40) };
    const rebase = (plan) => plan.steps.find((step) => step.args[0] === 'rebase')?.args;
    expect(rebase(squashPlan(range, 'feature', 'combined', undefined, true))).toEqual(['rebase', '--no-autostash', '--no-update-refs', '--onto', 'HEAD', '--end-of-options', '3'.repeat(40), 'feature']);
    expect(rebase(squashPlan(range, 'feature', 'combined'))).toEqual(['rebase', '--no-autostash', '--onto', 'HEAD', '--end-of-options', '3'.repeat(40), 'feature']);
  });

  const three = [commit('1'.repeat(40), 'first'), commit('2'.repeat(40), 'second'), commit('3'.repeat(40), 'third')];

  it('squash keeps all three subjects, which is the acceptance verbatim', () => {
    const message = combinedMessage(three);
    for (const subject of ['first', 'second', 'third']) expect(message).toContain(subject);
  });

  it('separates them with a blank line so the first subject stays a subject', () => {
    // Joined with one newline, every message after the first is buried in the body of the
    // one before it, and `git log --oneline` shows only 'first'.
    expect(combinedMessage(three)).toBe('first\n\nsecond\n\nthird');
  });

  it('fixup yields the target\'s message alone', () => {
    // The acceptance: "fixup yields one whose message is the target's alone."
    const message = fixupMessage(three[0]);
    expect(message).toBe('first');
    expect(message).not.toContain('second');
    expect(message).not.toContain('third');
  });

  it('squash into keeps both, target first because it is the older', () => {
    expect(squashIntoMessage(three[0], [three[1]])).toBe('first\n\nsecond');
  });

  it('drops empty messages rather than leaving blank gaps', () => {
    expect(combinedMessage([commit('1'.repeat(40), 'first'), commit('2'.repeat(40), '  \n ')]))
      .toBe('first');
  });

  it('uses the reference implementation\'s prompt for the editable message', () => {
    expect(SQUASH_MESSAGE_PROMPT).toBe('Edit message for squashed commit');
  });

  it('collapses the run with --soft, which is what preserves the tree', () => {
    const plan = squashPlan({ oldest: '1'.repeat(40), newest: '3'.repeat(40) }, 'feature', 'combined');
    expect(plan.steps.map((step) => step.args)).toEqual([
      ['checkout', '--no-overwrite-ignore', '--detach', '3'.repeat(40), '--'],
      ['reset', '--soft', `${'1'.repeat(40)}^`, '--'],
      ['commit', '--file=-', '--cleanup=verbatim'],
      ['rebase', '--no-autostash', '--onto', 'HEAD', '--end-of-options', '3'.repeat(40), 'feature'],
    ]);
  });

  it('over a root commit, starts on an orphan branch at the newest instead of `<oldest>^`, and deletes it at the end (rootsweep)', () => {
    const plan = squashPlan({ oldest: '1'.repeat(40), newest: '3'.repeat(40) }, 'feature', 'combined', 'gongjubao-squash-x');
    expect(plan.steps.map((step) => step.args)).toEqual([
      ['checkout', '--no-overwrite-ignore', '--orphan', 'gongjubao-squash-x', '3'.repeat(40), '--'],
      ['commit', '--file=-', '--cleanup=verbatim'],
      ['rebase', '--no-autostash', '--onto', 'HEAD', '--end-of-options', '3'.repeat(40), 'feature'],
      ['branch', '-D', '--end-of-options', 'gongjubao-squash-x'],
    ]);
    expect(plan.recovery).toEqual([['rebase', '--abort'], ['checkout', '--no-guess', 'feature', '--'], ['branch', '-D', '--end-of-options', 'gongjubao-squash-x']]);
  });
});

/** @covers REQ-RWR-031 */
describe('UT-RWR-031 — the selection is validated, and the failing commit is named', () => {
  it('accepts a valid selection', () => {
    // The control.
    expect(validateSelection([commit('1'.repeat(40), 'a'), commit('2'.repeat(40), 'b')], 'feature')).toBeNull();
  });

  it('reports the specific commit that is not on this branch', () => {
    const off = commit('2'.repeat(40), 'b', { onCurrentBranch: false });
    const reason = render(validateSelection([commit('1'.repeat(40), 'a'), off], 'feature'));
    expect(reason).toBe(`Commit ${off.abbreviated} is not in the current branch`);
    // Named, not counted — "1 commit is invalid" tells the user nothing to act on.
    expect(reason).toContain(off.abbreviated);
  });

  it('reports the specific merge commit, and how many parents it has', () => {
    const merge = commit('2'.repeat(40), 'b', { parents: 2 });
    expect(render(validateSelection([commit('1'.repeat(40), 'a'), merge], 'feature')))
      .toBe(`Commit ${merge.abbreviated} has 2 parents`);
  });

  it('prefers "not on this branch" over "is a merge" when a commit is both', () => {
    // The more fundamental answer. Reporting the parent count of a commit we are not going
    // to touch sends the user to look at the wrong thing.
    const both = commit('2'.repeat(40), 'b', { parents: 2, onCurrentBranch: false });
    expect(render(validateSelection([both], 'feature'))).toContain('not in the current branch');
  });

  it('uses the reference implementation\'s wording when there is no branch at all', () => {
    expect(render(validateSelection([commit('1'.repeat(40), 'a')], null)))
      .toBe('Could not find HEAD branch in repository which contains selected commit(s)');
  });

  it('refuses an empty selection', () => {
    expect(validateSelection([], 'feature')).not.toBeNull();
  });
});

/**
 * @covers REQ-RWR-050
 * @covers REQ-RWR-051
 *
 * Tier-1 coverage of this module. `IT-RWR-050`/`IT-RWR-051` assert git's side effects — the
 * right home for the acceptance, and a suite `npm run check` does not run. Without these
 * cases two deliberate breaks pass every gate: deleting the step that unstages the selection,
 * and putting `--end-of-options` back on the `add` that this module's own comment records git
 * rejecting. Only tier 2 catches them, an hour and a rebuild later.
 *
 * So the argument lists are asserted here, the way `rewordPlan` and `squashPlan` are, and
 * the tree-hash acceptance stays in tier 2. Two tiers, two jobs.
 */
describe('UT-RWR-050 — extracting selected changes, as a plan', () => {
  it('replays with --no-update-refs when git knows it, in both partial plans', () => {
    const context = { commit: 'c'.repeat(40), branch: 'feature', paths: ['a.txt'] };
    const rebase = (plan) => plan.steps.find((step) => step.args[0] === 'rebase')?.args;
    const known = ['rebase', '--no-autostash', '--no-update-refs', '--onto', 'HEAD', '--end-of-options', 'c'.repeat(40), 'feature'];
    expect(rebase(extractPlan(context, 'kept', 'extracted', true))).toEqual(known);
    expect(rebase(dropSelectedPlan(context, 'kept', true))).toEqual(known);
    expect(rebase(dropSelectedPlan(context, 'kept'))).toEqual(['rebase', '--no-autostash', '--onto', 'HEAD', '--end-of-options', 'c'.repeat(40), 'feature']);
  });

  const context = { commit: 'a'.repeat(40), branch: 'main', paths: ['new.txt', 'keep.txt'] };

  it('pivots on a soft reset and unstages exactly the selection', () => {
    const { steps } = extractPlan(context, 'kept\n', 'extracted\n');
    expect(steps.map((step) => step.args)).toEqual([
      ['checkout', '--no-overwrite-ignore', '--detach', context.commit, '--'],
      ['reset', '--soft', `${context.commit}^`, '--'],
      ['reset', '--', 'new.txt', 'keep.txt'],
      ['commit', '--file=-', '--cleanup=verbatim'],
      ['add', '--', 'new.txt', 'keep.txt'],
      ['commit', '--file=-', '--cleanup=verbatim'],
      ['rebase', '--no-autostash', '--onto', 'HEAD', '--end-of-options', context.commit, 'main'],
    ]);
  });

  it('keeps `--end-of-options` off `add`, `reset` and `checkout`, and on `clean`', () => {
    // Measured on git 2.55 and recorded in the module: `git add --end-of-options -- <path>`
    // is `fatal: pathspec '--' did not match any files`. `reset` and `checkout` read it as an
    // operand on git 2.25 to 2.29 (UT-CI-003); `clean` accepts it on every version measured.
    // The `--` stays either way, because that is the part protecting a path that begins with a dash.
    const { steps } = extractPlan(context, 'a\n', 'b\n');
    const add = steps.find((step) => step.args[0] === 'add');
    expect(add.args).not.toContain('--end-of-options');
    expect(add.args).toContain('--');
    for (const verb of ['reset', 'checkout']) {
      expect(steps.filter((step) => step.args[0] === verb).some((step) => step.args.includes('--end-of-options'))).toBe(false);
    }
  });

  it('sends each message on stdin rather than through an argument', () => {
    const { steps } = extractPlan(context, 'kept\n', 'extracted\n');
    expect(steps.filter((step) => step.stdin !== undefined).map((step) => step.stdin))
      .toEqual(['kept\n', 'extracted\n']);
  });

  it('can get back to the branch it started on', () => {
    const plan = extractPlan(context, 'a\n', 'b\n');
    expect(plan.recovery).toEqual([['rebase', '--abort']]);
    expect(plan.returnTo).toBe('main');
    expect(JSON.stringify(plan)).not.toContain('--force');
  });

  it('extracting from a root commit starts on an orphan branch instead of `<commit>^`, and deletes it at the end', () => {
    // A root commit has no `^`: `reset --soft <root>^` is `fatal: ambiguous argument`. Measured on git 2.56 in a scratch
    // repository: `checkout --orphan <tmp> <root>` leaves HEAD unborn with the root's index, the steps after it make
    // the kept commit a root and the extracted one its child, and the rebase replays the rest onto them.
    const root = { ...context, orphan: 'gongjubao-partial-x' };
    const plan = extractPlan(root, 'kept\n', 'extracted\n');
    expect(plan.steps.map((step) => step.args)).toEqual([
      ['checkout', '--no-overwrite-ignore', '--orphan', 'gongjubao-partial-x', context.commit, '--'],
      ['reset', '--', 'new.txt', 'keep.txt'],
      ['commit', '--file=-', '--cleanup=verbatim'],
      ['add', '--', 'new.txt', 'keep.txt'],
      ['commit', '--file=-', '--cleanup=verbatim'],
      ['rebase', '--no-autostash', '--onto', 'HEAD', '--end-of-options', context.commit, 'main'],
      ['branch', '-D', '--end-of-options', 'gongjubao-partial-x'],
    ]);
    // A failure leaves the orphan branch checked out: back to the branch first, then the orphan goes.
    expect(plan.recovery).toEqual([['rebase', '--abort'], ['checkout', '--no-guess', 'main', '--'], ['branch', '-D', '--end-of-options', 'gongjubao-partial-x']]);
    expect(JSON.stringify(plan)).not.toContain(`${context.commit}^`);
  });

  it('names the files in the extracted commit\'s message', () => {
    expect(extractedMessage('Fix the parser', ['a.ts'])).toContain('a.ts');
  });
});

/** @covers REQ-RWR-051 */
describe('UT-RWR-051 — dropping selected changes needs both checkout and clean', () => {
  const context = { commit: 'b'.repeat(40), branch: 'main', paths: ['new.txt'] };

  it('dropping from a root commit starts on an orphan branch instead of `<commit>^`, and deletes it at the end', () => {
    const plan = dropSelectedPlan({ ...context, orphan: 'gongjubao-partial-y', added: ['new.txt'] }, 'target\n');
    expect(plan.steps.map((step) => step.args)).toEqual([
      ['checkout', '--no-overwrite-ignore', '--orphan', 'gongjubao-partial-y', context.commit, '--'],
      ['reset', '--', 'new.txt'],
      ['clean', '-f', '--end-of-options', '--', 'new.txt'],
      ['commit', '--file=-', '--cleanup=verbatim'],
      ['rebase', '--no-autostash', '--onto', 'HEAD', '--end-of-options', context.commit, 'main'],
      ['branch', '-D', '--end-of-options', 'gongjubao-partial-y'],
    ]);
    expect(plan.recovery).toEqual([['rebase', '--abort'], ['checkout', '--no-guess', 'main', '--'], ['branch', '-D', '--end-of-options', 'gongjubao-partial-y']]);
  });

  it('restores what the commit modified with checkout and removes what it added with clean, each given only its own files', () => {
    // `checkout` cannot see a file the commit *added*: after the pivot it is untracked, so
    // `git checkout -- f.txt n.txt` is `error: pathspec 'n.txt' did not match any file(s) known
    // to git` as a whole, and f.txt was not restored either: the dropped change went into the replay.
    const mixed = { ...context, paths: ['f.txt', 'n.txt'], added: ['n.txt'] };
    const args = dropSelectedPlan(mixed, 'target\n').steps.map((step) => step.args);
    expect(args.filter((each) => each[0] === 'checkout' && each[1] === '--')).toEqual([['checkout', '--', 'f.txt']]);
    expect(args.filter((each) => each[0] === 'clean')).toEqual([['clean', '-f', '--end-of-options', '--', 'n.txt']]);
    // Only modified: no clean; only added: no checkout.
    const verbs = (plan) => plan.steps.map((step) => step.args[0]);
    expect(verbs(dropSelectedPlan({ ...context, paths: ['f.txt'] }, 'm'))).not.toContain('clean');
    expect(verbs(dropSelectedPlan({ ...context, paths: ['n.txt'], added: ['n.txt'] }, 'm')).filter((verb) => verb === 'checkout')).toEqual(['checkout']);
  });

  it('tolerates no failure: a restore that failed stops the plan before the replay', () => {
    const steps = dropSelectedPlan({ ...context, paths: ['f.txt', 'n.txt'], added: ['n.txt'] }, 'target\n').steps;
    expect(steps.filter((step) => step.tolerateFailure)).toEqual([]);
  });

  it('acts on the files the commit changed below a selected path too, which its reset resets', () => {
    // `reset -- p` resets `p/q` as well: the commit that made the directory `p` a file deleted `p/q`.
    expect(withChangesBelow(['c.txt', 'p', 'p/q', 'pq'], ['p'])).toEqual(['p', 'p/q']);
    expect(withChangesBelow(['p', 'p/q'], ['p/q'])).toEqual(['p/q']);
    expect(withChangesBelow(['p', 'p/q'], ['p', 'p/q'])).toEqual(['p', 'p/q']);
    // A selected path the commit did not change stays, as before.
    expect(withChangesBelow(['a.txt'], ['nosuch.txt'])).toEqual(['nosuch.txt']);
  });

  it('names the untracked and ignored files at a path it writes or removes, and a file where it needs a directory', () => {
    expect(leadingDirectories('a/b/c')).toEqual(['a', 'a/b']);
    expect(leadingDirectories('c')).toEqual([]);
    // The listing of the paths: every entry is at or under one of them; `g/` is an untracked directory, named as one.
    expect(inTheWay(['g/', 'h/x.log', 'sub/inner/'], [], [])).toEqual(['g/', 'h/x.log', 'sub/inner/']);
    // The listing of the directories: only a file or symlink that is one of them, not an untracked directory to write
    // into, nor an untracked file beside the path.
    expect(inTheWay([], ['p', 'q/', 'p2', 'r/other'], ['p', 'q', 'r'])).toEqual(['p']);
    expect(inTheWay([], [], ['p'])).toEqual([]);
  });

  it('puts the commit back before going to the branch again when a step fails before the replay, writing only its own paths', () => {
    const back = ['reset', '--no-quiet', context.commit, '--'];
    const own = (paths, writes = true) => ({ commit: context.commit, parent: `${context.commit}^`, paths, writes });
    expect(dropSelectedPlan({ ...context, paths: ['n.txt'], added: ['n.txt'] }, 'm').restore)
      .toEqual({ steps: [back, ['checkout', '--no-recurse-submodules', context.commit, '--', 'n.txt']], orphan: undefined, own: own(['n.txt']) });
    // What the plan restored where the commit has no file is untracked once the commit is back: cleaned, only it; the
    // rest checked out as the commit has it. No `reset --hard`: it wrote over every tracked file outside the plan.
    const mixed = dropSelectedPlan({ ...context, paths: ['f.txt', 'n.txt', 'g'], added: ['n.txt'], missing: ['g'] }, 'm').restore;
    expect(mixed?.steps).toEqual([back, ['clean', '-f', '-q', '--end-of-options', '--', 'g'], ['checkout', '--no-recurse-submodules', context.commit, '--', 'f.txt', 'n.txt']]);
    expect(mixed?.steps.flat()).not.toContain('--hard');
    expect(dropSelectedPlan({ ...context, orphan: 'gongjubao-partial-z', paths: ['n.txt'], added: ['n.txt'] }, 'm').restore)
      .toEqual({ steps: [back, ['checkout', '--no-recurse-submodules', context.commit, '--', 'n.txt'], ['checkout', '--no-guess', 'main', '--'], ['branch', '-D', '--end-of-options', 'gongjubao-partial-z']], orphan: 'gongjubao-partial-z', own: { ...own(['n.txt']), parent: null } });
    // Extract writes no file: the mixed reset alone, and its paths are not compared.
    expect(extractPlan(context, 'a', 'b').restore).toEqual({ steps: [back], orphan: undefined, own: own(context.paths, false) });
  });

  it('names the files whose local edit git hides, assume-unchanged or skip-worktree', () => {
    expect(hiddenEdits(['H a.txt', 'h b.txt', 'S c.txt', 's d.txt', 'M e.txt', 'C f', 'H S g'])).toEqual(['b.txt', 'c.txt', 'd.txt']);
  });
});
