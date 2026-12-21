import * as vscode from 'vscode';
import type { ConflictNote } from '../core/conflicts/framing';
import {
  discoverYielding, hidesRepositories, resolveAt, placementOf, type DiscoveredRepository, type Placement,
} from '../core/repository/discovery';
import { ceilingOffer } from '../core/repository/ceiling';
import { activeRepositories, reconcile, setEnabled, addManual, discoveryExcludes, type Registry } from '../core/repository/registry';
import { composeState, shouldPublish, UNKNOWN_STATE, type RepositoryState } from '../core/repository/state';
import { parseStatus, conflictedEntries } from '../core/repository/status';
import { AM_MARKER, detectOperation, OPERATION_MARKERS, REFTABLE_MARKER_REFS, sequencerKind } from '../core/repository/operation';
import { watchPatterns, invalidatesWorkingTree, remotesInConfig, movesRefs } from '../core/repository/watch';
import { remoteUrlsInConfig } from '../core/history/branch-link';
import { debounce, REFRESH_DEBOUNCE, type Debounced } from '../core/repository/debounce';
import { STATUS_ARGS } from '../core/git/invocation';
import { oneAtATime } from '../core/repository/serial';
import { nodeFileSystem, realPathOrSelf, storeOf } from './filesystem';
import { RegistryStore } from './registry-store';
import { ExpectedChanges } from '../core/changes/expected';
import { read } from '../settings';
import { PathResolver } from '../core/workspace/resolve';
import { deriveIdentities, type RepositoryIdentity } from '../core/workspace/identity';
import { mapWithConcurrency } from '../core/workspace/pool';
import { normalisePath, relativeTo } from '../core/workspace/paths';
import { homedir } from 'node:os';
import { localise } from '../l10n';
import { gitDeadlineMs, DEADLINE, statusDidNotAnswer, parseConfigOrigin } from '../core/git/deadline';
import { parse } from 'node:path';
import { missingFolder, type GitExecutor } from '../git/executor';
import { gitProgress, safeWindow, STATE_VIEWS, viewProgress } from '../notify/messages';
import { afterClock } from '../core/notify/after-clock';
import { formatArgs, parseFormats, DEFAULT_FORMATS, type RepositoryFormats } from '../core/git/object-id';

export interface Repository extends DiscoveredRepository {
  state: RepositoryState;
  /** Workspace-relative root — the form every surface addresses paths in (REQ-GIT-030). */
  workspacePath: string;
  /**
   * Set while `git status` has not answered within `GIT_DEADLINE_MS`, localised, for
   * the repository row and the Log's header; cleared by the next refresh that answers.
   */
  stalled?: string | undefined;
  /**
   * Set when the real root lies above the workspace folder — the folder's path
   * inside the repository (`a/b/c/d`). The repository then answers for the folder's own
   * workspace path, and its changes above the folder are not listed in the workspace.
   */
  offset?: string;
  identity: RepositoryIdentity;
  /** The remotes in its `config`, refreshed with its state (REQ-EDT-051/052). */
  remotes: readonly string[];
  /** REQ-EDT-058: each remote's URL in that `config`, read with `remotes`. */
  remoteUrls: Readonly<Record<string, string>>;
  /** REQ-GIT-050: its object and ref format, read once from git when it is first seen. */
  formats: RepositoryFormats;
  /**
   * The git directory whose refs it shares (`sharedStore` of its real `commonDir`, read once when it is
   * first seen); repositories with the same one fetch and pull one after another (REQ-SYN-013).
   */
  store: string;
}

/**
 * Discovers repositories, keeps the registry in step, and tracks them as they come and
 * go at runtime (REQ-GIT-001, REQ-GIT-002, REQ-GIT-007).
 */
export class RepositoryManager implements vscode.Disposable {
  private registry: Registry = { version: 1, exclude: [], repositories: [] };
  private repositories = new Map<string, Repository>();
  /** REQ-GIT-031: the single place a path is mapped to a repository. */
  private pathResolver = new PathResolver([]);
  private readonly watchers: vscode.FileSystemWatcher[] = [];
  private readonly stateWatchers = new Map<string, vscode.FileSystemWatcher[]>();
  /** REQ-GIT-012: one debouncer per repository, so one busy repo cannot stall the rest. */
  private readonly refreshers = new Map<string, Debounced>();
  private readonly inFlight = new Map<string, AbortController>();
  private rescanTimer: NodeJS.Timeout | undefined;
  /**
   * REQ-CNF-030: what produced a conflict git has no marker for, by root. Here rather than on
   * `Repository` because a rescan rebuilds those objects on every `.git` change.
   */
  readonly conflictNotes = new Map<string, ConflictNote>();

  /** What the actions under way will have done, for the rows of the Changes view. */
  readonly expected = new ExpectedChanges((root) => this.repositories.get(root)?.state.status, (root) => this.refresh(root), () => this.expectedChanged.fire());
  private readonly expectedChanged = new vscode.EventEmitter<void>();
  /** The rows that `expected` gives differ, with no new state from git. */
  readonly onDidChangeExpected = this.expectedChanged.event;

  /**
   * For a command that reads the state (`ExpectedChanges.inOrder`): runs `act` once the actions under way are done, so
   * that it works on what the rows show.
   */
  inOrder<T>(title: string, key: string, act: () => Promise<T>): Promise<T | undefined> {
    return this.expected.inOrder(key, act, (wait, cancel) => this.showWait(title, wait, cancel));
  }

  /** The same wait again inside such a command, after its questions. False on Cancel. */
  settled(title: string): Promise<boolean> {
    const cancel = new AbortController();
    const wait = this.expected.settled(cancel.signal);
    this.showWait(title, wait, () => cancel.abort());
    return wait;
  }

