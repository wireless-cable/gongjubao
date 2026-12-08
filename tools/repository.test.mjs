/**
 * Repository discovery, the registry and odd-repository handling —
 * UT-GIT-001, UT-GIT-002, UT-GIT-003, UT-GIT-005.
 *
 * Tier 1: the walk runs over an in-memory filesystem, so nesting, depth bounds,
 * exclusions and symlink handling are provable without building a directory tree
 * (REQ-TST-001).
 */

import { describe, it, expect } from 'vitest';
import {
  discoverYielding, resolveRepository, hidesRepositories, resolveAt, YIELD_BUDGET_MS, placementOf,
} from '../src/core/repository/discovery.ts';
import {
  globToRegExp,
  ExcludeMatcher,
} from '../src/core/repository/glob.ts';
import {
  classifyGitDir,
  normalise,
  resolveGitdirPointer,
  resolveCommonDir,
  joinPath,
} from '../src/core/repository/gitdir.ts';
import {
  reconcile, activeRepositories, setEnabled, addManual, parseRegistry, serialiseRegistry, EMPTY_REGISTRY, discoveryExcludes,
} from '../src/core/repository/registry.ts';
import {
  classifyState,
  shallowWarning,
  emptyRepositoryMessage,
} from '../src/core/repository/state.ts';
import { ceilingOffer, suggestedCeiling } from '../src/core/repository/ceiling.ts';
import { render } from './render.mjs';
import { discover } from '../tests/integration/support/spec-tables.ts';

/**
 * An in-memory filesystem. `tree` maps a path to `'dir'`, or to file content.
 * A path ending in `@` is a symbolic link to a directory.
 */
function memoryFs(tree) {
  const isDir = (p) => tree[p] === 'dir' || tree[`${p}@`] === 'dir';
  return {
    readDirectory(path) {
      if (!isDir(path)) throw new Error(`ENOTDIR ${path}`);
      const prefix = path === '' ? '' : `${path}/`;
      const names = new Set();
      for (const key of Object.keys(tree)) {
        if (!key.startsWith(prefix) || key === path) continue;
        const rest = key.slice(prefix.length);
        if (rest.includes('/')) continue;
        names.add(rest);
      }
      return [...names].map((name) => {
        const link = name.endsWith('@');
        const clean = link ? name.slice(0, -1) : name;
        const value = tree[`${prefix}${name}`];
        // **A symlink is neither, and this used to say it was both.** `readdirSync` with
        // `withFileTypes` does not follow links, so Node reports `isDirectory` *and*
        // `isFile` as false for one — while this harness reported the type of its target.
        // A symlinked `.git` therefore looked like an ordinary directory here and resolved
        // to nothing in a real workspace, which is how that shipped. The tree still records
        // the target's type, because `readFile` and `exists` do resolve through a link.
        if (link) return { name: clean, isDirectory: false, isFile: false, isSymbolicLink: true };
        return {
          name: clean,
          isDirectory: value === 'dir',
          isFile: value !== 'dir',
          isSymbolicLink: false,
        };
      });
    },
    readFile(path) {
      // Resolves through a link, as the OS does, which `exists` below already did. Without
      // this a symlinked `.git` *file* — a worktree or submodule — read as absent.
      const value = tree[path] ?? tree[`${path}@`];
      return typeof value === 'string' && value !== 'dir' ? value : null;
    },
    exists: (path) => path in tree || `${path}@` in tree,
  };
}

const roots = (result) => result.repositories.map((r) => r.root).sort();
const options = (over = {}) => ({ maxDepth: 6, exclude: [], ...over });

