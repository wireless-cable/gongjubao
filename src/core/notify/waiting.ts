/**
 * One waiting pattern, everywhere the first data is slow (REQ-NTF-013).
 *
 * **The bar is not a measurement, and this file is where that is enforced.** It reports
 * nothing about how much work is done, because nothing here knows: `git log --follow` gives
 * no total until it ends, and neither does a blame or an index build. What it says is *the
 * extension is still working*, which is true. So there is no function here that returns an
 * ETA, a count or a percentage-as-text, and the requirement forbids captioning it with one.
 *
 * The thresholds are what keep that honest. A wait short enough to notice never gets a bar
 * at all, and a wait short enough not to notice gets nothing — a spinner that flashes for
 * 200 ms is worse than no spinner, because it draws the eye to something already finished.
 *
 * Pure and seeded so the curve can be tested. A curve nothing can predict is a curve nothing
 * can assert on, and "it looks plausible" is not a test.
 */

/** Below this only the badge shows; from here the dim and the overlay (DESIGN §8.1). */
export const SPINNER_AFTER_MS = 300;

/** Above this, the bar joins the animation. */
export const BAR_AFTER_MS = 10_000;

/** The bar starts here rather than at zero: an empty bar reads as "nothing is happening". */
export const BAR_START = 0.02;

/**
 * And stops here, short of full, until the content actually arrives.
 *
 * The gap is the point. A bar that reached 100% and sat there would be a completed thing
 * that had not completed, which is a worse lie than an unfinished one.
 */
export const BAR_HOLD = 0.95;

/** The window the total duration is drawn from, per operation. */
export const BAR_MIN_MS = 10_000;
export const BAR_MAX_MS = 60_000;

/** How many segments the curve is built from; more is smoother and less irregular. */
const SEGMENTS = 8;

/**
 * A small deterministic generator.
 *
 * `mulberry32`, chosen because it is eleven lines, needs no dependency and is stable across
 * platforms — which is the whole requirement here. Nothing cryptographic depends on it, and
 * nothing should: it exists so that two runs of the same wait draw the same curve.
 */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A stable seed for a named operation, so the same wait redraws the same way. */
export function seedFor(key: string): number {
  let hash = 2166136261;
  for (let index = 0; index < key.length; index++) {
    hash ^= key.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** How long this operation's bar takes to travel from `BAR_START` to `BAR_HOLD`. */
export function barDuration(seed: number): number {
  return BAR_MIN_MS + random(seed)() * (BAR_MAX_MS - BAR_MIN_MS);
}

/**
 * The shape of the travel, as a monotonic piecewise-linear curve.
 *
 * **Monotonic by construction rather than by hope.** The segments' widths are drawn from the
 * seed and normalised, so each one covers a positive share of the distance and the value
 * only ever increases — the bar speeds up and slows down without ever going backwards, which
 * is what "not too obviously fake" means and also what a user will never forgive if it is
 * wrong. A curve built by adding jitter to a value can go backwards; this one cannot.
 */
function shape(seed: number, fraction: number): number {
  const next = random(seed ^ 0x9e3779b9);
  // One weight per segment, none of them zero, so no segment is instantaneous.
  const weights = Array.from({ length: SEGMENTS }, () => 0.25 + next());
  const total = weights.reduce((sum, weight) => sum + weight, 0);

  const at = fraction * SEGMENTS;
  const index = Math.min(SEGMENTS - 1, Math.floor(at));
  const within = at - index;

  let before = 0;
  for (let step = 0; step < index; step++) before += weights[step] as number;
  return (before + (weights[index] as number) * within) / total;
}

/** What a surface should be showing, after `elapsed` milliseconds of waiting. */
export interface Waiting {
  /**
   * DESIGN §8.1's stage: `badge` before `SPINNER_AFTER_MS` (the badge only, for a region with
   * content; nothing drawn for an empty one), `overlay` until `BAR_AFTER_MS` (the dim and the
   * overlay, its label in it for an empty region), `bar` once the bar shows. Reduced motion
   * stays at `overlay`: the bar is withheld.
   */
  readonly stage: 'badge' | 'overlay' | 'bar';
  /** Whether the indeterminate animation is shown. */
  readonly animate: boolean;
  /** The bar's position from 0 to 1, or `null` when there is no bar yet. */
  readonly bar: number | null;
}

export const NOT_WAITING: Waiting = { stage: 'badge', animate: false, bar: null };

/**
 * `elapsed` is how long the content has been awaited; `seed` identifies the operation.
 *
 * `reducedMotion` is not a detail: REQ-A11Y-006 exists because a moving thing is exactly
 * what some people need suppressed, and a *deliberately slow* moving thing is the worst
 * case of it. With it set the surface still says it is working — `animate` stays true so the
 * caller can render something static — and the bar is withheld entirely, because a bar's
 * only content is its movement.
 */
export function waitingAt(
  elapsed: number,
  seed: number,
  options: { reducedMotion?: boolean } = {},
): Waiting {
  if (elapsed < SPINNER_AFTER_MS) return NOT_WAITING;
  if (elapsed < BAR_AFTER_MS || options.reducedMotion) return { stage: 'overlay', animate: true, bar: null };

  const duration = barDuration(seed);
  const travelled = Math.min(1, (elapsed - BAR_AFTER_MS) / duration);
  return {
    stage: 'bar',
    animate: true,
    bar: BAR_START + (BAR_HOLD - BAR_START) * shape(seed, travelled),
  };
}
