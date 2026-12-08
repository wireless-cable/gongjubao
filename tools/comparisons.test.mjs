/**
 * A comparison invoked from the log compares *that* commit, and says so when it cannot
 * (REQ-DIF-040, REQ-DIF-041).
 *
 * @covers REQ-DIF-040, REQ-DIF-041
 */

import { describe, it, expect } from 'vitest';
import {
  DEFAULT_LEFT, invocationOf, isWholeCommit, leftSideFor, missingTargetMessage, REVISION_RELATIVE,
} from '../src/core/diff/target.ts';
import { HEAD } from '../src/core/diff/revision.ts';
import { COMPARISON_COMMANDS } from '../src/core/diff/commands.ts';

const HASH = 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0';

describe('UT-DIF-040 — the invoking surface decides what is compared', () => {
  it('reads the log\'s two strings as a commit and a path', () => {
    // What the log's file menu sends. Before this it matched neither a tree node nor a URI and
    // fell through to the active text editor, which is the whole defect.
    expect(invocationOf(HASH, 'src/app.ts'))
      .toEqual({ kind: 'revision', hash: HASH, path: 'src/app.ts' });
    expect(invocationOf('a1b2c3d', 'a.ts').kind).toBe('revision');
  });

  it('keeps only a path inside the repository, like every other path sink', () => {
    // `openDiff` opens `Uri.file(root/path)` as the working side, and the Log webview's
    // `fileAction` forwards its `path` to these commands unchecked, so a path that climbs out
    // of the repository is classified as no target rather than passed on.
    for (const outside of ['../../etc/passwd', 'src/../../x', '.git/config', '/etc/passwd', 'a/.git/HEAD']) {
      expect(invocationOf(HASH, outside), outside).toEqual({ kind: 'none' });
    }
    expect(invocationOf(HASH, './src/app.ts')).toEqual({ kind: 'revision', hash: HASH, path: 'src/app.ts' });
  });

  it('reads a tree row as a node for the adapter to resolve', () => {
    const node = { entry: { repository: 'app', path: 'src/app.ts' } };
    expect(invocationOf(node)).toEqual({ kind: 'node', node });
  });

  it('reads a bare hash as a whole commit, never as a file', () => {
    // Half the log's menu passes a hash alone to mean "this commit", with no file in hand.
    // Reading that as a path would compare a file named after a commit; REQ-DIF-042 says it
    // opens the review window for everything that commit touched.
    expect(invocationOf(HASH)).toEqual({ kind: 'commit', hash: HASH });
    expect(invocationOf(HASH, '')).toEqual({ kind: 'commit', hash: HASH });
    expect(invocationOf(undefined, undefined).kind).toBe('none');
    expect(invocationOf(null).kind).toBe('none');
  });

  it('reads two hashes as two commits, not a commit and a file', () => {
    // `Compare Versions` over a two-row selection. A path of pure hex would be misread here,
    // and that ambiguity is inherent in positional arguments — a file named `a1b2c3d` with no
    // extension is rarer than the case this serves.
    const other = 'f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a39281';
    expect(invocationOf(HASH, other)).toEqual({ kind: 'commits', left: HASH, right: other });
  });

  it('compares a whole commit against the working tree', () => {
    // REQ-DIF-042's own acceptance, at the level a unit can see it: the left side is the
    // commit, and the invocation says the comparison covers every file it touched.
    const invocation = invocationOf(HASH);
    expect(isWholeCommit(invocation)).toBe(true);
    expect(leftSideFor('compareWithLocal', invocation, HEAD))
      .toEqual({ kind: 'commit', rev: HASH });
    expect(isWholeCommit(invocationOf(HASH, 'src/app.ts'))).toBe(false);
    expect(isWholeCommit(invocationOf({ entry: {} }))).toBe(false);
  });

  it('takes the first of two commits as the left side', () => {
    const other = 'f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a39281';
    expect(leftSideFor('compareWithLocal', invocationOf(HASH, other), HEAD))
      .toEqual({ kind: 'commit', rev: HASH });
  });

  it('takes it for Compare Versions too, which is the command two commits exist for', () => {
    // **The regression this test was written for.** The `commits` branch sat *below* the
    // `REVISION_RELATIVE[command] === undefined` return, so it was unreachable for every
    // command outside that table — `compareVersions` among them. Two selected commits
    // therefore compared the fallback (`HEAD`) against the right-hand one, which is not
    // what either of them was.
    //
    // The control: the same invocation with a command that *is* in the table already
    // passed before the fix, so a test using only `compareWithLocal` could not have failed.
    const other = 'f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4a39281';
    const invocation = invocationOf(HASH, other);
    expect(leftSideFor('compareVersions', invocation, HEAD))
      .toEqual({ kind: 'commit', rev: HASH });
    expect(leftSideFor('compareVersions', invocation, HEAD)).not.toEqual(HEAD);
    // And no other invocation shape is affected: a lone commit still reads the table.
    expect(leftSideFor('compareVersions', invocationOf(HASH), HEAD)).toEqual(HEAD);
  });

  it('does not mistake arbitrary strings for a revision', () => {
    // A webview message is not trusted input. `zzz` is not a hash and must not become one.
    expect(invocationOf('zzzzzzz', 'a.ts').kind).toBe('none');
    expect(invocationOf('HEAD', 'a.ts').kind).toBe('none');
  });

  it('compares the commit that was right-clicked, not HEAD', () => {
    // The requirement's own acceptance: a file under a commit five back compares *that*
    // version. `HEAD` here was the reported bug, not a default.
    const invocation = invocationOf(HASH, 'src/app.ts');
    expect(leftSideFor('compareWithLocal', invocation, HEAD))
      .toEqual({ kind: 'commit', rev: HASH });
    expect(leftSideFor('compareBeforeWithLocal', invocation, HEAD))
      .toEqual({ kind: 'commit', rev: `${HASH}~1` });
  });

  it('keeps the HEAD-relative default away from a commit', () => {
    // A file in the changes view is a working-tree file, and "before" is the commit before
    // HEAD. This is the behaviour that was already right and must not move.
    const node = invocationOf({ entry: {} });
    expect(leftSideFor('compareWithLocal', node, HEAD)).toEqual(HEAD);
    expect(leftSideFor('compareBeforeWithLocal', node, DEFAULT_LEFT.compareBeforeWithLocal))
      .toEqual({ kind: 'commit', rev: 'HEAD~1' });
  });

  it('leaves commands that name their own left side alone', () => {
    // `compareWithLatest` is the latest *repository* version — HEAD by definition, whoever
    // asks. Making every command revision-relative would break it.
    const invocation = invocationOf(HASH, 'src/app.ts');
    expect(leftSideFor('compareWithLatest', invocation, HEAD)).toEqual(HEAD);
    expect(leftSideFor('compareWithBranch', invocation, { kind: 'commit', rev: 'main' }))
      .toEqual({ kind: 'commit', rev: 'main' });
    expect(Object.keys(REVISION_RELATIVE).sort())
      .toEqual(['compareBeforeWithLocal', 'compareWithLocal']);
  });
});

describe('UT-DIF-041 — a command that cannot act says so', () => {
  it('names the command and where to select something', () => {
    // A pattern and its argument, not a sentence: REQ-A11Y-020 forbids the pure layer from
    // concatenating prose, so the title is a placeholder the adapter substitutes.
    const message = missingTargetMessage('Compare with Local');
    expect(message.args).toEqual(['Compare with Local']);
    expect(message.message).toContain('{0}');
    expect(message.message).toContain('Changes view');
    expect(message.message).toContain('log');
  });

  it('has a title to name for every comparison command that can fail this way', () => {
    // The message is built from `COMPARISON_COMMANDS`. A command registered without an entry
    // there would fall back to its bare id — "compareWithLocal needs a file" — so this is the
    // check that keeps the sentence readable as the set grows.
    for (const id of ['compareWithLocal', 'compareBeforeWithLocal', 'compareWithLatest',
      'compareWithBranch', 'compareWithRevision', 'compareVersions']) {
      const entry = COMPARISON_COMMANDS.find((command) => command.id === `gongjubao.${id}`);
      expect(entry?.title, id).toBeTruthy();
      expect(missingTargetMessage(entry.title).args).toEqual([entry.title]);
    }
  });
});
