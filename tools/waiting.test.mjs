/**
 * The waiting pattern (REQ-NTF-013).
 *
 * @covers REQ-NTF-013
 *
 * A fetch longer than 1.5 seconds shows a loading animation. Past 10 seconds a loading bar
 * also shows, moving at random between 2 % and 95 % over 10 seconds to 1 minute and then
 * staying at 95 % until the load ends; the randomness keeps it from looking obviously fake.
 *
 * The randomness is what makes this worth testing rather than eyeballing: a curve that varies
 * is a curve nobody notices going backwards, and a bar that goes backwards is the one thing a
 * user will not forgive.
 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
import {
  waitingAt, barDuration, seedFor, NOT_WAITING,
  SPINNER_AFTER_MS, BAR_AFTER_MS, BAR_START, BAR_HOLD, BAR_MIN_MS, BAR_MAX_MS,
} from '../src/core/notify/waiting.ts';

const SEED = seedFor('history:MAINTAINERS');

describe('UT-NTF-013 — the three states, and the thresholds between them', () => {
  it('shows only the badge for a wait nobody notices, under 300 ms (DESIGN §8.1)', () => {
    // A spinner that flashes for 200 ms is worse than no spinner: it draws the eye to
    // something that has already finished. The badge is not motion; it is there from 0 ms.
    expect(SPINNER_AFTER_MS).toBe(300);
    expect(NOT_WAITING).toEqual({ stage: 'badge', animate: false, bar: null });
    for (const elapsed of [0, 1, 250, SPINNER_AFTER_MS - 1]) {
      expect(waitingAt(elapsed, SEED), `${elapsed} ms`).toEqual(NOT_WAITING);
    }
  });

  it('dims and animates from 300 ms, without a bar (the overlay stage)', () => {
    for (const elapsed of [SPINNER_AFTER_MS, 1_000, 3_000, BAR_AFTER_MS - 1]) {
      expect(waitingAt(elapsed, SEED), `${elapsed} ms`).toEqual({ stage: 'overlay', animate: true, bar: null });
    }
  });

  it('adds the bar at 10 s, and keeps animating', () => {
    const state = waitingAt(BAR_AFTER_MS, SEED);
    expect(state.stage).toBe('bar');
    expect(state.animate).toBe(true);
    expect(state.bar).toBeCloseTo(BAR_START, 6);
  });
});

describe('UT-NTF-013 — the bar travels 2% to 95%, and stops there', () => {
  it('starts at 2% rather than at nothing', () => {
    // An empty bar reads as "nothing is happening", which is the opposite of what it is for.
    expect(waitingAt(BAR_AFTER_MS, SEED).bar).toBeCloseTo(0.02, 6);
  });

  it('reaches 95% and holds, however long the wait goes on', () => {
    // The gap to 100% is the point: a bar that filled and sat there would be a completed
    // thing that had not completed — a worse lie than an unfinished one.
    const done = BAR_AFTER_MS + barDuration(SEED);
    for (const elapsed of [done, done + 1_000, done + 600_000, done + 86_400_000]) {
      expect(waitingAt(elapsed, SEED).bar).toBeCloseTo(BAR_HOLD, 6);
    }
  });

  it('never goes backwards, at any point of any seed', () => {
    // **Monotonic by construction, asserted anyway.** A curve built by adding jitter to a
    // value can retreat; this one is a piecewise-linear walk over positive weights and
    // cannot. This is the assertion that would catch someone changing that.
    for (const key of ['a', 'blame:src/x.ts', 'index', 'log:page', 'zzzz']) {
      const seed = seedFor(key);
      let previous = -1;
      for (let elapsed = BAR_AFTER_MS; elapsed <= BAR_AFTER_MS + BAR_MAX_MS + 5_000; elapsed += 97) {
        const bar = waitingAt(elapsed, seed).bar;
        expect(bar, `${key} at ${elapsed} ms`).toBeGreaterThanOrEqual(previous);
        expect(bar).toBeLessThanOrEqual(BAR_HOLD + 1e-9);
        previous = bar;
      }
    }
  });

  it('takes between ten seconds and a minute to get there', () => {
    for (const key of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
      const duration = barDuration(seedFor(key));
      expect(duration).toBeGreaterThanOrEqual(BAR_MIN_MS);
      expect(duration).toBeLessThanOrEqual(BAR_MAX_MS);
    }
  });
});

describe('UT-NTF-013 — random enough not to look fake, reproducible enough to test', () => {
  it('gives the same curve for the same seed, twice', () => {
    // The half of "random" that matters to this project: without it there is no way to
    // assert anything above, and the test would be "it looks plausible".
    const once = [11_000, 20_000, 35_000].map((at) => waitingAt(at, SEED).bar);
    const again = [11_000, 20_000, 35_000].map((at) => waitingAt(at, SEED).bar);
    expect(once).toEqual(again);
  });

  it('gives different curves for different operations', () => {
    const seeds = ['history:a', 'history:b', 'blame:c', 'index:d'].map(seedFor);
    const shapes = seeds.map((seed) => [12_000, 18_000, 26_000].map((at) => waitingAt(at, seed).bar));
    const distinct = new Set(shapes.map((shape) => JSON.stringify(shape)));
    expect(distinct.size).toBe(shapes.length);
    // And the durations differ too, so two waits of the same length do not finish together.
    expect(new Set(seeds.map(barDuration)).size).toBe(seeds.length);
  });

  it('is not a straight line, which is what "obviously fake" looks like', () => {
    // A constant-rate bar is the one everybody recognises. The rate is sampled across the
    // travel and must vary by more than rounding.
    const duration = barDuration(SEED);
    const samples = Array.from({ length: 16 }, (_, index) =>
      waitingAt(BAR_AFTER_MS + (duration * (index + 1)) / 17, SEED).bar);
    const rates = samples.slice(1).map((value, index) => value - samples[index]);
    expect(Math.max(...rates) - Math.min(...rates)).toBeGreaterThan(0.005);
  });
});

describe('UT-NTF-013 — reduced motion, and the promise not to invent a number', () => {
  it('withholds the bar entirely when motion is reduced', () => {
    // REQ-A11Y-006 exists because a moving thing is what some people need suppressed, and a
    // *deliberately slow* moving thing is the worst case of it. The surface still says it is
    // working — `animate` stays true so the caller can render something static.
    for (const elapsed of [BAR_AFTER_MS, 30_000, 120_000]) {
      expect(waitingAt(elapsed, SEED, { reducedMotion: true })).toEqual({ stage: 'overlay', animate: true, bar: null });
    }
    // And still shows nothing at all below the first threshold.
    expect(waitingAt(SPINNER_AFTER_MS - 100, SEED, { reducedMotion: true })).toEqual(NOT_WAITING);
  });

  it('exposes no way to caption the bar with a number', () => {
    // REQ-NTF-013 forbids a percentage, an ETA or a count, because nothing here knows one.
    // Asserted against the module's own surface: a function returning a string would be the
    // thing that made it possible.
    const returned = waitingAt(30_000, SEED);
    expect(Object.keys(returned).sort()).toEqual(['animate', 'bar', 'stage']);
    expect(typeof returned.bar).toBe('number');
  });
});

describe('UT-NTF-013 — one pattern, and it does not lie to a screen reader', () => {
  const read = (...parts) => readFileSync(join(ROOT, ...parts), 'utf8');
  const indicator = read('src', 'webview', 'waiting.ts');

  it('is the same component in both webviews', () => {
    // *"The same loading pattern should be everywhere where we take longer to load the first
    // information in."* Two implementations of one pattern is how two patterns start, so the
    // requirement is held by there being one component and both pages importing it.
    for (const page of ['main.ts', 'history.ts']) {
      expect(read('src', 'webview', page), page).toContain("from './waiting'");
      expect(read('src', 'webview', page), page).toContain('new WaitingIndicator(');
    }
  });

  it('History\'s diff waits under the shared indicator, not a bare Loading…', () => {
    const history = read('src', 'webview', 'history.ts').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(history).not.toContain("'Loading…'");
    expect(history).toMatch(/new WaitingIndicator\([\s\S]*?'Loading changes…'\)/);
  });

  it('never announces the invented number', () => {
    // **The one place the fiction would do real harm.** A progress-bar role carries an
    // `aria-valuenow`, and announcing an invented percentage to the user with the least other
    // evidence is worse than saying nothing. The region is `aria-busy` and the label is a
    // `status` that speaks once.
    //
    // Matched against the **code**, with comments stripped: the first version of this test
    // failed on the sentence above, which is the comment explaining why the role is absent.
    // A source-text assertion that reads prose is one that fails when the prose is right.
    const code = indicator.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).not.toContain('progressbar');
    expect(code).not.toContain('aria-valuenow');
    expect(indicator).toContain("setAttribute('aria-busy', 'true')");
    expect(indicator).toContain("setAttribute('role', 'status')");
    expect(indicator).toContain("setAttribute('aria-live', 'polite')");
  });

  it('draws DESIGN §8.1\'s stages: the badge and the overlay hidden from screen readers and the pointer, the dim on the content', () => {
    const code = indicator.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    expect(code).toContain("state.stage");
    expect(code).toContain("'waiting-dim'");
    // The inline form (the review page) shows its badge at once and its ring from 300 ms, and dims nothing;
    // The ring keeps its place before then (`visibility`, not `hidden`), so the badge does not move.
    expect(code).toMatch(/inline[\s\S]*ring\.style\.visibility = state\.stage === 'badge' \? 'hidden' : ''/);
    expect(read('src', 'webview', 'base.css')).toContain('.waiting-inline .waiting-badge {');
    expect(code).toMatch(/root\.className = 'waiting-layer';\s*root\.setAttribute\('aria-hidden', 'true'\)/);
    expect(read('src', 'webview', 'base.css')).toMatch(/\.waiting-layer \{[^}]*pointer-events: none/);
  });

  it('speaks through one live region per page, present from load, never hidden or switched, at most every 5 s', () => {
    const code = indicator.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    // One region, made when the module loads, and nothing else in the indicator with a role.
    expect(code.match(/setAttribute\('role', 'status'\)/g)).toHaveLength(1);
    expect(code).toMatch(/^if \(document\.body\) liveRegion\(\);$/m);
    // Never switched, never hidden: no `aria-live` but its one `polite`, no `.hidden` on it.
    expect(code.match(/'aria-live'/g)).toHaveLength(1);
    expect(code).not.toMatch(/live(Region\(\))?\.hidden/);
    expect(code).toContain('READ_OUT_MS = 5_000');
    // The visible badge and the inline form are not read: the region speaks for them.
    expect(code).toMatch(/this\.element\.setAttribute\('aria-hidden', 'true'\)/);
    // The review page leaves the 5 s to the region.
    const review = read('src', 'webview', 'review.ts');
    expect(review).not.toContain('now - announced');
    // Its toolbar status is drawn, not a second live region; a change of it is read out through the page's region.
    expect(review).not.toContain("'aria-live'");
    expect(review).toMatch(/announce\(labels\.status, true\)/);
    expect(review).toMatch(/announce\(next\.status, true\)/);
  });

  it('reads the motion preference on every tick, not once', () => {
    // VS Code applies the setting live. An indicator that checked at startup would keep
    // moving for the rest of the session after somebody turned motion off.
    const paint = indicator.slice(indicator.indexOf('private paint()'));
    expect(paint).toContain('prefers-reduced-motion');
  });

  it('guards every animation, in the one stylesheet that holds the rules (base.css, DESIGN §8.1)', () => {
    // The arithmetic withholds the bar under reduced motion; these make sure the pulse and
    // the slide go with it, rather than being the one moving thing left on the screen.
    const css = read('src', 'webview', 'base.css');
    const guarded = css.split('@media (prefers-reduced-motion: no-preference)').slice(1).join('');
    for (const moving of ['transition: width']) {
      expect(css, `base.css declares ${moving}`).toContain(moving);
      expect(guarded, `base.css leaves ${moving} unguarded`).toContain(moving);
    }
    // The ring turns only inside the guard; the overlay and the badge are drawn by base.css.
    expect(guarded, 'base.css leaves the ring turning unguarded').toContain('animation: waiting-turn');
    expect(css.split('@media (prefers-reduced-motion: no-preference)')[0]).not.toContain('animation:');
    for (const rule of ['.waiting-layer', '.waiting-badge', '.waiting-box', '.waiting-ring', '.waiting-dim > *']) {
      expect(css, `base.css draws ${rule}`).toContain(`${rule} {`);
    }
    // No copy left; every page with the indicator takes the rules from base.css.
    for (const sheet of ['graph.css', 'history.css', 'review.css']) {
      const page = read('src', 'webview', sheet);
      expect(page, `${sheet} imports base.css`).toMatch(/@import '\.\/base\.css';/);
      for (const copy of [/\.waiting-label\s*\{/, /\.waiting-bar\s*\{/, /\.waiting-fill\s*\{/, /@keyframes waiting-pulse/, /^\.waiting\s*\{/m]) {
        expect(page, `${sheet} still has ${copy}`).not.toMatch(copy);
      }
    }
  });

  it('a stopping wait empties only what it wrote, so another region\'s read-out stays', async () => {
    const writes = [];
    const element = () => {
      let text = '';
      return {
        className: '', hidden: false, setAttribute() {}, append() {},
        get textContent() { return text; },
        set textContent(value) { text = value; writes.push(value); },
      };
    };
    vi.stubGlobal('document', { body: element(), createElement: element });
    vi.resetModules();
    try {
      const { announce, hush, liveRegion } = await import('../src/webview/waiting.ts');
      expect(announce('Loading commit details…')).toBe(true);
      // The rows' wait ends: it wrote nothing that is still there, so the details' read-out stays.
      hush('Updating…');
      expect(liveRegion().textContent).toBe('Loading commit details…');
      // The details' own wait ends: its text goes, and the next wait is read again at once.
      hush('Loading commit details…');
      expect(liveRegion().textContent).toBe('');
      expect(announce('Loading commit details…')).toBe(true);
      // A wait that wrote nothing empties nothing.
      hush(undefined);
      expect(liveRegion().textContent).toBe('Loading commit details…');
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('a status change is read out even 1 s after a copy-count read-out (forced past the 5 s limit, which it then restarts)', async () => {
    const element = () => {
      let text = '';
      return { className: '', hidden: false, setAttribute() {}, append() {}, get textContent() { return text; }, set textContent(value) { text = value; } };
    };
    vi.stubGlobal('document', { body: element(), createElement: element });
    vi.useFakeTimers();
    vi.resetModules();
    try {
      const { announce, liveRegion } = await import('../src/webview/waiting.ts');
      expect(announce('Copying 3 of 10 files…')).toBe(true);
      vi.advanceTimersByTime(1_000);
      // The control: dropped by the 5 s limit without the fix.
      expect(announce('Dry run finished: 1 step stopped on a conflict', true)).toBe(true);
      expect(liveRegion().textContent).toBe('Dry run finished: 1 step stopped on a conflict');
      // The limit starts again from the forced read-out: the copy count 1 s later waits.
      vi.advanceTimersByTime(1_000);
      expect(announce('Copying 4 of 10 files…')).toBe(false);
      expect(liveRegion().textContent).toBe('Dry run finished: 1 step stopped on a conflict');
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('a wait that read out restarts the 5 s limit when it ends, even when a forced status replaced its text', async () => {
    const element = () => {
      let text = '';
      return { className: '', hidden: false, setAttribute() {}, append() {}, get textContent() { return text; }, set textContent(value) { text = value; } };
    };
    vi.stubGlobal('document', { body: element(), createElement: element });
    vi.resetModules();
    vi.useFakeTimers();
    try {
      const { announce, hush, liveRegion } = await import('../src/webview/waiting.ts');
      // Dry Run's wait reads Working…; its result page forces its status; the wait ends.
      expect(announce('Working…')).toBe(true);
      vi.advanceTimersByTime(1_000);
      announce('Dry run finished: Apply runs the same steps', true);
      hush('Working…');
      // The status stays (another read-out), and Apply's Working…, a second later, is read.
      expect(liveRegion().textContent).toBe('Dry run finished: Apply runs the same steps');
      vi.advanceTimersByTime(1_000);
      expect(announce('Working…')).toBe(true);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      vi.resetModules();
    }
  });

  it('reads out each wait: the same label again, and a wait within 5 s of an earlier one', async () => {
    // A stub page: the live region records every text written into it.
    const writes = [];
    const element = () => {
      let text = '';
      return {
        className: '', hidden: false, setAttribute() {}, append() {},
        get textContent() { return text; },
        set textContent(value) { text = value; writes.push(value); },
      };
    };
    vi.stubGlobal('document', { body: element(), createElement: element });
    vi.useFakeTimers();
    try {
      const { announce, hush, READ_OUT_MS } = await import('../src/webview/waiting.ts');
      // Dry Run's wait, read out, then over.
      announce('Working…');
      hush('Working…');
      // Apply's wait, 1 s later, with the same label: read out again.
      vi.advanceTimersByTime(1_000);
      announce('Working…');
      expect(writes.filter((text) => text === 'Working…')).toHaveLength(2);
      // Within one wait the 5 s limit holds (say()'s copy count) — the control.
      announce('Copied 3 of 9 commits');
      expect(writes.at(-1)).toBe('Working…');
      vi.advanceTimersByTime(READ_OUT_MS);
      announce('Copied 7 of 9 commits');
      expect(writes.at(-1)).toBe('Copied 7 of 9 commits');
      // stop() is where a wait ends, so it is what hushes, and only what that wait wrote.
      const stop = indicator.slice(indicator.indexOf('  stop(): void {'), indicator.indexOf('  private paint()'));
      expect(stop).toContain('hush(this.wrote)');
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe('UT-LOG-130b — the Log\'s rows, details and changed files each wait under their own indicator', () => {
  const read = (...parts) => readFileSync(join(ROOT, ...parts), 'utf8');
  const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

  it('makes three indicators, one per region, and starts the rows\' on the page\'s busy', () => {
    const main = code(read('src', 'webview', 'main.ts'));
    const made = [...main.matchAll(/new WaitingIndicator\([\s\S]*?'([^']+…)'/g)].map((match) => match[1]);
    expect(made).toEqual(['Updating…', 'Loading commit details…', 'Loading changed files…']);
    // The rows keep their content; a busy page with no rows is a first load and gets the overlay's label.
    expect(main).toMatch(/new WaitingIndicator\(scroller, 'Updating…', \{ content: \(\) => rows\.length > 0 \}\)/);
    expect(main).toMatch(/case 'busy':[\s\S]*?if \(known\.busy\) rowsWaiting\.start\('rows'\);\s*else rowsWaiting\.stop\(\);/);
    // The details' fields and the changed files are separate regions, so each is dimmed once.
    expect(main).toContain("info.className = 'details-info';");
  });

  it('draws no Updating… strip any more, nor its pulse', () => {
    expect(read('src', 'webview', 'main.ts')).not.toContain('refreshing');
    expect(read('src', 'webview', 'graph.css')).not.toContain('.refreshing');
    expect(read('src', 'webview', 'base.css')).not.toContain('waiting-pulse');
  });
});