  private showWait(title: string, wait: Promise<boolean>, cancel: () => void): void {
    void afterClock(wait, (until) => {
      void gitProgress({ title, cancellable: true }, (progress, token) => {
        token.onCancellationRequested(cancel);
        progress.say(vscode.l10n.t('Waiting for the change before it to finish…'));
        return until;
      });
    });
  }

  private readonly changed = new vscode.EventEmitter<readonly Repository[]>();
  readonly onDidChange = this.changed.event;
  private readonly refreshed = new vscode.EventEmitter<readonly string[]>();
  /**
   * Every refresh cycle, whether or not the state changed: an edit that leaves the status letters as they were
   * changes no state, yet changes what a comparison with a commit lists (REQ-DIF-114).
   */
  readonly onDidRefresh = this.refreshed.event;
  /** A repository's refs moved (REQ-LOG-122): its root. The Log redraws on it. */
  private readonly refsChanged = new vscode.EventEmitter<string>();
  readonly onDidChangeRefs = this.refsChanged.event;
  /** `scanning` changed: the first walk began, or the last one in flight ended. */
  private readonly scanChanged = new vscode.EventEmitter<boolean>();
  readonly onDidChangeScanning = this.scanChanged.event;
  /**
   * What the last `onDidChange` carried, for REQ-GIT-037.
   *
   * A shallow copy per repository is enough to compare against later: `refreshState`
   * *replaces* `repository.state` rather than mutating it, so the object captured here stays
   * the old value. Keeping `this.all` itself would compare the live objects with themselves
   * and never report a difference — which is a snapshot that always says "no change", the
   * exact inverse of the bug being fixed and just as silent.
   */
  private published: readonly Repository[] | undefined;

  constructor(
    private readonly store: RegistryStore,
    /** The one executor every surface shares (REQ-ARC-021). */
    readonly git: GitExecutor,
    private readonly output: vscode.LogOutputChannel,
  ) {}

  get all(): readonly Repository[] {
    return [...this.repositories.values()];
  }

  /**
   * The repository at `root` as the last rescan left it. A rescan makes new `Repository` objects,
   * so one held from before it carries the state from before it.
   */
  atRoot(root: string): Repository | undefined {
    return this.repositories.get(root);
  }

  /**
   * Only the repositories whose git agrees they are where discovery found them.
   *
   * Asked on every walk rather than cached, so a `core.worktree` written after the first walk
   * is seen on the next; a walk is a `.git` coming or going, not a keystroke. One `rev-parse`
   * per repository, and a second read only for a pointer file that is neither a worktree nor
   * a submodule. ponytail: 61 repositories is 61 spawns per walk under the executor's cap;
   * if that ever shows in a trace, key a cache on the git dir's config mtime.
   */
  private readonly warnedAway = new Set<string>();

  private async placed(found: readonly DiscoveredRepository[]): Promise<DiscoveredRepository[]> {
    const kept: DiscoveredRepository[] = [];
    for (const repository of found) {
      const placement = await this.placementOf(repository);
      if (placement === 'inPlace') {
        kept.push(repository);
        continue;
      }
      // Deleted since the walk found it: git then answered for a repository around the folder. Not there, so not wrong.
      if (repository.gitDir !== repository.root && !nodeFileSystem.exists(`${repository.root}/.git`)) continue;
      const why = placement === 'worktreeElsewhere'
        ? 'its configuration puts the working tree elsewhere (core.worktree)'
        : 'its .git file points at a repository made for another working tree';
      this.output.warn(`Ignoring ${repository.root}: ${why}.`);
      if (!this.warnedAway.has(repository.root)) {
        this.warnedAway.add(repository.root);
        void safeWindow.showWarningMessage(vscode.l10n.t(
          'GongJuBao is ignoring {0}: its git configuration says the repository lives somewhere else. Open that place instead, or remove core.worktree.',
          repository.root,
        ));
      }
    }
    return kept;
  }

  /**
   * Which of `names` exist as root refs: one `for-each-ref --include-root-refs` (git 2.46), or one
   * `rev-parse --verify` each on a git without it.
   */
  private async rootRefs(cwd: string, names: readonly string[]): Promise<string[]> {
    let out = '';
    const listed = await this.git.run(['for-each-ref', '--include-root-refs', '--format=%(refname)', ...names], { cwd, onStdout: (chunk) => (out += chunk) });
    if (listed.exitCode === 0) return out.split('\n').map((line) => line.trim()).filter((line) => names.includes(line));
    const found: string[] = [];
    for (const name of names) {
      if ((await this.git.run(['rev-parse', '--verify', '--quiet', '--end-of-options', name], { cwd })).exitCode === 0) found.push(name);
    }
    return found;
  }

  /** REQ-GIT-050: the repository's object and ref format, from git, with SHA-1/files for a git that cannot say. */
  private async formatsOf(root: string): Promise<RepositoryFormats> {
    let out = '';
    const result = await this.git.run(formatArgs(), { cwd: root, probe: true, onStdout: (chunk) => (out += chunk) });
    if (result.exitCode !== 0) return DEFAULT_FORMATS;
    this.formatsRead.add(root);
    return parseFormats(out);
  }

  /** The roots whose formats git answered; a failed read (git refused the repository) is asked again next scan. */
  private readonly formatsRead = new Set<string>();

  private async placementOf(repository: DiscoveredRepository): Promise<Placement> {
    let out = '';
    const top = await this.git.run(['rev-parse', '--show-toplevel'], {
      cwd: repository.root, probe: true, onStdout: (chunk) => (out += chunk),
    });
    const toplevel = top.exitCode === 0 ? out.trim() : null;
    const pointer = repository.gitDir !== normalisePath(`${repository.root}/.git`);
    const coreWorktree = pointer && repository.kind === 'ordinary'
      ? await this.git.configValue(repository.root, 'core.worktree')
      : null;
    const realRoot = await realPathOrSelf(repository.root);
    return placementOf(repository, toplevel, coreWorktree, realRoot);
  }