/** @covers REQ-GIT-001, REQ-GIT-006 */
describe('UT-GIT-001 — discovering every root in the workspace', () => {
  /** The specification's own acceptance tree for REQ-GIT-001. */
  const acceptanceTree = {
    '/w': 'dir',
    '/w/a': 'dir',
    '/w/a/.git': 'dir',
    '/w/a/src': 'dir',
    '/w/a/vendor': 'dir',
    '/w/a/vendor/sdk': 'dir',
    '/w/a/vendor/sdk/.git': 'dir',
    '/w/docs': 'dir',
    '/w/docs/.git': 'dir',
  };

  it('finds a repository nested in another working tree, with no submodule relationship', () => {
    const result = discover(memoryFs(acceptanceTree), '/w', options());
    expect(roots(result)).toEqual(['/w/a', '/w/a/vendor/sdk', '/w/docs']);
  });

  it('treats the nested repository as an ordinary peer, not a submodule', () => {
    const result = discover(memoryFs(acceptanceTree), '/w', options());
    for (const repository of result.repositories) expect(repository.kind).toBe('ordinary');
  });

  it('never descends into a .git directory', () => {
    const tree = {
      '/w': 'dir',
      '/w/.git': 'dir',
      '/w/.git/modules': 'dir',
      '/w/.git/modules/x': 'dir',
      '/w/.git/modules/x/.git': 'dir',
    };
    expect(roots(discover(memoryFs(tree), '/w', options()))).toEqual(['/w']);
  });

  it('stops at the configured depth and says so rather than implying completeness', () => {
    const tree = { '/w': 'dir' };
    let path = '/w';
    for (let i = 0; i < 8; i++) {
      path += `/l${i}`;
      tree[path] = 'dir';
    }
    tree[`${path}/.git`] = 'dir';

    const shallow = discover(memoryFs(tree), '/w', options({ maxDepth: 3 }));
    expect(shallow.repositories).toEqual([]);
    expect(shallow.truncated).toBe(true);

    const deep = discover(memoryFs(tree), '/w', options({ maxDepth: 10 }));
    expect(deep.repositories).toHaveLength(1);
    expect(deep.truncated).toBe(false);
  });

  it('honours exclusion globs', () => {
    const tree = {
      '/w': 'dir',
      '/w/app': 'dir',
      '/w/app/.git': 'dir',
      '/w/node_modules': 'dir',
      '/w/node_modules/pkg': 'dir',
      '/w/node_modules/pkg/.git': 'dir',
    };
    expect(roots(discover(memoryFs(tree), '/w', options({ exclude: ['**/node_modules/**'] })))).toEqual(['/w/app']);
    expect(roots(discover(memoryFs(tree), '/w', options()))).toEqual(['/w/app', '/w/node_modules/pkg']);
  });

  it('does not follow a directory symlink, which could loop forever', () => {
    const tree = {
      '/w': 'dir',
      '/w/real': 'dir',
      '/w/real/.git': 'dir',
      '/w/loop@': 'dir',
      '/w/loop/.git': 'dir',
    };
    expect(roots(discover(memoryFs(tree), '/w', options()))).toEqual(['/w/real']);
  });

  it('finds a repository whose .git is a symlink to a directory', () => {
    // On a large tree such repositories were not discovered. `readdir` does not follow links, so such a `.git` is neither a
    // directory nor a file and was rejected before anything looked at it.
    const tree = {
      '/w': 'dir',
      '/w/repo': 'dir',
      '/w/repo/.git@': 'dir',
      '/w/repo/.git/HEAD': 'ref: refs/heads/main',
    };
    expect(roots(discover(memoryFs(tree), '/w', options()))).toEqual(['/w/repo']);
  });

  it('follows a symlinked .git file to the worktree it points at', () => {
    const tree = {
      '/w': 'dir',
      '/w/wt': 'dir',
      '/w/wt/.git@': 'gitdir: /main/.git/worktrees/wt',
    };
    const found = discover(memoryFs(tree), '/w', options()).repositories;
    expect(found.map((r) => [r.root, r.kind])).toEqual([['/w/wt', 'worktree']]);
  });

  it('says why a directory was passed over, for each of the silent reasons', () => {
    const tree = {
      '/w': 'dir',
      '/w/kept': 'dir',
      '/w/kept/.git': 'dir',
      '/w/linked@': 'dir',
      '/w/vendor': 'dir',
      '/w/vendor/.git': 'not a gitdir pointer',
      '/w/node_modules': 'dir',
      '/w/node_modules/pkg': 'dir',
    };
    const result = discover(memoryFs(tree), '/w', options({ exclude: ['**/node_modules/**'] }));
    expect(roots(result)).toEqual(['/w/kept']);
    expect(result.skippedCounts).toMatchObject({ symlink: 1, unresolved: 1, excluded: 1 });
    expect(result.skipped).toContainEqual({ path: 'linked', reason: 'symlink' });
    expect(result.skipped).toContainEqual({ path: 'vendor', reason: 'unresolved' });
  });

  it('names the bound that stopped the walk, not the other one', () => {
    const deep = { '/w': 'dir' };
    let path = '/w';
    for (const name of ['a', 'b', 'c']) { path = `${path}/${name}`; deep[path] = 'dir'; }
    const shallow = discover(memoryFs(deep), '/w', options({ maxDepth: 1 }));
    expect(shallow.bound).toBe('depth');

    // The ceiling stops the whole walk where a depth cut stops one branch, so it wins the
    // report — the old message named `maxDepth` and `exclude` whichever had tripped.
    const wide = { '/w': 'dir', '/w/a': 'dir', '/w/b': 'dir', '/w/c': 'dir' };
    expect(discover(memoryFs(wide), '/w', options({ maxDirectories: 2 })).bound).toBe('ceiling');
  });

  it('raises the alarm only when something could have hidden a repository', () => {
    const clean = discover(memoryFs({ '/w': 'dir', '/w/a': 'dir', '/w/a/.git': 'dir' }), '/w', options());
    expect(hidesRepositories(clean)).toBe(false);

    // A user's own exclusions doing their job are not a concern; `rescan` runs on every
    // `.git` change, and a warning on every walk is a warning nobody reads.
    const excluded = discover(
      memoryFs({ '/w': 'dir', '/w/node_modules': 'dir' }), '/w', options({ exclude: ['**/node_modules/**'] }));
    expect(hidesRepositories(excluded)).toBe(false);

    expect(hidesRepositories(discover(memoryFs({ '/w': 'dir', '/w/linked@': 'dir' }), '/w', options()))).toBe(true);
    expect(hidesRepositories(discover(
      memoryFs({ '/w': 'dir', '/w/v': 'dir', '/w/v/.git': 'rubbish' }), '/w', options()))).toBe(true);
  });

  it('does not walk into a dot-directory, and says it did not', () => {
    // A hidden folder is not inspected unless it is added explicitly. A walk of a large tree
    // spent all 20 000 of its directories and surfaced one repository, so this is the cheap half
    // of that too.
    const tree = {
      '/w': 'dir',
      '/w/app': 'dir',
      '/w/app/.git': 'dir',
      '/w/.cache': 'dir',
      '/w/.cache/vendored': 'dir',
      '/w/.cache/vendored/.git': 'dir',
    };
    const result = discover(memoryFs(tree), '/w', options());
    expect(roots(result)).toEqual(['/w/app']);
    expect(result.skippedCounts.hidden).toBe(1);
    expect(result.skipped).toContainEqual({ path: '.cache', reason: 'hidden' });
  });

  it('resolves a repository by path, for the one the walk cannot reach', () => {
    // REQ-GIT-002's *"add one discovery missed"*: the cases worth adding by hand are exactly
    // the ones a walk refuses — inside a dot-directory here.
    const tree = { '/w': 'dir', '/w/.cache': 'dir', '/w/.cache/vendored': 'dir', '/w/.cache/vendored/.git': 'dir' };
    const fs = memoryFs(tree);
    expect(roots(discover(fs, '/w', options()))).toEqual([]);
    expect(resolveAt(fs, '/w/.cache/vendored')?.root).toBe('/w/.cache/vendored');
  });

  it('answers nothing for a path that is not a repository, and does not throw', () => {
    const fs = memoryFs({ '/w': 'dir', '/w/plain': 'dir' });
    expect(resolveAt(fs, '/w/plain')).toBeNull();
    expect(resolveAt(fs, '/w/missing')).toBeNull();
  });

  it('skips an unreadable directory instead of abandoning the walk', () => {
    const fs = memoryFs({ '/w': 'dir', '/w/ok': 'dir', '/w/ok/.git': 'dir', '/w/denied': 'dir' });
    const guarded = {
      ...fs,
      readDirectory(path) {
        if (path === '/w/denied') throw new Error('EACCES');
        return fs.readDirectory(path);
      },
    };
    expect(roots(discover(guarded, '/w', options()))).toEqual(['/w/ok']);
  });

  it('stops at the directory ceiling rather than walking a pathological tree forever', () => {
    const tree = { '/w': 'dir' };
    for (let i = 0; i < 200; i++) tree[`/w/d${i}`] = 'dir';
    const result = discover(memoryFs(tree), '/w', options({ maxDirectories: 50 }));
    expect(result.truncated).toBe(true);
    expect(result.directoriesVisited).toBeLessThanOrEqual(50);
  });
});

