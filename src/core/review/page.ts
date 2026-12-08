/**
 * What the review page draws of a plan, decided outside the page so it can be tested without a DOM:
 * the command line's colours (REQ-RVW-023) and the files as a list that folds (REQ-RVW-024).
 */
import { HEAD, WORKING, type Revision } from '../diff/revision';

/** REQ-RVW-023: what a run of a command word is, for its colour. */
export type TokenKind = 'executable' | 'option' | 'value' | 'path';
export interface Token { readonly text: string; readonly kind: TokenKind }

/**
 * Each word's runs, in order; a word's runs joined are the word itself, so the characters drawn (and the
 * copied text, which the host builds from the plan) do not change. The executable and its subcommand,
 * options (`--name=` apart from its value), values, and everything after a bare `--` as paths.
 */
export function commandTokens(words: readonly string[]): Token[][] {
  let paths = false;
  return words.map((word, index) => {
    if (paths) return [{ text: word, kind: 'path' }];
    if (index === 0 || (index === 1 && !word.startsWith('-'))) return [{ text: word, kind: 'executable' }];
    if (word === '--') {
      paths = true;
      return [{ text: word, kind: 'option' }];
    }
    if (word.length > 1 && word.startsWith('-')) {
      const equals = word.indexOf('=');
      return equals < 0 || equals === word.length - 1
        ? [{ text: word, kind: 'option' }]
        : [{ text: word.slice(0, equals + 1), kind: 'option' }, { text: word.slice(equals + 1), kind: 'value' }];
    }
    return [{ text: word, kind: 'value' }];
  });
}

/** REQ-RVW-024: a list of more files than this starts folded behind its count. */
export const FILES_OPEN_UP_TO = 5;

/** A file row: the name, then its folder (empty at the root). */
export function fileRow(path: string): { readonly name: string; readonly dir: string } {
  const at = path.lastIndexOf('/');
  return { name: path.slice(at + 1), dir: at < 0 ? '' : path.slice(0, at) };
}

/**
 * REQ-RVW-024: the two sides a file row opens. A rewrite's file changed in its commit, so the row shows
 * that change (its parent, or the empty tree for a root commit, against the commit); any other plan's file
 * against HEAD.
 */
export function fileDiffSides(change: { readonly left: string; readonly right: string } | undefined): { readonly left: Revision; readonly right: Revision } {
  return change === undefined ? { left: HEAD, right: WORKING } : { left: { kind: 'commit', rev: change.left }, right: { kind: 'commit', rev: change.right } };
}
