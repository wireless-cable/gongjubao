import * as assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { api, skipBecause, trustFolder } from '../support/harness';
import { GitExecutor } from '../../../src/git/executor';
import { oneStepPlan, ticketFor, type Plan, type PlanStep, type ReviewActions } from '../../../src/core/review/plan';
import { createSandbox, removeSandbox, runInSandbox, type Sandbox } from '../../../src/review/sandbox';
import { applyAfterDryRun, dryRun, plainSteps, resumeDryRun, ticketedSteps, type DryRunRecord } from '../../../src/review/apply';

/**
 * Review mode: Apply after a dry run (design §4.4), against real git.
 *
 * Each case builds its own throwaway repository: `main` and `other`, which either merge cleanly
 * or conflict in `f.txt`. The plan is one `merge` step; the dry run runs it in a sandbox, Apply
 * re-runs it on the real repository. The cases: nothing moved in between (Apply ends as the dry
 * run did), the repository moved (Apply refuses, nothing runs), a conflict resolved in the dry
 * run (Apply replays it on the same conflict), a conflict that does not match (Apply stops and
 * replays nothing), and a real run that ends differently (a `post-merge` hook only the real run
 * runs: the R3 error, with the difference named).
 */
describe('review mode: Apply re-runs the plan, replays the dry run\'s resolution, and compares', function () {
  this.timeout(60_000);
  const env = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };
  const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...env } });
  let base = '';
  let git: GitExecutor;
  const sandboxes: Sandbox[] = [];
  let made = 0;

  /** A repository whose `other` branch conflicts with `main` in f.txt, or changes another file. */
  function repository(conflict: boolean): string {
    made += 1;
    const root = join(base, `repo${made}`);
    sh(base, 'init', '-q', '-b', 'main', root);
    writeFileSync(join(root, 'f.txt'), 'a\nb\nc\n');
    sh(root, 'add', '.');
    sh(root, 'commit', '-qm', 'base');
    sh(root, 'checkout', '-qb', 'other');
    if (conflict) writeFileSync(join(root, 'f.txt'), 'a\nB-T\nc\n');
    else writeFileSync(join(root, 'g.txt'), 'theirs\n');
    sh(root, 'add', '.');
    sh(root, 'commit', '-qm', 'theirs');
    sh(root, 'checkout', '-q', 'main');
    writeFileSync(join(root, 'f.txt'), 'a\nB-O\nc\n');
    sh(root, 'commit', '-qam', 'ours');
    return root;
  }

  const mergePlan = (root: string): Plan => oneStepPlan({
    id: `plan${made}`, executable: 'git', argv: ['merge', '--no-edit', 'other'], cwd: root, repository: { root, label: 'repo' },
  });
  const commitStep = (root: string): PlanStep => ({ executable: 'git', argv: ['commit', '--no-edit'], cwd: root, network: false });

  async function sandboxFor(root: string): Promise<Sandbox> {
    const sandbox = await sandboxIn(git, { root, gitDir: join(root, '.git'), trusted: true }, join(base, 'storage'), `p${made}`);
    sandboxes.push(sandbox);
    return sandbox;
  }

  /** A dry run of a conflicting merge, resolved in the sandbox as a person would, and concluded with a commit. */
  async function resolvedDryRun(root: string): Promise<{ sandbox: Sandbox; record: DryRunRecord }> {
    const sandbox = await sandboxFor(root);
    const plan = mergePlan(root);
    const steps = plainSteps(git, sandbox);
    const first = await dryRun(git, sandbox, steps, plan);
    assert.equal(first.kind, 'stopped', JSON.stringify(first));
    if (first.kind !== 'stopped') throw new Error('unreachable');
    assert.deepEqual(first.stopped.conflicts.map((each) => each.path), ['f.txt']);
    writeFileSync(join(sandbox.tree, 'f.txt'), 'a\nB-RESOLVED\nc\n');
    const added = await runInSandbox(git, sandbox, { argv: ['add', 'f.txt'], cwd: root, network: false });
    assert.ok(added.kind === 'ran' && added.result.exitCode === 0);
    const done = await resumeDryRun(git, sandbox, steps, first.stopped, [commitStep(root)]);
    assert.equal(done.kind, 'done', JSON.stringify(done));
    if (done.kind !== 'done') throw new Error('unreachable');
    return { sandbox, record: done.record };
  }

  before(async () => {
    base = mkdtempSync(join(tmpdir(), 'gongjubao-apply-'));
    git = (await api()).repositories.git as unknown as GitExecutor;
    await trustFolder(base);
  });

  after(async () => {
    for (const sandbox of sandboxes) await removeSandbox(sandbox);
    rmSync(base, { recursive: true, force: true });
  });

  /** A conflicting merge in `f.txt`, resolved in the dry run by `resolve` (run in the sandbox's tree), concluded and applied. */
  async function applyResolution(root: string, resolve: (tree: string) => void): Promise<{ sandbox: Sandbox; applied: Awaited<ReturnType<typeof applyAfterDryRun>> }> {
    const sandbox = await sandboxFor(root);
    const steps = plainSteps(git, sandbox);
    const first = await dryRun(git, sandbox, steps, mergePlan(root));
    if (first.kind !== 'stopped') throw new Error(JSON.stringify(first));
    resolve(sandbox.tree);
    const done = await resumeDryRun(git, sandbox, steps, first.stopped, [commitStep(root)]);
    if (done.kind !== 'done') throw new Error(JSON.stringify(done));
    return { sandbox, applied: await applyAfterDryRun(git, steps, done.record) };
  }

  /** @covers REQ-RVW-012 */
  describe('IT-RVW-012 — Apply checks that nothing moved, then re-runs the plan on its own ticket', () => {
    it('applies when nothing moved: the real merge ends as the dry run did, and the real repository was untouched until then', async () => {
      const root = repository(false);
      const sandbox = await sandboxFor(root);
      const steps = plainSteps(git, sandbox);
      const before = sh(root, 'rev-parse', 'HEAD').trim();
      const ran = await dryRun(git, sandbox, steps, mergePlan(root));
      assert.equal(ran.kind, 'done', JSON.stringify(ran));
      if (ran.kind !== 'done') return;
      assert.equal(sh(root, 'rev-parse', 'HEAD').trim(), before, 'the dry run did not move the real HEAD');
      const applied = await applyAfterDryRun(git, steps, ran.record);
      assert.equal(applied.kind, 'same', JSON.stringify(applied));
      assert.equal(sh(root, 'rev-parse', 'HEAD^{tree}').trim(), sh(sandbox.tree, 'rev-parse', 'HEAD^{tree}').trim());
      assert.equal(sh(root, 'rev-list', '--count', 'HEAD').trim(), '4', 'the real merge commit exists');
    });

    it('refuses when the repository moved since the dry run, and runs nothing', async () => {
      const root = repository(false);
      const sandbox = await sandboxFor(root);
      const steps = plainSteps(git, sandbox);
      const ran = await dryRun(git, sandbox, steps, mergePlan(root));
      if (ran.kind !== 'done') return assert.fail(JSON.stringify(ran));
      writeFileSync(join(root, 'f.txt'), 'edited after the dry run\n');
      const before = sh(root, 'rev-parse', 'HEAD').trim();
      const applied = await applyAfterDryRun(git, steps, ran.record);
      assert.equal(applied.kind, 'drifted', JSON.stringify(applied));
      if (applied.kind === 'drifted') assert.ok(applied.changes.some((change) => JSON.stringify(change.args).includes('f.txt')), JSON.stringify(applied.changes));
      assert.equal(sh(root, 'rev-parse', 'HEAD').trim(), before, 'nothing ran');
      assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false);
    });

    it('runs the dry run on the approved ticket re-rooted and Apply on the ticket itself; another ticket is refused', async () => {
      const root = repository(false);
      const sandbox = await sandboxFor(root);
      const plan = mergePlan(root);
      assert.equal(ticketedSteps(git, sandbox, ticketFor(plan, () => git.path)), null, 'the control: a ticket the executor did not issue gives no steps');
      const ticket = await git.review(plan);
      assert.notEqual(ticket, 'cancel');
      if (ticket === 'cancel') return;
      const steps = ticketedSteps(git, sandbox, ticket);
      assert.ok(steps);
      // The approved ticket itself does not run in the sandbox: the folder is not the approved one.
      const wrong = await runInSandbox(git, sandbox, { argv: plan.steps[0]?.argv ?? [], cwd: root, network: false }, { ticket, step: 0 });
      assert.ok(wrong.kind === 'ran' && wrong.result.exitCode === 128 && /folder differs/.test(wrong.result.stderr), JSON.stringify(wrong));
      const ran = await dryRun(git, sandbox, steps, plan);
      assert.equal(ran.kind, 'done', JSON.stringify(ran));
      if (ran.kind !== 'done') return;
      assert.equal(sh(sandbox.tree, 'rev-list', '--count', 'HEAD').trim(), '4', 'the merge ran in the sandbox');
      const applied = await applyAfterDryRun(git, steps, ran.record);
      assert.equal(applied.kind, 'same', JSON.stringify(applied));
      assert.equal(sh(root, 'rev-list', '--count', 'HEAD').trim(), '4', 'and then in the real repository');
    });

    it('does not hang on a FIFO where a tracked file was: the content read leaves it out, and is bounded', async () => {
      const root = repository(false);
      rmSync(join(root, 'f.txt'));
      execFileSync('mkfifo', [join(root, 'f.txt')]);
      // The control: git's own content read blocks on it.
      const blocked = spawnSync('git', ['hash-object', '--no-filters', '--stdin-paths'], { cwd: root, input: 'f.txt\n', timeout: 2_000, env: { ...process.env, ...env } });
      assert.equal(blocked.signal, 'SIGTERM', 'the control: hash-object blocks on the FIFO');
      const sandbox = await sandboxFor(root);
      const steps = plainSteps(git, sandbox);
      const ran = await dryRun(git, sandbox, steps, mergePlan(root));
      assert.equal(ran.kind, 'done', JSON.stringify(ran));
      if (ran.kind !== 'done') return;
      const applied = await applyAfterDryRun(git, steps, ran.record);
      // The real merge may refuse the FIFO ("unsupported file type"); what is held is that nothing hangs.
      assert.ok(['same', 'differs', 'failed'].includes(applied.kind), JSON.stringify(applied));
    });
  });

  /** @covers REQ-RVW-013 */
  describe('IT-RVW-013 — a real run that ends otherwise than the dry run is named', () => {
    it('reports a real run that ends otherwise than the dry run, with the difference named', async () => {
      const root = repository(false);
      // A hook the dry run never runs (hooks are off in the sandbox), and the real run does.
      writeFileSync(join(root, '.git', 'hooks', 'post-merge'), '#!/bin/sh\necho hooked > hooked.txt\n');
      chmodSync(join(root, '.git', 'hooks', 'post-merge'), 0o755);
      const sandbox = await sandboxFor(root);
      const steps = plainSteps(git, sandbox);
      const ran = await dryRun(git, sandbox, steps, mergePlan(root));
      if (ran.kind !== 'done') return assert.fail(JSON.stringify(ran));
      assert.equal(existsSync(join(sandbox.tree, 'hooked.txt')), false, 'the hook did not run in the dry run');
      const applied = await applyAfterDryRun(git, steps, ran.record);
      assert.equal(applied.kind, 'differs', JSON.stringify(applied));
      if (applied.kind === 'differs') {
        assert.deepEqual(applied.differences.map((each) => [each.what, each.name, each.dryRun === null]), [['file', 'hooked.txt', true]]);
      }
    });
  });

  /** @covers REQ-RVW-014 */
  describe('IT-RVW-014 — a resolution recorded in the dry run is replayed by Apply, and only on the same conflict', () => {
    it('replays the conflict resolved in the dry run when the real merge stops on the same one, and ends as the dry run did', async () => {
      const root = repository(true);
      const { sandbox, record } = await resolvedDryRun(root);
      assert.equal(existsSync(join(root, '.git', 'MERGE_HEAD')), false, 'the dry run started no merge in the real repository');
      const applied = await applyAfterDryRun(git, plainSteps(git, sandbox), record);
      assert.equal(applied.kind, 'same', JSON.stringify(applied));
      assert.equal(readFileSync(join(root, 'f.txt'), 'utf8'), 'a\nB-RESOLVED\nc\n');
      assert.equal(sh(root, 'status', '--porcelain').trim(), '', 'committed, nothing left unmerged');
      assert.equal(sh(root, 'rev-parse', 'HEAD^{tree}').trim(), sh(sandbox.tree, 'rev-parse', 'HEAD^{tree}').trim());
      assert.equal(sh(root, 'log', '-1', '--format=%P').trim().split(' ').length, 2, 'a merge commit');
    });

    it('replays nothing when the real merge stops on a conflict other than the one resolved, and names it', async () => {
      const root = repository(true);
      const { sandbox, record } = await resolvedDryRun(root);
      // As if the dry run had resolved another conflict in f.txt: its `ours` side differs.
      const resolved = record.resolved;
      assert.ok(resolved);
      const [first] = resolved.resolutions;
      assert.ok(first?.preimage.ours);
      const tampered: DryRunRecord = {
        ...record,
        resolved: { ...resolved, resolutions: [{ ...first, preimage: { ...first.preimage, ours: { ...first.preimage.ours, oid: '0'.repeat(40) } } }] },
      };
      const applied = await applyAfterDryRun(git, plainSteps(git, sandbox), tampered);
      assert.equal(applied.kind, 'conflicts-differ', JSON.stringify(applied));
      if (applied.kind === 'conflicts-differ') assert.deepEqual(applied.paths, ['f.txt']);
      assert.match(readFileSync(join(root, 'f.txt'), 'utf8'), /^<<<<<<< /m, 'the resolution was not written');
      assert.equal(sh(root, 'ls-files', '-u').trim().split('\n').length, 3, 'still unmerged');
      sh(root, 'merge', '--abort');
    });

    it('N7: replays a resolution by deletion, deleting the file from disk too', async () => {
      const root = repository(true);
      const { applied } = await applyResolution(root, (tree) => sh(tree, 'rm', '-q', '--', 'f.txt'));
      assert.equal(applied.kind, 'same', JSON.stringify(applied));
      assert.equal(existsSync(join(root, 'f.txt')), false, 'gone from the working tree');
      assert.equal(sh(root, 'ls-files', '--', 'f.txt').trim(), '', 'and from the index');
      assert.equal(sh(root, 'status', '--porcelain').trim(), '');
    });

    it('N7: replays a resolution made executable (100755) as an executable file', async () => {
      const root = repository(true);
      const { applied } = await applyResolution(root, (tree) => {
        writeFileSync(join(tree, 'f.txt'), 'a\nB-RESOLVED\nc\n');
        chmodSync(join(tree, 'f.txt'), 0o755);
        sh(tree, 'add', '--', 'f.txt');
      });
      assert.equal(applied.kind, 'same', JSON.stringify(applied));
      assert.equal(statSync(join(root, 'f.txt')).mode & 0o111, 0o111, 'executable on disk');
      assert.match(sh(root, 'ls-files', '-s', '--', 'f.txt'), /^100755 /);
      assert.equal(sh(root, 'status', '--porcelain').trim(), '', 'no mode change left behind');
    });

    it('N7: replays a file as git checks it out, with the line ends its attributes ask for', async () => {
      const root = repository(true);
      writeFileSync(join(root, '.gitattributes'), 'f.txt text eol=crlf\n');
      sh(root, 'add', '.gitattributes');
      sh(root, 'commit', '-qm', 'line ends');
      rmSync(join(root, 'f.txt'));
      sh(root, 'checkout', '-q', '--', 'f.txt');
      assert.equal(readFileSync(join(root, 'f.txt'), 'utf8'), 'a\r\nB-O\r\nc\r\n', 'the control');
      const { applied } = await applyResolution(root, (tree) => {
        writeFileSync(join(tree, 'f.txt'), 'a\r\nB-RESOLVED\r\nc\r\n');
        sh(tree, 'add', '--', 'f.txt');
      });
      assert.equal(applied.kind, 'same', JSON.stringify(applied));
      assert.equal(sh(root, 'show', 'HEAD:f.txt'), 'a\nB-RESOLVED\nc\n');
      assert.equal(readFileSync(join(root, 'f.txt'), 'utf8'), 'a\r\nB-RESOLVED\r\nc\r\n');
    });

    it('N7: replays a link whose target is not UTF-8 with its bytes', async function () {
      if (process.platform !== 'linux') skipBecause(this, 'the file system takes only names that are Unicode');
      const root = repository(true);
      const target = Buffer.from('m\xe9', 'latin1');
      const { applied } = await applyResolution(root, (tree) => {
        rmSync(join(tree, 'f.txt'));
        symlinkSync(target, join(tree, 'f.txt'));
        sh(tree, 'add', '--', 'f.txt');
      });
      assert.equal(applied.kind, 'same', JSON.stringify(applied));
      assert.deepEqual(readlinkSync(join(root, 'f.txt'), { encoding: 'buffer' }), target);
      assert.equal(sh(root, 'status', '--porcelain').trim(), '');
    });

    it('at review level some: one page for the plan, one for Apply\'s plan with the replay added, and no other (no page asked twice)', async () => {
      const root = repository(true);
      const pages: Plan[] = [];
      const reviewer: ReviewActions = { level: () => 'some', review: async (plan, executable) => { pages.push(plan); return ticketFor(plan, executable); } };
      const gated = new GitExecutor(git.path, undefined, () => true, reviewer, () => false);
      const plan = mergePlan(root);
      const ticket = await gated.review(plan);
      assert.notEqual(ticket, 'cancel');
      if (ticket === 'cancel') return;
      const sandbox = await sandboxIn(gated, { root, gitDir: join(root, '.git'), trusted: true }, join(base, 'storage'), `gated${made}`);
      sandboxes.push(sandbox);
      const steps = ticketedSteps(gated, sandbox, ticket);
      assert.ok(steps);
      const first = await dryRun(gated, sandbox, steps, plan);
      if (first.kind !== 'stopped') return assert.fail(JSON.stringify(first));
      // The person resolves in the copy by hand: their own commands, not ours.
      writeFileSync(join(sandbox.tree, 'f.txt'), 'a\nB-RESOLVED\nc\n');
      sh(sandbox.tree, 'add', '--', 'f.txt');
      const done = await resumeDryRun(gated, sandbox, steps, first.stopped, [commitStep(root)]);
      if (done.kind !== 'done') return assert.fail(JSON.stringify(done));
      assert.equal(pages.length, 1, 'the dry run, its continuation included, asked nothing more');
      const { applyPlan } = done.record;
      assert.deepEqual(applyPlan.afterDryRun, { from: 1, count: 3, files: [{ path: 'f.txt', effect: 'write', mode: '100644' }] });
      assert.deepEqual(applyPlan.steps.map((step) => step.argv.join(' ')), [
        'merge --no-edit other', 'hash-object -w --stdin', `update-index --cacheinfo 100644,${done.record.resolved?.resolutions[0]?.resolution && 'oid' in done.record.resolved.resolutions[0].resolution ? done.record.resolved.resolutions[0].resolution.oid : ''},f.txt`, 'commit --no-edit',
      ]);
      assert.ok(applyPlan.steps.every((step) => step.cwd === root), 'every added step runs in the real root');
      const applyTicket = await gated.review(applyPlan);
      if (applyTicket === 'cancel') return assert.fail('cancelled');
      const applySteps = ticketedSteps(gated, sandbox, applyTicket);
      assert.ok(applySteps);
      const applied = await applyAfterDryRun(gated, applySteps, done.record);
      assert.equal(applied.kind, 'same', JSON.stringify(applied));
      assert.equal(pages.length, 2, 'exactly two pages: the plan, then Apply\'s plan');
      assert.equal(pages[1], applyPlan);
      assert.equal(readFileSync(join(root, 'f.txt'), 'utf8'), 'a\nB-RESOLVED\nc\n');
      assert.equal(sh(root, 'status', '--porcelain').trim(), '');
      // The control: at some, a step that is not on a ticket opens a page of its own.
      await gated.run(['commit', '--allow-empty', '-m', 'control'], { cwd: root, intent: 'mutate' });
      assert.equal(pages.length, 3, 'the control: an unticketed write is reviewed');
    });

    it('T2: does not continue a rebase whose todo in the copy gained an exec line, and says why', async () => {
      const root = repository(true);
      const marker = join(base, `exec-ran-${made}`);
      const sandbox = await sandboxIn(git, { root, gitDir: join(root, '.git'), trusted: true }, join(base, 'storage'), `t2${made}`);
      sandboxes.push(sandbox);
      const steps = plainSteps(git, sandbox);
      const plan = oneStepPlan({ id: `rebase${made}`, executable: 'git', argv: ['rebase', 'other'], cwd: root, repository: { root, label: 'repo' } });
      const first = await dryRun(git, sandbox, steps, plan);
      if (first.kind !== 'stopped') return assert.fail(JSON.stringify(first));
      writeFileSync(join(sandbox.tree, 'f.txt'), 'a\nB-RESOLVED\nc\n');
      sh(sandbox.tree, 'add', '--', 'f.txt');
      writeFileSync(join(sandbox.tree, '.git', 'rebase-merge', 'git-rebase-todo'), `exec touch '${marker}'\n`, { flag: 'a' });
      const resumed = await resumeDryRun(git, sandbox, steps, first.stopped, [{ executable: 'git', argv: ['rebase', '--continue'], cwd: root, network: false }]);
      assert.equal(resumed.kind, 'refused', JSON.stringify(resumed));
      if (resumed.kind === 'refused') assert.deepEqual(resumed.reason.args[0], [`exec touch '${marker}'`]);
      assert.equal(existsSync(marker), false, 'the command did not run');
      // The control: git itself runs the added line on continue.
      const control = spawnSync('git', ['rebase', '--continue'], { cwd: sandbox.tree, env: { ...process.env, ...env, GIT_EDITOR: 'true' }, encoding: 'utf8' });
      assert.ok(existsSync(marker), `the control: rebase --continue runs the exec line (${control.stderr})`);
    });

    it('does not continue a rebase whose todo in the copy cannot be read', async () => {
      const root = repository(true);
      const sandbox = await sandboxFor(root);
      const steps = plainSteps(git, sandbox);
      const plan = oneStepPlan({ id: `rebase${made}`, executable: 'git', argv: ['rebase', 'other'], cwd: root, repository: { root, label: 'repo' } });
      const first = await dryRun(git, sandbox, steps, plan);
      if (first.kind !== 'stopped') return assert.fail(JSON.stringify(first));
      writeFileSync(join(sandbox.tree, 'f.txt'), 'a\nB-RESOLVED\nc\n');
      sh(sandbox.tree, 'add', '--', 'f.txt');
      const todo = join(sandbox.tree, '.git', 'rebase-merge', 'git-rebase-todo');
      rmSync(todo);
      mkdirSync(todo);
      const resumed = await resumeDryRun(git, sandbox, steps, first.stopped, [{ executable: 'git', argv: ['rebase', '--continue'], cwd: root, network: false }]);
      assert.equal(resumed.kind, 'refused', JSON.stringify(resumed));
      if (resumed.kind === 'refused') assert.match(resumed.reason.message, /not a regular file/);
    });
  });
});

/** createSandbox, with its storage named to the executor first (NF1: the setup exemption runs only there). */
function sandboxIn(executor: GitExecutor, ...rest: Parameters<typeof createSandbox> extends [unknown, ...infer R] ? R : never): ReturnType<typeof createSandbox> {
  executor.sandboxStorage(rest[1]);
  return createSandbox(executor, ...rest);
}
