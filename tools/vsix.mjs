/**
 * One entry out of a `.vsix`, by exact name (REQ-PKG-028: the manifest is read back out of
 * the archive). A vsix is a plain zip: stored or deflated entries, no ZIP64 (the archive is
 * far under 4 GB) and no encryption, so an end-of-central-directory scan plus
 * `inflateRawSync` is the whole format. No `jszip` (13 packages, dual
 * licence) is needed.
 *
 * The input is the archive this repository has just built, so the only hostile-input
 * hardening is what the Buffer reads give for free: a truncated or shifted buffer throws
 * `RangeError`, which is the right outcome for a gate.
 *
 * ponytail: `node:zlib.ZipFile` reads zips natively from Node 26, but it is experimental and
 * `engines.node` is `>=22.12`; switch to it once Node 26 is the floor.
 */
import { inflateRawSync } from 'node:zlib';
import { builtinModules } from 'node:module';

/**
 * REQ-PKG-010: the modules a built bundle still `require`s that are neither `vscode` nor a Node
 * builtin — code esbuild left out, which throws "Cannot find module" on activation. esbuild
 * keeps a runtime `require("…")` (under any `require2`-style alias) only for externals and for
 * what it could not resolve statically: jsonc-parser's UMD `require("./impl/format")` broke
 * activation on 66630a5 and no tier-1 gate saw it. Minifying renames that alias (the packaged
 * build is minified), so any call whose only argument is a relative path counts too — an
 * unresolvable bare package fails the build itself, so a relative one is what slips through.
 */
export function unbundledRequires(text) {
  const names = [
    ...[...text.matchAll(/\brequire\d*\(\s*(["'])([^"'\n]+)\1\s*\)/g)].map((match) => match[2]),
    // Not a method call (`name.startsWith("./")`), and a name after the slash.
    ...[...text.matchAll(/(?<![.\w$])[\w$]+\(\s*(["'])(\.\.?\/[^"'\n]+)\1\s*\)/g)].map((match) => match[2]),
  ];
  return [...new Set(names)].filter((name) => name !== 'vscode' && !builtinModules.includes(name.replace(/^node:/, '')));
}

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_FILE_HEADER = 0x02014b50;
const STORED = 0;
const DEFLATED = 8;

/** @returns {Buffer | null} the entry's bytes, or null when no entry has that name */
export function zipEntry(buffer, wanted) {
  // The end record is 22 bytes plus a comment of at most 64 KiB; scan back for its signature.
  let end = buffer.length - 22;
  while (end >= 0 && buffer.readUInt32LE(end) !== END_OF_CENTRAL_DIRECTORY) end--;
  if (end < 0) throw new Error('not a zip');
  const count = buffer.readUInt16LE(end + 10);
  let p = buffer.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(p) !== CENTRAL_FILE_HEADER) throw new Error('bad central directory');
    const method = buffer.readUInt16LE(p + 10);
    const compressedSize = buffer.readUInt32LE(p + 20);
    const nameLength = buffer.readUInt16LE(p + 28);
    const extraLength = buffer.readUInt16LE(p + 30);
    const commentLength = buffer.readUInt16LE(p + 32);
    const local = buffer.readUInt32LE(p + 42);
    if (buffer.toString('utf8', p + 46, p + 46 + nameLength) === wanted) {
      // The local header carries its own name and extra lengths, which may differ from the
      // central directory's; the data starts after both.
      const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const data = buffer.subarray(start, start + compressedSize);
      if (method === DEFLATED) return inflateRawSync(data);
      if (method === STORED) return data;
      throw new Error(`unsupported compression method ${method}`);
    }
    p += 46 + nameLength + extraLength + commentLength;
  }
  return null;
}
