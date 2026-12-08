/**
 * The commit-graph is offered, never assumed (REQ-PERF-011).
 *
 * @covers REQ-PERF-011
 */

import { describe, it, expect } from 'vitest';
import { settingProperties } from './manifest.mjs';
import { readFileSync } from 'node:fs';
import {
  commitGraphDecision, writeCommitGraphArgs, COMMIT_GRAPH_PATHS, SLOW_PAGE_MS,
} from '../src/core/log/commit-graph.ts';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/** A repository that would benefit: trusted, no graph, never asked, and a slow page. */
const SLOW = {
  setting: 'ask', pageMs: SLOW_PAGE_MS + 1, trusted: true,
  hasCommitGraph: false, alreadyAsked: false,
};

describe('UT-PERF-011 — when a commit-graph is offered', () => {
  it('offers once the page is slower than five seconds', () => {
    expect(commitGraphDecision(SLOW)).toBe('offer');
  });

  it('stays quiet for a log that is already fast', () => {
    // A repository whose log is instant has nothing to gain from the cache, and a prompt it
    // does not need is a prompt the user learns to dismiss.
    expect(commitGraphDecision({ ...SLOW, pageMs: SLOW_PAGE_MS })).toBe('nothing');
    expect(commitGraphDecision({ ...SLOW, pageMs: 200 })).toBe('nothing');
  });

  it('asks once per repository, whichever way it was answered', () => {
    expect(commitGraphDecision({ ...SLOW, alreadyAsked: true })).toBe('nothing');
  });

  it('never writes to an untrusted workspace, whatever the setting says', () => {
    // REQ-ARC-041, and unconditional: the setting is one the workspace itself can carry, so
    // `on` in an untrusted workspace is the repository asking to be written to.
    expect(commitGraphDecision({ ...SLOW, trusted: false })).toBe('nothing');
    expect(commitGraphDecision({ ...SLOW, trusted: false, setting: 'on' })).toBe('nothing');
  });

  it('says nothing about a repository that already has one', () => {
    expect(commitGraphDecision({ ...SLOW, hasCommitGraph: true })).toBe('nothing');
    expect(commitGraphDecision({ ...SLOW, hasCommitGraph: true, setting: 'on' })).toBe('nothing');
  });

  it('honours the two settings that are not "ask"', () => {
    expect(commitGraphDecision({ ...SLOW, setting: 'off' })).toBe('nothing');
    // `off` means never, including on a page slow enough to hurt.
    expect(commitGraphDecision({ ...SLOW, setting: 'off', pageMs: 60_000 })).toBe('nothing');
    // `on` does not wait for slowness: the user has said to keep one.
    expect(commitGraphDecision({ ...SLOW, setting: 'on', pageMs: 1 })).toBe('write');
    expect(commitGraphDecision({ ...SLOW, setting: 'on', alreadyAsked: true })).toBe('write');
  });

  it('writes a graph over everything the refs reach, with the changed-path filters', () => {
    // `--reachable`, because that is what a log walks. Nothing enables it afterwards:
    // `core.commitGraph` has defaulted to true since git 2.24, below this project's floor.
    //
    // `--changed-paths` is what makes REQ-PERF-007 rather than merely approaching it. Blame
    // is a path-limited walk, and measured on the 250 000-commit reference repository the
    // Bloom filters take `git blame --porcelain` of a 5 000-line file from 1 601 ms to
    // 558 ms — against 2 436 ms with no graph at all. Dropping the flag would leave that
    // budget failing two runs in three, which is how it was found.
    expect(writeCommitGraphArgs()).toEqual(
      ['commit-graph', 'write', '--reachable', '--changed-paths']);
    expect(COMMIT_GRAPH_PATHS).toEqual(['objects/info/commit-graph', 'objects/info/commit-graphs/commit-graph-chain']);
  });

  it('is governed by a setting the manifest declares, defaulting to ask', () => {
    // REQ-SET-010's contract: a setting the code reads and the manifest does not declare is
    // one no user can find.
    const setting = settingProperties(manifest)['gongjubao.log.commitGraph'];
    expect(setting, 'gongjubao.log.commitGraph is not in the manifest').toBeDefined();
    expect(setting.enum).toEqual(['off', 'ask', 'on']);
    expect(setting.default).toBe('ask');
  });
});
