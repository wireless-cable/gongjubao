/**
 * UT-NTF-021 — a confirmation inside a view: its keys, its one open question, and Rollback's own.
 *
 * @covers REQ-NTF-021, REQ-CMT-060, REQ-CMT-061, REQ-CMT-092
 */

import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { DEAD_TIME_MS, isAnswer, isAsking, MOVED_PX, opensFind, OpenQuestion, PressGuard, questionStep } from '../src/core/question.ts';
import { isFromPage } from '../src/core/changes/rows.ts';
import { isFromTreePage } from '../src/core/tree-page.ts';
import {
  confirmationMessage, deleteButton, partlyStagedQuestion, planRollback, repositoryIn, repositoryRefusal, rollbackQuestion, rollbackSteps, unstagedOnlyDetail, writtenBy,
} from '../src/core/commit/rollback.ts';
import { renderMessage } from '../src/core/l10n/render.ts';
import { STATUS_ARGS } from '../src/core/git/invocation.ts';
import { branchNow, changedPaths, contentsNow, contentsOf, filesNow, headNow, inTheWay, pathsNow, refsNow, remotesNow, repositoryNow, revisionNow, runUnchanged, treeNow, unchanged } from '../src/commit/files-now.ts';
import { addSeen, fingerprintOf } from '../src/core/review/fingerprint.ts';
import { sha256 } from '../src/core/review/plan.ts';


/** @covers REQ-NTF-021 */
describe('UT-NTF-021 — where a key takes the focus', () => {
  // Two choices, the list that scrolls, the check box, Cancel and Rollback.
  const stops = [
    { row: 0, radio: true, checked: true }, { row: 1, radio: true, checked: false }, { row: null }, { row: 2 }, { row: 3 }, { row: 3 },
  ];
  const [FIRST, SECOND, LIST, CHECK, CANCEL, ACT] = [0, 1, 2, 3, 4, 5];
  const walk = (from, key, times, shift = false) => Array.from({ length: times }).reduce(({ at, seen }) => {
    const to = questionStep(stops, at, key, shift);
    const next = to === 'stay' ? at : to;
    return { at: next, seen: [...seen, next] };
  }, { at: from, seen: [] }).seen;

  it('Tab and Shift+Tab go round every control and stay inside, the choices as one stop', () => {
    expect(walk(CANCEL, 'Tab', 5)).toEqual([ACT, FIRST, LIST, CHECK, CANCEL]);
    expect(walk(CANCEL, 'Tab', 5, true)).toEqual([CHECK, LIST, FIRST, ACT, CANCEL]);
    const second = stops.map((stop, index) => (stop.radio ? { ...stop, checked: index === SECOND } : stop));
    expect(questionStep(second, ACT, 'Tab', false)).toBe(SECOND);
    expect(questionStep(stops, -1, 'Tab', false)).toBe(FIRST);
  });

  it('Up and Down go between the rows, past the list, and stop at the ends', () => {
    expect(walk(FIRST, 'ArrowDown', 4)).toEqual([SECOND, CHECK, CANCEL, CANCEL]);
    expect(walk(ACT, 'ArrowUp', 4)).toEqual([CHECK, SECOND, FIRST, FIRST]);
  });

  it('Left and Right go between the buttons only', () => {
    expect(questionStep(stops, CANCEL, 'ArrowRight', false)).toBe(ACT);
    expect(questionStep(stops, ACT, 'ArrowRight', false)).toBe('stay');
    expect(questionStep(stops, ACT, 'ArrowLeft', false)).toBe(CANCEL);
    expect(questionStep(stops, CANCEL, 'ArrowLeft', false)).toBe('stay');
    expect(questionStep(stops, FIRST, 'ArrowRight', false)).toBe('stay');
  });

  it('comes from above to the button that has the focus at the start, wherever it is in its row', () => {
    const row = (home) => [{ row: 0 }, { row: 1, home: home === 0 }, { row: 1, home: home === 1 }, { row: 1, home: home === 2 }];
    expect([0, 1, 2].map((home) => questionStep(row(home), 0, 'ArrowDown', false))).toEqual([1, 2, 3]);
  });

  it('leaves the arrows of a list that scrolls, and every other key, to the control', () => {
    expect(questionStep(stops, LIST, 'ArrowDown', false)).toBeNull();
    expect(questionStep(stops, CHECK, ' ', false)).toBeNull();
  });

  it('takes the keys that open Find or Replace in a text editor, also on a layout without Latin letters', () => {
    const takes = (key, code, ...held) => opensFind({ key, code, ctrlKey: held.includes('ctrl'), metaKey: held.includes('meta'), altKey: held.includes('alt'), shiftKey: held.includes('shift') });
    expect(takes('f', 'KeyF', 'ctrl')).toBe(true);
    expect(takes('F', 'KeyF', 'ctrl'), 'Caps Lock').toBe(true);
    expect(takes('h', 'KeyH', 'ctrl')).toBe(true);
    expect(takes('f', 'KeyF', 'meta')).toBe(true);
    expect(takes('ƒ', 'KeyF', 'meta', 'alt'), 'Replace on macOS').toBe(true);
    expect(takes('а', 'KeyF', 'ctrl'), 'a Cyrillic layout').toBe(true);
    expect(takes('р', 'KeyH', 'ctrl'), 'a Cyrillic layout').toBe(true);
    // Not these: Hide of macOS, a Latin layout with another letter at that place, no modifier, other commands.
    expect(takes('h', 'KeyH', 'meta')).toBe(false);
    expect(takes('u', 'KeyF', 'ctrl')).toBe(false);
    expect(takes('f', 'KeyF')).toBe(false);
    expect(takes('F', 'KeyF', 'ctrl', 'shift')).toBe(false);
    expect(takes('f', 'KeyF', 'ctrl', 'alt')).toBe(false);
    expect(takes('Tab', 'Tab', 'ctrl')).toBe(false);
  });
});

