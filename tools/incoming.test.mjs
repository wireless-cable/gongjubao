/**
 * Incoming commits — UT-LOG-122.
 *
 * @covers REQ-LOG-122
 */

import { describe, it, expect } from 'vitest';
import { parseUpstreams, incomingArgs, upstreamName, upstreamsFor, UPSTREAMS_ARGS } from '../src/core/log/incoming.ts';
import { rowLabel } from '../src/core/a11y/announce.ts';

describe('UT-LOG-122 — incoming commits, per branch, by name', () => {
  const tracking = parseUpstreams(
    'refs/heads/main\0refs/remotes/origin/main\0[behind 2]\nrefs/heads/topic\0\0\nrefs/heads/dev\0refs/heads/main\0[ahead 1]\n');

  it('keeps the branches with an upstream, and only those', () => {
    expect(UPSTREAMS_ARGS).toContain('refs/heads');
    expect(tracking).toEqual([
      { branch: 'refs/heads/main', upstream: 'refs/remotes/origin/main', behind: true },
      { branch: 'refs/heads/dev', upstream: 'refs/heads/main', behind: false },
    ]);
  });

  it('asks for what the upstream has and the branch has not, bounded', () => {
    expect(incomingArgs(tracking[0])).toEqual(['rev-list', '--max-count=1000', '--end-of-options', 'refs/remotes/origin/main', '^refs/heads/main', '--']);
  });

  it('takes no upstream that is not a ref: a fetch refspec can make it an option that empties a file', () => {
    expect(parseUpstreams('refs/heads/main\0--output=notes\0[behind 1]\n')).toEqual([]);
  });

  it('names the upstream the way the row does', () => {
    expect(upstreamName('refs/remotes/origin/main')).toBe('origin/main');
    expect(upstreamName('refs/heads/main')).toBe('main');
  });

  it('adds a filtered branch\'s upstream to a filtered Log, once', () => {
    expect(upstreamsFor(['refs/heads/main'], tracking)).toEqual(['refs/remotes/origin/main']);
    expect(upstreamsFor(['refs/heads/main', 'refs/remotes/origin/main'], tracking)).toEqual([]);
    expect(upstreamsFor(['refs/heads/topic'], tracking)).toEqual([]);
  });

  it('says incoming in the row\'s accessible name, so it is not carried by the circle alone', () => {
    expect(rowLabel({ subject: 'Fix', author: 'A', date: 'today', hash: '1a2b3c4d', refs: [], incoming: 'incoming from origin/main' }))
      .toBe('Fix, by A, today, commit 1a2b3c4d, incoming from origin/main');
  });
});
