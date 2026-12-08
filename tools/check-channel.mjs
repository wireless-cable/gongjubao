#!/usr/bin/env node
/**
 * Print the release channel for the version in `package.json` (REQ-PKG-025).
 *
 * `--github-output` prints the `key=value` lines a workflow step appends to
 * `$GITHUB_OUTPUT`; without it, a line a human can read. The rule itself is in
 * `channel.mjs`, which is what `UT-PKG-025` tests — this file is the invocation.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { channelFor } from './channel.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const channel = channelFor(version);

if (process.argv.includes('--github-output')) {
  console.log(`prerelease=${channel.prerelease}`);
  console.log(`version=${channel.version}`);
} else {
  console.log(`${channel.version} — minor ${channel.minor} is `
    + `${channel.prerelease ? 'odd, so this is a pre-release' : 'even, so this is stable'}`);
}
