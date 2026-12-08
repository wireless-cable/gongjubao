/**
 * UT-DIF-103 — staging blocks and lines by checkbox: the boxes from the index, the index from the boxes.
 *
 * @covers REQ-DIF-103
 *
 * HEAD on the left, the working tree on the right. A block's lines are its units:
 * unit i takes HEAD's line i of the block out and puts the working tree's line i in, either half
 * absent past the shorter side. The index is read back into boxes, and boxes are written into the
 * index without touching anything else in it.
 */
import { describe, it, expect } from 'vitest';
import { lineChunks } from '../src/core/diff/align.ts';
import { stageBlocks, stagedIndex, boxState, unitsOf, savedChoices } from '../src/core/diff/stage-boxes.ts';

// The example: HEAD lines 36–37 against working-tree lines 36–40.
const head = ['line 34', 'line 35', 'old 36', 'old 37', 'line 38'];
const work = ['line 34', 'line 35', 'new 36', 'new 37', 'added 38', 'added 39', 'added 40', 'line 38'];
const chunks = lineChunks(head, work);

describe('UT-DIF-103 — staging blocks and lines by checkbox', () => {
  it('has one block of five units for the example', () => {
    expect(chunks).toHaveLength(1);
    expect(unitsOf(chunks[0])).toBe(5);
  });

  it('reads an index equal to HEAD as nothing staged, and equal to the working tree as all staged', () => {
    expect(stageBlocks(head, head, work, chunks)).toEqual([{ staged: [false, false, false, false, false], differently: false }]);
    expect(stageBlocks(head, work, work, chunks)).toEqual([{ staged: [true, true, true, true, true], differently: false }]);
  });

  it('stages the whole block, and HEAD is not an input it changes', () => {
    const before = [...head];
    expect(stagedIndex(head, head, work, chunks, new Map([[0, [true, true, true, true, true]]]))).toEqual(work);
    expect(head).toEqual(before);
  });

  it('stages line 38 alone, and reads it back as that line only', () => {
    const index = stagedIndex(head, head, work, chunks, new Map([[0, [false, false, true, false, false]]]));
    expect(index).toEqual(['line 34', 'line 35', 'old 36', 'old 37', 'added 38', 'line 38']);
    const [block] = stageBlocks(head, index, work, chunks);
    expect(block).toEqual({ staged: [false, false, true, false, false], differently: false });
    expect(boxState(block)).toBe('mixed');
  });

  it('unstages by unchecking: the block goes back to HEAD in the index', () => {
    expect(stagedIndex(head, work, work, chunks, new Map([[0, [false, false, false, false, false]]]))).toEqual(head);
  });

  it('stages a deleted line by leaving it out', () => {
    const h = ['a', 'gone 1', 'gone 2', 'b'];
    const w = ['a', 'b'];
    const c = lineChunks(h, w);
    expect(unitsOf(c[0])).toBe(2);
    const index = stagedIndex(h, h, w, c, new Map([[0, [false, true]]]));
    expect(index).toEqual(['a', 'gone 1', 'b']);
    expect(stageBlocks(h, index, w, c)).toEqual([{ staged: [false, true], differently: false }]);
  });

  it('keeps what the index holds outside the blocks that were touched', () => {
    // Two blocks; the second is staged already, and something staged elsewhere is not in the working tree at all.
    const h = ['1', 'x', '3', '4', '5', 'y', '7'];
    const w = ['1', 'X', '3', '4', '5', 'Y', '7'];
    const c = lineChunks(h, w);
    const index = ['1', 'x', '3', 'staged elsewhere', '5', 'Y', '7'];
    expect(stagedIndex(h, index, w, c, new Map([[0, [true]]]))).toEqual(['1', 'X', '3', 'staged elsewhere', '5', 'Y', '7']);
    expect(stageBlocks(h, index, w, c).map((block) => block.staged)).toEqual([[false], [true]]);
  });

  it('says a block staged and then edited again is staged differently, and checking it stages what is seen', () => {
    const index = ['line 34', 'line 35', 'older edit', 'line 38'];
    const [block] = stageBlocks(head, index, work, chunks);
    expect(block.differently).toBe(true);
    expect(boxState(block)).toBe('mixed');
    expect(stagedIndex(head, index, work, chunks, new Map([[0, [true, true, true, true, true]]]))).toEqual(work);
  });

  it('reads back every choice it writes, over 500 generated files', () => {
    // A fixed generator, so a failure names a case that can be run again.
    let seed = 117;
    const random = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let run = 0; run < 500; run++) {
      const h = Array.from({ length: 3 + random(12) }, () => `l${random(6)}`);
      const w = h.flatMap((line) => [random(4) === 0 ? [] : [random(4) === 0 ? `n${random(6)}` : line], random(5) === 0 ? [`a${random(6)}`] : []].flat());
      const c = lineChunks(h, w);
      const chosen = new Map(c.map((chunk, at) => [at, Array.from({ length: unitsOf(chunk) }, () => random(2) === 0)]));
      const index = stagedIndex(h, h, w, c, chosen);
      const read = stageBlocks(h, index, w, c);
      // Identical lines make some choices indistinguishable (two equal deleted lines: which one is
      // staged is the same index), so the property is that the choice read back writes the same index.
      read.forEach((block, at) => expect(block.differently, JSON.stringify({ h, w, at })).toBe(false));
      expect(stagedIndex(h, h, w, c, new Map(read.map((block, at) => [at, block.staged]))), JSON.stringify({ h, w })).toEqual(index);
      expect(stagedIndex(h, index, w, c, new Map(read.map((block, at) => [at, block.staged])))).toEqual(index);
    }
  });

  it('stages only saved text: a checked block with unsaved edits is held, the others map onto the saved blocks', () => {
    // The working tree column is editable; what is staged is what is on disk.
    const h = ['1', 'x', '3', '4', '5', 'y', '7'];
    const saved = ['1', 'X', '3', '4', '5', 'Y', '7'];
    const typed = ['0', '1', 'X', '3', '4', '5', 'Y!', '7'];
    const shown = lineChunks(h, typed);
    const pending = new Map(shown.map((chunk, at) => [at, new Array(unitsOf(chunk)).fill(true)]));
    const { chosen, chunks: onDisk, held } = savedChoices(h, typed, saved, shown, pending);
    // The new first line is a block of its own that the file does not have; "Y!" is not saved.
    expect(held).toBe(2);
    expect([...chosen.entries()]).toEqual([[0, [true]]]);
    expect(stagedIndex(h, h, saved, onDisk, chosen)).toEqual(['1', 'X', '3', '4', '5', 'y', '7']);
    // Nothing typed: every pending block maps across.
    expect(savedChoices(h, saved, saved, lineChunks(h, saved), new Map([[0, [true]], [1, [false]]])).held).toBe(0);
  });

  it('shows ✓, empty or – from the units', () => {
    expect(boxState({ staged: [true, true], differently: false })).toBe('on');
    expect(boxState({ staged: [false, false], differently: false })).toBe('off');
    expect(boxState({ staged: [true, false], differently: false })).toBe('mixed');
  });
});

describe('UT-DIF-103 — the arrows of Staged ↔ Local say what they do to git', async () => {
  const { arrowTitle } = await import('../src/core/diff/two-way.ts');
  const MODIFIERS = ' · Shift: delete this block · Ctrl: copy above or below';
  it('names → "Revert to the staged text" and ← "Stage this block" with the index on the left', () => {
    expect(arrowTitle(['index', 'working'], 'a')).toBe(`Revert to the staged text${MODIFIERS}`);
    expect(arrowTitle(['index', 'working'], 'b')).toBe(`Stage this block${MODIFIERS}`);
  });
  it('keeps the plain replace text for any other pair', () => {
    expect(arrowTitle(['commit', 'working'], 'a')).toBe(`Replace the right block with this one${MODIFIERS}`);
    expect(arrowTitle(['commit', 'working'], 'b')).toBe(`Replace the left block with this one${MODIFIERS}`);
    expect(arrowTitle(['working', 'index'], 'a')).toBe(`Stage this block${MODIFIERS}`);
    expect(arrowTitle(['working', 'index'], 'b')).toBe(`Revert to the staged text${MODIFIERS}`);
  });
});
