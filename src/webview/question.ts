/**
 * A confirmation inside a view's own page (REQ-NTF-021), over all of it: the question in the centre, a large
 * dimmed sign behind it.
 *
 * A `<dialog>` that the browser holds modal: everything behind it is inert for the keyboard, the pointer and a screen
 * reader, and closing it gives the focus back. The host words and numbers each question (`src/core/question.ts`); the page
 * sends back which one was answered and what was selected. Every string goes in through `textContent`.
 */

import { DEAD_TIME_MS, opensFind, PressGuard, questionStep, type FromQuestion, type Question, type QuestionFile, type Stop, type ToQuestion, type ToQuestionEnd } from '../core/question';
import { icon } from './icons';
import { element, themeColour } from './tree';

function fileLine(file: QuestionFile): HTMLLIElement {
  const line = element('li');
  if (file.badge !== undefined) {
    const status = element('span', 'question-status', file.badge);
    if (file.colour !== undefined) status.style.color = themeColour(file.colour);
    status.title = file.status ?? '';
    line.append(status);
  }
  line.append(element('span', 'question-path', file.path));
  return line;
}

function input(type: 'radio' | 'checkbox', label: string, hint?: string): { row: HTMLLabelElement; control: HTMLInputElement; text: HTMLSpanElement } {
  const row = element('label', 'question-option');
  const control = element('input');
  control.type = type;
  const text = element('span', undefined, label);
  if (hint !== undefined) text.append(element('span', 'question-hint', hint));
  row.append(control, text);
  return { row, control, text };
}

/** Whether a question is open: the keys and commands of the page behind it do nothing. */
export const isAskingNow = (): boolean => document.querySelector('dialog.question[open]') !== null;

/** In a page lower than this the question covers the page's own bar too. */
const LOW_PAGE = 200;

/**
 * Takes the host's questions. `fallback` gets the focus after one when what had it before is gone. `bar`, at the top of the
 * page, stays in sight above the question, as inert as the rest.
 */