/** @covers REQ-NTF-021 */
describe('UT-NTF-021 — which presses count', () => {
  const OPENED = 1000;
  /** The mouse at each of `path`, then a press `after` ms from the opening that is released `held` ms later. */
  const click = ({ after, path = [], pointer = 'mouse', held = 0, during = [], detail = 1, acts = true }) => {
    const guard = new PressGuard(OPENED);
    for (const [x, y] of path) guard.see(pointer, x, y);
    if (detail > 0) guard.press(pointer, OPENED + after);
    for (const [x, y] of during) guard.see(pointer, x, y);
    return guard.takes(detail, OPENED + after + held, acts);
  };
  const early = DEAD_TIME_MS - 1;

  it('takes a mouse press after the dead time, on a mouse that did not move', () => {
    expect([DEAD_TIME_MS, MOVED_PX]).toEqual([500, 8]);
    expect(click({ after: DEAD_TIME_MS })).toBe(true);
    expect(click({ after: DEAD_TIME_MS, path: [[40, 40]] })).toBe(true);
  });

  it('takes a mouse press in the dead time once the mouse is 8 px from its first position, also when it came back', () => {
    expect(click({ after: 1, path: [[40, 40], [48, 40]] })).toBe(true);
    expect(click({ after: 1, path: [[40, 40], [40, 60], [40, 40]] })).toBe(true);
  });

  it('takes no press with neither, on any control: the first position is no movement, however far it is from 0', () => {
    for (const acts of [true, false]) {
      expect(click({ after: early, acts })).toBe(false);
      expect(click({ after: early, acts, path: [[400, 400]] })).toBe(false);
      expect(click({ after: early, acts, path: [[400, 400], [400, 400]] })).toBe(false);
    }
  });

  it('takes no double click with a jitter, nor many small movements near the start', () => {
    expect(click({ after: early, path: [[40, 40], [43, 44]] })).toBe(false);
    expect(click({ after: early, path: [[40, 40], [45, 45]] }), '7.07 px').toBe(false);
    expect(click({ after: early, path: Array.from({ length: 100 }, (_, at) => [40 + (at % 5), 40]) })).toBe(false);
  });

  it('judges a press by its start: released late, or moved while held, it does nothing', () => {
    expect(click({ after: early, held: 5000 })).toBe(false);
    expect(click({ after: early, path: [[40, 40]], during: [[90, 40]] })).toBe(false);
  });

  it('takes no click without a press, and none that started before the question opened', () => {
    expect(new PressGuard(OPENED).takes(1, OPENED + 5000, false)).toBe(false);
    expect(click({ after: -20, held: 5000 })).toBe(false);
  });

  it('gives touch and pen the dead time only', () => {
    for (const pointer of ['touch', 'pen']) {
      expect(click({ after: early, pointer, path: [[0, 0], [90, 90]] })).toBe(false);
      expect(click({ after: DEAD_TIME_MS, pointer })).toBe(true);
    }
  });

  it('takes a key or a screen reader at once, but on the button that acts after the dead time, also when the mouse moved', () => {
    const path = [[0, 0], [90, 90]];
    expect(click({ after: 0, detail: 0, acts: false })).toBe(true);
    expect(click({ after: early, detail: 0, path })).toBe(false);
    expect(click({ after: DEAD_TIME_MS, detail: 0 })).toBe(true);
  });
});

/** @covers REQ-NTF-021 */
describe('UT-NTF-021 — one open question, and only its answer counts', () => {
  const option = { label: '', hint: '', text: { off: '', on: '' }, files: [] };
  const question = { title: '', lead: '', options: [option, option], check: { labels: [''], files: [] }, cancel: '', confirm: '' };
  const yes = { type: 'answer', id: '1', confirm: true, choice: 1, checked: true };
  const opened = (asked = question) => {
    const posted = [];
    let ids = 0;
    const open = new OpenQuestion((message) => posted.push(message), () => String(++ids));
    const answers = [];
    void open.ask(asked).then((answer) => answers.push(answer));
    return { open, posted, answers, now: async () => { await Promise.resolve(); return answers; } };
  };

  it('gives the choice and the check box of a yes, and undefined for a no', async () => {
    const first = opened();
    first.open.answer(yes);
    expect(await first.now()).toEqual([{ choice: 1, checked: true }]);
    const second = opened();
    second.open.answer({ ...yes, confirm: false });
    expect(await second.now()).toEqual([undefined]);
    const low = opened();
    low.open.answer({ ...yes, confirm: false, low: true });
    expect(await low.now(), 'a page without room for it').toEqual(['low']);
  });

  it('drops an answer to another question, a late one, and a second one', async () => {
    const { open, now, answers } = opened();
    open.answer({ ...yes, id: '0' });
    expect(await now()).toEqual([]);
    open.answer({ ...yes, confirm: false });
    open.answer(yes);
    expect(await now()).toEqual([undefined]);
    void open.ask(question).then((answer) => answers.push(answer));
    open.answer(yes);
    expect(await now(), 'the answer to question 1 does not answer question 2').toEqual([undefined]);
  });

  it('takes a yes to a choice or a check box that the question does not have for a no', async () => {
    const choice = opened();
    choice.open.answer({ ...yes, choice: 2 });
    expect(await choice.now()).toEqual([undefined]);
    const { check: _, ...plain } = question;
    const checked = opened(plain);
    checked.open.answer(yes);
    expect(await checked.now()).toEqual([undefined]);
  });

  it('says which of the other buttons was pressed, and takes one that the question does not have for a no', async () => {
    const asked = { ...question, more: ['Second', 'Third'] };
    const third = opened(asked);
    third.open.answer({ ...yes, more: 1 });
    expect(await third.now()).toEqual([{ choice: 1, checked: true, more: 1 }]);
    for (const [none, more] of [[asked, 2], [question, 0]]) {
      const wrong = opened(none);
      wrong.open.answer({ ...yes, more });
      expect(await wrong.now()).toEqual([undefined]);
    }
  });

  it('takes no yes to a question that only informs', async () => {
    const { confirm: _, ...informs } = question;
    const { open, now } = opened(informs);
    open.answer(yes);
    expect(await now()).toEqual([undefined]);
  });

  it('is a no when the host closes it, and tells the page that stays', async () => {
    const { open, posted, now } = opened();
    open.close();
    expect(posted.slice(1)).toEqual([{ type: 'question-end', id: '1' }]);
    open.answer(yes);
    expect(await now()).toEqual([undefined]);
    open.close();
    expect(posted, 'nothing is open').toHaveLength(2);
  });

  it('is a no when the page goes away', async () => {
    const { open, now } = opened();
    open.cancel();
    open.answer(yes);
    expect(await now()).toEqual([undefined]);
  });

  it('does not ask a second question while one is open: the open one is sent again', async () => {
    const { open, posted, now } = opened();
    expect(await open.ask({ ...question, title: 'second' })).toBeUndefined();
    expect(posted).toEqual([posted[0], posted[0]]);
    open.answer(yes);
    expect(await now()).toEqual([{ choice: 1, checked: true }]);
  });

  it('knows an answer by its exact shape', () => {
    expect(isAnswer(yes)).toBe(true);
    expect(isFromPage(yes)).toBe(true);
    expect(isFromTreePage(yes), 'Branches and Worktrees too').toBe(true);
    expect(isAnswer({ ...yes, more: 0 })).toBe(true);
    expect([{ ask: () => undefined, canAsk: false }, { ask: () => undefined }, { canAsk: true }, null, 'ask'].map(isAsking)).toEqual([true, false, false, false, false]);
    expect(isAnswer({ ...yes, low: true })).toBe(true);
    for (const wrong of [null, 'answer', { ...yes, low: false }, { ...yes, type: 'answers' }, { ...yes, id: 1 }, { ...yes, confirm: 'true' }, { ...yes, confirm: undefined },
      { ...yes, choice: -1 }, { ...yes, choice: 0.5 }, { ...yes, choice: '0' }, { ...yes, checked: 1 }, { ...yes, more: -1 }, { ...yes, more: 'Second' }, { ...yes, more: null }]) expect(isFromPage(wrong), JSON.stringify(wrong)).toBe(false);
  });
});

