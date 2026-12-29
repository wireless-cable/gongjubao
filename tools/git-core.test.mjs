/**
 * The git process layer — UT-GIT-001, UT-GIT-020, UT-GIT-021, UT-GIT-022, UT-GIT-023.
 *
 * Tier 1: no `vscode`, no spawned git, no filesystem outside a temp directory
 * (REQ-TST-001). The executor takes its spawn function as a dependency, so the
 * environment, the redaction, the per-repository serialisation and the cancellation path
 * are all proven here against a fake child process rather than deferred to the
 * integration tier.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  baseArgs, BASE_CONFIG, UNTRUSTED_CONFIG, UNTRUSTED_REFUSAL, PATHSPEC_MAGIC_ENV, pathspecEnvFor, buildEnvironment, STATUS_ARGS,
  DRIVER_QUERY, parseDriverKeys, driverOverrides, untrustedArgs, untrustedAllows, UNTRUSTED_DRIVERS_UNKNOWN, UNTRUSTED_READ_REFUSAL, UNTRUSTED_WINDOWS_REFUSAL,
} from '../src/core/git/invocation.ts';
import {
  NulSplitter, RecordSplitter, readRecords, valueRows, nulPaths, printable,
} from '../src/core/git/delimited.ts';
import { gitRecord, oid } from './records.mjs';
import { readFileSync as readSource, readdirSync, mkdtempSync, writeFileSync as writeTemp, readFileSync as readTemp, rmSync as removeTemp } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import {
  redact, redactCommandLine, redactUrls, editedUrl, openAddressAt, redactArgument, redactCut } from '../src/core/git/redact.ts';
import {
  chunkPaths,
  planDelivery,
  parseVersion,
  supportsPathspecFromFile,
} from '../src/core/git/pathspec.ts';
import { render } from './render.mjs';
import { STDERR_MAX, continueRefusedOnLock, refusedOnLock } from '../src/core/git/lock-retry.ts';
import { throughLock } from '../src/git/lock-retry.ts';
import { RepositoryQueue } from '../src/core/git/queue.ts';
import { configuredGits, gitsOnPath, locateGit } from '../src/core/git/locate.ts';
import { DRIVERS_DEADLINE_MS, GitExecutor, OUTPUT_HELD_MS } from '../src/git/executor.ts';
import { hasNulFlag, requiresNulDelimiter } from '../tests/integration/support/spec-tables.ts';

/** @covers REQ-GIT-020 */
describe('UT-GIT-020 — deterministic environment', () => {
  it('pins the locale so parsing never depends on the user language', () => {
    const env = buildEnvironment({ PATH: '/usr/bin', LC_ALL: 'de_DE.UTF-8', LANG: 'de_DE.UTF-8' }, 'read');
    expect(env.LC_ALL).toBe('C');
    expect(env.LANG).toBe('C');
  });

  it('disables interactive prompting, so a background query cannot hang on a password', () => {
    expect(buildEnvironment({}, 'read').GIT_TERMINAL_PROMPT).toBe('0');
    expect(buildEnvironment({}, 'mutate').GIT_TERMINAL_PROMPT).toBe('0');
  });

  it("drops the user's GIT_TRACE settings, which otherwise displace git's error message", () => {
    // Measured on git 2.55, `git checkout nonexistent-branch`. Without tracing the last
    // line of stderr is `error: pathspec … did not match`; with GIT_TRACE_PERFORMANCE=1
    // it is `…trace.c:416performance: 0.000351848 s: git command: …`, and with
    // GIT_TRACE2=1 it is `…atexit elapsed:0.000676 code:1`. Twelve call sites take the
    // last line of stderr as the error to show the user, so either variable in the
    // developer's shell replaces every git error this extension reports with a timing
    // line. GIT_TRACE_CURL additionally puts HTTP headers on a transcript REQ-NTF-020
    // makes copyable.
    const parent = {
      GIT_TRACE: '1',
      GIT_TRACE2: '1',
      GIT_TRACE_PERFORMANCE: '1',
      GIT_TRACE_CURL: '1',
      GIT_TRACE_REDACT: '0',
      GIT_CURL_VERBOSE: '1',
      PATH: '/usr/bin',
    };
    const env = buildEnvironment(parent, 'read');
    for (const key of Object.keys(parent)) {
      if (key !== 'PATH') expect(env[key]).toBeUndefined();
    }
    // The control: an unrelated variable still comes through, so the assertion above is
    // not passing because the whole environment was dropped.
    expect(env.PATH).toBe('/usr/bin');
  });

  it('lets no call site hand tracing back through an override', () => {
    const env = buildEnvironment({}, 'read', { GIT_TRACE: '1', GIT_TRACE_CURL: '1' });
    expect(env.GIT_TRACE).toBeUndefined();
    expect(env.GIT_TRACE_CURL).toBeUndefined();
  });

  it('sets GIT_OPTIONAL_LOCKS=0 for reads only', () => {
    expect(buildEnvironment({}, 'read').GIT_OPTIONAL_LOCKS).toBe('0');
    expect(buildEnvironment({}, 'mutate').GIT_OPTIONAL_LOCKS).toBeUndefined();
  });

  it('drops an inherited GIT_OPTIONAL_LOCKS on a mutating command', () => {
    expect(buildEnvironment({ GIT_OPTIONAL_LOCKS: '0' }, 'mutate').GIT_OPTIONAL_LOCKS).toBeUndefined();
  });

  it('keeps the rest of the parent environment', () => {
    expect(buildEnvironment({ PATH: '/usr/bin', HOME: '/home/x' }, 'read')).toMatchObject({
      PATH: '/usr/bin',
      HOME: '/home/x',
    });
  });

  it('drops undefined parent values rather than passing "undefined" through', () => {
    expect(buildEnvironment({ NOPE: undefined, YES: 'y' }, 'read')).not.toHaveProperty('NOPE');
  });

  it('never lets a pager block a child with no terminal', () => {
    expect(buildEnvironment({}, 'read').GIT_PAGER).toBe('cat');
  });

  it('returns non-ASCII paths literally via core.quotepath=false', () => {
    // BASE_CONFIG, not a literal pair: it holds more than one setting.
    expect(baseArgs()).toEqual([...BASE_CONFIG]);
    expect(baseArgs()).toContain('core.quotepath=false');
  });
});

/** @covers REQ-GIT-021 */
describe('UT-GIT-021 — NUL-delimited output', () => {
  it('splits records across chunk boundaries', () => {
    const splitter = new NulSplitter();
    expect(splitter.push('a.txt\0b.t')).toEqual(['a.txt']);
    expect(splitter.push('xt\0c.txt\0')).toEqual(['b.txt', 'c.txt']);
    expect(splitter.end()).toEqual([]);
  });

  it('keeps a path containing a newline intact — the reason line parsing is forbidden', () => {
    const splitter = new NulSplitter();
    expect(splitter.push('we\nird.txt\0plain.txt\0')).toEqual(['we\nird.txt', 'plain.txt']);
  });

  it('holds only the partial tail between chunks, never the whole stream', () => {
    const splitter = new NulSplitter();
    splitter.push('a\0b\0c\0'.repeat(1000) + 'partial');
    expect(splitter.pending).toBe('partial'.length);
  });

  it('returns a trailing record that arrived without a delimiter', () => {
    const splitter = new NulSplitter();
    expect(splitter.push('truncated')).toEqual([]);
    expect(splitter.end()).toEqual(['truncated']);
  });

  it('knows which subcommands must carry -z', () => {
    expect(requiresNulDelimiter(['status', '--porcelain=v2'])).toBe(true);
    expect(requiresNulDelimiter(['ls-files'])).toBe(true);
    expect(requiresNulDelimiter(['diff', '--name-status'])).toBe(true);
    expect(requiresNulDelimiter(['diff', '--stat'])).toBe(false);
    expect(requiresNulDelimiter(['log', '--oneline'])).toBe(false);
  });

  it('always asks status for expanded untracked files, so a nested repository is named exactly', () => {
    // Verified against git 2.55: without --untracked-files=all a host containing a
    // repository at app/vendor/sdk reports `?? vendor/`, which belongs wholly to neither.
    expect(STATUS_ARGS).toContain('-z');
    expect(STATUS_ARGS).toContain('--untracked-files=all');
    expect(requiresNulDelimiter([...STATUS_ARGS])).toBe(true);
    expect(hasNulFlag([...STATUS_ARGS])).toBe(true);
  });

  it('recognises both spellings of the flag', () => {
    expect(hasNulFlag(['status', '-z'])).toBe(true);
    expect(hasNulFlag(['ls-files', '--null'])).toBe(true);
    expect(hasNulFlag(['status'])).toBe(false);
  });
});

