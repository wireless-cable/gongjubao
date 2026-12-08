/**
 * The commit index — UT-LOG-101, UT-LOG-102, UT-LOG-103.
 *
 * `IT-LOG-101…104` and `IT-PERF-*` need a repository with enough history to time.
 */

import { describe, it, expect } from 'vitest';
import {
  INDEX_FORMAT, streamIndexArgs, IndexStreamSplitter, indexHeaderLine, parseIndexStream, serialiseIndex, parseIndex, indexAnswers, queryIndex, indexingDisabledReason, indexProgress, indexIsStale, queryIndexText,
} from '../src/core/log/commit-index.ts';
import { render } from './render.mjs';

// Escapes, never literal control bytes — a raw one makes git class the file binary
// and `grep` then skips it silently in every scan.
const RS = '\u001e';
const US = '\u001f';

/** The stream shape measured from git 2.55, built here so the parser is tested on it. */
const record = (hash, author, email, message, paths) =>
  `${RS}${hash}${US}${author}${US}${email}${US}${message}\0` +
  paths.map((path, index) => `${index === 0 ? '\n' : ''}${path}\0`).join('');

/** @covers REQ-LOG-101 */
describe('UT-LOG-101 — the index record, as git actually emits it', () => {
  it('parses a commit and its paths', () => {
    // Measured byte layout: `\x1e<hash>\x1f<author>\x1f<email>\x1f<message>\0` then
    // `\n<path>\0<path>\0`, with the newline on the first path only.
    const parsed = parseIndexStream(
      record('abc123', 'alice', 'a@a', 'subject here', ['src/a.ts', 'src/b.ts']),
    );
    expect(parsed).toEqual([{
      hash: 'abc123', author: 'alice', authorEmail: 'a@a',
      message: 'subject here', paths: ['src/a.ts', 'src/b.ts'],
    }]);
  });

  it('parses a merge commit, which lists no paths at all', () => {
    // Measured: `--name-only` shows nothing for a merge, so its record is the header and
    // the next record follows immediately.
    const stream = record('merge1', 'alice', 'a@a', "Merge branch 'x'", []) +
                   record('plain1', 'bob', 'b@b', 'a change', ['f.txt']);
    const parsed = parseIndexStream(stream);
    expect(parsed).toHaveLength(2);
    expect(parsed[0].paths).toEqual([]);
    expect(parsed[1].paths).toEqual(['f.txt']);
  });

  it('keeps a multi-line body intact', () => {
    // `%B` survives the -z stream in one NUL-terminated field, measured. This is what
    // makes the index agree with `git log --grep`, which searches the whole message.
    const body = 'subject here\n\nbody mentions FINDME in the second paragraph';
    const parsed = parseIndexStream(record('h', 'alice', 'a@a', body, ['f.txt']));
    expect(parsed[0].message).toBe(body);
  });

  it('survives a separator inside the message, because the message is last', () => {
    const parsed = parseIndexStream(record('h', 'alice', 'a@a', `has ${US} inside`, []));
    expect(parsed[0].message).toBe(`has ${US} inside`);
    expect(parsed[0].hash).toBe('h');
  });

  it('returns nothing for an empty stream', () => {
    expect(parseIndexStream('')).toEqual([]);
    expect(parseIndexStream('\0\0')).toEqual([]);
  });

  it('walks the tips it is handed on stdin, as one process, with options terminated', () => {
    const args = streamIndexArgs(100);
    expect(args).toContain('--name-only');
    expect(args).toContain('-z');
    expect(args).toContain('--skip=100');
    expect(args).toContain('--stdin');
    expect(args).not.toContain('--all');
    expect(args.some((arg) => arg.startsWith('--max-count'))).toBe(false);
    expect(args.at(-1)).toBe('--end-of-options');
    expect(streamIndexArgs()).not.toContain('--skip=0');
    expect(INDEX_FORMAT.endsWith('%B')).toBe(true);
  });

  it('round-trips through the on-disk form', () => {
    const records = parseIndexStream(record('h', 'alice', 'a@a', 'line\nbreak', ['a', 'b']));
    expect(parseIndex(serialiseIndex(records))).toEqual(records);
    expect(serialiseIndex([])).toBe('');
  });

  it('recovers from a half-written final line', () => {
    // Indexing is cancellable and resumable, so a truncated last line is an expected
    // state rather than corruption — which is why the format is one record per line.
    const good = serialiseIndex(parseIndexStream(record('h1', 'a', 'a@a', 'm', [])));
    const truncated = `${good}{"hash":"h2","auth`;
    expect(parseIndex(truncated).map((entry) => entry.hash)).toEqual(['h1']);
  });

  it('reports progress, including the degenerate empty repository', () => {
    expect(indexProgress(50, 200)).toEqual({ done: 50, percent: 25 });
    expect(indexProgress(0, 0)).toEqual({ done: 0, percent: 100 });
    expect(indexProgress(300, 200)).toEqual({ done: 200, percent: 100 });
  });

  it('re-indexes when a ref tip has moved, and not otherwise', () => {
    expect(indexIsStale(['a', 'b'], ['a', 'b'])).toBe(false);
    expect(indexIsStale(['a', 'b'], ['a', 'c'])).toBe(true);
    expect(indexIsStale(['a'], ['a', 'b'])).toBe(true);
    expect(indexIsStale([], [])).toBe(false);
  });
});

