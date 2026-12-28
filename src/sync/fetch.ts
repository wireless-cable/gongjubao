import * as vscode from 'vscode';
import { readOnlyRefusal } from '../core/git/invocation';
import {
  fetchArgs, shouldAutoFetch, autoFetchSkipReason, autoFetchIntervalSeconds,
  fetchRemoteFor, AUTO_FETCH_DEADLINE_MS,
} from '../core/sync/fetch';
import { autoFetchSwitchedOff } from '../core/renamed-settings';
import { progressLines, gitReason } from '../core/git/delimited';
import { abortOn } from '../git/operations';
import { leftovers, read } from '../settings';
import { eachBounded, syncJobs } from '../core/workspace/pool';
import type { Repository, RepositoryManager } from '../repository/manager';
import { gitProgress, safeWindow } from '../notify/messages';
import { EXEMPT } from '../core/review/scope';

// The timer's fetches are never cancelled as a whole: each has its own deadline.
const NEVER = new AbortController().signal;

/**
 * Fetching, and the timer that does it unasked (REQ-SYN-001, REQ-SYN-002, REQ-SYN-003).
 *
 * Every fetch runs with progress and is cancellable, because a fetch is the first thing in
 * this extension that waits on a network and the first that can hang. `GIT_TERMINAL_PROMPT=0`
 * is already in the environment, so a repository that needs credentials fails quickly
 * instead of blocking on a prompt nobody can see — which is what REQ-SYN-002 means by an
 * automatic fetch that must not ask for credentials.
 */
export class Fetcher implements vscode.Disposable {
  private timer: NodeJS.Timeout | undefined;
  /** Repositories a periodic fetch has already reported a skip for, so it says it once. */
  private readonly reported = new Set<string>();
  /** The read-only repositories that a fetch of several left out, each said once in a window. */
  private readonly skipSaid = new Set<string>();
  /** A repository fetched successfully — what the status bar's "Last fetch" reads (REQ-EDT-011). */
  private readonly fetched = new vscode.EventEmitter<void>();
  readonly onDidFetch = this.fetched.event;

  constructor(
    private readonly repositories: RepositoryManager,
    private readonly output: vscode.LogOutputChannel,
  ) {}

  /** REQ-SYN-002: the interval in seconds, `null` when auto-fetch is off (0; or the old `autoFetch.enabled: false`). */
  private interval(): number | null {
    if (autoFetchSwitchedOff(leftovers('autoFetch.enabled'))) return null;
    return autoFetchIntervalSeconds(read<number>('autoFetch.intervalSeconds'));
  }