/** @covers REQ-CMT-060, REQ-CMT-061, REQ-CMT-092, REQ-NTF-021 */
describe('UT-NTF-021 — Rollback\'s question says what each answer does', () => {
  const target = (path, status = 'modified', more = {}) => ({ path, status, repositoryPath: path, ...more });
  /** What is on disk in the way of a restore. */
  const over = (path, more = {}) => ({ path, folder: false, is: '', ...more });
  const say = (text) => renderMessage(text, (pattern) => pattern, 'en');
  const ask = (options, partly = 0, subject = null) => rollbackQuestion(options, partly, subject, say);
  const listed = (files) => files.map(({ badge, path }) => `${badge} ${path}`);

  it('names the row, the count and the files with their letters, and offers no check box without untracked files', () => {
    const question = ask([[target('src/b.ts'), target('src/a.ts', 'missing')]], 0, 'src');
    expect(question.title).toBe('Roll back src?');
    expect(question.options).toHaveLength(1);
    expect(question.options[0].text.off).toBe('Your changes to 2 files will be discarded. This cannot be undone.');
    expect(listed(question.options[0].files)).toEqual(['D! src/a.ts', 'M src/b.ts']);
    expect(question.check).toBeUndefined();
    expect([question.cancel, question.confirm]).toEqual(['Cancel', 'Rollback']);
    expect(ask([[target('a.ts')]]).title).toBe('Roll back 1 file?');
  });

  it('puts untracked files behind the check box, and says what it adds, the added files too', () => {
    const { options: [option], check } = ask([[target('mod.ts'), target('new.ts', 'unversioned'), target('add.ts', 'added')]]);
    // The check box deletes the added file too, so it counts it.
    expect(check.labels).toEqual(['Also delete 2 files: 1 untracked, 1 added']);
    expect(ask([[target('mod.ts'), target('new.ts', 'unversioned')]]).check.labels).toEqual(['Also delete 1 untracked file']);
    expect(listed(option.files)).toEqual(['A add.ts', 'M mod.ts']);
    expect(listed(check.files[0])).toEqual(['? new.ts']);
    expect(option.text.off).toBe('Rollback will discard changes to 1 file, unstage 1 added file and leave what is on disk, and leave 1 untracked file alone. This cannot be undone.');
    expect(option.text.on).toBe('Rollback will discard changes to 1 file, delete 1 added file from disk, and delete 1 untracked file. This cannot be undone.');
    expect(ask([[target('new.ts', 'unversioned')]]).options[0].text.off).toContain('leave 1 untracked file alone');
  });

  it('has the two choices for partly staged files, the unstaged changes first, each with its own words and letters', () => {
    const { lead, options } = ask([
      [target('a.ts', 'modified', { side: 'unstaged', alsoStaged: true }), target('b.ts', 'modified', { side: 'unstaged' })],
      [target('a.ts', 'modified', { side: 'staged' }), target('b.ts', 'missing', { side: 'unstaged' })],
    ], 1);
    expect(lead).toBe('1 of the 2 files is partly staged. Which changes should Rollback discard?');
    expect(options.map(({ label }) => label)).toEqual(['Unstaged changes only', 'All changes']);
    expect(options[0].text.off).toBe('Rollback will discard changes to 1 file and discard the unstaged changes to 1 partly staged file, keeping the staged part. This cannot be undone.');
    expect(options[1].text.off).toBe('Your changes to 2 files will be discarded. This cannot be undone.');
    expect(options.map(({ files }) => listed(files))).toEqual([['M a.ts', 'M b.ts'], ['M a.ts', 'D! b.ts']]);
  });

  it('says that a file staged whole loses its staged changes also with the unstaged changes only', () => {
    const partly = target('a.ts', 'modified', { side: 'unstaged', alsoStaged: true });
    const staged = target('b.ts', 'modified', { side: 'staged' });
    const unstaged = target('c.ts', 'modified', { side: 'unstaged' });
    const { options: [first, all] } = ask([[partly, staged, unstaged], [{ ...partly, side: 'staged' }, staged, unstaged]], 1);
    const losses = 'Rollback will discard changes to 1 file, discard the staged changes to 1 file, and discard the unstaged changes to 1 partly staged file, keeping the staged part. This cannot be undone.';
    expect(first.hint).toBe('Keeps the staged part of 1 partly staged file.');
    expect(first.text.off).toBe(losses);
    expect(all.text.off).toBe('Your changes to 3 files will be discarded. This cannot be undone.');
    // The popup, which asks the same in two steps.
    const plan = planRollback([partly, staged, unstaged]);
    expect(say(confirmationMessage(plan, false))).toBe(losses);
    expect(unstagedOnlyDetail(plan).map(say)).toEqual(['Discard Unstaged Changes Only keeps the staged part of a partly staged file.', 'Both buttons discard the staged changes to 1 other file.']);
    expect(unstagedOnlyDetail(planRollback([partly, unstaged])).map(say)).toHaveLength(1);
    // The control: git's steps, which take b.ts out of the index and the disk.
    expect(rollbackSteps(plan, false)).toEqual([['restore', '--worktree', '--', 'a.ts', 'c.ts'], ['restore', '--staged', '--worktree', '--', 'b.ts']]);
  });

  it('says how many are partly staged, of one, some and all', () => {
    const lead = (partly, files) => say(partlyStagedQuestion(partly, files)).split('.')[0];
    expect([lead(1, 1), lead(1, 43), lead(2, 43), lead(2, 2)]).toEqual(['The file is partly staged', '1 of the 43 files is partly staged', '2 of the 43 files are partly staged', '2 files are partly staged']);
  });

  it('cuts a long path in the middle, so its name stays, and keeps each path on one line', () => {
    const path = `${'deep/'.repeat(40)}the-name.ts`;
    const { title, options } = ask([[target(path)]], 0, path);
    expect(title).toMatch(/^Roll back deep\/.*….*\/the-name\.ts\?$/);
    expect(title.length).toBe(80 + 'Roll back ?'.length);
    expect(options[0].files[0].path).toBe(path);
    expect(ask([[target('a\nb.ts')]], 0, 'a\nb.ts').title).toBe('Roll back a b.ts?');
    const two = [0, 1].map((at) => target(`new${at}.ts`, 'renamed', { side: 'staged', originalRepositoryPath: `old\n${at}.ts`, overwrites: over(`old\n${at}.ts`) }));
    expect(ask([two]).options[0].text.off).toContain('overwrite old 0.ts and old 1.ts on disk');
  });

  it('keeps each consequence of the popup: a file overwritten, the working tree kept, a submodule', () => {
    const option = ask([[target('new.ts', 'renamed', { side: 'staged', originalRepositoryPath: 'old.ts', overwrites: over('old.ts') })]]).options[0];
    expect(option.text.off).toContain('overwrite old.ts on disk with the committed version');
    expect(listed(option.files)).toEqual(['R new.ts', 'R old.ts']);
    expect(ask([[target('a.ts', 'modified', { side: 'staged', stagedOnly: true })]]).options[0].text.off).toContain('reset the staged changes to 1 file to HEAD, keeping the working tree');
    expect(ask([[target('lib', 'modified', { pointer: true })]]).options[0].text.off).toMatch(/undone\.\n\nFor a submodule, only the commit/);
  });

  it('names what a restore replaces on disk, and never says that it stays or is deleted', () => {
    const row = target('a.txt', 'deleted', { side: 'staged', overwrites: over('a.txt') });
    const file = target('a.txt', 'unversioned');
    const alone = ask([[row]]);
    const says = 'Rollback will discard changes to 1 file and overwrite a.txt on disk with the committed version. This cannot be undone.';
    expect(alone.options[0].text.off).toBe(says);
    expect(listed(alone.options[0].files)).toEqual(['D a.txt']);
    const both = ask([[row, file]]);
    expect(both.options[0].text.off).toBe(says);
    expect(both.check, 'no check box: nothing is left to delete').toBeUndefined();
    expect(rollbackSteps(planRollback([row, file]), true)).toEqual([['restore', '--staged', '--worktree', '--', 'a.txt']]);
    // The popup, and its list, which has the file one time.
    expect(say(confirmationMessage(planRollback([row, file]), false))).toBe(says);
    // A file with another name, or in a folder with a longer one, is another file.
    const beside = ask([[row, file, target('a.txt2', 'unversioned'), target('b/a.txt', 'unversioned')]]);
    expect(beside.options[0].text.off).toContain('leave 2 untracked files alone');
    // The control: nothing on disk.
    expect(ask([[target('a.txt', 'deleted', { side: 'staged' })]]).options[0].text.off).toBe('Your changes to 1 file will be discarded. This cannot be undone.');
  });

  it('counts a folder in the place of a file, and a file in the place of a folder, one time', () => {
    const folder = ask([[target('a', 'missing', { side: 'unstaged', overwrites: over('a', { folder: true }) }), target('a/x', 'unversioned'), target('a/y', 'unversioned')]]);
    expect(folder.options[0].text.off).toBe('Rollback will discard changes to 1 file and replace the folder a and everything in it. This cannot be undone.');
    expect(folder.check).toBeUndefined();
    const under = { side: 'staged', overwrites: over('p') };
    const file = ask([[target('p/a', 'deleted', under), target('p/b', 'deleted', under), target('p', 'unversioned')]]);
    expect(ask([[target('p/a', 'missing', { ...under, side: 'unstaged' })]]).options[0].text.off, 'the index is what comes back').toContain('overwrite p on disk with the staged version');
    const two = ['a', 'b'].map((path) => target(path, 'missing', { side: 'unstaged', overwrites: over(path, { folder: true }) }));
    expect(ask([two]).options[0].text.off).toContain('replace the folders a and b and everything in them');
    expect(file.options[0].text.off).toBe('Rollback will discard changes to 2 files and overwrite p on disk with the committed version. This cannot be undone.');
    expect(listed(file.options[0].files)).toEqual(['D p', 'D p/a', 'D p/b']);
  });

  it('says of a rename\'s old path the same with its untracked row selected, for each choice', () => {
    const old = target('old.ts', 'unversioned');
    const unstaged = target('new.ts', 'modified', { side: 'unstaged', alsoStaged: true });
    const whole = target('new.ts', 'renamed', { side: 'staged', originalRepositoryPath: 'old.ts', overwrites: over('old.ts') });
    const { options, check } = ask([[unstaged, old], [whole, old]], 1);
    expect(options[0].text.off).toContain('leave 1 untracked file alone');
    expect(options[1].text.off).toBe('Rollback will discard changes to 1 file and overwrite old.ts on disk with the committed version. This cannot be undone.');
    expect(check.labels).toEqual(['Also delete 1 untracked file', 'No untracked file is left to delete']);
    expect(check.files.map(listed), 'the files of the check box follow the choice').toEqual([['? old.ts'], []]);
    // The check box is there also when only the second choice has a file to delete.
    const folder = target('new.ts', 'missing', { side: 'unstaged', overwrites: over('new.ts', { folder: true }) });
    const inside = target('new.ts/x', 'unversioned');
    expect(ask([[folder, inside], [whole, inside]], 1).check.files.map(listed)).toEqual([[], ['? new.ts/x']]);
  });

  it('names only a file that the restored version has: not the new path of a rename, an added file or a copy', () => {
    const written = (path, status, more) => writtenBy(target(path, status, more));
    const staged = { side: 'staged' };
    expect(written('new', 'renamed', { ...staged, originalRepositoryPath: 'old' })).toBe('old');
    expect(['added', 'copied', 'unversioned', 'ignored'].map((status) => written('n', status, staged))).toEqual([null, null, null, null]);
    expect(['deleted', 'modified', 'typechange'].map((status) => written('a', status, staged))).toEqual(['a', 'a', 'a']);
    expect(written('a', 'modified', { ...staged, stagedOnly: true }), 'the index only').toBeNull();
    expect(written('new', 'missing', { side: 'unstaged' }), 'the index has it').toBe('new');
  });

  it('neither counts nor deletes a staged added file that is not on disk, whose path is a folder now', () => {
    const plan = planRollback([target('n', 'added', { side: 'staged', noFile: true }), target('u', 'unversioned')]);
    expect(rollbackSteps(plan, true)).toEqual([['rm', '--cached', '-r', '--', 'n'], ['clean', '-f', '-q', '--', 'u']]);
    expect(say(deleteButton(plan).label)).toBe('Delete 1 untracked file');
    expect(say(confirmationMessage(plan, true))).toBe('Rollback will unstage 1 added file and leave what is on disk and delete 1 untracked file. This cannot be undone.');
  });

  it('finds the repository that a restore would delete', () => {
    const targets = [target('b'), target('a', 'typechange', { side: 'unstaged', overwrites: over('a', { folder: true, repository: 'a/deep' }) })];
    expect(repositoryIn(targets)).toBe('a/deep');
    expect(repositoryIn([target('b')])).toBeUndefined();
    expect(say(repositoryRefusal('a/deep'))).toBe('Rollback was not started: it would delete the Git repository in the folder a/deep. Nothing was changed.');
  });

  it('counts on the popup\'s button each file that it deletes, and says how the button differs from Rollback', () => {
    const plan = planRollback([target('n.txt', 'added', { side: 'staged' }), target('u.txt', 'unversioned')]);
    const { label, text } = deleteButton(plan);
    expect(say(label)).toBe('Delete 2 files: 1 untracked, 1 added');
    expect(say(text)).toBe('Rollback will unstage 1 added file and leave what is on disk and leave 1 untracked file alone. This cannot be undone. "Delete 2 files: 1 untracked, 1 added" does the same, but deletes the untracked and the added files from disk.');
    // The control: what the button makes git delete.
    expect(rollbackSteps(plan, true).at(-1)).toEqual(['clean', '-f', '-q', '--', 'u.txt', 'n.txt']);
    const untracked = deleteButton(planRollback([target('a.ts'), target('u.txt', 'unversioned')]));
    expect([say(untracked.label), say(untracked.text)]).toEqual(['Delete 1 untracked file', 'Rollback will discard changes to 1 file and leave 1 untracked file alone. This cannot be undone. "Delete 1 untracked file" does the same, but deletes the untracked file from disk.']);
  });

  it('shows the marks that reorder or hide text in a name as their codes', () => {
    const { title, options } = ask([[target('a\u202etxt.exe')]], 0, 'a\u202etxt.exe');
    expect(title).toBe('Roll back a⟨U+202E⟩txt.exe?');
    expect(options[0].files[0].path).toBe('a⟨U+202E⟩txt.exe');
  });
});

