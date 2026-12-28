import { message as phrase } from '../core/l10n/message';
import { createNonce } from '../core/log/csp';
import { isAnswer, OpenQuestion, type Asking, type Confirmed, type FromQuestion, type Question, type ToQuestion, type ToQuestionEnd } from '../core/question';
import * as vscode from 'vscode';
import { localise } from '../l10n';
import { refuseWhenUntrusted } from '../git/operations';
import { DETAIL_MAX, safeWindow, shownMessage } from './messages';

/** The most files that a page draws for one question. */
const LIST_MAX = 500;

/** `question` with at most `LIST_MAX` files for each choice, those of the check box after them; a text whose files are cut says so. */
function bounded(question: Question): Question {
  const { options, check } = question;
  const said = (text: string, count: number) => (count <= LIST_MAX ? text
    : [text, vscode.l10n.t('The list shows the first {0} of {1}. The action is for all {1}.', LIST_MAX, count)].filter(Boolean).join('\n\n'));
  return {
    ...question,
    options: options.map((option, at) => ({
      ...option, files: option.files.slice(0, LIST_MAX),
      text: { off: said(option.text.off, option.files.length), on: said(option.text.on, option.files.length + (check?.files[at]?.length ?? 0)) },
    })),
    ...(check ? { check: { ...check, files: check.files.map((files, at) => files.slice(0, Math.max(0, LIST_MAX - options[at]!.files.length))) } } : {}),
  };
}

/** A name or a path for a sentence: a line break in it would look like a new paragraph of the question. */
export const onOneLine = (text: string): string => shownMessage(text, DETAIL_MAX).replace(/\n+/g, ' ');

/** What `PageQuestions` needs of a page: a `WebviewView` or a `WebviewPanel`. `focus` brings the keyboard to it. */
interface QuestionPage {
  visible(): boolean;
  post(message: ToQuestion | ToQuestionEnd): void;
  focus(): void;
}

/**
 * The host's side of the questions over one webview page (REQ-NTF-021), for each kind of page. The page's script calls
 * `questions` (`src/webview/question.ts`). The owner of the page calls `ready` when that script says that it runs, `answer`
 * with each answer, and `gone` when the page is hidden, closed or loaded again.
 */
export class PageQuestions implements Asking {
  private running = false;
  private posted: ToQuestion | undefined;
  private readonly open: OpenQuestion;

  constructor(private readonly page: QuestionPage) {
    this.open = new OpenQuestion((message) => {
      if (message.type === 'question') this.posted = message;
      page.post(message);
    }, createNonce);
  }

  get canAsk(): boolean {
    return this.running && this.page.visible();
  }

  ask(question: Question): Promise<Confirmed | 'low' | undefined> {
    const answer = this.open.ask(bounded(question));
    this.page.focus();
    return answer;
  }

  answer(message: FromQuestion): void {
    this.open.answer(message);
  }

  /** A new page runs: a question of the one before is cancelled. */
  ready(): void {
    this.gone();
    this.running = true;
  }

  gone(): void {
    this.running = false;
    this.open.cancel();
  }

  /** Cancels the open question on a page that stays: what it asks about is not there any more. */
  close(): void {
    this.open.close();
  }

  /** The question last posted. */
  get last(): ToQuestion | undefined {
    return this.posted;
  }

  /**
   * Whether a message is one of the questions' own: the page's answer, which it then gives, or that its script starts. It starts
   * again when VS Code loads the page again, and a question that was open is not there any more.
   */
  takes(raw: unknown): boolean {
    if ((raw as { type?: unknown } | null)?.type === 'questions-ready') {
      this.ready();
      return true;
    }
    if (!isAnswer(raw)) return false;
    this.answer(raw);
    return true;
  }
}

/** The questions over a panel that keeps its page while it is hidden. Hiding or closing it is a Cancel. */
export class PanelQuestions extends PageQuestions {
  constructor(panel: vscode.WebviewPanel, readonly nonce: string) {
    super({ visible: () => panel.visible, post: (message) => void panel.webview.postMessage(message), focus: () => panel.reveal(undefined, false) });
    panel.onDidChangeViewState(() => { if (!panel.visible) this.close(); });
    panel.onDidDispose(() => this.gone());
  }

  /** Only with the nonce of the page. */
  override takes(raw: unknown): boolean {
    return (raw as { nonce?: unknown } | null)?.nonce === this.nonce && super.takes(raw);
  }
}

/** A question for either form, its words localised. */
export interface EitherQuestion {
  /** The popup's bold text, and the title over the page. */
  message: string;
  /** Over the page, in place of `message` and `detail`, when `message` is too long for a title: the same words as a title and a text, and names that it has as a list. */
  page?: {
    title: string; text: string; list?: readonly string[];
    /** The `buttons` as choices, the first of them selected, each with what it does; `confirm` is then the one button that acts. */
    choices?: { hints: readonly string[]; confirm: string };
  };
  /** Names that the popup puts before `detail`, one on each line; over the page they are the list. */
  list?: readonly string[];
  detail?: string;
  /** The buttons that act, in the popup's order; both forms add Cancel. The first is the primary one, unless `safe` or `primary`; over the page Cancel is before it. Without any, the question only informs. */
  buttons: readonly string[];
  /** The words of Cancel, when they are others. */
  cancel?: string;
  /** Over the page, the primary button when it is not the first of the popup. */
  primary?: string;
  /** The button that loses nothing: over the page it is the primary one and has the focus. */
  safe?: string;
  sign?: Question['sign'];
  /** The buttons change only what this window holds, such as a plan that is not started: an untrusted workspace asks too. */
  local?: true;
  /** The repository that the buttons act in; null when they act in none, or in several that the caller asks about one by one. */
  repository: Parameters<typeof refuseWhenUntrusted>[2] | null;
}

