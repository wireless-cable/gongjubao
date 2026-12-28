import * as vscode from 'vscode';
import { readOnlyRefusal } from '../core/git/invocation';
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, posix } from 'node:path';
import {
  readTools, toolsFor, substituteArgs, exitCodePolicy, MERGE_SUCCEEDED_QUESTION,
  type ExternalTool,
  programOnPath,
} from '../core/diff/external';
import { containedPath } from '../core/git/containment';
import { workingEntry } from '../git/working-tree';
import { refuseWhenUntrusted } from '../git/operations';
import { isExecutable } from '../git/locator';
import { read } from '../settings';
import type { RepositoryManager } from '../repository/manager';
import { safeWindow } from '../notify/messages';

/**
 * Launching a configured external diff or merge tool (REQ-DIF-023).
 *
 * **One of three spawn sites, with the git executor and `src/log/signature-trust.ts` (gpg, REQ-LOG-137).**
 * It is here rather than routed through `GitExecutor` because that class exists
 * to run *git*: it prepends `baseArgs`, pins a git-specific environment, serialises per
 * repository and refuses mutations in an untrusted workspace. None of that is right for an
 * arbitrary program, and bending it to be would make the git path harder to reason about.
 *
 * What the three spawn sites share is the property that matters: **no `shell: true`**. The
 * tool's command and arguments are separate argv elements, so a file path containing a
 * space, a semicolon or a quote is one argument and stays one argument.
 *
 * The command itself is user configuration — a setting naming a program to run is a
 * program the user asked to run: the tool tables are `machine`-scoped, so a repository cannot name one, and a
 * configured tool is simply offered (no `externalTools.enabled` switch). The
 * substituted *paths* are the untrusted half, and they are values, never syntax.
 */
export class ExternalTools {
  constructor(private readonly repositories: RepositoryManager) {}

  /**
   * REQ-DIF-060: HEAD, Staged and Local in the first `externalTools.diff` tool configured for the
   * file, when the workspace is trusted: `%1` is HEAD, `%3` (the base) Staged, `%2` Local. Returns
   * `false` — having said why — when the caller should open the tab instead.
   *
   * HEAD and Staged are written to a temporary directory that is removed when the tool exits;
   * Local is the real file, so what is saved in the tool is the working copy (a symbolic link: `localFile`).
   * Not awaited to the end: the tool stays open as long as the user likes.
   */
  async threeWay(root: string, path: string): Promise<boolean> {
    const contained = containedPath(path);
    if (!contained) return false;
    const fallback = (reason: string): false => {
      void safeWindow.showInformationMessage(reason);
      return false;
    };
    // REQ-ARC-041: no program is started on repository content in an untrusted workspace.
    if (!this.repositories.git.trusts(root)) {
      return fallback(vscode.workspace.isTrusted
        ? vscode.l10n.t('The comparison opens here, and the external diff tool was not started. {0}.', readOnlyRefusal(root))
        : vscode.l10n.t('The external diff tool is not started in an untrusted workspace; the comparison opens here instead.'));
    }
    const tool = toolsFor(readTools(read<unknown>('externalTools.diff')), contained)[0];
    const program = tool ? programOnPath(tool.command, process.env.PATH ?? '', isExecutable) : null;
    if (!tool || !program) {
      const openSettings = vscode.l10n.t('Open Settings');
      const reason = tool
        ? vscode.l10n.t('The external diff tool {0} was not found, so the comparison opens here.', tool.command)
        : vscode.l10n.t('No external diff tool is configured for {0}, so the comparison opens here.', contained);
      // Not awaited: the caller opens the tab now, the button stays on the message.
      void safeWindow.showInformationMessage(reason, openSettings).then((picked) => picked === openSettings
        ? vscode.commands.executeCommand('workbench.action.openSettings', '@id:gongjubao.externalTools.diff')
        : undefined);
      return false;
    }

    const at = workingEntry(root, contained);
    if (at === null) {
      return fallback(vscode.l10n.t('The external diff tool was not started: {0} leaves the repository through a symbolic link. The comparison opens here instead.', contained));
    }
    const directory = await mkdtemp(join(tmpdir(), 'gongjubao-three-way-'));
    const name = posix.basename(contained);
    const head = join(directory, `HEAD-${name}`);
    const staged = join(directory, `Staged-${name}`);
    // Absent from HEAD or the index is a file added since, compared against nothing.
    await writeFile(head, await this.contentAt(root, 'HEAD', contained) ?? Buffer.alloc(0));
    await writeFile(staged, await this.contentAt(root, ':0', contained) ?? Buffer.alloc(0));
    const args = substituteArgs(tool.args, { left: head, right: await localFile(at, directory, name), base: staged });
    // Started means spawned: a tool that is on the PATH but cannot start falls back to the tab
    // rather than leaving the user with an error and nothing open.
    const child = spawn(program, args, { cwd: root, windowsHide: true });
    const started = await new Promise<boolean>((resolve) => {
      child.once('spawn', () => resolve(true));
      child.once('error', () => resolve(false));
    });
    const cleanUp = () => void rm(directory, { recursive: true, force: true });
    if (!started) {
      cleanUp();
      return fallback(vscode.l10n.t('{0} could not be started, so the comparison opens here.', tool.name));
    }
    child.once('close', cleanUp);
    return true;
  }

