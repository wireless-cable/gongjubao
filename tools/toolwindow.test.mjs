/**
 * Containers, repository scope and the status bar —
 * REQ-ARC-001…003, REQ-TW-001…005, REQ-EDT-010…013.
 */

import { describe, it, expect } from 'vitest';
import { codeSpan } from '../src/core/markdown.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  applyScope,
  reconcileScope,
  describeScope,
  scopeRoot,
  repositoryRootOf,
  ALL_REPOSITORIES,
  orderByLabel,
  invocationTargets,
} from '../src/core/workspace/scope.ts';
import { deriveIdentities, assignSlots, hashPath, BADGE_SLOTS, SLOT_COLOURS, continuesRun, repositoryPin } from '../src/core/workspace/identity.ts';
import { shouldArrange, ARRANGED_KEY, GIT_CONTAINER } from '../src/core/workspace/layout.ts';
import {
  branchWidget,
  branchTooltip,
  operationWidget,
  relativeTime,
} from '../src/core/statusbar/widgets.ts';
import { UNKNOWN_STATE } from '../src/core/repository/state.ts';
import { checkArchitecture } from './architecture.mjs';
import { resolveNls } from './manifest.mjs';
import { render } from './render.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
// Resolved through `package.nls.json`: REQ-A11Y-020 moved every user-visible manifest
// string into the bundle, so the raw manifest now carries `%key%` and a test asserting
// what a user reads has to look the key up. `checkManifestL10n` is what guards the bundle
// itself; this is only reading it.
const manifest = resolveNls(
  JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')),
  JSON.parse(readFileSync(join(ROOT, 'package.nls.json'), 'utf8')));

const state = (over = {}) => ({ ...UNKNOWN_STATE, hasCommits: true, branch: 'main', ...over });

/** @covers REQ-ARC-001, REQ-ARC-003 */
describe('UT-ARC-001 / UT-ARC-003 — coexist with the built-in extension, depend on none', () => {
  it('declares no extensionDependencies', () => {
    expect(manifest.extensionDependencies).toBeUndefined();
  });

  it('rejects a manifest that depends on another Git extension', () => {
    const problems = checkArchitecture({
      root: ROOT, files: [], manifest: { extensionDependencies: ['vscode.git'] },
    });
    expect(problems.map((p) => p.rule)).toContain('REQ-ARC-003');
  });

  it('registers no SourceControl, so the built-in provider is not duplicated', () => {
    // Proven by the rule itself: the real tree is scanned by npm run check:architecture.
    const problems = checkArchitecture({ root: ROOT, files: [], manifest });
    expect(problems).toEqual([]);
  });

  it('offers a command to stand the built-in extension down (REQ-ARC-002)', () => {
    const ids = manifest.contributes.commands.map((command) => command.command);
    expect(ids).toContain('gongjubao.disableBuiltInGit');
  });
});

/** @covers REQ-TW-031 */
describe('UT-TW-031 — Worktrees is a view of the Git panel, beside Repositories', () => {
  const git = manifest.contributes.views['gongjubao-git'];

  it('puts Worktrees between Repositories and the log, and has no Worktrees container of its own', () => {
    // Branches (REQ-BRN-080) beside Repositories, before Worktrees.
    expect(git.map((view) => view.id)).toEqual(['gongjubao.repositories', 'gongjubao.branches', 'gongjubao.worktrees', 'gongjubao.graph']);
    const containers = Object.values(manifest.contributes.viewsContainers).flat().map((container) => container.id);
    expect(containers).not.toContain('gongjubao-worktrees');
    expect(manifest.contributes.views['gongjubao-worktrees']).toBeUndefined();
  });

  it('gives the log most of the panel: the three lists weigh one each, the log seven', () => {
    expect(git.map((view) => view.initialSize)).toEqual([1, 1, 1, 7]);
  });
});

