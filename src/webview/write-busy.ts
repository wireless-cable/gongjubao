/**
 * REQ-DIF-118, REQ-DIF-119: the write controls of the diff and merge pages, off while the view's own
 * write runs or while another GongJuBao git command runs in its repository.
 *
 * The page goes busy at once on the press (DESIGN §8.1, *the pressed control*), then follows the host's `busy`
 * messages, which also end a press the host refused. Off is DESIGN §8.1's: `aria-disabled`, never `disabled`, so the
 * control keeps its focus and its Tab position; the press is dropped and the reason is read out; the tooltip and
 * `aria-description` name it in §8.1's shape, *<State>: <what to wait for>*.
 *
 * Read out once as a busy period starts, and again on each refused press (a change of state for the user). The view's
 * own write shows its label at once (it answers a press); another command's lock turns the controls off at once and
 * shows *Waiting…* with the ring only from 300 ms (REQ-LOG-130), so a quick one draws nothing.
 */

import { WaitingIndicator, announce, hush } from './waiting';
import { TREE_PROGRESS_AFTER_MS } from '../core/notify/after-clock';
import type { writeText } from '../core/diff/write-guard';

type Words = ReturnType<typeof writeText>;

export class WriteBusy {
  private own: string | null = null;
  private reason: string | null = null;
  /** The lock can change the working tree: a save to a working file is off too. */
  private tree = false;
  /** The text the badge shows or will show (a lock's, from 300 ms), or null when idle. */
  private shown: string | null = null;
  /** The indicator runs (a lock's starts only at 300 ms). */
  private started = false;
  /** The lock's indicator, waiting for its 300 ms. */
  private lockTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly waiting: WaitingIndicator;
  private readonly controls = new Set<HTMLElement>();

  /** `region`: what is marked `aria-busy` while a write runs; `changed`: the page redraws what `mark` draws. */
  constructor(region: HTMLElement, private readonly words: Words, private readonly changed: () => void = () => undefined) {
    this.waiting = new WaitingIndicator(region, '', { inline: true });
  }

  /** The inline indicator in `parent` (the toolbar), before `before`: where its width moves no control. */
  attach(parent: HTMLElement, before: Node | null = null): void {
    this.waiting.attach(parent, before);
  }

  get off(): boolean {
    return this.own !== null || this.reason !== null;
  }

  /** The view's own write runs. */
  get writing(): boolean {
    return this.own !== null;
  }

  /** Why the controls are off, as their tooltip says it: *Saving: wait for the save to finish*, or the lock's reason. */
  get why(): string {
    if (this.own === null) return this.reason ?? '';
    const key = (['saving', 'staging', 'refreshing'] as const).find((each) => this.words[each] === this.own);
    return key ? this.words[`${key}Why`] : this.own;
  }

  /** A press of a control that only turns a box (the boxes are written later): true, and the reason read out, when off. */
  blocked(): boolean {
    if (!this.off) return false;
    this.readOut();
    return true;
  }

  /**
   * A press of a write control. Off: dropped, and the reason read out again (a change of state for the user, so
   * forced past the 5 s limit). On: the page is busy with `label` at once, before the host answers.
   */
  press(label: string): boolean {
    if (this.blocked()) return false;
    this.set(label, this.reason, this.tree);
    return true;
  }

  /**
   * The diff's Save, a plain write of the working file (REQ-DIF-119): off only while the view's own write runs, or while
   * the lock can change the working tree; an add or a commit elsewhere does not stop it.
   */
  pressFile(label: string): boolean {
    if (this.own !== null || (this.reason !== null && this.tree)) {
      this.readOut();
      return false;
    }
    this.set(label, this.reason, this.tree);
    return true;
  }

  /** The host's state (`busy` message), checked: anything but a string is null. `refused`: read the reason out again. */
  host(label: unknown, reason: unknown, tree: unknown = false, refused: unknown = false): void {
    this.set(typeof label === 'string' && label !== '' ? label : null, typeof reason === 'string' && reason !== '' ? reason : null, tree === true);
    if (refused === true && this.off) this.readOut();
  }

  /** A write control that stays on the page; drawn off or on with the page from now on. */
  control<T extends HTMLElement>(element: T): T {
    this.controls.add(element);
    this.mark(element);
    return element;
  }

  /**
   * One control drawn off or on now: for a control drawn again on every redraw (the arrows, the boxes), and after
   * the page set a control's own tooltip (the keys). Its own tooltip is kept in `data-own-title` while it is off.
   */
  mark(element: HTMLElement): void {
    if (this.off) {
      const why = this.why;
      if (element.title !== why) {
        if (element.dataset.ownTitle === undefined) element.dataset.ownTitle = element.title;
        element.title = why;
      }
      element.setAttribute('aria-disabled', 'true');
      element.setAttribute('aria-description', why);
      return;
    }
    element.removeAttribute('aria-disabled');
    element.removeAttribute('aria-description');
    if (element.dataset.ownTitle !== undefined) {
      element.title = element.dataset.ownTitle;
      delete element.dataset.ownTitle;
    }
  }

  /** Every kept control drawn again, after the page changed their tooltips. */
  markAll(): void {
    for (const element of this.controls) this.mark(element);
  }

  /** The reason, read out now, whatever the 5 s limit. */
  private readOut(): void {
    hush(this.why);
    announce(this.why, true);
  }

  private set(own: string | null, reason: string | null, tree: boolean): void {
    this.own = own;
    this.reason = reason;
    this.tree = reason !== null && tree;
    // The badge: the view's own write's label, or *Waiting…* for another command's lock.
    const now = own ?? (reason !== null ? this.words.waiting : null);
    if (now !== this.shown) {
      clearTimeout(this.lockTimer);
      this.lockTimer = undefined;
      if (now === null) {
        this.waiting.stop();
        this.started = false;
      } else if (this.started) {
        // A later step only changes the badge.
        this.waiting.say(now);
      } else if (own !== null) {
        this.waiting.say(now);
        this.waiting.start('write');
        this.started = true;
      } else {
        // A lock: the controls go off now, the badge and ring from 300 ms; read out once as it shows.
        this.lockTimer = setTimeout(() => {
          this.lockTimer = undefined;
          if (this.own !== null || this.reason === null) return;
          this.waiting.say(this.words.waiting);
          this.waiting.start('write', this.reason);
          this.started = true;
        }, TREE_PROGRESS_AFTER_MS);
      }
      this.shown = now;
    }
    // For tier 3, which reads the page: idle, the view's own write, or another command's lock.
    document.body.dataset.writeBusy = now === null ? 'idle' : this.own !== null ? 'own' : 'locked';
    this.markAll();
    this.changed();
  }
}
