/**
 * The changes tree — UT-CMT-011, UT-CMT-012, and the pure half of REQ-CMT-010,
 * REQ-CMT-013, REQ-CMT-014.
 *
 * The shape the `CommitView` mockup shows is the acceptance criterion here: one tree of
 * real paths across every repository, a badge per row, and no repository node between
 * the workspace root and a file.
 */

import { describe, it, expect } from 'vitest';
import {
  buildTree,
  filesIn,
  allNodes,
  SECTION_LABELS,
  partlyStagedOnce,
} from '../src/core/changes/tree.ts';
import {
  decorate, DECORATIONS,
} from '../src/core/changes/decoration.ts';
import {
  Inclusion, rowKey,
} from '../src/core/changes/inclusion.ts';
import { REQUIRED_STATUSES } from '../tests/integration/support/spec-tables.ts';
import { rootBranch, branchWords, rootIcon, rootTooltip, rootTracking, rootSpoken, rootIndexes } from '../src/core/changes/roots.ts';
import { pinParents, pinAt } from '../src/core/tree-page.ts';
import { repositoryColour, repositoryColourVar, BADGE_SLOTS } from '../src/core/workspace/identity.ts';
import { dividers } from '../src/core/changes/rows.ts';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderMessage } from '../src/core/l10n/render.ts';

const entry = (path, status = 'modified', repository = 'app', side = 'unstaged') =>
  ({ path, status, repository, side });

/** The mockup's own set: a host, a repository nested inside it, and a sibling. */
const MOCKUP = [
  entry('app/src/commit/executor.ts', 'modified', 'app'),
  entry('app/src/log/filters.ts', 'modified', 'app'),
  entry('app/vendor/sdk/client.ts', 'modified', 'app/vendor/sdk'),
  entry('docs/architecture.md', 'modified', 'docs'),
];

const labelsOf = (nodes) => nodes.map((node) => node.label);
const find = (nodes, id) => allNodes(nodes).find((node) => node.id === id);

/** @covers REQ-CMT-010 */
describe('UT-CMT-010 — grouping is by path, never by repository', () => {
  const tree = buildTree(MOCKUP);

  it('puts every repository in one tree', () => {
    const files = filesIn(tree[0]).map((node) => node.path);
    expect(files).toEqual([
      'app/src/commit/executor.ts',
      'app/src/log/filters.ts',
      'app/vendor/sdk/client.ts',
      'docs/architecture.md',
    ]);
  });

  it('places a nested repository\'s file at its real path, not under a repository node', () => {
    // The acceptance criterion: no repository node between the root and the file.
    const nested = filesIn(tree[0]).find((node) => node.path === 'app/vendor/sdk/client.ts');
    expect(nested).toBeDefined();
    expect(nested.entry.repository).toBe('app/vendor/sdk');

    const directories = allNodes(tree).filter((node) => node.kind === 'directory');
    for (const directory of directories) {
      // A repository root may coincide with a directory, but no node exists *because* a
      // repository does — every directory here is a real path segment of some file.
      expect(filesIn(directory).length).toBeGreaterThan(0);
    }
  });

  it('carries repository identity on the row, for the badge', () => {
    for (const file of filesIn(tree[0])) expect(file.entry.repository).toBeTruthy();
  });

  it('collapses a chain of single-child directories into one row', () => {
    // `app/src/commit` rather than `app` › `src` › `commit`, as the mockup shows.
    const top = tree[0].children.map((node) => node.label);
    expect(top).toContain('app');
    const app = tree[0].children.find((node) => node.label === 'app');
    expect(labelsOf(app.children)).toEqual(expect.arrayContaining(['src', 'vendor/sdk']));
    const src = app.children.find((node) => node.label === 'src');
    expect(labelsOf(src.children)).toEqual(['commit', 'log']);
  });

  it('collapses a lone deep path all the way down', () => {
    const tree = buildTree([entry('a/b/c/d/only.ts')]);
    expect(tree[0].children.map((node) => node.label)).toEqual(['a/b/c/d']);
  });

  it('flattens to a plain list on request', () => {
    const flat = buildTree(MOCKUP, { flatten: true });
    expect(flat[0].children.every((node) => node.kind === 'file')).toBe(true);
    expect(labelsOf(flat[0].children)).toEqual([
      'app/src/commit/executor.ts',
      'app/src/log/filters.ts',
      'app/vendor/sdk/client.ts',
      'docs/architecture.md',
    ]);
  });

  it('has no repository row without a layout (a comparison\'s files)', () => {
    expect(allNodes(buildTree(MOCKUP)).some((node) => node.kind === 'repository')).toBe(false);
  });

  it('gives every node a stable id, so expansion survives a refresh', () => {
    const first = allNodes(buildTree(MOCKUP)).map((node) => node.id);
    const second = allNodes(buildTree(MOCKUP)).map((node) => node.id);
    expect(first).toEqual(second);
    expect(new Set(first).size).toBe(first.length);
  });
});

