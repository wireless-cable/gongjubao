/**
 * UT-CMT-106 — the Changes view's file filter: the pattern, the counts, and what Stage All takes.
 *
 * @covers REQ-CMT-106
 */
import { describe, it, expect } from 'vitest';
import { pathFilter, filterCounts, shownToStage } from '../src/core/changes/path-filter.ts';
import { emptyState, isFromPage } from '../src/core/changes/rows.ts';
import { render } from './render.mjs';

const PATHS = ['a.groovy', 'src/b.groovy', 'src/deep/c.lst', 'src/Main.java', 'docs/groovy.md', 'build/out/x.o'];
const shown = (text) => PATHS.filter(pathFilter(text));
const entry = (path, side, more = {}) => ({ path, side, status: side === 'unversioned' ? 'unversioned' : side === 'ignored' ? 'ignored' : 'modified', repository: '', ...more });

describe('UT-CMT-106 — the Changes file filter', () => {
  it('matches a pattern without a slash against each name of the path, at any depth', () => {
    expect(shown('*.groovy')).toEqual(['a.groovy', 'src/b.groovy']);
    expect(shown('?.groovy')).toEqual(['a.groovy', 'src/b.groovy']);
    expect(shown('[b-c].*')).toEqual(['src/b.groovy', 'src/deep/c.lst']);
    expect(shown('[!a].*')).toEqual(['src/b.groovy', 'src/deep/c.lst', 'build/out/x.o']);
    // A folder's name shows what is in it, as a .gitignore line does.
    expect(shown('bui*')).toEqual(['build/out/x.o']);
  });

  it('matches a pattern with a slash against the path from the repository root', () => {
    expect(shown('src/*.groovy')).toEqual(['src/b.groovy']);
    expect(shown('/*.groovy')).toEqual(['a.groovy']);
    expect(shown('src/*')).toEqual(['src/b.groovy', 'src/Main.java']);
    expect(shown('src/**')).toEqual(['src/b.groovy', 'src/deep/c.lst', 'src/Main.java']);
    expect(shown('sr?/')).toEqual(['src/b.groovy', 'src/deep/c.lst', 'src/Main.java']);
    expect(shown('src/**/*.lst')).toEqual(['src/deep/c.lst']);
    expect(shown('**/*.java')).toEqual(['src/Main.java']);
    expect(shown('deep/*.lst')).toEqual([]);
  });

  it('takes plain text as a part of the path, case aside, and commas between patterns', () => {
    expect(shown('groovy')).toEqual(['a.groovy', 'src/b.groovy', 'docs/groovy.md']);
    expect(shown('src/d')).toEqual(['src/deep/c.lst']);
    expect(shown('main')).toEqual(['src/Main.java']);
    expect(shown('*.LST, *.java')).toEqual(['src/deep/c.lst', 'src/Main.java']);
    expect(shown('*.lst,')).toEqual(['src/deep/c.lst']);
    for (const none of [null, '', '  ', ' , ']) expect(pathFilter(none)).toBe(null);
  });

  it('reads the characters of a regular expression as themselves, and an open bracket too', () => {
    expect(pathFilter('(a+)+$*')('(a+)+$.txt')).toBe(true);
    expect(pathFilter('*.c')('a.cc')).toBe(false);
    expect(pathFilter('*.c')('axc')).toBe(false);
    expect(pathFilter('[ab*')('[abc')).toBe(true);
    expect(pathFilter('[]a]')(']')).toBe(true);
    expect(pathFilter('?.txt')('\u{1F600}.txt')).toBe(true);
  });

  it('counts the shown files against all, and the staged files that are hidden', () => {
    const all = [entry('a.lst', 'staged'), entry('b.java', 'staged'), entry('c.java', 'staged'), entry('d.lst', 'unstaged')];
    const words = (entries) => filterCounts(all, entries).map(render);
    expect(words([all[0], all[3]])).toEqual(['2 of 4 files', '2 staged files hidden']);
    expect(words([all[0], all[1]])).toEqual(['2 of 4 files', '1 staged file hidden']);
    expect(words(all.slice(0, 3))).toEqual(['3 of 4 files']);
    expect(filterCounts([all[3]], []).map(render)).toEqual(['0 of 1 file']);
  });

  it('stages the shown files that have something to stage, and no unversioned one for Stage All Tracked', () => {
    const list = [entry('staged', 'staged'), entry('partial', 'staged', { partial: 'modified' }), entry('changed', 'unstaged'),
      entry('new', 'unversioned'), entry('both', 'conflicts', { status: 'conflicted' }), entry('ignored', 'ignored')];
    expect(shownToStage(list, false)).toEqual(['partial', 'changed', 'new', 'both']);
    expect(shownToStage(list, true)).toEqual(['partial', 'changed', 'both']);
  });

  it('says on an empty page that the filter hides the files, with a way to clear it', () => {
    const state = emptyState(false, true, 3, true);
    expect(render(state.text)).toBe('No files match the filter. It hides 3 changed files.');
    expect(state.links.map((link) => [render(link.label), link.command])).toEqual([['Clear Filter', 'gongjubao.clearChangesFilter']]);
    expect(render(emptyState(false, true, 1, true).text)).toBe('No files match the filter. It hides 1 changed file.');
  });

  it('takes the page\'s filter message only as text of a bounded length, or null', () => {
    expect(isFromPage({ type: 'filter', text: '*.lst' })).toBe(true);
    expect(isFromPage({ type: 'filter', text: null })).toBe(true);
    for (const text of [undefined, 3, ['*'], 'x'.repeat(201)]) expect(isFromPage({ type: 'filter', text })).toBe(false);
  });

  it('answers for 10 000 files, with a pattern a backtracking matcher would not finish', () => {
    const test = pathFilter(`${'*a'.repeat(40)}b`);
    const paths = Array.from({ length: 10_000 }, (_, index) => `src/${'a'.repeat(60)}${index}`);
    const start = performance.now();
    expect(paths.filter(test)).toEqual([]);
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});
