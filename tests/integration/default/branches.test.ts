import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { api, reset, git, hideBranches } from '../support/harness';
import { branchListArgs, parseBranchRefs } from '../../../src/core/branches/popup';
import { tagListArgs, parseTags } from '../../../src/core/branches/manage';
import { mergedProbeArgs } from '../../../src/core/branches/remove';

/**
 * The branches popup, as far as tier 2 can reach it.
 *
 * @covers REQ-BRN-001
 *
 * The popup is a `QuickPick`, which the test host will open and never answer — so what is
 * asserted here is that it opens against a real repository with branches, tags and a
 * remote without throwing, and that reading the refs does not disturb anything. Its
 * contents, its sections and its per-branch actions are tier-3 work; the section maths,
 * the parser and the enablement are unit-tested against captured git output.
 */
describe('IT-BRN-001 — the branches popup opens', function () {
  this.timeout(30_000);
  before(hideBranches);

  beforeEach(async () => {
    await reset();
    for (const branch of ['feature/a', 'feature/b', 'hotfix']) {
      if (!git('branch', '--list', branch).trim()) git('branch', branch);
    }
    if (!git('tag', '--list', 'v1.0').trim()) git('tag', 'v1.0');
    const { repositories } = await api();
    await repositories.rescan();
  });

  afterEach(() => {
    for (const branch of ['feature/a', 'feature/b', 'hotfix']) {
      if (git('branch', '--list', branch).trim()) git('branch', '-D', branch);
    }
    if (git('tag', '--list', 'v1.0').trim()) git('tag', '-d', 'v1.0');
  });

  it('has the shape the popup is meant to show', () => {
    // The control: three local branches beside `main`, a tag, and a remote-tracking ref.
    const refs = git('for-each-ref', '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags');
    assert.match(refs, /refs\/heads\/feature\/a/);
    assert.match(refs, /refs\/tags\/v1\.0/);
    assert.match(refs, /refs\/remotes\/origin\/main/);
  });

  it('opens without disturbing the repository', async () => {
    const head = git('rev-parse', 'HEAD').trim();
    const status = git('status', '--porcelain');

    void vscode.commands.executeCommand('gongjubao.showBranches');
    await new Promise((resolve) => setImmediate(resolve));

    // Listing refs is a read. Nothing about opening a picker may change anything.
    assert.equal(git('rev-parse', 'HEAD').trim(), head);
    assert.equal(git('status', '--porcelain'), status);
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');

    await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
  });

  it('switches to a branch listed after the first, by the name git gave it', async () => {
    // `for-each-ref` prints a newline after each record's NUL, so without the fix
    // every name after the first came out as `\nname`, and `git checkout "\nfeature/b"` is
    // "pathspec did not match". The first ref listed is `feature/a`; `feature/b` is second.
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.createQuickPick;
    let offered: string[] = [];
    window.createQuickPick = () => {
      const listeners: { accept?: () => void; hide?: () => void } = {};
      const none = { dispose: () => undefined };
      const picker = {
        items: [] as readonly { label: string; ref?: string }[], selectedItems: [] as readonly unknown[],
        title: '', placeholder: '',
        onDidChangeValue: () => none,
        onDidAccept: (listener: () => void) => { listeners.accept = listener; return none; },
        onDidHide: (listener: () => void) => { listeners.hide = listener; return none; },
        show: () => {
          offered = picker.items.map((item) => item.label);
          picker.selectedItems = picker.items.filter((item) => item.ref?.trim() === 'feature/b');
          listeners.accept?.();
        },
        hide: () => listeners.hide?.(),
        dispose: () => undefined,
      };
      return picker;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.switchBranch');
    } finally {
      window.createQuickPick = saved;
    }
    // The control: it was offered, after the first (on the old parser as `\nfeature/b`).
    assert.ok(offered.findIndex((label) => label.trim() === 'feature/b') > 0, `offered ${JSON.stringify(offered)}`);
    assert.equal(git('branch', '--show-current').trim(), 'feature/b');
    git('checkout', '-q', 'main');
  });
});