/** @covers REQ-CMT-013, REQ-CMT-014 */
describe('UT-CMT-013 / UT-CMT-014 — unversioned and ignored sections', () => {
  const mixed = [
    entry('app/tracked.ts', 'modified', 'app', 'unstaged'),
    entry('app/new.ts', 'unversioned', 'app', 'unversioned'),
    entry('app/build.log', 'ignored', 'app', 'ignored'),
  ];

  it('puts untracked files in their own section', () => {
    const tree = buildTree(mixed);
    expect(tree.map((node) => node.section)).toEqual(['unstaged', 'unversioned']);
    expect(tree[1].label).toBe('Unversioned Files (1)');
  });

  it('hides ignored files by default and reveals them on request', () => {
    expect(buildTree(mixed).map((node) => node.section)).not.toContain('ignored');
    const shown = buildTree(mixed, { showIgnored: true });
    expect(shown.map((node) => node.section)).toEqual(['unstaged', 'unversioned', 'ignored']);
    expect(shown[2].label).toBe('Ignored Files (1)');
  });

  it('omits a section entirely when it would be empty', () => {
    expect(buildTree([entry('a.ts')]).map((node) => node.section)).toEqual(['unstaged']);
  });

  it('names the sections as the requirement does', () => {
    expect(SECTION_LABELS.unversioned).toBe('Unversioned Files');
  });
});

/** @covers REQ-CMT-011 */
describe('UT-CMT-011 — status decoration', () => {
  it('covers every status the requirement names', () => {
    for (const status of REQUIRED_STATUSES) expect(DECORATIONS[status], status).toBeDefined();
    expect(REQUIRED_STATUSES).toHaveLength(9);
  });

  it('never lets colour be the sole carrier — every status has a badge', () => {
    for (const status of REQUIRED_STATUSES) {
      const badge = decorate(status).badge;
      expect(badge, status).toBeTruthy();
      expect(badge.length, status).toBeLessThanOrEqual(2);
    }
  });

  it('gives every status a distinct badge, so they stay distinguishable without colour', () => {
    const badges = REQUIRED_STATUSES.map((status) => decorate(status).badge);
    expect(new Set(badges).size).toBe(badges.length);
  });

  it("uses git's own letters, which a user already reads in git status", () => {
    expect(decorate('modified').badge).toBe('M');
    expect(decorate('added').badge).toBe('A');
    expect(decorate('deleted').badge).toBe('D');
    expect(decorate('renamed').badge).toBe('R');
    expect(decorate('unversioned').badge).toBe('?');
    expect(decorate('ignored').badge).toBe('!');
    expect(decorate('conflicted').badge).toBe('U');
  });

  it('distinguishes a staged delete from a file gone from the filesystem', () => {
    // One is a recorded intention; the other is recoverable. They must not read alike.
    expect(decorate('missing').badge).not.toBe(decorate('deleted').badge);
    expect(decorate('missing').label).toBe('Deleted from filesystem');
  });

  it('takes colours from theme tokens rather than fixing them', () => {
    for (const status of REQUIRED_STATUSES) {
      expect(decorate(status).colour, status).toMatch(/^gitDecoration\./);
    }
  });
});