/** @covers REQ-NTF-021, REQ-GIT-022 */
describe('UT-NTF-021 — git is read again for the files of the question', () => {
  /** These files read from `text`, which the test gives as git's answer; with each git call. */
  const read = async (entries, text) => {
    const calls = [];
    const files = await filesNow(entries.map((entry) => ({ status: 'modified', repository: '', ...entry })), {
      absoluteRoot: () => '/nowhere',
      git: { records: async (...call) => { calls.push(call); return { exitCode: text === null ? 128 : 0, records: (text ?? '').split('\0') }; } },
    });
    return { calls, files: files && [...files.values()] };
  };
  const record = (xy, path) => `1 ${xy} N... 100644 100644 100644 ${'a'.repeat(40)} ${'b'.repeat(40)} ${path}\0`;

  it('runs the status of a refresh one time, with no path on the command line, for 45 000 files', async () => {
    const paths = Array.from({ length: 45_000 }, (_, at) => `folder/file-${at}.txt`);
    const { calls, files } = await read(paths.map((path) => ({ path })), paths.map((path) => `? ${path}\0`).join(''));
    // Without an intent the executor reads: git writes no index.
    expect(calls).toEqual([[STATUS_ARGS, { cwd: '/nowhere' }]]);
    expect(files.filter(({ entry }) => entry?.unstaged === 'untracked')).toHaveLength(45_000);
  });

  it('keeps only the records of the files, a rename with its old path, and both of a file out of the index but on disk', async () => {
    const rename = `2 R. N... 100644 100644 100644 ${'a'.repeat(40)} ${'a'.repeat(40)} R100 new.txt\0old.txt\0`;
    const text = `# branch.head main\0${record('D.', 'a.txt')}${rename}${record('.M', 'other.txt')}? a.txt\0`;
    const { files } = await read([{ path: 'a.txt' }, { path: 'new.txt', originalPath: 'old.txt' }, { path: 'gone.txt' }], text);
    expect(files.map(({ entry }) => entry?.path)).toEqual(['a.txt', 'new.txt', undefined]);
    const again = (await read([{ path: 'a.txt' }], text.replace(record('D.', 'a.txt'), record('D.', 'a.txt').replace('a'.repeat(40), 'c'.repeat(40))))).files;
    expect(again[0].is, 'another version in HEAD').not.toBe(files[0].is);
    expect((await read([{ path: 'a.txt' }], text.replace('other.txt', 'more.txt'))).files[0].is, 'the control: another file').toBe(files[0].is);
  });

  it('gives nothing when git cannot read', async () => {
    expect((await read([{ path: 'a.txt' }], null)).files).toBeUndefined();
  });
});