  /**
   * REQ-GIT-031: no surface may re-derive which repository owns a path. Ask this.
   */
  get resolver(): PathResolver {
    return this.pathResolver;
  }

  /** The absolute root for a workspace-relative repository path. */
  absoluteRoot(workspacePath: string): string | undefined {
    return [...this.repositories.values()].find((r) => r.workspacePath === workspacePath)?.root;
  }

  /**
   * The repository that owns a file, and the path git in that repository expects.
   *
   * REQ-GIT-031 says no surface may re-derive which repository owns a path — ask this.
   * Derived elsewhere it goes wrong: handed an absolute `fsPath`, `PathResolver` answers
   * in its own path space, the workspace-relative one of REQ-GIT-030. Measured:
   *
   *     root ""     resolve("/home/u/proj/added.txt")           -> { root: "" }
   *     root "inj"  resolve("/home/u/proj/inj/added.txt")       -> null
   *     nested      resolve("/home/u/proj/app/vendor/sdk/x.ts") -> null
   *
   * The first line hides it: with one folder whose root is the repository, the
   * repository's workspace path is `''`, and everything contains `''`. Open a parent
   * directory, a multi-root workspace, or the nested shape REQ-GIT-001 is built around,
   * and every editor-side command returns undefined and does nothing, silently.
   *
   * Converting the `Uri` into the workspace path space is this method's job and nobody
   * else's, which is what makes there be one answer rather than four.
   */
  locate(uri: vscode.Uri): { repository: Repository; root: string; path: string } | undefined {
    if (uri.scheme !== 'file') return undefined;
    const owner = this.pathResolver.resolve(this.toWorkspacePath(uri.fsPath));
    if (!owner) return undefined;
    const repository = [...this.repositories.values()].find((r) => r.workspacePath === owner.root);
    if (!repository) return undefined;
    // Repository-relative, from the absolute pair — no path-space mixing. A file outside the
    // repository's real root is not its file, whatever the workspace path space says: a
    // repository at the workspace root (or above it) must not claim `/etc/hosts`.
    const path = relativeTo(repository.root, uri.fsPath, process.platform === 'linux');
    if (path === null || path === '') return undefined;
    return { repository, root: repository.root, path: normalisePath(path) };
  }

  async initialise(): Promise<void> {
    this.registry = await this.store.read();
    await this.rescan();
    this.watch();
  }

  /**
   * A full rescan. Cheap enough to run on a `.git` change because the walk is bounded by
   * depth, exclusions and a directory ceiling.
   */
  async rescan(options: { quiet?: boolean } = {}): Promise<void> {
    if ((this.walks += 1) === 1) this.scanChanged.fire(true);
    try {
      // A rescan nobody asked for (a watcher's, the timer's fetch) shows no bar.
      await (options.quiet ? this.walk() : viewProgress(STATE_VIEWS, this.walk()));
    } finally {
      if ((this.walks -= 1) === 0) this.scanChanged.fire(false);
    }
  }

  /**
   * Whether a discovery walk is in flight (REQ-BLM-028).
   *
   * A counter rather than a flag: `offerRaisedCeiling` rescans from inside a rescan, and a
   * boolean set false by the inner one would report a walk that is still running as finished.
   *
   * What it exists for is the difference between the two answers a surface can give when
   * `locate` declines — *"not in a repository"* and *"not yet"* Nothing here waits on it; a command that cannot run says why.
   */
  private walks = 0;
  get scanning(): boolean {
    return this.walks > 0;
  }

  /** A refresh is scheduled or running: a watcher's debounced refresh, a status in flight, or a rescan timer. */
  get refreshing(): boolean {
    return this.rescanTimer !== undefined || this.inFlight.size > 0 || [...this.refreshers.values()].some((each) => each.pending);
  }