export function questions(post: (message: FromQuestion) => void, fallback: Pick<HTMLElement, 'focus'>, bar?: HTMLElement): void {
  let open: { id: string; focus: () => void; close: () => void } | null = null;
  /** A question that came before the `close` event of the one before it, which the browser sends later than the close. */
  let next: ToQuestion | null = null;

  function show(id: string, question: Question): void {
    const before = document.activeElement;
    const dialog = element('dialog', 'question');
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'question-title');

    const title = element('h1', undefined, question.title);
    title.title = question.title;
    title.id = 'question-title';
    const lead = element('p', undefined, question.lead);
    lead.id = 'question-lead';
    const several = question.options.length > 1;
    lead.hidden = !several;
    dialog.setAttribute('aria-describedby', several ? 'question-lead question-text' : 'question-text');
    const group = element('div', 'question-options');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-labelledby', lead.id);
    group.hidden = !several;
    const choices = several ? question.options.map(({ label, hint }, index) => {
      const { row, control } = input('radio', label, hint);
      control.name = 'question-option';
      control.checked = index === 0;
      group.append(row);
      return control;
    }) : [];
    const text = element('p');
    text.id = 'question-text';
    // A choice or the check box changes what happens: read out.
    text.setAttribute('aria-live', 'polite');
    const list = element('ul', 'question-files');
    list.setAttribute('aria-labelledby', text.id);
    const check = question.check && input('checkbox', '');
    const body = element('div', 'question-body');
    body.append(lead, group, text, list, ...(check ? [check.row] : []));

    const button = (kind: string, label: string) => {
      const created = element('button', kind, label);
      created.type = 'button';
      return created;
    };
    const cancel = button('question-cancel', question.cancel);
    const confirm = question.confirm === undefined ? null : button('question-confirm', question.confirm);
    const more = (question.more ?? []).map((label) => button('question-more', label));
    /** The buttons that act, which wait. */
    const acting = [...(confirm ? [confirm] : []), ...more];
    const pressable = [cancel, ...acting];
    const home = question.safe && confirm ? confirm : cancel;
    const buttons = element('div', 'question-buttons');
    buttons.append(...pressable);
    const kind = question.sign ?? 'warning';
    const sign = icon(kind);
    sign?.classList.add('question-sign');
    if (sign) sign.dataset.sign = kind;
    dialog.append(...(sign ? [sign] : []), title, body, buttons);

    const choice = () => Math.max(0, choices.findIndex((each) => each.checked));
    const checked = () => check?.control.checked === true;
    const draw = () => {
      const option = question.options[choice()]!;
      if (check) check.text.textContent = question.check!.labels[choice()]!;
      text.textContent = checked() ? option.text.on : option.text.off;
      text.hidden = text.textContent === '';
      list.replaceChildren(...[...option.files, ...(checked() ? question.check!.files[choice()]! : [])].map(fileLine));
      fit();
    };
    /** The list goes first when the view is too small for two of its lines; what then still scrolls is a Tab stop. */
    const fit = () => {
      dialog.style.top = `${bar === undefined || innerHeight < LOW_PAGE ? 0 : bar.getBoundingClientRect().height}px`;
      list.classList.remove('scrolls');
      list.hidden = false;
      list.hidden = list.childElementCount === 0 || list.clientHeight < Math.min(list.scrollHeight, 44);
      for (const part of [list, body]) {
        const scrolls = part.scrollHeight > part.clientHeight + 1;
        part.classList.toggle('scrolls', scrolls);
        if (scrolls) part.tabIndex = 0;
        else part.removeAttribute('tabindex');
      }
      const at = document.activeElement;
      if ((at === list && (list.hidden || list.tabIndex < 0)) || (at === body && body.tabIndex < 0)) home.focus();
    };

    let last: HTMLElement = home;
    dialog.addEventListener('focusin', (event) => { if (event.target !== dialog) last = event.target as HTMLElement; });
    dialog.addEventListener('change', draw);
    dialog.addEventListener('keydown', (event) => {
      // A key held down since before the question, or since another control had the focus, is no press of a button that acts.
      if (event.repeat && (event.key === 'Enter' || event.key === ' ') && acting.some((each) => each === document.activeElement)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      // The view's own keys are off while the question is open, so VS Code would give the focus to the Find of a text editor.
      if (opensFind(event)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.ctrlKey || event.altKey || event.metaKey) return;
      const at = document.activeElement;
      // The rows from the top: a choice each, the check box, the buttons. What scrolls is a stop between them, in no row.
      const rows: HTMLElement[][] = [...choices.map((each) => [each]), ...(check ? [[check.control]] : []), pressable];
      const stops: (Stop & { to: HTMLElement })[] = [
        ...(body.tabIndex < 0 ? [] : [{ to: body, row: null }]),
        ...rows.flatMap((row, index) => row.map((to) => ({ to, row: index, radio: index < choices.length, checked: (to as HTMLInputElement).checked, home: to === home }))),
      ];
      if (!list.hidden && list.tabIndex === 0) stops.splice(stops.findIndex(({ row }) => row === choices.length), 0, { to: list, row: null });
      if (event.key === 'Escape') dialog.close();
      else if (event.key === 'Enter') {
        // A button's own; on a choice or the check box it does nothing.
        if (at instanceof HTMLButtonElement) return;
      } else {
        const step = questionStep(stops, stops.findIndex(({ to }) => to === at), event.key, event.shiftKey);
        if (step === null) return;
        const to = step === 'stay' ? undefined : stops[step]!.to;
        to?.focus();
        if (to instanceof HTMLInputElement && to.type === 'radio' && !to.checked) to.click();
      }
      // Not the workbench's either: Escape and the arrows have keybindings there.
      event.preventDefault();
      event.stopPropagation();
    });
    // The page's menu names rows and the view, which are behind the question.
    dialog.addEventListener('contextmenu', (event) => { event.preventDefault(); event.stopPropagation(); });
    // A press beside the controls, or one that does not count, keeps the focus where it is.
    dialog.addEventListener('mousedown', (event) => {
      if (guard.pressed && (event.target as Element).closest('button, label, [tabindex]')) return;
      event.preventDefault();
      last.focus();
    });
    // The view can get the focus after the question is drawn.
    const refocus = () => { if (!dialog.contains(document.activeElement) || document.activeElement === dialog) last.focus(); };

    /** The button that acted. */
    let confirmed: HTMLElement | null = null;
    cancel.addEventListener('click', () => dialog.close());
    const arm = () => { for (const each of acting) each.removeAttribute('aria-disabled'); };
    for (const each of acting) {
      each.setAttribute('aria-disabled', 'true');
      each.addEventListener('click', () => {
        confirmed = each;
        dialog.close();
      });
    }
    // However it closes, there is one answer, and only that of a button that acts is a yes.
    dialog.addEventListener('close', () => {
      open = null;
      clearTimeout(arming);
      resized.disconnect();
      window.removeEventListener('focus', refocus);
      window.removeEventListener('pointermove', see, true);
      dialog.remove();
      if (before instanceof HTMLElement && before !== document.body) before.focus();
      if (document.activeElement !== before || before === document.body) fallback.focus();
      const other = more.findIndex((each) => each === confirmed);
      post({ type: 'answer', id, confirm: confirmed !== null, choice: choice(), checked: checked(), ...(other < 0 ? {} : { more: other }) });
      const waiting = next;
      next = null;
      if (waiting) show(waiting.id, waiting.question);
    });
    const resized = new ResizeObserver(fit);

    document.body.append(dialog);
    dialog.showModal();
    draw();
    // Too low for one line of each part and the buttons: the host asks in the popup.
    if (dialog.scrollHeight > dialog.clientHeight + 1) {
      dialog.remove();
      if (before instanceof HTMLElement) before.focus();
      post({ type: 'answer', id, confirm: false, choice: 0, checked: false, low: true });
      return;
    }
    window.addEventListener('focus', refocus);
    resized.observe(dialog);
    home.focus();
    // From here, not from the message: a long list takes time to draw.
    const guard = new PressGuard(performance.now());
    const arming = setTimeout(arm, DEAD_TIME_MS);
    const see = ({ pointerType, screenX, screenY }: PointerEvent) => {
      guard.see(pointerType, screenX, screenY);
      if (guard.moved) arm();
    };
    // On the window: the bar above the question sees the mouse too.
    window.addEventListener('pointermove', see, true);
    dialog.addEventListener('pointerdown', (event) => {
      see(event);
      guard.press(event.pointerType, event.timeStamp);
    }, true);
    dialog.addEventListener('click', (event) => {
      if (guard.takes(event.detail, event.timeStamp, acting.some((each) => each === event.target))) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);
    open = { id, focus: () => last.focus(), close: () => dialog.close() };
  }

  window.addEventListener('message', (event: MessageEvent<ToQuestion | ToQuestionEnd | null>) => {
    if (event.data?.type === 'question-end') {
      if (next?.id === event.data.id) next = null;
      if (open?.id === event.data.id) open.close();
    }
    if (event.data?.type !== 'question') return;
    if (open?.id === event.data.id) open.focus();
    else if (!open) show(event.data.id, event.data.question);
    else {
      // The host has one question at a time: it does not wait for the open one any more.
      next = event.data;
      open.close();
    }
  });
}
