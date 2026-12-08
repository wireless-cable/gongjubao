/** The git version and the gates on it, with no Node import, so the webview's bundle can take it too. */

import { message, type Message } from '../l10n/message';

export interface GitVersion {
  major: number;
  minor: number;
  patch: number;
}

/** Parse `git version 2.55.0` and the vendor-suffixed forms Apple and Windows ship. */
export function parseVersion(output: string): GitVersion | null {
  const match = output.match(/(\d+)\.(\d+)(?:\.(\d+))?/);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3] ?? 0),
  };
}

/** Whether `version` is `since` or later; an unknown version is not. A `since` without a patch takes any patch of its minor. */
export function atLeast(version: GitVersion | null, since: { readonly major: number; readonly minor: number; readonly patch?: number }): boolean {
  if (!version) return false;
  if (version.major !== since.major) return version.major > since.major;
  if (version.minor !== since.minor) return version.minor > since.minor;
  return version.patch >= (since.patch ?? 0);
}

/**
 * REQ-GIT-087: the latest git security release of each line, oldest
 * first. Git's security release of November 2026 (tags v2.50.2 to v2.56.1) fixed every line from 2.50 on; a
 * line below 2.50 got no release and counts as unpatched. The only list of these versions: the README names
 * the same ones. Add a line, or raise a patch, with each git security release.
 */
export const GIT_SECURITY_RELEASES: readonly GitVersion[] = [
  { major: 2, minor: 50, patch: 2 },
  { major: 2, minor: 51, patch: 3 },
  { major: 2, minor: 52, patch: 1 },
  { major: 2, minor: 53, patch: 1 },
  { major: 2, minor: 54, patch: 1 },
  { major: 2, minor: 55, patch: 1 },
  { major: 2, minor: 56, patch: 1 },
];

/**
 * The security release `version` lacks: its own line's, or the newest one for a line below the table. Null
 * for a patched git, a line newer than the table, and a version that could not be read.
 */
export function missingSecurityRelease(version: GitVersion | null): GitVersion | null {
  if (!version) return null;
  const line = GIT_SECURITY_RELEASES.find((release) => release.major === version.major && release.minor === version.minor);
  if (line) return atLeast(version, line) ? null : line;
  return atLeast(version, GIT_SECURITY_RELEASES[0]!) ? null : GIT_SECURITY_RELEASES[GIT_SECURITY_RELEASES.length - 1]!;
}

const shown = (version: GitVersion): string => `${version.major}.${version.minor}.${version.patch}`;

/**
 * REQ-GIT-087: the advice at activation, or null. Advice only: distributions backport security
 * fixes without changing the version number, so the version alone cannot prove a git unpatched.
 */
export function gitSecurityAdvice(version: GitVersion | null): Message | null {
  const release = missingSecurityRelease(version);
  if (!version || !release) return null;
  const newest = GIT_SECURITY_RELEASES[GIT_SECURITY_RELEASES.length - 1]!;
  if (version.major !== release.major || version.minor !== release.minor) {
    return message('Git {0} is from a line that got no security release. Recommended: {1} or later. Your distribution may have backported the fixes to {0}; if it has not, update git.', shown(version), shown(newest));
  }
  return release === newest
    ? message('Git {0} is older than {1}, the security release of its line. Recommended: {1} or later. Your distribution may have backported the fixes to {0}; if it has not, update git.', shown(version), shown(release))
    : message('Git {0} is older than {1}, the security release of its line. Recommended: {1} or later, or {2} or later. Your distribution may have backported the fixes to {0}; if it has not, update git.', shown(version), shown(release), shown(newest));
}
