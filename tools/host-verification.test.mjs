/**
 * Verification as the hosting service reports it (REQ-LOG-119).
 *
 * @covers REQ-LOG-119
 *
 * Signature verification from the same hosting services Open on Remote uses, with the same
 * setting. git's own answer works offline and on a private repository with no account; this is
 * the other claim — the badge the host shows — and the two
 * are deliberately never merged.
 *
 * The measured costs shape it: GitHub carries a `verification` object on every
 * entry of list-commits, so a 1 000-row page is ~10 requests; GitLab answers only per commit,
 * so the same page is 1 000; Bitbucket Cloud has no documented per-commit verification API at
 * all. GitHub alone, therefore, and the rest say so rather than pretending.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  asksTheHost, hostSignatureOf, pendingHashes, retriable,
  MAX_REQUESTS_PER_PAGE, COMMITS_PER_REQUEST,
} from '../src/core/log/host-verification.ts';

const inputs = (over = {}) => ({
  setting: 'github', trusted: true, host: 'github', hasSession: true, ...over,
});

describe('UT-LOG-119 — whether to ask the host at all', () => {
  it('asks when every condition is met', () => {
    expect(asksTheHost(inputs())).toBe(true);
  });

  it('is off unless asked for, because this is the first network call this extension makes', () => {
    // Zero runtime dependencies and no other HTTP client in `src/`; every other byte goes
    // through the git binary on the user's own credentials.
    expect(asksTheHost(inputs({ setting: 'off' }))).toBe(false);
  });

  it('never asks from an untrusted workspace', () => {
    // REQ-ARC-041: a folder somebody else wrote does not get to make network calls as you.
    expect(asksTheHost(inputs({ trusted: false }))).toBe(false);
  });

  it('never asks without a credential already granted', () => {
    // REQ-SYN-002 forbids prompting. The call site passes `createIfNone: false`, and this is
    // the half that makes "no session" mean "do nothing" rather than "ask the user".
    expect(asksTheHost(inputs({ hasSession: false }))).toBe(false);
  });

  it('asks no host whose API cannot answer it', () => {
    // Measured: GitLab is one request per commit, Bitbucket Cloud has no documented endpoint,
    // Azure DevOps is unchecked — and a feature that promises what it cannot deliver for half
    // of the repositories is worse than one that says GitHub only.
    for (const host of ['gitlab', 'bitbucket', 'azure', null]) {
      expect(asksTheHost(inputs({ host })), String(host)).toBe(false);
    }
  });
});

describe('UT-LOG-119 — what a reply means', () => {
  it('reads the boolean as the answer', () => {
    expect(hostSignatureOf({ verified: true, reason: 'valid' })).toBe('verified');
    expect(hostSignatureOf({ verified: false, reason: 'unknown_key' })).toBe('unverified');
  });

  it('treats unsigned as nothing to say, not as a failed check', () => {
    // An unsigned commit is the ordinary state of most commits everywhere. Rendering that as
    // "the host did not verify this" would put a mark on nearly every row in most histories.
    expect(hostSignatureOf({ verified: false, reason: 'unsigned' })).toBe('unknown');
  });

  it('says unknown when there is no answer to read', () => {
    // A commit the host has not been asked about, does not know, or never replied for. The
    // control for the whole feature: nothing renders a claim from `unknown`.
    expect(hostSignatureOf(null)).toBe('unknown');
    expect(hostSignatureOf(undefined)).toBe('unknown');
    expect(hostSignatureOf({})).toBe('unknown');
    expect(hostSignatureOf({ verified: 'yes' })).toBe('unknown');
  });
});

describe('UT-LOG-119 — what a page is allowed to cost', () => {
  const hashes = (count, prefix = 'h') => Array.from({ length: count }, (_, at) => `${prefix}${at}`);

  it('asks only about what is not already known', () => {
    // The cache is per repository and survives paging, so scrolling back over answered rows
    // costs nothing.
    expect(pendingHashes(['a', 'b', 'c'], new Set(['b']))).toEqual(['a', 'c']);
  });

  it('asks about each hash once, however many rows carry it', () => {
    expect(pendingHashes(['a', 'a', 'b'], new Set())).toEqual(['a', 'b']);
  });

  it('cuts the page to the request budget rather than asking per row', () => {
    // The budget is REQ-LOG-119's own arithmetic: 100 commits per request, ten requests for a
    // 1 000-row page. Without it, a filtered log scattered through a history would quietly
    // become one request per row — the shape the requirement rejected GitLab for.
    const asked = pendingHashes(hashes(5_000), new Set());
    expect(asked).toHaveLength(MAX_REQUESTS_PER_PAGE * COMMITS_PER_REQUEST);
    expect(asked[0]).toBe('h0');
  });

  it('leaves the rows that did not fit unknown rather than dropping them', () => {
    // Not an error: `unknown` renders as nothing, and the next page covers them if the user
    // scrolls there.
    const asked = pendingHashes(hashes(150), new Set(), 1);
    expect(asked).toHaveLength(COMMITS_PER_REQUEST);
  });
});

describe('UT-LOG-119 — when a failure is worth trying again', () => {
  it('retries what a later attempt could answer', () => {
    expect(retriable(429)).toBe(true);
    expect(retriable(500)).toBe(true);
    expect(retriable(503)).toBe(true);
  });

  it('does not retry a condition that holds for every row on the page', () => {
    // Offline, unauthenticated, forbidden, or "this repository is not on that host": all of
    // them are true for the whole page, so retrying each row turns one wrong answer into a
    // thousand requests. REQ-LOG-119's acceptance says "no request is retried per row".
    expect(retriable(null)).toBe(false);
    expect(retriable(401)).toBe(false);
    expect(retriable(403)).toBe(false);
    expect(retriable(404)).toBe(false);
  });
});

/** @covers REQ-LOG-119 */
describe('UT-LOG-119 — one host, by name', () => {
  // A GitHub Enterprise branch that builds `https://${remote.hostname}/api/v3` for any
  // hostname would send the user's `repo`-scoped token there; `asksTheHost` says yes only for
  // github.com, so it would be dead code with a live hazard. The host is a constant; a remote
  // URL never chooses where a token goes.
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'log', 'host-verification.ts'), 'utf8');

  it('never derives the API host from the remote', () => {
    expect(source).not.toContain('/api/v3');
    expect(source).not.toMatch(/https:\/\/\$\{remote\.hostname\}/);
    expect(source).toContain("const API = 'https://api.github.com'");
  });
});
