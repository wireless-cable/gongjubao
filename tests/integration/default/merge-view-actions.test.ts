import * as assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import * as vscode from 'vscode';
import { api, askInPopup, reset, write, waitFor, git, root, statusOf, cancellingPages, dropBackupRefs, withSaveParticipants } from '../support/harness';

/**
 * The merge view's host half, driven with the messages its webview posts and reading the
 * messages it sends back.
 *
 * @covers REQ-CNF-017, REQ-CNF-018, REQ-CNF-019, REQ-CNF-040, REQ-CNF-042, REQ-CNF-043
 *
 * The page merges and decides (its model is tier 1's, tools/merge3.test.mjs; its drawing tier
 * 3's, tests/ui/merge-view.test.js). What only the host does is checked here: which stages and
 * headings it hands the page, what it writes and stages, what it refuses, and that the keys reach
 * the page. The webview's DOM is not reachable from a test, so each case captures the panel's
 * message handler and its posts.
 */

type Handler = (message: unknown) => Promise<void>;
type Window = Record<string, unknown>;

async function conflict(twoChunks: boolean): Promise<void> {
  write('m.txt', twoChunks ? 'a1\nmid1\nmid2\nmid3\nmid4\nb1\n' : 'one\ntwo\nthree\n');
  git('add', '-A');
  git('commit', '-q', '--no-gpg-sign', '-m', 'base');
  git('checkout', '-q', '-b', 'incoming');
  write('m.txt', twoChunks ? 'a1-THEIRS\nmid1\nmid2\nmid3\nmid4\nb1-THEIRS\n' : 'one\nTHEIRS\nthree\n');
  git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
  git('checkout', '-q', 'main');
  write('m.txt', twoChunks ? 'a1-OURS\nmid1\nmid2\nmid3\nmid4\nb1-OURS\n' : 'one\nOURS\nthree\n');
  git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
  try {
    git('merge', 'incoming');
  } catch {
    // The conflict is the point.
  }
  await (await api()).repositories.rescan();
  await waitFor(() => statusOf('m.txt') === 'UU', 'm.txt to be unmerged');
}

/** What the host posted to the page, in order. */
let posted: Record<string, unknown>[] = [];

/** Open the merge view on m.txt and hand back what its webview's messages reach. */
async function open(name = 'm.txt'): Promise<Handler> {
  posted = [];
  const window = vscode.window as unknown as Window;
  const create = window.createWebviewPanel as typeof vscode.window.createWebviewPanel;
  let handler: Handler | undefined;
  /** The kinds of the messages of the page itself, in order. */
  const page: unknown[] = [];
  window.createWebviewPanel = (...args: Parameters<typeof vscode.window.createWebviewPanel>) => {
    const panel = create(...args);
    const post = panel.webview.postMessage.bind(panel.webview);
    Object.defineProperty(panel.webview, 'postMessage', {
      configurable: true,
      value: (message: Record<string, unknown>) => {
        posted.push(message);
        return post(message);
      },
    });
    const listen = panel.webview.onDidReceiveMessage.bind(panel.webview);
    Object.defineProperty(panel.webview, 'onDidReceiveMessage', {
      configurable: true,
      value: (listener: Handler, ...rest: unknown[]) => {
        handler = listener;
        const heard: Handler = (message) => { page.push((message as { type?: unknown }).type); return listener(message); };
        return (listen as (...a: unknown[]) => vscode.Disposable)(heard, ...rest);
      },
    });
    return panel;
  };
  try {
    await vscode.commands.executeCommand('gongjubao.openMergeEditor', vscode.Uri.file(join(root(), name)));
  } finally {
    window.createWebviewPanel = create;
  }
  await waitFor(() => handler !== undefined, 'the merge view to listen');
  // The real page runs too. 200 ms after its load it reports its text once more, not edited: over an edit that a case
  // sent before that, the host asked nothing at Cancel.
  await waitFor(() => page.includes('ready') && page.slice(page.indexOf('ready')).includes('edit'), 'the page\'s last report of its load');
  // The page's listener does not wait for the host's work (it is `void this.handle(...)`), and a
  // save now reads git before it writes; `receive` is the same handler, awaited.
  const editor = (await api()).mergeEditor;
  // The cases here answer the popup; IT-NTF-025 answers the page.
  await askInPopup('mergeEditor');
  // The page names the file it holds in Save and Cancel, and itself in an edit.
  const { generation } = editor as unknown as { generation: number };
  return (message: unknown) => editor.receive({ path: name, generation, ...(message as Record<string, unknown>) });
}

/** Run `work` with the warning dialogs answered by `answer`, recording what they asked. */
async function answering<T>(answer: (text: string, items: string[]) => string | undefined, work: () => Promise<T>) {
  const window = vscode.window as unknown as Window;
  const warn = window.showWarningMessage;
  const asked: string[] = [];
  window.showWarningMessage = async (text: string, ...rest: unknown[]) => {
    // A question with words of its own for Cancel has items in place of strings.
    const title = (item: unknown) => (typeof item === 'string' ? item : (item as { title?: string } | undefined)?.title);
    const items = rest.map(title).filter((item) => item !== undefined);
    asked.push(text);
    const picked = answer(text, items);
    return picked === undefined ? undefined : rest.find((item) => title(item) === picked) ?? picked;
  };
  try {
    await work();
  } finally {
    window.showWarningMessage = warn;
  }
  return asked;
}

const file = () => readFileSync(join(root(), 'm.txt'), 'utf8');