  private async walk(): Promise<void> {
    const found: DiscoveredRepository[] = [];

    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      if (folder.uri.scheme !== 'file') continue; // REQ-ARC-042: a real filesystem only.
      if (!read<boolean>('repositories.autoDiscover', folder.uri)) continue;
      // A folder the .code-workspace lists that is not on disk is skipped, and said
      // once; the others are still searched (git in it aborted the whole walk before).
      const missing = missingFolder(folder.uri.fsPath);
      if (missing !== null) {
        if (!this.missingSaid.has(folder.uri.fsPath)) {
          this.missingSaid.add(folder.uri.fsPath);
          this.output.info(`Discovery skips the workspace folder ${folder.name}: ${missing}`);
        }
        continue;
      }
      this.missingSaid.delete(folder.uri.fsPath);

      // **Yielding, not straight through** (REQ-PERF-008). The walk is synchronous work
      // proportional to the tree, and on a 97 333-directory workspace the stress pass measured
      // **436 ms** of extension host in which nothing else could run. `setImmediate` is the
      // yield rather than `Promise.resolve`: a microtask runs before any timer or I/O callback
      // and would hand the thread to nobody.
      const result = await discoverYielding(nodeFileSystem, folder.uri.fsPath, {
        maxDepth: read<number>('repositories.maxDepth', folder.uri),
        exclude: discoveryExcludes(read<string[]>('repositories.exclude', folder.uri), this.registry),
        maxDirectories: read<number>('repositories.maxDirectories', folder.uri),
      }, () => new Promise<void>((resolve) => { setImmediate(resolve); }));
      // **The walk says what it did, and why it passed things over.** A silent skip — a symlink
      // not followed, a directory that would not open, a `.git` that resolved to nothing —
      // leaves a user whose repositories are missing able to see only that they are missing,
      // with nothing in the log to say which of the five it was.
      //
      // Written at `warn` only when something could have hidden a repository, and at `debug`
      // otherwise: `rescan` runs on every `.git` change, and a walk that found what it should
      // have has nothing to say. See `hidesRepositories`.
      const say = hidesRepositories(result)
        ? (line: string) => this.output.warn(line)
        : (line: string) => this.output.debug(line);
      const counts = result.skippedCounts;
      say(`Discovery in ${folder.name}: ${result.repositories.length} repositories`
        + ` in ${result.directoriesVisited} directories.`);
      const named = ([
        ['excluded', counts.excluded],
        ['symlinks not followed', counts.symlink],
        ['unreadable', counts.unreadable],
        ['.git unresolved', counts.unresolved],
      ] as const).filter(([, n]) => n > 0).map(([name, n]) => `${n} ${name}`);
      if (named.length > 0) say(`  skipped: ${named.join(', ')}`);
      // The bound that actually tripped, and only the setting that can move it. Naming
      // `maxDepth` and `exclude` whichever stopped the walk would send a user who hit the
      // directory ceiling to two settings that cannot help.
      if (result.bound === 'depth') {
        say('  stopped at gongjubao.repositories.maxDepth; raise it to look deeper.');
      } else if (result.bound === 'ceiling') {
        say('  stopped at the directory ceiling; raise gongjubao.repositories.maxDirectories,'
          + ' or narrow gongjubao.repositories.exclude so the walk spends its budget where'
          + ' the repositories are.');
        // REQ-GIT-039: **offered where it happens.** The line above is the honest record and
        // nobody reads it: measured on a 97 498-directory monorepo, the walk stopped at 50 000
        // and 27 of 61 repositories were missing with nothing on screen to say so.
        void this.offerRaisedCeiling(folder, result);
      }
      // The list is what names the directory a user is hunting for. Clipped, and said to be,
      // because a walk over a large tree can skip thousands.
      const listed = result.skipped.filter((entry) => entry.reason !== 'excluded');
      for (const entry of listed) {
        say(`  ${entry.reason.padEnd(10)} ${entry.path || '.'}`
          + `${entry.detail === undefined ? '' : ` — ${entry.detail}`}`);
      }
      const hidden = counts.symlink + counts.unreadable + counts.unresolved + counts.depth + counts.ceiling;
      if (hidden > listed.length) say(`  …and ${hidden - listed.length} more not listed.`);
      found.push(...result.repositories);
      // Asked only when the folder is not itself a repository's root: then nothing can contain
      // it but that repository, and a rescan stays at one git process per repository
      // (REQ-PERF-013, IT-PERF-013).
      const atFolder = result.repositories.some((repository) =>
        relativeTo(repository.root, folder.uri.fsPath, process.platform === 'linux') === '');
      const containing = atFolder ? undefined : await this.containingRepository(folder.uri.fsPath);
      if (containing && !found.some((repository) => repository.root === containing.root)) found.push(containing);
    }

    this.registry = reconcile(this.registry, found);
    await this.store.write(this.registry);

    /**
     * **A repository added by hand is used even where the walk cannot reach it**
     * (REQ-GIT-002: *"add one discovery missed"*).
     *
     * `kept` was a filter over `found`, which is the *discovered* set — so a manual entry
     * survived in the registry, round-tripped through every reload, and never became a live
     * repository. The one case the feature exists for was the one it could not serve: a path
     * beyond the directory ceiling, inside a dot-directory, or behind a symlink the walk
     * refuses to follow. Resolved directly here instead, which is what `resolveAt` is for.
     */
    const discoveredPaths = new Set(found.map((repository) => repository.root));
    for (const entry of this.registry.repositories) {
      if (entry.origin !== 'manual' || discoveredPaths.has(entry.path)) continue;
      const resolved = resolveAt(nodeFileSystem, entry.path);
      if (resolved) found.push(resolved);
      else this.output.warn(`Added repository ${entry.path} has no readable .git; it is listed but not loaded.`);
    }

    const enabled = new Set(activeRepositories(this.registry).map((entry) => entry.path));
    const kept = await this.placed(found.filter((repository) => enabled.has(repository.root)));

    // REQ-GIT-030: one path space rooted at the workspace.
    const workspacePaths = new Map(kept.map((repository) => [repository.root, this.toWorkspacePath(repository.root)]));
    const identities = deriveIdentities(kept.map((repository) => workspacePaths.get(repository.root) as string));
    const identityByPath = new Map(identities.map((identity) => [identity.root, identity]));

    const next = new Map<string, Repository>();
    for (const repository of kept) {
      const workspacePath = workspacePaths.get(repository.root) as string;
      const existing = this.repositories.get(repository.root);
      const offset = this.offsetOf(repository.root);
      next.set(repository.root, {
        ...repository,
        ...(offset ? { offset } : {}),
        workspacePath,
        identity: identityByPath.get(workspacePath) as RepositoryIdentity,
        state: existing?.state ?? UNKNOWN_STATE,
        remotes: existing?.remotes ?? [],
        remoteUrls: existing?.remoteUrls ?? {},
        formats: existing && this.formatsRead.has(repository.root) ? existing.formats : await this.formatsOf(repository.root),
        store: existing?.store ?? await storeOf(repository.commonDir),
      });
    }

    this.pathResolver = new PathResolver(
      kept.map((repository) => {
        const offset = this.offsetOf(repository.root);
        return { root: workspacePaths.get(repository.root) as string, ...(offset ? { offset } : {}) };
      }),
      { caseSensitive: process.platform === 'linux' },
    );

    // REQ-GIT-007: a repository that disappeared loses its in-flight work cleanly.
    for (const [path] of this.repositories) {
      if (!next.has(path)) this.retire(path);
    }

