/**
 * The git version gates and the security advice — UT-GIT-087.
 *
 * Tier 1, pure: `version.ts` parses and compares, and spawns nothing.
 */
import { describe, it, expect } from 'vitest';
import { atLeast, parseVersion, GIT_SECURITY_RELEASES, missingSecurityRelease, gitSecurityAdvice } from '../src/core/git/version.ts';

const v = (text) => parseVersion(`git version ${text}`);

/** @covers REQ-GIT-087 */
describe('UT-GIT-087 — a git older than its line\'s security release is named, once', () => {
  it('compares the patch number when the minor is the same', () => {
    // It used to stop at the minor: 2.50.1 was "at least 2.50.2".
    expect(atLeast(v('2.50.1'), { major: 2, minor: 50, patch: 2 })).toBe(false);
    expect(atLeast(v('2.50.2'), { major: 2, minor: 50, patch: 2 })).toBe(true);
    expect(atLeast(v('2.51.0'), { major: 2, minor: 50, patch: 2 })).toBe(true);
    // A gate without a patch is the same as before: any patch of that minor.
    expect(atLeast(v('2.45.0'), { major: 2, minor: 45 })).toBe(true);
    expect(atLeast(v('2.44.9'), { major: 2, minor: 45 })).toBe(false);
    expect(atLeast(null, { major: 2, minor: 25 })).toBe(false);
  });

  it('holds one release per line, from 2.50.2 to 2.56.1, oldest first', () => {
    expect(GIT_SECURITY_RELEASES.map((r) => `${r.major}.${r.minor}.${r.patch}`))
      .toEqual(['2.50.2', '2.51.3', '2.52.1', '2.53.1', '2.54.1', '2.55.1', '2.56.1']);
  });

  it('names the release of its own line for a git below it', () => {
    expect(missingSecurityRelease(v('2.53.0'))).toEqual({ major: 2, minor: 53, patch: 1 });
    expect(missingSecurityRelease(v('2.56.0'))).toEqual({ major: 2, minor: 56, patch: 1 });
    expect(missingSecurityRelease(v('2.50.1.windows.1'))).toEqual({ major: 2, minor: 50, patch: 2 });
  });

  it('counts every line below 2.50 as unpatched, and names the newest release', () => {
    expect(missingSecurityRelease(v('2.25.0'))).toEqual({ major: 2, minor: 56, patch: 1 });
    expect(missingSecurityRelease(v('2.49.9 (Apple Git-160)'))).toEqual({ major: 2, minor: 56, patch: 1 });
  });

  it('says nothing for a patched git, a newer line, or a version it cannot read', () => {
    expect(missingSecurityRelease(v('2.53.1'))).toBe(null);
    expect(missingSecurityRelease(v('2.56.1'))).toBe(null);
    expect(missingSecurityRelease(v('2.57.0'))).toBe(null);
    expect(missingSecurityRelease(v('3.0.0'))).toBe(null);
    expect(missingSecurityRelease(null)).toBe(null);
  });
});

/** @covers REQ-GIT-087 */
describe('UT-GIT-087 — the advice says the fix may be backported', () => {
  it('names the version, then its line\'s release and the newest, each "or later"', () => {
    // A list of every line's release read as "any of these or later", which 2.50.2 is not for a 2.53 git.
    const advice = gitSecurityAdvice(v('2.53.0'));
    expect(advice.args).toEqual(['2.53.0', '2.53.1', '2.56.1']);
    expect(advice.message).toMatch(/Recommended: \{1\} or later, or \{2\} or later\./);
    expect(advice.message).toMatch(/backport/);
  });

  it('names the release once when the line\'s own is the newest', () => {
    const advice = gitSecurityAdvice(v('2.56.0'));
    expect(advice.args).toEqual(['2.56.0', '2.56.1']);
    expect(advice.message).toMatch(/Recommended: \{1\} or later\./);
  });

  it('says a line below 2.50 got no security release', () => {
    const advice = gitSecurityAdvice(v('2.39.5'));
    expect(advice.args).toEqual(['2.39.5', '2.56.1']);
    expect(advice.message).toMatch(/Recommended: \{1\} or later\./);
    expect(advice.message).toMatch(/no security release/);
    expect(advice.message).toMatch(/backport/);
  });

  it('says nothing for a patched git', () => {
    expect(gitSecurityAdvice(v('2.56.1'))).toBe(null);
  });
});
