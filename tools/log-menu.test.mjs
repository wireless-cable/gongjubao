/**
 * The commit and ref-chip context menus — UT-LOG-090, UT-LOG-091, UT-LOG-092.
 *
 * The rendered menus are `E2E-LOG-090` (`tests/ui/log-context-menu.test.js`) and `IT-LOG-092`.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { STASH_REF } from '../src/core/log/refs.ts';
import { invocationFor, menuStep, commitContext, refContext, isLogMenuContext, logMenuArguments, pageInvocation, runFromLogMenu } from '../src/core/log/menu.ts';
import {
  COMMIT_MENU, MENU_GROUPS, resolveCommitMenu, menuOperation,
  LOCAL_BRANCH_ACTIONS, REMOTE_BRANCH_ACTIONS, TAG_ACTIONS,
  REF_CHIP_ACTIONS, fullRefFor, isRefName, refChipMenu, refNameOf,
  cannotDuring, notInCurrentBranch, hasParents,
  COMMIT_SECTION, REF_SECTION, UNPUSHED_TIP_PUSH, commitMenuRefusal, menuTips,
  refChipMenu, LOCAL_BRANCH_ACTIONS, REMOTE_BRANCH_ACTIONS, TAG_ACTIONS,
} from '../src/core/log/commit-menu.ts';
import { fileContext } from '../src/core/log/files.ts';
import { columnContext } from '../src/core/log/columns.ts';
import { render } from './render.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Everything registered, so enablement is tested rather than availability. */
const allAvailable = new Set(COMMIT_MENU.map((item) => item.id));

const context = (over = {}) => ({
  selectionCount: 1,
  parents: ['p1'],
  onCurrentBranch: true,
  operation: 'none',
  available: allAvailable,
  // REQ-RWR-060: the menu no longer decides for itself — it hands these to the one guard,
  // so its context carries what the guard asks about.
  branch: 'feature/x',
  pushed: false,
  protectedPatterns: [],
  abbreviated: 'abc1234',
  ...over,
});

const byId = (entries, id) => entries.find((entry) => entry.id === id);

/**
 * The `webview/context` entries `package.json` must hold for the commit menu, derived from `COMMIT_MENU`:
 * its order and groups, and `when` clauses hiding what cannot run.
 */
function commitMenuContributions() {
  const order = new Map();
  return COMMIT_MENU.flatMap((item) => {
    const at = (order.get(item.group) ?? 0) + 1;
    order.set(item.group, at);
    const group = `${MENU_GROUPS.indexOf(item.group) + 1}_${item.group.toLowerCase()}@${at}`;
    const when = [
      `webviewSection == ${COMMIT_SECTION}`,
      ...(item.selection === 'one' ? ['logSelection == 1'] : item.selection === 'two' ? ['logSelection == 2'] : []),
      ...(item.rewrites ? ['gongjubao.operationInProgress == none'] : []),
      ...(item.refusesMerges ? ['!logMerge'] : []),
      ...(item.needsRemote ? ['gongjubao.hasRemote'] : []),
    ];
    if (item.id !== 'gongjubao.pushUpToCommit') return [{ command: item.id, when: when.join(' && '), group }];
    return [
      { command: item.id, when: [...when, 'logTip != unpushed && logTip != unpublished'].join(' && '), group },
      { command: UNPUSHED_TIP_PUSH.id, when: [...when, 'logTip =~ /^(unpushed|unpublished)$/'].join(' && '), group },
    ];
  });
}

/** The ref chip menus' entries: one per row of each kind's table, in its order. */
function refChipContributions() {
  const tables = [['head|localBranch', LOCAL_BRANCH_ACTIONS], ['remoteBranch', REMOTE_BRANCH_ACTIONS], ['tag', TAG_ACTIONS]];
  return tables.flatMap(([kinds, actions], table) => actions.map((action, index) => ({
    command: action.id,
    when: `webviewSection == ${REF_SECTION} && logRefKind =~ /^(${kinds})$/${action.needsLinkableRemote ? ' && gongjubao.remoteLinkable' : ''}`,
    group: `${table + 1}_ref@${index + 1}`,
  })));
}

