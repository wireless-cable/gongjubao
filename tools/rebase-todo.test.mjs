import { describe, it, expect } from 'vitest';
import {
  TODO_ACTIONS, DEFAULT_ACTION, actionLabel, parseTodo, buildTodo, moveRow, resetPlan, isTodoAction, rewordOverridden,
  isDefaultPlan, rebaseArgs, NOOP_PROMPT, CANCEL_REWORD_PROMPT, REBASE_COLUMNS,
  START_REBASING, VIEW_GIT_COMMANDS, RESET_PLAN, REBASE_TITLE,
} from '../src/core/rewrite/todo.ts';
import { shellQuote, sequencerEnvironment, queuedMessages } from '../src/core/rewrite/sequencer-env.ts';

// Copied from a measured `git rebase -i --update-refs` on 2.55, `#` and all.
const REAL_TODO = `pick a49a3d0 # c1
pick ffd404f # c2
update-ref refs/heads/feature-mid
pick e07d0ac # c3

# Rebase 4b1d8ad..e07d0ac onto 4b1d8ad (4 commands)
# p, pick <commit> = use commit
`;

/** @covers REQ-RWR-041 */
describe('UT-RWR-041 — the seven actions, and the verbs they produce', () => {
  it('offers exactly the reference implementation\'s seven, with its labels', () => {
    expect(TODO_ACTIONS.map((entry) => entry.label))
      .toEqual(['Pick', 'Reword', 'Edit', 'Squash', 'Fixup', 'Drop', 'Update Ref']);
  });

  it('defaults to Pick', () => {
    expect(DEFAULT_ACTION).toBe('pick');
    expect(actionLabel('pick')).toBe('Pick');
  });

  it('produces the corresponding todo verb for every action', () => {
    // The acceptance verbatim: "Every action produces the corresponding git-rebase-todo verb."
    const row = { action: 'pick', hash: 'abc1234', ref: null, rest: '# subject' };
    for (const entry of TODO_ACTIONS) {
      if (entry.id === 'update-ref') continue;
      expect(buildTodo([{ ...row, action: entry.id }])).toBe(`${entry.verb} abc1234 # subject\n`);
    }
    expect(buildTodo([{ action: 'update-ref', hash: null, ref: 'refs/heads/x', rest: '' }]))
      .toBe('update-ref refs/heads/x\n');
  });

  it('reads git\'s own update-ref rows, which carry a ref and no commit', () => {
    const parsed = parseTodo(REAL_TODO);
    const ref = parsed.rows.find((row) => row.action === 'update-ref');
    expect(ref).toBeDefined();
    expect(ref.ref).toBe('refs/heads/feature-mid');
    expect(ref.hash).toBeNull();
  });

  it('has no update-ref rows when git wrote none — the control', () => {
    expect(parseTodo('pick abc1234 # one\n').rows.filter((row) => row.action === 'update-ref'))
      .toHaveLength(0);
  });

  it('accepts git\'s single-letter aliases', () => {
    // A user's existing todo, or `rebase.abbreviateCommands`, may use them.
    expect(parseTodo('p abc1234 # one\nf def5678 # two\n').rows.map((row) => row.action))
      .toEqual(['pick', 'fixup']);
  });

  it('reads fixup -C and -c as a flag on the fixup, not as the hash', () => {
    const parsed = parseTodo('pick 1111111 # C\nfixup -C 2222222 # amend! C\nfixup -c 3333333 # amend! C\n');
    expect(parsed.unrepresented).toEqual([]);
    expect(parsed.rows.map((row) => [row.action, row.hash, row.flag ?? null])).toEqual([
      ['pick', '1111111', null], ['fixup', '2222222', '-C'], ['fixup', '3333333', '-c'],
    ]);
    // Unchanged, the todo is git's own; a row set to something else loses the flag and stays valid.
    expect(buildTodo(parsed.rows)).toBe('pick 1111111 # C\nfixup -C 2222222 # amend! C\nfixup -c 3333333 # amend! C\n');
    const reworded = parsed.rows.map((row, index) => (index === 1 ? { ...row, action: 'reword' } : row));
    expect(buildTodo(reworded).split('\n')[1]).toBe('reword 2222222 # amend! C');
    // A reword whose group holds a fixup -C or -c would get the amend! message.
    expect(rewordOverridden(parsed.rows.map((row, index) => (index === 0 ? { ...row, action: 'reword' } : row)))).toBe('1111111');
    expect(rewordOverridden(parsed.rows)).toBe(null);
    expect(rewordOverridden(parseTodo('reword 1111111 # C\nfixup 2222222 # fixup! C\npick 3333333 # D\nfixup -C 4444444 # amend! D\n').rows)).toBe(null);
  });

  it('never reinterprets a verb it does not offer', () => {
    // `exec`, `break`, `label` and `merge` are real todo verbs this editor does not offer.
    // Silently mapping one onto something else would change what the rebase does.
    const parsed = parseTodo('exec make test\nbreak\npick abc1234 # one\n');
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0].hash).toBe('abc1234');
    expect(parsed.comments.some((line) => line.includes('exec make test'))).toBe(true);
    // And reports them, so the caller refuses rather than writing the plan back without them.
    expect(parsed.unrepresented).toEqual(['exec make test', 'break']);
    expect(parseTodo('label onto\nreset onto\npick abc1234 # one\nmerge -C def5678 side # M\n# a comment\n').unrepresented)
      .toEqual(['label onto', 'reset onto', 'merge -C def5678 side # M']);
  });
});

