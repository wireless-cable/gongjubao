#!/usr/bin/env node
/**
 * What fills a V8 heap snapshot, without Chrome and without holding the file in memory.
 *
 *   node --max-old-space-size=4096 tools/heap-summary.mjs <file.heapsnapshot> [--chars 60] [--top 30]
 *
 * Dependency-free. The file is read in 64 MB chunks and never held whole: nodes and edges go into typed
 * arrays (about 1.2 x the snapshot's node and edge sections, outside the JS heap), and only the strings
 * that are printed are kept. A 1.7 GB snapshot needs roughly 2-3 GB of free memory.
 *
 * Prints: the 30 largest groups by (type, constructor name) with counts and total self size; the 20
 * largest single strings and arrays with a short prefix (home folders shortened to ~); and, for the 5
 * largest objects, the chain of retainers that leads to them from the GC roots, shortest first.
 * The prefixes are the user's data: --chars 0 prints none.
 */
import { openSync, readSync, closeSync, fstatSync } from 'node:fs';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--') && !/^\d+$/.test(a));
const option = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? Number(args[i + 1]) : fallback; };
const CHARS = option('chars', 60);
const TOP = option('top', 30);
if (!file) { console.error('usage: node --max-old-space-size=4096 tools/heap-summary.mjs <file.heapsnapshot> [--chars 60] [--top 30]'); process.exit(2); }

// ---- streaming reader ---------------------------------------------------------------------------
const fd = openSync(file, 'r');
const total = fstatSync(fd).size;
const CHUNK = 64 * 1024 * 1024;
let buf = Buffer.alloc(0); let pos = 0; let fileAt = 0;
const progress = { last: 0 };
function fill() {
  const next = Buffer.allocUnsafe(CHUNK);
  const n = readSync(fd, next, 0, CHUNK, fileAt);
  fileAt += n; buf = next.subarray(0, n); pos = 0;
  if (fileAt - progress.last > 256 * 1048576) { progress.last = fileAt; process.stderr.write(`  read ${(fileAt / 1048576).toFixed(0)} of ${(total / 1048576).toFixed(0)} MB\n`); }
  return n > 0;
}
/** The next byte, or -1 at the end of the file. */
function byte() { if (pos >= buf.length && !fill()) return -1; return buf[pos++]; }
function peekNonSpace() { for (;;) { if (pos >= buf.length && !fill()) return -1; const b = buf[pos]; if (b === 32 || b === 10 || b === 13 || b === 9) { pos++; continue; } return b; } }

/** Reads up to and including `"key":[` and returns the key, or null at the end. */
function nextArrayKey() {
  for (;;) {
    let b = byte();
    if (b === -1) return null;
    if (b !== 34) continue; // '"'
    let key = '';
    while ((b = byte()) !== 34 && b !== -1) key += String.fromCharCode(b);
    // ':' then whitespace then '[' or '{'
    let c;
    do c = byte(); while (c === 32 || c === 10 || c === 13 || c === 9 || c === 58);
    if (c === 91) return key; // '['
  }
}

/** Parses non-negative integers separated by commas, handing each to `sink(k, value)`, until ']'. Returns the count. */
function readInts(sink) {
  let n = 0; let value = 0; let inNumber = false;
  for (;;) {
    if (pos >= buf.length && !fill()) break;
    const end = buf.length; const b8 = buf;
    let p = pos;
    for (; p < end; p++) {
      const b = b8[p];
      if (b >= 48 && b <= 57) { value = value * 10 + (b - 48); inNumber = true; }
      else if (b === 44 || b === 93) {
        if (inNumber) { sink(n, value); n++; value = 0; inNumber = false; }
        if (b === 93) { pos = p + 1; return n; }
      } else if (b === 45) throw new Error('negative number in a numeric section');
    }
    pos = p;
  }
  return n;
}

/** Skips a (possibly nested) numeric array whose '[' was read. */
function skipArray() {
  let depth = 1;
  while (depth > 0) { const b = byte(); if (b === -1) return; if (b === 91) depth++; else if (b === 93) depth--; }
}