/** The backup refs (`refs/gongjubao/backup/`), each as `<object> <ref>`. */
const backups = (): string[] => git('for-each-ref', '--format=%(objectname) %(refname)', 'refs/gongjubao/backup/').split('\n').filter(Boolean);
/** The backup refs made by `run`, removed again after reading; their objects. */
async function keptBy(run: () => Promise<void>): Promise<string[]> {
  const before = new Set(backups());
  await run();
  const made = backups().filter((line) => !before.has(line));
  for (const line of made) git('update-ref', '-d', line.split(' ')[1] ?? '');
  return made.map((line) => line.split(' ')[0] ?? '');
}

async function closeAll(): Promise<void> {
  // Closing the view unsaved asks to confirm (REQ-CNF-017); Exit is the answer here.
  await answering(() => 'Exit', () => Promise.resolve(vscode.commands.executeCommand('workbench.action.closeAllEditors')));
  for (const args of [['merge', '--abort'], ['checkout', '-q', '--force', 'main'], ['branch', '-D', 'incoming']]) {
    try {
      git(...args);
    } catch {
      // Already in that state.
    }
  }
  // Each Save keeps the file it replaces under refs/gongjubao/backup/.
  dropBackupRefs();
}

/** @covers REQ-CNF-040 */
describe('IT-CNF-040 — the merge tab gets the index stages, ours on the left, each headed by its commit', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    await vscode.workspace.getConfiguration('gongjubao').update('merge.incomingSide', undefined, vscode.ConfigurationTarget.Global);
    await closeAll();
  });

  it('reads the base from stage 1, though the default marker style writes none', async () => {
    await conflict(false);
    assert.ok(!file().includes('|||||||'), 'the control: no base in the file');
    await open();
    const data = (await api()).mergeEditor.lastData;
    assert.ok(data, 'the page was given its data');
    assert.deepEqual(data.stages, { base: 'one\ntwo\nthree\n', ours: 'one\nOURS\nthree\n', theirs: 'one\nTHEIRS\nthree\n' });
    assert.equal(data.leftSide, 'ours', 'the current branch on the left by default');
    const head = git('rev-parse', '--short', 'HEAD').trim();
    const incoming = git('rev-parse', '--short', 'incoming').trim();
    // The side's role first, then its ref and commit (mockup merge-narrow).
    assert.equal(data.headings.ours, `Yours · main · ${head}`);
    assert.equal(data.headings.theirs, `Theirs · incoming · ${incoming}`);
    assert.equal(data.labels.ours.take, 'Accept Yours');
  });

  it('swaps the sides with merge.incomingSide set to left', async () => {
    await conflict(false);
    await vscode.workspace.getConfiguration('gongjubao').update('merge.incomingSide', 'left', vscode.ConfigurationTarget.Global);
    await open();
    const data = (await api()).mergeEditor.lastData;
    assert.equal(data?.leftSide, 'theirs');
    // The words follow the role, not the column.
    assert.equal(data?.labels.theirs.take, 'Accept Theirs');
  });
});