/** @covers REQ-RWR-041 */
describe('UT-RWR-041 — a verb the editor does not offer never reaches the todo', () => {
  it('recognises the seven, and nothing else', () => {
    for (const entry of TODO_ACTIONS) expect(isTodoAction(entry.id)).toBe(true);
    for (const bad of ['exec', 'break', 'label', 'merge', 'x', '', 'PICK', null, undefined, 7]) {
      expect(isTodoAction(bad)).toBe(false);
    }
  });

  it('refuses to write a row whose action is not one of them', () => {
    // The sweep at 48 packages. `handle()` cast the webview's `action` straight to a
    // `TodoAction` and `verbOf` fell back to `?? action`, so an unrecognised string was
    // written into the todo verbatim — and `exec` is a todo verb git runs **through a
    // shell**. The cast is now a check; this is the second half, because a generator that
    // emits whatever it is handed is one call site away from doing it again.
    expect(() => buildTodo([{ action: 'exec touch /tmp/x #', hash: 'abc1234', ref: null, rest: '' }]))
      .toThrow(/not a rebase action/);
  });

  it('still writes every action it does offer', () => {
    const rows = TODO_ACTIONS
      .filter((entry) => entry.id !== 'update-ref')
      .map((entry) => ({ action: entry.id, hash: 'abc1234', ref: null, rest: 'subject' }));
    const todo = buildTodo(rows);
    for (const entry of TODO_ACTIONS.filter((e) => e.id !== 'update-ref')) {
      expect(todo).toContain(`${entry.verb} abc1234 subject`);
    }
  });
});

/** @covers REQ-RWR-042 */
describe('UT-RWR-042 — reordering, and the order is the todo order', () => {
  const rows = parseTodo(REAL_TODO).rows;

  it('moves the bottom row to the top', () => {
    // The acceptance verbatim: "Moving the bottom row to the top produces a todo whose first
    // line is that commit."
    const moved = moveRow(rows, rows.length - 1, 0);
    expect(buildTodo(moved).split('\n')[0]).toBe('pick e07d0ac # c3');
  });

  it('leaves the list alone for a gesture that went nowhere', () => {
    expect(moveRow(rows, 0, 0)).toEqual([...rows]);
    expect(moveRow(rows, -1, 2)).toEqual([...rows]);
    expect(moveRow(rows, 1, 99)).toEqual([...rows]);
  });

  it('moves an update-ref row with the rest', () => {
    // A branch marker that stayed put while the commits moved would point at the wrong one.
    const index = rows.findIndex((row) => row.action === 'update-ref');
    const moved = moveRow(rows, index, 0);
    expect(moved[0].action).toBe('update-ref');
  });
});

/** @covers REQ-RWR-043 */
describe('UT-RWR-043 — what is shown is what git receives', () => {
  it('round-trips git\'s own todo unchanged', () => {
    // The strongest form of "byte for byte": parse what git wrote, change nothing, and the
    // rebuilt file has to carry the same instructions.
    const parsed = parseTodo(REAL_TODO);
    expect(buildTodo(parsed.rows)).toBe(
      'pick a49a3d0 # c1\npick ffd404f # c2\nupdate-ref refs/heads/feature-mid\npick e07d0ac # c3\n',
    );
  });

  it('writes drop rows rather than deleting the line', () => {
    // git accepts both. Keeping the line means the todo shown is the todo git reads, which is
    // the whole point of REQ-RWR-043 — a generator that showed one thing and wrote another
    // would defeat the check it exists to provide.
    const rows = parseTodo('pick abc1234 # one\n').rows.map((row) => ({ ...row, action: 'drop' }));
    expect(buildTodo(rows)).toBe('drop abc1234 # one\n');
  });

  it('ends with a newline, as every todo git writes does', () => {
    expect(buildTodo(parseTodo(REAL_TODO).rows).endsWith('\n')).toBe(true);
    expect(buildTodo([])).toBe('');
  });
});

/** @covers REQ-RWR-044 */
describe('UT-RWR-044 — Reset restores Pick, in the original order', () => {
  it('puts every commit row back to Pick', () => {
    const rows = parseTodo(REAL_TODO).rows;
    const edited = moveRow(rows, 0, 2);
    const back = resetPlan(rows);
    expect(back.filter((row) => row.ref === null).every((row) => row.action === 'pick')).toBe(true);
    expect(back.map((row) => row.hash)).toEqual(rows.map((row) => row.hash));
    expect(edited.map((row) => row.hash)).not.toEqual(rows.map((row) => row.hash));
  });

  it('does not turn an update-ref row into a pick', () => {
    // `pick refs/heads/main` is not a thing git accepts.
    expect(resetPlan(parseTodo(REAL_TODO).rows).find((row) => row.ref !== null).action)
      .toBe('update-ref');
  });
});

