import * as assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { ticketFor, type Plan, type PlanStep } from '../../../src/core/review/plan';
import { api, dropBackupRefs, git, remove, reset, root, rowsFor, waitFor, write, type ChangeRow, type PageMessage, hideBranches, hideChanges } from '../support/harness';

const window = vscode.window as unknown as Record<string, unknown>;
const list = () => join(git('rev-parse', '--git-common-dir').trim().replace(/^(?!\/)/, `${root()}/`), 'info', 'gongjubao-take-incoming');
const read = (path: string) => readFileSync(join(root(), path), 'utf8');
const status = () => git('status', '--porcelain', '-z', '--untracked-files=all').split('\0').filter(Boolean).sort();
const stashes = () => git('stash', 'list', '--format=%H').trim().split('\n').filter(Boolean);
const copies = () => git('for-each-ref', '--format=%(refname)', 'refs/gongjubao/backup/').trim().split('\n').filter(Boolean);
const commit = (message: string) => {
  git('add', '--all');
  git('commit', '-q', '--no-gpg-sign', '-m', message);
};

/**
 * IT-CMT-110 — the marks of Always Take Incoming: set and taken off from a row, the sign, and where they are kept.
 *
 * @covers REQ-CMT-110
 */
describe('IT-CMT-110 — Always Take Incoming on a row', function () {
  this.timeout(30_000);
  type Row = { label: string; incoming: boolean; name: string; context?: Record<string, string> };
  const saved = { showInformationMessage: window.showInformationMessage, createInputBox: window.createInputBox };
  let said: string[] = [];

  beforeEach(async () => {
    rmSync(list(), { force: true });
    await reset();
    said = [];
    window.showInformationMessage = async (text: string) => { said.push(text); return undefined; };
    for (const path of ['gen/a.lock', 'gen/b.txt', 'c.txt']) write(path, 'base\n');
    commit('base');
    for (const path of ['gen/a.lock', 'gen/b.txt', 'c.txt']) write(path, 'changed\n');
    await (await api()).repositories.rescan();
  });
  afterEach(async () => {
    Object.assign(window, saved);
    rmSync(list(), { force: true });
    await reset();
  });

  const nodes = (rows: readonly ChangeRow[]): ChangeRow[] => rows.flatMap((row) => [row, ...nodes(row.children)]);
  const row = async (id: (row: ChangeRow) => boolean) => {
    const found = nodes((await api()).changes.getChildren() as ChangeRow[]).find(id);
    assert.ok(found, 'the row is not in the tree');
    return found;
  };
  const file = (name: string) => row((each) => each.kind === 'file' && each.path.endsWith(name));
  /** The rows the page was sent last, by label. */
  const drawn = async () => {
    const page = (await api()).changesPage as unknown as { receive(message: unknown): Promise<void>; readonly posted: readonly PageMessage[] };
    await page.receive({ type: 'ready' });
    return new Map((page.posted.at(-1)?.rows as unknown as Row[]).map((each) => [each.label, each]));
  };
  const marked = async () => [...(await drawn()).values()].filter((each) => each.incoming).map((each) => each.label).sort();

  it('marks a file: the sign, its words, the other menu entry, the list in .git/info/ and nothing in git status', async () => {
    const before = status();
    assert.deepEqual(await marked(), [], 'the control: no sign');
    assert.deepEqual((await drawn()).get('c.txt')?.context, { incoming: 'off' });
    await vscode.commands.executeCommand('gongjubao.takeIncoming', await file('c.txt'));
    assert.deepEqual(await marked(), ['c.txt']);
    const sign = (await drawn()).get('c.txt');
    assert.deepEqual(sign?.context, { incoming: 'on' });
    assert.match(sign?.name ?? '', /always takes incoming/);
    assert.equal(readFileSync(list(), 'utf8'), 'c.txt\n');
    assert.deepEqual(status(), before, 'the list showed up in git status');
    git('add', '--all');
    assert.ok(!git('ls-files').includes('take-incoming'), 'the list can be committed');

    await vscode.commands.executeCommand('gongjubao.stopTakingIncoming', await file('c.txt'));
    assert.deepEqual(await marked(), []);
    assert.equal(readFileSync(list(), 'utf8'), '');
    assert.deepEqual(said, []);
  });

  it('marks a folder with all in it; taking the mark off one of its files says that it covered more', async () => {
    await vscode.commands.executeCommand('gongjubao.takeIncoming', await row((each) => each.kind === 'directory' && each.path.endsWith('gen')));
    assert.equal(readFileSync(list(), 'utf8'), 'gen/\n');
    assert.deepEqual(await marked(), ['a.lock', 'b.txt', 'gen']);
    await vscode.commands.executeCommand('gongjubao.stopTakingIncoming', await file('a.lock'));
    assert.deepEqual(await marked(), []);
    assert.deepEqual(said, ['Removed 1 mark that also covered other files: gen/.']);
  });

  it('marks a pattern, offered from the row, and follows the list edited outside', async () => {
    const box = {
      value: '', title: '', prompt: '', validationMessage: undefined as string | undefined, buttons: [] as unknown[], onDidChangeValue() {}, accept: () => undefined as void, hidden: () => undefined as void,
      onDidAccept(listener: () => void) { box.accept = listener; }, onDidTriggerButton() {}, onDidHide(listener: () => void) { box.hidden = listener; },
      shown: false, show() { box.shown = true; }, hide() { box.hidden(); }, dispose() {},
    };
    window.createInputBox = () => box;
    const done = vscode.commands.executeCommand('gongjubao.takeIncomingPattern', await file('a.lock'));
    await waitFor(() => box.shown, 'the input');
    assert.equal(box.value, '*.lock');
    box.value = ' ';
    box.accept();
    assert.equal(box.validationMessage, 'Enter a pattern.');
    box.value = '*.lock, *.none';
    box.accept();
    await done;
    assert.equal(readFileSync(list(), 'utf8'), ':(glob)*.lock\n:(glob)*.none\n');
    assert.deepEqual(await marked(), ['a.lock']);
    writeFileSync(list(), '# by hand\nc.txt\n');
    await waitFor(async () => (await marked()).join() === 'c.txt', 'the list edited outside VS Code');
    // Not a list: more than 64 KB, and a link.
    writeFileSync(list(), `c.txt\n#${'x'.repeat(64 * 1024)}\n`);
    await waitFor(async () => (await marked()).length === 0, 'a list of more than 64 KB to mean nothing');
    const other = join(tmpdir(), `takeinc-list-${process.pid}`);
    writeFileSync(other, 'c.txt\n');
    rmSync(list());
    symlinkSync(other, list());
    try {
      // Once the new file is drawn, the view has read the marks with the link there.
      write('late.txt', 'late\n');
      await (await api()).repositories.rescan();
      await waitFor(async () => (await drawn()).has('late.txt'), 'the view to read the list again');
      assert.deepEqual(await marked(), [], 'a list behind a link');
    } finally {
      rmSync(list(), { force: true });
      rmSync(other, { force: true });
    }
  });
});

