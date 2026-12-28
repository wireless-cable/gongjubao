import * as vscode from 'vscode';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { refuseWhenUntrusted } from '../git/operations';
import { followsLink } from '../git/working-tree';
import { localise } from '../l10n';
import { printable } from '../core/git/delimited';
import {
  IGNORE_TARGETS, ignorePattern, appendPattern, trackedRefusal, gitignoreChoices, ignoreFileBase, type IgnoreTargetId,
} from '../core/ignore/pattern';
import type { RepositoryManager } from '../repository/manager';
import { safeWindow } from '../notify/messages';

/**
 * Adding a path to `.gitignore` or to `.git/info/exclude` (REQ-EDT-030, REQ-EDT-031).
 *
 * The pattern is shown in an editable input box before anything is written, and the file
 * is opened at the new line afterwards. Both matter: an ignore rule is a line in a file
 * the user owns, and one written silently is one they will later find by bisecting.
 */
export class IgnoreActions {
  constructor(private readonly repositories: RepositoryManager) {}

  /**
   * REQ-EDT-031: git consults the ignore files only for paths it is not tracking, so on a
   * tracked file the action would write a line that does nothing.
   */
  private async isTracked(root: string, path: string): Promise<boolean> {
    const result = await this.repositories.git.run(['ls-files', '--error-unmatch', '--', path], { cwd: root });
    return result.exitCode === 0;
  }

  private async isDirectory(uri: vscode.Uri): Promise<boolean> {
    try {
      return (await vscode.workspace.fs.stat(uri)).type === vscode.FileType.Directory;
    } catch {
      // Gone between the click and the command; a file pattern is the safer guess.
      return false;
    }
  }

  private async read(uri: vscode.Uri): Promise<string> {
    try {
      return new TextDecoder().decode(await vscode.workspace.fs.readFile(uri));
    } catch {
      // Neither file has to exist yet — a fresh repository has no `.gitignore`.
      return '';
    }
  }

  /** Where a repository's ignore file lives. */
  private fileFor(located: NonNullable<ReturnType<RepositoryManager['locate']>>, targetId: IgnoreTargetId): vscode.Uri {
    return vscode.Uri.file(`${ignoreFileBase(targetId, located.root, located.repository.gitDir)}/${IGNORE_TARGETS[targetId].file}`);
  }

  /**
   * REQ-EDT-030, REQ-EDT-032: write the pattern for each resource into one of the two
   * ignore files.
   *
   * Several at once, because the Explorer hands over a whole selection and ignoring six
   * build outputs one dialog at a time is not an interaction anyone would choose. They may
   * span repositories, so each repository's patterns go to its own file.
   */
  async add(targetId: IgnoreTargetId, resources: readonly vscode.Uri[]): Promise<void> {
    // Appends to `.gitignore` in the working tree, without going through git, so
    // `GitExecutor`'s trust gate never sees it (REQ-ARC-041).
    if (refuseWhenUntrusted('Add to .gitignore')) return;
    const target = IGNORE_TARGETS[targetId];
    const chosen = resources.length > 0
      ? resources
      : [vscode.window.activeTextEditor?.document.uri].filter((uri): uri is vscode.Uri => uri !== undefined);
    if (chosen.length === 0) {
      void safeWindow.showInformationMessage(vscode.l10n.t('Open or select a file to ignore.'));
      return;
    }

    const outside: string[] = [];
    const tracked: string[] = [];
    /** The names with a line break, which no line of an ignore file can hold. */
    const unnamed: string[] = [];
    /** Repository root → the patterns to add there, with where to write them. */
    const byRepository = new Map<string, { file: vscode.Uri; base: string; patterns: string[] }>();

    for (const resource of chosen) {
      const located = this.repositories.locate(resource);
      if (!located) {
        outside.push(resource.fsPath);
        continue;
      }
      if (refuseWhenUntrusted('Add to .gitignore', undefined, { git: this.repositories.git, root: located.root })) return;
      // REQ-EDT-031: git consults the ignore files only for paths it is not tracking.
      if (await this.isTracked(located.root, located.path)) {
        tracked.push(located.path);
        continue;
      }
      // REQ-EDT-060: one file and more than one .gitignore that could take it: ask which; the pattern is
      // relative to the chosen file's folder. ponytail: a selection of several still goes to the root one.
      let path = located.path;
      let file = this.fileFor(located, targetId);
      if (targetId === 'gitignore' && chosen.length === 1) {
        const choices = gitignoreChoices(located.path, (each) => existsSync(join(located.root, each)));
        if (choices.length > 1) {
          const picked = await vscode.window.showQuickPick(
            choices.map((each) => ({ label: each.file, description: each.existing ? '' : vscode.l10n.t('new'), choice: each })),
            { title: vscode.l10n.t('Add to .gitignore'), placeHolder: vscode.l10n.t('Select the .gitignore that takes the pattern') },
          );
          if (!picked) return;
          path = picked.choice.relative;
          file = vscode.Uri.file(join(located.root, picked.choice.file));
        }
      }
      const pattern = ignorePattern(path, { directory: await this.isDirectory(resource) });
      if (pattern === null) {
        unnamed.push(printable(located.path));
        continue;
      }
      const entry = byRepository.get(located.root) ?? { file, base: ignoreFileBase(targetId, located.root, located.repository.gitDir), patterns: [] };
      entry.patterns.push(pattern);
      byRepository.set(located.root, entry);
    }

    if (outside.length > 0) {
      void safeWindow.showWarningMessage(
        targetId === 'gitignore'
          ? vscode.l10n.t('Add to .gitignore was not started for {0}: not inside a repository GongJuBao tracks.', outside.join(', '))
          : vscode.l10n.t('Add to .git/info/exclude was not started for {0}: not inside a repository GongJuBao tracks.', outside.join(', ')),
      );
    }
    if (unnamed.length > 0) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Not added to {0}: {1}. A name with a line break cannot be in an ignore file.', target.label, unnamed.join(', ')));
    }
    // REQ-EDT-032: in the Explorer a `when` clause cannot ask a path's git status, so the
    // entry is offered on a tracked file and refuses here, in full, rather than being
    // hidden. The requirement settles it that way for the Explorer alone.
    if (tracked.length > 0) {
      // **Awaited, and it is the only modal here that was not.** A modal is a demand for
      // acknowledgement, and the flow below opens a second dialog the moment this one is
      // fired — so `void` put two dialogs on screen at once and let the second win. It also
      // left the rejection unhandled: `void` discards the promise without handling it, and
      // VS Code *rejects* a modal where there is no user to answer it, which is every tier-2
      // run. The `default` label's log carried
      // `rejected promise not handled within 1 second: DialogService: refused to show dialog
      // in tests` for exactly this line. The other 171 `void show*Message` calls are
      // non-modal and resolve, so this was the one of its kind.
      //
      // The rejection is tolerated rather than propagated: it means *this environment cannot
      // show a modal*, which is true of every test host and of nothing a user sees. Letting
      // it out of the command would turn that into "command failed" for a refusal that was
      // correctly raised, and the flow below is about the other, untracked files anyway.
      await safeWindow.showWarningMessage(localise(trackedRefusal(tracked)), { modal: true })
        .then(undefined, () => undefined);
    }
    if (byRepository.size === 0) return;

