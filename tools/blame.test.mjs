/**
 * Blame — UT-BLM-002, UT-BLM-004, UT-BLM-005, UT-BLM-006, UT-BLM-013, UT-BLM-028.
 *
 * `IT-BLM-*` and `E2E-BLM-*` need a host with a rendered editor.
 */

import { describe, it, expect } from 'vitest';
import { settingProperties } from './manifest.mjs';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  blameArgs, moveDetection, configuredIgnoreRevs, parseBlame, NAME_FORMATS, formatAuthor, annotationWidth, padAnnotation, COLOUR_MODES, ageFraction, timeRange, lineCountMismatch, blamedLineCount, ANNOTATION_ACTIONS, annotationActionLinks, attributedToMerge, blameUnavailable, agreeingLines,
} from '../src/core/blame/blame.ts';
import { annotationHeader } from '../src/core/blame/presentation.ts';
import { decodeQuery, titledRevision } from '../src/core/diff/revision.ts';
import { render } from './render.mjs';
import { NO_BLAME_OPTIONS } from '../tests/integration/support/spec-tables.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

/** The porcelain shape measured from git 2.55. */
const HEADER = [
  'author Alice Anderson',
  'author-mail <a@a>',
  'author-time 1788434621',
  'author-tz +0200',
  'committer Alice Anderson',
  'committer-mail <a@a>',
  'committer-time 1788434700',
  'committer-tz +0200',
].join('\n');

/** @covers REQ-BLM-005, REQ-BLM-006 */
describe('UT-BLM-005 — the blame options, and the ignore-revs file', () => {
  it('maps the three movement options to git flags', () => {
    // the verified labels: Ignore Whitespaces, Detect Movements Within File,
    // Detect Movements Across Files.
    expect(blameArgs('a.ts', { ...NO_BLAME_OPTIONS, ignoreWhitespace: true })).toContain('-w');
    expect(blameArgs('a.ts', { ...NO_BLAME_OPTIONS, detectMovesWithinFile: true })).toContain('-M');
    expect(blameArgs('a.ts', { ...NO_BLAME_OPTIONS, detectMovesAcrossFiles: true })).toContain('-C');
    // One choice for both; across files takes within the file with it.
    expect(moveDetection('off')).toEqual({ detectMovesWithinFile: false, detectMovesAcrossFiles: false });
    expect(moveDetection('withinFile')).toEqual({ detectMovesWithinFile: true, detectMovesAcrossFiles: false });
    expect(moveDetection('acrossFiles')).toEqual({ detectMovesWithinFile: true, detectMovesAcrossFiles: true });
    expect(moveDetection('nonsense')).toEqual({ detectMovesWithinFile: false, detectMovesAcrossFiles: false });
    const moves = settingProperties(packageJson)['gongjubao.blame.detectMoves'];
    expect([moves?.enum, moves?.default]).toEqual([['off', 'withinFile', 'acrossFiles'], 'off']);
    for (const key of ['detectMovementsWithinFile', 'detectMovementsAcrossFiles', 'useIgnoreRevsFile']) {
      expect(settingProperties(packageJson)[`gongjubao.blame.${key}`], key).toBeUndefined();
    }
    // And none of them when they are off, so the default run is the cheap one.
    const plain = blameArgs('a.ts', NO_BLAME_OPTIONS);
    expect(plain).not.toContain('-w');
    expect(plain).not.toContain('-M');
    expect(plain).not.toContain('-C');
  });

  it('reads blame.ignoreRevsFile as git applies it: every value that names a file counts', () => {
    // `git config --get-all`, in git's order. Measured (git 2.25 to 2.56): a global value naming a
    // file and a local "" still ignore the file's commits, so "" turns the file off only when no value names one.
    expect(configuredIgnoreRevs([])).toBe(undefined);
    expect(configuredIgnoreRevs([''])).toBe(false);
    expect(configuredIgnoreRevs(['.git-blame-ignore-revs', ''])).toBe('.git-blame-ignore-revs');
    expect(configuredIgnoreRevs(['', 'revs.txt'])).toBe('revs.txt');
    expect(configuredIgnoreRevs(['a.txt', 'b.txt'])).toBe('b.txt');
  });

  it('passes --ignore-revs-file only when a path is supplied', () => {
    // Measured, and it is why this takes a resolved path rather than a boolean: pointing
    // the flag at a missing file is *fatal* —
    // `fatal: could not open object name list: nosuch` — so auto-detecting
    // `.git-blame-ignore-revs` and passing it unconditionally would break blame in every
    // repository that has not got one, which is most of them.
    expect(blameArgs('a.ts', NO_BLAME_OPTIONS).join(' ')).not.toContain('--ignore-revs-file');
    expect(blameArgs('a.ts', { ...NO_BLAME_OPTIONS, ignoreRevsFile: '.git-blame-ignore-revs' }))
      .toContain('--ignore-revs-file=.git-blame-ignore-revs');
  });

  it('excludes session-hidden revisions with --ignore-rev, one per commit', () => {
    // REQ-BLM-011: session state, not written into the repository's ignore file —
    // persistent exclusion is the repository's decision, not one window's.
    const args = blameArgs('a.ts', { ...NO_BLAME_OPTIONS, hidden: ['aaa', 'bbb'] });
    expect(args).toContain('--ignore-rev=aaa');
    expect(args).toContain('--ignore-rev=bbb');
  });

  it('puts the revision before `--`, and takes no terminator, which blame refuses on git 2.25 to 2.29', () => {
    // Measured (piv): `--end-of-options -- <path>` is "fatal: bad revision '<path>'" and
    // `<rev> --end-of-options -- <path>` a usage error on 2.25.0, 2.26.0 and 2.29.0; on 2.55,
    // `--end-of-options <rev> -- <path>` is "fatal: bad revision '<path>'" too (UT-CI-003).
    const args = blameArgs('a.ts', NO_BLAME_OPTIONS, 'abc123');
    expect(args).not.toContain('--end-of-options');
    expect(args.indexOf('abc123')).toBeLessThan(args.indexOf('--'));
    expect(args.at(-1)).toBe('a.ts');
    expect(() => blameArgs('a.ts', NO_BLAME_OPTIONS, '--reverse')).toThrow(/begins with "-"/);
  });

  it('keeps the path behind `--` when there is no revision', () => {
    const args = blameArgs('a.ts', NO_BLAME_OPTIONS);
    expect(args).toEqual(['blame', '--porcelain', '--', 'a.ts']);
  });
});

