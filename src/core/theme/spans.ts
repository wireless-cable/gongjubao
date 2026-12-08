/**
 * Syntax-colour spans for a range of lines (REQ-DIF-058): the pure half of the tokeniser.
 *
 * vscode-textmate's `tokenizeLine2` gives each line a flat `[start, metadata, …]` array; the
 * views want, per line, integer quads `[from, to, colourId, style]` — numbers only, which is
 * all a webview ever receives. Lines whose every span is the editor's own colour are not
 * sent at all: an absent line means "editor foreground", an absent *range* means "not yet known".
 */

/** The metadata bit layout of vscode-textmate 9.3 (`EncodedTokenAttributes`, not exported). */
export const fontStyleOf = (metadata: number): number => (metadata & 30720) >>> 11;
export const foregroundOf = (metadata: number): number => (metadata & 16744448) >>> 15;

/**
 * One line's tokens as quads, adjacent spans of one look merged, spans in the default look
 * (`defaultForeground`, no style) dropped. Empty when the whole line is default.
 */
export function lineSpans(tokens: ArrayLike<number>, lineLength: number, defaultForeground: number): number[] {
  const quads: number[] = [];
  for (let at = 0; at < tokens.length; at += 2) {
    const from = tokens[at]!;
    const to = at + 2 < tokens.length ? tokens[at + 2]! : lineLength;
    if (to <= from) continue;
    const metadata = tokens[at + 1]!;
    const colour = foregroundOf(metadata);
    const style = fontStyleOf(metadata);
    if (colour === defaultForeground && style === 0) continue;
    const last = quads.length - 4;
    if (last >= 0 && quads[last + 1] === from && quads[last + 2] === colour && quads[last + 3] === style) {
      quads[last + 1] = to;
      continue;
    }
    quads.push(from, to, colour, style);
  }
  return quads;
}

/** What a grammar must offer, so the range logic is testable with a fake. */
export interface LineTokeniser<State> {
  tokenizeLine2(line: string, state: State, timeLimit?: number): { tokens: ArrayLike<number>; ruleStack: State; stoppedEarly: boolean };
}

/** Per document: the rule state at each line's start, and each line's spans once known. */
export interface TokenCache<State> {
  states: (State | undefined)[];
  spans: (number[] | null | undefined)[];
}

export interface RangeOptions {
  /** tokenizeLine2's own limit, per line; a line that stops early is plain. */
  readonly lineTimeMs: number;
  /** A line longer than this is plain and never handed to the grammar. */
  readonly maxLineLength: number;
  /** Wall time this request may spend; lines past it are left for the next request. */
  readonly budgetMs: number;
  readonly defaultForeground: number;
  readonly now: () => number;
}

/**
 * Tokenise lines `[from, to)` into `cache`, starting from the nearest line below `from` whose
 * start state is known. Returns how far it got: `[from, end)`, `partial` when the budget
 * ran out first. A line that times out, is too long, or throws is plain (`null`), and the next
 * line starts from that line's own start state — the grammar's view of it is unknown, and
 * carrying on from before it is the least wrong guess.
 */
export function tokenizeRange<State>(
  grammar: LineTokeniser<State>,
  line: (index: number) => string,
  cache: TokenCache<State>,
  from: number,
  to: number,
  options: RangeOptions,
): { from: number; to: number; partial: boolean } {
  const started = options.now();
  let at = from;
  while (at > 0 && cache.states[at] === undefined) at -= 1;
  for (; at < to; at += 1) {
    if (cache.spans[at] !== undefined && cache.states[at + 1] !== undefined) continue;
    if (options.now() - started > options.budgetMs) return { from, to: Math.max(from, at), partial: true };
    const state = cache.states[at]!;
    const text = line(at);
    if (text.length > options.maxLineLength) {
      cache.spans[at] = null;
      cache.states[at + 1] = state;
      continue;
    }
    try {
      // A grammar compiles a rule's regexes the first time the rule is reached, inside the scan
      // that `lineTimeMs` limits, so a line can stop early once for that alone: measured on VS
      // Code 1.142's TypeScript grammar, a fresh grammar's first line took 33–223 ms against 50
      // and stopped early 2 times in 5, and was then cached plain (IT-DIF-058's failure). So a
      // line that stops early is tried once more, at once, with the regexes now built; only a
      // second stop makes it plain. Not left for a later request: a view asks for a range once
      // and again only on a scroll or an edit, so a line left unknown would stay plain on screen.
      let result = grammar.tokenizeLine2(text, state, options.lineTimeMs);
      if (result.stoppedEarly) result = grammar.tokenizeLine2(text, state, options.lineTimeMs);
      if (result.stoppedEarly) {
        cache.spans[at] = null;
        cache.states[at + 1] = state;
      } else {
        cache.spans[at] = lineSpans(result.tokens, text.length, options.defaultForeground);
        cache.states[at + 1] = result.ruleStack;
      }
    } catch {
      cache.spans[at] = null;
      cache.states[at + 1] = state;
    }
  }
  return { from, to, partial: false };
}

/** Drop what an edit starting at `line` invalidated; everything before it stays. */
export function invalidateFrom<State>(cache: TokenCache<State>, line: number): void {
  cache.spans.length = Math.min(cache.spans.length, line);
  cache.states.length = Math.min(cache.states.length, line + 1);
}

/**
 * A request's line range, as integers inside the document and at most `max` lines long;
 * null for anything that is not a pair of finite numbers.
 */
export function clampRange(from: unknown, to: unknown, lineCount: number, max: number): { from: number; to: number } | null {
  if (typeof from !== 'number' || typeof to !== 'number' || !Number.isFinite(from) || !Number.isFinite(to)) return null;
  const start = Math.min(Math.max(0, Math.floor(from)), lineCount);
  const end = Math.min(Math.max(start, Math.floor(to)), lineCount, start + max);
  return { from: start, to: end };
}
