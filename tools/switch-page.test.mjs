/**
 * Local changes in the way of a branch switch, as a page — UT-BRN-025.
 *
 * @covers REQ-BRN-025
 *
 * The page's model: every changed file in two groups with its default choice, and the commands the
 * choices run. What the page shows is built from the same steps Apply runs, so the two cannot drift.
 */

import { describe, it, expect } from 'vitest';
import { switchFiles, defaultChoice, canChoose, switchPlan, shownCommands, pastedCommands, stepComment, diffHunks, isFromSwitchPage, pageGroups } from '../src/core/branches/switch-page.ts';
import { render } from './render.mjs';

/** A POSIX shell's reading of a quoted word: '…' literal, '\\'' a quote, the rest as it is. */
const unquote = (word) => word.replace(/'((?:[^'])*)'|\\(.)/g, (_, quoted, escaped) => quoted ?? escaped);

const changed = [
  { path: 'README.md', status: 'M' },
  { path: 'src/parser.ts', status: 'M' },
  { path: 'src/ast/node.ts', status: 'M' },
  { path: 'notes/todo.md', status: '?' },
  { path: 'docs/grammar.md', status: 'M' },
];
const inTheWay = ['src/parser.ts', 'src/ast/node.ts', 'docs/grammar.md'];
const SWITCH = ['switch', '--end-of-options', 'sw-other'];
const messages = { backup: 'gongjubao: force switch sw-other backup', smart: 'gongjubao: update workspace 2026-11-03T09:12:40Z' };

