/**
 * Stash from a row of the Changes tree, and Stash All — UT-CMT-083 (REQ-CMT-083).
 */
import { describe, it, expect } from 'vitest';
import { stashPathsArgs, stashedRow, stashedAll, localStashMessage, UNTRACKED_CHOICE } from '../src/core/stash/rows.ts';
import { render } from './render.mjs';

describe('UT-CMT-083 — stash from a row, and Stash All', () => {
  it('stashes the paths of a row after `--`, each literal, the message before them', () => {
    expect(stashPathsArgs({ message: 'm', paths: ['a.txt', 'dir'] })).toEqual(['stash', 'push', '-m', 'm', '--', ':(literal)a.txt', ':(literal)dir']);
    // A path that looks like an option is still a path, after `--`; one with glob characters is
    // that file alone, since `stash push` runs without GIT_LITERAL_PATHSPECS.
    expect(stashPathsArgs({ message: 'm', paths: ['-rf', 'star*.txt'] })).toEqual(['stash', 'push', '-m', 'm', '--', ':(literal)-rf', ':(literal)star*.txt']);
    expect(stashPathsArgs({ message: 'm', paths: ['new.txt'], includeUntracked: true }))
      .toEqual(['stash', 'push', '--include-untracked', '-m', 'm', '--', ':(literal)new.txt']);
  });

  it('stashes the whole repository when no path is given (a repository row, Stash All)', () => {
    expect(stashPathsArgs({ message: 'm', paths: [] })).toEqual(['stash', 'push', '-m', 'm']);
    expect(stashPathsArgs({ message: 'm', paths: [], includeUntracked: true })).toEqual(['stash', 'push', '--include-untracked', '-m', 'm']);
  });

  it('says what was stashed and where it is', () => {
    expect(render(stashedRow({ file: 'src/a.ts' }, 'stash@{0}'))).toBe('Stashed src/a.ts as stash@{0}.');
    expect(render(stashedRow({ count: 3, place: 'src' }, 'stash@{0}'))).toBe('Stashed 3 files from src as stash@{0}.');
    expect(render(stashedRow({ count: 1, place: 'app' }, 'stash@{0}'))).toBe('Stashed 1 file from app as stash@{0}.');
    expect(render(stashedAll(['app', 'lib']))).toBe('Stashed the changes of 2 repositories, each as stash@{0}: app, lib.');
    expect(render(stashedAll(['app']))).toBe('Stashed the changes of app as stash@{0}.');
  });

  it('takes the default message in local time', () => {
    const when = new Date(2026, 10, 2, 9, 5);
    expect(localStashMessage('main', when)).toBe('main: stashed at 2026-11-02 09:05');
    expect(localStashMessage(null, when)).toBe('Stashed at 2026-11-02 09:05');
  });

  it('names the git option the untracked choice adds', () => {
    expect(UNTRACKED_CHOICE.description).toBe('--include-untracked');
  });
});