/** @covers REQ-LOG-090 */
describe('UT-LOG-090 — the full commit menu, in the specification\'s groups', () => {
  it('carries every row of the specification table', () => {
    // Transcribed from the verified table, not invented; plus the two of REQ-BLM-034, Copy Diff, Modify Commit…
    // (REQ-RWR-005), the commit on its remote twice (REQ-EDT-056) and Open Pull Request (REQ-EDT-057).
    expect(COMMIT_MENU).toHaveLength(29);
    const titles = COMMIT_MENU.map((item) => item.title);
    for (const expected of [
      'Copy Revision Number', 'Copy Diff', 'Save Patch…', 'Compare Versions', 'Compare with Local',
      'Cherry-Pick',
      'Checkout Revision', 'Open This Commit in New Window',
      'Reset Current Branch to Here…', 'Revert Commit', 'Undo Commit…',
      'Edit Commit Message…', 'Modify Commit…', 'Fixup…', 'Squash Into…', 'Drop Commits',
      'Squash Commits…', 'Interactively Rebase from Here…',
      'Push All up to Here…', 'Add Commits to Remote Branch…',
      'New Branch…', 'New Tag…', 'Go to Parent Commit', 'Go to Child Commit',
      'Open Commit on Remote', 'Copy Commit Link', 'Open Pull Request',
      'Ignore in Blame: Add to Ignore-Revs File', 'Ignore in Blame for This Session',
    ]) {
      expect(titles).toContain(expected);
    }
  });

  it('groups them the way the table does, in order', () => {
    expect(MENU_GROUPS).toEqual([
      'Inspect', 'Apply', 'Browse', 'Rewrite', 'Publish', 'Create', 'Navigate', 'Open',
    ]);
    // Every group has rows, and the rows come in the groups' order (VS Code draws the contributions by group).
    const order = COMMIT_MENU.map((item) => MENU_GROUPS.indexOf(item.group));
    expect([...new Set(order)]).toEqual(MENU_GROUPS.map((_, index) => index));
  });

  it('disables Compare Versions and Fixup on three commits, and leaves Drop Commits alone', () => {
    // REQ-LOG-090's acceptance, verbatim.
    const entries = resolveCommitMenu(context({ selectionCount: 3 }));
    expect(byId(entries, 'gongjubao.compareVersions').enabled).toBe(false);
    expect(byId(entries, 'gongjubao.fixupTo').enabled).toBe(false);
    expect(byId(entries, 'gongjubao.dropCommits').enabled).toBe(true);
  });

  it('enables Compare Versions on exactly two', () => {
    const two = resolveCommitMenu(context({ selectionCount: 2 }));
    expect(byId(two, 'gongjubao.compareVersions').enabled).toBe(true);
    // And the control: one is not two.
    const one = resolveCommitMenu(context({ selectionCount: 1 }));
    expect(byId(one, 'gongjubao.compareVersions').enabled).toBe(false);
  });

  it('every enabled entry reports no reason, and every disabled one reports a reason', () => {
    // The invariant that keeps REQ-LOG-091 honest: there is no such thing here as an item
    // that is simply grey.
    for (const over of [{}, { selectionCount: 3 }, { operation: 'rebase' }, { onCurrentBranch: false }]) {
      for (const entry of resolveCommitMenu(context(over))) {
        expect(entry.enabled).toBe(entry.reason === null);
        if (!entry.enabled) expect(render(entry.reason).length).toBeGreaterThan(0);
      }
    }
  });
});

/** @covers REQ-LOG-091 */
describe('UT-LOG-091 — a disabled item says which state disabled it', () => {
  it('names the operation in progress, in the specification\'s phrasing', () => {
    // REQ-LOG-091's acceptance: during a paused rebase, Edit Commit Message… is disabled
    // with a tooltip naming the rebase.
    const entries = resolveCommitMenu(context({ operation: 'rebase' }));
    const reword = byId(entries, 'gongjubao.editCommitMessage');
    expect(reword.enabled).toBe(false);
    expect(render(reword.reason)).toBe('Cannot Edit Commit Message… during rebase');
  });

  it('reads the repository\'s operation as the menu\'s, cherry-pick included', () => {
    // The kind is `cherry-pick`; the map matched `cherryPick`, so a paused cherry-pick disabled nothing.
    expect(menuOperation('cherry-pick')).toBe('cherry-pick');
    expect(menuOperation('rebase')).toBe('rebase');
    expect(menuOperation('bisect')).toBe('none');
    expect(menuOperation(undefined)).toBe('none');
  });

  it('uses the same phrasing for merge, cherry-pick and revert', () => {
    for (const operation of ['merge', 'cherry-pick', 'revert']) {
      const entries = resolveCommitMenu(context({ operation }));
      expect(render(byId(entries, 'gongjubao.resetToHere').reason))
        .toBe(`Cannot Reset Current Branch to Here… during ${operation}`);
    }
    expect(render(cannotDuring('Fixup…', 'merge'))).toBe('Cannot Fixup… during merge');
  });

  it('names the commit when it is not on the current branch', () => {
    const entries = resolveCommitMenu(context({ onCurrentBranch: false }));
    expect(render(byId(entries, 'gongjubao.undoCommit').reason))
      .toBe('Commit abc1234 is not in the current branch');
    expect(render(notInCurrentBranch('deadbee'))).toBe('Commit deadbee is not in the current branch');
  });

  it('names the parent count on a merge commit', () => {
    const entries = resolveCommitMenu(context({ parents: ['p1', 'p2'] }));
    expect(render(byId(entries, 'gongjubao.fixupTo').reason)).toBe('Commit abc1234 has 2 parents');
    expect(render(hasParents('abc1234', 3))).toBe('Commit abc1234 has 3 parents');
    // Not every rewrite refuses a merge — Drop Commits does not.
    expect(byId(entries, 'gongjubao.dropCommits').enabled).toBe(true);
  });

  it('does not dress "not built yet" as a repository state', () => {
    // The reason this check exists: saying "Cannot Fixup… during rebase" when the truth is
    // that this build has no Fixup would send the user to abort a rebase that was never
    // the problem.
    const entries = resolveCommitMenu(context({ available: new Set(), operation: 'rebase' }));
    const fixup = byId(entries, 'gongjubao.fixupTo');
    expect(fixup.enabled).toBe(false);
    // The same words as the changed-files menu, "<Action> is not available yet" (the control: "… in this build yet").
    expect(render(fixup.reason)).toMatch(/ is not available yet$/);
    expect(render(fixup.reason)).not.toContain('in this build');
    expect(render(fixup.reason)).not.toContain('during rebase');
  });

  it('reports the most actionable reason first', () => {
    // Mid-rebase *and* three commits selected: the rebase is what the user can do
    // something about, so that is what the tooltip says.
    const entries = resolveCommitMenu(context({ operation: 'rebase', selectionCount: 3 }));
    expect(render(byId(entries, 'gongjubao.interactiveRebase').reason))
      .toBe('Cannot Interactively Rebase from Here… during rebase');
  });
});

