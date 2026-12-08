/**
 * The offline step's decisions — UT-TST-044. The step itself is CI-TST-044 (`npm run check:offline`).
 *
 * @covers REQ-TST-044
 */

import { describe, it, expect } from 'vitest';
import { inNamespace, namespaceAvailable, namespaceHolds, CONNECT_PROBE } from './check-offline.mjs';

/** @covers REQ-TST-044 */
describe('UT-TST-044 — the suite runs with networking disabled, and the step proves it is', () => {
  it('runs everything through unshare -rn', () => {
    expect(inNamespace('npx', ['vitest', 'run', 'tools'])).toEqual(['unshare', ['-rn', 'npx', 'vitest', 'run', 'tools']]);
  });

  it('skips with a reason where the namespace cannot be made, and only there', () => {
    expect(namespaceAvailable('darwin', { status: 0 })).toEqual({ ok: false, reason: 'not Linux (darwin)' });
    expect(namespaceAvailable('linux', { error: { code: 'ENOENT' } }).reason).toMatch(/could not be run \(ENOENT\)/);
    expect(namespaceAvailable('linux', { status: 1, stderr: 'unshare: unshare failed: Operation not permitted\n' }).reason)
      .toMatch(/refused \(unshare: unshare failed: Operation not permitted\)/);
    expect(namespaceAvailable('linux', { status: 0, stderr: '' })).toEqual({ ok: true });
  });

  it('accepts the namespace only when the connection fails — a connection that succeeds is the control', () => {
    expect(namespaceHolds({ status: 2, stdout: 'ENETUNREACH\n' })).toBe(true);
    expect(namespaceHolds({ status: 2, stdout: 'timeout\n' })).toBe(true);
    expect(namespaceHolds({ status: 0, stdout: 'connected\n' })).toBe(false);
    // The probe dials an address, so no name lookup can stand in for the network.
    expect(CONNECT_PROBE).toContain("host:'1.1.1.1'");
  });
});
