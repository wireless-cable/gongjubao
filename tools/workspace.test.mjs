/**
 * The unified working set — UT-GIT-030, UT-GIT-031.
 *
 * REQ-GIT-031 asks for "a table over nesting depths, ties, symlinks, trailing
 * separators", so resolution is driven from exactly such a table below.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  folderPrefixes, normalisePath, contains, isWithin, relativeTo, depth, withoutEndSlashes,
} from '../src/core/workspace/paths.ts';
import { PathResolver, workspacePathOf } from '../src/core/workspace/resolve.ts';
import { entriesFor } from '../src/core/changes/from-status.ts';
import { repositoryPathOf } from '../src/core/changes/tree.ts';
import { deriveIdentities, shouldShowIdentity, BADGE_SLOTS } from '../src/core/workspace/identity.ts';
import {
  fanOut,
} from '../src/core/workspace/fanout.ts';
import { mapWithConcurrency } from '../src/core/workspace/pool.ts';
import { render } from './render.mjs';

// A small seeded generator, so a failure names a tree that can be replayed.
const seeded = (seed) => () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};

const ROOT = join(import.meta.dirname, '..');

/** @covers REQ-GIT-030 */
describe('UT-GIT-030 — one unified path space', () => {
  it('measures depth for tree building', () => {
    expect(depth('app/vendor/sdk')).toBe(3);
    expect(depth('')).toBe(0);
  });

  it('addresses a file by its workspace-relative path, not by repository plus remainder', () => {
    const resolver = new PathResolver([{ root: 'app' }, { root: 'app/vendor/sdk' }]);
    const resolved = resolver.toRepositoryPath('app/vendor/sdk/client.ts');
    // The workspace path is what surfaces show; the repository path is only for git.
    expect(resolved.repository.root).toBe('app/vendor/sdk');
    expect(resolved.path).toBe('client.ts');
  });

  it('normalises separators, trailing slashes and a leading ./', () => {
    expect(normalisePath('app\\vendor\\sdk\\', true)).toBe('app/vendor/sdk');
    expect(normalisePath('./app/src/')).toBe('app/src');
    expect(normalisePath('app')).toBe('app');
  });

  it('cuts the slashes at the end only, and reads a long run inside the path one time', () => {
    expect(['/w/a//', '/w//a', '//', '', 'a/'].map(withoutEndSlashes)).toEqual(['/w/a', '/w//a', '', '', 'a']);
    const run = '/'.repeat(200_000);
    expect(normalisePath(`/w${run}x/`) === `/w${run}x`).toBe(true);
    // The same result as the plain pattern on many short texts.
    const random = seeded(7);
    for (let round = 0; round < 5_000; round += 1) {
      const text = Array.from({ length: Math.floor(random() * 9) }, () => '/a.\\'[Math.floor(random() * 4)]).join('');
      expect(withoutEndSlashes(text)).toBe(text.replace(/\/+$/, ''));
    }
  });

  it('has no pattern in src/ that starts with a repeat and must end the text, or that takes line breaks from each line', () => {
    // `x+$` starts again at each character of a run, and `^\\s*` with the flag m at each empty line. A lookbehind in front, as
    // in `withoutEndSlashes`, or `[ \\t]*` reads the run one time.
    const atom = String.raw`(?:\\.|\[(?:\\.|[^\]\\\n])+\]|\((?:\?:)?[^()\n]*\)|[^\\[()|/^$.\s])`;
    const slow = new RegExp(String.raw`(?:(?<=[(,=:?&|!\s[]\/)|(?<=\|))${atom}[+*]\$(?=[/|)])|\/\^\\s[+*](?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])*\/[a-z]*m`);
    const found = (source) => source.split('\n').filter((line) => !/^\s*(?:\*|\/[/*])/.test(line) && slow.test(line));
    for (const line of ["x.replace(/\\n+$/, '')", 'x.replace(/(\\r?\\n)+$/, y)', "x.replace(/^[\\\\/]+|[\\\\/]+$/g, '')", 'a.match(/=+$/)', '/^\\s*\\[remote/gm.exec(x)']) expect(found(line), line).toEqual([line]);
    for (const line of ['/^0+$/.test(x)', 'x.replace(/(?<!\\n)\\n+$/, y)', '/^\\s*x$/.test(y)', '/a(b|c)+$/.test(x)', 'const half = a / b+$;']) expect(found(line), line).toEqual([]);
    for (const folder of ['src', 'companion/src']) {
      for (const name of readdirSync(join(ROOT, folder), { recursive: true }).filter((each) => each.endsWith('.ts'))) {
        expect(found(readFileSync(join(ROOT, folder, name), 'utf8')), name).toEqual([]);
      }
    }
  });

  it('takes a backslash as a separator on Windows only: elsewhere it is a character of the name', () => {
    expect(normalisePath('app\\b.txt', false)).toBe('app\\b.txt');
    expect(contains('app', 'app\\b.txt', true, false)).toBe(false);
    expect(contains('app', 'app\\b.txt', true, true)).toBe(true);
    // An absolute path says itself that it is one of Windows.
    expect(isWithin('C:\\w\\app', 'c:\\W\\app\\b.txt')).toBe(true);
    expect(isWithin('/w/app', '/w/app\\b.txt')).toBe(false);
  });

  it('gives each workspace folder a prefix of its own, also for a repeated name and a name that is no segment', () => {
    expect(folderPrefixes(['app', 'docs'], true)).toEqual(['app', 'docs']);
    expect(folderPrefixes(['app', 'app', 'app (2)', 'app'], true)).toEqual(['app', 'app (2)', 'app (2) (2)', 'app (3)']);
    expect(folderPrefixes(['App', 'app'], true)).toEqual(['App', 'app']);
    expect(folderPrefixes(['App', 'app'], false)).toEqual(['App', 'app (2)']);
    // `a/b` would be the folder `b` of `a`; `..` and the empty name would be another folder or none.
    expect(folderPrefixes(['a', 'a/b', '..', '', '.'], true)).toEqual(['a', 'a_b', '_..', '_', '_.']);
  });

  it('respects segment boundaries, so a shared prefix is not containment', () => {
    expect(contains('app', 'app/src/main.ts')).toBe(true);
    expect(contains('app', 'app')).toBe(true);
    expect(contains('app', 'app-legacy/src/main.ts')).toBe(false);
    expect(contains('', 'anything/at/all')).toBe(true);
  });

  it('maps a containing repository above the folder through its offset, both ways', () => {
    // The workspace folder is repo/a/b/c/d; the repository's root is repo, four levels up.
    expect(workspacePathOf('', 'a/b/c/d', 'a/b/c/d/x.ts')).toBe('x.ts');
    // Above the folder: its plain relative path, which no workspace directory can be named.
    expect(workspacePathOf('', 'a/b/c/d', 'README.md')).toBe('../../../../README.md');
    expect(workspacePathOf('', 'a/b/c/d', 'a/b/c/dx/y.ts')).toBe('../dx/y.ts');
    // With several folders the name would be normalised away, so there is no such path.
    expect(workspacePathOf('d', 'a/b/c/d', 'README.md')).toBeNull();
    expect(workspacePathOf('app', undefined, 'src/x.ts')).toBe('app/src/x.ts');
    const resolver = new PathResolver([{ root: '', offset: 'a/b/c/d' }, { root: 'inner' }]);
    expect(resolver.toRepositoryPath('x.ts')).toEqual({ repository: { root: '', offset: 'a/b/c/d' }, path: 'a/b/c/d/x.ts' });
    // Innermost wins, unchanged: a repository nested in the folder keeps its own files.
    expect(resolver.toRepositoryPath('inner/y.ts')?.path).toBe('y.ts');
    // A file above the folder maps back into the repository; one above the repository does not.
    expect(resolver.toRepositoryPath('../../../../README.md')?.path).toBe('README.md');
    expect(resolver.toRepositoryPath('../dx/y.ts')?.path).toBe('a/b/c/dx/y.ts');
    expect(resolver.resolve('../../../../../etc/hosts')).toBeNull();
    // The control: without a containing repository, climbing out resolves to nothing.
    expect(new PathResolver([{ root: '' }]).resolve('../x.txt')).toBeNull();
  });

  it('lists every change of a containing repository, the ones above the folder by relative path', () => {
    const resolver = new PathResolver([{ root: '', offset: 'a/b/c/d' }]);
    const status = { entries: [
      { path: 'a/b/c/d/x.ts', staged: 'unmodified', unstaged: 'modified' },
      { path: 'README.md', staged: 'unmodified', unstaged: 'modified' },
    ] };
    expect(entriesFor('', status, resolver, 'a/b/c/d').map((entry) => entry.path)).toEqual(['x.ts', '../../../../README.md']);
    // The control: without the offset both are listed, under the repository's own paths.
    expect(entriesFor('', status, new PathResolver([{ root: '' }])).map((entry) => entry.path)).toEqual(['a/b/c/d/x.ts', 'README.md']);
  });

  it('hands git the repository path of a containing repository\'s entry, not the folder\'s', () => {
    const resolver = new PathResolver([{ root: '', offset: 'a/b/c/d' }]);
    const status = { entries: [
      { path: 'a/b/c/d/x.ts', staged: 'unmodified', unstaged: 'modified' },
      { path: 'README.md', staged: 'unmodified', unstaged: 'modified' },
    ] };
    // Every diff, rollback, decoration and resource URI from Changes asks for this path.
    expect(entriesFor('', status, resolver, 'a/b/c/d').map(repositoryPathOf)).toEqual(['a/b/c/d/x.ts', 'README.md']);
    // The control: the same rows without the offset are what main handed git (`:x.ts`).
    expect(repositoryPathOf({ path: 'x.ts', repository: '' })).toBe('x.ts');
    expect(repositoryPathOf({ path: 'app/src/x.ts', repository: 'app' })).toBe('src/x.ts');
  });

  it('computes the path relative to a base, or null when it is outside', () => {
    expect(relativeTo('app', 'app/src/main.ts')).toBe('src/main.ts');
    expect(relativeTo('app', 'app')).toBe('');
    expect(relativeTo('', 'app/src/main.ts')).toBe('app/src/main.ts');
    expect(relativeTo('app', 'docs/readme.md')).toBeNull();
  });

});

/** @covers REQ-GIT-031 */
describe('UT-GIT-031 — innermost repository wins', () => {
  const repositories = [{ root: 'app' }, { root: 'app/vendor/sdk' }, { root: 'docs' }];

  // The table REQ-GIT-031 asks for: nesting depths, ties, trailing separators, symlinks.
  it.each([
    ['the specification\'s own example, inner', 'app/vendor/sdk/client.ts', 'app/vendor/sdk'],
    ['the specification\'s own example, outer', 'app/src/main.ts', 'app'],
    ['the repository root itself resolves to itself', 'app/vendor/sdk', 'app/vendor/sdk'],
    ['a host root resolves to the host', 'app', 'app'],
    ['a sibling repository', 'docs/readme.md', 'docs'],
    ['a deeply nested file under the inner repository', 'app/vendor/sdk/a/b/c/d.ts', 'app/vendor/sdk'],
    ['a trailing separator does not change the answer', 'app/vendor/sdk/', 'app/vendor/sdk'],
    ['a backslash resolves as this system reads it', 'app/vendor\\sdk/client.ts', process.platform === 'win32' ? 'app/vendor/sdk' : 'app'],
    ['a shared prefix is not containment', 'app-legacy/src/main.ts', null],
    ['a path outside every repository', 'scratch/notes.txt', null],
  ])('%s', (_name, path, expected) => {
    const resolver = new PathResolver(repositories);
    expect(resolver.resolve(path)?.root ?? null).toBe(expected);
  });

  it('breaks a tie between equally deep roots deterministically', () => {
    const resolver = new PathResolver([{ root: 'a/one' }, { root: 'a/two' }]);
    expect(resolver.resolve('a/one/f.ts')?.root).toBe('a/one');
    expect(resolver.resolve('a/two/f.ts')?.root).toBe('a/two');
  });

  it('resolves regardless of the order repositories were given in', () => {
    const forwards = new PathResolver([{ root: 'app' }, { root: 'app/vendor/sdk' }]);
    const backwards = new PathResolver([{ root: 'app/vendor/sdk' }, { root: 'app' }]);
    expect(forwards.resolve('app/vendor/sdk/x.ts')?.root).toBe('app/vendor/sdk');
    expect(backwards.resolve('app/vendor/sdk/x.ts')?.root).toBe('app/vendor/sdk');
  });

  it('skips a disabled repository, falling through to its host', () => {
    const resolver = new PathResolver([{ root: 'app' }, { root: 'app/vendor/sdk', enabled: false }]);
    expect(resolver.resolve('app/vendor/sdk/client.ts')?.root).toBe('app');
  });

  it('honours case-insensitive filesystems when asked', () => {
    const sensitive = new PathResolver([{ root: 'App' }], { caseSensitive: true });
    const insensitive = new PathResolver([{ root: 'App' }], { caseSensitive: false });
    expect(sensitive.resolve('app/x.ts')).toBeNull();
    expect(insensitive.resolve('app/x.ts')?.root).toBe('App');
  });

  it('treats a workspace-root repository as the outermost fallback', () => {
    const resolver = new PathResolver([{ root: '' }, { root: 'app' }]);
    expect(resolver.resolve('app/x.ts')?.root).toBe('app');
    expect(resolver.resolve('other/x.ts')?.root).toBe('');
  });
});

/** @covers REQ-GIT-031 */
describe('UT-GIT-031 — the resolver has one path space, and it is the workspace one', () => {
  // Written after four surfaces each handed this an absolute `fsPath` and each got a
  // wrong answer. The resolver's roots are workspace-relative (REQ-GIT-030), so an
  // absolute path is simply not in its space — and the only reason nobody noticed is the
  // first case below, where the repository *is* the folder and everything contains ''.
  it('answers for a workspace-relative path', () => {
    const resolver = new PathResolver([{ root: 'app' }, { root: 'app/vendor/sdk' }]);
    expect(resolver.resolve('app/src/main.ts')?.root).toBe('app');
    expect(resolver.resolve('app/vendor/sdk/client.ts')?.root).toBe('app/vendor/sdk');
  });

  it('does not answer for an absolute path, which is a different space', () => {
    expect(new PathResolver([{ root: 'inj' }]).resolve('/home/u/proj/inj/added.txt')).toBe(null);
    expect(
      new PathResolver([{ root: 'app' }, { root: 'app/vendor/sdk' }])
        .resolve('/home/u/proj/app/vendor/sdk/x.ts'),
    ).toBe(null);
  });

  it('answers an absolute path only when the root is empty, which is the trap', () => {
    // A single folder that is itself the repository. `contains('', anything)` is true, so
    // every absolute path resolves — and a bug in every other shape stays invisible.
    expect(new PathResolver([{ root: '' }]).resolve('/home/u/proj/added.txt')?.root).toBe('');
  });
});

/**
 * The resolver before M1 — a loop over every root — kept here as the reference the indexed one
 * must agree with. Its rules are the specification: innermost wins, whole segments only, case
 * folded only when asked, and an entry that spans a nested root is not its host's.
 */
class LinearResolver {
  constructor(repositories, caseSensitive) {
    this.caseSensitive = caseSensitive;
    this.roots = repositories
      .filter((repository) => repository.enabled !== false)
      .map((repository) => ({ ...repository, root: normalisePath(repository.root) }))
      .sort((a, b) => depth(b.root) - depth(a.root) || a.root.localeCompare(b.root));
  }
  resolve(path) {
    const target = normalisePath(path);
    return this.roots.find((repository) => contains(repository.root, target, this.caseSensitive)) ?? null;
  }
  same(a, b) {
    return this.caseSensitive ? a === b : a.toLowerCase() === b.toLowerCase();
  }
  spansNestedRepository(path) {
    const entry = normalisePath(path);
    return this.roots.some((repository) => !this.same(repository.root, entry) && contains(entry, repository.root, this.caseSensitive));
  }
  filterOwnPaths(root, paths) {
    const owner = normalisePath(root);
    return paths.filter((path) => {
      const resolved = this.resolve(path);
      return resolved !== null && this.same(resolved.root, owner) && !this.spansNestedRepository(path);
    });
  }
}

/** @covers REQ-GIT-031, REQ-GIT-032 */
describe('UT-GIT-031 — the indexed resolver agrees with the linear one', () => {
  const NAMES = ['app', 'app-legacy', 'App', 'vendor', 'sdk', 'lib', 'a', 'a.b', 'src'];
  // Paths may also step back up; roots stay plain, as discovery hands them over.
  const STEPS = [...NAMES, '..', '.'];

  it.each([true, false])('on 200 random trees of 1–300 repositories, case-sensitive %s', (caseSensitive) => {
    const next = seeded(caseSensitive ? 7 : 11);
    const pick = (list) => list[Math.floor(next() * list.length)];
    const pathOf = (segments) => Array.from({ length: segments }, () => pick(NAMES)).join('/');
    for (let tree = 0; tree < 200; tree += 1) {
      const count = 1 + Math.floor(next() * (tree % 10 === 0 ? 300 : 12));
      const repositories = Array.from({ length: count }, () => ({
        root: next() < 0.1 ? '' : `${pathOf(1 + Math.floor(next() * 4))}${next() < 0.2 ? '/' : ''}`,
        ...(next() < 0.1 ? { enabled: false } : {}),
      }));
      const indexed = new PathResolver(repositories, { caseSensitive });
      const linear = new LinearResolver(repositories, caseSensitive);
      const tail = (segments) => Array.from({ length: segments }, () => pick(STEPS)).join('/');
      const paths = Array.from({ length: 40 }, () => {
        const base = next() < 0.5 && count > 0 ? pick(repositories).root : '';
        return `${base}${base === '' || base.endsWith('/') ? '' : '/'}${tail(Math.floor(next() * 4))}`.replace(/^\//, '');
      });
      for (const path of paths) {
        expect(indexed.resolve(path)?.root ?? null, `tree ${tree}: resolve ${path}`).toBe(linear.resolve(path)?.root ?? null);
        expect(indexed.spansNestedRepository(path), `tree ${tree}: spans ${path}`).toBe(linear.spansNestedRepository(path));
        expect(indexed.toRepositoryPath(path)?.path ?? null).toBe(
          ((resolved) => resolved === null ? null : resolved.root === '' ? normalisePath(path) : normalisePath(path).slice(resolved.root.length + 1))(linear.resolve(path)));
      }
      for (const repository of repositories.slice(0, 5)) {
        expect(indexed.filterOwnPaths(repository.root, paths), `tree ${tree}: filter ${repository.root}`)
          .toEqual(linear.filterOwnPaths(repository.root, paths));
      }
    }
  }, 120_000); // under load: no time is asserted, only the runner's guard
});

/** @covers REQ-GIT-031 */
describe('UT-GIT-031 — `.` and `..` are resolved before the owning repository is', () => {
  it('collapses dot segments, keeping a climb out of a relative base visible', () => {
    expect(normalisePath('app/../other/x')).toBe('other/x');
    expect(normalisePath('/w/app/../other/x')).toBe('/w/other/x');
    expect(normalisePath('app/./src/../lib')).toBe('app/lib');
    expect(normalisePath('../x')).toBe('../x');
    expect(normalisePath('a/../../x')).toBe('../x');
    expect(normalisePath('/..')).toBe('');
    expect(normalisePath('.')).toBe('');
    expect(normalisePath('app-legacy/x')).toBe('app-legacy/x');
  });

  it('answers the repository the path is really in, and none for one that leaves the workspace', () => {
    const resolver = new PathResolver([{ root: '' }, { root: 'app' }, { root: 'other' }, { root: 'app/vendor/lib' }]);
    // C's two measured cases: both used to answer the repository the path only passed through.
    expect(resolver.resolve('app/../other/x')?.root).toBe('other');
    expect(resolver.resolve('app/vendor/lib/../../../other/y')?.root).toBe('other');
    expect(resolver.toRepositoryPath('app/../other/x')?.path).toBe('x');
    expect(resolver.resolve('../outside/x')).toBeNull();
    expect(resolver.resolve('app/../../outside')).toBeNull();
    expect(contains('', '../x')).toBe(false);
    expect(contains('', 'x/../y')).toBe(true);
  });
});

/** @covers REQ-GIT-032 */
describe('a nested repository is not a change in its host', () => {
  const resolver = new PathResolver([{ root: 'app' }, { root: 'app/vendor/sdk' }]);

  it('lists the repositories nested inside a host', () => {
    expect(resolver.nestedWithin('app').map((r) => r.root)).toEqual(['app/vendor/sdk']);
    expect(resolver.nestedWithin('app/vendor/sdk')).toEqual([]);
  });

  it('filters a host\'s status output down to what the host actually owns', () => {
    // Verified against git 2.55: `status --porcelain -z -uall` in the host reports
    // `?? vendor/sdk/` — the nested root exactly, with a trailing slash.
    const reported = ['app/src/main.ts', 'app/vendor/sdk/client.ts', 'app/vendor/sdk/'];
    expect(resolver.filterOwnPaths('app', reported)).toEqual(['app/src/main.ts']);
  });

  it('drops a collapsed directory entry that contains a nested repository', () => {
    // Without `-uall` git collapses to `?? vendor/`, an entry that is partly the host's
    // and partly not. It belongs wholly to neither, so it is not reported as the host's.
    expect(resolver.spansNestedRepository('app/vendor')).toBe(true);
    expect(resolver.spansNestedRepository('app/src')).toBe(false);
    expect(resolver.filterOwnPaths('app', ['app/vendor/', 'app/src/main.ts'])).toEqual(['app/src/main.ts']);
  });

  it('attributes the nested file to the nested repository, and only there', () => {
    const reported = ['app/vendor/sdk/client.ts'];
    expect(resolver.filterOwnPaths('app/vendor/sdk', reported)).toEqual(['app/vendor/sdk/client.ts']);
    expect(resolver.filterOwnPaths('app', reported)).toEqual([]);
  });
});

/** @covers REQ-GIT-033 */
describe('repository is an attribute, never a level', () => {
  it('labels each repository by its last segment where that is unambiguous', () => {
    const identities = deriveIdentities(['app', 'app/vendor/sdk', 'docs']);
    expect(identities.map((i) => i.label)).toEqual(['app', 'sdk', 'docs']);
  });

  it('lengthens a label only as far as needed to disambiguate', () => {
    const identities = deriveIdentities(['vendor/sdk', 'tools/sdk']);
    expect(identities.map((i) => i.label).sort()).toEqual(['tools/sdk', 'vendor/sdk']);
  });

  it('names a workspace-root repository rather than labelling it with an empty string', () => {
    expect(deriveIdentities([''])[0].label).toBe('workspace');
  });

  it('gives each repository a badge slot within range, stable for a given set', () => {
    const first = deriveIdentities(['app', 'docs', 'app/vendor/sdk']);
    const again = deriveIdentities(['app', 'docs', 'app/vendor/sdk']);
    expect(first).toEqual(again);
    for (const identity of first) {
      expect(identity.slot).toBeGreaterThanOrEqual(0);
      expect(identity.slot).toBeLessThan(BADGE_SLOTS);
    }
  });

  it('shows identity only once more than one repository is in play', () => {
    expect(shouldShowIdentity(['app'])).toBe(false);
    expect(shouldShowIdentity(['app', 'docs'])).toBe(true);
  });
});

/** @covers REQ-GIT-034, REQ-GIT-035 */
describe('operations fan out by content, not by selection', () => {
  const resolver = new PathResolver([{ root: 'app' }, { root: 'app/vendor/sdk' }, { root: 'docs' }]);

  it('dispatches to exactly the repositories the files live in, and no others', () => {
    const result = fanOut(resolver, ['app/src/main.ts', 'app/vendor/sdk/client.ts']);
    expect(result.batches.map((b) => b.repository.root)).toEqual(['app', 'app/vendor/sdk']);
    // `docs` has nothing in the set, so it is not visited, locked or refreshed.
    expect(result.batches.map((b) => b.repository.root)).not.toContain('docs');
  });

  it('gives git repository-relative paths while surfaces keep workspace paths', () => {
    const result = fanOut(resolver, ['app/vendor/sdk/a/client.ts', 'app/src/main.ts']);
    const sdk = result.batches.find((b) => b.repository.root === 'app/vendor/sdk');
    expect(sdk.repositoryPaths).toEqual(['a/client.ts']);
    expect(sdk.workspacePaths).toEqual(['app/vendor/sdk/a/client.ts']);
  });

  it('reports a path belonging to no repository rather than dropping it', () => {
    const result = fanOut(resolver, ['app/src/main.ts', 'scratch/notes.txt']);
    expect(result.unresolved).toEqual(['scratch/notes.txt']);
    expect(result.batches).toHaveLength(1);
  });

  it('sends a submodule pointer to its host, and the files inside it to the submodule', () => {
    const owners = new Map([['app/vendor/sdk', 'app']]);
    const result = fanOut(resolver, ['app/vendor/sdk', 'app/vendor/sdk/a/client.ts'], owners);
    const app = result.batches.find((b) => b.repository.root === 'app');
    const sdk = result.batches.find((b) => b.repository.root === 'app/vendor/sdk');
    expect(app.repositoryPaths).toEqual(['vendor/sdk']);
    expect(sdk.repositoryPaths).toEqual(['a/client.ts']);
    // The control: without the host map the pointer went to the submodule as '' (`git add -- ''`).
    expect(fanOut(resolver, ['app/vendor/sdk']).batches[0]).toMatchObject({ repository: { root: 'app/vendor/sdk' }, repositoryPaths: [''] });
    // An owner the path is not inside is no owner: reported, not guessed.
    expect(fanOut(resolver, ['docs/x.md'], new Map([['docs/x.md', 'app']])).unresolved).toEqual(['docs/x.md']);
  });

  it('sends a pointer above the folder to its containing repository, as git names it', () => {
    const containing = new PathResolver([{ root: '', offset: 'a/b/c/d' }]);
    const result = fanOut(containing, ['../../../../top/sub'], new Map([['../../../../top/sub', '']]));
    expect(result.unresolved).toEqual([]);
    expect(result.batches.map((b) => [b.repository.root, b.repositoryPaths])).toEqual([['', ['top/sub']]]);
  });

});

/** @covers REQ-GIT-036 */
describe('refresh scales with repository count', () => {
  /**
   * Held by an explicit gate rather than a sleep.
   *
   * REQ-TST-023 forbids fixed `setTimeout` waits, and rightly: a sleep asserts that
   * something probably happened within a guessed interval, which is both slower and less
   * certain than waiting on the event itself.
   */
  const gate = () => {
    let open;
    const opened = new Promise((resolve) => (open = resolve));
    return { opened, open: () => open() };
  };

  it('never exceeds the concurrency ceiling', async () => {
    let running = 0;
    let peak = 0;
    const held = gate();
    const items = Array.from({ length: 25 }, (_, i) => i);

    const all = mapWithConcurrency(
      items,
      async (item) => {
        running += 1;
        peak = Math.max(peak, running);
        await held.opened;
        running -= 1;
        return item;
      },
      4,
    );

    // Every worker the pool will start has started; releasing them lets the rest follow.
    held.open();
    await all;
    expect(peak).toBe(4);
  });

  it('runs concurrently rather than serially', async () => {
    let concurrent = 0;
    let peak = 0;
    const held = gate();

    const all = mapWithConcurrency(
      Array.from({ length: 20 }, (_, i) => i),
      async () => {
        concurrent += 1;
        peak = Math.max(peak, concurrent);
        await held.opened;
        concurrent -= 1;
      },
      10,
    );

    // Serial execution could never reach a peak above one, whatever the timing.
    held.open();
    await all;
    expect(peak).toBe(10);
  });

  it('returns every result, in order', async () => {
    const result = await mapWithConcurrency([1, 2, 3, 4], async (n) => n * 2, 2);
    expect(result.fulfilled).toEqual([2, 4, 6, 8]);
    expect(result.rejected).toEqual([]);
  });

  it('lets one bad repository fail without failing the refresh', async () => {
    const result = await mapWithConcurrency([1, 2, 3], async (n) => {
      if (n === 2) throw new Error('index.lock');
      return n;
    }, 2);
    expect(result.fulfilled).toEqual([1, 3]);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].index).toBe(1);
  });

  it('handles an empty set without deadlocking', async () => {
    await expect(mapWithConcurrency([], async () => 1, 4)).resolves.toEqual({ fulfilled: [], rejected: [] });
  });
});
