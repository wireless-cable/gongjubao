/**
 * The context-key catalogue — a pure domain module under `src/core`.
 *
 * @covers REQ-ARC-020
 *
 * This runs under plain Node with no VS Code download, which is the whole point of the
 * domain/adapter split REQ-ARC-020 mandates: `src/core/context-keys.ts` holds the
 * catalogue and the diffing, `src/context-keys.ts` holds the `setContext` calls.
 */

import { describe, it, expect } from 'vitest';
import {
  CONTEXT_KEYS, DEFAULT_CONTEXT, OPERATION_KINDS, changedKeys,
} from '../src/core/context-keys.ts';

describe('the context-key catalogue is self-consistent', () => {
  it('gives every key a default', () => {
    expect(Object.keys(DEFAULT_CONTEXT).sort()).toEqual([...CONTEXT_KEYS].sort());
  });

  it('starts every operation at "none"', () => {
    expect(OPERATION_KINDS[0]).toBe('none');
    expect(DEFAULT_CONTEXT['gongjubao.operationInProgress']).toBe('none');
  });

  it('covers the operations git can be part-way through', () => {
    for (const kind of ['merge', 'rebase', 'cherry-pick', 'revert', 'bisect']) {
      expect(OPERATION_KINDS).toContain(kind);
    }
  });
});

describe('changedKeys publishes only what moved', () => {
  it('reports nothing when the state is unchanged', () => {
    expect(changedKeys(DEFAULT_CONTEXT, { ...DEFAULT_CONTEXT })).toEqual([]);
  });

  it('reports exactly the keys that differ', () => {
    const next = { ...DEFAULT_CONTEXT, 'gongjubao.hasRepository': true, 'gongjubao.repositoryCount': 3 };
    expect(changedKeys(DEFAULT_CONTEXT, next)).toEqual([
      { key: 'gongjubao.hasRepository', value: true },
      { key: 'gongjubao.repositoryCount', value: 3 },
    ]);
  });

  it('treats a return to the previous value as no change', () => {
    const busy = { ...DEFAULT_CONTEXT, 'gongjubao.operationInProgress': 'rebase' };
    expect(changedKeys(busy, { ...DEFAULT_CONTEXT })).toEqual([
      { key: 'gongjubao.operationInProgress', value: 'none' },
    ]);
    expect(changedKeys(busy, busy)).toEqual([]);
  });
});
