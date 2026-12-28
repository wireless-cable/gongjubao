/**
 * The Branches view, the pure half — UT-BRN-080…083.
 *
 * @covers REQ-BRN-080, REQ-BRN-081, REQ-BRN-082, REQ-BRN-083, REQ-BRN-084, REQ-BRN-085, REQ-BRN-086, REQ-BRN-087, REQ-BRN-052
 */

import { describe, it, expect } from 'vitest';
import {
  localBranches, remoteTrackingBranches, branchOnRemote, localDescription, localWords, fetchedDescription,
  lsRemoteArgs, parseLsRemote, compareWithFetched, serverStateWords, fetchBranchArgs,
  logFilterFor, copiedNames, revisionOf, detachedWords, actedOn, branchNameToCopy,
} from '../src/core/branches/list.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render } from './render.mjs';
import {
  deleteManyConfirmation, deleteManyNotification, cleanupListArgs, mergedProbeArgs, cleanupCandidates, cleanupDetail,
  holdersArgs, holdersOf, lostCommitsArgs, deleteRefArgs, localConfigArgs, branchConfigOf, removeBranchSectionArgs, restoreConfigArgs, heldBranches, restorableName,
  symbolicHeadsArgs, symbolicHeads, symbolicTargetArgs, aliasesOf, deleteSymbolicArgs, restoreSymbolicArgs, deleteNotification,
} from '../src/core/branches/remove.ts';
import { remoteDeleteManyPrompt } from '../src/core/branches/manage.ts';
import { refChipMenu } from '../src/core/log/commit-menu.ts';
import { invocationFor } from '../src/core/log/menu.ts';

const head = (name, over = {}) => ({ name, ref: `refs/heads/${name}`, upstream: null, hash: 'abc1234', current: false, track: '', ...over });
const remote = (name, hash = 'abc1234') => ({ name, ref: `refs/remotes/${name}`, upstream: null, hash, current: false, track: '' });

/** @covers REQ-BRN-080 */
describe('UT-BRN-080 — the sections and what a row says', () => {
  it('lists local branches with the checked-out one first, then by name', () => {
    const refs = [head('zeta'), head('main', { current: true }), remote('origin/main'), head('alpha')];
    expect(localBranches(refs).map((ref) => ref.name)).toEqual(['main', 'alpha', 'zeta']);
  });

  it('gives each remote its own section, without its HEAD pointer, by the full ref', () => {
    const refs = [remote('origin/main'), remote('origin/HEAD'), remote('team/a/x'), remote('team/y'), remote('origin/feature/a')];
    const sections = remoteTrackingBranches(refs, ['origin', 'team', 'team/a']);
    expect(sections.map((each) => [each.remote, each.refs.map((ref) => ref.name)])).toEqual([
      ['origin', ['origin/feature/a', 'origin/main']],
      ['team', ['team/y']],
      ['team/a', ['team/a/x']],
    ]);
    expect(branchOnRemote(remote('team/a/x'), 'team/a')).toBe('x');
  });

  it('describes a local row as the Repositories row does', () => {
    expect(localDescription(head('a', { upstream: 'origin/a', track: '[ahead 1, behind 2]' }), null)).toBe('↓2 ↑1 → origin/a');
    expect(localDescription(head('a', { upstream: 'origin/a' }), null)).toBe('→ origin/a');
    expect(localDescription(head('a'), null)).toBe('no upstream');
    expect(localDescription(head('a', { upstream: 'origin/a', track: '[gone]' }), null)).toBe('→ origin/a gone');
    expect(localDescription(head('a'), 'wtpath1')).toBe('wtpath1 no upstream');
  });

  it('says in words what the icon and the colour show', () => {
    const words = (ref, worktree = null) => localWords(ref, worktree).map(render).join(', ');
    expect(words(head('main', { current: true, upstream: 'origin/main', track: '[ahead 1, behind 2]' })))
      .toBe('main, checked out here, 2 incoming, 1 outgoing, tracks origin/main');
    expect(words(head('a', { upstream: 'origin/a', track: '[gone]' }))).toBe('a, upstream gone');
    expect(words(head('b'), 'wtpath1')).toBe('b, checked out in worktree wtpath1, no upstream');
  });

  it('says when the remote-tracking refs were fetched, and how many', () => {
    const now = new Date('2026-11-09T12:00:00Z');
    expect(render(fetchedDescription(new Date('2026-11-09T11:48:00Z'), now, 5))).toBe('fetched 12 min ago · 5');
    expect(render(fetchedDescription(new Date('2026-11-09T09:00:00Z'), now, 5))).toBe('fetched 3 h ago · 5');
    expect(render(fetchedDescription(null, now, 0))).toBe('never fetched · 0');
  });
});