describe('UT-BRN-025 — the switch page: groups, defaults and the commands the choices run', () => {
  const files = switchFiles(changed, inTheWay);

  it('lists every changed file, in the way first, each with its default', () => {
    expect(files.map((file) => [file.path, file.inTheWay])).toEqual([
      ['src/parser.ts', true], ['src/ast/node.ts', true], ['docs/grammar.md', true],
      ['README.md', false], ['notes/todo.md', false],
    ]);
    expect(files.map(defaultChoice)).toEqual(['smart', 'smart', 'smart', 'keep', 'keep']);
  });

  it('puts each ignored file the target tracks in the way, after the files git named, with an index past the choices', () => {
    // The modal counts what git names, and `--no-overwrite-ignore` makes git name such a file: the page lists it
    // too, so the two counts agree. It takes no choice (it is always set aside, step 1), so its index is past `files`.
    expect(pageGroups(files, ['logs/run.log', 'x.log'])).toEqual({
      inTheWay: [{ index: 0 }, { index: 1 }, { index: 2 }, { index: 5, ignored: 'logs/run.log' }, { index: 6, ignored: 'x.log' }],
      notInTheWay: [{ index: 3 }, { index: 4 }],
    });
    expect(pageGroups(files, [])).toEqual({ inTheWay: [{ index: 0 }, { index: 1 }, { index: 2 }], notInTheWay: [{ index: 3 }, { index: 4 }] });
  });

  it('offers Keep local only where the target does not change the file', () => {
    expect(canChoose(files[0], 'keep')).toBe(false);
    expect(canChoose(files[0], 'smart')).toBe(true);
    expect(canChoose(files[0], 'force')).toBe(true);
    expect(canChoose(files[3], 'keep')).toBe(true);
    expect(() => switchPlan({ switchArgs: SWITCH, files, choices: ['keep', 'smart', 'smart', 'keep', 'keep'], messages }))
      .toThrow(/src\/parser\.ts/);
  });

  it('runs the backup stash, the Smart stash, the switch and the restore, each only when a file needs it', () => {
    const choices = ['smart', 'force', 'smart', 'keep', 'smart'];
    expect(switchPlan({ switchArgs: SWITCH, files, choices, messages }).map((step) => [step.role, step.argv])).toEqual([
      ['backup', ['stash', 'push', '--include-untracked', '-m', messages.backup, '--', ':(literal)src/ast/node.ts']],
      ['smart', ['stash', 'push', '--include-untracked', '-m', messages.smart, '--', ':(literal)src/parser.ts', ':(literal)docs/grammar.md', ':(literal)notes/todo.md']],
      ['switch', SWITCH],
      ['restore', ['stash', 'pop', '--index', '--end-of-options']],
    ]);
    expect(switchPlan({ switchArgs: SWITCH, files, choices: ['smart', 'smart', 'smart', 'keep', 'keep'], messages }).map((step) => step.role))
      .toEqual(['smart', 'switch', 'restore']);
    expect(switchPlan({ switchArgs: SWITCH, files, choices: ['force', 'force', 'force', 'keep', 'keep'], messages }).map((step) => step.role))
      .toEqual(['backup', 'switch']);
  });

  it('shows the argv Apply runs, word for word, and moving a file to Force moves it to the backup stash', () => {
    const choices = ['smart', 'smart', 'smart', 'keep', 'keep'];
    const plan = switchPlan({ switchArgs: SWITCH, files, choices, messages });
    const shown = shownCommands(plan, 'linux');
    // The restore's stash is known only once the Smart stash exists: shown as a placeholder, never run as shown.
    // Shell-quoted, as the modal's commands (displayWords): pasted, each word reads back as the argv's.
    expect(shown.map((each) => each.words.filter((_, index) => !each.placeholders.includes(index)).map(unquote)))
      .toEqual(plan.map((step) => ['git', ...step.argv]));
    expect(shown[0].words).toContain("'gongjubao: update workspace 2026-11-03T09:12:40Z'");
    expect(shown[0].words).toContain("':(literal)src/parser.ts'");
    expect(shown.at(-1)?.words.at(-1)).toBe('<step 1’s stash>');
    expect(shown.at(-1)?.placeholders).toEqual([5]);

    // The clipboard has the commands only: a shell can run a line that starts with `#`, and `<` would be a redirection.
    expect(pastedCommands(plan, 'linux').map((each) => each.line)).toEqual([
      shown[0].words.join(' '), shown[1].words.join(' '), 'git stash pop --index --end-of-options STASH_OF_STEP_1']);

    const forced = shownCommands(switchPlan({ switchArgs: SWITCH, files, choices: ['smart', 'force', 'smart', 'keep', 'keep'], messages }), 'linux');
    const words = (role) => forced.find((each) => each.role === role)?.words ?? [];
    expect(words('backup')).toContain("':(literal)src/ast/node.ts'");
    expect(words('smart')).not.toContain("':(literal)src/ast/node.ts'");
    expect(words('smart')).toContain("':(literal)src/parser.ts'");
    expect(forced.at(-1)?.words.at(-1)).toBe('<step 2’s stash>');
  });

  it('says what each step does, in the counts of the choices', () => {
    const choices = ['smart', 'force', 'smart', 'keep', 'smart'];
    const plan = switchPlan({ switchArgs: SWITCH, files, choices, messages });
    expect(plan.map((step) => render(stepComment(step, choices)))).toEqual([
      'A backup of the 1 file Force replaces; `git stash apply` brings it back',
      'The 3 Smart files, set aside to come back after the switch',
      'The switch; the 1 file kept local stays as it is',
      'The Smart files back',
    ]);
  });

  it('draws a file\'s diff as hunks with three lines around each change, the target\'s lines first', () => {
    const target = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`);
    const yours = [...target];
    yours[1] = 'mine 2';
    yours.splice(15, 0, 'added 16');
    const hunks = diffHunks(target, yours);
    expect(hunks).toHaveLength(2);
    expect(hunks[0].map((line) => [line.kind, line.a ?? null, line.b ?? null])).toEqual([
      ['same', 1, 1], ['removed', 2, null], ['added', null, 2], ['same', 3, 3], ['same', 4, 4], ['same', 5, 5],
    ]);
    expect(hunks[1].map((line) => [line.kind, line.a ?? null, line.b ?? null, line.text])).toEqual([
      ['same', 13, 13, 'line 13'], ['same', 14, 14, 'line 14'], ['same', 15, 15, 'line 15'], ['added', null, 16, 'added 16'],
      ['same', 16, 17, 'line 16'], ['same', 17, 18, 'line 17'], ['same', 18, 19, 'line 18'],
    ]);
    expect(diffHunks(target, target)).toEqual([]);
    expect(diffHunks([], ['new'])).toEqual([[{ kind: 'added', b: 1, text: 'new' }]]);
  });

  it('takes from the page only an index and a choice it offers, with a nonce', () => {
    expect(isFromSwitchPage({ kind: 'choose', nonce: 'n', index: 2, choice: 'force' })).toBe(true);
    expect(isFromSwitchPage({ kind: 'choose', nonce: 'n', index: 2, choice: 'rm -rf' })).toBe(false);
    expect(isFromSwitchPage({ kind: 'select', nonce: 'n', index: -1 })).toBe(false);
    expect(isFromSwitchPage({ kind: 'apply' })).toBe(false);
    expect(isFromSwitchPage({ kind: 'run', nonce: 'n', argv: ['push'] })).toBe(false);
  });

  it('sets aside first the ignored files the target tracks, whatever the choices: git switch overwrites them without asking', () => {
    const ignored = ['build/cache.log'];
    const plan = switchPlan({ switchArgs: SWITCH, files, choices: ['smart', 'smart', 'smart', 'keep', 'keep'], messages: { ...messages, ignored: 'gongjubao: switch sw-other backup (ignored files)' }, ignored });
    expect(plan.map((step) => [step.role, step.argv])[0]).toEqual(
      ['ignored', ['stash', 'push', '--all', '-m', 'gongjubao: switch sw-other backup (ignored files)', '--', ':(literal)build/cache.log']]);
    expect(plan.map((step) => step.role)).toEqual(['ignored', 'smart', 'switch', 'restore']);
    expect(shownCommands(plan).at(-1)?.words.at(-1)).toBe('<step 2’s stash>');
    expect(render(stepComment(plan[0], ['smart'], 'sw-other'))).toBe('The 1 ignored file sw-other tracks, which the switch would overwrite: kept in this stash, `git stash apply` brings it back');
    expect(switchPlan({ switchArgs: SWITCH, files, choices: ['smart', 'smart', 'smart', 'keep', 'keep'], messages: { ...messages, ignored: 'x' }, ignored: [] })
      .map((step) => step.role)).toEqual(['smart', 'switch', 'restore']);
  });
});
