import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, hideBranches, hideChanges, reset, write, git, root, waitFor, fileRows, subcommandOf } from '../support/harness';
import { ticketFor, type Plan, type PlanStep } from '../../../src/core/review/plan';

/** The commands that write, as the Git console records them; a read of the same name is left out below. */
const WRITES = new Set(['commit', 'push', 'pull', 'stash', 'checkout', 'switch', 'worktree', 'cherry-pick', 'rebase', 'reset', 'add', 'clean', 'restore', 'rm', 'update-index', 'branch']);
const READS = /^(stash (list|show)|worktree list|branch --format)/;

/**
 * Review mode, tier B: an operation of several git commands builds its plan first
 * and shows it on one page, with its own words, and each command runs on that page's ticket. At
 * level `some`, with a reviewer that approves at once and records what it was shown (the page's
 * own behaviour is IT-RVW-006's and E2E-RVW-006's), each operation asks exactly once per plan.
 *
 * @covers REQ-RVW-007
 */
describe('IT-RVW-007 — an operation of several commands is one reviewed plan', function () {
  this.timeout(60_000);
  const setting = () => vscode.workspace.getConfiguration('gongjubao');
  const remote = (): string => `${root()}-remote.git`;
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' };
  let away = '';
  let start = '';
  let shown: Plan[] = [];
  let restore: () => void = () => undefined;
  let fake: { level: () => string; review?: unknown } = { level: () => 'some' };
  /** What the quick picks answer (the remote branch Add Commits copies onto). */
  let picked: unknown = [];

  beforeEach(async () => {
    await hideChanges();
    await hideBranches();
    await reset();
    start = git('rev-parse', 'HEAD').trim();
    await setting().update('reviewMode', 'some', vscode.ConfigurationTarget.Global);
    // The auto-approver: the executor's reviewer swapped for one that records the plan and
    // answers Continue. A test seam only; nothing in the extension can reach it.
    const executor = (await api()).repositories.git as unknown as { reviewer: unknown };
    const real = executor.reviewer;
    shown = [];
    executor.reviewer = fake = {
      level: () => 'some',
      review: async (plan: Plan, executable: (step: PlanStep) => string) => {
        shown.push(plan);
        return ticketFor(plan, executable);
      },
    };
    restore = () => { executor.reviewer = real; };
    picked = [];
  });
  afterEach(async () => {
    restore();
    await setting().update('reviewMode', undefined, vscode.ConfigurationTarget.Global);
    if (away) rmSync(away, { recursive: true, force: true });
    away = '';
    rmSync(join(root(), '.git', 'hooks', 'pre-rebase'), { force: true });
    for (const args of [['rebase', '--abort'], ['checkout', '-q', '-f', 'main'], ['branch', '-D', 'other'], ['push', '-q', 'origin', '--delete', 'feature'], ['branch', '-r', '-d', 'origin/feature'], ['push', '-q', 'origin', '--delete', 'other'], ['branch', '-r', '-d', 'origin/other']]) {
      try {
        git(...args);
      } catch {
        // Not in that state.
      }
    }
    git('reset', '-q', '--hard', start);
    git('push', '-q', '--force', 'origin', 'HEAD:main');
    await reset();
  });

  /** Commit `base` locally and push it, then let somebody else push `remoteFiles` on top. */
  function remoteChanges(base: Record<string, string>, remoteFiles: Record<string, string>): void {
    for (const [name, text] of Object.entries(base)) write(name, text);
    git('add', '--', ...Object.keys(base));
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('push', '-q', 'origin', 'HEAD:main');
    away = mkdtempSync(join(tmpdir(), 'gongjubao-review-plans-'));
    execFileSync('git', ['clone', '-q', remote(), away], { env });
    for (const [name, text] of Object.entries(remoteFiles)) writeFileSync(join(away, name), text);
    for (const args of [['add', '-A'], ['-c', 'user.name=Else', '-c', 'user.email=e@t.invalid', 'commit', '-q', '--no-gpg-sign', '-m', 'remote'], ['push', '-q', 'origin', 'HEAD:main']]) {
      execFileSync('git', args, { cwd: away, env });
    }
  }

  /**
   * Level none: every write the command spawned, from its subcommand on, and the reads only a
   * page needs (the remote's URL, the hooks folder). The same list is what main spawns: the
   * control run of this file on main passes these cases unchanged.
   */
  async function writesAtNone(run: () => Promise<unknown>): Promise<string[]> {
    // The recording reviewer stays, at level none: a page asked for anyway would be recorded.
    fake.level = () => 'none';
    const { repositories } = await api();
    const spawned: string[] = [];
    const watching = repositories.git.observe((record) => {
      const from = record.args.slice(record.args.indexOf(subcommandOf(record.args)));
      // `--no-update-refs` only where git knows it (2.38+): left out, so the oldest git reads the same.
      const line = from.filter((arg) => arg !== '--no-update-refs').join(' ');
      // Normalised: the timestamped stash message, the temporary worktree's folder, commit ids.
      const normal = line.replace(/-m gongjubao: update .*$/, '-m gongjubao: update <label> <time>')
        .replace(/\S*\/publish-\S+/g, '<worktree>').replace(/\b[0-9a-f]{40}(?:[0-9a-f]{24})?\b/g, '<commit>');
      if ((WRITES.has(from[0] ?? '') && !READS.test(line)) || /remote get-url|--git-path hooks/.test(line)) spawned.push(normal);
    });
    try {
      await run();
    } finally {
      watching.dispose();
    }
    assert.equal(shown.length, 0, 'no page at level none');
    return spawned;
  }

  /** An untrusted workspace, as the executor sees it: every write refused at the spawn, and no page. */
  async function untrusted(run: () => Promise<unknown>): Promise<void> {
    const executor = (await api()).repositories.git as unknown as { trusted: () => boolean };
    const trusted = executor.trusted;
    executor.trusted = () => false;
    try {
      await run();
    } finally {
      executor.trusted = trusted;
    }
    assert.equal(shown.length, 0, 'no page in an untrusted workspace');
  }

  /** Run a command with every dialog answered by `answer` (or dismissed); what was said. */
  async function answered(command: string, answer: (text: string, items: unknown[]) => unknown, input?: string, ...args: unknown[]): Promise<string[]> {
    const { repositories } = await api();
    await repositories.rescan();
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { input: window.showInputBox, pick: window.showQuickPick, warn: window.showWarningMessage, info: window.showInformationMessage, error: window.showErrorMessage };
    const said: string[] = [];
    window.showInputBox = async () => input;
    window.showQuickPick = async () => picked;
    window.showWarningMessage = async (text: string, ...items: unknown[]) => { said.push(text); return answer(text, items); };
    window.showInformationMessage = async (text: string, ...items: unknown[]) => { said.push(text); return items.length > 0 ? answer(text, items) : undefined; };
    window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await vscode.commands.executeCommand(command, ...args);
    } finally {
      Object.assign(window, { showInputBox: saved.input, showQuickPick: saved.pick, showWarningMessage: saved.warn, showInformationMessage: saved.info, showErrorMessage: saved.error });
    }
    return said;
  }

  // `--no-update-refs` is there only where git knows it (2.38+, `replayArgs`): left out, so the oldest git reads the same.
  const argvs = (plan: Plan | undefined) => plan?.steps.map((step) => step.argv.filter((arg) => arg !== '--no-update-refs').slice(0, 2).join(' '));

  it('pull: one page, its own words, the remote and the refs named; the pull runs', async () => {
    remoteChanges({ 'f.txt': 'base\n' }, { 'f.txt': 'remote\n' });
    git('reset', '-q', '--hard', 'HEAD');
    const said = await answered('gongjubao.pull', () => undefined, 'main');
    assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), 'remote\n', `the pull did not run: ${JSON.stringify(said)}`);
    assert.equal(shown.length, 1, 'exactly one page');
    const [plan] = shown;
    assert.equal(plan?.operation, 'pull');
    assert.deepEqual(argvs(plan), ['pull --progress']);
    assert.equal(plan?.description.generic, false);
    assert.deepEqual(plan?.description.title, { message: 'Pull {0} into {1}', args: ['origin/main', 'main'] });
    assert.equal(plan?.touches.remote?.name, 'origin');
    assert.deepEqual(plan?.touches.refs, ['refs/heads/main', 'refs/remotes/origin/main']);
  });

  it('Smart Pull: the refused pull, then one page for setting aside and pulling; the changes come back', async () => {
    remoteChanges({ 'f.txt': 'base\n', 'g.txt': 'base\n' }, { 'f.txt': 'remote\n' });
    write('f.txt', 'mine\n');
    const said = await answered('gongjubao.pull', (_text, items) => items.find((item) => item === 'Smart Pull'), 'main');
    assert.equal(shown.length, 2, `the refused pull's page, then the Smart Pull's: ${JSON.stringify(shown.map((each) => each.description.title))}`);
    assert.deepEqual(argvs(shown[1]), ['stash push', 'pull --progress', 'stash pop']);
    // The pop is listed, display only; the two before it are the ticket's.
    assert.deepEqual(shown[1]?.steps.map((step) => step.displayOnly === true), [false, false, true]);
    assert.equal(ticketFor(shown[1] as Plan, () => 'git').spawns.length, 2);
    assert.deepEqual(shown[1]?.description.title, { message: 'Set your changes aside, pull {0}, put them back', args: ['origin/main'] });
    assert.ok(shown[1]?.touches.refs.includes('refs/stash'));
    assert.deepEqual(shown[1]?.touches.files, ['f.txt'], 'the files set aside are named');
    // The pull merged f.txt's remote change; putting the local change back conflicts, and the
    // stash is kept (REQ-SYN-022): what matters here is that every step ran on its ticket.
    assert.equal(git('rev-parse', 'HEAD').trim(), git('rev-parse', 'origin/main').trim(), `the pull did not run: ${JSON.stringify(said)}`);
    assert.equal(said.some((text) => text.includes('Refused')), false, JSON.stringify(said));
  });

  it('Force Pull: its confirmation, then one page for both steps; the files in the way are in a stash', async () => {
    remoteChanges({ 'f.txt': 'base\n' }, { 'f.txt': 'remote\n' });
    write('f.txt', 'mine\n');
    const said = await answered('gongjubao.pull', (_text, items) => items.find((item) => item === 'Force Pull' || item === 'Discard and Pull'), 'main');
    assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), 'remote\n', `the pull did not run: ${JSON.stringify(said)}`);
    assert.equal(shown.length, 2);
    assert.deepEqual(argvs(shown[1]), ['stash push', 'pull --progress']);
    assert.equal(shown[1]?.steps[0]?.argv.at(-1), ':(literal)f.txt');
    assert.deepEqual(shown[1]?.touches.files, ['f.txt']);
    assert.equal(git('show', 'stash@{0}:f.txt'), 'mine\n');
  });

  it('a declined page runs nothing (the control: the same pull at Cancel)', async () => {
    const executor = (await api()).repositories.git as unknown as { reviewer: { review: unknown } };
    executor.reviewer.review = async (plan: Plan) => { shown.push(plan); return 'cancel'; };
    remoteChanges({ 'f.txt': 'base\n' }, { 'f.txt': 'remote\n' });
    const before = git('rev-parse', 'HEAD').trim();
    const said = await answered('gongjubao.pull', () => undefined, 'main');
    assert.equal(shown.length, 1);
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'nothing ran');
    assert.deepEqual(said, [], 'a cancel is not an error');
  });

  it('rollback: one page with every step, named by what it does; the files are back', async () => {
    write('f.txt', 'base\n');
    write('g.txt', 'base\n');
    git('add', '--', 'f.txt', 'g.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two files');
    write('f.txt', 'staged\n');
    git('add', '--', 'f.txt');
    write('g.txt', 'unstaged\n');
    write('n.txt', 'added\n');
    git('add', '--', 'n.txt');
    const extension = await api();
    await extension.repositories.rescan();
    await waitFor(() => fileRows(extension.changes).length >= 3, 'the three rows');
    const rows = fileRows(extension.changes).filter((row) => ['f.txt', 'g.txt', 'n.txt'].includes(row.path));
    const said = await answered('gongjubao.rollback', (_text, items) => items.find((item) => item === 'Rollback'), undefined, rows[0], rows);
    assert.equal(shown.length, 1, `exactly one page: ${JSON.stringify(said)}`);
    const [plan] = shown;
    assert.equal(plan?.operation, 'rollback');
    assert.deepEqual(plan?.description.title, { message: 'Roll back {0} {0,choice,1#file|2#files}', args: [3] });
    assert.deepEqual(plan?.steps.map((step) => step.title?.message), [
      'Put the working tree back as the index has it', 'Put the files back as the last commit has them', 'Unstage the added files']);
    assert.deepEqual([...(plan?.touches.files ?? [])].sort(), ['f.txt', 'g.txt', 'n.txt']);
    assert.equal(git('status', '--porcelain=v1'), '?? n.txt\n', 'every step ran on its ticket; the added file stays, untracked');
  });

  it('rollback with its delete button: the deleting step is on the page and said to be final', async () => {
    write('u.txt', 'untracked\n');
    const extension = await api();
    await extension.repositories.rescan();
    await waitFor(() => fileRows(extension.changes).some((row) => row.path === 'u.txt'), 'the untracked row');
    const row = fileRows(extension.changes).find((each) => each.path === 'u.txt');
    await answered('gongjubao.rollback', (_text, items) => items.find((item) => typeof item === 'string' && item.startsWith('Delete 1 untracked file')), undefined, row, [row]);
    assert.equal(shown.length, 1);
    assert.deepEqual(shown[0]?.steps.map((step) => step.argv.slice(0, 2).join(' ')), ['clean -f']);
    assert.deepEqual(shown[0]?.steps[0]?.title, { message: 'Delete the added files', args: [] });
    assert.match(shown[0]?.description.result?.message ?? '', /cannot be undone/);
    assert.equal(git('status', '--porcelain=v1'), '', 'the file is gone');
  });

  /** The commit message editor holding `text`, as the commit commands read it. */
  async function messageOf(text: string): Promise<void> {
    await vscode.commands.executeCommand('gongjubao.openCommitMessage');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor, 'Open Commit Message should focus an editor');
    await editor.edit((builder) => builder.replace(new vscode.Range(0, 0, editor.document.lineCount, 0), text));
  }

  it('commit: one page, the message as its input, the files named; the commit is made', async () => {
    write('c.txt', 'c\n');
    git('add', '--', 'c.txt');
    await (await api()).repositories.rescan();
    await messageOf('reviewed commit');
    await answered('gongjubao.commit', () => undefined);
    assert.equal(git('log', '-1', '--format=%s').trim(), 'reviewed commit');
    assert.equal(shown.length, 1);
    assert.equal(shown[0]?.operation, 'commit');
    assert.deepEqual(shown[0]?.description.title, { message: 'Commit on {0}', args: ['main'] });
    assert.equal(shown[0]?.steps[0]?.stdin?.kind, 'message');
    assert.match(shown[0]?.steps[0]?.stdin?.text ?? '', /^reviewed commit/);
    assert.deepEqual(shown[0]?.touches.files, ['c.txt']);
  });

  it('Commit and Push without the push dialog: one page with the commit and the push; both run', async () => {
    await setting().update('commitAndPush.pushDialog', 'never', vscode.ConfigurationTarget.Global);
    try {
      write('p.txt', 'p\n');
      git('add', '--', 'p.txt');
      await (await api()).repositories.rescan();
      await messageOf('reviewed push');
      await answered('gongjubao.commitAndPush', () => undefined);
      assert.equal(git('--git-dir', remote(), 'log', '-1', '--format=%s', 'main').trim(), 'reviewed push', 'the push ran');
      assert.equal(shown.length, 1, 'one page for both');
      assert.deepEqual(argvs(shown[0]), ['commit --cleanup=strip', 'push --progress']);
      assert.deepEqual(shown[0]?.description.title, { message: 'Commit on {0} and push to {1}/{2}', args: ['main', 'origin', 'main'] });
      assert.equal(shown[0]?.steps[1]?.network, true);
      assert.equal(shown[0]?.touches.remote?.name, 'origin');
    } finally {
      await setting().update('commitAndPush.pushDialog', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it('Commit and Push at level none: the commit and the push main runs, and none of the page\'s reads', async () => {
    await setting().update('commitAndPush.pushDialog', 'never', vscode.ConfigurationTarget.Global);
    try {
      write('p.txt', 'p\n');
      git('add', '--', 'p.txt');
      await (await api()).repositories.rescan();
      await messageOf('unreviewed push');
      const writes = await writesAtNone(() => answered('gongjubao.commitAndPush', () => undefined));
      assert.deepEqual(writes, ['commit --cleanup=strip --file=-', 'push --progress --end-of-options origin refs/heads/main:refs/heads/main']);
      assert.equal(git('--git-dir', remote(), 'log', '-1', '--format=%s', 'main').trim(), 'unreviewed push', 'the push ran');
    } finally {
      await setting().update('commitAndPush.pushDialog', undefined, vscode.ConfigurationTarget.Global);
    }
  });

  it('commit in an untrusted workspace: no page, nothing committed', async () => {
    write('c.txt', 'c\n');
    git('add', '--', 'c.txt');
    await (await api()).repositories.rescan();
    await messageOf('untrusted commit');
    const head = git('rev-parse', 'HEAD').trim();
    await untrusted(() => answered('gongjubao.commit', () => undefined));
    assert.equal(git('rev-parse', 'HEAD').trim(), head);
  });

  it('pull at level none: the pull main runs, and none of the page\'s reads (the remote URL, the hooks folder)', async () => {
    remoteChanges({ 'f.txt': 'base\n' }, { 'f.txt': 'remote\n' });
    const writes = await writesAtNone(() => answered('gongjubao.pull', () => undefined, 'main'));
    assert.deepEqual(writes, ['pull --progress --end-of-options origin refs/heads/main']);
    assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), 'remote\n', 'the pull ran');
  });

  /** `other` changes line 1 of f.txt; main's working tree changes line 8, which git refuses to carry over. */
  function inTheWay(): void {
    const lines = (first: string, last: string) => `${first}\n2\n3\n4\n5\n6\n7\n${last}\n`;
    write('f.txt', lines('1', '8'));
    git('add', '--', 'f.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'f');
    git('branch', 'other');
    git('checkout', '-q', 'other');
    write('f.txt', lines('one', '8'));
    git('commit', '-q', '--no-gpg-sign', '-am', 'other');
    git('checkout', '-q', 'main');
    write('f.txt', lines('1', 'eight'));
  }
  const smart = (_text: string, items: unknown[]) => items.find((item) => item === 'Smart Checkout');

  it('Smart Checkout: the refused checkout, then one page for setting aside and checking out; the changes come back', async () => {
    inTheWay();
    const said = await answered('gongjubao.checkoutBranch', smart, undefined, 'other');
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'other', `the checkout did not run: ${JSON.stringify(said)}`);
    assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), 'one\n2\n3\n4\n5\n6\n7\neight\n', 'the change came back');
    assert.equal(git('stash', 'list'), '', 'the stash was popped');
    assert.equal(shown.length, 2, `the refused checkout's page, then the Smart Checkout's: ${JSON.stringify(shown.map((each) => each.description.title))}`);
    assert.equal(shown[0]?.operation, 'checkout');
    assert.deepEqual(shown[0]?.description.title, { message: 'Check out {0}', args: ['other'] });
    assert.equal(shown[1]?.operation, 'checkout');
    assert.deepEqual(argvs(shown[1]), ['stash push', 'switch --no-overwrite-ignore', 'stash pop']);
    assert.deepEqual(shown[1]?.steps.map((step) => step.displayOnly === true), [false, false, true]);
    assert.equal(ticketFor(shown[1] as Plan, () => 'git').spawns.length, 2);
    assert.deepEqual(shown[1]?.description.title, { message: 'Set your changes aside, check out {0}, put them back', args: ['other'] });
    assert.deepEqual(shown[1]?.touches.refs, ['HEAD', 'refs/stash']);
    assert.deepEqual(shown[1]?.touches.files, ['f.txt'], 'the files set aside are named');
  });

  it('Force Checkout: its confirmation, then one page with the stash and the checkout; the change is in the stash', async () => {
    inTheWay();
    const said = await answered('gongjubao.checkoutBranch', (_text, items) => items.find((item) => item === 'Force Checkout' || item === 'Discard and Check Out'), undefined, 'other');
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'other', `the checkout did not run: ${JSON.stringify(said)}`);
    assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), 'one\n2\n3\n4\n5\n6\n7\n8\n', 'the branch\'s file, the change set aside');
    assert.match(git('stash', 'list', '--format=%s'), /gongjubao: force checkout other backup/);
    assert.equal(git('show', 'stash@{0}:f.txt'), '1\n2\n3\n4\n5\n6\n7\neight\n');
    assert.equal(shown.length, 2, 'the refused checkout\'s page, then the Force Checkout\'s');
    assert.deepEqual(argvs(shown[1]), ['stash push', 'switch --no-overwrite-ignore']);
    assert.deepEqual(shown[1]?.description.title, { message: 'Set your changes aside and check out {0}', args: ['other'] });
  });

  it('Smart Checkout at level none: the writes main runs, and none of the page\'s reads', async () => {
    inTheWay();
    const writes = await writesAtNone(() => answered('gongjubao.checkoutBranch', smart, undefined, 'other'));
    assert.deepEqual(writes, [
      'switch --no-overwrite-ignore --end-of-options other',
      'stash push --include-untracked -m gongjubao: update <label> <time>',
      'switch --no-overwrite-ignore --end-of-options other',
      'stash pop --index --end-of-options stash@{0}',
    ]);
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'other');
  });

  it('Smart Checkout in an untrusted workspace: no page, still on main, the change where it was', async () => {
    inTheWay();
    await untrusted(() => answered('gongjubao.checkoutBranch', smart, undefined, 'other'));
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'main');
    assert.equal(readFileSync(join(root(), 'f.txt'), 'utf8'), '1\n2\n3\n4\n5\n6\n7\neight\n');
  });

  /** Two local commits, and `origin/feature` at the start, for Add Commits to Remote Branch. */
  function twoToPublish(): string[] {
    git('push', '-q', '--force', 'origin', `${start}:refs/heads/feature`);
    git('fetch', '-q', 'origin');
    const hashes: string[] = [];
    for (const name of ['p1', 'p2']) {
      write(`${name}.txt`, `${name}\n`);
      git('add', '--', `${name}.txt`);
      git('commit', '-q', '--no-gpg-sign', '-m', name);
      hashes.push(git('rev-parse', 'HEAD').trim());
    }
    picked = 'origin/feature';
    return hashes;
  }
  const addCommits = (_text: string, items: unknown[]) => items.find((item) => item === 'Add Commits');
  const worktrees = () => git('worktree', 'list').trim().split('\n').length;

  it('Add Commits to Remote Branch: one page with the worktree, the cherry-pick, the push and the cleanup; all run', async () => {
    const hashes = twoToPublish();
    const said = await answered('gongjubao.addCommitsToRemoteBranch', addCommits, undefined, ...hashes);
    assert.match(git('--git-dir', remote(), 'log', '--format=%s', 'feature'), /^p2\np1\n/, `the push did not run: ${JSON.stringify(said)}`);
    assert.equal(worktrees(), 1, 'the temporary worktree is gone');
    assert.equal(shown.length, 1, 'one page');
    const [plan] = shown;
    assert.equal(plan?.operation, 'publish');
    assert.deepEqual(argvs(plan), ['worktree add', 'cherry-pick --end-of-options', 'push --progress', 'cherry-pick --abort', 'worktree remove']);
    assert.deepEqual(plan?.recovery?.map((step) => step.argv.slice(0, 2).join(' ')), ['cherry-pick --abort', 'worktree remove']);
    assert.deepEqual(plan?.steps.map((step) => step.network), [false, false, true, false, false]);
    assert.deepEqual(plan?.description.title, { message: 'Copy {0} {0,choice,1#commit|2#commits} onto {1} and push', args: [2, 'origin/feature'] });
    assert.equal(plan?.touches.remote?.name, 'origin');
    assert.match(plan?.touches.outside?.[0] ?? '', /publish-/);
  });

  it('Add Commits at level none: the writes main runs, and none of the page\'s reads', async () => {
    const hashes = twoToPublish();
    const writes = await writesAtNone(() => answered('gongjubao.addCommitsToRemoteBranch', addCommits, undefined, ...hashes));
    assert.deepEqual(writes, [
      'worktree add -q --detach --end-of-options <worktree> origin/feature',
      'cherry-pick --end-of-options <commit> <commit>',
      'push --progress --end-of-options origin HEAD:refs/heads/feature',
      'cherry-pick --abort',
      'worktree remove --end-of-options <worktree>',
    ]);
    assert.match(git('--git-dir', remote(), 'log', '--format=%s', 'feature'), /^p2\np1\n/);
  });

  it('Add Commits in an untrusted workspace: no page, the remote branch and the worktrees as they were', async () => {
    const hashes = twoToPublish();
    await untrusted(() => answered('gongjubao.addCommitsToRemoteBranch', addCommits, undefined, ...hashes));
    assert.equal(git('--git-dir', remote(), 'rev-parse', 'feature').trim(), start);
    assert.equal(worktrees(), 1);
  });

  /** Three commits r1 to r3 on the branch `other` (main is protected, and a rewrite refused there); their ids, oldest first. */
  function threeCommits(): string[] {
    git('checkout', '-q', '-b', 'other');
    return ['r1', 'r2', 'r3'].map((name) => {
      write(`${name}.txt`, `${name}\n`);
      git('add', '--', `${name}.txt`);
      git('commit', '-q', '--no-gpg-sign', '-m', name);
      return git('rev-parse', 'HEAD').trim();
    });
  }
  const subjects = (count: number) => git('log', `-${count}`, '--format=%s').trim().split('\n');
  const drop = (_text: string, items: unknown[]) => items.find((item) => item === 'Drop Commits');

  it('Edit Commit Message of an older commit: one page with the three steps, the recovery and the checkout back; all run', async () => {
    const [, r2] = threeCommits();
    const said = await answered('gongjubao.editCommitMessage', () => undefined, 'reworded', r2);
    assert.deepEqual(subjects(3), ['r3', 'reworded', 'r1'], `the reword did not run: ${JSON.stringify(said)}`);
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'other');
    assert.equal(shown.length, 1, 'one page');
    const [plan] = shown;
    assert.equal(plan?.operation, 'rewrite');
    assert.deepEqual(argvs(plan), ['checkout --no-overwrite-ignore', 'commit --amend', 'rebase --no-autostash']);
    assert.deepEqual(plan?.recovery?.map((step) => step.argv.join(' ')), ['rebase --abort', 'checkout --no-guess other --']);
    assert.deepEqual(plan?.description.title, { message: 'Edit the message of {0}', args: [r2?.slice(0, 8)] });
    assert.equal(plan?.steps[1]?.stdin?.text, 'reworded');
    assert.deepEqual(plan?.steps.map((step) => step.title?.message), [
      'Detach HEAD at the commit to rewrite', 'Amend the commit with the new message', 'Replay the later commits and move the branch onto them']);
  });

  it('a rewrite whose step fails runs its recovery and the checkout back on the same ticket: no second page, HEAD on its branch again', async () => {
    const [, r2] = threeCommits();
    const before = git('rev-parse', 'HEAD').trim();
    // pre-rebase refuses, so the third step fails with HEAD detached at the amended commit.
    const hook = join(root(), '.git', 'hooks', 'pre-rebase');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n');
    chmodSync(hook, 0o755);
    // Any page after the first is declined: on main the checkout back was its own page, and
    // declining it left HEAD detached.
    const executor = (await api()).repositories.git as unknown as { reviewer: { review: unknown } };
    executor.reviewer.review = async (plan: Plan, executable: (step: PlanStep) => string) => {
      shown.push(plan);
      return shown.length === 1 ? ticketFor(plan, executable) : 'cancel';
    };
    await answered('gongjubao.editCommitMessage', () => undefined, 'reworded', r2);
    assert.equal(shown.length, 1, `one page: ${JSON.stringify(shown.map((each) => each.description.title))}`);
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'other', 'HEAD is on its branch again');
    assert.equal(git('rev-parse', 'HEAD').trim(), before, 'the branch is where it was');
  });

  it('Edit Commit Message at level none: the writes main runs, and none of the page\'s reads', async () => {
    const [, r2] = threeCommits();
    const writes = await writesAtNone(() => answered('gongjubao.editCommitMessage', () => undefined, 'reworded', r2));
    assert.deepEqual(writes, [
      'checkout --no-overwrite-ignore --detach <commit> --',
      'commit --amend --only --file=- --cleanup=verbatim',
      'rebase --no-autostash --onto HEAD --end-of-options <commit> other',
    ]);
    assert.deepEqual(subjects(3), ['r3', 'reworded', 'r1']);
  });

  it('Edit Commit Message in an untrusted workspace: no page, history and HEAD as they were', async () => {
    const [, r2] = threeCommits();
    const before = git('rev-parse', 'HEAD').trim();
    await untrusted(() => answered('gongjubao.editCommitMessage', () => undefined, 'reworded', r2));
    assert.equal(git('rev-parse', 'HEAD').trim(), before);
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'other');
  });

  it('Squash Commits: one page with the four steps; the two commits become one', async () => {
    const [, r2, r3] = threeCommits();
    await answered('gongjubao.squashCommits', () => undefined, 'squashed', r3, r2);
    assert.deepEqual(subjects(2), ['squashed', 'r1']);
    assert.equal(shown.length, 1);
    assert.equal(shown[0]?.operation, 'rewrite');
    assert.deepEqual(argvs(shown[0]), ['checkout --no-overwrite-ignore', 'reset --soft', 'commit --file=-', 'rebase --no-autostash']);
    assert.deepEqual(shown[0]?.description.title, { message: 'Squash {0} commits on {1}', args: [2, 'other'] });
  });

  it('Drop Commits: one page, its own words; the commit is gone', async () => {
    const [, r2] = threeCommits();
    await answered('gongjubao.dropCommits', drop, undefined, r2);
    assert.deepEqual(subjects(2), ['r3', 'r1']);
    assert.equal(shown.length, 1);
    assert.equal(shown[0]?.operation, 'rewrite');
    // Other branches stay where they are (`--no-update-refs`, git 2.38 and later, left out so
    // the oldest git reads the same); `--no-autostash`: a dirty tree is Stash and Continue's, never
    // git's autostash.
    assert.deepEqual(shown[0]?.steps[0]?.argv.filter((arg) => arg !== '--no-update-refs').slice(0, 3), ['rebase', '--no-autostash', '--onto']);
    assert.deepEqual(shown[0]?.description.title, { message: 'Drop {0} {0,choice,1#commit|2#commits} from {1}', args: [1, 'other'] });
  });

  it('Interactive Rebase: the plan capture asks nothing, the rebase is one page with its editors\' environment; the plan runs', async () => {
    const [r1, r2, r3] = threeCommits();
    const extension = await api();
    const editor = extension.rebaseEditor as { edit: unknown };
    const edit = editor.edit;
    editor.edit = async () => ({ todo: `pick ${r1} r1\ndrop ${r2} r2\npick ${r3} r3\n`, messages: [] });
    try {
      await answered('gongjubao.interactiveRebase', () => undefined, undefined, r1);
    } finally {
      editor.edit = edit;
    }
    assert.deepEqual(subjects(2), ['r3', 'r1']);
    assert.equal(shown.length, 1);
    assert.equal(shown[0]?.operation, 'rewrite');
    assert.deepEqual(argvs(shown[0]), ['rebase -i']);
    assert.ok(Object.keys(shown[0]?.steps[0]?.env ?? {}).includes('GIT_SEQUENCE_EDITOR'), JSON.stringify(shown[0]?.steps[0]?.env));
    assert.deepEqual(shown[0]?.description.title, { message: 'Rebase {0} interactively', args: ['other'] });
  });

  /** On an orphan branch `other`: a root commit and two after it, `root`, `x`, `y`; their hashes. */
  const threeFromRoot = (): string[] => {
    git('checkout', '-q', '--orphan', 'other');
    git('rm', '-rfq', '.');
    return ['root', 'x', 'y'].map((name) => {
      write(`${name}.txt`, `${name}\n`);
      git('add', '--', `${name}.txt`);
      git('commit', '-q', '--no-gpg-sign', '-m', name);
      return git('rev-parse', 'HEAD').trim();
    });
  };
  const rootOf = () => git('rev-list', '--max-parents=0', 'HEAD').trim();

  it('Interactive Rebase from a root commit: `rebase -i --root`, the root in the editor\'s plan (rootsweep)', async () => {
    // Before: the base was `<root>^`, which does not exist.
    const [root0, x, y] = threeFromRoot();
    const extension = await api();
    const editor = extension.rebaseEditor as { edit: unknown };
    const edit = editor.edit;
    let offered = '';
    editor.edit = async (todo: unknown) => {
      offered = JSON.stringify(todo);
      return { todo: `pick ${root0} root\ndrop ${x} x\npick ${y} y\n`, messages: [] };
    };
    let said: string[] = [];
    try {
      said = await answered('gongjubao.interactiveRebase', () => undefined, undefined, root0);
    } finally {
      editor.edit = edit;
    }
    assert.ok(offered.includes(root0?.slice(0, 7) ?? '-'), `the root is in the plan offered: ${offered} ${JSON.stringify(said)}`);
    assert.deepEqual(subjects(2), ['y', 'root']);
    // `--no-autostash` since #173 13A: a dirty tree is the guard's, which offers Stash and Continue.
    assert.deepEqual(shown.map((plan) => plan.steps[0]?.argv.slice(0, 4).join(' ')), ['rebase -i --no-autostash --root']);
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'other');
  });

  it('Squash Commits over a root commit: the squashed commit is the root (rootsweep)', async () => {
    // Before: `reset --soft <root>^`, which does not exist.
    const [root0, x] = threeFromRoot();
    const said = await answered('gongjubao.squashCommits', () => undefined, 'squashed', x, root0);
    assert.deepEqual(subjects(2), ['y', 'squashed'], JSON.stringify(said));
    assert.equal(rootOf(), git('rev-parse', 'HEAD~1').trim(), 'the squashed commit is the root');
    assert.deepEqual(git('ls-tree', '--name-only', 'HEAD~1').trim().split('\n'), ['root.txt', 'x.txt']);
    assert.equal(shown[0]?.steps[0]?.argv.slice(0, 3).join(' '), 'checkout --no-overwrite-ignore --orphan');
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'other');
    assert.equal(git('for-each-ref', '--format=%(refname)', 'refs/heads/gongjubao-*').trim(), '', 'no orphan branch left');
  });

  it('Squash Commits over a root commit never overwrites an ignored file the squashed commits track', async () => {
    // The orphan pivot was `checkout --orphan <b> <at>`, without `--no-overwrite-ignore`: an ignored x.log
    // that `at` tracks was overwritten, exit 0, no message (git 2.56), and the replayed `y`, which stops
    // tracking it, then deleted it. `root` tracks x.log, `x` keeps it, `y` stops tracking it.
    const exclude = join(root(), '.git', 'info', 'exclude');
    const excluded = readFileSync(exclude, 'utf8');
    const log = join(root(), 'x.log');
    try {
      writeFileSync(exclude, `${excluded}*.log\n`);
      git('checkout', '-q', '--orphan', 'other');
      git('rm', '-rfq', '.');
      const hashes = ['root', 'x', 'y'].map((name) => {
        write(`${name}.txt`, `${name}\n`);
        git('add', '--', `${name}.txt`);
        if (name === 'root') { writeFileSync(log, 'theirs\n'); git('add', '-f', 'x.log'); }
        if (name === 'y') git('rm', '-q', '--cached', 'x.log');
        git('commit', '-q', '--no-gpg-sign', '-m', name);
        return git('rev-parse', 'HEAD').trim();
      });
      writeFileSync(log, 'precious\n');
      const said = await answered('gongjubao.squashCommits', () => undefined, 'squashed', hashes[1], hashes[0]);
      assert.equal(existsSync(log) ? readFileSync(log, 'utf8') : '(gone)', 'precious\n', `the ignored x.log was lost: ${JSON.stringify(said)}`);
      assert.deepEqual(subjects(3), ['y', 'x', 'root'], 'refused, so nothing was rewritten');
      assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'other');
    } finally {
      rmSync(log, { force: true });
      writeFileSync(exclude, excluded);
    }
  });

  it('Drop Selected Changes: one page of six steps naming the selected file (the added file only cleaned, N1 of piv); its change leaves the commit', async () => {
    git('checkout', '-q', '-b', 'other');
    write('a.txt', 'a\n');
    write('b.txt', 'b\n');
    git('add', '--', 'a.txt', 'b.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two');
    const two = git('rev-parse', 'HEAD').trim();
    const one = git('rev-parse', 'HEAD~1').trim();
    await answered('gongjubao.dropSelectedChanges', (_text, items) => items.find((item) => item === 'Drop Selected Changes'), undefined, two, 'a.txt');
    assert.equal(git('show', '--format=', '--name-only', 'HEAD').trim(), 'b.txt', 'only b.txt is left in the commit');
    assert.equal(shown.length, 1);
    assert.equal(shown[0]?.operation, 'rewrite');
    assert.equal(shown[0]?.steps.length, 6);
    assert.deepEqual(shown[0]?.touches.files, ['a.txt']);
    // The files changed in that commit, so a row opens the commit's change to them.
    assert.deepEqual(shown[0]?.touches.change, { left: one, right: two });
  });

  it('Reset to Remote of a diverged local branch: one page with the reset and the checkout; both run', async () => {
    git('checkout', '-q', '-b', 'other');
    write('o.txt', 'local\n');
    git('add', '--', 'o.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'local');
    git('checkout', '-q', 'main');
    git('push', '-q', '--force', 'origin', `${start}:refs/heads/other`);
    git('fetch', '-q', 'origin');
    const said = await answered('gongjubao.checkoutBranch', (_text, items) => items.find((item) => item === 'Reset to Remote'), undefined, 'origin/other');
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'other', `the checkout did not run: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'HEAD').trim(), start, 'other is where origin/other is');
    assert.equal(shown.length, 1, `one page: ${JSON.stringify(shown.map((each) => each.description.title))}`);
    assert.equal(shown[0]?.operation, 'checkout');
    assert.deepEqual(argvs(shown[0]), ['branch --force', 'switch --no-overwrite-ignore']);
    assert.deepEqual(shown[0]?.description.title, { message: 'Reset {0} to {1} and check it out', args: ['other', 'origin/other'] });
    assert.deepEqual(shown[0]?.touches.refs, ['HEAD', 'refs/heads/other']);
  });

  it('Undo Commit of a root commit: one page with its three commands; the branch has no commit, the files stay', async () => {
    git('checkout', '-q', '--orphan', 'other');
    git('rm', '-rfq', '.');
    write('root.txt', 'root\n');
    git('add', '--', 'root.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'root');
    const root0 = git('rev-parse', 'HEAD').trim();
    try {
      const said = await answered('gongjubao.undoCommit', () => undefined, undefined, root0);
      assert.equal(shown.length, 1, `one page: ${JSON.stringify(said)}`);
      assert.equal(shown[0]?.operation, 'rewrite');
      assert.deepEqual(argvs(shown[0]), ['update-ref --end-of-options', 'update-ref -d', 'reset']);
      assert.deepEqual(shown[0]?.steps.map((step) => step.title?.message), [
        'Keep the commit under a backup reference', 'Delete the branch, which leaves it with no commit', 'Unstage everything, keeping the files as they are']);
      assert.deepEqual(shown[0]?.description.title, { message: 'Undo {0}', args: [root0.slice(0, 8)] });
      assert.throws(() => git('rev-parse', '--verify', '--quiet', 'refs/heads/other'), 'the branch has no commit');
      assert.equal(readFileSync(join(root(), 'root.txt'), 'utf8'), 'root\n', 'the file stays');
      assert.match(git('for-each-ref', '--format=%(objectname)', 'refs/gongjubao/'), new RegExp(root0), 'the commit is kept');
    } finally {
      for (const ref of git('for-each-ref', '--format=%(refname)', 'refs/gongjubao/').trim().split('\n').filter(Boolean)) git('update-ref', '-d', ref);
      rmSync(join(root(), 'root.txt'), { force: true });
    }
  });

  it('Drop Selected Changes of a root commit: one page that starts on an orphan branch, and the root keeps the other file', async () => {
    git('checkout', '-q', '--orphan', 'other');
    git('rm', '-rfq', '.');
    write('a.txt', 'a\n');
    write('b.txt', 'b\n');
    git('add', '--', 'a.txt', 'b.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'root');
    const lone = git('rev-parse', 'HEAD').trim();
    // Before: the commit's files were listed without --root, none for a root commit, so the command said
    // "Extracting every file would leave the original commit empty" and planned nothing.
    const said = await answered('gongjubao.dropSelectedChanges', (_text, items) => items.find((item) => item === 'Drop Selected Changes'), undefined, lone, 'a.txt');
    assert.equal(shown.length, 1, `one page: ${JSON.stringify(said)}`);
    assert.equal(shown[0]?.steps[0]?.argv.slice(0, 3).join(' '), 'checkout --no-overwrite-ignore --orphan');
    assert.ok(!JSON.stringify(shown[0]?.steps).includes(`${lone}^`), 'no step names the root\'s parent');
    assert.deepEqual(shown[0]?.touches.change?.right, lone);
    assert.deepEqual(git('ls-tree', '--name-only', 'HEAD').trim().split('\n'), ['b.txt'], 'the root keeps b.txt only');
    assert.equal(git('rev-parse', '--abbrev-ref', 'HEAD').trim(), 'other');
    assert.equal(git('for-each-ref', '--format=%(refname)', 'refs/heads/gongjubao-partial-*').trim(), '', 'no orphan branch left');
  });

  it('Rebase with Edit commits before rebasing: the editor, then one page with the rebase and its editors\' environment; the plan runs', async () => {
    const [r1, r2, r3] = threeCommits();
    const extension = await api();
    const editor = extension.rebaseEditor as { edit: unknown };
    const edit = editor.edit;
    editor.edit = async () => ({ todo: `pick ${r1} r1\ndrop ${r2} r2\npick ${r3} r3\n`, messages: [] });
    picked = [{ label: 'Edit commits before rebasing', id: 'interactive', reason: null }];
    try {
      await answered('gongjubao.rebase', () => undefined, undefined, start);
    } finally {
      editor.edit = edit;
    }
    assert.deepEqual(subjects(2), ['r3', 'r1']);
    assert.equal(shown.length, 1);
    assert.equal(shown[0]?.operation, 'rewrite');
    assert.equal(shown[0]?.steps.length, 1);
    assert.ok(shown[0]?.steps[0]?.argv.includes('--interactive'), JSON.stringify(shown[0]?.steps[0]?.argv));
    assert.ok(Object.keys(shown[0]?.steps[0]?.env ?? {}).includes('GIT_SEQUENCE_EDITOR'));
    assert.deepEqual(shown[0]?.description.title, { message: 'Rebase {0} onto {1} with the plan you edited', args: ['other', start] });
  });

  it('Extract Selected Changes: one page of seven steps naming the selected file; it becomes its own commit', async () => {
    git('checkout', '-q', '-b', 'other');
    write('a.txt', 'a\n');
    write('b.txt', 'b\n');
    git('add', '--', 'a.txt', 'b.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'two');
    const two = git('rev-parse', 'HEAD').trim();
    const one = git('rev-parse', 'HEAD~1').trim();
    await answered('gongjubao.extractSelectedChanges', () => undefined, 'extracted', two, 'a.txt');
    assert.deepEqual(subjects(2), ['extracted', 'two']);
    assert.equal(git('show', '--format=', '--name-only', 'HEAD').trim(), 'a.txt');
    assert.equal(shown.length, 1);
    assert.equal(shown[0]?.operation, 'rewrite');
    assert.equal(shown[0]?.steps.length, 7);
    assert.deepEqual(shown[0]?.touches.files, ['a.txt']);
    // The files changed in that commit, so a row opens the commit's change to them.
    assert.deepEqual(shown[0]?.touches.change, { left: one, right: two });
  });

  it('Undo of an Edit Commit Message reads the repository as it is now, not as the one held since before the reword last saw it', async () => {
    // Without the fix the reword's rescan makes a new repository object, and the command still held the
    // old one, whose last refresh had read the detached HEAD of the reword's middle step. Undo built its plan
    // from that object's branch, null: `rebase --onto HEAD <hash> null`, and the executor's review check threw
    // "Cannot read properties of null (reading 'startsWith')" in the Undo's unawaited handler, so nothing ran.
    // That last refresh is played here by setting the held object's branch to null once the rescan has replaced it.
    const [, r2] = threeCommits();
    const { repositories } = await api();
    await repositories.rescan();
    const manager = repositories as unknown as { atRoot: (root: string) => { state: { branch: string | null } } | undefined };
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { input: window.showInputBox, pick: window.showQuickPick, warn: window.showWarningMessage, info: window.showInformationMessage, error: window.showErrorMessage };
    const said: string[] = [];
    let held: { state: { branch: string | null } } | undefined;
    let replaced = false;
    window.showInputBox = async () => {
      held = manager.atRoot(root());
      return 'reworded';
    };
    window.showQuickPick = async () => picked;
    window.showWarningMessage = async (text: string) => void said.push(`warning: ${text}`);
    window.showErrorMessage = async (text: string) => void said.push(`error: ${text}`);
    window.showInformationMessage = async (text: string, ...items: unknown[]) => {
      said.push(`info: ${text}`);
      if (!items.includes('Undo') || !held) return undefined;
      replaced = manager.atRoot(root()) !== held;
      held.state = { ...held.state, branch: null };
      return 'Undo';
    };
    try {
      await vscode.commands.executeCommand('gongjubao.editCommitMessage', r2);
      await waitFor(() => subjects(3).join(' ') === 'r3 r2 r1', `the Undo to put the old message back (said ${JSON.stringify(said)})`);
    } finally {
      Object.assign(window, { showInputBox: saved.input, showQuickPick: saved.pick, showWarningMessage: saved.warn, showInformationMessage: saved.info, showErrorMessage: saved.error });
    }
    assert.ok(replaced, 'the control: the reword\'s rescan replaced the held repository object');
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'other');
    assert.deepEqual(argvs(shown[1]), ['checkout --no-overwrite-ignore', 'commit --amend', 'rebase --no-autostash']);
    assert.equal(shown[1]?.steps[2]?.argv.at(-1), 'other', 'the Undo rebases the branch, not null');
  });

  it('Undo of an Edit Commit Message: its own one page, the same three steps; the old message is back', async () => {
    const [, r2] = threeCommits();
    // The Undo runs after the command has returned and `answered` has put the dialogs back: what it
    // says then is recorded here, so a timeout names it.
    const window = vscode.window as unknown as Record<string, unknown>;
    const real = { warn: window.showWarningMessage, info: window.showInformationMessage, error: window.showErrorMessage };
    const late: string[] = [];
    window.showWarningMessage = async (text: string) => void late.push(`warning: ${text}`);
    window.showInformationMessage = async (text: string) => void late.push(`info: ${text}`);
    window.showErrorMessage = async (text: string) => void late.push(`error: ${text}`);
    try {
      await answered('gongjubao.editCommitMessage', (_text, items) => items.find((item) => item === 'Undo'), 'reworded', r2);
      await waitFor(() => subjects(3).join(' ') === 'r3 r2 r1', 'the Undo to put the old message back').catch(async (error: Error) => {
        type Held = { root: string; state: { operation: string; branch: string | null } };
        const held = ((await api()).repositories as unknown as { all: Held[] }).all.find((each) => each.root === root());
        throw new Error(`${error.message}; said after ${JSON.stringify(late)}; pages ${shown.length}; subjects ${subjects(3).join(' ')}; `
          + `branch ${git('branch', '--show-current').trim()}; status ${JSON.stringify(git('status', '--porcelain'))}; `
          + `the extension's state ${held?.state.operation} on ${held?.state.branch}; reflog ${JSON.stringify(git('reflog', '-8', '--format=%gs'))}`, { cause: error });
      });
    } finally {
      Object.assign(window, { showWarningMessage: real.warn, showInformationMessage: real.info, showErrorMessage: real.error });
    }
    assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'other');
    assert.equal(shown.length, 2, 'the reword\'s page, then the Undo\'s');
    assert.deepEqual(argvs(shown[1]), ['checkout --no-overwrite-ignore', 'commit --amend', 'rebase --no-autostash']);
    assert.match(shown[1]?.steps[1]?.stdin?.text ?? '', /^r2\n?$/);
  });
});