/** @covers REQ-BRN-081 */
describe('UT-BRN-081 — what the server has now, against the last fetch', () => {
  it('asks the server for its branches only', () => {
    expect(lsRemoteArgs('origin')).toEqual(['ls-remote', '--heads', '--end-of-options', 'origin']);
  });

  it('reads git\'s listing', () => {
    const text = 'f00d0000000000000000000000000000000000aa\trefs/heads/main\n'
      + 'beef0000000000000000000000000000000000bb\trefs/heads/feature/x\n'
      + 'cafe0000000000000000000000000000000000cc\trefs/tags/v1\n';
    expect(parseLsRemote(text)).toEqual([
      { name: 'feature/x', hash: 'beef0000000000000000000000000000000000bb' },
      { name: 'main', hash: 'f00d0000000000000000000000000000000000aa' },
    ]);
  });

  it('marks each branch same, moved, not fetched, or deleted', () => {
    const server = [{ name: 'main', hash: 'abc1234ffff' }, { name: 'moved', hash: 'eeee000' }, { name: 'new', hash: '1234567' }];
    const fetched = [remote('origin/main'), remote('origin/moved'), remote('origin/old')];
    const rows = compareWithFetched(server, fetched, 'origin');
    expect(rows.map((row) => [row.name, row.state])).toEqual([
      ['main', 'same'], ['moved', 'moved'], ['new', 'notFetched'], ['old', 'deleted'],
    ]);
    expect(rows.map((row) => render(serverStateWords(row)))).toEqual([
      'same as fetched', 'moved to eeee000', 'not fetched', 'deleted on the server',
    ]);
  });
});

/** @covers REQ-BRN-082 */
describe('UT-BRN-082 — the selection replaces the Log\'s branch filter', () => {
  const local = { kind: 'local', ref: head('feature/a') };
  const tracking = { kind: 'remote', remote: 'origin', ref: remote('origin/main') };
  const moved = { kind: 'server', remote: 'origin', row: { name: 'moved', hash: 'eeee', state: 'moved' } };
  const unfetched = { kind: 'server', remote: 'origin', row: { name: 'new', hash: '1234', state: 'notFetched' } };

  it('sets exactly the selected branches', () => {
    // Full refs, as the Log's own branch picker sets them, so a local branch named `origin/main` is not the remote one.
    expect(logFilterFor([local])).toEqual(['refs/heads/feature/a']);
    expect(logFilterFor([local, tracking, moved])).toEqual(['refs/heads/feature/a', 'refs/remotes/origin/main', 'refs/remotes/origin/moved']);
    expect(logFilterFor([{ kind: 'local', ref: head('origin/main') }])).toEqual(['refs/heads/origin/main']);
  });

  it('clears the filter when the selection is emptied (Escape)', () => {
    expect(logFilterFor([])).toEqual([]);
  });

  it('sets nothing for a server branch never fetched', () => {
    expect(logFilterFor([unfetched])).toBeNull();
    expect(logFilterFor([local, unfetched])).toEqual(['refs/heads/feature/a']);
    expect(revisionOf(unfetched)).toBeNull();
    expect(revisionOf(moved)).toBe('refs/remotes/origin/moved');
  });
});

/** @covers REQ-BRN-083 */
describe('UT-BRN-083 — the new commands\' arguments', () => {
  it('fetches one branch into its remote-tracking ref, qualified on both sides, forced as remote.<r>.fetch is', () => {
    // gifix: without `+` a branch force-pushed on the server was refused for good (non-fast-forward into the
    // remote-tracking ref); git's own `remote.<r>.fetch` refspec is forced for the same reason.
    expect(fetchBranchArgs('origin', ['feature/x'])).toEqual(['fetch', '--end-of-options', 'origin', '+refs/heads/feature/x:refs/remotes/origin/feature/x']);
    // The name is never what leads the refspec: `+refs/heads/` does, so `+evil` stays a name.
    expect(fetchBranchArgs('origin', ['+evil'])[3].startsWith('+refs/heads/+evil:')).toBe(true);
  });

  it('copies the names, one per line', () => {
    expect(copiedNames([{ kind: 'local', ref: head('a') }, { kind: 'server', remote: 'origin', row: { name: 'b', hash: null, state: 'deleted' } }])).toBe('a\nb');
  });
});