  /**
   * REQ-SYN-001: fetch, with progress and cancellation.
   *
   * `withProgress` on the notification location, because a fetch is long enough to wonder
   * about and the status bar cannot be cancelled.
   */
  async fetch(options: { all?: boolean; repository?: Repository; quiet?: boolean; deadlineMs?: number } = {}): Promise<boolean> {
    const targets = options.repository ? [options.repository] : this.repositories.all;
    if (targets.length === 0) return false;

    const title = options.all ? 'Fetching all remotes' : 'Fetching';
    const run = async (progress: vscode.Progress<{ message?: string }>, token: vscode.CancellationToken) => {
      const signal = abortOn(token);

      let ok = true;
      let cancelled = false;
      // REQ-SYN-013: up to `parallelSyncJobs` repositories at once, each one's remotes in turn; the ones sharing
      // refs (worktrees of one repository, a submodule and its superproject: `Repository.store`) one after another.
      // Once cancelled, the ones not started are not fetched, as the loop's `return` did.
      await eachBounded(targets, syncJobs(read<number>('parallelSyncJobs')), signal, async (repository) => {
        // For one repository, git's refusal says it. Among several, the others are fetched and this one is named once.
        if (targets.length > 1 && vscode.workspace.isTrusted && !this.repositories.git.trusts(repository.root)) {
          this.output.info(`Fetch skipped ${repository.identity.label}: it is read-only.`);
          if (!this.skipSaid.has(repository.root)) {
            this.skipSaid.add(repository.root);
            void safeWindow.showInformationMessage(vscode.l10n.t('{0} was not fetched. {1}.', repository.identity.label, readOnlyRefusal(repository.root)));
          }
          return;
        }
        const remotes = await this.repositories.git.remoteNames(repository.root);
        if (remotes.length === 0) return;

        progress.report({ message: repository.identity.label });
        // Fetch All Remotes is one `fetch --end-of-options <remote>` per remote, not `fetch --all`:
        // on git's sequential path (`fetch.parallel` 1, the default) `--all` re-spawns `fetch <name>`
        // without the terminator, so a remote named `--upload-pack=<path>` in the config ran
        // `<path>`. `remoteNames` is `git remote`: real
        // remotes only, never a `remotes.<group>` that would expand the same way.
        const chosen = options.all ? remotes : [fetchRemoteFor(repository.state.upstream, remotes) as string];
        for (const remote of chosen) {
          const result = await this.repositories.git.run(fetchArgs({ remote }), {
            cwd: repository.root,
            intent: 'mutate',
            // The timer's fetch (`quiet`) runs unattended; a fetch the user started is not in the reviewed set anyway.
            ...(options.quiet === true ? { review: EXEMPT.autoFetch } : {}),
            signal,
            // Git writes fetch progress to stderr, which is where the counters live.
            onStderr: progressLines((line) => progress.report({ message: `${repository.identity.label}: ${line}` })),
          });

          if (result.cancelled) { cancelled = true; return; }
          if (result.exitCode === 0) this.fetched.fire();
          if (result.exitCode !== 0) {
            ok = false;
            // REQ-GIT-025: git's own words, not a paraphrase.
            if (!options.quiet) {
              void safeWindow.showErrorMessage(
                vscode.l10n.t('Could not fetch {0}: {1}.', repository.identity.label, gitReason(result)),
              );
            } else {
              this.output.warn(`Auto-fetch failed for ${repository.identity.label}: ${result.stderr.trim()}`);
            }
          }
        }
      }, () => undefined, (repository) => repository.store);
      if (cancelled || signal.aborted) return false;
      // The timer's fetch refreshes the views without their bars too.
      await this.repositories.rescan({ quiet: options.quiet === true });
      return ok;
    };

    if (options.quiet) {
      // An automatic fetch shows no progress at all (progress shows only for work the
      // user started): not a notification, and not the status bar's window progress either. A failure
      // still reaches the output channel, and the status bar's "Last fetch" (REQ-EDT-011) says when it last worked.
      //
      // No button, so a deadline instead: cancelled through the same signal a user's
      // Cancel uses, which kills git's whole process group and frees the repository's queue.
      const deadline = new vscode.CancellationTokenSource();
      const timer = setTimeout(() => deadline.cancel(), options.deadlineMs ?? AUTO_FETCH_DEADLINE_MS);
      timer.unref?.();
      try {
        const ok = await run({ report: () => undefined }, deadline.token);
        if (deadline.token.isCancellationRequested) {
          this.output.warn(`Auto-fetch cancelled after ${Math.round((options.deadlineMs ?? AUTO_FETCH_DEADLINE_MS) / 1000)}s without finishing.`);
        }
        return ok;
      } finally {
        clearTimeout(timer);
        deadline.dispose();
      }
    }

    return gitProgress(
      { title, cancellable: true },
      run,
    );
  }

  /** REQ-SYN-002: the periodic fetch, off unless asked for. */
  start(): void {
    this.stop();
    const seconds = this.interval();
    if (seconds === null) return;
    this.output.info(`Auto-fetch every ${seconds}s.`);
    this.timer = setInterval(() => void this.tick(), seconds * 1000);
    // Never hold the host open on our account.
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Whether a period is still running, so the next one does not queue behind it. */
  private ticking = false;

  /** One period. Public so a test can drive it without waiting for a clock. */
  async tick(deadlineMs = AUTO_FETCH_DEADLINE_MS): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.tickOnce(deadlineMs);
    } finally {
      this.ticking = false;
    }
  }

  private async tickOnce(deadlineMs: number): Promise<void> {
    // REQ-SYN-013: up to `parallelSyncJobs` repositories at once, each under its own deadline, the ones sharing refs in turn.
    await eachBounded(this.repositories.all, syncJobs(read<number>('parallelSyncJobs')), NEVER, async (repository) => {
      const context = {
        enabled: this.interval() !== null,
        trusted: this.repositories.git.trusts(repository.root),
        hasRemote: (await this.repositories.git.remoteNames(repository.root)).length > 0,
      };

      if (!shouldAutoFetch(context)) {
        const reason = autoFetchSkipReason(context);
        // Said once per repository, not every period for ever.
        if (reason && !this.reported.has(repository.root)) {
          this.reported.add(repository.root);
          this.output.info(`Auto-fetch skipped for ${repository.identity.label}: ${reason}.`);
        }
        return;
      }

      this.reported.delete(repository.root);
      await this.fetch({ repository, quiet: true, deadlineMs });
    }, () => undefined, (repository) => repository.store);
  }

  dispose(): void {
    this.stop();
    this.fetched.dispose();
  }
}
