/**
 * Verification as the *hosting service* reports it (REQ-LOG-119).
 *
 * **This is a different claim from `%G?`, and the difference is the whole point.** Git's
 * "verified" means *this machine trusts the signing key*; GitHub's means *the key is on the
 * account that pushed it, and GitHub checked*. They disagree often and in both directions: a
 * commit signed with a key you trust locally and never uploaded is `G` here and unverified
 * there; a commit signed by GitHub's own web editor is verified there and `U` or `E` on a
 * machine without GitHub's key. So the two answers are carried side by side and labelled,
 * never merged — a badge claiming the host verified something it did not is worse than no
 * badge at all.
 *
 * Everything in this file is the decision, not the request: which host can answer, whether to
 * ask at all, how many requests a page is allowed to cost, and what a reply means. The HTTP is
 * the adapter's, and there is no HTTP client in this project outside it.
 */

import type { Host } from '../history/remote-url';

/** What the user has said about asking the host (REQ-LOG-119's "off unless asked for"). */
export type HostVerificationSetting = 'off' | 'github';

/**
 * What a host says about one commit.
 *
 * `unknown` is not a failure: it is the honest state for a commit the host has not been asked
 * about yet, one it does not know, and one the answer never arrived for. Nothing renders a
 * claim from it.
 */
export type HostSignature = 'verified' | 'unverified' | 'unknown';

interface HostVerificationInputs {
  readonly setting: HostVerificationSetting;
  /** REQ-ARC-041: an untrusted workspace makes no network calls on the user's behalf. */
  readonly trusted: boolean;
  /** Derived from the remote URL by `detectHost`, so a self-hosted instance works. */
  readonly host: Host | null;
  /** Whether a credential is already held. REQ-SYN-002 forbids prompting for one. */
  readonly hasSession: boolean;
}

/**
 * Whether to ask the host at all.
 *
 * Four independent refusals, and each is a rule from somewhere else in the specification
 * rather than a preference: the setting (off by default, because this is the extension's first
 * network call ever), workspace trust, a host whose API can answer, and a credential the user
 * has already granted. The last is why this never prompts: `createIfNone: false` at the call
 * site, and a `false` here when there is nothing.
 */
export function asksTheHost(inputs: HostVerificationInputs): boolean {
  if (inputs.setting === 'off') return false;
  if (!inputs.trusted) return false;
  if (!inputs.hasSession) return false;
  return inputs.host === 'github';
}

/**
 * How GitHub's `verification` object maps onto the three states above.
 *
 * The API returns `{ verified, reason, signature, payload }`. `verified` is the answer and
 * `reason` is why — and `reason` is *not* collapsed into it here for one case: `unsigned`,
 * which is the ordinary state of most commits everywhere and deserves no mark at all rather
 * than a red one. Everything else that is not verified is `unverified`, which the UI renders as
 * "the host did not verify this", never as "the host says it is bad".
 *
 * Measured against the documented reason list (`expired_key`, `not_signing_key`,
 * `gpgverify_error`, `unsigned`, `unknown_signature_type`, `no_user`, `unverified_email`,
 * `bad_email`, `unknown_key`, `malformed_signature`, `invalid`, `valid`): only `valid` comes
 * back with `verified: true`, so the boolean is the answer and the reason is for the tooltip.
 */
export function hostSignatureOf(
  verification: { verified?: unknown; reason?: unknown } | null | undefined,
): HostSignature {
  if (!verification || typeof verification.verified !== 'boolean') return 'unknown';
  if (verification.verified) return 'verified';
  return verification.reason === 'unsigned' ? 'unknown' : 'unverified';
}

/**
 * How many list-commits requests one page of log may cost.
 *
 * GitHub returns up to 100 commits per request with the `verification` object on each, so ten
 * requests cover a 1 000-row page — the figure REQ-LOG-119 was written against. The cap is
 * here rather than in the loop because it is a *budget*, and a budget nobody can find is one
 * that grows: a filtered log can ask about rows scattered through a history, and without this
 * the "10 requests" in the requirement would quietly become one per row.
 */
export const MAX_REQUESTS_PER_PAGE = 10;
export const COMMITS_PER_REQUEST = 100;

/**
 * Which commits still need an answer, in the order they will be asked about.
 *
 * Already-known hashes are dropped — the cache is per repository and survives paging, so
 * scrolling back over rows already answered costs nothing — and the rest is cut to what the
 * budget allows. Returning *fewer* than asked is normal and not an error: the rows that did
 * not fit stay `unknown`, which renders as nothing, and the next page's request covers them if
 * the user scrolls there.
 */
export function pendingHashes(
  hashes: readonly string[],
  known: ReadonlySet<string>,
  maxRequests = MAX_REQUESTS_PER_PAGE,
): string[] {
  const pending: string[] = [];
  for (const hash of hashes) {
    if (known.has(hash)) continue;
    if (pending.includes(hash)) continue;
    pending.push(hash);
  }
  return pending.slice(0, maxRequests * COMMITS_PER_REQUEST);
}

/**
 * Whether a failed reply is worth trying again for this repository, this session.
 *
 * **Never per row.** REQ-LOG-119's acceptance says so in those words, and the reason is the
 * shape of the failure: offline, unauthenticated, rate-limited and "this repository is not on
 * that host" are all conditions that hold for every row on the page, so retrying each one
 * turns one wrong answer into a thousand requests. A `429` or a `5xx` is the only kind worth a
 * later attempt, and even then only when the page is asked for again.
 */
export function retriable(status: number | null): boolean {
  if (status === null) return false; // A network error: offline, or DNS. Not this page's problem.
  return status === 429 || status >= 500;
}
