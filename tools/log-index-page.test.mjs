/**
 * The index answers a filtered view without a walk (REQ-PERF-006).
 *
 * @covers REQ-PERF-006
 */

import { describe, it, expect } from 'vitest';
import { hashPageArgs, pageOfHashes } from '../src/core/log/order.ts';
import { indexAnswers, queryIndex } from '../src/core/log/commit-index.ts';

const QUERY = {
  order: 'date', firstParentOnly: false, noMerges: false, limit: 500, skip: 0,
};
const FILTERS = {
  branches: [], excluded: [], users: [], since: null, until: null, paths: [],
  text: 'fix', regex: false, matchCase: false,
};

describe('UT-PERF-006 — a filtered page comes out of the index', () => {
  it('takes the window out of the resolved list', () => {
    const hashes = ['a', 'b', 'c', 'd', 'e'];
    expect(pageOfHashes(hashes, { skip: 0, limit: 2 })).toEqual(['a', 'b']);
    expect(pageOfHashes(hashes, { skip: 3, limit: 2 })).toEqual(['d', 'e']);
    expect(pageOfHashes(hashes, { skip: 9, limit: 2 })).toEqual([]);
  });

  it('asks git for exactly those commits and walks nothing', () => {
    // `--no-walk` is the whole point: the set is already decided, and a walk would re-derive
    // it at the cost the index exists to avoid.
    const args = hashPageArgs(QUERY, ['aaa', 'bbb']);
    expect(args).toContain('--no-walk=unsorted');
    expect(args.slice(-2)).toEqual(['aaa', 'bbb']);
    expect(args).not.toContain('--grep');
    expect(args).not.toContain('--max-count=500');
  });

  it('puts the hashes after the option terminator', () => {
    // A hash cannot begin with `-`, but this list is assembled from stored records and the
    // terminator costs nothing — the same discipline every other argument list here uses.
    const args = hashPageArgs(QUERY, ['aaa']);
    expect(args.indexOf('aaa')).toBe(args.indexOf('--end-of-options') + 1);
  });

  it('keeps --no-merges, which changes which commits are shown', () => {
    // The other flags are ordering, and ordering is already decided by the list. `--no-merges`
    // is a filter, so dropping it would show commits the user asked not to see.
    expect(hashPageArgs({ ...QUERY, noMerges: true }, ['aaa'])).toContain('--no-merges');
    expect(hashPageArgs(QUERY, ['aaa'])).not.toContain('--no-merges');
  });

  it('only answers when the index can answer exactly', () => {
    // REQ-LOG-102: the index costs speed and never accuracy. A date bound or a ref filter is
    // outside what it records, and `null` sends the caller to git — which is slower and right.
    expect(indexAnswers(FILTERS)).toBe(true);
    expect(indexAnswers({ ...FILTERS, since: '2026-01-01' })).toBe(false);
    expect(indexAnswers({ ...FILTERS, branches: ['main'] })).toBe(false);
    expect(indexAnswers({ ...FILTERS, excluded: ['old'] })).toBe(false);
  });

  it('matches the way git does, so the fast path shows the same commits', () => {
    const records = [
      { hash: 'a', message: 'Fix the parser', author: 'x', email: 'x@y', date: '', paths: [] },
      { hash: 'b', message: 'Add a feature', author: 'x', email: 'x@y', date: '', paths: [] },
    ];
    expect(queryIndex(records, FILTERS)).toEqual(['a']);
    expect(queryIndex(records, { ...FILTERS, matchCase: true })).toEqual([]);
  });
});
