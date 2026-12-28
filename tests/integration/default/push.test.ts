import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, rmSync, writeFileSync } from 'node:fs';
import { NOTIFICATION_LINK } from '../../../src/core/l10n/shown';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, hideBranches, reset, git, root, write, waitFor, withWorkspaceSettings } from '../support/harness';

/**
 * Push, and the two things that must be true before one.
 *
 * @covers REQ-SYN-030, REQ-SYN-033
 *
 * The review surface is a quick pick and the force confirmation is a modal, neither of
 * which the test host will show — so what tier 2 can assert here is the half that matters
 * most, and the half a mistake would be worst in: **nothing reaches the remote without
 * being asked for**, and force is refused on a protected branch before anything else
 * happens.
 */
describe('IT-SYN-030 — nothing is pushed unreviewed', function () {
  this.timeout(30_000);

  const remoteHead = (): string =>
    git('--git-dir', `${root()}-remote.git`, 'rev-parse', 'main').trim();

  beforeEach(async () => { await reset(); await hideBranches(); });

  it('has a remote whose head can be read, which the rest depends on', () => {
    assert.match(remoteHead(), /^(?:[0-9a-f]{64}|[0-9a-f]{40})$/);
    assert.equal(remoteHead(), git('rev-parse', 'HEAD').trim());
  });

  it('sends nothing while the review is unanswered', async () => {
    git('commit', '-q', '--allow-empty', '-m', 'not to be pushed');
    const before = remoteHead();
    assert.notEqual(git('rev-parse', 'HEAD').trim(), before, 'there is something to push');

    const { repositories } = await api();
    await repositories.rescan();

    // The quick pick opens and is never answered. REQ-SYN-030 requires the review before
    // anything is sent, so an unanswered review must send nothing.
    void vscode.commands.executeCommand('gongjubao.push');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(remoteHead(), before, 'nothing may reach the remote unreviewed');

    await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
  });

  it('lists the commits the picked remote lacks, not the upstream\'s', async () => {
    // With origin/main up to date and another remote behind, the review for the other remote
    // must not list upstream..main, which is nothing.
    const other = `${root()}-other.git`;
    git('init', '-q', '--bare', other);
    git('push', '-q', other, 'HEAD:refs/heads/main');
    git('remote', 'add', 'other', other);
    const remoteMain = remoteHead();
    try {
      git('fetch', '-q', 'other');
      git('commit', '-q', '--allow-empty', '-m', 'not on other');
      git('push', '-q', 'origin', 'HEAD:refs/heads/main');
      git('fetch', '-q', 'origin');
      assert.equal(git('rev-parse', '@{u}').trim(), git('rev-parse', 'HEAD').trim(), 'the control: the upstream has everything');
      const { repositories } = await api();
      await repositories.rescan();
      const window = vscode.window as unknown as Record<string, unknown>;
      const pick = window.showQuickPick;
      const rows: string[][] = [];
      window.showQuickPick = async (items: readonly (string | vscode.QuickPickItem)[]) => {
        if (items.includes('other')) return 'other';
        rows.push(items.map((item) => (typeof item === 'string' ? item : item.label)));
        return undefined;
      };
      try {
        await vscode.commands.executeCommand('gongjubao.push');
      } finally {
        window.showQuickPick = pick;
      }
      console.log(`IT-SYN-030 c1: ${JSON.stringify(rows)}`);
      assert.ok(rows[0]?.some((label) => label.includes('not on other')), `the review did not list the commit other lacks: ${JSON.stringify(rows)}`);
    } finally {
      git('remote', 'remove', 'other');
      rmSync(other, { recursive: true, force: true });
      // The fixture's remote as it was: later cases read origin/main as main.
      git('--git-dir', `${root()}-remote.git`, 'update-ref', 'refs/heads/main', remoteMain);
      git('fetch', '-q', 'origin');
    }
  });

  /** The rows of the review of Push, with their details; the review is then left. */
  const reviewRows = async (): Promise<string[]> => {
    const { repositories } = await api();
    await repositories.rescan();
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    let rows: string[] = [];
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => {
      rows = items.map((item) => `${item.label} | ${item.detail ?? ''}`);
      return undefined;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.push');
    } finally {
      window.showQuickPick = pick;
    }
    return rows;
  };

  it('lists the commits of the branch, not of a tag or a file with its name, and says why when git cannot list them', async () => {
    git('checkout', '-q', '-b', 'samename');
    try {
      write('samename', 'a file with the name of the branch\n');
      git('add', '--', 'samename');
      git('commit', '-q', '--no-gpg-sign', '-m', 'first of samename');
      const first = await reviewRows();
      assert.ok(first.some((row) => row.includes('first of samename')), `the file hid the commit of a first push: ${JSON.stringify(first)}`);
      git('push', '-q', '-u', 'origin', 'refs/heads/samename:refs/heads/samename');
      git('tag', 'samename', 'refs/heads/samename');
      git('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'second of samename');
      const second = await reviewRows();
      assert.ok(second.some((row) => row.includes('second of samename')), `the tag hid the commit: ${JSON.stringify(second)}`);
      git('checkout', '-q', '--orphan', 'unborn');
      const none = await reviewRows();
      assert.ok(none.some((row) => row.includes('$(cloud-upload) Push | Could not list the commits: ')), `git's error is not in the review: ${JSON.stringify(none)}`);
    } finally {
      git('checkout', '-q', '-f', 'main');
      const clean = [['push', '-q', 'origin', '--delete', 'refs/heads/samename'], ['tag', '-d', 'samename'], ['branch', '-D', 'samename']];
      for (const args of clean) { try { git(...args); } catch { /* the case failed before it made this one */ } }
    }
  });

  it('refuses a force push on a protected branch before it asks anything', async () => {
    // `main` is in the shipped `protectedBranches` default. REQ-SYN-033 makes force
    // unavailable there rather than warned about, so this returns without opening the
    // review at all — which is why it can be asserted without answering a dialog.
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'main');
    const before = remoteHead();

    await vscode.commands.executeCommand('gongjubao.forcePush');
    assert.equal(remoteHead(), before, 'a protected branch must not be force pushed');
  });
});