/** @covers REQ-RWR-045 */
describe('UT-RWR-045 — an edited plan is confirmed before it is discarded', () => {
  const rows = parseTodo(REAL_TODO).rows;

  it('knows an untouched plan from an edited one', () => {
    expect(isDefaultPlan(rows, rows)).toBe(true);
    expect(isDefaultPlan(moveRow(rows, 0, 2), rows)).toBe(false);
    expect(isDefaultPlan(rows.map((row) => ({ ...row, action: 'drop' })), rows)).toBe(false);
  });

  it('uses the reference implementation\'s verified strings', () => {
    expect(CANCEL_REWORD_PROMPT).toBe('Entered commit message will be lost');
    expect(REBASE_TITLE).toBe('Rebasing Commits');
    expect([...REBASE_COLUMNS]).toEqual(['Action', 'Hash', 'Subject']);
    expect(START_REBASING).toBe('Start Rebasing');
    expect(VIEW_GIT_COMMANDS).toBe('View Git Commands');
    expect(RESET_PLAN).toBe('Reset');
  });
});

/** @covers REQ-RWR-046 */
describe('UT-RWR-046 — the noop situation is explained before it happens', () => {
  it('detects git\'s literal noop line', () => {
    // Measured: rebasing a branch onto its own base gives a todo whose only instruction is
    // the word `noop`.
    expect(parseTodo('noop\n\n# Rebase 4b1d8ad..4b1d8ad onto 4b1d8ad (1 command)\n').noop).toBe(true);
    expect(parseTodo(REAL_TODO).noop).toBe(false);
  });

  it('states the consequence, not just the situation', () => {
    expect(NOOP_PROMPT).toContain('reset the current branch to the base branch');
  });
});

/** @covers REQ-RWR-047 */
describe('UT-RWR-047 — the environment that points git at our helper', () => {
  const paths = { execPath: '/usr/bin/node', helperPath: '/ext/out/rebase-helper.js', directory: '/tmp/r' };

  it('points both editors at one helper', () => {
    const env = sequencerEnvironment(paths);
    expect(env.GIT_SEQUENCE_EDITOR).toBe(env.GIT_EDITOR);
    expect(env.GONGJUBAO_REBASE_DIR).toBe('/tmp/r');
  });

  it('runs Electron as node, because that is what the extension host is', () => {
    expect(sequencerEnvironment(paths).ELECTRON_RUN_AS_NODE).toBe('1');
  });

  it('quotes paths so a shell hands them back as one word', () => {
    // git appends the filename and runs the whole thing through `sh -c`, so an unquoted
    // `/Users/Ada Lovelace/...` becomes two arguments. Both halves are quoted.
    const spaced = sequencerEnvironment({ ...paths, helperPath: '/Users/Ada Lovelace/out/h.js' });
    expect(spaced.GIT_SEQUENCE_EDITOR).toContain("'/Users/Ada Lovelace/out/h.js'");
  });

  it('survives a quote in the path, which double quotes would not', () => {
    // Single quotes with the POSIX escape: a double-quoted string still expands `$` and
    // backticks, and a repository path is not something this extension controls.
    expect(shellQuote("/tmp/it's here")).toBe(`'/tmp/it'\\''s here'`);
  });

  it('separates queued messages with NUL, each after its commit, since a message may contain anything else', () => {
    // Written as an escape. A literal control byte in source is what `check:encoding`
    // rejects, and this project has now produced seven of them.
    expect(queuedMessages([['abc1234', 'one'], ['def5678', 'two\nlines']])).toBe('abc1234\0one\0def5678\0two\nlines');
  });

  it('does not pass --update-refs by default', () => {
    // `rebase.updateRefs` is git's own config, and measured, git inserts the rows from it
    // with no flag. Passing the flag would override a user who turned it off. `--no-autostash`
    // always (#173 13A): git's autostash loses the staging, so a dirty tree is the guard's to stash.
    expect(rebaseArgs('abc1234')).toEqual(['rebase', '-i', '--no-autostash', '--end-of-options', 'abc1234']);
    expect(rebaseArgs('abc1234', true))
      .toEqual(['rebase', '-i', '--no-autostash', '--update-refs', '--end-of-options', 'abc1234']);
  });

  it('rebases from the root when there is no base: the selected commit is a root (rootsweep)', () => {
    // `<root>^` does not exist; `--root` lists every commit of the branch, the root among them.
    expect(rebaseArgs(null)).toEqual(['rebase', '-i', '--no-autostash', '--root']);
    expect(rebaseArgs(null, true)).toEqual(['rebase', '-i', '--no-autostash', '--update-refs', '--root']);
  });
});
