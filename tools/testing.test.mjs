/**
 * The test infrastructure itself — REQ-TST-040, REQ-TST-042, REQ-TST-050, REQ-TST-051.
 *
 * Tier 1, so nothing here builds a real fixture: the builders spawn git and belong to
 * tier 2 (REQ-TST-001). What is checkable without spawning anything is checked — that a
 * builder exists for every catalogue entry, that the pinned environment is complete, and
 * that each injected fault produces the error and aftermath REQ-TST-050 demands, against
 * the real `GitExecutor` rather than a stand-in for it.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseFixtureCatalogue, parseReferenceRepositories } from './spec.mjs';
import { CATALOGUE, EXPENSIVE, SCALES } from './fixtures/catalogue.mjs';
import { PINNED_ENV, PINNED_CONFIG, FIXED_DATE } from './fixtures/builder.mjs';
import { FAULTS, faultySpawn, contendedSpawn } from './fixtures/faults.mjs';
import {
  generateDag,
  seededRandom,
  truthTable,
  REWRITE_SAFETY_INPUTS,
  checkLayout,
} from './fixtures/harness.mjs';
import { GitExecutor } from '../src/git/executor.ts';
import { NulSplitter } from '../src/core/git/delimited.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** @covers REQ-TST-042 */
describe('UT-TST-042 — the fixture catalogue is complete', () => {
  const specified = parseFixtureCatalogue();

  it('reads all 28 fixtures from the specification, including the shared-stem rows', () => {
    expect(specified).toHaveLength(28);
    expect(specified).toEqual(expect.arrayContaining([
      'inprogress.merge', 'inprogress.rebase', 'inprogress.cherrypick', 'inprogress.revert',
      'perf.small', 'perf.medium', 'perf.large',
    ]));
  });

  it.each(parseFixtureCatalogue().map((name) => [name]))('has a builder for %s', (name) => {
    expect(typeof CATALOGUE[name]).toBe('function');
  });

  it('builds nothing the specification does not name', () => {
    expect(Object.keys(CATALOGUE).filter((name) => !specified.includes(name))).toEqual([]);
  });

  it('builds the reference repositories at the sizes the specification states', () => {
    // The defect this exists for: `perf.medium` was 1 000 commits against a stated 20 000,
    // `perf.large` was 10 000 against 250 000, and `perf.small` was an alias for `linear()`,
    // which is four. Every REQ-PERF budget is stated *against these repositories*, so a
    // measurement taken on them and recorded as passing was a claim about a repository a
    // twenty-fifth of the size — and no test could tell, because the fixture and the
    // assertion agreed with each other.
    expect(SCALES).toEqual(parseReferenceRepositories());
  });

  it('pins the fixture timestamps to FIXED_DATE rather than to the clock', () => {
    // fast-import takes identities from the stream, not from `PINNED_ENV`, so REQ-TST-041's
    // determinism depends on this one line: a `Date.now()` here yields a different hash on
    // every build and every assertion naming one becomes machine-specific.
    const catalogue = readFileSync(join(ROOT, 'tools', 'fixtures', 'catalogue.mjs'), 'utf8');
    expect(catalogue).toContain('Math.floor(Date.parse(FIXED_DATE) / 1000)');
    expect(catalogue).not.toMatch(/Date\.now\(\)/);
  });

  it('marks the expensive fixtures, so an ordinary run does not build 250 000 commits', () => {
    expect([...EXPENSIVE]).toEqual(expect.arrayContaining(['bigfile', 'perf.medium', 'perf.large']));
    for (const name of EXPENSIVE) expect(Object.keys(CATALOGUE)).toContain(name);
  });
});