/** @covers REQ-GIT-003, REQ-GIT-004 */
describe('UT-GIT-003 — worktrees and separate .git files', () => {
  it('resolves a .git file holding a relative gitdir pointer', () => {
    const tree = {
      '/w': 'dir',
      '/w/wt': 'dir',
      '/w/wt/.git': 'gitdir: ../main/.git/worktrees/wt\n',
      '/w/main': 'dir',
      '/w/main/.git': 'dir',
      '/w/main/.git/worktrees': 'dir',
      '/w/main/.git/worktrees/wt': 'dir',
      '/w/main/.git/worktrees/wt/commondir': '../..\n',
    };
    const result = discover(memoryFs(tree), '/w', options());
    const worktree = result.repositories.find((r) => r.root === '/w/wt');
    expect(worktree).toMatchObject({
      gitDir: '/w/main/.git/worktrees/wt',
      commonDir: '/w/main/.git',
      kind: 'worktree',
    });
  });

  it('resolves an absolute gitdir pointer', () => {
    expect(resolveGitdirPointer('/w/wt', 'gitdir: /elsewhere/.git/worktrees/wt')).toBe('/elsewhere/.git/worktrees/wt');
  });

  it('returns null for a .git file that is not a pointer', () => {
    expect(resolveGitdirPointer('/w', 'this is not a git file')).toBeNull();
  });

  it('recognises a submodule git dir, discovered as an ordinary repository', () => {
    expect(classifyGitDir('/w/.git/modules/sdk')).toBe('submodule');
    expect(classifyGitDir('/w/.git/worktrees/wt')).toBe('worktree');
    expect(classifyGitDir('/w/.git')).toBe('ordinary');
  });

  it('falls back to the git dir when there is no commondir file', () => {
    expect(resolveCommonDir('/w/.git', null)).toBe('/w/.git');
    expect(resolveCommonDir('/w/.git', '   ')).toBe('/w/.git');
  });

  it('ignores a .git entry that is neither a directory nor a file', () => {
    const fs = memoryFs({ '/w': 'dir' });
    expect(resolveRepository(fs, '/w', { name: '.git', isDirectory: false, isFile: false, isSymbolicLink: true })).toBeNull();
  });

  it('normalises . and .. out of a resolved path', () => {
    expect(normalise('/a/b/../c/./d')).toBe('/a/c/d');
    expect(normalise('/a/../..')).toBe('/');
    expect(joinPath('/a/b', '../c')).toBe('/a/b/../c');
  });
});