// ---- header -------------------------------------------------------------------------------------
let headerText = '';
for (;;) {
  const b = byte();
  if (b === -1) throw new Error('no "nodes" section: not a heap snapshot?');
  headerText += String.fromCharCode(b);
  if (headerText.endsWith('"nodes":[') || headerText.endsWith('"nodes": [')) break;
  if (headerText.length > 1e6) throw new Error('header too long: not a heap snapshot?');
}
const header = JSON.parse(headerText.slice(headerText.indexOf('{', 1), headerText.lastIndexOf('}') + 1));
const meta = header.meta;
const NF = meta.node_fields.length; const EF = meta.edge_fields.length;
const nodeTypes = meta.node_types[0]; const edgeTypes = meta.edge_types[0];
const nType = meta.node_fields.indexOf('type'); const nName = meta.node_fields.indexOf('name');
const nSize = meta.node_fields.indexOf('self_size'); const nEdges = meta.node_fields.indexOf('edge_count');
const eType = meta.edge_fields.indexOf('type'); const eName = meta.edge_fields.indexOf('name_or_index'); const eTo = meta.edge_fields.indexOf('to_node');
const nodeCount = header.node_count; const edgeCount = header.edge_count;
process.stderr.write(`${file}: ${(total / 1048576).toFixed(0)} MB, ${nodeCount} nodes, ${edgeCount} edges\n`);

// Only the fields used are kept, as columns: node type, name, self size, edge count; edge type, name, target.
const nodeTypeCol = new Uint8Array(nodeCount); const nodeNameCol = new Uint32Array(nodeCount);
const nodeSizeCol = new Uint32Array(nodeCount); const nodeEdgesCol = new Uint32Array(nodeCount);
let read = readInts((k, v) => {
  const f = k % NF; const i = (k - f) / NF;
  if (f === nType) nodeTypeCol[i] = v; else if (f === nName) nodeNameCol[i] = v; else if (f === nSize) nodeSizeCol[i] = v; else if (f === nEdges) nodeEdgesCol[i] = v;
});
if (read !== nodeCount * NF) throw new Error(`nodes: read ${read}, expected ${nodeCount * NF}`);
let key = nextArrayKey();
if (key !== 'edges') throw new Error(`expected edges, found ${key}`);
const edgeTypeCol = new Uint8Array(edgeCount); const edgeNameCol = new Uint32Array(edgeCount); const edgeToCol = new Uint32Array(edgeCount);
read = readInts((k, v) => {
  const f = k % EF; const e = (k - f) / EF;
  if (f === eType) edgeTypeCol[e] = v; else if (f === eName) edgeNameCol[e] = v; else if (f === eTo) edgeToCol[e] = v / NF;
});
if (read !== edgeCount * EF) throw new Error(`edges: read ${read}, expected ${edgeCount * EF}`);
while ((key = nextArrayKey()) !== null && key !== 'strings') skipArray();
if (key !== 'strings') throw new Error('no strings section');

// ---- numbers first: groups, largest objects, retainers -------------------------------------------
const typeOf = (i) => nodeTypes[nodeTypeCol[i]];
const sizeOf = (i) => nodeSizeCol[i];
const nameIdx = (i) => nodeNameCol[i];
const STRINGISH = new Set(['string', 'concatenated string', 'sliced string']);

// First edge of each node.
const firstEdge = new Uint32Array(nodeCount + 1);
for (let i = 0, e = 0; i < nodeCount; i++) { firstEdge[i] = e; e += nodeEdgesCol[i]; firstEdge[i + 1] = e; }

// Reverse edges (CSR): for each node, the edges that point at it; the edge's owner is found by bisection.
const retCount = new Uint32Array(nodeCount + 1);
for (let e = 0; e < edgeCount; e++) retCount[edgeToCol[e] + 1]++;
for (let i = 0; i < nodeCount; i++) retCount[i + 1] += retCount[i];
const retEdge = new Uint32Array(edgeCount);
{
  const fillAt = retCount.slice(0, nodeCount);
  for (let e = 0; e < edgeCount; e++) retEdge[fillAt[edgeToCol[e]]++] = e;
}
const ownerOf = (e) => { let lo = 0; let hi = nodeCount - 1; while (lo < hi) { const mid = (lo + hi + 1) >>> 1; if (firstEdge[mid] <= e) lo = mid; else hi = mid - 1; } return lo; };

