/**
 * UT-TST-063 — one copy of the tests' VS Code builds for every checkout.
 *
 * @covers REQ-TST-063
 */

import { afterEach, describe, it, expect, vi } from 'vitest';
import { Worker } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cacheRoot, shareExtest, SHARED_ENTRIES, withLock } from './test-cache.mjs';

const scratch = () => mkdtempSync(join(tmpdir(), 'ut-tst-063-'));
/** Every holder started, so a failing test leaves none holding a lock forever. */
const started = [];
afterEach(async () => {
  await Promise.all(started.splice(0).map((worker) => worker.terminate()));
});
const CACHE_MODULE = pathToFileURL(new URL('./test-cache.mjs', import.meta.url).pathname).href;

/**
 * A thread that takes the lock on `dir`, as a checkout starting a download does: it logs `trying`, then `in` once it
 * holds the lock, holds it until `release` exists, then logs `out`. Threads, not processes: tier 1 spawns nothing
 * (REQ-TST-001); two threads race on the one `mkdir` as two processes do. It waits for the lock by yielding
 * (`setImmediate`), not by a fixed interval.
 */
function holder(dir, log, id, release) {
  const script = `
    const { appendFileSync, existsSync } = require('node:fs');
    const pause = new Int32Array(new SharedArrayBuffer(4));
    import(${JSON.stringify(CACHE_MODULE)}).then(async ({ withLock }) => {
      appendFileSync(${JSON.stringify(log)}, '${id} trying\\n');
      await withLock(${JSON.stringify(dir)}, () => {
        appendFileSync(${JSON.stringify(log)}, '${id} in\\n');
        while (!existsSync(${JSON.stringify(release)})) Atomics.wait(pause, 0, 0, 5);
        appendFileSync(${JSON.stringify(log)}, '${id} out\\n');
      }, { sleep: () => new Promise((settle) => setImmediate(settle)) });
    });`;
  const worker = new Worker(script, { eval: true });
  started.push(worker);
  return new Promise((settle, fail) => { worker.on('exit', settle); worker.on('error', fail); });
}
const lines = (log) => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);