/** @covers REQ-LOG-101 */
describe('UT-LOG-101 — the streamed build: chunks, header and resume', () => {
  const stream = [
    record('h1', 'alice', 'a@a', 'first', ['a.ts', 'b.ts']),
    record('h2', 'bob', 'b@b', 'second\nwith a body', ['c.ts']),
    record('h3', 'carol', 'c@c', 'third', ['line\nbreak.ts']),
  ].join('');
  const whole = parseIndexStream(stream);

  it('yields the same records whatever the chunk boundaries', () => {
    for (const size of [1, 2, 3, 7, 16, 64, stream.length]) {
      const splitter = new IndexStreamSplitter();
      const got = [];
      for (let at = 0; at < stream.length; at += size) got.push(...splitter.push(stream.slice(at, at + size)));
      got.push(...splitter.end());
      expect(got, `chunks of ${size}`).toEqual(whole);
    }
  });

  it('holds back the record still arriving until it is whole', () => {
    const splitter = new IndexStreamSplitter();
    const cut = stream.indexOf('h3') - 1;
    expect(splitter.push(stream.slice(0, cut + 3)).map((r) => r.hash)).toEqual(['h1', 'h2']);
    expect(splitter.end().map((r) => r.hash)).toEqual(['h3']);
  });

  it('marks the header complete without changing its length', () => {
    const tips = ['a'.repeat(40), 'b'.repeat(40)];
    const open = indexHeaderLine(tips, false);
    const done = indexHeaderLine(tips, true);
    expect(Buffer.byteLength(done)).toBe(Buffer.byteLength(open));
    expect(JSON.parse(done)).toEqual({ tips, complete: true });
    expect(JSON.parse(open)).toEqual({ tips, complete: false });
  });
});