/** @covers REQ-GIT-002 */
describe('UT-GIT-002 — the registry\'s exclusions reach discovery', () => {
  // The registry's own `exclude` list was written and never applied.
  it('combines the setting\'s globs with the registry\'s, once each', () => {
    const registry = { version: 1, exclude: ['vendor/**', 'build/**'], repositories: [] };
    expect(discoveryExcludes(['build/**', 'tmp/**'], registry)).toEqual(['build/**', 'tmp/**', 'vendor/**']);
    expect(discoveryExcludes(undefined, registry)).toEqual(['vendor/**', 'build/**']);
  });
});

describe('UT-GIT-002 — the persisted registry', () => {
  const found = (...paths) => paths.map((root) => ({ root, gitDir: `${root}/.git`, commonDir: `${root}/.git`, kind: 'ordinary' }));

  it('records path, origin and enabled state for each repository', () => {
    const registry = reconcile(EMPTY_REGISTRY, found('/w/a'));
    expect(registry.repositories).toEqual([{ path: '/w/a', origin: 'discovered', enabled: true }]);
  });

  it('keeps a repository disabled across a rediscovery — a user decision outlives a scan', () => {
    let registry = reconcile(EMPTY_REGISTRY, found('/w/a', '/w/b'));
    registry = setEnabled(registry, '/w/a', false);
    registry = reconcile(registry, found('/w/a', '/w/b'));
    expect(registry.repositories.find((e) => e.path === '/w/a').enabled).toBe(false);
    expect(activeRepositories(registry).map((e) => e.path)).toEqual(['/w/b']);
  });

  it('keeps a manually added repository that discovery cannot see', () => {
    let registry = addManual(EMPTY_REGISTRY, '/outside/repo');
    registry = reconcile(registry, found('/w/a'));
    expect(registry.repositories.map((e) => e.path)).toEqual(['/outside/repo', '/w/a']);
    expect(registry.repositories.find((e) => e.path === '/outside/repo').origin).toBe('manual');
  });

  it('drops a discovered repository that has gone away', () => {
    let registry = reconcile(EMPTY_REGISTRY, found('/w/a', '/w/gone'));
    registry = reconcile(registry, found('/w/a'));
    expect(registry.repositories.map((e) => e.path)).toEqual(['/w/a']);
  });

  it('re-enables rather than duplicating when a known path is added again', () => {
    let registry = reconcile(EMPTY_REGISTRY, found('/w/a'));
    registry = setEnabled(registry, '/w/a', false);
    registry = addManual(registry, '/w/a');
    expect(registry.repositories).toHaveLength(1);
    expect(registry.repositories[0].enabled).toBe(true);
  });

  it('round-trips through JSON, never XML (REQ-SET-004)', () => {
    const registry = setEnabled(reconcile(EMPTY_REGISTRY, found('/w/a', '/w/b')), '/w/b', false);
    const text = serialiseRegistry(registry);
    expect(text.trimStart().startsWith('{')).toBe(true);
    expect(text).not.toContain('<?xml');
    expect(parseRegistry(text)).toEqual(registry);
  });

  it('survives a hand-edited file rather than failing activation', () => {
    expect(parseRegistry('not json at all')).toEqual(EMPTY_REGISTRY);
    expect(parseRegistry('null')).toEqual(EMPTY_REGISTRY);
    expect(parseRegistry('{"repositories":[{"path":""},{"nope":1},{"path":"/ok"}]}').repositories)
      .toEqual([{ path: '/ok', origin: 'discovered', enabled: true }]);
  });

  it('treats a missing enabled flag as enabled, not as disabled', () => {
    expect(parseRegistry('{"repositories":[{"path":"/a"}]}').repositories[0].enabled).toBe(true);
    expect(parseRegistry('{"repositories":[{"path":"/a","enabled":false}]}').repositories[0].enabled).toBe(false);
  });
});