/** @covers REQ-LOG-092 */
describe('UT-LOG-092 — a ref chip offers the ref actions, not the commit menu', () => {
  it('offers remote-branch actions on a remote chip', () => {
    // REQ-LOG-092's acceptance names this case.
    const actions = refChipMenu('remoteBranch');
    expect(actions).toBe(REMOTE_BRANCH_ACTIONS);
    expect(actions.map((action) => action.title)).toContain('Delete on Remote…');
    // A remote-tracking ref is not ours to rename, and a plain Delete would mean something
    // different from what the user would expect under a remote branch.
    expect(actions.map((action) => action.title)).not.toContain('Rename');
    expect(actions.map((action) => action.title)).not.toContain('Delete');
  });

  it('offers Checkout, Delete Tag and Push Tag on a tag chip', () => {
    // The other half of the acceptance, verbatim.
    expect(refChipMenu('tag')).toBe(TAG_ACTIONS);
    expect(TAG_ACTIONS.map((action) => action.title)).toEqual(['Checkout', 'Delete Tag', 'Push Tag']);
  });

  it('treats HEAD as the local branch it is', () => {
    expect(refChipMenu('head')).toBe(LOCAL_BRANCH_ACTIONS);
    expect(refChipMenu('localBranch')).toBe(LOCAL_BRANCH_ACTIONS);
  });

  it('never offers a commit-menu rewrite under a ref chip', () => {
    // Falling through to the commit menu is the easy mistake, and it would put
    // "Reset Current Branch to Here…" under a tag.
    for (const kind of ['head', 'localBranch', 'remoteBranch', 'tag']) {
      const ids = refChipMenu(kind).map((action) => action.id);
      expect(ids).not.toContain('gongjubao.resetToHere');
      expect(ids).not.toContain('gongjubao.dropCommits');
      expect(ids).not.toContain('gongjubao.interactiveRebase');
    }
  });

  it('gives the refs/stash chip its row\'s menu, not a branch\'s', () => {
    const page = readFileSync(join(ROOT, 'src/webview/main.ts'), 'utf8');
    expect(page).toMatch(/chip\.dataset\.name === STASH_REF\) return false/);
    expect(STASH_REF).toBe('refs/stash');
  });
});