/**
 * IT-SYN-046 — a marked file takes the incoming version when git cannot combine the changes, and the local one is kept.
 *
 * @covers REQ-SYN-043, REQ-SYN-044
 *
 * Each case has local changes that are not committed and an upstream commit, and is read back from git: the files, the index, the stash
 * list and the kept refs. The same case with no mark is the control.
 */
describe('IT-SYN-046 — Always Take Incoming in an update, pull, merge and rebase', function () {
  this.timeout(60_000);
  const names = ['showInputBox', 'showQuickPick', 'showWarningMessage', 'showInformationMessage', 'showErrorMessage'];
  const saved = Object.fromEntries(names.map((name) => [name, window[name]]));
  const config = () => vscode.workspace.getConfiguration('gongjubao');
  let scratch = '';
  let url = '';
  let tracking = '';
  /** Each message: its text, whether it is modal, its buttons. */
  let said: { text: string; modal: boolean; buttons: string[] }[] = [];
  /** The buttons a message is answered with, when it offers one. */
  let answers: string[] = [];
  /** The pull, merge or rebase options ticked. */
  let ids: string[] = [];

  beforeEach(async () => {
    rmSync(list(), { force: true });
    await reset();
    await hideChanges();
    await hideBranches();
    dropBackupRefs();
    url = git('remote', 'get-url', 'origin').trim();
    tracking = git('rev-parse', 'refs/remotes/origin/main').trim();
    scratch = mkdtempSync(join(tmpdir(), 'takeinc-'));
    [said, answers, ids] = [[], [], []];
    const record = async (text: string, ...rest: unknown[]) => {
      const buttons = rest.filter((item): item is string => typeof item === 'string');
      said.push({ text, modal: rest.some((item) => (item as { modal?: boolean })?.modal === true), buttons });
      return buttons.find((button) => answers.includes(button));
    };
    Object.assign(window, {
      showInputBox: async () => 'main', showQuickPick: async (items: { id?: string }[]) => (await items).filter((item) => ids.includes(item.id ?? '')),
      showWarningMessage: record, showInformationMessage: record, showErrorMessage: record,
    });
  });
  afterEach(async () => {
    Object.assign(window, saved);
    for (const [state, args] of [['rebase-merge', ['rebase', '--abort']], ['MERGE_HEAD', ['merge', '--abort']]] as const) {
      if (existsSync(join(root(), '.git', state))) git(...args);
    }
    await config().update('updateMethod', undefined, vscode.ConfigurationTarget.Global);
    git('remote', 'set-url', 'origin', url);
    git('update-ref', 'refs/remotes/origin/main', tracking);
    if (git('branch', '--show-current').trim() === 'topic') git('checkout', '-q', '--force', 'main');
    if (git('branch', '--list', 'topic').trim() !== '') git('branch', '-q', '-D', 'topic');
    git('stash', 'clear');
    dropBackupRefs();
    rmSync(scratch, { recursive: true, force: true });
    rmSync(list(), { force: true });
    await reset();
  });

  /** A commit with `base`, then `theirs` on top of it as upstream's main and as the branch `topic`; HEAD stays at the first. */
  function upstream(base: Record<string, string>, theirs: () => void): void {
    for (const [path, text] of Object.entries(base)) write(path, text);
    commit('base');
    const start = git('rev-parse', 'HEAD').trim();
    theirs();
    commit('upstream');
    const remote = join(scratch, 'up.git');
    git('init', '-q', '--bare', remote);
    git('push', '-q', remote, 'HEAD:refs/heads/main');
    git('branch', '-q', '-f', 'topic');
    git('reset', '-q', '--hard', start);
    git('remote', 'set-url', 'origin', remote);
    git('update-ref', 'refs/remotes/origin/main', start);
  }
  const marks = (...lines: string[]) => writeFileSync(list(), lines.map((line) => `${line}\n`).join(''));
  async function run(command: string, ...args: unknown[]): Promise<void> {
    await (await api()).repositories.rescan();
    await vscode.commands.executeCommand(command, ...args);
  }
  const update = async (method = 'merge') => {
    await config().update('updateMethod', method, vscode.ConfigurationTarget.Global);
    await run('gongjubao.updateProject', (await api()).repositories.all[0]);
  };
  const incomingSaid = () => said.filter((each) => /\bincoming (?:version|one)/.test(each.text));
  /** The kept entry's `path`, staged or not. */
  const kept = (path: string, side = '') => git('show', `${copies()[0]}${side}:${path}`);
  /** Upstream's version in the file, all settled, one message that names `paths` and offers the copy, one ref that holds it. */
  function assertTaken(...paths: string[]): void {
    assert.deepEqual(stashes(), [], `the entry is gone: ${JSON.stringify(said)}`);
    assert.deepEqual(status(), [], 'nothing is left to resolve or commit');
    assert.equal(copies().length, 1, 'one ref holds the local versions');
    assert.equal(incomingSaid().length, 1, JSON.stringify(said));
    for (const path of paths) assert.ok(incomingSaid()[0]?.text.includes(path), JSON.stringify(said));
    assert.ok(incomingSaid()[0]?.buttons[0]?.startsWith('Show Your Version'), JSON.stringify(said));
    assert.ok(!said.some((each) => each.modal), `a question was asked: ${JSON.stringify(said)}`);
  }

  it('the control: with no mark the conflict and the stash stay', async () => {
    upstream({ 'a.txt': 'base\n' }, () => write('a.txt', 'theirs\n'));
    write('a.txt', 'mine\n');
    await update();
    assert.deepEqual(status(), ['UU a.txt']);
    assert.equal(stashes().length, 1);
    assert.deepEqual(copies(), []);
  });

  for (const method of ['merge', 'rebase', 'branchDefault']) {
    it(`Update Project, ${method}: an unstaged change`, async () => {
      upstream({ 'a.txt': 'base\n' }, () => write('a.txt', 'theirs\n'));
      if (method === 'branchDefault') git('config', 'pull.rebase', 'false');
      write('a.txt', 'mine\n');
      marks('a.txt');
      try {
        await update(method);
      } finally {
        if (method === 'branchDefault') git('config', '--unset', 'pull.rebase');
      }
      assert.equal(read('a.txt'), 'theirs\n');
      assertTaken('a.txt');
      assert.equal(kept('a.txt'), 'mine\n');
    });
  }

  it('a staged change, and one staged and changed again: both versions are kept', async () => {
    upstream({ 'a.txt': 'base\n', 'b.txt': 'base\n' }, () => { write('a.txt', 'theirs\n'); write('b.txt', 'theirs\n'); });
    write('a.txt', 'staged\n');
    write('b.txt', 'staged b\n');
    git('add', '--all');
    write('b.txt', 'and changed b\n');
    marks('a.txt', 'b.txt');
    await update();
    assert.deepEqual([read('a.txt'), read('b.txt')], ['theirs\n', 'theirs\n']);
    assertTaken('a.txt', 'b.txt');
    assert.deepEqual([kept('a.txt'), kept('b.txt'), kept('b.txt', '^2')], ['staged\n', 'and changed b\n', 'staged b\n']);
  });

  it('keeps both changes, and no copy, when git can combine them', async () => {
    const text = (first: string, last: string) => `${first}\n${'same\n'.repeat(8)}${last}\n`;
    upstream({ 'a.txt': text('1', '9') }, () => write('a.txt', text('theirs', '9')));
    write('a.txt', text('1', 'mine'));
    marks('a.txt');
    await update();
    assert.equal(read('a.txt'), text('theirs', 'mine'));
    assert.deepEqual([status(), stashes(), copies(), incomingSaid()], [[' M a.txt'], [], [], []]);
  });

  it('a file with no mark in the same conflict stays a conflict, with the stash', async () => {
    upstream({ 'a.txt': 'base\n', 'b.txt': 'base\n' }, () => { write('a.txt', 'theirs\n'); write('b.txt', 'theirs\n'); });
    write('a.txt', 'mine\n');
    write('b.txt', 'mine\n');
    marks('a.txt');
    await update();
    assert.equal(read('a.txt'), 'theirs\n');
    assert.deepEqual(status(), ['UU b.txt']);
    assert.equal(stashes().length, 1, 'the entry is still the only whole record');
    assert.equal(kept('a.txt'), 'mine\n');
    assert.equal(incomingSaid().length, 1, JSON.stringify(said));
  });

  it('other changes come back unstaged and settled; with another file staged the entry is kept and said', async () => {
    for (const staged of [false, true]) {
      upstream({ 'a.txt': `base ${staged}\n`, 'b.txt': `base ${staged}\n` }, () => write('a.txt', 'theirs\n'));
      write('a.txt', 'mine\n');
      write('b.txt', 'mine b\n');
      write('new.txt', 'untracked\n');
      if (staged) git('add', '--', 'b.txt');
      marks('a.txt');
      await update();
      assert.equal(read('a.txt'), 'theirs\n');
      assert.deepEqual(status(), [' M b.txt', '?? new.txt'], `staged: ${staged}`);
      assert.equal(read('new.txt'), 'untracked\n');
      assert.equal(stashes().length, staged ? 1 : 0, `staged: ${staged}`);
      assert.equal(said.some((each) => each.text.startsWith('Restored your changes, but not which of them were staged')), staged, JSON.stringify(said));
      git('stash', 'clear');
      git('reset', '-q', '--hard');
      git('clean', '-fdq');
      rmSync(join(scratch, 'up.git'), { recursive: true, force: true });
    }
  });

  it('deleted here and changed upstream: the file is back, and no copy is offered', async () => {
    upstream({ 'a.txt': 'base\n' }, () => write('a.txt', 'theirs\n'));
    remove('a.txt');
    marks('a.txt');
    await update();
    assert.equal(read('a.txt'), 'theirs\n');
    assert.deepEqual([status(), stashes()], [[], []]);
    assert.match(incomingSaid()[0]?.text ?? '', /^Restored 1 file in \S+ that you had deleted, with the incoming version\. File: a\.txt\.$/);
    assert.deepEqual(incomingSaid()[0]?.buttons, []);
  });

  it('deleted upstream and changed here: the file goes, and its copy is kept', async () => {
    upstream({ 'a.txt': 'base\n' }, () => remove('a.txt'));
    write('a.txt', 'mine\n');
    marks('a.txt');
    await update();
    assert.ok(!existsSync(join(root(), 'a.txt')));
    assertTaken('a.txt');
    assert.equal(kept('a.txt'), 'mine\n');
  });

  it('a binary file', async () => {
    upstream({ 'a.bin': '\0base' }, () => write('a.bin', '\0theirs'));
    write('a.bin', '\0mine');
    marks('a.bin');
    await update();
    assert.equal(read('a.bin'), '\0theirs');
    assertTaken('a.bin');
    assert.equal(kept('a.bin'), '\0mine');
  });

  it('an untracked file that upstream adds', async () => {
    upstream({ 'a.txt': 'base\n' }, () => write('new.txt', 'theirs\n'));
    write('new.txt', 'mine\n');
    marks('new.txt');
    await update();
    assert.equal(read('new.txt'), 'theirs\n');
    assertTaken('new.txt');
    assert.equal(kept('new.txt', '^3'), 'mine\n');
  });

  it('an untracked file with no mark that upstream adds keeps the entry, also beside a marked one', async () => {
    upstream({ 'a.txt': 'base\n' }, () => { write('new.txt', 'theirs\n'); write('other.txt', 'theirs\n'); });
    write('new.txt', 'mine\n');
    write('other.txt', 'mine\n');
    marks('new.txt');
    await update();
    assert.equal(stashes().length, 1, 'the only copy of other.txt is in the entry');
    assert.equal(git('show', `${stashes()[0]}^3:other.txt`), 'mine\n');
    assert.equal(kept('new.txt', '^3'), 'mine\n');
  });

  it('changes nothing when the copy cannot be kept', async () => {
    upstream({ 'a.txt': 'base\n' }, () => write('a.txt', 'theirs\n'));
    write('a.txt', 'mine\n');
    marks('a.txt');
    // A ref where the folder of the kept refs would be: git cannot make one below it.
    git('update-ref', 'refs/gongjubao/backup', 'HEAD');
    try {
      await update();
    } finally {
      git('update-ref', '-d', 'refs/gongjubao/backup');
    }
    assert.deepEqual(status(), ['UU a.txt'], 'the conflict stays');
    assert.equal(stashes().length, 1);
    assert.equal(git('show', `${stashes()[0]}:a.txt`), 'mine\n');
    assert.deepEqual(incomingSaid(), []);
  });

  it('declined on the review page: the conflict and the stash stay, and no copy is left over', async () => {
    upstream({ 'a.txt': 'base\n' }, () => write('a.txt', 'theirs\n'));
    write('a.txt', 'mine\n');
    marks('a.txt');
    const executor = (await api()).repositories.git as unknown as { reviewer: unknown };
    const real = executor.reviewer;
    const pages: string[] = [];
    executor.reviewer = {
      level: () => 'some',
      review: async (plan: Plan, executable: (step: PlanStep) => string) => {
        const command = plan.steps.map((step) => step.argv.join(' ')).join(' && ');
        pages.push(command);
        return command.includes('restore --source=HEAD') ? 'cancel' : ticketFor(plan, executable);
      },
    };
    try {
      await update();
    } finally {
      executor.reviewer = real;
    }
    assert.ok(pages.some((command) => /update-ref refs\/gongjubao\/backup\//.test(command)), `the control: the copy was made: ${pages.join(' | ')}`);
    assert.deepEqual(copies(), [], pages.join(' | '));
    assert.deepEqual(status(), ['UU a.txt']);
    assert.equal(git('show', `${stashes()[0]}:a.txt`), 'mine\n');
    assert.deepEqual(incomingSaid(), []);
  });

  it('names that git or the list could read another way, a folder and a pattern', async () => {
    const odd = [':(glob)x', ' lead.txt', 'two words.txt', '#hash', 'gen/deep/a.txt', 'b.lock'];
    upstream(Object.fromEntries(odd.map((path) => [path, 'base\n'])), () => { for (const path of odd) write(path, 'theirs\n'); });
    for (const path of odd) write(path, 'mine\n');
    const { changes, repositories } = await api();
    await repositories.rescan();
    for (const path of odd.slice(0, 4)) {
      const [row] = rowsFor(changes, path);
      assert.ok(row, `the row of ${path}`);
      await vscode.commands.executeCommand('gongjubao.takeIncoming', row);
    }
    writeFileSync(list(), `${readFileSync(list(), 'utf8')}gen/\n:(glob)*.lock\n`);
    await update();
    for (const path of odd) assert.equal(read(path), 'theirs\n', path);
    assertTaken(...odd);
    for (const path of odd) assert.equal(kept(path), 'mine\n', path);
  });

  it('Pull refused because of marked files only: no question, then as an update', async () => {
    upstream({ 'a.txt': 'base\n' }, () => write('a.txt', 'theirs\n'));
    write('a.txt', 'mine\n');
    marks('a.txt');
    await run('gongjubao.pull');
    assert.equal(read('a.txt'), 'theirs\n');
    assertTaken('a.txt');
  });

  it('Pull still asks when one file in the way has no mark', async () => {
    upstream({ 'a.txt': 'base\n', 'b.txt': 'base\n' }, () => { write('a.txt', 'theirs\n'); write('b.txt', 'theirs\n'); });
    write('a.txt', 'mine\n');
    write('b.txt', 'mine\n');
    marks('a.txt');
    await run('gongjubao.pull');
    assert.ok(said.some((each) => each.modal && each.buttons.includes('Smart Pull')), JSON.stringify(said));
    assert.deepEqual([read('a.txt'), read('b.txt')], ['mine\n', 'mine\n']);
  });

  it('Pull with rebase, with and without git\'s own autostash', async () => {
    for (const options of [['rebase', 'autostash'], ['rebase']]) {
      upstream({ 'a.txt': `base ${options.length}\n` }, () => write('a.txt', 'theirs\n'));
      write('a.txt', 'mine\n');
      marks('a.txt');
      ids = options;
      await run('gongjubao.pull');
      assert.equal(read('a.txt'), 'theirs\n', options.join());
      assertTaken('a.txt');
      assert.equal(kept('a.txt'), 'mine\n');
      rmSync(join(scratch, 'up.git'), { recursive: true, force: true });
      dropBackupRefs();
      said = [];
    }
  });

  it('Pull All Repositories, and the pull and the rebase of the branch menu', async () => {
    /** The branch menu: the branch list accepts `ref`, the actions list `action`. */
    const branchMenu = async (ref: string, action: string) => {
      const create = window.createQuickPick;
      const pick = window.showQuickPick;
      const none = () => ({ dispose: () => undefined });
      window.createQuickPick = () => {
        let accept = () => undefined as unknown;
        const picker = {
          items: [] as { ref?: { name: string } }[], selectedItems: [] as unknown[], onDidTriggerButton: none, onDidTriggerItemButton: none, onDidHide: none,
          onDidAccept: (listener: () => unknown) => { accept = listener; return none(); },
          show: () => { picker.selectedItems = picker.items.filter((item) => item.ref?.name === ref); accept(); },
          dispose: () => undefined,
        };
        return picker;
      };
      window.showQuickPick = async (items: readonly { id?: string }[]) => items.find((item) => item.id === action);
      try {
        await run('gongjubao.showBranches');
      } finally {
        Object.assign(window, { createQuickPick: create, showQuickPick: pick });
      }
    };
    const runs = {
      'Pull All': () => run('gongjubao.pullAll'),
      'Pull into': () => branchMenu('origin/main', 'pullUsingMerge'),
      'Pull into, rebase': () => branchMenu('origin/main', 'pullUsingRebase'),
    };
    for (const [name, start] of Object.entries(runs)) {
      upstream({ 'a.txt': `base ${name}\n` }, () => write('a.txt', 'theirs\n'));
      write('a.txt', 'mine\n');
      marks('a.txt');
      await start();
      await waitFor(() => incomingSaid().length > 0, () => `${name}: the marked file to be taken: ${JSON.stringify(said)}`);
      assert.equal(read('a.txt'), 'theirs\n', name);
      assertTaken('a.txt');
      assert.equal(kept('a.txt'), 'mine\n', name);
      rmSync(join(scratch, 'up.git'), { recursive: true, force: true });
      dropBackupRefs();
      said = [];
    }
  });

  it('Merge: marked files in the way are no refusal; with no mark git refuses as before', async () => {
    upstream({ 'a.txt': 'base\n' }, () => write('a.txt', 'theirs\n'));
    write('a.txt', 'mine\n');
    await run('gongjubao.merge', 'topic');
    assert.equal(read('a.txt'), 'mine\n', 'the control: refused');
    assert.deepEqual(stashes(), []);
    said = [];
    marks('a.txt');
    await run('gongjubao.merge', 'topic');
    assert.equal(read('a.txt'), 'theirs\n');
    assertTaken('a.txt');
  });

  it('Rebase: no question when every change is to a marked file', async () => {
    upstream({ 'a.txt': 'base\n' }, () => write('a.txt', 'theirs\n'));
    write('c.txt', 'my commit\n');
    commit('mine');
    write('a.txt', 'mine\n');
    await run('gongjubao.rebase', 'topic');
    assert.equal(read('a.txt'), 'mine\n');
    assert.ok(said.some((each) => each.modal && each.buttons.includes('Stash and Continue')), `the control: asked: ${JSON.stringify(said)}`);
    said = [];
    marks('a.txt');
    await run('gongjubao.rebase', 'topic');
    assert.equal(read('a.txt'), 'theirs\n');
    assertTaken('a.txt');
  });

  /** Upstream and a local commit both change c.txt; upstream and a local change that is not committed, a.txt. */
  function diverged(): void {
    upstream({ 'a.txt': 'base\n', 'c.txt': 'base\n' }, () => { write('a.txt', 'theirs\n'); write('c.txt', 'theirs\n'); });
    write('c.txt', 'my commit\n');
    commit('mine');
    write('a.txt', 'mine\n');
    marks('a.txt', 'c.txt');
  }

  it('a conflict between commits stays, also in a marked file, and after Abort the local change is back', async () => {
    diverged();
    const before = git('rev-parse', 'HEAD').trim();
    await run('gongjubao.rebase', 'topic');
    assert.deepEqual(status(), ['UU c.txt'], 'the conflict between commits');
    assert.equal(stashes().length, 1);
    assert.deepEqual(copies(), []);
    answers = ['Abort Rebase'];
    await run('gongjubao.abortOperation', root());
    await waitFor(() => stashes().length === 0, () => `the changes to be put back: ${JSON.stringify(said)}`);
    assert.equal(git('rev-parse', 'HEAD').trim(), before);
    assert.deepEqual([status(), read('a.txt'), read('c.txt')], [[' M a.txt'], 'mine\n', 'my commit\n']);
    assert.deepEqual(incomingSaid(), []);
  });

  for (const auto of [false, true]) {
    it(`after Continue the marked file takes the incoming version (${auto ? 'git\'s autostash' : 'set aside by the extension'})`, async () => {
      diverged();
      if (auto) {
        ids = ['rebase', 'autostash'];
        await run('gongjubao.pull');
      } else await run('gongjubao.rebase', 'topic');
      assert.deepEqual(status(), ['UU c.txt'], JSON.stringify(said));
      write('c.txt', 'resolved\n');
      git('add', '--', 'c.txt');
      said = [];
      await run('gongjubao.continueOperation', root());
      await waitFor(() => stashes().length === 0 && incomingSaid().length > 0, () => `the marked file to be taken: ${JSON.stringify(said)}`);
      assert.deepEqual([read('a.txt'), read('c.txt')], ['theirs\n', 'resolved\n']);
      assertTaken('a.txt');
      assert.equal(kept('a.txt'), 'mine\n');
    });
  }

  it('a rewrite of the user\'s own commits brings nothing in: its put-back leaves a marked file in conflict, also after a stop', async () => {
    // Not on main, which is protected. `afterEach` deletes the branch `topic`.
    const from = git('symbolic-ref', '--short', 'HEAD').trim();
    git('checkout', '-q', '-b', 'topic');
    // Drop Commits right away, then one that stops on c.txt and ends with Continue.
    for (const stops of [false, true]) {
      write('a.txt', `base ${stops}\n`);
      write('c.txt', `base ${stops}\n`);
      commit('base');
      write('a.txt', 'dropped\n');
      write('c.txt', 'dropped\n');
      commit('to drop');
      const drop = git('rev-parse', 'HEAD').trim();
      if (stops) {
        write('c.txt', 'after\n');
        commit('after');
      }
      write('a.txt', 'mine\n');
      marks('a.txt');
      answers = ['Stash and Continue', 'Drop Commits'];
      await run('gongjubao.dropCommits', drop);
      if (stops) {
        await waitFor(() => status().includes('UU c.txt'), () => `the drop to stop: ${JSON.stringify(said)}`);
        write('c.txt', 'resolved\n');
        git('add', '--', 'c.txt');
        await run('gongjubao.continueOperation', root());
      }
      await waitFor(() => status().includes('UU a.txt'), () => `the conflict in the marked file, stops ${stops}: ${status().join()} ${JSON.stringify(said)}`);
      assert.deepEqual([stashes().length, incomingSaid()], [1, []], `stops: ${stops}`);
      git('stash', 'clear');
      git('reset', '-q', '--hard');
      said = [];
    }
    git('checkout', '-q', from);
  });

  it('Smart Checkout brings nothing in: a marked file in conflict stays one, with the stash', async () => {
    upstream({ 'a.txt': 'base\n' }, () => write('a.txt', 'theirs\n'));
    write('a.txt', 'mine\n');
    marks('a.txt');
    answers = ['Smart Checkout'];
    const from = git('symbolic-ref', '--short', 'HEAD').trim();
    try {
      await run('gongjubao.checkoutBranch', { name: 'topic', kind: 'localBranch' });
      await waitFor(() => status().includes('UU a.txt'), () => `the conflict: ${status().join()} ${JSON.stringify(said)}`);
      assert.deepEqual([stashes().length, incomingSaid()], [1, []]);
    } finally {
      git('checkout', '-q', '--force', from);
    }
  });

  it('Rebase with Switch Branch takes: the rebase of the other branch brings the changes in', async () => {
    upstream({ 'a.txt': 'base\n' }, () => write('a.txt', 'theirs\n'));
    git('branch', '-q', '-f', 'other');
    write('a.txt', 'mine\n');
    marks('a.txt');
    const from = git('symbolic-ref', '--short', 'HEAD').trim();
    const pick = window.showQuickPick;
    window.showQuickPick = async (items: { id?: string; label?: string }[]) => {
      const all = await items;
      return all.find((item) => item.label === 'other') ?? all.filter((item) => item.id === 'switchBranch');
    };
    answers = ['Rebase Anyway'];
    try {
      await run('gongjubao.rebase', 'topic');
      assert.equal(git('symbolic-ref', '--short', 'HEAD').trim(), 'other');
      assert.equal(read('a.txt'), 'theirs\n');
      assert.equal(incomingSaid().length, 1, JSON.stringify(said));
      assert.equal(kept('a.txt'), 'mine\n');
    } finally {
      window.showQuickPick = pick;
      git('checkout', '-q', '--force', from);
      git('branch', '-q', '-D', 'other');
    }
  });

  it('a folder with untracked files where upstream adds a file: the marked file is taken, and the entry stays', async () => {
    upstream({ 'a.txt': 'base\n' }, () => { write('a.txt', 'theirs\n'); write('d', 'a file\n'); });
    write('a.txt', 'mine\n');
    write('d/x.txt', 'untracked\n');
    marks('a.txt');
    await update();
    assert.equal(read('a.txt'), 'theirs\n');
    assert.equal(incomingSaid().length, 1, JSON.stringify(said));
    assert.equal(stashes().length, 1, 'the only copy of d/x.txt is in the entry');
    assert.equal(git('show', `${stashes()[0]}^3:d/x.txt`), 'untracked\n');
  });

  it('a file that could not be written is not said as taken, and the entry stays', async () => {
    upstream({ 'a.txt': 'base\n', 'b.txt': 'base\n' }, () => { write('a.txt', 'theirs\n'); write('b.txt', 'theirs\n'); });
    write('a.txt', 'mine\n');
    write('b.txt', 'mine\n');
    marks('a.txt', 'b.txt');
    const executor = (await api()).repositories.git as unknown as { execute(args: string[], ...rest: unknown[]): Promise<{ exitCode: number }> };
    const execute = executor.execute;
    // As when the disk is full after a.txt: the index is written, b.txt is not.
    executor.execute = async function (args, ...rest) {
      const at = args.indexOf('--worktree');
      if (args[0] !== 'restore' || at < 0) return execute.call(this, args, ...rest);
      await execute.call(this, args.filter((arg) => arg !== 'b.txt'), ...rest);
      return { ...await execute.call(this, args.filter((arg) => arg !== '--worktree' && arg !== 'a.txt'), ...rest), exitCode: 1 };
    };
    try {
      await update();
    } finally {
      delete (executor as Partial<typeof executor>).execute;
    }
    assert.equal(read('a.txt'), 'theirs\n');
    assert.ok(read('b.txt').includes('mine'), 'the file that was not written');
    assert.equal(stashes().length, 1, JSON.stringify(said));
    assert.equal(incomingSaid().length, 1);
    assert.ok(incomingSaid()[0]?.text.includes('a.txt') && !incomingSaid()[0]?.text.includes('b.txt'), JSON.stringify(said));
  });

  it('a merge that stops keeps the stash, and Copy Restore Command as before', async () => {
    diverged();
    await run('gongjubao.merge', 'topic');
    assert.deepEqual(status(), ['M  a.txt', 'UU c.txt']);
    assert.equal(stashes().length, 1);
    assert.ok(said.some((each) => each.buttons.includes('Copy Restore Command')), JSON.stringify(said));
  });

  it('a file that a local rename is part of stays a conflict', async () => {
    const body = 'same\n'.repeat(20);
    upstream({ 'old.txt': `base\n${body}` }, () => write('old.txt', `theirs\n${body}`));
    git('mv', 'old.txt', 'renamed.txt');
    write('renamed.txt', `mine\n${body}`);
    git('add', '--all');
    marks('old.txt', 'renamed.txt');
    await update();
    assert.equal(stashes().length, 1, `the entry is kept: ${JSON.stringify(status())}`);
    assert.equal(git('show', `${stashes()[0]}:renamed.txt`), `mine\n${body}`);
    assert.ok(lstatSync(join(root(), 'renamed.txt'), { throwIfNoEntry: false }) !== undefined, 'the file is still there');
  });

  it('Show Your Version opens the local version beside the file', async () => {
    upstream({ 'a.txt': 'base\n' }, () => write('a.txt', 'theirs\n'));
    write('a.txt', 'mine\n');
    marks('a.txt');
    answers = ['Show Your Version'];
    await update();
    await waitFor(() => vscode.window.tabGroups.all.flatMap((group) => group.tabs).some((tab) => tab.input instanceof vscode.TabInputTextDiff), 'the diff');
    const tab = vscode.window.tabGroups.all.flatMap((group) => group.tabs).find((each) => each.input instanceof vscode.TabInputTextDiff)?.input as vscode.TabInputTextDiff;
    assert.equal((await vscode.workspace.openTextDocument(tab.original)).getText(), 'mine\n');
    assert.equal((await vscode.workspace.openTextDocument(tab.modified)).getText(), 'theirs\n');
  });
});
