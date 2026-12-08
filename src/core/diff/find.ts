/**
 * The find widget of the diff and merge tabs (REQ-DIF-102): what matches, how many, which is
 * next, the replacement's text and the field's history. Pure; the pages draw it.
 */
export interface FindMatch {
  readonly line: number;
  readonly from: number;
  readonly to: number;
  /** The match and its groups, for `$1` in a replacement (REQ-DIF-110). */
  readonly groups: readonly string[];
}

export interface FindOptions {
  readonly caseSensitive: boolean;
  readonly wholeWord: boolean;
  readonly regex: boolean;
}

/** REQ-DIF-111: the range Find in Selection limits the matches to, line and offset at both ends (the end excluded). */
export interface FindRange {
  readonly fromLine: number;
  readonly fromCh: number;
  readonly toLine: number;
  readonly toCh: number;
}

const WORD = '[\\p{L}\\p{N}_]';

/** The query as a pattern, or the engine's message for an invalid regular expression. */
export function findPattern(query: string, options: FindOptions): RegExp | { error: string } {
  const source = options.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Whole word as VS Code's: no letter, digit or underscore on either side. `u` for `\p{…}` only, so a pattern
  // valid without it (`\-`) stays valid.
  const body = options.wholeWord ? `(?<!${WORD})(?:${source})(?!${WORD})` : source;
  try {
    return new RegExp(body, `g${options.caseSensitive ? '' : 'i'}${options.wholeWord ? 'u' : ''}`);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function inRange(range: FindRange | undefined, line: number, from: number, to: number): boolean {
  if (!range) return true;
  const after = line > range.fromLine || (line === range.fromLine && from >= range.fromCh);
  const before = line < range.toLine || (line === range.toLine && to <= range.toCh);
  return after && before;
}

/**
 * Every match, line by line. ponytail: a pattern never spans a line break (`\n` matches nothing); VS Code's does.
 * Counted up to `limit`; past it the count says the limit.
 */
export function findMatches(
  lines: readonly string[], query: string, options: FindOptions, range?: FindRange, limit = 10_000,
): FindMatch[] | { error: string } {
  if (query === '') return [];
  const pattern = findPattern(query, options);
  if (!(pattern instanceof RegExp)) return pattern;
  const found: FindMatch[] = [];
  const first = range?.fromLine ?? 0;
  const last = range?.toLine ?? lines.length - 1;
  for (let line = first; line <= last && found.length < limit; line += 1) {
    const text = lines[line] ?? '';
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      // An empty match (`^`, `a*`) is no result, and must not stall the walk.
      if (match[0] === '') { pattern.lastIndex += 1; if (pattern.lastIndex > text.length) break; continue; }
      if (inRange(range, line, match.index, match.index + match[0].length)) {
        found.push({ line, from: match.index, to: match.index + match[0].length, groups: [...match].map((each) => each ?? '') });
        if (found.length >= limit) break;
      }
    }
  }
  return found;
}

/** The count the widget shows: `2 of 3` once one is current, `3 results` before. */
export function findCount(current: number, total: number): string {
  if (total === 0) return 'No results';
  return current >= 0 ? `${current + 1} of ${total}` : `${total} ${total === 1 ? 'result' : 'results'}`;
}

/** The match after (`1`) or before (`-1`) `current`, wrapping; -1 when there is none. */
export function stepMatch(current: number, total: number, direction: 1 | -1): number {
  if (total === 0) return -1;
  if (current < 0) return direction === 1 ? 0 : total - 1;
  return (current + direction + total) % total;
}

/** REQ-DIF-110: the replacement for `match`: `$1`…, `$&` and `$$` with Use Regular Expression on, then Preserve Case. */
export function replacementFor(template: string, match: FindMatch, options: { regex: boolean; preserveCase: boolean }): string {
  const text = options.regex
    ? template.replace(/\$(\$|&|\d{1,2})/g, (all, what: string) => (what === '$' ? '$' : what === '&' ? match.groups[0] ?? ''
      : Number(what) < match.groups.length ? match.groups[Number(what)] ?? '' : all))
    : template;
  return options.preserveCase ? preserveCase(text, match.groups[0] ?? '') : text;
}

/** Preserve Case as VS Code's: the replacement takes the match's all upper, all lower or capitalised form. */
export function preserveCase(text: string, matched: string): string {
  if (matched === '' || text === '') return text;
  if (matched === matched.toUpperCase() && matched !== matched.toLowerCase()) return text.toUpperCase();
  if (matched === matched.toLowerCase() && matched !== matched.toUpperCase()) return text.toLowerCase();
  const head = matched[0] as string;
  if (head === head.toUpperCase() && matched.slice(1) === matched.slice(1).toLowerCase()) return text[0]?.toUpperCase() + text.slice(1).toLowerCase();
  return text;
}

/** The field's history with `entry` last, an earlier copy taken out, at most `max` (REQ-DIF-102). */
export function pushHistory(history: readonly string[], entry: string, max = 50): string[] {
  if (entry === '') return [...history];
  return [...history.filter((each) => each !== entry), entry].slice(-max);
}
