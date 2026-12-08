/**
 * Staging — UT-CMT-022, and the pure half of REQ-CMT-020 and REQ-CMT-021.
 *
 * @covers REQ-CMT-021, REQ-CMT-022, REQ-CMT-023
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  COMPARISONS, COMPARISON_SIDES, stageArgs, unstageArgs, unstageArgsUnborn, stageAllArgs, stageAllTrackedArgs,
} from '../src/core/changes/staging.ts';
import {
  entriesFor, repositoryBadge, repositoryCount,
} from '../src/core/changes/from-status.ts';
import { parseStatus } from '../src/core/repository/status.ts';
import { PathResolver } from '../src/core/workspace/resolve.ts';
import { Inclusion } from '../src/core/changes/inclusion.ts';
import { buildTree, filesIn } from '../src/core/changes/tree.ts';
import { STAGE_ACTIONS } from '../tests/integration/support/spec-tables.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NEW = { major: 2, minor: 55, patch: 0 };
const OLD = { major: 2, minor: 24, patch: 0 };

/** @covers REQ-CMT-021 */
describe('UT-CMT-021 — staging and unstaging', () => {
  it('uses git add to stage, and restore --staged to unstage', () => {
    expect(stageArgs(['a.ts'], NEW).batches).toEqual([['add', '--', 'a.ts']]);
    expect(unstageArgs(['a.ts'], NEW).batches).toEqual([['restore', '--staged', '--', 'a.ts']]);
  });

  it('unstages with rm --cached before the first commit, where there is no HEAD to restore from', () => {
    expect(unstageArgsUnborn(['a.ts'], NEW).batches).toEqual([['rm', '--cached', '-r', '--', 'a.ts']]);
  });

  it('distinguishes Stage All from Stage All Tracked', () => {
    // --all takes untracked files too; --update does not, which is the whole difference
    // and why REQ-CMT-021 lists both.
    expect(stageAllArgs()).toEqual(['add', '--all', '--', '.']);
    expect(stageAllTrackedArgs()).toEqual(['add', '--update', '--', '.']);
  });

  it('excludes a nested repository, which a bare add --all would stage as a gitlink', () => {
    // Observed against git 2.55: `git add -A` in a host containing a repository at
    // vendor/sdk stages it as a gitlink, and git warns about the embedded repo.
    // REQ-GIT-032 forbids a nested working tree appearing as its host content at all.
    expect(stageAllArgs(['vendor/sdk'])).toEqual(['add', '--all', '--', '.', ':(exclude,literal)vendor/sdk']);
    expect(stageAllTrackedArgs(['vendor/sdk', 'lib/other']))
      .toEqual(['add', '--update', '--', '.', ':(exclude,literal)vendor/sdk', ':(exclude,literal)lib/other']);
  });

  it('bounds the argument list, and prefers a pathspec file where git supports it', () => {
    const many = Array.from({ length: 20_000 }, (_, i) => `src/file-${i}-with-a-long-name.ts`);
    const modern = stageArgs(many, NEW);
    expect(modern.pathspecFile).toHaveLength(20_000);
    expect(modern.batches).toEqual([['add', '--pathspec-from-file=-', '--pathspec-file-nul']]);

    const old = stageArgs(many, OLD);
    expect(old.pathspecFile).toBeUndefined();
    expect(old.batches.length).toBeGreaterThan(1);
    expect(old.batches.flat().filter((arg) => arg.endsWith('.ts'))).toHaveLength(20_000);
  });

  it('unstages before the first commit through a pathspec file only from git 2.26, where rm took it', () => {
    const many = Array.from({ length: 20_000 }, (_, i) => `src/file-${i}-with-a-long-name.ts`);
    const at = (minor) => ({ major: 2, minor, patch: 0 });
    // The control: restore --staged and add take it from 2.25.
    expect(unstageArgs(many, at(25)).pathspecFile).toHaveLength(20_000);
    expect(stageArgs(many, at(25)).pathspecFile).toHaveLength(20_000);
    const old = unstageArgsUnborn(many, at(25));
    expect(old.pathspecFile).toBeUndefined();
    expect(old.batches.length).toBeGreaterThan(1);
    expect(old.batches.every((batch) => batch.slice(0, 4).join(' ') === 'rm --cached -r --')).toBe(true);
    expect(unstageArgsUnborn(many, at(26))).toEqual({ batches: [['rm', '--cached', '-r', '--pathspec-from-file=-', '--pathspec-file-nul']], pathspecFile: many });
  });

  it("uses the verified action ids", () => {
    expect(STAGE_ACTIONS.add.id).toBe('Git.Stage.Add');
    expect(STAGE_ACTIONS.addAll.title).toBe('Stage All');
    expect(STAGE_ACTIONS.addTracked.title).toBe('Stage All Tracked');
  });
});