/** @covers REQ-CMT-012, REQ-CMT-024 */
describe('UT-CMT-024 — two checkbox states, and an empty box where a third would be', () => {
  const tree = buildTree(MOCKUP);
  const app = () => find(buildTree(MOCKUP), 'unstaged:app/');
  /** Every row under a node, as the index would report them if all were staged. */
  const allOf = (node) => filesIn(node).map((file) => rowKey(file.section, file.path));

  it('checks a group when every row under it is in the index', () => {
    const node = app();
    const inclusion = new Inclusion(allOf(node));
    expect(inclusion.stateOf(node)).toBe('checked');
    for (const file of filesIn(node)) expect(inclusion.isIncluded(file)).toBe(true);
  });

  it('empties the group when one row under it is not', () => {
    // What stood here asserted `partial`, and reached it by mutating the inclusion set —
    // which nothing in the product does, because the set is rebuilt from the index on
    // every refresh (REQ-CMT-020). REQ-CMT-024 settles the state itself: an empty box.
    const node = app();
    const all = allOf(node);
    const inclusion = new Inclusion(all.slice(1));
    expect(inclusion.stateOf(node)).toBe('unchecked');
  });

  it('reports unchecked when nothing under a node is included', () => {
    expect(new Inclusion().stateOf(app())).toBe('unchecked');
  });

  it('never reports anything the platform cannot draw', () => {
    // `TreeItemCheckboxState` has two values. A row claiming a third would be a row
    // claiming a state no user can see.
    const node = app();
    for (const included of [[], allOf(node).slice(1), allOf(node)]) {
      expect(['checked', 'unchecked']).toContain(new Inclusion(included).stateOf(node));
    }
  });

  // A folder clicked draws every file under it as asked at once, before git has run;
  // the next read of the index replaces the assumption.
  it('draws a clicked group and every row under it as asked, before the index says so', () => {
    const node = app();
    const before = new Inclusion();
    const after = before.assuming(filesIn(node), true);
    expect(after.stateOf(node)).toBe('checked');
    for (const file of filesIn(node)) expect(after.stateOf(file)).toBe('checked');
    expect(before.stateOf(node)).toBe('unchecked');
    const back = after.assuming(filesIn(node), false);
    for (const file of filesIn(node)) expect(back.stateOf(file)).toBe('unchecked');
  });

  it('derives a group\'s state rather than storing it, so the two cannot disagree', () => {
    const node = app();
    const withoutOne = allOf(node).filter((key) => !key.endsWith('app/vendor/sdk/client.ts'));
    expect(new Inclusion(allOf(node)).stateOf(node)).toBe('checked');
    expect(new Inclusion(withoutOne).stateOf(node)).toBe('unchecked');
  });

  it('reports a file\'s own state directly', () => {
    const inclusion = new Inclusion([rowKey('unstaged', 'app/src/log/filters.ts')]);
    const file = filesIn(tree[0]).find((node) => node.path === 'app/src/log/filters.ts');
    expect(inclusion.stateOf(file)).toBe('checked');
  });
});