/** @covers REQ-CNF-043 */
describe('IT-CNF-043 — Save and Stage, Save, and what they refuse', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(closeAll);

  it('refuses Save and Stage with a conflict left, saying how many, and writes nothing', async () => {
    await conflict(false);
    const before = file();
    const post = await open();
    const asked = await answering(() => undefined, () => post({ type: 'save-stage', text: 'one\ntwo\nthree\n', remaining: 1 }));
    assert.match(asked[0] ?? '', /^1 conflict left/);
    assert.equal(file(), before);
    assert.equal(statusOf('m.txt'), 'UU');
  });

  it('Save writes the text as it stands and leaves the file unmerged', async () => {
    await conflict(false);
    const post = await open();
    const info = vscode.window as unknown as Window;
    const shown = info.showInformationMessage;
    info.showInformationMessage = async () => undefined;
    try {
      await post({ type: 'save', text: 'one\ntwo\nthree\n', remaining: 1 });
    } finally {
      info.showInformationMessage = shown;
    }
    assert.equal(file(), 'one\ntwo\nthree\n');
    assert.equal(statusOf('m.txt'), 'UU', 'still unmerged: nothing was staged');
  });

  // Save keeps the tab open, as VS Code's Save does.
  it('Save keeps the view open, and a second Save writes too', async () => {
    await conflict(false);
    const post = await open();
    const info = vscode.window as unknown as Window;
    const shown = info.showInformationMessage;
    info.showInformationMessage = async () => undefined;
    let asked: string[] = [];
    try {
      asked = await answering(() => undefined, async () => {
        await post({ type: 'save', text: 'one\nFIRST\nthree\n', remaining: 0 });
        assert.equal(file(), 'one\nFIRST\nthree\n', 'the control: the first Save wrote');
        assert.ok(mergeTabOpen(), 'Save closed the view');
        await post({ type: 'save', text: 'one\nSECOND\nthree\n', remaining: 0 });
      });
    } finally {
      info.showInformationMessage = shown;
    }
    assert.deepEqual(asked, [], 'the second Save was refused');
    assert.equal(file(), 'one\nSECOND\nthree\n');
    assert.equal(statusOf('m.txt'), 'UU', 'still unmerged: nothing was staged');
    assert.ok(mergeTabOpen());
  });

  // The hash a Save takes after writing is the file's from then on, so
  // another program's edit after the first Save still stops the second.
  it('refuses a second Save over the working file edited after the first one', async () => {
    await conflict(false);
    const post = await open();
    const info = vscode.window as unknown as Window;
    const shown = info.showInformationMessage;
    info.showInformationMessage = async () => undefined;
    try {
      await post({ type: 'save', text: 'one\nFIRST\nthree\n', remaining: 0, changes: 1 });
      assert.equal(file(), 'one\nFIRST\nthree\n', 'the control: the first Save wrote');
      write('m.txt', 'edited elsewhere\n');
      const before = snapshot('m.txt');
      const asked = await answering(() => undefined, () => post({ type: 'save', text: 'one\nSECOND\nthree\n', remaining: 0, changes: 2 }));
      assert.match(asked.join('\n'), /resolved or changed since the merge view opened/);
      assert.equal(snapshot('m.txt'), before, 'the other program\'s edit was overwritten');
    } finally {
      info.showInformationMessage = shown;
    }
  });

  it('does not open over an edit another program made while the open asked about the file\'s edits', async () => {
    await conflict(false);
    write('m.txt', file().replace('OURS', 'OURS edited by hand'));
    const asked = await tryOpen('m.txt', (_text, items) => {
      if (items.length > 0) write('m.txt', 'edited elsewhere during the question\n');
      return items.find((item) => item === 'Use the Merge View');
    });
    assert.match(asked[0] ?? '', /was edited after git wrote the conflict/, 'the control: the open asked');
    assert.match(asked[1] ?? '', /^Use the Merge View was not started: .* changed while the question was open/);
    assert.ok(!mergeTabOpen(), 'the merge view opened over the edit');
    assert.equal(file(), 'edited elsewhere during the question\n');
  });

  // A second click while a Save is written is dropped, and only the Save that wrote says so, with its own count.
  it('answers a Save with its own edit count, and a second one sent while it is written with nothing', async () => {
    await conflict(false);
    const post = await open();
    const info = vscode.window as unknown as Window;
    const shown = info.showInformationMessage;
    info.showInformationMessage = async () => undefined;
    try {
      const first = post({ type: 'save', text: 'one\nFIRST\nthree\n', remaining: 0, changes: 1 });
      await post({ type: 'save', text: 'one\nSECOND\nthree\n', remaining: 0, changes: 2 });
      await first;
    } finally {
      info.showInformationMessage = shown;
    }
    assert.equal(file(), 'one\nFIRST\nthree\n', 'the control: the second Save was dropped');
    assert.deepEqual(posted.filter((message) => message.type === 'saved'), [{ type: 'saved', changes: 1 }]);
  });

  it('Cancel right after a Save closes without asking; an edit after the Save asks', async () => {
    await conflict(false);
    const info = vscode.window as unknown as Window;
    const shown = info.showInformationMessage;
    info.showInformationMessage = async () => undefined;
    const closed = () => !mergeTabOpen();
    try {
      let post = await open();
      await post({ type: 'edit', text: 'one\nTYPED\nthree\n', edited: true });
      await post({ type: 'save', text: 'one\nTYPED\nthree\n', remaining: 0 });
      const quiet = await answering(() => 'Exit', async () => {
        await post({ type: 'cancel' });
        await waitFor(closed, 'the tab to close');
      });
      assert.deepEqual(quiet, [], 'saved, nothing to ask');
      // A fresh conflict for the second half: the saved file has no markers, and reopening it would ask.
      git('checkout', '-q', '-m', '--', 'm.txt');
      assert.match(file(), /^<<<<<<< /m, 'the control: the conflict is back');
      post = await open();
      await post({ type: 'edit', text: 'one\nTYPED\nthree\n', edited: true });
      await post({ type: 'save', text: 'one\nTYPED\nthree\n', remaining: 0 });
      await post({ type: 'edit', text: 'one\nTYPED AGAIN\nthree\n', edited: true });
      let questions = 0;
      const asked = await answering(() => { questions += 1; return 'Exit'; }, async () => {
        await post({ type: 'cancel' });
        await waitFor(() => closed() && questions > 0, 'the question and the tab to close');
      });
      assert.match(asked[0] ?? '', /exit without applying changes/);
      assert.equal(file(), 'one\nTYPED\nthree\n', 'Cancel leaves the file as the Save wrote it');
    } finally {
      info.showInformationMessage = shown;
    }
  });

  it('Save keeps a copy of the conflicted file it replaces', async () => {
    await conflict(false);
    const before = file();
    const post = await open();
    const info = vscode.window as unknown as Window;
    const shown = info.showInformationMessage;
    info.showInformationMessage = async () => undefined;
    let kept: string[] = [];
    try {
      kept = await keptBy(() => post({ type: 'save', text: 'one\ntwo\nthree\n', remaining: 1 }).then(() => undefined));
    } finally {
      info.showInformationMessage = shown;
    }
    console.log(`IT-CNF-043 kept: ${JSON.stringify(kept)}`);
    assert.equal(file(), 'one\ntwo\nthree\n', 'the control: Save wrote the file');
    assert.equal(kept.length, 1, 'no copy was kept');
    assert.equal(git('cat-file', '-p', kept[0] ?? ''), before, 'the copy is not the file as it was, markers and all');
  });

  it('Save and Stage with none left writes, stages, and the file leaves the list', async () => {
    await conflict(false);
    const post = await open();
    await post({ type: 'save-stage', text: 'one\nTHEIRS\nthree\n', remaining: 0 });
    assert.equal(file(), 'one\nTHEIRS\nthree\n');
    assert.equal(git('show', ':0:m.txt'), 'one\nTHEIRS\nthree\n');
    await waitFor(() => statusOf('m.txt') !== 'UU', 'm.txt to leave the conflicts list');
  });

  it('refuses to save over a conflicted symlink, which would write through it', async () => {
    // The link points at x.txt in base, a.txt in ours, b.txt in theirs: git leaves ours, -> a.txt.
    write('a.txt', 'a stays\n');
    write('b.txt', 'b stays\n');
    symlinkSync('x.txt', join(root(), 'link'));
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-b', 'incoming');
    rmSync(join(root(), 'link'));
    symlinkSync('b.txt', join(root(), 'link'));
    git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
    git('checkout', '-q', 'main');
    rmSync(join(root(), 'link'));
    symlinkSync('a.txt', join(root(), 'link'));
    git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
    try {
      git('merge', 'incoming');
    } catch {
      // The conflict is the point.
    }
    await (await api()).repositories.rescan();
    await waitFor(() => statusOf('link') === 'UU', 'link to be unmerged');
    const post = await open('link');
    const asked = await answering(() => undefined, () => post({ type: 'save', text: 'b.txt', remaining: 0 }));
    assert.equal(readFileSync(join(root(), 'a.txt'), 'utf8'), 'a stays\n', 'the file a link points at is untouched');
    assert.equal(readFileSync(join(root(), 'b.txt'), 'utf8'), 'b stays\n');
    assert.equal(statusOf('link'), 'UU', 'nothing was staged');
    assert.match(asked.join('\n'), /^Saving the merge was not started: .*symbolic link.*Nothing was changed\./m, `a refusal was shown: ${JSON.stringify(asked)}`);
  });

  it('writes nothing out of the repository when a link takes the folder\'s place while the copy is kept', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'gongjubao-merge-link-'));
    const { git: executor } = (await api()).repositories;
    const own = executor.run;
    try {
      for (const [branch, text] of [['main', 'base\n'], ['incoming', 'theirs\n'], ['main', 'ours\n']] as const) {
        if (text === 'theirs\n') git('checkout', '-q', '-b', branch);
        if (text === 'ours\n') git('checkout', '-q', branch);
        write('sub/m.txt', text);
        git('add', '-A');
        git('commit', '-q', '--no-gpg-sign', '-m', text.trim());
      }
      try { git('merge', 'incoming'); } catch { /* The conflict is the point. */ }
      await (await api()).repositories.rescan();
      await waitFor(() => statusOf('sub/m.txt') === 'UU', 'sub/m.txt to be unmerged');
      const post = await open('sub/m.txt');
      let swapped = false;
      executor.run = async (...given: Parameters<typeof own>) => {
        const result = await own.apply(executor, given);
        if (!swapped && given[0][0] === 'update-ref') {
          swapped = true;
          rmSync(join(root(), 'sub'), { recursive: true });
          symlinkSync(outside, join(root(), 'sub'));
        }
        return result;
      };
      const asked = await answering(() => undefined, () => post({ type: 'save', text: '<<<<<<< x\nours\n=======\ntheirs\n>>>>>>> y\n', remaining: 1 }));
      assert.ok(swapped, 'the control: the folder was replaced');
      assert.deepEqual(readdirSync(outside), []);
      assert.match(asked.join('\n'), /^Saving was not started: sub\/m\.txt is no longer the file that was opened/m);
    } finally {
      executor.run = own;
      rmSync(join(root(), 'sub'), { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('ignores a save whose count is not a count (the page\'s message is data)', async () => {
    await conflict(false);
    const before = file();
    const post = await open();
    await post({ type: 'save-stage', text: 'x\n', remaining: '0' });
    await post({ type: 'save-stage', text: 'x\n', remaining: -1 });
    assert.equal(file(), before);
  });

  it('Save and Stage, Cancel on the stage\'s review page: saved, still unmerged, said as a Save', async () => {
    await conflict(false);
    const post = await open();
    const { pages, said } = await cancellingPages((argv) => argv[0] === 'add', () => post({ type: 'save-stage', text: 'one\nTHEIRS\nthree\n', remaining: 0 }));
    assert.deepEqual(pages, ['add -- m.txt']);
    assert.equal(file(), 'one\nTHEIRS\nthree\n');
    assert.equal(statusOf('m.txt'), 'UU', 'nothing was staged');
    assert.deepEqual(said, ['Saved m.txt. It is still conflicted until it is staged.'], 'a cancel is not an error; the save is said');
  });
});

/** The index, the status and every file's bytes, so a refused write is seen to have changed nothing. */
function snapshot(...files: string[]): string {
  return JSON.stringify([git('ls-files', '-s'), git('status', '--porcelain=v2', '--untracked-files=all'),
    ...files.map((name) => readFileSync(join(root(), name)).toString('base64'))]);
}

/** Run the merge view's command on `name` without waiting for a page: it may refuse to open. */
async function tryOpen(name: string, answer: (text: string, items: string[]) => string | undefined = () => undefined): Promise<string[]> {
  return answering(answer, () => Promise.resolve(vscode.commands.executeCommand('gongjubao.openMergeEditor', vscode.Uri.file(join(root(), name)))));
}

const mergeTabOpen = () => vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => tab.label.startsWith('Merge ')));

