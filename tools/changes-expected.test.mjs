/**
 * UT-CMT-096 — the rows show an action before git has done it.
 *
 * @covers REQ-CMT-096
 *
 * The status an action is expected to leave, from the one git reported last, and how long it is shown: until a status
 * that started after the command, or until git refused. The result was compared with git on 240 random repositories
 * when this was written: no row differed. Here are the rules, one by one.
 */

import { describe, it, expect } from 'vitest';
import { expectedStatus, ExpectedChanges } from '../src/core/changes/expected.ts';
import { planRollback, rollbackChanges } from '../src/core/commit/rollback.ts';

const LETTER = { '.': 'unmodified', M: 'modified', A: 'added', D: 'deleted', R: 'renamed', T: 'typechange', U: 'unmerged', '?': 'untracked', '!': 'ignored' };
const LETTER_OF = Object.fromEntries(Object.entries(LETTER).map(([letter, name]) => [name, letter]));
/** `{ 'a.txt': '.M' }` as a status. */
const status = (files, extra = {}) => ({
  branch: {}, entries: Object.entries(files).map(([path, xy]) => ({ path, staged: LETTER[xy[0]], unstaged: LETTER[xy[1]], ...extra })),
});
const letters = ({ entries }) => Object.fromEntries(entries.map((each) => [each.path, `${LETTER_OF[each.staged]}${LETTER_OF[each.unstaged]}`]));
/** The one file's letters after the action; null when its row is gone. */
const one = (kind, xy) => letters(expectedStatus(status({ f: xy }), { kind, paths: ['f'] })).f ?? null;

