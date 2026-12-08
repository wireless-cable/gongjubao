#!/usr/bin/env node
/**
 * CI-TST-044: the suite passes with networking disabled (REQ-TST-044).
 *
 * @covers REQ-TST-044
 *
 * Runs tier 1 (`npx vitest run tools`) inside a user and network namespace (`unshare -rn`): no
 * root, and nothing but a loopback that is down. Before the tests, the step proves the namespace
 * holds — a connection attempt from inside it must fail, and if it succeeds the step fails, since
 * a passing suite would then prove nothing. Where `unshare -rn` cannot run (not Linux, or a kernel
 * that refuses unprivileged user namespaces) the step says so and passes with that notice: the CI
 * runner is Linux, and that is where the claim is proved.
 *
 * Measured: 3 222 tier-1 tests under the namespace in 5.0 s, against
 * 4.5 s without.
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** The probe that must fail inside the namespace: a TCP connect to an address, no DNS involved. */
export const CONNECT_PROBE = [
  "const s=require('net').connect({host:'1.1.1.1',port:443});",
  "s.setTimeout(3000,()=>{console.log('timeout');process.exit(2)});",
  "s.on('connect',()=>{console.log('connected');process.exit(0)});",
  "s.on('error',(e)=>{console.log(e.code);process.exit(2)});",
].join('');

/** Everything run inside the namespace goes through `unshare -rn`. */
export function inNamespace(command, args) {
  return ['unshare', ['-rn', command, ...args]];
}

/**
 * Whether the namespace can be made, from the result of `unshare -rn true`: `{ ok: true }` or the
 * reason it cannot, worded for the notice.
 */
export function namespaceAvailable(platform, result) {
  if (platform !== 'linux') return { ok: false, reason: `not Linux (${platform})` };
  if (result.error) return { ok: false, reason: `unshare could not be run (${result.error.code ?? result.error.message})` };
  if (result.status !== 0) {
    const said = String(result.stderr ?? '').trim().split('\n').pop();
    return { ok: false, reason: `unshare -rn refused (${said || `exit ${result.status}`})` };
  }
  return { ok: true };
}

/** The probe's verdict: the namespace holds only when the connection did not succeed. */
export function namespaceHolds(result) {
  return result.status !== 0 && !String(result.stdout ?? '').includes('connected');
}

function main() {
  const [tool, toolArgs] = inNamespace('true', []);
  const available = namespaceAvailable(process.platform, spawnSync(tool, toolArgs, { encoding: 'utf8' }));
  if (!available.ok) {
    console.log(`check:offline skipped — ${available.reason}. CI-TST-044 is proved on the Linux CI runner.`);
    return 0;
  }

  const [probe, probeArgs] = inNamespace(process.execPath, ['-e', CONNECT_PROBE]);
  const probed = spawnSync(probe, probeArgs, { encoding: 'utf8', timeout: 10_000 });
  if (!namespaceHolds(probed)) {
    console.error('FAILURE: CI-TST-044 — a connection succeeded inside the namespace, so the suite run there would prove nothing.');
    return 1;
  }
  console.log(`check:offline: the namespace has no network (connect → ${String(probed.stdout).trim() || `exit ${probed.status}`}); running tier 1 inside it.`);

  const [run, runArgs] = inNamespace('npx', ['vitest', 'run', 'tools']);
  const tests = spawnSync(run, runArgs, { stdio: 'inherit' });
  if (tests.status !== 0) {
    console.error('FAILURE: CI-TST-044 — tier 1 did not pass with networking disabled.');
    return tests.status ?? 1;
  }
  console.log('check:offline passed — tier 1 passes with networking disabled (CI-TST-044).');
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = main();
