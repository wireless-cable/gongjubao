/**
 * The multi-root Log's streams, merged — UT-TW-021. The real processes and the five-page
 * comparison are IT-TW-021 (multi-root label); this drives `MultiStream` over a fake executor.
 */
import { describe, it, expect } from 'vitest';
import { MultiStream, MAX_STREAMED_ROOTS } from '../src/log/stream.ts';
import { GRAPH_FIELDS, mergePages } from '../src/core/log/order.ts';
import { gitRecord, oid } from './records.mjs';

/** `count` records for repository `r`, newest first, dates interleaving with the others. */
const history = (r, count) => Array.from({ length: count }, (_, i) =>
  GRAPH_FIELDS.map((field) => (field === 'hash' ? oid(`${r}-${i}`)
    : field === 'commitDate' ? new Date(Date.UTC(2026, 0, 1) - (i * 10 + r) * 1000).toISOString() : '')));
const dateOf = (record) => record[GRAPH_FIELDS.indexOf('commitDate')];

/** An executor whose `git log` in `root` streams that root's whole history at once. */
const fakeGit = (histories, { failing = new Set() } = {}) => {
  const runs = [];
  return {
    runs,
    run(args, options) {
      runs.push(options.cwd);
      const records = histories.get(options.cwd) ?? [];
      queueMicrotask(() => { if (!failing.has(options.cwd)) options.onStdout(records.map((values) => gitRecord(values)).join('')); });
      return Promise.resolve(failing.has(options.cwd) ? { exitCode: 128, cancelled: false } : { exitCode: 0, cancelled: false });
    },
  };
};

const setup = (rootCount, options) => {
  const roots = Array.from({ length: rootCount }, (_, r) => ({ root: `/r${r}`, args: ['log'] }));
  const histories = new Map(roots.map(({ root }, r) => [root, history(r, 7 + r)]));
  const git = fakeGit(histories, options);
  const pagedCalls = [];
  const paged = async (root, skip, limit) => {
    pagedCalls.push([root, skip, limit]);
    return histories.get(root).slice(skip, skip + limit);
  };
  const multi = new MultiStream(git, roots, 'key', 60_000, paged);
  return { multi, git, histories: [...histories.values()], pagedCalls };
};

/** @covers REQ-TW-021 */
describe('UT-TW-021 — the multi-root Log\'s parked streams, merged', () => {
  it('gives the same pages as the paged route\'s merge, page after page', async () => {
    const { multi, histories } = setup(3);
    const whole = mergePages(histories, dateOf, { skip: 0, limit: 1000 });
    const pages = [];
    for (let skip = 0; skip < whole.length; skip += 4) {
      expect(multi.serves('key', skip)).toBe(true);
      pages.push(...(await multi.take(4, dateOf)).map((row) => row.record));
    }
    expect(pages).toEqual(whole);
    expect(multi.serves('key', 0)).toBe(false); // not a continuation
    expect(multi.serves('other', multi.emitted)).toBe(false); // another walk
    multi.dispose();
    expect(multi.serves('key', multi.emitted)).toBe(false);
  });

  it(`streams at most ${MAX_STREAMED_ROOTS} repositories and pages the rest, merged all the same`, async () => {
    const { multi, git, histories, pagedCalls } = setup(10);
    const rows = await multi.take(30, dateOf);
    expect(new Set(git.runs).size).toBe(MAX_STREAMED_ROOTS);
    expect(new Set(pagedCalls.map(([root]) => root))).toEqual(new Set(['/r8', '/r9']));
    expect(rows.map((row) => row.record)).toEqual(mergePages(histories, dateOf, { skip: 0, limit: 30 }));
    multi.dispose();
  });

  it('tops a dead stream up from --skip and pages that repository from then on, no row lost', async () => {
    const { multi, histories, pagedCalls } = setup(3, { failing: new Set(['/r1']) });
    const rows = [];
    for (let i = 0; i < 6; i += 1) rows.push(...(await multi.take(5, dateOf)).map((row) => row.record));
    expect(rows).toEqual(mergePages(histories, dateOf, { skip: 0, limit: 1000 }));
    expect(pagedCalls.every(([root]) => root === '/r1')).toBe(true);
    expect(pagedCalls[0]).toEqual(['/r1', 0, 5]);
    multi.dispose();
  });
});
