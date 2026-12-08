/**
 * UT-DIF-107 — word wrap in the diff and merge tabs: the setting with Alt+Z's override, the page's check of it,
 * and the lines in view (the token window) from the lines as drawn (REQ-DIF-107).
 *
 * @covers REQ-DIF-107
 */

import { describe, it, expect } from 'vitest';
import { linesInView, pageWrap, wrapOf } from '../src/core/diff/word-wrap.ts';
import { requestWindow } from '../src/core/theme/paint.ts';

describe('UT-DIF-107 — word wrap in the diff and merge tabs', () => {
  it('wraps as the setting says, with no override', () => {
    expect(wrapOf('off', 80, undefined)).toEqual({ mode: 'off', column: 80 });
    expect(wrapOf('on', 80, undefined)).toEqual({ mode: 'on', column: 80 });
    expect(wrapOf('wordWrapColumn', 40, undefined)).toEqual({ mode: 'wordWrapColumn', column: 40 });
    expect(wrapOf('bounded', 120, undefined)).toEqual({ mode: 'bounded', column: 120 });
  });

  it('Alt+Z on wraps at the setting where it wraps, at the view where it is off; off wraps nothing', () => {
    expect(wrapOf('off', 80, true)).toEqual({ mode: 'on', column: 80 });
    expect(wrapOf('wordWrapColumn', 40, true)).toEqual({ mode: 'wordWrapColumn', column: 40 });
    expect(wrapOf('bounded', 40, true)).toEqual({ mode: 'bounded', column: 40 });
    expect(wrapOf('on', 80, false)).toEqual({ mode: 'off', column: 80 });
    expect(wrapOf('wordWrapColumn', 40, false)).toEqual({ mode: 'off', column: 40 });
  });

  it('takes an unknown mode as off and an unusable column as 80', () => {
    expect(wrapOf('sometimes', 0, undefined)).toEqual({ mode: 'off', column: 80 });
    expect(wrapOf(undefined, 2.5, undefined)).toEqual({ mode: 'off', column: 80 });
    expect(wrapOf('on', '40', undefined)).toEqual({ mode: 'on', column: 80 });
  });

  it('the page takes only a known mode and a whole column from 1 to 10000', () => {
    expect(pageWrap({ mode: 'bounded', column: 40 })).toEqual({ mode: 'bounded', column: 40 });
    for (const bad of [null, 'on', {}, { mode: 'on' }, { mode: 'wrap', column: 40 }, { mode: 'on', column: 0 }, { mode: 'on', column: 1.5 }, { mode: 'on', column: 10_001 }]) {
      expect(pageWrap(bad)).toBeNull();
    }
  });

  it('the lines in view come from the lines as drawn, so a wrapped line above moves the window', () => {
    // 100 lines of 20 px, but line 10 is wrapped to 10 rows (200 px): line 50 starts at 50*20 + 180 px.
    const top = (line) => line * 20 + (line > 10 ? 180 : 0);
    const column = { lines: 100, top, scrollTop: top(50), clientHeight: 200, scrollHeight: top(100) };
    expect(linesInView(column)).toEqual({ first: 50, last: 60 });
    const far = { ...column, scrollTop: top(90), clientHeight: 100 };
    expect(linesInView(far)).toEqual({ first: 90, last: 95 });
    const { first, last } = linesInView(far);
    expect(requestWindow(first, last, 100, last - first)).toEqual({ from: 85, to: 100 });
    // The control: the old count (`scrollTop / lineHeight`) said line 99, and its window left 90 to 93 out.
    expect(requestWindow(far.scrollTop / 20, (far.scrollTop + 100) / 20, 100, 5)).toEqual({ from: 94, to: 100 });
  });
});
