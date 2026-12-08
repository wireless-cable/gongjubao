/**
 * UT-RWR-005 — Modify Commit… (DESIGN.md §11.8): git's plan with its first row turned to
 * `edit`, the paths Amend sets aside, the words, the guard's flags and the menu's place.
 */
import { describe, it, expect } from 'vitest';
import { render } from './render.mjs';
import * as modify from '../src/core/rewrite/modify.ts';
import { dropRangeArgs } from '../src/core/rewrite/drop.ts';

const { editFirst, unstagedPaths, unstagedPrompt, modifyDone, modifyRoot, nothingStaged } = modify;
import { parseTodo, buildTodo } from '../src/core/rewrite/todo.ts';
import { mayRewrite, REWRITE_ACTIONS } from '../src/core/rewrite/guard.ts';
import { COMMIT_MENU } from '../src/core/log/commit-menu.ts';

const B = 'b53a923f0af2776877eaa29323eb14e1b540637d';

/** @covers REQ-RWR-005 */
describe('UT-RWR-005 — Modify Commit, its plan, its words and its guard', () => {
  it('turns only the commit\'s own first row to edit, and refuses a plan that does not begin with it', () => {
    const rows = parseTodo('pick b53a923 B\npick 6d31aa8 C\n').rows;
    expect(buildTodo(editFirst(rows, B))).toBe('edit b53a923 B\npick 6d31aa8 C\n');
    expect(editFirst(rows, '6d31aa8c9a957b65c2d660633a90b43d44a65ad5')).toBeNull();
    expect(editFirst([], B)).toBeNull();
    expect(editFirst(parseTodo('drop b53a923 B\n').rows, B)).toBeNull();
  });

  it('sets aside what is changed but not staged, and what is untracked; not what is only staged', () => {
    const status = ['M  staged.txt', ' M worktree.txt', 'MM both.txt', '?? new.txt', 'R  new-name.txt', 'old-name.txt', 'A  added.txt', ''].join('\0');
    expect(unstagedPaths(status)).toEqual(['worktree.txt', 'both.txt', 'new.txt']);
    expect(unstagedPaths('')).toEqual([]);
  });

  it('words the modals and the notification as the mockup does', () => {
    const two = unstagedPrompt(['src/parser.ts', 'README.md'], 2);
    expect(render(two.text)).toBe('2 files have changes that are not staged: src/parser.ts and README.md.');
    expect(render(two.detail)).toBe('They are not part of the amended commit. GongJuBao sets them aside while the 2 later commits are replayed, then puts them back as uncommitted changes.');
    expect(render(unstagedPrompt(['a', 'b', 'c', 'd', 'e'], 1).text)).toBe('5 files have changes that are not staged: a, b, c and 2 more.');
    expect(render(unstagedPrompt(['a.txt'], 0).text)).toBe('1 file has changes that are not staged: a.txt.');
    expect(render(modifyDone('d7184cd0', 2, false))).toBe('Modified d7184cd0 and replayed 2 later commits.');
    expect(render(modifyDone('d7184cd0', 0, false))).toBe('Modified d7184cd0.');
    expect(render(modifyDone('d7184cd0', 1, true))).toBe('Dropped d7184cd0 and replayed 1 later commit.');
    expect(render(nothingStaged('d7184cd0'))).toBe('Nothing is staged. Drop d7184cd0 instead?');
    expect(render(modifyRoot())).toBe('Modify Commit cannot change the first commit in the repository, which has no parent to go back to.');
  });

  it('goes through the one guard with Drop\'s flags, refuses a merge commit, and never leaves a dirty tree to git\'s autostash', () => {
    const { modify, drop } = REWRITE_ACTIONS;
    // `rebase.autoStash` never waives the dirty tree; Stash and Continue is offered.
    expect({ ...modify, title: drop.title, refusesMerges: undefined }).toEqual({ ...drop, refusesMerges: undefined });
    expect(modify.refusesMerges).toBe(true);
    const dirty = { abbreviated: 'd7184cd0', branch: 'work', parents: 1, onCurrentBranch: true, pushed: false, protectedPatterns: ['main'], operation: 'none', dirty: true, mergesAbove: 0 };
    expect(mayRewrite(modify, dirty)).toMatchObject({ allowed: false, remedy: 'stash' });
    const context = { abbreviated: 'd7184cd0', branch: 'work', parents: 2, onCurrentBranch: true, pushed: false, protectedPatterns: ['main'], operation: 'none', dirty: false, mergesAbove: 0 };
    expect(render(mayRewrite(modify, context).reason)).toBe('Commit d7184cd0 has 2 parents');
    expect(render(mayRewrite(modify, { ...context, parents: 1, operation: 'rebase' }).reason)).toBe('Cannot Modify Commit during rebase');
  });

  it('turns off what git config could add to the plan or the run: autosquash, autostash, update-refs', () => {
    expect(modify.modifyRebaseArgs('p', true)).toEqual(['rebase', '-i', '--no-autosquash', '--no-autostash', '--no-update-refs', '--end-of-options', 'p']);
    expect(modify.modifyRebaseArgs('p', false)).toEqual(['rebase', '-i', '--no-autosquash', '--no-autostash', '--end-of-options', 'p']);
    expect(dropRangeArgs({ oldest: 'b', newest: 'd' }, true)).toEqual(['rebase', '--no-autostash', '--no-update-refs', '--onto', 'b^', '--end-of-options', 'd']);
    // The second line: a plan with any later row but a plain pick is not run.
    expect(editFirst(parseTodo('pick b53a923 B\nfixup 6d31aa8 fixup! B\n').rows, B)).toBeNull();
    expect(editFirst(parseTodo('pick b53a923 B\npick 6d31aa8 C\npick 7e01aa9 D\n').rows, B)).not.toBeNull();
  });

  it('keeps the author date with @, whatever its year', () => {
    expect(modify.amendCommitArgs('Ann Author', 'ann@x.org', '99999999 +0530', false))
      .toEqual(['commit', '--quiet', '--cleanup=whitespace', '-F', '-', '--author=Ann Author <ann@x.org>', '--date=@99999999 +0530']);
    expect(modify.amendCommitArgs('A', 'a@x', '4200000000 -0800', true).slice(-2)).toEqual(['--date=@4200000000 -0800', '--signoff']);
  });

  it('leaves a submodule\'s own changes out of the leftovers, which git commits and replays over', () => {
    const status = [' M sub', ' T other', ' M a.txt', '?? u.txt', 'R  n.txt', 'o.txt', 'M  staged.txt', ''].join('\0');
    expect(modify.amendLeftovers(status, ['sub', 'other'])).toEqual({ loose: ['a.txt', 'u.txt'], submodules: ['other'] });
    // The control: without the submodules known, both are loose.
    expect(modify.amendLeftovers(status, [])).toEqual({ loose: ['sub', 'other', 'a.txt', 'u.txt'], submodules: [] });
  });

  it('leaves a removed submodule directory and an untracked repository out as well, which nothing would set aside', () => {
    // ` D sub`, its directory removed: commit and replay end with the same ` D`. A
    // typechange still refuses. `?? later/`, the submodule of a later commit (the Modify is of an older one): a
    // stash leaves it and made an empty entry, after asking.
    const status = [' D sub', ' T other', '?? later/', '?? u.txt', ''].join('\0');
    expect(modify.amendLeftovers(status, ['sub', 'other'])).toEqual({ loose: ['u.txt'], submodules: ['other'] });
    expect(modify.amendLeftovers(['?? later/', ''].join('\0'), [])).toEqual({ loose: [], submodules: [] });
  });

  it('names the submodules among the leftovers, which a stash cannot hold', () => {
    const stage = ['100644 0123456789abcdef0123456789abcdef01234567 0\ta.txt', '160000 89abcdef0123456789abcdef0123456789abcdef 0\tlib/sub', ''].join('\0');
    expect(modify.submodulePaths(stage)).toEqual(['lib/sub']);
    expect(render(modify.submoduleLeftover(['lib/sub']))).toMatch(/^Amend was not run: lib\/sub is a submodule with changes/);
    expect(render(modify.modifyWaits('d7184cd0'))).toBe('A Modify of d7184cd0 waits for Amend: Amend in the commit message view runs it, and Abort in Changes undoes it.');
    // No menu ellipsis in prose.
    expect(modify.MODIFY_TITLE).toBe('Modify Commit');
  });

  it('sits in the Log\'s Rewrite group right after Edit Commit Message…', () => {
    const ids = COMMIT_MENU.map((item) => item.id);
    expect(ids.indexOf('gongjubao.modifyCommit')).toBe(ids.indexOf('gongjubao.editCommitMessage') + 1);
    expect(COMMIT_MENU.find((item) => item.id === 'gongjubao.modifyCommit')).toMatchObject({ group: 'Rewrite', selection: 'one', rewrites: true, refusesMerges: true });
  });
  it('hides Commit\'s caret while modifying: a hidden part of the message view stays hidden whatever its display', async () => {
    const { readFileSync } = await import('node:fs');
    const css = readFileSync(new URL('../src/webview/message.css', import.meta.url), 'utf8');
    expect(css).toMatch(/^\.msg \[hidden\] \{ display: none !important; \}$/m);
    // The trap it closes: the caret is a split button's button, which the view draws inline-flex.
    expect(css).toMatch(/\.msg \.split > button \{[^}]*display: inline-flex/);
  });
});