/** @covers REQ-CMT-022 */
describe('UT-CMT-022 — the three-way staged comparison', () => {
  it('offers all six comparisons the requirement names', () => {
    expect(Object.keys(COMPARISONS)).toHaveLength(6);
    expect(Object.values(COMPARISONS).map((c) => c.title)).toEqual(
      expect.arrayContaining([
        'Compare HEAD, Staged and Local Version',
        'Show Staged Version',
        'Show Local Version',
        'Compare with Staged Version',
        'Compare with HEAD Version',
        'Compare with Local Version',
      ]),
    );
  });

  it("uses the verified command ids", () => {
    expect(COMPARISONS.threeVersions.id).toBe('Git.Stage.Compare.Three.Versions');
    expect(COMPARISONS.stagedVsHead.id).toBe('Git.Stage.Compare.Staged.Head');
  });

  it('is offered once on a changed file, and not at all on a conflicted one, which gets the merge view', () => {
    // Owner notes: the entry stood twice on a conflicted row — once from the Compare
    // group (`viewItem =~ /^file/` matched `file.conflicted`) and once from the conflict group —
    // and opened a garbled HEAD | Staged | Local, since a conflicted file has no stage 0.
    const items = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).contributes.menus['webview/context'];
    const three = items.filter((item) => item.command === 'gongjubao.compareThreeVersions');
    expect(three).toHaveLength(1);
    // REQ-CNF-034: no conflict row at all, `file.conflicted.deletion` included.
    expect(three[0].when).toContain('viewItem =~ /^file\\.(?!conflicted)/');
    expect(items.filter((item) => item.command === 'gongjubao.openMergeEditor')
      .map((item) => item.when)).toContain("webviewId == 'gongjubao.changes' && viewItem == file.conflicted");
  });

  it('puts Show Local Version and Show Staged Version in one group of the Changes row menu (DESIGN.md I40)', () => {
    // The Changes view is a webview page since: its row menu is `webview/context`.
    const items = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).contributes.menus['webview/context'];
    const group = (command) => items.find((item) => item.command === command && item.when.includes('gongjubao.changes'))?.group;
    expect(group('gongjubao.showLocalVersion')).toBe('3_show@1');
    expect(group('gongjubao.showStagedVersion')).toBe('3_show@2');
  });

  it('names which two sides each comparison shows', () => {
    expect(COMPARISON_SIDES.threeVersions).toBe('three');
    expect(COMPARISON_SIDES.stagedVsHead).toEqual(['head', 'staged']);
    expect(COMPARISON_SIDES.localVsStaged).toEqual(['staged', 'local']);
  });
});

/** @covers REQ-CMT-020 */
describe('UT-CMT-020 — the index is the model', () => {
  const resolver = new PathResolver([{ root: '' }]);
  const from = (records) => entriesFor('', parseStatus(records), resolver);

  it('splits a file that is both staged and further modified into two rows', () => {
    // porcelain v2 `MM`.
    const entries = from(['1 MM N... 100644 100644 100644 aaa bbb a.ts']);
    expect(entries.map((e) => e.side)).toEqual(['staged', 'unstaged']);
    expect(entries.every((e) => e.path === 'a.ts')).toBe(true);
  });

  it('puts a staged-only change in the staged section alone', () => {
    expect(from(['1 M. N... 100644 100644 100644 aaa bbb a.ts']).map((e) => e.side)).toEqual(['staged']);
  });

  it('puts an unstaged-only change in the unstaged section alone', () => {
    expect(from(['1 .M N... 100644 100644 100644 aaa bbb a.ts']).map((e) => e.side)).toEqual(['unstaged']);
  });

  it('distinguishes a staged delete from a file gone from the working tree', () => {
    expect(from(['1 D. N... 100644 000000 000000 aaa bbb a.ts'])[0].status).toBe('deleted');
    expect(from(['1 .D N... 100644 100644 000000 aaa bbb a.ts'])[0].status).toBe('missing');
  });

  it('keeps untracked and ignored in their own sections, never in staged', () => {
    expect(from(['? new.ts'])[0]).toMatchObject({ side: 'unversioned', status: 'unversioned' });
    expect(from(['! out.js'])[0]).toMatchObject({ side: 'ignored', status: 'ignored' });
  });

  it('marks a conflicted file as conflicted on both sides', () => {
    const entries = from(['u UU N... 100644 100644 100644 100644 aaa bbb ccc c.ts']);
    expect(entries.every((e) => e.status === 'conflicted')).toBe(true);
  });

});

