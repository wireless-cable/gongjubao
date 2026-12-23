/**
 * UT-TST-033 — no script opens VS Code on the desktop, and a VS Code that hangs at its start is
 * stopped.
 *
 * @covers REQ-TST-033
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { offscreenPlan, OFFSCREEN_MARK } from './offscreen.mjs';
import { runStep, startTime, signalStarted } from './release-local.mjs';

/**
 * The process has ended: no such PID, or a zombie with no thread left. `process.kill(pid, 0)` also finds that zombie,
 * which holds no file, socket or memory and stays until its parent, here init, collects it. The threads are counted
 * here too, because a process whose main thread is a zombie can still have others that are ending.
 */
function expectEnded(pid) {
  let threads = 0;
  try { threads = readdirSync(`/proc/${pid}/task`).length; } catch { /* gone */ }
  expect({ start: startTime(pid), running: threads > 1 }).toEqual({ start: null, running: false });
}

/** `startTime` and `expectEnded` read `/proc`: without it, they find each process ended and the case tests nothing. */
function needsProc(ctx) {
  if (!existsSync('/proc/self/stat')) { ctx.task.meta.skipReason = 'needs /proc (Linux)'; ctx.skip(); }
}

describe('UT-TST-033 — headless Linux: VS Code off screen, and a start that hangs is stopped', () => {
  it('wraps a desktop shell on Linux, and runs inside offscreen.sh or on CI', () => {
    // The shell release runs #1 to #8 came from.
    const desktop = { DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0', XDG_SESSION_TYPE: 'wayland' };
    expect(offscreenPlan(desktop, 'linux')).toBe('wrap');
    expect(offscreenPlan({ DISPLAY: ':0' }, 'linux')).toBe('wrap');
    expect(offscreenPlan({}, 'linux')).toBe('wrap');
    expect(offscreenPlan({ DISPLAY: ':100', [OFFSCREEN_MARK]: '1' }, 'linux')).toBe('run');
    expect(offscreenPlan({ CI: 'true', DISPLAY: ':99' }, 'linux')).toBe('run');
    expect(offscreenPlan(desktop, 'darwin')).toBe('run');
  });

  it('stops a step that went quiet after VS Code started, and not one that never started it', async () => {
    const quiet = () => ({ out: new PassThrough(), err: new PassThrough() });
    const hang = `console.log('✔ Found existing install in /x'); setTimeout(() => {}, 60000);`;
    const stalled = await runStep(process.execPath, ['-e', hang], { stall: 1, minutes: 1, ...quiet() });
    expect(stalled).toMatchObject({ stalled: true, timedOut: false });
    expect(stalled.status).not.toBe(0);
    // The control: the same silence before VS Code started is not a stall.
    const before = await runStep(process.execPath, ['-e', 'setTimeout(() => {}, 1500)'], { stall: 1, minutes: 1, ...quiet() });
    expect(before).toMatchObject({ status: 0, timedOut: false, stalled: false });
  }, 20_000);

  it('stops a process that left the step\'s process group, as ChromeDriver starts VS Code, before the next step', async (ctx) => {
    needsProc(ctx);
    const out = new PassThrough();
    let text = '';
    out.on('data', (chunk) => { text += chunk; });
    const own = `const c = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' });
      console.log('✔ Found existing install in /x ' + c.pid); setTimeout(() => {}, 60000);`;
    const stopped = await runStep(process.execPath, ['-e', own], { stall: 1, minutes: 1, out, err: new PassThrough() });
    expect(stopped).toMatchObject({ stalled: true });
    const pid = Number(/ (\d+)$/m.exec(text)[1]);
    expectEnded(pid);
  }, 20_000);

  it('ends the step when a process that ignores SIGTERM holds its output and the step is stopped two times, and returns when every killed process has ended', async (ctx) => {
    needsProc(ctx);
    const out = new PassThrough();
    let text = '';
    out.on('data', (chunk) => { text += chunk; });
    // Both end on their own after 60 s, for a run that is stopped before SIGKILL.
    // It prints after the first stop, so the stall guard stops the step a second time, after its first process died.
    const stubborn = `process.on('SIGTERM', () => {}); setInterval(() => console.log('still here'), 1500); setTimeout(() => process.exit(), 60000);`;
    // It does not hold the output, and its memory makes its end after SIGKILL slower than the end of the output.
    const slow = `process.on('SIGTERM', () => {}); globalThis.held = Buffer.alloc(512 * 1024 * 1024, 1); setTimeout(() => {}, 60000);`;
    const own = `const { spawn } = require('node:child_process');
      const s = spawn(process.execPath, ['-e', ${JSON.stringify(slow)}], { detached: true, stdio: 'ignore' });
      const c = spawn(process.execPath, ['-e', ${JSON.stringify(stubborn)}], { detached: true, stdio: ['ignore', 'inherit', 'inherit'] });
      console.log('✔ Found existing install in /x ' + s.pid + ' ' + c.pid); setTimeout(() => {}, 60000);`;
    const stopped = await runStep(process.execPath, ['-e', own], { stall: 1, minutes: 1, out, err: new PassThrough() });
    expect(stopped).toMatchObject({ stalled: true });
    const [, slowPid, stubbornPid] = / (\d+) (\d+)$/m.exec(text).map(Number);
    expectEnded(slowPid);
    expectEnded(stubbornPid);
  }, 30_000);

  it('signals a process only while it is the one that was found: a PID with another start time is left alone', () => {
    const own = startTime(process.pid);
    expect(own).toMatch(/^\d+$/);
    expect(signalStarted(process.pid, `${own}1`, 0)).toBe(false);
    expect(signalStarted(process.pid, own, 0)).toBe(true);
  });
});
