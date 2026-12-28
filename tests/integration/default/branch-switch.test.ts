import * as assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, reset, write, git, root, subcommandOf, hideBranches } from '../support/harness';

/**
 * REQ-BRN-021: a branch is changed with `git switch`, and
 * when local changes are in the way the dialog shows the exact commands before anything runs, with
 * Smart first (the default and the button with focus) and Force behind a second confirmation.
 * Each case checks git from outside and what the extension spawned.
 */
type Window = Record<string, unknown>;
interface Asked { text: string; detail: string | undefined; items: string[] }

const lines = (first: string, last: string): string => `${first}\n2\n3\n4\n5\n6\n7\n${last}\n`;

/** `other` changes f.txt's first line, and its last is changed locally: the switch is refused, Smart's pop is clean. */
function inTheWay(): void {
  write('f.txt', lines('1', '8'));
  git('add', 'f.txt');
  git('commit', '-q', '--no-gpg-sign', '-m', 'f');
  git('branch', 'other');
  git('checkout', '-q', 'other');
  write('f.txt', lines('theirs', '8'));
  git('commit', '-q', '--no-gpg-sign', '-am', 'other');
  git('checkout', '-q', 'main');
  write('f.txt', lines('1', 'MINE'));
}

/** Runs Checkout on `other`, answering each warning with `answer`; what was asked and spawned. */
async function checkoutOther(answer: (asked: Asked) => string | undefined): Promise<{ asked: Asked[]; spawned: string[]; informed: string[] }> {
  const { repositories } = await api();
  await repositories.rescan();
  const asked: Asked[] = [];
  const spawned: string[] = [];
  const informed: string[] = [];
  const watching = repositories.git.observe((record) => {
    spawned.push(record.args.slice(record.args.indexOf(subcommandOf(record.args))).join(' '));
  });
  const window = vscode.window as unknown as Window;
  // Saved under their own names: `Object.assign` puts back exactly these keys (as `warn`, `info`, `error` it put none back).
  const saved = { showWarningMessage: window.showWarningMessage, showInformationMessage: window.showInformationMessage, showErrorMessage: window.showErrorMessage };
  window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
    const options = typeof rest[0] === 'object' && rest[0] !== null ? rest.shift() as { detail?: string } : {};
    const each: Asked = { text, detail: options.detail, items: rest as string[] };
    asked.push(each);
    return answer(each);
  };
  window.showInformationMessage = async (text: string) => { informed.push(text); return undefined; };
  window.showErrorMessage = async (text: string) => { asked.push({ text, detail: undefined, items: [] }); return undefined; };
  try {
    await vscode.commands.executeCommand('gongjubao.checkoutBranch', { name: 'other', kind: 'localBranch' });
  } finally {
    watching.dispose();
    Object.assign(window, saved);
  }
  return { asked, spawned, informed };
}

const local = (): string => readFileSync(join(root(), 'f.txt'), 'utf8');
const changesBranch = (spawned: string[]) => spawned.filter((line) => /^(switch|checkout) /.test(line));

/**
 * The stash list as the case found it: an entry an earlier case left (IT-SHV-002 left one, and failed
 * IT-BRN-028 in every release half) is not this case's, so each case checks it added none.
 */
let stashesBefore = '';

function cleanUp(): void {
  git('stash', 'clear');
  git('checkout', '-q', '--force', 'main');
  git('branch', '-D', 'other');
}

