/**
 * What to do when the walk stops at the directory ceiling (REQ-GIT-039).
 *
 * **The ceiling was measured doing the wrong thing.** The stress pass drove discovery over a
 * 97 498-directory monorepo holding 61 repositories and found **34** of them: the walk spent
 * its 50 000-directory budget and stopped, and 27 repositories were simply not there. Making the walk *say* it had
 * stopped is the right answer to "the extension is silent" and not an answer to "half
 * my repositories are missing".
 *
 * Two things follow, and only one of them is arithmetic. The default moves to a number a
 * monorepo does not hit. And when a tree is bigger than whatever the number is, the user is
 * offered the raise **where it happens**, because a log line naming a setting is a log line
 * nobody reads.
 *
 * The decision lives here so every branch of it is testable without a filesystem, a workspace
 * or a walk — the same reason `commitGraphDecision` does.
 */

import type { DiscoveryResult } from './discovery';

interface CeilingOfferInputs {
  readonly result: Pick<DiscoveryResult, 'truncated' | 'bound' | 'directoriesVisited'>;
  /** The ceiling this walk ran under, which is the setting's current value. */
  readonly limit: number;
  /** Whether this workspace has already been offered the raise in this session. */
  readonly alreadyAsked: boolean;
}

type CeilingOffer =
  | { readonly kind: 'nothing' }
  /** Offer to raise the ceiling to `suggested`, which is what the action would write. */
  | { readonly kind: 'offer'; readonly suggested: number; readonly visited: number };

/**
 * Double it, and say so.
 *
 * The walk cannot know how much bigger the tree is — it stopped — so there is no honest
 * "correct" number to offer. Doubling covers the common case in one click and the uncommon one
 * in two, and each refusal is another summary saying the walk stopped again. An arbitrary
 * large number would look decisive and would be a guess wearing a suit.
 */
export function suggestedCeiling(limit: number): number {
  return Math.max(1, Math.floor(limit)) * 2;
}

/**
 * Whether to offer the raise.
 *
 * **Only for the ceiling, never for the depth bound.** They are different mistakes with
 * different fixes: a depth cut means the repositories are deeper than `maxDepth`, and raising
 * the directory budget would not find one of them. The summary names whichever bound tripped,
 * and this only acts on the one it can offer a fix for.
 *
 * **Once per session**, whichever way the user answered. A prompt that returns on every rescan
 * — and a rescan runs on every `.git` change — is a prompt answered by disabling discovery.
 */
export function ceilingOffer(inputs: CeilingOfferInputs): CeilingOffer {
  if (!inputs.result.truncated || inputs.result.bound !== 'ceiling') return { kind: 'nothing' };
  if (inputs.alreadyAsked) return { kind: 'nothing' };
  return {
    kind: 'offer',
    suggested: suggestedCeiling(inputs.limit),
    visited: inputs.result.directoriesVisited,
  };
}