/** A question whose title and text the popup has together as its message. */
export const titled = (title: string, text: string): Pick<EitherQuestion, 'message' | 'page'> =>
  ({ message: [title, text].filter(Boolean).join(' '), page: { title, text } });

/** `asked` with the name of its repository, or of each of them, when the window has `all` these and not only one. */
export function askedIn(all: readonly { readonly root: string; readonly identity: { readonly label: string } }[], root: string | readonly string[], asked: EitherQuestion): EitherQuestion {
  const names = all.length > 1 ? all.filter((each) => [root].flat().includes(each.root)).map((each) => onOneLine(each.identity.label)) : [];
  if (names.length === 0) return asked;
  const where = names.length === 1 ? vscode.l10n.t('This is in the repository {0}.', names[0]!) : vscode.l10n.t('This is in the repositories {0}.', names.join(', '));
  const add = (text = '') => [text, where].filter(Boolean).join('\n\n');
  return { ...asked, detail: add(asked.detail), ...(asked.page ? { page: { ...asked.page, text: add(asked.page.text) } } : {}) };
}

/**
 * Says that `action` did not run: what it was asked about is not the same any more. `stopped`: the repository where an
 * action over several stops, with those where it was done before; the caller goes on to none after it.
 */
export function changedMeanwhile(action: string, stopped?: { repository: string; done: readonly string[] }): void {
  if (stopped !== undefined && stopped.done.length > 0) {
    void safeWindow.showWarningMessage(localise(phrase('{0} stopped at the repository {1}: the files or the repository changed while the question was open. Nothing was changed in it or in the repositories after it. {0} was already done in {2}.', action, stopped.repository, stopped.done)));
    return;
  }
  void safeWindow.showWarningMessage(vscode.l10n.t('{0} was not started: the files or the repository changed while the question was open. Nothing was changed.', action));
}

/**
 * Asks over `page` when it can, else in VS Code's popup: the same words and the same result, which is the button's label, or
 * undefined on Cancel. Without `page`, the action was started outside every view that could ask.
 *
 * The page leaves the editors usable, unlike the popup: the caller checks after the answer what can have changed meanwhile.
 *
 * REQ-ARC-041: an untrusted workspace or a read-only repository runs no action, so a question with a button that acts is not
 * asked there, unless it is `local`: a message refuses the action before the user decides, and the caller sees a Cancel.
 */
export async function askEither(page: Asking | undefined, asked: EitherQuestion): Promise<string | undefined> {
  const { message, list = [], detail = '', buttons, primary } = asked;
  const acts = primary ?? buttons[0];
  if (acts !== undefined && !asked.local && refuseWhenUntrusted(acts, undefined, asked.repository ?? undefined)) return undefined;
  if (page?.canAsk) {
    const answer = await askOver(page, asked);
    if (answer !== LOW) return answer;
  }
  const text = [list.map(onOneLine).join('\n'), detail].filter(Boolean).join('\n\n');
  const options = { modal: true, ...(text === '' ? {} : { detail: text }) };
  if (asked.cancel === undefined) return safeWindow.showWarningMessage(message, options, ...buttons);
  const picked = await safeWindow.showWarningMessage(message, options, ...buttons.map((title): vscode.MessageItem => ({ title })), { title: asked.cancel, isCloseAffordance: true });
  return picked && picked.title !== asked.cancel ? picked.title : undefined;
}

/** The page was too low to show the question. No button has this label. */
const LOW = Symbol('low');

async function askOver(page: Asking, asked: EitherQuestion): Promise<string | undefined | typeof LOW> {
  const { message, list = [], detail = '', buttons, safe, primary, sign } = asked;
  const first = safe ?? primary;
  const [confirm, ...more] = first === undefined ? buttons : [first, ...buttons.filter((label) => label !== first)];
  const [title, text] = asked.page ? [asked.page.title, asked.page.text] : [message, detail];
  const body = shownMessage(text, DETAIL_MAX);
  const choices = asked.page?.choices;
  const common = { title: shownMessage(title), ...(sign === undefined ? {} : { sign }) };
  if (choices) {
    const answer = await page.ask({
      ...common, lead: body, options: buttons.map((label, at) => ({ label, hint: choices.hints[at] ?? '', text: { off: '', on: '' }, files: [] })),
      cancel: vscode.l10n.t('Cancel'), confirm: choices.confirm, ...(safe === undefined ? {} : { safe: true }),
    });
    return answer === 'low' ? LOW : answer && buttons[answer.choice];
  }
  const answer = await page.ask({
    ...common, lead: '',
    options: [{ label: '', hint: '', text: { off: body, on: body }, files: (asked.page?.list ?? list).map((path) => ({ path: shownMessage(onOneLine(path)) })) }],
    cancel: asked.cancel ?? (confirm === undefined ? vscode.l10n.t('OK') : vscode.l10n.t('Cancel')),
    ...(confirm === undefined ? {} : { confirm }),
    ...(more.length > 0 ? { more } : {}),
    ...(safe === undefined ? {} : { safe: true }),
  });
  return answer === 'low' ? LOW : answer && (answer.more === undefined ? confirm : more[answer.more]);
}
