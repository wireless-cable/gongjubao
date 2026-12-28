/**
 * Review mode: the dry run and its Apply behind the review page (design §4.3, §4.4;
 * mockups docs/design/mockups/review-running.html and review-result.html).
 *
 * The page's host hands this the plan and the executor's gate (`ReviewGate`); this builds the copy,
 * runs the plan there on the approved ticket re-rooted (`ticketedSteps`), lets the person
 * resolve a conflict in the copy and go on, and on Apply runs the plan, or Apply's plan with the
 * replay added, on the real repository and compares. Every state is a `DryRunView`, text
 * only, each string through `visible`; the host posts it to the page.
 */

import * as vscode from 'vscode';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { GitExecutor, RunResult } from '../git/executor';
import { localise } from '../l10n';
import { message, type Message } from '../core/l10n/message';
import type { Fingerprint } from '../core/review/fingerprint';
import type { Plan, PlanStep, ReviewGate } from '../core/review/plan';
import type { DifferencePart, DryRunView, RunStepView } from '../core/review/protocol';
import { visible, visibleOnOneLine } from '../core/review/view';
import { displayWords } from '../core/review/quote';
import { changedFilesOf, differenceLines, differenceMessage, differenceSentence, replayablePath } from '../core/review/apply';
import { subcommandOf } from '../core/review/describe';
import { isContinuation, sizeSummary } from '../core/review/sandbox';
import { conflictsIn, createSandbox, gitInCopy, readCopy, removeSandbox, sizeOf, type Sandbox } from './sandbox';
import { markerSizeAt } from '../conflicts/marker-size';
import { conflictBlocksIn } from '../core/conflicts/markers';
import { diskText } from '../diff/local-files';
import { applyAfterDryRun, dryRun, resumeDryRun, ticketedSteps, type DryRunRecord, type DryRunResult, type Steps, type StoppedDryRun } from './apply';

/**
 * A localised sentence whose git data was marked with NUL on both sides (no path, ref or id holds
 * one), as words and data, each through `visible`.
 */
function sentenceParts(text: string): DifferencePart[] {
  return text.split('\0').flatMap((piece, index) => (piece === '' ? [] : [{ text: visible(piece), data: index % 2 === 1 }]));
}

/** What Apply leaves for the host: the result to hand the feature now, or the page stays open. */
export type ApplyAnswer = { readonly finish: RunResult } | { readonly stay: RunResult | null };

/** The step that concludes a stopped operation in the copy, by the stopped step's subcommand. */
function continuation(step: PlanStep | undefined, root: string): PlanStep[] {
  const command = step ? subcommandOf(step.argv) : null;
  if (command === 'merge') return [{ executable: 'git', argv: ['commit', '--no-edit'], cwd: root, network: false }];
  if (command === 'rebase' || command === 'cherry-pick' || command === 'revert' || command === 'am') {
    return [{ executable: 'git', argv: [command, '--continue'], cwd: root, network: false }];
  }
  return [];
}

/** Git's last `count` lines of output, for a step's box; null for none. */
export const tail = (text: string, count = 12): string | null => {
  const lines = text.trimEnd().split('\n').filter((line) => line.trim() !== '');
  return lines.length === 0 ? null : visible(lines.slice(-count).join('\n'));
};

export class DryRun {
  private sandbox: Sandbox | undefined;
  private steps: Steps | undefined;
  private stopped: StoppedDryRun | undefined;
  private record: DryRunRecord | undefined;
  /** The repository when the dry run began, as Apply then found it, and the plan for which the page named the changes between the two. */
  drifted: readonly [Fingerprint, Fingerprint, Plan] | undefined;
  /** Set when the person opened the copy in a window or the file manager: it is kept, and swept a day later. */
  private kept = false;
  private phase: DryRunView['phase'] = 'running';
  private banner: string[] = [];
  private tone: DryRunView['tone'] = 'info';
  private files: { status: string; path: string }[] = [];
  /** The conflicted paths the person marked as resolved in the copy (staged there). */
  private resolved = new Set<string>();
  private differences: { parts: DifferencePart[]; diff: boolean; path: string | null }[] = [];
  /** The last step Apply ran on your repository: what the feature gets if Apply then throws. */
  private lastReal: RunResult | null = null;
  /** Stops a run in the copy on Cancel, before the copy is removed. */
  private readonly abort = new AbortController();
  /** What runs now (the dry run, its continuation, Apply), awaited before the copy is removed. */
  private busy: Promise<unknown> = Promise.resolve();
  private debug: string | null = null;
  private applying = false;
  private readonly runs: RunStepView[];
  private readonly started = Date.now();