// Distance from the root over strong edges (weak edges do not retain).
const WEAK = edgeTypes.indexOf('weak');
const distance = new Uint32Array(nodeCount).fill(0xffffffff);
const parentOf = new Uint32Array(nodeCount);
const bfsOrder = new Uint32Array(nodeCount); let reached = 0;
{
  const queue = new Uint32Array(nodeCount); let head = 0; let tail = 0;
  distance[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const i = queue[head++];
    for (let e = firstEdge[i]; e < firstEdge[i + 1]; e++) {
      if (edgeTypeCol[e] === WEAK) continue;
      const to = edgeToCol[e];
      if (distance[to] === 0xffffffff) { distance[to] = distance[i] + 1; parentOf[to] = i; queue[tail++] = to; }
    }
  }
  bfsOrder.set(queue.subarray(0, tail)); reached = tail;
}

// Groups by (type, name) — strings, arrays, code and numbers grouped by type only.
const groups = new Map();
let totalSize = 0;
for (let i = 0; i < nodeCount; i++) {
  const type = typeOf(i); const size = sizeOf(i); totalSize += size;
  const k = (STRINGISH.has(type) || type === 'number' || type === 'code' || type === 'hidden') ? `${type}\0` : `${type}\0${nameIdx(i)}`;
  const g = groups.get(k); if (g) { g.count++; g.size += size; } else groups.set(k, { count: 1, size });
}
const topGroups = [...groups].sort((a, b) => b[1].size - a[1].size).slice(0, TOP);

// Largest single objects: strings/arrays separately, and overall for the chains.
const largest = (pick, n) => {
  const best = [];
  for (let i = 0; i < nodeCount; i++) {
    if (!pick(i)) continue;
    const s = sizeOf(i);
    if (best.length < n || s > best[best.length - 1][1]) { best.push([i, s]); best.sort((a, b) => b[1] - a[1]); if (best.length > n) best.pop(); }
  }
  return best;
};
const bigData = largest((i) => { const t = typeOf(i); return STRINGISH.has(t) || t === 'array'; }, 20);
const bigAll = largest((i) => distance[i] !== 0xffffffff, 5);

function chain(start) {
  const steps = []; let at = start;
  for (let hop = 0; hop < 14 && distance[at] !== 0; hop++) {
    let best = -1; let bestEdge = -1;
    for (let k = retCount[at]; k < retCount[at + 1]; k++) {
      const e = retEdge[k]; if (edgeTypeCol[e] === WEAK) continue;
      const from = ownerOf(e);
      if (distance[from] < distance[at] && (best < 0 || distance[from] < distance[best])) { best = from; bestEdge = e; }
    }
    if (best < 0) break;
    steps.push([best, bestEdge]); at = best;
  }
  return steps;
}
const chains = bigAll.map(([i]) => [i, chain(i)]);

// ---- strings: keep only what is printed ----------------------------------------------------------
const wanted = new Map(); // string index -> max chars to keep
const want = (idx, chars) => wanted.set(idx, Math.max(wanted.get(idx) ?? 0, chars));
for (const [k] of topGroups) { const [, name] = k.split('\0'); if (name) want(Number(name), 120); }
for (const [i] of bigData) if (STRINGISH.has(typeOf(i))) want(nameIdx(i), CHARS); else want(nameIdx(i), 120);
for (const [i, steps] of chains) {
  want(nameIdx(i), STRINGISH.has(typeOf(i)) ? CHARS : 120);
  for (const [from, e] of steps) {
    want(nameIdx(from), STRINGISH.has(typeOf(from)) ? CHARS : 120);
    const et = edgeTypes[edgeTypeCol[e]];
    if (et !== 'element' && et !== 'hidden') want(edgeNameCol[e], 120);
  }
}
const OBJECT = nodeTypes.indexOf('object');
for (let i = 0; i < nodeCount; i++) if (nodeTypeCol[i] === OBJECT && !wanted.has(nodeNameCol[i])) want(nodeNameCol[i], 120);
const strings = new Map();
{
  let index = 0;
  for (;;) {
    const b = peekNonSpace();
    if (b === -1 || b === 93) break;
    if (b === 44) { pos++; continue; }
    if (b !== 34) throw new Error(`strings: unexpected byte ${b}`);
    pos++;
    const keep = wanted.get(index);
    const raw = [];
    const limit = keep === undefined ? 0 : keep * 6;
    // A JSON string: up to the next quote not escaped (the escape may straddle two chunks).
    let escaped = false; let done = false;
    while (!done) {
      if (pos >= buf.length && !fill()) break;
      let p = pos; const end = buf.length;
      for (; p < end; p++) {
        const c = buf[p];
        if (escaped) { escaped = false; if (raw.length < limit) raw.push(c); continue; }
        if (c === 92) { escaped = true; if (raw.length < limit) raw.push(c); continue; }
        if (c === 34) { done = true; break; }
        if (raw.length < limit) raw.push(c);
      }
      pos = done ? p + 1 : p;
    }
    if (keep !== undefined) {
      const bytes = Buffer.from(raw);
      let text = '';
      for (let cut = bytes.length, tries = 0; cut >= 0 && tries < 12; cut--, tries++) { // a cut escape or UTF-8 sequence: shorten until it parses
        try { text = JSON.parse(`"${bytes.subarray(0, cut).toString('utf8')}"`); if (!text.includes('�') || cut === 0) break; } catch { /* shorter */ }
      }
      strings.set(index, text.slice(0, keep));
    }
    index++;
  }
}
closeSync(fd);