/** @covers REQ-BLM-001 */
describe('UT-BLM-001 — parsing porcelain output', () => {
  it('reads a line, its origin and its commit', () => {
    const parsed = parseBlame(
      `4bbc8dd${'0'.repeat(33)} 1 1 1\n${HEADER}\nsummary first\nboundary\nfilename f.txt\n\talpha\n`,
    );
    expect(parsed.lines).toEqual([{ line: 1, originalLine: 1, hash: `4bbc8dd${'0'.repeat(33)}`, text: 'alpha' }]);
    const commit = parsed.commits.get(`4bbc8dd${'0'.repeat(33)}`);
    expect(commit).toMatchObject({
      author: 'Alice Anderson', authorEmail: 'a@a', summary: 'first', boundary: true,
    });
    expect(commit.authorTime).toBe(1788434621);
  });

  it('remembers a commit whose metadata git sent only once', () => {
    // The property that shapes the parser, measured: the first line attributed to a commit
    // carries its metadata and every later one is a bare `<sha> <orig> <final>`. A parser
    // expecting metadata on every group attributes those lines to nothing.
    const sha = `e0222ce${'0'.repeat(33)}`;
    const parsed = parseBlame(
      `${sha} 2 2 2\n${HEADER}\nsummary second\nfilename f.txt\n\tBETA\n${sha} 3 3\n\tgamma\n`,
    );
    expect(parsed.lines).toHaveLength(2);
    expect(parsed.lines[1]).toEqual({ line: 3, originalLine: 3, hash: sha, text: 'gamma' });
    // One commit, described once, and both lines resolve through it.
    expect(parsed.commits.size).toBe(1);
    expect(parsed.commits.get(sha).summary).toBe('second');
  });

  it('strips the angle brackets git puts round an address', () => {
    const parsed = parseBlame(`${'a'.repeat(40)} 1 1 1\n${HEADER}\nsummary s\nfilename f\n\tx\n`);
    expect(parsed.commits.get('a'.repeat(40)).authorEmail).toBe('a@a');
  });

  it('reads the previous commit and path where git names one', () => {
    const parsed = parseBlame(
      `${'b'.repeat(40)} 1 1 1\n${HEADER}\nsummary s\nprevious ${'c'.repeat(40)} old name.ts\nfilename new.ts\n\tx\n`,
    );
    expect(parsed.commits.get('b'.repeat(40)).previous)
      .toEqual({ hash: 'c'.repeat(40), path: 'old name.ts' });
  });

  it('returns nothing for empty output rather than throwing', () => {
    // Measured: `git blame --porcelain` on an **empty file** prints nothing and exits 0.
    // So this is a real repository state, not a defensive case.
    expect(parseBlame('')).toEqual({ lines: [], commits: new Map() });
  });

  /**
   * Corner cases, each captured from git 2.55 rather than invented.
   */
  describe('the file shapes the porcelain parser meets', () => {
    it('reads a one-line file, where the only group is also the last', () => {
      // Captured whole. The root commit carries `boundary`, and the last content line has
      // no group after it to close it — the shape a parser that only flushes on the *next*
      // header would drop entirely.
      const sha = `7b91a93${'0'.repeat(33)}`;
      const parsed = parseBlame(
        `${sha} 1 1 1\n${HEADER}\nsummary root\nboundary\nfilename one-line.txt\n\tonly\n`,
      );
      expect(parsed.lines).toEqual([{ line: 1, originalLine: 1, hash: sha, text: 'only' }]);
      expect(parsed.commits.get(sha).boundary).toBe(true);
      expect(parsed.commits.get(sha).summary).toBe('root');
    });

    it('reads a file whose last line has no trailing newline', () => {
      // Captured: git still emits the content line, and there is simply no `\n` after it.
      // The parser splits on '\n', so the final group has to close on the content line
      // itself rather than on the split.
      const sha = 'c'.repeat(40);
      const parsed = parseBlame(
        `${sha} 1 1 1\n${HEADER}\nsummary s\nfilename nonl.txt\n\tno newline at end`,
      );
      expect(parsed.lines).toHaveLength(1);
      // And the commit still resolves. Written the other way round first, on the guess
      // that a group with no `\n` after its content line would never close — measured
      // wrong: `split('\n')` still yields the final fragment, and the fragment starts with
      // a tab, so the group closes exactly as it does anywhere else.
      expect(parsed.commits.get(sha).summary).toBe('s');
    });

    it('keeps a CRLF line\'s carriage return out of the metadata it parses', () => {
      // Captured from a CRLF file: the content line is `\tb\r`. Content lines are skipped,
      // so the CR never reaches a field — but the header regex is anchored with `$`, and
      // that is what makes this safe rather than lucky.
      const sha = 'd'.repeat(40);
      const parsed = parseBlame(
        `${sha} 1 1 2\n${HEADER}\nsummary crlf\nfilename crlf.txt\n\ta\r\n${sha} 2 2\n\tb\r\n`,
      );
      // `<sha> <origLine> <finalLine> [<numLines>]` — so `1 1 2` is line 1 of a two-line
      // group and `2 2` is line 2. Asserted after reading the header format rather than
      // from memory; the first version of this had the fields the wrong way round.
      expect(parsed.lines.map((line) => line.line)).toEqual([1, 2]);
      expect(parsed.commits.get(sha).summary).toBe('crlf');
    });

    it('carries git\'s own quoting of a non-ASCII filename through unchanged', () => {
      // Captured: with `core.quotepath` at its default, git writes
      // `filename "dir with space/caf\\303\\251.txt"` — quoted, escaped, and *not*
      // decoded here. Pinned as the current behaviour, and named as a limitation: any
      // surface that shows `previous.path` or `filename` to a user shows the escaped form.
      const sha = 'e'.repeat(40);
      const parsed = parseBlame(
        `${sha} 1 1 1\n${HEADER}\nsummary s\nfilename "dir with space/caf\\303\\251.txt"\n\tcafé\n`,
      );
      expect(parsed.commits.get(sha).filename).toBe('"dir with space/caf\\303\\251.txt"');
    });

    it('ignores a trailing header with no content line after it', () => {
      // A truncated stream — a cancelled command, a killed pager. The line is recorded
      // because git named it; no commit is invented for it.
      const sha = 'f'.repeat(40);
      const parsed = parseBlame(`${sha} 1 1 1\n${HEADER}\nsummary s\nfilename f\n`);
      expect(parsed.lines).toHaveLength(1);
      expect(parsed.commits.size).toBe(0);
    });
  });
});

