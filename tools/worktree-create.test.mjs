/**
 * UT-BRN-064 — the Create Worktree page's commands, from the form.
 *
 * Every command line asserted here was run on git 2.56 in a scratch repository shaped like the mockup:
 * the sparse three steps with `-b` and a start ref, `submodule update --init -- <path>` with the
 * submodule outside the cone, and a nested repository's `worktree add --track -b`.
 */

import { describe, it, expect } from 'vitest';
import {
  createPlan, branchSource, sparseSetArgs, nestedAddArgs, shown, folderTree, boxOf, toggleFolder, coneFolders, pageCommands, createTally, defaultPath,
  outcomeNote, createdNote, resultTally, browsedPath, isFromWorktreePage, formOf, pasted, retryCommands, sparseUnavailable, withAddresses,
} from '../src/core/branches/worktree-create.ts';
import { runCreate, runChange } from '../src/branches/worktree-create.ts';
import { failureReason, gitReason } from '../src/core/git/delimited.ts';
import { render } from './render.mjs';

const nested = [
  { path: 'lib/proto', kind: 'submodule', root: '/w/src/lib/proto', keep: true },
  { path: 'vendor/sdk', kind: 'plain', root: '/w/src/vendor/sdk', keep: true },
  { path: 'tools/gen', kind: 'plain', root: '/w/src/tools/gen', keep: true },
  { path: 'vendor/old-lib', kind: 'plain', root: '/w/src/vendor/old-lib', keep: false },
];
const form = { root: '/w/src', branch: 'feature/ASDF-001', from: 'main', path: '/w/src-feature-ASDF-001', folders: ['app/core', 'app/ui', 'docs'], nested };