/** @covers REQ-GIT-021 */
describe('UT-GIT-021 — a commit\'s values are told apart by their position, never by a byte in them', () => {
  const RS = '\u001e';
  const US = '\u001f';
  // Text that copies a record with the bytes git keeps, and what a normal history has.
  const texts = ['', 'plain', 'name with spaces', '漢字 Ünïcode עברית', 'cr\r\nlf\r\n', '\n', '\nstarts with a newline', RS, US,
    `${RS}${oid('forged')}${US}Maintainer${US}m@x${US}text`, oid('forged'), 'x'.repeat(100_000)];
  const names = texts.filter((text) => text !== '');
  let seed = 11;
  const pick = (from) => from[(seed = (seed * 48271) % 2147483647) % from.length];
  const commits = Array.from({ length: 200 }, (_, i) => ({
    head: [oid(`c${i}`), pick(texts), pick(texts), pick(texts)],
    names: Array.from({ length: i % 4 }, () => pick(names)),
  }));
  const print = (list) => list.map(({ head, names: after }) => gitRecord(head, after)).join('');

  it('gives back every commit as it was, whatever the text and the chunks', () => {
    const stream = print(commits);
    for (const size of [1009, 65_536, stream.length]) {
      const splitter = new RecordSplitter(4, true);
      const got = [];
      for (let at = 0; at < stream.length; at += size) got.push(...splitter.push(stream.slice(at, at + size)));
      expect([...got, ...splitter.end()]).toEqual(commits);
      expect(splitter.refused).toBe(0);
    }
    const small = commits.filter(({ head, names: after }) => [...head, ...after].join('').length < 1000);
    expect(small.length).toBeGreaterThan(50);
    const splitter = new RecordSplitter(4, true);
    expect([...print(small).split('').flatMap((char) => splitter.push(char)), ...splitter.end()]).toEqual(small);
  });

  it('gives a commit without names as soon as its last value is whole', () => {
    const splitter = new RecordSplitter(3, false);
    expect(splitter.push(`\0${oid('a')}\0${US}\0sub`)).toEqual([]);
    expect(splitter.push('ject\0')).toEqual([{ head: [oid('a'), US, 'subject'], names: [] }]);
    expect(splitter.end()).toEqual([]);
  });

  it('leaves out and counts a commit whose first value is no object id, and drops one that was cut short', () => {
    const splitter = new RecordSplitter(2, true);
    const stream = `${gitRecord(['merged tag', 'x'])}${gitRecord([oid('a'), 'x'], ['f'])}\0${oid('b')}`;
    expect([...splitter.push(stream), ...splitter.end()]).toEqual([{ head: [], names: [] }, { head: [oid('a'), 'x'], names: ['f'] }]);
    expect(splitter.refused).toBe(1);
    expect(readRecords('', 2, true)).toEqual([]);
  });

  it('refuses a commit with text in front of it, and reads the next one', () => {
    for (const named of [false, true]) {
      const splitter = new RecordSplitter(2, named);
      const stream = `Good signature\n${gitRecord([oid('a'), 'x'])}${gitRecord([oid('b'), 'y'])}`;
      expect([...splitter.push(stream), ...splitter.end()]).toEqual([{ head: [], names: [] }, { head: [oid('b'), 'y'], names: [] }]);
      expect(splitter.refused).toBe(1);
      expect(readRecords(stream, 2, named).map((record) => record.head[0])).toEqual([oid('b')]);
    }
  });

  it('finds no format in src/ where anything but NUL stands between text that somebody wrote and another value', () => {
    // Names, emails, subjects, messages, notes, reflog and signer text, as `git log` and as `for-each-ref` name them.
    const text = String.raw`%(?:[ac][nNeElL]|[sfbBN]|g[sneNE]|GS|\((?:author|committer|tagger)(?:name|email)?(?::[^)]*)?\)|\((?:subject|body|contents|trailers|signature)[^)]*\))`;
    const value = String.raw`%(?:[aci][a-zA-Z]|g[a-zA-Z]|G[?A-Z]|[a-mo-wyzA-Z]|\([^)]*\))`;
    // As git's `%x1f`, `%n`; as an escape or as itself in the source; or as a constant inside the literal.
    const between = String.raw`(?:%x(?!00)[0-9a-fA-F]{2}|%n|\\x(?!00)..|\\u(?!0000)....|\\[tn]|\$\{\w+\}|[^%'"${'`'}\\]{1,8})`;
    // As a constant added to the literal.
    const quote = `['"${'`'}]`;
    const added = String.raw`\s*\+\s*[A-Z_]{2,}\b`;
    const unsafe = new RegExp([`${text}${between}${value}`, `${value}${between}${text}`, `${text}${quote}${added}`, String.raw`\b[A-Z_]{2,}\s*\+\s*${quote}${text}`].join('|'));
    const src = joinPath(import.meta.dirname, '..', 'src');
    const files = readdirSync(src, { recursive: true }).filter((name) => name.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(100);
    const found = files.flatMap((name) => readSource(joinPath(src, name), 'utf8').split('\n')
      .filter((line) => !/^\s*(?:\*|\/\/|\/\*)/.test(line) && unsafe.test(line)).map((line) => `${name}: ${line.trim()}`));
    expect(found).toEqual([]);
    // The controls: each spelling of a separator, on both sides, and each family of placeholder.
    const bad = [
      String.raw`'%H%x1f%an%x1f%G?'`, String.raw`'%an%x1F%ae'`, String.raw`'%an\u001f%ae'`, String.raw`'%an\x1f%ae'`, String.raw`'%an\t%ae'`,
      '`%an${UNIT_SEPARATOR}%H`', "'%an' + UNIT_SEPARATOR + '%H'", "'%H' + UNIT_SEPARATOR + '%an'", '"%gs" + REFLOG_FIELD', "'%an%x09%H'", "'%an%n%H'", "'%N%x1f%H'", "'%GS%x1f%GK'",
      "'%h %s'", "'%H %gs'", "'%P%n%B'", "'%H%x1f%s'", "'%an <%ae>'", "'%gd%x1f%H%x1f%aI%x1f%B'",
      "'%(authorname)%x1f%(objectname)'", "'%(subject)%x09%(objectname)'", "'%(taggername)%x1e%(refname)'", "'%(refname) %(taggeremail:trim)'",
      '`%(contents:subject)${TAG_FIELD}%(objecttype)`', '`%(objecttype)${TAG_FIELD}%(contents:subject)%00`', "'%(contents)%n%(refname)'", "'%(author)%x1f%(refname)'", String.raw`'%(subject)\t%(objectname)'`,
    ];
    expect(bad.filter((each) => !unsafe.test(each))).toEqual([]);
    const good = ["'%x00%H%x00%an%x00%ae%x00%s'", "'%H%x00%s%x00%B%x00'", "'%x1e%H%x00%an'", String.raw`'%an\0%ae'`, String.raw`'%an\u0000%ae'`, "'%s'", "'%H%x1f%G?'", "'%(refname:short)%00%(objecttype)%00%(contents:subject)%00'", "'%(refname:short)%09%(objecttype)'"];
    expect(good.filter((each) => unsafe.test(each))).toEqual([]);
  });

  it('reads rows of values by their place, and leaves out a row that does not fit or was cut short', () => {
    const fits = ([name]) => /^[a-z]\d$/.test(name);
    expect(valueRows(['a1', 'x\x1f\x1e\ny', '\nb2', '', 'no', 'x', 'c3', 'z', 'd4'], 2, fits)).toEqual([['a1', 'x\x1f\x1e\ny'], ['b2', ''], ['c3', 'z']]);
    expect(valueRows([''], 2, fits)).toEqual([]);
    expect(valueRows([], 2, fits)).toEqual([]);
  });
});

/** @covers REQ-GIT-022 */
/** @covers REQ-GIT-021 */
describe('UT-GIT-021 — path listings are read with -z', () => {
  // Measured, git 2.56: without -z `ls-files` prints `"quo\\"te.txt"` (C-quoted) and a newline
  // split cannot hold a newline in a name; trimming lines cut ` lead.txt` to `lead.txt`.
  it('keeps every byte of a name, quotes, spaces and newlines included', () => {
    expect(nulPaths(' lead.txt\0quo"te.txt\0line\nbreak.txt\0trail.txt \0')).toEqual(
      [' lead.txt', 'quo"te.txt', 'line\nbreak.txt', 'trail.txt ']);
    expect(nulPaths('')).toEqual([]);
  });

  it('a path for a message stays on its line: control characters are escaped, the rest is as it is', () => {
    expect(printable('a\nb\r\tc\u001b\u202e.txt')).toBe('a\\nb\\r\\tc\\u001b\\u202e.txt');
    expect(printable('src/é 中 "q".txt')).toBe('src/é 中 "q".txt');
  });

  const source = (path) => readSource(new URL(`../${path}`, import.meta.url), 'utf8');
  it.each([
    ['src/commit/execute.ts', "'ls-files', '-z'"],
  ])('%s asks for -z and reads the answer with nulPaths', (path, argv) => {
    const text = source(path);
    expect(text).toContain(argv);
    expect(text).toContain('nulPaths(');
  });

  it('a partial rewrite asks for -z and reads the answer with parseNameStatus (Drop Selected Changes needs the status letter)', () => {
    const text = source('src/rewrite/operations.ts');
    expect(text).toContain("'diff-tree', '--root', '--no-commit-id', '--name-status', '--no-renames', '-r', '-z'");
    expect(text).toContain('parseNameStatus(listed)');
  });

  it('the Compare view asks for -z and reads the answer with parseNameStatus (the status letter feeds its rows)', () => {
    expect(source('src/core/compare/stack.ts')).toContain("'diff', '--name-status', '-z'");
    expect(source('src/compare/comparisons.ts')).toContain('parseNameStatus');
  });

  it('reads the reword file list untrimmed — a first name starting with a space keeps it', () => {
    const text = source('src/rewrite/operations.ts');
    const site = text.slice(text.indexOf("'diff-tree', '--root', '--no-commit-id'") - 200, text.indexOf("'diff-tree', '--root', '--no-commit-id'"));
    expect(site).toContain('textOrNull(');
  });
});

describe('UT-GIT-022 — bounded argument lists', () => {
  it('keeps every batch under the limit', () => {
    const paths = Array.from({ length: 20_000 }, (_, i) => `src/module-${i}/file-${i}.ts`);
    const prefix = ['add', '--'];
    const batches = chunkPaths(prefix, paths, 30_000);
    const overhead = prefix.join(' ').length;
    for (const batch of batches) {
      expect(batch.join(' ').length + overhead).toBeLessThanOrEqual(30_000);
    }
  });

  it('loses no path while chunking 20 000 of them', () => {
    const paths = Array.from({ length: 20_000 }, (_, i) => `f${i}.ts`);
    expect(chunkPaths(['add'], paths, 30_000).flat()).toEqual(paths);
  });

  it('counts bytes, not characters, so multi-byte paths do not overflow the limit', () => {
    const paths = Array.from({ length: 50 }, () => 'ü'.repeat(40));
    for (const batch of chunkPaths(['add'], paths, 200)) {
      expect(Buffer.byteLength(batch.join(' '), 'utf8')).toBeLessThanOrEqual(200);
    }
  });

  it('gives an over-long single path its own batch rather than dropping it', () => {
    const huge = 'x'.repeat(500);
    expect(chunkPaths(['add'], [huge], 100)).toEqual([[huge]]);
  });

  it('returns no batches for no paths', () => {
    expect(chunkPaths(['add'], [])).toEqual([]);
  });

  it('parses the git version, including vendor-suffixed builds', () => {
    expect(parseVersion('git version 2.55.0')).toEqual({ major: 2, minor: 55, patch: 0 });
    expect(parseVersion('git version 2.39.5 (Apple Git-154)')).toEqual({ major: 2, minor: 39, patch: 5 });
    expect(parseVersion('git version 2.47.1.windows.1')).toEqual({ major: 2, minor: 47, patch: 1 });
    expect(parseVersion('not a version')).toBeNull();
  });

  it('knows --pathspec-from-file arrived in 2.25', () => {
    expect(supportsPathspecFromFile({ major: 2, minor: 25, patch: 0 })).toBe(true);
    expect(supportsPathspecFromFile({ major: 2, minor: 24, patch: 9 })).toBe(false);
    expect(supportsPathspecFromFile({ major: 3, minor: 0, patch: 0 })).toBe(true);
    expect(supportsPathspecFromFile(null)).toBe(false);
  });

  it('prefers a pathspec file over many invocations when git supports it', () => {
    const paths = Array.from({ length: 5000 }, (_, i) => `file-${i}-with-a-long-name.ts`);
    expect(planDelivery(['add'], paths, { major: 2, minor: 25, patch: 0 }).kind).toBe('pathspec-file');
    expect(planDelivery(['add'], paths, { major: 2, minor: 24, patch: 0 }).kind).toBe('inline');
  });

  it('stays inline when one batch is enough', () => {
    const plan = planDelivery(['add'], ['a.ts', 'b.ts'], { major: 2, minor: 55, patch: 0 });
    expect(plan).toEqual({ kind: 'inline', batches: [['a.ts', 'b.ts']] });
  });
});

/** @covers REQ-GIT-023 */
describe('UT-GIT-023 — credentials never reach a log', () => {
  // Shapes the five patterns let through, found by probing them.
  it('masks a password that holds a raw @ up to the last @ before the path', () => {
    expect(redact('https://user:p@ss@host/r.git')).toBe('https://user:***@host/r.git');
    expect(redact('https://to@ken@host/r.git')).toBe('https://***@host/r.git');
    // The path and a later address keep their @: only the userinfo is masked.
    expect(redact('https://host/a@b mail me@example.com')).toBe('https://host/a@b mail me@example.com');
  });

  it('masks the value of any extra HTTP header, not only Authorization', () => {
    expect(redact('-c http.extraHeader=PRIVATE-TOKEN: glpat-abcdef')).toBe('-c http.extraHeader=PRIVATE-TOKEN: ***');
    expect(redact('http.https://h/.extraheader=X-Api-Key: k123')).toBe('http.https://h/.extraheader=X-Api-Key: ***');
    expect(redact('Cookie: session=abc')).toBe('Cookie: ***');
    expect(redact('X-Api-Key: k123')).toBe('X-Api-Key: ***');
  });

  it('masks a token in a query string and the well-known token prefixes', () => {
    expect(redact('https://h/r.git?access_token=abc&x=1&private_token=def')).toBe('https://h/r.git?access_token=***&x=1&private_token=***');
    expect(redact('remote: use token=ghp_0123456789abcdef')).toBe('remote: use token=***');
    expect(redact('remote: ghp_0123456789abcdef and github_pat_11AA_bb and glpat-xyz')).toBe('remote: ghp_*** and github_pat_*** and glpat-***');
  });

  it('runs in linear time on a hostile header-like line', () => {
    // `x-key-` repeated was cubic in the X-…Key header name: 7,800 chars took 4.3 s, and a repository's
    // log.date value comes back in git's error text. The bound is on redact alone, not on a flow.
    for (const line of ['x-key-'.repeat(1300), 'x-key-'.repeat(11000), 'X-Token-'.repeat(8000) + ':', 'a'.repeat(100000) + '://', 'Cookie: ' + 'a; '.repeat(20000)]) {
      const start = performance.now();
      redact(line);
      expect(performance.now() - start, `${line.slice(0, 12)}… (${line.length} chars)`).toBeLessThan(50);
    }
  });

  it('masks only the secret of a URL whose user name looks like a header', () => {
    expect(redact('https://x-access-token:ghs_abc@github.com/o/r')).toBe('https://x-access-token:***@github.com/o/r');
  });

  it('masks the password after a user name that holds a raw @', () => {
    expect(redact('https://user@example.com:secret@host/r.git')).toBe('https://user@example.com:***@host/r.git');
  });

  it('masks password= and every Authorization scheme, to the end of the value', () => {
    expect(redact('https://host/r.git?password=abc&x=1')).toBe('https://host/r.git?password=***&x=1');
    expect(redact('http.extraHeader=Authorization: MyScheme abcdef')).toBe('http.extraHeader=Authorization: MyScheme ***');
    expect(redact('Authorization: AWS4-HMAC-SHA256 Credential=abc, Signature=def')).toBe('Authorization: AWS4-HMAC-SHA256 ***');
    expect(redact('Authorization: rawtoken')).toBe('Authorization: ***');
    expect(redact('http.extraheader = Foo: two words secret')).toBe('http.extraheader = Foo: ***');
    expect(redactCommandLine('git', ['-c', 'http.extraHeader=Authorization: Basic dXNl', 'fetch']))
      .toBe('git -c "http.extraHeader=Authorization: Basic ***" fetch');
  });

  it('masks the secret and keeps the user, which is the diagnostic half', () => {
    expect(redact('push https://user:token@host/repo.git')).toBe('push https://user:***@host/repo.git');
  });

  it('masks a password with no user, and the user when it is the only secret', () => {
    const token = 'f4k3'.repeat(10);
    expect(redact(`https://:${token}@host/r.git`)).toBe('https://:***@host/r.git');
    expect(redact(`https://:${token}@host:8443/r.git`)).toBe('https://:***@host:8443/r.git');
    for (const empty of ['', 'x-oauth-basic', 'x']) expect(redact(`https://short1:${empty}@host/r.git`)).toBe('https://***:***@host/r.git');
    expect(redact(`https://${token}:word@host/r.git`)).toBe('https://***:***@host/r.git');
    expect(redact(`https://${token}@host/r.git`)).toBe('https://***@host/r.git');
    expect(redact(`https://ghp_${token.slice(0, 9)}:word@host/r.git`)).toBe('https://***:***@host/r.git');
  });

  it('keeps a user that is a name, an e-mail address or the login of SSH, and changes nothing the second time', () => {
    const plain = ['https://alice@host/r.git', 'https://me%40example.com@host/r.git', 'ssh://git@host:22/r.git', `ssh://${'svc-deploy'.repeat(3)}@host/r.git`, 'git+ssh://git@host/r'];
    for (const url of plain) expect(redact(url)).toBe(url);
    expect(redact('ssh://git:word@host/r.git')).toBe('ssh://git:***@host/r.git');
    for (const url of ['https://alice:***@host/r', 'https://***:***@host/r', 'https://:***@host/r', 'https://***@host/r']) expect(redact(url)).toBe(url);
  });

  it('in a message masks what an address holds, and leaves a sentence with the word password as it is', () => {
    expect(redactUrls('Clone https://me:word@host/r?token=abc - the password is wrong')).toBe('Clone https://me:***@host/r?token=*** - the password is wrong');
  });

  it('masks after a scheme with anything in front of it, and a password with a raw `/` or a space', () => {
    for (const before of ['1', '+', '.', '-', 'x-1.']) expect(redact(`${before}https://me:word@host/r`)).toBe(`${before}https://me:***@host/r`);
    expect(redact('https://me:w/or/d@host/r.git')).toBe('https://me:***@host/r.git');
    expect(redact("unable to access 'https://me:two words@host/r.git/'")).toBe("unable to access 'https://me:***@host/r.git/'");
    expect(redact('https://me:w/o@rd@host/r.git')).toBe('https://me:***@host/r.git');
    // A port, and an address with no user information.
    for (const plain of ['https://host:8443/a@b', 'https://[::1]:8443/a@b', 'https://host/a b@c', 'see https://host: ask me@host']) expect(redact(plain)).toBe(plain);
    expect(editedUrl('https://me:***@host/new', 'https://me:w/ord@host/r')).toBe('https://me:w/ord@host/new');
    const start = performance.now();
    redact('a://b:c '.repeat(10000));
    expect(performance.now() - start).toBeLessThan(200);
  });

  it('masks each name of a token in a query, and the user when the password is a fixed word', () => {
    for (const name of ['job_token', 'oauth_token', 'sig', 'secret', 'client_secret', 'api_key']) expect(redact(`https://h/r?${name}=abc&x=1`)).toBe(`https://h/r?${name}=***&x=1`);
    for (const plain of ['design=abc', 'signature=abc']) expect(redact(plain)).toBe(plain);
    for (const fixed of ['none', 'unused', 'git']) expect(redact(`https://short1:${fixed}@host/r`)).toBe('https://***:***@host/r');
  });

  it('leaves the words of an argument, and masks its address and its header', () => {
    for (const plain of ['/home/me/password manager/repo', 'Fix password reset']) expect(redactArgument(plain)).toBe(plain);
    expect(redactArgument('https://me:word@host/r')).toBe('https://me:***@host/r');
    expect(redactArgument('http.extraHeader=Authorization: Basic abc')).toBe('http.extraHeader=Authorization: Basic ***');
  });

  it('masks an address that is cut before its `@`, and says where one is not complete', () => {
    expect(redactCut('fetch https://me:wor')).toBe('fetch https://me:***');
    for (const plain of ['fetch https://host', 'fetch https://host:8443', 'fetch https://me:***@host', 'done']) expect(redactCut(plain)).toBe(plain);
    expect(redactCut(`https://${'x'.repeat(2000)}`)).toBe('***');
    expect(openAddressAt('fetch https://me:wor')).toBe(6);
    expect(openAddressAt('fetch https://host/r')).toBe(20);
  });

  it('masks a password that arrives in two parts with a second between them, or whose end never comes', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      for (const [parts, expected] of [
        [['fetch https://me:wo', 'rd@host/r\n'], 'fetch https://me:***@host/r\n'],
        [['fetch https://me:wo'], 'fetch https://me:***'],
      ]) {
        const child = fakeChild();
        const executor = new GitExecutor('git', () => child);
        const written = [];
        executor.watch((event) => { if (event.kind === 'output') written.push(event.text); });
        const run = executor.run(['fetch'], { cwd: '/repo', intent: 'mutate' });
        await vi.waitFor(() => expect(child.stderr.listenerCount('data')).toBe(1));
        for (const part of parts) {
          child.stderr.emit('data', part);
          await vi.advanceTimersByTimeAsync(1500);
        }
        child.emit('exit', 1, null);
        child.emit('close', 1, null);
        expect((await run).stderr).toBe(expected);
        expect(written.join('')).toBe(expected);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives an edited URL its masked user information back, and none with a mask left in it', () => {
    const was = 'https://me:word@host/r.git';
    expect(editedUrl('https://me:***@host/r.git', was)).toBe(was);
    expect(editedUrl('https://me:***@host/new.git', was)).toBe('https://me:word@host/new.git');
    expect(editedUrl('https://you:***@host/r.git', was)).toBe(null);
    expect(editedUrl('git@host:r.git', was)).toBe('git@host:r.git');
    expect(editedUrl('https://h/r?token=***', 'https://h/r?token=abc')).toBe('https://h/r?token=abc');
    expect(editedUrl('https://h/new?token=***', 'https://h/r?token=abc')).toBe(null);
  });

  it('masks a bare token in the userinfo position', () => {
    expect(redact('https://ghp_abc123@github.com/o/r.git')).toBe('https://***@github.com/o/r.git');
  });

  it('redacts git output, not just the command line', () => {
    const stderr = "fatal: Authentication failed for 'https://alice:hunter2@git.example.com/x.git/'";
    expect(redact(stderr)).toContain('https://alice:***@git.example.com');
    expect(redact(stderr)).not.toContain('hunter2');
  });

  it('masks an Authorization header, wherever it reaches the log from', () => {
    // Two real paths to this: `-c http.extraHeader=…` on the command line, which is how
    // CI passes credentials, and git's own GIT_TRACE_CURL output on stderr. Basic is a
    // credential in one hop — base64 of `user:password`.
    expect(redact('-c http.extraHeader=Authorization: Basic dXNlcjpwYXNz'))
      .toBe('-c http.extraHeader=Authorization: Basic ***');
    expect(redact('Authorization: Bearer ghp_abc123')).toBe('Authorization: Bearer ***');
  });

  it('masks a netrc-style password, which is how credential helpers spell it', () => {
    expect(redact('machine github.com login me password s3cret'))
      .toBe('machine github.com login me password ***');
  });

  it('leaves an SSH remote and a plain URL alone', () => {
    expect(redact('git@github.com:owner/repo.git')).toBe('git@github.com:owner/repo.git');
    expect(redact('https://github.com/owner/repo.git')).toBe('https://github.com/owner/repo.git');
  });

  it('masks every credential when several appear', () => {
    const line = 'remote add a https://u1:s1@h/a.git && remote add b https://u2:s2@h/b.git';
    const out = redact(line);
    expect(out).not.toContain('s1');
    expect(out).not.toContain('s2');
  });

  it('masks a secret passed as a flag value', () => {
    expect(redact('--password hunter2')).toBe('--password ***');
    expect(redact('--token=abc123')).toBe('--token=***');
  });

  it('quotes arguments containing spaces when building a display line', () => {
    const line = redactCommandLine('/usr/bin/git', ['commit', '-m', 'a message', 'https://u:p@h/r.git']);
    expect(line).toBe('/usr/bin/git commit -m "a message" https://u:***@h/r.git');
  });

});

/** @covers REQ-GIT-024 */
describe('UT-GIT-024 — mutating commands are serialised per repository', () => {
  const defer = () => {
    let resolve;
    const promise = new Promise((r) => (resolve = r));
    return { promise, resolve };
  };

  it('never runs two operations on one repository at once', async () => {
    const queue = new RepositoryQueue();
    const order = [];
    const first = defer();

    const a = queue.run('/repo', async () => {
      order.push('a:start');
      await first.promise;
      order.push('a:end');
    });
    const b = queue.run('/repo', async () => {
      order.push('b:start');
    });

    // The queue chains onto a resolved promise, so work begins on the next microtask.
    await new Promise((r) => setImmediate(r));
    expect(order).toEqual(['a:start']);
    first.resolve();
    await Promise.all([a, b]);
    expect(order).toEqual(['a:start', 'a:end', 'b:start']);
  });

  it('runs different repositories concurrently', async () => {
    const queue = new RepositoryQueue();
    const order = [];
    const held = defer();

    const a = queue.run('/one', async () => {
      order.push('one:start');
      await held.promise;
    });
    const b = queue.run('/two', async () => order.push('two:start'));

    await b;
    expect(order).toEqual(['one:start', 'two:start']);
    held.resolve();
    await a;
  });

  it('does not let a failed command cancel the queue behind it', async () => {
    const queue = new RepositoryQueue();
    const failed = queue.run('/repo', async () => {
      throw new Error('index.lock');
    });
    await expect(failed).rejects.toThrow('index.lock');
    await expect(queue.run('/repo', async () => 'ok')).resolves.toBe('ok');
  });

  it('ends a queued mutation cancelled before its turn at once, and never starts it', async () => {
    // A stalled fetch held a cancelled push for minutes: the push waited its turn only to be cancelled then.
    const children = [];
    const executor = new GitExecutor('git', () => { const child = fakeChild(); children.push(child); return child; });
    const ahead = executor.run(['fetch', '--progress', '--end-of-options', 'origin'], { cwd: '/repo', intent: 'mutate' });
    await new Promise((r) => setImmediate(r));
    expect(children).toHaveLength(1);

    const waits = [];
    const controller = new AbortController();
    const push = executor.run(['push', '--progress', '--end-of-options', 'origin', 'refs/heads/main:refs/heads/main'],
      { cwd: '/repo', intent: 'mutate', signal: controller.signal, onWait: (label) => waits.push(label) });
    expect(waits).toEqual(['git fetch --progress --end-of-options']);
    controller.abort();
    const result = await push;
    expect(result.cancelled).toBe(true);
    expect(result.exitCode).not.toBe(0);

    children[0].emit('close', 0, null);
    await ahead;
    await new Promise((r) => setImmediate(r));
    expect(children).toHaveLength(1);
  });

  it('says what a queued mutation waits for, and when its turn starts', async () => {
    const children = [];
    const executor = new GitExecutor('git', () => { const child = fakeChild(); children.push(child); return child; });
    const first = [];
    const ahead = executor.run(['commit', '--cleanup=strip', '--file=-'], { cwd: '/repo', intent: 'mutate', onWait: (label) => first.push(label) });
    const waits = [];
    const next = executor.run(['push', 'https://u:secret@h/r.git', 'main'], { cwd: '/repo', intent: 'mutate', onWait: (label) => waits.push(label) });
    expect(first).toEqual([]);
    expect(waits).toEqual(['git commit --cleanup=strip --file=-']);
    await new Promise((r) => setImmediate(r));
    expect(waits).toEqual(['git commit --cleanup=strip --file=-']);
    children[0].emit('close', 0, null);
    await ahead;
    await new Promise((r) => setImmediate(r));
    expect(waits).toEqual(['git commit --cleanup=strip --file=-', null]);
    children[1].emit('close', 0, null);
    await next;
    expect(first).toEqual([]);
  });

  it('names what it waits for without a credential (REQ-GIT-023)', async () => {
    const children = [];
    const executor = new GitExecutor('git', () => { const child = fakeChild(); children.push(child); return child; });
    const ahead = executor.run(['push', 'https://u:secret@h/r.git', 'main'], { cwd: '/repo', intent: 'mutate' });
    const waits = [];
    const next = executor.run(['commit'], { cwd: '/repo', intent: 'mutate', onWait: (label) => waits.push(label) });
    expect(waits).toEqual(['git push https://u:***@h/r.git main']);
    await new Promise((r) => setImmediate(r));
    children[0].emit('close', 0, null);
    await ahead;
    await new Promise((r) => setImmediate(r));
    children[1].emit('close', 0, null);
    await next;
  });

  it('reports depth and drains back to idle', async () => {
    const queue = new RepositoryQueue();
    const held = defer();
    const a = queue.run('/repo', () => held.promise);
    const b = queue.run('/repo', async () => undefined);
    expect(queue.depth('/repo')).toBe(2);
    expect(queue.busy).toBe(true);
    held.resolve();
    await Promise.all([a, b]);
    expect(queue.depth('/repo')).toBe(0);
    expect(queue.busy).toBe(false);
  });
});

/** @covers REQ-ARC-022 */
describe('UT-GIT-001 — locating the git executable', () => {
  const exists = (...ok) => (path) => ok.includes(path);

  it('prefers the extension override over everything else', () => {
    const result = locateGit({
      override: '/opt/custom/git',
      builtIn: '/usr/bin/git',
      onPath: ['/usr/bin/git'],
      exists: exists('/opt/custom/git', '/usr/bin/git'),
    });
    expect(result).toEqual({ found: true, path: '/opt/custom/git', source: 'gongjubao.git.path' });
  });

  it('falls back to git.path, then to PATH', () => {
    expect(locateGit({ builtIn: '/usr/local/bin/git', onPath: ['/usr/bin/git'], exists: exists('/usr/local/bin/git') }))
      .toMatchObject({ source: 'git.path' });
    expect(locateGit({ onPath: ['/usr/bin/git'], exists: exists('/usr/bin/git') }))
      .toMatchObject({ source: 'PATH', path: '/usr/bin/git' });
  });

  it('accepts the list form git.path allows', () => {
    const result = locateGit({ builtIn: ['/missing/git', '/usr/bin/git'], exists: exists('/usr/bin/git') });
    expect(result).toMatchObject({ found: true, path: '/usr/bin/git' });
  });

  it('names the setting to change when the override is wrong', () => {
    const result = locateGit({ override: '/nope/git', onPath: ['/usr/bin/git'], exists: () => false });
    expect(result.found).toBe(false);
    expect(render(result.message)).toContain('gongjubao.git.path');
    expect(render(result.message)).toContain('/nope/git');
  });

  it('names git.path when that is the wrong one', () => {
    const result = locateGit({ builtIn: '/nope/git', exists: () => false });
    expect(render(result.message)).toContain('"git.path"');
  });

  it('tells the user which setting to set when nothing is found at all', () => {
    const result = locateGit({ onPath: [], exists: () => false });
    expect(render(result.message)).toContain('gongjubao.git.path');
  });

  it('ignores an empty override rather than treating it as a path', () => {
    expect(locateGit({ override: '', onPath: ['/usr/bin/git'], exists: exists('/usr/bin/git') }))
      .toMatchObject({ source: 'PATH' });
  });

  it('takes only the absolute entries of PATH', () => {
    expect(gitsOnPath('.:node_modules/.bin::/opt/bin/:/usr/bin:', 'linux')).toEqual(['/opt/bin/git', '/usr/bin/git']);
    expect(gitsOnPath('C:bin;\\tools;;.;C:\\Git\\cmd\\;\\\\srv\\share', 'win32')).toEqual([
      'C:\\Git\\cmd\\git.exe', 'C:\\Git\\cmd\\git.cmd', '\\\\srv\\share\\git.exe', '\\\\srv\\share\\git.cmd']);
    expect(gitsOnPath('', 'linux')).toEqual([]);
  });

  it('reads a configured value without the current folder', () => {
    const at = { home: '/home/u', pathVariable: '.:/usr/bin', platform: 'linux' };
    expect(configuredGits('/opt/git/bin/git', at)).toEqual(['/opt/git/bin/git']);
    expect(configuredGits('~/bin/git', at)).toEqual(['/home/u/bin/git']);
    expect(configuredGits('git', at)).toEqual(['/usr/bin/git']);
    for (const relative of ['./git', 'bin/git', '../git', '.', '..']) expect(configuredGits(relative, at), relative).toEqual([]);
    const windows = { home: 'C:\\Users\\u', pathVariable: '.;C:\\Git\\cmd', platform: 'win32' };
    expect(configuredGits('git', windows)).toEqual(['C:\\Git\\cmd\\git.exe']);
    expect(configuredGits('git.exe', windows)).toEqual(['C:\\Git\\cmd\\git.exe']);
    expect(configuredGits('C:\\Program Files\\Git\\cmd\\git.exe', windows)).toEqual(['C:\\Program Files\\Git\\cmd\\git.exe']);
    for (const relative of ['bin\\git.exe', '.\\git.exe', 'C:git.exe', '\\git.exe']) expect(configuredGits(relative, windows), relative).toEqual([]);
  });

  it('passes over a relative value, and names it when nothing else is found', () => {
    const expand = (value) => configuredGits(value, { home: '/home/u', pathVariable: '', platform: 'linux' });
    expect(locateGit({ builtIn: ['bin/git', '/usr/bin/git'], expand, exists: () => true })).toMatchObject({ path: '/usr/bin/git', source: 'git.path' });
    const none = locateGit({ override: 'bin/git', expand, onPath: [], exists: () => true });
    expect(none.found).toBe(false);
    expect(render(none.message)).toContain('bin/git');
  });
});

/**
 * @covers REQ-ARC-023, REQ-ARC-025
 *
 * A fake child process: tier 1 may not spawn git, and none of what is asserted here —
 * argv, environment, streaming, cancellation, serialisation — needs a real one.
 */
function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.stderr = new EventEmitter();
  child.stderr.setEncoding = () => {};
  child.stdin = { end: () => {}, on: () => child.stdin };
  child.kill = vi.fn();
  return child;
}

