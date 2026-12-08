import * as assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, readdirSync, readlinkSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import * as vscode from 'vscode';
import { spawn, type ChildProcess } from 'node:child_process';
import { skipBecause, api, git, quiesce, reset, root, waitFor, write } from '../support/harness';
import { offerToRemoveLeftLocks } from '../../../src/git/operations';

/**
 * Notifications and progress through the real operations (REQ-NTF-002, 003, 011, 012).
 *
 * `failureNotification`, `percentComplete` and `cancellationReport` were unit-tested and called
 * by nothing: a failed rebase said "stopped" without naming its repository,
 * a multi-commit cherry-pick showed no count, and a cancelled one said nothing about what had
 * landed. `shouldNotify` and `needsProgress` were deleted: fetch never notifies on success, and
 * nothing estimates durations.
 */

const window = vscode.window as unknown as Record<string, unknown>;
type Shown = { kind: 'info' | 'warning' | 'error'; text: string; buttons: string[] };

/**
 * Run `body` with every message captured and dismissed, and quick picks answered with none;
 * with `until`, the capture stays until it holds, for messages shown after `body` returns.
 */
async function capturing(
  body: () => Promise<unknown>,
  extra: Record<string, unknown> = {},
  answer: (text: string, buttons: string[]) => string | undefined = () => undefined,
  until?: (shown: Shown[]) => boolean,
): Promise<Shown[]> {
  const shown: Shown[] = [];
  const keys = ['showInformationMessage', 'showWarningMessage', 'showErrorMessage', 'showQuickPick', ...Object.keys(extra)];
  const saved = Object.fromEntries(keys.map((key) => [key, window[key]]));
  const capture = (kind: Shown['kind']) => async (text: string, ...rest: unknown[]) => {
    const buttons = rest.filter((each): each is string => typeof each === 'string');
    shown.push({ kind, text, buttons });
    return answer(text, buttons);
  };
  Object.assign(window, {
    showInformationMessage: capture('info'),
    showWarningMessage: capture('warning'),
    showErrorMessage: capture('error'),
    showQuickPick: async (_items: unknown, options?: { canPickMany?: boolean }) => (options?.canPickMany ? [] : undefined),
    ...extra,
  });
  try {
    await body();
    // The text is read at the timeout, so it is what had arrived by then, with the locks as they stand.
    if (until) await waitFor(() => until(shown), () => `the messages after the command returned, so far ${JSON.stringify(shown)}; locks: ${lockReport()}`);
  } finally {
    Object.assign(window, saved);
  }
  return shown;
}

/** The label of a repository at the workspace folder's root (src/core/workspace/identity.ts). */
const label = (): string => 'workspace';
/**
 * Every lock where a stopped git leaves one: the top of the git directory and the ref store's
 * own directory (an empty `reftable/tables.list.lock` a top-only listing never sees
 * stops every later git on the sha256Reftable label). Its own walk, not the extension's
 * `lockFiles`, so a place the extension misses fails here instead of passing with it.
 */
const lockFiles = (): string[] => ['.', 'refs', 'reftable']
  .flatMap((sub) => (existsSync(gitPath(sub)) ? readdirSync(gitPath(sub), { recursive: sub !== '.' }).map((name) => join(sub, String(name))) : []))
  .filter((name) => name.endsWith('.lock'));
/** Where the ref store keeps its locks: `reftable/` on the sha256Reftable label, `refs/heads/` elsewhere. */
const refStoreLock = (): string => join(existsSync(gitPath('reftable')) ? 'reftable' : join('refs', 'heads'), 'injected-ref.lock');
const head = (): string => git('rev-parse', 'HEAD').trim();
/**
 * The processes that have `path` open, as `pid comm args` (Linux: /proc; elsewhere none are
 * seen). git keeps a lock file open while it holds the lock, so a holder named here is alive.
 */