/** @covers REQ-BRN-064, REQ-BRN-061 */
describe('UT-BRN-064 — the commands Create runs, from the form', () => {
  it('sparse: add without a checkout, the cone set, the checkout, then each nested repository kept', () => {
    const plan = createPlan(form, new Map([['vendor/sdk', 'tracking'], ['tools/gen', 'new']]));
    expect(plan.map((command) => shown(command, '/w/src', 'linux'))).toEqual([
      'git worktree add --no-checkout -b feature/ASDF-001 --end-of-options /w/src-feature-ASDF-001 main',
      'git -C /w/src-feature-ASDF-001 sparse-checkout set --cone --end-of-options app/core app/ui docs vendor/sdk tools/gen',
      'git -C /w/src-feature-ASDF-001 checkout',
      'git -C /w/src-feature-ASDF-001 submodule update --init -- lib/proto',
      'git -C /w/src/vendor/sdk worktree add --track -b feature/ASDF-001 --end-of-options /w/src-feature-ASDF-001/vendor/sdk origin/feature/ASDF-001',
      'git -C /w/src/tools/gen worktree add -b feature/ASDF-001 --end-of-options /w/src-feature-ASDF-001/tools/gen HEAD',
    ]);
    // The unchecked one is named nowhere (acceptance (3)).
    expect(plan.some((command) => command.args.join(' ').includes('old-lib'))).toBe(false);
  });

  // Measured: a later `sparse-checkout reapply` deletes an ignored nested worktree outside the
  // cone, its unsaved work with it; listed in the cone it is kept. A submodule stays out of the set.
  it('lists every nested repository kept in the cone set, says why, and never a submodule', () => {
    expect(sparseSetArgs(['docs'], nested)).toEqual(['sparse-checkout', 'set', '--cone', '--end-of-options', 'docs', 'vendor/sdk', 'tools/gen']);
    expect(sparseSetArgs(['vendor/sdk'], nested).filter((arg) => arg === 'vendor/sdk')).toHaveLength(1);
    const set = createPlan(form)[1];
    expect(render(set.note)).toMatch(/nested repositories are listed too, or a later sparse-checkout would delete them/);
    const alone = createPlan({ ...form, nested: nested.filter((each) => each.kind === 'submodule') })[1];
    expect(render(alone.note)).toBe('Only the checked folders and the files directly in app; top-level files come along');
    expect(render(createPlan({ ...form, folders: ['docs'], nested: [] })[1].note)).toBe('Only the checked folders; top-level files come along');
  });

  // Sparse needs git 2.35; before it `set --cone` took `--cone` as a pattern and dropped
  // the top-level files. Below 2.35 the page disables it and the runners refuse without running git.
  it('below git 2.35, or with no version, sparse is off with a sentence naming 2.35; from 2.35 it is on', () => {
    expect(render(sparseUnavailable({ major: 2, minor: 34, patch: 1 }))).toBe('Sparse checkout needs git 2.35 or later; this is git 2.34.1.');
    expect(render(sparseUnavailable({ major: 2, minor: 25, patch: 0 }))).toMatch(/needs git 2\.35 or later; this is git 2\.25\.0/);
    expect(render(sparseUnavailable(null))).toMatch(/needs git 2\.35 or later/);
    for (const version of [{ major: 2, minor: 35, patch: 0 }, { major: 2, minor: 56, patch: 0 }, { major: 3, minor: 0, patch: 0 }]) {
      expect(sparseUnavailable(version)).toBeNull();
    }
  });

  const fakeGit = (version) => {
    const ran = [];
    return {
      ran,
      read: [],
      async textOrNull(args) { this.read.push(args); return args[0] === '--version' ? `git version ${version}\n` : null; },
      run: async (args, options) => { ran.push([options.cwd, ...args]); return { exitCode: 0, stdout: '', stderr: '' }; },
    };
  };
  const change = { root: '/w/src', path: '/w/src-x', branch: 'x', sparse: true, before: ['app', 'docs'], folders: ['docs'], nested: [], present: [] };

  it('the runners refuse sparse below git 2.35 and run no git command; 2.35 runs the one `set --cone`', async () => {
    for (const version of ['2.25.1', '2.34.1']) {
      const git = fakeGit(version);
      const outcomes = await runCreate(git, form);
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0].ok).toBe(false);
      expect(outcomes[0].reason).toMatch(/needs git 2\.35 or later/);
      expect(await runChange(git, change)).toEqual({ refused: [expect.stringMatching(/needs git 2\.35 or later/)] });
      expect(git.ran).toEqual([]);
      // The version is the only thing read: no other git call comes before the gate.
      expect(git.read).toEqual([['--version'], ['--version']]);
    }
    // The control: a full checkout is not gated, and 2.35 runs the plan with its single cone set.
    const old = fakeGit('2.34.1');
    expect((await runCreate(old, { ...form, folders: null, nested: [] }))[0].ok).toBe(true);
    const git = fakeGit('2.35.0');
    await runCreate(git, { ...form, nested: [] });
    expect(git.ran.filter((argv) => argv.includes('sparse-checkout'))).toEqual([
      ['/w/src-feature-ASDF-001', 'sparse-checkout', 'set', '--cone', '--end-of-options', 'app/core', 'app/ui', 'docs'],
    ]);
  });

  // A step on the worktree that fails stops the rest, so the banner names it and every step after it.
  it('names what to run again: the failed commands, and after a failed worktree step every step that did not run', () => {
    const plan = createPlan(form);
    const outcome = (command, ok) => ({ args: command.args, cwd: command.cwd, ok, ...(command.nested ? { nested: command.nested } : {}) });
    const stopped = [outcome(plan[0], true), outcome(plan[1], false)];
    expect(retryCommands(plan, stopped).map((command) => shown(command, '/w/src', 'linux'))).toEqual(plan.slice(1).map((command) => shown(command, '/w/src', 'linux')));
    // A nested repository that fails does not stop the others: only it is named.
    const nestedFailed = plan.map((command, index) => outcome(command, index !== 4));
    expect(retryCommands(plan, nestedFailed)).toEqual([plan[4]].map(({ cwd, args }) => ({ cwd, args })));
    expect(retryCommands(plan, plan.map((command) => outcome(command, true)))).toEqual([]);
    // The step that writes the address of a submodule, before the clone; neither of them when the address is refused.
    const clone = plan.findIndex((command) => command.args[0] === 'submodule');
    const path = plan[clone].nested;
    const lines = (addresses) => withAddresses(plan, new Map(addresses)).map((command) => shown(command, '/w/src', 'linux'));
    expect(lines([])).toEqual(plan.map((command) => shown(command, '/w/src', 'linux')));
    expect(lines([[path, { name: 'n', address: 'https://user:secret@h.example/r' }]])[clone]).toMatch(/ config -- submodule\.n\.url '?https:\/\/user:\*\*\*@h\.example\/r'?$/);
    expect(lines([[path, { name: 'n', address: 'a' }]]).length).toBe(plan.length + 1);
    // A paste of the hidden form would write `***` into the configuration.
    const copied = (address) => pasted(withAddresses(plan, new Map([[path, { name: 'n', address }]]))[clone], '/w/src');
    expect(copied('https://user:secret@h.example/r')).toEqual({ hidden: 'https://user:***@h.example/r' });
    expect(copied('https://h.example/r')).toHaveProperty('line');
    expect(lines([[path, null]]).length).toBe(plan.length - 1);
    // A paste of a command that a check stopped would go around the check.
    expect(retryCommands(plan, plan.map((command) => (command.nested ? { ...outcome(command, false), notStarted: true } : outcome(command, true))))).toEqual([]);
  });

  it('full checkout runs no sparse step (acceptance (4)); an existing branch is checked out, not made', () => {
    const plan = createPlan({ ...form, folders: null, from: undefined, branch: 'release/2' });
    expect(plan[0].args).toEqual(['worktree', 'add', '--end-of-options', '/w/src-feature-ASDF-001', 'release/2']);
    expect(plan.some((command) => command.args.includes('sparse-checkout') || command.args[0] === 'checkout')).toBe(false);
    expect(render(plan[0].note)).toBe('The worktree on release/2, everything checked out');
  });

  // A branch the nested repository's own checkout has is refused by git
  // ("'main' is already used by worktree at …", rc 128, measured), so that worktree is detached at its commit.
  it('takes a nested repository\'s branch: local, then tracking, then new; detached when its own checkout has it', () => {
    expect(branchSource({ local: true, checkedOut: false, remote: true })).toBe('local');
    expect(branchSource({ local: true, checkedOut: true, remote: true })).toBe('detached');
    expect(branchSource({ local: false, checkedOut: false, remote: true })).toBe('tracking');
    expect(branchSource({ local: false, checkedOut: false, remote: false })).toBe('new');
    expect(nestedAddArgs('/n/x', 'main', 'local')).toEqual(['worktree', 'add', '--end-of-options', '/n/x', 'main']);
    expect(nestedAddArgs('/n/x', 'main', 'detached')).toEqual(['worktree', 'add', '--detach', '--end-of-options', '/n/x', 'main']);
    const plan = createPlan(form, new Map([['vendor/sdk', 'detached']]));
    expect(render(plan.find((command) => command.nested === 'vendor/sdk').note))
      .toBe('vendor/sdk, a worktree of the nested repository: its feature/ASDF-001 is checked out in its own folder, so detached at that commit');
    const notes = (source) => render(createPlan(form, new Map([['vendor/sdk', source]])).find((command) => command.nested === 'vendor/sdk').note);
    expect(notes('local')).toBe('vendor/sdk, a worktree of the nested repository: its own branch feature/ASDF-001');
    expect(notes('tracking')).toBe('vendor/sdk, a worktree of the nested repository: origin/feature/ASDF-001 exists, so a branch tracking it');
    expect(notes('new')).toBe('vendor/sdk, a worktree of the nested repository: no feature/ASDF-001 there or on origin, so new from its HEAD');
    // A new branch under Full checkout: made from its start ref, everything checked out.
    expect(render(createPlan({ ...form, folders: null })[0].note)).toBe('The worktree on a new branch from main, everything checked out');
    // An existing branch, sparse: checked out without a checkout first.
    expect(render(createPlan({ ...form, from: undefined })[0].note)).toBe('The worktree on feature/ASDF-001, nothing checked out yet');
  });

  it('quotes an argument the shell would split, and keeps it whole', () => {
    expect(shown({ cwd: '/w/a b', args: ['checkout'] }, '/w/src', 'linux')).toBe("git -C '/w/a b' checkout");
    expect(shown({ cwd: '/w/src', args: ['x', "it's"] }, '/w/src', 'linux')).toBe("git x 'it'\\''s'");
  });

  // The page (REQ-BRN-064, mockup (b)): the tree, its boxes, Space on a folder, the code box and the tally.
  const folders = ['app', 'app/core', 'app/ui', 'app/legacy', 'docs', 'docs/guide', 'lib', 'tests', 'vendor', 'vendor/sdk', 'vendor/sdk/src'];
  const tree = folderTree(folders, nested);
  const walk = (nodes) => nodes.flatMap((node) => [node, ...walk(node.children)]);
  const box = (checked, unkept = []) => Object.fromEntries(walk(tree).map((node) => [node.path, boxOf(node, new Set(checked), new Set(unkept))]));

  it('draws the mockup\'s tree: two levels, nested repositories in place and never folders, tools/ made for tools/gen', () => {
    expect(walk(tree).map((node) => `${node.path}${node.nested ? ` (${node.nested})` : ''}`)).toEqual([
      'app', 'app/core', 'app/legacy', 'app/ui', 'docs', 'docs/guide', 'lib', 'lib/proto (submodule)', 'tests',
      'tools', 'tools/gen (plain)', 'vendor', 'vendor/old-lib (plain)', 'vendor/sdk (plain)',
    ]);
  });

  it('marks app partial, docs on, lib and tools on the way, vendor partial with old-lib off (acceptance (2))', () => {
    expect(box(['app/core', 'app/ui', 'docs'], ['vendor/old-lib'])).toEqual({
      app: 'part', 'app/core': 'on', 'app/legacy': 'off', 'app/ui': 'on', docs: 'on', 'docs/guide': 'on',
      lib: 'implied', 'lib/proto': 'on', tests: 'off', tools: 'implied', 'tools/gen': 'on',
      vendor: 'part', 'vendor/old-lib': 'off', 'vendor/sdk': 'on',
    });
  });

  it('checks a folder with its subtree, unchecks a child of a checked parent leaving its siblings, and folds the cone', () => {
    let checked = toggleFolder(tree, new Set(['app/core']), 'app');
    expect([...checked]).toEqual(['app']);
    checked = toggleFolder(tree, checked, 'app/legacy');
    expect([...checked].sort()).toEqual(['app/core', 'app/ui']);
    checked = toggleFolder(tree, checked, 'app/ui');
    expect([...checked]).toEqual(['app/core']);
    expect(coneFolders(new Set(['app', 'app/core', 'docs']))).toEqual(['app', 'docs']);
    // A path the tree does not have changes nothing.
    expect([...toggleFolder(tree, new Set(['docs']), 'nowhere/else')]).toEqual(['docs']);
  });

  it('puts a nested repository at the top level in its own row, beside the folders', () => {
    const top = folderTree(['app', 'app/core'], [{ path: 'proto', kind: 'submodule', root: '/w/src/proto', keep: true }]);
    expect(top).toEqual([{ path: 'app', children: [{ path: 'app/core', children: [] }] }, { path: 'proto', children: [], nested: 'submodule' }]);
  });

  // The host builds the form from the page's state: a webview is not trusted to send only folders the tree has.
  it('builds the form from the page: the branch it names, only the tree\'s own folders, and the nested repositories kept', () => {
    const state = {
      existing: false, branch: 'main', newBranch: ' feature/ASDF-001 ', from: 'main', path: ' /w/src-feature-ASDF-001 ', sparse: true,
      checked: ['app', 'app/core', 'docs', 'nowhere', 'vendor/sdk', 'lib/proto'], unkept: ['vendor/old-lib'],
    };
    const made = formOf(state, '/w/src', tree, nested);
    // A new branch starts from the page's ref; a checked parent stands for its child; a folder the tree has not and
    // a nested repository's row are never folders of the cone.
    expect(made).toEqual({ root: '/w/src', branch: 'feature/ASDF-001', from: 'main', path: '/w/src-feature-ASDF-001', folders: ['app', 'docs'], nested });
    // An existing branch is checked out, not made: no start ref. Full checkout has no folders and still leaves an
    // unchecked nested repository out (acceptance (3), under either choice).
    const full = formOf({ ...state, existing: true, sparse: false, unkept: ['vendor/old-lib', 'tools/gen'] }, '/w/src', tree, nested);
    expect(full).toEqual({ root: '/w/src', branch: 'main', path: '/w/src-feature-ASDF-001', folders: null, nested: nested.map((each) => ({ ...each, keep: !['vendor/old-lib', 'tools/gen'].includes(each.path) })) });
    expect('from' in full).toBe(false);
  });

  it('takes the page\'s state only with every field of its type', () => {
    const state = { existing: true, branch: 'main', newBranch: '', from: 'main', path: '/w/x', sparse: true, checked: ['app'], unkept: [] };
    expect(isFromWorktreePage({ kind: 'state', nonce: 'n', state })).toBe(true);
    for (const kind of ['create', 'cancel', 'copy', 'remove', 'open']) expect(isFromWorktreePage({ kind, nonce: 'n' }), kind).toBe(true);
    for (const bad of [
      null, 'state', { kind: 'create' }, { kind: 'create', nonce: 1 }, { kind: 'state', nonce: 'n' }, { kind: 'state', nonce: 'n', state: null },
      ...['existing', 'sparse'].map((key) => ({ kind: 'state', nonce: 'n', state: { ...state, [key]: 'yes' } })),
      ...['branch', 'newBranch', 'from', 'path'].map((key) => ({ kind: 'state', nonce: 'n', state: { ...state, [key]: 7 } })),
      ...['checked', 'unkept'].map((key) => ({ kind: 'state', nonce: 'n', state: { ...state, [key]: 'app' } })),
      { kind: 'state', nonce: 'n', state: { ...state, checked: ['app', 3] } },
    ]) expect(isFromWorktreePage(bad), JSON.stringify(bad)).toBe(false);
  });

  it('numbers the code box\'s comments, names a nested repository left out, and counts in the tally', () => {
    const lines = pageCommands(createPlan(form, new Map([['vendor/sdk', 'tracking'], ['tools/gen', 'new']])), form, 'linux');
    expect(lines.map((line) => render(line.comment))).toEqual([
      '1. The worktree on a new branch from main, nothing checked out yet',
      // Cone mode also takes the files directly in each parent of a listed folder.
      '2. Only the checked folders and the files directly in app, vendor, and tools; top-level files come along. The nested repositories are listed too, or a later sparse-checkout would delete them',
      '3. Now check out what the sparse set keeps',
      '4. lib/proto, the submodule: the commit the worktree records, cloned from its URL',
      '5. vendor/sdk, a worktree of the nested repository: origin/feature/ASDF-001 exists, so a branch tracking it',
      '6. tools/gen, a worktree of the nested repository: no feature/ASDF-001 there or on origin, so new from its HEAD',
      'vendor/old-lib is unchecked: not created',
    ]);
    expect(lines[1].words).toEqual(['git', '-C', '/w/src-feature-ASDF-001', 'sparse-checkout', 'set', '--cone', '--end-of-options', 'app/core', 'app/ui', 'docs', 'vendor/sdk', 'tools/gen']);
    expect(lines.at(-1).words).toEqual([]);
    expect(render(createTally(form))).toBe('3 folders · 1 submodule, 2 nested repositories');
    expect(render(createTally({ ...form, folders: null, nested: nested.slice(0, 2) }))).toBe('Full checkout · 1 submodule, 1 nested repository');
    expect(defaultPath('/w/src', 'feature/ASDF-001')).toBe('/w/src-feature-ASDF-001');
  });

  it('counts only what there is, in the singular for one, and says what each repository got', () => {
    expect(render(createTally({ ...form, folders: ['docs'], nested: nested.slice(1, 2) }))).toBe('1 folder · 1 nested repository');
    expect(render(createTally({ ...form, nested: nested.slice(0, 1) }))).toBe('3 folders · 1 submodule');
    expect(render(createTally({ ...form, folders: null, nested: [] }))).toBe('Full checkout');
    expect(render(resultTally(1, true))).toBe('Created, with 1 failure');
    expect(render(resultTally(2, true))).toBe('Created, with 2 failures');
    expect(render(resultTally(0, true))).toBe('Created');
    expect(render(resultTally(1, false))).toBe('Not created');
    expect(render(createdNote({ ...form, folders: ['docs'] }))).toBe('New branch feature/ASDF-001 from main; 1 folder checked out');
    expect(render(createdNote({ ...form, from: undefined, folders: null }))).toBe('Branch feature/ASDF-001; everything checked out');
    expect(render(outcomeNote('feature/x', 'new', '3f2a9c1'))).toBe('Branch feature/x created from its HEAD (3f2a9c1)');
    expect(render(outcomeNote('feature/x', 'tracking', '3f2a9c1'))).toBe('Branch feature/x created, tracking origin/feature/x (3f2a9c1)');
    expect(render(outcomeNote('feature/x', 'local', '3f2a9c1'))).toBe('On its own branch feature/x (3f2a9c1)');
    expect(render(outcomeNote('feature/x', 'detached', '3f2a9c1'))).toBe('Detached at 3f2a9c1: its feature/x is checked out in its own folder');
    expect(render(outcomeNote('feature/x', 'submodule', '3f2a9c1'))).toBe('Cloned at 3f2a9c1, the commit the worktree records');
  });

  // Browse… picks the folder the worktree goes in; the page keeps the <name>-<branch> it would have made.
  it('puts a browsed folder\'s worktree inside it, named as the default path is, and takes the page\'s Browse and console', () => {
    expect(browsedPath('/x/wts', '/w/src', 'feature/ASDF-001')).toBe('/x/wts/src-feature-ASDF-001');
    expect(browsedPath('/x/wts/', '/w/src', '')).toBe('/x/wts/src');
    expect(isFromWorktreePage({ kind: 'browse', nonce: 'n' })).toBe(true);
    expect(isFromWorktreePage({ kind: 'console', nonce: 'n', name: 'tools/gen' })).toBe(true);
    expect(isFromWorktreePage({ kind: 'console', nonce: 'n' })).toBe(false);
    expect(isFromWorktreePage({ kind: 'shell', nonce: 'n' })).toBe(false);
  });

  // A failed row named git's last line, which for a submodule is the retry's "a second time, aborting".
  it('names the cause of a failure, git\'s first fatal or error line, not the last thing it printed', () => {
    // A worktree's `submodule update --init -- lib/proto` with the URL gone (measured, git 2.56).
    const stderr = [
      "fatal: repository '/w/proto' does not exist",
      "fatal: clone of '/w/proto' into submodule path '/w/src-x/lib/proto' failed",
      "Failed to clone 'lib/proto'. Retry scheduled",
      "fatal: repository '/w/proto' does not exist",
      "fatal: clone of '/w/proto' into submodule path '/w/src-x/lib/proto' failed",
      "Failed to clone 'lib/proto' a second time, aborting", '',
    ].join('\n');
    // Without git's `fatal: ` or `error: `, which the message's "Could not …:" already says.
    expect(failureReason({ stderr, exitCode: 1 })).toBe("repository '/w/proto' does not exist");
    // A checkout refused over local changes: the error and the files it lists, not "Aborting".
    expect(failureReason({ stderr: 'error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\n\tb/c.txt\nPlease commit your changes or stash them before you switch branches.\nAborting\n', exitCode: 1 }))
      .toBe('Your local changes to the following files would be overwritten by checkout: a.txt, b/c.txt');
    // Five of them at most, then "…".
    const many = ['error: The following untracked working tree files would be overwritten by checkout:', ...'abcdefg'.split('').map((name) => `\t${name}`), 'Aborting'].join('\n');
    expect(failureReason({ stderr: many, exitCode: 1 })).toBe('The following untracked working tree files would be overwritten by checkout: a, b, c, d, e, …');
    // The controls: with no such line the last one, as before, and with nothing the exit code.
    expect(failureReason({ stderr: 'hook says no\n', exitCode: 1 })).toBe('hook says no');
    expect(failureReason({ stderr: '', exitCode: 128 })).toBe('git exited 128');
    // A hook's or a remote's line is not git's.
    expect(failureReason({ stderr: 'remote: error: policy\nhook: fatal: x\nlast\n', exitCode: 1 })).toBe('last');
  });

  it('gives the reason without the periods and spaces at its end, also when a server writes a long run of them', () => {
    expect(gitReason({ stderr: 'fatal: no such ref. . \n', exitCode: 128 })).toBe('no such ref');
    expect(gitReason({ stderr: 'fatal: a. b.. c\n', exitCode: 128 })).toBe('a. b.. c');
    // One read of the text for each period would be 20 000 000 000 steps: the test then ends at its time limit.
    const run = '.'.repeat(200_000);
    expect(gitReason({ stderr: `fatal: ${run}x${run}\n`, exitCode: 128 }) === `${run}x`).toBe(true);
  });
});