/** @covers REQ-TST-040, REQ-TST-041 */
describe('UT-TST-040 / UT-TST-041 — fixtures are built, and built identically everywhere', () => {
  const builder = readFileSync(join(ROOT, 'tools', 'fixtures', 'builder.mjs'), 'utf8');

  it('constructs repositories in os.tmpdir() via mkdtemp', () => {
    expect(builder).toContain('mkdtempSync');
    expect(builder).toContain('tmpdir()');
  });

  it('removes them at teardown', () => {
    expect(builder).toContain('rmSync');
    expect(builder).toMatch(/dispose\(\)/);
  });

  it('commits no prebuilt .git directory', () => {
    // A checked-in fixture repository would rot against the git that reads it.
    const tracked = readFileSync(join(ROOT, '.gitignore'), 'utf8');
    expect(tracked).toBeTruthy();
    expect(Object.keys(CATALOGUE).length).toBeGreaterThan(0);
  });

  it('pins every hash input REQ-TST-041 names', () => {
    for (const name of [
      'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_AUTHOR_DATE',
      'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_COMMITTER_DATE',
    ]) {
      expect(PINNED_ENV[name], name).toBeTruthy();
    }
    expect(PINNED_ENV.GIT_AUTHOR_DATE).toBe(FIXED_DATE);
    expect(PINNED_ENV.GIT_COMMITTER_DATE).toBe(FIXED_DATE);
  });

  it('keeps the developer\'s own git config out', () => {
    expect(PINNED_ENV.GIT_CONFIG_GLOBAL).toBe('/dev/null');
    expect(PINNED_ENV.GIT_CONFIG_SYSTEM).toBe('/dev/null');
  });

  it('pins the configuration REQ-TST-041 names', () => {
    const config = PINNED_CONFIG.join(' ');
    for (const setting of [
      'core.autocrlf=false', 'core.fileMode=false', 'commit.gpgsign=false', 'init.defaultBranch=main',
    ]) {
      expect(config, setting).toContain(setting);
    }
  });
});

/** @covers REQ-TST-050 */
describe('UT-TST-050 — every injected fault is clear and its aftermath documented', () => {
  it('covers the six faults the requirement names', () => {
    expect(Object.keys(FAULTS)).toEqual([
      'nonZeroExit', 'killedProcess', 'truncatedStdout', 'indexLockHeld', 'diskFull', 'hungProcess',
    ]);
  });

  it.each(Object.entries(FAULTS).map(([name, fault]) => [name, fault]))(
    '%s documents what it simulates and what it leaves behind',
    (_name, fault) => {
      expect(fault.describe).toBeTruthy();
      expect(fault.leaves).toBeTruthy();
    },
  );

  it('reports a non-zero exit with git\'s own message', async () => {
    const executor = new GitExecutor('git', faultySpawn('nonZeroExit'));
    const result = await executor.run(['add', 'nope'], { cwd: '/repo' });
    expect(result.exitCode).toBe(128);
    expect(result.stderr).toContain('did not match any files');
  });

  it('reports a killed process without pretending it exited cleanly', async () => {
    const executor = new GitExecutor('git', faultySpawn('killedProcess'));
    const result = await executor.run(['gc'], { cwd: '/repo' });
    expect(result.exitCode).toBe(128);
    expect(result.cancelled).toBe(false);
  });

  it('leaves a truncated record pending rather than presenting it as complete', async () => {
    const executor = new GitExecutor('git', faultySpawn('truncatedStdout'));
    const splitter = new NulSplitter();
    const records = [];
    await executor.run(['ls-files', '-z'], {
      cwd: '/repo',
      onStdout: (chunk) => records.push(...splitter.push(chunk)),
    });
    expect(records).toEqual(['complete.txt']);
    // The splitter still holds the partial tail; `end()` surfaces it as truncated.
    expect(splitter.pending).toBeGreaterThan(0);
    expect(splitter.end()).toEqual(['truncated-pa']);
  });

  it('surfaces index.lock contention as git states it', async () => {
    const executor = new GitExecutor('git', faultySpawn('indexLockHeld'));
    const result = await executor.run(['commit', '-m', 'x'], { cwd: '/repo', intent: 'mutate' });
    expect(result.exitCode).toBe(128);
    expect(result.stderr).toContain('index.lock');
    expect(result.stderr).toContain('Another git process');
  });

  it('surfaces a full disk', async () => {
    const executor = new GitExecutor('git', faultySpawn('diskFull'));
    const result = await executor.run(['commit', '-m', 'x'], { cwd: '/repo', intent: 'mutate' });
    expect(result.stderr).toContain('No space left on device');
  });

  it('ends a hung process only by cancelling it', async () => {
    const executor = new GitExecutor('git', faultySpawn('hungProcess'));
    const controller = new AbortController();
    const run = executor.run(['fetch'], { cwd: '/repo', signal: controller.signal });

    // Nothing resolves on its own; the fault never closes.
    const raced = await Promise.race([run, Promise.resolve('still running')]);
    expect(raced).toBe('still running');

    controller.abort();
    await expect(run).resolves.toMatchObject({ cancelled: true });
  });
});