  async diff(uri: vscode.Uri | undefined): Promise<void> {
    await this.launch(uri, 'diff');
  }

  async merge(uri: vscode.Uri | undefined): Promise<void> {
    await this.launch(uri, 'merge');
  }

  private async launch(uri: vscode.Uri | undefined, kind: 'diff' | 'merge'): Promise<void> {
    if (!uri) return;
    // REQ-ARC-041: in an untrusted workspace every mutating command is disabled, and the
    // manifest promises exactly that. This spawns a program against repository content,
    // and the merge case passes the **working-tree file** as `%4`, so the tool writes to
    // it. The class's own note above says `GitExecutor` "refuses mutations in an untrusted
    // workspace" as the reason not to route through it — and then did not add the
    // equivalent gate. Found by the sweep at 36 packages.
    //
    // The tool tables are `scope: machine`, so a repository cannot choose the *program*; a configured
    // tool is offered, and an untrusted workspace still runs none.
    const untrusted = kind === 'merge'
      ? vscode.l10n.t('The external merge tool does not run in an untrusted workspace. Trust this folder to enable it.')
      : vscode.l10n.t('The external diff tool does not run in an untrusted workspace. Trust this folder to enable it.');
    const target = this.repositories.locate(uri);
    const action = kind === 'merge' ? 'The external merge tool' : 'The external diff tool';
    if (refuseWhenUntrusted(action, untrusted, target && { git: this.repositories.git, root: target.root })) return;
    const contained = target ? containedPath(target.path) : null;
    if (!target || !contained) return;

    const candidates = toolsFor(readTools(read<unknown>(`externalTools.${kind}`)), contained);
    if (candidates.length === 0) {
      void safeWindow.showInformationMessage(kind === 'merge'
        ? vscode.l10n.t('No external merge tool is configured for {0}.', contained)
        : vscode.l10n.t('No external diff tool is configured for {0}.', contained));
      return;
    }
    const tool = candidates.length === 1
      ? candidates[0] as ExternalTool
      : (await vscode.window.showQuickPick(
          candidates.map((candidate) => ({ label: candidate.name, tool: candidate })),
          { title: kind === 'merge' ? vscode.l10n.t('External merge tool') : vscode.l10n.t('External diff tool') },
        ))?.tool;
    if (!tool) return;

    // The versions are written to a temporary directory rather than handed to the tool as git
    // revisions: an external tool opens files, and `HEAD:src/a.ts` is not one. As bytes: read as
    // text, a Latin-1 or binary side came back with U+FFFD, and a tool copying it wrote that into
    // the working-tree file.
    const name = posix.basename(contained);
    // The tool writes to the path it is given and follows a symbolic link there: a merge is refused, as the merge view
    // refuses it, and a diff gets a copy of the link's text (`localFile`).
    const at = workingEntry(target.root, contained);
    if (at === null) {
      void safeWindow.showWarningMessage(kind === 'merge'
        ? vscode.l10n.t('The external merge tool was not started: {0} leaves the repository through a symbolic link. Nothing was changed.', contained)
        : vscode.l10n.t('The external diff tool was not started: {0} leaves the repository through a symbolic link. Nothing was changed.', contained));
      return;
    }
    if (kind === 'merge' && 'link' in at) {
      void safeWindow.showWarningMessage(vscode.l10n.t(
        'The external merge tool was not started: {0} is a symbolic link, and the result would be written into the file it points at. Nothing was changed. Keep one side from the conflicts list.', contained));
      return;
    }
    const sides = kind === 'merge'
      // A merge gets yours (`:2`) and theirs (`:3`) as git stored them, and the working-tree file
      // only as `%4`: as `%2` it was the file with its markers, and theirs never reached the tool.
      ? { left: await this.contentAt(target.root, ':2', contained), right: await this.contentAt(target.root, ':3', contained) }
      : { left: await this.contentAt(target.root, 'HEAD', contained) ?? Buffer.alloc(0), right: null };
    if (kind === 'merge' && (sides.left === null || sides.right === null)) {
      void safeWindow.showInformationMessage(vscode.l10n.t(
        '{0} has no version on one side of the conflict, so there is nothing for a merge tool to merge. Keep one side from the conflicts list.', contained));
      return;
    }
    const directory = await mkdtemp(join(tmpdir(), 'gongjubao-'));
    try {
      const file = await localFile(at, directory, name);
      const left = join(directory, `${kind === 'merge' ? 'YOURS' : 'HEAD'}-${name}`);
      await writeFile(left, sides.left as Buffer);
      const right = sides.right ? join(directory, `THEIRS-${name}`) : file;
      if (sides.right) await writeFile(right, sides.right);
      const base = kind === 'merge' ? join(directory, `BASE-${name}`) : undefined;
      // No base is an add/add conflict, which a tool merges against an empty file.
      if (base) await writeFile(base, await this.contentAt(target.root, ':1', contained) ?? Buffer.alloc(0));

      const args = substituteArgs(tool.args, {
        left, right, ...(base ? { base } : {}), output: file,
      });
      const code = await this.run(tool.command, args, target.root);

      if (kind === 'merge') await this.confirmMerge(tool, code);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  /**
   * `path` at `revision` as git would check it out, or null when it has none there: a tool compares it with the working
   * file or merges it into that file, which has the same form (its filters, its encoding, its line ends).
   */
  private async contentAt(root: string, revision: string, path: string): Promise<Buffer | null> {
    const chunks: Buffer[] = [];
    const result = await this.repositories.git.run(['cat-file', '--filters', `${revision}:${path}`], {
      cwd: root,
      onStdoutBytes: (chunk) => void chunks.push(chunk),
    });
    return result.exitCode === 0 ? Buffer.concat(chunks) : null;
  }

  /** Spawn the tool. No shell, so every path stays exactly one argument. */
  private run(command: string, args: readonly string[], cwd: string): Promise<number | null> {
    // never a program of the same name in the repository, which Windows would look in first.
    const program = programOnPath(command, process.env.PATH ?? '', isExecutable);
    if (program === null) {
      void safeWindow.showErrorMessage(vscode.l10n.t('Could not launch {0}.', command));
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      const child = spawn(program, [...args], { cwd, windowsHide: true });
      child.on('error', () => {
        void safeWindow.showErrorMessage(vscode.l10n.t('Could not launch {0}.', command));
        resolve(null);
      });
      child.on('close', (code) => resolve(code));
    });
  }

  /**
   * REQ-DIF-023's "trust process exit code".
   *
   * Off by default, and the default is the interesting half: several merge tools exit 0
   * when their window is closed without saving anything. Trusting that would mark a
   * conflict resolved that is not, which is a data-loss shape rather than an inconvenience.
   */
  private async confirmMerge(tool: ExternalTool, code: number | null): Promise<void> {
    if (exitCodePolicy(tool) === 'trust') {
      // `String(code)` rather than a coalesce: a null exit code means the tool was killed
      // by a signal, and the message says "exited with null". Localising is not the place to
      // decide it should say something else.
      if (code !== 0) {
        void safeWindow.showWarningMessage(vscode.l10n.t('Could not run {0}: it exited with {1}.', tool.name, String(code)));
      }
      return;
    }
    const answer = await safeWindow.showInformationMessage(
      MERGE_SUCCEEDED_QUESTION, { modal: true }, 'Yes', 'No',
    );
    if (answer !== 'Yes') {
      void safeWindow.showInformationMessage(vscode.l10n.t('Left unresolved. The file is unchanged in the index.'));
    }
  }
}

/**
 * The working side a diff tool gets: the file, which the tool may save, or for a symbolic link a read-only copy of its
 * text in `directory`, which is what git compares.
 */
async function localFile(at: NonNullable<ReturnType<typeof workingEntry>>, directory: string, name: string): Promise<string> {
  if ('file' in at) return at.file;
  const copy = join(directory, `LINK-${name}`);
  await writeFile(copy, at.bytes, { mode: 0o444 });
  return copy;
}