/** @covers REQ-BRN-021 */
describe('IT-BRN-028 — Smart Checkout shows its commands, switches with git switch and keeps the changes', function () {
  this.timeout(30_000);
  before(hideBranches);
  beforeEach(async () => { await reset(); stashesBefore = git('stash', 'list'); inTheWay(); });
  afterEach(cleanUp);

  it('lists the file and the three commands, Smart first, then runs switch and not checkout', async () => {
    const { asked, spawned } = await checkoutOther((each) => each.items.find((item) => item === 'Smart Checkout'));
    const dialog = asked[0];
    assert.ok(dialog, 'no dialog was shown');
    assert.equal(dialog.items[0], 'Smart Checkout', `Smart is the first button, the default: ${JSON.stringify(dialog.items)}`);
    // One sentence in the message; the files and the commands in the detail.
    assert.equal(dialog.text, 'Your local changes to 1 file would be overwritten by checkout.');
    const detail = dialog.detail ?? '';
    assert.match(detail, /^f\.txt$/m, `the file in the way is listed: ${detail}`);
    assert.match(detail, /^Smart Checkout stashes them, switches, and restores them:$/m, detail);
    assert.match(detail, /^\$ git stash push --include-untracked -m /m, `the stash is shown: ${detail}`);
    assert.match(detail, /^\$ git switch --no-overwrite-ignore --end-of-options other$/m, `the switch is shown: ${detail}`);
    assert.match(detail, /^\$ git stash pop --index /m, `the restore is shown: ${detail}`);
    assert.doesNotMatch(detail, /Git Checkout Problem/);
    assert.deepEqual(changesBranch(spawned), ['switch --no-overwrite-ignore --end-of-options other', 'switch --no-overwrite-ignore --end-of-options other'],
      `the refused switch, then Smart's: ${JSON.stringify(spawned)}`);
    assert.equal(git('branch', '--show-current').trim(), 'other', JSON.stringify(asked.map((each) => each.text)));
    assert.equal(local(), lines('theirs', 'MINE'), 'the local change is on the new branch');
    assert.equal(git('stash', 'list'), stashesBefore, 'the stash was popped');
  });
});

/** @covers REQ-BRN-021 */
describe('IT-BRN-029 — Force Checkout is a second step that names the loss, then switches', function () {
  this.timeout(30_000);
  before(hideBranches);
  beforeEach(async () => { await reset(); stashesBefore = git('stash', 'list'); inTheWay(); });
  afterEach(cleanUp);

  it('asks again, naming the discarded changes, and switches with them in a stash', async () => {
    const { asked, spawned } = await checkoutOther((each) =>
      each.items.find((item) => item === 'Force Checkout' || item === 'Discard and Check Out'));
    assert.equal(asked.length, 2, `the dialog, then the confirmation: ${JSON.stringify(asked.map((each) => each.text))}`);
    assert.match(asked[1]?.text ?? '', /Discard your local changes/, 'the confirmation names the loss');
    assert.deepEqual(changesBranch(spawned), ['switch --no-overwrite-ignore --end-of-options other', 'switch --no-overwrite-ignore --end-of-options other']);
    assert.equal(git('branch', '--show-current').trim(), 'other');
    assert.equal(local(), lines('theirs', '8'), 'the branch\'s file');
    assert.equal(git('show', 'stash@{0}:f.txt'), lines('1', 'MINE'), 'the discarded change is in the stash');
  });

  it('declining the confirmation leaves everything as it was', async () => {
    const { asked } = await checkoutOther((each) => each.items.find((item) => item === 'Force Checkout'));
    assert.equal(asked.length, 2);
    assert.equal(git('branch', '--show-current').trim(), 'main');
    assert.equal(local(), lines('1', 'MINE'));
    assert.equal(git('stash', 'list'), stashesBefore, 'nothing was stashed');
  });
});

/** @covers REQ-BRN-021 */
describe('IT-BRN-024 — Don\'t Checkout leaves everything alone', function () {
  this.timeout(30_000);
  before(hideBranches);
  beforeEach(async () => { await reset(); stashesBefore = git('stash', 'list'); inTheWay(); });
  afterEach(cleanUp);

  it('runs nothing after the refused switch', async () => {
    const { asked, spawned } = await checkoutOther(() => undefined);
    assert.equal(asked.length, 1, 'one dialog, no error');
    assert.deepEqual(changesBranch(spawned), ['switch --no-overwrite-ignore --end-of-options other'], JSON.stringify(spawned));
    assert.ok(!spawned.some((line) => /^stash (?!list )/.test(line)), `nothing was stashed: ${JSON.stringify(spawned)}`);
    assert.equal(git('branch', '--show-current').trim(), 'main');
    assert.equal(local(), lines('1', 'MINE'));
    assert.equal(git('stash', 'list'), stashesBefore, 'nothing was stashed');
  });
});

/**
 * `git switch` overwrites an ignored file the target tracks without a word (git 2.56:
 * exit 0, no message), and Smart's `--include-untracked` stash leaves ignored files out. `*.log` is
 * ignored, `other` tracks x.log, and x.log is here as an ignored file holding `precious`.
 */
