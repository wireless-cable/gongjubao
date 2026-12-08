/**
 * The scroll-synchronised blame pane (REQ-BLM-025).
 *
 * The one thing in a two-way scroll sync that can actually be wrong is *when not to follow*,
 * so that is what lives here. Everything else the pane does — open a document beside the
 * file, colour its lines, close it again — is editor plumbing with no decision in it.
 */

/**
 * Where the follower should scroll to, or `null` when it should stay put.
 *
 * **Both editors follow each other, and that is a loop unless something stops it.** The
 * follower reveals a line, which fires `onDidChangeTextEditorVisibleRanges` for the
 * follower, which pushes the leader back. The stop is that a pane already showing the
 * leader's top line has nothing to do, so the echo dies on arrival instead of bouncing.
 *
 * The tolerance is what makes that hold when `revealRange` lands a line off. `AtTop` is
 * exact for a line that can be at the top, and the last screenful of a document cannot:
 * revealing line 9 990 of 10 000 leaves the top wherever the end of the document allows. A
 * strict equality test there is two editors disagreeing by one line forever, each one
 * correcting the other.
 *
 * The cost is stated rather than hidden: a scroll of a single line is not followed. One line
 * is also the smallest scroll a user can make by accident, and the next one lands.
 */
export function scrollTarget(leaderTop: number, followerTop: number, tolerance = 1): number | null {
  return Math.abs(leaderTop - followerTop) <= tolerance ? null : leaderTop;
}

/**
 * The pane's text, one line per line of the file (REQ-BLM-025).
 *
 * Line *n* of the pane is line *n* of the file, and nothing else keeps them aligned — the
 * two editors are scrolled to the same top line, so a pane one line short would misattribute
 * everything below the gap. The caller has already been through `lineCountMismatch`, which
 * is what guarantees one entry per line; this is where that guarantee is spent.
 */
export function paneContent(texts: readonly string[]): string {
  return texts.join('\n');
}