/** @covers REQ-GIT-005 */
describe('UT-GIT-005 — bare, shallow, empty and detached degrade gracefully', () => {
  const probes = (over = {}) => ({ symbolicRef: '', headCommit: '', isShallow: 'false', isBare: 'false', ...over });

  it('reports a fresh repository as having no commits, naming the unborn branch', () => {
    const state = classifyState(probes({ symbolicRef: 'refs/heads/main\n' }));
    expect(state).toMatchObject({ hasCommits: false, unbornBranch: 'main', branch: null, detached: false });
    expect(render(emptyRepositoryMessage(state))).toContain('main');
    // The fallback is prose, so it is a nested message rather than an English literal
    // spliced into a translated sentence.
    expect(render(emptyRepositoryMessage({ ...state, unbornBranch: null })))
      .toBe('No commits yet. The first commit will create the current branch.');
  });

  it('does not mistake an unborn branch for a detached HEAD', () => {
    expect(classifyState(probes({ symbolicRef: 'refs/heads/main\n' })).detached).toBe(false);
  });

  it('reports a detached HEAD', () => {
    const state = classifyState(probes({ symbolicRef: '', headCommit: 'a1b2c3d\n' }));
    expect(state).toMatchObject({ detached: true, branch: null, hasCommits: true });
  });

  it('reports an ordinary repository on a branch', () => {
    const state = classifyState(probes({ symbolicRef: 'refs/heads/feature/x\n', headCommit: 'a1b2c3d\n' }));
    expect(state).toMatchObject({ branch: 'feature/x', detached: false, hasCommits: true });
  });

  it('reports shallow and bare', () => {
    expect(classifyState(probes({ isShallow: 'true\n' })).shallow).toBe(true);
    expect(classifyState(probes({ isBare: 'true\n' })).bare).toBe(true);
    expect(classifyState(probes()).shallow).toBe(false);
  });

  it('warns per surface, following the reference implementation\'s verified wording for annotations', () => {
    expect(render(shallowWarning('blame'))).toContain('Blame might be inaccurate');
    expect(render(shallowWarning('log'))).toContain('History might be inaccurate');
    expect(render(shallowWarning('blame'))).toContain('shallow');
  });
});

