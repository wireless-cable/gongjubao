/**
 * When the welcome page opens again after an update — UT-SET-041 (REQ-SET-041).
 */
import { describe, it, expect } from 'vitest';
import { welcomeAfterUpdate } from '../src/core/welcome/version.ts';

describe('UT-SET-041 — the welcome page after every version change', () => {
  it('opens after a major, a minor, a patch, a pre-release and a downgrade', () => {
    expect(welcomeAfterUpdate('0.11.5', '0.12.0')).toBe(true);
    expect(welcomeAfterUpdate('0.11.5', '1.0.0')).toBe(true);
    // #134 2A: patches and pre-releases too (they kept it shut before).
    expect(welcomeAfterUpdate('0.11.5', '0.11.6')).toBe(true);
    expect(welcomeAfterUpdate('0.12.0', '0.13.0')).toBe(true);
    expect(welcomeAfterUpdate('0.11.5', '0.12.0-rc.1')).toBe(true);
    expect(welcomeAfterUpdate('0.12.0', '0.10.0')).toBe(true);
  });

  it('does not open on the same version, or when no version was recorded', () => {
    expect(welcomeAfterUpdate('0.12.0', '0.12.0')).toBe(false);
    // Before the rule nothing was recorded: the first activation with it records and stays shut.
    expect(welcomeAfterUpdate(undefined, '0.12.0')).toBe(false);
  });
});
