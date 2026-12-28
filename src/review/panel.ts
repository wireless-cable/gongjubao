/**
 * Review mode's host: the page that shows a plan and answers the executors' gate.
 *
 * The plan stays here; the page gets `PlanView` (text) and answers with the plan id and this
 * load's nonce. One decision per plan (`nextState`); closing the tab is Cancel, as the rebase
 * editor's is, and so is the operation's own cancel (its abort signal) while the page is open. On
 * Continue the repository's fingerprint is taken again: if something moved while the page was open,
 * the page says what and waits for Continue once more, rather than running a plan made for a
 * different state.
 *
 * A plan id already on a page is refused (each plan is shown once); a page that reloads (VS Code
 * re-creates a hidden webview's document) gets the view again with a fresh decision nonce, so an
 * answer from the load before is refused.
 */

import * as vscode from 'vscode';
import { isAbsolute, join, relative } from 'node:path';
import { read } from '../settings';
import { localise } from '../l10n';
import { message } from '../core/l10n/message';
import { createNonce, webviewDocument, scriptPayload, inlineScript } from '../core/log/csp';
import { dryRunAllowed, ticketFor, type Plan, type PlanStep, type ReviewActions, type ReviewAnswer, type ReviewGate, type Ticket, type Touches } from '../core/review/plan';
import { isFromReviewPage, linkLabel, nextState, type PlanState, type ReviewLabels, type RunStepView, type ToReviewPage } from '../core/review/protocol';
import { planView, visible } from '../core/review/view';
import { linkAddress } from '../core/review/describe';
import { displayWords, pasteLine } from '../core/review/quote';
import { reviewLevelOf, type ReviewLevel } from '../core/review/scope';
import {
  addSeen, CONTENT_READ, FINGERPRINT_READS, OPERATION_PATHS_READ, contentPaths, drift, fingerprintOf, parseStatus, readPart, stdinPaths, type Fingerprint, type Seen,
} from '../core/review/fingerprint';
import type { GitExecutor, RunResult } from '../git/executor';
import { DryRun, tail } from './dry-run';
import { operationFile } from '../repository/filesystem';
import { regularFiles } from './apply';
import { copyCommands } from '../notify/copy-command';
import { safeWindow } from '../notify/messages';
import { pageFile } from '../page-files';

export const REVIEW_SETTING = 'reviewMode';

export class ReviewPanel implements ReviewActions {
  /** The plans on a page now, by id. */
  private readonly open = new Set<string>();

  constructor(
    private readonly context: vscode.ExtensionContext,
    /** For the fingerprint's reads; read intent, so they never come back here. */
    private readonly git: () => GitExecutor | undefined,
    private readonly output: { warn(text: string): void },
  ) {}

  /** REQ-RVW-024: opens a file the plan names beside the page (a rewrite's: its commit's change); set once the diff provider exists. */
  openFileDiff: ((root: string, path: string, change: Touches['change']) => Promise<void>) | undefined;

  /** Machine scope: a repository's own settings cannot change it. */
  level(): ReviewLevel {
    return reviewLevelOf(read<unknown>(REVIEW_SETTING));
  }

