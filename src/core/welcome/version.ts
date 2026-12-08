/**
 * When the welcome page opens again after an update (REQ-SET-041).
 *
 * After every version change: a major, a minor, a patch or a pre-release, and a downgrade too. Nothing recorded
 * (before the rule existed) does not open it: the caller records the version and the next change opens the page.
 * Whether the user lets an update open it at all is the page's own checkbox (REQ-SET-042), not this.
 */
export function welcomeAfterUpdate(last: string | undefined, current: string): boolean {
  return last !== undefined && last !== current;
}
