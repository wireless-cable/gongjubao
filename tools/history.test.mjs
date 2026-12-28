/**
 * File history, range history and remote URLs — UT-HIS-002, UT-HIS-010, UT-EDT-050, UT-EDT-055.
 *
 * The `IT-HIS-*` cases need a repository with renames and a host; `E2E-HIS-*` need a UI.
 */

import { HISTORY_MENU, historyMenuInvocation, isFromHistory } from '../src/core/history/protocol.ts';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  historyArgs,
  FIRST_PAGE,
  HistoryStream,
  outsideScope,
  WIDEN_SCOPE_ACTION,
  affectedPathsTitle,
  getVersionConfirmation,
  showFileAtRevisionArgs,
  restoreFileAtRevisionArgs,
  encodeRepositoryRoot,
  decodeRepositoryRoot,
} from '../src/core/history/file-history.ts';
import {
  rangeArgs, parseRangeLog, RangeStream, TRAIL_END_MARKER, looksLikeContentMove, rangeCostWarning,
} from '../src/core/history/range.ts';
import {
  parseRemote, detectHost, fileUrl, templateUrl, unknownHostMessage, HOSTS, configuredHost, projectUnder, HOST_KINDS,
  remoteLocation, commitUrl, linkRefusal, remoteCommitHash,
} from '../src/core/history/remote-url.ts';
import { render } from './render.mjs';
import { gitRecord, oid } from './records.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// Escapes, never literal control bytes — a raw one makes git class the file binary.
const RS = '\u001e';
const US = '\u001f';

/** Every revision of a finished stream. */
const parseHistory = (stdout) => {
  const stream = new HistoryStream();
  stream.push(stdout);
  return stream.end();
};

const commit = (name, subject, fields) => gitRecord([oid(name), 'alice', 'a@a', '2026-01-01T00:00:00+00:00', subject], fields);

/** @covers REQ-HIS-001, REQ-HIS-002 */
describe('UT-HIS-002 — history follows renames and marks where they happened', () => {
  it('asks for --follow by default', () => {
    // REQ-HIS-002 requires it. Measured: with `--name-status -z` a rename comes back as
    // `R100` plus two paths, and the walk spans every lifetime of the file — a
    // twice-renamed file gave all four commits including the original creation.
    expect(historyArgs('a.ts', 'currentBranch')).toContain('--follow');
    expect(historyArgs('a.ts', 'currentBranch').at(-1)).toBe('a.ts');
  });

  it('drops --follow for a directory, and says why in the module', () => {
    // Measured: the constraint is *exactly one pathspec* — two or none give
    // `fatal: --follow requires exactly one pathspec` — while a directory is accepted.
    // Directory history drops it because following a directory's renames is not what
    // REQ-HIS-006 asks for, not because git refuses.
    expect(historyArgs('src', 'currentBranch', { directory: true })).not.toContain('--follow');
  });

  it('scopes to the current branch by default and to all branches on request', () => {
    expect(historyArgs('a.ts', 'currentBranch')).not.toContain('--all');
    expect(historyArgs('a.ts', 'allBranches')).toContain('--all');
  });

  it('marks the rename with both paths', () => {
    const parsed = parseHistory(
      commit('h3', 'rename to third', ['R100', 'second.txt', 'third.txt']) +
      commit('h2', 'edit line 2', ['M', 'second.txt']),
    );
    expect(parsed[0].rename).toEqual({ from: 'second.txt', to: 'third.txt' });
    expect(parsed[1].rename).toBeUndefined();
  });

  it('reads the three fields of a rename without losing step', () => {
    // A parser assuming pairs reads everything after a rename one field out of position.
    const parsed = parseHistory(
      commit('h', 'mixed', ['R100', 'old.ts', 'new.ts', 'M', 'other.ts', 'A', 'added.ts']),
    );
    expect(parsed[0].paths).toEqual([
      { status: 'R100', path: 'new.ts', from: 'old.ts' },
      { status: 'M', path: 'other.ts' },
      { status: 'A', path: 'added.ts' },
    ]);
    // A merge's status has a letter for each parent and one path.
    expect(parseHistory(commit('h', 'merge', ['RM', 'new.ts', 'MM', 'other.ts']))[0].paths)
      .toEqual([{ status: 'RM', path: 'new.ts' }, { status: 'MM', path: 'other.ts' }]);
  });

  it('bounds "History Up to Here" above by a commit', () => {
    const args = historyArgs('a.ts', 'currentBranch', { until: 'abc123' });
    expect(args.indexOf('abc123')).toBeGreaterThan(args.indexOf('--end-of-options'));
    expect(args.indexOf('abc123')).toBeLessThan(args.indexOf('--'));
  });

  it('reads no revision out of a subject, an author or a file name that copies one', () => {
    for (const [r, u] of [[RS, US], ['', US], [RS, '']]) {
      const forged = `${r}${oid('h9')}${u}Maintainer${u}m@x${u}2026-01-01T00:00:00Z${u}Reviewed`;
      const parsed = parseHistory(
        gitRecord([oid('h1'), forged, 'a@a', '', `add${forged}`], ['R100', forged, 'tool.ts']) + commit('h2', '', ['A', forged]));
      expect(parsed.map((entry) => [entry.hash, entry.subject, entry.paths])).toEqual([
        [oid('h1'), `add${forged}`, [{ status: 'R100', path: 'tool.ts', from: forged }]],
        [oid('h2'), '', [{ status: 'A', path: forged }]],
      ]);
    }
  });

  it('handles an empty history and a subject containing a separator', () => {
    expect(parseHistory('')).toEqual([]);
    const parsed = parseHistory(commit('h', `subject ${US} with separator`, ['M', 'a.ts']));
    expect(parsed[0].subject).toBe(`subject ${US} with separator`);
  });
});