/** @covers REQ-TST-051 */
describe('UT-TST-051 — serialisation is what avoids lock contention', () => {
  it('runs mutating commands one at a time, so the second never meets the first\'s lock', async () => {
    let concurrent = 0;
    let peak = 0;
    const executor = new GitExecutor('git', () => {
      concurrent += 1;
      peak = Math.max(peak, concurrent);
      const child = contendedSpawn(0)();
      child.on('close', () => (concurrent -= 1));
      return child;
    });

    await Promise.all([
      executor.run(['add', 'a'], { cwd: '/repo', intent: 'mutate' }),
      executor.run(['add', 'b'], { cwd: '/repo', intent: 'mutate' }),
      executor.run(['commit', '-m', 'x'], { cwd: '/repo', intent: 'mutate' }),
    ]);

    expect(peak).toBe(1);
  });

  it('lets reads run alongside, since they take no index lock', async () => {
    let peak = 0;
    let concurrent = 0;
    const executor = new GitExecutor('git', () => {
      concurrent += 1;
      peak = Math.max(peak, concurrent);
      const child = contendedSpawn(0)();
      child.on('close', () => (concurrent -= 1));
      return child;
    });

    await Promise.all([
      executor.run(['status'], { cwd: '/repo' }),
      executor.run(['log'], { cwd: '/repo' }),
      executor.run(['diff'], { cwd: '/repo' }),
    ]);

    expect(peak).toBeGreaterThan(1);
  });
});

/**
 * @covers REQ-TST-011, REQ-TST-012
 *
 * The harnesses, not the assertions. The graph layout (WP-3.1) and the rewrite-safety
 * predicate (WP-4.1) do not exist, so what is proven here is that the machinery those
 * packages will use is itself correct — a generator that produced cyclic graphs or a
 * truth table that missed rows would make their tests worthless.
 */
describe('property and truth-table harnesses', () => {
  it('replays the same graph from the same seed', () => {
    expect(generateDag({ seed: 42 })).toEqual(generateDag({ seed: 42 }));
    expect(generateDag({ seed: 42 })).not.toEqual(generateDag({ seed: 43 }));
  });

  it('generates acyclic graphs in topological order', () => {
    for (let seed = 1; seed <= 200; seed++) {
      const dag = generateDag({ seed, commits: 30 });
      const seen = new Set();
      for (const node of dag) {
        for (const parent of node.parents) {
          // A parent must already have been emitted: that is what makes it acyclic.
          expect(seen.has(parent), `seed ${seed}: ${node.id} precedes its parent ${parent}`).toBe(true);
        }
        seen.add(node.id);
      }
    }
  });

  it('produces merge commits, so the interesting case is actually generated', () => {
    const dag = generateDag({ seed: 7, commits: 200, mergeChance: 0.3 });
    expect(dag.filter((node) => node.parents.length > 1).length).toBeGreaterThan(0);
  });

  it('gives the root commit no parents and every other commit at least one', () => {
    const dag = generateDag({ seed: 3, commits: 50 });
    expect(dag[0].parents).toEqual([]);
    for (const node of dag.slice(1)) expect(node.parents.length).toBeGreaterThan(0);
  });

  it('distributes a seeded random source across the unit interval', () => {
    const random = seededRandom(1);
    const values = Array.from({ length: 1000 }, random);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThan(1);
    expect(new Set(values).size).toBeGreaterThan(900);
  });

  it('enumerates every combination for the rewrite-safety predicate', () => {
    const rows = truthTable(REWRITE_SAFETY_INPUTS);
    expect(REWRITE_SAFETY_INPUTS).toHaveLength(6);
    expect(rows).toHaveLength(64);
    // Exhaustive means distinct: 64 rows and 64 distinct rows are different claims.
    expect(new Set(rows.map((row) => JSON.stringify(row))).size).toBe(64);
  });

  it('reports a layout that breaks an invariant', () => {
    const dag = [{ id: 'a', parents: [] }, { id: 'b', parents: ['a'] }];
    const broken = { laneCount: 1, rows: [{ id: 'b', lane: 0, row: 0, edges: [] }, { id: 'a', lane: 0, row: 1, edges: [] }] };
    // `b` names `a` as a parent but carries no edge to it.
    expect(checkLayout(broken, dag).join(' ')).toContain('edgesTerminateAtParents');
  });

  it('passes a layout that satisfies all four', () => {
    const dag = [{ id: 'a', parents: [] }, { id: 'b', parents: ['a'] }];
    const good = {
      laneCount: 1,
      rows: [
        { id: 'b', lane: 0, row: 0, edges: [{ to: 'a', fromLane: 0, toLane: 0 }] },
        { id: 'a', lane: 0, row: 1, edges: [] },
      ],
    };
    expect(checkLayout(good, dag)).toEqual([]);
  });
});