function holdersOf(path: string): string[] {
  if (process.platform !== 'linux') return [];
  const found: string[] = [];
  for (const pid of readdirSync('/proc').filter((entry) => /^\d+$/.test(entry))) {
    try {
      if (!readdirSync(`/proc/${pid}/fd`).some((fd) => readlinkSync(`/proc/${pid}/fd/${fd}`) === path)) continue;
      const args = readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0').join(' ').trim();
      found.push(`${pid} ${readFileSync(`/proc/${pid}/comm`, 'utf8').trim()} ${args}`);
    } catch {
      // Gone meanwhile, or another user's.
    }
  }
  return found;
}
/**
 * Each lock, its size and age, and who holds it, for a failure message. Gate C's IT-NTF-012
 * timed out with an `index.lock` that stayed about 35 s and then went, and nothing said whose it was.
 */
function lockReport(): string {
  const locks = lockFiles();
  if (locks.length === 0) return 'none';
  return locks.map((name) => {
    const path = gitPath(name);
    try {
      const { size, mtimeMs } = statSync(path);
      const holders = holdersOf(path);
      return `${name} (${size} bytes, ${Math.round(Date.now() - mtimeMs)} ms old, ${holders.length > 0 ? `held by ${holders.join('; ')}` : 'no holder'})`;
    } catch {
      return `${name} (gone)`;
    }
  }).join(', ');
}
/** How long the clean-up waits for a lock's holder to let go: past the ~35 s gate C's held one. */
const HOLDER_WAIT_MS = 45_000;
const gitPath = (name: string): string => {
  const path = git('rev-parse', '--git-path', name).trim();
  return isAbsolute(path) ? path : join(root(), path);
};

/** Three commits on `side`, each adding its own file, for `main` to cherry-pick. */
function threeOnSide(): string[] {
  git('checkout', '-q', '-b', 'side');
  for (const n of [1, 2, 3]) {
    write(`picked-${n}.txt`, `${n}\n`);
    git('add', '--', `picked-${n}.txt`);
    git('commit', '-q', '--no-gpg-sign', '-m', `pick ${n}`);
  }
  const hashes = git('rev-list', '--reverse', 'main..side').trim().split('\n');
  git('checkout', '-q', 'main');
  return hashes;
}

/**
 * No lock outlives the test, so one failure cannot fail every later suite on `index.lock`
 * (gate C: 26). A lock still held is waited for; one with no holder is stale and removed. A lock
 * held past the wait fails here, naming its holder, instead of the next suite's hooks failing blind.
 */
async function releaseLocks(): Promise<void> {
  const held = () => lockFiles().filter((name) => holdersOf(gitPath(name)).length > 0);
  await waitFor(() => held().length === 0, () => `the lock holders to let go: ${lockReport()}`, HOLDER_WAIT_MS);
  for (const name of lockFiles()) rmSync(gitPath(name), { force: true });
}

async function cleanUp(): Promise<void> {
  await releaseLocks();
  for (const args of [['rebase', '--abort'], ['cherry-pick', '--quit'], ['checkout', '-q', '--force', 'main']]) {
    try {
      git(...args);
    } catch {
      // Not in that state.
    }
  }
  for (const branch of ['side', 'topic', 'base']) {
    try {
      git('branch', '-D', branch);
    } catch {
      // Not created.
    }
  }
  rmSync(gitPath('hooks/post-commit'), { force: true });
}

/**
 * IT-NTF-002 — a failed rebase names its repository and offers the console.
 *
 * @covers REQ-NTF-002
 */
describe('IT-NTF-002 — a failed rebase names the operation, the repository and git, with the console action', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    await cleanUp();
    await reset();
  });

  it('shows an error "Could not rebase onto base" naming the repository, with Show details in console', async () => {
    git('checkout', '-q', '-b', 'base');
    write('clash.txt', 'from base\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'on base');
    git('checkout', '-q', 'main');
    git('checkout', '-q', '-b', 'topic');
    write('clash.txt', 'from topic\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'on topic');
    await (await api()).repositories.rescan();

    const shown = await capturing(() => Promise.resolve(vscode.commands.executeCommand('gongjubao.rebase', 'base')));
    assert.ok(existsSync(gitPath('rebase-merge')), 'the control: the rebase really stopped');
    const errors = shown.filter((each) => each.kind === 'error');
    assert.equal(errors.length, 1, JSON.stringify(shown));
    const [error] = errors as [Shown];
    assert.match(error.text, /^Could not rebase onto base in workspace\. /);
    assert.ok(error.text.includes(label()), `names the repository: ${error.text}`);
    assert.match(error.text, /clash\.txt|could not apply/i, 'carries git\'s own words');
    assert.deepEqual(error.buttons, ['Show details in console']);
  });
});