/** @covers REQ-BLM-002 */
describe('UT-BLM-002 — one uniform width, honestly approximate', () => {
  it('pads every annotation to the widest', () => {
    const annotations = ['abc1234 Alice', 'abc1234 Bo'];
    const width = annotationWidth(annotations);
    expect(width).toBe(13);
    expect(padAnnotation(annotations[1], width)).toHaveLength(13);
    expect(annotations.map((text) => padAnnotation(text, width).length)).toEqual([13, 13]);
  });

  it('pads with a space that does not collapse', () => {
    // **The rendering, not the arithmetic.** A decoration's `contentText` is HTML, so a run
    // of ordinary spaces renders as one — the annotations were all the same *length* and all
    // different *widths*, which is the whole of what REQ-BLM-002 promises. Reported with a
    // screenshot against v0.4.0: line 1's code began at x=690 and line 2's at x=465, in a file
    // where every line came from the same commit.
    const padded = padAnnotation('a', 5);
    expect(padded).toBe(`a${'\u00a0'.repeat(4)}`);
    expect(padded).not.toContain(' ');
  });

  it('counts code points, not UTF-16 units', () => {
    // A name containing an emoji or a surrogate pair would otherwise be padded as though
    // it were twice as long as it looks.
    expect(annotationWidth(['ab'])).toBe(2);
    expect(annotationWidth(['\u{1F600}\u{1F600}'])).toBe(2);
    expect([...padAnnotation('\u{1F600}', 3)].length).toBe(3);
  });

  it('never truncates an annotation wider than the column', () => {
    expect(padAnnotation('a very long annotation', 5)).toBe('a very long annotation');
  });

  it('handles an empty set', () => {
    expect(annotationWidth([])).toBe(0);
  });
});

