/**
 * What a comparison command was invoked on, and what it should therefore compare
 * (REQ-DIF-040, REQ-DIF-041).
 *
 * The defect these two requirements record is one line repeated eight times:
 *
 *     const target = activeFile(context, node);
 *     if (!target) return;
 *
 * Every comparison command resolved its file through a *changes-tree node or the active text
 * editor*. Invoked from the log — which passes `(hash, path)`, two strings — neither matched,
 * so the resolver fell through to whatever editor happened to be focused, and with no editor
 * open the command returned having done nothing at all. That is the whole of the report:
 * *"right klicking on a git log and compare with local does nothing"*.
 *
 * Both halves of the fix are decisions about arguments, so both live here where a test can
 * reach them: which invocation shape the arguments are, and what the left side of the
 * comparison is once that is known.
 */

import { HEAD, type Revision } from './revision';
import { containedPath } from '../git/containment';
import type { Message } from '../l10n/message';
import { HASH_LIKE } from '../git/object-id';

/** A 7-to-64 character hex string (REQ-GIT-050: a sha256 id is 64), which is what the log and the history view send. */
const HASH = HASH_LIKE;

/**
 * The shape a comparison command was invoked in.
 *
 * `revision` is the log and the history view: a commit and a path within it. `node` is a
 * changes-tree row or a URI, which only the adapter can resolve to a repository. `none` is
 * the case REQ-DIF-041 exists for — the command must say so rather than return.
 */
export type Invocation =
  | { readonly kind: 'revision'; readonly hash: string; readonly path: string }
  /** A commit and no file: the log's *commit* menu (REQ-DIF-042). */
  | { readonly kind: 'commit'; readonly hash: string }
  /** Two commits: `Compare Versions` over a two-row selection (REQ-DIF-042). */
  | { readonly kind: 'commits'; readonly left: string; readonly right: string }
  | { readonly kind: 'node'; readonly node: unknown }
  | { readonly kind: 'none' };

/**
 * Classify a command's arguments.
 *
 * The pair is checked before the single argument, and deliberately: a tree node arrives alone,
 * so anything with a second string argument came from a surface that knows which commit it is
 * talking about. A first argument that merely *looks* like a hash without a path is not enough
 * — half the surfaces pass a hash alone to mean "this commit", with no file in hand.
 */
export function invocationOf(first?: unknown, second?: unknown): Invocation {
  if (typeof first === 'string' && HASH.test(first)) {
    // Two hashes are two commits, not a commit and a file. A path of 7-to-40 pure hex
    // characters would be read as a revision here, and that ambiguity is inherent — the log
    // sends positional arguments — but a file named `a1b2c3d` with no extension is a great
    // deal rarer than `Compare Versions` over two rows, which is the case this serves.
    if (typeof second === 'string' && HASH.test(second)) {
      return { kind: 'commits', left: first, right: second };
    }
    if (typeof second === 'string' && second !== '') {
      // The path becomes `Uri.file(root/path)` for the working side, and the Log
      // webview forwards its `fileAction` path here unchecked, so one that leaves the
      // repository is no target at all — which REQ-DIF-041 answers with a message.
      const path = containedPath(second);
      return path ? { kind: 'revision', hash: first, path } : { kind: 'none' };
    }
    // A commit with no file. Not `none`: REQ-DIF-042 says this opens the *multi-file* review
    // window for everything that commit touched, which is what the report asked for —
    // *"a diff window […] with the files affected in an explorer in that window"*.
    return { kind: 'commit', hash: first };
  }
  if (first === undefined || first === null) return { kind: 'none' };
  if (typeof first === 'string') return { kind: 'none' };
  return { kind: 'node', node: first };
}

/** Whether an invocation names a whole commit rather than one file in it (REQ-DIF-042). */
export function isWholeCommit(invocation: Invocation): boolean {
  return invocation.kind === 'commit' || invocation.kind === 'commits';
}

/**
 * Comparisons whose left side is *the revision in hand*, and how far back it reaches.
 *
 * `compareWithLocal` means "this version against my working tree"; from the log, "this
 * version" is the commit that was right-clicked, not `HEAD`. `compareBeforeWithLocal` means
 * the one before it. Everything else names its own left side — `compareWithLatest` is HEAD by
 * definition, whoever asks — and is absent here on purpose.
 */
export const REVISION_RELATIVE: Readonly<Record<string, number>> = {
  compareWithLocal: 0,
  compareBeforeWithLocal: 1,
};

/**
 * The left side of a comparison, given where it was invoked from.
 *
 * Falls back to the command's own default, which is what a changes-tree invocation has always
 * used and still means the right thing there: a file in the changes view is a working-tree
 * file, and "before" is the commit before HEAD.
 */
export function leftSideFor(command: string, invocation: Invocation, fallback: Revision): Revision {
  // **Before the command's own default**, because two commits name both sides themselves.
  // Below the `undefined` return it would be unreachable for every command outside
  // `REVISION_RELATIVE` — including `Compare Versions`, the one command a two-commit invocation
  // exists for, which would then compare HEAD against the right side.
  if (invocation.kind === 'commits') return { kind: 'commit', rev: invocation.left };
  const back = REVISION_RELATIVE[command];
  if (back === undefined) return fallback;
  const hash = invocation.kind === 'revision' ? invocation.hash
    : invocation.kind === 'commit' ? invocation.hash
      : null;
  if (hash === null) return fallback;
  return { kind: 'commit', rev: back === 0 ? hash : `${hash}~${back}` };
}

/** The default left side for the two revision-relative commands, away from a commit. */
export const DEFAULT_LEFT: Readonly<Record<string, Revision>> = {
  compareWithLocal: HEAD,
  compareBeforeWithLocal: { kind: 'commit', rev: 'HEAD~1' },
};

/**
 * What to say when a command cannot tell what to act on (REQ-DIF-041).
 *
 * Names the thing it wanted and the places it looked, because the user's next move depends on
 * which of them they can do. A bare "nothing selected" leaves them guessing whether the
 * feature is broken — which is precisely what the three reports of *"does nothing"* were.
 *
 * A pattern and its argument rather than a sentence (REQ-A11Y-020): the command's title is
 * substituted by the adapter, so a translator receives the whole sentence with a placeholder
 * in it rather than a fragment to guess the shape of.
 */
export function missingTargetMessage(title: string): Message {
  return {
    message: '{0} needs a file. Select one in the Changes view or the log, or open it in the editor.',
    args: [title],
  };
}