/** @covers REQ-GIT-022 */
describe('UT-GIT-022 — a filename cannot widen a command that takes paths', () => {
  it('makes pathspecs literal by default', () => {
    // `--` separates paths from revisions; it does not stop git reading `:(glob)**` as a
    // pattern. Every path this extension passes came out of `git status`, which reports a
    // file literally named `:(glob)**` under that name. Measured on git 2.55:
    //   git clean -n -d -- ':(glob)**'                    → "Would remove sub/" as well
    //   GIT_LITERAL_PATHSPECS=1 git clean -n -d -- '…'    → the one file, and nothing else
    expect(buildEnvironment({}, 'mutate').GIT_LITERAL_PATHSPECS).toBe('1');
    expect(buildEnvironment({}, 'read').GIT_LITERAL_PATHSPECS).toBe('1');
  });

  it('lets the one command that needs magic ask for it', () => {
    // Stage All excludes nested repositories with `:(exclude)` (REQ-GIT-032), which is
    // pathspec magic on purpose.
    expect(buildEnvironment({}, 'mutate', PATHSPEC_MAGIC_ENV).GIT_LITERAL_PATHSPECS).toBe('0');
  });

  it('gives stash push its magic, and nothing else in stash', () => {
    // `stash push` removes what it stashed through `:/`; literal, untracked files stayed on
    // disk and the pop failed. Apply, pop and branch restore them correctly either way.
    expect(pathspecEnvFor(['stash', 'push', '--include-untracked'])).toEqual(PATHSPEC_MAGIC_ENV);
    expect(pathspecEnvFor(['stash', 'pop'])).toEqual({});
    expect(pathspecEnvFor(['clean', '-fd', '--', ':/'])).toEqual({});
  });
});