// Who holds it: each object's size is charged to the nearest object on its shortest path from the root whose
// constructor is a class of its own (not Object, Array, Map, Set or V8's internals), so a growing cache is
// named by the class that keeps it rather than by the millions of small objects inside it.
const GENERIC = /^(Object|Array|Map|Set|WeakMap|WeakSet|Promise|global|Function|Error|Buffer|Uint8Array|ArrayBuffer|system \/ .*|\(.*\)|)$/;
const ownedBy = new Map(); // name index -> { size, count }
{
  const ownerName = new Uint32Array(nodeCount).fill(0xffffffff);
  for (let k = 0; k < reached; k++) {
    const i = bfsOrder[k];
    const n = nodeNameCol[i];
    const own = nodeTypeCol[i] === OBJECT && !GENERIC.test(strings.get(n) ?? '') ? n : 0xffffffff;
    ownerName[i] = own !== 0xffffffff || k === 0 ? own : ownerName[parentOf[i]];
    const holder = ownerName[i];
    if (holder === 0xffffffff) continue;
    const g = ownedBy.get(holder); if (g) { g.size += nodeSizeCol[i]; g.count++; } else ownedBy.set(holder, { size: nodeSizeCol[i], count: 1 });
  }
}

// ---- output --------------------------------------------------------------------------------------
const home = /\/(home|Users)\/[^/\s"']+/g;
const show = (s, n) => (s ?? '?').replace(home, '~').replace(/\s+/g, ' ').slice(0, n);
const MB = (n) => (n / 1048576).toFixed(1).padStart(8);
const label = (i) => {
  const t = typeOf(i);
  if (STRINGISH.has(t)) return `${t} ${CHARS > 0 ? JSON.stringify(show(strings.get(nameIdx(i)), CHARS)) : ''}`;
  return `${t} ${show(strings.get(nameIdx(i)), 80)}`;
};
console.log(`\n${file.replace(home, '~')}\n  ${nodeCount} objects, self size ${(totalSize / 1048576).toFixed(1)} MB\n`);
console.log(`Top ${TOP} by total self size (type, constructor or name):`);
console.log('      MB    count  type / name');
for (const [k, g] of topGroups) {
  const [type, name] = k.split('\0');
  console.log(`${MB(g.size)} ${String(g.count).padStart(8)}  ${type}${name ? ` / ${show(strings.get(Number(name)), 80)}` : ''}`);
}
console.log('\nHeld by (self size of everything whose nearest named-class owner on the shortest path from the root is this class):');
console.log('      MB    count  class');
for (const [n, g] of [...ownedBy].sort((a, b) => b[1].size - a[1].size).slice(0, 20)) console.log(`${MB(g.size)} ${String(g.count).padStart(8)}  ${show(strings.get(n), 80)}`);
console.log('\nLargest single strings and arrays:');
for (const [i, s] of bigData) console.log(`${MB(s)}  ${label(i)}`);
console.log('\nRetainers of the 5 largest objects (each line holds the one below it; root first):');
for (const [i, steps] of chains) {
  console.log(`\n${MB(sizeOf(i))}  ${label(i)}`);
  for (const [from, e] of steps.slice().reverse()) {
    const et = edgeTypes[edgeTypeCol[e]];
    const name = et === 'element' || et === 'hidden' ? `[${edgeNameCol[e]}]` : `.${show(strings.get(edgeNameCol[e]), 60)}`;
    console.log(`          ${label(from)}  --${et}${name}-->`);
  }
}
