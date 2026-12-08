/**
 * The branches nothing had taken.
 *
 * @covers REQ-CMT-011, REQ-CNF-004
 *
 * Found by reading the **branch** coverage report rather than by imagining what might be
 * missing — the domain layer was at 92.99% of branches with 98.75% of lines, and the gap
 * between those two numbers is exactly "code that runs, down one path only".
 *
 * What was in the gap is not exotic. It is the *unknown-context* cases: a rebase before git
 * has said which branch, a status git reports for a copy, a delete on the side that is
 * recoverable. Every one of them is a state a user reaches by doing something ordinary, and
 * every one of them had been written and never exercised.
 */

import { describe, it, expect } from 'vitest';
import { entriesFor } from '../src/core/changes/from-status.ts';
import { sidesFor, columnTitles } from '../src/core/conflicts/sides.ts';
import { joinPath, normalise } from '../src/core/repository/gitdir.ts';
import { parseRemote } from '../src/core/history/remote-url.ts';

/** A status pair as `git status --porcelain=v2` reports one. */
const entry = (staged, unstaged) => ({ path: 'f.txt', staged, unstaged });

/** The rows the Changes view draws for one entry: production's own classification. */
const rows = (staged, unstaged) => entriesFor('', { entries: [entry(staged, unstaged)] },
  { filterOwnPaths: (_repository, paths) => paths }).map((row) => row.status);

/** @covers REQ-CMT-011 */
describe('UT-CMT-011 — every status git can report, including the ones nothing had asked for', () => {
  // Asserted of `entriesFor`, which draws the rows. These cases were written against
  // `toChangeStatus`, which nothing in production called and which is gone.
  it('separates a staged delete from a file that is merely gone', () => {
    // `D.` is a recorded intention; `.D` is recoverable with a checkout.
    expect(rows('deleted', 'unmodified')).toEqual(['deleted']);
    expect(rows('unmodified', 'deleted')).toEqual(['missing']);
  });

  it('reports a copy as a copy, a rename as a rename, an addition as an addition', () => {
    expect(rows('copied', 'unmodified')).toEqual(['copied']);
    expect(rows('renamed', 'unmodified')).toEqual(['renamed']);
    expect(rows('added', 'unmodified')).toEqual(['added']);
  });

  it('calls an ignored file ignored, and an untracked one unversioned', () => {
    expect(rows('unmodified', 'ignored')).toEqual(['ignored']);
    expect(rows('unmodified', 'untracked')).toEqual(['unversioned']);
  });

  it('draws a conflict as one conflicted row, whichever side git marks', () => {
    for (const [staged, unstaged] of [['unmerged', 'unmodified'], ['unmodified', 'unmerged'], ['unmerged', 'unmerged'], ['added', 'unmerged']]) {
      expect(rows(staged, unstaged), `${staged}/${unstaged}`).toEqual(['conflicted']);
    }
  });

  it('shows both sides of a file changed in the index and again on disk (REQ-CMT-021)', () => {
    expect(rows('modified', 'modified')).toEqual(['modified', 'modified']);
    expect(rows('unmodified', 'modified')).toEqual(['modified']);
  });
});

describe('UT-CNF-004 — whose side is whose, when git has not said yet', () => {
  const base = {
    operation: 'merge', branch: null, incoming: null, rebaseOnto: null, rebaseHeadName: null,
  };

  it('inverts the sides for a rebase, which is the whole of the requirement', () => {
    // REQ-CNF-004's acceptance: rebasing `feature` onto `main`, **Yours** names `main` and
    // **Theirs** names `feature`. It reads backwards to everyone the first time, which is why
    // the extension states it rather than leaving the user to work it out.
    const sides = sidesFor({
      ...base, operation: 'rebase', rebaseOnto: 'main', rebaseHeadName: 'refs/heads/feature',
    });
    expect(sides.yours).toBe('main');
    expect(sides.theirs).toBe('feature');
  });

  it('names something rather than nothing when the rebase state is incomplete', () => {
    // **The branch nothing had taken.** `.git/rebase-merge/onto` and `head-name` are written
    // as the rebase starts, so a conflict raised before or between them leaves either absent
    // — and a pane headed `undefined` is worse than one headed "the base branch".
    const sides = sidesFor({ ...base, operation: 'rebase' });
    expect(sides.yours).toBe('the base branch');
    expect(sides.theirs).toBe('the branch being rebased');
    expect(sides.yours).not.toMatch(/undefined|null/);
    expect(sides.theirs).not.toMatch(/undefined|null/);
  });

  it('names something rather than nothing for a merge with no branch', () => {
    // Detached HEAD, which is an ordinary state during a bisect or after checking out a tag.
    expect(sidesFor(base)).toEqual({ yours: 'HEAD', theirs: 'the incoming change' });
  });

  it('shortens a full ref for the pane, but not a bare name', () => {
    // `head-name` is written as `refs/heads/feature`; a pane headed with the full ref wastes
    // the width on a prefix that is the same for every branch there has ever been.
    expect(sidesFor({ ...base, operation: 'rebase', rebaseHeadName: 'refs/heads/a/b' }).theirs)
      .toBe('a/b');
    expect(sidesFor({ ...base, operation: 'rebase', rebaseHeadName: 'feature' }).theirs)
      .toBe('feature');
  });

  it('gives both columns a title in every one of those states', () => {
    // **The two composed**, which is the only way they are ever used: `columnTitles` takes
    // `sidesFor`'s output, not a context. The first draft of this case passed the context
    // straight in and got `Yours (undefined)` — which is what the fallbacks above exist to
    // prevent, arrived at by calling the pair wrongly rather than by any of them failing.
    for (const context of [
      base,
      { ...base, operation: 'rebase' },
      { ...base, operation: 'rebase', rebaseOnto: 'main' },
      { ...base, operation: 'rebase', rebaseHeadName: 'refs/heads/feature' },
      { ...base, branch: 'main', incoming: 'feature' },
    ]) {
      const titles = columnTitles(sidesFor(context));
      for (const value of Object.values(titles)) {
        expect(String(value), JSON.stringify(context)).not.toMatch(/undefined|null/);
        expect(String(value), JSON.stringify(context)).not.toMatch(/\(\)$/);
      }
    }
  });
});

