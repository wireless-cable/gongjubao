/**
 * A confirmation inside a view's own page: the question the host sends, the answer it takes back, and where a key
 * moves the focus. Pure: the page draws it (`src/webview/question.ts`), the view posts it.
 *
 * The page is not trusted. It names the question it answers and what was selected in it, never a file or a command, and
 * an answer to any other question than the open one changes nothing.
 */

/** A line of the question's list. A file has its status letter, `status` being the letter's meaning and `colour` its theme colour. */
export interface QuestionFile { path: string; badge?: string; colour?: string; status?: string }

/** One of the choices, or the whole question when there is only one: what it does, in words and as the files. */
export interface QuestionOption {
  label: string;
  hint: string;
  /** What happens, with the check box off and on. */
  text: { off: string; on: string };
  files: QuestionFile[];
}

export interface Question {
  title: string;
  /** What the choices are about. */
  lead: string;
  /** The first is selected at the start. A single one is not drawn as a choice. */
  options: QuestionOption[];
  /** The check box, off at the start: for each option, its label and the files that it adds to the list. */
  check?: { labels: string[]; files: QuestionFile[][] };
  /** The button that changes nothing, which Escape presses too. It has the focus at the start, unless `safe`. */
  cancel: string;
  /** The primary button. A question without one only informs: `cancel` is its *OK*. */
  confirm?: string;
  /** More buttons that act, after `confirm`. `cancel` is the first button of every question. */
  more?: string[];
  /** `confirm` loses nothing, so it has the focus at the start. */
  safe?: boolean;
  /** The dimmed sign behind the text: a warning, unless nothing can be lost. */
  sign?: 'warning' | 'question' | 'info';
}

export interface ToQuestion { type: 'question'; id: string; question: Question }
/** The host has answered the question itself: the page closes it. */
export interface ToQuestionEnd { type: 'question-end'; id: string }

/**
 * `choice` is the option's index; `more`, with `confirm`, the index of the other button that was pressed. `low`: the page has no room
 * for the question, and did not show it.
 */
export interface FromQuestion { type: 'answer'; id: string; confirm: boolean; choice: number; checked: boolean; more?: number; low?: true }

/** Whether a message from a page is an answer, exactly. */
export function isAnswer(value: unknown): value is FromQuestion {
  if (typeof value !== 'object' || value === null) return false;
  const { type, id, confirm, choice, checked, more, low } = value as Record<string, unknown>;
  const isIndex = (each: unknown) => Number.isInteger(each) && (each as number) >= 0;
  return type === 'answer' && typeof id === 'string' && typeof confirm === 'boolean' && typeof checked === 'boolean'
    && isIndex(choice) && (more === undefined || isIndex(more)) && (low === undefined || low === true);
}

/** What the user confirmed; `more` is there only when it was one of those buttons. */
export interface Confirmed { choice: number; checked: boolean; more?: number }

/** A page that can ask over its content: `canAsk` while the user sees it. `low`: it is too low for this question, which the popup then asks. */
export interface Asking {
  readonly canAsk: boolean;
  ask(question: Question): Promise<Confirmed | 'low' | undefined>;
}

/** Whether a command's argument is a page to ask over. Data, such as a row's context, holds no function. */
export const isAsking = (value: unknown): value is Asking => {
  const page = value as Partial<Asking> | null | undefined;
  return typeof page?.ask === 'function' && typeof page.canAsk === 'boolean';
};

/** The one question that a page can have open. */
export class OpenQuestion {
  private open: { message: ToQuestion; settle: (answer: Confirmed | 'low' | undefined) => void } | null = null;

  constructor(private readonly post: (message: ToQuestion | ToQuestionEnd) => void, private readonly newId: () => string) {}

  /**
   * Resolves with what was confirmed, or undefined on Cancel. While a question is open, a second one is not asked: it is
   * cancelled, and the page gets the open one again, to take the focus.
   */
  ask(question: Question): Promise<Confirmed | 'low' | undefined> {
    if (this.open) {
      this.post(this.open.message);
      return Promise.resolve(undefined);
    }
    const message: ToQuestion = { type: 'question', id: this.newId(), question };
    return new Promise((settle) => {
      this.open = { message, settle };
      this.post(message);
    });
  }

  /** The page's answer. One to another question is dropped; one that names no option or button of this question is a Cancel. */
  answer({ id, confirm, choice, checked, more, low }: FromQuestion): void {
    if (!this.open || id !== this.open.message.id) return;
    if (low) return this.end('low');
    const { question } = this.open.message;
    const pressed = more === undefined ? question.confirm : question.more?.[more];
    this.end(confirm && pressed !== undefined && choice < question.options.length && (!checked || question.check !== undefined)
      ? { choice, checked, ...(more === undefined ? {} : { more }) } : undefined);
  }

