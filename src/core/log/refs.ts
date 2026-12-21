/**
 * Ref chips (REQ-LOG-003, REQ-LOG-004, REQ-LOG-005, REQ-LOG-006).
 *
 * Parsed from `git log --format=%D --decorate=full`, which is the only spelling that can
 * be told apart reliably. Measured against git 2.55:
 *
 *   short: `HEAD -> main, tag: v1, origin/main`
 *   full:  `HEAD -> refs/heads/main, tag: refs/tags/v1, refs/remotes/origin/main`
 *
 * The short form renders a local branch `main` and a remote branch `origin/main` as bare
 * names with nothing to distinguish them — a remote branch literally named `origin/main`
 * would be indistinguishable from a local one called the same thing. The full form always
 * carries `refs/heads/`, `refs/remotes/` or `refs/tags/`, so the kind is read rather than
 * guessed.
 *
 * The separator is `, `, and that is safe rather than lucky: `git check-ref-format`
 * forbids ASCII space in a ref name, so no name can contain the separator.
 */

import type { Ref, RefKind } from './protocol';

const HEAD_ARROW = 'HEAD -> ';
const TAG_PREFIX = 'tag: ';

/**
 * The non-colour cue REQ-LOG-003 requires.
 *
 * The requirement is explicit that colour alone is not enough: the four kinds must stay
 * distinguishable in High Contrast and with colour-vision deficiency. So each chip
 * carries a prefix glyph *and* a spoken label, and the renderer draws both — the glyph
 * for sighted users at a glance, the label for a screen reader.
 */
export const REF_CUE: Readonly<Record<RefKind, { readonly glyph: string; readonly label: string }>> = {
  head: { glyph: '▶', label: 'current branch' },
  localBranch: { glyph: '⎇', label: 'local branch' },
  remoteBranch: { glyph: '☁', label: 'remote branch' },
  tag: { glyph: '◇', label: 'tag' },
};

/** The ref that names the newest stash, and its name on a chip. */
export const STASH_REF = 'refs/stash';

/**
 * Parse one commit's decoration.
 *
 * Order is git's, which puts the current branch first — worth keeping, because REQ-LOG-004
 * collapses to "the first chip plus an overflow", and the first chip should be the one the
 * user most likely wants.
 */
export function parseDecoration(decoration: string): Ref[] {
  const refs: Ref[] = [];
  for (const raw of decoration.split(', ')) {
    const entry = raw.trim();
    if (entry === '') continue;

    // A detached HEAD decorates as a bare `HEAD` with no arrow and no branch behind it.
    if (entry === 'HEAD') {
      refs.push({ kind: 'head', name: 'HEAD' });
      continue;
    }
    if (entry.startsWith(HEAD_ARROW)) {
      refs.push({ kind: 'head', name: shorten(entry.slice(HEAD_ARROW.length)) });
      continue;
    }
    if (entry.startsWith(TAG_PREFIX)) {
      refs.push({ kind: 'tag', name: shorten(entry.slice(TAG_PREFIX.length)) });
      continue;
    }
    if (entry.startsWith('refs/remotes/')) {
      refs.push({ kind: 'remoteBranch', name: entry.slice('refs/remotes/'.length) });
      continue;
    }
    if (entry.startsWith('refs/heads/')) {
      refs.push({ kind: 'localBranch', name: entry.slice('refs/heads/'.length) });
      continue;
    }
    if (entry.startsWith('refs/tags/')) {
      refs.push({ kind: 'tag', name: entry.slice('refs/tags/'.length) });
      continue;
    }
    // Anything else is a ref namespace we do not model — `refs/stash`, `refs/notes/*`,
    // a bisect marker. Named rather than dropped: a chip saying what it is beats a chip
    // that silently is not there.
    refs.push({ kind: 'localBranch', name: shorten(entry) });
  }
  return refs;
}

/** `refs/heads/x` → `x`, and anything unrecognised through unchanged. */
function shorten(refName: string): string {
  for (const prefix of ['refs/heads/', 'refs/remotes/', 'refs/tags/']) {
    if (refName.startsWith(prefix)) return refName.slice(prefix.length);
  }
  return refName;
}

/** REQ-LOG-006: the tag chips are hidden entirely when the toggle is off. */
export function withTagsHidden(refs: readonly Ref[], showTagNames: boolean): Ref[] {
  return showTagNames ? [...refs] : refs.filter((ref) => ref.kind !== 'tag');
}

interface CompactRefs {
  readonly shown: readonly Ref[];
  /** How many chips the overflow affordance stands for. Zero means there is none. */
  readonly overflow: number;
}

/**
 * REQ-LOG-004: collapse to the first chip plus an affordance revealing the rest.
 *
 * A commit at a release point can carry a dozen refs, and the subject is what the row is
 * for. One chip and a count keeps the row readable without hiding that there is more.
 */
export function compactRefs(refs: readonly Ref[], compact: boolean): CompactRefs {
  if (!compact || refs.length <= 1) return { shown: [...refs], overflow: 0 };
  return { shown: refs.slice(0, 1), overflow: refs.length - 1 };
}