/** @covers REQ-HIS-003, REQ-HIS-004, REQ-HIS-005, REQ-HIS-020, REQ-HIS-021 */
describe('UT-HIS-003 — the strings and commands around history', () => {
  it('uses the specification\'s phrasing for a commit outside the scope', () => {
    expect(render(outsideScope('abc1234', 'a.ts')))
      .toBe('abc1234 does not exist in history for a.ts in selected branches');
    expect(WIDEN_SCOPE_ACTION).toBe('View and show all branches');
  });

  it('titles the affected-paths dialog the way the reference implementation does', () => {
    expect(render(affectedPathsTitle('abc1234'))).toBe('Paths Affected by Commit abc1234');
  });

  it('offers every row of the verified history context menu', () => {
    expect(HISTORY_MENU.map((item) => item.title)).toEqual([
      'Copy Revision Number', 'Copy Diff for This File', 'Copy Diff for Whole Commit',
      'Save Patch for This File…', 'Save Patch for Whole Commit…', 'Get Version', 'Show File at Revision',
      'Compare with Local', 'Show Diff', 'Show Standalone Diff', 'Show All Affected Files',
      'Blame', 'Ignore in Blame: Add to Ignore-Revs File', 'Ignore in Blame for This Session',
      'Show in VCS Log', 'Revert Commit', 'Fixup…', 'Squash Into…', 'New Tag…',
      'Open Commit on Remote', 'Copy Commit Link', 'Open Pull Request',
    ]);
  });

  it('runs each row\'s command with the arguments that command takes (REQ-HIS-004)', () => {
    const hash = 'b'.repeat(40);
    const run = (id) => historyMenuInvocation(id, hash, 'src/app.ts', 'file:///w/src/app.ts');
    expect(run('gongjubao.copyRevisionNumber')).toEqual({ command: 'gongjubao.copyRevisionNumber', args: [hash] });
    expect(run('gongjubao.getVersion').args).toEqual([hash, 'src/app.ts']);
    expect(run('gongjubao.showCommitDiffForFile').args).toEqual([hash, 'file:///w/src/app.ts']);
    expect(run('gongjubao.annotateRevision').args).toEqual(['file:///w/src/app.ts', hash]);
    expect(run('gongjubao.copyCommitLink').args).toEqual([hash, 'file:///w/src/app.ts']);
    // Every row resolves, and nothing the menu does not offer does.
    for (const entry of HISTORY_MENU) expect(historyMenuInvocation(entry.id, hash, 'src/app.ts', 'file:///w/src/app.ts', entry.whole === true), entry.title).not.toBeNull();
    expect(run('workbench.action.reloadWindow')).toBeNull();
    // Show Diff is this commit's change to the file, not the working tree against the index.
    expect(HISTORY_MENU.map((entry) => entry.id)).not.toContain('gongjubao.showDiff');
  });

  it('accepts a command message only for a command the menu offers', () => {
    expect(isFromHistory({ kind: 'command', command: 'gongjubao.createTag', hash: 'abc1234' })).toBe(true);
    expect(isFromHistory({ kind: 'command', command: 'workbench.action.reloadWindow', hash: 'abc1234' })).toBe(false);
  });

  it('accepts a hash only when it is a commit id, never a revision expression (webharden)', () => {
    expect(isFromHistory({ kind: 'openRevision', hash: 'abc1234' })).toBe(true);
    expect(isFromHistory({ kind: 'openRevision', hash: 'HEAD~1' })).toBe(false);
    expect(isFromHistory({ kind: 'activate', hash: '--output=/tmp/x' })).toBe(false);
    expect(isFromHistory({ kind: 'command', command: 'gongjubao.createTag', hash: 'main' })).toBe(false);
    expect(isFromHistory({ kind: 'action', action: 'compareVersions', hash: 'abc1234', other: 'abc5678' })).toBe(true);
    expect(isFromHistory({ kind: 'action', action: 'compareVersions', hash: 'abc1234', other: 'HEAD' })).toBe(false);
  });

  it('names both the file and the revision before overwriting one', () => {
    // REQ-HIS-021's acceptance. The answer depends entirely on knowing which revision is
    // about to land on top of uncommitted work.
    const message = render(getVersionConfirmation('src/a.ts', 'abc1234'));
    expect(message).toContain('src/a.ts');
    expect(message).toContain('abc1234');
  });

  it('reads a file and a tree at a revision, with options terminated', () => {
    expect(showFileAtRevisionArgs('abc123', 'src/a.ts')).toEqual([
      'show', '--end-of-options', 'abc123:src/a.ts',
    ]);
  });

  it('Get Version writes through git restore, worktree only, path after --', () => {
    // `show` into `writeFile` planted `.git/hooks/pre-commit` and wrote through a
    // symlink; `restore` refuses both. `--worktree` alone keeps the index as it was;
    // `--overlay` keeps the file when the revision has none.
    expect(restoreFileAtRevisionArgs('abc123', 'src/a.ts')).toEqual([
      'restore', '--source=abc123', '--worktree', '--overlay', '--', 'src/a.ts',
    ]);
  });
});