/** @covers REQ-CMT-013, REQ-CMT-020, REQ-CMT-092 */
describe('UT-CMT-013 / UT-CMT-020 — the index is the model', () => {

  it('reads the checked set from the index rather than remembering one', () => {
    const entries = [
      entry('a.ts', 'modified', 'app', 'staged'),
      entry('b.ts', 'modified', 'app', 'unstaged'),
      entry('c.ts', 'unversioned', 'app', 'unversioned'),
    ];
    const inclusion = Inclusion.fromIndex(entries);
    expect(inclusion.paths).toEqual(['a.ts']);
  });

  it('follows a change made outside the extension', () => {
    // Staging in a terminal must show as checked on the next refresh; that is what
    // REQ-CMT-020's "observable from git status run externally" means in practice.
    const row = (side) => ({ kind: 'file', section: side, path: 'a.ts' });
    const before = Inclusion.fromIndex([entry('a.ts', 'modified', 'app', 'unstaged')]);
    expect(before.isIncluded(row('unstaged'))).toBe(false);
    const after = Inclusion.fromIndex([entry('a.ts', 'modified', 'app', 'staged')]);
    expect(after.isIncluded(row('staged'))).toBe(true);
  });

  it('shows a file staged and further changed once, under Staged, marked partly staged', () => {
    // porcelain v2 `MM`, `MD`. Once under Staged with the – mark; the row stands for
    // both sides, so the unstaged side's status is kept on it.
    const entries = partlyStagedOnce([
      entry('a.ts', 'modified', 'app', 'staged'),
      entry('a.ts', 'deleted', 'app', 'unstaged'),
      entry('b.ts', 'modified', 'app', 'unstaged'),
      entry('a.ts', 'modified', 'lib', 'unstaged'),
      entry('c.ts', 'conflicted', 'app', 'unstaged'),
    ]);
    expect(entries).toEqual([
      { ...entry('a.ts', 'modified', 'app', 'staged'), partial: 'deleted' },
      entry('b.ts', 'modified', 'app', 'unstaged'),
      entry('a.ts', 'modified', 'lib', 'unstaged'),
      entry('c.ts', 'conflicted', 'app', 'unstaged'),
    ]);
    const tree = buildTree(entries);
    expect(tree.map((node) => node.section)).toEqual(['staged', 'unstaged']);
    expect(filesIn(tree[0]).map((node) => node.entry.partial)).toEqual(['deleted']);
  });

  it('orders the sections so what will be committed comes first', () => {
    const tree = buildTree([
      entry('c.ts', 'unversioned', 'app', 'unversioned'),
      entry('b.ts', 'modified', 'app', 'unstaged'),
      entry('a.ts', 'modified', 'app', 'staged'),
    ]);
    expect(tree.map((node) => node.section)).toEqual(['staged', 'unstaged', 'unversioned']);
  });
});

describe('UT-CMT-085 — folders open, a folder of more than 100 changes folded with its count (REQ-CMT-080)', () => {
  const dirs = (nodes) => allNodes(nodes).filter((node) => node.kind === 'directory');
  const many = (folder, count) => Array.from({ length: count }, (_, i) => entry(`${folder}/f${i}.ts`));

  it('folds no folder of 12 changes in three folders', () => {
    const tree = buildTree(['a', 'b', 'c'].flatMap((folder) => many(folder, 4)));
    expect(dirs(tree).map((node) => [node.label, node.folded])).toEqual([['a', undefined], ['b', undefined], ['c', undefined]]);
  });

  it('folds a folder of 192 changes and counts them, its parent over all its descendants too', () => {
    const tree = buildTree([...many('outer/big', 192), entry('outer/x.ts'), ...many('small', 3)]);
    expect(dirs(tree).map((node) => [node.path, node.folded])).toEqual([['outer', 193], ['outer/big', 192], ['small', undefined]]);
  });

  it('keeps a folded folder\'s id across a rebuild, and gives it a new one when it crosses 100, so VS Code applies the fold', () => {
    const id = (count) => dirs(buildTree(many('big', count)))[0].id;
    expect(id(192)).toBe(id(150)); // the user's own expansion survives a refresh: VS Code keys it on the id
    expect(id(192)).not.toBe(id(100)); // 100 is not more than 100
    expect(id(100)).toBe(id(12));
  });
});

/** The repositories of MOCKUP in the Repositories view's order (by label), as the view passes them. */
const ROOTS = [{ path: 'docs', label: 'docs' }, { path: 'app', label: 'app' }, { path: 'app/vendor/sdk', label: 'sdk' }];
/** MOCKUP with a staged file in `app` and an unversioned one in `docs`. */
const MIXED = [...MOCKUP, entry('app/staged.ts', 'modified', 'app', 'staged'), entry('docs/new.md', 'unversioned', 'docs', 'unversioned')];
const words = (value) => renderMessage(value, (pattern) => pattern, 'en');