describe('exclusion globs', () => {
  it('matches a directory and everything under it', () => {
    const matcher = new ExcludeMatcher(['**/node_modules/**']);
    expect(matcher.matches('node_modules')).toBe(true);
    expect(matcher.matches('node_modules/pkg')).toBe(true);
    expect(matcher.matches('app/node_modules/pkg/deep')).toBe(true);
    expect(matcher.matches('app/src')).toBe(false);
    expect(matcher.matches('my_node_modules')).toBe(false);
  });

  it('keeps * inside one segment', () => {
    expect(globToRegExp('*.log').test('a.log')).toBe(true);
    expect(globToRegExp('*.log').test('dir/a.log')).toBe(false);
    expect(globToRegExp('**/*.log').test('dir/a.log')).toBe(true);
  });

  it('escapes regex metacharacters in a literal pattern', () => {
    expect(globToRegExp('a+b(c)').test('a+b(c)')).toBe(true);
    expect(globToRegExp('a+b(c)').test('aab_c_')).toBe(false);
  });

  it('is empty when given no patterns', () => {
    expect(new ExcludeMatcher([]).empty).toBe(true);
    expect(new ExcludeMatcher(['   ']).matches('anything')).toBe(false);
  });
});

/**
 * UT-PERF-008 — the walk hands the thread back (REQ-PERF-008).
 *
 * @covers REQ-PERF-008
 *
 * **Measured before it was written.** The stress pass (REQ-TST-055) drove a rescan over a
 * 97 333-directory workspace and timed the event loop through it: **436 ms** in which nothing
 * else on the extension host could run, against the requirement's 50 ms. `discover` is a
 * synchronous recursive walk, so for its whole length it *is* the host.
 *
 * What is testable without a filesystem is the pacing rule — that the yield happens, that it
 * happens at the stated interval, and that pausing changes nothing about the answer. The
 * yield itself is injected for exactly that reason: a test can count calls instead of waiting
 * on a timer, which REQ-TST-023 would refuse anyway.
 */