/** @covers REQ-LOG-121 */
describe('UT-LOG-121 — every ref-chip row resolves to a command, and is told which ref', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const declared = new Set(manifest.contributes.commands.map((command) => command.command));
  const refRows = [...LOCAL_BRANCH_ACTIONS, ...REMOTE_BRANCH_ACTIONS, ...TAG_ACTIONS];

  it('leaves no ref-chip row naming a command nothing contributes', () => {
    // No ref-chip row names a command nothing registers; `COMMIT_MENU`'s rows are pinned by
    // `UT-LOG-090`.
    const missing = refRows.filter((row) => !declared.has(row.id)).map((row) => row.id);
    expect([...new Set(missing)]).toEqual([]);
  });

  it('routes each of the eleven through one implementation', () => {
    // REQ-LOG-121's constraint: "the two surfaces MUST reach one implementation". Eight are
    // `BranchPopup` actions; the other three are their own, and are `null` here rather than
    // pointing at an action that does not exist.
    //
    // `compareWithCurrent` is the eleventh, not `gongjubao.compareWithBranch`, which compares
    // one *file* with a branch and then asks which — so the chip and the popup would run two
    // different things under one label.
    expect(Object.keys(REF_CHIP_ACTIONS).sort()).toEqual([
      'gongjubao.checkoutAndRebase',
      'gongjubao.compareWithCurrent',
      'gongjubao.deleteBranch',
      'gongjubao.deleteRemoteBranch',
      'gongjubao.deleteTag',
      'gongjubao.mergeIntoCurrent',
      'gongjubao.pushTag',
      'gongjubao.rebaseOnto',
      'gongjubao.renameBranch',
      'gongjubao.showDiffWithWorkingTree',
      'gongjubao.update',
    ]);
    expect(Object.entries(REF_CHIP_ACTIONS).filter(([, action]) => action === null).map(([id]) => id))
      .toEqual(['gongjubao.deleteRemoteBranch', 'gongjubao.deleteTag', 'gongjubao.pushTag']);
    // The seven action ids are `BranchPopup.run`'s own cases, spelled as its switch spells
    // them. A typo here reaches the switch's `default`, which only warns — so this is the
    // assertion that catches it, and `IT-LOG-121` proves one of them end to end.
    expect(Object.values(REF_CHIP_ACTIONS).filter((action) => action !== null).sort()).toEqual([
      'checkoutAndRebase', 'compareWithCurrent', 'delete', 'diffWithWorkingTree',
      'mergeIntoCurrent', 'rebaseCurrentOnto', 'rename', 'update',
    ]);
  });

  it('every row of every chip menu is registered, so none is ever greyed', () => {
    // REQ-LOG-121: "a row that cannot be honoured MUST be absent". With all ten registered
    // the filter in `LogView` removes nothing — which is the state this assertion pins.
    for (const kind of ['head', 'localBranch', 'remoteBranch', 'tag']) {
      for (const row of refChipMenu(kind)) {
        expect(declared.has(row.id), `${kind}: ${row.id}`).toBe(true);
      }
    }
  });

  it('gives a ref name to the six rows whose commands take a string', () => {
    // **The other half of REQ-LOG-121, and it was missing.** `checkoutBranch` reads
    // `typeof ref === 'string'`, `createBranch` reads its `startPoint` the same way — so the
    // `{name, kind}` descriptor the chip sends made both fall through to their own pickers.
    // The command ran, which is the first requirement, and then asked which branch was meant,
    // which the second forbids by name. `E2E-LOG-090` catches it end to end: with this
    // returning `undefined` for an object, the dialog reads `New Branch` instead of
    // `Create Branch from main`.
    expect(refNameOf({ name: 'origin/main', kind: 'remoteBranch' })).toBe('origin/main');
    expect(refNameOf('main')).toBe('main');
    // Not a ref: an empty name, a name that is not a string, and the shapes a command gets
    // from its other surfaces — a repository row and a tree node — none of which name a ref.
    expect(refNameOf({ name: '', kind: 'localBranch' })).toBe(undefined);
    expect(refNameOf({ name: 7 })).toBe(undefined);
    expect(refNameOf({ root: '/repo' })).toBe(undefined);
    expect(refNameOf(undefined)).toBe(undefined);
    expect(refNameOf(null)).toBe(undefined);
  });

  it('knows which ref a chip stands for', () => {
    expect(fullRefFor('main', 'localBranch')).toBe('refs/heads/main');
    expect(fullRefFor('main', 'head')).toBe('refs/heads/main');
    expect(fullRefFor('origin/main', 'remoteBranch')).toBe('refs/remotes/origin/main');
    expect(fullRefFor('v1.0', 'tag')).toBe('refs/tags/v1.0');
  });

  it('runs the chip\'s command with its ref, which is what never happened before', () => {
    // The message the webview really sends for a chip row. Before WP-5.40 the ref name was
    // in `hash` and the guard was `isCommitHash`, so this returned nothing at all — the whole
    // chip menu was inert and said so only in a console nobody reads.
    expect(invocationFor({ command: 'gongjubao.renameBranch', hash: null, other: null,
      ref: { name: 'origin/main', kind: 'remoteBranch' } }))
      .toEqual({ command: 'gongjubao.renameBranch', args: [{ name: 'origin/main', kind: 'remoteBranch' }] });

    // The old shape, which is the bug written down: a ref name where a hash is checked.
    expect(invocationFor({ command: 'gongjubao.renameBranch', hash: 'origin/main' })).toBe(null);
  });

  it('still runs a commit row on its hash, and refuses what it always refused', () => {
    expect(invocationFor({ command: 'gongjubao.copyRevisionNumber', hash: 'abc123' }))
      .toEqual({ command: 'gongjubao.copyRevisionNumber', args: ['abc123', undefined] });
    expect(invocationFor({ command: 'gongjubao.compareVersions', hash: 'abc123', other: 'def456' }))
      .toEqual({ command: 'gongjubao.compareVersions', args: ['abc123', 'def456'] });
    // REQ-CMD-012 and REQ-ARC-031: not a menu command, a bad hash, a bad second hash, a ref
    // that is a revision expression, and a kind this build does not know.
    expect(invocationFor({ command: 'workbench.action.reloadWindow', hash: 'abc123' })).toBe(null);
    expect(invocationFor({ command: 'gongjubao.copyRevisionNumber', hash: 'HEAD@{1}' })).toBe(null);
    expect(invocationFor({ command: 'gongjubao.compareVersions', hash: 'abc123', other: 'main^' })).toBe(null);
    expect(invocationFor({ command: 'gongjubao.renameBranch', ref: { name: '-x', kind: 'localBranch' } })).toBe(null);
    expect(invocationFor({ command: 'gongjubao.renameBranch', ref: { name: 'main', kind: 'commit' } })).toBe(null);
    expect(invocationFor({})).toBe(null);
  });

  it('hands a row for several commits the whole selection, the clicked one first', () => {
    // The webview sends only the clicked commit; Revert, Drop, Squash and Cherry-Pick acted
    // on that one of the three selected.
    const selection = ['aaa111', 'bbb222', 'ccc333'];
    for (const command of ['gongjubao.cherryPick', 'gongjubao.revertCommit', 'gongjubao.dropCommits']) {
      expect(invocationFor({ command, hash: 'bbb222' }, selection))
        .toEqual({ command, args: ['bbb222', 'aaa111', 'ccc333'] });
    }
    // A one-commit row, and a click outside the selection, keep the clicked commit alone.
    expect(invocationFor({ command: 'gongjubao.checkoutRevision', hash: 'bbb222' }, selection))
      .toEqual({ command: 'gongjubao.checkoutRevision', args: ['bbb222', undefined] });
    expect(invocationFor({ command: 'gongjubao.cherryPick', hash: 'ddd444' }, selection))
      .toEqual({ command: 'gongjubao.cherryPick', args: ['ddd444', undefined] });
  });

  it('accepts a ref name and refuses a revision expression', () => {
    // The guard the chip menu needed and did not have. `isCommitHash` was checked against a
    // *ref name* and refused every one, so nothing ever ran; this is the check for the shape
    // that is actually sent.
    for (const good of ['main', 'origin/main', 'feature/a-b', 'v1.0', 'release/2026.1']) {
      expect(isRefName(good), good).toBe(true);
    }
    for (const bad of ['', '-x', 'HEAD@{1}', 'main^{/regex}', 'a..b', 'a b', 'a~1', 'x:y',
      'a\\b', 'q?', 'st*ar', '/leading', 'trailing/', 'thing.lock', 42, null, {}]) {
      expect(isRefName(bad), JSON.stringify(bad)).toBe(false);
    }
  });
});