  constructor(
    private readonly git: GitExecutor,
    private readonly plan: Plan,
    private readonly executable: (step: PlanStep) => string,
    private readonly gate: ReviewGate,
    private readonly storage: string,
    private readonly post: (view: DryRunView) => void,
    private readonly nonce: () => string,
    /** The extension's version, for the debug block. */
    private readonly version: string,
    /** A line for the page's status while a long phase runs (the copy). */
    private readonly status: (text: string) => void = () => undefined,
  ) {
    this.runs = plan.steps.map((step) => this.stepView(step, 'waiting'));
  }

  get state(): DryRunView['phase'] { return this.phase; }

  /** The view again, for a page that loaded again. */
  again(): void { this.show(); }

  private stepView(step: PlanStep, state: RunStepView['state'], detail: string | null = null, output: string | null = null): RunStepView {
    return {
      title: step.title ? visible(localise(step.title)) : this.plan.steps.length === 1 ? visible(localise(this.plan.description.title)) : null,
      words: displayWords(this.executable(step), [...step.argv]), state, detail, output,
    };
  }

  private show(): void {
    const title = visible(localise(this.plan.description.title));
    const applyPlan = this.record?.applyPlan;
    const added = applyPlan?.afterDryRun;
    const effect = (each: { path: string; effect: 'remove' | 'write' | 'link'; mode?: string }) => visible(localise(each.effect === 'remove'
      ? message('Remove {0} from your working tree', each.path)
      : each.effect === 'link' ? message('Make {0} a symbolic link, as resolved in the dry run', each.path)
        : message('Write {0} as resolved in the dry run (mode {1})', each.path, each.mode ?? '')));
    const status = {
      running: localise(message('Dry run: step {0} of {1}', Math.min(this.runs.filter((run) => run.state !== 'waiting').length + 1, this.runs.length), this.runs.length)),
      done: localise(message('Dry run finished: {0} of {1} steps', this.runs.filter((run) => run.state === 'done' || run.state === 'skipped').length, this.runs.length)),
      stopped: localise(message('Dry run waiting at step {0} of {1}: {2} {2,choice,1#conflict|2#conflicts}', (this.stopped?.step ?? 0) + 1, this.runs.length, this.stopped?.conflicts.length ?? 0)),
      refused: localise(message('Dry run not continued')),
      failed: localise(message('Dry run failed')),
      applying: localise(message('Applying on your repository')),
      differs: localise(message('Applied, result differs')),
      drifted: localise(message('Your repository changed since the dry run')),
      conflictsDiffer: localise(message('Applied up to a different conflict')),
      applyFailed: localise(message('Apply stopped')),
    }[this.phase];
    this.post({
      planId: this.plan.id,
      nonce: this.nonce(),
      phase: this.phase,
      title: this.applying || ['differs', 'conflictsDiffer', 'applyFailed', 'drifted'].includes(this.phase)
        ? visible(localise(message('Apply: {0}', title))) : visible(localise(message('Dry run: {0}', title))),
      status,
      tone: this.tone,
      banner: this.banner,
      copy: this.sandbox ? visible(this.sandbox.tree) : null,
      isolation: localise(message('Only the dry run\'s own steps are kept off the network. Commands you run yourself in the opened copy are not: a terminal, git clone or git submodule add can reach it from there.')),
      steps: this.runs,
      files: this.phase === 'done' ? this.files.map((each) => ({ status: visible(each.status), path: visibleOnOneLine(each.path) })) : [],
      conflicts: this.phase === 'stopped' ? (this.stopped?.conflicts ?? []).map((each) => ({ path: visibleOnOneLine(each.path), resolved: this.resolved.has(each.path) })) : [],
      alsoRuns: added && applyPlan && this.phase === 'done' ? {
        steps: applyPlan.steps.slice(added.from, added.from + added.count).map((step) => displayWords(this.executable(step), [...step.argv])),
        files: added.files.map(effect),
      } : null,
      differences: this.differences.map((each) => ({ parts: each.parts, diff: each.diff })),
      debug: this.debug,
      can: {
        apply: this.phase === 'done',
        resume: this.phase === 'stopped',
        close: this.phase === 'differs' || this.phase === 'conflictsDiffer' || this.phase === 'applyFailed',
        again: this.phase === 'drifted',
      },
    });
  }

