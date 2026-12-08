/**
 * Test and gate output cut to failures and summary, and the hook that applies it — UT-TST-058.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { filterLines, main } from './test-filter.mjs';
import { PUBLIC_TREE } from './spec.mjs';

/** The hook is an agent tool, left out of the public tree: its block skips there. */
const { rewrite } = PUBLIC_TREE ? {} : await import('./test-filter-hook.mjs');

/** @covers REQ-TST-058 */
describe('UT-TST-058 — test output read as failures and summary', () => {
  it('keeps a failing vitest case with its assertion and the summary, and drops the passes', () => {
    const run = [
      ' ✓ tools/a.test.mjs (12 tests) 40ms', '     ✓ passes', '     × fails with a named assertion 5ms',
      ' FAIL  tools/a.test.mjs > block > fails with a named assertion',
      "AssertionError: expected { colour: '#6a9955' } to deeply equal { colour: '#008000' }",
      '- Expected', '+ Received', ' Test Files  1 failed | 1 passed (2)', '      Tests  1 failed | 8 passed (9)',
    ];
    const kept = filterLines(run, 1);
    expect(kept).toContain('     × fails with a named assertion 5ms');
    expect(kept.some((line) => line.includes("AssertionError: expected { colour: '#6a9955' }"))).toBe(true);
    expect(kept).toContain('      Tests  1 failed | 8 passed (9)');
    expect(kept).not.toContain('     ✓ passes');
  });

  it('keeps everything from mocha\'s "N failing" on — each failure is printed in full there', () => {
    const run = ['  IT-X-001 — a block', '    ✔ passes (10ms)', '  2 passing (1s)', '  1 failing', '  1) IT-X-001 — a block',
      '       does the thing:', '      AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:', '  	at Context.<anonymous> (x.js:47:16)'];
    const kept = filterLines(run, 1);
    expect(kept).toEqual(run.slice(2));
  });

  it('keeps a gate\'s verdicts, and a failure line in the middle of them', () => {
    const run = ['> gongjubao@0.10.0 check', 'architecture checks passed — 202 source file(s) scanned.', 'scanning…',
      'FAILURE: a bundle requires modules it does not carry (REQ-PKG-010)'];
    expect(filterLines(run, 1)).toEqual([run[1], run[3]]);
  });

  it('returns the command\'s own exit code and keeps the whole output in the file it names', async () => {
    /** A child process that prints noise and a vitest summary on its two streams, then exits 3. */
    const run = () => {
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
      setImmediate(() => {
        child.stdout.end('noise\n      Tests  1 failed | 2 passed (3)\n');
        child.stderr.end('more noise\n');
        setImmediate(() => child.emit('close', 3, null));
      });
      return child;
    };
    let printed = '';
    const dir = mkdtempSync(join(tmpdir(), 'gongjubao-filter-'));
    try {
      expect(await main('anything', { run, write: (text) => { printed += text; }, log: join(dir, 'output.log') })).toBe(3);
      expect(printed).toContain('Tests  1 failed | 2 passed (3)');
      expect(printed).not.toContain('noise');
      const log = /full output: (.+)\]$/m.exec(printed)?.[1];
      expect(log).toBe(join(dir, 'output.log'));
      expect(readFileSync(log, 'utf8')).toMatch(/noise[\s\S]*more noise/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps a gate\'s FAILURES list', () => {
    const run = ['tier checks…', 'FAILURES:', '  REQ-TST-001  tools/x.test.mjs:5  imports `node:child_process`', '', 'npm error code 1'];
    expect(filterLines(run, 1)).toEqual(run.slice(1));
  });

  it('shows the tail of a failed run whose failure it does not recognise (the control)', () => {
    const run = Array.from({ length: 100 }, (_, i) => `line ${i}`);
    const kept = filterLines(run, 3);
    expect(kept[0]).toMatch(/exit 3 and no failure line recognised/);
    expect(kept.slice(1)).toEqual(run.slice(-40));
    expect(filterLines(run, 0)).toEqual([]);
  });
});

/** @covers REQ-TST-058 */
describe('UT-TST-058 — the hook rewrites only a bare test run', () => {
  beforeEach((ctx) => {
    if (!PUBLIC_TREE) return;
    ctx.task.meta.skipReason = 'the public tree leaves out tools/test-filter-hook.mjs';
    ctx.skip();
  });
  it('wraps the runs it knows, quoted, keeping a leading cd', () => {
    expect(rewrite('npm run check')).toMatch(/^node '[^']*test-filter\.mjs' 'npm run check'$/);
    expect(rewrite('npm run check:docs')).toMatch(/ 'npm run check:docs'$/);
    expect(rewrite("tools/offscreen.sh npx vscode-test --label default --grep 'IT-DIF-058'"))
      .toMatch(/ 'tools\/offscreen\.sh npx vscode-test --label default --grep '\\''IT-DIF-058'\\'''$/);
    expect(rewrite('cd ~/Projects/gongjubao-a && npm test')).toMatch(/^cd ~\/Projects\/gongjubao-a && node '[^']*' 'npm test'$/);
  });

  it('leaves alone a command that already handles its output, and anything else', () => {
    for (const command of ['npm run check > log 2>&1', 'npm run check | tail', 'npm run check; echo done', 'npm run check && npm run docs',
      'npm run build', 'echo npm run check', 'npm run check $(rm -rf x)', 'npm run checkout']) {
      expect(rewrite(command), command).toBeNull();
    }
  });

  it('runs a command with --raw unfiltered, the flag removed', () => {
    expect(rewrite('npm run check --raw')).toBe('npm run check');
    expect(rewrite('npx vscode-test --raw --label default')).toBe('npx vscode-test --label default');
  });
});
