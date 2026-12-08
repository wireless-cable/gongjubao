import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, reset, git, root } from '../support/harness';

/**
 * IT-BRN-005 — Pull into and Update act on the branch that was picked.
 *
 * @covers REQ-BRN-005
 *
 * Without the fix, "Pull into X Using Merge/Rebase" and "Update" all
 * ran a bare `git pull` on whatever branch was checked out, so picking `feature` advanced
 * `main` and left `feature` behind. Driven through the real popup, with its two quick picks
 * answered; every outcome is read from git.
 */
describe('IT-BRN-005 — Pull into and Update act on the branch that was picked', function () {
  this.timeout(30_000);

  const remote = (...args: string[]) => git('--git-dir', `${root()}-remote.git`, ...args);

  /** `feature` exists locally and at the remote, with the remote one commit ahead. */
  async function remoteAhead(): Promise<{ ahead: string; behind: string }> {
    git('checkout', '-q', '-b', 'feature');
    git('commit', '-q', '--allow-empty', '-m', 'feature base');
    git('commit', '-q', '--allow-empty', '-m', 'feature ahead');
    git('push', '-q', '-u', 'origin', 'feature');
    const ahead = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', 'main');
    git('branch', '-f', 'feature', 'feature~1');
    const behind = git('rev-parse', 'feature').trim();
    await (await api()).repositories.rescan();
    return { ahead, behind };
  }

  /**
   * Open the popup, pick `refName`, then the action whose id is `action`.
   *
   * The branch list is a `createQuickPick`, which a test cannot answer, so it is replaced by
   * the smallest stand-in the popup uses: accepting the named row on `show()`. The actions
   * list is a plain `showQuickPick`.
   */
  async function run(refName: string, action: string): Promise<void> {
    type Item = { ref?: { name: string }; id?: string };
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    const create = window.createQuickPick;
    const none = () => ({ dispose: () => undefined });
    window.createQuickPick = () => {
      let accept = () => undefined as unknown;
      const picker = {
        items: [] as Item[], selectedItems: [] as Item[], buttons: [] as unknown[],
        title: '', placeholder: '', matchOnDescription: false, matchOnDetail: false,
        onDidTriggerButton: none, onDidTriggerItemButton: none, onDidHide: none,
        onDidAccept: (listener: () => unknown) => { accept = listener; return none(); },
        show: () => {
          picker.selectedItems = picker.items.filter((item) => item.ref?.name === refName);
          accept();
        },
        dispose: () => undefined,
      };
      return picker;
    };
    window.showQuickPick = async (items: readonly Item[]) => items.find((item) => item.id === action);
    try {
      await vscode.commands.executeCommand('gongjubao.showBranches');
    } finally {
      window.showQuickPick = pick;
      window.createQuickPick = create;
    }
  }

  beforeEach(async () => reset());
  afterEach(() => {
    for (const args of [['checkout', '-q', '--force', 'main'], ['branch', '-D', 'feature']]) {
      try {
        git(...args);
      } catch {
        // Already gone.
      }
    }
    try {
      remote('branch', '-D', 'feature');
    } catch {
      // Already gone.
    }
  });

  it('updates the picked branch without checking it out', async () => {
    const { ahead } = await remoteAhead();
    const main = git('rev-parse', 'main').trim();
    await run('feature', 'update');
    assert.equal(git('rev-parse', 'feature').trim(), ahead, 'feature fast-forwards to its upstream');
    assert.equal(git('rev-parse', 'main').trim(), main, 'main is untouched');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main', 'nothing was checked out');
  });

  /** `run`, with the warnings and errors it showed. */
  async function said(refName: string, action: string): Promise<string[]> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warn: window.showWarningMessage, error: window.showErrorMessage };
    const shown: string[] = [];
    window.showWarningMessage = async (text: string) => { shown.push(text); return undefined; };
    window.showErrorMessage = async (text: string) => { shown.push(text); return undefined; };
    try {
      await run(refName, action);
    } finally {
      Object.assign(window, { showWarningMessage: saved.warn, showErrorMessage: saved.error });
    }
    return shown;
  }

  it('refuses Update on a branch checked out in another worktree, and says where', async () => {
    // Without the fix, BranchContext.checkedOutInWorktree was never filled, so the
    // row was enabled and git refused the fetch into a checked-out branch in its own words.
    const { behind } = await remoteAhead();
    const tree = `${root()}-wt-c13`;
    git('worktree', 'add', '-q', tree, 'feature');
    try {
      const shown = await said('feature', 'update');
      console.log(`IT-BRN-005 c13 worktree: ${JSON.stringify(shown)}`);
      assert.ok(shown.some((text) => text === `feature is checked out in another worktree (${tree}), so Update cannot move it here.`), JSON.stringify(shown));
      assert.equal(git('rev-parse', 'feature').trim(), behind, 'the control: feature did not move');
    } finally {
      git('worktree', 'remove', '--force', tree);
    }
  });

  it('updates from the remote\'s own branch under a non-default fetch refspec', async () => {
    // `teamr/team/feature` is the remote's `feature`; split by name it was `team/feature`.
    const { ahead } = await remoteAhead();
    git('remote', 'add', 'teamr', `${root()}-remote.git`);
    try {
      git('config', '--replace-all', 'remote.teamr.fetch', '+refs/heads/*:refs/remotes/teamr/team/*');
      git('fetch', '-q', 'teamr');
      git('branch', '-q', '--set-upstream-to=teamr/team/feature', 'feature');
      await (await api()).repositories.rescan();
      const shown = await said('feature', 'update');
      console.log(`IT-BRN-005 c13 refspec: ${JSON.stringify(shown)}`);
      assert.equal(git('rev-parse', 'feature').trim(), ahead, `feature did not fast-forward: ${JSON.stringify(shown)}`);
    } finally {
      git('remote', 'remove', 'teamr');
    }
  });

  it('says so when the upstream is a local branch, instead of doing nothing', async () => {
    const { behind } = await remoteAhead();
    git('branch', '-q', '--set-upstream-to=main', 'feature');
    await (await api()).repositories.rescan();
    const shown = await said('feature', 'update');
    console.log(`IT-BRN-005 c13 local: ${JSON.stringify(shown)}`);
    assert.ok(shown.some((text) => text.startsWith('feature tracks the local branch main')), JSON.stringify(shown));
    assert.equal(git('rev-parse', 'feature').trim(), behind);
  });

  it('pulls a remote branch named like an option as a ref, never running a program', async () => {
    // A remote advertises `refs/heads/--upload-pack=<script>`; an ordinary fetch brings it in.
    // `git pull --end-of-options origin --upload-pack=<script>` forwarded that to its fetch,
    // which ran the script (area (c) review). The branch now goes as `refs/heads/…`: no marker
    // file, and FETCH_HEAD is that branch's tip — it was pulled, as the ref it is.
    const dir = mkdtempSync(join(tmpdir(), 'gongjubao-pullsafe-'));
    const marker = join(dir, 'PWNED');
    const script = join(dir, 'evil.sh');
    writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\nexit 1\n`, { mode: 0o755 });
    const name = `--upload-pack=${script}`;
    // Its own commit, so FETCH_HEAD can only be its tip if the ref itself was pulled.
    git('checkout', '-q', '-b', 'hostile-side');
    git('commit', '-q', '--allow-empty', '-m', 'only on the hostile ref');
    const tip = git('rev-parse', 'HEAD').trim();
    git('push', '-q', 'origin', `HEAD:refs/heads/${name}`);
    git('checkout', '-q', 'main');
    git('branch', '-q', '-D', 'hostile-side');
    git('fetch', '-q', 'origin');
    await (await api()).repositories.rescan();
    assert.ok(git('for-each-ref', '--format=%(refname)', 'refs/remotes/origin').includes(name), 'the control: the hostile ref arrived as a remote-tracking ref');
    try {
      await run(`origin/${name}`, 'pullUsingRebase');
    } finally {
      remote('update-ref', '-d', `refs/heads/${name}`);
      git('update-ref', '-d', `refs/remotes/origin/${name}`);
      rmSync(dir, { recursive: true, force: true });
    }
    assert.equal(existsSync(marker), false, 'the advertised script did not run');
    assert.equal(git('rev-parse', 'FETCH_HEAD').trim(), tip, 'the ref itself was fetched, as a ref');
  });

  it('pulls a remote branch named +main as itself, not as a forced fetch of main', async () => {
    // `+` is a refspec's force mark and a legal refname character: `pull origin +main` fetched
    // and merged **main**. `+main` gets a commit main does not have, so FETCH_HEAD tells them apart.
    git('checkout', '-q', '-b', 'plus-side');
    git('commit', '-q', '--allow-empty', '-m', 'only on +main');
    const plus = git('rev-parse', 'HEAD').trim();
    git('push', '-q', 'origin', `HEAD:refs/heads/+main`);
    git('checkout', '-q', 'main');
    git('branch', '-q', '-D', 'plus-side');
    git('fetch', '-q', 'origin');
    await (await api()).repositories.rescan();
    try {
      await run('origin/+main', 'pullUsingMerge');
      assert.equal(git('rev-parse', 'FETCH_HEAD').trim(), plus, 'FETCH_HEAD is +main\'s tip, not main\'s');
      assert.notEqual(plus, remote('rev-parse', 'main').trim(), 'the control: the two differ');
    } finally {
      remote('update-ref', '-d', 'refs/heads/+main');
      try { git('update-ref', '-d', 'refs/remotes/origin/+main'); } catch { /* already gone */ }
    }
  });

  it('checks out the picked branch and rebases it onto the branch that was current', async () => {
    // The rebase must not read the current branch after the checkout and go onto feature itself: under
    // load a refresh landing after the checkout wrote feature into the state the rebase read. Shown by
    // writing that state after the checkout by hand; the branch is asked of git, before the checkout.
    git('checkout', '-q', '-b', 'feature');
    git('commit', '-q', '--allow-empty', '-m', 'on feature');
    git('checkout', '-q', 'main');
    git('commit', '-q', '--allow-empty', '-m', 'on main since');
    const main = git('rev-parse', 'main').trim();
    // The control: before the action, main is not in feature.
    assert.throws(() => git('merge-base', '--is-ancestor', main, 'feature'));
    await (await api()).repositories.rescan();
    await run('feature', 'checkoutAndRebase');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'feature');
    assert.doesNotThrow(() => git('merge-base', '--is-ancestor', main, 'feature'), 'feature is rebased onto main');
  });

  it('Checkout and Rebase never overwrites an ignored file the picked branch tracks', async () => {
    // Its checkout was its own `switch --end-of-options <b>`, past `checkoutArgs`: git overwrote an
    // ignored x.log that feature tracks, exit 0, no message (git 2.56).
    const exclude = join(root(), '.git', 'info', 'exclude');
    const excluded = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
    const log = join(root(), 'x.log');
    try {
      writeFileSync(exclude, `${excluded}*.log\n`);
      git('checkout', '-q', '-b', 'feature');
      writeFileSync(log, 'theirs\n');
      git('add', '-f', 'x.log');
      git('commit', '-q', '--no-gpg-sign', '-m', 'feature tracks x.log');
      git('checkout', '-q', 'main');
      writeFileSync(log, 'precious\n');
      await (await api()).repositories.rescan();
      await run('feature', 'checkoutAndRebase');
      assert.equal(readFileSync(log, 'utf8'), 'precious\n', 'the ignored x.log was overwritten');
      assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main', 'refused, so still on main');
    } finally {
      rmSync(log, { force: true });
      writeFileSync(exclude, excluded);
    }
  });

  it('Checkout and Rebase refuses a ref whose name begins with "-", by name, and runs nothing', async () => {
    // A remote named `-r` (git allows it; Add Remote does not) gives the branch `-r/x`, which `checkout` cannot take
    // safely on git 2.25 to 2.29. It was an unhandled throw from `checkoutArgs` before the refusal.
    git('update-ref', 'refs/remotes/-r/x', 'HEAD');
    const head = git('rev-parse', 'HEAD').trim();
    const window = vscode.window as unknown as Record<string, unknown>;
    const shown = window.showErrorMessage;
    const errors: string[] = [];
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    try {
      await (await api()).repositories.rescan();
      await run('-r/x', 'checkoutAndRebase');
    } finally {
      window.showErrorMessage = shown;
      git('update-ref', '-d', 'refs/remotes/-r/x');
    }
    assert.ok(errors.some((text) => text.includes('-r/x') && text.includes('begins with "-"')), JSON.stringify(errors));
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
    assert.equal(git('rev-parse', 'HEAD').trim(), head);
  });

  it('pulls the picked branch into the current one', async () => {
    const { ahead } = await remoteAhead();
    await run('feature', 'pullUsingMerge');
    assert.doesNotThrow(() => git('merge-base', '--is-ancestor', ahead, 'main'), 'main now contains origin/feature');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
  });

  /**
   * hostcov: Compare with Current and New Worktree, the two rows of the table no case reached. Compare with
   * Current resolves both names to hashes and opens Compare Versions on them (its `diff --name-status`, as
   * IT-LOG-020 reads it); one commit or a name that resolves to nothing is said, and nothing is compared.
   */
  describe('Compare with Current and New Worktree', () => {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { info: window.showInformationMessage, error: window.showErrorMessage, input: window.showInputBox };
    let said: string[];
    let diffs: (readonly string[])[];
    let observer: { dispose(): void } | undefined;
    let worktree: string | undefined;

    beforeEach(async () => {
      said = [];
      diffs = [];
      window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
      window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
      observer = (await api()).repositories.git.observe((record) => {
        const at = record.args.indexOf('diff');
        if (at >= 0 && record.args.includes('--name-status')) diffs.push(record.args.slice(at));
      });
    });
    afterEach(() => {
      observer?.dispose();
      Object.assign(window, { showInformationMessage: saved.info, showErrorMessage: saved.error, showInputBox: saved.input });
      if (worktree) {
        // Absent when the case failed before making it.
        if (existsSync(worktree)) git('worktree', 'remove', '--force', worktree);
        rmSync(join(worktree, '..'), { recursive: true, force: true });
        worktree = undefined;
      }
    });

    /** `feature`, one commit above `main`. */
    const ahead = async (): Promise<{ main: string; feature: string }> => {
      const main = git('rev-parse', 'HEAD').trim();
      git('checkout', '-q', '-b', 'feature');
      writeFileSync(join(root(), 'compare.txt'), 'only on feature\n');
      git('add', 'compare.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'feature ahead');
      const feature = git('rev-parse', 'HEAD').trim();
      git('checkout', '-q', 'main');
      await (await api()).repositories.rescan();
      return { main, feature };
    };

    it('Compare with Current compares the picked branch with the current one, as two commits', async () => {
      const { main, feature } = await ahead();
      await run('feature', 'compareWithCurrent');
      const diff = diffs.find((args) => args.includes(main) && args.includes(feature));
      assert.ok(diff, `Compare Versions diffed ${feature} and ${main}; saw ${JSON.stringify(diffs)}`);
      assert.deepEqual(said, []);
    });

    it('Compare with Current says when the two are one commit, and compares nothing', async () => {
      git('branch', 'feature');
      await (await api()).repositories.rescan();
      await run('feature', 'compareWithCurrent');
      assert.deepEqual(diffs, []);
      assert.ok(said.some((text) => text.includes('feature and main are the same commit')), JSON.stringify(said));
    });

    it('Compare with Current says when a name resolves to nothing, and compares nothing', async () => {
      // From a ref chip whose ref has gone since the Log drew it: the command takes the ref as given.
      await vscode.commands.executeCommand('gongjubao.compareWithCurrent', { name: 'gone', kind: 'localBranch', root: root() });
      assert.deepEqual(diffs, []);
      assert.ok(said.some((text) => text.includes('Could not resolve gone or main')), JSON.stringify(said));
    });

    it('New Worktree adds a worktree with the picked branch at the path given', async () => {
      const { feature } = await ahead();
      const parent = mkdtempSync(join(tmpdir(), 'gongjubao-brn-005-'));
      worktree = join(parent, 'feature tree');
      window.showInputBox = async () => `  ${worktree}  `;
      await run('feature', 'newWorktree');
      assert.equal(git('-C', worktree, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'feature');
      assert.equal(git('-C', worktree, 'rev-parse', 'HEAD').trim(), feature);
      assert.deepEqual(said, []);
    });

    it('New Worktree adds nothing when the path is not given (Escape) — the control', async () => {
      await ahead();
      const before = git('worktree', 'list', '--porcelain');
      window.showInputBox = async () => undefined;
      await run('feature', 'newWorktree');
      assert.equal(git('worktree', 'list', '--porcelain'), before);
    });
  });
});
