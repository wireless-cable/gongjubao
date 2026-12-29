/**
 * Multi-repository commit — the pure half of REQ-CMT-070…075.
 *
 * Each requirement below is claimed by the test that asserts it. A file-level list of six ids
 * would satisfy the traceability gate on all six, whether or not an assertion existed for
 * any of them, and count a requirement as covered while nothing in this file mentions it.
 *
 * @covers REQ-CMT-075
 *
 * **REQ-CMT-075 is the exception, and it is a gap, not a claim.** "Commit and Push fans
 * out too" is implemented at `src/commit/execute.ts:234…292`, in an adapter that imports
 * `vscode` — so tier 1 cannot reach it, and the requirement's own named tests,
 * `IT-CMT-078` and `IT-SYN-042`, do not exist. There is no pure function here to assert
 * against. The tag is left in place deliberately, on its own, with this note, so the debt
 * is one visible line rather than one id hidden among six.
 */

import { describe, it, expect } from 'vitest';
import {
  commitOrder, affectedRepositories, describeIntent, commitLabel, summarise, summariseRow, amendRefusal, rollbackFailed,
} from '../src/core/commit/multi.ts';
import { render } from './render.mjs';
import { message } from '../src/core/l10n/message.ts';

const work = (root, label, paths) => ({ root, label, paths });

const THREE = [
  work('app', 'app', ['src/main.ts', 'src/log.ts']),
  work('app/vendor/sdk', 'sdk', ['client.ts']),
  work('docs', 'docs', []),
];

/** @covers REQ-CMT-070 */
describe('UT-CMT-070 — one action, one message, as many commits as needed', () => {
  it('skips a repository with nothing included', () => {
    expect(affectedRepositories(THREE).map((w) => w.label)).toEqual(['sdk', 'app']);
  });

  it('acts on every repository the inclusion set spans', () => {
    // The acceptance: two files from A and one from B commit to exactly those two.
    const affected = affectedRepositories(THREE);
    expect(affected).toHaveLength(2);
    expect(affected.flatMap((w) => w.paths)).toEqual(['client.ts', 'src/main.ts', 'src/log.ts']);
  });

  it('commits nothing when nothing is included anywhere', () => {
    expect(affectedRepositories([work('app', 'app', [])])).toEqual([]);
  });
});

/** @covers REQ-CMT-071 */
describe('UT-CMT-071 — say plainly that it is not atomic', () => {
  it("reproduces the CommitView mockup's footer", () => {
    // The labels are a list the renderer joins, so English gets "sdk and app" where the
    // old code spliced in a comma. The mockup's sentence is otherwise unchanged.
    expect(render(describeIntent(THREE))).toBe('Commits to 2 repositories — sdk and app. Not atomic.');
  });

  it('does not claim atomicity for a single repository, nor deny it needlessly', () => {
    expect(render(describeIntent([work('app', 'app', ['a.ts'])]))).toBe('Commits to 1 repository — app.');
    expect(render(describeIntent([work('app', 'app', ['a.ts'])]))).not.toContain('Not atomic');
  });

  it('says so when there is nothing to do', () => {
    expect(render(describeIntent([work('app', 'app', [])]))).toContain('nothing will be committed');
  });

  it('labels the button so it cannot read as one operation', () => {
    expect(render(commitLabel(THREE))).toBe('Commit to 2 Repositories');
    expect(render(commitLabel([work('app', 'app', ['a.ts'])]))).toBe('Commit');
  });
});

/** @covers REQ-CMT-072 */
describe('UT-CMT-072 — deterministic order, innermost first', () => {
  it('commits a nested repository before its host', () => {
    expect(commitOrder(THREE).map((w) => w.label)).toEqual(['sdk', 'app', 'docs']);
  });

  it('breaks ties by path, so the order is reproducible', () => {
    const siblings = [work('b', 'b', ['x']), work('a', 'a', ['x']), work('c', 'c', ['x'])];
    expect(commitOrder(siblings).map((w) => w.root)).toEqual(['a', 'b', 'c']);
  });

  it('gives the same order whatever order it is given in', () => {
    expect(commitOrder([...THREE].reverse()).map((w) => w.label)).toEqual(commitOrder(THREE).map((w) => w.label));
  });
});

