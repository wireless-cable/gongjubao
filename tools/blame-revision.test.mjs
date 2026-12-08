/**
 * Per-line blame of a revision for the columns of a comparison — UT-BLM-031 (REQ-BLM-031).
 *
 * Tier 1: the arguments and the porcelain path. The fixtures are git 2.56's own output for a
 * repository with a base commit (the root) and a side commit changing line 2; the working-tree one
 * also has line 3 changed on disk.
 */

import { describe, it, expect } from 'vitest';
import { parseBlame } from '../src/core/blame/blame.ts';
import { lineBlames, revisionBlameArgs } from '../src/core/blame/revision.ts';
import { NO_BLAME_OPTIONS } from '../tests/integration/support/spec-tables.ts';

const BASE = 'c1597ff01c9902e5c700d5cc184cee0208b81401';
const SIDE = 'bcfd298f9f9b671cffa00f815a68445ebcf54da9';
const meta = (summary, extra = []) => [
  'author A', 'author-mail <a@x>', 'author-time 1792968665', 'author-tz +0100',
  'committer A', 'committer-mail <a@x>', 'committer-time 1792968665', 'committer-tz +0100',
  `summary ${summary}`, ...extra, 'filename f',
];
/** `git blame --porcelain <base>..<side> -- f`, and (identical here, the base being the root) `<side> -- f`. */
const RANGE = [
  `${BASE} 1 1 1`, ...meta('base', ['boundary']), '\tl1',
  `${SIDE} 2 2 1`, ...meta('side', [`previous ${BASE} f`]), '\tSIDE',
  `${BASE} 3 3 1`, '\tl3', '',
].join('\n');
/** `git blame --porcelain -- f` with line 3 changed on disk. */
const WORKING = [
  `${BASE} 1 1 1`, ...meta('base', ['boundary']), '\tl1',
  `${SIDE} 2 2 1`, ...meta('side'), '\tSIDE',
  `${'0'.repeat(40)} 3 3 1`, 'author Not Committed Yet', 'author-mail <not.committed.yet>', 'author-time 1792968711',
  'author-tz +0100', 'committer Not Committed Yet', 'committer-mail <not.committed.yet>', 'committer-time 1792968711',
  'committer-tz +0100', 'summary Version of f from f', 'filename f', '\tWT', '',
].join('\n');

/** @covers REQ-BLM-031 */
describe('UT-BLM-031 — blame of a revision, and limited to the commits since a merge base', () => {
  it('builds the plain, the working-tree and the since-base commands, the path after --', () => {
    expect(revisionBlameArgs('f', { rev: SIDE }, NO_BLAME_OPTIONS)).toEqual(['blame', '--porcelain', SIDE, '--', 'f']);
    expect(revisionBlameArgs('f', { rev: null }, NO_BLAME_OPTIONS)).toEqual(['blame', '--porcelain', '--', 'f']);
    expect(revisionBlameArgs('f', { rev: 'MERGE_HEAD', base: BASE }, NO_BLAME_OPTIONS)).toEqual(['blame', '--porcelain', '--root', 'MERGE_HEAD', `^${BASE}`, '--', 'f']);
    // A criss-cross merge's bases, all excluded.
    expect(revisionBlameArgs('f', { rev: SIDE, base: [BASE, 'HEAD'] }, NO_BLAME_OPTIONS)).toEqual(['blame', '--porcelain', '--root', SIDE, `^${BASE}`, '^HEAD', '--', 'f']);
  });

  it('refuses a revision git could read as an option, and a base without a revision', () => {
    expect(revisionBlameArgs('f', { rev: '--output=x' }, NO_BLAME_OPTIONS)).toBeNull();
    expect(revisionBlameArgs('f', { rev: 'main' }, NO_BLAME_OPTIONS)).toBeNull();
    expect(revisionBlameArgs('f', { rev: SIDE, base: '-x' }, NO_BLAME_OPTIONS)).toBeNull();
    expect(revisionBlameArgs('f', { rev: null, base: BASE }, NO_BLAME_OPTIONS)).toBeNull();
    // A revision that is its own base: `git blame X ^X` blames the working tree.
    expect(revisionBlameArgs('f', { rev: BASE, base: BASE }, NO_BLAME_OPTIONS)).toBeNull();
    expect(revisionBlameArgs('f', { rev: BASE, base: [SIDE, BASE] }, NO_BLAME_OPTIONS)).toBeNull();
    // The control: the same shapes with a proper revision pass.
    expect(revisionBlameArgs('f', { rev: 'HEAD', base: BASE }, NO_BLAME_OPTIONS)).not.toBeNull();
  });

  it('annotates every line in the plain variant, the root commit included', () => {
    const rows = lineBlames(parseBlame(RANGE), false);
    expect(rows.map((row) => row?.commit)).toEqual([BASE, SIDE, BASE]);
    expect(rows[1]).toMatchObject({ commit: SIDE, author: 'A', authorEmail: 'a@x', time: 1792968665, summary: 'side', uncommitted: false });
    expect(typeof rows[1].committerTime).toBe('number');
  });

  it('leaves the lines older than the base unannotated in the since-base variant', () => {
    expect(lineBlames(parseBlame(RANGE), true).map((row) => row?.commit ?? null)).toEqual([null, SIDE, null]);
  });

  it('marks a line not yet committed in the working tree', () => {
    const rows = lineBlames(parseBlame(WORKING), false);
    expect(rows.map((row) => row?.uncommitted)).toEqual([false, false, true]);
    expect(rows[2]?.author).toBe('Not Committed Yet');
  });
});