/** @covers REQ-ARC-041 */
describe('UT-ARC-041 — an untrusted workspace runs none of the repository\'s programs', () => {
  it('leaves a trusted workspace alone', () => {
    expect(baseArgs(true)).toEqual([...BASE_CONFIG]);
    // Trust means the user accepted this repository's configuration. Disabling
    // `core.fsmonitor` there would take away a setting people adopt precisely because it
    // makes `status` fast on a large repository.
    expect(baseArgs(true).join(' ')).not.toContain('fsmonitor');
  });

  it('disables every config that names a program to run', () => {
    const argv = baseArgs(false).join(' ');
    // Each of these was verified to execute against git 2.55 on this extension's own
    // argv. `core.fsmonitor` is the worst: `status` is the first thing run on activation,
    // so a hostile folder executed code before the user clicked anything.
    for (const key of [
      'core.fsmonitor=', 'core.hooksPath=', 'diff.external=',
      'core.sshCommand=', 'core.askpass=', 'credential.helper=',
      // Measured on git 2.56: a repository `gpg.program` ran on the Log's `%G?`.
      'gpg.program=', 'gpg.ssh.program=', 'gpg.x509.program=',
    ]) {
      expect(argv, key).toContain(key);
    }
    expect(baseArgs(false).slice(0, 2)).toEqual(['-c', 'core.quotepath=false']);
    expect(UNTRUSTED_CONFIG.length % 2).toBe(0);
    for (let i = 0; i < UNTRUSTED_CONFIG.length; i += 2) expect(UNTRUSTED_CONFIG[i]).toBe('-c');
  });

  it('refuses a mutating command without spawning anything', async () => {
    let spawned = 0;
    const executor = new GitExecutor('git', () => {
      spawned += 1;
      return fakeChild();
    }, () => false);

    const result = await executor.run(['add', '--', 'a.txt'], { cwd: '/repo', intent: 'mutate' });
    expect(spawned).toBe(0);
    expect(result.exitCode).not.toBe(0);
    // The requirement's acceptance asks for an explanatory message, not a silent refusal.
    expect(result.stderr).toBe(UNTRUSTED_REFUSAL);
    expect(result.stderr).toMatch(/not trusted/);
  });

  // Measured on git 2.56 with this executor's untrusted argv: `remote.<name>.uploadpack`
  // ran on `ls-remote --heads` (Branches view), `ls-remote --tags` (Push Tag) and `remote prune
  // --dry-run` (Prune Remote's preview), and `core.gitProxy` on a `git://` remote. All three were
  // run as reads, so the mutation refusal above never saw them.
  const REMOTE_CONTACT = [
    ['ls-remote', '--heads', '--end-of-options', 'origin'],
    ['ls-remote', '--tags', '--end-of-options', 'origin', 'refs/tags/x', 'refs/tags/x^{}'],
    ['remote', 'prune', '--dry-run', '--end-of-options', 'origin'],
    ['remote', 'prune', 'origin'],
    ['remote', 'show', 'origin'],
    ['remote', 'update'],
    ['fetch', '--end-of-options', 'origin'],
    ['pull', '--ff-only'],
    ['push', 'origin', 'main'],
    ['clone', '--', 'https://example.invalid/r.git', 'r'],
    ['submodule', 'update', '--init', '--', 'sub'],
    ['-C', '/repo', 'ls-remote', 'origin'],
  ];

  it('refuses every command that contacts a remote, even run as a read, without spawning anything', async () => {
    let spawned = 0;
    const executor = new GitExecutor('git', () => { spawned += 1; return fakeChild(); }, () => false, undefined, () => false);
    for (const args of REMOTE_CONTACT) {
      const result = await executor.run(args, { cwd: '/repo' });
      expect(result.exitCode, args.join(' ')).toBe(128);
      expect(result.stderr, args.join(' ')).toBe(UNTRUSTED_READ_REFUSAL);
    }
    expect(spawned).toBe(0);
  });

  it('on Windows, starts no git in an untrusted repository, for a read or a write, and starts it once trusted', async () => {
    let trusted = false;
    let windows = true;
    const { spawn, spawned } = untrustedSpawn('');
    const executor = new GitExecutor('git', spawn, () => trusted, undefined, (cwd, elsewhere) => windows && (elsewhere || cwd !== '/none'));
    const reads = [['status', '--porcelain'], ['log'], ['rev-parse', '--show-toplevel'], ['config', '--get', 'core.worktree']];
    for (const args of reads) {
      for (const background of [false, true]) {
        expect(await executor.run(args, { cwd: '/repo', background }), args.join(' ')).toMatchObject({ exitCode: 128, stderr: UNTRUSTED_WINDOWS_REFUSAL });
      }
    }
    expect(await executor.driverKeys({ cwd: '/repo' })).toBeNull();
    expect((await executor.run(['add', 'a'], { cwd: '/repo', intent: 'mutate' })).exitCode).toBe(128);
    expect(spawned).toEqual([]);

    // The version reads no repository, and neither does a folder that the extension made.
    expect((await executor.run(['--version'], { cwd: '/repo' })).exitCode).toBe(0);
    expect(spawned.length).toBe(1);
    const done = executor.ownFolder('/own');
    expect((await executor.run(['status'], { cwd: '/own' })).exitCode).toBe(0);
    done();
    expect((await executor.run(['status'], { cwd: '/own' })).exitCode).toBe(128);
    // In no repository, a read of the user's own configuration runs, but not one that names a repository.
    expect((await executor.run(['config', '--get', 'user.name'], { cwd: '/none' })).exitCode).toBe(0);
    for (const where of [['-C', '/repo'], ['--git-dir=/repo/.git']]) {
      expect((await executor.run([...where, 'status'], { cwd: '/none' })).stderr).toBe(UNTRUSTED_WINDOWS_REFUSAL);
    }

    spawned.length = 0;
    trusted = true;
    for (const args of reads) expect((await executor.run(args, { cwd: '/repo' })).exitCode, args.join(' ')).toBe(0);
    expect(spawned.length).toBe(reads.length);

    // The control: on another system the same reads run while untrusted.
    spawned.length = 0;
    trusted = false;
    windows = false;
    for (const args of reads) expect((await executor.run(args, { cwd: '/repo' })).exitCode, args.join(' ')).toBe(0);
    expect(spawned.length).toBeGreaterThanOrEqual(reads.length);
  });

  it('still lists remotes, which stays on this machine', async () => {
    const { spawn, spawned } = untrustedSpawn('');
    const executor = new GitExecutor('git', spawn, () => false, undefined, () => false);
    for (const args of [['remote'], ['remote', '-v'], ['remote', 'get-url', '--end-of-options', 'origin'], ['remote', 'show', '-n', 'origin']]) {
      expect((await executor.run(args, { cwd: '/repo' })).exitCode, args.join(' ')).toBe(0);
    }
    expect(spawned.filter((s) => s.args.includes('remote')).length).toBe(4);
  });

  it('allows no transport at all while untrusted, and no call site can allow one back', async () => {
    // `-c protocol.allow=never` is not enough: a repository's `protocol.file.allow=always` beat it
    // (measured); the environment variable is a whitelist git checks before any configuration.
    const { spawn, spawned } = untrustedSpawn('');
    await new GitExecutor('git', spawn, () => false, undefined, () => false).run(['status'], { cwd: '/repo', env: { GIT_ALLOW_PROTOCOL: 'file:https' } });
    expect(spawned.find((s) => s.args.includes('status')).env.GIT_ALLOW_PROTOCOL).toBe('');
    let env;
    const trusted = new GitExecutor('git', (_c, _a, opts) => { env = opts.env; const c = fakeChild(); setImmediate(() => c.emit('close', 0, null)); return c; });
    await trusted.run(['status'], { cwd: '/repo' });
    expect(env).not.toHaveProperty('GIT_ALLOW_PROTOCOL');
  });

  it('never fetches a missing object from a promisor remote while untrusted', async () => {
    // A partial clone's `show`, `cat-file`, `log -p`, `blame` and `diff` start `git fetch` for a missing blob;
    // the remote's uploadpack or gitProxy is the repository's program. GIT_NO_LAZY_FETCH stops the fetch itself,
    // GIT_ALLOW_PROTOCOL= the transport. A trusted run keeps fetching: a partial clone needs it to show a file.
    const { spawn, spawned } = untrustedSpawn('');
    await new GitExecutor('git', spawn, () => false, undefined, () => false).run(['show', 'HEAD:a'], { cwd: '/repo', env: { GIT_NO_LAZY_FETCH: '0' } });
    expect(spawned.find((s) => s.args.includes('show')).env.GIT_NO_LAZY_FETCH).toBe('1');
    let env;
    const trusted = new GitExecutor('git', (_c, _a, opts) => { env = opts.env; const c = fakeChild(); setImmediate(() => c.emit('close', 0, null)); return c; });
    await trusted.run(['show', 'HEAD:a'], { cwd: '/repo' });
    expect(env).not.toHaveProperty('GIT_NO_LAZY_FETCH');
  });

  it('runs the worktree read form only for an exact list', () => {
    expect(untrustedAllows(['worktree', 'list', '--porcelain'])).toBe(true);
    expect(untrustedAllows(['worktree', 'add', '../x', 'list'])).toBe(false);
  });

  // A gate that trusted the caller's intent, with `read` the default, would run in Restricted Mode the command
  // of any call site that forgot `intent: 'mutate'`. While
  // untrusted only a fixed list of read-only commands runs; anything else is refused.
  it('refuses, while untrusted, every command that writes whatever its intent, run as a read', async () => {
    const writes = [
      ['merge', 'x'], ['rebase', 'main'], ['cherry-pick', 'abc'], ['revert', 'abc'], ['reset', '--hard'], ['commit', '-m', 'x'],
      ['am'], ['checkout', 'x'], ['switch', 'x'], ['restore', 'a'], ['clean', '-fd'], ['update-ref', 'refs/heads/x', 'abc'],
      ['read-tree', 'HEAD'], ['branch', 'x'], ['branch', '-D', 'x'], ['tag', 'v1'], ['worktree', 'add', 'p'], ['apply', '-'],
      ['rm', 'a'], ['mv', 'a', 'b'], ['init'], ['symbolic-ref', 'HEAD', 'refs/heads/x'], ['config', 'a.b', 'c'],
      ['config', '--add', 'a.b', 'c'], ['sparse-checkout', 'set', 'a'], ['notes', 'add', '-m', 'x'], ['reflog', 'expire'],
      ['gc'], ['prune'], ['replace', 'a', 'b'], ['maintenance', 'run'], ['stash', 'push'], ['stash', 'pop'], ['add', 'a'],
      ['update-index', '--refresh'], ['hash-object', '-w', '--stdin'], ['commit-graph', 'write'], ['hook', 'run', 'pre-commit'],
      ['interpret-trailers', '--trailer', 'a: b'], ['fsmonitor--daemon', 'stop'], ['lfs', 'pull'], ['grep', 'x'], ['describe', '--dirty'],
      ['merge-file', 'a', 'b', 'c'], ['format-patch', '-1'], ['worktree', 'prune'], ['remote', 'add', 'o', 'u'], ['no-such-command'],
      ['a/path'], [],
    ];
    let spawned = 0;
    const executor = new GitExecutor('git', () => { spawned += 1; return fakeChild(); }, () => false, undefined, () => false);
    for (const args of writes) {
      const result = await executor.run(args, { cwd: '/repo' });
      expect(result.stderr, args.join(' ')).toBe(UNTRUSTED_READ_REFUSAL);
    }
    expect(spawned).toBe(0);
  });

  it('still runs, while untrusted, the reads the extension makes', async () => {
    const reads = [
      [...STATUS_ARGS], ['--version'], ['log', '-1'], ['show', 'HEAD'], ['diff', 'HEAD'], ['diff-tree', '-r', 'HEAD'],
      ['diff-index', 'HEAD'], ['diff-files'], ['blame', '--porcelain', '--', 'a'], ['cat-file', '--batch'], ['rev-parse', 'HEAD'],
      ['rev-list', 'HEAD'], ['for-each-ref'], ['ls-files', '-z'], ['ls-tree', 'HEAD'], ['merge-base', 'a', 'b'],
      ['show-ref', '--verify', '--quiet', 'refs/heads/x'], ['name-rev', '--name-only', 'abc'], ['var', 'GIT_AUTHOR_IDENT'],
      ['check-attr', '-z', '--stdin', 'eol'], ['check-ignore', '-q', '--', 'a'], ['check-ref-format', '--branch', 'x'],
      ['cherry', 'a', 'b'], ['stripspace'], ['config', '--get', 'a.b'], ['config', '--bool', '--get', 'submodule.recurse'],
      ['config', '-z', '--get-regexp', 'x'], ['symbolic-ref', '-q', 'HEAD'], ['branch', '--format=%(refname)', '--merged=x'],
      ['worktree', 'list', '--porcelain'], ['sparse-checkout', 'list'], ['reflog', 'show', '-n', '80', 'HEAD'],
      ['stash', 'list', '-z'], ['stash', 'show', '-p', 'stash@{0}'], ['hash-object', '--', 'a'], ['merge-file', '-p', 'a', 'b', 'c'],
      ['format-patch', '-1', '--stdout', 'abc'], ['apply', '--check', '-'], ['remote', '-v'],
    ];
    const { spawn, spawned } = untrustedSpawn('');
    const executor = new GitExecutor('git', spawn, () => false, undefined, () => false);
    for (const args of reads) {
      const result = await executor.run(args, { cwd: '/repo' });
      expect(result.exitCode, args.join(' ')).toBe(0);
    }
    expect(spawned.filter((s) => !s.args.includes('--get-regexp') || s.args.includes('x')).length).toBe(reads.length);
  });

  /**
   * A spawn that answers the driver query with `drivers` (key names, each ending in a NUL) and every other command
   * with 0. As git does, it also lists the keys it was given through the environment; `old` is git before 2.31,
   * which does not read them.
   */
  function untrustedSpawn(drivers, queryExit = 0, { old = false } = {}) {
    const spawned = [];
    const spawn = (_c, args, opts) => {
      spawned.push({ args, env: opts.env });
      const child = fakeChild();
      const isQuery = args.includes('--get-regexp');
      const given = old ? '' : overridden(opts.env).map((key) => `${key}\0`).join('');
      setImmediate(() => {
        if (isQuery && drivers !== null) child.stdout.emit('data', Buffer.concat([Buffer.from(drivers), Buffer.from(given)]));
        child.emit('close', isQuery ? queryExit : 0, null);
      });
      return child;
    };
    return { spawn, spawned };
  }

  /** The configuration keys an environment sets. */
  function overridden(env) {
    return Object.entries(env).filter(([k]) => k.startsWith('GIT_CONFIG_KEY_')).map(([, v]) => v);
  }

  it('still runs reads, because the requirement says read-only surfaces work', async () => {
    const { spawn, spawned } = untrustedSpawn('');
    const executor = new GitExecutor('git', spawn, () => false, undefined, () => false);

    expect((await executor.run(['status', '-z'], { cwd: '/repo' })).exitCode).toBe(0);
    const status = spawned.find((s) => s.args.includes('status'));
    expect(status.args.join(' ')).toContain('core.fsmonitor=');
  });

  it('disarms every attribute driver the repository configures, through the environment', async () => {
    // Measured on git 2.56: a clean filter ran on `status` over a stale stat, `blame` ran the
    // clean filter and the textconv, and `-c` could not reach a driver named `a=b`.
    const { spawn, spawned } = untrustedSpawn('filter.lfs.clean\0diff.a=b.textconv\0filter.p.process\0');
    const executor = new GitExecutor('git', spawn, () => false, undefined, () => false);

    await executor.run(['blame', '--porcelain', '--', 'a.txt'], { cwd: '/repo' });
    const query = spawned[0];
    expect(query.args.slice(-DRIVER_QUERY.length)).toEqual([...DRIVER_QUERY]);
    const blame = spawned[1];
    expect(blame.args).toContain('blame');
    expect(overridden(blame.env).sort()).toEqual(['diff.a=b.textconv', 'filter.lfs.clean', 'filter.p.process']);
    expect(blame.env.GIT_CONFIG_COUNT).toBe('3');
    // A filter emptied is "no filter"; a textconv emptied makes blame fail, so it becomes cat.
    const value = (key) => blame.env[`GIT_CONFIG_VALUE_${Object.entries(blame.env).find(([, v]) => v === key)[0].slice('GIT_CONFIG_KEY_'.length)}`];
    expect(value('filter.lfs.clean')).toBe('');
    expect(value('diff.a=b.textconv')).toBe('cat');
  });

  it('asks the repository before every read, so a driver added while the window is open is disarmed', async () => {
    // Measured on git 2.56: with the first list kept, a clean filter added after the first `status` ran on the second.
    const answers = ['', 'filter.late.clean\0'];
    const { spawned, spawn } = untrustedSpawn('');
    const executor = new GitExecutor('git', (c, args, opts) => (
      args.includes('--get-regexp') ? untrustedSpawn(answers.shift()).spawn(c, args, opts) : spawn(c, args, opts)), () => false, undefined, () => false);
    await executor.run(['status'], { cwd: '/repo' });
    await executor.run(['status'], { cwd: '/repo' });
    expect(spawned.map((s) => overridden(s.env))).toEqual([[], ['filter.late.clean']]);
  });

  it('asks the repository the read is about, when the read names another one', async () => {
    const { spawn, spawned } = untrustedSpawn('');
    await new GitExecutor('git', spawn, () => false, undefined, () => false).run(['-C', '/other', '--git-dir=/x', 'status'], { cwd: '/repo' });
    expect(spawned[0].args.slice(-DRIVER_QUERY.length - 3)).toEqual(['-C', '/other', '--git-dir=/x', ...DRIVER_QUERY]);
  });

  it('disarms with -c on a git that does not read the environment, and refuses a name -c cannot say', async () => {
    // Measured on git 2.25, 2.26 and 2.29: GIT_CONFIG_COUNT is ignored, so a named clean filter ran on `status`.
    const named = untrustedSpawn('filter.x.clean\0filter.x.required\0diff.x.textconv\0', 0, { old: true });
    expect((await new GitExecutor('git', named.spawn, () => false, undefined, () => false).run(['status'], { cwd: '/repo' })).exitCode).toBe(0);
    const { args } = named.spawned[1];
    for (const pair of ['filter.x.clean=', 'filter.x.required=false', 'diff.x.textconv=cat']) {
      expect(args[args.indexOf(pair) - 1], pair).toBe('-c');
      expect(args.indexOf(pair)).toBeLessThan(args.indexOf('status'));
    }
    const equals = untrustedSpawn('filter.a=b.clean\0', 0, { old: true });
    expect((await new GitExecutor('git', equals.spawn, () => false, undefined, () => false).run(['status'], { cwd: '/repo' })).stderr).toBe(UNTRUSTED_DRIVERS_UNKNOWN);
    expect(equals.spawned).toHaveLength(1);
    // The control: a git that reads the environment takes the same name.
    const now = untrustedSpawn('filter.a=b.clean\0');
    expect((await new GitExecutor('git', now.spawn, () => false, undefined, () => false).run(['status'], { cwd: '/repo' })).exitCode).toBe(0);
  });

  it('runs nothing when a driver\'s name cannot be given back to git exactly', async () => {
    // Decoded as text, the byte 0xFF becomes U+FFFD, which is another driver: the real one stayed in place.
    const { spawn, spawned } = untrustedSpawn(Buffer.from('filter.\xff.clean\0', 'latin1'));
    expect((await new GitExecutor('git', spawn, () => false, undefined, () => false).run(['status'], { cwd: '/repo' })).stderr).toBe(UNTRUSTED_DRIVERS_UNKNOWN);
    expect(spawned).toHaveLength(1);
  });

  /** A query that never answers until it is killed, as git does on an included named pipe. */
  function stuckSpawn({ exited = false } = {}) {
    const spawned = [];
    const spawn = (_c, args) => {
      const child = fakeChild();
      spawned.push(args);
      child.kill = vi.fn(() => child.emit('close', null, 'SIGTERM'));
      // Git ended, and its output is still open: letting go of it gives an exit code of 0 and part of the list.
      child.stdout.destroy = () => child.emit('close', 0, null);
      if (exited) setImmediate(() => child.emit('exit', 0, null));
      return child;
    };
    return { spawn, spawned };
  }

  it.each([[false], [true]])('stops waiting for the list at the deadline and runs nothing (git had exited: %s)', async (exited) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { spawn, spawned } = stuckSpawn({ exited });
      let result;
      void new GitExecutor('git', spawn, () => false, undefined, () => false).run(['status'], { cwd: '/repo' }).then((r) => { result = r; });
      await vi.advanceTimersByTimeAsync(DRIVERS_DEADLINE_MS - 1);
      expect(result).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      expect(result.stderr).toBe(UNTRUSTED_DRIVERS_UNKNOWN);
      expect(spawned).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([[false], [true]])('stops waiting for the comment marker at the deadline and starts no rebase (git had exited: %s)', async (exited) => {
    const stop = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(stop.signal);
    try {
      const { spawn, spawned } = stuckSpawn({ exited });
      const rebase = new GitExecutor('git', spawn).run(['rebase', 'main'], { cwd: '/repo', intent: 'mutate' });
      await vi.waitFor(() => expect(spawned).toHaveLength(1));
      expect(timeout).toHaveBeenCalledWith(DRIVERS_DEADLINE_MS);
      stop.abort();
      const result = await rebase;
      expect(result.exitCode).toBe(128);
      expect(result.stderr).toContain('did not finish in time');
      expect(spawned).toHaveLength(1);
    } finally {
      timeout.mockRestore();
    }
  });

  /** A spawn whose children end when the test says so; the listing answers as a git of today does. */
  function heldSpawn() {
    const children = [];
    const spawn = (_c, args, opts) => {
      const child = fakeChild();
      child.stdin.end = vi.fn();
      const listing = args.includes('--get-regexp');
      children.push({
        verb: listing ? 'list' : args.find((arg) => ['status', 'log', 'rev-list', 'hash-object'].includes(arg)), child,
        end: () => {
          if (listing) child.stdout.emit('data', Buffer.from(overridden(opts.env).map((key) => `${key}\0`).join('')));
          child.emit('close', 0, null);
        },
      });
      return child;
    };
    const verbs = () => children.map((each) => each.verb);
    const at = async (count) => { await vi.waitFor(() => expect(children).toHaveLength(count)); return children[count - 1]; };
    return { spawn, verbs, at };
  }

  it('counts the deadline from the start of the list: a background read that waits for the foreground is not refused', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { spawn, verbs, at } = heldSpawn();
      const executor = new GitExecutor('git', spawn, () => false, undefined, () => false);
      const foreground = executor.run(['log'], { cwd: '/repo' });
      (await at(1)).end();
      const log = await at(2);
      const background = executor.run(['rev-list', 'HEAD'], { cwd: '/repo', background: true });
      await vi.advanceTimersByTimeAsync(DRIVERS_DEADLINE_MS + 1);
      expect(verbs()).toEqual(['list', 'log']);
      log.end();
      await foreground;
      (await at(3)).end();
      (await at(4)).end();
      expect((await background).exitCode).toBe(0);
      expect(verbs()).toEqual(['list', 'log', 'list', 'rev-list']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('starts a background read right after its list, also when foreground work began meanwhile', async () => {
    const { spawn, verbs, at } = heldSpawn();
    const executor = new GitExecutor('git', spawn, () => false, undefined, () => false);
    const background = executor.run(['rev-list', 'HEAD'], { cwd: '/repo', background: true });
    const list = await at(1);
    void executor.run(['log'], { cwd: '/repo' });
    (await at(2)).end();
    await at(3);
    list.end();
    (await at(4)).end();
    expect((await background).exitCode).toBe(0);
    expect(verbs()).toEqual(['list', 'list', 'log', 'rev-list']);
  });

  it('holds the stdin of the list open, so a configuration that includes it never answers', async () => {
    const { spawn, at } = heldSpawn();
    const reading = new GitExecutor('git', spawn, () => false, undefined, () => false).run(['hash-object', '--stdin'], { cwd: '/repo', stdin: 'text' });
    const list = await at(1);
    list.end();
    const read = await at(2);
    read.end();
    await reading;
    expect(list.child.stdin.end).not.toHaveBeenCalled();
    expect(read.child.stdin.end).toHaveBeenCalledWith('text');
  });

  it('tells the Git console why a read was refused', async () => {
    const executor = new GitExecutor('git', untrustedSpawn(null, 128).spawn, () => false, undefined, () => false);
    const records = [];
    executor.observe((record) => records.push(record));
    await executor.text(['stash', 'list'], { cwd: '/repo' });
    expect(records.at(-1)).toMatchObject({ args: ['stash', 'list'], exitCode: 128, stderr: UNTRUSTED_DRIVERS_UNKNOWN });
    expect(records.at(-1).probe).toBeUndefined();
  });

  it('refuses the forms of a listing command that write', () => {
    // Measured on git 2.25, 2.45 and 2.56: each writes a file or an object, or empties the reflog. `reflog write` is
    // refused from its documentation.
    for (const args of [['apply', '--check', '--build-fake-ancestor=x', 'p'], ['apply', '--stat', '--ap', 'p'], ['hash-object', '-wt', 'blob', 'f'],
      ['reflog', 'drop', '--all'], ['reflog', 'write', 'refs/heads/x', 'a', 'b', 'm'],
      ['symbolic-ref', '--delet', 'refs/heads/x'], ['symbolic-ref', '--d', 'refs/heads/x'], ['symbolic-ref', '-qd', 'refs/heads/x']]) expect(untrustedAllows(args), args.join(' ')).toBe(false);
    for (const args of [['apply', '--check', '--allow-empty', '--binary', '-'], ['hash-object', '-t', 'tree', '--stdin'], ['hash-object', '--path=w', '--stdin'],
      ['symbolic-ref', '-q', '--short', 'refs/heads/d'], ['symbolic-ref', '--quiet', 'HEAD'],
      ['reflog', 'show', 'HEAD']]) expect(untrustedAllows(args), args.join(' ')).toBe(true);
  });

  it('stops the list when the read is cancelled, and says cancelled', async () => {
    const { spawn, spawned } = stuckSpawn();
    const controller = new AbortController();
    const reading = new GitExecutor('git', spawn, () => false, undefined, () => false).run(['status'], { cwd: '/repo', signal: controller.signal });
    await vi.waitFor(() => expect(spawned).toHaveLength(1));
    controller.abort();
    expect((await reading).cancelled).toBe(true);
    expect(spawned).toHaveLength(1);
  });

  it('refuses a read with --output, which empties the file it names, in every spelling before the terminator', () => {
    // Measured on git 2.25 to 2.56: `rev-list --output=<file>` truncated the file and exited 0.
    for (const option of ['--output=x', '--output', '--outpu=x', '--ou=x', '--output-directory=x']) {
      for (const sub of ['rev-list', 'log', 'diff', 'show']) expect(untrustedAllows([sub, option, 'HEAD']), `${sub} ${option}`).toBe(false);
    }
    expect(untrustedAllows(['log', '--oneline', '--output-indicator-new=+', 'HEAD'])).toBe(true);
    expect(untrustedAllows(['rev-list', '--end-of-options', '--output=x'])).toBe(true);
    expect(untrustedAllows(['diff', '--', '--output'])).toBe(true);
  });

  it('keeps a read from writing the index, and puts no file of the repository\'s choice into a patch', () => {
    expect(UNTRUSTED_CONFIG).toContain('diff.autoRefreshIndex=false');
    expect(UNTRUSTED_CONFIG).toContain('core.alternateRefsCommand=');
    expect(untrustedArgs(['format-patch', '-1', '--stdout', '--end-of-options', 'abc'])).toContain('--no-signature');
    expect(untrustedArgs(['log', '-1'])).not.toContain('--no-signature');
  });

  it('runs nothing when the drivers cannot be listed, and asks again next time', async () => {
    const { spawn, spawned } = untrustedSpawn(null, 128);
    const executor = new GitExecutor('git', spawn, () => false, undefined, () => false);
    const result = await executor.run(['status'], { cwd: '/repo' });
    expect(result.exitCode).toBe(128);
    expect(result.stderr).toBe(UNTRUSTED_DRIVERS_UNKNOWN);
    expect(spawned.some((s) => s.args.includes('status'))).toBe(false);
    await executor.run(['status'], { cwd: '/repo' });
    expect(spawned.filter((s) => s.args.includes('--get-regexp')).length).toBe(2);
  });

  it('switches external diff off on the commands that make patches, untrusted only', async () => {
    // `-c diff.external=` alone broke every patch: "cannot run : No such file or directory".
    const { spawn, spawned } = untrustedSpawn('');
    const executor = new GitExecutor('git', spawn, () => false, undefined, () => false);
    await executor.run(['diff', '--', 'a.txt'], { cwd: '/repo' });
    const diff = spawned.find((s) => s.args.includes('diff'));
    const at = diff.args.indexOf('diff');
    expect(diff.args[at + 1]).toBe('--no-ext-diff');

    let seen;
    const trusted = new GitExecutor('git', (_c, args) => { seen = args; const c = fakeChild(); setImmediate(() => c.emit('close', 0, null)); return c; });
    await trusted.run(['diff', '--', 'a.txt'], { cwd: '/repo' });
    expect(seen).not.toContain('--no-ext-diff');
  });

  it('places --no-ext-diff after the subcommand and nowhere else', () => {
    const PATCH = ['--no-ext-diff', '--submodule=short', '--ignore-submodules=dirty'];
    expect(untrustedArgs(['diff', '--', 'a'])).toEqual(['diff', ...PATCH, '--', 'a']);
    expect(untrustedArgs(['log', '-p'])).toEqual(['log', ...PATCH, '-p']);
    expect(untrustedArgs(['show', 'HEAD'])).toEqual(['show', ...PATCH, 'HEAD']);
    expect(untrustedArgs(['stash', 'show', '-p'])).toEqual(['stash', 'show', ...PATCH, '-p']);
    expect(untrustedArgs(['stash', 'list'])).toEqual(['stash', 'list']);
    expect(untrustedArgs(['rev-parse', 'HEAD'])).toEqual(['rev-parse', 'HEAD']);
  });

  // Measured on git 2.56: `status` starts `git status` inside each submodule to see if it is
  // dirty, and `diff`/`log -p`/`show` with the superproject's `diff.submodule=diff` start `git diff`
  // there. Those children read the submodule's own config, whose drivers the superproject's list
  // never named, and ran its clean filter and diff command. `-c diff.ignoreSubmodules=dirty` is not
  // enough (a repository's `submodule.<name>.ignore=none` beat it); the options on the command line are.
  it('keeps every read that can recurse out of a submodule\'s programs', () => {
    expect(untrustedArgs(STATUS_ARGS)).toEqual(['status', '--ignore-submodules=dirty', ...STATUS_ARGS.slice(1)]);
    expect(untrustedArgs(['diff-index', 'HEAD'])).toEqual(['diff-index', '--submodule=short', '--ignore-submodules=dirty', 'HEAD']);
    expect(untrustedArgs(['diff-files', '-z'])).toEqual(['diff-files', '--submodule=short', '--ignore-submodules=dirty', '-z']);
    expect(untrustedArgs(['format-patch', '--stdout', '-1'])).toEqual(['format-patch', '--submodule=short', '--ignore-submodules=dirty', '--no-signature', '--stdout', '-1']);
  });

  it('keeps reflog -p and the diff plumbing out of a submodule\'s diff command too', () => {
    // Measured: `reflog -p` with the repository's diff.submodule=diff, and diff-tree/diff-index
    // given `--submodule=diff`, ran the submodule's diff command and smudge filter.
    const PATCH = ['--no-ext-diff', '--submodule=short', '--ignore-submodules=dirty'];
    expect(untrustedArgs(['reflog', '-p', '-4'])).toEqual(['reflog', ...PATCH, '-p', '-4']);
    expect(untrustedArgs(['reflog', 'show', '-p', '-4'])).toEqual(['reflog', 'show', ...PATCH, '-p', '-4']);
    expect(untrustedArgs(['reflog', 'HEAD'])).toEqual(['reflog', ...PATCH, 'HEAD']);
    expect(untrustedArgs(['reflog', 'exists', 'refs/x'])).toEqual(['reflog', 'exists', 'refs/x']);
    expect(untrustedArgs(['diff-tree', '-p', '-r', '--submodule=diff', 'A', 'B']))
      .toEqual(['diff-tree', '--submodule=short', '--ignore-submodules=dirty', '-p', '-r', 'A', 'B']);
    expect(untrustedArgs(['diff-index', '-p', '--submodule=diff', 'HEAD']))
      .toEqual(['diff-index', '--submodule=short', '--ignore-submodules=dirty', '-p', 'HEAD']);
  });

  it('drops a caller\'s weaker submodule option, which git would let win as the later one', () => {
    // Measured: `diff --ignore-submodules=dirty … --ignore-submodules=none` ran the submodule's filter.
    expect(untrustedArgs(['status', '-z', '--ignore-submodules=none'])).toEqual(['status', '--ignore-submodules=dirty', '-z']);
    expect(untrustedArgs(['log', '--submodule=diff', '-p'])).toEqual(['log', '--no-ext-diff', '--submodule=short', '--ignore-submodules=dirty', '-p']);
    expect(untrustedArgs(['diff', '--submodule', 'HEAD'])).toEqual(['diff', '--no-ext-diff', '--submodule=short', '--ignore-submodules=dirty', 'HEAD']);
    // `all` already looks at no submodule: kept as the caller asked.
    expect(untrustedArgs(['status', '--ignore-submodules=all'])).toEqual(['status', '--ignore-submodules=all']);
    expect(untrustedArgs(['diff', '--ignore-submodules'])).toEqual(['diff', '--no-ext-diff', '--submodule=short', '--ignore-submodules']);
    // After a terminator a word is an operand, never an option: left alone.
    expect(untrustedArgs(['diff', '--', '--ignore-submodules=none'])).toEqual(['diff', '--no-ext-diff', '--submodule=short', '--ignore-submodules=dirty', '--', '--ignore-submodules=none']);
    expect(untrustedArgs(['log', '--end-of-options', '--submodule=diff'])).toEqual(['log', '--no-ext-diff', '--submodule=short', '--ignore-submodules=dirty', '--end-of-options', '--submodule=diff']);
  });

  it('puts the submodule options on the status the extension runs, untrusted only', async () => {
    const { spawn, spawned } = untrustedSpawn('');
    await new GitExecutor('git', spawn, () => false, undefined, () => false).run([...STATUS_ARGS], { cwd: '/repo' });
    const status = spawned.find((s) => s.args.includes('status'));
    expect(status.args[status.args.indexOf('status') + 1]).toBe('--ignore-submodules=dirty');
    let seen;
    const trusted = new GitExecutor('git', (_c, args) => { seen = args; const c = fakeChild(); setImmediate(() => c.emit('close', 0, null)); return c; });
    await trusted.run([...STATUS_ARGS], { cwd: '/repo' });
    expect(seen.join(' ')).not.toContain('--ignore-submodules');
  });

  it('parses driver keys and numbers overrides after the user\'s own', () => {
    expect(parseDriverKeys(Buffer.from(''))).toEqual([]);
    expect(parseDriverKeys(Buffer.from('filter.x.clean\0diff.y.textconv\0'))).toEqual(['filter.x.clean', 'diff.y.textconv']);
    expect(driverOverrides([], {})).toEqual({});
    expect(driverOverrides(['filter.x.smudge'], { GIT_CONFIG_COUNT: '2' })).toEqual({
      GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_2: 'filter.x.smudge', GIT_CONFIG_VALUE_2: '',
    });
    expect(driverOverrides(['diff.y.textconv'], { GIT_CONFIG_COUNT: 'junk' }).GIT_CONFIG_KEY_0).toBe('diff.y.textconv');
  });

  it('reads and mutates in one queue slot: no mutation of ours runs between them (runPlanned)', async () => {
    const spawned = [];
    const executor = new GitExecutor('git', (_cmd, args) => {
      const child = fakeChild();
      const verb = args.filter((arg) => !arg.startsWith('-') && !arg.includes('=')).slice(0, 2).join(' ');
      spawned.push(verb);
      setImmediate(() => {
        if (verb === 'stash list') child.stdout.emit('data', 'stash@{1} abc\n');
        child.emit('close', 0, null);
      });
      return child;
    }, () => true);
    const planned = executor.runPlanned('/r', 'stash pop', async (read) => {
      const listed = await read(['stash', 'list', '--format=%gd %H']);
      // Another mutation is asked for while the plan is between its read and its write.
      void executor.run(['stash', 'push'], { cwd: '/r', intent: 'mutate' });
      await new Promise((resolve) => setImmediate(resolve));
      return { args: ['stash', 'pop', '--end-of-options', listed.split(' ')[0]] };
    });
    await planned;
    await vi.waitFor(() => expect(spawned).toHaveLength(3));
    expect(spawned).toEqual(['stash list', 'stash pop', 'stash push']);
  });

  it('runs what follows a planned mutation in the same slot: a read after a stash pop is the pop\'s', async () => {
    const spawned = [];
    const executor = new GitExecutor('git', (_cmd, args) => {
      const child = fakeChild();
      spawned.push(args.filter((arg) => !arg.startsWith('-') && !arg.includes('=')).slice(0, 2).join(' '));
      setImmediate(() => child.emit('close', args.includes('pop') ? 1 : 0, null));
      return child;
    }, () => true);
    const result = await executor.runPlanned('/r', 'stash pop', async () => ({ args: ['stash', 'pop'] }), async (popped, read, mutate) => {
      // Another mutation is asked for between the pop and the read after it.
      void executor.run(['stash', 'push'], { cwd: '/r', intent: 'mutate' });
      await new Promise((resolve) => setImmediate(resolve));
      await read(['status', '--porcelain']);
      const applied = await mutate(['stash', 'apply']);
      return { ...applied, stderr: `after ${popped.exitCode}` };
    });
    expect(result.stderr).toBe('after 1');
    await vi.waitFor(() => expect(spawned).toHaveLength(4));
    expect(spawned).toEqual(['stash pop', 'status', 'stash apply', 'stash push']);
  });

  it('waits out another program\'s index.lock in a planned mutation by running the whole plan again', async () => {
    const LOCKED = "fatal: Unable to create '/r/.git/index.lock': File exists.\n";
    /** Applies fail on the lock `locked` times; `reads` counts what the plan read each time. */
    const run = async (locked, blobs) => {
      const spawned = [];
      let applies = 0;
      let reads = 0;
      const executor = new GitExecutor('git', (_cmd, args) => {
        const child = fakeChild();
        const apply = args.includes('apply');
        spawned.push(apply ? 'apply' : 'ls-files');
        setImmediate(() => {
          if (!apply) child.stdout.emit('data', `100644 ${blobs[Math.min(reads++, blobs.length - 1)]} 0\tf\n`);
          const fail = apply && applies++ < locked;
          if (fail) child.stderr.emit('data', LOCKED);
          child.emit('close', fail ? 128 : 0, null);
        });
        return child;
      }, () => true);
      const result = await executor.runPlanned('/r', 'apply --cached', async (read) => {
        const now = (await read(['ls-files', '-s', '--', 'f']))?.split(' ')[1];
        return now === 'a'.repeat(40) ? { args: ['apply', '--cached', '-'], stdin: 'patch' }
          : { exitCode: 1, commandLine: '', cancelled: false, durationMs: 0, stderr: 'moved' };
      });
      return { result, spawned };
    };
    // The lock goes after two refusals: the plan, with its read, runs three times, and the third applies.
    const through = await run(2, ['a'.repeat(40)]);
    expect(through.result.exitCode).toBe(0);
    expect(through.spawned).toEqual(['ls-files', 'apply', 'ls-files', 'apply', 'ls-files', 'apply']);
    // The control: the lock holder also moved the index, so the plan read again refuses; no second apply.
    const moved = await run(1, ['a'.repeat(40), 'b'.repeat(40)]);
    expect(moved.result.stderr).toBe('moved');
    expect(moved.spawned).toEqual(['ls-files', 'apply', 'ls-files']);
  });

  it('retries a lock-first mutation that met another program\'s index.lock, and nothing else (E2E-CNF-043)', async () => {
    // Measured: VS Code's own Git held the lock as Save and Stage ran `git add` (3 runs in 20).
    const LOCKED = "fatal: Unable to create '/r/.git/index.lock': File exists.\n";
    /** An executor whose children fail on the lock `locked` times, then succeed; counts spawns. */
    const lockedFor = (locked) => {
      const spawned = [];
      const executor = new GitExecutor('git', (cmd, args) => {
        const child = fakeChild();
        spawned.push(args.at(-1) === 'x' ? args.at(-3) : args.at(-1));
        const fail = spawned.length <= locked;
        setImmediate(() => {
          if (fail) child.stderr.emit('data', LOCKED);
          child.emit('close', fail ? 128 : 0, null);
        });
        return child;
      }, () => true);
      return { executor, spawned };
    };
    const add = lockedFor(2);
    expect((await add.executor.run(['add', '--', 'x'], { cwd: '/r', intent: 'mutate' })).exitCode).toBe(0);
    expect(add.spawned).toHaveLength(3);
    // The control: a command that can meet the lock after changing something is not repeated.
    const stash = lockedFor(2);
    expect((await stash.executor.run(['stash', 'push'], { cwd: '/r', intent: 'mutate' })).exitCode).toBe(128);
    expect(stash.spawned).toHaveLength(1);
    // `--continue` runs again only on git's own refusal, before any hook, and with the operation as before.
    const FAILED = 'fatal: cherry-pick failed\n';
    for (const operation of ['merge', 'cherry-pick', 'revert']) {
      expect(continueRefusedOnLock([operation, '--continue'], 128, LOCKED)).toBe(true);
      expect(continueRefusedOnLock([operation, '--continue'], 1, LOCKED)).toBe(false);
      expect(continueRefusedOnLock([operation, '--abort'], 128, LOCKED)).toBe(false);
      // A hook met the lock, then git failed for its own reason; or a hook had spoken before.
      expect(continueRefusedOnLock([operation, '--continue'], 128, `${LOCKED}fatal: failed to write commit object\n`)).toBe(false);
      expect(continueRefusedOnLock([operation, '--continue'], 128, `checking\n${LOCKED}`)).toBe(false);
      expect(continueRefusedOnLock([operation, '--continue'], 128, `${LOCKED}no newline herefatal: failed to write commit object\n`)).toBe(false);
      expect(continueRefusedOnLock([operation, '--continue'], 128, LOCKED + '.'.repeat(STDERR_MAX))).toBe(false);
      expect(refusedOnLock([operation, '--continue'], 128, LOCKED)).toBe(false);
    }
    expect(continueRefusedOnLock(['cherry-pick', '--continue'], 128, `${LOCKED}error: ${LOCKED.slice(7)}${FAILED}`)).toBe(false);
    expect(continueRefusedOnLock(['rebase', '--continue'], 1, `${LOCKED}error: could not commit staged changes.\n`)).toBe(false);
    /** Runs `cherry-pick --continue` twice refused, then made; `states` answers each look at the operation. */
    const goesOn = async (states) => {
      let runs = 0;
      const result = await throughLock(['cherry-pick', '--continue'], async () => {
        runs += 1;
        return runs < 3 ? { exitCode: 128, stderr: LOCKED } : { exitCode: 0, stderr: '' };
      }, undefined, async () => (states.length > 1 ? states.shift() : states[0]));
      return [runs, result.exitCode];
    };
    expect(await goesOn(['as before'])).toEqual([3, 0]);
    expect(await goesOn(['as before', 'moved'])).toEqual([1, 128]);
    expect(await goesOn(['as before', 'as before', 'moved'])).toEqual([2, 128]);
    expect(await goesOn([null])).toEqual([1, 128]);
    // A lock that stays fails as before, with git's own message, after the last attempt.
    const stale = lockedFor(99);
    const result = await stale.executor.run(['add', '--', 'x'], { cwd: '/r', intent: 'mutate' });
    expect(result.exitCode).toBe(128);
    expect(result.stderr).toContain('index.lock');
    expect(stale.spawned).toHaveLength(6);
  });

  it('does not retry a mutation that succeeded with the lock message in a path', async () => {
    // A file named after git's refusal shows up in the autocrlf warning of an `add` that worked.
    const WARNING = "warning: in the working copy of 'Unable to create 'x/index.lock': File exists', "
      + 'LF will be replaced by CRLF the next time Git touches it\n';
    const spawned = [];
    const executor = new GitExecutor('git', (_cmd, args) => {
      const child = fakeChild();
      spawned.push(args);
      setImmediate(() => { child.stderr.emit('data', WARNING); child.emit('close', 0, null); });
      return child;
    }, () => true);
    expect((await executor.run(['add', '--', 'x'], { cwd: '/r', intent: 'mutate' })).exitCode).toBe(0);
    expect(spawned).toHaveLength(1);
  });

  it('does not retry an exit other than 128, though its stderr names the lock (the control)', async () => {
    const LOCKED = "fatal: Unable to create '/r/.git/index.lock': File exists.\n";
    const spawned = [];
    const executor = new GitExecutor('git', (_cmd, args) => {
      const child = fakeChild();
      spawned.push(args);
      setImmediate(() => { child.stderr.emit('data', LOCKED); child.emit('close', 1, null); });
      return child;
    }, () => true);
    expect((await executor.run(['add', '--', 'x'], { cwd: '/r', intent: 'mutate' })).exitCode).toBe(1);
    expect(spawned).toHaveLength(1);
  });

  it('stops retrying when the caller cancels (lock retry)', async () => {
    const LOCKED = "fatal: Unable to create '/r/.git/index.lock': File exists.\n";
    const spawned = [];
    const controller = new AbortController();
    const executor = new GitExecutor('git', (_cmd, args) => {
      const child = fakeChild();
      spawned.push(args);
      setImmediate(() => { child.stderr.emit('data', LOCKED); child.emit('close', 128, null); controller.abort(); });
      return child;
    }, () => true);
    await executor.run(['add', '--', 'x'], { cwd: '/r', intent: 'mutate', signal: controller.signal });
    expect(spawned).toHaveLength(1);
  });

  it('asks each time, because trust is granted while the window is open', async () => {
    let trusted = false;
    const executor = new GitExecutor('git', () => fakeChild(), () => trusted, undefined, () => false);
    expect((await executor.run(['add'], { cwd: '/r', intent: 'mutate' })).exitCode).not.toBe(0);

    trusted = true;
    // A mutate goes through the per-repository queue (REQ-GIT-024), so the spawn happens
    // a tick later than a read's — emitting `close` before it would be emitting into
    // nothing. The child closes itself once it exists.
    const executor2 = new GitExecutor('git', () => {
      const child = fakeChild();
      setImmediate(() => child.emit('close', 0, null));
      return child;
    }, () => trusted);
    expect((await executor2.run(['add'], { cwd: '/r', intent: 'mutate' })).exitCode).toBe(0);
  });
});

describe('the executor builds, streams and cancels', () => {
  it('prepends the base config and streams stdout without accumulating it', async () => {
    let seen;
    const child = fakeChild();
    const executor = new GitExecutor('/usr/bin/git', (cmd, args, opts) => {
      seen = { cmd, args, opts };
      return child;
    });

    const chunks = [];
    const run = executor.run(['status', '-z'], { cwd: '/repo', onStdout: (c) => chunks.push(c) });
    child.stdout.emit('data', 'a.txt\0');
    child.stdout.emit('data', 'b.txt\0');
    child.emit('close', 0, null);

    const result = await run;
    expect(seen.cmd).toBe('/usr/bin/git');
    expect(seen.args.slice(0, 2)).toEqual(['-c', 'core.quotepath=false']);
    expect(seen.opts.env.LC_ALL).toBe('C');
    expect(seen.opts.env.GIT_OPTIONAL_LOCKS).toBe('0');
    expect(chunks).toEqual(['a.txt\0', 'b.txt\0']);
    expect(result.exitCode).toBe(0);
    expect(result).not.toHaveProperty('stdout');
  });

  it('redacts stderr as it arrives, not at the five places that consume it', async () => {
    const child = fakeChild();
    const executor = new GitExecutor('git', () => child);
    const streamed = [];
    const run = executor.run(['commit'], { cwd: '/repo', onStderr: (c) => streamed.push(c) });
    // What a hook prints. Git's own messages strip userinfo on 2.55; a hook is free not to.
    child.stderr.emit('data', 'remote: https://alice:s3cr3tTOKEN@example.com/r.git\n');
    child.emit('close', 1, null);

    const result = await run;
    expect(result.stderr).not.toContain('s3cr3tTOKEN');
    expect(result.stderr).toContain('***');
    expect(streamed.join('')).not.toContain('s3cr3tTOKEN');
  });

  it('redacts the command line it reports for the console', async () => {
    const child = fakeChild();
    const executor = new GitExecutor('git', () => child);
    const run = executor.run(['push', 'https://u:secret@h/r.git'], { cwd: '/repo' });
    child.emit('close', 0, null);
    const result = await run;
    expect(result.commandLine).toContain('https://u:***@h/r.git');
    expect(result.commandLine).not.toContain('secret');
  });

  it('stops every git still running when it is disposed, and leaves finished ones alone', async () => {
    // Observed: a host that exited mid-fetch left `git fetch` running in its own process group.
    const children = [];
    const executor = new GitExecutor('git', () => {
      const child = fakeChild();
      children.push(child);
      return child;
    });
    const finished = executor.run(['status'], { cwd: '/repo' });
    children[0].emit('close', 0, null);
    await finished;
    void executor.run(['log'], { cwd: '/repo' });
    void executor.run(['fetch'], { cwd: '/repo' });
    // The spawn cap (REQ-PERF-013) may start the second of these a turn later.
    await new Promise((resolve) => { setImmediate(resolve); });
    expect(children.length).toBe(3);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const disposed = executor.dispose();
    expect(children[0].kill).not.toHaveBeenCalled();
    expect(children[1].kill).toHaveBeenCalledWith('SIGTERM');
    expect(children[2].kill).toHaveBeenCalledWith('SIGTERM');
    // After the grace, SIGKILL too, for a helper in the group that ignored SIGTERM (an askpass).
    expect(children[1].kill).not.toHaveBeenCalledWith('SIGKILL');
    vi.advanceTimersByTime(400);
    vi.useRealTimers();
    await disposed;
    expect(children[1].kill).toHaveBeenCalledWith('SIGKILL');
    expect(children[2].kill).toHaveBeenCalledWith('SIGKILL');
    expect(children[0].kill).not.toHaveBeenCalled();
  });

  it('still kills a cancelled run\'s group after the grace once git has closed, for an askpass that ignored SIGTERM', async () => {
    const child = fakeChild();
    const executor = new GitExecutor('git', () => child);
    const controller = new AbortController();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const run = executor.run(['fetch'], { cwd: '/repo', signal: controller.signal });
      controller.abort();
      child.emit('close', null, 'SIGTERM');
      expect((await run).cancelled).toBe(true);
      expect(child.kill).not.toHaveBeenCalledWith('SIGKILL');
      vi.advanceTimersByTime(400);
      expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends no SIGKILL after a run that ended on its own (the control)', async () => {
    const child = fakeChild();
    const executor = new GitExecutor('git', () => child);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const run = executor.run(['fetch'], { cwd: '/repo', signal: new AbortController().signal });
      child.emit('close', 0, null);
      await run;
      vi.advanceTimersByTime(1000);
      expect(child.kill).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('kills the child when the caller cancels, leaving no orphan', async () => {
    const child = fakeChild();
    const executor = new GitExecutor('git', () => child);
    const controller = new AbortController();

    const run = executor.run(['log'], { cwd: '/repo', signal: controller.signal });
    controller.abort();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');

    child.emit('close', null, 'SIGTERM');
    const result = await run;
    expect(result.cancelled).toBe(true);
  });

  it('asks for its own process group, so helpers git spawns can be signalled', async () => {
    let seen;
    const child = fakeChild();
    const executor = new GitExecutor('git', (_c, _a, opts) => {
      seen = opts;
      return child;
    });
    const run = executor.run(['ls-remote'], { cwd: '/repo' });
    child.emit('close', 0, null);
    await run;
    // Windows has no process groups; everywhere else this is what makes the group kill work.
    expect(seen.detached).toBe(process.platform !== 'win32');
  });

  it('falls back to killing the child when there is no process group to signal', async () => {
    // The fake has no pid, which is the same path a child that already exited takes.
    const child = fakeChild();
    const executor = new GitExecutor('git', () => child);
    const controller = new AbortController();
    const run = executor.run(['log'], { cwd: '/repo', signal: controller.signal });
    controller.abort();
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    child.emit('close', null, 'SIGTERM');
    await run;
  });

  it('kills immediately when the signal is already aborted', async () => {
    const child = fakeChild();
    const executor = new GitExecutor('git', () => child);
    const run = executor.run(['log'], { cwd: '/repo', signal: AbortSignal.abort() });
    expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    child.emit('close', null, 'SIGTERM');
    await expect(run).resolves.toMatchObject({ cancelled: true });
  });

  it('serialises mutating commands but not reads', async () => {
    const children = [];
    const executor = new GitExecutor('git', () => {
      const child = fakeChild();
      children.push(child);
      return child;
    });

    executor.run(['commit'], { cwd: '/repo', intent: 'mutate' });
    executor.run(['add'], { cwd: '/repo', intent: 'mutate' });
    await Promise.resolve();
    expect(children).toHaveLength(1); // the second waits

    children[0].emit('close', 0, null);
    await new Promise((r) => setImmediate(r));
    expect(children).toHaveLength(2);
  });

  it('reports git\'s own exit code and stderr verbatim', async () => {
    const child = fakeChild();
    const executor = new GitExecutor('git', () => child);
    const run = executor.run(['push'], { cwd: '/repo' });
    child.stderr.emit('data', 'remote: pre-receive hook declined\n');
    child.emit('close', 1, null);
    const result = await run;
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toBe('remote: pre-receive hook declined\n');
  });
});

/** @covers REQ-ARC-023 */
describe('UT-ARC-023 — a promise from onStdout holds the stream', () => {
  const pausable = () => {
    const child = fakeChild();
    child.stdout.pause = vi.fn();
    child.stdout.resume = vi.fn();
    return child;
  };

  it('pauses while the consumer works, and resumes when it is done', async () => {
    const child = pausable();
    const executor = new GitExecutor('git', () => child);
    let release;
    const run = executor.run(['log'], { cwd: '/repo', onStdout: () => new Promise((resolve) => { release = resolve; }) });
    child.stdout.emit('data', 'chunk');
    expect(child.stdout.pause).toHaveBeenCalledTimes(1);
    expect(child.stdout.resume).not.toHaveBeenCalled();
    release();
    await Promise.resolve();
    await Promise.resolve();
    expect(child.stdout.resume).toHaveBeenCalledTimes(1);
    child.emit('close', 0, null);
    expect((await run).exitCode).toBe(0);
  });

  it('does not resolve on exit while the last chunk is still being consumed', async () => {
    const child = pausable();
    const executor = new GitExecutor('git', () => child);
    let release;
    let done = false;
    const run = executor.run(['log'], { cwd: '/repo', onStdout: () => new Promise((resolve) => { release = resolve; }) })
      .then((result) => { done = true; return result; });
    child.stdout.emit('data', 'last');
    child.emit('close', 0, null);
    await new Promise((resolve) => setImmediate(resolve));
    expect(done).toBe(false);
    release();
    expect((await run).exitCode).toBe(0);
  });

  it('queues a chunk that still arrives while one is pending, in order and never concurrently', async () => {
    const child = pausable();
    const executor = new GitExecutor('git', () => child);
    const releases = [];
    const seen = [];
    let busy = 0;
    let overlapped = false;
    const run = executor.run(['log'], {
      cwd: '/repo',
      onStdout: (chunk) => {
        if (busy > 0) overlapped = true;
        busy += 1;
        seen.push(chunk);
        return new Promise((resolve) => releases.push(() => { busy -= 1; resolve(); }));
      },
    });
    child.stdout.emit('data', 'one');
    child.stdout.emit('data', 'two'); // already decoded when the pause landed
    expect(seen).toEqual(['one']);
    releases.shift()();
    await new Promise((resolve) => setImmediate(resolve));
    expect(seen).toEqual(['one', 'two']);
    expect(child.stdout.resume).not.toHaveBeenCalled();
    releases.shift()();
    child.emit('close', 0, null);
    await run;
    expect(child.stdout.resume).toHaveBeenCalledTimes(1);
    expect(overlapped).toBe(false);
  });

  it('stops git and rejects the run when the consumer fails, so a failed write is not a success', async () => {
    const child = pausable();
    const signals = [];
    child.pid = undefined;
    child.kill = (signal) => { signals.push(signal); return true; };
    const executor = new GitExecutor('git', () => child);
    const run = executor.run(['log'], { cwd: '/repo', onStdout: () => Promise.reject(new Error('disk full')) });
    child.stdout.emit('data', 'chunk');
    await new Promise((resolve) => setImmediate(resolve));
    expect(signals.length).toBeGreaterThan(0);
    child.emit('close', null, 'SIGTERM');
    await expect(run).rejects.toThrow('disk full');
  });

  it('stops git and rejects the run when the consumer throws, at once, behind a waiting chunk or at the end', async () => {
    const text = { cwd: '/repo' };
    for (const at of ['first', 'waiting', 'close']) {
      const child = pausable();
      const signals = [];
      child.pid = undefined;
      child.kill = (signal) => { signals.push(signal); return true; };
      let calls = 0;
      let release;
      const run = new GitExecutor('git', () => child).run(['log'], {
        ...text, ...(at === 'close' ? { stdoutChunk: 65_536 } : {}),
        onStdout: () => {
          calls += 1;
          if (at === 'waiting' && calls === 1) return new Promise((resolve) => { release = resolve; });
          throw new Error('too long');
        },
      });
      child.stdout.emit('data', 'one');
      if (at === 'waiting') {
        child.stdout.emit('data', 'two');
        release();
        await new Promise((resolve) => setImmediate(resolve));
      }
      if (at !== 'close') expect(signals.length, at).toBeGreaterThan(0);
      child.stdout.emit('data', 'three');
      child.emit('close', null, 'SIGTERM');
      await expect(run, at).rejects.toThrow('too long');
      expect(calls, at).toBe(at === 'waiting' ? 2 : 1);
    }
  });

  it('still finishes on cancel while paused on a promise that never settles', async () => {
    const child = pausable();
    child.pid = undefined;
    child.kill = () => true;
    const executor = new GitExecutor('git', () => child);
    const abort = new AbortController();
    const run = executor.run(['log'], { cwd: '/repo', signal: abort.signal, onStdout: () => new Promise(() => {}) });
    child.stdout.emit('data', 'chunk');
    expect(child.stdout.pause).toHaveBeenCalled();
    abort.abort();
    expect(child.stdout.resume).toHaveBeenCalled();
    child.emit('close', null, 'SIGTERM');
    const result = await run;
    expect(result.cancelled).toBe(true);
  });

  it('gathers small reads into one call when asked, and hands over the rest at close', async () => {
    const child = pausable();
    const executor = new GitExecutor('git', () => child);
    const calls = [];
    const run = executor.run(['log'], { cwd: '/repo', stdoutChunk: 65_536, onStdout: (chunk) => { calls.push(chunk.length); } });
    for (let i = 0; i < 3; i++) child.stdout.emit('data', 'x'.repeat(100));
    expect(calls).toEqual([]);
    child.stdout.emit('data', 'y'.repeat(70_000));
    expect(calls).toEqual([70_300]);
    child.stdout.emit('data', 'z'.repeat(50));
    child.emit('close', 0, null);
    await run;
    expect(calls).toEqual([70_300, 50]);
  });

  it('lets background work start while a parkable run is parked, and not before', async () => {
    const children = [];
    const executor = new GitExecutor('git', () => {
      const child = pausable();
      children.push(child);
      return child;
    });
    let release;
    const parked = executor.run(['log'], {
      cwd: '/repo', parkable: true, onStdout: () => new Promise((resolve) => { release = resolve; }),
    });
    const background = executor.run(['rev-list'], { cwd: '/repo', background: true });
    await new Promise((resolve) => setImmediate(resolve));
    expect(children).toHaveLength(1); // the control: the stream is still running, so it waits

    children[0].stdout.emit('data', 'a page');
    await new Promise((resolve) => setImmediate(resolve));
    expect(children).toHaveLength(2); // parked: the background run has started
    children[1].emit('close', 0, null);
    await background;

    release();
    children[0].emit('close', 0, null);
    await parked;
  });

  it('ignores any other return value, so `(chunk) => (out += chunk)` never pauses', async () => {
    const child = pausable();
    const executor = new GitExecutor('git', () => child);
    let out = '';
    const run = executor.run(['status'], { cwd: '/repo', onStdout: (chunk) => (out += chunk) });
    child.stdout.emit('data', 'a');
    child.emit('close', 0, null);
    await run;
    expect(out).toBe('a');
    expect(child.stdout.pause).not.toHaveBeenCalled();
  });
});

/**
 * The executor's four collecting helpers — `text`, `records`, `configValue`, `remoteNames`.
 *
 * @covers REQ-ARC-023
 *
 * These four methods hold what would otherwise be copies of the NUL-splitting loop, the
 * `text()` and `config()` helpers and "which remotes does this repository have". Consolidation moves the risk from "four copies drift" to "one
 * copy is wrong everywhere", which is only an improvement while the one copy is pinned.
 *
 * The contract that most needs pinning is `text`'s: it deliberately does **not** throw on
 * a non-zero exit, so every caller now reads a failed probe as an answer. That is a
 * decision with consequences, and a decision with consequences is a test.
 */
describe('UT-ARC-023 — the executor collects output', () => {
  /** A child that emits the given stdout chunks and then closes with `code`. */
  const emitting = (chunks, code = 0, stderrChunks = []) => {
    const child = fakeChild();
    setImmediate(() => {
      for (const chunk of chunks) child.stdout.emit('data', chunk);
      for (const chunk of stderrChunks) child.stderr.emit('data', chunk);
      child.emit('close', code, null);
    });
    return child;
  };

  it('joins every stdout chunk, in order, without losing a boundary', async () => {
    const executor = new GitExecutor('git', () => emitting(['abc', 'def\n', 'ghi']));
    expect(await executor.text(['log'], { cwd: '/r' })).toBe('abcdef\nghi');
  });

  it('returns the empty string when the command produced no stdout', async () => {
    const executor = new GitExecutor('git', () => emitting([]));
    expect(await executor.text(['remote'], { cwd: '/r' })).toBe('');
  });

  it('does not throw on a non-zero exit — the contract every probe now depends on', async () => {
    // `GitExecutor.text` does not throw `GitError`: "a probe's empty answer is the answer".
    // This is the negative control: a failing command
    // must resolve, not reject, and must hand back whatever git managed to print.
    const executor = new GitExecutor('git', () => emitting(['partial'], 128, ['fatal: no such ref\n']));
    await expect(executor.text(['rev-parse', 'nope'], { cwd: '/r' })).resolves.toBe('partial');
  });

  it('reports stdout even when git also wrote to stderr', async () => {
    const executor = new GitExecutor('git', () => emitting(['out'], 1, ['warning: something\n']));
    expect(await executor.text(['status'], { cwd: '/r' })).toBe('out');
  });

  it('splits NUL-delimited output across chunk boundaries, and drops the trailing empty', async () => {
    // The nine copies this replaced each had to get the split-record case right. `b.txt`
    // arrives in two pieces, which is the case a naive `chunk.split('\0')` loses.
    const executor = new GitExecutor('git', () => emitting(['a.txt\0b.', 'txt\0c.txt\0']));
    const result = await executor.records(['ls-files', '-z'], { cwd: '/r' });
    expect(result.records).toEqual(['a.txt', 'b.txt', 'c.txt']);
  });

  it('keeps a final record that arrived without its terminator', async () => {
    // git terminates every record; a killed git may not. Dropping the tail silently is
    // how a partial listing reads as a complete one.
    const executor = new GitExecutor('git', () => emitting(['a.txt\0b.txt']));
    expect((await executor.records(['ls-files', '-z'], { cwd: '/r' })).records)
      .toEqual(['a.txt', 'b.txt']);
  });

  it('carries the exit code beside the records, which is why it is not an array', async () => {
    // The comment on the method says half the callers need the exit code to tell "nothing
    // matched" from "the command failed". Both cases produce zero records, so the exit
    // code is the only thing that distinguishes them.
    const executor = new GitExecutor('git', () => emitting([]));
    const matchedNothing = await executor.records(['for-each-ref', '-z'], { cwd: '/r' });
    expect(matchedNothing).toMatchObject({ exitCode: 0, records: [] });

    const failed = new GitExecutor('git', () => emitting([], 128));
    expect(await failed.records(['for-each-ref', '-z'], { cwd: '/r' }))
      .toMatchObject({ exitCode: 128, records: [] });
  });

  it('reads a config value, and reads an unset key as null rather than as empty', async () => {
    // `git config --get` exits 1 for a key that is not set. Returning `''` for that would
    // make "set to the empty string" and "not set at all" the same answer, and
    // `commit.gpgsign=` is a real way to spell the first.
    const set = new GitExecutor('git', () => emitting(['true\n']));
    expect(await set.configValue('/r', 'commit.gpgsign')).toBe('true');

    const unset = new GitExecutor('git', () => emitting([''], 1));
    expect(await unset.configValue('/r', 'commit.gpgsign')).toBe(null);
  });

  it('asks git for the value rather than for the whole config', async () => {
    let seen;
    const executor = new GitExecutor('git', (_c, args) => {
      seen = args;
      return emitting(['x\n']);
    });
    await executor.configValue('/r', 'user.name');
    expect(seen.slice(-3)).toEqual(['config', '--get', 'user.name']);
  });

  it('lists remotes in git\'s own order, and reads none as an empty list', async () => {
    const two = new GitExecutor('git', () => emitting(['origin\nupstream\n']));
    expect(await two.remoteNames('/r')).toEqual(['origin', 'upstream']);

    // Measured on git 2.55: `git remote` in a repository with none exits 0 and prints
    // nothing. An empty list, not a one-element list containing the empty string — the
    // difference between "no remote configured" and a remote literally named "".
    const none = new GitExecutor('git', () => emitting(['']));
    expect(await none.remoteNames('/r')).toEqual([]);
  });

  it('does not invent a remote from trailing whitespace', async () => {
    const executor = new GitExecutor('git', () => emitting(['origin\n\n']));
    expect(await executor.remoteNames('/r')).toEqual(['origin']);
  });
});

/**
 * The observer surface, and the failure modes of the process it watches.
 *
 * @covers REQ-TW-010, REQ-ARC-025
 *
 * `observe()`, the notification loop, the "an observer must never break the command it is
 * observing" guard, the group kill and the spawn-error path. REQ-TW-010's whole claim — that
 * nothing runs unlogged — rests on the first two.
 */
/**
 * A hook that leaves a job in the background holds git's stdout and stderr after git has
 * exited. The child here is a shell script standing in for git (tier 1 spawns no git, REQ-TST-001):
 * it writes git's last line, leaves `sleep 20 &` holding both pipes, and exits 0, as git does after a
 * push whose pre-push hook did that. Without the fix the run ends only when the sleep does.
 *
 * @covers REQ-ARC-025
 */
describe('UT-ARC-025 — a run ends when git exits, not when what it started lets go of its output', () => {
  beforeEach((ctx) => {
    if (process.platform !== 'win32') return;
    ctx.task.meta.skipReason = 'the stand-in for git is a POSIX shell script';
    ctx.skip();
  });
  const stand = () => {
    const dir = mkdtempSync(joinPath(tmpdir(), 'held-'));
    const script = joinPath(dir, 'git');
    writeTemp(script, '#!/bin/sh\necho "To origin: main -> main (forced update)" >&2\nsleep 20 &\necho $! > "$HELD_PID"\nexit 0\n', { mode: 0o755 });
    const pid = joinPath(dir, 'pid');
    const done = () => {
      try { process.kill(Number(readTemp(pid, 'utf8'))); } catch { /* gone already */ }
      removeTemp(dir, { recursive: true, force: true });
    };
    return { dir, script, pid, done };
  };

  it('ends with git\'s exit code, not as a cancel, within the grace, and the console is told why', async () => {
    const { dir, script, pid, done } = stand();
    try {
      const executor = new GitExecutor(script);
      const seen = [];
      executor.observe((record) => seen.push(record));
      const started = Date.now();
      const result = await executor.run(['push'], { cwd: dir, intent: 'mutate', env: { HELD_PID: pid } });
      const took = Date.now() - started;
      expect(result.exitCode).toBe(0);
      expect(result.cancelled).toBe(false);
      expect(result.stderr).toContain('forced update');
      expect(took).toBeGreaterThanOrEqual(OUTPUT_HELD_MS - 50);
      expect(took).toBeLessThan(3000);
      expect(seen[0]?.heldOpen).toBe(true);
      // The control: the background job was still running when the run ended.
      expect(() => process.kill(Number(readTemp(pid, 'utf8')), 0)).not.toThrow();
    } finally {
      done();
    }
  });

  it('keeps git\'s result when Cancel comes after git exited (a push git made is not a cancelled one)', async () => {
    const { dir, script, pid, done } = stand();
    try {
      const executor = new GitExecutor(script);
      const controller = new AbortController();
      const run = executor.run(['push'], { cwd: dir, intent: 'mutate', env: { HELD_PID: pid }, signal: controller.signal });
      // Cancel once the script has exited and its job still holds the output.
      await vi.waitFor(() => expect(executor.diagnostics().running[0]?.exitedMsAgo).toEqual(expect.any(Number)), { timeout: 2000, interval: 10 });
      controller.abort();
      const result = await run;
      expect(result.exitCode).toBe(0);
      expect(result.cancelled).toBe(false);
    } finally {
      done();
    }
  });
});

describe('UT-ARC-025 — every invocation is observed, and nothing an observer does breaks it', () => {
  it('tells each observer what ran, with the redacted argv and the exit code', async () => {
    const child = fakeChild();
    const executor = new GitExecutor('git', () => child);
    const seen = [];
    executor.observe((entry) => seen.push(entry));

    const run = executor.run(['push', 'https://u:secret@h/r.git'], { cwd: '/repo' });
    child.emit('close', 1, null);
    await run;

    expect(seen).toHaveLength(1);
    expect(seen[0].cwd).toBe('/repo');
    expect(seen[0].exitCode).toBe(1);
    expect(seen[0].args.join(' ')).not.toContain('secret');
    expect(seen[0].args.join(' ')).toContain('***');
  });

  it('stops telling a disposed observer, and keeps telling the others', async () => {
    const executor = new GitExecutor('git', () => {
      const child = fakeChild();
      setImmediate(() => child.emit('close', 0, null));
      return child;
    });
    const gone = [];
    const stays = [];
    const subscription = executor.observe((entry) => gone.push(entry));
    executor.observe((entry) => stays.push(entry));

    await executor.run(['status'], { cwd: '/r' });
    subscription.dispose();
    await executor.run(['status'], { cwd: '/r' });

    expect(gone).toHaveLength(1);
    expect(stays).toHaveLength(2);
  });

  it('survives an observer that throws, and still resolves the command', async () => {
    // The console is an observer. A logging failure that took the git command down with
    // it would turn a cosmetic bug into a broken extension.
    const executor = new GitExecutor('git', () => {
      const child = fakeChild();
      setImmediate(() => child.emit('close', 0, null));
      return child;
    });
    const after = [];
    executor.observe(() => { throw new Error('the console blew up'); });
    executor.observe((entry) => after.push(entry));

    await expect(executor.run(['status'], { cwd: '/r' })).resolves.toMatchObject({ exitCode: 0 });
    expect(after).toHaveLength(1);
  });

  it('rejects when git cannot be spawned at all', async () => {
    // "missing git" is on the corner-case list and was on no test. A `spawn` that throws
    // synchronously (ENOENT on some platforms) and one that emits `error` (ENOENT on
    // others) are two different code paths to the same user-visible failure.
    const throwing = new GitExecutor('/nowhere/git', () => { throw new Error('spawn ENOENT'); });
    await expect(throwing.run(['status'], { cwd: '/r' })).rejects.toThrow('spawn ENOENT');

    const child = fakeChild();
    const erroring = new GitExecutor('/nowhere/git', () => child);
    // A folder that exists: with a missing one the same ENOENT is the folder's, a failed run.
    const run = erroring.run(['status'], { cwd: process.cwd() });
    child.emit('error', new Error('spawn ENOENT'));
    await expect(run).rejects.toThrow('spawn ENOENT');
  });

  it('signals the whole process group, not just git', async () => {
    // REQ-ARC-025's real content: `ls-remote` over HTTPS runs `git-remote-https`, and
    // signalling only the parent leaves the helper holding the stdout pipe so `close`
    // never fires. The existing tests all use a pid-less fake, which takes the fallback
    // branch — so the group kill this function exists for was never exercised.
    const child = fakeChild();
    child.pid = 4242;
    const signalled = [];
    const realKill = process.kill;
    process.kill = (pid, signal) => { signalled.push([pid, signal]); };
    try {
      const executor = new GitExecutor('git', () => child);
      const controller = new AbortController();
      const run = executor.run(['ls-remote'], { cwd: '/r', signal: controller.signal });
      controller.abort();
      child.emit('close', null, 'SIGTERM');
      await run;
    } finally {
      process.kill = realKill;
    }

    // Negative pid addresses the group; the child's own kill must not also have been used.
    //
    // **Windows has no such group, and `signalTree` says so** — it guards the group kill with
    // `process.platform !== 'win32'` and falls through to `child.kill`. An assertion of the group
    // kill on every platform fails on `windows-latest` and passes on ubuntu and macOS, though the
    // product is right. Both branches are asserted, so neither can quietly stop happening.
    if (process.platform === 'win32') {
      expect(signalled).toEqual([]);
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    } else {
      expect(signalled).toEqual([[-4242, 'SIGTERM']]);
      expect(child.kill).not.toHaveBeenCalled();
    }
  });

  it('falls back to the child when the group cannot be signalled', async () => {
    const child = fakeChild();
    child.pid = 4243;
    const realKill = process.kill;
    process.kill = () => { throw new Error('ESRCH'); };
    try {
      const executor = new GitExecutor('git', () => child);
      const controller = new AbortController();
      const run = executor.run(['ls-remote'], { cwd: '/r', signal: controller.signal });
      controller.abort();
      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
      child.emit('close', null, 'SIGTERM');
      await run;
    } finally {
      process.kill = realKill;
    }
  });
});

/**
 * Background work waits for a gap rather than racing for the machine (REQ-PERF-014).
 *
 * @covers REQ-PERF-014
 *
 * Log indexing must never block other work, such as showing or hiding annotations, on a huge
 * repository.
 *
 * Measured, because the numbers decide what the fix has to be. One full index build of a
 * 250 000-commit repository: 60 s of git, the index parser **155 ms** in total across fifty
 * pages, and **1.3 s** of blocked extension host. So one build is not the problem, and
 * `IT-PERF-008` passes. **Eight** builds at once, eight full-history walks of five-minute
 * repositories, saturate the machine, and *Annotate* then finishes only when indexing does,
 * with nothing deadlocked.
 *
 * Driven here rather than in a host because the question is about **ordering of spawns**, and
 * a fake child answers it exactly: the same test against a real git would be a stopwatch.
 */
describe('UT-PERF-014 — a background invocation waits for the foreground to finish', () => {
  const spawnedBy = () => {
    const spawns = [];
    const children = [];
    const executor = new GitExecutor('/usr/bin/git', (_cmd, args) => {
      spawns.push(args);
      const child = fakeChild();
      children.push(child);
      return child;
    });
    return { executor, spawns, children };
  };

  /** The subcommand of one recorded argv, past this extension's own `-c` pairs. */
  const subcommand = (args) => {
    let at = 0;
    while (args[at] === '-c') at += 2;
    return args[at];
  };

  it('does not start while a foreground command is still running', async () => {
    const { executor, spawns, children } = spawnedBy();

    const foreground = executor.run(['blame', 'file.ts'], { cwd: '/repo' });
    // The control: the foreground command starts in the calling turn, which is the contract a
    // dozen tests in this file depend on and the thing the gate must not break.
    expect(spawns.map(subcommand)).toEqual(['blame']);

    const background = executor.run(['log', '--all'], { cwd: '/repo', background: true });
    // Two turns, so a gate that merely deferred by a tick would be caught here.
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(spawns.map(subcommand)).toEqual(['blame']);

    children[0].emit('close', 0, null);
    await foreground;
    // The gap has arrived, so the background one starts. Awaited by turn rather than by
    // promise: its own child is never closed here, and awaiting it would hang the test on a
    // process that exists only to have been spawned.
    await new Promise((resolve) => setImmediate(resolve));
    expect(spawns.map(subcommand)).toEqual(['blame', 'log']);
    children[1].emit('close', 0, null);
    await background;
  });

  it('starts at once when nothing is in the foreground', async () => {
    // Starved is not stopped: with the machine idle a background task must not be waiting on
    // a gap that has already arrived.
    const { executor, spawns, children } = spawnedBy();
    const background = executor.run(['log', '--all'], { cwd: '/repo', background: true });
    await new Promise((resolve) => setImmediate(resolve));
    expect(spawns.map(subcommand)).toEqual(['log']);
    children[0].emit('close', 0, null);
    await background;
  });

  it('lets the foreground through while the background is queued behind it', async () => {
    // The point of the whole thing: the user's second click must not queue behind the index.
    const { executor, spawns, children } = spawnedBy();
    const first = executor.run(['blame', 'a.ts'], { cwd: '/repo' });
    executor.run(['log', '--all'], { cwd: '/repo', background: true });
    const second = executor.run(['blame', 'b.ts'], { cwd: '/repo' });

    // Both foreground commands have spawned and the background one has not, in one turn.
    expect(spawns.map(subcommand)).toEqual(['blame', 'blame']);

    children[0].emit('close', 0, null);
    children[1].emit('close', 0, null);
    await Promise.all([first, second]);
  });
});

/** @covers REQ-ARC-025, REQ-GIT-024, REQ-TW-032 */
describe('UT-ARC-025 — Cancel, the grace and the live events', () => {
  const tick = () => new Promise((r) => setImmediate(r));
  const pausable = () => {
    const child = fakeChild();
    child.stdout.pause = vi.fn();
    child.stdout.resume = vi.fn();
    child.stdout.destroy = vi.fn();
    child.stderr.destroy = vi.fn();
    return child;
  };
  /** Settled within a few turns, or the string 'pending'. */
  const soon = async (promise) => {
    let value = 'pending';
    promise.then((result) => { value = result; }, (error) => { value = error; });
    for (let i = 0; i < 5; i++) await tick();
    return value;
  };

  it('finishes a Cancel that comes after git exited while a consumer that never settles holds the stream', async () => {
    const child = pausable();
    child.pid = undefined;
    const executor = new GitExecutor('git', () => child);
    const abort = new AbortController();
    const run = executor.run(['log'], { cwd: '/repo', signal: abort.signal, onStdout: () => new Promise(() => {}) });
    child.stdout.emit('data', 'chunk');
    expect(child.stdout.pause).toHaveBeenCalled();
    child.emit('exit', 0, null);
    abort.abort();
    expect(child.stdout.resume).toHaveBeenCalled();
    child.emit('close', 0, null);
    const result = await soon(run);
    expect(result).not.toBe('pending');
    // git's own result stands; the consumer was cut off, so it is not a whole read.
    expect(result.exitCode).toBe(0);
    expect(result.cancelled).toBe(true);
  });

  it('gives a read no grace: it ends at close, however long after exit', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const child = pausable();
      const executor = new GitExecutor('git', () => child);
      const run = executor.run(['ls-remote', 'origin'], { cwd: '/repo', onStdout: () => undefined });
      child.emit('exit', 0, null);
      vi.advanceTimersByTime(OUTPUT_HELD_MS * 3);
      await tick();
      expect(child.stdout.destroy).not.toHaveBeenCalled();
      child.emit('close', 0, null);
      expect((await run).heldOpen).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a cancelled read\'s output go after the grace, when something else still holds it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const child = pausable();
      child.pid = undefined;
      const executor = new GitExecutor('git', () => child);
      const abort = new AbortController();
      const run = executor.run(['ls-remote', 'origin'], { cwd: '/repo', signal: abort.signal, onStdout: () => undefined });
      abort.abort();
      child.emit('exit', null, 'SIGTERM');
      expect(child.stdout.destroy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(OUTPUT_HELD_MS);
      await tick();
      expect(child.stdout.destroy).toHaveBeenCalled();
      // Node closes the child once its streams are destroyed.
      child.emit('close', null, 'SIGTERM');
      const result = await run;
      expect(result.cancelled).toBe(true);
      expect(result.heldOpen).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a mutation\'s output go only after a grace with no data, and says so in the result', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const child = pausable();
      const executor = new GitExecutor('git', () => child);
      const run = executor.run(['push'], { cwd: '/repo', intent: 'mutate' });
      await tick();
      child.emit('exit', 0, null);
      // Data after git's exit: what git wrote last, or what it started still writing.
      child.stderr.emit('data', 'To origin\n');
      vi.advanceTimersByTime(OUTPUT_HELD_MS);
      await tick();
      expect(child.stderr.destroy).not.toHaveBeenCalled();
      vi.advanceTimersByTime(OUTPUT_HELD_MS);
      await tick();
      expect(child.stderr.destroy).toHaveBeenCalled();
      child.emit('close', 0, null);
      const result = await run;
      expect(result.heldOpen).toBe(true);
      expect(result.stderr).toBe('To origin\n');
    } finally {
      vi.useRealTimers();
    }
  });

  it('interrupts a cancelled commit as Ctrl+C does, kills it only after 10 s, and says its hooks were killed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const child = pausable();
      child.pid = undefined;
      const executor = new GitExecutor('git', () => child);
      const abort = new AbortController();
      const run = executor.run(['commit', '--file=-'], { cwd: '/repo', intent: 'mutate', signal: abort.signal, stdin: 'm' });
      await tick();
      abort.abort();
      expect(child.kill.mock.calls.map(([signal]) => signal)).toEqual(['SIGINT']);
      vi.advanceTimersByTime(9_900);
      expect(child.kill.mock.calls.map(([signal]) => signal)).toEqual(['SIGINT']);
      vi.advanceTimersByTime(100);
      expect(child.kill.mock.calls.map(([signal]) => signal)).toEqual(['SIGINT', 'SIGKILL']);
      child.emit('close', null, 'SIGKILL');
      const result = await run;
      expect(result.cancelled).toBe(true);
      expect(result.hooksKilled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not say a commit\'s hooks were killed when SIGINT stopped them', async () => {
    const child = pausable();
    child.pid = undefined;
    const executor = new GitExecutor('git', () => child);
    const abort = new AbortController();
    const run = executor.run(['commit', '--file=-'], { cwd: '/repo', intent: 'mutate', signal: abort.signal, stdin: 'm' });
    await tick();
    abort.abort();
    child.emit('close', null, 'SIGINT');
    const result = await run;
    expect(result.cancelled).toBe(true);
    expect(result.hooksKilled).toBeUndefined();
  });

  it('still cancels any other command with SIGTERM', async () => {
    const child = pausable();
    child.pid = undefined;
    const executor = new GitExecutor('git', () => child);
    const abort = new AbortController();
    const run = executor.run(['push'], { cwd: '/repo', intent: 'mutate', signal: abort.signal });
    await tick();
    abort.abort();
    expect(child.kill.mock.calls.map(([signal]) => signal)).toEqual(['SIGTERM']);
    child.emit('close', null, 'SIGTERM');
    await run;
  });

  it('runs `onStart` inside the queue slot, after the job ahead, and never for a run cancelled while it waited', async () => {
    const children = [];
    const executor = new GitExecutor('git', () => { const child = pausable(); children.push(child); return child; });
    const ahead = executor.run(['pull', '--no-rebase'], { cwd: '/repo', intent: 'mutate' });
    const order = [];
    const next = executor.run(['commit'], { cwd: '/repo', intent: 'mutate', onStart: async () => { order.push('start'); } });
    const abort = new AbortController();
    const declined = executor.run(['commit'], { cwd: '/repo', intent: 'mutate', signal: abort.signal, onStart: async () => { order.push('declined'); } });
    await tick();
    expect(order).toEqual([]);
    abort.abort();
    expect((await declined).cancelled).toBe(true);
    order.push('pull ends');
    children[0].emit('close', 0, null);
    await ahead;
    await vi.waitFor(() => expect(children).toHaveLength(2));
    expect(order).toEqual(['pull ends', 'start']);
    children[1].emit('close', 0, null);
    await next;
    for (let i = 0; i < 5; i++) await tick();
    expect(order).toEqual(['pull ends', 'start']);
  });

  it('does not count a job that has finished as the one ahead', async () => {
    const children = [];
    const executor = new GitExecutor('git', () => { const child = pausable(); children.push(child); return child; });
    const first = executor.run(['commit'], { cwd: '/repo', intent: 'mutate' });
    await tick();
    children[0].emit('close', 0, null);
    await first;
    const waits = [];
    const next = executor.run(['push'], { cwd: '/repo', intent: 'mutate', onWait: (label) => waits.push(label) });
    expect(waits).toEqual([]);
    await vi.waitFor(() => expect(children).toHaveLength(2));
    children[1].emit('close', 0, null);
    await next;
  });

  it('redacts what a run waits for as one string, so a secret in a later word is found', async () => {
    const children = [];
    const executor = new GitExecutor('git', () => { const child = pausable(); children.push(child); return child; });
    const events = [];
    executor.watch((event) => events.push(event));
    const ahead = executor.run(['fetch', '--token', 'sekrit'], { cwd: '/repo', intent: 'mutate' });
    const waits = [];
    const next = executor.run(['push'], { cwd: '/repo', intent: 'mutate', onWait: (label) => waits.push(label) });
    expect(waits).toEqual(['git fetch --token ***']);
    // The queue in Dump Diagnostics gives the same label.
    expect(JSON.stringify(executor.diagnostics())).toContain('fetch --token ***');
    expect(JSON.stringify(executor.diagnostics())).not.toContain('sekrit');
    expect(JSON.stringify(events)).not.toContain('sekrit');
    await tick();
    children[0].emit('close', 0, null);
    await ahead;
    await vi.waitFor(() => expect(children).toHaveLength(2));
    children[1].emit('close', 0, null);
    await next;
  });

  it('redacts stderr by the line, so a credential split across two reads is still hidden', async () => {
    const child = pausable();
    const executor = new GitExecutor('git', () => child);
    const events = [];
    executor.watch((event) => events.push(event));
    const heard = [];
    const run = executor.run(['push'], { cwd: '/repo', intent: 'mutate', onStderr: (text) => heard.push(text) });
    await tick();
    child.stderr.emit('data', 'hook: https://u:sec');
    child.stderr.emit('data', 'ret@h/r.git\nunended');
    child.emit('close', 0, null);
    const result = await run;
    for (const text of [heard.join(''), result.stderr, events.filter((e) => e.kind === 'output').map((e) => e.text).join('')]) {
      expect(text).not.toContain('secret');
      expect(text).toContain('hook: https://u:***@h/r.git\n');
      expect(text).toContain('unended');
    }
    expect(events.filter((e) => e.kind === 'output').every((e) => e.stream === 'err')).toBe(true);
  });

  it('numbers runs across executors, so two that share the console never share a number', async () => {
    const events = [];
    const children = [];
    const one = new GitExecutor('git', () => { const child = pausable(); children.push(child); return child; });
    const two = new GitExecutor('scalar', () => { const child = pausable(); children.push(child); return child; });
    one.watch((event) => events.push(event));
    two.watch((event) => events.push(event));
    const a = one.run(['commit'], { cwd: '/a', intent: 'mutate' });
    const b = two.run(['register'], { cwd: '/b', intent: 'mutate' });
    await vi.waitFor(() => expect(children).toHaveLength(2));
    const runs = events.filter((event) => event.kind === 'started').map((event) => event.run);
    expect(new Set(runs).size).toBe(2);
    for (const child of children) child.emit('close', 0, null);
    await Promise.all([a, b]);
  });

  it('tells the watcher when a mutation could not start, so its live entry ends', async () => {
    const child = pausable();
    const executor = new GitExecutor('git', () => child);
    const events = [];
    executor.watch((event) => events.push(event));
    const run = executor.run(['commit'], { cwd: process.cwd(), intent: 'mutate' });
    await tick();
    child.emit('error', new Error('spawn git EACCES'));
    await expect(run).rejects.toThrow('EACCES');
    const started = events.find((event) => event.kind === 'started');
    expect(events.at(-1)).toEqual({ kind: 'failed', run: started.run, error: 'spawn git EACCES' });
  });

  it('tells the watcher of a run cancelled while it waited', async () => {
    const children = [];
    const executor = new GitExecutor('git', () => { const child = pausable(); children.push(child); return child; });
    const events = [];
    executor.watch((event) => events.push(event));
    const ahead = executor.run(['fetch'], { cwd: '/repo', intent: 'mutate' });
    const abort = new AbortController();
    const next = executor.run(['push', 'origin'], { cwd: '/repo', intent: 'mutate', signal: abort.signal });
    abort.abort();
    await next;
    expect(events.filter((event) => event.kind === 'declined')).toEqual([{ kind: 'declined', cwd: '/repo', args: expect.arrayContaining(['push', 'origin']) }]);
    await tick();
    children[0].emit('close', 0, null);
    await ahead;
  });
});

/** @covers REQ-ARC-025, REQ-TW-032 */
describe('UT-ARC-025 — a gated commit, a Cancel during onStart, and output held past exit', () => {
  const tick = () => new Promise((r) => setImmediate(r));
  const pausable = () => {
    const child = fakeChild();
    child.pid = undefined;
    child.stdout.pause = vi.fn();
    child.stdout.resume = vi.fn();
    child.stdout.destroy = vi.fn();
    child.stderr.destroy = vi.fn();
    return child;
  };
  const signals = (child) => child.kill.mock.calls.map(([signal]) => signal);

  it('interrupts the review page\'s gated commit, whose `-c` settings come before `commit`, as any commit', async () => {
    const child = pausable();
    const executor = new GitExecutor('git', () => child);
    const abort = new AbortController();
    const run = executor.run(['-c', 'core.hooksPath=/tmp/w', '-c', 'hook.pre-commit.enabled=false', 'commit', '--file=/tmp/m'],
      { cwd: '/repo', intent: 'mutate', signal: abort.signal });
    await tick();
    abort.abort();
    expect(signals(child)).toEqual(['SIGINT']);
    child.emit('close', null, 'SIGINT');
    await run;
  });

  it('does not start git when Cancel came while `onStart` ran', async () => {
    const children = [];
    const executor = new GitExecutor('git', () => { const child = pausable(); children.push(child); return child; });
    const abort = new AbortController();
    const result = await executor.run(['commit'], { cwd: '/repo', intent: 'mutate', signal: abort.signal, onStart: async () => { abort.abort(); } });
    expect(result.cancelled).toBe(true);
    expect(children).toHaveLength(0);
  });

  it('ends at Cancel while `onStart` never ends, frees the queue, and starts no git when `onStart` ends later', async () => {
    const children = [];
    const executor = new GitExecutor('git', (_git, args) => { const child = pausable(); children.push({ child, args }); return child; });
    const abort = new AbortController();
    let end;
    const check = new Promise((resolve) => { end = resolve; });
    let reached = false;
    const push = executor.run(['push'], { cwd: '/repo', intent: 'mutate', signal: abort.signal, onStart: () => { reached = true; return check; } });
    const next = executor.run(['fetch'], { cwd: '/repo', intent: 'mutate' });
    await vi.waitFor(() => expect(reached).toBe(true));
    expect(children).toHaveLength(0);
    abort.abort();
    expect((await push).cancelled).toBe(true);
    await vi.waitFor(() => expect(children).toHaveLength(1));
    expect(children[0].args).toContain('fetch');
    end();
    children[0].child.emit('close', 0, null);
    await next;
    for (let i = 0; i < 5; i++) await tick();
    expect(children).toHaveLength(1);
  });

  it('hands on a line that has no end after 1 s without output, redacted', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const child = pausable();
      const executor = new GitExecutor('git', () => child);
      const heard = [];
      const run = executor.run(['push'], { cwd: '/repo', intent: 'mutate', onStderr: (text) => heard.push(text) });
      await tick();
      child.stderr.emit('data', 'hook: asking https://u:secret@h/r.git for ');
      vi.advanceTimersByTime(900);
      expect(heard).toEqual([]);
      child.stderr.emit('data', 'a password: ');
      vi.advanceTimersByTime(900);
      expect(heard).toEqual([]);
      vi.advanceTimersByTime(100);
      expect(heard).toEqual(['hook: asking https://u:***@h/r.git for a password: ']);
      child.emit('close', 0, null);
      expect((await run).stderr).toBe('hook: asking https://u:***@h/r.git for a password: ');
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a mutation\'s output go at most 5 s after git exited, however long something keeps writing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      const child = pausable();
      const executor = new GitExecutor('git', () => child);
      const run = executor.run(['push'], { cwd: '/repo', intent: 'mutate' });
      await tick();
      child.emit('exit', 0, null);
      for (let i = 0; i < 12; i++) {
        child.stderr.emit('data', `still writing ${i}\n`);
        vi.advanceTimersByTime(500);
        await tick();
      }
      expect(child.stderr.destroy).toHaveBeenCalled();
      child.emit('close', 0, null);
      expect((await run).heldOpen).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