/** @covers REQ-TW-001, REQ-TW-002, REQ-TW-003 */
describe('UT-TW-001 / UT-TW-002 / UT-TW-003 — two containers, activation commands, keybindings', () => {
  /**
   * Both containers, wherever they live (REQ-TW-018).
   *
   * This used to read `activitybar` alone and assert both ids there. REQ-TW-018 moved the
   * Git container into the **panel**, and a test that looked in one home would have gone
   * quietly from checking two containers to checking one — which is the failure mode this
   * project keeps finding, an assertion that stops covering what it names.
   */
  const containersByHome = Object.fromEntries(
    Object.entries(manifest.contributes.viewsContainers)
      .map(([home, list]) => [home, list.map((container) => container.id)]));

  it('contributes the Git container in the panel and Commit in the activity bar', () => {
    expect(containersByHome).toEqual({
      activitybar: ['gongjubao-commit'],
      panel: ['gongjubao-git'],
    });
  });

  it('gives every container at least one view, so neither appears empty', () => {
    for (const ids of Object.values(containersByHome)) {
      for (const id of ids) expect(manifest.contributes.views[id]?.length, id).toBeGreaterThan(0);
    }
  });

  /** @covers REQ-TW-018, REQ-TW-019 */
  it('orders the panel views left to right, and puts History under Commit', () => {
    // The order *is* the arrangement: a panel container renders its views as columns in
    // declaration order — measured in a running window, `x` 348 / 712 / 1076 on one row.
    // Worktrees beside Repositories (REQ-TW-031, UT-TW-031 below), the log last and widest.
    expect(manifest.contributes.views['gongjubao-git'].map((view) => view.id))
      .toEqual(['gongjubao.repositories', 'gongjubao.branches', 'gongjubao.worktrees', 'gongjubao.graph']);
    expect(manifest.contributes.views['gongjubao-commit'].map((view) => view.id))
      // The Compare view under Changes, shown only while a comparison is open (REQ-DIF-114). Last, the count view
      // that is never shown: its badge is the Commit icon's number.
      .toEqual(['gongjubao.changes', 'gongjubao.compare', 'gongjubao.message', 'gongjubao.history', 'gongjubao.changeCount']);
  });

  it('contributes the two activation commands REQ-TW-002 names', () => {
    const ids = manifest.contributes.commands.map((command) => command.command);
    expect(ids).toContain('gongjubao.showGitPanel');
    expect(ids).toContain('gongjubao.showCommitView');
  });

  it('does not bind Alt+9 or Alt+0, which are VS Code\'s own', () => {
    // Measured (VS Code 1.138 defaults): Alt+9 opens the ninth editor and Alt+0 the
    // last. With the keymap profile removed (REQ-CMD-030) they are offered on the welcome page,
    // not bound (REQ-TW-003).
    const bound = manifest.contributes.keybindings.filter((k) => ['alt+9', 'alt+0'].includes(k.key)
      || ['gongjubao.showGitPanel', 'gongjubao.showCommitView'].includes(k.command));
    expect(bound).toEqual([]);
  });

  it('guards each binding with a when clause, so it does not fire with no repository', () => {
    for (const binding of manifest.contributes.keybindings) expect(binding.when).toBeTruthy();
  });
});