/** @covers REQ-TST-063 */
describe('UT-TST-063 — the shared VS Code builds', () => {
  it('is under ~/.cache unless GONGJUBAO_TEST_CACHE names another folder or turns it off', () => {
    expect(cacheRoot({})).toMatch(/\.cache\/gongjubao-test$/);
    expect(cacheRoot({ GONGJUBAO_TEST_CACHE: '/x/y' })).toBe('/x/y');
    expect(cacheRoot({ GONGJUBAO_TEST_CACHE: 'off' })).toBeNull();
  });

  it('downloads once when two start together: the second waits for the lock, then finds it made', async () => {
    const dir = join(scratch(), 'v');
    const order = [];
    let release;
    const gate = new Promise((settle) => { release = settle; });
    const first = withLock(dir, async () => {
      order.push('a in');
      await gate;
      order.push('a out');
    });
    // The second's first wait lets the first finish; it enters only then.
    const second = withLock(dir, () => { order.push('b in'); }, { sleep: async () => { release(); await first; } });
    await Promise.all([first, second]);
    expect(order).toEqual(['a in', 'a out', 'b in']);
    expect(existsSync(`${dir}.lock`)).toBe(false);
  });

  it('takes a lock whose owner is gone, and waits for one whose owner lives', async () => {
    const dir = join(scratch(), 'v');
    const lock = `${dir}.lock`;
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, 'pid'), '999999\n');
    let waits = 0;
    let ran = false;
    await withLock(dir, () => { ran = true; }, { isAlive: () => false, sleep: async () => { waits += 1; } });
    expect([ran, waits]).toEqual([true, 0]);
    // The control: a live owner is waited for, here until its lock goes after the third wait.
    mkdirSync(lock);
    writeFileSync(join(lock, 'pid'), '1\n');
    const result = await withLock(dir, () => 'ran', { isAlive: () => true,
      sleep: async () => { waits += 1; if (waits === 3) rmSync(lock, { recursive: true }); } });
    expect([result, waits]).toEqual(['ran', 3]);
  });

  it('two starting together: one holds the lock, the other waits until it is let go', async () => {
    const root = scratch();
    const dir = join(root, 'cache', 'vscode', 'stable');
    const log = join(root, 'log');
    const release = join(root, 'release');
    const one = holder(dir, log, 'a', release);
    const two = holder(dir, log, 'b', release);
    // Both are trying and one is in: the other is contending, not merely late.
    await vi.waitFor(() => {
      expect(lines(log).filter((line) => line.endsWith('trying'))).toHaveLength(2);
      expect(lines(log).filter((line) => line.endsWith(' in'))).toHaveLength(1);
    }, { timeout: 20_000, interval: 10 });
    const first = lines(log).find((line) => line.endsWith(' in')).split(' ')[0];
    expect(existsSync(`${dir}.lock`)).toBe(true);
    writeFileSync(release, '');
    expect(await Promise.all([one, two])).toEqual([0, 0]);
    const second = first === 'a' ? 'b' : 'a';
    expect(lines(log).filter((line) => !line.endsWith('trying'))).toEqual([`${first} in`, `${first} out`, `${second} in`, `${second} out`]);
    expect(existsSync(`${dir}.lock`)).toBe(false);
  });

  it('a lock left by a process that is gone is taken over, by the real liveness check', async () => {
    const dir = join(scratch(), 'vscode', 'stable');
    const lock = `${dir}.lock`;
    // A pid above any Linux pid_max (2^22): no process has it, as none has a killed holder's.
    mkdirSync(lock, { recursive: true });
    writeFileSync(join(lock, 'pid'), '2147483647\n');
    let waits = 0;
    // Bounded, so a check that thinks the lock's holder alive fails here rather than waiting for ever.
    expect(await withLock(dir, () => 'taken', { sleep: async () => { waits += 1; if (waits > 3) throw new Error('waited for a gone owner'); } })).toBe('taken');
    expect(waits).toBe(0);
    // The control: this process's own pid is alive, so its lock is waited for (until it goes after three waits).
    mkdirSync(lock);
    writeFileSync(join(lock, 'pid'), `${process.pid}\n`);
    expect(await withLock(dir, () => 'waited', { sleep: async () => { waits += 1; if (waits === 3) rmSync(lock, { recursive: true }); } })).toBe('waited');
    expect(waits).toBe(3);
  });

  it('shares only the VS Code and the ChromeDriver of extest\'s storage, never its settings, logs or crashes', () => {
    const shared = ['VSCode-linux-x64', '1.138.0-stable.tar.gz', 'chromedriver-linux64', '148.0.7778.178-chromedriver-linux64.zip'];
    const own = ['settings', 'crashes', 'gitenv', 'chromedriver.log', 'test.log', 'screenshots'];
    expect(shared.filter((name) => SHARED_ENTRIES.test(name))).toEqual(shared);
    expect(own.filter((name) => SHARED_ENTRIES.test(name))).toEqual([]);
  });

  it('downloads extest\'s VS Code once into the cache and links it into each run\'s storage', async () => {
    const root = scratch();
    const extest = join(root, 'fake-extest.mjs');
    // A stand-in for `extest get-vscode` / `get-chromedriver`: makes what they make in `-s`, and counts its runs.
    writeFileSync(extest, `import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
      const [step, , , , storage] = process.argv.slice(2);
      appendFileSync(${JSON.stringify(join(root, 'runs'))}, step + '\\n');
      if (step === 'get-vscode') { mkdirSync(storage + '/VSCode-linux-x64', { recursive: true }); writeFileSync(storage + '/1.138.0-stable.tar.gz', ''); }
      else mkdirSync(storage + '/chromedriver-linux64', { recursive: true });`);
    const env = { GONGJUBAO_TEST_CACHE: join(root, 'cache') };
    const one = join(root, 'one');
    const two = join(root, 'two');
    mkdirSync(join(two, 'settings'), { recursive: true });
    await shareExtest(one, '1.138.0', extest, env);
    await shareExtest(two, '1.138.0', extest, env);
    expect(readFileSync(join(root, 'runs'), 'utf8')).toBe('get-vscode\nget-chromedriver\n');
    for (const storage of [one, two]) {
      expect(lstatSync(join(storage, 'VSCode-linux-x64')).isSymbolicLink()).toBe(true);
      expect(lstatSync(join(storage, 'chromedriver-linux64')).isSymbolicLink()).toBe(true);
    }
    expect(lstatSync(join(two, 'settings')).isSymbolicLink()).toBe(false);
    // Off: nothing shared, nothing linked.
    expect(await shareExtest(join(root, 'three'), '1.138.0', extest, { GONGJUBAO_TEST_CACHE: 'off' })).toBeNull();
    expect(existsSync(join(root, 'three'))).toBe(false);
  });
});