/**
 * IT-NTF-003 — a fetch that brings nothing produces no notification.
 *
 * @covers REQ-NTF-003
 */
describe('IT-NTF-003 — a fetch that changes nothing says nothing', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());

  it('fetches (FETCH_HEAD is rewritten) and shows no message at all', async () => {
    const fetchHead = gitPath('FETCH_HEAD');
    rmSync(fetchHead, { force: true });
    const shown = await capturing(() => Promise.resolve(vscode.commands.executeCommand('gongjubao.fetch')));
    assert.ok(existsSync(fetchHead), 'the control: the fetch really ran (FETCH_HEAD written again)');
    assert.deepEqual(shown, []);
  });
});

/**
 * IT-NTF-011 — a multi-commit cherry-pick reports each commit, counted, and fills the bar.
 *
 * @covers REQ-NTF-011
 */
describe('IT-NTF-011 — cherry-picking three commits reports 1/3, 2/3, 3/3', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    await cleanUp();
    await reset();
  });

  it('reports each landed commit by subject and count, and the increments add up to 100', async () => {
    const hashes = threeOnSide();
    const reports: Array<{ message?: string; increment?: number }> = [];
    await capturing(() => Promise.resolve(vscode.commands.executeCommand('gongjubao.cherryPick', ...hashes)), {
      withProgress: async (_options: unknown, task: (progress: unknown, token: vscode.CancellationToken) => Promise<unknown>) =>
        task({ report: (value: { message?: string; increment?: number }) => reports.push(value) }, new vscode.CancellationTokenSource().token),
    });
    const counted = reports.filter((each) => each.increment !== undefined);
    // The seconds and Show Git Console follow the step (REQ-TW-032).
    assert.deepEqual(counted.map((each) => each.message?.split(' — ')[0]), [
      "Cherry-Picking 'pick 1' (1/3)", "Cherry-Picking 'pick 2' (2/3)", "Cherry-Picking 'pick 3' (3/3)",
    ]);
    assert.equal(counted.reduce((sum, each) => sum + (each.increment ?? 0), 0), 100);
    assert.equal(git('rev-list', '--count', `${hashes[0]}~1..HEAD`).trim(), '3', 'all three landed');
  });
});

/**
 * IT-NTF-012 — cancelling a multi-commit cherry-pick stops git and says how many landed.
 *
 * @covers REQ-NTF-012
 */