/** @covers REQ-CMT-101 */
describe('UT-CMT-101 — the two layouts: sections first (B) and repositories first (A)', () => {
  it('B: the sections at the top, a root per repository with rows in that section under each, counts over all', () => {
    const tree = buildTree(MIXED, { layout: 'sections', repositories: ROOTS });
    expect(labelsOf(tree)).toEqual(['Staged (1)', 'Unstaged (4)', 'Unversioned Files (1)']);
    expect(tree.map((section) => section.children.map((root) => [root.kind, root.label, root.count]))).toEqual([
      [['repository', 'app', 1]],
      // The Repositories view's order, not the paths'.
      [['repository', 'docs', 1], ['repository', 'app', 2], ['repository', 'sdk', 1]],
      [['repository', 'docs', 1]],
    ]);
    // A root holds its section's rows of that repository only, at their real paths.
    const sdk = tree[1].children[2];
    expect(filesIn(sdk).map((file) => file.path)).toEqual(['app/vendor/sdk/client.ts']);
    expect(sdk.section).toBe('unstaged');
  });

  it('A: a root per repository at the top, its own sections under it, counts per repository', () => {
    const tree = buildTree(MIXED, { layout: 'repositories', repositories: ROOTS });
    expect(tree.map((root) => [root.kind, root.label, root.count])).toEqual([['repository', 'docs', 2], ['repository', 'app', 3], ['repository', 'sdk', 1]]);
    expect(labelsOf(tree[1].children)).toEqual(['Staged (1)', 'Unstaged (2)']);
    expect(labelsOf(tree[0].children)).toEqual(['Unstaged (1)', 'Unversioned Files (1)']);
    expect(tree[1].section).toBeUndefined();
  });

  it('A: a file staged and changed again counts twice on its root, as the activity bar counts it (REQ-CMT-100)', () => {
    const tree = buildTree([{ ...entry('a.ts', 'modified', 'app', 'staged'), partial: 'modified' }], { layout: 'repositories', repositories: ROOTS });
    expect(tree[0].count).toBe(2);
  });

  it('keeps every id unique and stable in both layouts, and the same file and folder ids in both', () => {
    for (const layout of ['sections', 'repositories']) {
      const ids = allNodes(buildTree(MIXED, { layout, repositories: ROOTS })).map((node) => node.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(allNodes(buildTree(MIXED, { layout, repositories: ROOTS })).map((node) => node.id)).toEqual(ids);
    }
    const below = (layout) => allNodes(buildTree(MIXED, { layout, repositories: ROOTS }))
      .filter((node) => node.kind === 'file' || node.kind === 'directory').map((node) => node.id).sort();
    expect(below('sections')).toEqual(below('repositories'));
  });

  it('keeps View as List: the roots stay, the files under a root are flat', () => {
    const tree = buildTree(MOCKUP, { layout: 'sections', repositories: ROOTS, flatten: true });
    expect(tree[0].children.every((root) => root.kind === 'repository' && root.children.every((file) => file.kind === 'file'))).toBe(true);
  });

  it('draws Staged\'s line under it in each repository in A, and once under it in B', () => {
    const rows = (nodes, level = 1) => nodes.flatMap((node) => [{ level, staged: node.section === 'staged', kind: node.kind }, ...rows(node.children, level + 1)]);
    const lines = (layout) => {
      const flat = rows(buildTree(MIXED, { layout, repositories: ROOTS }));
      return dividers(flat).flatMap((divider, index) => (divider ? [flat[index]] : []));
    };
    expect(lines('sections')).toEqual([{ level: 1, staged: false, kind: 'section' }]);
    expect(lines('repositories')).toEqual([{ level: 2, staged: false, kind: 'section' }]);
  });
});

/** @covers REQ-CMT-102, REQ-GIT-038 */
describe('UT-CMT-102 — a repository with changes is a root row, with one repository too', () => {
  const state = (over = {}) => ({ branch: 'main', unbornBranch: null, detached: false, hasCommits: true, oid: 'a1b2c3d4e5', operation: 'none',
    upstream: 'origin/main', ahead: 1, behind: 2, ...over });
  const REBASE = { operation: 'rebase', branch: 'release/2.4', other: 'main', commit: 'c0ffee1', subject: 's', head: 'a1b2c3d', progress: { done: 2, total: 5 }, rewrite: null };

  it('has one root with one repository, and none for a repository without changes', () => {
    const tree = buildTree([entry('a.ts', 'modified', 'app')], { layout: 'sections', repositories: [{ path: 'app', label: 'app' }, { path: 'docs', label: 'docs' }] });
    expect(tree[0].children.map((root) => root.label)).toEqual(['app']);
    expect(buildTree([entry('a.ts', 'modified', 'app')], { layout: 'repositories', repositories: [{ path: 'app', label: 'app' }, { path: 'docs', label: 'docs' }] })
      .map((root) => root.label)).toEqual(['app']);
  });

  it('says the branch, the detached HEAD, an unborn branch and an operation as the Repositories view does', () => {
    expect(words(rootBranch(state()))).toBe('(main)');
    expect(words(rootBranch(state({ branch: null, detached: true })))).toBe('(a1b2c3d, detached)');
    expect(words(rootBranch(state({ branch: null, unbornBranch: 'main', hasCommits: false })))).toBe('(main, no commits yet)');
    expect(words(rootBranch(state({ branch: 'release/2.4', operation: 'merge' })))).toBe('(merging release/2.4)');
  });

  it('names the branch being rebased, which HEAD no longer is, from the operation header', () => {
    const rebasing = state({ branch: null, detached: true, operation: 'rebase', header: REBASE });
    expect(words(rootBranch(rebasing))).toBe('(rebasing release/2.4)');
    expect(rootSpoken('gongjubao', { ...rebasing, upstream: null }, 1).map(words).join(', ')).toBe('gongjubao, rebasing release/2.4, 1 change');
    expect(rootTooltip(rebasing, 5).map(words)).toEqual(['Rebasing release/2.4 onto main, 2 of 5', '2 behind, 1 ahead · 5 changes']);
  });

  it('has the tooltip lines of the design: where HEAD is and what it tracks, then behind, ahead and the count', () => {
    expect(rootTooltip(state(), 5).map(words)).toEqual(['On main, tracking origin/main', '2 behind, 1 ahead · 5 changes']);
    expect(rootTooltip(state({ upstream: null }), 1).map(words)).toEqual(['No upstream branch', '1 change']);
    expect(rootTooltip(state({ branch: null, detached: true, upstream: null }), 2).map(words)).toEqual(['Detached at a1b2c3d', '2 changes']);
    expect(rootTooltip(state({ branch: null, unbornBranch: 'main', hasCommits: false, upstream: null }), 3, 'unstaged').map(words))
      .toEqual(['No commits yet', '3 unstaged changes']);
  });

  it('shares its icon and branch words with the Repositories view: a stalled status and an operation are a warning', () => {
    expect(rootIcon(state())).toBe('git-branch');
    expect(rootIcon(state({ detached: true }))).toBe('git-commit');
    expect(rootIcon(state({ operation: 'rebase' }))).toBe('warning');
    expect(rootIcon(state({ stalled: true }))).toBe('warning');
    expect(words(branchWords(state({ branch: null, detached: true })))).toBe('a1b2c3d, detached');
    const view = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'views', 'repositories.ts'), 'utf8');
    expect(view).toMatch(/rootIcon\(/);
    expect(view).toMatch(/branchWords\(/);
    expect(view).toMatch(/rootTracking\(/);
  });

  it('shows ↓ behind and ↑ ahead only with an upstream and only when not 0', () => {
    expect(rootTracking(state())).toBe('↓2 ↑1');
    expect(rootTracking(state({ ahead: 0 }))).toBe('↓2');
    expect(rootTracking(state({ ahead: 0, behind: 0 }))).toBe('');
    expect(rootTracking(state({ upstream: null }))).toBe('');
  });

  it('is read as name, branch, behind, ahead and count; under a section, that section\'s count', () => {
    expect(rootSpoken('gongjubao', state(), 5).map(words).join(', ')).toBe('gongjubao, branch main, 2 behind, 1 ahead, 5 changes');
    expect(rootSpoken('gongjubao', state({ upstream: null }), 3, 'unstaged').map(words).join(', ')).toBe('gongjubao, branch main, 3 unstaged changes');
    expect(rootSpoken('gongjubao', state({ branch: null, detached: true, upstream: null }), 1).map(words).join(', ')).toBe('gongjubao, detached at a1b2c3d, 1 change');
  });

  it('UT-CMT-076: no file or folder row is named with its repository: the root says it, and the badge is gone', () => {
    const tree = buildTree(MOCKUP, { layout: 'sections', repositories: ROOTS });
    const below = allNodes(tree).filter((node) => node.kind === 'file' || node.kind === 'directory');
    expect(below.every((node) => !['app', 'sdk', 'docs'].includes(node.label) || node.kind === 'directory')).toBe(true);
    expect(allNodes(tree).filter((node) => node.kind === 'repository').map((node) => node.label)).toEqual(['docs', 'app', 'sdk']);
  });
});

/** @covers REQ-CMT-103 */
describe('UT-CMT-103 — one colour per repository from one function', () => {
  it('gives the theme colour id for the host and the same colour with a fallback for a webview', () => {
    for (let slot = 0; slot < BADGE_SLOTS; slot++) {
      expect(repositoryColour(slot)).toMatch(/^charts\.[a-z]+$/);
      expect(repositoryColourVar(slot)).toBe(`var(--vscode-${repositoryColour(slot).replace('.', '-')}, var(--vscode-foreground))`);
    }
    expect(new Set(Array.from({ length: BADGE_SLOTS }, (_, slot) => repositoryColour(slot))).size).toBe(BADGE_SLOTS);
    expect(repositoryColour(BADGE_SLOTS + 1)).toBe(repositoryColour(1));
  });

  it('is the only place that names a repository colour: the palette is private, and no other code names a charts colour', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
    const sources = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((each) =>
      each.isDirectory() ? sources(join(dir, each.name)) : each.name.endsWith('.ts') ? [join(dir, each.name)] : []);
    const naming = sources(root).filter((file) => !file.endsWith(join('workspace', 'identity.ts')))
      .filter((file) => /SLOT_COLOURS|['"`]charts\.|--vscode-charts-/.test(readFileSync(file, 'utf8')));
    expect(naming).toEqual([]);
    const users = ['theme/repository-colour.ts', 'webview/main.ts', 'webview/changes.ts', 'views/changes.ts']
      .filter((file) => /repositoryColour(Var)?\(/.test(readFileSync(join(root, file), 'utf8')));
    expect(users).toHaveLength(4);
  });
});

/** @covers REQ-CMT-104, REQ-CMT-105 */
describe('UT-CMT-104 — the bar\'s runs and the pinned rows', () => {
  // B: a section, a root with a folder and two files, a second root with one file; then a section with one root.
  const B = [
    { kind: 'section', level: 1, pin: true }, { kind: 'repository', level: 2, pin: true }, { kind: 'directory', level: 3 },
    { kind: 'file', level: 4 }, { kind: 'file', level: 3 }, { kind: 'repository', level: 2, pin: true }, { kind: 'file', level: 3 },
    { kind: 'section', level: 1, pin: true }, { kind: 'repository', level: 2, pin: true }, { kind: 'file', level: 3 },
  ];
  // A: an operation header above, then a root with a section and a file, a second root.
  const A = [
    { kind: 'operation', level: 1 }, { kind: 'repository', level: 1, pin: true }, { kind: 'section', level: 2 }, { kind: 'file', level: 3 },
    { kind: 'repository', level: 1, pin: true }, { kind: 'section', level: 2 }, { kind: 'file', level: 3 },
  ];

  it('gives each root one unbroken run, from the root to its last row; a section in B has none', () => {
    expect(rootIndexes(B)).toEqual([-1, 1, 1, 1, 1, 5, 5, -1, 8, 8]);
    expect(rootIndexes(A)).toEqual([-1, 1, 1, 1, 4, 4, 4]);
  });

  it('pins a root, and in B its section above it', () => {
    const chains = (rows) => { const parents = pinParents(rows); return rows.map((_, index) => [0, 1, 2].map((depth) => pinAt(rows, parents, index, depth)).filter((at) => at !== undefined)); };
    expect(chains(B)).toEqual([[0], [0, 1], [0, 1], [0, 1], [0, 1], [0, 5], [0, 5], [7], [7, 8], [7, 8]]);
    expect(chains(A)).toEqual([[], [1], [1], [1], [4], [4], [4]]);
    // One number a row, not an array: the parent pinnable row's index.
    expect(pinParents(B)).toEqual([-1, 0, 1, 1, 1, 0, 5, -1, 7, 8]);
  });
});