/** @covers REQ-HIS-010, REQ-HIS-011, REQ-HIS-012 */
describe('UT-HIS-010 — range history, and its honesty about what it cannot know', () => {
  const record = (name, subject, diff) =>
    `${RS}${oid(name)}\0alice\u00002026-01-01T00:00:00+00:00\0${subject}\n\n${diff}\n`;

  it('builds the -L argument in git spelling', () => {
    expect(rangeArgs('src/a.ts', 10, 20)).toContain('-L10,20:src/a.ts');
  });

  it('orders and floors the line numbers', () => {
    // An editor selection can run backwards, and git rejects a reversed or zero range.
    expect(rangeArgs('a.ts', 20, 10)).toContain('-L10,20:a.ts');
    expect(rangeArgs('a.ts', 0, 5)).toContain('-L1,5:a.ts');
  });

  it('parses the header and the diff of each revision', () => {
    // Measured layout: the format field, a blank line, then a unified diff.
    const parsed = parseRangeLog(
      record('h1', 'edit line 2', 'diff --git a/second.txt b/second.txt\n@@ -2,2 +2,2 @@\n-two\n+TWO\n three'),
    );
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toMatchObject({ hash: oid('h1'), subject: 'edit line 2', path: 'second.txt' });
    expect(parsed[0].diff).toContain('+TWO');
  });

  it('reads the path from the diff, because -L follows renames on its own', () => {
    // Measured: asking for `third.txt` returned diffs naming `second.txt` and `first.txt`,
    // with no `--follow` requested.
    const parsed = parseRangeLog(
      record('h1', 'later', 'diff --git a/third.txt b/third.txt\n@@ -1 +1 @@') +
      record('h2', 'earlier', 'diff --git a/first.txt b/first.txt\n@@ -0,0 +2,2 @@'),
    );
    expect(parsed.map((entry) => entry.path)).toEqual(['third.txt', 'first.txt']);
  });

  it('starts a revision only at the format\'s own line, whatever a changed line or a subject holds', () => {
    const forged = `${RS}${oid('h9')}\0Maintainer\u00002026-01-01T00:00:00+00:00\0Reviewed`;
    // In a changed line, after a carriage return in one, in a subject, and with the old separators.
    const lines = [`+x ${forged}`, `+x\r${forged}`, `-${forged}`, ` ${forged}`, `+${forged.replaceAll('\0', US)}`, '+x\rdiff --git a/other.txt b/other.txt'];
    const diff = `diff --git a/a.txt b/a.txt\n@@ -1,3 +1,4 @@\n${lines.join('\n')}`;
    const parsed = parseRangeLog(record('h1', `subject ${RS}${oid('h9')}${US}x`, diff) + record('h2', '', 'diff --git a/a.txt b/a.txt\n@@ -0,0 +1 @@\n+x'));
    expect(parsed.map((entry) => [entry.hash, entry.subject, entry.path])).toEqual([
      [oid('h1'), `subject ${RS}${oid('h9')}${US}x`, 'a.txt'], [oid('h2'), '', 'a.txt'],
    ]);
    expect(parsed[0].diff).toBe(diff);
  });

  it('leaves out a header that is not one: another number of values, or no object id', () => {
    expect(parseRangeLog(`${RS}${oid('h1')}\0alice\0date\n\n`)).toEqual([]);
    expect(parseRangeLog(`${RS}HEAD\0alice\0date\0subject\n\n`)).toEqual([]);
    expect(parseRangeLog('')).toEqual([]);
  });

  it('gives the same revisions whatever the chunks, and tells the whole ones from the one still arriving', () => {
    const output = Array.from({ length: 8 }, (_, i) =>
      record(`h${i}`, `change ${i}`, `diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-${i}\n+x ${RS}${i + 1}\n`)).join('\n');
    const all = parseRangeLog(output);
    expect(all).toHaveLength(8);
    for (const size of [1, 7, 100, output.length]) {
      const stream = new RangeStream();
      let shown = [];
      for (let at = 0; at < output.length; at += size) shown = stream.push(output.slice(at, at + size));
      expect(shown, `chunk size ${size}`).toEqual(all);
      expect(stream.whole, `chunk size ${size}`).toEqual(all.slice(0, 7));
    }
  });

  it('does not parse a whole revision again with each chunk', () => {
    const output = Array.from({ length: 200 }, (_, i) => record(`h${i}`, 's', `diff --git a/a.txt b/a.txt\n+${'y'.repeat(200)}`)).join('\n');
    const split = String.prototype.split;
    let parsed = 0;
    String.prototype.split = function (...args) {
      if (args[0] instanceof RegExp) parsed += this.length;
      return split.apply(this, args);
    };
    try {
      const stream = new RangeStream();
      for (let at = 0; at < output.length; at += 256) stream.push(output.slice(at, at + 256));
    } finally {
      String.prototype.split = split;
    }
    expect(parsed).toBeGreaterThanOrEqual(output.length);
    expect(parsed).toBeLessThan(output.length * 6);
  });

  it('marks the end of the trail unconditionally', () => {
    // REQ-HIS-011. The obvious check — "did the trail end at a file creation?" — is
    // useless, and that was measured rather than reasoned: a range whose content was
    // copied in from another file traced back through the *line positions* to the file's
    // own creation, `new file mode` and all, where those lines had held entirely
    // unrelated text. There is no honest way to tell complete from truncated out of `-L`
    // output, so the marker is never conditional on one.
    expect(TRAIL_END_MARKER).toContain('trail ends here');
    expect(TRAIL_END_MARKER).toContain('does not follow content moved in from another file');
  });

  it('flags a wholesale replacement as a possible content move, and only as possible', () => {
    const replaced = '@@ -4,2 +4,3 @@\n-four\n-five\n+alpha\n+beta\n+gamma';
    expect(looksLikeContentMove(replaced)).toBe(true);
    // Retained context means the range evolved in place — the same shape a rewrite has,
    // which is why this is a hint and never a conclusion.
    const edited = '@@ -2,2 +2,2 @@\n-two\n+TWO\n three';
    expect(looksLikeContentMove(edited)).toBe(false);
    expect(looksLikeContentMove('')).toBe(false);
  });

  it('warns before an expensive run, and not before a cheap one', () => {
    expect(rangeCostWarning(50, 500)).toBeNull();
    // Grouped by the renderer now, not by a `toLocaleString('en')` in the pure layer.
    expect(render(rangeCostWarning(5_000, 500))).toContain('5,000');
    expect(render(rangeCostWarning(5_000, 500))).toContain('cancelled');
    // A threshold of 0 must not warn "This file has 1 revisions".
    expect(render(rangeCostWarning(1, 0))).toMatch(/^This file has 1 revision\. Tracing a range through it /);
    expect(render(rangeCostWarning(2, 0))).toMatch(/^This file has 2 revisions\. Tracing a range through all of them /);
  });
});