/** @covers REQ-CNF-053 */
describe('IT-CNF-053 — the continue after the last file shows in the status bar while git runs, past the 300 ms clock', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(async () => {
    rmSync(join(hooks(), 'pre-commit'), { force: true });
    await closeAll();
    for (const args of [['merge', '--abort'], ['rebase', '--abort']]) {
      try { git(...args); } catch { /* not in one */ }
    }
  });

  const hooks = () => git('rev-parse', '--path-format=absolute', '--git-path', 'hooks').trim();

  /**
   * A pre-commit hook that holds the commit `git merge --continue` makes 600 ms, then exits `code`: past the 300 ms
   * clock, inside git's own run, after any review page (the clock starts when git does), so a bar shows; a quicker
   * continue would show none (afterClock, UT-LOG-130).
   */
  function slowCommit(code: number): void {
    mkdirSync(hooks(), { recursive: true });
    writeFileSync(join(hooks(), 'pre-commit'), `#!/bin/sh\nsleep 0.6\nexit ${code}\n`, { mode: 0o755 });
  }

  /** The Window progress shown during `work`, with when each one's task ended, and what else was said, in order. */
  async function recording(work: (events: readonly string[]) => Promise<void>): Promise<string[]> {
    const window = vscode.window as unknown as Record<string, unknown>;
    const progress = window.withProgress as typeof vscode.window.withProgress;
    const error = window.showErrorMessage;
    const events: string[] = [];
    window.withProgress = ((options: vscode.ProgressOptions, task: Parameters<typeof vscode.window.withProgress>[1]) => {
      if (options.location !== vscode.ProgressLocation.Window) return progress(options, task);
      events.push(`start ${options.title ?? ''}`);
      return progress(options, (...rest) => Promise.resolve(task(...rest)).finally(() => events.push('end')));
    }) as typeof vscode.window.withProgress;
    window.showErrorMessage = async (text: string) => { events.push(`error ${text}`); return undefined; };
    try {
      await work(events);
    } finally {
      window.withProgress = progress;
      window.showErrorMessage = error;
    }
    return events;
  }

  it('shows "Continuing the merge in …" while a slow merge --continue runs, and ends the merge', async () => {
    await conflict(false);
    const post = await open();
    slowCommit(0);
    const events = await recording(async () => {
      await post({ type: 'save-stage', text: 'one\nTHEIRS\nthree\n', remaining: 0 });
      const editor = (await api()).mergeEditor;
      assert.ok(editor.continuing, 'the last file started no continue');
      await editor.continuing;
    });
    console.log(`IT-CNF-053 events: ${JSON.stringify(events)}`);
    assert.equal(events.filter((event) => event.startsWith('start Continuing')).length, 1, JSON.stringify(events));
    assert.match(events.find((event) => event.startsWith('start Continuing')) ?? '', /^start Continuing the merge in \S.*…$/);
    assert.throws(() => git('rev-parse', '-q', '--verify', 'MERGE_HEAD'), 'the merge ended');
  });

  it('a continue that fails ends its progress before it says so', async () => {
    await conflict(false);
    const post = await open();
    slowCommit(1);
    const events = await recording(async (seen) => {
      await post({ type: 'save-stage', text: 'one\nTHEIRS\nthree\n', remaining: 0 });
      await (await api()).mergeEditor.continuing;
      // Said by the continue itself, or after it (the old order): waited for either way.
      await waitFor(() => seen.some((event) => event.startsWith('error')), 'the failure to be said');
    });
    console.log(`IT-CNF-053 failure events: ${JSON.stringify(events)}`);
    assert.deepEqual(events.map((event) => event.split(' ')[0]), ['start', 'end', 'error'], JSON.stringify(events));
    assert.match(events[2] ?? '', /^error Could not continue in /);
    assert.doesNotThrow(() => git('rev-parse', '-q', '--verify', 'MERGE_HEAD'), 'the merge is still there to continue');
  });

  it('shows no progress while the user answers the unstaged files\' question, nor before git starts', async () => {
    // A rebase stopped at a conflict, and another file changed: Continue asks what to do with it (REQ-CNF-050).
    write('m.txt', 'one\ntwo\nthree\n');
    write('u.txt', 'u\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-b', 'incoming');
    write('m.txt', 'one\nTHEIRS\nthree\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
    git('checkout', '-q', 'main');
    write('m.txt', 'one\nOURS\nthree\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
    try { git('-c', 'core.editor=true', 'rebase', 'incoming'); } catch { /* the conflict is the point */ }
    write('u.txt', 'changed\n');
    await (await api()).repositories.rescan();
    await waitFor(() => statusOf('m.txt') === 'UU', 'm.txt to be unmerged');
    const post = await open();
    let asked = 0;
    const events = await recording(async () => {
      // The question is answered after 600 ms, past the clock, by dismissing it: nothing is continued.
      await answering(() => undefined, async () => {
        const window = vscode.window as unknown as Record<string, unknown>;
        const answer = window.showWarningMessage as (...rest: unknown[]) => Promise<unknown>;
        window.showWarningMessage = async (...rest: unknown[]) => {
          asked += 1;
          const from = performance.now();
          await waitFor(() => performance.now() - from > 600, 'the user to answer', 5_000);
          return answer(...rest);
        };
        await post({ type: 'save-stage', text: 'one\nTHEIRS\nthree\n', remaining: 0 });
        await (await api()).mergeEditor.continuing;
      });
    });
    assert.equal(asked, 1, 'the control: the unstaged file was asked about');
    assert.deepEqual(events, [], 'a progress showed while the question waited for the user');
  });
});

/** @covers REQ-CNF-043 */
describe('IT-CNF-043 — what the merge view refuses to open or to save over', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(closeAll);

  it('refuses a file that is not conflicted, leaving its dirty bytes and its index entry', async () => {
    write('n.txt', 'committed\n');
    git('add', 'n.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'n');
    write('n.txt', 'dirty work\n');
    const before = snapshot('n.txt');
    const asked = await tryOpen('n.txt');
    assert.match(asked.join('\n'), /is not conflicted/);
    assert.ok(!mergeTabOpen(), 'no merge view was opened');
    assert.equal(snapshot('n.txt'), before, 'the file or the index changed');
  });

  it('refuses a modify/delete conflict, where taking the deleting side staged an empty file', async () => {
    write('d.txt', 'base\n');
    git('add', 'd.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-b', 'incoming');
    write('d.txt', 'theirs changed it\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
    git('checkout', '-q', 'main');
    git('rm', '-q', 'd.txt');
    git('commit', '-q', '--no-gpg-sign', '-m', 'ours deletes');
    try { git('merge', 'incoming'); } catch { /* the conflict is the point */ }
    assert.match(statusOf('d.txt'), /^(DU|UD)$/, 'the control: a modify/delete conflict');
    const before = snapshot('d.txt');
    const asked = await tryOpen('d.txt');
    assert.match(asked.join('\n'), /deleted on one side/);
    assert.ok(!mergeTabOpen());
    assert.equal(snapshot('d.txt'), before);
  });

  it('refuses a conflict-marker-size wider than it can write', async () => {
    const attributes = git('rev-parse', '--path-format=absolute', '--git-path', 'info/attributes').trim();
    mkdirSync(dirname(attributes), { recursive: true });
    writeFileSync(attributes, 'w.txt conflict-marker-size=100000\n');
    try {
      write('w.txt', 'base\n');
      git('add', 'w.txt');
      git('commit', '-q', '--no-gpg-sign', '-m', 'base');
      git('checkout', '-q', '-b', 'incoming');
      write('w.txt', 'theirs\n');
      git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
      git('checkout', '-q', 'main');
      write('w.txt', 'ours\n');
      git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
      try { git('merge', 'incoming'); } catch { /* the conflict is the point */ }
      assert.match(readFileSync(join(root(), 'w.txt'), 'utf8'), /^<{100000} /m, 'the control: git wrote 100000-character markers');
      const before = snapshot('w.txt');
      const asked = await tryOpen('w.txt');
      assert.match(asked.join('\n'), /conflict-marker-size/);
      assert.ok(!mergeTabOpen(), 'no merge view was opened');
      assert.equal(snapshot('w.txt'), before);
    } finally {
      rmSync(attributes, { force: true });
      try { git('merge', '--abort'); } catch { /* none */ }
    }
  });

  it('refuses a binary conflict, which the text round trip corrupts', async () => {
    const bytes = (tail: number) => Buffer.from([0x89, 0x50, 0x00, 0x01, 0xff, 0xfe, tail, 0x0a]);
    writeFileSync(join(root(), 'b.bin'), bytes(1));
    git('add', 'b.bin');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-b', 'incoming');
    writeFileSync(join(root(), 'b.bin'), bytes(2));
    git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
    git('checkout', '-q', 'main');
    writeFileSync(join(root(), 'b.bin'), bytes(3));
    git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
    try { git('merge', 'incoming'); } catch { /* the conflict is the point */ }
    assert.equal(statusOf('b.bin'), 'UU');
    const before = snapshot('b.bin');
    const asked = await tryOpen('b.bin');
    assert.match(asked.join('\n'), /is not text/);
    assert.ok(!mergeTabOpen());
    assert.equal(snapshot('b.bin'), before);
  });

  it('asks before replacing edits made to the conflicted file, and Open the File keeps them', async () => {
    await conflict(false);
    write('m.txt', file().replace('OURS', 'OURS edited by hand'));
    const before = snapshot('m.txt');
    const asked = await tryOpen('m.txt', (_text, items) => items.find((item) => item === 'Open the File'));
    assert.match(asked.join('\n'), /was edited after git wrote the conflict/);
    assert.ok(!mergeTabOpen(), 'the merge view did not open over the edits');
    assert.equal(snapshot('m.txt'), before);
  });

  it('refuses to save over a resolution another program made while the view was open', async () => {
    await conflict(false);
    const post = await open();
    write('m.txt', 'resolved elsewhere\n');
    git('add', 'm.txt');
    const before = snapshot('m.txt');
    const asked = await answering(() => undefined, () => post({ type: 'save-stage', text: 'one\nTHEIRS\nthree\n', remaining: 0 }));
    assert.match(asked.join('\n'), /resolved or changed since the merge view opened/);
    assert.equal(snapshot('m.txt'), before, 'the other program\'s resolution was overwritten');
  });

  it('refuses to save over the working file edited while the view was open', async () => {
    await conflict(false);
    const post = await open();
    write('m.txt', 'edited elsewhere\n');
    const before = snapshot('m.txt');
    const asked = await answering(() => undefined, () => post({ type: 'save', text: 'one\nTHEIRS\nthree\n', remaining: 0 }));
    assert.match(asked.join('\n'), /resolved or changed since the merge view opened/);
    assert.equal(snapshot('m.txt'), before);
  });

  it('asks before staging a text with conflict markers, and keeps the file conflicted', async () => {
    await conflict(false);
    const post = await open();
    const marked = 'one\n<<<<<<< mine\nOURS\n=======\nTHEIRS\n>>>>>>> theirs\nthree\n';
    const before = snapshot('m.txt');
    const asked = await answering((_text, items) => items.find((item) => item === 'Continue'),
      () => post({ type: 'save-stage', text: marked, remaining: 0 }));
    assert.match(asked.join('\n'), /still contains conflict markers/);
    assert.equal(snapshot('m.txt'), before, 'Continue wrote or staged something');
    const info = vscode.window as unknown as Window;
    const shown = info.showInformationMessage;
    info.showInformationMessage = async () => undefined;
    try {
      await answering((_text, items) => items.find((item) => item === 'Save and Keep Conflicted'),
        () => post({ type: 'save-stage', text: marked, remaining: 0 }));
    } finally {
      info.showInformationMessage = shown;
    }
    assert.equal(file(), marked);
    assert.equal(statusOf('m.txt'), 'UU', 'the markers were staged');
  });
});

/** @covers REQ-CNF-017 */
describe('IT-CNF-017 — Cancel asks only when the merged text was edited', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(closeAll);

  it('closes without asking before an edit, and asks after one, leaving the file as it was', async () => {
    await conflict(false);
    const before = file();
    let post = await open();
    const closed = () => vscode.window.tabGroups.activeTabGroup.activeTab?.label !== 'Merge m.txt';
    // The question, when there is one, is asked as the panel closes, before the tab is gone.
    const quiet = await answering(() => 'Exit', async () => {
      await post({ type: 'cancel' });
      await waitFor(closed, 'the tab to close');
    });
    assert.deepEqual(quiet, [], 'nothing edited, nothing to ask');
    post = await open();
    await post({ type: 'edit', text: 'one\nTYPED\nthree\n', edited: true });
    let questions = 0;
    const asked = await answering(() => { questions += 1; return 'Exit'; }, async () => {
      await post({ type: 'cancel' });
      await waitFor(() => closed() && questions > 0, 'the question and the tab to close');
    });
    assert.match(asked[0] ?? '', /exit without applying changes/);
    assert.equal(file(), before);
  });
});

/** @covers REQ-CNF-042 */
describe('IT-CNF-042 — the merge keys reach the page as its actions', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(closeAll);

  it('posts next, previous and the three takes; deny has no key', async () => {
    await conflict(true);
    await open();
    await waitFor(() => vscode.window.tabGroups.activeTabGroup.activeTab?.label === 'Merge m.txt', 'the merge view in front');
    for (const command of ['gongjubao.merge.nextConflict', 'gongjubao.merge.previousConflict',
      'gongjubao.merge.acceptLeft', 'gongjubao.merge.acceptRight', 'gongjubao.merge.acceptBoth']) {
      await vscode.commands.executeCommand(command);
    }
    assert.deepEqual(posted.filter((message) => message.type === 'key').map((message) => message.action),
      ['next', 'previous', 'takeLeft', 'takeRight', 'takeBoth']);
    const commands = await vscode.commands.getCommands(true);
    assert.ok(!commands.some((command) => /^gongjubao\.merge\.deny/.test(command)), 'no deny command to bind');
  });
});

