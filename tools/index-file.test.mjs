/**
 * UT-PERF-118 — the commit index file is read and rewritten a block at a time, and written a bounded batch at a
 * time however large one commit's record is.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, readdirSync, openSync, writeSync, closeSync, statSync } from 'node:fs';
import { Worker } from 'node:worker_threads';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { open } from 'node:fs/promises';
import { batchWriter, readHeaderLine, replaceHeadWith, resumePointOf } from '../src/log/index-file.ts';

/** The head as one string, as the extend path wrote it before it streamed. */
const replaceHead = (path, head) => replaceHeadWith(path, async (target) => { await target.write(head); });
import { indexHeaderLine, parseIndex } from '../src/core/log/commit-index.ts';

let dir;
/** Every rewrite's temporary file still in the directory. */
const leftovers = () => readdirSync(dir).filter((name) => name.includes('.next'));
/**
 * The workers load src/ through Node's own type stripping, which needs the extension on a relative import that src/
 * leaves off; the same hook as tools/check-perf.mjs.
 */
const RESOLVE_TS = `require('node:module').registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context); } catch (error) {
    if (specifier.startsWith('.') && context.parentURL?.endsWith('.ts')) return next(specifier + '.ts', context);
    throw error;
  } } });
`;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'ut-perf-118-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('UT-PERF-118 — the commit index file is read and rewritten a block at a time, and written a bounded batch at a time', () => {
  /** @covers REQ-LOG-101 */
  it('replaces the header line with the new head and keeps every byte after it', async () => {
    const path = join(dir, 'x.index');
    const header = JSON.stringify({ tips: Array.from({ length: 3000 }, (_, i) => `${i}`.padStart(40, 'a')), complete: true });
    const body = Array.from({ length: 50 }, (_, i) => JSON.stringify({ hash: `h${i}`, message: 'ü ✓ 漢字 '.repeat(i), paths: [] })).join('\n') + '\n';
    writeFileSync(path, `${header}\n${body}`);
    expect(await readHeaderLine(path)).toBe(header);
    expect(await replaceHead(path, '{"tips":["new"],"complete":true}\n{"hash":"first"}\n')).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe(`{"tips":["new"],"complete":true}\n{"hash":"first"}\n${body}`);
    expect(leftovers()).toEqual([]);
  });

  /** @covers REQ-LOG-101 */
  it('answers a missing file, and a file that is only a header, as the old reader did', async () => {
    const missing = join(dir, 'none.index');
    expect(await readHeaderLine(missing)).toBe(null);
    expect(await replaceHead(missing, 'x\n')).toBe(false);
    const only = join(dir, 'only.index');
    writeFileSync(only, '{"tips":[],"complete":true}');
    expect(await readHeaderLine(only)).toBe('{"tips":[],"complete":true}');
    expect(await replaceHead(only, 'h\n')).toBe(true);
    expect(readFileSync(only, 'utf8')).toBe('h\n');
    // A cancelled walk: the head is abandoned, the file stays as it was and no `.next` is left.
    expect(await replaceHeadWith(only, async (target) => { await target.write('half'); return false; })).toBe(false);
    expect(readFileSync(only, 'utf8')).toBe('h\n');
    expect(leftovers()).toEqual([]);
  });

  /** @covers REQ-LOG-101 */
  it('abandons a rewrite when another window replaced the file meanwhile, and two at once never share a file', async () => {
    const path = join(dir, 'x.index');
    const body = Array.from({ length: 200 }, (_, i) => JSON.stringify({ hash: `h${i}`, paths: [`p${i}`] })).join('\n') + '\n';
    writeFileSync(path, `{"tips":["a"],"complete":true}\n${body}`);
    // Replaced between the header read and the copy, with a longer header: a copy from the old offset
    // cuts the first record of the other window's file (the control).
    const other = `{"tips":["a","b","c"],"complete":true}\n{"hash":"other"}\n${body}`;
    expect(await replaceHeadWith(path, async (target) => { await target.write('{"tips":["mine"]}\n'); writeFileSync(path, other); })).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe(other);
    expect(leftovers()).toEqual([]);
    // Two rewrites in flight together, the first let finish before the second: the first lands whole, the second
    // finds a header it did not read and changes nothing. With one shared `<file>.next` the second wrote into the
    // file the first had renamed into place.
    const gates = [Promise.withResolvers(), Promise.withResolvers()];
    const started = [Promise.withResolvers(), Promise.withResolvers()];
    const rewrite = (n) => replaceHeadWith(path, async (target) => {
      await target.write(`{"tips":["w${n}"],"complete":true}\n{"hash":"new${n}"}\n`);
      started[n].resolve();
      await gates[n].promise;
    });
    const first = rewrite(0);
    const second = rewrite(1);
    await Promise.all(started.map((s) => s.promise));
    expect(leftovers().length).toBe(2);
    gates[0].resolve();
    expect(await first).toBe(true);
    gates[1].resolve();
    expect(await second).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe(`{"tips":["w0"],"complete":true}\n{"hash":"new0"}\n{"hash":"other"}\n${body}`);
    expect(leftovers()).toEqual([]);
  });

  /** @covers REQ-LOG-101 */
  it('removes the temporary files a dead host left, and keeps a live one\'s and another index\'s', async () => {
    const path = join(dir, 'x.index');
    writeFileSync(path, '{"tips":[],"complete":true}\nrest\n');
    // Above Linux's largest pid (2^22), so no process has it.
    const dead = 2 ** 22 + 7;
    for (const name of ['x.index.next', `x.index.next.${dead}.0a1b`, `x.index.next.${process.pid}.live`, `y.index.next.${dead}.0a1b`]) writeFileSync(join(dir, name), 'half');
    expect(await replaceHead(path, 'h\n')).toBe(true);
    expect(leftovers().sort()).toEqual([`x.index.next.${process.pid}.live`, `y.index.next.${dead}.0a1b`]);
  });

  /** @covers REQ-PERF-003 */
  it('holds a block, not the file: a 96 MB index is read and rewritten by a worker whose heap is capped at 32 MB', async () => {
    const path = join(dir, 'big.index');
    const fd = openSync(path, 'w');
    writeSync(fd, '{"tips":["a"],"complete":true}\n');
    const record = `${JSON.stringify({ hash: 'b'.repeat(40), author: 'A', authorEmail: 'a@b', message: 'm'.repeat(900), paths: ['p/q/r.java'] })}\n`;
    const chunk = record.repeat(1000);
    for (let written = 0; written < 96 * 1048576; written += chunk.length) writeSync(fd, chunk);
    closeSync(fd);
    // A worker whose heap is capped, so the bound is exact: reading the file whole as the indexer did is a 96 MB
    // string, three times the cap, and the worker dies of it (the control, with the old rewrite in its place).
    const module = pathToFileURL(join(import.meta.dirname, '..', 'src', 'log', 'index-file.ts')).href;
    const script = `${RESOLVE_TS}const { parentPort, workerData } = require('node:worker_threads');
      import(${JSON.stringify(module)}).then(async (m) => {
        const before = await m.readHeaderLine(workerData);
        const replaced = await m.replaceHeadWith(workerData, async (t) => { await t.write('{"tips":["b"],"complete":true}\\n'); });
        parentPort.postMessage([before, replaced, await m.readHeaderLine(workerData)]);
      });`;
    const answer = await new Promise((resolve, reject) => {
      const worker = new Worker(script, { eval: true, workerData: path, resourceLimits: { maxOldGenerationSizeMb: 32 } });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (code) => reject(new Error(`the worker exited with ${code} before answering`)));
    });
    expect(answer).toEqual(['{"tips":["a"],"complete":true}', true, '{"tips":["b"],"complete":true}']);
    expect(statSync(path).size).toBeGreaterThan(96 * 1048576);
  }, 60_000);

  /** @covers REQ-LOG-101, REQ-LOG-102 */
  it('says at once that the walk is of no use, when a commit of it cannot be indexed', async () => {
    const handle = await open(join(dir, 'refused.index'), 'w');
    try {
      const writer = batchWriter(handle, () => undefined);
      writer.push(`\0${'a'.repeat(40)}\0A\0a@b\0text\0\nsrc/a.ts\0`);
      expect(writer.refused.aborted).toBe(false);
      writer.push(`\0no id\0A\0a@b\0text\0\nsrc/a.ts\0\0`);
      expect(writer.refused.aborted).toBe(true);
      expect(writer.whole()).toBe(false);
      await writer.settled();
    } finally {
      await handle.close();
    }
  });

  /** @covers REQ-LOG-101 */
  it('resumes after the last whole record, read a block at a time, a newline inside a name included', async () => {
    const path = join(dir, 'cut.index');
    // A name with a newline is one JSON line all the same: JSON.stringify escapes it.
    const header = indexHeaderLine(['t'], false);
    const body = ['{"hash":"h1","paths":["a.ts"]}', '{"hash":"h2","paths":["line\\nbreak.ts"]}', '{"hash":"h3","paths":["ü.ts"]}'].join('\n') + '\n';
    writeFileSync(path, `${header}${body}{"hash":"h4","auth`);
    const point = await resumePointOf(path);
    expect(point).toEqual({ bytes: Buffer.byteLength(`${header}${body}`), records: 3 });
    expect(parseIndex(body).map((r) => r.paths)).toEqual([['a.ts'], ['line\nbreak.ts'], ['ü.ts']]);
    expect(await resumePointOf(join(dir, 'none.index'))).toBe(null);
    writeFileSync(path, header);
    expect(await resumePointOf(path)).toEqual({ bytes: Buffer.byteLength(header), records: 0 });
    writeFileSync(path, '{"tips":[],"comp');
    expect(await resumePointOf(path)).toBe(null);
  });

  /** @covers REQ-PERF-003 */
  it('writes a bounded batch: eight 16 MB commits (a vendored tree each) stream through a worker capped at 96 MB', async () => {
    const path = join(dir, 'wide.index');
    // The walk's stdout as git writes it, in the 64 KiB pieces the executor hands on, never whole: eight commits of
    // 200 000 paths each (16 MB of output apiece) among small ones. Held until 5 000 records were parsed, as the
    // indexer did, the eight are 128 MB of text and their 1.6 million path strings at once, and the worker dies of
    // it (the control: this test with the old batching and splitter in place). Written a bounded batch at a time,
    // one such commit is in memory at once.
    const module = pathToFileURL(join(import.meta.dirname, '..', 'src', 'log', 'index-file.ts')).href;
    const script = `${RESOLVE_TS}const { parentPort, workerData } = require('node:worker_threads');
      const { open } = require('node:fs/promises');
      import(${JSON.stringify(module)}).then(async (m) => {
        const handle = await open(workerData, 'w');
        let written = 0;
        const writer = m.batchWriter(handle, (count) => { written += count; });
        let pending = '';
        const send = async (text, last) => {
          pending += text;
          while (pending.length >= 65536 || (last && pending.length > 0)) {
            const chunk = pending.slice(0, 65536);
            pending = pending.slice(65536);
            await writer.push(chunk);
          }
        };
        for (let i = 0; i < 400; i++) {
          await send('\\0' + String(i).padStart(40, '0') + '\\0A\\0a@b\\0change ' + i + '\\0', false);
          const wide = i % 50 === 49 ? 200000 : 1;
          for (let k = 0; k < wide; k++) await send((k === 0 ? '\\n' : '') + 'third_party/vendored/generated/c' + (k % 97) + '/module_' + k + '/Generated' + k + '.java\\0', false);
        }
        await send('', true);
        writer.finish();
        await writer.settled();
        await handle.close();
        parentPort.postMessage(written);
      });`;
    const answer = await new Promise((resolve, reject) => {
      const worker = new Worker(script, { eval: true, workerData: path, resourceLimits: { maxOldGenerationSizeMb: 96 } });
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.once('exit', (code) => reject(new Error(`the worker exited with ${code} before answering`)));
    });
    expect(answer).toBe(400);
    // Every record is on disk whole: line i is commit i, with all its paths.
    const lines = readFileSync(path, 'utf8').split('\n');
    expect(lines.length).toBe(401);
    const widths = lines.slice(0, 400).map((line) => { const r = JSON.parse(line); return [r.hash, r.paths.length]; });
    expect(widths.filter(([, n]) => n === 200000).map(([hash]) => Number(hash))).toEqual([49, 99, 149, 199, 249, 299, 349, 399]);
    expect(widths.every(([hash], i) => Number(hash) === i)).toBe(true);
  }, 120_000);
});
