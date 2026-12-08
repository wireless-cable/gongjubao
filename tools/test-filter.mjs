#!/usr/bin/env node
/**
 * A test or gate run, cut to its failures and its summary.
 *
 * `node tools/test-filter.mjs '<command>'` runs the command in a shell, keeps the lines that say
 * what failed and how much passed, and exits with the command's own code. The whole output is
 * saved to a file whose path is the last line printed, so nothing is lost — only not read by
 * default. A failed run where no line matched prints its tail instead: a filter that hides the
 * one failure it cannot recognise is worse than none.
 *
 * Shapes it knows: vitest (`×`, `FAIL`, `AssertionError`, `Tests  N passed`), mocha as
 * vscode-test runs it (`N passing`, `N failing`, and the numbered failure blocks after it), and
 * this repository's gates (`FAILURE`, a `FAILURES:` list, `… passed —`, a script's `npm ERR!`).
 */
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const KEEP = [
  /^\s*[×✗✘]\s/, // a failing vitest case, a failing check
  /^\s*FAIL\b/,
  /\b(AssertionError|TypeError|ReferenceError|SyntaxError|RangeError)\b/,
  /^\s*(Expected|Received|expected|actual)\b/,
  /^\s*[-+] /, // an assertion's diff
  /^\s*Tests\s+\d/, /^\s*Test Files\s+\d/, // vitest's summary
  /^\s*\d+ (passing|failing|pending)\b/, // mocha's
  /\bFAILURE\b/, /^error TS\d+|\): error TS\d+/, /^npm (ERR!|error)/,
  /\bpassed —/, // a gate's one-line verdict
  /\bexit=\d+|exited with code [1-9]/,
];
const TAIL = 40;

/** The lines worth reading out of `lines`, given how the run ended. */
export function filterLines(lines, exitCode) {
  const kept = [];
  // Mocha prints each failure in full after "N failing", a gate its list after "FAILURES:".
  let inFailures = false;
  for (const line of lines) {
    if (/^\s*\d+ failing\b|^FAILURES:/.test(line)) inFailures = true;
    if (inFailures || KEEP.some((pattern) => pattern.test(line))) kept.push(line);
  }
  const sawFailure = kept.some((line) => /[×✗✘]|FAIL|Error|failing|\bfailed\b|error TS|ERR!/.test(line) && !/\b0 (failing|failed)\b/.test(line));
  if (exitCode !== 0 && !sawFailure) {
    return [...kept, `--- exit ${exitCode} and no failure line recognised; the last ${TAIL} lines:`, ...lines.slice(-TAIL)];
  }
  return kept;
}

/**
 * Run `command`, print what `filterLines` keeps and where the whole output went, and return the
 * command's exit code. `run` is `child_process.spawn`; a test passes a fake, because tier 1 does
 * not spawn processes (REQ-TST-001).
 */
// One log per tree, the last run's, overwritten by the next: a new directory per run left hundreds in /tmp, a tmpfs.
// ponytail: two filtered runs at once in one tree share it; the later one's output wins.
const LAST_LOG = join(tmpdir(), `gongjubao-run-${basename(process.cwd()).replace(/[^\w.-]/g, '_')}.log`);

export async function main(command, { run = spawn, write = (text) => process.stdout.write(text), log = LAST_LOG } = {}) {
  const child = run(command, { shell: true, stdio: ['inherit', 'pipe', 'pipe'] });
  const chunks = [];
  child.stdout.on('data', (chunk) => chunks.push(chunk));
  child.stderr.on('data', (chunk) => chunks.push(chunk));
  const exitCode = await new Promise((resolve) => child.on('close', (code, signal) => resolve(code ?? (signal ? 128 : 1))));
  const text = Buffer.concat(chunks).toString('utf8');
  writeFileSync(log, text);
  // eslint-disable-next-line no-control-regex
  const lines = text.replace(/\x1b\[[0-9;]*m/g, '').split(/\r?\n/);
  const kept = filterLines(lines, exitCode);
  write(`${kept.join('\n')}\n[filtered ${lines.length} → ${kept.length} lines, exit ${exitCode}; full output: ${log}]\n`);
  return exitCode;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const command = process.argv.slice(2).join(' ');
  if (!command) {
    process.stderr.write('usage: node tools/test-filter.mjs \'<command>\'\n');
    process.exitCode = 2;
  } else {
    process.exitCode = await main(command);
  }
}