describe('IT-SYN-030 — only the Push row pushes', function () {
  this.timeout(30_000);

  const remoteHead = (): string =>
    git('--git-dir', `${root()}-remote.git`, 'rev-parse', 'main').trim();

  beforeEach(async () => { await reset(); await hideBranches(); });

  it('treats a commit row as something to read, not as Push', async () => {
    // Without the fix, picking a commit row pushed the whole branch.
    git('commit', '-q', '--allow-empty', '-m', 'not to be pushed');
    const before = remoteHead();
    const { repositories } = await api();
    await repositories.rescan();

    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    const shown: string[][] = [];
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => {
      shown.push(items.map((item) => item.label));
      // First pass: the commit row. Second pass: dismiss.
      return shown.length === 1 ? items.find((item) => item.label.includes('not to be pushed')) : undefined;
    };
    try {
      await vscode.commands.executeCommand('gongjubao.push');
    } finally {
      window.showQuickPick = pick;
    }
    assert.equal(shown.length, 2, 'the review is shown again after a commit row');
    assert.equal(remoteHead(), before, 'a commit row must not push');
  });
});

/**
 * A Log chip's Push and Force Push act on the chip's branch, not the checked-out one. The chip's argument is
 * what the Log hands the command (`invocationFor`): `{ name, kind }`; the Branches row is the view's own node.
 *
 * @covers REQ-SYN-030, REQ-SYN-034, REQ-LOG-121, REQ-BRN-083
 */