/**
 * Three argument lists the branch surfaces build and hand to git, run against git.
 *
 * @covers REQ-BRN-001, REQ-BRN-030, REQ-BRN-040
 *
 * **All three are rejected**, found by a sweep of every `src/core/**`
 * argv builder. Each was asserted only by its contents in tier 1 — and, in two cases, the
 * tier-1 assertion named the rejected flag as the expected answer. The tier-2 test above
 * looked like the cover for this and is not: it runs *its own* `for-each-ref`, not the
 * extension's, so it passes against a popup that lists nothing.
 *
 * Every failure here is **silent in the product**. `GitExecutor.records` and
 * `GitExecutor.text` return an empty result on a non-zero exit rather than throwing, and
 * none of the three call sites reads `exitCode` — so the popup, the tag list and the
 * unmerged-branch warning all behave as though git had answered "nothing".
 *
 * These assertions are written the way round they are so the suite stays honest while the
 * defects stand. **Each names the spelling that works**; when the source is fixed, invert
 * the throwing half rather than rediscovering the fix.
 */
describe('IT-BRN-030 — the branch argument lists, against real git', function () {
  this.timeout(30_000);
  before(hideBranches);

  beforeEach(async () => {
    await reset();
    if (!git('branch', '--list', 'unmerged-probe').trim()) git('branch', 'unmerged-probe');
    if (!git('tag', '--list', 'v9.9').trim()) git('tag', '-a', 'v9.9', '-m', 'annotated');
  });

  afterEach(() => {
    if (git('branch', '--list', 'unmerged-probe').trim()) git('branch', '-D', 'unmerged-probe');
    if (git('tag', '--list', 'v9.9').trim()) git('tag', '-d', 'v9.9');
  });

  it('lists branches — `for-each-ref` has no `-z`, so the NUL comes from the format', () => {
    // Was a pinned defect: the argument list carried `-z`, which `git for-each-ref`
    // rejects with `error: unknown switch 'z'`, exit 129 — and `GitExecutor.records`
    // returns an empty list on a non-zero exit, so the branches popup listed nothing for
    // four packages. Fixed by putting `%00` in the format instead. This assertion is the
    // inverse of the one that pinned it.
    const refs = parseBranchRefs(
      git(...branchListArgs()).split('\0').map((record) => record.replace(/^\n/, '')).filter(Boolean),
    );
    assert.ok(refs.some((ref) => ref.name === 'main'), 'the branches are there to be listed');
    assert.ok(refs.some((ref) => ref.ref.startsWith('refs/tags/')), 'and the tags');
    // Why `-z` was reached for, and what a fix has to solve: with newline records, a ref
    // name containing a newline would split one record into two. `git check-ref-format`
    // forbids that, so newline records are safe here — but a fix should say so rather
    // than leave the reader wondering.
    assert.ok(!refs.some((ref) => ref.name.includes('\n')));
  });

  it('lists tags, which carried the same `-z` and reported "no tags" on a git failure', () => {
    const tags = parseTags(
      git(...tagListArgs()).split('\0'),
    );
    assert.ok(tags.some((tag) => tag.name === 'v9.9'), 'the annotated tag is listed');
  });

  it('probes merged branches with the commit attached to the flag', () => {
    // `mergedProbeArgs` (Delete Merged and Gone Branches); the old `--no-merged` probe it replaced. Same family as
    // `containedRefsArgs`: an option that takes the next token, given a flag instead.
    // Was a pinned defect: `--no-merged` takes the *next token* as its commit, so a
    // detached `--no-merged` swallowed the `--format` and git answered
    // `fatal: malformed object name`, exit 128. `git.text` returns '' on a non-zero exit,
    // so every branch looked merged and REQ-BRN-030's warning never fired. The commit is
    // attached to the flag now.
    assert.doesNotThrow(() => git(...mergedProbeArgs('main')));
    assert.match(git(...mergedProbeArgs('main')), /^refs\/heads\/main$/m, 'the attached probe lists main as merged into itself');

    // Both accepted spellings, so the fix is written down rather than left to be found.
    git('checkout', '-q', 'unmerged-probe');
    git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'not on main');
    git('checkout', '-q', 'main');
    for (const args of [
      ['branch', '--format=%(refname:short)', '--no-merged', 'main'],
      ['branch', '--no-merged', 'main', '--format=%(refname:short)'],
    ]) {
      const listed = git(...args).split('\n').map((line) => line.trim()).filter(Boolean);
      assert.deepEqual(listed, ['unmerged-probe'], `${args.join(' ')} names the unmerged branch`);
    }
    // The control: a branch that *is* merged is not listed, so the probe is answering the
    // question rather than listing everything.
    assert.equal(git('branch', '--format=%(refname:short)', '--no-merged', 'unmerged-probe').trim(), '');
  });
});
