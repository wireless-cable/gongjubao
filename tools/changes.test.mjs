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

  it('offers group-by-repository, and it is off by default', () => {
    expect(allNodes(buildTree(MOCKUP)).some((node) => node.id.includes(':repo:'))).toBe(false);

    const grouped = buildTree(MOCKUP, { groupByRepository: true });
    expect(labelsOf(grouped[0].children)).toEqual(['app', 'app/vendor/sdk', 'docs']);
    // Even grouped, a file keeps its real workspace path.
    expect(filesIn(grouped[0]).map((node) => node.path)).toContain('app/vendor/sdk/client.ts');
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