/** @covers REQ-TW-004 */
describe('UT-TW-004 — repository scope is a filter, never a container', () => {
  const rows = [
    { path: 'app/src/main.ts', root: 'app' },
    { path: 'app/vendor/sdk/client.ts', root: 'app/vendor/sdk' },
    { path: 'docs/readme.md', root: 'docs' },
  ];
  const rootOf = (row) => row.root;

  it('shows every repository combined by default', () => {
    expect(applyScope(rows, ALL_REPOSITORIES, rootOf)).toEqual(rows);
    expect(scopeRoot(ALL_REPOSITORIES)).toBeNull();
  });

  it('narrows to one repository without reordering or reshaping', () => {
    const scoped = applyScope(rows, { kind: 'repositories', roots: ['app'] }, rootOf);
    expect(scoped).toEqual([rows[0]]);
    // Same objects, same order — a filter, not a regrouping.
    expect(scoped[0]).toBe(rows[0]);
  });

  it('restores the combined view exactly when cleared', () => {
    const scoped = applyScope(rows, { kind: 'repositories', roots: ['app'] }, rootOf);
    expect(scoped).not.toEqual(rows);
    expect(applyScope(rows, ALL_REPOSITORIES, rootOf)).toEqual(rows);
  });

  it('falls back to the combined view when the scoped repository disappears', () => {
    const scope = { kind: 'repositories', roots: ['docs'] };
    expect(reconcileScope(scope, ['app', 'docs'])).toBe(scope);
    expect(reconcileScope(scope, ['app'])).toEqual(ALL_REPOSITORIES);
  });

  it('names the combined view in the picker, so nothing must be chosen first', () => {
    expect(describeScope(ALL_REPOSITORIES, (r) => r)).toBe('All repositories');
    expect(describeScope({ kind: 'repositories', roots: ['app'] }, () => 'app')).toBe('app');
  });
});

/** @covers REQ-TW-005 */
describe('UT-TW-005 — repository colour is derived from the path', () => {
  const roots = ['app', 'app/vendor/sdk', 'docs'];

  it('gives the same repository the same slot on every run', () => {
    expect(deriveIdentities(roots)).toEqual(deriveIdentities(roots));
  });

  it('derives the slot from the path, not from position in the list', () => {
    const forwards = assignSlots(roots);
    const backwards = assignSlots([...roots].reverse());
    expect([...forwards.entries()].sort()).toEqual([...backwards.entries()].sort());
  });

  it('gives two repositories two distinct colours', () => {
    const slots = deriveIdentities(['app', 'docs']).map((identity) => identity.slot);
    expect(new Set(slots).size).toBe(2);
  });

  it('keeps every slot within the palette', () => {
    for (const identity of deriveIdentities(roots)) {
      expect(identity.slot).toBeGreaterThanOrEqual(0);
      expect(identity.slot).toBeLessThan(BADGE_SLOTS);
    }
  });

  it('hashes deterministically, so two windows agree', () => {
    expect(hashPath('app')).toBe(hashPath('app'));
    expect(hashPath('app')).not.toBe(hashPath('docs'));
  });

  it('reuses colours rather than refusing when there are more repositories than slots', () => {
    const many = Array.from({ length: BADGE_SLOTS + 3 }, (_, i) => `repo-${i}`);
    const slots = assignSlots(many);
    expect(slots.size).toBe(many.length);
    for (const slot of slots.values()) expect(slot).toBeLessThan(BADGE_SLOTS);
  });
});