    // REQ-EDT-030: the exact patterns, before anything is written. One is editable,
    // because a derived pattern is a starting point rather than a decision made on the
    // user's behalf; several are confirmed as a list, because an input box per file is
    // not a choice anyone would make either.
    const all = [...byRepository.values()].flatMap((entry) => entry.patterns);
    if (all.length === 1) {
      const [entry] = [...byRepository.values()];
      const confirmed = await safeWindow.showInputBox({
        title: vscode.l10n.t('Add to {0}', target.label),
        prompt: vscode.l10n.t('This line will be added to {0} — {1}.', vscode.workspace.asRelativePath(entry?.file as vscode.Uri, true), target.audience),
        value: all[0] as string,
        validateInput: (value) => (value.trim() === '' ? 'An ignore pattern cannot be empty.' : undefined),
      });
      if (confirmed === undefined) return;
      if (entry) entry.patterns = [confirmed.trim()];
    } else {
      const proceed = await safeWindow.showWarningMessage(
        vscode.l10n.t('Add {0} patterns to {1}?', all.length, target.label),
        { modal: true, detail: `${all.join('\n')}\n\n${target.audience}.` },
        'Add',
      );
      if (proceed !== 'Add') return;
    }

    // a file written with a plain write must not follow a link out of its repository.
    const linked = [...byRepository.values()].find((entry) => followsLink(entry.base, entry.file.fsPath));
    if (linked) {
      void safeWindow.showWarningMessage(vscode.l10n.t('Adding to {0} was not started: {1} is a symbolic link or lies behind one, and the line would be written into the file it points at. Nothing was changed.', target.label, linked.file.fsPath));
      return;
    }

    let firstWritten: { file: vscode.Uri; line: number } | undefined;
    let already = 0;
    for (const entry of byRepository.values()) {
      let text = await this.read(entry.file);
      for (const pattern of entry.patterns) {
        const result = appendPattern(text, pattern);
        if (!result.added) already += 1;
        text = result.text;
        firstWritten ??= { file: entry.file, line: result.line };
      }
      await vscode.workspace.fs.writeFile(entry.file, new TextEncoder().encode(text));
    }

    if (firstWritten) await this.reveal(firstWritten.file, firstWritten.line);
    if (already > 0) {
      void safeWindow.showInformationMessage(
        already === all.length
          ? `Already in ${target.label}.`
          : `${already} of ${all.length} patterns were already in ${target.label}.`,
      );
    }

    // A file's badge changes from unversioned to ignored, so the status it was judged on
    // has to be re-read rather than assumed.
    await this.repositories.rescan();
  }

  /** Open the ignore file at the line that was added, so the change is seen, not assumed. */
  private async reveal(file: vscode.Uri, line: number): Promise<void> {
    const document = await vscode.workspace.openTextDocument(file);
    const editor = await vscode.window.showTextDocument(document, { preview: true });
    const position = new vscode.Position(Math.min(line, Math.max(0, document.lineCount - 1)), 0);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  }
}
