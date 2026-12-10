/**
 * Bracket pair colours (REQ-DIF-123): the language's pairs, each bracket's level, and how the page paints them.
 */
import { describe, it, expect } from 'vitest';
import { colouredPairs, lineBrackets, MAX_BRACKETS, MAX_PAIRS } from '../src/core/theme/brackets.ts';
import { bracketRules, lineToPaint, UNEXPECTED } from '../src/core/theme/paint.ts';
import { invalidateFrom, tokenizeRange } from '../src/core/theme/spans.ts';

const PAIRS = [['{', '}'], ['[', ']'], ['(', ')']];
/** One token of type `type` (0 other, 1 comment, 2 string) over the whole line. */
const all = (type) => [0, type << 8];
/** The open brackets of a stack, outermost first. */
const opened = (stack) => { const out = []; for (let each = stack; each; each = each.parent) out.unshift(each.open); return out; };
/** The levels of a line's brackets, as `text@level`. */
const levels = (text, marks) => Array.from({ length: marks.length / 3 }, (_, i) =>
  `${text.slice(marks[3 * i], marks[3 * i] + marks[3 * i + 1])}@${marks[3 * i + 2]}`).join(' ');

/** @covers REQ-DIF-123 */
describe('UT-DIF-123 — bracket pair colours by nesting level', () => {
  it('reads colorizedBracketPairs before brackets, with comments and trailing commas, and drops malformed pairs', () => {
    expect(colouredPairs('// c\n{ "brackets": [["{", "}"], ["[", "]"],], }')).toEqual([['{', '}'], ['[', ']']]);
    expect(colouredPairs('{ "brackets": [["{", "}"]], "colorizedBracketPairs": [] }')).toEqual([]);
    expect(colouredPairs('{ "brackets": [["{", "}"], ["", ")"], ["<"], [1, 2]] }')).toEqual([['{', '}']]);
    expect(colouredPairs('not json')).toEqual([]);
  });

  it('gives no pairs for a configuration nested past the parser\'s stack, and keeps the first MAX_PAIRS pairs', () => {
    // Before: the parser's RangeError came through, so the language's pairs were never cached and every tokens request failed.
    expect(colouredPairs('['.repeat(200_000))).toEqual([]);
    const many = Array.from({ length: 300 }, (_, i) => [`a${i}`, `b${i}`]);
    expect(colouredPairs(JSON.stringify({ brackets: many }))).toEqual(many.slice(0, MAX_PAIRS));
    expect(MAX_PAIRS).toBe(100);
  });

  it('gives each bracket its depth, as VS Code does: { 0, [ 1, ( 2, and a closing bracket its opening one\'s', () => {
    const text = 'const a = { b: [1, (2)] };';
    const { marks, stack } = lineBrackets(text, all(0), PAIRS, null, false);
    expect(levels(text, marks)).toBe('{@0 [@1 (@2 )@2 ]@1 }@0');
    expect(stack).toBeNull();
  });

  it('carries open brackets to the next line', () => {
    const first = lineBrackets('f(() => {', all(0), PAIRS, null, false);
    expect(opened(first.stack)).toEqual(['(', '{']);
    const second = lineBrackets('  g([x]);', all(0), PAIRS, first.stack, false);
    expect(levels('  g([x]);', second.marks)).toBe('(@2 [@3 ]@3 )@2');
    const third = lineBrackets('});', all(0), PAIRS, second.stack, false);
    expect(levels('});', third.marks)).toBe('}@1 )@0');
    expect(third.stack).toBeNull();
  });

  it('marks a closing bracket that closes nothing open as unexpected, and closes what is open inside the pair', () => {
    expect(levels(')]', lineBrackets(')]', all(0), PAIRS, null, false).marks)).toBe(`)@${UNEXPECTED} ]@${UNEXPECTED}`);
    const crossed = lineBrackets('{ ( }', all(0), PAIRS, null, false);
    expect(levels('{ ( }', crossed.marks)).toBe('{@0 (@1 }@0');
    expect(crossed.stack).toBeNull();
  });

  it('counts each pair on its own with independentColorPoolPerBracketType', () => {
    const text = '{ [ ( { } ) ] }';
    expect(levels(text, lineBrackets(text, all(0), PAIRS, null, true).marks)).toBe('{@0 [@0 (@0 {@1 }@1 )@0 ]@0 }@0');
  });

  it('skips brackets in comments and strings, and finds a longer bracket first', () => {
    const text = 'f("(", /* { */ x)';
    // Tokens: `f(` other, `"("` string, `, ` other, `/* { */` comment, ` x)` other.
    const tokens = [0, 0, 2, 2 << 8, 5, 0, 7, 1 << 8, 14, 0];
    expect(levels(text, lineBrackets(text, tokens, PAIRS, null, false).marks)).toBe('(@0 )@0');
    const html = '<!-- { -->';
    expect(levels(html, lineBrackets(html, all(0), [['<!--', '-->'], ['{', '}']], null, false).marks)).toBe('<!--@0 {@1 -->@0');
  });

  it('keeps the open brackets in the token cache, so a later range goes on from where an earlier one stopped', () => {
    const lines = ['a {', '  b(', '  )', '}'];
    const grammar = { tokenizeLine2: (_line, state) => ({ tokens: new Uint32Array(all(0)), ruleStack: state, stoppedEarly: false }) };
    const cache = { states: [0], spans: [], open: [null], brackets: [] };
    const options = { lineTimeMs: 50, maxLineLength: 1000, budgetMs: 1000, defaultForeground: 1, now: () => 0, brackets: { pairs: PAIRS, independent: false } };
    tokenizeRange(grammar, (i) => lines[i], cache, 0, 2, options);
    tokenizeRange(grammar, (i) => lines[i], cache, 2, 4, options);
    expect(cache.brackets.map((marks, i) => levels(lines[i], marks))).toEqual(['{@0', '(@1', ')@1', '}@0']);
  });

  it('keeps one shared stack for the lines under a deep unclosed run, and levels it in linear time', { timeout: 5_000 }, () => {
    // Before: each line held its own copy of the open brackets (lines × depth in memory: 1.2 GB for 10 000 lines under
    // 9 999 open), and a level with independent pools counted the stack per bracket (quadratic: minutes for this line).
    const deep = '('.repeat(100_000);
    const { marks, stack } = lineBrackets(deep, all(0), PAIRS, null, true);
    expect(marks[3 * 99_999 + 2]).toBe(99_999);
    expect(stack.depth).toBe(99_999);
    // Under MAX_BRACKETS in all: 50 000 open, then 10 000 lines of two.
    const lines = ['('.repeat(50_000), ...Array.from({ length: 10_000 }, (_, i) => `x(${i})`)];
    const grammar = { tokenizeLine2: (_line, state) => ({ tokens: new Uint32Array(all(0)), ruleStack: state, stoppedEarly: false }) };
    const cache = { states: [0], spans: [], open: [null], brackets: [] };
    const options = { lineTimeMs: 50, maxLineLength: 200_000, budgetMs: 1e9, defaultForeground: 1, now: () => 0, brackets: { pairs: PAIRS, independent: false } };
    tokenizeRange(grammar, (i) => lines[i], cache, 0, lines.length, options);
    expect(cache.brackets[10_000]).toEqual([1, 1, 50_000, 6, 1, 50_000]);
    expect(new Set(cache.open.slice(1)).size).toBe(1);
  });

  it('stops a document\'s brackets past MAX_BRACKETS, so a file of brackets cannot fill the extension host', () => {
    // Before: every open bracket was a node kept for good: 500 lines of 9 999 "(" held 5 million (+826 MB, a 73 MB answer).
    const grammar = { tokenizeLine2: (_line, state) => ({ tokens: new Uint32Array(all(0)), ruleStack: state, stoppedEarly: false }) };
    const options = { lineTimeMs: 50, maxLineLength: 10_000, budgetMs: 1e9, defaultForeground: 1, now: () => 0, brackets: { pairs: PAIRS, independent: false } };
    const line = '('.repeat(9_999);
    const cache = { states: [0], spans: [], open: [null], brackets: [] };
    tokenizeRange(grammar, () => line, cache, 0, 500, options);
    // (Whether each is there, not the value: a printed stack of 5 million brackets overflows the reporter.)
    expect(cache.open === undefined).toBe(true);
    expect(cache.brackets === undefined).toBe(true);
    expect(MAX_BRACKETS).toBe(100_000);
    expect(cache.spans).toHaveLength(500);
    // Control: 10 such lines (99 990) keep their brackets, and editing them again and again does not count them twice.
    const kept = { states: [0], spans: [], open: [null], brackets: [] };
    for (let edit = 0; edit < 20; edit += 1) {
      invalidateFrom(kept, 5);
      tokenizeRange(grammar, () => line, kept, 0, 10, options);
    }
    expect(kept.brackets.map((marks) => marks.length / 3)).toEqual(Array(10).fill(9_999));
    expect(kept.open[10].depth).toBe(99_989);
  });

  it('paints a bracket in its level\'s class over the token colour, and drops malformed brackets', () => {
    const entry = { spans: [0, 6, 2, 0], brackets: [1, 1, 0, 4, 1, 31, 5, 1, UNEXPECTED, /* bad */ 2, 1, 0.5, 9, 1, 0, 3, 0, 0] };
    expect(lineToPaint(entry, 6, 5)).toEqual([
      { from: 0, to: 1, className: 'tm-2' }, { from: 1, to: 2, className: 'br-0' }, { from: 2, to: 4, className: 'tm-2' },
      { from: 4, to: 5, className: 'br-1' }, { from: 5, to: 6, className: 'br-x' },
    ]);
    expect(lineToPaint([0, 1, 2, 0], 6, 5)).toEqual([]);
  });

  it('cycles the theme\'s bracket colours that are set and not transparent over 30 levels', () => {
    const theme = { 'editorBracketHighlight-foreground1': '#ffd700', 'editorBracketHighlight-foreground2': '#da70d6',
      'editorBracketHighlight-foreground3': '#179fff', 'editorBracketHighlight-foreground4': 'rgba(0, 0, 0, 0)',
      'editorBracketHighlight-foreground5': '#00000000' };
    const rules = bracketRules((name) => theme[name] ?? '');
    expect(rules).toHaveLength(31);
    expect(rules[0]).toBe('.br-x { color: var(--vscode-editorBracketHighlight-unexpectedBracket-foreground); }');
    expect(rules[1]).toBe('.br-0 { color: var(--vscode-editorBracketHighlight-foreground1); }');
    expect(rules[4]).toBe('.br-3 { color: var(--vscode-editorBracketHighlight-foreground1); }');
    expect(rules[30]).toBe('.br-29 { color: var(--vscode-editorBracketHighlight-foreground3); }');
    expect(bracketRules(() => '')).toHaveLength(1);
  });
});
