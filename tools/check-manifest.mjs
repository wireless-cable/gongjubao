#!/usr/bin/env node
/**
 * Build-time enforcement of the settings contract and the command surface.
 *
 * @covers REQ-SET-001, REQ-SET-002, REQ-SET-003, REQ-SET-004, REQ-CMD-001, REQ-CMD-002, REQ-CMD-003, REQ-CMD-010, REQ-CMD-011
 */

import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { collectSources } from './architecture.mjs';
import { parseSettingCatalogue } from './spec.mjs';
import {
  checkSettings,
  checkCommandSurface,
  checkMenuContributions,
  readStringArray,
  shadowedNames,
  registeredCommandIds,
  readSettingKeys, settingProperties, sourceStrings, unreadSettings, unscopedSettingReads,
} from './manifest.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const files = existsSync(SRC) ? collectSources(SRC) : [];

const contextKeys = readStringArray(join(SRC, 'core', 'context-keys.ts'), 'CONTEXT_KEYS');
const gitOwned = readStringArray(join(SRC, 'core', 'git-owned-settings.ts'), 'GIT_OWNED_SETTINGS');

const problems = [
  ...checkSettings({
    manifest,
    catalogue: parseSettingCatalogue(),
    readKeys: readSettingKeys(files),
    gitOwned: shadowedNames(gitOwned),
    unscopedKeys: unscopedSettingReads(files),
  }),
  ...checkCommandSurface({
    manifest,
    registered: registeredCommandIds(files),
    contextKeys,
  }),
  ...checkMenuContributions({ manifest }),
];

// A declared setting nothing reads does nothing when the user changes it. Counted against a
// baseline that only falls, like `orphans.baseline`.
const UNREAD_BASELINE = join(ROOT, 'tests', 'unread-settings.baseline');
const unread = unreadSettings(manifest, sourceStrings(files));
if (process.argv.includes('--update-unread')) writeFileSync(UNREAD_BASELINE, `${unread.join('\n')}\n`);
const allowed = new Set(existsSync(UNREAD_BASELINE)
  ? readFileSync(UNREAD_BASELINE, 'utf8').split('\n').map((line) => line.trim()).filter(Boolean) : []);
for (const key of unread) {
  if (!allowed.has(key)) problems.push(['REQ-SET-001', `${key} is declared and nothing in src/ reads it`]);
}
for (const key of allowed) {
  if (!unread.includes(key)) problems.push(['REQ-SET-001', `${key} is read now, or gone — remove it from tests/unread-settings.baseline`]);
}

if (problems.length) {
  console.error('FAILURES:');
  for (const [rule, message] of problems) console.error(`  ${rule}  ${message}`);
  process.exit(1);
}

const settings = Object.keys(settingProperties(manifest)).length;
const commands = (manifest.contributes?.commands ?? []).length;
const menus = Object.keys(manifest.contributes?.menus ?? {}).length;
console.log(
  `manifest checks passed — ${settings} settings, ${commands} commands, ${contextKeys.length} context keys, ${menus} menus.`,
);