/**
 * @covers REQ-GIT-005, REQ-ARC-042
 *
 * Path arithmetic, on the inputs a worktree and a Windows checkout actually produce.
 * `joinPath` and `normalise` avoid `node:path` on purpose — *"so this stays free of platform
 * assumptions"* — which means they carry their own drive-letter and `..` handling, and those
 * were the branches nothing had taken.
 */
describe('UT-GIT-005 — joining and normalising a path without node:path', () => {
  it('lets an absolute part replace everything before it', () => {
    // The rule `path.join` does not have and `path.resolve` does. A `gitdir:` pointer may be
    // absolute, and appending it to the directory holding the `.git` file would produce
    // `/repo//var/lib/…` — a path that exists nowhere.
    expect(joinPath('/repo', 'a', '/var/lib')).toBe('/var/lib');
    expect(joinPath('/repo', 'a', 'b')).toBe('/repo/a/b');
  });

  it('lets a Windows drive letter replace everything before it too', () => {
    // The same rule, and the branch that only fires on a checkout with a drive letter in the
    // pointer — which is every Windows worktree.
    expect(joinPath('/repo', 'C:/work/repo')).toBe('C:/work/repo');
    expect(joinPath('C:/work', 'sub')).toBe('C:/work/sub');
  });

  it('joins onto an empty base without a leading separator', () => {
    expect(joinPath('', 'a', 'b')).toBe('a/b');
  });

  it('collapses . and .. the way a worktree pointer needs', () => {
    // `.git` in a linked worktree holds a *relative* pointer, so this runs on every worktree
    // this extension opens.
    expect(normalise('/repo/.git/worktrees/wt/../../..')).toBe('/repo');
    expect(normalise('a/./b/../c')).toBe('a/c');
    expect(normalise('a//b')).toBe('a/b');
  });

  it('keeps a relative .. that cannot be collapsed, and drops one that would escape a root', () => {
    // **The two halves of the same branch.** A relative path may legitimately begin `../`, so
    // those are kept; an absolute one cannot go above `/`, and inventing a segment there
    // would build a path pointing outside the filesystem.
    expect(normalise('../../a')).toBe('../../a');
    expect(normalise('/../a')).toBe('/a');
    expect(normalise('C:/../a')).toBe('C:/a');
  });

  it('keeps the drive letter and the leading slash where they were', () => {
    expect(normalise('C:/work/./repo')).toBe('C:/work/repo');
    expect(normalise('/a/b')).toBe('/a/b');
    expect(normalise('a/b')).toBe('a/b');
  });
});

/** @covers REQ-HIS-020 */
describe('UT-HIS-020 — remote URLs, in the shapes people really configure', () => {
  it('reads the scp-like form git accepts and no URL parser does', () => {
    // `git@github.com:owner/repo.git` is not a URL — `new URL()` refuses it — and it is what
    // every SSH clone produces. This is the branch that exists for it.
    expect(parseRemote('git@github.com:owner/repo.git'))
      .toMatchObject({ hostname: 'github.com', path: 'owner/repo' });
    // Without a user, which is legal and common in `~/.ssh/config` setups.
    expect(parseRemote('github.com:owner/repo')).toMatchObject({ path: 'owner/repo' });
  });

  it('does not mistake a real URL for the scp form', () => {
    // `https://host:443/owner/repo` matches the scp pattern too — the guard is the `://`,
    // and getting it wrong would send the user to `https://https/...`.
    expect(parseRemote('https://github.com:443/owner/repo.git'))
      .toMatchObject({ hostname: 'github.com', path: 'owner/repo' });
  });

  it('refuses what it cannot turn into a page', () => {
    for (const url of ['', '   ', 'git@github.com:', 'not a url at all', '/local/path']) {
      expect(parseRemote(url), JSON.stringify(url)).toBe(null);
    }
  });

  it('never carries credentials into a browser URL', () => {
    // **The one with consequences.** A remote may hold a token; opening the file on the web
    // must not put it in the address bar, the history, or a shared screen.
    const parsed = parseRemote('https://user:secret-token@github.com/owner/repo.git');
    expect(parsed?.origin).not.toContain('secret-token');
    expect(parsed?.origin).not.toContain('user');
    expect(parsed?.hostname).toBe('github.com');
  });
});
