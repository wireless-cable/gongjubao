/**
 * The Log's flat commit model against the array it replaced.
 */
import { describe, it, expect } from 'vitest';
import { LogModel } from '../src/core/log/model.ts';
import { navigate, resolveGoTo } from '../src/core/log/navigate.ts';
import { comparePair } from '../src/core/log/details.ts';
import { internPeople } from '../src/core/log/virtual.ts';

/** The array's answers, as `src/core/log/navigate.ts` gave them before M6: the oracle. */
const oracle = (commits) => ({
  parentsOf: (hash) => [...(commits.find((commit) => commit.hash === hash)?.parents ?? [])],
  childrenOf: (hash) => commits.filter((commit) => commit.parents.includes(hash)).map((commit) => commit.hash),
  indexOf: (hash) => commits.map((commit) => commit.hash).indexOf(hash),
  has: (hash) => commits.some((commit) => commit.hash === hash),
});

/** A history in log order (newest first): merges, two roots, parents beyond the last loaded commit. */
function history(count, seed) {
  let state = seed;
  const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
  return Array.from({ length: count }, (_, index) => {
    const parents = [];
    const span = Math.min(count + 5 - index - 1, 8);
    if (index < count - 1 || random() < 0.5) parents.push(`c${index + 1 + Math.floor(random() * Math.max(1, span))}`);
    if (random() < 0.2) parents.push(`c${index + 1 + Math.floor(random() * Math.max(1, span))}`);
    return { hash: `c${index}`, parents: [...new Set(parents)], root: random() < 0.5 ? '/one' : '/two' };
  });
}

/** @covers REQ-PERF-003 */
describe('UT-PERF-003 — the Log\'s commits as a flat model, answering as the array did', () => {
  it('answers parents, children, positions and membership exactly as the array, page by page', () => {
    for (const seed of [1, 7, 42, 99]) {
      const commits = history(400, seed);
      const model = new LogModel();
      for (let from = 0; from < commits.length; from += 37) {
        const page = commits.slice(from, from + 37);
        model.append(page);
        const loaded = commits.slice(0, from + page.length);
        const reference = oracle(loaded);
        for (const hash of [...loaded.map((commit) => commit.hash), 'c9999', `c${from + 40}`]) {
          expect(model.parentsOf(hash), `${hash} parents, seed ${seed}`).toEqual(reference.parentsOf(hash));
          expect(model.childrenOf(hash), `${hash} children`).toEqual(reference.childrenOf(hash));
          expect(model.indexOf(hash)).toBe(reference.indexOf(hash));
          expect(model.has(hash)).toBe(reference.has(hash));
          // The readers, through their narrow interfaces: the same answer from either.
          for (const direction of ['parent', 'child']) {
            expect(navigate(model, hash, direction)).toEqual(navigate(reference, hash, direction));
          }
          expect(resolveGoTo(hash, hash, model, false)).toEqual(resolveGoTo(hash, hash, reference, false));
        }
        const [left, right] = [loaded[0].hash, loaded.at(-1).hash];
        const mode = { kind: 'compare', left, right };
        expect(comparePair(mode, model)).toEqual(comparePair(mode, loaded.map((commit) => commit.hash)));
        expect(model.rootOf(loaded.at(-1).hash)).toBe(loaded.at(-1).root);
      }
      expect(model.hashes()).toEqual(commits.map((commit) => commit.hash));
    }
  }, 120_000); // under load: no time is asserted, only the runner's guard

  it('names a parent not loaded yet, and resolves it in place when it arrives', () => {
    const model = new LogModel();
    model.append([{ hash: 'b', parents: ['a'], root: '/r' }]);
    expect(model.parentsOf('b')).toEqual(['a']);
    expect(model.pendingCount).toBe(1);
    // As the array answered: a commit waiting for `a` is its child before `a` is loaded.
    expect(model.childrenOf('a')).toEqual(['b']);
    model.append([{ hash: 'a', parents: [], root: '/r' }]);
    expect(model.parentsOf('b')).toEqual(['a']);
    expect(model.childrenOf('a')).toEqual(['b']);
    expect(model.pendingCount).toBe(0);
  });

  it('forgets everything on reset, the parents still waiting too', () => {
    const model = new LogModel();
    model.append([{ hash: 'b', parents: ['a'], root: '/r' }]);
    model.reset();
    expect(model.length).toBe(0);
    expect(model.pendingCount).toBe(0);
    expect(model.parentsOf('b')).toEqual([]);
    model.append([{ hash: 'a', parents: [], root: '/s' }]);
    expect(model.rootOf('a')).toBe('/s');
  });

  it('holds no more pending parents than the distinct ones never loaded, over a 1 000-page replay', () => {
    const model = new LogModel();
    const missing = new Set();
    for (let page = 0; page < 1000; page++) {
      // A linear history, and every tenth page also names a parent that never arrives.
      const rows = Array.from({ length: 50 }, (_, row) => {
        const index = page * 50 + row;
        const parents = [`c${index + 1}`];
        if (page % 10 === 0 && row === 0) {
          parents.push(`gone${page}`);
          missing.add(`gone${page}`);
        }
        return { hash: `c${index}`, parents, root: '/r' };
      });
      model.append(rows);
      // The next page's first commit is the only linear parent still outstanding.
      expect(model.pendingCount).toBeLessThanOrEqual(missing.size + 1);
    }
    expect(model.pendingCount).toBe(missing.size + 1);
    expect(model.parentsOf('c0')).toEqual(['c1', 'gone0']);
  });

  it('ignores a commit appended twice, as a re-sent page would carry', () => {
    const model = new LogModel();
    model.append([{ hash: 'a', parents: [], root: '/r' }]);
    model.append([{ hash: 'a', parents: [], root: '/r' }]);
    expect(model.length).toBe(1);
  });
});

/** @covers REQ-PERF-003 */
describe('UT-PERF-003 — the webview keeps one string per person', () => {
  it('swaps each row\'s names and emails for the pooled ones, and keeps their values', () => {
    const rows = JSON.parse(JSON.stringify(Array.from({ length: 6 }, (_, index) => ({
      hash: `h${index}`, author: index % 2 ? 'Ada' : 'Bob', authorEmail: index % 2 ? 'a@x' : 'b@x',
      committer: 'Ada', committerEmail: 'a@x',
    }))));
    const pool = new Map();
    internPeople(rows, pool);
    expect(rows.map((row) => row.author)).toEqual(['Bob', 'Ada', 'Bob', 'Ada', 'Bob', 'Ada']);
    expect(pool.size).toBe(4);
    // Shared: every Ada is the pool's one string (a JSON.parse gives each row its own).
    for (const row of rows) {
      expect(row.committer).toBe(pool.get('Ada'));
      expect(row.committerEmail).toBe(pool.get('a@x'));
    }
  });
});
