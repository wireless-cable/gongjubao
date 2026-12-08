/**
 * The log shows the repositories that are selected (REQ-TW-021).
 *
 * @covers REQ-TW-021
 */

import { describe, it, expect } from 'vitest';
import {
  ALL_REPOSITORIES, applyScope, describeScope, reconcileScope, sameScope, scopeOf, scopeRoot,
  scopeRoots,
  repositoriesInScope,
} from '../src/core/workspace/scope.ts';
import { mergePages, nextSource } from '../src/core/log/order.ts';

const ALL = ['/w/app', '/w/docs', '/w/sdk'];

describe('UT-TW-021 — the selection is a set, and nothing selected means everything', () => {
  it('defaults to every repository, never none', () => {
    // The whole trap of this requirement in one assertion: an empty selection must widen, not
    // narrow. An empty log on first open is indistinguishable from a broken one.
    expect(scopeOf([])).toEqual(ALL_REPOSITORIES);
    expect(scopeRoots(ALL_REPOSITORIES, ALL)).toEqual(ALL);
    expect(scopeRoots(scopeOf([]), ALL)).toEqual(ALL);
  });

  it('narrows to exactly the selected repositories', () => {
    expect(scopeRoots(scopeOf(['/w/app', '/w/sdk']), ALL)).toEqual(['/w/app', '/w/sdk']);
  });

  it('resolves against what exists, so a stale root cannot select a ghost', () => {
    expect(scopeRoots(scopeOf(['/w/app', '/w/gone']), ALL)).toEqual(['/w/app']);
  });

  it('keeps the survivors when one repository of a selection closes', () => {
    // All-or-nothing here would drop the user back to the combined view for closing a folder
    // they were not looking at.
    expect(reconcileScope(scopeOf(['/w/app', '/w/docs']), ['/w/app']))
      .toEqual(scopeOf(['/w/app']));
    expect(reconcileScope(scopeOf(['/w/gone']), ALL)).toEqual(ALL_REPOSITORIES);
  });

  it('has no single root when several are selected', () => {
    // Every caller of `scopeRoot` is asking "which repository am I in", and a two-repository
    // selection has no answer — `null` is the honest one, not the first of them.
    expect(scopeRoot(scopeOf(['/w/app']))).toBe('/w/app');
    expect(scopeRoot(scopeOf(['/w/app', '/w/docs']))).toBeNull();
    expect(scopeRoot(ALL_REPOSITORIES)).toBeNull();
  });

  it('tells two different multi-selections apart', () => {
    // `ScopeHolder.set` used to compare `scopeRoot`, which is `null` for both of these: the
    // change event would have been swallowed and the log never reloaded.
    expect(sameScope(scopeOf(['/w/app', '/w/docs']), scopeOf(['/w/app', '/w/sdk']))).toBe(false);
    expect(sameScope(scopeOf(['/w/app']), scopeOf(['/w/app']))).toBe(true);
    // One selection extending another: `every` alone answers `true` here, because it walks
    // the shorter list and finds nothing wrong with it.
    expect(sameScope(scopeOf(['/w/app']), scopeOf(['/w/app', '/w/docs']))).toBe(false);
    expect(sameScope(ALL_REPOSITORIES, scopeOf(['/w/app']))).toBe(false);
  });

  it('filters rows without reshaping or reordering them', () => {
    const rows = [{ r: '/w/app', n: 1 }, { r: '/w/docs', n: 2 }, { r: '/w/app', n: 3 }];
    expect(applyScope(rows, scopeOf(['/w/app']), (row) => row.r).map((row) => row.n))
      .toEqual([1, 3]);
    expect(applyScope(rows, ALL_REPOSITORIES, (row) => row.r)).toEqual(rows);
  });

  it('names a multiple selection in the picker', () => {
    expect(describeScope(scopeOf(['/w/app', '/w/docs']), (r) => r)).toBe('2 repositories');
  });
});

