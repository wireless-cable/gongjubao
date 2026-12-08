/**
 * The packaged manifest is read out of the archive by our own reader — UT-PKG-028.
 *
 * The fixture is a zip assembled by hand here (one deflated entry, one stored entry, a
 * comment on the end record), so the test does not depend on a `.vsix` lying in the tree.
 * Python's `zipfile` reads the same bytes (checked by hand), so the fixture is a
 * real zip and not merely what the reader expects.
 */
import { describe, it, expect } from 'vitest';
import { deflateRawSync, crc32 } from 'node:zlib';
import { zipEntry } from './vsix.mjs';

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };

/** A zip holding `entries` ({ name, data, deflate }), each as a local header + central record. */
function zip(entries, comment = '') {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data, deflate } of entries) {
    const stored = deflate ? deflateRawSync(data) : Buffer.from(data);
    const nameBytes = Buffer.from(name);
    // The local header gets a 4-byte extra field the central record lacks: the reader must
    // take the data offset from the local header, not from the central lengths.
    const extra = Buffer.from([1, 0, 0, 0]);
    const common = Buffer.concat([u16(20), u16(0), u16(deflate ? 8 : 0), u32(0), u32(crc32(data)),
      u32(stored.length), u32(data.length), u16(nameBytes.length)]);
    const local = Buffer.concat([u32(0x04034b50), common, u16(extra.length), nameBytes, extra, stored]);
    centrals.push(Buffer.concat([u32(0x02014b50), u16(20), common, u16(0), u16(0), u16(0),
      u16(0), u32(0), u32(offset), nameBytes]));
    locals.push(local);
    offset += local.length;
  }
  const central = Buffer.concat(centrals);
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(entries.length),
    u16(entries.length), u32(central.length), u32(offset), u16(comment.length), Buffer.from(comment)]);
  return Buffer.concat([...locals, central, end]);
}

describe('UT-PKG-028 — the manifest is read out of the archive without a zip library', () => {
  const manifest = JSON.stringify({ name: 'gongjubao', version: '9.9.9' });
  const archive = zip([
    { name: 'extension/readme.md', data: 'hello', deflate: false },
    { name: 'extension/package.json', data: manifest, deflate: true },
  ], 'a comment after the end record');

  it('returns a deflated entry by exact name, past an archive comment and a local extra field', () => {
    expect(JSON.parse(zipEntry(archive, 'extension/package.json').toString('utf8')).version).toBe('9.9.9');
  });

  it('returns a stored entry as it is', () => {
    expect(zipEntry(archive, 'extension/readme.md').toString('utf8')).toBe('hello');
  });

  it('returns null for a name that is not in the archive, and does not match on a prefix', () => {
    expect(zipEntry(archive, 'extension/nope.json')).toBeNull();
    expect(zipEntry(archive, 'extension/package')).toBeNull();
  });

  it('refuses what is not a zip and what it does not implement', () => {
    expect(() => zipEntry(Buffer.alloc(64), 'x')).toThrow('not a zip');
    const shifted = Buffer.from(archive);
    const end = shifted.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    shifted.writeUInt32LE(0, end + 16); // central-directory offset → 0: a local header is not a central one
    expect(() => zipEntry(shifted, 'extension/readme.md')).toThrow('bad central directory');
    const bzip2 = zip([{ name: 'a', data: 'x', deflate: false }]);
    bzip2.writeUInt16LE(12, 8); // local method; the central copy follows at the same relative offset
    bzip2.writeUInt16LE(12, bzip2.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 10);
    expect(() => zipEntry(bzip2, 'a')).toThrow('unsupported compression method 12');
  });

  it('is what the packaging gate uses, and jszip is gone', async () => {
    const { readFileSync } = await import('node:fs');
    const gate = readFileSync(new URL('./check-package.mjs', import.meta.url), 'utf8');
    expect(gate).toContain("from './vsix.mjs'");
    expect(gate).not.toMatch(/jszip/i);
    const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    expect(manifest.devDependencies).not.toHaveProperty('jszip');
  });

  it('packages into a directory of its own, so two gates side by side do not read each other\'s archive', async () => {
    // Two `npm run check` at once (two lock slots) sharing `<tmpdir>/<label>-gate.vsix`: one reads the other's
    // half-written archive and fails with `not a zip`.
    const { readFileSync } = await import('node:fs');
    const gate = readFileSync(new URL('./check-package.mjs', import.meta.url), 'utf8');
    expect(gate).toMatch(/mkdtempSync\(join\(tmpdir\(\)/);
    expect(gate).not.toMatch(/join\(tmpdir\(\), `\$\{label\}-gate\.vsix`\)/);
  });
});