/** @covers REQ-CMT-096 */
describe('UT-CMT-096 — the rows show an action before git has done it', () => {
  it.each([
    ['stage', '.M', 'M.'], ['stage', '.T', 'T.'], ['stage', '.D', 'D.'], ['stage', '.?', 'A.'], ['stage', 'AM', 'A.'], ['stage', 'AD', null], ['stage', 'MD', 'D.'],
    ['unstage', 'M.', '.M'], ['unstage', 'D.', '.D'], ['unstage', 'A.', '.?'], ['unstage', 'AM', '.?'], ['unstage', 'AD', null], ['unstage', 'MD', '.D'],
    ['revert', '.M', null], ['revert', '.D', null], ['revert', 'MM', 'M.'], ['revert', 'AM', 'A.'],
    ['remove', '.M', null], ['remove', 'MM', null], ['remove', 'A.', null], ['remove', '.?', null],
  ])('%s turns %s into %s', (kind, before, after) => {
    expect(one(kind, before)).toBe(after);
  });

  it('leaves a file whose result is not known as git reported it', () => {
    // Staged and changed again: the file on disk can be as HEAD has it, and then the row goes.
    for (const kind of ['stage', 'unstage']) expect(one(kind, 'MM')).toBe('MM');
    for (const kind of ['stage', 'unstage', 'revert', 'remove']) {
      for (const xy of ['UU', 'R.', 'RM', '.!']) expect(one(kind, xy), `${kind} ${xy}`).toBe(xy);
      const pointer = status({ sub: '.M' }, { submodule: {} });
      expect(expectedStatus(pointer, { kind, paths: ['sub'] })).toBe(pointer);
    }
    expect(one('revert', '.?')).toBe('.?');
    const nested = status({ 'inner/': '.?' });
    expect(expectedStatus(nested, { kind: 'stage', paths: ['inner/'] })).toBe(nested);
    const twice = { branch: {}, entries: [...status({ f: 'D.' }).entries, ...status({ f: '.?' }).entries] };
    expect(expectedStatus(twice, { kind: 'unstage', paths: ['f'] })).toBe(twice);
  });

  it('does not guess at a rename: a new file and a deleted one staged together', () => {
    const moved = status({ old: '.D', new: '.?', other: '.M' });
    expect(letters(expectedStatus(moved, { kind: 'stage', paths: ['old', 'new', 'other'] }))).toEqual({ old: '.D', new: '.?', other: 'M.' });
    expect(letters(expectedStatus(status({ old: 'D.', new: '.?' }), { kind: 'stage', paths: ['new'] }))).toEqual({ old: 'D.', new: '.?' });
    // Each alone is known.
    expect(letters(expectedStatus(moved, { kind: 'stage', paths: ['new'] }))).toEqual({ old: '.D', new: 'A.', other: '.M' });
  });

  it('changes only the files asked, and gives the same rows for a status that has the change already', () => {
    const before = status({ a: '.M', b: '.M' });
    const after = expectedStatus(before, { kind: 'stage', paths: ['a'] });
    expect(letters(after)).toEqual({ a: 'M.', b: '.M' });
    expect(letters(before), 'what git reported is not changed').toEqual({ a: '.M', b: '.M' });
    expect(expectedStatus(after, { kind: 'stage', paths: ['a'] })).toBe(after);
  });

  it('gives a rollback the rows its commands leave', () => {
    const target = (path, rest) => ({ path, repositoryPath: path, status: 'modified', ...rest });
    const targets = [target('work', { side: 'unstaged' }), target('index', { side: 'staged', stagedOnly: true }), target('both', { side: 'staged' }),
      target('new', { status: 'added', side: 'staged' }), target('loose', { status: 'unversioned' })];
    const files = status({ work: '.M', index: 'AM', both: 'M.', new: 'A.', loose: '.?' });
    const left = (deletes) => letters(rollbackChanges(planRollback(targets), deletes).reduce(expectedStatus, files));
    expect(left(false)).toEqual({ index: '.?', new: '.?', loose: '.?' });
    expect(left(true)).toEqual({ index: '.?' });
  });

  /** A repository whose status reads are held until the test lets them land. */
  function repository(files) {
    const state = { git: status(files), draws: 0 };
    const reads = [];
    const expected = new ExpectedChanges(() => state.git, () => new Promise((resolve) => {
      reads.push((now) => { state.git = status(now); resolve(); });
    }), () => { state.draws += 1; });
    return { state, reads, expected, rows: () => letters(expected.statusOf('/r', state.git)) };
  }
  const ticks = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const stageF = [{ root: '/r', changes: [{ kind: 'stage', paths: ['f'] }] }];

  it('shows the result at once, also over a status that started before the command, until one that started after it lands', async () => {
    const { state, reads, expected, rows } = repository({ f: '.M' });
    let finish;
    const action = expected.inTurn(stageF, () => new Promise((resolve) => { finish = resolve; }));
    expect(rows()).toEqual({ f: 'M.' });
    expect(letters(state.git), 'no command reads it as what git said').toEqual({ f: '.M' });
    state.git = status({ f: '.M', g: '.M' });
    expect(rows(), 'an older status lands').toEqual({ f: 'M.', g: '.M' });
    finish('done');
    await ticks();
    expect(rows(), 'git is done, its status is not read yet').toEqual({ f: 'M.', g: '.M' });
    // What the new status says wins, also when it is not what was expected.
    reads[0]({ f: 'MM' });
    await action;
    expect(rows()).toEqual({ f: 'MM' });
  });

  it.each(['failed', 'stop'])('puts the rows back before git is asked again when the command ended as %s', async (outcome) => {
    const { state, reads, expected, rows } = repository({ f: '.M' });
    const action = expected.inTurn(stageF, async () => outcome);
    expect(rows()).toEqual({ f: 'M.' });
    await ticks();
    expect(rows()).toEqual({ f: '.M' });
    expect(state.draws, 'one draw there, one back').toBe(2);
    reads[0]({ f: '.M' });
    await action;
  });

  it('ends on a command that throws, and on repositories it never reached', async () => {
    const { expected, rows } = repository({ f: '.M' });
    await expect(expected.inTurn([...stageF, ...stageF], async () => { throw new Error('no git'); })).rejects.toThrow('no git');
    expect(rows()).toEqual({ f: '.M' });
    await expected.settled();
  });

  it('moves no row while a page asks, and the rows of each repository from its answer on', async () => {
    const { reads, expected, rows } = repository({ f: '.M' });
    let answer;
    const [first] = stageF;
    const action = expected.inTurn([first, { root: '/second', changes: first.changes }], async (item, _index, approved) => {
      if (item.root !== '/r') return 'stop';
      await new Promise((resolve) => { answer = resolve; });
      approved();
      approved();
      return 'done';
    }, true);
    await ticks();
    expect(rows(), 'the page is open').toEqual({ f: '.M' });
    expect(await expected.settled(), 'and no command waits for it').toBe(true);
    answer();
    await ticks();
    expect(rows()).toEqual({ f: 'M.' });
    for (const read of reads) read({ f: 'M.' });
    await action;
    await expected.settled();
  });

  it('answers the caller when a status cannot be read, and shows what git said last', async () => {
    const state = status({ f: '.M' });
    const expected = new ExpectedChanges(() => state, () => Promise.reject(new Error('no status')), () => undefined);
    await expected.inTurn(stageF, async () => 'done');
    expect(expected.statusOf('/r', state)).toBe(state);
  });

  it('ends the wait of a command on Cancel, with the action still under way', async () => {
    const { expected, rows } = repository({ f: '.M' });
    const end = expected.show('/r', { kind: 'stage', paths: ['f'] });
    const cancel = new AbortController();
    const waiting = expected.settled(cancel.signal);
    cancel.abort();
    expect(await waiting).toBe(false);
    expect(rows()).toEqual({ f: 'M.' });
    const second = expected.settled();
    end();
    expect(await second).toBe(true);
  });

  it('runs the commands that wait one after the other as pressed, each press one time, and not the one that is cancelled', async () => {
    const { expected } = repository({ f: '.M' });
    const ran = [];
    const cancels = {};
    let finish;
    const press = (key, act = async () => { ran.push(key); return key; }) => expected.inOrder(key, act, (_wait, cancel) => { cancels[key] = cancel; });
    expect(await press('idle'), 'nothing is under way: at once').toBe('idle');
    const end = expected.show('/r', { kind: 'stage', paths: ['f'] });
    const first = press('rollback a', () => new Promise((resolve) => { ran.push('rollback a'); finish = resolve; }));
    const again = press('rollback a');
    const second = press('rollback b');
    const third = press('stash a');
    expect(await again).toBe(undefined);
    cancels['rollback b']();
    expect(await second).toBe(undefined);
    await ticks();
    expect(ran, 'the stage is under way').toEqual(['idle']);
    end();
    await ticks();
    expect(ran, 'the question of the first is open, and the cancelled one did not let the third go').toEqual(['idle', 'rollback a']);
    finish();
    await first;
    expect(await third).toBe('stash a');
    expect(ran).toEqual(['idle', 'rollback a', 'stash a']);
  });

  it('lets the next command run when the one before it throws', async () => {
    const { expected } = repository({ f: '.M' });
    const end = expected.show('/r', { kind: 'stage', paths: ['f'] });
    const first = expected.inOrder('a', async () => { throw new Error('no git'); }, () => undefined);
    const second = expected.inOrder('b', async () => 'b', () => undefined);
    end();
    await expect(first).rejects.toThrow('no git');
    expect(await second).toBe('b');
  });

  it('keeps the later of two actions on a file when the first one is done', () => {
    const { state, expected, rows } = repository({ f: '.M' });
    const first = expected.show('/r', { kind: 'stage', paths: ['f'] });
    const second = expected.show('/r', { kind: 'unstage', paths: ['f'] });
    expect(rows()).toEqual({ f: '.M' });
    state.git = status({ f: 'M.' });
    first();
    expect(rows()).toEqual({ f: '.M' });
    second();
    expect(rows()).toEqual({ f: 'M.' });
  });

  it('lets a command wait until every action under way is done', async () => {
    const { expected } = repository({ f: '.M' });
    const [first, second] = [expected.show('/r', { kind: 'stage', paths: ['f'] }), expected.show('/other', { kind: 'stage', paths: ['f'] })];
    let settled = false;
    const waiting = expected.settled().then(() => { settled = true; });
    first();
    first();
    await ticks();
    expect(settled).toBe(false);
    second();
    await waiting;
    expect(settled).toBe(true);
  });
});