/** @covers REQ-TW-034 */
describe('UT-TW-034 — the Log names a repository once per run of its rows, and pins the name while it scrolls', () => {
  // Rows 0-3 in repository 0, 4 in 1, 5-9 in 0 again; 20 px rows.
  const roots = [0, 0, 0, 0, 1, 0, 0, 0, 0, 0];
  const rootAt = (index) => roots[index];
  const pin = (scrollTop) => repositoryPin(rootAt, scrollTop, 20, roots.length);

  it('starts a run where the repository differs from the row above', () => {
    expect(roots.map((_, index) => continuesRun(rootAt, index)))
      .toEqual([false, true, true, true, false, false, true, true, true, true]);
  });

  it('pins nothing while the run\'s first row shows its own name at the top', () => {
    expect(pin(0)).toBeUndefined();
    expect(pin(80)).toBeUndefined();
    expect(pin(100)).toBeUndefined();
  });

  it('pins the run\'s name at the top when its first row is above the top', () => {
    expect(pin(5)).toEqual({ index: 0, offset: 0 });
    expect(pin(40)).toEqual({ index: 2, offset: 0 });
    expect(pin(130)).toEqual({ index: 6, offset: 0 });
  });

  it('moves the name up with the run\'s last row, so the next run\'s name replaces it', () => {
    expect(pin(65)).toEqual({ index: 3, offset: -5 });
    // A run of one row: the name goes up with the row.
    expect(pin(95)).toEqual({ index: 4, offset: -15 });
    expect(pin(190)).toEqual({ index: 9, offset: -10 });
  });

  it('pins nothing without rows, a row height or a repository', () => {
    expect(repositoryPin(rootAt, 50, 20, 0)).toBeUndefined();
    expect(repositoryPin(rootAt, 50, 0, 10)).toBeUndefined();
    expect(repositoryPin(() => undefined, 50, 20, 10)).toBeUndefined();
  });

  it('has one colour token per slot, the one the Repositories view and the Log both use', () => {
    expect(SLOT_COLOURS).toHaveLength(BADGE_SLOTS);
    expect(SLOT_COLOURS.every((token) => /^charts\.[a-z]+$/.test(token))).toBe(true);
    const sources = ['src/views/repositories.ts', 'src/webview/main.ts']
      .map((file) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', file), 'utf8'));
    for (const source of sources) {
      expect(source).toMatch(/SLOT_COLOURS\[/);
      expect(source).not.toMatch(/'charts\.(blue|green)'|'blue', 'green'/);
    }
  });
});

/** A tooltip is a list of messages; the status bar joins them with newlines. */
const tip = (lines) => lines.map(render).join('\n');

/** @covers REQ-EDT-010, REQ-EDT-011 */
describe('UT-EDT-010 / UT-EDT-011 — the branch widget', () => {
  it('shows the branch name', () => {
    expect(render(branchWidget({ repository: 'app', state: state() }).text)).toBe('$(git-branch) main');
  });

  it('shows a short hash and a detached indicator in detached HEAD', () => {
    const detached = state({
      detached: true, branch: null,
      status: { ...UNKNOWN_STATE.status, branch: { ...UNKNOWN_STATE.status.branch, oid: 'a1b2c3d4e5f6' } },
    });
    const widget = branchWidget({ repository: 'app', state: detached });
    expect(render(widget.text)).toBe('$(git-commit) a1b2c3d (detached)');
    // A line per element now; the adapter joins them.
    expect(tip(widget.tooltip)).toContain('Detached HEAD');
  });

  it('shows the unborn branch of a repository with no commits', () => {
    expect(render(branchWidget({ repository: 'app', state: state({ hasCommits: false, branch: null, unbornBranch: 'main' }) }).text))
      .toBe('$(git-branch) main');
  });

  it('shows ahead and behind counts when there is an upstream', () => {
    const tracking = state({ upstream: 'origin/main', ahead: 1, behind: 2 });
    expect(render(branchWidget({ repository: 'app', state: tracking }).text)).toBe('$(git-branch) main ↓2 ↑1');
  });

  it('distinguishes no upstream from zero ahead and behind', () => {
    const none = branchWidget({ repository: 'app', state: state({ upstream: null }) });
    const zero = branchWidget({ repository: 'app', state: state({ upstream: 'origin/main' }) });
    expect(render(none.text)).toBe('$(git-branch) main');
    expect(render(zero.text)).toBe('$(git-branch) main');
    expect(tip(none.tooltip)).toContain('tracking is unknown');
    // Zero is plural in English. A choice form written `1#commit|2#commits` renders zero as
    // "0 incoming commit", because below every threshold it takes the first alternative —
    // which is why the pattern carries an explicit `0#`.
    expect(tip(zero.tooltip)).toContain('0 incoming commits');
    expect(tip(zero.tooltip)).toContain('0 outgoing commits');
  });

  it("uses the verified tooltip phrasing, including the singular", () => {
    const one = tip(branchTooltip('app', state({ upstream: 'origin/main', ahead: 1, behind: 1 }), null, Date.now()));
    expect(one).toContain('1 incoming commit');
    expect(one).toContain('1 outgoing commit');
    expect(one).not.toContain('1 incoming commits');

    const many = tip(branchTooltip('app', state({ upstream: 'origin/main', ahead: 3, behind: 2 }), null, Date.now()));
    expect(many).toContain('2 incoming commits');
    expect(many).toContain('3 outgoing commits');
  });

  it('reports the last fetch, distinguishing never from a time', () => {
    const now = Date.parse('2026-09-01T12:00:00Z');
    expect(tip(branchTooltip('app', state(), null, now))).toContain('Last fetch: never this session');
    expect(tip(branchTooltip('app', state(), now - 5 * 60_000, now))).toContain('Last fetch: 5 minutes ago');
  });

  it('formats relative times at each scale', () => {
    const now = Date.parse('2026-09-01T12:00:00Z');
    expect(render(relativeTime(now - 10_000, now))).toBe('just now');
    expect(render(relativeTime(now - 60_000, now))).toBe('1 minute ago');
    expect(render(relativeTime(now - 3 * 3_600_000, now))).toBe('3 hours ago');
    expect(render(relativeTime(now - 2 * 86_400_000, now))).toBe('2 days ago');
  });
});

/** @covers REQ-EDT-012 */
describe('UT-EDT-012 — the in-progress indicator cannot be missed', () => {
  it('is absent when nothing is in progress', () => {
    expect(operationWidget({ repository: 'app', operation: 'none', conflicts: 0 })).toBeNull();
  });

  it('is prominent, and names the operation and the conflict count', () => {
    const widget = operationWidget({ repository: 'app', operation: 'rebase', conflicts: 1 });
    expect(render(widget.text)).toBe('$(warning) Rebasing — 1 conflicted file');
    expect(widget.warning).toBe(true);
  });

  it('lists exactly the actions that state allows', () => {
    expect(tip(operationWidget({ repository: 'app', operation: 'rebase', conflicts: 0 }).tooltip))
      .toContain('Continue Rebase · Skip Commit · Abort Rebase');
    const merge = tip(operationWidget({ repository: 'app', operation: 'merge', conflicts: 0 }).tooltip);
    expect(merge).toContain('Abort Merge');
    expect(merge).not.toContain('Skip Commit');
  });

  it('says so plainly when a state has no actions', () => {
    expect(tip(operationWidget({ repository: 'app', operation: 'bisect', conflicts: 0 }).tooltip))
      .toContain('No continue or abort action applies');
  });
});

/**
 * UT-TW-016 — which repository a command was invoked on.
 *
 * @covers REQ-TW-016
 *
 * A right-click on a repository in the Repositories view gives a menu with repository
 * actions. The wiring is easy; the trap is not. Every one
 * of those operations already accepts an optional repository, and several of the *commands*
 * take a branch name or a commit hash as their first argument — so the row menu hands a
 * `Repository` to a handler whose first parameter means something else entirely.
 *
 * That is the defect class this project has recorded twice, in WP-3.9 and WP-3.7: a command
 * reused with a different argument shape and a different meaning. This is the single place
 * the shape is decided, so there is one thing to get right and one thing to test.
 */
describe('UT-TW-016 — the repository a row menu names', () => {
  const roots = ['/w/app', '/w/sdk'];

  it('reads the root from a repository row', () => {
    expect(repositoryRootOf({ root: '/w/sdk', state: {} }, roots)).toBe('/w/sdk');
  });

  it('reports nothing for a title-bar invocation, which passes no argument', () => {
    expect(repositoryRootOf(undefined, roots)).toBeNull();
    expect(repositoryRootOf(null, roots)).toBeNull();
  });

  it('reports nothing for a branch name or a commit hash', () => {
    // The whole reason this function exists. `gongjubao.merge` is invoked from the log
    // with a branch, and from the row menu with a repository; if a string could pass here,
    // the row menu would merge a branch called "/w/app".
    expect(repositoryRootOf('feature/x', roots)).toBeNull();
    expect(repositoryRootOf('9f3a1c2', roots)).toBeNull();
  });

  it('refuses an object that merely has a root, if it is not one we know', () => {
    // Identity against the current set, not duck-typing. A stale row from a repository that
    // has since gone must not select anything.
    expect(repositoryRootOf({ root: '/w/gone' }, roots)).toBeNull();
    expect(repositoryRootOf({ root: 42 }, roots)).toBeNull();
    expect(repositoryRootOf({}, roots)).toBeNull();
  });

  it('refuses everything when no repositories are open', () => {
    expect(repositoryRootOf({ root: '/w/app' }, [])).toBeNull();
  });
});

/**
 * UT-TW-018 — the default arrangement is established once.
 *
 * @covers REQ-TW-018
 *
 * The requirement has two halves and the second is the one that is easy to get wrong: the
 * extension arranges the views on a first activation, and a user who then moves one keeps
 * it moved. A layout re-imposed on every start is not a default, it is a fight.
 *
 * The doing needs a workbench; the *deciding* does not, which is why it is a function.
 */
describe('UT-TW-018 — when to arrange the default layout', () => {
  it('arranges when the profile has never been arranged', () => {
    expect(shouldArrange(undefined)).toBe(true);
  });

  it('does not arrange again once it has', () => {
    expect(shouldArrange(true)).toBe(false);
  });

  it('arranges again after anything but a clean true, so a corrupt flag is not a lock-out', () => {
    // `globalState` is JSON on disk and can come back as anything. Treating a stray value
    // as "already arranged" would leave a profile that can never be arranged and no way to
    // tell why; treating it as "not yet" costs one panel opening.
    for (const flag of [false, null, 0, '', 'true', {}]) {
      expect(shouldArrange(flag), JSON.stringify(flag)).toBe(true);
    }
  });

  it('names the container id VS Code derives from the manifest', () => {
    // Not cosmetic. The first version of the opener used `${GIT_CONTAINER}.focus`, which is
    // the pattern for a *view*; for a container there is no such command, so it silently
    // opened nothing. The id below was read out of a running host.
    expect(GIT_CONTAINER).toBe('workbench.view.extension.gongjubao-git');
    expect(ARRANGED_KEY).toContain('gongjubao');
  });
});

/**
 * UT-TW-023 — the Repositories view is ordered by what it shows.
 *
 * @covers REQ-TW-023
 */
describe('UT-TW-023 — repositories in a readable order', () => {
  const rows = (...labels) => labels.map((label) => ({ identity: { label }, path: `/abs/${label}` }));
  const labels = (list) => list.map((row) => row.identity.label);

  it('orders by the label a reader sees, not by code point', () => {
    // `Mango` belongs between `alpha` and `zebra`, which `<` would not do: uppercase sorts
    // before every lowercase letter.
    expect(labels(orderByLabel(rows('zebra', 'alpha', 'Mango'), (r) => r.identity.label)))
      .toEqual(['alpha', 'Mango', 'zebra']);
  });

  it('orders by the label even when the path says otherwise', () => {
    // The trap: the registry is sorted by absolute *path* and
    // the view shows the workspace-relative identity, so sorting behind the row moves nothing.
    const list = [
      { identity: { label: 'web' }, path: '/abs/aaa' },
      { identity: { label: 'api' }, path: '/abs/zzz' },
    ];
    expect(labels(orderByLabel(list, (r) => r.identity.label))).toEqual(['api', 'web']);
  });

  it('leaves the caller\'s list alone', () => {
    const list = rows('b', 'a');
    orderByLabel(list, (r) => r.identity.label);
    expect(labels(list)).toEqual(['b', 'a']);
  });
});

/**
 * UT-BRN-071 — what a branch command was invoked on.
 *
 * @covers REQ-BRN-071
 *
 * A branch can be changed or created for the repository a change belongs to. The commands take
 * a repository; the catch is that a row in the changes tree is a *file*, and the three surfaces that
 * invoke them pass three different shapes.
 */
describe('UT-BRN-071 — resolving what a branch action was invoked on', () => {
  const row = (root) => ({ root });
  const change = (repository) => ({ kind: 'file', entry: { repository, path: `${repository}/a.ts` } });

  it('reads a Repositories row as an absolute root', () => {
    expect(invocationTargets([row('/w/app')])).toEqual([{ kind: 'root', value: '/w/app' }]);
  });

  it('reads a changed file as its repository, which is workspace-relative', () => {
    // The two kinds stay apart: an absolute root and a workspace-relative path can be the
    // same string, and `''` is the workspace root.
    expect(invocationTargets([change('app/vendor/sdk')]))
      .toEqual([{ kind: 'workspacePath', value: 'app/vendor/sdk' }]);
  });

  it('is one repository however many of its files are selected', () => {
    // REQ-GIT-034 fans out over repositories, not over rows.
    expect(invocationTargets([change('app'), change('app'), change('app')]))
      .toEqual([{ kind: 'workspacePath', value: 'app' }]);
  });

  it('keeps every repository a selection spans, in the order given', () => {
    expect(invocationTargets([change('app'), change('docs'), change('app')])).toEqual([
      { kind: 'workspacePath', value: 'app' },
      { kind: 'workspacePath', value: 'docs' },
    ]);
  });

  it('ignores what it does not recognise rather than guessing', () => {
    // A command id, a hash and a bare string all reach these commands from the log.
    expect(invocationTargets(['a1b2c3d', undefined, null, 42, {}, { entry: {} }])).toEqual([]);
  });
});

/** @covers REQ-TW-005 */
describe('UT-TW-005 — a name in a tooltip stays inside its code span', () => {
  // S20, measured: `\`${path}\`` with a file named
  // notes`[Open](https://evil.example)`.txt closed the span after `notes` and the rest
  // rendered as a link. `codeSpan` fences with more backticks than any run inside.
  it('fences an ordinary name with one backtick', () => {
    expect(codeSpan('src/a.ts')).toBe('`src/a.ts`');
    expect(codeSpan('origin/main')).toBe('`origin/main`');
  });

  // A blank line ends a code span, so a directory named `x\n\n[Sign in](https://evil.example/)` would
  // put a link and a remote image into the Repositories tooltip.
  it('keeps a name with line breaks on one line, so it cannot end the span', () => {
    expect(codeSpan('x\n\n[Sign in](https://evil.example/) ![](https://evil.example/t.png)'))
      .toBe('`x  [Sign in](https://evil.example/) ![](https://evil.example/t.png)`');
    expect(codeSpan('a\r\nb')).toBe('`a b`');
  });

  it('out-fences a backtick inside, so the Markdown that follows it stays text', () => {
    const name = 'notes`[Open the report](https://evil.example/x)`.txt';
    expect(codeSpan(name)).toBe('``' + name + '``');
    expect(codeSpan('a``b`c')).toBe('```a``b`c```');
  });

  it('pads a name that starts or ends with a backtick, which CommonMark strips back out', () => {
    expect(codeSpan('`x')).toBe('`` `x ``');
    expect(codeSpan('x`')).toBe('`` x` ``');
    expect(codeSpan('   ')).toBe('`   `');
  });

  it('is what the three tree views use for every name they interpolate', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..');
    // The Worktrees view's tooltip is built by worktreeTooltip in core since, so that file is the one.
    for (const [file, from] of [['src/views/changes.ts', '../core/markdown'], ['src/views/repositories.ts', '../core/markdown'], ['src/core/branches/manage.ts', '../markdown']]) {
      const source = readFileSync(join(root, file), 'utf8');
      expect(source, file).toContain(`import { codeSpan } from '${from}';`);
      // No `${…}` inside a single-backtick span in a MarkdownString anywhere in the file.
      expect(source, file).not.toMatch(/\\`\$\{[^}]+\}\\`/);
    }
  });
});