    // REQ-GIT-086: the state as it is at the swap, not as it was when `next` was built; a refresh that
    // finished in between (an await above) wrote it on the object being replaced.
    for (const [path, repository] of next) {
      const current = this.repositories.get(path);
      if (current) Object.assign(repository, { state: current.state, remotes: current.remotes, remoteUrls: current.remoteUrls });
    }
    this.repositories = next;
    // REQ-GIT-036: concurrent, but bounded — 25 repositories must not mean 25 git processes.
    const outcome = await mapWithConcurrency([...this.repositories.keys()], (path) => this.refreshState(path));
    for (const failure of outcome.rejected) this.output.warn(`Repository refresh failed: ${String(failure.error)}`);
    for (const repository of this.repositories.values()) this.watchState(repository);
    this.publish([...this.repositories.keys()]);
  }

  /** REQ-GIT-039: the workspaces already offered a raise this session. */
  private readonly offered = new Set<string>();

  /**
   * Offer to raise the ceiling, and rescan if the offer is taken (REQ-GIT-039).
   *
   * Written to the **workspace** rather than to the user's settings, and that is the point of
   * the wording: the tree that needs a bigger budget is this one, and a number raised for a
   * monorepo has no business following somebody to their next project. It does create
   * `.vscode/settings.json` where there was none, which the message says before the click
   * rather than after it.
   */
  private async offerRaisedCeiling(
    folder: vscode.WorkspaceFolder,
    result: Parameters<typeof ceilingOffer>[0]['result'],
  ): Promise<void> {
    const limit = read<number>('repositories.maxDirectories', folder.uri) ?? 0;
    const offer = ceilingOffer({ result, limit, alreadyAsked: this.offered.has(folder.uri.toString()) });
    if (offer.kind !== 'offer') return;
    this.offered.add(folder.uri.toString());

    const raise = vscode.l10n.t('Raise the Limit');
    const show = vscode.l10n.t('Show the Log');
    const chosen = await safeWindow.showWarningMessage(
      vscode.l10n.t(
        'GongJuBao stopped looking for repositories in {0} after {1} directories, so some may '
        + 'be missing. Raising the limit to {2} writes gongjubao.repositories.maxDirectories '
        + 'to this workspace\'s settings.',
        folder.name,
        offer.visited.toLocaleString(),
        offer.suggested.toLocaleString(),
      ),
      raise,
      show,
    );
    if (chosen === show) {
      this.output.show();
      return;
    }
    if (chosen !== raise) return;
    await vscode.workspace.getConfiguration('gongjubao', folder.uri)
      .update('repositories.maxDirectories', offer.suggested, vscode.ConfigurationTarget.WorkspaceFolder);
    // The setting is only useful once it has been walked against, and the user asked for it
    // precisely because something was missing.
    await this.rescan();
  }

  /**
   * Announce the repositories, but only if they differ from what was last announced.
   *
   * REQ-GIT-037. A bare `this.changed.fire(this.all)` compares nothing, so a save anywhere
   * in the workspace would repaint every view — see
   * `shouldPublish` for the whole account.
   */
  private publish(roots: readonly string[]): void {
    this.refreshed.fire(roots);
    const snapshot = this.all.map((repository) => ({ ...repository }));
    if (!shouldPublish(this.published, snapshot)) return;
    this.published = snapshot;
    this.changed.fire(this.all);
  }

  /**
   * One refresh cycle for one repository (REQ-GIT-010).
   *
   * Exactly one `git status` — `--porcelain=v2 --branch` carries HEAD, the upstream and
   * the ahead/behind counts alongside the file states, so no surface needs its own query.
   */
  /**
   * One entry per linked worktree — its name and its HEAD (REQ-TW-014).
   *
   * Read from the filesystem rather than from `git worktree list`, because this runs on
   * every refresh and its whole purpose is to make a *git process* per refresh unnecessary.
   * `commonDir` rather than `gitDir`: inside a linked worktree `gitDir` is
   * `.git/worktrees/<name>`, and the list lives beside it in the main repository.
   *
   * A missing directory is the ordinary case — most repositories have no linked worktrees —
   * and reads back as an empty list rather than an error.
   */
  private worktreeFingerprints(repository: Repository): string[] {
    const directory = `${repository.commonDir}/worktrees`;
    if (!nodeFileSystem.exists(directory)) return [];
    try {
      return nodeFileSystem.readDirectory(directory)
        .filter((entry) => entry.isDirectory)
        // REQ-GIT-050: in a reftable repository a worktree's HEAD is a stub and its refs live in
        // `reftable/`, whose `tables.list` changes with every ref update.
        .map((entry) => `${entry.name}:${(nodeFileSystem.readFile(`${directory}/${entry.name}/HEAD`) ?? '').trim()}:${(nodeFileSystem.readFile(`${directory}/${entry.name}/reftable/tables.list`) ?? '').trim()}`)
        .sort();
    } catch {
      // A worktree removed between the listing and the read is not an error worth
      // reporting; the next refresh sees the settled state.
      return [];
    }
  }

  /**
   * Refresh one repository's state now, and tell every view (REQ-HIS-033).
   *
   * **For an action this extension has just taken**, and nothing else. Two mechanisms
   * already keep state current and neither is right for that moment:
   *
   * - `rescan()` re-discovers every repository in the workspace before refreshing any of
   *   them. A status refresh of one known repository does not need to re-answer "which
   *   repositories are there". The walk is not the wait, measured: on `torvalds/linux` the
   *   discovery walk to the configured depth is **35 ms** and `git status` is **143 ms**. This
   *   is the narrower and more obviously correct call, not a fix for a measured delay.
   * - the working-tree watcher fires and is **debounced** (REQ-GIT-012), which is right for a
   *   storm of external edits and wrong for one deliberate write: the user is looking at the
   *   result of a thing they just did, and a coalescing window measured for throughput is not
   *   a substitute for confirming it.
   *
   * A destructive action that appears to do nothing is one people repeat until they do
   * damage, which is why this is awaited *before* success is reported rather than left to
   * arrive on its own.
   *
   * A host that lists `root` as a changed submodule is read after it, and nobody waits for that: its row says what
   * changed in the submodule.
   */
  async refresh(root: string): Promise<void> {
    if (!this.repositories.has(root)) return;
    await viewProgress(STATE_VIEWS, this.refreshState(root));
    this.publish([root]);
    for (const host of this.all) {
      if (!host.state.status.entries.some((entry) => entry.submodule !== undefined && `${host.root}/${entry.path}` === root)) continue;
      void this.refreshState(host.root).then(() => this.publish([host.root]),
        (error: unknown) => this.output.warn(`The status of ${host.root} could not be read: ${String(error)}`));
    }
  }

  /**
   * REQ-GIT-086: one refresh per repository at a time. A newer refresh does not cancel
   * the `git status` in flight: on a 40 GB tree whose status needs longer than the watcher's 1.5 s
   * window, edits keep arriving and no status would ever finish. An ask made during a run waits for
   * it and runs once after it, shared by every ask meanwhile, so a caller awaiting `rescan()` or
   * `refresh()` after its own write reads the state git has after that write.
   */
  private readonly refreshState = oneAtATime((path: string) => this.readState(path));

  /** Set by `dispose`: a refresh still queued behind one in flight then spawns nothing (REQ-GIT-086). */
  private disposed = false;

  /** One refresh of `path`'s state. */
  private async readState(path: string): Promise<void> {
    const started = this.repositories.get(path);
    if (!started || this.disposed) return;
    let repository: Repository = started;

    const controller = new AbortController();
    // Only `retire` and `dispose` cancel it now (REQ-GIT-086); a newer refresh waits.
    this.inFlight.set(path, controller);
    // A status that never answers (a stuck core.fsmonitor) held every repository at
    // "unknown" with nothing to say why. Stopped at the deadline, said, retried by the next refresh.
    const deadline = setTimeout(() => controller.abort(DEADLINE), gitDeadlineMs());

    /**
     * **One process, where there were five** (REQ-PERF-013).
     *
     * This ran `status`, `symbolic-ref HEAD`, `rev-parse --verify HEAD`,
     * `rev-parse --is-shallow-repository` and `rev-parse --is-bare-repository` — five per
     * repository, on **every** rescan, and a rescan happens on every `.git` change. Measured by
     * the stress pass on 61 repositories: 4 320 of the run's 5 598 git invocations, and
     * `child_process.spawn`'s *synchronous* half costs ~5 ms of extension-host main thread
     * each. Twenty-one seconds of blocked host, for four answers already in hand.
     *
     * `mapWithConcurrency` did not bound it and could not: it bounds how many *repositories*
     * refresh at once, and the five went out together inside one `Promise.all`.
     */
    try {
      const status = await this.git.records([...STATUS_ARGS], { cwd: path, signal: controller.signal });
      // REQ-GIT-086: a rescan may have replaced the object while
      // git ran, copying the state from before. What git said now goes on the object callers find
      // (`atRoot`), not on the one this run started with. Asked again after every await below.
      repository = this.repositories.get(path) ?? repository;
      // A cancelled run's output is partial: never read as the state. Retired or disposed, nothing
      // reads it; at the deadline, the row says why there is no state.
      if (status.cancelled) {
        if (controller.signal.reason === DEADLINE) {
          const origin = parseConfigOrigin(await this.git.text(
            ['config', '--show-origin', '--get', 'core.fsmonitor'], { cwd: path }));
          repository = this.repositories.get(path) ?? repository;
          repository.stalled = localise(statusDidNotAnswer(origin));
          this.output.warn(`${repository.stalled}: ${path}`);
        }
        return;
      }
      // REQ-GIT-052: git refuses the repository (measured: an `extensions.*` key it does not know, with
      // core.repositoryformatversion 1, exits 128 "unknown repository extension found"). Its words on
      // the row, and no state, rather than a half-working repository read from empty output.
      if (status.exitCode !== 0) {
        repository.stalled = status.stderr.trim().replace(/\s*\n\s*/g, ' ') || vscode.l10n.t('Could not read the status: git exited with {0}.', status.exitCode);
        repository.state = UNKNOWN_STATE;
        this.output.warn(`${repository.stalled}: ${path}`);
        return;
      }
      repository.stalled = undefined;
      const parsed = parseStatus(status.records);

      // REQ-GIT-013: the marker files decide which operation, and so which actions.
      const markers = [...OPERATION_MARKERS.flatMap((marker) => marker.paths), AM_MARKER].filter((name) =>
        nodeFileSystem.exists(`${repository.gitDir}/${name}`),
      );
      // REQ-GIT-050: in a reftable repository CHERRY_PICK_HEAD and REVERT_HEAD are refs,
      // not files (measured, git 2.56: only MERGE_HEAD stays a file), so git is asked for them, but
      // only when a stopped pick or revert's `MERGE_MSG` is there without `MERGE_HEAD`: REQ-PERF-013
      // holds an ordinary refresh to one git process. A rebase has its `rebase-merge` directory.
      // ponytail: a pick stopped without MERGE_MSG (none measured) would not be seen; ask always if one turns up.
      if (repository.formats.ref === 'reftable' && !markers.includes('MERGE_HEAD')
        && nodeFileSystem.exists(`${repository.gitDir}/MERGE_MSG`)) {
        markers.push(...await this.rootRefs(path, REFTABLE_MARKER_REFS));
        repository = this.repositories.get(path) ?? repository;
      }

      // ponytail: read from `commonDir`, but the state watcher watches `gitDir`, so in a linked
      // worktree a remote added elsewhere shows on its next refresh rather than at once.
      const config = nodeFileSystem.readFile(`${repository.commonDir}/config`);
      repository.remotes = remotesInConfig(config);
      repository.remoteUrls = remoteUrlsInConfig(config);
      repository.state = composeState(
        {
          /**
           * **`--porcelain=v2 --branch` already answers both**, which `composeState`'s own
           * comment has said since WP-0.2: *"`git status --branch` is authoritative for HEAD;
           * the probes agree"*. `# branch.head` is the short name and `symbolic-ref` returns
           * the full one, so the prefix is put back for `classifyState`, which reads it.
           *
           * The one behaviour this gives up: when `git status` itself fails, the probes used
           * to answer anyway. A repository whose status cannot be read has a bigger problem
           * than a branch name, and REQ-GIT-010 already requires one status per refresh.
           */
          symbolicRef: parsed.branch.head === null ? '' : `refs/heads/${parsed.branch.head}`,
          headCommit: parsed.branch.oid ?? '',
          /**
           * **`--is-shallow-repository` is a file test**, and it is the one git itself runs:
           * a repository is shallow when `$GIT_DIR/shallow` exists. The marker stat above
           * already reads that directory, so this costs nothing beyond one more `exists`.
           */
          isShallow: String(nodeFileSystem.exists(`${repository.gitDir}/shallow`)),
          /**
           * **Not bare, by construction, and nothing reads this field.** Every repository here
           * came from `resolveRepository` finding a `.git` entry *inside a working tree* —
           * `discovery` and `resolveAt` have no other way in — and a bare repository has no
           * `.git`, it *is* the git directory. `git status` would fail in one anyway.
           */
          isBare: 'false',
        },
        parsed,
        // A sequence between picks has only `sequencer/todo`.
        detectOperation(markers) === 'none' && nodeFileSystem.exists(`${repository.gitDir}/sequencer/todo`)
          ? sequencerKind(nodeFileSystem.readFile(`${repository.gitDir}/sequencer/todo`) ?? '')
          : detectOperation(markers),
        this.worktreeFingerprints(repository),
      );
      // A conflict note answers for the conflict it was made for, and that one is over
      // once nothing is conflicted: the same path conflicting again later is another story.
      if (conflictedEntries(repository.state.status).length === 0) this.conflictNotes.delete(path);
    } catch (error) {
      // REQ-GIT-005: an odd repository degrades, it does not stop the extension.
      this.output.warn(`Could not read the state of ${path}: ${String(error)}`);
      repository.state = UNKNOWN_STATE;
    } finally {
      clearTimeout(deadline);
      if (this.inFlight.get(path) === controller) this.inFlight.delete(path);
    }
  }

  /**
   * REQ-GIT-011: watch exactly the files that invalidate state, and REQ-GIT-012:
   * coalesce the storm they arrive in.
   */
  private watchState(repository: Repository): void {
    if (this.stateWatchers.has(repository.root)) return;

    const refresher = debounce(() => {
      // A folder that vanished between the watcher's event and the spawn rejects with
      // ENOENT, and so does a `git.path` that stopped existing. Logged, not left to the host's
      // unhandled-rejection channel.
      // The watcher's refresh is work nobody asked for, so the views show no bar for it.
      void this.refreshState(repository.root).then(() => this.publish([repository.root]))
        .catch((error: unknown) => this.output.warn(`Refresh of ${repository.root} failed: ${String(error)}`));
    }, REFRESH_DEBOUNCE);
    this.refreshers.set(repository.root, refresher);

    const watchers = watchPatterns().map((pattern) => {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(repository.gitDir), pattern),
      );
      const trigger = (uri: vscode.Uri) => {
        refresher.trigger();
        // A ref moved — a fetch, an Update of another branch, a branch created or deleted. The
        // published state follows the checked-out branch only, so this is said on its own.
        if (movesRefs(uri.path)) this.refsChanged.fire(repository.root);
      };
      watcher.onDidCreate(trigger);
      watcher.onDidChange(trigger);
      watcher.onDidDelete(trigger);
      return watcher;
    });
    this.stateWatchers.set(repository.root, watchers);
  }

  private unwatchState(path: string): void {
    this.refreshers.get(path)?.cancel();
    this.refreshers.delete(path);
    for (const watcher of this.stateWatchers.get(path) ?? []) watcher.dispose();
    this.stateWatchers.delete(path);
  }

  /** Workspace-relative form of an absolute repository root (REQ-GIT-030). */
  /**
   * REQ-GIT-001: the working tree that contains `folder`, when
   * its root lies **above** it — the walk only descends, so a folder four levels below its
   * repository's root showed no git at all. Registered like any discovered repository, except a
   * root that is the home directory or a filesystem root: that is the Stash lure (a home
   * directory under git would have every untracked file in it stashed away), so it is only ever
   * added by hand, and the output channel says so once.
   */
  private async containingRepository(folder: string): Promise<DiscoveredRepository | undefined> {
    const top = (await this.git.text(['rev-parse', '--show-toplevel'], { cwd: folder })).trim();
    if (top === '') return undefined;
    const real = normalisePath(top);
    const inside = relativeTo(real, normalisePath(folder), process.platform === 'linux');
    // Not above: the folder is the root itself, or git answered with something unrelated.
    if (inside === null || inside === '') return undefined;
    // A repository that ignores the folder does not cover its files: the folder is somebody
    // else's tree kept inside it (a build output, a vendored checkout, a test fixture).
    // `check-ignore` refuses the literal-pathspec mode the executor sets for every command
    // (measured: exit 128, "pathspec magic not supported"), so it is turned off for this one; the
    // path is the folder's own, relative to the root. Only 1 means "not ignored": an error is not
    // an answer, and a repository is not registered on one.
    const ignored = await this.git.run(['check-ignore', '-q', '--', inside], { cwd: top, env: { GIT_LITERAL_PATHSPECS: '0' } });
    if (ignored.exitCode !== 1) return undefined;
    if (real === normalisePath(homedir()) || parse(top).root === top) {
      if (!this.floorSaid.has(real)) {
        this.floorSaid.add(real);
        this.output.warn(`The repository at ${top} contains this workspace and is not used automatically:`
          + ' it is the home directory or a filesystem root. Add it by hand in Repositories to use it.');
      }
      return undefined;
    }
    return resolveAt(nodeFileSystem, top) ?? undefined;
  }

  private readonly floorSaid = new Set<string>();
  private readonly missingSaid = new Set<string>();

  private toWorkspacePath(absolute: string): string {
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const relative = relativeTo(folder.uri.fsPath, absolute, process.platform === 'linux');
      if (relative !== null) {
        const folders = vscode.workspace.workspaceFolders ?? [];
        // With several folders open, the folder name keeps the space unambiguous.
        return folders.length > 1 ? normalisePath(`${folder.name}/${relative}`) : relative;
      }
    }
    // A containing repository answers for the folder it contains.
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      if (relativeTo(absolute, folder.uri.fsPath, process.platform === 'linux') !== null) {
        return (vscode.workspace.workspaceFolders ?? []).length > 1 ? normalisePath(folder.name) : '';
      }
    }
    return normalisePath(absolute);
  }

  /**
   * The containing repository's offset: the first workspace folder's path inside it.
   *
   * ponytail: with several workspace folders inside one containing repository, only the first
   * folder's offset is used, so the others' changes are not listed under it (REQ-GIT-030 states
   * the limit). Upgrade path: an offset per folder, and the repository answering for each.
   */
  private offsetOf(absolute: string): string | undefined {
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      if (relativeTo(folder.uri.fsPath, absolute, process.platform === 'linux') !== null) return undefined;
      const inside = relativeTo(absolute, folder.uri.fsPath, process.platform === 'linux');
      if (inside) return normalisePath(inside);
    }
    return undefined;
  }

  private retire(path: string): void {
    this.inFlight.get(path)?.abort();
    this.inFlight.delete(path);
    this.unwatchState(path);
    this.output.info(`Repository removed: ${path}`);
  }

  /**
   * REQ-GIT-007: cloning in, `git init` in a subdirectory, or deleting a `.git` must be
   * picked up without a reload. Watching `**\/.git` catches all three; the rescan is
   * debounced because a clone touches it many times in a row.
   */
  private watch(): void {
    for (const folder of vscode.workspace.workspaceFolders ?? []) {
      const watcher = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(folder, '**/.git'),
        false,
        true, // `.git` content changes are WP-0.5's business, not discovery's.
        false,
      );
      const schedule = () => this.scheduleRescan();
      watcher.onDidCreate(schedule);
      watcher.onDidDelete(schedule);
      this.watchers.push(watcher);

      this.watchWorkingTree(folder);
    }
  }

  /**
   * REQ-GIT-014: the working tree invalidates status too.
   *
   * WP-0.5 watched only the paths under the git directory that change *repository* state
   * — HEAD, the index, the in-progress markers. An ordinary edit touches none of them, so
   * until this existed nothing refreshed without a window reload, and the only reason it
   * ever appeared to work is that staging from a terminal writes `.git/index`.
   *
   * The pattern is workspace-folder-relative on purpose: VS Code serves those from the
   * recursive watcher it already runs for the folder, which is what applies the user's
   * `files.watcherExclude`. Refreshing goes through the same debouncer REQ-GIT-012
   * created for the state watchers — one refresh per repository per burst, not one per
   * file in a checkout.
   */
  private watchWorkingTree(folder: vscode.WorkspaceFolder): void {
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(folder, '**'));
    const trigger = (uri: vscode.Uri) => this.onWorkingTreeChange(uri);
    watcher.onDidCreate(trigger);
    watcher.onDidChange(trigger);
    watcher.onDidDelete(trigger);
    this.watchers.push(watcher);
  }

  private onWorkingTreeChange(uri: vscode.Uri): void {
    if (uri.scheme !== 'file' || !invalidatesWorkingTree(uri.fsPath)) return;
    // REQ-GIT-031: which repository owns a path is the resolver's answer, not a
    // prefix comparison written again here.
    const owner = this.pathResolver.resolve(this.toWorkspacePath(uri.fsPath));
    const root = owner ? this.absoluteRoot(owner.root) : undefined;
    if (root) this.refreshers.get(root)?.trigger();
  }

  private scheduleRescan(): void {
    if (this.rescanTimer) clearTimeout(this.rescanTimer);
    this.rescanTimer = setTimeout(() => {
      this.rescanTimer = undefined;
      void this.rescan({ quiet: true }).catch((error: unknown) => this.output.warn(`Rescan failed: ${String(error)}`));
    }, 300);
  }

  async setEnabled(path: string, enabled: boolean): Promise<void> {
    this.registry = setEnabled(this.registry, path, enabled);
    await this.store.write(this.registry);
    await this.rescan();
  }

  /** A warning in the extension's output channel, for a surface that has none of its own. */
  warn(text: string): void {
    this.output.warn(text);
  }

  async add(path: string): Promise<void> {
    this.registry = addManual(this.registry, path);
    await this.store.write(this.registry);
    await this.rescan();
  }

  dispose(): void {
    this.disposed = true;
    if (this.rescanTimer) clearTimeout(this.rescanTimer);
    for (const controller of this.inFlight.values()) controller.abort();
    this.inFlight.clear();
    for (const path of [...this.stateWatchers.keys()]) this.unwatchState(path);
    for (const watcher of this.watchers) watcher.dispose();
    this.watchers.length = 0;
    this.expectedChanged.dispose();
    this.changed.dispose();
    this.refreshed.dispose();
    this.refsChanged.dispose();
    this.scanChanged.dispose();
  }
}
