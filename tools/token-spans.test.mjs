/**
 * The tokeniser's pure half, and the real grammar engine under a hostile pattern
 * (REQ-DIF-058) — UT-DIF-058.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import {
  lineSpans, fontStyleOf, foregroundOf, tokenizeRange, invalidateFrom, clampRange,
} from '../src/core/theme/spans.ts';

/** Metadata as vscode-textmate encodes it: style at bit 11, foreground at bit 15. */
const meta = (foreground, style = 0) => ((foreground << 15) | (style << 11)) >>> 0;

/** @covers REQ-DIF-058 */
describe('UT-DIF-058 — spans for a range of lines', () => {
  it('decodes the colour and style vscode-textmate packs into a token', () => {
    expect(foregroundOf(meta(37, 3))).toBe(37);
    expect(fontStyleOf(meta(37, 3))).toBe(3);
  });

  it('turns tokens into integer quads, drops the default look and merges neighbours alike', () => {
    // "let x = 'a';" — keyword, default, string, default
    const tokens = [0, meta(5), 3, meta(1), 8, meta(7), 11, meta(7), 12, meta(1)];
    expect(lineSpans(tokens, 13, 1)).toEqual([0, 3, 5, 0, 8, 12, 7, 0]);
    expect(lineSpans([0, meta(1)], 10, 1)).toEqual([]);
    expect(lineSpans([0, meta(1, 1)], 4, 1)).toEqual([0, 4, 1, 1]);
  });

  /** A fake grammar: state is a number, each line returns one token of colour = state + 2. */
  const fake = (behave = () => 'ok') => ({
    calls: [],
    tokenizeLine2(line, state) {
      this.calls.push(line);
      const mode = behave(line);
      if (mode === 'throw') throw new Error('grammar bug');
      return { tokens: [0, meta(state + 2)], ruleStack: state + 1, stoppedEarly: mode === 'slow' };
    },
  });
  const lines = (n) => Array.from({ length: n }, (_, i) => `line ${i}`);
  const options = (now = () => 0, extra = {}) => ({ lineTimeMs: 50, maxLineLength: 100, budgetMs: 500, defaultForeground: 1, now, ...extra });

  it('makes a slow, an overlong or a failing line plain, and the next one starts from its state', () => {
    const text = ['ok', 'slow', 'x'.repeat(101), 'throw', 'ok'];
    const grammar = fake((line) => (line === 'slow' ? 'slow' : line === 'throw' ? 'throw' : 'ok'));
    const cache = { states: [0], spans: [] };
    expect(tokenizeRange(grammar, (i) => text[i], cache, 0, 5, options())).toEqual({ from: 0, to: 5, partial: false });
    expect(cache.spans).toEqual([[0, 2, 2, 0], null, null, null, [0, 2, 3, 0]]);
    expect(grammar.calls).not.toContain('x'.repeat(101));
  });

  it('tries a line that stopped early once more before making it plain (IT-DIF-058\'s cause)', () => {
    // A fresh grammar compiles its regexes during the first scan; that line can stop early once.
    let first = true;
    const grammar = fake(() => (first ? ((first = false), 'slow') : 'ok'));
    const cache = { states: [0], spans: [] };
    tokenizeRange(grammar, (i) => ['// a note', 'x'][i], cache, 0, 2, options());
    expect(cache.spans[0]).toEqual([0, 9, 2, 0]);
    expect(grammar.calls).toEqual(['// a note', '// a note', 'x']);
    // The control: a line that stops early twice is plain, and is not tried a third time.
    const always = fake(() => 'slow');
    const plain = { states: [0], spans: [] };
    tokenizeRange(always, () => 'slow', plain, 0, 1, options());
    expect(plain.spans[0]).toBeNull();
    expect(always.calls).toHaveLength(2);
  });

  it('stops at the request\'s wall-time budget and says partial; the next request carries on', () => {
    let clock = 0;
    const grammar = { tokenizeLine2(line, state) { clock += 200; return { tokens: [0, meta(9)], ruleStack: state + 1, stoppedEarly: false }; } };
    const cache = { states: [0], spans: [] };
    const text = lines(10);
    expect(tokenizeRange(grammar, (i) => text[i], cache, 0, 10, options(() => clock))).toEqual({ from: 0, to: 3, partial: true });
    clock = 0;
    expect(tokenizeRange(grammar, (i) => text[i], cache, 0, 10, options(() => clock))).toEqual({ from: 0, to: 6, partial: true });
  });

  it('starts a later range from the nearest known line, and an edit drops only what follows it', () => {
    const grammar = fake();
    const cache = { states: [0], spans: [] };
    const text = lines(300);
    tokenizeRange(grammar, (i) => text[i], cache, 0, 100, options());
    grammar.calls.length = 0;
    tokenizeRange(grammar, (i) => text[i], cache, 100, 200, options());
    expect(grammar.calls).toHaveLength(100); // lines 100–199 only
    invalidateFrom(cache, 150);
    expect(cache.spans).toHaveLength(150);
    expect(cache.states).toHaveLength(151);
    grammar.calls.length = 0;
    tokenizeRange(grammar, (i) => text[i], cache, 160, 170, options());
    expect(grammar.calls).toHaveLength(20); // from 150, the first changed line, to 169
  });

  it('accepts only an integer range inside the document, at most the cap long', () => {
    expect(clampRange(-1, 1e9, 500, 2000)).toEqual({ from: 0, to: 500 });
    expect(clampRange(10, 5000, 10_000, 2000)).toEqual({ from: 10, to: 2010 });
    expect(clampRange(2.7, 4.2, 100, 2000)).toEqual({ from: 2, to: 4 });
    expect(clampRange('0', 10, 100, 2000)).toBeNull();
    expect(clampRange(0, Number.NaN, 100, 2000)).toBeNull();
    expect(clampRange(0, Infinity, 100, 2000)).toBeNull();
  });
});

