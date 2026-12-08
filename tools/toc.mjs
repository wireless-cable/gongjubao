#!/usr/bin/env node
/**
 * The generated table of contents of the hand-written documents in `FILES`. Each file holds one block between
 * a `<!-- toc -->` line and a `<!-- /toc -->` line. The block gets one link for each `##` and `###` heading
 * below it (code blocks left out), with the anchor GitHub makes. Never edit the block by hand.
 *
 *   node tools/toc.mjs           write the blocks
 *   node tools/toc.mjs --check   fail when a block is not what the headings make
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { refuseUnknown } from './cli-args.mjs';
import { anchor } from './settings-doc.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const FILES = ['DEVELOPING.md'];
const START = '<!-- toc -->';
const END = '<!-- /toc -->';

/** `text` with its block made again from the headings after it. Throws when the block is missing. */
export function withToc(text) {
  const lines = text.split('\n');
  const start = lines.indexOf(START);
  const end = lines.indexOf(END);
  if (start < 0 || end < start) throw new Error(`no ${START} … ${END} block`);
  const seen = new Map();
  const entries = [];
  let fenced = false;
  for (const line of lines.slice(end + 1)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    const heading = fenced ? null : /^(##|###) (.+?)\s*$/.exec(line);
    if (!heading) continue;
    // GitHub's anchor, with `-1`, `-2` … on a repeated one.
    const base = anchor(heading[2]);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    const indent = heading[1] === '###' ? '  ' : '';
    entries.push(`${indent}- [${heading[2].replace(/`/g, '')}](#${count ? `${base}-${count}` : base})`);
  }
  return [...lines.slice(0, start + 1), ...entries, ...lines.slice(end)].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (refuseUnknown('toc', process.argv.slice(2), ['--check'], 'node tools/toc.mjs [--check]')) process.exit();
  const stale = [];
  for (const file of FILES) {
    const path = join(ROOT, file);
    const current = readFileSync(path, 'utf8');
    const wanted = withToc(current);
    if (current === wanted) continue;
    if (process.argv.includes('--check')) stale.push(file);
    else {
      writeFileSync(path, wanted);
      console.log(`${file}: table of contents written.`);
    }
  }
  if (stale.length > 0) {
    console.error(`stale table of contents in ${stale.join(', ')}: run \`npm run toc\`.`);
    process.exit(1);
  }
  console.log('tables of contents current.');
}