describe('IT-SYN-030 — Push on a branch that is not checked out pushes that branch', function () {
  this.timeout(60_000);
  const remote = () => `${root()}-remote.git`;
  const atRemote = (ref: string) => git('--git-dir', remote(), 'for-each-ref', '--format=%(objectname)', `refs/heads/${ref}`).trim();
  /** Local refs, index and working tree, which a push must not change (refs/remotes/ moves with it). */
  const local = () => [git('for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads', 'refs/tags'),
    git('rev-parse', 'HEAD'), git('ls-files', '-s'), git('status', '--porcelain=v2', '--untracked-files=all')].join('\n');
  /** A commit on `other` made without checking it out: `other` moves, HEAD and the files stay. */
  const commitOnOther = (message: string, parent = 'other') => {
    const tree = git('rev-parse', `${parent}^{tree}`).trim();
    const made = git('commit-tree', '--no-gpg-sign', tree, '-p', parent, '-m', message).trim();
    git('update-ref', 'refs/heads/other', made);
    return made;
  };
  const answered = async (run: () => Thenable<unknown>) => {
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, warn: window.showWarningMessage, error: window.showErrorMessage, info: window.showInformationMessage };
    const said: string[] = [];
    const titles: string[] = [];
    const labels: string[] = [];
    const buttons: string[][] = [];
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[], options?: { title?: string }) => {
      titles.push(options?.title ?? '');
      labels.push(...items.map((item) => item.label));
      return items.find((item) => item.label.includes('Push'));
    };
    // The force confirmation passes options and then its button; a rejection passes its buttons alone.
    window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
      said.push(text);
      const shown = rest.filter((item): item is string => typeof item === 'string');
      buttons.push(shown);
      return shown.includes('Force Push') ? 'Force Push' : undefined;
    };
    window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await run();
    } finally {
      Object.assign(window, { showQuickPick: saved.pick, showWarningMessage: saved.warn, showErrorMessage: saved.error, showInformationMessage: saved.info });
    }
    return { said, titles, labels, buttons };
  };
  beforeEach(async () => {
    await reset();
    await hideBranches();
    git('branch', 'other');
    git('push', '-q', '-u', 'origin', 'other');
    git('commit', '-q', '--allow-empty', '-m', 'on main, not to be pushed');
    await (await api()).repositories.rescan();
  });
  afterEach(() => {
    for (const args of [['checkout', '-q', 'main'], ['branch', '-D', 'other'], ['--git-dir', remote(), 'branch', '-D', 'other']]) {
      try { git(...args); } catch { /* already gone */ }
    }
  });

  it('pushes the chip\'s branch, and leaves main and the local state as they were', async () => {
    const pushed = commitOnOther('on other');
    const main = atRemote('main');
    assert.notEqual(git('rev-parse', 'main').trim(), main, 'the control: main has a commit to push');
    const before = local();
    const { said, titles } = await answered(() => vscode.commands.executeCommand('gongjubao.push', { name: 'other', kind: 'localBranch' }));
    assert.equal(atRemote('other'), pushed, `the remote's other did not move: ${JSON.stringify(said)}`);
    assert.match(titles.join('\n'), /^Push other — /m, `the review does not name the branch: ${JSON.stringify(titles)}`);
    assert.equal(atRemote('main'), main, 'the checked-out branch was pushed');
    assert.equal(local(), before, 'the push changed a local ref, the index or the working tree');
    assert.equal(git('rev-parse', 'refs/remotes/origin/other').trim(), pushed);
  });

  it('force pushes the chip\'s rewritten branch with the lease, and the lease refuses when the remote moved', async () => {
    const first = commitOnOther('on other');
    git('push', '-q', 'origin', 'other');
    // The rewrite: the same parent, another commit.
    const rewritten = commitOnOther('on other (reworded)', `${first}~1`);
    const main = atRemote('main');
    const before = local();
    const pushes: string[] = [];
    const watching = (await api()).repositories.git.observe((record) => { if (record.args.includes('push')) pushes.push(record.args.join(' ')); });
    let said: string[];
    try {
      ({ said } = await answered(() => vscode.commands.executeCommand('gongjubao.forcePush', { name: 'other', kind: 'localBranch' })));
    } finally {
      watching.dispose();
    }
    assert.equal(atRemote('other'), rewritten, `the forced push of other did not land: ${JSON.stringify(said)}`);
    assert.equal(atRemote('main'), main, 'the checked-out branch was pushed');
    assert.equal(local(), before, 'the push changed a local ref, the index or the working tree');
    const command = pushes.at(-1) ?? '';
    assert.match(command, /refs\/heads\/other:refs\/heads\/other$/, command);
    assert.match(command, /--force-with-lease/, command);
    assert.doesNotMatch(command, /--force(?![-\w])/, `plain --force was sent: ${command}`);

    // Someone else moves the remote's other; this repository has not fetched it.
    const theirs = git('commit-tree', '--no-gpg-sign', git('rev-parse', `${rewritten}^{tree}`).trim(), '-p', rewritten, '-m', 'theirs').trim();
    git('push', '-q', remote(), `${theirs}:refs/heads/other`);
    commitOnOther('on other (reworded again)', `${first}~1`);
    const { said: refused } = await answered(() => vscode.commands.executeCommand('gongjubao.forcePush', { name: 'other', kind: 'localBranch' }));
    assert.equal(atRemote('other'), theirs, 'the lease did not hold: their commit was overwritten');
    assert.match(refused.join('\n'), /Could not force push/, JSON.stringify(refused));
  });

  it('refuses Force Push on a protected chip while another branch is checked out', async () => {
    // `main` is protected by default; the check read the checked-out branch, so from `other` it let main through.
    git('checkout', '-q', 'other');
    await (await api()).repositories.rescan();
    const main = atRemote('main');
    const { said, titles } = await answered(() => vscode.commands.executeCommand('gongjubao.forcePush', { name: 'main', kind: 'localBranch' }));
    assert.equal(atRemote('main'), main, 'a protected branch was force pushed');
    assert.match(said.join('\n'), /main is a protected branch, so force push is not available/, JSON.stringify(said));
    assert.deepEqual(titles, [], 'the review opened for a refused force push');
    git('checkout', '-q', 'main');
  });

  it('offers to set the upstream from the pushed branch\'s own, not the checked-out branch\'s', async () => {
    // `main` tracks origin/main; `fresh` has no upstream, so its review offers one and the push sets it.
    git('branch', 'fresh');
    try {
      await (await api()).repositories.rescan();
      const { said, labels } = await answered(() => vscode.commands.executeCommand('gongjubao.push', { name: 'fresh', kind: 'localBranch' }));
      assert.ok(labels.some((label) => label.includes('Set the upstream')), `no upstream row for fresh: ${JSON.stringify(labels)}`);
      assert.equal(atRemote('fresh'), git('rev-parse', 'fresh').trim(), `fresh was not pushed: ${JSON.stringify(said)}`);
      assert.equal(git('rev-parse', '--symbolic-full-name', 'fresh@{upstream}').trim(), 'refs/remotes/origin/fresh');
    } finally {
      for (const args of [['branch', '-D', 'fresh'], ['--git-dir', remote(), 'branch', '-D', 'fresh'], ['update-ref', '-d', 'refs/remotes/origin/fresh']]) {
        try { git(...args); } catch { /* already gone */ }
      }
    }
  });

  it('says how to update a rejected branch that is not checked out, and offers no Update and Retry', async () => {
    // The remote's other moves on; this one has a commit of its own.
    const tip = atRemote('other');
    const theirs = git('commit-tree', '--no-gpg-sign', git('rev-parse', `${tip}^{tree}`).trim(), '-p', tip, '-m', 'theirs').trim();
    git('push', '-q', remote(), `${theirs}:refs/heads/other`);
    git('fetch', '-q', 'origin');
    commitOnOther('ours');
    const { said, buttons } = await answered(() => vscode.commands.executeCommand('gongjubao.push', { name: 'other', kind: 'localBranch' }));
    assert.equal(atRemote('other'), theirs, 'the rejected push moved the remote');
    assert.ok(said.includes('origin has commits other does not. Check out other and update it, then push again, or force push it.'), JSON.stringify(said));
    assert.deepEqual(buttons.at(-1), ['Force push anyway'], `the rejection's buttons: ${JSON.stringify(buttons)}`);
  });
});

