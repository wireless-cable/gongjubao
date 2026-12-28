import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { reset, write, git, root } from '../support/harness';
import { RevisionFileSystem } from '../../../src/history/revision-fs';
import { historyArgs, HistoryStream, showFileAtRevisionArgs } from '../../../src/core/history/file-history';
import { rangeArgs, parseRangeLog, looksLikeContentMove } from '../../../src/core/history/range';

const parseHistory = (stdout: string) => {
  const stream = new HistoryStream();
  stream.push(stdout);
  return stream.end();
};

/**
 * History commands, run against a real repository with real renames.
 *
 * @covers REQ-HIS-001, REQ-HIS-002, REQ-HIS-010, REQ-HIS-011
 *
 * The tier-1 suite builds these argument lists and parses fixtures shaped like git's
 * output. This runs the lists and parses what git actually produced — the check that
 * caught `--all` landing on the wrong side of `--end-of-options` in WP-3.4.
 */
describe('IT-HIS-002 — following renames, and tracing a range', function () {
  this.timeout(60_000);

  beforeEach(async () => {
    await reset();
    write('first.txt', 'one\ntwo\nthree\nfour\nfive\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'create first.txt');
    git('mv', 'first.txt', 'second.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'rename to second');
    write('second.txt', 'one\nTWO\nthree\nfour\nfive\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'edit line 2');
    git('mv', 'second.txt', 'third.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'rename to third');
  });

  it('spans every lifetime of a twice-renamed file and marks both renames', () => {
    // REQ-HIS-002's acceptance verbatim.
    const entries = parseHistory(git(...historyArgs('third.txt', 'currentBranch')));
    assert.equal(entries.length, 4, 'all four commits, including the original creation');

    const renames = entries.filter((entry) => entry.rename !== undefined);
    assert.equal(renames.length, 2, 'both rename points are marked');
    assert.deepEqual(
      renames.map((entry) => [entry.rename?.from, entry.rename?.to]),
      [['second.txt', 'third.txt'], ['first.txt', 'second.txt']],
      'each names the old path and the new one',
    );
  });

  it('runs directory history without --follow', () => {
    write('sub/a.txt', 'x\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'add sub');
    const entries = parseHistory(git(...historyArgs('sub', 'currentBranch', { directory: true })));
    assert.ok(entries.length >= 1, 'commits touching the directory');
    // The control: `--follow` with a directory is accepted by git, so this is a choice
    // rather than a workaround — and passing two pathspecs is what git actually refuses.
    assert.throws(() => git('log', '--follow', '--format=%h', '--', 'third.txt', 'sub'));
  });

  it('bounds history above by a commit', () => {
    const middle = git('rev-parse', 'HEAD~2').trim();
    const entries = parseHistory(git(...historyArgs('third.txt', 'currentBranch', { until: middle })));
    assert.ok(entries.length < 4, 'fewer than the full history');
    assert.ok(!entries.some((entry) => entry.subject === 'rename to third'));
  });

  it('traces a range, following renames without being asked to', () => {
    const revisions = parseRangeLog(git(...rangeArgs('third.txt', 2, 3)));
    assert.ok(revisions.length >= 2, 'the edit and the creation');
    // Measured behaviour: `-L` walks across git renames on its own, so the older entries
    // name the paths the file had then.
    const paths = new Set(revisions.map((revision) => revision.path));
    assert.ok(paths.size > 1, `more than one path name appears: ${[...paths].join(', ')}`);
    assert.ok(revisions.every((revision) => revision.diff.includes('@@')), 'each carries its diff');
  });

  it('shows why the trail cannot be trusted to be complete', () => {
    // REQ-HIS-011. Content copied in from another file — not a git rename.
    write('source.txt', 'alpha\nbeta\ngamma\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'create source.txt');
    write('third.txt', 'one\nTWO\nthree\nalpha\nbeta\ngamma\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'move content in from source.txt');

    const revisions = parseRangeLog(git(...rangeArgs('third.txt', 4, 6)));
    const oldest = revisions.at(-1);
    assert.ok(oldest, 'the trail has an end');

    // The point of the requirement, measured: the trail runs back to this file's own
    // creation, `new file mode` and all — where those line numbers held entirely
    // unrelated text. "Did it end at a creation?" is therefore useless as a completeness
    // check, which is why the marker is unconditional.
    assert.ok(oldest.diff.includes('new file mode'), 'ends at a creation, misleadingly');
    assert.ok(!oldest.diff.includes('alpha'), 'and that creation never contained the content');

    // The move itself is visible as a wholesale replacement, which is the hint we surface.
    const moved = revisions.find((revision) => revision.subject.startsWith('move content in'));
    assert.ok(moved && looksLikeContentMove(moved.diff), 'the move looks like a move');
  });

  it('reads a file and a tree at a revision', async () => {
    const head = git('rev-parse', 'HEAD').trim();
    assert.ok(git(...showFileAtRevisionArgs(head, 'third.txt')).includes('TWO'));
    // The tree through the file system that Show File at Revision opens its editors on.
    const listed = await vscode.workspace.fs.readDirectory(RevisionFileSystem.uriFor(root(), head));
    assert.ok(listed.some(([name, type]) => name === 'third.txt' && type === vscode.FileType.File), JSON.stringify(listed));
  });
});