  review(plan: Plan, executable: (step: PlanStep) => string, signal?: AbortSignal, gate?: ReviewGate, seen: Seen = new Map()): Promise<ReviewAnswer> {
    if (this.open.has(plan.id)) {
      this.output.warn(`Review page: refused plan ${plan.id}, which is already on a page.`);
      return Promise.resolve('cancel');
    }
    return new Promise((resolve) => {
      // The document's script nonce stays; the decision nonce changes with each load of the page.
      const scriptNonce = createNonce();
      let nonce = createNonce();
      let loads = 0;
      // A dry run needs the executor's gate (a command asked about before its repository's queue)
      // and a plan that reaches no remote (`dryRunAllowed`).
      const sandbox = gate !== undefined;
      const dryRun = dryRunAllowed(plan, sandbox);
      let session: DryRun | undefined;
      /** What Apply ran, once it ran: closing the page then hands this back, never a cancel. */
      let applied: RunResult | null = null;
      let state: PlanState = 'awaiting';
      const first = this.fingerprint(plan.repository.root);
      let before: Fingerprint | null | undefined;
      const links = plan.description.links;
      const base = planView(plan, nonce, localise, {
        executableFor: executable,
        batch: (index, of) => message('Repository {0} of {1}', index, of),
        followup: (when, then) => (then === 'asks' ? message('If {0}, you are asked what to do.', when) : message('If {0}, it stops there and nothing else runs.', when)),
        links: links.map((link) => linkLabel(link, localise, {
          gitDoc: (command) => message('git {0} (git documentation)', command),
          ourDoc: message('GongJuBao documentation'),
          diff: message('Diff'),
          file: (path) => message('Open {0}', path),
          patch: message('The patch'),
          ref: (name) => message('{0} in the Log', name),
        })),
        dryRun: sandbox,
      });
      let current = base;
      /** Set once the page has said the repository could not be read again; the next Continue runs. */
      let unchecked = false;
      /** REQ-CMT-095: the ticket Resume ran the hooks on; Continue hands the same one back for the commit. */
      let hooksTicket: Ticket | null = null;
      /** REQ-CMT-095: the message file's text as the page showed it after the hooks; Continue commits only that. */
      let shownMessage: string | null = null;

      const panel = vscode.window.createWebviewPanel('gongjubao.review', vscode.l10n.t('Review: {0}', base.title), vscode.ViewColumn.Active,
        { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.context.extensionUri, 'out')] });
      // Only once a page exists, so that a throw above leaves no id behind to refuse the plan forever.
      this.open.add(plan.id);
      let disposed = false;
      const finish = (answer: ReviewAnswer) => {
        resolve(answer);
        if (!disposed) panel.dispose();
      };
      const aborted = () => {
        if (state !== 'awaiting') return;
        state = 'cancelled';
        finish('cancel');
      };
      signal?.addEventListener('abort', aborted, { once: true });
      // Closing the tab is Cancel whatever the state allows (not a decision, so not `nextState`).
      panel.onDidDispose(() => {
        disposed = true;
        this.open.delete(plan.id);
        signal?.removeEventListener('abort', aborted);
        // Closed while Apply runs on your repository, the page's answer is what
        // Apply ran, delivered when it ends (the decision below), never a cancel now. Once that answer
        // is given (`done`), the session's phase stays `applying`, and the copy goes as on any close.
        if (session?.state === 'applying' && state !== 'done') return;
        void session?.dispose().catch((error: unknown) => this.output.warn(`Could not remove the dry run's copy: ${String(error)}`));
        if (applied) resolve({ applied });
        else if (state === 'awaiting' || state === 'dryRunning') {
          state = 'cancelled';
          resolve('cancel');
        }
      });
      /**
       * The page goes busy on a decision and leaves it on the next view, so a decision
       * that is refused, or that fails, is answered with the view as it stands.
       */
      const answer = () => {
        if (disposed) return;
        if (session) session.again();
        else if (state === 'awaiting') void panel.webview.postMessage({ kind: 'plan', view: current } satisfies ToReviewPage);
      };
      const handle = async (raw: unknown) => {
        if (!isFromReviewPage(raw)) {
          this.output.warn(`Review page: refused a message this build did not write (${raw === null ? 'null' : typeof raw}).`);
          return;
        }
        if (raw.kind === 'ready') {
          // A page loaded again during a dry run gets the dry run's view, not the plan's.
          if (++loads > 1 && session) {
            nonce = createNonce();
            session.again();
          } else if (loads > 1 && state === 'awaiting') {
            nonce = createNonce();
            current = { ...current, nonce };
            void panel.webview.postMessage({ kind: 'plan', view: current } satisfies ToReviewPage);
          }
          return;
        }
        if (raw.planId !== plan.id) return;
        if (raw.kind === 'copy') {
          const step = [...plan.steps, ...(plan.recovery ?? [])][raw.step];
          // A display-only step offers no Copy; a message asking for one anyway copies nothing.
          if (step && step.displayOnly !== true) await copyCommands(pasteLine([[executable(step), ...step.argv]]));
          return;
        }
        if (raw.kind === 'openFile') {
          // REQ-RVW-024: the file's change against HEAD, as Compare with Latest shows it, beside the page so it stays in view.
          const path = plan.touches.files[raw.index];
          if (path !== undefined) await this.openFileDiff?.(plan.repository.root, isAbsolute(path) ? relative(plan.repository.root, path) : path, plan.touches.change);
          return;
        }
        if (raw.kind === 'openLink') {
          const link = links[raw.index];
          const address = link ? linkAddress(link, `v${String(this.context.extension.packageJSON.version)}`) : null;
          if (address) await vscode.env.openExternal(vscode.Uri.parse(address));
          return;
        }
        if (raw.kind === 'theCopy') return session?.theCopy(raw.action);
        if (raw.kind === 'file') {
          // Git integrity's 1: a page from an earlier load cannot open, diff or mark a path.
          if (raw.nonce !== nonce) {
            this.output.warn('Review page: refused a file action with another load\'s nonce.');
            return;
          }
          return session?.file(raw.list, raw.index, raw.action);
        }
        if (raw.kind === 'tool') {
          if (raw.tool === 'console') await vscode.commands.executeCommand('gongjubao.showConsole');
          else await session?.copyDebug();
          return;
        }
        if (raw.nonce !== nonce) {
          this.output.warn('Review page: refused a decision with another load\'s nonce.');
          return answer();
        }
        if (state === 'dryRunning' && session) {
          const phase = session.state;
          // Once Apply ran, whatever ends the page hands back what it ran, never a cancel.
          const end = (answer: ReviewAnswer) => {
            state = 'done';
            finish(applied && answer === 'cancel' ? { applied } : answer);
          };
          if (raw.decision === 'cancel' && phase !== 'applying') return end('cancel');
          if (raw.decision === 'resume' && phase === 'stopped') return session.resume();
          if (raw.decision === 'close' && (phase === 'differs' || phase === 'conflictsDiffer' || phase === 'applyFailed')) return end('cancel');
          if (raw.decision === 'continue' && phase === 'done') {
            const answer = await session.apply();
            const ran = 'finish' in answer ? answer.finish : answer.stay;
            if (ran) {
              applied = ran;
              // The feature is answered when Apply ends, whatever the outcome, so its
              // progress ends there; a result page stays open on its own, and Close only closes it.
              resolve({ applied: ran });
            }
            // Closed while Apply ran: deliver its answer now, and only then remove the copy.
            if (disposed) {
              const outcome = ['differs', 'conflictsDiffer', 'applyFailed'].includes(session.state) ? session.outcome : null;
              void session.dispose().catch((error: unknown) => this.output.warn(`Could not remove the dry run's copy: ${String(error)}`));
              // Git integrity's 4: the page that would have said so is gone; a notification says it instead.
              if (outcome) void this.tell(outcome);
              return end(applied ? { applied } : 'cancel');
            }
            if ('finish' in answer) end({ applied: answer.finish });
            return;
          }
          if (raw.decision === 'again' && phase === 'drifted') {
            // The plan for review again, read against the repository as it is now.
            const old = session;
            if (old.drifted) addSeen(seen, ...old.drifted);
            session = undefined;
            state = 'awaiting';
            void old.dispose().catch((error: unknown) => this.output.warn(`Could not remove the dry run's copy: ${String(error)}`));
            // The old load's nonce is void before anything is awaited.
            nonce = createNonce();
            before = await this.fingerprint(plan.repository.root);
            current = { ...base, nonce, notes: [vscode.l10n.t('Your repository changed since the dry run. Check the steps again, then Continue or Dry Run.')] };
            void panel.webview.postMessage({ kind: 'plan', view: current } satisfies ToReviewPage);
            return;
          }
          this.output.warn(`Review page: refused "${raw.decision}" while the dry run is ${phase}.`);
          return answer();
        }
        const next = nextState(state, raw.decision, dryRun, current.gate?.state ?? null);
        if (next === 'dryRunning' && gate) {
          // The session first: a throw here (no git) leaves the plan awaiting, and `answer` re-posts it.
          session = new DryRun(git(), plan, executable, gate, this.context.globalStorageUri.fsPath,
            (view) => void panel.webview.postMessage({ kind: 'dryRun', view } satisfies ToReviewPage), () => nonce,
            String(this.context.extension.packageJSON.version),
            (text) => void panel.webview.postMessage({ kind: 'status', planId: plan.id, text } satisfies ToReviewPage));
          state = next;
          await session.start();
          return;
        }
        if (next === null || next === 'dryRunning') {
          this.output.warn(`Review page: refused "${raw.decision}" while ${state}.`);
          return answer();
        }
        if (next === 'cancelled') {
          state = next;
          finish('cancel');
          return;
        }
        // Resume: the hooks are running from here on, before anything is awaited, so a second Resume is refused
        // (`nextState`) and does not run them again; set back to pending if the repository moved first.
        const resuming = raw.decision === 'runHooks';
        const gateState = (to: 'pending' | 'running') => { if (resuming && current.gate) current = { ...current, gate: { ...current.gate, state: to } }; };
        gateState('running');
        // Continue, and Resume: run only on the repository the page described.
        before ??= await first;
        const after = await this.fingerprint(plan.repository.root);
        // A Cancel that arrived during the check won: it already answered and closed the page.
        if (state !== 'awaiting') return;
        // Neither is there for a folder that is no repository, which has nothing to compare.
        if ((before || after) && (!before || !after || before.unreadable || after.unreadable) && !unchecked) {
          // A read that failed, now or when the page opened, is not "nothing moved".
          unchecked = true;
          // From here on, the content is compared with the first read of it that git gave.
          before = before?.unreadable && after ? { ...before, contents: after.contents, unreadable: after.unreadable } : before ?? after;
          gateState('pending');
          current = { ...current, notes: [vscode.l10n.t('Could not check whether the repository changed while this page was open. Check it yourself, then Continue.')] };
          void panel.webview.postMessage({ kind: 'plan', view: current } satisfies ToReviewPage);
          return;
        }
        // The page has said that the content could not be read, and Continue must not wait for that for ever. The rest still counts.
        const moved = before && after ? drift(...readPart(before, after), plan) : [];
        if (before && after && moved.length > 0) {
          addSeen(seen, ...readPart(before, after), plan);
          before = after;
          gateState('pending');
          const notes = [vscode.l10n.t('The repository changed while this page was open. Check the steps again, then Continue.'), ...moved.map((each) => visible(localise(each)))];
          current = { ...current, notes };
          void panel.webview.postMessage({ kind: 'plan', view: current } satisfies ToReviewPage);
          return;
        }
        if (resuming) {
          if (plan.hookGate && current.gate && gate) before = await runHooks(plan.hookGate, current.gate.names, after);
          return;
        }
        // The message file is git's, outside the fingerprint: Continue commits it only as the page showed it.
        if (plan.hookGate && current.gate?.state === 'passed') {
          const now = await plan.hookGate.message();
          if (state !== 'awaiting') return;
          if (now !== shownMessage) {
            shownMessage = now;
            current = {
              ...current, notes: [vscode.l10n.t('The commit message changed after the hooks ran. Check it again, then Continue.')],
              gate: { ...current.gate, message: now === null ? null : visible(now) },
            };
            post();
            return;
          }
        }
        state = next;
        finish(hooksTicket ?? ticketFor(plan, executable));
      };
      panel.webview.onDidReceiveMessage((raw: unknown) => handle(raw).catch((error: unknown) => {
        this.output.warn(`Review page: ${String(error)}`);
        answer();
      }));
      const git = (): GitExecutor => {
        const executor = this.git();
        if (!executor) throw new Error('no git');
        return executor;
      };
      const post = () => { if (!disposed) void panel.webview.postMessage({ kind: 'plan', view: current } satisfies ToReviewPage); };
      /**
       * REQ-CMT-095: Resume. The hooks, on the plan's own ticket (each step once and in order), in
       * git's order; the first that fails ends it, the rest skipped. Then the fingerprint again: what the hooks
       * changed is listed, and it becomes what Continue checks against. Returns that fingerprint.
       */
      const runHooks = async (hookGate: NonNullable<Plan['hookGate']>, names: readonly string[], start: Fingerprint | null): Promise<Fingerprint | null> => {
        // The executor's own ticket for this plan (`ReviewGate.issue`): the hooks' spawns are claimed on it, and
        // Continue hands it back for the commit, the next step.
        const ticket = (gate as ReviewGate).issue();
        hooksTicket = ticket;
        const steps = plan.steps.slice(0, hookGate.count);
        const runs: RunStepView[] = steps.map((each, index) => ({
          title: names[index] ?? null, words: displayWords(executable(each), [...each.argv]), state: 'waiting', detail: null, output: null,
        }));
        const show = (gateState: 'running' | 'passed' | 'failed', changed: readonly string[] = [], text: string | null = null) => {
          current = { ...current, notes: [], gate: { state: gateState, names, hooks: [...runs], changed, message: text === null ? null : visible(text) } };
          post();
        };
        show('running');
        let failed = false;
        try {
          await hookGate.prepare();
          for (const [index, each] of steps.entries()) {
            if (failed) {
              runs[index] = { ...(runs[index] as RunStepView), state: 'skipped' };
              continue;
            }
            runs[index] = { ...(runs[index] as RunStepView), state: 'running' };
            show('running');
            let output = '';
            const ran = await git().run([...each.argv], {
              cwd: each.cwd, intent: 'mutate', ...(each.env ? { env: { ...each.env } } : {}), review: { ticket, step: index },
              onStdout: (chunk) => (output += chunk), onStderr: (chunk) => (output += chunk),
            });
            failed = ran.exitCode !== 0 || ran.cancelled;
            runs[index] = {
              ...(runs[index] as RunStepView), state: failed ? 'failed' : 'done',
              detail: localise(message('{0} s · exit {1}', (ran.durationMs / 1000).toFixed(1), ran.exitCode)), output: tail(output, 40),
            };
          }
        } catch (error) {
          // A throw (git's message file not writable, a full temporary folder) is a failed run, not a page stuck in
          // `running` that refuses both Continue and Cancel (hooksfix): the step it reached shows the error.
          const at = Math.max(0, runs.findIndex((each) => each.state === 'running' || each.state === 'waiting'));
          runs.forEach((each, index) => {
            if (index === at) runs[index] = { ...each, state: 'failed', output: error instanceof Error ? error.message : String(error) };
            else if (index > at) runs[index] = { ...each, state: 'skipped' };
          });
          hookGate.settled(false);
          show('failed');
          return start;
        }
        hookGate.settled(!failed);
        const after = await this.fingerprint(plan.repository.root);
        if (start && after) addSeen(seen, ...readPart(start, after), plan);
        const changed = start && after ? drift(start, after, plan).map((each) => visible(localise(each))) : [];
        shownMessage = failed ? null : await hookGate.message();
        show(failed ? 'failed' : 'passed', changed, shownMessage);
        return after;
      };

      const file = (name: string) => pageFile(this.context.extensionUri, name);
      const status = localise(message('{0} {0,choice,1#step|2#steps} · {1}', plan.steps.length, plan.repository.label));
      panel.webview.html = webviewDocument({ cspSource: panel.webview.cspSource, nonce: scriptNonce, title: base.title, style: file('review.css') },
        `<script type="application/json" id="review-data">${scriptPayload({ view: base, labels: { ...labels(), status } })}</script>
${inlineScript(scriptNonce, file('review.js'))}`);
      if (signal?.aborted) aborted();
    });
  }

  /** Apply's outcome, when its page was closed while it ran, with the Git console one click away. */
  private async tell(outcome: string): Promise<void> {
    const show = vscode.l10n.t('Show Git Console');
    if (await safeWindow.showWarningMessage(outcome, show) === show) await vscode.commands.executeCommand('gongjubao.showConsole');
  }

  /**
   * HEAD, the refs, the index, the status, the operation's files and the changed files' content,
   * or null when the folder is not a repository (a clone's parent) or a read fails.
   */
  private async fingerprint(root: string): Promise<Fingerprint | null> {
    const git = this.git();
    if (!git) return null;
    const [head, refs, index, status, paths] = await Promise.all([
      ...Object.values(FINGERPRINT_READS).map((args) => git.textOrNull(args, { cwd: root })),
      git.textOrNull(OPERATION_PATHS_READ, { cwd: root }),
    ]);
    if (refs == null || index == null || status == null || paths == null) return null;
    const operation = paths.split('\n').filter(Boolean).map((path) => operationFile(isAbsolute(path) ? path : join(root, path)));
    const changed = await regularFiles(root, contentPaths(parseStatus(status)));
    const contents = changed.length === 0 ? '' : await git.textOrNull(CONTENT_READ, { cwd: root, stdin: stdinPaths(changed) });
    return fingerprintOf({ head: head ?? '', refs, index, status, operation, contents: contents ?? '', unreadable: contents === null });
  }
}