describe('UT-TW-021 — merging several repositories into one page', () => {
  const at = (date, id) => ({ date, id });
  const dateOf = (item) => item.date;

  it('orders by instant, not by the text of the timestamp', () => {
    // `%aI` carries the committer's offset. `21:30+00:00` is *later* than `22:00+02:00`, and
    // a lexicographic sort puts them the wrong way round for anyone who travels.
    const east = [at('2026-09-08T22:00:00+02:00', 'east')];
    const utc = [at('2026-09-08T21:30:00+00:00', 'utc')];
    expect(mergePages([east, utc], dateOf, { skip: 0, limit: 10 }).map((row) => row.id))
      .toEqual(['utc', 'east']);
  });

  it('takes the window out of the merged order, not out of each repository', () => {
    // The defect this exists to prevent: `--skip=1` in both repositories drops each one's
    // newest commit, which is not the merge's second commit.
    const app = [at('2026-09-08T05:00:00Z', 'a1'), at('2026-09-08T03:00:00Z', 'a2')];
    const doc = [at('2026-09-08T04:00:00Z', 'd1'), at('2026-09-08T02:00:00Z', 'd2')];
    expect(mergePages([app, doc], dateOf, { skip: 0, limit: 4 }).map((row) => row.id))
      .toEqual(['a1', 'd1', 'a2', 'd2']);
    expect(mergePages([app, doc], dateOf, { skip: 1, limit: 2 }).map((row) => row.id))
      .toEqual(['d1', 'a2']);
  });

  it('keeps page order for commits sharing a timestamp', () => {
    const app = [at('2026-09-08T05:00:00Z', 'a')];
    const doc = [at('2026-09-08T05:00:00Z', 'd')];
    expect(mergePages([app, doc], dateOf, { skip: 0, limit: 2 }).map((row) => row.id))
      .toEqual(['a', 'd']);
  });

  it('sorts an unreadable date last instead of poisoning the comparison', () => {
    const bad = [at('not a date', 'bad')];
    const good = [at('2020-01-01T00:00:00Z', 'old')];
    expect(mergePages([bad, good], dateOf, { skip: 0, limit: 2 }).map((row) => row.id))
      .toEqual(['old', 'bad']);
  });

  it('drops an empty repository without dropping the others', () => {
    const app = [at('2026-09-08T05:00:00Z', 'a')];
    expect(mergePages([[], app, []], dateOf, { skip: 0, limit: 5 }).map((row) => row.id))
      .toEqual(['a']);
  });
});

/**
 * @covers REQ-TW-021
 *
 * `repositoriesInScope` had **no test at all** — the only wholly uncovered function left in
 * `core/workspace/`, and the one its own comment says is shared *"because both callers depend
 * on the same fallback … a second copy of this rule is a second answer waiting to differ"*.
 * A rule kept in one place to stop two answers appearing, with nothing asserting what the one
 * answer is.
 *
 * The fallback is the whole of it: **nothing selected, or a selection matching nothing that
 * exists, means every repository.** Returning none instead would empty the log and look
 * exactly like a repository with no commits.
 */
describe('UT-TW-021 — which repositories a surface is reading', () => {
  const all = [
    { workspacePath: '' },
    { workspacePath: 'app' },
    { workspacePath: 'app/vendor/sdk' },
  ];

  it('means every repository when nothing is selected', () => {
    // `null` is "no selection", which is not the same as an empty selection and must not be
    // conflated with it — see the case below.
    expect(repositoriesInScope(all, null)).toEqual(all);
  });

  it('takes exactly the selected ones, in the order they are declared', () => {
    expect(repositoriesInScope(all, ['app'])).toEqual([{ workspacePath: 'app' }]);
    expect(repositoriesInScope(all, ['app/vendor/sdk', ''])).toEqual([
      { workspacePath: '' },
      { workspacePath: 'app/vendor/sdk' },
    ]);
  });

  it('falls back to every repository when the selection matches nothing', () => {
    // **The branch that matters.** A scope naming a repository that has since been removed —
    // closed folder, deleted worktree, renamed path — must not empty the view: an empty log
    // is indistinguishable from a repository with no commits, and the user has no way to tell
    // that their *filter* is the reason.
    expect(repositoriesInScope(all, ['gone'])).toEqual(all);
    expect(repositoriesInScope(all, [])).toEqual(all);
    expect(repositoriesInScope(all, ['gone', 'also-gone'])).toEqual(all);
  });

  it('keeps the ones that still exist when only some of the selection is stale', () => {
    // Partial staleness is not total: one repository closing should narrow the scope, not
    // discard it and silently show everything.
    expect(repositoriesInScope(all, ['app', 'gone'])).toEqual([{ workspacePath: 'app' }]);
  });

  it('answers for an empty workspace without special-casing it', () => {
    expect(repositoriesInScope([], null)).toEqual([]);
    expect(repositoriesInScope([], ['app'])).toEqual([]);
  });

  it('matches the root repository, whose workspace path is the empty string', () => {
    // The one that a truthiness check would drop: a repository at the workspace root has
    // `workspacePath === ''`, and `selected.includes('')` is the only thing that finds it.
    expect(repositoriesInScope(all, [''])).toEqual([{ workspacePath: '' }]);
  });
});

