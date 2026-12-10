/**
 * Bracket pair colours (REQ-DIF-123), as VS Code's `editor.bracketPairColorization`: each bracket of a line takes
 * the colour of its nesting level, an unexpected closing bracket a colour of its own. The pure half: the
 * language's pairs from its configuration file, and one line's brackets from its TextMate tokens and the
 * brackets left open by the lines above it. Brackets in comments, strings and regular expressions are skipped,
 * as the editor skips them.
 */

import { parse, type ParseError } from 'jsonc-parser';
import { UNEXPECTED } from './paint';

/** An opening and a closing bracket, such as `{` and `}`. */
export type BracketPair = readonly [open: string, close: string];

/**
 * A bracket left open, and through `parent` every one below it: a stack shared by the lines that hold it, never
 * copied, so a cache of each line's open brackets costs one pointer per line however deep it is. Each node knows its
 * levels and, per pair, the innermost open bracket of that pair at or below it, so a push, a level and a close are
 * O(pairs).
 */
export interface OpenBracket {
  readonly open: string;
  readonly parent: OpenBracket | null;
  /** Its level counting every open bracket below it. */
  readonly depth: number;
  /** Its level counting only the open brackets of its own pair below it (`independentColorPoolPerBracketType`). */
  readonly same: number;
  /** Per pair (by its index in the pair list), the innermost open bracket of that pair at or below this one. */
  readonly last: readonly (OpenBracket | null)[];
}

/** The brackets left open at a line's start; null for none. */
export type BracketStack = OpenBracket | null;

/**
 * The pairs a language configuration colours: its `colorizedBracketPairs` when it has that key (an empty list
 * colours nothing, as HTML's does), else its `brackets`. Only pairs of two non-empty strings count; a file that
 * is not JSON with comments gives none.
 */
export function colouredPairs(configuration: string): BracketPair[] {
  const errors: ParseError[] = [];
  let value: Record<string, unknown> | undefined;
  // The parser recurses per nesting level: a file nested deep enough overflows the stack. It gives no pairs.
  try { value = parse(configuration, errors, { allowTrailingComma: true }) as Record<string, unknown> | undefined; } catch { return []; }
  if (errors.length > 0 || typeof value !== 'object' || value === null) return [];
  const list = Array.isArray(value.colorizedBracketPairs) ? value.colorizedBracketPairs : value.brackets;
  if (!Array.isArray(list)) return [];
  return list.filter((pair): pair is [string, string] => Array.isArray(pair) && pair.length === 2
    && pair.every((side) => typeof side === 'string' && side.length > 0)).slice(0, MAX_PAIRS);
}

/** The most pairs a language colours (VS Code's own languages have up to six); the rest are left out, as each costs every line a search. */
export const MAX_PAIRS = 100;

/**
 * The most brackets one document's cache finds before bracket colours stop for it (17 MB at most, measured: the open
 * brackets and their marks): a file of nothing but brackets would otherwise hold one node per open bracket on every
 * line, past any memory the extension host has.
 */
export const MAX_BRACKETS = 100_000;

/** vscode-textmate's standard token type (`EncodedTokenAttributes`): 0 other, 1 comment, 2 string, 3 regular expression. */
const tokenTypeOf = (metadata: number): number => (metadata & 768) >>> 8;

/** A pair list as searched: each text, longest first, with its pair's index and whether it opens. Built once per list. */
const prepared = new WeakMap<readonly BracketPair[], { text: string; pair: number; opens: boolean }[]>();
function texts(pairs: readonly BracketPair[]): { text: string; pair: number; opens: boolean }[] {
  let found = prepared.get(pairs);
  if (!found) {
    const seen = new Set<string>();
    found = pairs.flatMap(([open, close], pair) => [{ text: open, pair, opens: true }, { text: close, pair, opens: false }])
      .filter(({ text }) => !seen.has(text) && seen.add(text)).sort((a, b) => b.text.length - a.text.length);
    prepared.set(pairs, found);
  }
  return found;
}

/**
 * One line's brackets, as triples `[offset, length, level]` (`UNEXPECTED` for a closing bracket that closes
 * nothing open), and the stack at the next line's start. `tokens` is `tokenizeLine2`'s `[start, metadata, …]`;
 * only text in tokens of type other is searched. Each bracket is matched by its longest text first. A closing
 * bracket closes the innermost open bracket of its pair and every bracket opened inside that one. Levels count
 * every open bracket, or with `independent` (`independentColorPoolPerBracketType`) only those of the same pair.
 */
export function lineBrackets(text: string, tokens: ArrayLike<number>, pairs: readonly BracketPair[], stack: BracketStack,
  independent: boolean): { marks: number[]; stack: BracketStack } {
  if (pairs.length === 0) return { marks: [], stack };
  const all = texts(pairs);
  const none: readonly null[] = pairs.map(() => null);
  let top = stack;
  const marks: number[] = [];
  for (let at = 0; at < tokens.length; at += 2) {
    const end = at + 2 < tokens.length ? tokens[at + 2]! : text.length;
    if (tokenTypeOf(tokens[at + 1]!) !== 0) continue;
    for (let offset = tokens[at]!; offset < end;) {
      const found = all.find((each) => offset + each.text.length <= end && text.startsWith(each.text, offset));
      if (!found) { offset += 1; continue; }
      const below = top?.last[found.pair] ?? null;
      if (found.opens) {
        const last = [...(top?.last ?? none)];
        top = { open: found.text, parent: top, depth: top ? top.depth + 1 : 0, same: below ? below.same + 1 : 0, last };
        last[found.pair] = top;
        marks.push(offset, found.text.length, independent ? top.same : top.depth);
      } else if (!below) marks.push(offset, found.text.length, UNEXPECTED);
      else {
        marks.push(offset, found.text.length, independent ? below.same : below.depth);
        top = below.parent;
      }
      offset += found.text.length;
    }
  }
  return { marks, stack: top };
}
