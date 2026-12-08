/**
 * Stable or pre-release, decided from the version alone (REQ-PKG-025).
 *
 * **The Marketplace does not accept semver pre-release tags.** `1.1.0-beta.1` is not a
 * version it will publish, so the usual way of saying "this is a preview" is unavailable
 * and the requirement states the convention used instead: an **even minor is stable, an
 * odd minor is pre-release**. That is arithmetic on the version and nothing else — no tag
 * suffix, no branch name, no workflow input that can disagree with the number users see.
 *
 * Pure, and separate from `check-channel.mjs`, so `UT-PKG-025` can put versions through it
 * without running a workflow.
 */

/** @returns {{ version: string, minor: number, prerelease: boolean }} */
export function channelFor(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!match) {
    // Not a shape this convention can read. Refused rather than guessed: defaulting to
    // "stable" would publish a preview to everyone, and defaulting to "pre-release" would
    // hide a stable release, so neither default is safe enough to pick silently.
    throw new Error(`version "${version}" is not <major>.<minor>.<patch>, which REQ-PKG-025's `
      + 'even/odd minor convention is stated against');
  }
  const minor = Number.parseInt(match[2], 10);
  return { version: match[0], minor, prerelease: minor % 2 === 1 };
}