/** @covers REQ-LOG-102 */
describe('UT-LOG-102 — the index never changes an answer, only the speed', () => {
  const records = parseIndexStream(
    record('h1', 'alice', 'a@a', 'subject here\n\nbody mentions FINDME', ['src/a.ts']) +
    record('h2', 'bob', 'b@b', 'unrelated work', ['docs/b.md']),
  );
  const base = {
    users: [], paths: [], text: '', regex: false, matchCase: false,
    since: null, until: null, branches: [], excluded: [],
  };

  it('matches text in the body, exactly as --grep does', () => {
    // The measurement that decided the record format: `git log --grep=FINDME` returned a
    // commit whose *subject* is "subject here" and whose body carries FINDME. A
    // subject-only index would have missed it and disagreed with git.
    expect(queryIndex(records, { ...base, text: 'FINDME' })).toEqual(['h1']);
  });

  it('honours Match Case and Regex the way git does', () => {
    expect(queryIndex(records, { ...base, text: 'findme', matchCase: false })).toEqual(['h1']);
    expect(queryIndex(records, { ...base, text: 'findme', matchCase: true })).toEqual([]);
    expect(queryIndex(records, { ...base, text: 'FIND.*ME', regex: true })).toEqual(['h1']);
    // Regex off means literal: the dot is a dot.
    expect(queryIndex(records, { ...base, text: 'FIND.*ME', regex: false })).toEqual([]);
  });

  it('matches an author by substring, over name and email alike', () => {
    // Measured on git 2.55: `--author=ali` matched `alice`, and `--author=b@b` matched
    // `bob <b@b>`. Matching only the name would make the index disagree with git.
    expect(queryIndex(records, { ...base, users: ['ali'] })).toEqual(['h1']);
    expect(queryIndex(records, { ...base, users: ['b@b'] })).toEqual(['h2']);
  });

  it('matches a path prefix, and a directory only at a boundary', () => {
    expect(queryIndex(records, { ...base, paths: ['src'] })).toEqual(['h1']);
    expect(queryIndex(records, { ...base, paths: ['src/a.ts'] })).toEqual(['h1']);
    // `src` must not match `srcfoo/…`; the boundary is what makes a prefix a directory.
    const other = parseIndexStream(record('h3', 'x', 'x@x', 'm', ['srcfoo/c.ts']));
    expect(queryIndex(other, { ...base, paths: ['src'] })).toEqual([]);
  });

  it('ANDs the dimensions, as git does', () => {
    expect(queryIndex(records, { ...base, text: 'FINDME', users: ['bob'] })).toEqual([]);
    expect(queryIndex(records, { ...base, text: 'FINDME', users: ['alice'] })).toEqual(['h1']);
  });

  it('refuses the filters it cannot answer exactly', () => {
    // Date bounds need timestamps and branch selection needs reachability; neither is in
    // the record. Answering them from the index would mean guessing, so they go to git.
    //
    // An **unfiltered** view is refused too, and that is a correction rather than a
    // tightening: answering "every commit" from the index means paging a list the index has
    // to be complete to hold, while the walk git does for it is the cheap case. Measured on
    // 250 000 commits — with this missing, an unfiltered log stopped at 35 000 rows, because
    // a still-building index's length was read as the end of history.
    expect(indexAnswers(base)).toBe(false);
    expect(indexAnswers({ ...base, text: 'x' })).toBe(true);
    expect(indexAnswers({ ...base, since: '2026-01-01' })).toBe(false);
    expect(indexAnswers({ ...base, until: '2026-01-01' })).toBe(false);
    expect(indexAnswers({ ...base, branches: ['main'] })).toBe(false);
    expect(indexAnswers({ ...base, excluded: ['x'] })).toBe(false);
    // And the control: the three it does hold are still answerable together.
    expect(indexAnswers({ ...base, text: 'x', users: ['a'], paths: ['p'] })).toBe(true);
  });

  it('matches nothing rather than throwing on a pattern that will not compile', () => {
    expect(() => queryIndex(records, { ...base, text: '[', regex: true })).not.toThrow();
    expect(queryIndex(records, { ...base, text: '[', regex: true })).toEqual([]);
  });

  it('returns everything when no filter is set', () => {
    expect(queryIndex(records, base)).toEqual(['h1', 'h2']);
    expect(queryIndex([], { ...base, text: 'x' })).toEqual([]);
  });
});