/** @covers REQ-BLM-003, REQ-BLM-004 */
describe('UT-BLM-004 — author formats and age colouring', () => {
  it('offers the five verified name formats', () => {
    expect(NAME_FORMATS).toEqual(['full', 'first', 'last', 'initials', 'email']);
    const name = 'Alice Mary Anderson';
    expect(formatAuthor(name, 'a@a', 'full')).toBe('Alice Mary Anderson');
    expect(formatAuthor(name, 'a@a', 'first')).toBe('Alice');
    // The last *word*, not "the second": many names have three parts.
    expect(formatAuthor(name, 'a@a', 'last')).toBe('Anderson');
    expect(formatAuthor(name, 'a@a', 'initials')).toBe('AMA');
    expect(formatAuthor(name, 'a@a', 'email')).toBe('a@a');
  });

  it('copes with a one-word name and an empty one', () => {
    expect(formatAuthor('Prince', 'p@p', 'last')).toBe('Prince');
    expect(formatAuthor('Prince', 'p@p', 'initials')).toBe('P');
    expect(formatAuthor('', 'x@x', 'first')).toBe('');
    expect(formatAuthor('', 'x@x', 'last')).toBe('');
    expect(formatAuthor('  ', 'x@x', 'initials')).toBe('');
  });

  it('offers the three verified colour modes', () => {
    expect(COLOUR_MODES).toEqual(['order', 'author', 'hide']);
  });

  it('spreads age across the file own range, not against now', () => {
    // REQ-BLM-003's acceptance: the oldest and newest commits must render distinguishably.
    // Measured against "now", a file untouched for five years would render uniformly old.
    expect(ageFraction(100, 100, 200)).toBe(0);
    expect(ageFraction(200, 100, 200)).toBe(1);
    expect(ageFraction(150, 100, 200)).toBe(0.5);
  });

  it('does not divide by zero when every line shares one commit', () => {
    expect(ageFraction(100, 100, 100)).toBe(1);
    const commits = new Map([['a', { authorTime: 5, committerTime: 9 }]]);
    expect(timeRange(commits, false)).toEqual({ oldest: 5, newest: 5 });
    expect(timeRange(commits, true)).toEqual({ oldest: 9, newest: 9 });
  });
});

