/**
 * The waiting indicator, as a DOM element (REQ-NTF-013).
 *
 * Shared by the log and the History view because the requirement is explicit that there is
 * **one** pattern — *"the same loading pattern should be everywhere where we take longer to
 * load the first information in"* — and two implementations of one pattern is how two
 * patterns start.
 *
 * The arithmetic is in `core/notify/waiting.ts`, which knows nothing about the DOM and is
 * tested without one. This owns the element, the clock and the accessibility, and no rules.
 */

import { waitingAt, seedFor, type Waiting } from '../core/notify/waiting';

/** How often the bar is repositioned. Far below what the eye resolves; far above a frame. */
const TICK_MS = 200;

/** The shortest time between two read-outs of the page's live region (DESIGN §8.1). */
export const READ_OUT_MS = 5_000;

let live: HTMLDivElement | undefined;
let lastRead = -Infinity;

/**
 * The page's one live region (DESIGN §8.1): visually hidden, `role="status"`, present from
 * load, never hidden, never created with its text, its `aria-live` never changed. A live region
 * that is unhidden or inserted together with its text, or switched from `off` to `polite`, is not
 * announced reliably by every screen reader; one that exists, unchanged, before its text changes is.
 */
export function liveRegion(): HTMLDivElement {
  if (!live) {
    live = document.createElement('div');
    live.className = 'waiting-status';
    live.setAttribute('role', 'status');
    live.setAttribute('aria-live', 'polite');
    document.body.append(live);
  }
  return live;
}

/**
 * Read `text` out: written into the live region, unless something was read out less than
 * `READ_OUT_MS` ago (a frequent read-out, the review page's copy count, is heard every 5 s).
 * `force` (a status change) is written whatever the limit, and the limit starts again from it.
 * Written is not heard: a later write can replace it before a screen reader reads it.
 * ponytail: the same text twice in a row is not a change, so it is not read again.
 */
export function announce(text: string, force = false): boolean {
  const now = Date.now();
  if (!force && now - lastRead < READ_OUT_MS) return false;
  lastRead = now;
  const region = liveRegion();
  if (region.textContent !== text) region.textContent = text;
  return true;
}

/**
 * A wait that read something out is over: the 5 s limit starts again, so it holds only within one
 * wait, and the region is emptied, so the next wait's label is a change and is read even when it is
 * the same words (Dry Run's *Working…*; then Apply's). The limit starts again
 * even when something else has replaced the text since (the review page's status, forced), or
 * Apply's *Working…* after a Dry Run was not read; the region is emptied only while it still holds
 * `wrote`, so the rows' wait ending does not cut the details' read-out short. A wait that read
 * nothing out changes nothing.
 */
export function hush(wrote: string | undefined): void {
  if (wrote === undefined) return;
  lastRead = -Infinity;
  if (live && live.textContent === wrote) live.textContent = '';
}

// Present from load: every page that shows a wait imports this module with its script.
if (document.body) liveRegion();

export class WaitingIndicator {
  /** The inline form's badge, ring and bar; unused in the drawn-over form. `aria-hidden`: `announce` speaks. */
  private readonly element: HTMLDivElement;
  private readonly bar: HTMLDivElement;
  private readonly label: HTMLSpanElement;
  /** The inline form's ring, left of its badge. */
  private readonly ring?: HTMLDivElement;
  /** DESIGN §8.1's drawing over the region: the badge and the overlay box (absent in the inline form). */
  private readonly layer?: { readonly root: HTMLDivElement; readonly badge: HTMLDivElement; readonly box: HTMLDivElement; readonly boxLabel: HTMLSpanElement };
  private timer: ReturnType<typeof setInterval> | undefined;
  private startedAt = 0;
  private seed = 0;
  /** This wait's long-wait read-out was made. */
  private spoken = false;
  /** What this wait last read out, for `hush`. */
  private wrote: string | undefined;
  /** The region this wait is about, resolved when it starts. */
  private current: HTMLElement | null = null;