/** @covers REQ-LOG-103 */
describe('UT-LOG-103 — opting out for very large repositories', () => {
  it('says why indexing is off, rather than only that it is', () => {
    // A command lists these repositories and offers to enable them, so it has to name the
    // rule that caught each one — "indexing is off" with no cause is not actionable.
    expect(render(indexingDisabledReason(10, 500_000, false))).toContain('switched off');
    // Grouped by the renderer in the reader's language, not by a `toLocaleString('en')`
    // in the pure layer.
    expect(render(indexingDisabledReason(600_000, 500_000, true))).toContain('600,000');
    expect(render(indexingDisabledReason(600_000, 500_000, true))).toContain('500,000');
  });

  it('describes log.indexing.maxCommits as the code applies it: above the limit, no index at all', async () => {
    // Not "stop indexing after this many commits": the code (`indexingDisabledReason`) turns indexing
    // off for the whole repository.
    expect(indexingDisabledReason(500_001, 500_000, true)).not.toBeNull();
    const { readFileSync } = await import('node:fs');
    const nls = JSON.parse(readFileSync(new URL('../package.nls.json', import.meta.url), 'utf8'));
    const text = nls['configuration.gongjubao.log.indexing.maxCommits.description'];
    expect(text).not.toMatch(/stop indexing after/i);
    expect(text).toMatch(/not indexed at all/);
  });

  it('returns null when indexing should run', () => {
    expect(indexingDisabledReason(10, 500_000, true)).toBeNull();
    // Exactly at the threshold is not above it.
    expect(indexingDisabledReason(500_000, 500_000, true)).toBeNull();
  });
});


/** @covers REQ-PERF-006 */
describe('UT-PERF-006 — the index is searched before it is built into objects', () => {
  const record = (hash, message, author = 'alice', email = 'a@x', paths = ['a.ts']) =>
    ({ hash, message, author, authorEmail: email, paths });
  const base = {
    users: [], paths: [], text: '', regex: false, matchCase: false,
    since: null, until: null, branches: [], excluded: [],
  };
  const body = serialiseIndex([
    record('h1', 'Fix the parser'),
    record('h2', 'Add a feature'),
    record('h3', 'fix the other parser', 'bob', 'b@x'),
  ]);

  it('finds the same commits a full parse would', () => {
    // The whole claim: scanning is an optimisation, never a different answer. Parsing 250 000
    // records to find three is what it replaces — measured at 544 ms on the reference
    // repository, and the reason REQ-PERF-006's budget was unreachable.
    expect(queryIndexText(body, { ...base, text: 'fix' })).toEqual(['h1', 'h3']);
    expect(queryIndexText(body, { ...base, text: 'fix', matchCase: true })).toEqual(['h3']);
    expect(queryIndexText(body, { ...base, text: 'nothing here' })).toEqual([]);
  });

  it('is a superset before it is an answer, never a decision', () => {
    // A line contains the needle if the *message* does, and also if the hash, author or a
    // path happens to. Candidates go through the real matcher, so an author whose name is in
    // the line does not become a message match.
    expect(queryIndexText(body, { ...base, text: 'bob' })).toEqual([]);
    expect(queryIndexText(body, { ...base, text: 'a.ts' })).toEqual([]);
    expect(queryIndexText(body, { ...base, text: 'h1' })).toEqual([]);
  });

  it('parses everything for a pattern, because an anchor would lie', () => {
    // `^Fix` matches the start of the *message*, not the start of the JSON line the message
    // sits inside — so the scan cannot pre-filter a regex and does not try. Case-sensitive
    // here, because the default compiles with `i` and would match both.
    expect(queryIndexText(body, { ...base, text: '^Fix', regex: true, matchCase: true }))
      .toEqual(['h1']);
    expect(queryIndexText(body, { ...base, text: '^fix', regex: true })).toEqual(['h1', 'h3']);
    expect(queryIndexText(body, { ...base, text: 'parser$', regex: true })).toEqual(['h1', 'h3']);
  });

  it('combines with the other dimensions exactly as a full parse does', () => {
    expect(queryIndexText(body, { ...base, text: 'parser', users: ['bob'] })).toEqual(['h3']);
    expect(queryIndexText(body, { ...base, text: 'parser', paths: ['a.ts'] })).toEqual(['h1', 'h3']);
  });

  it('finds what a full parse finds, case-insensitively, without copying the body', () => {
    // The oracle is `queryIndex` over the parsed body. Messages mix ASCII and the letters
    // where `toLowerCase` and `/iu` disagree: `İ` lower-cases to `i̇`, `ß`, `ǅ`, the Kelvin sign.
    const pieces = ['fix', 'FIX', 'Fix', 'İ', 'ß', 'SS', 'ǅ', 'ǆ', '\u212a', 'k', 'é', 'É', 'parser', 'a.b', '(x)'];
    let seed = 7;
    const pick = (from) => from[(seed = (seed * 48271) % 2147483647) % from.length];
    for (let round = 0; round < 40; round++) {
      // Half the rounds without `İ`, so the `RegExp` path is the one answering.
      const from = round % 2 ? pieces : pieces.filter((piece) => piece !== 'İ');
      const records = Array.from({ length: 30 }, (_, i) => record(`h${i}`, Array.from({ length: 4 }, () => pick(from)).join(' ')));
      const text = serialiseIndex(records);
      for (const needle of ['fix', 'i', 'k', 'ss', 'é', 'a.b', '(x)', 'İ', 'ǅ']) {
        for (const matchCase of [false, true]) {
          const filters = { ...base, text: needle, matchCase };
          expect(queryIndexText(text, filters), `${needle} ${matchCase} round ${round}`)
            .toEqual(queryIndex(parseIndex(text), filters));
        }
      }
    }
    // No lower-cased copy of a large body for an ASCII needle: measured 85 ms and +45 MB on
    // the 46.9 MB reference index before, the cost this removes.
    const big = serialiseIndex(Array.from({ length: 20_000 }, (_, i) => record(`b${i}`, `commit ${i} Fixture`)));
    const lower = String.prototype.toLowerCase;
    String.prototype.toLowerCase = function () {
      if (this.length > 1_000_000) throw new Error('the body was copied to lower-case it');
      return lower.call(this);
    };
    try {
      expect(queryIndexText(big + serialiseIndex([record('rare', 'a rare needle')]), { ...base, text: 'RARE NEEDLE' }))
        .toEqual(['rare']);
    } finally {
      String.prototype.toLowerCase = lower;
    }
  });

  it('parses everything when the needle is in nearly every line', () => {
    // `fix` against "Fixture" in every message: candidates past the cap are a slower full parse.
    const all = serialiseIndex(Array.from({ length: 25_000 }, (_, i) => record(`c${i}`, `Fixture ${i}`)));
    expect(queryIndexText(all, { ...base, text: 'fix' })).toHaveLength(25_000);
  });

  it('answers an empty body and an empty filter without inventing anything', () => {
    expect(queryIndexText('', { ...base, text: 'fix' })).toEqual([]);
    expect(queryIndexText(body, base)).toEqual(['h1', 'h2', 'h3']);
  });
});

