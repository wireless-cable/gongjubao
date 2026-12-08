import * as assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, git, root, waitFor, withLiveHeap } from '../support/harness';

/**
 * IT-PERF-015 — the Changes page's draw grows with the changed files, not their square, and keeps no history.
 *
 * @covers REQ-PERF-015
 *
 * On the `medium` reference repository (5 000 tracked files), with 1 000 and then all 5 000 of them changed. A
 * draw that counts the repositories over every changed file for each file row's tree item takes 122 ms for 1 000 files,
 * 1.2 s for 5 000 and 18.7 s for 20 000; and each draw's message, about 4.5 MB at 5 000 files, kept in a history of
 * the last 50, holds 112 MB for nothing.
 */
describe('IT-PERF-015 — the Changes page at 5 000 changed files', function () {
  this.timeout(300_000);

  type Page = { draw(): void; opened: Map<string, boolean>; posted: { rows: unknown[] }[] };
  const page = async () => (await api()).changesPage as unknown as Page;
  /** The changed files the tree holds, read from the tree itself (what the page draws). */
  const changedFiles = async () => {
    const { changes } = await api();
    type Node = Parameters<typeof changes.getChildren>[0];
    const walk = (nodes: readonly NonNullable<Node>[]): number => nodes.reduce((sum, node) =>
      sum + (node.kind === 'file' ? 1 : walk(changes.getChildren(node) as NonNullable<Node>[])), 0);
    return walk(changes.getChildren() as NonNullable<Node>[]);
  };
  const tracked = () => git('ls-files').split('\n').filter(Boolean);
  /** Changes the first `count` tracked files and waits for the tree to hold them. */
  const change = async (count: number) => {
    const files = tracked();
    assert.ok(files.length >= count, `the repository has ${files.length} files, not ${count}`);
    for (const path of files.slice(0, count)) appendFileSync(join(root(), path), 'perf1110\n');
    const { repositories } = await api();
    await repositories.rescan();
    await waitFor(async () => (await changedFiles()) === count, `${count} changed files in the tree`, 60_000);
    // Every folder open: each file a drawn row.
    const { changes } = await api();
    type Node = NonNullable<Parameters<typeof changes.getChildren>[0]>;
    const folders = (nodes: readonly Node[]): Node[] => nodes.flatMap((node) =>
      node.kind === 'file' ? [] : [node, ...folders(changes.getChildren(node) as Node[])]);
    // Set on the page's own record of opened rows, then one draw: an `expand` message each draws the whole tree.
    const drawn = await page();
    for (const node of folders(changes.getChildren() as Node[])) drawn.opened.set(node.id, true);
    drawn.draw();
    const rows = drawn.posted.at(-1)?.rows.length ?? 0;
    assert.ok(rows > count, `${rows} rows drawn for ${count} changed files: the folders are not open`);
  };
  /** The median of five draws, in ms. */
  const drawMs = async () => {
    const drawn = await page();
    drawn.draw();
    const times: number[] = [];
    for (let run = 0; run < 5; run++) {
      const start = performance.now();
      drawn.draw();
      times.push(performance.now() - start);
    }
    return times.sort((a, b) => a - b)[2]!;
  };

  after(async () => {
    git('checkout', '--', '.');
    await (await api()).repositories.rescan();
  });

  let thousand = 0;

  it('draws 1 000 changed files', async () => {
    await change(1_000);
    thousand = await drawMs();
    console.log(`IT-PERF-015: one Changes draw at 1 000 changed files: ${thousand.toFixed(1)} ms`);
  });

  it('holds under 20 MB more host heap after 50 draws of 5 000 changed files', async () => {
    // First at 5 000, so the page has drawn the 5 000 files once before the reading: what 50 more draws keep shows.
    await change(5_000);
    // The live heap after a forced collection (withLiveHeap): 50 synchronous draws, so what it reads is what
    // they kept.
    const drawn = await page();
    const grownMb = await withLiveHeap(async () => {
      for (let run = 0; run < 50; run++) drawn.draw();
    });
    console.log(`IT-PERF-015: 50 Changes draws at 5 000 changed files grew the host heap by ${grownMb.toFixed(1)} MB`);
    assert.ok(grownMb < 20, `50 draws held ${grownMb.toFixed(1)} MB more host heap of a 20 MB budget (REQ-PERF-015)`);
  });

  it('draws 5 000 changed files in under 240 ms, under 8 times the draw of 1 000 (the square reads 25 times)', async () => {
    assert.equal(await changedFiles(), 5_000);
    const ms = await drawMs();
    console.log(`IT-PERF-015: one Changes draw at 5 000 changed files: ${ms.toFixed(1)} ms; ${(ms / thousand).toFixed(1)} × 1 000's`);
    assert.ok(thousand > 0, 'the 1 000-file draw was not measured');
    // 240 ms: the median measured with the rows slimmed (176–187 ms, three runs), plus about 30 %. Most of what is
    // left is VS Code serialising the rows message (the host-side slice).
    assert.ok(ms < 240, `a Changes draw at 5 000 changed files took ${ms.toFixed(0)} ms of a 240 ms budget (REQ-PERF-015)`);
    assert.ok(ms / thousand < 8, `5 000 files drew ${(ms / thousand).toFixed(1)} times as long as 1 000 (REQ-PERF-015: under 8)`);
  });
});
