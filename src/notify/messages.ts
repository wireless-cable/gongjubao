import * as vscode from 'vscode';
import { readOnlyFolder } from '../core/git/invocation';
import { redactUrls } from '../core/git/redact';
import { shownText } from '../core/l10n/shown';
import { NOT_DRAWN_IN_TEXT } from '../core/review/quote';
import { afterClock } from '../core/notify/after-clock';

/**
 * The one way this extension shows a notification or a modal.
 *
 * Messages interpolate git's output and names from the repository or the remote — stderr lines,
 * a hook's `remote:` lines, branch, tag, remote and file names, commit subjects — and VS Code turns
 * `[text](command:…)` in a message into a link that runs the command. The message and a modal's
 * `detail` go through `shownMessage` here, so no caller has to remember which of its pieces were
 * someone else's. Button labels are not changed: callers compare the answer with their own label.
 * `vscode.window` is read at each call, so a test that stubs it sees the sanitised text.
 */
/**
 * A modal's `detail` is set with `innerText` (VS Code 1.142's dialog), so it is never a link; the cap
 * is about size only, and a list a confirmation must give whole (every one of 1500 tag
 * names, IT-SYN-002) fits. ponytail: a longer list ends in `…`; the message still says the count.
 */
export const DETAIL_MAX = 64 * 1024;

/**
 * Text for a message, a dialog, a progress or an input box: no link of someone else (`shownText`), and no password or token
 * of an address (`redactUrls`), which first, so that a cut does not leave one half of it.
 */
export const shownMessage = (text: string, max?: number): string => shownText(redactUrls(text), max);

/** `shownMessage` for a notification and a line of progress, which can have ordinary text of git or of a commit in them. */
const saidMessage = (text: string): string => shownText(redactUrls(text), undefined, NOT_DRAWN_IN_TEXT);

/** A modal is a question, and the names in it decide: each hidden character shows. */
const wordsFor = (rest: readonly unknown[]) =>
  (rest.some((item) => typeof item === 'object' && item !== null && 'modal' in item && item.modal === true) ? shownMessage : saidMessage);

const safeOptions = (item: unknown): unknown => {
  if (typeof item !== 'object' || item === null || !('detail' in item)) return item;
  const { detail } = item as { detail?: unknown };
  return typeof detail === 'string' ? { ...item, detail: shownMessage(detail, DETAIL_MAX) } : item;
};

function wrap<F extends (message: string, ...rest: never[]) => Thenable<unknown>>(pick: () => F): F {
  return ((message: string, ...rest: unknown[]) => {
    const show = pick() as unknown as (message: string, ...rest: unknown[]) => Thenable<unknown>;
    const readOnly = readOnlyFolder(message);
    if (readOnly === undefined) return show(wordsFor(rest)(message), ...rest.map(safeOptions));
    // Refused because the repository is read-only: Add Repository on its folder asks for the trust.
    const trust = vscode.l10n.t('Trust Repository…');
    return show(wordsFor(rest)(message), ...rest.map(safeOptions), trust).then((picked) => {
      if (picked !== trust) return picked;
      void vscode.commands.executeCommand('gongjubao.addRepository', readOnly);
      return undefined;
    });
  }) as unknown as F;
}

/**
 * `withProgress` with its title and every `progress.report` message through `shownMessage`: VS Code
 * 1.142 link-parses progress messages too (`$startProgress` sets `legacyExtensionLinkParsing`), and
 * callers report git's stderr there line by line.
 */
function withProgress<R>(
  options: vscode.ProgressOptions,
  task: (progress: vscode.Progress<{ message?: string; increment?: number }>, token: vscode.CancellationToken) => Thenable<R>,
): Thenable<R> {
  const safe = options.title === undefined ? options : { ...options, title: shownMessage(options.title) };
  return vscode.window.withProgress(safe, (progress, token) => task({
    report: (value) => progress.report(value.message === undefined ? value : { ...value, message: saidMessage(value.message) }),
  }, token));
}

/**
 * DESIGN §8.1: each named tree view's own progress bar while `work` runs, once it has
 * run past the waiting clock (`afterClock`); nothing else, no `TreeView.message`.
 */