function ignoredTracked(): void {
  write('.gitignore', '*.log\n');
  git('add', '.gitignore');
  git('commit', '-q', '--no-gpg-sign', '-m', 'ignore logs');
  git('branch', 'other');
  git('checkout', '-q', 'other');
  write('x.log', 'theirs\n');
  git('add', '-f', 'x.log');
  git('commit', '-q', '--no-gpg-sign', '-m', 'other tracks x.log');
  git('checkout', '-q', 'main');
  write('x.log', 'precious\n');
}

/** The stash this case added for the ignored file: its position, and that it holds x.log's `precious`. */
function ignoredBackup(): string {
  const list = git('stash', 'list').replace(stashesBefore, '').trim().split('\n');
  const at = list.findIndex((line) => line.endsWith('gongjubao: switch other backup (ignored files)'));
  assert.ok(at >= 0, `no stash for the ignored file: ${JSON.stringify(list)}`);
  // An ignored file is in the stash's third parent, the untracked tree `--all` records.
  assert.equal(git('show', `stash@{${at}}^3:x.log`), 'precious\n', 'the ignored file survives in the stash');
  return git('rev-parse', `stash@{${at}}`).trim();
}

/** @covers REQ-BRN-021 */
describe('IT-BRN-021 — a checkout never overwrites an ignored file the target tracks', function () {
  this.timeout(30_000);
  before(hideBranches);
  beforeEach(async () => { await reset(); stashesBefore = git('stash', 'list'); ignoredTracked(); });
  afterEach(() => { rmSync(join(root(), 'x.log'), { force: true }); git('reset', '-q', '--hard'); cleanUp(); });

  it('plain Checkout with nothing else in the way: x.log set aside in its own stash, which the closing message names', async () => {
    const { asked, informed } = await checkoutOther((each) => each.items.find((item) => item === 'Smart Checkout'));
    assert.equal(git('branch', '--show-current').trim(), 'other', JSON.stringify(asked.map((each) => each.text)));
    assert.equal(readFileSync(join(root(), 'x.log'), 'utf8'), 'theirs\n', 'the target\'s x.log');
    const sha = ignoredBackup();
    assert.ok(informed.some((text) => text.includes(sha.slice(0, 12)) || text.includes(sha)), `the closing message names the stash: ${JSON.stringify(informed)}`);
  });

  it('Smart Checkout from the modal: f.txt restored, x.log set aside, the stash named', async () => {
    write('f.txt', lines('1', '8'));
    git('add', 'f.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'f');
    git('checkout', '-q', 'other');
    git('merge', '-q', '--no-edit', 'main');
    write('f.txt', lines('theirs', '8'));
    git('commit', '-q', '--no-gpg-sign', '-am', 'other changes f');
    git('checkout', '-q', 'main');
    write('x.log', 'precious\n');
    write('f.txt', lines('1', 'MINE'));
    const { asked, informed } = await checkoutOther((each) => each.items.find((item) => item === 'Smart Checkout'));
    assert.ok(asked.length > 0, 'the modal was not shown');
    assert.equal(git('branch', '--show-current').trim(), 'other', JSON.stringify(asked.map((each) => each.text)));
    assert.equal(local(), lines('theirs', 'MINE'), 'Smart: the local change is on the new branch');
    assert.equal(readFileSync(join(root(), 'x.log'), 'utf8'), 'theirs\n', 'the target\'s x.log');
    const sha = ignoredBackup();
    assert.ok(informed.some((text) => text.includes(sha.slice(0, 12)) || text.includes(sha)), `the closing message names the stash: ${JSON.stringify(informed)}`);
  });
});

/** Runs Checkout Tag or Revision with `typed` in its input box; the errors shown and the commands spawned. */
async function checkoutTyped(typed: string): Promise<{ errors: string[]; spawned: string[] }> {
  const { repositories } = await api();
  await repositories.rescan();
  const errors: string[] = [];
  const spawned: string[] = [];
  const watching = repositories.git.observe((record) => {
    spawned.push(record.args.slice(record.args.indexOf(subcommandOf(record.args))).join(' '));
  });
  const window = vscode.window as unknown as Window;
  const saved = { showInputBox: window.showInputBox, showErrorMessage: window.showErrorMessage, showWarningMessage: window.showWarningMessage };
  window.showInputBox = async () => typed;
  // The detached-HEAD question a tag asks: answered as checking it out detached.
  window.showWarningMessage = async () => 'Check Out Detached';
  window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
  try {
    await vscode.commands.executeCommand('gongjubao.checkoutRevision');
  } finally {
    watching.dispose();
    Object.assign(window, saved);
  }
  return { errors, spawned };
}

/** @covers REQ-BRN-021 */
describe('IT-BRN-021 — Checkout Tag or Revision refuses a name that is only a path, and keeps its changes', function () {
  this.timeout(30_000);
  before(hideBranches);
  beforeEach(async () => {
    await reset();
    write('f.txt', lines('1', '8'));
    git('add', 'f.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'f');
    git('tag', 'v1');
    write('f.txt', lines('1', 'MINE'));
  });
  afterEach(() => { git('checkout', '-q', '--force', 'main'); git('tag', '-d', 'v1'); });

  it('f.txt typed: an error names it, no checkout runs, the local change and HEAD stay', async () => {
    const head = git('rev-parse', 'HEAD').trim();
    const { errors, spawned } = await checkoutTyped('f.txt');
    // Before the fix: `checkout --no-overwrite-ignore f.txt` ran, exit 0, and f.txt was the committed version again.
    assert.equal(local(), lines('1', 'MINE'), 'the local change to f.txt is kept');
    assert.equal(git('rev-parse', 'HEAD').trim(), head, 'HEAD did not move');
    assert.equal(git('branch', '--show-current').trim(), 'main');
    assert.deepEqual(changesBranch(spawned), [], `no checkout spawned: ${JSON.stringify(spawned)}`);
    assert.ok(errors.some((text) => text.includes('f.txt') && text.includes('not a branch, tag or commit')), JSON.stringify(errors));
  });

  it('a tag typed (the control): it is checked out, detached, and the local change is carried along', async () => {
    const { errors } = await checkoutTyped('v1');
    assert.deepEqual(errors, []);
    assert.equal(git('branch', '--show-current').trim(), '', 'HEAD is detached');
    assert.equal(git('rev-parse', 'HEAD').trim(), git('rev-parse', 'v1^{commit}').trim());
    assert.equal(local(), lines('1', 'MINE'));
  });
});

/** @covers REQ-BRN-021 */
describe('IT-BRN-021 — a checkout takes no resolution out of an operation the user has open', function () {
  this.timeout(30_000);
  before(hideBranches);
  const gitPath = (name: string) => join(root(), '.git', name);

  /** The tag `v1` and the branches `other` and `side` each change f.txt's first line; so does `main`. */
  beforeEach(async () => {
    await reset();
    write('f.txt', lines('1', '8'));
    git('add', 'f.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'f');
    for (const name of ['other', 'side']) {
      git('checkout', '-q', '-b', name, 'main');
      write('f.txt', lines(name, '8'));
      git('commit', '-q', '--no-gpg-sign', '-am', name);
    }
    git('tag', 'v1', 'other');
    git('checkout', '-q', 'main');
    write('f.txt', lines('main', '8'));
    git('commit', '-q', '--no-gpg-sign', '-am', 'main');
  });
  afterEach(() => {
    git('stash', 'clear');
    git('reset', '-q', '--hard');
    if (existsSync(gitPath('rebase-merge'))) git('rebase', '--abort');
    if (existsSync(gitPath('BISECT_LOG'))) git('bisect', 'reset');
    git('checkout', '-q', '--force', 'main');
    git('branch', '-D', 'other', 'side');
    git('tag', '-d', 'v1');
  });

  /** Check out `ref`, its questions answered with the first of `buttons` each offers; the page's files all on Smart. `during` runs as the last is answered. */
  async function checkOut(ref: { name: string; kind: string }, buttons: string[], during = () => {}): Promise<string[]> {
    const { repositories, switchPage } = await api();
    await repositories.rescan();
    const window = vscode.window as unknown as Window;
    const saved = { showWarningMessage: window.showWarningMessage, showInformationMessage: window.showInformationMessage, showErrorMessage: window.showErrorMessage };
    const realOpen = switchPage.open;
    const said: string[] = [];
    const record = async (text: string, ...rest: unknown[]) => {
      said.push(text);
      const picked = rest.find((item) => typeof item === 'string' && buttons.some((button) => item.startsWith(button)));
      if (picked === 'Smart Checkout' || picked === 'Discard and Check Out') during();
      return picked;
    };
    switchPage.open = async (input) => {
      during();
      return { choices: input.files.map(() => 'smart' as const) };
    };
    Object.assign(window, { showWarningMessage: record, showInformationMessage: record, showErrorMessage: record });
    try {
      await vscode.commands.executeCommand('gongjubao.checkoutBranch', ref);
    } finally {
      switchPage.open = realOpen;
      Object.assign(window, saved);
    }
    return said;
  }
  const tag = { name: 'v1', kind: 'tag' };
  const answers: Record<string, string[]> = {
    'Smart Checkout': ['Check Out Detached', 'Checkout', 'Smart Checkout'],
    'Force Checkout': ['Check Out Detached', 'Force Checkout', 'Discard and Check Out'],
    'the page': ['Check Out Detached', 'Show Files'],
  };

  /** Stopped on its conflict, with the resolution staged; what HEAD and the index are then. */
  function openWithResolution(operation: 'rebase' | 'merge'): string[] {
    assert.throws(() => git(operation, 'side'), 'the control: it stops on a conflict');
    write('f.txt', lines('RESOLVED', '8'));
    git('add', 'f.txt');
    return [git('rev-parse', 'HEAD'), git('ls-files', '--stage')];
  }

  for (const [name, buttons] of Object.entries(answers)) {
    it(`${name} of a tag is refused when a merge is opened while its question is answered`, async () => {
      write('f.txt', lines('MINE', '8'));
      let before: string[] = [];
      const said = await checkOut(tag, buttons, () => {
        git('checkout', '-q', '--', 'f.txt');
        before = openWithResolution('merge');
      });
      assert.deepEqual([git('rev-parse', 'HEAD'), git('ls-files', '--stage')], before, JSON.stringify(said));
      assert.equal(git('stash', 'list'), '', JSON.stringify(said));
      assert.ok(said.some((text) => text.startsWith('Could not check out v1: a merge is in progress')), JSON.stringify(said));
    });
  }

  for (const operation of ['rebase', 'merge'] as const) {
    for (const [name, buttons] of Object.entries(answers)) {
      it(`${name} of a tag is refused while a ${operation} is open, and its staged resolution stays`, async () => {
        const before = openWithResolution(operation);
        const said = await checkOut(tag, buttons);
        assert.deepEqual([git('rev-parse', 'HEAD'), git('ls-files', '--stage')], before, JSON.stringify(said));
        assert.equal(git('stash', 'list'), '', JSON.stringify(said));
        assert.ok(existsSync(gitPath(operation === 'rebase' ? 'rebase-merge' : 'MERGE_HEAD')), `the ${operation} is still open`);
        assert.ok(said.some((text) => text.startsWith(`Could not check out v1: a ${operation} is in progress, and local changes are in the way.`)), JSON.stringify(said));
      });
    }

    it(`git itself refuses to switch to a branch while a ${operation} is open`, async () => {
      const [, index] = openWithResolution(operation);
      const said = await checkOut({ name: 'other', kind: 'localBranch' }, answers['Smart Checkout'] as string[]);
      assert.equal(git('ls-files', '--stage'), index, JSON.stringify(said));
      assert.equal(git('stash', 'list'), '', JSON.stringify(said));
      assert.ok(said.some((text) => text.startsWith('Could not check out other: ')), JSON.stringify(said));
    });
  }

  it('Smart Checkout of a tag works during a bisect, and the local change comes along', async () => {
    git('bisect', 'start');
    // `other` changes the first line and this the last, on a HEAD whose first line is the tag's parent's.
    git('checkout', '-q', '--detach', 'main~1');
    write('f.txt', lines('1', 'MINE'));
    const said = await checkOut(tag, answers['Smart Checkout'] as string[]);
    assert.equal(git('rev-parse', 'HEAD'), git('rev-parse', 'v1^{commit}'), JSON.stringify(said));
    assert.equal(local(), lines('other', 'MINE'), JSON.stringify(said));
    assert.equal(git('stash', 'list'), '');
    assert.ok(existsSync(gitPath('BISECT_LOG')), 'the bisect is still open');
  });
});