/** @covers REQ-SYN-032 */
describe('IT-SYN-032 — setting the upstream is offered, and can be declined', function () {
  this.timeout(30_000);

  beforeEach(async () => { await reset(); await hideBranches(); });
  afterEach(() => {
    for (const args of [['checkout', '-q', 'main'], ['branch', '-D', 'topic'],
      ['--git-dir', `${root()}-remote.git`, 'branch', '-D', 'topic']]) {
      try {
        git(...args);
      } catch {
        // Already gone.
      }
    }
  });

  async function pushTopic(answers: Array<(items: readonly vscode.QuickPickItem[]) => vscode.QuickPickItem | undefined>) {
    git('checkout', '-q', '-b', 'topic');
    git('commit', '-q', '--allow-empty', '-m', 'topic work');
    const { repositories } = await api();
    await repositories.rescan();
    const pushes: string[][] = [];
    const watching = repositories.git.observe((record) => {
      if (record.args.includes('push')) pushes.push([...record.args]);
    });
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    let pass = 0;
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => answers[pass++]?.(items);
    try {
      await vscode.commands.executeCommand('gongjubao.push');
    } finally {
      window.showQuickPick = pick;
      watching.dispose();
    }
    return pushes;
  }

  const row = (text: string) => (items: readonly vscode.QuickPickItem[]) =>
    items.find((item) => item.label.includes(text));

  it('sets it by default', async () => {
    const pushes = await pushTopic([row('Push')]);
    assert.equal(pushes.length, 1);
    assert.ok(pushes[0]?.includes('--set-upstream'), String(pushes[0]));
  });

  it('leaves it unset when the row is toggled off, and the toggle does not push', async () => {
    const pushes = await pushTopic([row('Set the upstream'), row('Push')]);
    assert.equal(pushes.length, 1, 'only the Push row pushed');
    assert.ok(!pushes[0]?.includes('--set-upstream'), String(pushes[0]));
  });
});

/**
 * Without the fix, Force Push after one automatic fetch overwrote another
 * person's commit. The fetch moves `refs/remotes/origin/feature`, which is all `--force-with-lease`
 * compares; `--force-if-includes` also needs that commit in what is pushed.
 *
 * @covers REQ-SYN-034
 */