describe('UT-PERF-008 — the discovery walk yields', () => {
  /** A tree of `count` sibling directories under `/w`, none of them repositories. */
  const wide = (count) => {
    const tree = { '/w': 'dir' };
    for (let index = 0; index < count; index += 1) tree[`/w/d${index}`] = 'dir';
    return tree;
  };

  /** A clock the test drives: every reading is one millisecond later than the last. */
  const tickingClock = (perDirectory) => {
    let at = 0;
    return () => (at += perDirectory);
  };

  it('yields when the budget is spent, however many directories that took', async () => {
    // Ten directories, each costing 3 ms of clock, against a 10 ms budget: the walk hands the
    // thread back roughly every fourth one. **Time, not a count** — measured on the stress
    // workspace, 500 directories cost 78 ms in one run and 231 ms in the next.
    let yields = 0;
    await discoverYielding(
      memoryFs(wide(10)), '/w', options(), async () => { yields += 1; }, 10, tickingClock(3),
    );
    expect(yields).toBeGreaterThanOrEqual(2);
    expect(yields).toBeLessThanOrEqual(4);
  });

  it('holds the thread for one slow directory and no longer', async () => {
    // The case a count cannot see: four directories, each one 100 ms of clock. Every one of
    // them spends the budget, so every one of them is followed by a yield.
    let yields = 0;
    await discoverYielding(
      memoryFs(wide(3)), '/w', options(), async () => { yields += 1; }, 10, tickingClock(100),
    );
    expect(yields).toBe(4);
  });

  it('does not yield on a walk that never spends the budget', () => {
    // The control: a counter that only ever went up would satisfy both tests above.
    let yields = 0;
    return discoverYielding(
      memoryFs(wide(3)), '/w', options(), async () => { yields += 1; }, 10, () => 0,
    ).then(() => expect(yields).toBe(0));
  });

  it('finds exactly what the unpaused walk finds', async () => {
    // Pausing may not change the answer — the yields are in the middle of a recursion that
    // carries `seen`, `visited` and the skip counts across them.
    const tree = {
      '/w': 'dir',
      '/w/a': 'dir', '/w/a/.git': 'dir',
      '/w/a/vendor': 'dir', '/w/a/vendor/sdk': 'dir', '/w/a/vendor/sdk/.git': 'dir',
      '/w/docs': 'dir', '/w/docs/.git': 'dir',
      '/w/.hidden': 'dir',
    };
    const straight = discover(memoryFs(tree), '/w', options());
    // Yielding after every single directory, which is the harshest pacing there is.
    const paused = await discoverYielding(
      memoryFs(tree), '/w', options(), async () => {}, 0, tickingClock(1),
    );
    expect(paused).toEqual(straight);
  });

  it('states the budget it paces on, rather than hiding it in a loop', () => {
    // A fifth of REQ-PERF-008's 50 ms, because the budget is checked *between* directories
    // and the slowest single one is added to it.
    expect(YIELD_BUDGET_MS).toBe(10);
  });
});

/**
 * UT-GIT-039 — the ceiling offers the raise where it happens.
 *
 * @covers REQ-GIT-039
 *
 * **Measured, and it is the same report a second time.** The stress pass drove discovery
 * over a 97 498-directory monorepo holding 61 repositories and found **34**: the walk spent
 * its 50 000-directory budget and stopped, and 27 repositories were not there. The first fix made
 * the walk *say* it stopped, which answers "the extension is silent" and does not answer
 * "half my repositories are missing".
 */
describe('UT-GIT-039 — offering the raise when the walk stops at the ceiling', () => {
  const stopped = (over = {}) => ({
    result: { truncated: true, bound: 'ceiling', directoriesVisited: 50_000, ...over },
    limit: 50_000,
    alreadyAsked: false,
  });

  it('offers, and says what it would write', () => {
    expect(ceilingOffer(stopped())).toEqual({ kind: 'offer', suggested: 100_000, visited: 50_000 });
  });

  it('says nothing when the walk finished', () => {
    // The control: an offer that fired on every walk would be a prompt on every `.git` change.
    expect(ceilingOffer(stopped({ truncated: false, bound: undefined })).kind).toBe('nothing');
  });

  it('says nothing about a depth cut, which raising the budget would not fix', () => {
    // Different mistakes, different fixes: a depth cut means the repositories are deeper than
    // `maxDepth`, and a bigger directory budget finds none of them.
    expect(ceilingOffer(stopped({ bound: 'depth' })).kind).toBe('nothing');
  });

  it('asks once per session, whichever way it was answered', () => {
    // A rescan runs on every `.git` change. A prompt that comes back is one answered by
    // turning discovery off.
    expect(ceilingOffer({ ...stopped(), alreadyAsked: true }).kind).toBe('nothing');
  });

  it('doubles, because the walk cannot know how much bigger the tree is', () => {
    expect(suggestedCeiling(50_000)).toBe(100_000);
    expect(suggestedCeiling(200_000)).toBe(400_000);
    // A nonsense limit is still a number somebody has to be offered something better than.
    expect(suggestedCeiling(0)).toBe(2);
    expect(suggestedCeiling(-5)).toBe(2);
  });
});