/** @covers REQ-BLM-013, REQ-BLM-010, REQ-BLM-012 */
describe('UT-BLM-013 — a mismatch is reported, not rendered', () => {
  it('reports the verified diagnosis when the counts differ', () => {
    // Rendering annotations that are off by one is worse than rendering none: every line
    // then carries a confident attribution to the wrong commit, and nothing in the display
    // says it is wrong.
    const message = render(lineCountMismatch(41, 42, 'a.ts'));
    expect(message).toContain('is not equal to number of lines in the file');
    expect(message).toContain('Check file encoding and line separators');
  });

  it('keeps the lines whose number and text agree, and blanks the rest', () => {
    // A mismatch must never close the annotation. Blame read three lines; the
    // document has four, line 2 edited and a line added: 1 and 3 still agree.
    const a = 'a'.repeat(40);
    const blame = parseBlame([
      `${a} 1 1 3`, HEADER, 'summary s', 'filename f', '\tone',
      `${a} 2 2`, '\ttwo',
      `${a} 3 3`, '\tthree',
    ].join('\n'));
    expect(blame.lines.map((line) => line.text)).toEqual(['one', 'two', 'three']);
    const kept = agreeingLines(blame.lines, ['one\r', 'TWO', 'three', 'four']);
    expect(kept.map((line) => line.hash)).toEqual([a, '', a, '']);
    expect(kept.map((line) => line.line)).toEqual([1, 2, 3, 4]);
  });

  it('says why in the header, after naming the kind of blame', () => {
    const [head, why] = annotationHeader({ kind: 'working' }, { annotated: 3, inDocument: 4 }).map(render);
    expect(head).toBe('Working tree');
    expect(why).toContain('3 lines blamed, 4 in the file');
    expect(why).toContain('encoding and line separators');
    expect(annotationHeader({ kind: 'working' })).toHaveLength(1);
  });

  it('says nothing when they agree', () => {
    expect(lineCountMismatch(42, 42, 'a.ts')).toBeNull();
    expect(lineCountMismatch(0, 0, 'a.ts')).toBeNull();
  });

  /**
   * The half of REQ-BLM-013 that made it fire on every ordinary file.
   *
   * `document.lineCount` counts the empty line after a trailing newline and `git blame`
   * does not, so the two numbers disagree by one for nearly every file in existence. The
   * warning above was therefore shown — and the annotation discarded — every time blame was
   * toggled on a file ending the way files end. Measured in a running host on the `large`
   * reference repository: `lineCount=5001 blamed=5000`.
   */
  it('converts a document line count into the number git will blame', () => {
    // 5 000 lines each ending in a newline: VS Code says 5 001, blame says 5 000.
    expect(blamedLineCount(5001, '')).toBe(5000);
    // "a\n" — one line of content.
    expect(blamedLineCount(2, '')).toBe(1);
    // "a" with no terminator: the last line has content, so nothing is subtracted.
    expect(blamedLineCount(1, 'a')).toBe(1);
    // "a\nb" — two lines, the second unterminated.
    expect(blamedLineCount(2, 'b')).toBe(2);
    // An empty document is one empty line to VS Code and nothing at all to blame.
    expect(blamedLineCount(1, '')).toBe(0);
  });

  it('makes the mismatch warning silent on the file shape that used to trigger it', () => {
    // The regression, stated as the composition the adapter performs. Before the fix this
    // was `lineCountMismatch(5000, 5001, …)`, which is a warning.
    expect(lineCountMismatch(5000, blamedLineCount(5001, ''), 'big.ts')).toBeNull();
    // …and it must still fire on a real disagreement, or the fix has disarmed REQ-BLM-013.
    expect(lineCountMismatch(4999, blamedLineCount(5001, ''), 'big.ts')).not.toBeNull();
  });

  it('offers the annotation actions the requirement names, and the commit on its remote (REQ-EDT-056), and the pull request (REQ-EDT-057)', () => {
    expect(ANNOTATION_ACTIONS.map((action) => action.title)).toEqual([
      'Show Commit Details', 'Show Diff for This Commit', 'Copy Revision Number',
      'Blame Revision', 'Blame Previous Revision', 'Show in Log',
      'Show History for This Line', 'Open Commit on Remote', 'Copy Commit Link', 'Open Pull Request',
    ]);
  });

  it('shows the verified merge-source label where the user reads it', () => {
    // The picker's title; the constants that held it were read by nothing.
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'blame', 'annotations.ts'), 'utf8');
    expect(source).toContain("vscode.l10n.t('Show merge sources')");
  });

  it('turns each action into a link for the annotated line (REQ-BLM-010)', () => {
    const hash = 'a'.repeat(40);
    const links = annotationActionLinks(hash, 'file:///w/app.ts', 12);
    expect(links.map((link) => link.id)).toEqual(ANNOTATION_ACTIONS.map((action) => action.id));
    const args = (id) => JSON.parse(decodeURIComponent(links.find((link) => link.id === id).href.split('?')[1]));
    expect(args('gongjubao.showCommitDiffForFile')).toEqual([hash, 'file:///w/app.ts']);
    expect(args('gongjubao.annotatePreviousRevision')).toEqual(['file:///w/app.ts', hash]);
    expect(args('gongjubao.showHistoryForSelection')).toEqual(['file:///w/app.ts', 12]);
    expect(args('gongjubao.copyRevisionNumber')).toEqual([hash]);
    // REQ-EDT-056: the file names the repository whose remote the commit opens on.
    expect(args('gongjubao.openCommitOnRemote')).toEqual([hash, 'file:///w/app.ts']);
    // Show Diff for This Commit is the commit's change to the file, not the working tree
    // against the index — which is what the table used to name.
    expect(links.map((link) => link.id)).not.toContain('gongjubao.showDiff');
  });

  it('offers merge sources only where a merge holds the attribution', () => {
    const parents = new Map([['merge1', 2], ['plain1', 1]]);
    expect(attributedToMerge('merge1', parents)).toBe(true);
    expect(attributedToMerge('plain1', parents)).toBe(false);
    // Unknown commits are assumed ordinary: offering to expand sources that do not exist
    // would be worse than not offering.
    expect(attributedToMerge('unknown', parents)).toBe(false);
  });
});