describe('IT-NTF-012 — a cancelled cherry-pick stops git and reports what is still applied', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    await cleanUp();
    await reset();
  });

  it('cancelled after the first commit: git stops, and the warning gives the count history shows', async () => {
    const hashes = threeOnSide();
    // A second per commit, after it lands (measured: git runs post-commit, then prints the
    // summary line), so the cancel arrives with picks still to come.
    // The hook also leaves `injected.lock`, standing in for the lock git itself leaves now and
    // then — so the offer to remove it is exercised every run, not one in five — and one
    // in the ref store's directory, standing in for the `reftable/tables.list.lock` a killed git
    // can leave; git ignores both names.
    writeFileSync(gitPath('hooks/post-commit'), `#!/bin/sh\ntouch '${gitPath('injected.lock')}' '${gitPath(refStoreLock())}'\nsleep 1\n`);
    chmodSync(gitPath('hooks/post-commit'), 0o755);
    const start = head();
    const source = new vscode.CancellationTokenSource();
    const shown = await capturing(() => Promise.resolve(vscode.commands.executeCommand('gongjubao.cherryPick', ...hashes)), {
      withProgress: async (_options: unknown, task: (progress: unknown, token: vscode.CancellationToken) => Promise<unknown>) =>
        task({ report: (value: { message?: string }) => { if (value.message?.includes('(1/3)')) source.cancel(); } }, source.token),
    }, (_text, buttons) => buttons.find((button) => button === 'Remove Lock Files'),
    // The offer, and the removal after the click, come after the command has returned
    // (`void` in apply.ts), so the capture stays until the locks are gone or one is kept with its
    // reason — a reason shown after the capture ended would be lost, and the test blind to it.
    (all) => all.some((each) => each.buttons.includes('Remove Lock Files'))
      && (lockFiles().length === 0 || all.some((each) => each.text.startsWith('Kept '))));
    const applied = Number(git('rev-list', '--count', `${start}..HEAD`).trim());
    assert.ok(applied >= 1 && applied < 3, `cancelled part-way, ${applied} landed`);
    // The command returns once the git process has closed (the executor resolves on
    // `close`), and git deletes the sequencer when a sequence finishes — so a sequencer still
    // there means git was stopped part-way, not left to finish.
    assert.ok(existsSync(gitPath('sequencer')), 'git was stopped mid-sequence');

    // Git can leave a lock behind when it is stopped (one run in five, measured). When it
    // does, the extension names it and offers to remove it — answered yes here — and either
    // way the repository must end with no lock, or every later git here refuses to run.
    assert.deepEqual(lockFiles(), [], `no lock left: ${JSON.stringify(shown)}`);
    const offers = shown.filter((each) => each.buttons.includes('Remove Lock Files'));
    assert.equal(offers.length, 1, 'one offer, for the locks the cancelled run left');
    assert.ok(offers[0]?.text.includes('injected.lock'), String(offers[0]?.text));
    assert.ok(offers[0]?.text.includes(refStoreLock()), `the ref store's lock is offered too: ${String(offers[0]?.text)}`);
    const warnings = shown.filter((each) => each.kind === 'warning' && !each.buttons.includes('Remove Lock Files'));
    assert.equal(warnings.length, 1, JSON.stringify(shown));
    assert.ok((warnings[0] as Shown).text.includes(`after ${applied} of 3 steps`), (warnings[0] as Shown).text);
    assert.ok((warnings[0] as Shown).text.includes(label()));
    await quiesce((await api()).repositories);
  });
});


/**
 * IT-EDT-013 — an automatic fetch shows no progress at all.
 *
 * @covers REQ-EDT-013
 *
 * It runs with VS Code's own window progress, no hand-made status-bar spinner.
 * Progress shows only for work the user started, so the timer's fetch
 * is back to none, on purpose this time; IT-SYN-002 has the user's Fetch as the control.
 */
describe('IT-EDT-013 — an automatic fetch shows no progress, not even in the status bar', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());

  it('runs the fetch with no progress and no notification', async () => {
    const fetchHead = gitPath('FETCH_HEAD');
    rmSync(fetchHead, { force: true });
    const locations: Array<{ location: unknown; title?: string }> = [];
    const original = vscode.window.withProgress;
    const shown = await capturing(() => (async () => (await api()).fetcher.tick())(), {
      withProgress: (options: { location: unknown; title?: string }, task: never) => {
        locations.push({ location: options.location, ...(options.title !== undefined ? { title: options.title } : {}) });
        return original(options as vscode.ProgressOptions, task);
      },
    });
    assert.ok(existsSync(fetchHead), 'the control: the automatic fetch really ran (FETCH_HEAD written again)');
    assert.deepEqual(locations.filter((each) => /fetch/i.test(each.title ?? '')), []);
    assert.deepEqual(shown, []);
  });
});

/**
 * IT-TW-011 — Show Git Console reveals the console's output.
 *
 * @covers REQ-TW-011
 */
describe('IT-TW-011 — Show Git Console', function () {
  this.timeout(30_000);

  const consoleShown = () => vscode.window.visibleTextEditors.some((editor) =>
    editor.document.uri.scheme === 'output' && decodeURIComponent(editor.document.uri.toString()).includes('GongJuBao Git Console'));

  // The output panel's editor is one of `visibleTextEditors` while it shows (measured, VS Code
  // 1.141), so whether the console is on screen is observable without a window to look at.
  it('shows the GongJuBao Git Console output, which was not on screen before', async () => {
    await vscode.commands.executeCommand('workbench.action.closePanel');
    assert.equal(consoleShown(), false, 'the control: the panel is closed');
    await vscode.commands.executeCommand('gongjubao.showConsole');
    await waitFor(consoleShown, 'the console output to be on screen', 10_000);
  });
});