export function viewProgress<T>(viewIds: readonly string[], work: Promise<T>): Promise<T> {
  return afterClock(work, (until) => {
    for (const viewId of viewIds) void withProgress({ location: { viewId } }, () => until);
  });
}

/** The views that draw a repository's state: the Repositories list and the Changes tree. */
export const STATE_VIEWS = ['gongjubao.repositories', 'gongjubao.changes'] as const;

/**
 * What a git command's progress notification is told (`gitProgress`): `report` as `vscode.Progress`'s, so a
 * task written for `withProgress` takes it as it is.
 */
export interface GitProgress extends vscode.Progress<{ message?: string; increment?: number }> {
  /** The step, or git's latest stderr line; sanitised here. */
  say(text: string): void;
  /** What the command waits for in its repository's queue (`RunOptions.onWait`), or null once it runs. */
  wait(ahead: string | null): void;
}

/** The link a git command's notification carries to the Git console. Ours, so never sanitised. */
export const SHOW_GIT_CONSOLE_LINK = (): string => `[${vscode.l10n.t('Show Git Console')}](command:gongjubao.showConsole)`;

/** How often the seconds in a git command's notification are brought up to date. */
export const PROGRESS_TICK_MS = 5000;

/**
 * A progress notification for a git command a person waits on: the step or git's latest
 * line, the seconds it has run, and *Show Git Console*, where the command's lines are written as they
 * come. A progress notification takes no buttons, so the link is in the message; git's text is
 * sanitised before it is put beside it. No-break spaces keep `·` with the link, so a
 * wrapped message never starts a line with it.
 */
export function gitProgress<R>(
  options: { title: string; cancellable?: boolean },
  task: (progress: GitProgress, token: vscode.CancellationToken) => Thenable<R>,
): Thenable<R> {
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: shownMessage(options.title), cancellable: options.cancellable === true },
    async (progress, token) => {
      const started = Date.now();
      let text = '';
      const render = (increment?: number) => {
        const seconds = vscode.l10n.t('{0}s', Math.floor((Date.now() - started) / 1000));
        const message = text === ''
          ? vscode.l10n.t('{0}\u00a0·\u00a0{1}', seconds, SHOW_GIT_CONSOLE_LINK())
          : vscode.l10n.t('{0} — {1}\u00a0·\u00a0{2}', saidMessage(text), seconds, SHOW_GIT_CONSOLE_LINK());
        progress.report({ message, ...(increment !== undefined ? { increment } : {}) });
      };
      render();
      const ticking = setInterval(() => render(), PROGRESS_TICK_MS);
      try {
        return await task({
          report: (value) => {
            if (value.message !== undefined) text = value.message;
            render(value.increment);
          },
          say: (line) => { text = line; render(); },
          wait: (ahead) => { text = ahead === null ? '' : vscode.l10n.t('Waiting for {0} to finish…', ahead); render(); },
        }, token);
      } finally {
        clearInterval(ticking);
      }
    });
}

/**
 * `showInputBox` with its prompt and the answers of `validateInput` as messages: VS Code draws both with the link parser of
 * its messages (`renderQuickInputDescription`), and both are plain text here. The title, the placeholder, the value and the
 * rows of a quick pick are plain text in VS Code.
 */
function showInputBox(options: vscode.InputBoxOptions = {}, token?: vscode.CancellationToken): Thenable<string | undefined> {
  const { prompt, validateInput } = options;
  const safe = (said: string | vscode.InputBoxValidationMessage | null | undefined) => (typeof said === 'string' ? shownMessage(said)
    : said ? { ...said, message: shownMessage(said.message) } : said);
  return vscode.window.showInputBox({
    ...options,
    ...(prompt === undefined ? {} : { prompt: shownMessage(prompt) }),
    ...(validateInput === undefined ? {} : {
      validateInput: (value: string) => {
        const said = validateInput(value);
        return typeof said === 'object' && said !== null && 'then' in said ? said.then(safe) : safe(said);
      },
    }),
  }, token);
}

export const safeWindow = {
  showInputBox,
  showErrorMessage: wrap(() => vscode.window.showErrorMessage),
  showWarningMessage: wrap(() => vscode.window.showWarningMessage),
  showInformationMessage: wrap(() => vscode.window.showInformationMessage),
  withProgress,
};