/** The page's words, localised here: the page holds no English. */
function labels(): Omit<ReviewLabels, 'status'> {
  return {
    toolbar: vscode.l10n.t('Review {0}'),
    dryRun: vscode.l10n.t('Dry Run'), dryRunTitle: vscode.l10n.t('Run the steps on a copy of the repository first; nothing here changes'),
    cancel: vscode.l10n.t('Cancel'), cancelTitle: vscode.l10n.t('Do nothing and close (Escape)'),
    continue: vscode.l10n.t('Continue'), continueTitle: vscode.l10n.t('Run the steps on the repository (Ctrl+Enter)'),
    repository: vscode.l10n.t('Repository'), remote: vscode.l10n.t('Remote'), files: vscode.l10n.t('Files'), moreFiles: vscode.l10n.t('and {0} more'),
    fileCount: vscode.l10n.t('{0} files'), openDiff: vscode.l10n.t('Open Diff of {0}'),
    refs: vscode.l10n.t('References'), hooks: vscode.l10n.t('Hooks that run'), outside: vscode.l10n.t('Outside the repository'),
    help: vscode.l10n.t('Help'), steps: vscode.l10n.t('Steps'), step: vscode.l10n.t('Step {0}'), network: vscode.l10n.t('Reaches the remote'),
    tolerated: vscode.l10n.t('May fail harmlessly'),
    copyStep: vscode.l10n.t('Copy the command of step {0} as shown, with secrets masked'),
    input: vscode.l10n.t('The input git reads: {0} bytes, sha256 {1}'),
    truncated: vscode.l10n.t('Only the first {0} characters are shown.'),
    environment: vscode.l10n.t('With'), recovery: vscode.l10n.t('If a step fails, GongJuBao runs'),
    expected: vscode.l10n.t('Expected result'),
    generic: vscode.l10n.t('This command has no description of its own yet, so the result is not described: the command above is exactly what runs.'),
    apply: vscode.l10n.t('Apply'), applyTitle: vscode.l10n.t('Run the same steps on your repository (Ctrl+Enter)'),
    resume: vscode.l10n.t('Continue the Dry Run'), resumeTitle: vscode.l10n.t('The conflict is resolved and staged in the copy: record the resolution and go on (Ctrl+Enter)'),
    close: vscode.l10n.t('Close'), closeTitle: vscode.l10n.t('Close this page (Escape)'),
    stopTitle: vscode.l10n.t('Apply nothing, remove the copy and close (Escape)'),
    openWindow: vscode.l10n.t('Open the Copy in a New Window'), reveal: vscode.l10n.t('Reveal the Copy in the File Manager'), copyPath: vscode.l10n.t('Copy Its Path'),
    theCopy: vscode.l10n.t('The copy'), open: vscode.l10n.t('Open'), diff: vscode.l10n.t('Diff with Your Repository'),
    changed: vscode.l10n.t('What the dry run changed'), conflicts: vscode.l10n.t('Conflicts in the copy'),
    alsoRuns: vscode.l10n.t('Apply will also run'), differs: vscode.l10n.t('What differs'), debug: vscode.l10n.t('Debug information'),
    copyDebug: vscode.l10n.t('Copy Debug Information'), console: vscode.l10n.t('Show Git Console'), output: vscode.l10n.t('Git\'s output'),
    resolved: vscode.l10n.t('Mark as Resolved'), diffDryRun: vscode.l10n.t('Diff with the Dry Run'),
    again: vscode.l10n.t('Review Again'), againTitle: vscode.l10n.t('Show the steps for your repository as it is now (Ctrl+Enter)'),
    applyWait: vscode.l10n.t('Apply is offered when the dry run has finished'),
    working: vscode.l10n.t('Working…'),
    workingTitle: vscode.l10n.t('Wait for the current action to finish'),
    applyRuns: vscode.l10n.t('Apply is running on your repository and cannot be stopped'),
    runHooks: vscode.l10n.t('Resume'),
    runHooksTitle: vscode.l10n.t('Run the hooks now; then choose Continue or Cancel (Ctrl+Enter)'),
    gateHeading: vscode.l10n.t('Hooks before the commit'),
    gatePending: vscode.l10n.t('These hooks run before the commit is made: {0}. Resume runs them; nothing is committed until you then choose Continue.'),
    gatePassed: vscode.l10n.t('The hooks passed. Continue makes the commit; Cancel leaves it unmade.'),
    gateFailed: vscode.l10n.t('A hook failed, so the commit cannot be made. Fix what it reports, then commit again.'),
    gateChanged: vscode.l10n.t('What the hooks changed'),
    gateMessage: vscode.l10n.t('The commit message as the hooks left it'),
    gateBlocked: vscode.l10n.t('A hook failed: the commit cannot continue'),
    gateWaits: vscode.l10n.t('Resume runs the hooks first'),
    states: {
      waiting: vscode.l10n.t('Waiting'), running: vscode.l10n.t('Running'), done: vscode.l10n.t('Done'), failed: vscode.l10n.t('Failed'),
      conflict: vscode.l10n.t('Conflict'), skipped: vscode.l10n.t('Skipped'), refused: vscode.l10n.t('Refused'),
    },
  };
}
