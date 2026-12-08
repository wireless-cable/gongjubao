/**
 * Git and Commit as one tool window (REQ-TW-020).
 *
 * @covers REQ-TW-020
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  EMPTY, HALF_CONTAINER, HALF_VIEWS,
  halfOf, isVisible, observe, otherHalf, revealCommand,
} from '../src/core/workspace/linked.ts';

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/** Fold a script of `[viewId, visible]` steps, collecting everything it asked for. */
function run(steps, state = EMPTY, openGitWithCommit = true) {
  const actions = [];
  for (const [viewId, visible] of steps) {
    const result = observe(state, viewId, visible, openGitWithCommit);
    state = result.state;
    actions.push(...result.actions);
  }
  return { state, actions };
}

describe('UT-TW-020 — opening Commit opens Git', () => {
  it('describes the same containers the manifest declares', () => {
    // The chrome cannot be read at runtime, so it is written down — and a written-down fact
    // rots. This is the check that makes moving a container in `package.json` and forgetting
    // `linked.ts` a failing test instead of a close command aimed at the wrong chrome.
    const declared = Object.values(manifest.contributes.viewsContainers)
      .flat().map((container) => container.id);
    for (const container of Object.values(HALF_CONTAINER)) {
      expect(declared).toContain(container);
    }
    for (const [half, container] of Object.entries(HALF_CONTAINER)) {
      // A view never shown (`when: false`) is in no half.
      expect(manifest.contributes.views[container].filter((view) => view.when !== 'false').map((view) => view.id).sort())
        .toEqual([...HALF_VIEWS[half]].sort());
    }
  });

  it('reveals Git when Commit appears', () => {
    expect(run([['gongjubao.changes', true]]).actions)
      .toEqual([{ kind: 'reveal', half: 'git' }]);
  });

  it('does not reveal Commit when Git appears', () => {
    // The control is the line above: the same machine does reveal, in the other direction.
    expect(run([['gongjubao.graph', true]]).actions).toEqual([]);
    expect(run([['gongjubao.repositories', true], ['gongjubao.graph', true]]).actions).toEqual([]);
  });

  it('reveals nothing with openGitWithCommit off', () => {
    expect(run([['gongjubao.changes', true]], EMPTY, false).actions).toEqual([]);
    expect(run([['gongjubao.graph', true]], EMPTY, false).actions).toEqual([]);
  });

  it('declares openGitWithCommit as a boolean, on by default, and offers it under Start here', () => {
    const setting = manifest.contributes.configuration
      .map((group) => group.properties['gongjubao.openGitWithCommit']).find(Boolean);
    expect(setting?.type).toBe('boolean');
    expect(setting?.default).toBe(true);
    expect(readFileSync(new URL('../src/views/first-run.ts', import.meta.url), 'utf8'))
      .toMatch(/START_HERE[^\n]*'openGitWithCommit'/);
  });

  it('does not bounce the reveal back', () => {
    // The reveal makes Git fire its own event, and that step must be silent. Git reveals
    // nothing, so this holds the one-direction rule as much as the guard.
    const { actions } = run([['gongjubao.changes', true], ['gongjubao.graph', true]]);
    expect(actions).toEqual([{ kind: 'reveal', half: 'git' }]);
  });

  it('treats a second view of the same half as no change', () => {
    const { actions } = run([
      ['gongjubao.changes', true],
      ['gongjubao.history', true],
    ]);
    expect(actions).toHaveLength(1);
  });

  it('does not close a half when only one of its views is collapsed', () => {
    // The case that would otherwise close the pair under the user: `gongjubao.graph` is
    // collapsed inside a Git panel that is still on screen, and reports itself invisible.
    const { actions } = run([
      ['gongjubao.changes', true],
      ['gongjubao.graph', true],
      ['gongjubao.repositories', true],
      ['gongjubao.graph', false],
    ]);
    expect(actions).toEqual([{ kind: 'reveal', half: 'git' }]);
  });

  it('leaves the other half alone when one goes away', () => {
    // **REQ-TW-020's closing clause is withdrawn, and this keeps it withdrawn.** It demanded
    // a `hide` here. Nothing distinguishes "the user selected another tab" from "this
    // container stopped being visible", so hiding on that signal means a collapsed Side Bar
    // closes the Git panel — and the log's webview is *disposed* when its panel closes,
    // because REQ-ARC-033 keeps no hidden context. Measured on tier 3: 26 passing / 13
    // failing with the hide, 11 / 0 without it, on the same two suites.
    const { actions } = run([
      ['gongjubao.changes', true],   // user opens Commit; we open Git
      ['gongjubao.graph', true],
      ['gongjubao.graph', false],    // user selects the Terminal tab
    ]);
    expect(actions).toEqual([{ kind: 'reveal', half: 'git' }]);
  });

  it('never closes a chrome that is not showing the other half', () => {
    // The case this guard exists for. `arrangeOnce` opens the Git panel at activation and the
    // user never opens Commit; closing the panel must not then close a Side Bar that is
    // showing the Explorer. Nothing is hidden, because there is nothing of ours to hide.
    const { actions } = run([
      ['gongjubao.repositories', true],
      ['gongjubao.graph', true],
      ['gongjubao.repositories', false],
      ['gongjubao.graph', false],
    ]);
    expect(actions.filter((action) => action.kind === 'hide')).toEqual([]);
  });

  it('closes nothing, whichever half goes away first', () => {
    // Both directions, because a cascade needs only one of them: the Side Bar closing takes
    // the panel, or the panel closing takes the Side Bar.
    // Both halves on screen with neither revealed by this extension: selecting a different
    // panel tab still takes the Commit half with it. A guard on "we opened it" does
    // nothing here, and this is the arrangement that matters.
    const started = run([
      ['gongjubao.changes', true],
      ['gongjubao.history', true],
      ['gongjubao.repositories', true],
      ['gongjubao.graph', true],
    ]).state;
    expect(run([['gongjubao.repositories', false], ['gongjubao.graph', false]], started).actions)
      .toEqual([]);
  });

  it('ignores views outside the pair', () => {
    // The Explorer's file tree is nobody's half and must not drag the pair around with it. Worktrees
    // is not outside any more: it is a view of the Git half since REQ-TW-031.
    expect(halfOf('workbench.explorer.fileView')).toBeUndefined();
    expect(run([['workbench.explorer.fileView', true]]).actions).toEqual([]);
    expect(halfOf('gongjubao.worktrees')).toBe('git');
  });

  it('UT-TW-022 — Repositories declares the smaller share of the Git panel', () => {
    // @covers REQ-TW-022
    // `initialSize` behaves like `flex` and — read out of the host's own schema — is honoured
    // only when the same extension owns both the view and its container. Both are ours, and
    // this is the assertion that keeps that true: a view moved to somebody else's container
    // would silently stop being sized, with only a warning in a log nobody reads.
    const container = 'gongjubao-git';
    const views = manifest.contributes.views[container];
    const sizes = Object.fromEntries(views.map((view) => [view.id, view.initialSize]));
    expect(sizes['gongjubao.repositories']).toBeGreaterThan(0);
    expect(sizes['gongjubao.graph']).toBeGreaterThan(sizes['gongjubao.repositories']);
    // The container is this extension's own, which is the host's condition for honouring it.
    expect(Object.values(manifest.contributes.viewsContainers)
      .flat().map((entry) => entry.id)).toContain(container);
  });

  it('names the commands that were read out of a running host', () => {
    expect(revealCommand('git')).toBe('workbench.view.extension.gongjubao-git');
    expect(revealCommand('commit')).toBe('workbench.view.extension.gongjubao-commit');
    expect(otherHalf('git')).toBe('commit');
    expect(isVisible(EMPTY, 'git')).toBe(false);
  });
});