  /** Steps that report each run on the page as it ends. */
  private tracked(inner: Steps): Steps {
    return {
      ...inner,
      sandbox: async (plan, index) => {
        this.runs[index] = { ...(this.runs[index] as RunStepView), state: 'running', detail: null, output: null };
        this.show();
        const step = plan.steps[index] as PlanStep;
        const ran = await inner.sandbox(plan, index).catch((error: unknown) => {
          this.runs[index] = this.stepView(step, 'refused');
          throw error;
        });
        if (ran === 'skipped') this.runs[index] = this.stepView(step, 'skipped', localise(message('Skipped: it reaches the remote, which a dry run never does')));
        else if (ran === 'refused') this.runs[index] = this.stepView(step, 'refused', localise(message('Refused: it would act outside the copy')));
        else this.runs[index] = this.stepView(step, ran.exitCode === 0 ? 'done' : 'failed', localise(message('{0} s · exit {1}', (ran.durationMs / 1000).toFixed(1), ran.exitCode)), tail(ran.stderr));
        return ran;
      },
    };
  }

  /** Run `work` as what the session is busy with; a throw is the page's failure, never an unhandled one. */
  private async guarded<T>(work: () => Promise<T>, fallback: T): Promise<T> {
    const running = work();
    this.busy = running.catch(() => undefined);
    try {
      return await running;
    } catch (error) {
      const reason = (error as { reason?: Message }).reason;
      this.fail([reason ? localise(reason) : localise(message('The dry run stopped: {0}', (error as Error).message))]);
      return fallback;
    }
  }

  /** Build the copy and run the plan in it. */
  start(): Promise<void> {
    return this.guarded(() => this.run(), undefined);
  }