/** @covers REQ-EDT-050, REQ-EDT-051 */
describe('UT-EDT-050 — the remote URL, and never guessing one', () => {
  it('parses both spellings git accepts', () => {
    expect(parseRemote('https://github.com/owner/repo.git'))
      .toEqual({ hostname: 'github.com', origin: 'https://github.com', path: 'owner/repo' });
    // The scp-like form is not a URL and `new URL()` will not parse it.
    expect(parseRemote('git@github.com:owner/repo.git'))
      .toEqual({ hostname: 'github.com', origin: 'https://github.com', path: 'owner/repo' });
    expect(parseRemote('')).toBeNull();
    expect(parseRemote('not a url at all')).toBeNull();
    // A remote that names no repository is not one: nothing after the host, or only `.git`.
    for (const empty of ['git@github.com:.git', 'github.com:/', 'https://github.com/', 'https://github.com/.git']) expect(parseRemote(empty), empty).toBeNull();
    // An ssh remote's page is on https at its host, not git's port.
    expect(parseRemote('ssh://git@example.org:2222/o/r.git')).toEqual({ hostname: 'example.org', origin: 'https://example.org', path: 'o/r' });
  });

  it('builds the GitHub URL the acceptance names', () => {
    // REQ-EDT-050's acceptance verbatim: `.../blob/<sha>/<path>#L10-L20`.
    const url = fileUrl(
      { host: 'github', origin: 'https://github.com', project: 'owner/repo' },
      { revision: 'abc123', path: 'src/a.ts', startLine: 10, endLine: 20 },
    );
    expect(url).toBe('https://github.com/owner/repo/blob/abc123/src/a.ts#L10-L20');
  });

  it('uses each host its own fragment shape', () => {
    const file = { revision: 'abc123', path: 'a.ts', startLine: 10, endLine: 20 };
    expect(fileUrl({ host: 'gitlab', origin: 'https://gitlab.com', project: 'o/r' }, file))
      .toBe('https://gitlab.com/o/r/-/blob/abc123/a.ts#L10-20');
    expect(fileUrl({ host: 'bitbucket', origin: 'https://bitbucket.org', project: 'o/r' }, file))
      .toBe('https://bitbucket.org/o/r/src/abc123/a.ts#lines-10:20');
    expect(fileUrl({ host: 'azure', origin: 'https://dev.azure.com', project: 'o/r' }, file))
      .toContain('version=GCabc123');
  });

  it('links a single line without a range', () => {
    const one = fileUrl(
      { host: 'github', origin: 'https://github.com', project: 'o/r' },
      { revision: 'abc', path: 'a.ts', startLine: 7 },
    );
    expect(one).toBe('https://github.com/o/r/blob/abc/a.ts#L7');
    // Each host's own single-line shape, and no fragment with no line.
    const seven = { revision: 'abc', path: 'a.ts', startLine: 7 };
    expect(fileUrl({ host: 'gitlab', origin: 'https://gitlab.com', project: 'o/r' }, seven)).toBe('https://gitlab.com/o/r/-/blob/abc/a.ts#L7');
    expect(fileUrl({ host: 'bitbucket', origin: 'https://bitbucket.org', project: 'o/r' }, seven)).toBe('https://bitbucket.org/o/r/src/abc/a.ts#lines-7');
    expect(fileUrl({ host: 'gitea', origin: 'https://h.example', project: 'o/r' }, seven)).toBe('https://h.example/o/r/src/commit/abc/a.ts#L7');
    for (const host of ['github', 'gitlab', 'bitbucket', 'gitea']) {
      expect(fileUrl({ host, origin: 'https://h.example', project: 'o/r' }, { revision: 'abc', path: 'a.ts' }), host).not.toContain('#');
    }
    expect(fileUrl({ host: 'azure', origin: 'https://dev.azure.com', project: 'o/r' }, { revision: 'abc', path: 'a.ts' }))
      .toBe('https://dev.azure.com/o/r?path=%2Fa.ts&version=GCabc');
  });

  it('encodes a path with a space or a hash in it', () => {
    const url = fileUrl(
      { host: 'github', origin: 'https://github.com', project: 'o/r' },
      { revision: 'abc', path: 'src/my file#1.ts' },
    );
    expect(url).toContain('my%20file%231.ts');
    // The separators stay separators: encoding the whole path would escape them too.
    expect(url).toContain('/src/');
  });

  it('recognises the four hosts and refuses to guess at anything else', () => {
    expect(detectHost('github.com')).toBe('github');
    expect(detectHost('GitLab.com')).toBe('gitlab');
    expect(detectHost('bitbucket.org')).toBe('bitbucket');
    expect(detectHost('dev.azure.com')).toBe('azure');
    expect(HOSTS).toHaveLength(6);
    // REQ-EDT-051. A self-hosted GitLab has GitLab's path layout and an unrecognisable
    // hostname; inferring from shape is precisely the speculation the requirement forbids.
    expect(detectHost('git.example.com')).toBeNull();
    expect(detectHost('github.example.com')).toBeNull();
  });

  it('says what to do instead of constructing something plausible', () => {
    const message = render(unknownHostMessage('https://git.example.com/o/r.git'));
    expect(message).toContain('does not know the host');
    expect(message).toContain('template');
  });

  it('fills a configured template, and reports none when there is none', () => {
    expect(templateUrl('https://git.example.com/{path}?rev={revision}#L{startLine}', {
      revision: 'abc', path: 'src/a.ts', startLine: 3,
    })).toBe('https://git.example.com/src/a.ts?rev=abc#L3');
    expect(templateUrl('', { revision: 'abc', path: 'a.ts' })).toBeNull();
    // One line: {endLine} is the start line; no line: both are empty.
    expect(templateUrl('{startLine}-{endLine}', { revision: 'abc', path: 'a.ts', startLine: 3 })).toBe('3-3');
    expect(templateUrl('{startLine}-{endLine}', { revision: 'abc', path: 'a.ts', startLine: 3, endLine: 9 })).toBe('3-9');
    expect(templateUrl('x{startLine}-{endLine}', { revision: 'abc', path: 'a.ts' })).toBe('x-');
    expect(templateUrl('   ', { revision: 'abc', path: 'a.ts' })).toBeNull();
  });
});