/** @covers REQ-TW-021 */
describe('UT-TW-021 — the k-way merge both routes use', () => {
  const at = (date, id) => ({ date, id });
  const dateOf = (item) => item.date;
  /** Before M14: one sort of every repository's prefix — the reference for monotonic input. */
  const sorted = (pages, window) => pages.flatMap((page, source) => page.map((item, index) => ({ item, source, index, at: Date.parse(item.date) })))
    .sort((l, r) => r.at - l.at || l.source - r.source || l.index - r.index).slice(window.skip, window.skip + window.limit).map((e) => e.item);
  const seeded = (seed) => { let x = seed >>> 0; return () => ((x = (x * 1664525 + 1013904223) >>> 0) / 2 ** 32); };

  it('keeps a repository\'s own order when its dates run backwards (a child stays above its parent)', () => {
    // git lists the child first; its author date is older than the parent's (clock skew).
    const skewed = [at('2026-09-08T01:00:00Z', 'child'), at('2026-09-08T09:00:00Z', 'parent')];
    const other = [at('2026-09-08T05:00:00Z', 'other')];
    expect(mergePages([skewed, other], dateOf, { skip: 0, limit: 3 }).map((row) => row.id)).toEqual(['other', 'child', 'parent']);
    // The control: the sort used before M14 put the parent above its child.
    expect(sorted([skewed, other], { skip: 0, limit: 3 }).map((row) => row.id)).toEqual(['parent', 'other', 'child']);
  });

  it('equals the old sort for repositories whose dates run in order, 500 random cases', () => {
    for (let seed = 1; seed <= 500; seed += 1) {
      const next = seeded(seed);
      const pages = Array.from({ length: 1 + Math.floor(next() * 4) }, (_, source) => {
        let time = Date.UTC(2026, 0, 1) + Math.floor(next() * 1e6);
        return Array.from({ length: Math.floor(next() * 12) }, (_, index) => at(new Date(time -= Math.floor(next() * 3) * 1000).toISOString(), `${source}.${index}`));
      });
      const window = { skip: Math.floor(next() * 8), limit: 1 + Math.floor(next() * 8) };
      expect(mergePages(pages, dateOf, window), `seed ${seed}`).toEqual(sorted(pages, window));
    }
  });

  it('pages join into the whole merge with no row twice and none missing, dates in any order', () => {
    for (let seed = 1; seed <= 300; seed += 1) {
      const next = seeded(seed);
      const pages = Array.from({ length: 1 + Math.floor(next() * 4) }, (_, source) =>
        Array.from({ length: Math.floor(next() * 15) }, (_, index) => at(new Date(Date.UTC(2026, 0, 1) + Math.floor(next() * 1e7)).toISOString(), `${source}.${index}`)));
      const whole = mergePages(pages, dateOf, { skip: 0, limit: 1000 }).map((row) => row.id);
      const size = 1 + Math.floor(next() * 5);
      const joined = [];
      for (let skip = 0; skip < whole.length; skip += size) joined.push(...mergePages(pages, dateOf, { skip, limit: size }).map((row) => row.id));
      expect(joined, `seed ${seed}`).toEqual(whole);
      // And each repository's rows appear in git's order.
      pages.forEach((page, source) => expect(whole.filter((id) => id.startsWith(`${source}.`)), `seed ${seed}`).toEqual(page.map((row) => row.id)));
    }
  });

  it('picks the latest head, the first repository on a tie, an unreadable date last', () => {
    expect(nextSource([3, 9, 5])).toBe(1);
    expect(nextSource([7, 7])).toBe(0);
    expect(nextSource([Number.NaN, 1])).toBe(1);
    expect(nextSource([undefined, Number.NaN])).toBe(1);
    expect(nextSource([undefined, undefined])).toBe(-1);
  });
});
