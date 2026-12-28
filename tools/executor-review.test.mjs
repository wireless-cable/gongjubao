/**
 * Review mode's executor gate: a reviewed git command runs only after the
 * page approved it, only exactly as approved, once and in order; anything else is refused before
 * spawning.
 *
 * Tier 1: a fake spawn records what would have run; no git.
 */
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitExecutor } from '../src/git/executor.ts';
import { ticketFor, oneStepPlan } from '../src/core/review/plan.ts';
import { applyPlanFor } from '../src/core/review/apply.ts';

const LOCKED = "fatal: Unable to create '/repo/.git/index.lock': File exists.\n";

/** A fake child that exits with `code`, writing `stderr`. */
function child(code = 0, stderr = '') {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stdout.setEncoding = () => {};
  c.stdout.pause = () => {};
  c.stdout.resume = () => {};
  c.stderr = new EventEmitter();
  c.stderr.setEncoding = () => {};
  c.stdin = { end: () => {}, write: () => true, on: () => c.stdin };
  c.kill = () => {};
  setImmediate(() => {
    if (stderr) c.stderr.emit('data', stderr);
    c.emit('close', code, null);
  });
  return c;
}

/**
 * An executor whose spawns are recorded, with a page that answers `answer(plan, executable)` at
 * `level`; `exits` gives each spawn's exit code and stderr in turn.
 */
function rig({ level = 'some', trusted = true, answer = (plan, executable) => ticketFor(plan, executable), exits = [] } = {}) {
  const spawned = [];
  const asked = [];
  const reviewer = {
    level: () => level,
    review: async (plan, executable, signal, gate) => { asked.push({ plan, signal, gate }); return answer(plan, executable, signal, gate); },
  };
  const executor = new GitExecutor('/usr/bin/git', (_exe, argv, options) => {
    // The read of the comment marker before a rebase: no such key.
    if (argv.includes('--get-regexp')) return child(1, '');
    spawned.push({ argv, cwd: options.cwd, index: options.env.GIT_INDEX_FILE });
    const [code, stderr] = exits[spawned.length - 1] ?? [0, ''];
    return child(code, stderr);
  }, () => trusted, reviewer);
  /** The operation's own arguments, after the executor's `-c` settings. */
  const ran = () => spawned.map(({ argv }) => argv.slice(argv.findIndex((arg, i) => argv[i - 1] !== '-c' && arg !== '-c')));
  return { executor, spawned, asked, ran };
}

const plan = (argv, extra = {}) => oneStepPlan({ id: 'p', executable: 'git', argv, cwd: '/repo', repository: { root: '/repo', label: 'repo' }, ...extra });