/** @covers REQ-CNF-018 */
describe('IT-CNF-019 — deleting the markers by hand does not resolve the file', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(closeAll);

  it('still lists the file as conflicted until it is staged', async () => {
    // REQ-CNF-018's acceptance: "A file whose markers were deleted manually without staging is
    // still listed as conflicted." The extension must not infer resolution from their absence.
    await conflict(false);
    write('m.txt', 'one\nOURS\nthree\n');
    assert.ok(!file().includes('<<<<<<<'), 'the control: the markers really are gone');
    await (await api()).repositories.rescan();
    assert.equal(statusOf('m.txt'), 'UU');
  });
});

/** @covers REQ-CNF-001 */
describe('IT-CNF-001 — Merge in the conflicts list opens the merge view', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(closeAll);

  it('opens the merge view on the picked file', async () => {
    // It passed a repository-relative path string to a command that takes a Uri or a tree
    // node, so nothing opened at all.
    await conflict(false);
    const window = vscode.window as unknown as Window;
    const pick = window.showQuickPick;
    const create = window.createWebviewPanel as typeof vscode.window.createWebviewPanel;
    const opened: string[] = [];
    window.showQuickPick = async (items: readonly unknown[]) =>
      typeof items[0] === 'string' ? 'Merge' : [items[0]];
    window.createWebviewPanel = (...args: Parameters<typeof vscode.window.createWebviewPanel>) => {
      opened.push(args[1]);
      return create(...args);
    };
    try {
      await vscode.commands.executeCommand('gongjubao.resolveConflicts');
    } finally {
      window.showQuickPick = pick;
      window.createWebviewPanel = create;
    }
    assert.equal(opened.length, 1, 'one merge view');
    assert.match(opened[0] ?? '', /m\.txt/);
  });
});