describe('UT-LOG-101 — extending the index with only what is new', async () => {
  const { extendIndexArgs, extendIndexStdin, droppedTipsStdin } = await import('../src/core/log/commit-index.ts');
  it('walks the new tips minus the indexed ones, skipping an indexed tip git no longer has', () => {
    expect(extendIndexArgs()).toEqual(['log', '--format=%x1e%H%x1f%an%x1f%ae%x1f%B', '--name-only', '-z', '--no-renames', '--ignore-missing', '--stdin', '--end-of-options']);
    expect(extendIndexStdin(['b', 'c'], ['a', 'b'])).toBe('b\nc\n^a\n^b\n');
  });
  it('asks whether every tip that went is still reachable, or null when none went', () => {
    expect(droppedTipsStdin(['a', 'b'], ['a', 'b', 'c'])).toBeNull();
    expect(droppedTipsStdin(['a', 'b'], ['b', 'c'])).toBe('a\n^b\n^c\n');
  });
});

describe('UT-LOG-102 — a ref moved back onto another tip is a change', async () => {
  const { indexIsStale } = await import('../src/core/log/commit-index.ts');
  it('compares the tips as lists, not one way as a set', () => {
    expect(indexIsStale(['x', 'y'], ['x', 'x'])).toBe(true);
    expect(indexIsStale(['x', 'x'], ['x', 'y'])).toBe(true);
    expect(indexIsStale(['y', 'x'], ['x', 'y'])).toBe(false);
  });
});