/** @covers REQ-RVW-003 */
describe('UT-RVW-007 — the executor runs a reviewed command only as approved', () => {
  it('runs as before at none (the control), and asks nothing', async () => {
    const { executor, asked, ran } = rig({ level: 'none' });
    const result = await executor.run(['merge', 'feature'], { cwd: '/repo', intent: 'mutate' });
    expect(result.exitCode).toBe(0);
    expect(asked).toHaveLength(0);
    expect(ran()).toEqual([['merge', 'feature']]);
  });

  it('says that a mutation is approved at once without a page, after Continue with one, and never on Cancel', async () => {
    const approvals = async (level, answer) => {
      const { executor, ran } = rig({ level, ...(answer ? { answer } : {}) });
      const said = [];
      const run = executor.run(['merge', 'feature'], { cwd: '/repo', intent: 'mutate', onApproved: () => said.push(ran().length) });
      const atOnce = said.length;
      await run;
      return { asks: executor.asks(['merge', 'feature']), atOnce, said };
    };
    // Each entry of `said` is the number of commands that ran before it.
    expect(await approvals('none')).toEqual({ asks: false, atOnce: 1, said: [0] });
    expect(await approvals('some')).toEqual({ asks: true, atOnce: 0, said: [0] });
    expect(await approvals('some', () => 'cancel')).toEqual({ asks: true, atOnce: 0, said: [] });
  });

  it('asks before a reviewed command and runs exactly the approved one', async () => {
    const { executor, asked, ran } = rig();
    const result = await executor.run(['merge', '--no-ff', 'feature'], { cwd: '/repo', intent: 'mutate', env: { GIT_EDITOR: ':' } });
    expect(result.exitCode).toBe(0);
    expect(asked).toHaveLength(1);
    expect(asked[0].plan.steps[0]).toMatchObject({ argv: ['merge', '--no-ff', 'feature'], cwd: '/repo', env: { GIT_EDITOR: ':' } });
    expect(asked[0].plan.repository.label).toBe('repo');
    expect(ran()).toEqual([['merge', '--no-ff', 'feature']]);
  });

  it('runs nothing on Cancel, and reports a cancel', async () => {
    const { executor, spawned } = rig({ answer: () => 'cancel' });
    const result = await executor.run(['reset', '--hard', 'HEAD~1'], { cwd: '/repo', intent: 'mutate' });
    expect(result.cancelled).toBe(true);
    expect(spawned).toHaveLength(0);
  });

  it('shows and runs what was passed, whatever the caller does with its array afterwards', async () => {
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const { executor, asked, ran } = rig({ answer: async (p, e) => { await gate; return ticketFor(p, e); } });
    const args = ['reset', '--soft', 'HEAD'];
    const env = { GIT_EDITOR: ':' };
    const running = executor.run(args, { cwd: '/repo', intent: 'mutate', env });
    args[2] = 'HEAD~1';
    env.GIT_EDITOR = 'evil';
    release();
    await running;
    expect(asked[0].plan.steps[0].argv).toEqual(['reset', '--soft', 'HEAD']);
    expect(ran()).toEqual([['reset', '--soft', 'HEAD']]);
  });

  it('does not ask for staging at some, for stash at all, for a way out, or for a declared exemption', async () => {
    const { executor, asked, ran } = rig();
    await executor.run(['add', '--', 'a.txt'], { cwd: '/repo', intent: 'mutate' });
    await executor.run(['fetch', 'origin'], { cwd: '/repo', intent: 'mutate' });
    await executor.run(['rebase', '--abort'], { cwd: '/repo', intent: 'mutate' });
    await executor.run(['cherry-pick', '--quit'], { cwd: '/repo', intent: 'mutate' });
    await executor.run(['rebase', '-i', 'main'], { cwd: '/repo', intent: 'mutate', review: { exempt: 'rebase-plan-capture' } });
    const all = rig({ level: 'all' });
    await all.executor.run(['stash', 'push'], { cwd: '/repo', intent: 'mutate' });
    expect(asked).toHaveLength(0);
    expect(all.asked).toHaveLength(0);
    expect(ran()).toHaveLength(5);
  });

  it('refuses before the page while untrusted', async () => {
    const { executor, asked, spawned } = rig({ trusted: false });
    const result = await executor.run(['commit', '--file=-'], { cwd: '/repo', intent: 'mutate', stdin: 'x' });
    expect(result.exitCode).toBe(128);
    expect([asked.length, spawned.length]).toEqual([0, 0]);
  });

  it('fails closed: a page that approves something else runs nothing', async () => {
    const other = (p, e) => ticketFor({ ...p, steps: [{ ...p.steps[0], argv: ['merge', 'other'] }] }, e);
    const { executor, spawned } = rig({ answer: other });
    const result = await executor.run(['merge', 'feature'], { cwd: '/repo', intent: 'mutate' });
    expect(result.exitCode).toBe(128);
    expect(result.stderr).toMatch(/Refused: The arguments differ/);
    expect(spawned).toHaveLength(0);
  });

  it('fails closed: a forged ticket, a step it does not have, other arguments, and a ticket used twice', async () => {
    const { executor, spawned } = rig();
    const commit = plan(['commit', '-m', 'x']);
    const run = (step, args = ['commit', '-m', 'x'], ticket) => executor.run(args, { cwd: '/repo', intent: 'mutate', review: { ticket, step } });
    expect((await run(0, undefined, ticketFor(commit, () => '/usr/bin/git'))).stderr).toMatch(/did not issue/);
    const issued = await executor.review(commit);
    expect((await run(1, undefined, issued)).stderr).toMatch(/No reviewed step/);
    expect((await run(0, ['commit', '-m', 'y'], issued)).exitCode).toBe(128);
    expect(spawned).toHaveLength(0);
    expect((await run(0, undefined, issued)).exitCode).toBe(0);
    expect((await run(0, undefined, issued)).stderr).toMatch(/already run/);
    expect(spawned).toHaveLength(1);
  });

  it('runs a conflicting rebase\'s recovery as part of the plan, and its abort with no page', async () => {
    const { executor, asked, ran } = rig({ exits: [[1, 'CONFLICT (content): Merge conflict in a.txt\n'], [0, '']] });
    const rebase = { ...plan(['rebase', '--onto', 'main', 'old', 'feature']), recovery: [plan(['rebase', '--abort']).steps[0]] };
    const ticket = await executor.review(rebase);
    expect((await executor.run(['rebase', '--abort'], { cwd: '/repo', intent: 'mutate', review: { ticket, step: 1 } })).stderr)
      .toMatch(/only after a step failed/);
    expect((await executor.run(['rebase', '--onto', 'main', 'old', 'feature'], { cwd: '/repo', intent: 'mutate', review: { ticket, step: 0 } })).exitCode).toBe(1);
    expect((await executor.run(['rebase', '--abort'], { cwd: '/repo', intent: 'mutate', review: { ticket, step: 1 } })).exitCode).toBe(0);
    // Without a plan, at some, the way out runs without a page: a Cancel there would strand the rebase.
    await executor.run(['rebase', '--abort'], { cwd: '/repo', intent: 'mutate' });
    expect(asked).toHaveLength(1);
    expect(ran()).toEqual([['rebase', '--onto', 'main', 'old', 'feature'], ['rebase', '--abort'], ['rebase', '--abort']]);
  });

  it('counts the lock retries of one run as one claim', async () => {
    const { executor, asked, ran } = rig({ exits: [[128, LOCKED], [128, LOCKED], [0, '']] });
    const result = await executor.run(['commit', '-m', 'x'], { cwd: '/repo', intent: 'mutate' });
    expect(result.exitCode).toBe(0);
    expect(asked).toHaveLength(1);
    expect(ran()).toHaveLength(3);
  });

  it('reviews a write run with read intent too, so the intent is no way round it', async () => {
    const { executor, asked } = rig({ answer: () => 'cancel' });
    for (const argv of [['rebase', '-i', 'main'], ['update-ref', 'refs/heads/main', 'abc'], ['--git-dir', '/x/.git', 'reset', '--hard']]) {
      expect((await executor.run(argv, { cwd: '/repo' })).cancelled, argv.join(' ')).toBe(true);
    }
    expect(asked).toHaveLength(3);
  });

  it('cancels the review when the operation is cancelled while the page is open', async () => {
    const controller = new AbortController();
    const { executor, asked, spawned } = rig({
      answer: (p, e, signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve(ticketFor(p, e)))),
    });
    const running = executor.run(['merge', 'x'], { cwd: '/repo', intent: 'mutate', signal: controller.signal });
    await new Promise((resolve) => setImmediate(resolve));
    controller.abort();
    expect((await running).cancelled).toBe(true);
    expect(asked[0].signal).toBe(controller.signal);
    expect(spawned).toHaveLength(0);
  });

  it('asks once inside runPlanned, across its lock retries, and runs nothing on Cancel', async () => {
    const retried = rig({ exits: [[0, 'list'], [128, LOCKED], [0, 'list'], [0, '']] });
    const result = await retried.executor.runPlanned('/repo', 'test', async (read) => { await read(['stash', 'list']); return { args: ['reset', '--hard'] }; });
    expect(result.exitCode).toBe(0);
    expect(retried.asked).toHaveLength(1);
    const cancelled = rig({ answer: () => 'cancel' });
    const declined = await cancelled.executor.runPlanned('/repo', 'test', async () => ({ args: ['reset', '--hard'] }));
    expect(declined.cancelled).toBe(true);
    expect(cancelled.spawned).toHaveLength(0);
  });

  it('gives git an index of the caller\'s own only through `indexFile`, and the page shows it', async () => {
    const { executor, asked, spawned } = rig();
    const env = { GIT_INDEX_FILE: '/elsewhere' };
    await executor.runPlanned('/repo', 'test', async (read) => {
      await read(['ls-files'], { env });
      await read(['ls-files'], { indexFile: '/own' });
      return { args: ['reset', '--hard'], indexFile: '/own' };
    }, (result) => result);
    expect(spawned.map((each) => each.index)).toEqual([undefined, '/own', '/own']);
    expect(asked[0].plan.steps[0].env).toEqual({ GIT_INDEX_FILE: '/own' });
  });

  it('a planned read writes no index but the caller\'s own, and takes no option but the three', async () => {
    const { executor, spawned } = rig();
    const answers = [];
    await executor.runPlanned('/repo', 'test', async (read) => {
      const update = ['-c', 'core.splitIndex=false', 'update-index', '-z', '--index-info'];
      await expect(read(update, { stdin: 'x' })).rejects.toThrow(/indexFile/);
      answers.push(await read(update, { stdin: 'x', indexFile: '/own' }), await read(['ls-files'], { intent: 'mutate', signal: AbortSignal.abort() }));
      return { args: ['stash', 'apply'] };
    }, (result) => result);
    expect(answers).toEqual(['', '']);
    expect(spawned).toHaveLength(3);
  });

  it('asks before a reviewed mutation that follows a planned one, and does not run it on Cancel', async () => {
    const follow = (_result, _read, mutate) => mutate(['update-index', '-z', '--index-info'], { stdin: 'x' });
    const plan = async () => ({ args: ['stash', 'apply'] });
    const approved = rig({ level: 'all' });
    expect((await approved.executor.runPlanned('/repo', 'test', plan, follow)).exitCode).toBe(0);
    expect([approved.asked.length, approved.spawned.length]).toEqual([1, 2]);
    const cancelled = rig({ level: 'all', answer: () => 'cancel' });
    expect((await cancelled.executor.runPlanned('/repo', 'test', plan, follow)).cancelled).toBe(true);
    expect(cancelled.spawned).toHaveLength(1);
  });

  it('asks before a reviewed mutation of a plan that answers a result itself, and Cancel runs nothing', async () => {
    const plan = async (_read, mutate) => mutate(['update-ref', 'refs/gongjubao/backup/x', 'abc', '']);
    const approved = rig();
    expect((await approved.executor.runPlanned('/repo', 'test', plan)).exitCode).toBe(0);
    expect([approved.asked.length, approved.spawned.length]).toEqual([1, 1]);
    const cancelled = rig({ answer: () => 'cancel' });
    expect((await cancelled.executor.runPlanned('/repo', 'test', plan)).cancelled).toBe(true);
    expect(cancelled.spawned).toHaveLength(0);
  });

  it('runs the dry-run sandbox exemption only for its two commands, in a sandbox of a named storage, through no link', async () => {
    const base = mkdtempSync(join(tmpdir(), 'gongjubao-nf1-'));
    try {
      const storage = join(base, 'storage');
      const box = join(storage, 'sandbox', 'p1', 'tree');
      const config = join(box, '.git', 'config');
      const real = join(base, 'repo');
      mkdirSync(join(box, '.git'), { recursive: true });
      mkdirSync(join(real, '.git'), { recursive: true });
      writeFileSync(config, '');
      writeFileSync(join(real, '.git', 'config'), '');
      symlinkSync(real, join(storage, 'sandbox', 'p1', 'escape'));
      const { executor, spawned } = rig({ level: 'none' });
      const exempt = (cwd, args, env) => executor.run(args, { cwd, intent: 'mutate', review: { exempt: 'dry-run-sandbox' }, ...(env ? { env } : {}) });
      const refresh = ['update-index', '--refresh', '-q'];
      const write = (file) => ['config', '--file', file, '--replace-all', 'core.hooksPath', '/x'];
      expect((await exempt(box, refresh)).stderr, 'no storage named yet').toMatch(/sandbox exemption/);
      expect(executor.sandboxStorage(storage)).toBe(true);
      for (const [cwd, args, env, why] of [
        [real, refresh, undefined, 'the real repository'],
        [join(storage, 'sandbox', 'p1', 'escape'), refresh, undefined, 'through a link'],
        [box, write(join(real, '.git', 'config')), undefined, 'a --file outside'],
        [box, ['config', `-f${join(real, '.git', 'config')}`, '--replace-all', 'k', 'v'], undefined, 'an attached -f'],
        [box, ['-C', real, ...refresh], undefined, '-C'],
        [box, [`--git-dir=${join(real, '.git')}`, `--work-tree=${real}`, ...refresh], undefined, '--git-dir and --work-tree'],
        [box, ['commit', '-m', 'x'], undefined, 'another command'],
        [box, refresh, { GIT_DIR: join(real, '.git') }, 'GIT_DIR'],
        [box, refresh, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.worktree', GIT_CONFIG_VALUE_0: real }, 'core.worktree'],
      ]) expect((await exempt(cwd, args, env)).stderr, why).toMatch(/sandbox exemption/);
      expect(spawned).toHaveLength(0);
      expect((await exempt(box, write(config))).exitCode, 'the control: the config write').toBe(0);
      expect((await exempt(box, refresh)).exitCode, 'the control: the refresh').toBe(0);
      expect(spawned.map((each) => each.cwd)).toEqual([box, box]);
      // A storage whose sandbox folder is a link is not taken.
      const linked = join(base, 'linked');
      mkdirSync(linked);
      symlinkSync(real, join(linked, 'sandbox'));
      expect(executor.sandboxStorage(linked)).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('issues a whole plan\'s ticket without a page at none', async () => {
    const { executor, asked, ran } = rig({ level: 'none' });
    const ticket = await executor.review(plan(['commit', '-m', 'x']));
    expect(asked).toHaveLength(0);
    await executor.run(['commit', '-m', 'x'], { cwd: '/repo', intent: 'mutate', review: { ticket, step: 0 } });
    expect(ran()).toEqual([['commit', '-m', 'x']]);
  });
  it('refuses a plan with a display-only step before a reviewed one before any page opens', async () => {
    const { executor, asked, ran } = rig();
    const misordered = { ...plan(['commit', '-m', 'x']) };
    misordered.steps = [{ ...misordered.steps[0], argv: ['stash', 'pop'], displayOnly: true }, misordered.steps[0]];
    await expect(executor.review(misordered)).rejects.toThrow(/display-only step must come after/);
    expect(asked).toHaveLength(0);
    expect(ran()).toEqual([]);
    // The control: the same steps in order are asked about.
    await executor.review({ ...misordered, steps: [misordered.steps[1], misordered.steps[0]] });
    expect(asked).toHaveLength(1);
  });
});

/** @covers REQ-RVW-012 */
describe('UT-RVW-012 — the dry run and Apply run on tickets the executor issued, with no page of their own', () => {
  it('runs a dry run on the approved ticket re-rooted, with no second page, marked in the record; only for its own ticket', async () => {
    const { executor, asked, spawned } = rig();
    const records = [];
    executor.observe((record) => records.push(record));
    const merge = plan(['merge', 'other'], { env: { GIT_EDITOR: ':' } });
    const reroots = [{ from: '/repo', to: '/store/sandbox/p/tree' }];
    const box = { GIT_ALLOW_PROTOCOL: 'none' };
    expect(executor.dryRunTicket(ticketFor(merge, () => '/usr/bin/git'), reroots, box), 'a ticket the page did not issue').toBeNull();
    const ticket = await executor.review(merge);
    expect(asked).toHaveLength(1);
    expect(executor.dryRunTicket(ticket, [{ from: '/elsewhere', to: '/store' }], box), 'a step that does not re-root').toBeNull();
    const dry = executor.dryRunTicket(ticket, reroots, box);
    const inBox = { cwd: '/store/sandbox/p/tree', intent: 'mutate', env: { GIT_EDITOR: ':', GIT_ALLOW_PROTOCOL: 'none' } };
    // Fail closed: the re-rooted ticket does not run in the real folder, nor without the sandbox's environment.
    expect((await executor.run(['merge', 'other'], { cwd: '/repo', intent: 'mutate', env: { GIT_EDITOR: ':' }, review: { ticket: dry, step: 0 } })).exitCode).toBe(128);
    expect((await executor.run(['merge', 'other'], { ...inBox, env: { GIT_EDITOR: ':' }, review: { ticket: dry, step: 0 } })).exitCode).toBe(128);
    expect(spawned).toHaveLength(0);
    expect((await executor.run(['merge', 'other'], { ...inBox, review: { ticket: dry, step: 0 } })).exitCode).toBe(0);
    expect(spawned.map((each) => each.cwd)).toEqual(['/store/sandbox/p/tree']);
    expect(asked, 'no second page').toHaveLength(1);
    expect(records.at(-1)).toMatchObject({ cwd: '/store/sandbox/p/tree', dryRun: true });
    // The approved ticket itself is unused by the dry run: Apply runs it on the real repository.
    expect((await executor.run(['merge', 'other'], { cwd: '/repo', intent: 'mutate', env: { GIT_EDITOR: ':' }, review: { ticket, step: 0 } })).exitCode).toBe(0);
    expect(records.at(-1).dryRun).toBeUndefined();
  });

  it('concludes a stopped dry run on a continuation of its ticket, with no page; nothing else, and only for a dry-run ticket', async () => {
    const { executor, asked, spawned } = rig();
    const merge = plan(['merge', 'other']);
    const ticket = await executor.review(merge);
    const dry = executor.dryRunTicket(ticket, [{ from: '/repo', to: '/box/tree' }], { GIT_ALLOW_PROTOCOL: 'none' });
    const step = { argv: ['commit', '--no-edit'], cwd: '/repo' };
    expect(executor.continuationTicket(ticket, [step]), 'not a dry-run ticket').toBeNull();
    expect(executor.continuationTicket(dry, [{ argv: ['reset', '--hard'], cwd: '/repo' }]), 'not a continuation').toBeNull();
    expect(executor.continuationTicket(dry, [{ ...step, cwd: '/elsewhere' }]), 'does not re-root').toBeNull();
    const own = executor.continuationTicket(dry, [step]);
    expect((await executor.run(['commit', '--no-edit'], { cwd: '/repo', intent: 'mutate', env: { GIT_ALLOW_PROTOCOL: 'none' }, review: { ticket: own, step: 0 } })).exitCode).toBe(128);
    expect(spawned).toHaveLength(0);
    expect((await executor.run(['commit', '--no-edit'], { cwd: '/box/tree', intent: 'mutate', env: { GIT_ALLOW_PROTOCOL: 'none' }, review: { ticket: own, step: 0 } })).exitCode).toBe(0);
    expect(spawned.map((each) => each.cwd)).toEqual(['/box/tree']);
    expect(asked).toHaveLength(1);
  });


  it('refuses a rebase continuation once the copy\'s todo gained an exec line since git last stopped there, staging aside', async () => {
    const base = mkdtempSync(join(tmpdir(), 'gongjubao-n3-'));
    try {
      const tree = join(base, 'tree');
      const todo = join(tree, '.git', 'rebase-merge', 'git-rebase-todo');
      mkdirSync(join(tree, '.git', 'rebase-merge'), { recursive: true });
      writeFileSync(todo, 'pick a1 one\npick b2 two\n');
      const { executor, asked } = rig();
      const ticket = await executor.review(plan(['rebase', 'other']));
      const box = { GIT_ALLOW_PROTOCOL: 'none' };
      const dry = executor.dryRunTicket(ticket, [{ from: '/repo', to: tree }], box);
      // git stops on a conflict: the run on the dry-run ticket is the baseline of what the todo holds.
      expect((await executor.run(['rebase', 'other'], { cwd: tree, intent: 'mutate', env: box, review: { ticket: dry, step: 0 } })).exitCode).toBe(0);
      const resume = { argv: ['rebase', '--continue'], cwd: '/repo' };
      expect(executor.continuationTicket(dry, [resume]), 'the control: the todo as git left it').not.toBeNull();
      writeFileSync(todo, 'exec touch /tmp/n3\n', { flag: 'a' });
      expect(executor.continuationTicket(dry, [resume]), 'an exec line added by hand').toBeNull();
      // Mark as Resolved (git add) on a continuation does not move the baseline past the added line.
      const stage = executor.continuationTicket(dry, [{ argv: ['add', '--', 'f.txt'], cwd: '/repo' }]);
      expect(stage, 'staging is not a rebase step').not.toBeNull();
      expect((await executor.run(['add', '--', 'f.txt'], { cwd: tree, intent: 'mutate', env: box, review: { ticket: stage, step: 0 } })).exitCode).toBe(0);
      expect(executor.continuationTicket(dry, [resume]), 'still refused after staging').toBeNull();
      // What cannot be read can hold any line.
      rmSync(todo);
      mkdirSync(todo);
      expect(executor.continuationTicket(dry, [resume]), 'no regular file').toBeNull();
      // A merge's conclusion is not a rebase: its todo is not read.
      expect(executor.continuationTicket(dry, [{ argv: ['commit', '--no-edit'], cwd: '/repo' }])).not.toBeNull();
      expect(asked).toHaveLength(1);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it('lends the page a gate only for a command asked about before its queue, and takes what Apply ran as the result', async () => {
    const applied = { exitCode: 0, commandLine: 'git merge other', stderr: 'applied by the page', cancelled: false, durationMs: 5 };
    const { executor, asked, spawned } = rig({ answer: () => ({ applied }) });
    const result = await executor.run(['merge', 'other'], { cwd: '/repo', intent: 'mutate' });
    expect(result).toEqual(applied);
    expect(spawned, 'nothing ran again').toHaveLength(0);
    expect(typeof asked[0].gate?.issue).toBe('function');
    // A tier B plan (`review`) and a planned command (`runPlanned`, inside the queue) get no gate, and an
    // answer of what ran is a cancel there.
    expect(await executor.review(plan(['merge', 'other']))).toBe('cancel');
    expect(asked[1].gate).toBeUndefined();
    const planned = await executor.runPlanned('/repo', 'test', async () => ({ args: ['reset', '--hard'] }));
    expect(planned.cancelled).toBe(true);
    expect(asked[2].gate).toBeUndefined();
    expect(spawned).toHaveLength(0);
  });

  it('issues through the gate a ticket for exactly the plan, and one for Apply\'s plan only when it is the plan with the replay added', async () => {
    let gate;
    const { executor, spawned } = rig({ answer: (_plan, _executable, _signal, given) => { gate = given; return 'cancel'; } });
    await executor.run(['merge', '--no-edit', 'other'], { cwd: '/repo', intent: 'mutate' });
    const asked = oneStepPlan({ id: 'x', executable: 'git', argv: ['merge', '--no-edit', 'other'], cwd: '/repo', repository: { root: '/repo', label: 'repo' } });
    const ticket = gate.issue();
    expect(ticket.spawns.map((each) => each.argv)).toEqual([['merge', '--no-edit', 'other']]);
    expect((await executor.run(['merge', '--no-edit', 'other'], { cwd: '/repo', intent: 'mutate', review: { ticket, step: 0 } })).exitCode).toBe(0);
    const resolution = { preimage: { path: 'f.txt' }, resolution: { mode: '100644', oid: 'a'.repeat(40) } };
    const extended = applyPlanFor({ ...asked, steps: [{ ...asked.steps[0] }] }, 0, [resolution], new Map([['a'.repeat(40), new Uint8Array([1])]]),
      [{ executable: 'git', argv: ['commit', '--no-edit'], cwd: '/repo', network: false }]);
    expect(gate.issueApply(extended), 'built from another plan object: its steps are not the gate plan\'s').toBeNull();
    const added = { ...extended, steps: extended.steps.map((step, index) => (index === 1 ? { ...step, argv: ['push', 'origin'], stdin: undefined } : step)) };
    expect(gate.issueApply(added)).toBeNull();
    expect(spawned).toHaveLength(1);
  });
});