/**
 * @covers REQ-BLM-011, REQ-BLM-014, REQ-BLM-015
 *
 * These three are adapter behaviours — session state, a document listener and a decoration
 * mode — so they are asserted where they live. They were missing entirely when WP-3.8 was
 * committed, and the traceability gate said so; I had misread its output.
 */
describe('UT-BLM-011 — session exclusions, clearing on edit, and current-line mode', () => {
  const source = readFileSync(join(ROOT, 'src', 'blame', 'annotations.ts'), 'utf8');
  // The session list is one for every blame in the window, the comparisons' strips included.
  const shared = readFileSync(join(ROOT, 'src', 'blame', 'ignore-revs.ts'), 'utf8');
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

  it('keeps exclusions in session state, never in the repository', () => {
    // REQ-BLM-011 is explicit: persistent exclusion belongs in `.git-blame-ignore-revs`,
    // which is the repository's decision, not one window's.
    expect(blameArgs('a.ts', { ...NO_BLAME_OPTIONS, hidden: ['abc123'] }))
      .toContain('--ignore-rev=abc123');
    // Module state, not a setting and not a file write: `sessionHidden` only reassigns it.
    expect(shared).toMatch(/^let hidden: readonly string\[\] = \[\];$/m);
    const session = shared.slice(shared.indexOf('export const sessionHidden'), shared.indexOf('export async function blameOptions'));
    expect(session).not.toMatch(/writeFile|update\(/);
    expect(source).not.toMatch(/writeFile[\s\S]{0,120}ignore-revs/);
    expect(Object.keys(settingProperties(manifest)))
      .not.toContain('gongjubao.blame.hiddenRevisions');
  });

  it('restores every exclusion in one action', () => {
    expect(source).toMatch(/restoreHiddenRevisions\(\): void \{\s*sessionHidden\.clear\(\);/);
    expect(shared).toMatch(/clear\(\): boolean \{[\s\S]{0,80}hidden = \[\];/);
    const commands = manifest.contributes.commands.map((command) => command.command);
    expect(commands).toContain('gongjubao.hideRevision');
    expect(commands).toContain('gongjubao.restoreHiddenRevisions');
  });

  it('clears annotations when the document changes', () => {
    // REQ-BLM-014 allows recomputing or clearing; what it forbids is leaving a stale
    // annotation pointing at a shifted line. A blame per keystroke would be unusable, so
    // this clears — and the listener is on content changes, not on every event.
    expect(source).toContain('onDidChangeTextDocument');
    const listener = source.slice(
      source.indexOf('onDidChangeTextDocument'),
      source.indexOf('onDidChangeTextEditorSelection'),
    );
    expect(listener).toContain('contentChanges.length > 0');
    expect(listener).toContain('this.clear(');
  });

  it('leaves current-line mode off until asked, as a value of blame.presentation', () => {
    // REQ-BLM-015: "defaulting to off so the editor stays quiet until asked."
    const presentation = settingProperties(manifest)['gongjubao.blame.presentation'];
    expect(presentation.enum).toEqual(['column', 'pane', 'currentLine']);
    expect(presentation.default).toBe('column');
    expect(settingProperties(manifest)['gongjubao.blame.currentLine']).toBeUndefined();
    // "Only the caret line": the column and the pane are not drawn in this mode.
    const render = source.slice(source.indexOf('  private render(editor'));
    expect(render.slice(0, render.indexOf('const revisionTint'))).toMatch(/currentLine[\s\S]*disposeDecorations[\s\S]*pane\.close[\s\S]*renderCurrentLine/);
    expect(source).toContain('renderCurrentLine');
    // It follows the caret, which is the other half of the acceptance.
    expect(source).toContain('onDidChangeTextEditorSelection');
  });
});

/**
 * A blame that cannot run says which of the two reasons stopped it (REQ-BLM-028).
 *
 * @covers REQ-BLM-028
 *
 * **Reported against v0.5.0:** *"when loading the Repos (which takes time) requesting annotate
 * with GongJuBao does nothing … and here it's just stuck, nothing happens"*. `annotate`
 * opened with `if (!target) return`, so the command completed successfully having done nothing.
 */
describe('UT-BLM-028 — annotate reports why it did nothing', () => {
  it('names the walk while one is in flight, because that one is worth waiting out', () => {
    const said = render(blameUnavailable(true));
    expect(said).toContain('still looking for repositories');
    expect(said).toContain('Run Blame again in a moment.');
  });

  it('names the other reason when there is no walk, because waiting will not help', () => {
    expect(render(blameUnavailable(false))).toContain('not in a repository this window knows about');
  });

  it('never gives the same answer for the two, which is the whole of the requirement', () => {
    expect(render(blameUnavailable(true))).not.toBe(render(blameUnavailable(false)));
  });
});

/** @covers REQ-BLM-010 */
describe('UT-BLM-010 — an annotate tab names its revision', () => {
  it('heads a revision tab with its hash and date, and a previous one with the commit it precedes', () => {
    const hash = 'abcdef0123456789abcdef0123456789abcdef01';
    expect(render(annotationHeader({ kind: 'revision', hash, date: '2026-10-12' })[0])).toBe('Blame as of abcdef01 · 2026-10-12');
    expect(render(annotationHeader({ kind: 'previous', of: hash, hash: 'f'.repeat(40) })[0])).toBe('Previous of abcdef01');
  });

  it('titles the tab `<file> @ <short hash>` and still reads back the file, the repository and the revision', () => {
    const ref = { repositoryRoot: '/repo', path: 'src/a b.ts', revision: { kind: 'commit', rev: 'abcdef0123456789' } };
    const titled = titledRevision(ref);
    expect(titled.path).toBe('/src/a b.ts @ abcdef01');
    expect(decodeQuery(titled.path, titled.query)).toEqual(ref);
    // The control: an ordinary revision address, with no `path` in its query, reads the path.
    expect(decodeQuery('/src/a.ts', 'root=%2Frepo&kind=commit&rev=HEAD').path).toBe('src/a.ts');
  });
});
