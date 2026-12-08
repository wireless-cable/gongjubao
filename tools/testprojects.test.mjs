/**
 * The manual test projects' catalogue, against the specification (REQ-TST-053).
 *
 * @covers REQ-TST-053
 *
 * This is the *only* part of that requirement an assertion can honestly cover. Its output is
 * three workspaces a person drives by hand; a test claiming to have checked those would put a
 * green tick on a result nobody read. What is checkable is that the generator builds what §29.3
 * (docs/requirements/field-batches.md) says it builds — the counts, the ref patterns, the two workspace roots — and that its
 * streams really do produce the shapes the table promises, which is what makes the fixture
 * worth generating at all.
 *
 * The stream assertions run against a **reduced** trunk. Ten thousand commits take three
 * seconds to import and this is tier 1; the shapes — merges, tags, branch names, a branch that
 * is never merged — are all present at two hundred.
 */

import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  PROJECTS, braidedStream, swarmStream, enclosedStream, enclosedPlacements,
} from './fixtures/testprojects.mjs';
import { readSpec } from './spec.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// The whole specification: REQ-TST-053 is in §29, moved to docs/requirements/ (Q4 (b)).
const spec = readSpec();
/** §29.3's own table row for `swarm`, so the numbers are read rather than transcribed. */
const start = spec.indexOf('> **REQ-TST-053');
const table = spec.slice(start, spec.indexOf('> **Constraint:**', start));

const count = (stream, pattern) => (stream.match(pattern) ?? []).length;

describe('UT-TST-053 — the generator builds what the specification describes', () => {
  it('names the projects the requirement names', () => {
    expect(Object.keys(PROJECTS)).toEqual(['braided', 'swarm', 'conflicts', 'upstream', 'enclosed']);
  });

  it('carries the counts §29.3 states, read out of the specification', () => {
    // Transcribing them here would let the two drift apart silently, which is the failure
    // `parseReferenceRepositories` was written for one fixture catalogue ago.
    expect(table).toContain('300 nested repositories');
    expect(table).toContain('100 branches of at least 10 commits');
    expect(table).toContain('at least 10 000 commits on main');
    expect(table).toContain('at least 100 tags');
    expect(PROJECTS.swarm.repositories).toBe(300);
    expect(PROJECTS.swarm.branchesPerRepository).toBe(100);
    expect(PROJECTS.swarm.commitsPerBranch).toBeGreaterThanOrEqual(10);
    expect(PROJECTS.swarm.commitsOnMain).toBeGreaterThanOrEqual(10_000);
    expect(PROJECTS.swarm.tags).toBeGreaterThanOrEqual(100);
    expect(PROJECTS.swarm.secondRootRepositories).toBe(3);
  });

  it('uses the ref patterns the reporter named, not invented ones', () => {
    // A branch picker's grouping is only exercised by names shaped like the ones people use.
    for (const pattern of ['feature/KEY234-', 'release/M230-', 'bugfix/KISS08-', 'KEA324-']) {
      expect(table, pattern).toContain(pattern);
      expect(PROJECTS.swarm.branchPatterns, pattern).toContain(pattern);
    }
    expect(PROJECTS.swarm.plainBranches).toEqual(['test', 'test2']);
  });

  it('clones the repository the reporter chose', () => {
    expect(PROJECTS.upstream.clone).toContain('torvalds/linux');
  });

  it('builds a braided history with all three branch shapes', () => {
    const stream = braidedStream(PROJECTS.braided);
    // Merged once, merged twice, and never merged — a history where every branch merges once
    // never exercises the lane layout's harder cases.
    expect(count(stream, /^merge :/gm)).toBeGreaterThan(0);
    expect(stream).toMatch(/Merge branch 'topic\/\d+' \(round \d+\)/);
    expect(count(stream, /^reset refs\/heads\//gm)).toBe(PROJECTS.braided.branches);
    // Every commit writes content: cherry-picking an empty commit proves nothing, because
    // `git cherry` collapses them onto one patch-id — WP-3.4 read that probe backwards once.
    expect(count(stream, /^M 100644 inline /gm)).toBeGreaterThanOrEqual(PROJECTS.braided.commits);
  });

  it('builds a swarm repository with merges, tags and the named branches', () => {
    const stream = swarmStream({ ...PROJECTS.swarm, commitsOnMain: 200 });
    expect(count(stream, /^reset refs\/tags\//gm)).toBe(PROJECTS.swarm.tags);
    expect(count(stream, /^reset refs\/heads\//gm)).toBe(PROJECTS.swarm.branchesPerRepository);
    expect(count(stream, /^merge :/gm)).toBeGreaterThan(0);
    expect(stream).toMatch(/refs\/heads\/feature\/KEY234-/);
    expect(stream).toMatch(/refs\/heads\/test2\b/);
  });

  it('bounds the files at HEAD, which is what made the first generator unaffordable', () => {
    // The regression pin for a measured defect: one path per commit left 10 001 files at
    // HEAD, and `fastImport` ends with `git reset --hard`, so each of 300 repositories checked
    // out ten thousand files — 25 s each instead of 3. The paths must repeat.
    const stream = swarmStream({ ...PROJECTS.swarm, commitsOnMain: 2_000 });
    const paths = new Set([...stream.matchAll(/^M 100644 inline (src\/d\d+\/file-\d+\.ts)$/gm)]
      .map((match) => match[1]));
    expect(paths.size).toBeLessThan(1_000);
  });
});

/**
 * `enclosed` — repositories inside another repository's working tree (REQ-TST-053).
 *
 * @covers REQ-TST-053
 *
 * Added from, and `swarm` is why it had to be: its 300 repositories are nested
 * in *directories*, so nothing in it puts a repository inside another's **working tree** —
 * which is REQ-GIT-006's case and the one the report is about.
 */
describe('UT-TST-053 — the enclosed project', () => {
  const enclosed = PROJECTS.enclosed;

  it('has more directories than the walk ceiling that hid repositories', () => {
    // A fixture below 20 000 would have proved nothing about either report.
    expect(enclosed.areas * enclosed.teamsPerArea * enclosed.modulesPerTeam).toBeGreaterThan(20_000);
  });

  it('places every inner repository inside the host, two levels down', () => {
    const placements = enclosedPlacements(enclosed);
    expect(placements).toHaveLength(enclosed.innerRepositories);
    for (const path of placements) {
      expect(path.split('/')).toHaveLength(3);
      expect(path).toMatch(/^area-\d+\/team-\d+\/\d+-config-[A-Z]+$/);
    }
  });

  it('spreads them rather than bunching them in one corner of the tree', () => {
    // All sixty under one parent would exercise one branch of the walk and no depth at all.
    const areas = new Set(enclosedPlacements(enclosed).map((path) => path.split('/')[0]));
    expect(areas.size).toBeGreaterThan(10);
  });

  it('builds the host tree in one commit, because its history is not what is under test', () => {
    const stream = enclosedStream({ areas: 2, teamsPerArea: 2, modulesPerTeam: 2 });
    expect(stream.match(/^commit /gm) ?? []).toHaveLength(1);
    expect(stream).toContain('area-1/team-1/module-1/owner.txt');
  });
});