/** @covers REQ-CNF-047 */
describe('IT-CNF-047 — the merge view resumes from its own partial Save', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(closeAll);

  /** Save from the page, its information message answered. */
  async function save(post: Handler, text: string, remaining: number): Promise<void> {
    const info = vscode.window as unknown as Window;
    const shown = info.showInformationMessage;
    info.showInformationMessage = async () => undefined;
    try {
      await post({ type: 'save', text, remaining });
    } finally {
      info.showInformationMessage = shown;
    }
  }

  it('reopens a file saved with one conflict decided and one left as markers without asking, from the file', async () => {
    await conflict(true);
    // What the page's Save sends (UT-CNF-047's savedText): the first conflict taken from Yours, the second open.
    const partial = 'a1-OURS\nmid1\nmid2\nmid3\nmid4\n<<<<<<< Yours\nb1-OURS\n=======\nb1-THEIRS\n>>>>>>> Theirs\n';
    await save(await open(), partial, 1);
    assert.equal(file(), partial);
    assert.equal(statusOf('m.txt'), 'UU', 'still unmerged: nothing was staged');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const asked = await answering(() => undefined, () => open());
    assert.deepEqual(asked, [], 'reopening asked first');
    const data = (await api()).mergeEditor.lastData;
    assert.equal(data?.resume, partial, 'the page resumes from the saved file');
    assert.equal(data?.diff3, false);
  });

  it('still asks for a file without markers, as an older Save left it (the repro of #173 point 8)', async () => {
    await conflict(true);
    // The Save of before REQ-CNF-047: an open conflict kept its base text, so the file held no trace of it.
    await save(await open(), 'a1-OURS\nmid1\nmid2\nmid3\nmid4\nb1\n', 1);
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    const asked = await tryOpen('m.txt', (_text, items) => items.find((item) => item === 'Open the File'));
    assert.match(asked.join('\n'), /was edited after git wrote the conflict/);
    assert.ok(!mergeTabOpen());
  });

  it('tells the page to write the base too under merge.conflictStyle diff3', async () => {
    git('config', 'merge.conflictStyle', 'diff3');
    try {
      await conflict(false);
      assert.ok(file().includes('|||||||'), 'the control: git wrote the base');
      await open();
      const data = (await api()).mergeEditor.lastData;
      assert.equal(data?.diff3, true);
      assert.equal(data?.resume, undefined, 'the file is what git wrote, so the view starts from the stages');
    } finally {
      git('config', '--unset', 'merge.conflictStyle');
    }
  });
});

