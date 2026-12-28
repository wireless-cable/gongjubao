import * as vscode from 'vscode';
import { gitReason } from '../core/git/delimited';
import { basename, isAbsolute, join, sep } from 'node:path';
import { lstatSync, mkdtempSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { abortOn, refuseWhenUntrusted } from '../git/operations';
import { resolveAt } from '../core/repository/discovery';
import { real } from './folder-trust';
import { gitDeadlineMs } from '../core/git/deadline';
import type { GitExecutor } from '../git/executor';
import type { RepositoryManager } from './manager';
import { gitProgress, safeWindow } from '../notify/messages';
import {
  OBJECT_FORMATS, REF_FORMATS, formatSupport, preselected, PROBE_FORMATS, PROBE_INIT, initArgs, cloneArgs, remoteObjectFormat, cloneFolderName, lsRemoteTarget, refusedTransport, isCloneFolderName, isPlainCloneName,
  type FormatSupport,
} from '../core/git/new-repository';
import { refusedCloneUrl } from '../core/git/scalar';
import { storageElsewhere } from '../core/review/sandbox';

/**
 * Initialize Repository and Clone, each offering the object and ref formats git knows (REQ-GIT-051).
 */

interface FormatItem extends vscode.QuickPickItem { format: string }

/** What the installed git's `<subcommand> -h` lists. Older gits exit 129 there; the text is on stdout either way. */
async function support(git: GitExecutor, cwd: string, env: Record<string, string>, subcommand: 'init' | 'clone'): Promise<FormatSupport> {
  let out = '';
  await git.run([subcommand, '-h'], { cwd, env, onStdout: (chunk) => (out += chunk), onStderr: (chunk) => (out += chunk) });
  return formatSupport(out);
}

/** One format, preselected to git's own; undefined when cancelled. */
async function pick(title: string, formats: readonly string[], chosen: string, detail?: string): Promise<string | undefined> {
  const items: FormatItem[] = formats.map((format) => ({
    label: format,
    format,
    ...(format === chosen ? { description: vscode.l10n.t('git\'s default here') } : {}),
  }));
  items.sort((a, b) => Number(b.format === chosen) - Number(a.format === chosen));
  const picked = await vscode.window.showQuickPick(items, { title, ...(detail ? { placeHolder: detail } : {}) });
  return picked?.format;
}

function reportFailure(result: { exitCode: number; stderr: string; cancelled: boolean }, what: string): boolean {
  if (result.exitCode === 0) return false;
  // REQ-GIT-025: git's own words and exit code.
  if (!result.cancelled) void safeWindow.showErrorMessage(vscode.l10n.t('Could not {0}: {1}.', what, gitReason(result)));
  return true;
}

/** REQ-GIT-051: a format the installed git does not know is not offered, and the reason is stated. */
function notOffered(flags: string[], detected?: string): void {
  const flagList = flags.join(', ');
  void safeWindow.showInformationMessage(detected
    ? vscode.l10n.t('The installed git does not know {0}, so it was not offered; git uses its own default. {1}', flagList, detected)
    : vscode.l10n.t('The installed git does not know {0}, so it was not offered; git uses its own default.', flagList));
}

/**
 * A folder chosen inside a hostile repository lent its
 * local config (`core.sshCommand`, `url.*.insteadOf` with `protocol.ext.allow`) to `ls-remote`, which
 * ran the program (measured). The probes before a clone or an init run from a fresh empty directory
 * whose parent is a discovery ceiling, so no repository's config is read; only `git init` and
 * `git clone` themselves run where the user chose (the clone reads no enclosing config, measured).
 */
async function inNeutralDirectory<T>(git: GitExecutor, command: string, body: (cwd: string, env: Record<string, string>) => Promise<T>): Promise<T | undefined> {
  // A TMPDIR that does not exist (relative ones resolve against the window's own working directory)
  // stops here, before any git runs, and says so.
  let base: string, cwd: string;
  try {
    base = realpathSync(tmpdir());
    cwd = mkdtempSync(join(base, 'gongjubao-probe-'));
  } catch (error) {
    void safeWindow.showErrorMessage(vscode.l10n.t('{0} was not started: no empty directory could be made in the temporary directory "{1}" (TMPDIR): {2}.', command, tmpdir(), (error as Error).message));
    return undefined;
  }
  const done = git.ownFolder(cwd);
  try {
    return await body(cwd, { GIT_CEILING_DIRECTORIES: base });
  } finally {
    done();
    // On Windows a file of the git that just ended can still be held for a moment.
    await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
  }
}

/** Whether anything has this path, a link that leads nowhere included. */
function taken(path: string): boolean {
  return lstatSync(path, { throwIfNoEntry: false }) !== undefined;
}

/**
 * The new folder in `parent` that a clone of `url` goes into, as git names it. When that name is not one for a new folder,
 * or is there already, the person gives one; undefined when they give none.
 */
export async function cloneTarget(parent: string, url: string): Promise<string | undefined> {
  const named = cloneFolderName(url);
  if (isPlainCloneName(named) && !taken(join(parent, named))) return join(parent, named);
  const problem = (name: string): string | undefined => {
    if (!isCloneFolderName(name)) return vscode.l10n.t('A clone cannot go into a folder of this name.');
    return taken(join(parent, name)) ? vscode.l10n.t('{0} is in {1} already.', name, parent) : undefined;
  };
  const name = await safeWindow.showInputBox({
    title: vscode.l10n.t('Folder of the clone'),
    prompt: vscode.l10n.t('Name of the new folder in {0}', parent),
    value: isCloneFolderName(named) ? named : '',
    ignoreFocusOut: true,
    validateInput: problem,
  });
  return name && problem(name) === undefined ? join(parent, name) : undefined;
}

export function registerNewRepository(manager: RepositoryManager, git: () => GitExecutor): vscode.Disposable[] {
  /**
   * What the installed git offers for `subcommand` and what it would pick, asked from a neutral directory: the formats of an
   * empty repository made there. `git init` and `clone` read no repository's own config (measured), so the answer is the
   * same where the person makes the new one. When git cannot make it, nothing is preselected. Nor when a variable puts the
   * references or the objects at a path (`<format>://<path>`): git would write them there, in a folder of the person.
   */
  const probe = async (cwd: string, env: Record<string, string>, subcommand: 'init' | 'clone') => {
    const knows = await support(git(), cwd, env, subcommand);
    if (storageElsewhere('', '', process.env)) return { knows, chosen: preselected('') };
    const at = join(cwd, 'defaults');
    const made = (await git().run(PROBE_INIT(at), { cwd, env, probe: true })).exitCode === 0;
    return { knows, chosen: preselected(made ? await git().text(PROBE_FORMATS, { cwd: at, env }) : '') };
  };

  const init = vscode.commands.registerCommand('gongjubao.initRepository', async () => {
    const here = vscode.workspace.workspaceFolders?.[0]?.uri;
    const folder = (await vscode.window.showOpenDialog({
      canSelectFolders: true, canSelectFiles: false, canSelectMany: false,
      openLabel: vscode.l10n.t('Initialize'), ...(here ? { defaultUri: here } : {}),
    }))?.[0]?.fsPath;
    if (!folder) return;
    // A folder that is a repository already: git changes it, and does not make one.
    // One that is withheld above the folder does not count: the new one is not a part of it.
    const isRepository = resolveAt(manager.trust.files, folder) !== null || manager.trust.withheldFrom(folder)?.root === real(folder);
    if (isRepository && refuseWhenUntrusted('Initialize Repository', undefined, { git: git(), root: folder })) return;
    const probed = await inNeutralDirectory(git(), vscode.l10n.t('Initialize Repository'), (cwd, env) => probe(cwd, env, 'init'));
    if (!probed) return;
    const { knows, chosen } = probed;
    const object = knows.objectFormat
      ? await pick(vscode.l10n.t('Object format (hash) of the new repository'), OBJECT_FORMATS, chosen.object)
      : '';
    if (object === undefined) return;
    const ref = knows.refFormat
      ? await pick(vscode.l10n.t('Ref format of the new repository'), REF_FORMATS, chosen.ref)
      : '';
    if (ref === undefined) return;
    const unknown = [...(knows.objectFormat ? [] : ['--object-format']), ...(knows.refFormat ? [] : ['--ref-format'])];
    if (unknown.length) notOffered(unknown);
    if (reportFailure(await git().run(initArgs(folder, { object, ref }), { cwd: folder, intent: 'mutate' }), vscode.l10n.t('create a repository in {0}', folder))) return;
    await manager.rescan();
  });

  // No URL argument: only the person types what is cloned, never a command link or another extension.
  const clone = vscode.commands.registerCommand('gongjubao.cloneRepository', async () => {
    const url = await safeWindow.showInputBox({
      title: vscode.l10n.t('Clone'), prompt: vscode.l10n.t('Repository URL or path'), ignoreFocusOut: true,
    });
    if (!url?.trim()) return;
    // `--` is before the URL in both git calls; a leading `-` is refused anyway, as Clone with Scalar does.
    if (refusedCloneUrl(url.trim())) {
      void safeWindow.showErrorMessage(vscode.l10n.t('A repository URL cannot start with "-": git would read it as an option.'));
      return;
    }
    if (refusedTransport(url.trim())) {
      void safeWindow.showErrorMessage(vscode.l10n.t('The fd:: transport is not offered: it talks to file descriptors this window never opened.'));
      return;
    }
    const parent = (await vscode.window.showOpenDialog({
      canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: vscode.l10n.t('Clone Here'),
    }))?.[0]?.fsPath;
    if (!parent) return;
    const target = await cloneTarget(parent, url.trim());
    if (target === undefined) return;
    // The object format is the remote's: shown as detected, not asked for. Read from a neutral directory,
    // cancellable and within the executor's deadline.
    const asked = await inNeutralDirectory(git(), vscode.l10n.t('Clone Repository'), async (cwd, env) => safeWindow.withProgress(
      { location: vscode.ProgressLocation.Notification, title: vscode.l10n.t('Reading {0}', url.trim()), cancellable: true },
      async (_progress, token) => {
        let listed = '';
        await git().run(['ls-remote', '--', lsRemoteTarget(url.trim(), parent, isAbsolute, sep)], {
          cwd, env, onStdout: (chunk) => (listed += chunk),
          signal: AbortSignal.any([abortOn(token), AbortSignal.timeout(gitDeadlineMs())]),
        });
        if (token.isCancellationRequested) return undefined;
        return { remote: remoteObjectFormat(listed), ...(await probe(cwd, env, 'clone')) };
      }));
    if (!asked) return;
    const { remote, knows, chosen } = asked;
    const detected = remote
      ? vscode.l10n.t('The remote\'s object format is {0}.', remote)
      : vscode.l10n.t('The remote\'s object format could not be read (no refs listed); git takes the remote\'s.');
    let ref = '';
    if (knows.refFormat) {
      const picked = await pick(vscode.l10n.t('Ref format of the clone'), REF_FORMATS, chosen.ref, detected);
      if (picked === undefined) return;
      ref = picked;
    } else {
      notOffered(['--ref-format'], detected);
    }
    // git clones into an empty folder too, and the folder can be there since the questions.
    if (taken(target)) {
      void safeWindow.showErrorMessage(vscode.l10n.t('{0} is in {1} already.', basename(target), parent));
      return;
    }
    const result = await gitProgress(
      { title: vscode.l10n.t('Cloning into {0}', target) },
      () => git().run(cloneArgs(url.trim(), target, ref), { cwd: parent, intent: 'mutate' }),
    );
    if (reportFailure(result, vscode.l10n.t('clone into {0}', target))) return;
    const open = vscode.l10n.t('Open');
    if (await safeWindow.showInformationMessage(vscode.l10n.t('Cloned into {0}.', target), open) === open) {
      await vscode.commands.executeCommand('vscode.openFolder', vscode.Uri.file(target), { forceNewWindow: true });
    }
  });

  return [init, clone];
}