describe('the checkbox on a file that is both staged and further modified', () => {
  const resolver = new PathResolver([{ root: '' }]);

  // REQ-CMT-023: a row's checkbox is about the row, not the file. A test that asserts *both*
  // rows report checked reads plausibly and pins the defect in place.
  it('checks the staged row and leaves the unstaged row unchecked (REQ-CMT-023)', () => {
    // Verified against git 2.55: staging b.ts then editing it again gives `MM`, and the
    // file appears in both sections at once.
    const entries = entriesFor('', parseStatus(['1 MM N... 100644 100644 100644 aaa bbb b.ts']), resolver);
    const inclusion = Inclusion.fromIndex(entries);
    expect(entries.map((e) => e.side)).toEqual(['staged', 'unstaged']);

    const rows = buildTree(entries).flatMap((section) => filesIn(section));
    const staged = rows.find((row) => row.section === 'staged');
    const unstaged = rows.find((row) => row.section === 'unstaged');
    expect(staged.path).toBe('b.ts');
    expect(unstaged.path).toBe('b.ts');

    expect(inclusion.isIncluded(staged)).toBe(true);
    expect(inclusion.isIncluded(unstaged)).toBe(false);
    expect(inclusion.stateOf(staged)).toBe('checked');
    expect(inclusion.stateOf(unstaged)).toBe('unchecked');
  });

  // What stood here built the inclusion set from one list of entries and the tree from a
  // different one, and asserted the directory came out partial. Under path-only keying
  // that mismatch was invisible. It is not a scenario the product can produce: sections
  // are the roots of the tree, so every row under a directory belongs to the same section
  // and therefore reports the same state.
  //
  // REQ-CMT-012's "unchecking one descendant renders the parent partial" is therefore
  // unreachable in the sectioned tree — the descendant does not stay put and go grey, it
  // moves to the other section. That is a conflict in the specification, not resolved by a
  // test that stages a shape the tree cannot hold. The tri-state maths itself is still exercised directly in changes.test.mjs.
  it('gives every row under a directory the state of its own section', () => {
    const entries = entriesFor(
      '',
      parseStatus([
        '1 M. N... 100644 100644 100644 aaa bbb src/a.ts',
        '1 .M N... 100644 100644 100644 ccc ddd src/b.ts',
      ]),
      resolver,
    );
    const inclusion = Inclusion.fromIndex(entries);
    const tree = buildTree(entries);

    const staged = tree.find((section) => section.section === 'staged');
    const unstaged = tree.find((section) => section.section === 'unstaged');
    expect(inclusion.stateOf(staged)).toBe('checked');
    expect(inclusion.stateOf(unstaged)).toBe('unchecked');
    // And the directory inside each follows its section, with no partial in sight.
    expect(inclusion.stateOf(staged.children[0])).toBe('checked');
    expect(inclusion.stateOf(unstaged.children[0])).toBe('unchecked');
  });
});

/**
 * UT-CMT-076 — which repository a changed row came from, without a hover.
 *
 * @covers REQ-GIT-038
 */
describe('UT-CMT-076 — the repository on a changed row', () => {
  const entry = (path, repository) => ({ path, repository, status: 'modified', side: 'unstaged' });
  const label = (path) => (path === '' ? 'workspace' : path.split('/').at(-1));

  it('names the repository when more than one has changes', () => {
    // Each row shows which repository it belongs to, not only in the tooltip.
    const entries = [entry('app/a.ts', 'app'), entry('app/vendor/sdk/b.ts', 'app/vendor/sdk')];
    expect(repositoryBadge(repositoryCount(entries), entries[0], label)).toBe('app');
    expect(repositoryBadge(repositoryCount(entries), entries[1], label)).toBe('sdk');
  });

  it('says nothing when there is nothing to tell apart', () => {
    // One repository with changes: naming it on every row is noise that carries no
    // information, and the tooltip still has it for anyone who wants it.
    const entries = [entry('app/a.ts', 'app'), entry('app/b.ts', 'app')];
    expect(repositoryBadge(repositoryCount(entries), entries[0], label)).toBeNull();
  });

  it('names the workspace root, which is a repository like any other', () => {
    const entries = [entry('a.ts', ''), entry('vendor/sdk/b.ts', 'vendor/sdk')];
    expect(repositoryBadge(repositoryCount(entries), entries[0], label)).toBe('workspace');
  });

  it('returns null rather than an empty label, so a caller cannot append nothing', () => {
    // A caller joining with a separator would otherwise leave a stray `·` on every row.
    const entries = [entry('a.ts', '')];
    expect(repositoryBadge(repositoryCount(entries), entries[0], label)).toBeNull();
  });
});