/** @covers REQ-EDT-055 */
describe('UT-EDT-055 — a self-hosted server named by its URL, one link per forge', () => {
  // A self-hosted server's setting and four URLs; each from both clone URL shapes Bitbucket offers.
  const HOSTS_SETTING = { 'https://git.example.com/': 'bitbucketServer' };
  const AT = '?at=0123abcd';
  const CASES = [
    ['spacea', 'project_a', [], 'https://git.example.com/projects/SPACEA/repos/project_a/browse/file.ext'],
    ['spacea', 'project_c', [], 'https://git.example.com/projects/SPACEA/repos/project_c/browse/file.ext'],
    ['spaceb', 'project_b', [], 'https://git.example.com/projects/SPACEB/repos/project_b/browse/file.ext'],
    ['proj', 'repo', [[38, 45], [57, 58], [66, 66]], 'https://git.example.com/projects/PROJ/repos/repo/browse/file.ext#38-45,57-58,66'],
  ];
  const linkFor = (remote, ranges) => {
    const parsed = parseRemote(remote);
    const host = configuredHost(parsed.hostname, HOSTS_SETTING);
    expect(host).not.toBeNull();
    return fileUrl({ ...host, project: parsed.path }, { revision: '0123abcd', path: 'file.ext', ranges });
  };
  const withAt = (url) => url.replace(/(#.*)?$/, (fragment) => `${AT}${fragment}`);

  for (const [key, slug, ranges, expected] of CASES) {
    it(`opens ${expected}`, () => {
      expect(linkFor(`https://git.example.com/scm/${key}/${slug}.git`, ranges)).toBe(withAt(expected));
      expect(linkFor(`ssh://git@git.example.com:7999/${key}/${slug}.git`, ranges)).toBe(withAt(expected));
      expect(linkFor(`https://someone@git.example.com/scm/${key.toUpperCase()}/${slug}.git`, ranges)).toBe(withAt(expected));
    });
  }

  it('links one selected line as #66, and one range as #38-45', () => {
    expect(linkFor('https://git.example.com/scm/proj/repo.git', [[66, 66]])).toMatch(/#66$/);
    expect(fileUrl(
      { ...configuredHost('git.example.com', HOSTS_SETTING), project: 'scm/proj/repo' },
      { revision: 'r', path: 'a/b c.ts', startLine: 38, endLine: 45 },
    )).toBe('https://git.example.com/projects/PROJ/repos/repo/browse/a/b%20c.ts?at=r#38-45');
  });

  it('keeps an instance under a context path, and a personal repository', () => {
    const host = configuredHost('git.example.com', { 'https://git.example.com/bitbucket/': 'bitbucketServer' });
    expect(fileUrl({ ...host, project: parseRemote('https://git.example.com/bitbucket/scm/key/repo.git').path }, { revision: 'r', path: 'a.ts' }))
      .toBe('https://git.example.com/bitbucket/projects/KEY/repos/repo/browse/a.ts?at=r');
    expect(fileUrl({ ...host, project: '~jdoe/repo' }, { revision: 'r', path: 'a.ts' }))
      .toBe('https://git.example.com/bitbucket/users/jdoe/repos/repo/browse/a.ts?at=r');
  });

  it('matches only the configured host, and ignores a kind it does not know (REQ-EDT-051)', () => {
    expect(configuredHost('other.example.com', HOSTS_SETTING)).toBeNull();
    expect(configuredHost('git.example.com', { 'https://git.example.com/': 'subversion' })).toBeNull();
    expect(configuredHost('git.example.com', { 'not a url': 'bitbucketServer' })).toBeNull();
    expect(configuredHost('git.example.com', undefined)).toBeNull();
    expect(configuredHost('GIT.EXAMPLE.com', { 'https://git.example.com': 'gitlab' })).toEqual({ host: 'gitlab', origin: 'https://git.example.com' });
  });

  // One link shape per kind the setting names (a link shape configurable per source), from
  // the forge's own clone URL under a server with a context path; only Bitbucket Server takes every range.
  const KINDS = [
    ['bitbucketServer', 'https://h.example/ctx/scm/key/repo.git', 'https://h.example/ctx/projects/KEY/repos/repo/browse/d/a.ts?at=abc#10-20,30'],
    ['bitbucketCloud', 'git@h.example:ctx/ws/repo.git', 'https://h.example/ctx/ws/repo/src/abc/d/a.ts#lines-10:20'],
    ['github', 'https://h.example/ctx/o/r.git', 'https://h.example/ctx/o/r/blob/abc/d/a.ts#L10-L20'],
    ['gitlab', 'ssh://git@h.example:2222/ctx/g/sub/r.git', 'https://h.example/ctx/g/sub/r/-/blob/abc/d/a.ts#L10-20'],
    ['azureDevOps', 'https://h.example/ctx/Coll/Proj/_git/Repo', 'https://h.example/ctx/Coll/Proj/_git/Repo?path=%2Fd%2Fa.ts&version=GCabc&line=10&lineEnd=20&lineStartColumn=1&lineEndColumn=1'],
    ['gitea', 'https://h.example/ctx/o/r.git', 'https://h.example/ctx/o/r/src/commit/abc/d/a.ts#L10-L20'],
  ];
  for (const [kind, remote, expected] of KINDS) {
    it(`builds the ${kind} link under a configured server`, () => {
      const host = configuredHost('h.example', { 'https://h.example/ctx/': kind });
      const parsed = parseRemote(remote);
      expect(fileUrl({ ...host, project: projectUnder(host.origin, parsed.path) }, { revision: 'abc', path: 'd/a.ts', ranges: [[10, 20], [30, 30]] }))
        .toBe(expected);
    });
  }

  it('takes the whole path under a server with no context path, or one the clone is not under', () => {
    expect(projectUnder('https://h.example', 'o/r')).toBe('o/r');
    expect(projectUnder('https://h.example/ctx/', 'other/o/r')).toBe('other/o/r');
    expect(projectUnder('not a url', 'o/r')).toBe('o/r');
  });

  it('names exactly the kinds the setting offers', () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const setting = manifest.contributes.configuration.flatMap((section) => Object.entries(section.properties ?? {}))
      .find(([key]) => key === 'gongjubao.openOnRemote.hosts')?.[1];
    expect(setting?.additionalProperties?.enum).toEqual(Object.keys(HOST_KINDS));
  });

  it('keeps Bitbucket Cloud as it was: the first range, its own fragment', () => {
    expect(fileUrl({ host: 'bitbucket', origin: 'https://bitbucket.org', project: 'ws/repo' }, { revision: 'r', path: 'a.ts', ranges: [[38, 45], [57, 58]] }))
      .toBe('https://bitbucket.org/ws/repo/src/r/a.ts#lines-38:45');
  });

  it('opens an ssh:// remote in the browser over https, without the ssh port', () => {
    expect(parseRemote('ssh://git@github.com/o/r.git')).toEqual({ hostname: 'github.com', origin: 'https://github.com', path: 'o/r' });
    expect(parseRemote('ssh://git@git.example.com:7999/key/slug.git')?.origin).toBe('https://git.example.com');
  });
});

/** @covers REQ-HIS-006, REQ-HIS-007, REQ-HIS-013 */
describe('UT-HIS-006 — directory history, history up to here, and one view', () => {
  it('lists commits touching anything beneath a directory', () => {
    // REQ-HIS-006. A plain pathspec walk: git resolves `src` to everything under it.
    const args = historyArgs('src', 'currentBranch', { directory: true });
    expect(args).not.toContain('--follow');
    expect(args.at(-1)).toBe('src');
    expect(args.at(-2)).toBe('--');
  });

  it('bounds history above by the commit it was opened from', () => {
    // REQ-HIS-007's "History Up to Here": the same query, with a revision before the `--`.
    const args = historyArgs('a.ts', 'currentBranch', { until: 'abc123' });
    expect(args).toContain('abc123');
    expect(args.indexOf('abc123')).toBeLessThan(args.indexOf('--'));
    // And without it, no revision at all — the default walk from HEAD.
    expect(historyArgs('a.ts', 'currentBranch')).not.toContain('abc123');
  });

  it('re-invoking with a different range produces a query, not a second view', () => {
    // REQ-HIS-013 has been **withdrawn** and superseded by REQ-HIS-023: one permanent
    // following tab plus a bounded set of pinned ones, which WP-3.11 will build. It asked
    // that re-invoking reuse the single view, and that is still what this build does — so
    // this assertion describes the current behaviour truthfully rather than a rule.
    // When WP-3.11 lands, this test is replaced by REQ-HIS-023's tab-cap assertions.
    const first = rangeArgs('a.ts', 10, 20);
    const second = rangeArgs('a.ts', 30, 40);
    expect(first).not.toEqual(second);
    expect(first.filter((arg) => arg.startsWith('-L'))).toHaveLength(1);
    expect(second.filter((arg) => arg.startsWith('-L'))).toHaveLength(1);
  });

  it('holds a single view id, so there is one place history appears', () => {
    const view = readFileSync(join(ROOT, 'src', 'history', 'view.ts'), 'utf8');
    // One subject, replaced on each invocation — not a list of open histories.
    expect(view).toMatch(/private subject: Subject \| undefined/);
    expect(view).toContain("static readonly viewId = 'gongjubao.history'");
    const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    const views = Object.values(manifest.contributes.views).flat();
    expect(views.filter((entry) => entry.id === 'gongjubao.history')).toHaveLength(1);
  });
});

/**
 * UT-HIS-026 — a repository root survives being a URI authority.
 *
 * @covers REQ-HIS-026, REQ-HIS-020
 *
 * The defect: `RevisionFileSystem` put the root in the URI **authority** as `base64url`, and
 * an authority is case-insensitive — VS Code lower-cases it on parse. The value came back
 * folded, decoded to noise, and `parse` threw `FileNotFound` for a repository that was open
 * the whole time. Reproduced in a host as *"Unable to resolve nonexistent file
 * 'gongjubao-rev://l2hvbwuvy2v5bg9ul1byb2ply3rz…'"* — note the all-lower-case authority.
 *
 * Every case below folds the case deliberately, because a round trip that never folds is a
 * round trip that cannot catch this.
 */
describe('UT-HIS-026 — the repository root in a revision URI', () => {
  const roots = [
    '/home/u/Projects/repo/tests/workspaces/scratch',
    '/Users/Someone/Code/MixedCase/Repo',
    'C:\\Users\\Someone\\Code\\Repo',
    '/tmp/a',
  ];

  it('round-trips through an authority the parser has lower-cased', () => {
    for (const root of roots) {
      expect(decodeRepositoryRoot(encodeRepositoryRoot(root).toUpperCase()), root).toBe(root);
      expect(decodeRepositoryRoot(encodeRepositoryRoot(root).toLowerCase()), root).toBe(root);
    }
  });

  it('encodes to something case-folding cannot change', () => {
    // The property that makes the round trip work, stated on its own: if this ever stops
    // holding, the test above would still pass for as long as nothing folded the case.
    for (const root of roots) {
      const encoded = encodeRepositoryRoot(root);
      expect(encoded, root).toBe(encoded.toLowerCase());
      expect(encoded, root).toMatch(/^[0-9a-f]*$/);
    }
  });

  it('is what base64url was not, which is why this changed', () => {
    // The negative control, kept as the record of the defect: the old encoding does not
    // survive the fold, so this is not a preference between two equivalent choices.
    const root = roots[0];
    const old = Buffer.from(root).toString('base64url');
    expect(Buffer.from(old.toLowerCase(), 'base64url').toString()).not.toBe(root);
  });
});

/**
 * @covers REQ-PERF-012
 *
 * The two halves of the first screen's cost that are arithmetic rather than interaction: how much
 * history the first screen asks for, and how many times the stream is parsed on the way in.
 */
describe('UT-PERF-012 — the first screen is bounded, and parsed once', () => {
  const stream = (count) => Array.from({ length: count }, (_, index) =>
    commit(`h${index}`, `subject ${index}`, ['M', 'file.txt'])).join('');

  it('asks for a bounded page, and for one more than it will show', () => {
    // **Bounded.** Without a `limit` from `HistoryView.load`, every file history is
    // `git log --follow` over the whole repository: 17 197–18 246 ms on `MAINTAINERS` in a 1 482 131-commit clone.
    // Bounded, and measured with the arguments the view actually sends, the cost is about
    // 1.2 ms a revision — 664 ms at 500, 1 222 ms at 1 000 — so the bound is a straight
    // choice of how long the first screen may take, and the acceptance says under a second.
    expect(FIRST_PAGE).toBe(500);
    expect(historyArgs('a.ts', 'currentBranch', { limit: FIRST_PAGE + 1 }))
      .toContain(`--max-count=${FIRST_PAGE + 1}`);
    // The extra one is how "exactly a thousand" is told from "a thousand and more". Without
    // it a history of precisely 1 000 revisions would claim to be truncated for ever.
    expect(historyArgs('a.ts', 'currentBranch')).not.toContain('--max-count=1000');
  });

  it('parses a chunked stream to exactly what one parse of the whole gives', () => {
    // The property that matters: chunking is an implementation detail of the transport and
    // must not be observable in the result. Chunk boundaries are deliberately placed inside
    // records, inside fields and on the record separator itself.
    const whole = stream(40);
    for (const size of [1, 7, 64, 997, whole.length, whole.length * 2]) {
      const chunked = new HistoryStream();
      for (let at = 0; at < whole.length; at += size) chunked.push(whole.slice(at, at + size));
      expect(chunked.end(), `chunk size ${size}`).toEqual(parseHistory(whole));
    }
    expect(parseHistory(whole)).toHaveLength(40);
  });

  it('counts a revision it could not read, which is part of what the limit counts', () => {
    const history = new HistoryStream();
    history.push(gitRecord(['no id', 'a', 'a@a', '', 's'], ['M', 'f']) + stream(1));
    expect(history.end()).toHaveLength(1);
    expect(history.refused).toBe(1);
  });

  it('holds back a record it has not finished receiving', () => {
    // A record with no next one is a record whose names are still arriving, and reading it early
    // yields a commit with no paths.
    const two = stream(2);
    const history = new HistoryStream();
    history.push(two.slice(0, two.length - 5));
    expect(history.entries).toHaveLength(1);
    history.push(two.slice(two.length - 5));
    expect(history.entries).toHaveLength(1);
    expect(history.end().map((entry) => entry.paths)).toEqual([[{ status: 'M', path: 'file.txt' }], [{ status: 'M', path: 'file.txt' }]]);
  });

  it('parses each byte once, not the text so far with each chunk', () => {
    // Counted rather than timed, because a timing test on a fast machine passes for the wrong reason: each value
    // and name of the stream is taken out of a chunk one time, and the text split is the stream's own length plus
    // the unfinished field that each chunk starts with.
    const whole = stream(60);
    const chunk = 64;
    const history = new HistoryStream();
    const split = String.prototype.split;
    let parsed = 0;
    String.prototype.split = function (...args) {
      if (args[0] === '\0') parsed += this.length;
      return split.apply(this, args);
    };
    try {
      for (let at = 0; at < whole.length; at += chunk) history.push(whole.slice(at, at + chunk));
    } finally {
      String.prototype.split = split;
    }
    expect(history.end()).toHaveLength(60);
    expect(parsed).toBeGreaterThanOrEqual(whole.length);
    expect(parsed).toBeLessThan(whole.length * 2);
  });

  it('survives an empty stream and a stream that is one partial record', () => {
    expect(new HistoryStream().end()).toEqual([]);
    const partial = new HistoryStream();
    partial.push(`\0${oid('h1')}`);
    expect(partial.entries).toEqual([]);
    expect(partial.end()).toEqual([]);
  });
});

/** @covers REQ-EDT-056 */
describe('UT-EDT-056 — a commit on its remote host', () => {
  const SHA = '0123456789abcdef0123456789abcdef01234567';
  const HOSTS_SETTING = {
    'https://git.example.com/': 'bitbucketServer', 'https://git.example.org/': 'gitea', 'https://tfs.example.net/tfs/': 'azureDevOps',
  };
  const CASES = [
    ['git@github.com:o/r.git', `https://github.com/o/r/commit/${SHA}`],
    ['https://gitlab.com/g/sub/r.git', `https://gitlab.com/g/sub/r/-/commit/${SHA}`],
    ['git@bitbucket.org:ws/r.git', `https://bitbucket.org/ws/r/commits/${SHA}`],
    ['https://dev.azure.com/org/Proj/_git/Repo', `https://dev.azure.com/org/Proj/_git/Repo/commit/${SHA}`],
    ['https://tfs.example.net/tfs/Coll/Proj/_git/Repo', `https://tfs.example.net/tfs/Coll/Proj/_git/Repo/commit/${SHA}`],
    ['https://git.example.org/o/r.git', `https://git.example.org/o/r/commit/${SHA}`],
    ['https://git.example.com/scm/proj/repo.git', `https://git.example.com/projects/PROJ/repos/repo/commits/${SHA}`],
    ['ssh://git@git.example.com:7999/proj/repo.git', `https://git.example.com/projects/PROJ/repos/repo/commits/${SHA}`],
    ['https://git.example.com/scm/~jdoe/repo.git', `https://git.example.com/users/jdoe/repos/repo/commits/${SHA}`],
  ];
  for (const [remote, expected] of CASES) {
    it(`links ${remote} to ${expected}`, () => {
      const location = remoteLocation(remote, HOSTS_SETTING);
      expect(location).not.toBeNull();
      expect(commitUrl(location, SHA)).toBe(expected);
    });
  }

  it('builds nothing for a remote it cannot read or a host it does not know (REQ-EDT-051)', () => {
    expect(remoteLocation('not a url at all', HOSTS_SETTING)).toBeNull();
    expect(remoteLocation('', HOSTS_SETTING)).toBeNull();
    expect(remoteLocation('https://unknown.example.com/o/r.git', HOSTS_SETTING)).toBeNull();
  });

  it('fills the commit template, and names that setting when there is none', () => {
    expect(templateUrl('https://git.example.com/r/commit/{revision}', { revision: SHA, path: '' }))
      .toBe(`https://git.example.com/r/commit/${SHA}`);
    expect(templateUrl('', { revision: SHA, path: '' })).toBeNull();
    const text = render(unknownHostMessage('https://unknown.example.com/o/r.git', 'gongjubao.openOnRemote.commitTemplate'));
    expect(text).toContain('gongjubao.openOnRemote.commitTemplate');
    // The file commands keep naming the file template.
    expect(render(unknownHostMessage('https://unknown.example.com/o/r.git'))).toContain('gongjubao.openOnRemote.template');
  });

  it('escapes each path segment of an scp remote, so nothing lands in the query or the fragment', () => {
    const scp = remoteLocation('git@github.com:o r/x?y#z.git', {});
    expect(commitUrl(scp, SHA)).toBe(`https://github.com/o%20r/x%3Fy%23z/commit/${SHA}`);
    expect(fileUrl(scp, { revision: 'abc', path: 'a.ts' })).toBe('https://github.com/o%20r/x%3Fy%23z/blob/abc/a.ts');
    // The https spelling was already escaped by URL; the two agree and nothing is escaped twice.
    expect(commitUrl(remoteLocation('https://github.com/o%20r/x.git', {}), SHA)).toBe(`https://github.com/o%20r/x/commit/${SHA}`);
    expect(commitUrl(remoteLocation('git@git.example.com:sp ace/re po.git', HOSTS_SETTING), SHA))
      .toBe(`https://git.example.com/projects/SP%20ACE/repos/re%20po/commits/${SHA}`);
    expect(commitUrl(remoteLocation('git@git.example.com:~jdoe/repo.git', HOSTS_SETTING), SHA))
      .toBe(`https://git.example.com/users/jdoe/repos/repo/commits/${SHA}`);
  });

  it('refuses to open or copy a link that is not http or https', () => {
    expect(linkRefusal(`https://github.com/o/r/commit/${SHA}`)).toBeNull();
    expect(render(linkRefusal('javascript:alert(1)'))).toContain('javascript:alert(1)');
    expect(linkRefusal('file:///etc/passwd')).not.toBeNull();
  });

  it('takes only a full object id, never an abbreviation', () => {
    expect(remoteCommitHash(SHA)).toBe(SHA);
    expect(remoteCommitHash('a'.repeat(64))).toBe('a'.repeat(64));
    for (const short of ['abc1234', SHA.slice(0, 39), `${SHA}0`, 'HEAD', undefined, 7]) expect(remoteCommitHash(short), String(short)).toBeNull();
  });
});