  /** The page that showed it is gone. */
  cancel(): void {
    this.end(undefined);
  }

  /** Cancels the question and takes it off a page that stays. */
  close(): void {
    if (this.open) this.post({ type: 'question-end', id: this.open.message.id });
    this.cancel();
  }

  private end(answer: Confirmed | 'low' | undefined): void {
    const ended = this.open;
    this.open = null;
    ended?.settle(answer);
  }
}

/** From the opening of the question: before this, a click can be the second of a double click, and a key one typed for an editor. */
export const DEAD_TIME_MS = 500;
/** More than a hand moves between the two clicks of a double click. */
export const MOVED_PX = 8;

/**
 * Which presses of the question's controls count. A mouse press counts when it starts after the dead time, or after the
 * mouse is `MOVED_PX` from where the page first saw it. That distance is straight: small movements do not add up. Touch and
 * pen have no position before the press, so only the time counts. Times are those of the events, in ms.
 */
export class PressGuard {
  private first: { x: number; y: number } | null = null;
  private far = false;
  private counts = false;

  constructor(private readonly opened: number) {}

  /** The mouse has moved: its presses count, also in the dead time. */
  get moved(): boolean {
    return this.far;
  }

  /** Whether the last press that started counts. */
  get pressed(): boolean {
    return this.counts;
  }

  /** Where a pointer is, on the screen: a layout that moves under a mouse at rest is no movement. */
  see(pointer: string, x: number, y: number): void {
    if (pointer !== 'mouse') return;
    this.first ??= { x, y };
    if (Math.hypot(x - this.first.x, y - this.first.y) >= MOVED_PX) this.far = true;
  }

  /** A press starts. Its click, however late, is judged by this moment. */
  press(pointer: string, at: number): void {
    this.counts = this.late(at) || (pointer === 'mouse' && this.far);
  }

  /**
   * Whether a click counts. `detail` is the event's: 0 for a key or a screen reader, which only the button that acts
   * (`acts`) makes wait.
   */
  takes(detail: number, at: number, acts: boolean): boolean {
    return detail === 0 ? !acts || this.late(at) : this.counts;
  }

  private late(at: number): boolean {
    return at - this.opened >= DEAD_TIME_MS;
  }
}

/**
 * Whether VS Code opens the Find or the Replace of a text editor for a key that the page leaves alone: Ctrl+F and Ctrl+H, on macOS
 * Cmd+F and Cmd+Option+F. Cmd+H is not one: macOS hides the window. On a layout without Latin letters, and with Option, the key has
 * another character, and its place (`code`) tells the letter.
 */
export function opensFind({ key, code, ctrlKey, metaKey, altKey, shiftKey }: Record<'key' | 'code', string> & Record<'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey', boolean>): boolean {
  const letter = /^[a-z]$/i.test(key) ? key.toLowerCase() : code.replace(/^Key/, '').toLowerCase();
  if (shiftKey) return false;
  return letter === 'f' ? metaKey || (ctrlKey && !altKey) : letter === 'h' && ctrlKey && !metaKey && !altKey;
}

/**
 * A control of the question that takes the focus. `row`: the controls of one row are beside each other, and rows count
 * from the top; null for text that scrolls, which only Tab reaches. `home`: Up and Down come to it, not to the first of its row.
 */
export interface Stop { row: number | null; radio?: boolean; checked?: boolean; home?: boolean }

/**
 * Where a key takes the focus from the stop `at` (-1: on none of them): the index of a stop, `stay`, or null when the key
 * is the control's own. Tab goes round all stops, a group of choices being one; Left and Right go along a row; Up and
 * Down go to the `home` of the next row, else to its first stop: from above to the button that has the focus at the start.
 */
export function questionStep(stops: readonly Stop[], at: number, key: string, shift: boolean): number | 'stay' | null {
  if (key === 'Tab') {
    const tabs = stops.flatMap((stop, index) => (stop.radio && !stop.checked ? [] : [index]));
    const from = tabs.indexOf(at);
    if (from < 0) return tabs[0] ?? 'stay';
    return tabs[(from + (shift ? tabs.length - 1 : 1)) % tabs.length]!;
  }
  const row = stops[at]?.row ?? null;
  if (row === null) return null;
  if (key === 'ArrowLeft' || key === 'ArrowRight') {
    const to = at + (key === 'ArrowLeft' ? -1 : 1);
    return stops[to]?.row === row ? to : 'stay';
  }
  if (key === 'ArrowUp' || key === 'ArrowDown') {
    const next = row + (key === 'ArrowUp' ? -1 : 1);
    const home = stops.findIndex((stop) => stop.row === next && stop.home);
    const to = home < 0 ? stops.findIndex((stop) => stop.row === next) : home;
    return to < 0 ? 'stay' : to;
  }
  return null;
}
