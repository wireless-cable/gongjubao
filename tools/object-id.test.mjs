/**
 * UT-GIT-050 — object ids whatever the repository's format, and no SHA-1 width assumed in `src/`.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  formatArgs, parseFormats, DEFAULT_FORMATS, oidLength, zeroOid, emptyTree, isFullOid, HASH_LIKE, OID_SOURCE,
} from '../src/core/git/object-id.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function sources(directory) {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });
}

/**
 * Where a SHA-1-width literal is allowed, and why. Everything else in `src/` must not have one.
 */
const ALLOWED = new Map([
  ['src/core/git/object-id.ts', 'the one place both widths and both empty trees are written down'],
]);

/** @covers REQ-GIT-050 */
describe('UT-GIT-050 — the object format comes from the repository, never from a constant', () => {
  it('reads both formats, and takes an older git that cannot say for sha1 + files', () => {
    expect(formatArgs()).toEqual(['rev-parse', '--show-object-format', '--show-ref-format']);
    expect(parseFormats('sha256\nreftable\n')).toEqual({ object: 'sha256', ref: 'reftable' });
    expect(parseFormats('sha1\nfiles\n')).toEqual({ object: 'sha1', ref: 'files' });
    // git 2.29–2.44 knows the first option only and echoes the second back.
    expect(parseFormats('sha1\n--show-ref-format\n')).toEqual({ object: 'sha1', ref: 'files' });
    // Older still: both echoed.
    expect(parseFormats('--show-object-format\n--show-ref-format\n')).toEqual(DEFAULT_FORMATS);
    // REQ-GIT-052: a ref format a later git adds is passed through, not rejected.
    expect(parseFormats('sha256\nfuturefmt\n').ref).toBe('futurefmt');
  });

  it('knows each format\'s width, zero id and empty tree', () => {
    expect([oidLength('sha1'), oidLength('sha256')]).toEqual([40, 64]);
    expect(zeroOid('sha256')).toBe('0'.repeat(64));
    // Verified with `git hash-object -t tree /dev/null` in each format, git 2.56.
    expect(emptyTree('sha1')).toBe('4b825dc642cb6eb9a060e54bf8d69288fbee4904');
    expect(emptyTree('sha256')).toBe('6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321');
  });

  it('recognises a full id of either width, and an abbreviation up to 64', () => {
    expect(isFullOid('a'.repeat(40))).toBe(true);
    expect(isFullOid('a'.repeat(64))).toBe(true);
    expect(isFullOid('a'.repeat(50))).toBe(false);
    expect(HASH_LIKE.test('b'.repeat(64))).toBe(true);
    expect(HASH_LIKE.test('b'.repeat(65))).toBe(false);
    expect(new RegExp(`^${OID_SOURCE}$`).test('c'.repeat(64))).toBe(true);
  });

  it('finds no SHA-1 width, 40-digit constant or read of a ref file in src/', () => {
    const offences = [];
    for (const file of sources(join(ROOT, 'src'))) {
      const path = relative(ROOT, file);
      if (ALLOWED.has(path)) continue;
      readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
        const where = `${path}:${index + 1}`;
        // A pattern that stops at 40: `{40}`, `{7,40}`, `{4,40}` — but not `{40,64}`.
        if (/\{(?:\d+,)?40\}/.test(line)) offences.push(`${where} hash width 40: ${line.trim()}`);
        // A 40-hex literal (the SHA-1 empty tree and friends).
        if (/['"`][0-9a-f]{40}['"`]/.test(line)) offences.push(`${where} 40-digit constant: ${line.trim()}`);
        // A ref read from its file rather than through git.
        if (/readFile[^\n]*(?:\/refs\/|packed-refs)/.test(line)) offences.push(`${where} ref file read: ${line.trim()}`);
      });
    }
    expect(offences).toEqual([]);
  });

  it('the scan above can fail — the control', () => {
    const line = 'const header = /^([0-9a-f]{40}) (\\d+)$/;';
    expect(/\{(?:\d+,)?40\}/.test(line)).toBe(true);
    expect(/['"`][0-9a-f]{40}['"`]/.test("const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';")).toBe(true);
    expect(/readFile[^\n]*(?:\/refs\/|packed-refs)/.test("fs.readFile(`${gitDir}/refs/heads/main`)")).toBe(true);
  });
});