/**
 * IT-NTF-012 — Remove Lock Files leaves a lock another git may hold.
 *
 * @covers REQ-NTF-012
 *
 * The offer is for the locks a cancelled run left. At the click, a git still running in the
 * repository (Linux: read from /proc) or a lock that changed since the offer means the lock may
 * be somebody else's, so it stays (the control: cf380fcb removed both).
 */
describe('IT-NTF-012 — Remove Lock Files leaves a lock another git may hold', function () {
  this.timeout(30_000);
  const LOCK = 'audit-f17.lock';
  let running: ChildProcess | undefined;
  beforeEach(async () => reset());
  afterEach(() => {
    running?.kill();
    running = undefined;
    rmSync(gitPath(LOCK), { force: true });
  });
  const offer = async (answer: (text: string, buttons: string[]) => string | undefined): Promise<Shown[]> => {
    return capturing(() => offerToRemoveLeftLocks(gitPath('.'), []), {}, answer);
  };

  it('removes the lock when no other git is running and the lock is as offered (the control)', async () => {
    writeFileSync(gitPath(LOCK), '');
    const shown = await offer((_text, buttons) => buttons.find((button) => button === 'Remove Lock Files'));
    assert.ok(!existsSync(gitPath(LOCK)), `the lock was left: ${JSON.stringify(shown)}`);
  });

  it('leaves the lock while another git runs in the repository, and says so', async function () {
    if (process.platform !== 'linux') skipBecause(this, `not on linux (${process.platform})`);
    writeFileSync(gitPath(LOCK), '');
    // A git that stays alive: `cat-file --batch` waits on its stdin, in the repository.
    running = spawn('git', ['cat-file', '--batch'], { cwd: root(), stdio: ['pipe', 'ignore', 'ignore'] });
    await waitFor(() => running?.pid !== undefined, 'git to start');
    let answered = 0;
    const shown = await offer((_text, buttons) => (answered++ === 0 ? buttons.find((button) => button === 'Remove Lock Files') : undefined));
    console.log(`IT-NTF-012 another git: ${JSON.stringify(shown)}`);
    assert.ok(existsSync(gitPath(LOCK)), 'a lock was removed while another git ran in the repository');
    assert.ok(shown.some((each) => each.text.includes(String(running?.pid))), `the running git was not named: ${JSON.stringify(shown)}`);
  });

  it('offers nothing for a lock another git holds for a moment (a ref update), gone before the offer', async () => {
    writeFileSync(gitPath(LOCK), '');
    // A live git's ref lock lasts milliseconds; a killed git's stays. Offering whatever the listing caught
    // would offer a live one.
    // The other git ends its update while the offer waits to see whether the lock stays.
    const shown = await capturing(() => offerToRemoveLeftLocks(gitPath('.'), [], async () => rmSync(gitPath(LOCK), { force: true })), {},
      (_text, buttons) => buttons.find((button) => button === 'Remove Lock Files'));
    assert.ok(!existsSync(gitPath(LOCK)), 'the control: the lock really went');
    assert.deepEqual(shown, [], 'a lock gone a moment later was offered as left behind');
  });

  it('leaves a lock that changed after the offer', async () => {
    writeFileSync(gitPath(LOCK), '');
    const shown = await offer((_text, buttons) => {
      // Another git took the name meanwhile: the file offered is gone and a new one is there.
      rmSync(gitPath(LOCK));
      writeFileSync(gitPath(LOCK), 'someone else\n');
      return buttons.find((button) => button === 'Remove Lock Files');
    });
    console.log(`IT-NTF-012 changed lock: ${JSON.stringify(shown)}`);
    assert.ok(existsSync(gitPath(LOCK)), 'a lock that changed after the offer was removed');
    assert.ok(shown.some((each) => each.text.includes(LOCK) && /changed/.test(each.text)), JSON.stringify(shown));
  });
});
