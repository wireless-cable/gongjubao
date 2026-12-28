import * as vscode from 'vscode';
import { existsSync, realpathSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { failed } from './core/git/delimited';
import { GitExecutor, type RunResult } from './git/executor';
import type { ReviewActions } from './core/review/plan';
import { abortOn } from './git/operations';
import { isExecutable } from './git/locator';
import { programOnPath } from './core/diff/external';
import { lastLine } from './core/git/delimited';
import { gitProgress, safeWindow } from './notify/messages';
import { read as setting } from './settings';
import type { Repository, RepositoryManager } from './repository/manager';
import { cloneTarget } from './repository/new-repository';
import {
  SCALAR_MAINTENANCE_KEYS, SCALAR_RECONFIGURE_OVERWRITES, SCALAR_REPOSITORY_KEYS, SCALAR_SCHEDULING_TASKS, SCALAR_TASKS, cloneArgs, clonedWorkingTree, configuredRoots,
  names, reconfigureArgs, refusedCloneUrl, registerArgs, runArgs, scalarCandidates, unregisterArgs, type ScalarTask,
} from './core/git/scalar';

/**
 * `gongjubao.scalar.backgroundMaintenance`: whether Register and
 * Clone with Scalar schedule maintenance. Machine-scoped, so a repository's `.vscode/settings.json`
 * cannot switch the OS scheduler on or off.
 */
export const MAINTENANCE_SETTING = 'scalar.backgroundMaintenance';

/** What a Repositories row shows about Scalar: nothing without `scalar`, else whether it is registered. */
export type ScalarMark = 'registered' | 'unregistered' | undefined;

/**
 * Scalar from the Repositories view (REQ-GIT-060, REQ-GIT-061; never `scalar delete`, REQ-GIT-062).
 *
 * `scalar` runs through a second `GitExecutor` (it takes git's `-c` options), so every run is
 * serialised per repository, refused while the workspace is untrusted and shown in the Git console
 * as `scalar …`. Which repositories are registered is read from the config (`scalar.repo`,
 * `maintenance.repo`, what `scalar list` prints) at activation and after each Scalar command.
 */
export class Scalar implements vscode.Disposable {
  private executor: GitExecutor | undefined;
  private followed: vscode.Disposable | undefined;
  private registered: string[] = [];
  private maintained: string[] = [];
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly windows = process.platform === 'win32';

  /** The `scalar` in use, or undefined (said in the output channel after a `git.path` change). */
  found: string | undefined;

  constructor(
    /** Changed with `git.path`: `scalar` is looked for beside this git first. */
    public gitPath: string,
    private readonly git: () => GitExecutor,
    private readonly manager: RepositoryManager,
    private readonly follow: (executor: GitExecutor) => vscode.Disposable,
    /** Review mode: Scalar's own executor gets the same gate as git's, or it is a hole. */
    private readonly reviewer?: ReviewActions,
  ) {}

  get available(): boolean {
    return this.executor !== undefined;
  }

  mark(root: string): ScalarMark {
    if (!this.executor) return undefined;
    return names(this.registered, root, this.windows) ? 'registered' : 'unregistered';
  }

  /** `scalar version` once (REQ-GIT-060): beside the git in use, else on `PATH`. `candidates` is a test seam. */
  async detect(candidates = scalarCandidates(this.gitPath, this.windows, dirname, join)): Promise<void> {
    void this.executor?.dispose();
    this.followed?.dispose();
    this.executor = undefined;
    this.found = undefined;
    for (const named of candidates) {
      // a bare name is looked up on PATH here; Windows would look in the repository folder first.
      const candidate = programOnPath(named, process.env.PATH ?? '', isExecutable);
      if (candidate === null || ((named.includes('/') || named.includes('\\')) && !existsSync(candidate))) continue;
      const executor = new GitExecutor(candidate, undefined, (cwd, ownOrNew) => this.git().trusts(cwd, ownOrNew), this.reviewer, (...of) => this.git().leavesAlone(...of));
      const result = await executor.run(['version'], { cwd: tmpdir(), probe: true }).catch(() => undefined);
      if (result?.exitCode === 0) {
        this.followed = this.follow(executor);
        this.executor = executor;
        this.found = candidate;
        break;
      }
    }
    await this.read();
  }

  /** The registered and maintained repositories, from any config scope (as `scalar list` reads them). */
  async read(): Promise<void> {
    const values = async (key: string) => {
      let out = '';
      const result = await this.git().run(['config', '--get-all', key], { cwd: tmpdir(), probe: true, onStdout: (chunk) => (out += chunk) });
      return result.exitCode === 0 ? configuredRoots(out) : [];
    };
    [this.registered, this.maintained] = this.executor ? await Promise.all([values('scalar.repo'), values('maintenance.repo')]) : [[], []];
    this.changed.fire();
  }

  /** The last run's stderr: a run that exits 0 without scheduling says why only there. */
  private lastStderr = '';

  private async run(args: string[], cwd: string, title: string): Promise<boolean> {
    const executor = this.executor;
    if (!executor) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Scalar is not installed beside git or on PATH.'));
      return false;
    }
    const result: RunResult = await gitProgress(
      { title, cancellable: true },
      (_progress, token) => executor.run(args, { cwd, intent: 'mutate', signal: abortOn(token) }),
    );
    this.lastStderr = result.stderr;
    if (failed(result)) {
      // REQ-GIT-060: Scalar's own words and exit code.
      void safeWindow.showErrorMessage(vscode.l10n.t('scalar exited with {0}: {1}', result.exitCode, result.stderr.trim()));
    }
    await this.read();
    return result.exitCode === 0;
  }

  /** The confirmation's lines for what registering writes, with or without maintenance (the setting). */
  private effects(maintenance: boolean): string {
    const keys = [...SCALAR_REPOSITORY_KEYS, ...(maintenance ? SCALAR_MAINTENANCE_KEYS : [])];
    return [
      maintenance ? vscode.l10n.t('Global git config: adds scalar.repo and maintenance.repo.') : vscode.l10n.t('Global git config: adds scalar.repo.'),
      vscode.l10n.t('Repository config (shared by every worktree of this repository): sets {0} keys: {1}.', keys.length, keys.join(', ')),
      vscode.l10n.t('core.fsmonitor=true: git\'s file-system monitor daemon starts for this repository now, and keeps running after Unregister.'),
      maintenance
        ? `${this.schedulerEffect()} ${vscode.l10n.t('The setting Scalar: Background Maintenance is on; turned off, Scalar runs with --no-maintenance.')}`
        : vscode.l10n.t('OS scheduler: nothing, because the setting Scalar: Background Maintenance is off. Scalar alone would turn background maintenance on.'),
      vscode.l10n.t('Unregister removes only the global entries; the repository keys stay.'),
    ].join('\n');
  }

  private schedulerEffect(): string {
    return vscode.l10n.t('OS scheduler: enables hourly, daily and weekly git maintenance (systemd user timers or the crontab on Linux, launchd on macOS, Task Scheduler on Windows). Unregister does not remove them.');
  }

  /**
   * After a run that was to schedule maintenance: git 2.56 exits 0 when the OS scheduler refuses
   * and then leaves `maintenance.repo` out, so that is read back.
   */
  private scheduled(root: string): void {
    // Scalar records the real path: a clone into a symlinked parent is listed under its target.
    let real = root;
    try { real = realpathSync(root); } catch { /* gone: compared as given */ }
    if (names(this.maintained, root, this.windows) || names(this.maintained, real, this.windows)) return;
    // DESIGN.md §9.2, git ran and failed: git's last line, and the console with the rest.
    const said = lastLine(this.lastStderr) || vscode.l10n.t('git printed nothing');
    const show = vscode.l10n.t('Show Git Console');
    void safeWindow.showWarningMessage(vscode.l10n.t('Could not schedule background maintenance for {0}: {1}.', root, said), show)
      .then((picked) => { if (picked === show) void vscode.commands.executeCommand('gongjubao.showConsole'); });
  }

  async register(repository: Repository): Promise<void> {
    const maintenance = setting<boolean>(MAINTENANCE_SETTING);
    const register = vscode.l10n.t('Register');
    const picked = await safeWindow.showWarningMessage(
      vscode.l10n.t('Register {0} with Scalar?', repository.identity.label),
      { modal: true, detail: this.effects(maintenance) },
      register,
    );
    if (picked !== register) return;
    if (await this.run(registerArgs(repository.root, maintenance), repository.root, vscode.l10n.t('Registering {0} with Scalar', repository.identity.label)) && maintenance) {
      this.scheduled(repository.root);
    }
  }

  async unregister(repository: Repository): Promise<void> {
    const maintained = names(this.maintained, repository.root, this.windows);
    const unregister = vscode.l10n.t('Unregister');
    const picked = await safeWindow.showWarningMessage(
      vscode.l10n.t('Unregister {0} from Scalar?', repository.identity.label),
      {
        modal: true,
        detail: [
          maintained
            ? vscode.l10n.t('Removes scalar.repo and maintenance.repo for this repository from the global git config.')
            : vscode.l10n.t('Removes scalar.repo for this repository from the global git config.'),
          vscode.l10n.t('The repository keys Scalar set stay; Reconfigure or git config --unset changes them. Git\'s file-system monitor daemon keeps running.'),
          maintained ? vscode.l10n.t('The OS scheduler\'s maintenance timers stay; when no repository is maintained any more, you are offered to stop them.') : '',
        ].filter(Boolean).join('\n'),
      },
      unregister,
    );
    if (picked !== unregister) return;
    if (!await this.run(unregisterArgs(repository.root), repository.root, vscode.l10n.t('Unregistering {0} from Scalar', repository.identity.label))) return;
    // Measured (2.56): `scalar unregister` removes maintenance.repo too, but never the OS timers,
    // which serve every maintained repository; `git maintenance stop` removes them for all.
    if (!maintained) return;
    if (this.maintained.length > 0) {
      void safeWindow.showInformationMessage(this.maintained.length === 1
        ? vscode.l10n.t('The OS scheduler\'s git maintenance timers stay: 1 other repository uses them.')
        : vscode.l10n.t('The OS scheduler\'s git maintenance timers stay: {0} other repositories use them.', this.maintained.length));
      return;
    }
    const stop = vscode.l10n.t('Stop Background Maintenance');
    const next = await safeWindow.showInformationMessage(
      vscode.l10n.t('No repository is maintained any more, but the OS scheduler still runs git maintenance hourly, daily and weekly. Stop it (git maintenance stop)?'),
      stop, vscode.l10n.t('Keep'),
    );
    if (next !== stop) return;
    const result = await this.git().run(['maintenance', 'stop'], { cwd: repository.root, intent: 'mutate' });
    if (failed(result)) {
      void safeWindow.showErrorMessage(vscode.l10n.t('git exited with {0}: {1}', result.exitCode, result.stderr.trim()));
    }
  }

  async reconfigure(repository: Repository): Promise<void> {
    const reconfigure = vscode.l10n.t('Reconfigure');
    const picked = await safeWindow.showWarningMessage(
      vscode.l10n.t('Reconfigure {0} with Scalar?', repository.identity.label),
      { modal: true, detail: vscode.l10n.t('scalar reconfigure sets the Scalar keys that are missing again and resets {0}; values you changed in the others stay.', SCALAR_RECONFIGURE_OVERWRITES.join(', ')) },
      reconfigure,
    );
    if (picked !== reconfigure) return;
    await this.run(reconfigureArgs(repository.root), repository.root, vscode.l10n.t('Reconfiguring {0}', repository.identity.label));
  }

  async runMaintenance(repository: Repository): Promise<void> {
    // The command can be run on any row (or with any argument), and
    // `scalar run config|all` on an unregistered repository registers it and schedules maintenance.
    // So `scalar.repo` is read again here rather than trusting the row's mark.
    await this.read();
    if (this.executor && this.mark(repository.root) !== 'registered') {
      // DESIGN.md §9.2, refused before git ran.
      const register = vscode.l10n.t('Register');
      const picked = await safeWindow.showWarningMessage(
        vscode.l10n.t('Run Maintenance was not started: {0} is not registered with Scalar.', repository.identity.label), register);
      if (picked === register) await this.register(repository);
      return;
    }
    const picked = await vscode.window.showQuickPick(
      SCALAR_TASKS.map((task) => ({
        label: task,
        ...(task === 'all' ? { description: vscode.l10n.t('every task; turns background maintenance on') } : {}),
        ...(task === 'config' ? { description: vscode.l10n.t('the recommended keys again; turns background maintenance on') } : {}),
      })),
      { title: vscode.l10n.t('Scalar: Run Maintenance on {0}', repository.identity.label) },
    );
    if (!picked) return;
    const task = picked.label as ScalarTask;
    // `config` and `all` schedule maintenance, so with the setting off they ask first
    // (they would schedule against the user's choice); with it on, that is what Register does too.
    const scheduling = SCALAR_SCHEDULING_TASKS.includes(task);
    if (scheduling && !setting<boolean>(MAINTENANCE_SETTING)) {
      const run = vscode.l10n.t('Run and Schedule Maintenance');
      const answer = await safeWindow.showWarningMessage(
        vscode.l10n.t('Run scalar run {0} on {1} and turn background maintenance on?', task, repository.identity.label),
        {
          modal: true,
          detail: [
            vscode.l10n.t('Global git config: adds maintenance.repo.'),
            vscode.l10n.t('Repository config (shared by every worktree of this repository): sets the recommended Scalar keys again where they are missing.'),
            this.schedulerEffect(),
            vscode.l10n.t('The setting Scalar: Background Maintenance is off; this schedules maintenance anyway.'),
          ].join('\n'),
        },
        run,
      );
      if (answer !== run) return;
    }
    if (await this.run(runArgs(task, repository.root), repository.root, vscode.l10n.t('scalar run {0} on {1}', task, repository.identity.label)) && scheduling) {
      this.scheduled(repository.root);
    }
  }

  /** REQ-GIT-061: Clone with Scalar; opens the working tree, `<enlistment>/src` unless `--no-src`. */
  async clone(): Promise<void> {
    if (!this.executor) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Scalar is not installed beside git or on PATH.'));
      return;
    }
    const url = (await safeWindow.showInputBox({ title: vscode.l10n.t('Clone with Scalar'), prompt: vscode.l10n.t('Repository URL') }))?.trim();
    if (!url) return;
    if (refusedCloneUrl(url)) {
      void safeWindow.showErrorMessage(vscode.l10n.t('A repository URL cannot start with "-": git would read it as an option.'));
      return;
    }
    const parent = (await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, openLabel: vscode.l10n.t('Clone into This Folder') }))?.[0];
    if (!parent) return;
    const enlistment = await cloneTarget(parent.fsPath, url);
    if (enlistment === undefined) return;
    const sparse = vscode.l10n.t('Sparse (top-level files)');
    const full = vscode.l10n.t('Full working tree');
    const shape = await vscode.window.showQuickPick([
      { label: sparse, description: vscode.l10n.t('Scalar\'s default: a cone sparse checkout, blobs fetched on demand') },
      { label: full, description: '--full-clone' },
    ], { title: vscode.l10n.t('Clone with Scalar into {0}', enlistment) });
    if (!shape) return;
    const maintenance = setting<boolean>(MAINTENANCE_SETTING);
    const clone = vscode.l10n.t('Clone');
    const picked = await safeWindow.showWarningMessage(
      vscode.l10n.t('Clone {0} with Scalar into {1}?', url, enlistment),
      { modal: true, detail: `${vscode.l10n.t('The working tree will be {0}. The clone is registered with Scalar:', clonedWorkingTree({ enlistment, noSrc: false }, join))}\n${this.effects(maintenance)}` },
      clone,
    );
    if (picked !== clone) return;
    const options = { url, enlistment, maintenance, full: shape.label === full, noSrc: false };
    const existed = existsSync(enlistment);
    if (!await this.run(cloneArgs(options), parent.fsPath, vscode.l10n.t('Cloning {0} with Scalar', url))) {
      await this.leftover(enlistment, clonedWorkingTree(options, join), existed);
      return;
    }
    if (options.maintenance) this.scheduled(clonedWorkingTree(options, join));
    const tree = vscode.Uri.file(clonedWorkingTree(options, join));
    const open = vscode.l10n.t('Open');
    const add = vscode.l10n.t('Add to Workspace');
    const next = await safeWindow.showInformationMessage(vscode.l10n.t('Cloned into {0}.', tree.fsPath), open, add);
    if (next === open) await vscode.commands.executeCommand('vscode.openFolder', tree);
    if (next === add) vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0, { uri: tree });
    await this.manager.rescan();
  }

  /**
   * A failed clone leaves `<enlistment>/src/.git` and may have started an fsmonitor daemon there.
   * Named; removed on request only when the clone created the folder.
   */
  private async leftover(enlistment: string, tree: string, existed: boolean): Promise<void> {
    if (!existsSync(enlistment)) return;
    if (existed) {
      // Measured (2.56): scalar refuses an existing folder, empty or not, before writing anything.
      void safeWindow.showWarningMessage(vscode.l10n.t('{0} already exists; Scalar clones only into a new folder, and nothing in it was changed.', enlistment));
      return;
    }
    const remove = vscode.l10n.t('Remove Folder');
    const answer = await safeWindow.showInformationMessage(vscode.l10n.t('The failed clone left {0}. Remove it?', enlistment), remove, vscode.l10n.t('Keep'));
    if (answer !== remove) return;
    if (existsSync(join(tree, '.git'))) {
      const done = this.git().ownFolder(tree);
      await this.git().run(['fsmonitor--daemon', 'stop'], { cwd: tree, probe: true }).catch(() => undefined).finally(done);
    }
    rmSync(enlistment, { recursive: true, force: true });
  }

  dispose(): void {
    this.changed.dispose();
    void this.executor?.dispose();
    this.followed?.dispose();
  }
}