  /**
   * `region` is the thing being waited for, and is marked `aria-busy` while it is.
   *
   * **No `progressbar` role and no `aria-valuenow`.** REQ-A11Y-003 and REQ-NTF-013 agree on
   * this: the bar's position is invented, and announcing an invented percentage to the one
   * user who has no other evidence is the worst place to put a fiction. A screen reader is
   * told the region is busy and, once, that content is loading — which is everything that is
   * actually known: the inline form reads its label out when the wait starts; the drawn-over form
   * only once the wait reaches the bar (10 s), so a selection that takes a moment is not read out
   * every time.
   *
   * `inline`: the review page's form, in the page's flow and nothing over the plan, which is not
   * stale (DESIGN §8.1): the label as a badge from the start, the ring left of it from 300 ms,
   * the bar under them from 10 s. Otherwise DESIGN §8.1's
   * stages: the badge over the region's top right from the start, from 300 ms its content
   * at 50 % and the overlay with the ring centred on the region's visible part, the bar in it
   * from 10 s; a region with nothing in it shows no badge and puts the label in the overlay.
   */
  /**
   * `region` may be a function, for a region that is made again on every render (the Log's details and
   * changed files): it is asked when the wait starts, and a wait whose region is `null` draws nothing.
   * `content`, when given, says whether the region holds content, where its children alone do not tell
   * (the Log's grid always holds its canvas and spacer).
   */
  constructor(private readonly region: HTMLElement | (() => HTMLElement | null), private readonly text = 'Loading…',
    private readonly options: { readonly inline?: boolean; readonly content?: () => boolean } = {}) {
    this.element = document.createElement('div');
    this.element.className = 'waiting waiting-inline';
    this.element.hidden = true;
    this.element.setAttribute('aria-hidden', 'true');

    this.label = document.createElement('span');
    this.label.className = 'waiting-label';
    this.label.textContent = this.text;

    this.bar = document.createElement('div');
    this.bar.className = 'waiting-bar';
    this.bar.hidden = true;
    const fill = document.createElement('div');
    fill.className = 'waiting-fill';
    this.bar.append(fill);
    if (options.inline) {
      this.label.classList.add('waiting-badge');
      this.ring = document.createElement('div');
      this.ring.className = 'waiting-ring';
      // Hidden, its 22 px kept: the badge does not move when the ring shows at 300 ms.
      this.ring.style.visibility = 'hidden';
      const row = document.createElement('div');
      row.className = 'waiting-row';
      row.append(this.ring, this.label);
      this.element.append(row, this.bar);
      return;
    }
    // An animation, not content: hidden from screen readers and the pointer, never focused.
    const root = document.createElement('div');
    root.className = 'waiting-layer';
    root.setAttribute('aria-hidden', 'true');
    // Which wait this is, where one page draws several.
    root.dataset.label = this.text;
    root.hidden = true;
    const badge = document.createElement('div');
    badge.className = 'waiting-badge';
    badge.textContent = this.text;
    const box = document.createElement('div');
    box.className = 'waiting-box';
    const ring = document.createElement('div');
    ring.className = 'waiting-ring';
    const boxLabel = document.createElement('span');
    boxLabel.className = 'waiting-label';
    boxLabel.textContent = this.text;
    box.append(ring, boxLabel, this.bar);
    root.append(badge, box);
    this.layer = { root, badge, box, boxLabel };
  }

  /**
   * The inline form goes where the content will appear, so nothing jumps when it does. The
   * other form draws over the region from the page's body (fixed to the region's visible box),
   * so a region that empties itself on every render (the Log's details pane) cannot take it along.
   */
  attach(parent: HTMLElement, before: Node | null = null): void {
    if (!this.layer) {
      // `before`: the inline form placed where the space it takes moves no control.
      parent.insertBefore(this.element, before);
      return;
    }
    document.body.append(this.layer.root);
  }

