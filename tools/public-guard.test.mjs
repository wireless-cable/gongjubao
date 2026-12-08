/**
 * The public guard over a temporary patterns file: a file with a term fails, a clean one passes.
 * The terms here are invented; the real ones are never committed.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PUBLIC_REPOSITORY, addTerms, matcher, scan, terms } from './public-guard.mjs';

let dir;
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

function patterns(...lines) {
  dir = mkdtempSync(join(tmpdir(), 'public-guard-'));
  const file = join(dir, 'public-guard', 'patterns.txt');
  addTerms(file, lines);
  return matcher(terms(readFileSync(file, 'utf8')));
}

describe('public guard: no tracked file holds a local pattern', () => {
  it('fails on a term in any case, inside an identifier, and in a path', () => {
    const named = patterns('# local terms', 'zorbide', '=Quux');
    const text = ['clean line', 'the Zorbide way', 'setting.zorbideProfile', 'ZORBIDE_KEYS'].join('\n');
    expect(scan([{ path: 'docs/a.md', text }], named)).toEqual(['docs/a.md:2', 'docs/a.md:3', 'docs/a.md:4']);
    expect(scan([{ path: 'mockups/zorbide-ui.html', text: 'clean' }], named)).toEqual(['mockups/zorbide-ui.html:0']);
    expect(scan([{ path: 'assets/zorbide.png', text: undefined }], named)).toEqual(['assets/zorbide.png:0']);
  });

  it('matches an = term only as a whole word in its own case', () => {
    const named = patterns('=Quux');
    expect(scan([{ path: 'a.md', text: 'Quux-221278' }], named)).toEqual(['a.md:1']);
    expect(scan([{ path: 'a.md', text: 'a quux of it\nQuuxes and xQuux' }], named)).toEqual([]);
  });

  it('passes clean files and a binary file with a clean path', () => {
    const named = patterns('zorbide', '=Quux');
    expect(scan([
      { path: 'REQUIREMENTS.md', text: 'The reference implementation does this; the specification says so.' },
      { path: 'assets/icon.png', text: undefined },
    ], named)).toEqual([]);
  });

  it('allows a term inside the public repository path, and nowhere else', () => {
    // The account is a term of the identity file; it is read from the constant, so this file holds no term.
    const [account, name] = PUBLIC_REPOSITORY.split('/');
    const named = matcher([account]);
    expect(named(`https://github.com/${PUBLIC_REPOSITORY}/issues`)).toBe(false);
    expect(named(`if: github.repository == '${PUBLIC_REPOSITORY}'`)).toBe(false);
    // The control: the account alone, the private repository and another repository of it fail.
    expect(named(`by ${account}`)).toBe(true);
    expect(named(`${PUBLIC_REPOSITORY}_devel`)).toBe(true);
    expect(named(`${PUBLIC_REPOSITORY}-devel`)).toBe(true);
    expect(named(`${account}/${name}2`)).toBe(true);
    expect(named(`${account}/other ${PUBLIC_REPOSITORY}`)).toBe(true);
  });

  it('allows the account as the publisher of the extension IDs and in the manifest, and nowhere else', () => {
    const [account, name] = PUBLIC_REPOSITORY.split('/');
    const named = matcher([account]);
    for (const text of [`code --install-extension ${account}.${name}`, `${account}.${name}-companion`, `${account}.${name}-1.0.1`,
      `/${account}\\.${name}-\\d+/`, `  "publisher": "${account}",`]) expect(named(text), text).toBe(false);
    // The control: another name after the account, the private repository's name and another publisher value fail.
    for (const text of [`${account}.${name}_devel`, `${account}.${name}2`, `${account}.other`, `"publisher": "${account}-x"`, `"author": "${account}"`]) {
      expect(named(text), text).toBe(true);
    }
  });

  it('has nothing to match without terms, and appends only new terms', () => {
    expect(matcher(terms('# only a comment\n\n'))).toBeNull();
    dir = mkdtempSync(join(tmpdir(), 'public-guard-'));
    const file = join(dir, 'patterns.txt');
    expect(addTerms(file, ['zorbide', 'zorbide', ''])).toBe(1);
    expect(addTerms(file, ['zorbide', '=Quux'])).toBe(1);
    expect(readFileSync(file, 'utf8')).toBe('zorbide\n=Quux\n');
  });
});