/**
 * IT-CNF-054 — the merge view's Save is VS Code's Save once no conflict is left; a text that still holds
 * conflict markers is written as it is.
 *
 * @covers REQ-CNF-054
 */
describe('IT-CNF-054 — Save and Save and Stage format the merged file as VS Code\'s own Save does', function () {
  this.timeout(60_000);
  beforeEach(async () => reset());
  afterEach(closeAll);

  // A file of its own: VS Code can keep a disposed code editor on m.txt's document after another suite's case (the
  // default label, cbf1f1fa: "InstantiationService has been disposed" in the format participant), and formatOnSave
  // then fails on that document only.
  const NAME = 'fmt.txt';
  async function conflicted(eol = '\n'): Promise<void> {
    const put = (name: string, text: string) => writeFileSync(join(root(), name), text.replace(/\n/g, eol));
    put(NAME, 'one\ntwo\nthree\n');
    git('add', '-A');
    git('commit', '-q', '--no-gpg-sign', '-m', 'base');
    git('checkout', '-q', '-b', 'incoming');
    put(NAME, 'one\nTHEIRS\nthree\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'theirs');
    git('checkout', '-q', 'main');
    put(NAME, 'one\nOURS\nthree\n');
    git('commit', '-q', '--no-gpg-sign', '-am', 'ours');
    try {
      git('merge', 'incoming');
    } catch {
      // The conflict is the point.
    }
    await (await api()).repositories.rescan();
    await waitFor(() => statusOf(NAME) === 'UU', `${NAME} to be unmerged`);
  }
  const onDisk = () => readFileSync(join(root(), NAME), 'utf8');

  /** Runs `work` with the information messages answered with nothing. */
  async function quietly(work: () => Promise<void>): Promise<void> {
    const info = vscode.window as unknown as Window;
    const shown = info.showInformationMessage;
    info.showInformationMessage = async () => undefined;
    try {
      await work();
    } finally {
      info.showInformationMessage = shown;
    }
  }

  it('Save formats the resolved text, and gives the page the text as saved', async () => {
    await conflicted();
    const post = await open(NAME);
    await withSaveParticipants(() => quietly(() => post({ type: 'save', text: '  one  \n  RESOLVED\nthree', remaining: 0, changes: 1 })));
    assert.equal(onDisk(), 'one\nRESOLVED\nthree\n');
    const saved = posted.filter((each) => each.type === 'saved');
    assert.deepEqual(saved.at(-1), { type: 'saved', changes: 1, text: 'one\nRESOLVED\nthree\n' }, 'the page was not given the saved text');
    assert.equal(statusOf(NAME), 'UU', 'still unmerged: nothing was staged');
  });

  it('Save and Stage stages the formatted text', async () => {
    await conflicted();
    const post = await open(NAME);
    await withSaveParticipants(() => post({ type: 'save-stage', text: '  one  \n  RESOLVED\nthree', remaining: 0 }));
    assert.equal(onDisk(), 'one\nRESOLVED\nthree\n');
    assert.equal(git('show', `:0:${NAME}`), 'one\nRESOLVED\nthree\n');
  });

  it('writes a text with a conflict left as it is, markers and blanks and all', async () => {
    await conflicted();
    const post = await open(NAME);
    const text = '  one  \n<<<<<<< HEAD\nOURS  \n=======\nTHEIRS\n>>>>>>> incoming\nthree';
    await withSaveParticipants(() => quietly(() => post({ type: 'save', text, remaining: 1 })));
    assert.equal(onDisk(), text);
  });

  // The merge view's Save asks before it replaces unsaved text of the
  // file's editor, as the diff's Save does.
  it('asks before it replaces unsaved text of the file\'s editor, and on no answer writes nothing', async () => {
    await conflicted();
    const post = await open(NAME);
    const before = onDisk();
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(join(root(), NAME)));
    const editor = await vscode.window.showTextDocument(document, { preview: false, viewColumn: vscode.ViewColumn.Beside });
    try {
      await editor.edit((edit) => edit.insert(new vscode.Position(0, 0), 'typed in the tab\n'));
      const asked = await answering(() => undefined, () => quietly(() => post({ type: 'save', text: 'one\nRESOLVED\nthree\n', remaining: 0 })));
      assert.match(asked.join('\n'), /fmt\.txt has unsaved changes in its editor\. This comparison does not show them\./, JSON.stringify(asked));
      assert.equal(onDisk(), before, 'Save wrote the file');
      assert.ok(document.isDirty && document.getText().startsWith('typed in the tab\n'), 'the tab lost its text');
      assert.equal(posted.filter((each) => each.type === 'saved').length, 0, 'the page was told it saved');
    } finally {
      await vscode.window.showTextDocument(document);
      await vscode.commands.executeCommand('workbench.action.files.revert');
    }
  });

  // Item 4: a CRLF file keeps its line endings, and the page is not sent a text that differs only in them.
  it('saves a CRLF file with CRLF, and sends the page no text', async () => {
    await conflicted('\r\n');
    const post = await open(NAME);
    await quietly(() => post({ type: 'save', text: 'one\nRESOLVED\nthree\n', remaining: 0, changes: 1 }));
    assert.equal(onDisk(), 'one\r\nRESOLVED\r\nthree\r\n');
    assert.deepEqual(posted.filter((each) => each.type === 'saved').at(-1), { type: 'saved', changes: 1 });
  });

  it('writes the resolved text as it is with the settings off (the control)', async () => {
    await conflicted();
    const post = await open(NAME);
    await quietly(() => post({ type: 'save', text: '  one  \n  RESOLVED\nthree', remaining: 0 }));
    assert.equal(onDisk(), '  one  \n  RESOLVED\nthree');
  });
});