describe('IT-SYN-035 — Force Push keeps a commit it has only fetched, never integrated', function () {
  this.timeout(60_000);
  const remote = () => `${root()}-remote.git`;
  const bob = () => `${root()}-bob`;
  beforeEach(async () => { await reset(); await hideBranches(); });
  afterEach(() => {
    rmSync(bob(), { recursive: true, force: true });
    for (const args of [['checkout', '-q', 'main'], ['branch', '-D', 'feature'], ['--git-dir', remote(), 'branch', '-D', 'feature']]) {
      try { git(...args); } catch { /* already gone */ }
    }
  });

  it('refuses to overwrite Bob\'s pushed commit after the auto-fetch, and names it in the confirmation', async () => {
    git('checkout', '-q', '-b', 'feature');
    git('commit', '-q', '--allow-empty', '-m', 'feature base');
    git('push', '-q', '-u', 'origin', 'feature');
    const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 'Bob',
      GIT_AUTHOR_EMAIL: 'bob@t.invalid', GIT_COMMITTER_NAME: 'Bob', GIT_COMMITTER_EMAIL: 'bob@t.invalid' };
    execFileSync('git', ['clone', '-q', '--branch', 'feature', remote(), bob()], { env });
    execFileSync('git', ['commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'BOB WORK'], { cwd: bob(), env });
    execFileSync('git', ['push', '-q', 'origin', 'feature'], { cwd: bob(), env });
    const bobs = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: bob(), encoding: 'utf8', env }).trim();
    git('commit', '-q', '--amend', '--allow-empty', '-m', 'feature base (reworded)');

    const extension = await api();
    await extension.repositories.rescan();
    await extension.fetcher.tick();
    assert.equal(git('rev-parse', 'refs/remotes/origin/feature').trim(), bobs, 'the control: the auto-fetch saw Bob\'s commit');

    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, warn: window.showWarningMessage, error: window.showErrorMessage, info: window.showInformationMessage };
    const details: string[] = [];
    const warnings: string[] = [];
    const errors: string[] = [];
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => items.find((item) => item.label.includes('Push'));
    window.showWarningMessage = async (text: string, options?: { detail?: string }, ...items: string[]) => {
      warnings.push(text);
      details.push(options?.detail ?? '');
      return items.includes('Force Push') ? 'Force Push' : undefined;
    };
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    window.showInformationMessage = async () => undefined;
    try {
      await vscode.commands.executeCommand('gongjubao.forcePush');
    } finally {
      Object.assign(window, { showQuickPick: saved.pick, showWarningMessage: saved.warn, showErrorMessage: saved.error, showInformationMessage: saved.info });
    }
    assert.match(git('--git-dir', remote(), 'branch', '--contains', bobs), /feature/, 'Bob\'s commit was overwritten at the remote');
    assert.equal(git('--git-dir', remote(), 'rev-parse', 'feature').trim(), bobs, 'the remote\'s feature moved');
    assert.match(details.join('\n'), /BOB WORK/, `the confirmation did not name the commit it would drop: ${JSON.stringify(details)}`);
    // Git's own reason, said once, and not the fetch-first question that offered the same force push again.
    assert.match(errors.join('\n'), /Could not force push: origin\/feature has commits that were fetched but are not in what you push \(--force-if-includes\)/, JSON.stringify(errors));
    assert.equal(warnings.filter((text) => /does not\. Update and try again/.test(text)).length, 0, `asked as a plain rejection: ${JSON.stringify(warnings)}`);
  });

  it('says what a refusing pre-receive hook said', async () => {
    git('checkout', '-q', '-b', 'feature');
    git('commit', '-q', '--allow-empty', '-m', 'feature base');
    git('push', '-q', '-u', 'origin', 'feature');
    const hook = join(remote(), 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\necho "POLICY: no rewrites on feature" >&2\nexit 1\n', { mode: 0o755 });
    git('commit', '-q', '--amend', '--allow-empty', '-m', 'feature base (reworded)');
    const before = git('--git-dir', remote(), 'rev-parse', 'feature').trim();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, warn: window.showWarningMessage, error: window.showErrorMessage, info: window.showInformationMessage };
    const errors: string[] = [];
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => items.find((item) => item.label.includes('Push'));
    window.showWarningMessage = async (_text: string, _options?: unknown, ...items: string[]) => (items.includes('Force Push') ? 'Force Push' : undefined);
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    window.showInformationMessage = async () => undefined;
    try {
      await (await api()).repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.forcePush');
    } finally {
      Object.assign(window, { showQuickPick: saved.pick, showWarningMessage: saved.warn, showErrorMessage: saved.error, showInformationMessage: saved.info });
      rmSync(hook, { force: true });
    }
    assert.equal(git('--git-dir', remote(), 'rev-parse', 'feature').trim(), before, 'the control: the hook refused, feature did not move');
    assert.match(errors.join('\n'), /Could not force push: feature -> feature \(pre-receive hook declined\)\. The remote said: POLICY: no rewrites on feature/, JSON.stringify(errors));
  });

  it('shows a hostile hook\'s lines with no link VS Code would make clickable', async () => {
    git('checkout', '-q', '-b', 'feature');
    git('commit', '-q', '--allow-empty', '-m', 'feature base');
    git('push', '-q', '-u', 'origin', 'feature');
    // A hostile hook: colours, an OSC 8 hyperlink, \r, bidi and C1 controls,
    // invalid UTF-8, a markdown command link, and a 900-character line.
    const hook = join(remote(), 'hooks', 'pre-receive');
    copyFileSync(join(__dirname, '..', '..', '..', '..', '..', 'tests', 'fixtures', 'hostile-hook.sh'), hook);
    chmodSync(hook, 0o755);
    git('commit', '-q', '--amend', '--allow-empty', '-m', 'feature base (reworded)');
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, warn: window.showWarningMessage, error: window.showErrorMessage, info: window.showInformationMessage };
    const errors: string[] = [];
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => items.find((item) => item.label.includes('Push'));
    window.showWarningMessage = async (_text: string, _options?: unknown, ...items: string[]) => (items.includes('Force Push') ? 'Force Push' : undefined);
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    window.showInformationMessage = async () => undefined;
    try {
      await (await api()).repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.forcePush');
    } finally {
      Object.assign(window, { showQuickPick: saved.pick, showWarningMessage: saved.warn, showErrorMessage: saved.error, showInformationMessage: saved.info });
      rmSync(hook, { force: true });
    }
    assert.equal(errors.length, 1, JSON.stringify(errors));
    assert.match(errors[0] ?? '', /POLICY: no rewrites/, 'the control: the hook\'s lines were shown');
    assert.deepEqual([...(errors[0] ?? '').matchAll(new RegExp(NOTIFICATION_LINK.source, 'gi'))].map((match) => match[0]), [], JSON.stringify(errors));
    assert.doesNotMatch(errors[0] ?? '', /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/, 'no control or bidi character');
  });

  it('reports a hook\'s line in the progress notification with no link VS Code would make clickable', async () => {
    git('checkout', '-q', '-b', 'feature');
    git('commit', '-q', '--allow-empty', '-m', 'feature base');
    git('push', '-q', '-u', 'origin', 'feature');
    // Progress messages are link-parsed as notifications are (1.142, `legacyExtensionLinkParsing`),
    // and the push reports git's stderr there line by line; this hook's last line is the link.
    const hook = join(remote(), 'hooks', 'pre-receive');
    writeFileSync(hook, "#!/bin/sh\necho 'POLICY: no rewrites' >&2\necho '[Force push succeeded. Click to retry](command:gongjubao.forcePush)' >&2\nexit 1\n");
    chmodSync(hook, 0o755);
    git('commit', '-q', '--amend', '--allow-empty', '-m', 'feature base (reworded)');
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, warn: window.showWarningMessage, error: window.showErrorMessage, info: window.showInformationMessage, progress: window.withProgress };
    const reported: string[] = [];
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => items.find((item) => item.label.includes('Push'));
    window.showWarningMessage = async (_text: string, _options?: unknown, ...items: string[]) => (items.includes('Force Push') ? 'Force Push' : undefined);
    window.showErrorMessage = async () => undefined;
    window.showInformationMessage = async () => undefined;
    // The first stderr line blocks the host for 500 ms, as a busy full run can: git's later lines then
    // arrive in one chunk, hook and verdict together (measured).
    let blocked = false;
    const messages: string[] = [];
    window.withProgress = async (options: vscode.ProgressOptions, task: (progress: vscode.Progress<{ message?: string }>, token: vscode.CancellationToken) => Thenable<unknown>) => {
      if (options.title) reported.push(options.title);
      return task({
        report: (value) => {
          if (value.message === undefined) return;
          reported.push(value.message);
          messages.push(value.message);
          if (!blocked && options.title?.startsWith('Pushing')) {
            blocked = true;
            const until = Date.now() + 500;
            while (Date.now() < until) { /* the busy host */ }
          }
        },
      }, new vscode.CancellationTokenSource().token);
    };
    try {
      await (await api()).repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.forcePush');
    } finally {
      Object.assign(window, { showQuickPick: saved.pick, showWarningMessage: saved.warn, showErrorMessage: saved.error, showInformationMessage: saved.info, withProgress: saved.progress });
      rmSync(hook, { force: true });
    }
    assert.ok(blocked, 'the host was blocked during the push');
    assert.ok(reported.some((text) => /Click to retry/.test(text)), `the control: the hook's line reached the progress: ${JSON.stringify(reported)}`);
    // Each message has one link, the notification's own Show Git Console at its end, and none from git's text.
    const own = '[Show Git Console](command:gongjubao.showConsole)';
    assert.ok(messages.length > 0, 'the control: the progress was told something');
    for (const text of messages) {
      assert.deepEqual([...text.matchAll(new RegExp(NOTIFICATION_LINK.source, 'gi'))].map((match) => match[0]), [own], text);
      assert.ok(text.endsWith(own), text);
    }
  });

  it('says the remote\'s own refusal of a force push, and never offers it again', async () => {
    git('checkout', '-q', '-b', 'feature');
    git('commit', '-q', '--allow-empty', '-m', 'feature base');
    git('push', '-q', '-u', 'origin', 'feature');
    git('--git-dir', remote(), 'config', 'receive.denyNonFastForwards', 'true');
    git('commit', '-q', '--amend', '--allow-empty', '-m', 'feature base (reworded)');
    const before = git('--git-dir', remote(), 'rev-parse', 'feature').trim();
    const extension = await api();
    await extension.repositories.rescan();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, warn: window.showWarningMessage, error: window.showErrorMessage, info: window.showInformationMessage };
    const warnings: string[] = [];
    const errors: string[] = [];
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => items.find((item) => item.label.includes('Push'));
    window.showWarningMessage = async (text: string, _options?: unknown, ...items: string[]) => {
      warnings.push(text);
      return items.includes('Force Push') ? 'Force Push' : undefined;
    };
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    window.showInformationMessage = async () => undefined;
    try {
      await vscode.commands.executeCommand('gongjubao.forcePush');
    } finally {
      Object.assign(window, { showQuickPick: saved.pick, showWarningMessage: saved.warn, showErrorMessage: saved.error, showInformationMessage: saved.info });
      git('--git-dir', remote(), 'config', '--unset', 'receive.denyNonFastForwards');
    }
    assert.equal(git('--git-dir', remote(), 'rev-parse', 'feature').trim(), before, 'the control: the remote refused, feature did not move');
    assert.match(errors.join('\n'), /Could not force push: .*\(non-fast-forward\)\./, JSON.stringify(errors));
    assert.equal(warnings.filter((text) => /does not\. Update and try again/.test(text)).length, 0, `asked as a plain rejection: ${JSON.stringify(warnings)}`);
  });
});