/** @covers REQ-CMT-073 */
describe('UT-CMT-073 — one result, itemised', () => {
  const results = [
    { label: 'app', root: 'app', fileCount: 2, hash: '4f7a2b1' },
    { label: 'sdk', root: 'app/vendor/sdk', fileCount: 1, hash: 'c091e58' },
  ];

  it('produces one notification listing every repository', () => {
    const notification = summarise(results);
    expect(render(notification.message)).toBe('Committed in 2 repositories');
    expect(notification.detail).toHaveLength(2);
  });

  it('gives each row its short hash and file count, as the mockup shows', () => {
    const row = summariseRow(results[0]);
    expect(row.repository).toBe('app');
    expect(row.ok).toBe(true);
    expect(render(row.summary)).toBe('4f7a2b1  2 files');
    expect(render(summariseRow(results[1]).summary)).toContain('1 file');
    expect(render(summariseRow(results[1]).summary)).not.toContain('1 files');
  });

  it('lists a failure with its error, and marks the notification accordingly', () => {
    const mixed = [results[0], { label: 'sdk', root: 'sdk', fileCount: 1, error: 'pre-commit hook failed\nline two' }];
    const notification = summarise(mixed);
    expect(notification.severity).toBe('warning');
    const rows = notification.detail.map(render);
    expect(rows.join('\n')).toContain('pre-commit hook failed');
    // Only the first line goes in the row; the rest belongs in the console.
    expect(rows.join('\n')).not.toContain('line two');
  });

  const refused = (label) => ({ label, root: label, fileCount: 1, error: 'Author identity unknown\n\n*** Please tell me who you are.' });
  const said = (outcomes) => { const { message: head, detail } = summarise(outcomes); return [head, ...detail].map(render); };

  it('says that git refused the commit, and names the one repository one time', () => {
    expect(said([refused('app')])).toEqual(['Could not commit in app.', 'Author identity unknown']);
    expect(summarise([refused('app')]).severity).toBe('error');
  });

  it('never says Committed when every repository refused', () => {
    expect(said([refused('app'), refused('sdk')])).toEqual([
      'Could not commit in 2 repositories.', 'app: Author identity unknown', 'sdk: Author identity unknown']);
  });

  it('counts the commits that were made when some were refused, the refused first, as the balloon shows one row', () => {
    expect(said([results[0], refused('docs'), results[1]])).toEqual([
      'Committed in 2 of 3 repositories.', 'docs: Author identity unknown', 'app: 4f7a2b1  2 files', 'sdk: c091e58  1 file']);
  });

  it('counts the repositories that a Cancel left out, and names each', () => {
    const cancelled = (label) => ({ label, root: label, fileCount: 1, cancelled: true });
    expect(said([results[0], cancelled('sdk'), cancelled('docs')])).toEqual([
      'Committed in 1 of 3 repositories.', 'app: 4f7a2b1  2 files', 'sdk: not committed: cancelled', 'docs: not committed: cancelled']);
    expect(said([results[0], refused('sdk'), cancelled('docs')])).toEqual([
      'Committed in 1 of 3 repositories.', 'sdk: Author identity unknown', 'app: 4f7a2b1  2 files', 'docs: not committed: cancelled']);
    expect(said([refused('app'), cancelled('sdk')])[0]).toBe('Could not commit in app.');
  });

  it('says Committed for a commit whose push failed, as the commit was made', () => {
    const made = { ...results[1], pushError: 'rejected' };
    expect(said([made])).toEqual(['Committed — sdk', 'c091e58  1 file — could not push: rejected']);
    expect(said([results[0], made])).toEqual([
      'Committed in 2 repositories', 'app: 4f7a2b1  2 files', 'sdk: c091e58  1 file — could not push: rejected']);
  });

  it('reports a commit that succeeded whose push failed as not ok', () => {
    const row = summariseRow({ label: 'app', root: 'app', fileCount: 1, hash: 'abc1234', pushError: 'rejected' });
    expect(row.ok).toBe(false);
    expect(render(row.summary)).toContain('abc1234');
    expect(render(row.summary)).toContain('could not push: rejected');
  });

  it('says that the push was made, and says nothing of a push that was not asked for', () => {
    const made = { label: 'app', root: 'app', fileCount: 1, hash: 'abc1234' };
    expect(render(summariseRow({ ...made, pushed: true }).summary)).toBe('abc1234  1 file — pushed');
    expect(summariseRow({ ...made, pushed: true }).ok).toBe(true);
    expect(render(summariseRow(made).summary)).toBe('abc1234  1 file');
  });

  it('says a failed rollback in one sentence with its count spelled out', () => {
    expect(render(rollbackFailed(['app: error: x']))).toBe('Could not roll back 1 repository: app: error: x.');
    expect(render(rollbackFailed(['app: a', 'sdk: b']))).toBe('Could not roll back 2 repositories: app: a; sdk: b.');
  });
});

/** @covers REQ-CMT-074 */
describe('UT-CMT-074 — amend resolves per repository, and refuses as a whole', () => {
  it('allows amend when no repository objects', () => {
    expect(amendRefusal([
      { label: 'app', objection: null },
      { label: 'sdk', objection: null },
    ])).toBeNull();
  });

  it('refuses for the whole action, naming which objected', () => {
    // The acceptance: two repositories, one with an unpushed HEAD and one protected.
    const refusal = amendRefusal([
      { label: 'app', objection: null },
      { label: 'sdk', objection: message('on a protected branch') },
    ]);
    expect(render(refusal)).toContain('sdk');
    expect(render(refusal)).toContain('on a protected branch');
    expect(render(refusal)).not.toContain('app (');
  });

  it('names every objector when several object', () => {
    const refusal = amendRefusal([
      { label: 'app', objection: message('already pushed') },
      { label: 'sdk', objection: message('on a protected branch') },
    ]);
    expect(render(refusal)).toContain('app (already pushed)');
    expect(render(refusal)).toContain('sdk (on a protected branch)');
  });

  it('explains why it is all or nothing', () => {
    expect(render(amendRefusal([{ label: 'a', objection: message('already pushed') }])))
      .toContain('do not correspond to one action');
  });
});

/** @covers REQ-TW-032 */
describe('UT-TW-032 — a push not started because Commit was cancelled is no failure', () => {
  it('shows the row as committed, not pushed, and not as an error', () => {
    const row = summariseRow({ label: 'app', root: 'app', fileCount: 1, hash: 'abc1234', notPushed: 'Commit was cancelled' });
    expect(row.ok).toBe(true);
    expect(render(row.summary)).toBe('abc1234  1 file — not pushed: Commit was cancelled');
    expect(summarise([{ label: 'app', root: 'app', fileCount: 1, hash: 'abc1234', notPushed: 'Commit was cancelled' }]).severity).toBe('info');
  });
});