/** @covers REQ-LOG-090 */
describe('UT-LOG-090 — which rows this build can actually run', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const declared = new Set(manifest.contributes.commands.map((command) => command.command));

  it('has every menu row resolving to a registered command', () => {
    // **REQ-LOG-090's acceptance, asserted as the MUST it is.** The assertion is the
    // requirement, with no list of missing rows to keep in step.
    const missing = COMMIT_MENU.filter((item) => !declared.has(item.id)).map((item) => item.id);
    expect(missing).toEqual([]);
    // The control: an empty `declared` would report every row as missing, not none, so this
    // says the manifest was actually read.
    expect(declared.size).toBeGreaterThan(100);
  });

  it('has the rest registered, Copy Revision Number among them', () => {
    const present = COMMIT_MENU.filter((item) => declared.has(item.id)).map((item) => item.id);
    expect(present).toContain('gongjubao.copyRevisionNumber');
    expect(present).toContain('gongjubao.compareVersions');
    expect(present).toContain('gongjubao.checkoutRevision');
    expect(present).toContain('gongjubao.goToParent');
  });
});

/** @covers REQ-RWR-060 */
describe('UT-LOG-090 — the menu asks the guard rather than deciding for itself', () => {
  it('greys every rewrite when the branch is protected, in one change', () => {
    // REQ-RWR-060's acceptance reaches the menu too: the *same* one change that disables
    // the commands must grey their menu items. It could not, while the menu had its own
    // copy of the rules.
    const onMain = context({ branch: 'main', protectedPatterns: ['main'] });
    const rewrites = resolveCommitMenu(onMain).filter((entry) => entry.rewrites);
    expect(rewrites.length).toBeGreaterThan(5);
    for (const entry of rewrites) {
      expect(entry.enabled, entry.id).toBe(false);
      expect(render(entry.reason), entry.id).toContain('main is protected');
    }
    // And nothing that does not rewrite is caught by it — Revert Commit adds an inverse
    // commit and leaves history alone, which is why it is not marked as a rewrite.
    expect(byId(resolveCommitMenu(onMain), 'gongjubao.revertCommit').enabled).toBe(true);
  });

  it('phrases a refusal identically to the runtime guard', () => {
    // The menu used to phrase its own, which is two sentences for one refusal and two
    // places for them to drift.
    const entries = resolveCommitMenu(context({ operation: 'merge' }));
    expect(byId(entries, 'gongjubao.dropCommits').reason)
      .toEqual(cannotDuring('Drop Commits', 'merge'));
  });
});

/** @covers REQ-LOG-131 */
describe('UT-LOG-131 — Push on the unpushed tip, and the menu\'s keys', () => {
  const titles = (entries) => entries.map((entry) => entry.title);
  it('reads Push on the newest commit of a branch not yet on its remote, and runs the push', () => {
    // The view's set is every registered command; gongjubao.push is the branch's push (REQ-SYN-030).
    const entries = resolveCommitMenu(context({ tip: 'unpushed', available: new Set([...allAvailable, 'gongjubao.push']) }));
    const push = byId(entries, 'gongjubao.push');
    expect(push).toMatchObject({ title: 'Push', group: 'Publish', enabled: true });
    expect(titles(entries)).not.toContain('Push All up to Here…');
  });
  it('reads Push… without an upstream, since it opens the Push dialog', () => {
    const entries = resolveCommitMenu(context({ tip: 'unpublished', available: new Set([...allAvailable, 'gongjubao.push']) }));
    expect(byId(entries, 'gongjubao.push')).toMatchObject({ title: 'Push…', enabled: true });
    expect(titles(entries)).not.toContain('Push All up to Here…');
  });
  it('keeps Push All up to Here… further down and on a pushed tip, with no Push', () => {
    for (const tip of [null, 'pushed', undefined]) {
      const entries = resolveCommitMenu(context({ tip }));
      expect(byId(entries, 'gongjubao.push')).toBeUndefined();
      expect(titles(entries)).toContain('Push All up to Here…');
    }
  });
  it('lets the page ask for the push', () => {
    expect(invocationFor({ command: 'gongjubao.push', hash: 'a'.repeat(40) })).toEqual({ command: 'gongjubao.push', args: ['a'.repeat(40), undefined] });
  });
  it('moves with the arrows (wrapping), Home and End, and ignores other keys', () => {
    expect(menuStep('ArrowDown', 2, 5)).toBe(3);
    expect(menuStep('ArrowDown', 4, 5)).toBe(0);
    expect(menuStep('ArrowUp', 0, 5)).toBe(4);
    expect(menuStep('ArrowUp', -1, 5)).toBe(4);
    expect(menuStep('ArrowUp', 3, 5)).toBe(2);
    expect(menuStep('Home', 3, 5)).toBe(0);
    expect(menuStep('End', 1, 5)).toBe(4);
    expect(menuStep('a', 1, 5)).toBeNull();
    expect(menuStep('ArrowDown', 0, 0)).toBeNull();
  });
});

/**
 * The commit and ref-chip menus are VS Code's own, `webview/context` contributions over each
 * row's and chip's `data-vscode-context`. What cannot run is hidden by the `when` clauses; the manifest is checked
 * against the tables here, so a row added to a table without its contribution fails.
 */