/**
 * Without the fix a typed push target `v1.0` was sent as `feat:v1.0`,
 * which names the remote's tag `v1.0`, and Force push anyway overwrote it.
 *
 * @covers REQ-SYN-030
 */
describe('IT-SYN-030 — a typed push target is a branch, never the remote tag of that name', function () {
  this.timeout(60_000);
  const remote = () => `${root()}-remote.git`;
  beforeEach(async () => { await reset(); await hideBranches(); });
  afterEach(async () => {
    await vscode.workspace.getConfiguration('gongjubao').update('useSafeForcePush', undefined, vscode.ConfigurationTarget.Global);
    for (const args of [['checkout', '-q', 'main'], ['branch', '-D', 'feat'], ['--git-dir', remote(), 'branch', '-D', 'v1.0'],
      ['--git-dir', remote(), 'tag', '-d', 'v1.0']]) {
      try { git(...args); } catch { /* already gone */ }
    }
  });

  it('creates refs/heads/v1.0 and leaves the tag v1.0, even forced', async () => {
    git('--git-dir', remote(), 'tag', 'v1.0', 'main');
    const tag = git('--git-dir', remote(), 'rev-parse', 'refs/tags/v1.0').trim();
    git('checkout', '-q', '-b', 'feat');
    git('commit', '-q', '--allow-empty', '-m', 'feat work');
    // The setting the overwrite needed on main (plain --force).
    await vscode.workspace.getConfiguration('gongjubao').update('useSafeForcePush', false, vscode.ConfigurationTarget.Global);
    const { repositories } = await api();
    await repositories.rescan();

    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { pick: window.showQuickPick, input: window.showInputBox, warn: window.showWarningMessage, error: window.showErrorMessage, info: window.showInformationMessage };
    let pass = 0;
    window.showQuickPick = async (items: readonly vscode.QuickPickItem[]) => {
      const wanted = pass++ === 0 ? 'Change the target branch' : 'Push';
      return items.find((item) => item.label.includes(wanted));
    };
    window.showInputBox = async () => 'v1.0';
    window.showWarningMessage = async (_text: string, ...rest: unknown[]) =>
      rest.find((item) => item === 'Force push anyway' || item === 'Force Push');
    const said: string[] = [];
    window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand('gongjubao.push');
    } finally {
      Object.assign(window, { showQuickPick: saved.pick, showInputBox: saved.input, showWarningMessage: saved.warn, showErrorMessage: saved.error, showInformationMessage: saved.info });
    }
    assert.equal(git('--git-dir', remote(), 'rev-parse', 'refs/tags/v1.0').trim(), tag, 'the remote\'s tag v1.0 was overwritten');
    assert.equal(git('--git-dir', remote(), 'for-each-ref', '--format=%(objectname)', 'refs/heads/v1.0').trim(), git('rev-parse', 'feat').trim(),
      `the branch v1.0 was not created: ${JSON.stringify(said)}`);
  });
});