  /**
   * What the wait is about, in place of the label (the review page's copy count),
   * read out through the page's live region at most every 5 s (`announce`).
   */
  say(text: string): void {
    if (this.label.textContent !== text) this.label.textContent = text;
    if (this.timer !== undefined) this.speak(text);
    if (this.layer) for (const each of [this.layer.badge, this.layer.boxLabel]) if (each.textContent !== text) each.textContent = text;
  }

  /**
   * A wait has begun. `key` identifies the operation, so its curve is its own. `spoken` (the inline form): what is
   * read out, when it says more than the badge (*Waiting…* on the badge, the reason read out).
   */
  start(key: string, spoken?: string): void {
    this.stop();
    this.startedAt = Date.now();
    this.seed = seedFor(key);
    this.spoken = false;
    this.current = typeof this.region === 'function' ? this.region() : this.region;
    this.current?.setAttribute('aria-busy', 'true');
    // A wait's start answers a click, a change of state (DESIGN §8.1): written whatever the limit, so Apply's
    // *Working…* right after the Dry Run's forced status is read.
    if (!this.layer) this.speak(spoken ?? this.label.textContent ?? this.text, true);
    this.timer = setInterval(() => this.paint(), TICK_MS);
    this.paint();
  }

  /** The content arrived — or the wait was abandoned. Either way, nothing is left behind. */
  stop(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
    this.timer = undefined;
    hush(this.wrote);
    this.wrote = undefined;
    this.current?.removeAttribute('aria-busy');
    this.current?.classList.remove('waiting-dim');
    this.current = null;
    this.element.hidden = true;
    this.bar.hidden = true;
    if (this.layer) this.layer.root.hidden = true;
  }

  private speak(text: string, force = false): void {
    if (announce(text, force)) this.wrote = text;
  }

  private paint(): void {
    const state: Waiting = waitingAt(Date.now() - this.startedAt, this.seed, {
      // Read on every tick rather than once: VS Code applies the setting live, and an
      // indicator that only checked at startup would keep moving for the rest of the session
      // after somebody turned motion off.
      reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    });

    this.element.hidden = !this.ring;
    if (this.ring) this.ring.style.visibility = state.stage === 'badge' ? 'hidden' : '';
    this.bar.hidden = state.bar === null;
    if (state.bar !== null) {
      const fill = this.bar.firstElementChild as HTMLDivElement;
      fill.style.width = `${(state.bar * 100).toFixed(1)}%`;
    }
    if (!this.layer) return;
    if (state.stage === 'bar' && !this.spoken) {
      this.spoken = true;
      this.speak(this.layer.boxLabel.textContent ?? this.text);
    }

    // A region made again on every render is asked for again on each tick, so the wait follows it.
    if (typeof this.region === 'function') {
      const now = this.region();
      if (now !== this.current) {
        this.current?.removeAttribute('aria-busy');
        this.current?.classList.remove('waiting-dim');
        now?.setAttribute('aria-busy', 'true');
        this.current = now;
      }
    }
    const region = this.current;
    if (!region) return;
    const content = this.options.content?.() ?? (region.childElementCount > 0 || (region.textContent ?? '').trim() !== '');
    // The region's part inside the window: the overlay centres on what is visible.
    // ponytail: placed on each tick, so a scroll or resize is followed within 200 ms, not at once.
    const box = region.getBoundingClientRect();
    const left = Math.max(0, box.left);
    const top = Math.max(0, box.top);
    const width = Math.min(window.innerWidth, box.right) - left;
    // An empty region is often no taller than nothing (History's list before its first row): the window below its top.
    const height = Math.min(window.innerHeight, box.height > 0 ? box.bottom : window.innerHeight) - top;
    const { root, badge, box: overlay, boxLabel } = this.layer;
    root.hidden = width <= 0 || height <= 0 || (!content && state.stage === 'badge');
    Object.assign(root.style, { left: `${left}px`, top: `${top}px`, width: `${Math.max(0, width)}px`, height: `${Math.max(0, height)}px` });
    badge.hidden = !content;
    overlay.hidden = state.stage === 'badge';
    boxLabel.hidden = content;
    region.classList.toggle('waiting-dim', content && state.stage !== 'badge');
  }
}