/** @covers REQ-DIF-058 */
describe('UT-DIF-058 — the real engine under a catastrophic pattern', () => {
  it('makes a line plain within the time limit rather than hanging the host', async () => {
    const require = createRequire(import.meta.url);
    const textmate = require('vscode-textmate');
    const oniguruma = require('vscode-oniguruma');
    const wasm = readFileSync(require.resolve('vscode-oniguruma/release/onig.wasm'));
    await oniguruma.loadWASM(wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength));
    const registry = new textmate.Registry({
      onigLib: Promise.resolve({
        createOnigScanner: (sources) => new oniguruma.OnigScanner(sources),
        createOnigString: (text) => new oniguruma.OnigString(text),
      }),
      loadGrammar: async () => ({
        scopeName: 'source.toy',
        patterns: [{ match: '(a+)+$', name: 'keyword.toy' }, { match: '\\bfine\\b', name: 'string.toy' }],
      }),
    });
    registry.setTheme({ settings: [{ settings: { foreground: '#000000' } }, { scope: 'string', settings: { foreground: '#00ff00' } }] });
    const grammar = await registry.loadGrammar('source.toy');
    const text = ['fine', `${'a'.repeat(10_000)}!`, 'fine'];
    const cache = { states: [textmate.INITIAL], spans: [] };
    // Counted, not timed: a 2 s bound read 3.4 s at load 30. The hostile line ends plain, either
    // stopped by the line limit (null) or with its catastrophic search given up by oniguruma's
    // retry limit (no spans, measured here), and it is tried at most twice (tokfirst's retry).
    // A hang is the test's timeout.
    const attempts = [];
    const counted = {
      tokenizeLine2(line, state, limit) {
        const result = grammar.tokenizeLine2(line, state, limit);
        if (line.startsWith('aaa')) attempts.push(result.stoppedEarly);
        return result;
      },
    };
    const covered = tokenizeRange(counted, (i) => text[i], cache, 0, 3, {
      lineTimeMs: 50, maxLineLength: 20_000, budgetMs: 60_000, defaultForeground: 1, now: () => performance.now(),
    });
    expect(covered.partial).toBe(false);
    // The good lines are coloured (the control: the engine works), the hostile one is plain.
    expect(cache.spans[0]?.length).toBe(4);
    expect(cache.spans[2]?.length).toBe(4);
    expect(cache.spans[1] ?? []).toEqual([]);
    expect(attempts.length).toBeGreaterThan(0);
    expect(attempts.length).toBeLessThanOrEqual(2);
  }, 60_000);
});
