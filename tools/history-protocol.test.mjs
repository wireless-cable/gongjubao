/**
 * The History webview's message guard (REQ-ARC-031, REQ-HIS-032).
 *
 * @covers REQ-ARC-031
 *
 * **This file was at 0% coverage**, which is the worst place in the repository for it to have
 * been: `isFromHistory` is a *trust boundary*. REQ-ARC-031 contemplates a webview restored
 * from an older build posting messages this one never wrote, and the log's own dispatch
 * records what that costs when it is not checked — before `FILE_ACTIONS` was matched against
 * a declared set, any `gongjubao.*` command was reachable with arguments of the sender's
 * choosing. This view's actions **write to the working tree**.
 *
 * So the guard is tested in both directions: everything it must accept, and every shape a
 * page could send that it must not.
 */

import { describe, it, expect } from 'vitest';
import { isFromHistory, HISTORY_ACTIONS } from '../src/core/history/protocol.ts';

describe('UT-ARC-031 — what the History view accepts', () => {
  it('accepts a row being activated, and a revision being opened', () => {
    expect(isFromHistory({ kind: 'activate', hash: 'abc123' })).toBe(true);
    expect(isFromHistory({ kind: 'openRevision', hash: 'abc123' })).toBe(true);
  });

  it('accepts every action the menu declares', () => {
    // Derived from the catalogue rather than restated: an action added to `HISTORY_ACTIONS`
    // and not to the guard would be a menu entry the extension refuses its own webview for.
    for (const action of HISTORY_ACTIONS) {
      expect(isFromHistory({ kind: 'action', action: action.id, hash: 'abc123' }), action.id)
        .toBe(true);
    }
  });

  it('accepts a tab index, and a request for more history', () => {
    expect(isFromHistory({ kind: 'selectTab', index: 0 })).toBe(true);
    expect(isFromHistory({ kind: 'closeTab', index: 3 })).toBe(true);
    // REQ-PERF-012's request carries nothing the sender chooses, which is what makes it safe
    // to accept from a page restored by an older build.
    expect(isFromHistory({ kind: 'loadMore' })).toBe(true);
  });
});

describe('UT-ARC-031 — what it refuses', () => {
  it('refuses anything that is not an object', () => {
    // A restored webview can post whatever its older script wrote, and `parseMessage`'s note
    // is explicit that the guard must never throw — so every primitive is answered, not hit.
    for (const value of [null, undefined, 0, 1, '', 'activate', true, Symbol.iterator, 12n]) {
      expect(isFromHistory(value), String(value?.toString?.() ?? value)).toBe(false);
    }
  });

  it('refuses a kind this build has never written', () => {
    expect(isFromHistory({ kind: 'somethingElse', hash: 'abc123' })).toBe(false);
    expect(isFromHistory({ hash: 'abc123' })).toBe(false);
    expect(isFromHistory({})).toBe(false);
  });

  it('refuses an action whose id is not in the catalogue', () => {
    // **The one that matters.** These messages reach code that writes to the working tree, so
    // an unrecognised action id must not be forwarded to anything that would look it up.
    expect(isFromHistory({ kind: 'action', action: 'gongjubao.reset', hash: 'abc' })).toBe(false);
    expect(isFromHistory({ kind: 'action', action: '', hash: 'abc' })).toBe(false);
    expect(isFromHistory({ kind: 'action', hash: 'abc' })).toBe(false);
    // And an action with no hash: the caller would resolve `undefined` as a revision.
    expect(isFromHistory({ kind: 'action', action: HISTORY_ACTIONS[0].id })).toBe(false);
  });

  it('refuses a hash that is not a string', () => {
    for (const hash of [null, 42, {}, ['abc'], undefined]) {
      expect(isFromHistory({ kind: 'activate', hash }), JSON.stringify(hash)).toBe(false);
    }
  });

  it('refuses an index that is not a whole, non-negative number', () => {
    // A tab index reaches an array. Negative, fractional and non-finite values are each a
    // different way of reading the wrong element or none, so each is refused rather than
    // clamped — clamping would silently act on a tab the sender did not name.
    for (const index of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '0', null, undefined]) {
      expect(isFromHistory({ kind: 'selectTab', index }), String(index)).toBe(false);
      expect(isFromHistory({ kind: 'closeTab', index }), String(index)).toBe(false);
    }
  });

  it('ignores extra properties rather than refusing the message', () => {
    // A newer page posting a field this build does not read is not an attack, and refusing it
    // would break the forward compatibility REQ-ARC-031 is about in the first place.
    expect(isFromHistory({ kind: 'activate', hash: 'abc1', unknownField: 'ignored' })).toBe(true);
  });
});
