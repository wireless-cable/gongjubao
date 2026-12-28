import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { api, askInPopup, git, reset, root, rowsFor, waitFor, withGatedGit, withSideBySideStyle, write, dropBackupRefs } from '../support/harness';

/**
 * IT-DIF-127 — the changes of all files as one list, the host's half.
 *
 * @covers REQ-DIF-127, REQ-DIF-055, REQ-DIF-103, REQ-ARC-031
 *
 * The page asks for the next or previous file (`walk`); this plays its messages against the real host and reads what the
 * host sends back. The real page in the tab takes each file too, and its own box messages are dropped, because the test
 * plays the boxes. E2E-DIF-127 presses the keys.
 */
describe('IT-DIF-127 — the next file of the Changes list, the host\'s half', function () {
  this.timeout(90_000);

  type Message = Record<string, unknown>;
  const file = (name: string) => vscode.Uri.file(join(root(), name));
  const indexOf = (name: string) => git('show', `:${name}`);
  const nativeDiffs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) => tab.input instanceof vscode.TabInputTextDiff);

  /** The comparison as the page sees it: `send` plays the page, `posts` is what the host sent to it. */
  interface Page {
    readonly posts: Message[];
    send(message: Message): Promise<void>;
    /** One step, done; the file now shown. */
    walk(direction: 1 | -1, stage?: boolean): Promise<string>;
    shown(): string;
    /** The words of the last step that opened no other file. */
    stayed(): unknown;
  }

  async function play(first: string, body: (page: Page, extension: Awaited<ReturnType<typeof api>>) => Promise<void>): Promise<void> {
    const extension = await api();
    const { sideBySide } = extension;
    const real = sideBySide.receive;
    let ready = false;
    sideBySide.receive = async function (message) {
      const kind = (message as Message).kind;
      if (kind === 'stagePending' || kind === 'stageNow' || kind === 'dirty') return undefined;
      const answer = await real.call(this, message);
      if (kind === 'ready') ready = true;
      return answer;
    };
    const posts: Message[] = [];
    try {
      await withSideBySideStyle(async () => {
        await vscode.commands.executeCommand('gongjubao.showDiff', rowsFor(extension.changes, first)[0]);
        await waitFor(() => ready, 'the page to be ready');
        const { webview } = (sideBySide as unknown as { panel: vscode.WebviewPanel }).panel;
        const post = webview.postMessage;
        webview.postMessage = (message: Message) => { posts.push(message); return post.call(webview, message); };
        const shown = () => (sideBySide.activeFile?.fsPath ?? '').slice(root().length + 1);
        const send = async (message: Message) => { await real.call(sideBySide, message); };
        await body({
          posts, send, shown,
          walk: async (direction, stage = false) => { await send({ kind: 'walk', direction, stage, pane: 0 }); return shown(); },
          stayed: () => posts.filter((message) => message.kind === 'stay').at(-1)?.text,
        }, extension);
      });
    } finally {
      sideBySide.receive = real;
    }
  }

  /** `name` a conflict in the index: stages 1 to 3, no stage 0. */
  function conflict(name: string): void {
    const blob = git('rev-parse', `:${name}`).trim();
    execFileSync('git', ['update-index', '--index-info'], { cwd: root(), env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' }, input: [`0 ${'0'.repeat(blob.length)}\t${name}`, ...[1, 2, 3].map((stage) => `100644 ${blob} ${stage}\t${name}`)].join('\n') + '\n' });
  }

  /** `names` committed with two lines, the second one changed, and the view showing each as a row. */
  async function changed(...names: string[]): Promise<void> {
    const extension = await api();
    for (const name of names) write(name, 'one\ntwo\n');
    git('add', ...names);
    git('commit', '-q', '--no-gpg-sign', '-m', 'walk');
    for (const name of names) write(name, 'one\nTWO\n');
    await waitFor(() => names.every((name) => rowsFor(extension.changes, name).length > 0), 'the rows', 30_000);
  }

  beforeEach(reset);
  afterEach(async () => {
    (await api()).changes.setPathFilter(null);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    dropBackupRefs();
    await reset();
  });

  it('opens the files in the order of the view, in both directions, in the same tab, and says where the list ends', async () => {
    await changed('walk/a.txt', 'walk/b.txt', 'walk/c.txt');
    const extension = await api();
    git('add', 'walk/c.txt');
    await waitFor(() => rowsFor(extension.changes, 'walk/c.txt').some((row) => row.entry?.side === 'staged'), 'c.txt under Staged', 30_000);
    extension.changes.setPathFilter('walk/');
    await play('walk/a.txt', async (page) => {
      const tabs = () => vscode.window.tabGroups.all.flatMap((group) => group.tabs).length;
      const before = tabs();
      // c.txt is staged: its section is above, and Previous Change visits it too.
      assert.equal(await page.walk(-1), 'walk/c.txt');
      assert.equal(await page.walk(-1), 'walk/c.txt', 'the first file stays');
      assert.equal(page.stayed(), 'This is the first change of the Changes list.');
      assert.equal(await page.walk(1), 'walk/a.txt');
      assert.equal(await page.walk(1), 'walk/b.txt');
      assert.deepEqual(page.posts.filter((each) => each.place).map((each) => each.place),
        [{ pane: 0, at: 'last' }, { pane: 0, at: 'first' }, { pane: 0, at: 'first' }]);
      assert.equal(await page.walk(1), 'walk/b.txt', 'the end of the list, no wrap');
      assert.equal(page.stayed(), 'This is the last change of the Changes list.');
      assert.equal(tabs(), before, 'one tab throughout');
    });
  });

  it('opens no file that the filter hides', async () => {
    await changed('walk/a.txt', 'walk/hidden.txt', 'walk/z.txt');
    (await api()).changes.setPathFilter('*/[az].txt');
    await play('walk/a.txt', async (page) => {
      assert.equal(await page.walk(1), 'walk/z.txt');
    });
  });

  it('goes past a binary file and a file with no change in its text, names them, and opens no diff of VS Code', async () => {
    await changed('walk/a.txt', 'walk/z.txt');
    write('walk/b.bin', 'a\0b');
    write('walk/empty.txt', '');
    const extension = await api();
    await waitFor(() => rowsFor(extension.changes, 'walk/b.bin').length > 0 && rowsFor(extension.changes, 'walk/empty.txt').length > 0, 'the rows', 30_000);
    extension.changes.setPathFilter('walk/');
    await play('walk/z.txt', async (page) => {
      assert.equal(await page.walk(1), 'walk/z.txt', 'nothing after it can be shown');
      assert.equal(page.stayed(), 'This is the last change of the Changes list. Skipped walk/b.bin (not text), walk/empty.txt (no change in the text).');
      assert.deepEqual(nativeDiffs().map((tab) => tab.label), []);
    });
  });

  it('keeps every stage while files go by faster than git writes, and the boxes of the file shown stay on', async () => {
    const names = ['walk/a.txt', 'walk/b.txt', 'walk/c.txt', 'walk/d.txt'];
    await changed(...names);
    const extension = await api();
    extension.changes.setPathFilter('walk/');
    await withGatedGit((gate) => play('walk/a.txt', async (page) => {
      gate.hold('update-index');
      for (const next of names.slice(1)) {
        await page.send({ kind: 'stagePending', text: 'one\nTWO\n', remove: false });
        assert.equal(await page.walk(1, true), next, 'the next file opens while the write before it is held');
        assert.deepEqual(extension.sideBySide.guard.state, { label: null, reason: null }, `the boxes of ${next} are on`);
        // The page runs the keys pressed meanwhile as the file arrives: the lock of the file before is gone by then.
        const arrived = page.posts.map((each) => each.kind).lastIndexOf('data');
        const { label, reason } = page.posts.slice(0, arrived).filter((each) => each.kind === 'busy').at(-1) ?? {};
        assert.deepEqual({ label, reason }, { label: null, reason: null }, `on before ${next} arrives`);
      }
      await waitFor(() => gate.reached('update-index'), 'the first write held');
      assert.equal(indexOf('walk/a.txt'), 'one\ntwo\n', 'the control: nothing is written yet');
      await page.send({ kind: 'stagePending', text: 'one\nTWO\n', remove: false });
      assert.equal(await page.walk(1, true), 'walk/d.txt');
      assert.equal(page.stayed(), 'There is nothing left to stage below.');
      gate.release('update-index');
      await page.send({ kind: 'stageNow' });
      await waitFor(() => names.every((name) => indexOf(name) === 'one\nTWO\n'), () => `every file staged: ${JSON.stringify(names.map(indexOf))}`, 30_000);
    }));
  });

  it('goes on in the order of before when the file moved to Staged, and Space goes past what is staged', async () => {
    await changed('walk/a.txt', 'walk/b.txt', 'walk/c.txt', 'walk/d.txt');
    const extension = await api();
    extension.changes.setPathFilter('walk/');
    await play('walk/b.txt', async (page) => {
      git('add', 'walk/b.txt', 'walk/c.txt');
      await waitFor(() => ['b', 'c'].every((name) => rowsFor(extension.changes, `walk/${name}.txt`).some((row) => row.entry?.side === 'staged')), 'b and c under Staged', 30_000);
      assert.equal(await page.walk(1, true), 'walk/d.txt', 'Space: c.txt is staged');
      assert.equal(await page.walk(-1), 'walk/c.txt', 'Previous Change visits it');
      assert.equal(await page.walk(-1), 'walk/b.txt');
      assert.equal(await page.walk(-1), 'walk/a.txt');
    });
  });

  it('asks before it leaves unsaved edits, stays on Cancel, and Space never leaves them', async () => {
    await changed('walk/a.txt', 'walk/b.txt');
    (await api()).changes.setPathFilter('walk/');
    const window = vscode.window as unknown as Record<string, unknown>;
    const warning = window.showWarningMessage;
    const asked: string[] = [];
    let answer: string | undefined;
    let meanwhile: (() => Promise<unknown>) | undefined;
    window.showWarningMessage = async (text: string) => { asked.push(text); await meanwhile?.(); return answer; };
    try {
      await play('walk/a.txt', async (page) => {
        await askInPopup('sideBySide');
        await page.send({ kind: 'dirty', dirty: true });
        assert.equal(await page.walk(1, true), 'walk/a.txt');
        assert.deepEqual([page.stayed(), asked], ['Save your edits first: Space stages only what is saved.', []], 'Space asks nothing and stays');
        assert.equal(await page.walk(1), 'walk/a.txt', 'Cancel stays');
        assert.equal(asked.length, 1);
        assert.equal(page.posts.filter((each) => each.kind === 'stay').at(-1)?.drop, true, 'keys pressed during the question are dropped');
        answer = 'Discard Edits';
        meanwhile = async () => { meanwhile = undefined; await page.send({ kind: 'dirty', dirty: true, text: 'typed during the question\n' }); };
        assert.equal(await page.walk(1), 'walk/a.txt', 'the answer was not about the text typed during the question');
        assert.match(asked.splice(1).join(' | '), /Discard Edits was not started/);
        assert.equal(await page.walk(1), 'walk/b.txt');
        assert.equal(asked.length, 2);
        // The end of the list asks nothing: nothing is left behind there.
        await page.send({ kind: 'dirty', dirty: true });
        assert.equal(await page.walk(1), 'walk/b.txt');
        assert.equal(asked.length, 2);
      });
    } finally {
      window.showWarningMessage = warning;
    }
  });

  it('takes no message about the file that was shown before', async () => {
    await changed('walk/a.txt', 'walk/b.txt');
    const extension = await api();
    extension.changes.setPathFilter('walk/');
    await play('walk/a.txt', async (page) => {
      const before = extension.sideBySide.shownGeneration;
      await page.walk(1);
      await page.send({ kind: 'save', text: 'the text of a.txt\n', generation: before });
      await page.send({ kind: 'stagePending', text: 'the text of a.txt\n', remove: false, generation: before });
      await page.send({ kind: 'stageNow' });
      // A write or a step that names no comparison is not taken either.
      await page.send({ kind: 'save', text: 'no comparison\n', generation: undefined });
      await page.send({ kind: 'walk', direction: 1, stage: false, pane: 0, generation: undefined });
      assert.equal(page.shown(), 'walk/b.txt');
      assert.equal(readFileSync(file('walk/b.txt').fsPath, 'utf8'), 'one\nTWO\n');
      assert.equal(indexOf('walk/b.txt'), 'one\ntwo\n');
      // The control: the same message about the file shown is taken.
      await page.send({ kind: 'stagePending', text: 'one\nTWO\n', remove: false, generation: extension.sideBySide.shownGeneration });
      await page.send({ kind: 'stageNow' });
      assert.equal(indexOf('walk/b.txt'), 'one\nTWO\n');
    });
  });

  it('goes past a conflict and a submodule, names both and writes neither, and opens the text file after them', async () => {
    // walk/c: a submodule whose checkout is at another commit than the superproject records.
    const sub = join(root(), 'walk', 'c');
    const inSub = (...args: string[]) => git('-C', sub, '-c', 'user.name=T', '-c', 'user.email=t@t.invalid', ...args);
    mkdirSync(sub, { recursive: true });
    try {
      inSub('init', '-q');
      writeFileSync(join(sub, 'f'), 'one\n');
      inSub('add', 'f');
      inSub('commit', '-q', '--no-gpg-sign', '-m', 'one');
      git('add', 'walk/c');
      await changed('walk/a.txt', 'walk/b.txt', 'walk/d.txt');
      inSub('commit', '-q', '--no-gpg-sign', '--allow-empty', '-m', 'two');
      const extension = await api();
      // The commit is in the submodule's own git directory, which the superproject's watcher does not see.
      await extension.repositories.rescan();
      await waitFor(() => rowsFor(extension.changes, 'walk/c').some((row) => (row.entry as { submodule?: unknown } | undefined)?.submodule !== undefined), 'the submodule row', 30_000);
      extension.changes.setPathFilter('walk/');
      await play('walk/a.txt', async (page) => {
        // b.txt is a conflict from now on: git holds its stages 1 to 3, and its row goes to Conflicts.
        conflict('walk/b.txt');
        await waitFor(() => rowsFor(extension.changes, 'walk/b.txt').some((row) => row.entry?.status === 'conflicted'), 'b.txt a conflict', 30_000);
        const entries = () => git('ls-files', '-s', '--', 'walk/b.txt', 'walk/c');
        const before = entries();
        assert.equal(await page.walk(1), 'walk/d.txt', 'the control: the text file after them opens');
        assert.equal(page.posts.filter((each) => each.place).at(-1)?.note, 'Skipped walk/b.txt (conflict), walk/c (submodule).');
        await page.send({ kind: 'stagePending', text: 'one\nTWO\n', remove: false });
        await page.send({ kind: 'stageNow' });
        assert.equal(entries(), before);
      });
    } finally {
      git('update-index', '--force-remove', '--', 'walk/b.txt');
      rmSync(sub, { recursive: true, force: true });
    }
  });

  it('writes nothing into a file that became a conflict or a submodule while its boxes were ticked, and says so', async () => {
    await changed('walk/a.txt', 'walk/b.txt', 'walk/d.txt');
    const extension = await api();
    extension.changes.setPathFilter('walk/');
    const window = vscode.window as unknown as Record<string, unknown>;
    const error = window.showErrorMessage;
    const said: string[] = [];
    window.showErrorMessage = async (text: string) => { said.push(text); return undefined; };
    try {
      await play('walk/a.txt', async (page) => {
        // The rows lag git: the file is still shown with boxes, and git has a conflict there now.
        await page.send({ kind: 'stagePending', text: 'one\nTWO\n', remove: false });
        conflict('walk/a.txt');
        const conflicted = git('ls-files', '-s', '--', 'walk/a.txt');
        assert.equal(await page.walk(1), 'walk/b.txt');
        // A commit where the file was: a submodule in the index.
        await page.send({ kind: 'stagePending', text: 'one\nTWO\n', remove: false });
        git('update-index', '--cacheinfo', `160000,${git('rev-parse', 'HEAD').trim()},walk/b.txt`);
        const gitlink = git('ls-files', '-s', '--', 'walk/b.txt');
        assert.equal(await page.walk(1), 'walk/d.txt');
        await waitFor(() => said.length === 2, () => `the two messages: ${JSON.stringify(said)}`);
        assert.deepEqual([git('ls-files', '-s', '--', 'walk/a.txt'), git('ls-files', '-s', '--', 'walk/b.txt')], [conflicted, gitlink]);
        assert.deepEqual(said, ['a.txt', 'b.txt'].map((name) => `Could not stage walk/${name}: git shows a conflict or a submodule there. Nothing was done.`));
        // The control: a file with one plain entry is written.
        await page.send({ kind: 'stagePending', text: 'one\nTWO\n', remove: false });
        await page.send({ kind: 'stageNow' });
        assert.equal(indexOf('walk/d.txt'), 'one\nTWO\n');
      });
    } finally {
      window.showErrorMessage = error;
      git('update-index', '--force-remove', '--', 'walk/a.txt', 'walk/b.txt');
    }
  });

  it('answers a second step asked while one runs, so the page does not wait for it', async () => {
    await changed('walk/a.txt', 'walk/b.txt');
    (await api()).changes.setPathFilter('walk/');
    await play('walk/a.txt', async (page) => {
      const generation = (await api()).sideBySide.shownGeneration;
      const step = { kind: 'walk', direction: 1, stage: false, pane: 0, generation };
      await Promise.all([page.send(step), page.send(step)]);
      assert.equal(page.shown(), 'walk/b.txt');
      const kinds = page.posts.map((each) => `${each.kind}${each.kind === 'stay' ? `:${each.generation === generation ? 'old' : 'new'}` : ''}`);
      assert.ok(kinds.includes('stay:old') && kinds.indexOf('stay:old') < kinds.lastIndexOf('data'), `the second step is answered: ${kinds.join(' ')}`);
    });
  });

  it('keeps Unstaged Changes Only from file to file, past the staged files', async () => {
    await changed('walk/a.txt', 'walk/b.txt', 'walk/c.txt');
    const extension = await api();
    extension.changes.setPathFilter('walk/');
    await play('walk/a.txt', async (page) => {
      git('add', 'walk/b.txt');
      await waitFor(() => rowsFor(extension.changes, 'walk/b.txt').some((row) => row.entry?.side === 'staged'), 'b.txt under Staged', 30_000);
      await page.send({ kind: 'stageMode', unstaged: true });
      assert.equal(await page.walk(1), 'walk/c.txt');
      // VS Code tells the extension about the new tab title a moment later.
      await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.label === 'c.txt (Staged ↔ Local)', () => `the tab: ${vscode.window.tabGroups.activeTabGroup.activeTab?.label}`);
    });
  });

  it('leaves a comparison that is not from the Changes view on its file, and says that the change is the last one', async () => {
    await changed('walk/a.txt', 'walk/b.txt');
    await play('walk/a.txt', async (page, extension) => {
      await vscode.commands.executeCommand('gongjubao.compareWithStaged', file('walk/a.txt'));
      await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.label === 'a.txt (Staged ↔ Local)', 'Staged ↔ Local');
      const generation = extension.sideBySide.shownGeneration;
      assert.equal(await page.walk(1), 'walk/a.txt');
      assert.deepEqual([page.stayed(), extension.sideBySide.shownGeneration], ['This is the last change.', generation]);
      await page.walk(-1);
      assert.equal(page.stayed(), 'This is the first change.');
      // Show Diff of the Explorer or an editor: the staging view, with no list to go through.
      await vscode.commands.executeCommand('gongjubao.showDiff', file('walk/a.txt'));
      assert.equal(await page.walk(1), 'walk/a.txt');
      assert.equal(page.stayed(), 'This is the last change.');
      assert.equal(await page.walk(1, true), 'walk/a.txt');
      assert.equal(page.stayed(), 'There is nothing left to stage below.');
    });
  });
});
