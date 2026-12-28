/**
 * Parsers against fixtures captured from real git — REQ-TST-010.
 *
 * "Fixture files captured from real `git` invocations, not hand-written approximations."
 * The distinction is not pedantry: a hand-written fixture encodes what its author
 * believed git emits, so a parser tested only against one is tested against that belief.
 * Three defects in earlier packages — the collapsed untracked directory, the rename whose
 * original path is a separate record, the submodule pointer reported as an ordinary file
 * — all passed hand-written fixtures and failed real output.
 *
 * Regenerate with `npm run fixtures`. A diff there is a real change in git's behaviour.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  parseStatus,
  submoduleDescription,
  parseSubmoduleField,
} from '../src/core/repository/status.ts';
import { render } from './render.mjs';

/** Git's mode for a gitlink — a pointer to another repository, not a blob. */
const GITLINK_MODE = '160000';
import { NulSplitter } from '../src/core/git/delimited.ts';

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), '..', 'tests', 'fixtures');
const read = (name) => readFileSync(join(FIXTURES, `${name}.txt`), 'utf8');

/** Fixtures are NUL-delimited exactly as git wrote them; split them the way we would live. */
function records(name) {
  const splitter = new NulSplitter();
  const out = splitter.push(read(name));
  out.push(...splitter.end());
  return out;
}

const statusOf = (name) => parseStatus(records(name));
const paths = (status) => status.entries.map((entry) => entry.path);

describe('the fixtures are real captures, not hand-written', () => {
  it('records which git produced them', () => {
    expect(existsSync(join(FIXTURES, 'CAPTURED-BY.txt'))).toBe(true);
    expect(read('CAPTURED-BY')).toMatch(/git version \d+\.\d+/);
  });
});

/**
 * The record separator, as an escape.
 *
 * Not a raw byte, which the encoding gate refuses. A literal control
 * character makes git class the file as binary, and `grep` then skips it silently in
 * every scan.
 */
const RECORD_SEPARATOR = '\u001e';

/** @covers REQ-TST-010 */
describe('UT-TST-010 — awkward paths survive the parser', () => {
  const status = statusOf('status-awkward-paths');

  it.each([
    ['a plain path', 'plain.txt'],
    ['a path with a space', 'with space.txt'],
    ['a path with a double quote', 'with"quote.txt'],
    ['a path with an apostrophe', "with'apostrophe.txt"],
    ['a path with a newline', 'with\nnewline.txt'],
    ['a non-ASCII path', 'ü/ä-ö-å.txt'],
    ['a CJK path', '日本語.txt'],
    ['a path with an emoji', 'emoji-🌱.txt'],
  ])('parses %s', (_name, path) => {
    expect(paths(status)).toContain(path);
  });

  it('finds exactly the eight files and invents none', () => {
    // The count matters as much as the contents: a newline inside a path is the case
    // that would otherwise be split into two phantom entries.
    expect(status.entries).toHaveLength(8);
  });

  it('returns non-ASCII literally rather than escaped, thanks to core.quotepath=false', () => {
    expect(read('status-awkward-paths')).not.toContain('\\303');
  });

  it('reports an unborn branch on a repository with no commits', () => {
    expect(status.branch.oid).toBeNull();
    expect(status.branch.head).toBe('master');
  });
});

/** @covers REQ-TST-010 */
describe('UT-TST-010 — renames carry their similarity score and original path', () => {
  const status = statusOf('status-renames');

  it('parses an identical rename as R100', () => {
    const entry = status.entries.find((e) => e.path === 'renamed-identical.txt');
    expect(entry).toMatchObject({ staged: 'renamed', originalPath: 'original.txt', score: 100 });
  });

  it('parses a partial rename with its real similarity score', () => {
    const entry = status.entries.find((e) => e.path === 'partly-renamed.txt');
    expect(entry.staged).toBe('renamed');
    expect(entry.originalPath).toBe('to-copy.txt');
    // Whatever git measured, it is a partial match — the point is the score is read, not
    // assumed to be 100.
    expect(entry.score).toBeGreaterThan(0);
    expect(entry.score).toBeLessThan(100);
  });

  it('never mistakes an original path for an entry of its own', () => {
    expect(paths(status)).not.toContain('original.txt');
    expect(paths(status)).not.toContain('to-copy.txt');
    expect(status.entries).toHaveLength(2);
  });
});