  private async run(): Promise<void> {
    const root = this.plan.repository.root;
    this.banner = [localise(message('Copying the repository; your repository, its branches and your files are not touched.'))];
    this.show();
    try {
      const gitDir = (await this.git.textOrNull(['rev-parse', '--absolute-git-dir'], { cwd: root }))?.trim();
      if (!gitDir) throw new Error(localise(message('{0} is not the top of a repository.', root)));
      const source = { root, gitDir, trusted: this.git.trusts(root) };
      const size = await sizeOf(this.git, source);
      const id = this.plan.id.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) || 'plan';
      let said = 0;
      // At most once a second, and the last file always: a live region read out on every file is noise.
      const copying = (copied: number, of: number) => {
        if (copied < of && Date.now() - said < 1000) return;
        said = Date.now();
        this.status(localise(message('Copying the repository: {0} of {1} {1,choice,1#file|2#files}', copied, of)));
      };
      this.sandbox = await createSandbox(this.git, source, this.storage, `${id}${Date.now().toString(36)}`, this.abort.signal, copying);
      this.banner = [
        localise(message('Running on a copy of the repository.')),
        localise(message('Your repository, its branches and your files are not touched.')),
        localise(sizeSummary(size)),
      ].map(visible);
      const steps = ticketedSteps(this.git, this.sandbox, this.gate.issue(), this.abort.signal);
      if (!steps) throw new Error(localise(message('A step runs outside the repository, so it cannot run in a copy.')));
      this.steps = this.tracked(steps);
      await this.settle(await dryRun(this.git, this.sandbox, this.steps, this.plan));
    } catch (error) {
      // A refusal carries its own sentence; said alone, and localised.
      const reason = (error as { reason?: Message }).reason;
      this.fail([reason ? localise(reason) : localise(message('No dry run: {0}', (error as Error).message))]);
    }
  }

  /**
   * Mark as Resolved: stage a conflicted path in the copy, `git add -- <path>`
   * on the dry run's continuation ticket. The path is the host's, by index; a file that still has
   * conflict markers is not staged, and the page says so.
   */
  markResolved(index: number): Promise<void> {
    return this.guarded(async () => {
      const { sandbox, steps, stopped } = this;
      const path = stopped?.conflicts[index]?.path;
      if (!sandbox || !steps || !path || this.phase !== 'stopped') return;
      // A path git would read as pathspec magic (`:` first), or one outside the tree: not staged from here.
      if (!replayablePath(path) || !isContinuation({ argv: ['add', '--', path] })) {
        this.note(localise(message('{0} can\'t be marked from here; stage it in the copy by hand.', path)));
        return;
      }
      const text = await diskText(sandbox.tree, path);
      // A marker line at the file's conflict-marker-size, or a block at a width written in the file,
      // which the attribute does not always name.
      const size = await markerSizeAt(gitInCopy(this.git, sandbox), sandbox.tree, path);
      if (conflictBlocksIn(text) > 0 || new RegExp(`^(<{${size}}|>{${size}})( |$)`, 'm').test(text)) {
        this.note(localise(message('{0} still has conflict markers: open it in the copy, keep what belongs, save, then Mark as Resolved.', path)));
        return;
      }
      const ran = await steps.sandboxExtra({ executable: 'git', argv: ['add', '--', path], cwd: this.plan.repository.root, network: false });
      if (ran === 'skipped' || ran === 'refused' || ran.exitCode !== 0) {
        this.note(localise(message('{0} could not be marked as resolved in the copy.', path)));
        return;
      }
      this.resolved.add(path);
      this.show();
    }, undefined);
  }

  /** A line under the banner's headline, for what the person must do next. */
  private note(text: string): void {
    this.banner = [this.banner[0] ?? '', visible(text), ...this.banner.slice(1).filter((line) => line !== visible(text))].slice(0, 4);
    this.show();
  }

  /** The person resolved the conflict in the copy: record it and go on. */
  resume(): Promise<void> {
    return this.guarded(async () => {
      const { sandbox, steps, stopped } = this;
      if (!sandbox || !steps || !stopped || this.phase !== 'stopped') return;
      // A conflict still open: say which, and stay (not "stopped" silently).
      const open = await conflictsIn(this.git, sandbox);
      if (open.length > 0) {
        this.note(localise(message('{0} still has a conflict: resolve it, then Continue the Dry Run.', open[0]?.path ?? '')));
        return;
      }
      this.phase = 'running';
      this.tone = 'info';
      this.runs[stopped.step] = { ...(this.runs[stopped.step] as RunStepView), state: 'done', detail: localise(message('Conflict resolved in the copy')) };
      this.show();
      await this.settle(await resumeDryRun(this.git, sandbox, steps, stopped, continuation(this.plan.steps[stopped.step], this.plan.repository.root)));
    }, undefined);
  }

  private fail(banner: string[]): void {
    this.phase = 'failed';
    this.tone = 'stop';
    this.banner = banner.map(visible);
    this.show();
  }

  private async settle(result: DryRunResult): Promise<void> {
    if (result.kind === 'stopped') {
      this.stopped = result.stopped;
      const at = result.stopped.step;
      this.runs[at] = { ...(this.runs[at] as RunStepView), state: 'conflict' };
      this.phase = 'stopped';
      this.tone = 'stop';
      this.resolved.clear();
      this.banner = [
        localise(message('Step {0} stopped with a conflict in {1}. The steps after it have not run.', at + 1, result.stopped.conflicts.map((each) => each.path))),
        localise(message('Open each file in the copy, keep what belongs and save it, then Mark as Resolved; when none is left, Continue the Dry Run. Your resolution is recorded, and Apply replays it on your repository, so you resolve each conflict once.')),
      ].map(visible);
    } else if (result.kind === 'refused') {
      this.phase = 'refused';
      this.tone = 'stop';
      this.banner = [visible(localise(result.reason))];
    } else if (result.kind === 'failed') {
      this.fail([result.result === 'refused'
        ? localise(message('Step {0} cannot run in the copy: it would act outside it. Apply is not offered.', result.step + 1))
        : localise(message('Step {0} failed in the copy (exit {1}). Apply is not offered; your repository is unchanged.', result.step + 1, result.result.exitCode))]);
      return;
    } else {
      this.record = result.record;
      this.files = await this.changedFiles();
      this.phase = 'done';
      this.tone = 'ok';
      const hooks = this.plan.touches.hooks;
      this.banner = [
        localise(message('All steps ran in the copy. Apply runs the same steps on your repository.')),
        ...(hooks.length > 0 ? [localise(message('Hooks did not run in the copy; on Apply they do: {0}.', [...hooks]))] : []),
        ...(result.record.resolved ? [localise(message('Your resolution is replayed on Apply where your repository stops on the same conflict.'))] : []),
      ].map(visible);
    }
    this.show();
  }

  /** What the dry run changed in the copy against your HEAD then. */
  private async changedFiles(): Promise<{ status: string; path: string }[]> {
    const { sandbox, record } = this;
    if (!sandbox || !record?.fingerprint.head) return [];
    const staged = await readCopy(this.git, sandbox, ['diff', '--cached', '--no-renames', '--name-status', '-z', record.fingerprint.head, '--']);
    return changedFilesOf(staged, record.outcome);
  }

  /**
   * Apply: Apply's plan on its ticket (the plan's own, or one with the replay added), the
   * drift check first, the outcome compared after.
   */
  async apply(): Promise<ApplyAnswer> {
    // A throw after Apply ran steps on your repository still hands the feature what ran, never a cancel.
    return (await this.guarded<ApplyAnswer | null>(() => this.applyNow(), null)) ?? { stay: this.lastReal };
  }

  /** The result's first sentence, for a notification when the page was closed while Apply ran. */
  get outcome(): string { return this.banner[0] ?? ''; }

  private async applyNow(): Promise<ApplyAnswer> {
    const { record, sandbox } = this;
    if (!record || !sandbox || this.phase !== 'done') return { stay: null };
    const ticket = record.resolved ? this.gate.issueApply(record.applyPlan) : this.gate.issue();
    const inner = ticket ? ticketedSteps(this.git, sandbox, ticket) : null;
    if (!inner) {
      this.fail([localise(message('Apply could not be prepared for this plan.'))]);
      return { stay: null };
    }
    this.applying = true;
    this.phase = 'applying';
    this.tone = 'info';
    this.banner = [localise(message('Running the steps on your repository.'))];
    this.show();
    const result = await applyAfterDryRun(this.git, { ...inner, real: async (...args) => (this.lastReal = await inner.real(...args)) }, record);
    switch (result.kind) {
      case 'same':
        return { finish: result.last };
      case 'untrusted':
        this.fail([localise(message('Apply is not offered in an untrusted workspace.'))]);
        return { stay: null };
      case 'drifted':
        this.phase = 'drifted';
        this.drifted = [record.fingerprint, result.now, record.applyPlan];
        this.tone = 'stop';
        this.banner = [
          localise(message('Your repository changed since the dry run, so Apply ran nothing:')), ...result.changes.map(localise),
          localise(message('Review Again shows the steps for your repository as it is now; or Cancel.')),
        ].map(visible);
        this.show();
        return { stay: null };
      case 'conflicts-differ':
        this.phase = 'conflictsDiffer';
        this.tone = 'stop';
        // Said from what happened: a real run that stopped on other conflicts, or one that did not stop at all.
        this.banner = (result.result.exitCode === 0
          ? [localise(message('Step {0} ran through on your repository, without the conflict the dry run stopped on; nothing was replayed.', result.step + 1)),
            localise(message('Apply stopped there: the steps after it did not run. Check your repository before you go on.'))]
          : [localise(result.message), localise(message('Your repository is stopped at step {0} with the conflicts git left; nothing was replayed.', result.step + 1))]).map(visible);
        this.debug = this.debugText([localise(result.message)]);
        this.show();
        return { stay: result.result };
      case 'failed':
        this.phase = 'applyFailed';
        this.tone = 'stop';
        this.banner = [localise(result.step === 0 && result.result.notStarted
          ? message('Apply ran nothing: the files or the repository changed, or it was cancelled.')
          : message('Apply stopped at step {0} (exit {1}). Nothing was undone.', result.step + 1, result.result.exitCode))].map(visible);
        this.debug = this.debugText([result.result.stderr.trim()]);
        this.show();
        return { stay: result.result };
      case 'differs': {
        this.phase = 'differs';
        this.tone = 'stop';
        const lines = differenceLines(result.differences).map(localise);
        const hooks = await this.hooks();
        this.banner = [
          localise(differenceMessage(result.differences)),
          ...(hooks.length > 0 ? [localise(message('Hooks ran on Apply and not in the dry run: {0}.', hooks))] : []),
        ].map(visible);
        this.differences = result.differences.map((each) => {
          const path = each.what === 'file' && each.name && replayablePath(each.name) ? each.name : null;
          const both = path !== null && existsSync(join(sandbox.tree, ...path.split('/'))) && existsSync(join(this.plan.repository.root, ...path.split('/')));
          return { parts: sentenceParts(localise(differenceSentence(each, (data) => `\0${data}\0`))), diff: both, path };
        });
        this.debug = this.debugText(lines);
        this.show();
        return { stay: result.last };
      }
    }
  }

  /** The hooks your repository runs (executable, not a `.sample`): the likely cause of a difference. */
  private async hooks(): Promise<string[]> {
    const root = this.plan.repository.root;
    const where = (await this.git.textOrNull(['rev-parse', '--git-path', 'hooks'], { cwd: root }))?.trim();
    if (!where) return [];
    const dir = isAbsolute(where) ? where : join(root, where);
    try {
      return readdirSync(dir).filter((name) => !name.endsWith('.sample') && (statSync(join(dir, name)).mode & 0o111) !== 0).sort();
    } catch {
      return [];
    }
  }

  private debugText(lines: readonly string[]): string {
    return visible([
      `GongJuBao ${this.version} · VS Code ${vscode.version} · ${process.platform} ${process.arch}`,
      `repository  ${this.plan.repository.root}`,
      `dry run     ${this.sandbox?.tree ?? '-'}`,
      `started     ${new Date(this.started).toISOString()}`,
      ...this.plan.steps.map((step, index) => `step ${index + 1}      ${displayWords(this.executable(step), [...step.argv]).join(' ')}   ${this.runs[index]?.detail ?? ''}`),
      ...lines,
    ].join('\n'));
  }

  /** The copy, opened in a new window or the file manager (then kept), or its path copied. */
  async theCopy(action: 'window' | 'reveal' | 'path'): Promise<void> {
    if (!this.sandbox) return;
    const uri = vscode.Uri.file(this.sandbox.tree);
    if (action === 'path') await vscode.env.clipboard.writeText(this.sandbox.tree);
    else {
      this.kept = true;
      if (action === 'window') await vscode.commands.executeCommand('vscode.openFolder', uri, { forceNewWindow: true });
      else await vscode.commands.executeCommand('revealFileInOS', uri);
    }
  }

  /**
   * A file the page lists, by index: opened in the copy, diffed with yours (what the dry run
   * changed, or a difference after Apply), or marked as resolved (a conflict).
   */
  async file(list: 'files' | 'conflicts' | 'differences', index: number, action: 'open' | 'diff' | 'resolve'): Promise<void> {
    if (!this.sandbox) return;
    if (list === 'conflicts' && action === 'resolve') return this.markResolved(index);
    const path = list === 'files' ? this.files[index]?.path : list === 'conflicts' ? this.stopped?.conflicts[index]?.path : this.differences[index]?.path;
    if (!path || !replayablePath(path) || action === 'resolve') return;
    const copy = vscode.Uri.file(join(this.sandbox.tree, ...path.split('/')));
    if (action === 'open' || list === 'conflicts') await vscode.commands.executeCommand('vscode.open', copy);
    else await vscode.commands.executeCommand('vscode.diff', copy, vscode.Uri.file(join(this.plan.repository.root, ...path.split('/'))),
      vscode.l10n.t('{0} (dry run ↔ yours)', path));
  }

  async copyDebug(): Promise<void> {
    if (this.debug) await vscode.env.clipboard.writeText(this.debug);
  }

  /**
   * Stop what runs in the copy, wait for it, then remove the copy, unless the person opened it:
   * then it is swept a day later. Apply on your repository is not stopped: the host waits for it.
   */
  async dispose(): Promise<void> {
    if (this.phase !== 'applying') this.abort.abort();
    await this.busy;
    if (this.sandbox && !this.kept) await removeSandbox(this.sandbox);
  }
}
