import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, reset, git, root, quiesce } from '../support/harness';
import { ticketFor, type Plan, type PlanStep } from '../../../src/core/review/plan';

/**
 * IT-GIT-022 — a path list too long for one command line, staged in batches.
 *
 * @covers REQ-GIT-022
 *
 * On a git without `--pathspec-from-file` (2.24 here, set as the view's known version, since this
 * machine's git is newer) the paths go in several `git add` batches. A batch git refuses stops the
 * rest: before, the view showed the error and staged the later batches anyway, so a stage the user
 * was told failed had half happened. Every outcome is read from the index (`diff --cached`).
 */
describe('IT-GIT-022 — a path list too long for one command line, staged in batches', function () {
  this.timeout(120_000);

  const COUNT = 1200;
  const name = (i: number) => `many/file-${String(i).padStart(4, '0')}-with-a-name-long-enough-to-need-batches.txt`;

  beforeEach(async () => {
    await reset();
    mkdirSync(join(root(), 'many'), { recursive: true });
    for (let i = 0; i < COUNT; i++) writeFileSync(join(root(), name(i)), `${i}\n`);
    await quiesce((await api()).repositories);
  });
  afterEach(async () => {
    git('reset', '-q');
    await reset();
  });

  const staged = () => git('diff', '--cached', '--name-only').split('\n').filter(Boolean);
  /** The view's own stage, as the Stage command calls it, with workspace paths. */
  const stage = async (paths: string[]) => ((await api()).changes as unknown as { stage(paths: readonly string[]): Promise<void> }).stage(paths);
  const asOldGit = async () => {
    const { changes, repositories } = await api();
    // Keyed by the git and the repository (a change of git.path must not reuse it).
    (changes as unknown as { versions: Map<string, unknown> }).versions.set(`${repositories.git.path}\0${root()}`, { major: 2, minor: 24, patch: 0 });
  };

  it('stages every path in batches on an old git (the control)', async () => {
    await asOldGit();
    await stage(Array.from({ length: COUNT }, (_, i) => name(i)));
    assert.equal(staged().length, COUNT);
  });

  it('says how many it staged and where it stopped when a later batch is refused (review follow-up 4)', async () => {
    await asOldGit();
    const paths = Array.from({ length: COUNT }, (_, i) => name(i));
    paths.splice(700, 0, 'many/not-there.txt'); // in the second batch of ~460
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = window.showErrorMessage;
    const errors: string[] = [];
    window.showErrorMessage = async (text: string) => { errors.push(text); return undefined; };
    try {
      await stage(paths);
    } finally {
      window.showErrorMessage = saved;
    }
    const done = staged().length;
    assert.ok(done > 0 && done < 700, `the first batch only (saw ${done})`);
    assert.equal(errors.length, 1, JSON.stringify(errors));
    assert.match(errors[0] ?? '', new RegExp(`^Staged ${done} of ${COUNT + 1} files; stopped at many/file-\\d{4}-`), JSON.stringify(errors));
  });

  it('Cancel on the review page of the second batch keeps the first, stages no more, and says so as information', async () => {
    await asOldGit();
    // The executor's reviewer swapped for one at level all that approves the first page and
    // cancels the rest (a test seam, as IT-RVW-007's).
    const executor = (await api()).repositories.git as unknown as { reviewer: unknown };
    const real = executor.reviewer;
    let pages = 0;
    executor.reviewer = {
      level: () => 'all',
      // Only the stage's pages are counted: a read the view makes meanwhile is let through.
      review: async (plan: Plan, executable: (step: PlanStep) => string) =>
        (plan.steps[0]?.argv[0] !== 'add' || ++pages === 1 ? ticketFor(plan, executable) : 'cancel'),
    };
    const window = vscode.window as unknown as Record<string, unknown>;
    const saved = { warn: window.showWarningMessage, info: window.showInformationMessage, error: window.showErrorMessage };
    const errors: string[] = [];
    const infos: string[] = [];
    Object.assign(window, {
      showErrorMessage: async (text: string) => { errors.push(text); return undefined; },
      showWarningMessage: async (text: string) => { errors.push(text); return undefined; },
      showInformationMessage: async (text: string) => { infos.push(text); return undefined; },
    });
    try {
      await stage(Array.from({ length: COUNT }, (_, i) => name(i)));
    } finally {
      executor.reviewer = real;
      Object.assign(window, { showWarningMessage: saved.warn, showInformationMessage: saved.info, showErrorMessage: saved.error });
    }
    const done = staged().length;
    assert.equal(pages, 2, 'one page per batch, and none after the cancelled one');
    assert.ok(done > 0 && done < COUNT, `the first batch only (saw ${done})`);
    assert.deepEqual(errors, [], 'a cancel is not an error');
    assert.deepEqual(infos, [`Staged ${done} of ${COUNT} files; the rest was cancelled.`]);
  });

  it('stops at the first batch git refuses, and stages nothing after it', async () => {
    await asOldGit();
    // A path git cannot add (it does not exist) in the first batch: `add` refuses that batch whole.
    await stage(['many/not-there.txt', ...Array.from({ length: COUNT }, (_, i) => name(i))]);
    assert.deepEqual(staged(), [], `nothing after the refused batch is staged (saw ${staged().length})`);
  });
});