/** @covers REQ-GIT-003 */
describe('UT-GIT-003 — a folder whose repository says it lives elsewhere', () => {
  // S16, measured: with `core.worktree` naming the parent, the extension's own
  // `status` from the folder listed the parent's files and `rev-parse --show-toplevel`
  // answered the parent; `stash push --include-untracked` runs with no pathspec, so Stash
  // would have stashed — removed — everything untracked under the parent.
  const ordinary = { root: '/w/app', gitDir: '/w/app/.git', kind: 'ordinary' };

  it('is in place when git names the folder as the working tree', () => {
    expect(placementOf(ordinary, '/w/app', null)).toBe('inPlace');
    expect(placementOf(ordinary, '/w/app/', null)).toBe('inPlace');
    expect(placementOf(ordinary, 'C:/w/app', null, 'c:/w/app')).toBe('inPlace');
  });

  it('is elsewhere when core.worktree moved the working tree', () => {
    expect(placementOf(ordinary, '/w', null)).toBe('worktreeElsewhere');
    expect(placementOf(ordinary, '/home/user', null)).toBe('worktreeElsewhere');
  });

  it('accepts the real path when the workspace names the folder through a symlink', () => {
    // The workspace folder is `/home/u/proj -> /data/proj`; git answers with the real path.
    expect(placementOf({ ...ordinary, root: '/home/u/proj', gitDir: '/home/u/proj/.git' }, '/data/proj', null, '/data/proj')).toBe('inPlace');
  });

  it('treats an unanswered toplevel as unknown, not as a mismatch', () => {
    expect(placementOf(ordinary, null, null)).toBe('inPlace');
  });

  it('requires a bare pointer file to have been made for this folder', () => {
    // `gitdir: /home/user/real/.git` in a folder that is not that repository's working tree:
    // its files show as deleted there, and Stage All + Commit would commit that (measured).
    const lure = { root: '/w/lure', gitDir: '/home/user/real/.git', kind: 'ordinary' };
    expect(placementOf(lure, '/w/lure', null)).toBe('gitDirElsewhere');
    expect(placementOf(lure, '/w/lure', '/home/user/real')).toBe('gitDirElsewhere');
    // `git init --separate-git-dir` records the folder in core.worktree, absolute…
    expect(placementOf(lure, '/w/lure', '/w/lure')).toBe('inPlace');
    // …and a submodule records it relative to its git dir, which is the same rule.
    expect(placementOf({ root: '/w/sub', gitDir: '/w/.git/modules/sub', kind: 'ordinary' }, '/w/sub', '../../../sub')).toBe('inPlace');
  });

  it('does not ask a linked worktree or a submodule for core.worktree: their paths say it', () => {
    expect(placementOf({ root: '/w/wt', gitDir: '/w/main/.git/worktrees/wt', kind: 'worktree' }, '/w/wt', null)).toBe('inPlace');
    expect(placementOf({ root: '/w/sdk', gitDir: '/w/.git/modules/sdk', kind: 'submodule' }, '/w/sdk', null)).toBe('inPlace');
  });

  it('checks the working tree before the pointer, so a moved worktree with a pointer is still elsewhere', () => {
    expect(placementOf({ root: '/w/wt', gitDir: '/w/main/.git/worktrees/wt', kind: 'worktree' }, '/w', null)).toBe('worktreeElsewhere');
  });
});