/** @covers REQ-TST-010, REQ-GIT-032 */
describe('UT-TST-010 — a submodule is a pointer, not a file', () => {
  const status = statusOf('status-submodule');

  it('parses the gitlink entry', () => {
    expect(paths(status)).toContain('vendor/lib');
  });

  it('marks it as a submodule whose recorded commit changed', () => {
    const entry = status.entries.find((e) => e.path === 'vendor/lib');
    expect(entry.submodule).toEqual({ commitChanged: true, hasModifications: false, hasUntracked: false, recorded: { head: true, index: true } });
  });

  it('describes the pointer in git status\'s words, which the changes tree shows', () => {
    const entry = status.entries.find((e) => e.path === 'vendor/lib');
    expect(render(submoduleDescription(entry.submodule))).toBe('submodule (new commits)');
    const all = render(submoduleDescription({ commitChanged: true, hasModifications: true, hasUntracked: true }));
    for (const part of ['new commits', 'modified content', 'untracked content']) expect(all).toContain(part);
    expect(render(submoduleDescription({ commitChanged: false, hasModifications: false, hasUntracked: false }))).toBe('submodule');
  });

  it('is recorded by git with the gitlink mode, which is what makes it a pointer', () => {
    expect(read('status-submodule')).toContain(GITLINK_MODE);
  });

  it('reads the submodule field in every spelling', () => {
    expect(parseSubmoduleField('N...')).toBeUndefined();
    expect(parseSubmoduleField(undefined)).toBeUndefined();
    expect(parseSubmoduleField('SC..')).toEqual({ commitChanged: true, hasModifications: false, hasUntracked: false });
    expect(parseSubmoduleField('S.MU')).toEqual({ commitChanged: false, hasModifications: true, hasUntracked: true });
    expect(parseSubmoduleField('SCMU')).toEqual({ commitChanged: true, hasModifications: true, hasUntracked: true });
  });

  it('lists the gitlink in ls-files with the gitlink mode', () => {
    expect(read('ls-files-submodule')).toContain(GITLINK_MODE);
  });
});

/** @covers REQ-TST-010 */
describe('UT-TST-010 — binary content and CRLF', () => {
  it('reports a modified binary file in status like any other', () => {
    expect(paths(statusOf('status-binary-crlf'))).toContain('binary.bin');
  });

  it("captures git's binary-diff marker rather than a content diff", () => {
    expect(read('diff-binary')).toContain('Binary files a/binary.bin and b/binary.bin differ');
    expect(read('diff-binary')).not.toContain('@@');
  });

  it('captures CRLF content with its carriage returns intact', () => {
    const diff = read('diff-crlf');
    expect(diff).toContain('@@');
    expect(diff).toContain('\r');
  });

  it('captures a NUL-delimited numstat, in which a binary file scores as dashes', () => {
    expect(read('diff-numstat')).toContain('-\t-\t');
  });
});

/** @covers REQ-TST-010 */
describe('UT-TST-010 — merge commits and empty results', () => {
  it('captures a merge commit with two parents', () => {
    const log = read('log-merge');
    const firstRecord = log.split(RECORD_SEPARATOR)[0];
    const [, parents] = firstRecord.split('\0');
    expect(parents.trim().split(/\s+/)).toHaveLength(2);
  });

  it('names the merge in its subject', () => {
    expect(read('log-merge')).toContain('Merge branch topic');
  });

  it('captures an empty diff as genuinely empty, not as whitespace', () => {
    expect(read('diff-empty')).toBe('');
  });

  it('captures an empty commit range as empty', () => {
    expect(read('log-empty-range')).toBe('');
  });

  it('parses a clean status as no entries, with the branch still reported', () => {
    const clean = statusOf('status-clean');
    expect(clean.entries).toEqual([]);
    expect(clean.branch.head).toBe('master');
    expect(clean.branch.oid).not.toBeNull();
  });
});

/**
 * The gitlink stays in its host even when the submodule is a discovered repository.
 *
 * @covers REQ-GIT-032
 *
 * The resolver hands `vendor/lib` to the nested repository, because that path is its root, and
 * the host's pointer change must not be dropped with it.
 */
describe('UT-GIT-032 — the host keeps its submodule pointer, and only that', () => {
  it('lists the gitlink for the host and nothing inside the nested repository', async () => {
    const { entriesFor } = await import('../src/core/changes/from-status.ts');
    const { PathResolver } = await import('../src/core/workspace/resolve.ts');
    const resolver = new PathResolver([{ root: '' }, { root: 'vendor/lib' }]);
    const status = parseStatus([
      '1 .M SC.. 160000 160000 160000 a b vendor/lib',
      '? vendor/lib/inner.txt',
      '1 .M N... 100644 100644 100644 a b app.ts',
    ]);
    const rows = entriesFor('', status, resolver);
    expect(rows.map((row) => row.path)).toEqual(['vendor/lib', 'app.ts']);
    expect(rows[0].submodule).toEqual({ commitChanged: true, hasModifications: false, hasUntracked: false, recorded: { head: true, index: true } });
  });

  it('knows on which side git records a commit: neither for a repository in the place of a tracked file', () => {
    const { entries } = parseStatus([
      '1 .T SC.. 100644 100644 160000 a a file',
      '1 T. S... 100644 160000 160000 a b staged',
      'u UU SC.. 160000 160000 160000 160000 a b c conflict',
    ]);
    expect(entries.map(({ submodule }) => submodule.recorded)).toEqual([
      { head: false, index: false }, { head: false, index: true }, { head: true, index: true },
    ]);
  });

  it('does not keep an ordinary entry at a nested root (the control)', async () => {
    const { entriesFor } = await import('../src/core/changes/from-status.ts');
    const { PathResolver } = await import('../src/core/workspace/resolve.ts');
    const resolver = new PathResolver([{ root: '' }, { root: 'vendor/lib' }]);
    const rows = entriesFor('', parseStatus(['? vendor/lib']), resolver);
    expect(rows).toEqual([]);
  });
});