/** @covers REQ-NTF-021 */
describe('UT-NTF-021 — what a question about branches is about, and git after its answer', () => {
  /** A git that answers a read by its first argument; null is a failed read. */
  const reads = (answers) => ({ textOrNull: async ([name]) => (name in answers ? answers[name] : '') });

  const at = { 'rev-parse': '/nowhere\n', 'symbolic-ref': 'refs/heads/main', 'for-each-ref': 'refs/heads/a 1', remote: 'origin x (fetch)' };

  it('is another value when HEAD, a ref or a remote changes, and never the same after a failed read', async () => {
    for (const [read, name] of [[headNow, 'symbolic-ref'], [refsNow, 'for-each-ref'], [remotesNow, 'for-each-ref'], [remotesNow, 'remote']]) {
      const before = await read(reads(at), '/nowhere', ['refs/heads/a']);
      expect(unchanged(before, await read(reads(at), '/nowhere', ['refs/heads/a']))).toBe(true);
      expect(unchanged(before, await read(reads({ ...at, [name]: 'other' }), '/nowhere', ['refs/heads/a'])), `${read.name} ${name}`).toBe(false);
    }
    for (const read of [refsNow, remotesNow]) expect(await read(reads({ ...at, 'for-each-ref': null }), '/nowhere', ['refs/heads/a'])).toBeUndefined();
    expect(await remotesNow(reads({ ...at, remote: null }), '/nowhere', ['refs/heads/a'])).toBeUndefined();
    expect(await headNow(reads({ ...at, 'rev-parse': null }), '/nowhere')).toBeUndefined();
    expect(unchanged(undefined, undefined)).toBe(false);
  });

  it('does not read what is no file in the place of a file of the operation', async () => {
    const root = mkdtempSync(join(tmpdir(), 'operation-'));
    try {
      const now = async () => (await headNow(reads({ ...at, 'rev-parse': 'MERGE_HEAD\n' }), root)).operation;
      const is = (text) => sha256(JSON.stringify([text]));
      const none = await now();
      writeFileSync(join(root, 'MERGE_HEAD'), 'one\n');
      const one = await now();
      writeFileSync(join(root, 'MERGE_HEAD'), 'two\n');
      expect(new Set([none, one, await now()]).size).toBe(3);
      rmSync(join(root, 'MERGE_HEAD'));
      symlinkSync('/dev/zero', join(root, 'MERGE_HEAD'));
      expect(await now()).toBe(is('not a file'));
      rmSync(join(root, 'MERGE_HEAD'));
      writeFileSync(join(root, 'elsewhere'), 'one\n');
      symlinkSync('elsewhere', join(root, 'MERGE_HEAD'));
      expect(await now()).toBe(is('not a file'));
      rmSync(join(root, 'MERGE_HEAD'));
      writeFileSync(join(root, 'MERGE_HEAD'), 'x'.repeat(4 * 1024 * 1024 + 1));
      const { mtimeMs, size } = statSync(join(root, 'MERGE_HEAD'));
      expect(await now()).toBe(is(JSON.stringify([mtimeMs, size])));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('is another value for the commits of a branch when the upstream gets some of them, and not when it gets others', async () => {
    // `for-each-ref` answers for the branches and for the upstream; the two have another format.
    const git = (over = {}) => {
      const answers = { ...at, branches: '*refs/remotes/origin/main\n refs/remotes/origin/a\n', upstream: '1\n', 'rev-list': '2\n', ...over };
      return { textOrNull: async (args) => answers[args[0] !== 'for-each-ref' ? args[0] : args.includes('refs/heads') ? 'branches' : 'upstream'] };
    };
    const before = await branchNow(git(), '/nowhere');
    expect(unchanged(before, await branchNow(git({ upstream: '9\n' }), '/nowhere'))).toBe(true);
    for (const over of [{ 'rev-list': '1\n' }, { 'symbolic-ref': 'refs/heads/a' }, { branches: '*refs/remotes/origin/a\n' }, { branches: '*\n' }, { upstream: '' }]) {
      expect(unchanged(before, await branchNow(git(over), '/nowhere')), JSON.stringify(over)).toBe(false);
    }
    for (const name of ['branches', 'upstream', 'rev-list', 'rev-parse']) expect(await branchNow(git({ [name]: null }), '/nowhere'), name).toBeUndefined();
  });

  it('is another value when a file that the action writes or discards changes on disk', async () => {
    const root = mkdtempSync(join(tmpdir(), 'written-'));
    try {
      const git = reads({ ...at, 'rev-parse': '', status: ' M a\0' });
      for (const now of [() => pathsNow(git, root, ['a']), () => treeNow(git, root)]) {
        writeFileSync(join(root, 'a'), 'one\n');
        const before = await now();
        expect(unchanged(before, await now())).toBe(true);
        writeFileSync(join(root, 'a'), 'other\n');
        expect(unchanged(before, await now())).toBe(false);
      }
      expect(await treeNow(reads({ ...at, status: null }), root)).toBeUndefined();
      expect(await pathsNow(reads({ ...at, 'rev-parse': null }), root, ['a'])).toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('takes the changed files of a status, a rename by its new path and no ignored file', () => {
    expect(changedPaths(' M a b\0R  new\0old\0!! out/\0?? c\0 C copy\0from\0')).toEqual(['a b', 'new', 'c', 'copy']);
    expect(changedPaths('')).toEqual([]);
  });

  it('runs git only when it is the same in the job of the queue', async () => {
    for (const holds of [true, false]) {
      const steps = [];
      const git = {
        run: async (args, { onStart, signal, ...options }) => {
          steps.push(options);
          await onStart();
          if (!signal.aborted) steps.push(args);
          return { exitCode: signal.aborted ? -1 : 0 };
        },
      };
      const result = await runUnchanged(git, ['push'], { cwd: '/nowhere' }, async () => { steps.push('compared'); return holds; });
      expect(steps).toEqual([{ cwd: '/nowhere', intent: 'mutate' }, 'compared', ...(holds ? [['push']] : [])]);
      expect(result).toEqual(holds ? { exitCode: 0 } : null);
    }
  });

  const reading = (head, refs, more = {}) => fingerprintOf({ head, refs: Object.entries(refs).map((each) => `${each.join(' ')}\n`).join(''), index: '', status: '', operation: [], contents: '', ...more });
  const [one, two, three] = ['1', '2', '3'].map((digit) => digit.repeat(40));
  const plan = { steps: [{ executable: 'git', argv: ['switch', 'feat'], cwd: '/nowhere' }] };
  const seenOn = (...states) => {
    const seen = new Map();
    states.slice(1).forEach((state, at) => addSeen(seen, states[at], state, plan));
    return seen;
  };

  it('takes a change as seen only from the value of the question to the value that the review page last named', () => {
    const asked = { head: one, 'refs/heads/main': one };
    const page = [one, two, three].map((commit) => reading(commit, { 'refs/heads/main': commit }));
    const at = (commit) => ({ head: commit, 'refs/heads/main': commit });
    expect(unchanged(asked, at(two)), 'no page').toBe(false);
    expect(unchanged(asked, at(two), seenOn(page[0], page[1]))).toBe(true);
    expect(unchanged(asked, at(three), seenOn(...page)), 'named two times').toBe(true);
    expect(unchanged(asked, at(three), seenOn(page[0], page[1])), 'after the last Continue').toBe(false);
    expect(unchanged(asked, at(three), seenOn(page[1], page[2])), 'before the page opened').toBe(false);
    const gap = seenOn(page[0], page[1]);
    addSeen(gap, page[2], page[0], plan);
    expect(unchanged({ head: two }, { head: one }, gap), 'a step between that no page named').toBe(false);
    expect(unchanged(asked, { ...at(two), disk: 'other' }, seenOn(page[0], page[1])), 'one more, which the page did not name').toBe(false);
  });

  it('takes no reference that the page left out, no file, and nothing of a failed read as seen', () => {
    const [before, after] = [one, two].map((commit) => reading(one, { 'refs/remotes/origin/feat': commit, 'refs/remotes/origin/other': commit }));
    expect([...seenOn(before, after).keys()]).toEqual(['refs/remotes/origin/feat']);
    const many = (commit) => reading(one, Object.fromEntries(['a', 'b', 'c', 'd'].map((name) => [`refs/heads/${name}`, commit])));
    expect([...seenOn(many(one), many(two)).keys()], 'the page only counts the fourth').toEqual(['refs/heads/a', 'refs/heads/b', 'refs/heads/c']);
    expect([...seenOn(reading(one, {}), reading(one, {}, { status: ' M a.txt\0', contents: 'x' })).keys()]).toEqual([]);
    expect([...seenOn(before, { ...after, unreadable: true }).keys()]).toEqual([]);
    expect([...seenOn(reading(one, {}), reading(one, {}, { index: 'x', operation: ['y'] })).keys()]).toEqual(['index', 'operation']);
  });

  it('gives HEAD, the index, the operation and a reference the names and values that the fingerprint of the page has', async () => {
    const root = mkdtempSync(join(tmpdir(), 'same-names-'));
    try {
      writeFileSync(join(root, 'MERGE_HEAD'), `${two}\n`);
      const index = `100644 ${one} 0\ta.txt\0`;
      const listed = [['refs/heads/main', one], ['refs/remotes/origin/feat', two], ['refs/tags/v1', three]];
      const names = { main: 'refs/heads/main', 'origin/feat': 'refs/remotes/origin/feat', v1: 'refs/tags/v1', HEAD: 'HEAD' };
      // As git answers; HEAD is detached.
      const git = { textOrNull: async (args) => {
        if (args.includes('--git-path')) return 'MERGE_HEAD\nREVERT_HEAD\n';
        if (args[0] === 'ls-files') return index;
        if (args[0] === 'for-each-ref') return listed.filter(([name]) => args.includes(name)).map((each) => `${each.join(' ')}  \n`).join('');
        const asked = args.at(-1);
        if (args.includes('--symbolic-full-name')) return `${names[asked] ?? ''}\n`;
        return args[0] !== 'rev-parse' ? null : asked === 'HEAD' ? `${one}\n` : `${listed.find(([name]) => name === names[asked])?.[1] ?? (asked === two ? two : '')}\n`;
      } };
      const page = fingerprintOf({ head: `${one}\n`, refs: listed.map((each) => `${each.join(' ')}\n`).join(''), index, status: '', operation: [`${two}\n`, null], contents: '' });
      const now = await repositoryNow(git, root);
      expect([now.head, now.index, now.operation]).toEqual([page.head, page.index, page.operation]);
      for (const revision of ['main', 'origin/feat', 'v1']) {
        const name = names[revision];
        expect((await revisionNow(git, root, revision))[name], revision).toBe(page.refs[name]);
        expect((await refsNow(git, root, [name]))[name], name).toBe(page.refs[name]);
      }
      expect((await revisionNow(git, root, 'HEAD')).head).toBe(page.head);
      expect(Object.keys(await revisionNow(git, root, two))[0], 'a commit by its ID').toBe(`revision ${two}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/** @covers REQ-CMT-061 */
describe('UT-NTF-021 — what is on disk in the way of a restore', () => {
  let root;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'in-the-way-')); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const put = (path, text = '') => { mkdirSync(join(root, path, '..'), { recursive: true }); writeFileSync(join(root, path), text); };
  const found = (path, { own = false, submodule = false } = {}) => inTheWay(root, path, own, submodule);

  it('reads each file in a folder to compare, but not .git, the folders to skip, or more than the limit', async () => {
    for (const path of ['a/x', 'a/b/y', 'a/.git/HEAD', 'a/skip/z', 'c']) put(path);
    const names = async (...more) => (await contentsNow(root, ['a/', 'c', 'gone'], ...more)).map(([path]) => path);
    expect(await names(['a/skip/'])).toEqual(['c', 'gone', 'a', 'a/b', 'a/b/y', 'a/x']);
    expect(await names([], 3)).toEqual(['c', 'gone', 'a', 'a/b', 'a/skip']);
    const before = JSON.stringify(await contentsNow(root, ['a/']));
    put('a/b/y', 'longer');
    expect(JSON.stringify(await contentsNow(root, ['a/']))).not.toBe(before);
  });

  it('reads a file that git named also after a folder with more files than the limit, and counts empty folders', async () => {
    for (const name of ['1', '2', '3', '4']) put(`big/${name}`);
    put('z');
    expect((await contentsNow(root, ['big/', 'z'], [], 2)).map(([path]) => path)).toContain('z');
    mkdirSync(join(root, 'deep/1/2/3/4/5'), { recursive: true });
    expect(await contentsNow(root, ['deep/'], [], 3)).toHaveLength(3);
  });

  it('is a file at the path of a deleted one, and not the row\'s own file', () => {
    put('a/b');
    expect(found('a/b')).toMatchObject({ up: 0, folder: false });
    expect(found('a/b', { own: true })).toBeUndefined();
    expect(found('a/c')).toBeUndefined();
    expect(found('x/y/z')).toBeUndefined();
  });

  it('is a folder at the path, also for a row that is not deleted, but not for a submodule', () => {
    put('a/b/c');
    expect(found('a/b', { own: true })).toMatchObject({ up: 0, folder: true });
    expect(found('a/b', { submodule: true })).toBeUndefined();
  });

  it('is a file or a link in the place of a parent folder', () => {
    put('p');
    put('real/a');
    symlinkSync(join(root, 'real'), join(root, 'link'));
    expect(found('p/q/a')).toMatchObject({ up: 2, folder: false });
    expect(found('link/a')).toMatchObject({ up: 1, folder: false });
  });

  it('is, in a submodule, another repository only when it is in the folder itself', () => {
    put('s/.git/HEAD');
    put('s/deep/x');
    put('s/nested/.git', 'gitdir: elsewhere');
    put('s/nested/y');
    expect(contentsOf(join(root, 's'), true)).toMatchObject({ files: 2 });
    expect(contentsOf(join(root, 's'), true).repository).toBeUndefined();
    expect(contentsOf(join(root, 's')).repository).toBe('');
    put('s/deep/clone/.git/HEAD');
    expect(contentsOf(join(root, 's'), true).repository).toBe('/deep/clone');
  });

  it('is another one when a file in the folder is new or edited, however deep', () => {
    put('a/deep/x', '1');
    const before = found('a').is;
    expect(found('a').is, 'the control: nothing changed').toBe(before);
    put('a/deep/x', '22');
    const edited = found('a').is;
    expect(edited).not.toBe(before);
    put('a/deep/y');
    expect(found('a').is).not.toBe(edited);
  });

  it('names a repository in the folder: the folder itself, one deeper, a linked one and a bare one', () => {
    put('a/.git/HEAD');
    put('b/deep/er/.git/HEAD');
    put('c/linked/.git', 'gitdir: elsewhere');
    for (const each of ['HEAD', 'objects/x', 'refs/x']) put(`d/bare/${each}`);
    put('e/HEAD');
    expect(['a', 'b', 'c', 'd', 'e'].map((path) => found(path).repository)).toEqual(['', '/deep/er', '/linked', '/bare', undefined]);
  });
});