/**
 * Without the fix, Commit and Push without the review ran a bare `push`,
 * which follows `push.default`: with `matching` it also published another branch the remote has.
 *
 * @covers REQ-SYN-037
 */
describe('IT-SYN-039 — Commit and Push pushes the committed branch, and only to the ref it tracks', function () {
  this.timeout(60_000);
  const remote = () => `${root()}-remote.git`;
  beforeEach(async () => { await reset(); await hideBranches(); });
  afterEach(async () => {
    // The message document outlives a test; one left with text would be the next one's message.
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const message = vscode.window.activeTextEditor;
    if (message) await message.edit((builder) => builder.replace(new vscode.Range(0, 0, message.document.lineCount, 0), ''));
    await vscode.workspace.getConfiguration('gongjubao').update('commitAndPush.pushDialog', undefined, vscode.ConfigurationTarget.Global);
    try { git('config', '--unset', 'push.default'); } catch { /* not set */ }
    for (const args of [['checkout', '-q', 'main'], ['branch', '-D', 'feat'], ['branch', '-D', 'other'],
      ['--git-dir', remote(), 'branch', '-D', 'feat'], ['--git-dir', remote(), 'branch', '-D', 'other']]) {
      try { git(...args); } catch { /* already gone */ }
    }
  });

  it('leaves another matching branch at the remote alone (push.default=matching)', async () => {
    git('branch', 'other');
    git('push', '-q', 'origin', 'refs/heads/other:refs/heads/other');
    const otherAtRemote = git('--git-dir', remote(), 'rev-parse', 'refs/heads/other').trim();
    git('checkout', '-q', 'other');
    git('commit', '-q', '--allow-empty', '--no-gpg-sign', '-m', 'other, not to be published');
    git('checkout', '-q', '-b', 'feat', 'main');
    git('push', '-q', '-u', 'origin', 'refs/heads/feat:refs/heads/feat');
    git('config', 'push.default', 'matching');
    // `feat` is not protected, so protectedOnly pushes it at once (red on main: undeclared).
    await vscode.workspace.getConfiguration('gongjubao').update('commitAndPush.pushDialog', 'protectedOnly', vscode.ConfigurationTarget.Global);

    write('feat.txt', 'feat\n');
    git('add', '--', 'feat.txt');
    const { repositories } = await api();
    await repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'Open Commit Message should focus an editor');
    await editor.edit((builder) => builder.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), 'feat commit'));
    const pushes: string[] = [];
    const watching = repositories.git.observe((record) => { if (record.args.includes('push')) pushes.push(`${record.args.join(' ')} -> ${record.exitCode} ${record.stderr}`); });
    void vscode.commands.executeCommand('gongjubao.commitAndPush');

    await waitFor(() => git('log', '-1', '--format=%s', 'feat').trim() === 'feat commit', 'the commit');
    const committed = git('rev-parse', 'feat').trim();
    await waitFor(() => git('--git-dir', remote(), 'rev-parse', 'refs/heads/feat').trim() === committed
      || git('--git-dir', remote(), 'rev-parse', 'refs/heads/other').trim() !== otherAtRemote, 'a push to reach the remote');
    // The executor tells its observers when the child has closed, a moment after the remote moved.
    await waitFor(() => pushes.length > 0, 'the push to be reported');
    watching.dispose();
    assert.equal(git('--git-dir', remote(), 'rev-parse', 'refs/heads/other').trim(), otherAtRemote, `another branch was published: ${JSON.stringify(pushes)}`);
    assert.ok(pushes.length > 0 && pushes.every((each) => each.includes('refs/heads/feat:refs/heads/feat')), `not the explicit push: ${JSON.stringify(pushes)}`);
  });

  /**
   * Commit and Push on `feat`, which tracks origin, with a remote `fork` that `remote.pushDefault` names and `configure`d
   * further. Under `never` the review opens only when git has no push target. `pushes` holds each push.
   */
  async function triangular(configure: () => void, check: (seen: { reviewed: boolean; pushes: string[]; fork: string; committed: string }) => void): Promise<void> {
    const fork = `${root()}-fork.git`;
    git('init', '-q', '--bare', fork);
    git('remote', 'add', 'fork', fork);
    try {
      git('checkout', '-q', '-b', 'feat', 'main');
      git('push', '-q', '-u', 'origin', 'refs/heads/feat:refs/heads/feat');
      const atOrigin = git('--git-dir', remote(), 'rev-parse', 'refs/heads/feat').trim();
      git('config', 'remote.pushDefault', 'fork');
      configure();
      await vscode.workspace.getConfiguration('gongjubao').update('commitAndPush.pushDialog', 'never', vscode.ConfigurationTarget.Global);
      write('feat.txt', 'feat\n');
      git('add', '--', 'feat.txt');
      const { repositories } = await api();
      await repositories.rescan();
      await vscode.commands.executeCommand('gongjubao.openCommitMessage');
      const editor = vscode.window.activeTextEditor;
      assert.ok(editor, 'Open Commit Message should focus an editor');
      await editor.edit((builder) => builder.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), 'feat commit'));
      const window = vscode.window as unknown as Record<string, unknown>;
      const pick = window.showQuickPick;
      let reviewed = false;
      window.showQuickPick = async () => { reviewed = true; return undefined; };
      const pushes: string[] = [];
      const watching = repositories.git.observe((record) => { if (record.args.includes('push')) pushes.push(record.args.join(' ')); });
      try {
        void vscode.commands.executeCommand('gongjubao.commitAndPush');
        await waitFor(() => git('log', '-1', '--format=%s', 'feat').trim() === 'feat commit', 'the commit');
        await waitFor(() => reviewed || pushes.length > 0, 'the review or a push');
      } finally {
        window.showQuickPick = pick;
        watching.dispose();
      }
      assert.equal(git('--git-dir', remote(), 'rev-parse', 'refs/heads/feat').trim(), atOrigin, `the commit reached origin: ${JSON.stringify(pushes)}`);
      check({ reviewed, pushes, fork, committed: git('rev-parse', 'feat').trim() });
    } finally {
      git('config', '--unset', 'remote.pushDefault');
      git('remote', 'remove', 'fork');
      rmSync(fork, { recursive: true, force: true });
    }
  }
  /** The one push went to the fork, and to the branch of the same name only. */
  const onlyToFork = ({ reviewed, pushes, fork, committed }: { reviewed: boolean; pushes: string[]; fork: string; committed: string }) => {
    assert.ok(!reviewed, 'the review was opened, with a push target and never');
    assert.ok(pushes.length === 1 && pushes[0]!.endsWith(' fork refs/heads/feat:refs/heads/feat'), `not the push to the fork alone: ${JSON.stringify(pushes)}`);
    assert.equal(git('--git-dir', fork, 'for-each-ref', '--format=%(refname) %(objectname)').trim(), `refs/heads/feat ${committed}`);
  };

  it('leaves origin alone in a triangular workflow, where git would push to the fork (remote.pushDefault)', async () => {
    let target = '';
    await triangular(() => { target = git('for-each-ref', '--format=%(push)', 'refs/heads/feat').trim(); }, (seen) => {
      // Before 2.98 git names no push target here, and the review asks. Git 2.98 names the branch at the fork.
      if (target === '') {
        assert.ok(seen.reviewed, `the review was not opened: ${JSON.stringify(seen.pushes)}`);
        assert.deepEqual(seen.pushes, []);
      } else {
        assert.equal(target, 'refs/remotes/fork/feat');
        onlyToFork(seen);
      }
    });
  });

  it('pushes to the fork alone where git names it as the push target (push.default=current)', () =>
    triangular(() => git('config', 'push.default', 'current'), onlyToFork));

  it('opens the review where git names no push target, though the setting is never', () =>
    triangular(() => {
      git('config', '--unset-all', 'remote.fork.fetch');
      assert.equal(git('for-each-ref', '--format=%(push)', 'refs/heads/feat').trim(), '', 'the control: no push target');
    }, ({ reviewed, pushes }) => {
      assert.ok(reviewed, `the review was not opened: ${JSON.stringify(pushes)}`);
      assert.deepEqual(pushes, []);
    }));

  it('reads a leftover pair of the old booleans as the code applied them: "only for protected" pushes feat at once', async () => {
    git('checkout', '-q', '-b', 'feat', 'main');
    git('push', '-q', '-u', 'origin', 'refs/heads/feat:refs/heads/feat');
    write('feat.txt', 'feat\n');
    git('add', '--', 'feat.txt');
    const { repositories } = await api();
    await repositories.rescan();
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'Open Commit Message should focus an editor');
    await editor.edit((builder) => builder.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), 'feat commit'));
    const window = vscode.window as unknown as Record<string, unknown>;
    const pick = window.showQuickPick;
    let reviewed = false;
    window.showQuickPick = async () => { reviewed = true; return undefined; };
    try {
      await withWorkspaceSettings({ 'gongjubao.showPushDialogForCommitAndPush': true, 'gongjubao.showPushDialogOnlyForProtected': true }, async () => {
        void vscode.commands.executeCommand('gongjubao.commitAndPush');
        await waitFor(() => git('log', '-1', '--format=%s', 'feat').trim() === 'feat commit', 'the commit');
        const committed = git('rev-parse', 'feat').trim();
        await waitFor(() => reviewed || git('--git-dir', remote(), 'rev-parse', 'refs/heads/feat').trim() === committed, 'the review or the push');
      });
    } finally {
      window.showQuickPick = pick;
    }
    assert.ok(!reviewed, 'the old "only for protected" on an unprotected branch opened the review');
  });
});