describe('UT-LOG-090 — the commit menu is VS Code\'s own, contributed from the table', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  const contributed = (section) => manifest.contributes.menus['webview/context']
    .filter((entry) => entry.when.startsWith(`webviewSection == ${section}`));

  it('contributes exactly the table, in its groups and order', () => {
    expect(contributed(COMMIT_SECTION)).toEqual(commitMenuContributions());
    // Every row, in the table's order, with the tip's push beside Push All up to Here….
    const rows = COMMIT_MENU.map((item) => item.id);
    rows.splice(rows.indexOf('gongjubao.pushUpToCommit') + 1, 0, 'gongjubao.push');
    expect(commitMenuContributions().map((entry) => entry.command)).toEqual(rows);
    // The groups are the table's, numbered so VS Code draws them in its order.
    const groups = [...new Set(commitMenuContributions().map((entry) => entry.group.split('@')[0]))];
    expect(groups).toEqual(MENU_GROUPS.map((group, index) => `${index + 1}_${group.toLowerCase()}`));
  });

  it('shows Compare Versions on two, Fixup… on one, and Drop Commits on any number', () => {
    // REQ-LOG-090's acceptance, as `when` clauses: three selected hides Compare Versions and Fixup…, not Drop Commits.
    const when = (id) => commitMenuContributions().find((entry) => entry.command === id).when;
    expect(when('gongjubao.compareVersions')).toContain('logSelection == 2');
    expect(when('gongjubao.fixupTo')).toContain('logSelection == 1');
    expect(when('gongjubao.dropCommits')).not.toContain('logSelection');
  });

  it('hands VS Code a context the clauses read, and takes back the arguments the command takes', () => {
    const hash = 'a'.repeat(40);
    const other = 'b'.repeat(40);
    const row = commitContext({ hash, selection: [hash, other], merge: false, tip: null, compare: { left: other, right: hash } });
    expect(row).toMatchObject({ webviewSection: COMMIT_SECTION, preventDefaultContextMenuItems: true, hash, logSelection: 2, logMerge: false, logTip: 'none' });
    // VS Code hands the command the context with the webview's id added.
    const menu = { ...row, webview: 'gongjubao.graph' };
    expect(isLogMenuContext(menu)).toBe(true);
    expect(logMenuArguments('gongjubao.dropCommits', menu)).toEqual({ hash, args: [hash, other] });
    expect(logMenuArguments('gongjubao.compareVersions', menu)).toEqual({ hash, args: [other, hash] });
    expect(logMenuArguments('gongjubao.editCommitMessage', menu)).toEqual({ hash, args: [hash, undefined] });
  });

  it('refuses a context that is not one of the Log\'s, or a command that is not a menu row', () => {
    const hash = 'a'.repeat(40);
    expect(isLogMenuContext({ webviewSection: 'row', rowId: 'x' })).toBe(false);
    expect(isLogMenuContext(hash)).toBe(false);
    expect(logMenuArguments('workbench.action.quit', commitContext({ hash, selection: [hash], merge: false, tip: null }))).toBeNull();
    expect(logMenuArguments('gongjubao.cherryPick', { webviewSection: COMMIT_SECTION, hash: 'HEAD@{1}' })).toBeNull();
    // A selection that is not hashes is dropped, not passed on.
    expect(logMenuArguments('gongjubao.cherryPick', { webviewSection: COMMIT_SECTION, hash, selection: [hash, '--all'] }))
      .toEqual({ hash, args: [hash] });
  });
});

/** @covers REQ-LOG-091 */
describe('UT-LOG-091 — what cannot run is hidden, and a refusal names the state', () => {
  const when = (id) => commitMenuContributions().find((entry) => entry.command === id).when;
  it('hides every rewrite while an operation is in progress, and nothing else', () => {
    for (const item of COMMIT_MENU) {
      expect(when(item.id).includes('gongjubao.operationInProgress == none'), item.id).toBe(item.rewrites === true);
    }
    expect(when('gongjubao.editCommitMessage')).toContain('gongjubao.operationInProgress == none');
  });
  it('hides what refuses a merge commit on a merge commit', () => {
    expect(when('gongjubao.fixupTo')).toContain('!logMerge');
    expect(when('gongjubao.squashInto')).toContain('!logMerge');
    expect(when('gongjubao.dropCommits')).not.toContain('logMerge');
    expect(commitContext({ hash: 'a'.repeat(40), selection: ['a'.repeat(40)], merge: true, tip: null }).logMerge).toBe(true);
  });
  it('still states the reason when one is clicked and refused, in the reference implementation\'s phrasing', () => {
    // The click-time answer: the menu was drawn before a rebase started, and Edit Commit Message… is clicked.
    expect(render(commitMenuRefusal('gongjubao.editCommitMessage', context({ operation: 'rebase' }))))
      .toBe('Cannot Edit Commit Message… during rebase');
    expect(render(commitMenuRefusal('gongjubao.undoCommit', context({ onCurrentBranch: false }))))
      .toBe('Commit abc1234 is not in the current branch');
    expect(commitMenuRefusal('gongjubao.editCommitMessage', context())).toBeNull();
    // The tip's Push is the Push All up to Here… row, and answers as it does.
    expect(commitMenuRefusal('gongjubao.push', context({ tip: 'unpushed', available: new Set([...allAvailable, 'gongjubao.push']) }))).toBeNull();
  });
});

/** @covers REQ-LOG-092 */
describe('UT-LOG-092 — the ref chip menus are contributed per kind', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
  it('contributes each kind\'s table, in its order', () => {
    expect(manifest.contributes.menus['webview/context'].filter((entry) => entry.when.startsWith(`webviewSection == ${REF_SECTION}`)))
      .toEqual(refChipContributions());
    const offered = (kind) => refChipContributions()
      .filter((entry) => new RegExp(entry.when.match(/logRefKind =~ \/(.+?)\/(?: |$)/)[1]).test(kind))
      .map((entry) => entry.command);
    for (const kind of ['head', 'localBranch', 'remoteBranch', 'tag']) {
      expect(offered(kind), kind).toEqual(refChipMenu(kind).map((action) => action.id));
    }
  });
  it('hands the command the ref, not a hash', () => {
    const chip = { ...refContext('origin/main', 'remoteBranch'), webview: 'gongjubao.graph' };
    expect(logMenuArguments('gongjubao.mergeIntoCurrent', chip))
      .toEqual({ hash: null, args: [{ name: 'origin/main', kind: 'remoteBranch' }] });
    expect(logMenuArguments('gongjubao.mergeIntoCurrent', refContext('--upload-pack=x', 'remoteBranch'))).toBeNull();
    // Only the kind's own rows: a tag chip's context does not run Delete Branch.
    expect(logMenuArguments('gongjubao.deleteBranch', refContext('v1', 'tag'))).toBeNull();
    expect(logMenuArguments('gongjubao.deleteTag', refContext('v1', 'tag'))).toEqual({ hash: null, args: [{ name: 'v1', kind: 'tag' }] });
  });
});