const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'));
// The rows' menu is the page's webview menu (`webviewId`), the title bar still the view's (`view`).
const menu = (where) => manifest.contributes.menus[where === 'view/item/context' ? 'webview/context' : where]
  .filter((entry) => /(view == |webviewId == ')gongjubao\.branches\b/.test(entry.when ?? ''));

/** @covers REQ-BRN-083 */
describe('UT-BRN-083 — Push on a local branch row', () => {
  it('offers Push on the current branch and on one local branch row, never on a remote row', () => {
    const push = menu('view/item/context').find((entry) => entry.command === 'gongjubao.push');
    for (const item of ['branchListHead', 'branchListLocalBranch', 'branchListWorktreeBranch']) expect(push.when).toContain(item.replace('branchList', ''));
    expect(push.when).toMatch(/LocalBranch\|WorktreeBranch\)\$\/ && !listMultiSelection/);
    expect(push.when).not.toMatch(/RemoteBranch|ServerBranch/);
  });
});

/** @covers REQ-BRN-084 */
describe('UT-BRN-084 — the title bar: Fetch and Search, the rest under …', () => {
  it('puts Fetch, Search Branches and Collapse All in the bar and Refresh, Ask the Servers Again, New Branch… and Group by Prefix under …', () => {
    const title = menu('view/title');
    // Collapse All: the native tree's own button, which the page has as a command.
    expect(title.filter((entry) => entry.group?.startsWith('navigation')).map((entry) => entry.command))
      .toEqual(['gongjubao.fetch', 'gongjubao.branchList.search', 'gongjubao.branchList.collapseAll']);
    const more = title.filter((entry) => !entry.group?.startsWith('navigation')).map((entry) => entry.command);
    expect(more).toEqual(expect.arrayContaining(['gongjubao.branchList.refresh', 'gongjubao.branchList.refreshRemote',
      'gongjubao.createBranch', 'gongjubao.branchList.groupByPrefix', 'gongjubao.branchList.ungroup']));
    // The two grouping entries take turns, by the setting, so the menu says what a click will do.
    const turn = (command) => title.find((entry) => entry.command === command).when;
    expect(turn('gongjubao.branchList.groupByPrefix')).toMatch(/!config\.gongjubao\.branches\.groupByPrefix/);
    expect(turn('gongjubao.branchList.ungroup')).toMatch(/[^!]config\.gongjubao\.branches\.groupByPrefix/);
    expect(manifest.contributes.configuration.flatMap((group) => Object.entries(group.properties ?? {}))
      .find(([key]) => key === 'gongjubao.branches.groupByPrefix')?.[1].default).toBe(true);
  });
});

/** @covers REQ-BRN-085 */
describe('UT-BRN-085 — a detached HEAD in words', () => {
  it('says what the git-commit row shows', () => {
    expect(render(detachedWords('abc1234'))).toBe('detached HEAD at abc1234, checked out here');
  });
});

/** @covers REQ-BRN-086 */
describe('UT-BRN-086 — a command on a row inside the selection acts on the selection', () => {
  const key = (row) => row.id;
  const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' };

  it('acts on the selection when the row is in it, on the row alone when not', () => {
    expect(actedOn(a, [a, b], key)).toEqual([a, b]);
    // A fresh object for the same row (VS Code hands back what getChildren gave, a test may not) is still in it.
    expect(actedOn({ id: 'b' }, [a, b], key)).toEqual([a, b]);
    expect(actedOn(c, [a, b], key)).toEqual([c]);
    expect(actedOn(a, undefined, key)).toEqual([a]);
    expect(actedOn(undefined, [a, b], key)).toEqual([a, b]);
  });

  it('fetches several branches of one remote in one fetch', () => {
    expect(fetchBranchArgs('origin', ['a', 'b'])).toEqual(['fetch', '--end-of-options', 'origin',
      '+refs/heads/a:refs/remotes/origin/a', '+refs/heads/b:refs/remotes/origin/b']);
  });

  it('offers on several rows only what acts on several, and hides the single-row commands', () => {
    const item = menu('view/item/context');
    const many = ['gongjubao.update', 'gongjubao.branchList.fetchBranch', 'gongjubao.branchList.copyName', 'gongjubao.branchList.compare',
      'gongjubao.deleteBranch', 'gongjubao.deleteRemoteBranch'];
    for (const command of many) expect(item.find((entry) => entry.command === command).when, command).not.toMatch(/!listMultiSelection/);
    for (const entry of item.filter((each) => !many.includes(each.command) && !['gongjubao.pull', 'gongjubao.push', 'gongjubao.fetch', 'gongjubao.branchList.refreshRemote'].includes(each.command))) {
      expect(entry.when, entry.command).toMatch(/!listMultiSelection/);
    }
  });

  // Several deletions ask once, in one modal that lists them all.
  it('asks once to delete several branches, marking the unmerged ones', () => {
    const merged = deleteManyConfirmation([{ branch: 'a', sha: '1111111', unmerged: false, lost: [] }, { branch: 'b', sha: '2222222', unmerged: false, lost: [] }]);
    expect(render(merged.message)).toBe('Delete 2 branches?');
    expect(merged.detail.map(render)).toEqual(['a at 1111111', 'b at 2222222']);
    expect(merged.action).toBe('Delete');
    const commits = (count) => Array.from({ length: count }, (_, index) => ({ hash: `h${index}`, subject: `s${index}` }));
    const mixed = deleteManyConfirmation([{ branch: 'a', sha: '1111111', unmerged: false, lost: [] },
      { branch: 'b', sha: '2222222', unmerged: true, lost: commits(1) }, { branch: 'c', sha: '3333333', unmerged: true, lost: commits(12) }]);
    expect(render(mixed.message)).toBe('Delete 3 branches? 2 of them have commits that no other branch has.'
      + ' Deleting them makes those commits unreachable. The commits stay in the reflog for a while, and then they do not.');
    // Each tip, and the commits that become unreachable, ten named and the rest counted.
    expect(mixed.detail.map(render)).toEqual(['a at 1111111', 'b at 2222222 — not merged: 1 commit no other branch has', '    h0  s0',
      'c at 3333333 — not merged: 12 commits no other branch has', ...commits(10).map((each) => `    ${each.hash}  ${each.subject}`), '    and 2 more']);
    expect(mixed.action).toBe('Delete Anyway');
    // Delete Merged and Gone Branches asks for one branch too, in the single delete's words.
    expect(render(deleteManyConfirmation([{ branch: 'a', sha: '1111111', unmerged: false, lost: [] }]).message)).toBe('Delete a?');
    expect(render(deleteManyConfirmation([{ branch: 'b', sha: '2222222', unmerged: true, lost: commits(2) }]).message))
      .toBe('b has 2 commits that no other branch has. Deleting it makes them unreachable. They stay in the reflog for a while, and then they do not.');
    // The pronoun follows the count, and the detail does not say the count again.
    const one = deleteManyConfirmation([{ branch: 'b', sha: 'f'.repeat(40), unmerged: true, lost: commits(1) }]);
    expect(render(one.message)).toBe('b has 1 commit that no other branch has. Deleting it makes it unreachable. It stays in the reflog for a while, and then it does not.');
    expect(one.detail.map(render)).toEqual(['b at fffffff, not merged', `    ${commits(1)[0].hash}  ${commits(1)[0].subject}`]);
  });

  it('offers one Restore for the lot, each branch with the commit it was at', () => {
    const notification = deleteManyNotification([{ branch: 'a', sha: '1111111' }, { branch: 'b', sha: '2222222' }]);
    expect(render(notification.message)).toBe('Deleted 2 branches: a (at 1111111), b (at 2222222).');
    expect(notification.actions).toEqual(['Restore All']);
  });

  it('asks once to delete several remote branches, naming the local branches each leaves behind', () => {
    const prompt = remoteDeleteManyPrompt([
      { target: { remote: 'origin', branch: 'x1' }, orphaned: [] },
      { target: { remote: 'origin', branch: 'x2' }, orphaned: ['x2', 'mine'] },
    ]);
    expect(render(prompt.title)).toBe('Delete 2 branches on their remotes?');
    expect(render(prompt.text)).toBe('Everyone who has fetched them keeps their copy,'
      + ' and everyone who has not will never see them. There is no restore for these.');
    expect(prompt.detail.map(render)).toEqual(['origin/x1', 'origin/x2 — leaves x2 and mine tracking a branch that is gone']);
  });
});

/** @covers REQ-BRN-087 */
describe('UT-BRN-087 — Copy Branch Name in the Repositories view and on the Log\'s branch chips', () => {
  it('names the branch a repository row has checked out, or the unborn one, and nothing when detached', () => {
    expect(branchNameToCopy({ state: { branch: 'feature/x', detached: false } })).toBe('feature/x');
    expect(branchNameToCopy({ state: { branch: null, unbornBranch: 'main', detached: false } })).toBe('main');
    expect(branchNameToCopy({ state: { branch: null, detached: true } })).toBeUndefined();
  });

  it('names a branch chip as the chip shows it, and refuses a tag', () => {
    expect(branchNameToCopy({ name: 'main', kind: 'head' })).toBe('main');
    expect(branchNameToCopy({ name: 'feature/x', kind: 'localBranch' })).toBe('feature/x');
    expect(branchNameToCopy({ name: 'origin/main', kind: 'remoteBranch' })).toBe('origin/main');
    expect(branchNameToCopy({ name: 'v1.0', kind: 'tag' })).toBeUndefined();
    expect(branchNameToCopy(undefined)).toBeUndefined();
  });

  it('is on the branch chips\' menus, not the tag\'s, and the Log lets it run', () => {
    for (const kind of ['head', 'localBranch', 'remoteBranch']) {
      expect(refChipMenu(kind).map((each) => each.id), kind).toContain('gongjubao.copyBranchName');
    }
    expect(refChipMenu('tag').map((each) => each.id)).not.toContain('gongjubao.copyBranchName');
    expect(invocationFor({ command: 'gongjubao.copyBranchName', ref: { name: 'origin/main', kind: 'remoteBranch' } }))
      .toEqual({ command: 'gongjubao.copyBranchName', args: [{ name: 'origin/main', kind: 'remoteBranch' }] });
  });

  it('is on a repository row\'s menu in the Repositories view', () => {
    const item = manifest.contributes.menus['view/item/context'].find((each) => each.command === 'gongjubao.copyBranchName');
    expect(item?.when).toBe('view == gongjubao.repositories');
    expect(manifest.contributes.commands.some((each) => each.command === 'gongjubao.copyBranchName')).toBe(true);
  });
});

/** @covers REQ-BRN-052 */
describe('UT-BRN-052 — Delete Merged and Gone Branches: which branches it offers', () => {
  const row = (ref, over = {}) => [ref, over.sha ?? 'a'.repeat(40), over.symref ?? '', over.upstream ?? '', over.track ?? '',
    over.worktree ?? '', over.head ?? ' ', '\n'].join('\0');

  it('reads every field in one for-each-ref, and the merged branches by ref, never a tag of the same name', () => {
    expect(cleanupListArgs()).toEqual(['for-each-ref',
      '--format=%(refname)%00%(objectname)%00%(symref)%00%(upstream)%00%(upstream:track)%00%(worktreepath)%00%(HEAD)%00',
      'refs/heads/', 'refs/remotes/']);
    expect(mergedProbeArgs('main')).toEqual(['branch', '--format=%(refname)', '--merged=refs/heads/main']);
    expect(mergedProbeArgs(null)).toEqual(['branch', '--format=%(refname)', '--merged=HEAD']);
    expect(mergedProbeArgs('HEAD')).toEqual(['branch', '--format=%(refname)', '--merged=refs/heads/HEAD']);
  });

  it('offers gone and merged branches, never the current one, another worktree\'s, or one tracking a remote\'s default', () => {
    const listing = [
      row('refs/heads/feature', { head: '*', worktree: '/repo' }),
      row('refs/heads/main', { upstream: 'refs/remotes/origin/main' }),
      row('refs/heads/done', { sha: 'd'.repeat(40) }),
      row('refs/heads/gone-merged', { upstream: 'refs/remotes/origin/gone-merged', track: '[gone]' }),
      row('refs/heads/gone-own', { upstream: 'refs/remotes/origin/gone-own', track: '[gone]' }),
      row('refs/heads/elsewhere', { worktree: '/repo-wt' }),
      row('refs/heads/open', { upstream: 'refs/remotes/origin/open', track: '[ahead 1]' }),
      row('refs/remotes/origin/HEAD', { symref: 'refs/remotes/origin/main' }),
      row('refs/remotes/origin/main'),
    ].join('');
    const merged = ['refs/heads/feature', 'refs/heads/main', 'refs/heads/done', 'refs/heads/gone-merged', 'refs/heads/elsewhere', ''].join('\n');
    expect(cleanupCandidates(listing, merged)).toEqual([
      { branch: 'done', sha: 'd'.repeat(40), gone: false, merged: true, picked: true },
      { branch: 'gone-merged', sha: 'a'.repeat(40), gone: true, merged: true, picked: true },
      { branch: 'gone-own', sha: 'a'.repeat(40), gone: true, merged: false, picked: false },
    ]);
    // The control: with no remote HEAD, a merged main is offered, but not ticked.
    expect(cleanupCandidates(row('refs/heads/main', { upstream: 'refs/remotes/origin/main' }), 'refs/heads/main'))
      .toEqual([{ branch: 'main', sha: 'a'.repeat(40), gone: false, merged: true, picked: false }]);
    expect(cleanupCandidates('', '')).toEqual([]);
    // The path of a worktree that copies a row.
    const path = `/wt\nrefs/heads/forged\x1f${'b'.repeat(40)}`;
    expect(cleanupCandidates(row('refs/heads/held', { worktree: path }) + row('refs/heads/done'), 'refs/heads/held\nrefs/heads/forged\nrefs/heads/done').map((each) => each.branch)).toEqual(['done']);
  });

  it('ticks only a merged branch with no live upstream, on a branch, whose name is no default branch\'s', () => {
    const listing = [
      row('refs/heads/plain'),
      row('refs/heads/mh', { upstream: 'refs/remotes/origin/mh', track: '' }),
      row('refs/heads/behind', { upstream: 'refs/remotes/origin/behind', track: '[behind 1]' }),
      row('refs/heads/master'),
      row('refs/heads/trunk'),
    ].join('');
    const merged = ['plain', 'mh', 'behind', 'master', 'trunk'].map((name) => `refs/heads/${name}`).join('\n');
    const ticked = (context) => cleanupCandidates(listing, merged, context).filter((each) => each.picked).map((each) => each.branch);
    expect(ticked({ detached: false })).toEqual(['plain', 'trunk']);
    expect(ticked({ detached: false, defaultName: 'trunk' })).toEqual(['plain']);
    // Merged into a detached HEAD is no safety; offered, never ticked.
    expect(ticked({ detached: true })).toEqual([]);
    expect(cleanupCandidates(listing, merged, { detached: true }).map((each) => each.branch)).toEqual(['plain', 'mh', 'behind', 'master', 'trunk']);
  });

  it('never offers a name git branch cannot make again, a worktree\'s branch, or the one origin/HEAD names', () => {
    const listing = [
      row('refs/heads/-lead'), row('refs/heads/HEAD'), row('refs/heads/ok'),
      row('refs/heads/wt', { worktree: '/elsewhere' }),
      row('refs/heads/develop', { upstream: 'refs/remotes/up/develop' }),
      row('refs/remotes/up/HEAD', { symref: 'refs/remotes/up/develop' }),
    ].join('');
    const merged = ['-lead', 'HEAD', 'ok', 'wt', 'develop'].map((name) => `refs/heads/${name}`).join('\n');
    expect(cleanupCandidates(listing, merged).map((each) => each.branch)).toEqual(['ok']);
    // The control: without up/HEAD and the worktree, both are offered.
    expect(cleanupCandidates([row('refs/heads/wt'), row('refs/heads/develop', { upstream: 'refs/remotes/up/develop' })].join(''), merged)
      .map((each) => each.branch)).toEqual(['wt', 'develop']);
    expect(['-lead', 'HEAD', '', 'ok', 'a/HEAD'].map(restorableName)).toEqual([false, false, false, true, true]);
  });

  it('deletes only the commit it named, counts what no other ref has, and keeps the branch\'s configuration', () => {
    expect(lostCommitsArgs('f'.repeat(40))).toEqual(['log', '--format=%H%x00%s', '-z', '--stdin', '--end-of-options', 'f'.repeat(40)]);
    expect(holdersArgs()).toEqual(['for-each-ref',
      '--format=%(refname)%00%(symref)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)', 'refs/heads/', 'refs/tags/', 'refs/remotes/']);
    // Every non-symbolic ref but the branch holds; a symbolic one anywhere (refs/tags/symtag) holds nothing of its own.
    const refs = [
      ['refs/heads/x', '', 'a'.repeat(40), 'commit', '', ''], ['refs/heads/y', '', 'b'.repeat(40), 'commit', '', ''],
      ['refs/heads/alias', 'refs/heads/x', 'a'.repeat(40), 'commit', '', ''], ['refs/tags/symtag', 'refs/heads/x', 'a'.repeat(40), 'commit', '', ''],
      ['refs/tags/ann', '', 'c'.repeat(40), 'tag', 'd'.repeat(40), 'commit'], ['refs/tags/tree', '', 'e'.repeat(40), 'tree', '', ''],
      ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'f'.repeat(40), 'commit', '', ''], ['refs/remotes/origin/main', '', 'f'.repeat(40), 'commit', '', ''],
    ].map((fields) => fields.join('\0')).join('\n') + '\n';
    expect(holdersOf(refs, 'x')).toBe(`^${'b'.repeat(40)}\n^${'d'.repeat(40)}\n^${'f'.repeat(40)}\n`);
    expect(holdersOf('', 'x')).toBe('');
    expect(deleteRefArgs('x', 'f'.repeat(40))).toEqual(['update-ref', '--no-deref', '-d', 'refs/heads/x', 'f'.repeat(40)]);
    // The symbolic branches pointing at it keep nothing.

    expect(localConfigArgs()).toEqual(['config', '--local', '--null', '--list']);
    const config = ['core.bare\nfalse', 'branch.a.b.remote\norigin', 'branch.a.b.merge\nrefs/heads/a', 'branch.a.b.description\ntwo\nlines',
      'branch.a.remote\nother', 'branch.a.b.c.merge\nno', 'branch.a.bx.remote\nno', ''].join('\0');
    expect(branchConfigOf(config, 'a.b')).toEqual([['branch.a.b.remote', 'origin'], ['branch.a.b.merge', 'refs/heads/a'],
      ['branch.a.b.description', 'two\nlines']]);
    expect(branchConfigOf(config, 'none')).toEqual([]);
    // A key with no value is git's true, and is written back as true.
    expect(branchConfigOf('branch.x.rebase\0branch.x.merge\nrefs/heads/x\0', 'x')).toEqual([['branch.x.rebase', 'true'], ['branch.x.merge', 'refs/heads/x']]);
    expect(removeBranchSectionArgs('a.b')).toEqual(['config', '--remove-section', 'branch.a.b']);
    expect(restoreConfigArgs('branch.x.description', '-dash')).toEqual(['config', '--add', '--end-of-options', 'branch.x.description', '-dash']);
  });

  it('holds what any worktree has checked out, is rebasing or is bisecting from', () => {
    const held = heldBranches([
      { head: 'ref: refs/heads/main\n', rebasing: '', bisecting: '' },
      { head: 'f'.repeat(40) + '\n', rebasing: 'refs/heads/rb\n', bisecting: '' },
      { head: 'f'.repeat(40), rebasing: '', bisecting: 'bis\n' },
      { head: 'f'.repeat(40), rebasing: '', bisecting: 'e'.repeat(40) },
      // `rebase --update-refs` lists the branches it will move, each with two hashes.
      { head: 'f'.repeat(40), rebasing: 'refs/heads/top\n', bisecting: '', updating: `refs/heads/mid\n${'a'.repeat(40)}\n${'b'.repeat(40)}\n` },
    ]);
    expect([...held.keys()].sort()).toEqual(['refs/heads/bis', 'refs/heads/main', 'refs/heads/mid', 'refs/heads/rb', 'refs/heads/top']);
    // Each with the worktree that holds it, for the refusal; the first holder named.
    expect(heldBranches([{ head: 'ref: refs/heads/a', rebasing: '', bisecting: '', path: '/r' },
      { head: 'ref: refs/heads/a', rebasing: '', bisecting: '', path: '/w' }]).get('refs/heads/a')).toBe('/r');
  });

  it('treats a symbolic branch as a ref, never its target', () => {
    expect(symbolicHeadsArgs()).toEqual(['for-each-ref', '--format=%(refname)%00%(symref)', 'refs/heads/']);
    const heads = symbolicHeads(['refs/heads/main\0', 'refs/heads/alias\0refs/heads/gone', 'refs/heads/master\0refs/heads/main',
      'refs/heads/odd\0refs/remotes/origin/x', ''].join('\n'));
    expect([...heads]).toEqual([['alias', 'gone'], ['master', 'main']]);
    expect(aliasesOf(heads, 'main')).toEqual(['master']);
    expect(aliasesOf(heads, 'alias')).toEqual([]);
    expect(deleteSymbolicArgs('alias')).toEqual(['symbolic-ref', '--delete', 'refs/heads/alias']);
    // One branch's target, read also when it is gone (for-each-ref skips a broken ref).
    expect(symbolicTargetArgs('dangl')).toEqual(['symbolic-ref', '-q', 'refs/heads/dangl']);
    expect(restoreSymbolicArgs('alias', 'gone')).toEqual(['symbolic-ref', 'refs/heads/alias', 'refs/heads/gone']);
    // Never offered by the clean-up, merged or not.
    expect(cleanupCandidates(row('refs/heads/master', { symref: 'refs/heads/main' }), 'refs/heads/master')).toEqual([]);
    expect(deleteManyConfirmation([{ branch: 'alias', sha: 's', unmerged: false, lost: [], symbolic: 'gone' }]).message)
      .toSatisfy((text) => render(text) === 'Delete alias, a symbolic ref to gone? Only the ref goes. gone stays.');
    expect(deleteManyConfirmation([{ branch: 'alias', sha: 's', unmerged: false, lost: [], symbolic: 'gone' },
      { branch: 'b', sha: 't', unmerged: false, lost: [] }]).detail.map(render)).toEqual(['alias, a symbolic ref to gone: only the ref goes', 'b at t']);
    expect(render(deleteNotification({ branch: 'alias', sha: 's', upstream: null, unmerged: false, symbolic: 'gone' }).message))
      .toBe('Deleted alias, a symbolic ref to gone. gone stays.');
    expect(render(deleteNotification({ branch: 'dangl', sha: '', upstream: null, unmerged: false, symbolic: 'none' }).message))
      .toBe('Deleted dangl, a symbolic ref to none, which does not exist.');
    // Restore All lists a symbolic ref with an arrow and says what it marks; a commit by its seven characters.
    expect(render(deleteManyNotification([{ branch: 'alias', sha: 's', symbolic: 'gone' }, { branch: 'b', sha: 'e'.repeat(40) }]).message))
      .toBe('Deleted 2 branches: alias → gone, b (at eeeeeee). An arrow marks a symbolic ref and the branch it points to. Only the ref is gone.');
    expect(render(deleteNotification({ branch: 'b', sha: 'e'.repeat(40), upstream: null, unmerged: false }).message)).toBe('Deleted b, which was at eeeeeee.');
    expect(render(deleteManyNotification([{ branch: 'b', sha: 't' }]).message)).toBe('Deleted 1 branch: b (at t).');
    // The target's question names the symbolic branches it leaves pointing nowhere.
    expect(deleteManyConfirmation([{ branch: 'gone', sha: 's', unmerged: false, lost: [], aliases: ['alias', 'master'] }]).detail.map(render))
      .toEqual(['gone at s', '', 'alias, master will point nowhere until you restore gone']);
  });

  it('says on each row why it is offered, and what an unmerged one loses', () => {
    const at = (gone, merged) => render(cleanupDetail({ branch: 'x', sha: 's', gone, merged }, 'main'));
    expect(at(false, true)).toBe('merged into main');
    expect(at(true, true)).toBe('upstream gone, merged into main');
    expect(at(true, false)).toBe('upstream gone, not merged into main: its own commits become unreachable');
    // With HEAD detached, the row says so.
    const detached = (gone, merged) => render(cleanupDetail({ branch: 'x', sha: 's', gone, merged }, null));
    expect(detached(false, true)).toBe('merged into the detached HEAD, not into a branch');
    expect(detached(true, false)).toBe('upstream gone, not merged into the detached HEAD: its own commits become unreachable');
  });

  it('is under … in the Branches view\'s title bar beside Prune Remote-Tracking Branches…, and in the Command Palette', () => {
    const title = menu('view/title');
    for (const command of ['gongjubao.pruneRemote', 'gongjubao.deleteMergedBranches']) {
      const entry = title.find((each) => each.command === command);
      expect(entry?.group, command).toMatch(/^4_cleanup@/);
    }
    expect(manifest.contributes.menus.commandPalette.find((each) => each.command === 'gongjubao.deleteMergedBranches')?.when).toBe('gongjubao.hasRepository');
  });
});