/** @covers REQ-LOG-131 */
describe('UT-LOG-131 — Push on the unpushed tip, as contributions', () => {
  const when = (id) => commitMenuContributions().find((entry) => entry.command === id).when;
  it('offers the push on an unpushed or unpublished tip, and Push All up to Here… everywhere else', () => {
    expect(when('gongjubao.push')).toContain('logTip =~ /^(unpushed|unpublished)$/');
    expect(when('gongjubao.pushUpToCommit')).toContain('logTip != unpushed && logTip != unpublished');
    expect(commitContext({ hash: 'a'.repeat(40), selection: ['a'.repeat(40)], merge: false, tip: 'unpushed' }).logTip).toBe('unpushed');
  });
  it('reads the tips from the repositories\' own state, one per branch with a commit', () => {
    const repo = (branch, oid, upstream, ahead) => ({ state: { branch, upstream, ahead, status: { branch: { oid } } } });
    expect(menuTips([
      repo('main', 'a'.repeat(40), 'origin/main', 2),
      repo('main', 'b'.repeat(40), 'origin/main', 0),
      repo('new', 'c'.repeat(40), null, 0),
      repo(null, 'd'.repeat(40), null, 0),
      repo('unborn', null, null, 0),
    ])).toEqual([['a'.repeat(40), 'unpushed'], ['b'.repeat(40), 'pushed'], ['c'.repeat(40), 'unpublished']]);
  });
});

/**
 * A commit no Log lists any more is refused rather than run unguarded; the page's own `invoke` runs Compare
 * Versions and nothing else; a menu context names full hashes.
 */
describe('UT-LOG-091 — a menu context the Log cannot vouch for runs nothing', () => {
  const hash = 'a'.repeat(40);
  const ran = () => {
    const calls = [];
    return { calls, run: (...args) => { calls.push(args); return 'ran'; } };
  };

  it('refuses a commit no Log owns, with a warning, and runs nothing', async () => {
    const { calls, run } = ran();
    const warnings = [];
    const result = await runFromLogMenu('gongjubao.interactiveRebase', [commitContext({ hash, selection: [hash], merge: false, tip: null })], run,
      { owners: [{ webviewId: 'gongjubao.graph', owns: () => false, refusal: async () => null }], warn: (text) => warnings.push(render(text)), refused: () => undefined });
    expect(result).toBeUndefined();
    expect(calls).toEqual([]);
    expect(warnings).toEqual([`Commit ${hash.slice(0, 8)} is no longer listed in the Log; right-click it again`]);
  });

  it('runs it when a Log owns the commit and allows it, and refuses with the owning Log\'s reason otherwise (the control)', async () => {
    const allowed = ran();
    const owner = (reason) => ({ webviewId: 'gongjubao.graph', owns: (each) => each === hash, refusal: async () => reason });
    const context = { ...commitContext({ hash, selection: [hash], merge: false, tip: null }), webview: 'gongjubao.graph' };
    expect(await runFromLogMenu('gongjubao.interactiveRebase', [context], allowed.run, { owners: [owner(null)], warn: () => undefined, refused: () => undefined })).toBe('ran');
    expect(allowed.calls).toEqual([[hash, undefined]]);
    const refused = ran();
    const warnings = [];
    await runFromLogMenu('gongjubao.interactiveRebase', [context], refused.run, { owners: [owner('Cannot Interactively Rebase from Here… during rebase')], warn: (text) => warnings.push(text), refused: () => undefined });
    expect(refused.calls).toEqual([]);
    expect(warnings).toEqual(['Cannot Interactively Rebase from Here… during rebase']);
    // Anything that is not a Log context passes through as it came.
    const plain = ran();
    runFromLogMenu('gongjubao.interactiveRebase', [hash], plain.run, { owners: [], warn: () => undefined, refused: () => undefined });
    expect(plain.calls).toEqual([[hash]]);
  });

  it('refuses a context this build does not accept, and runs nothing', async () => {
    const { calls, run } = ran();
    const refused = [];
    const owners = [{ webviewId: 'gongjubao.graph', owns: () => true, refusal: async () => null }];
    // A short hash, and a tag chip asked to Delete Branch: Log contexts, but not ones the menu could have sent.
    for (const context of [commitContext({ hash: 'abc1234', selection: ['abc1234'], merge: false, tip: null }), refContext('v1', 'tag')]) {
      expect(await runFromLogMenu('gongjubao.deleteBranch', [context], run, { owners, warn: () => undefined, refused: (id) => refused.push(id) })).toBeUndefined();
    }
    expect(calls).toEqual([]);
    expect(refused).toEqual(['gongjubao.deleteBranch', 'gongjubao.deleteBranch']);
    expect(logMenuArguments('gongjubao.cherryPick', hash)).toBeNull();
  });

  it('runs a ref chip\'s row at once, with the ref: its command asks about the ref itself', async () => {
    const { calls, run } = ran();
    const owners = [{ webviewId: 'gongjubao.graph', owns: () => false, refusal: async () => 'never asked' }];
    expect(runFromLogMenu('gongjubao.deleteTag', [refContext('v1', 'tag')], run, { owners, warn: () => undefined, refused: () => undefined })).toBe('ran');
    expect(calls).toEqual([[{ name: 'v1', kind: 'tag' }]]);
  });

  it('asks the Log the menu was opened in, else the first that lists the commit, with the selection\'s size', async () => {
    const asked = [];
    const owner = (webviewId) => ({ webviewId, owns: () => true, refusal: async (id, at, count) => { asked.push([webviewId, count]); return null; } });
    const owners = [owner('gongjubao.graph'), owner('gongjubao.graph2')];
    const context = commitContext({ hash, selection: [hash, 'b'.repeat(40)], merge: false, tip: null });
    await runFromLogMenu('gongjubao.cherryPick', [{ ...context, webview: 'gongjubao.graph2' }], ran().run, { owners, warn: () => undefined, refused: () => undefined });
    await runFromLogMenu('gongjubao.cherryPick', [{ ...context, webview: 'elsewhere', selection: 'not a list' }], ran().run, { owners, warn: () => undefined, refused: () => undefined });
    expect(asked).toEqual([['gongjubao.graph2', 2], ['gongjubao.graph', 1]]);
  });

  it('tells which Log it was started in before it runs, for a commit and for a ref, and none for a Log that is not there', async () => {
    const steps = [];
    const owner = (webviewId) => ({ webviewId, owns: () => true, refusal: async () => null });
    const deps = { owners: [owner('gongjubao.graph'), owner('gongjubao.graph2')], warn: () => undefined, refused: () => undefined, from: (from) => steps.push(from?.webviewId) };
    const run = () => { steps.push('ran'); };
    await runFromLogMenu('gongjubao.cherryPick', [{ ...commitContext({ hash, selection: [hash], merge: false, tip: null }), webview: 'gongjubao.graph2' }], run, deps);
    await runFromLogMenu('gongjubao.deleteTag', [{ ...refContext('v1', 'tag'), webview: 'gongjubao.graph2' }], run, deps);
    await runFromLogMenu('gongjubao.deleteTag', [{ ...refContext('v1', 'tag'), webview: 'elsewhere' }], run, deps);
    expect(steps).toEqual(['gongjubao.graph2', 'ran', 'gongjubao.graph2', 'ran', undefined, 'ran']);
  });

  // The changed-files pane's and the column header's items run as the page message the drawn
  // menu posted, in the Log the menu was opened in; a context neither would have sent runs nothing.
  it('hands a changed file\'s or a column header\'s item to its Log as the page message, and refuses a malformed one', async () => {
    const received = [];
    const owner = (webviewId) => ({ webviewId, owns: () => true, refusal: async () => null, receive: async (message) => { received.push([webviewId, message]); } });
    const owners = [owner('gongjubao.graph'), owner('gongjubao.graph2')];
    const refused = [];
    const deps = { owners, warn: () => undefined, refused: (id) => refused.push(id) };
    const { calls, run } = ran();
    const file = { ...fileContext({ hash, path: 'src/a.ts', status: 'M' }), webview: 'gongjubao.graph2' };
    await runFromLogMenu('gongjubao.copyPath', [file], run, deps);
    await runFromLogMenu('gongjubao.logShowHashColumn', [columnContext(['hash'])], run, deps);
    expect(received).toEqual([
      ['gongjubao.graph2', { kind: 'fileAction', action: 'copyPath', hash, path: 'src/a.ts' }],
      ['gongjubao.graph', { kind: 'toggleColumn', column: 'hash' }],
    ]);
    // A short hash in a file's context; a header item with no Log open to run it.
    expect(await runFromLogMenu('gongjubao.copyPath', [{ ...file, hash: 'abc1234' }], run, deps)).toBeUndefined();
    expect(await runFromLogMenu('gongjubao.logShowHashColumn', [columnContext(['hash'])], run, { ...deps, owners: [] })).toBeUndefined();
    expect(refused).toEqual(['gongjubao.copyPath', 'gongjubao.logShowHashColumn']);
    expect(received).toHaveLength(2);
    expect(calls).toEqual([]);
  });

  it('the page\'s invoke runs Compare Versions and nothing else', () => {
    const other = 'b'.repeat(40);
    expect(pageInvocation({ command: 'gongjubao.compareVersions', hash, other })).toEqual({ command: 'gongjubao.compareVersions', args: [hash, other] });
    for (const command of ['gongjubao.dropCommits', 'gongjubao.interactiveRebase', 'gongjubao.resetToHere', 'gongjubao.deleteTag']) {
      expect(pageInvocation({ command, hash }, [hash]), command).toBeNull();
    }
    expect(readFileSync(join(ROOT, 'src', 'log', 'view.ts'), 'utf8')).toContain('pageInvocation(message, this.selection)');
  });

  it('a menu context names full hashes, 40 or 64 hex', () => {
    const long = 'c'.repeat(64);
    expect(logMenuArguments('gongjubao.editCommitMessage', commitContext({ hash: 'abc1234', selection: ['abc1234'], merge: false, tip: null }))).toBeNull();
    expect(logMenuArguments('gongjubao.editCommitMessage', commitContext({ hash: long, selection: [long], merge: false, tip: null }))).toEqual({ hash: long, args: [long, undefined] });
    expect(logMenuArguments('gongjubao.cherryPick', { webviewSection: 'logCommit', hash, selection: [hash, 'abcd1234'] })).toEqual({ hash, args: [hash] });
    expect(logMenuArguments('gongjubao.compareVersions', { webviewSection: 'logCommit', hash, selection: [hash, 'b'.repeat(40)], compare: ['abcd', hash] }))
      .toEqual({ hash, args: [hash, undefined] });
  });
});
