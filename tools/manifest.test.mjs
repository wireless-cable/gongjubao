/**
 * The settings contract and the command surface —
 * UT-SET-001, UT-SET-002, UT-SET-003, UT-SET-004, UT-CMD-001, UT-CMD-003.
 *
 * Two halves. Fixtures prove each rule rejects what it must and accepts what it must,
 * which is the only way a rule with nothing to catch yet can be shown to work. The real
 * manifest is then checked against the specification's own catalogue, so a transcription
 * slip in 54 settings cannot pass unnoticed.
 *
 * IT-SET-011 (a changed setting applying without a reload) and IT-SET-012 (reading the
 * effective git value) need a running host and belong to the integration tier.
 */

import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  checkSettings, checkCommandSurface, readStringArray, shadowedNames,
  catalogueType, catalogueDefault, settingProperties, unreadSettings, registeredCommandIds, unscopedSettingReads } from './manifest.mjs';
import { collectSources } from './architecture.mjs';
import { settingsDoc, anchor } from './settings-doc.mjs';
import { parseSettingCatalogue } from './spec.mjs';
import { preferCommitDate, blameDetectMoves, blamePresentation, pushDialog } from '../src/core/renamed-settings.ts';
import { GIT_OWNED_SETTINGS } from '../src/core/git-owned-settings.ts';
import { CONTEXT_KEYS } from '../src/core/context-keys.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const properties = settingProperties(manifest);
const catalogue = parseSettingCatalogue();
const contextKeys = readStringArray(join(ROOT, 'src', 'core', 'context-keys.ts'), 'CONTEXT_KEYS');
const gitOwned = readStringArray(join(ROOT, 'src', 'core', 'git-owned-settings.ts'), 'GIT_OWNED_SETTINGS');

const rulesOf = (problems) => problems.map(([rule]) => rule);
const settingsManifest = (props, extra = {}) => ({
  contributes: { configuration: { properties: props } },
  ...extra,
});

/** A minimal valid declaration, to vary one field at a time. */
const valid = {
  type: 'boolean',
  default: false,
  scope: 'window',
  markdownDescription: 'Does a thing, with this consequence.',
};

/** @covers REQ-SET-001 */
describe('UT-SET-001 — declarative configuration', () => {
  it('finds a declared setting nothing reads, and counts a template read as reading its family', () => {
    // Six settings were declared, shown in the Settings editor, and inert.
    const manifest = { contributes: { configuration: { properties: {
      'gongjubao.a.read': {}, 'gongjubao.a.inert': {}, 'gongjubao.tools.diff': {}, 'gongjubao.tools.merge': {},
    } } } };
    const unread = unreadSettings(manifest, { strings: new Set(['a.read']), prefixes: new Set(['tools.']) });
    expect(unread).toEqual(['gongjubao.a.inert']);
  });

  it.each([
    ['no type', { ...valid, type: undefined }],
    ['no default', { ...valid, default: undefined }],
    ['no markdownDescription', { ...valid, markdownDescription: undefined }],
    ['no scope', { ...valid, scope: undefined }],
  ])('rejects a setting with %s', (_name, schema) => {
    const clean = Object.fromEntries(Object.entries(schema).filter(([, v]) => v !== undefined));
    const problems = checkSettings({ manifest: settingsManifest({ 'gongjubao.git.path': { ...valid, scope: 'machine' }, 'gongjubao.x': clean }) });
    expect(rulesOf(problems)).toContain('REQ-SET-001');
  });

  it('rejects reading a setting that is not declared', () => {
    const problems = checkSettings({
      manifest: settingsManifest({ 'gongjubao.git.path': { ...valid, scope: 'machine' } }),
      readKeys: ['blame.enabled'],
    });
    expect(problems.some(([rule, m]) => rule === 'REQ-SET-001' && m.includes('blame.enabled'))).toBe(true);
  });

  it('accepts a fully declared setting that is read', () => {
    const problems = checkSettings({
      manifest: settingsManifest({
        'gongjubao.git.path': { ...valid, scope: 'machine' },
        'gongjubao.blame.enabled': valid,
      }),
      readKeys: ['blame.enabled'],
    });
    expect(problems).toEqual([]);
  });

  it('gives every number setting a minimum its default meets', () => {
    // Without a range a negative page size or depth is accepted.
    const numbers = Object.entries(properties).filter(([, schema]) => [schema.type].flat().some((type) => type === 'number' || type === 'integer'));
    expect(numbers.length).toBeGreaterThanOrEqual(8);
    for (const [key, schema] of numbers) {
      expect(schema.minimum, key).toBeTypeOf('number');
      if (schema.default !== null) expect(schema.default, key).toBeGreaterThanOrEqual(schema.minimum);
      if (schema.maximum !== undefined && schema.default !== null) expect(schema.default, key).toBeLessThanOrEqual(schema.maximum);
    }
  });

  it('keeps seven settings declared but out of the Settings editor, tagged advanced', () => {
    const hidden = ['repositories.autoDiscover', 'repositories.maxDepth', 'repositories.maxDirectories', 'warnAboutCrlf',
      'warnAboutLargeFilesMb', 'warnAboutBadFileNames', 'log.initialPageSize'];
    for (const key of hidden) expect(properties[`gongjubao.${key}`]?.tags, key).toEqual(['advanced']);
    // The control: a setting that stays listed carries no such tag.
    expect(properties['gongjubao.warnAboutDetachedHead'].tags).toBeUndefined();
  });

  it('writes docs/SETTINGS.md from the manifest, its contents generated from its headings', () => {
    const nls = JSON.parse(readFileSync(join(ROOT, 'package.nls.json'), 'utf8'));
    const doc = settingsDoc(manifest, nls);
    expect(readFileSync(join(ROOT, 'docs', 'SETTINGS.md'), 'utf8'), 'run `npm run settings-doc`').toBe(doc);
    const headings = [...doc.matchAll(/^## (.+)$/gm)].map((match) => match[1]).filter((heading) => heading !== 'Contents');
    const contents = [...doc.matchAll(/^- \[(.+)\]\(#(.+)\)$/gm)].map((match) => [match[1], match[2]]);
    expect(contents).toEqual(headings.map((heading) => [heading, anchor(heading)]));
    expect(anchor('Push and Update')).toBe('push-and-update');
    for (const key of Object.keys(properties)) expect(doc, key).toContain(`| \`${key.slice('gongjubao.'.length)}\` |`);
    expect(doc).toMatch(/^\| `log\.initialPageSize` \|.*\| no \|$/m);
    expect(doc).toMatch(/^\| `log\.dateFormat` \|.*\| yes \|$/m);
  });

  it('lists every declared setting once in the settings reference, and nothing else (no row of a dropped setting stays)', () => {
    const page = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'functions', '_parts', 'settings.md'), 'utf8');
    const rows = [...page.matchAll(/^\| `(gongjubao\.[^`]+)` \|/gm)].map((match) => match[1]);
    expect([...rows].sort()).toEqual(Object.keys(properties).sort());
  });

  it(`declares all ${catalogue.length} settings of §19.2 with a type, default, scope and description`, () => {
    // The total is §19.2's own row count, not a number written here: a written total makes every branch
    // that adds a setting conflict on it, and drifts from the assertion. A setting with no catalogue row
    // still fails here as well as in `UT-SET-010`.
    expect(Object.keys(properties)).toHaveLength(catalogue.length);
    for (const [key, schema] of Object.entries(properties)) {
      expect(schema.type ?? schema.enum, key).toBeDefined();
      expect(Object.hasOwn(schema, 'default'), key).toBe(true);
      expect(schema.scope, key).toBeTruthy();
      expect(schema.markdownDescription, key).toBeTruthy();
    }
  });
});

/** @covers REQ-SET-002 */
describe('UT-SET-002 — correct scopes', () => {
  it.each(['window', 'resource', 'application'])('rejects a %s-scoped git executable path', (scope) => {
    const problems = checkSettings({ manifest: settingsManifest({ 'gongjubao.git.path': { ...valid, scope } }) });
    expect(rulesOf(problems)).toContain('REQ-SET-002');
  });

  // A `resource` setting read with no scope takes the workspace's value, never a folder's,
  // while the Settings editor offers a per-folder one.
  it('rejects a resource-scoped setting read without a scope, and accepts a window-scoped one', () => {
    const manifest = settingsManifest({
      'gongjubao.git.path': { ...valid, scope: 'machine' },
      'gongjubao.perFolder': { ...valid, scope: 'resource' },
      'gongjubao.perWindow': { ...valid, scope: 'window' },
    });
    expect(checkSettings({ manifest, unscopedKeys: ['perFolder'] }).some(([rule, text]) => rule === 'REQ-SET-002' && text.includes('perFolder'))).toBe(true);
    expect(rulesOf(checkSettings({ manifest, unscopedKeys: ['perWindow'] }))).not.toContain('REQ-SET-002');
  });

  it('finds reads with no scope, protectedBranchPatterns() among them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'unscoped-'));
    const file = join(dir, 'a.ts');
    const calls = "read('a'); read('b', uri); readMigrated('c', f); readMigrated('d', f, uri); protectedBranchPatterns(); protectedBranchPatterns(uri);\n";
    writeFileSync(file, `import { read, readMigrated, protectedBranchPatterns } from '../settings';\n${calls}`);
    // A file that does not import the settings module calls some other `read`: it is not parsed.
    const other = join(dir, 'b.ts');
    writeFileSync(other, calls);
    expect(unscopedSettingReads([file, other])).toEqual(['a', 'c', 'protectedBranches']);
  });

  it('reads every resource-scoped setting of the real source with a scope', () => {
    const files = collectSources(join(dirname(fileURLToPath(import.meta.url)), '..', 'src'));
    const problems = checkSettings({ manifest, unscopedKeys: unscopedSettingReads(files) }).filter(([rule]) => rule === 'REQ-SET-002');
    expect(problems).toEqual([]);
  });

  it('accepts a machine-scoped git executable path', () => {
    const problems = checkSettings({ manifest: settingsManifest({ 'gongjubao.git.path': { ...valid, scope: 'machine' } }) });
    expect(rulesOf(problems)).not.toContain('REQ-SET-002');
  });

  it('scopes the real git executable path to machine, so it is never synced', () => {
    expect(properties['gongjubao.git.path'].scope).toBe('machine');
  });

  it('scopes scalar.backgroundMaintenance to machine, so a workspace .vscode/settings.json cannot switch the OS scheduler', () => {
    expect(properties['gongjubao.scalar.backgroundMaintenance'].scope).toBe('machine');
  });

  it('scopes diff.threeWayViewer to machine, so a workspace .vscode/settings.json cannot choose the external tool', () => {
    expect(properties['gongjubao.diff.threeWayViewer'].scope).toBe('machine');
  });

  it('gives every real setting a scope VS Code recognises', () => {
    const allowed = ['application', 'machine', 'machine-overridable', 'window', 'resource', 'language-overridable'];
    for (const [key, schema] of Object.entries(properties)) expect(allowed, key).toContain(schema.scope);
  });
});

/** @covers REQ-SET-003 */
describe('UT-SET-003 — no shared schema references', () => {
  it.each([
    ['$ref', { properties: { 'gongjubao.x': { $ref: '#/definitions/tool' } } }],
    ['definitions', { definitions: { tool: { type: 'object' } }, properties: { 'gongjubao.x': valid } }],
    ['a nested $ref', { properties: { 'gongjubao.x': { type: 'array', items: { $ref: '#/d' }, default: [], scope: 'window', markdownDescription: 'x' } } }],
  ])('rejects a configuration using %s', (_name, configuration) => {
    const problems = checkSettings({ manifest: { contributes: { configuration } } });
    expect(rulesOf(problems)).toContain('REQ-SET-003');
  });

  it('accepts the real, fully inlined configuration', () => {
    const problems = checkSettings({ manifest: { contributes: manifest.contributes } });
    expect(rulesOf(problems)).not.toContain('REQ-SET-003');
  });
});

/** @covers REQ-SET-004 */
describe('UT-SET-004 — nothing the extension writes is XML', () => {
  it.each(['xml2js', 'fast-xml-parser', '@xmldom/xmldom'])('rejects %s in runtime dependencies', (pkg) => {
    const problems = checkSettings({
      manifest: settingsManifest({ 'gongjubao.git.path': { ...valid, scope: 'machine' } }, { dependencies: { [pkg]: '^1.0.0' } }),
    });
    expect(rulesOf(problems)).toContain('REQ-SET-004');
  });

  it('ships no XML serialiser and no runtime dependencies at all', () => {
    expect(rulesOf(checkSettings({ manifest }))).not.toContain('REQ-SET-004');
    expect(manifest.dependencies ?? {}).toEqual({});
  });

  it('offers no registry format to choose: the registry is JSON (REQ-GIT-002)', () => {
    // A `yaml` choice would still write JSON.
    expect(properties['gongjubao.repositories.registryFormat']).toBeUndefined();
  });
});

/** @covers REQ-SET-012 */
describe('UT-SET-012 — git-owned settings are not shadowed', () => {
  it.each(['commit.gpgsign', 'gpgsign', 'core.autocrlf', 'autocrlf', 'ignoreRevsFile'])(
    'rejects a setting shadowing %s',
    (key) => {
      const problems = checkSettings({
        manifest: settingsManifest({ 'gongjubao.git.path': { ...valid, scope: 'machine' }, [`gongjubao.${key}`]: valid }),
        gitOwned: shadowedNames(gitOwned),
      });
      expect(rulesOf(problems)).toContain('REQ-SET-012');
    },
  );

  it('shadows none of them in the real manifest', () => {
    const problems = checkSettings({ manifest, gitOwned: shadowedNames(gitOwned) });
    expect(rulesOf(problems)).not.toContain('REQ-SET-012');
  });

  it('names every git-owned setting REQ-SET-012 lists', () => {
    expect(gitOwned).toEqual([
      'user.name', 'user.email', 'commit.template', 'commit.gpgsign',
      'gpg.format', 'pull.rebase', 'core.autocrlf', 'blame.ignoreRevsFile',
    ]);
  });

  it('scrapes the same list the module actually exports', () => {
    // `check-manifest.mjs` runs under plain node and cannot import a `.ts` file, so it
    // reads `GIT_OWNED_SETTINGS` out of the source with `readStringArray`. Everything
    // above therefore tests the *scraper's* answer, not the module's — and the two could
    // drift without a word. This test can import the real thing, so it does, and pins
    // them together. As with `COMPARISON_COMMANDS`: a rule a
    // test expands differently from the gate is a rule the test cannot prove.
    //
    // Without it `src/core/git-owned-settings.ts` would sit at 0% lines in the domain layer,
    // since nothing else in the repository imports it.
    expect(gitOwned).toEqual([...GIT_OWNED_SETTINGS]);
  });
});

describe('the manifest matches the specification catalogue (§19.2)', () => {
  it('declares exactly the catalogue, no more and no less', () => {
    const declared = Object.keys(properties).map((k) => k.replace(/^gongjubao\./, '')).sort();
    expect(declared).toEqual(catalogue.map((r) => r.key).sort());
  });

  it.each(catalogue.map((r) => [r.key, r]))('declares %s with the specified type and default', (key, row) => {
    const schema = properties[`gongjubao.${key}`];
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];

    if (row.type.includes('|')) {
      expect(schema.enum).toEqual(row.type.split('|').map((t) => t.trim()));
    } else if (row.type.includes('/')) {
      expect(types).toContain('null');
      expect(types).toContain(row.type.split('/')[0].trim());
    } else if (row.type.endsWith('[]')) {
      expect(types).toContain('array');
    } else {
      expect(types).toContain(row.type);
    }

    const strip = (x) => String(x).replace(/["\s]/g, '');
    expect(strip(JSON.stringify(schema.default))).toBe(strip(row.rawDefault));
  });
});

/** @covers REQ-CMD-001 */
describe('UT-CMD-001 — everything is a command', () => {
  it('rejects a menu entry referencing a command that is not contributed', () => {
    const problems = checkCommandSurface({
      manifest: { contributes: { commands: [], menus: { 'scm/title': [{ command: 'gongjubao.push' }] } } },
    });
    expect(problems.some(([r, m]) => r === 'REQ-CMD-001' && m.includes('gongjubao.push'))).toBe(true);
  });

  it('rejects a contributed command that is never registered in source', () => {
    const problems = checkCommandSurface({
      manifest: { contributes: { commands: [{ command: 'gongjubao.push', title: 'Push', category: 'Git' }] } },
      registered: [],
    });
    expect(problems.some(([r, m]) => r === 'REQ-CMD-001' && m.includes('never registered'))).toBe(true);
  });

  // A Branches or Worktrees row's command is registered through `registerRowCommand`, which hands it the
  // row; it is registered all the same.
  it('reads a command registered for a page\'s rows as registered', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ut-cmd-001-'));
    const file = join(dir, 'a.ts');
    writeFileSync(file, "registerRowCommand('gongjubao.a', () => 1);\nvscode.commands.registerCommand('gongjubao.b', () => 2);\n");
    expect(registeredCommandIds([file])).toEqual(['gongjubao.a', 'gongjubao.b']);
  });

  it('rejects a registered command that is not contributed, so the palette cannot reach it', () => {
    const problems = checkCommandSurface({
      manifest: { contributes: { commands: [] } },
      registered: ['gongjubao.push'],
    });
    expect(problems.some(([r, m]) => r === 'REQ-CMD-001' && m.includes('not contributed'))).toBe(true);
  });

  it('rejects a command outside the namespace', () => {
    const problems = checkCommandSurface({
      manifest: { contributes: { commands: [{ command: 'git.push', title: 'Push', category: 'Git' }] } },
      registered: ['git.push'],
    });
    expect(problems.some(([r, m]) => r === 'REQ-CMD-001' && m.includes('namespace'))).toBe(true);
  });

  it('accepts a command that is contributed, registered, namespaced and in a menu', () => {
    const problems = checkCommandSurface({
      manifest: {
        contributes: {
          commands: [{ command: 'gongjubao.push', title: 'Push', category: 'Git' }],
          menus: {
            'scm/title': [{ command: 'gongjubao.push', when: 'gongjubao.hasRepository' }],
            commandPalette: [{ command: 'gongjubao.push', when: 'gongjubao.hasRepository' }],
          },
        },
      },
      registered: ['gongjubao.push'],
      contextKeys,
    });
    expect(problems).toEqual([]);
  });
});

/** @covers REQ-CMD-002 */
describe('UT-CMD-002 — palette hygiene', () => {
  it('rejects a command with no category', () => {
    const problems = checkCommandSurface({
      manifest: { contributes: { commands: [{ command: 'gongjubao.push', title: 'Push' }] } },
      registered: ['gongjubao.push'],
    });
    expect(problems.some(([r, m]) => r === 'REQ-CMD-002' && m.includes('category'))).toBe(true);
  });

  it('hides showThreeWay from the palette: it does nothing without the path its callers pass', () => {
    expect(manifest.contributes.menus.commandPalette).toContainEqual({ command: 'gongjubao.showThreeWay', when: 'false' });
  });

  it('rejects a context-menu command with no commandPalette when clause', () => {
    const problems = checkCommandSurface({
      manifest: {
        contributes: {
          commands: [{ command: 'gongjubao.push', title: 'Push', category: 'Git' }],
          menus: { 'scm/title': [{ command: 'gongjubao.push' }] },
        },
      },
      registered: ['gongjubao.push'],
    });
    expect(problems.some(([r, m]) => r === 'REQ-CMD-002' && m.includes('commandPalette'))).toBe(true);
  });
});

/** @covers REQ-CMD-003 */
describe('UT-CMD-003 — context keys', () => {
  it('rejects a `when` clause naming a key the extension never sets', () => {
    const problems = checkCommandSurface({
      manifest: {
        contributes: {
          commands: [{ command: 'gongjubao.push', title: 'Push', category: 'Git' }],
          menus: {
            'scm/title': [{ command: 'gongjubao.push', when: 'gongjubao.isDefinitelyReal' }],
            commandPalette: [{ command: 'gongjubao.push', when: 'gongjubao.isDefinitelyReal' }],
          },
        },
      },
      registered: ['gongjubao.push'],
      contextKeys,
    });
    expect(problems.some(([r, m]) => r === 'REQ-CMD-003' && m.includes('isDefinitelyReal'))).toBe(true);
  });

  it('checks keybinding and view `when` clauses too', () => {
    const problems = checkCommandSurface({
      manifest: { contributes: { keybindings: [{ command: 'x', key: 'ctrl+k', when: 'gongjubao.nope' }] } },
      contextKeys,
    });
    expect(problems.some(([r, m]) => r === 'REQ-CMD-003' && m.includes('gongjubao.nope'))).toBe(true);
  });

  it('accepts every key the extension actually publishes', () => {
    const menus = { commandPalette: contextKeys.map((key) => ({ command: 'gongjubao.x', when: key })) };
    const problems = checkCommandSurface({
      manifest: { contributes: { commands: [{ command: 'gongjubao.x', title: 'X', category: 'Git' }], menus } },
      registered: ['gongjubao.x'],
      contextKeys,
    });
    expect(rulesOf(problems)).not.toContain('REQ-CMD-003');
  });

  it('publishes every key REQ-CMD-003 requires', () => {
    // "at least" — extras are allowed, so this asserts containment, not equality.
    expect(contextKeys).toEqual(
      expect.arrayContaining([
        'gongjubao.hasRepository',
        'gongjubao.repositoryCount',
        'gongjubao.operationInProgress',
        'gongjubao.branchProtected',
        'gongjubao.logSelectionSize',
        'gongjubao.hasConflicts',
      ]),
    );
  });

  it('scrapes the same key list the module actually exports', () => {
    // As with `GIT_OWNED_SETTINGS` above: the gate reads this out of the source because
    // plain node cannot import a `.ts` file, so everything else here is testing the
    // scraper. This test can import the module, and pins the two together.
    expect(contextKeys).toEqual([...CONTEXT_KEYS]);
  });
});


/**
 * @covers REQ-SET-010
 *
 * The catalogue is **read out of the specification** by `parseSettingCatalogue`, not
 * transcribed here: REQ-SET-010's acceptance is "a test compares the manifest against this
 * table", and a copy of the table in a test file is a second source of truth that agrees
 * with the first until nobody is looking.
 *
 * The key-set comparison is in `checkSettings`. What this adds is the
 * rest of the sentence — "with the stated type, default and effect" — because a setting
 * that exists under the right name with the wrong default is the failure a user meets, and
 * the one no name comparison can see.
 */
describe('UT-SET-010 — every row is implemented with the type and default it states', () => {
  it('reads a user\'s old keys for a merged setting while the new one is unset', () => {
    const old = (values) => (key) => values[key];
    // Each surface keeps its own old switch.
    expect(preferCommitDate('log.preferCommitDate')(old({ 'log.preferCommitDate': true }))).toBe(true);
    expect(preferCommitDate('blame.useCommitterTime')(old({ 'log.preferCommitDate': true }))).toBe(undefined);
    expect(preferCommitDate('blame.useCommitterTime')(old({ 'blame.useCommitterTime': false }))).toBe(false);
    // Across files includes within the file.
    expect(blameDetectMoves(old({ 'blame.detectMovementsWithinFile': true, 'blame.detectMovementsAcrossFiles': true }))).toBe('acrossFiles');
    expect(blameDetectMoves(old({ 'blame.detectMovementsWithinFile': true }))).toBe('withinFile');
    expect(blameDetectMoves(old({ 'blame.detectMovementsWithinFile': false }))).toBe(undefined);
    // Current line only takes precedence over the presentation.
    expect(blamePresentation(old({ 'blame.currentLine': true }))).toBe('currentLine');
    expect(blamePresentation(old({ 'blame.currentLine': false }))).toBe(undefined);
    // The four combinations as shouldReviewPush applied them ("only for protected" takes precedence).
    const push = (always, only) => pushDialog(old({ 'showPushDialogForCommitAndPush': always, 'showPushDialogOnlyForProtected': only }));
    expect(push(true, false)).toBe(undefined); // always, the default
    expect(push(undefined, undefined)).toBe(undefined);
    expect(push(true, true)).toBe('protectedOnly');
    expect(push(false, true)).toBe('protectedOnly');
    expect(push(undefined, true)).toBe('protectedOnly');
    expect(push(false, false)).toBe('never');
    expect(push(false, undefined)).toBe('never');
    // The old keys are gone from the manifest, the new ones declared.
    const declared = settingProperties(manifest);
    for (const key of ['log.preferCommitDate', 'blame.useCommitterTime']) expect(declared[`gongjubao.${key}`], key).toBeUndefined();
    expect(declared['gongjubao.preferCommitDate']?.default).toBe(false);
  });

  it('reads a catalogue with the rows §19.2 actually has', () => {
    // The control for everything below: a parser returning nothing would report a manifest
    // in perfect agreement with an empty catalogue.
    expect(catalogue.length).toBeGreaterThan(60);
    expect(catalogue.map((row) => row.key)).toContain('git.path');
    // The keymap profile is withdrawn with its row (REQ-CMD-030).
    expect(catalogue.map((row) => row.key).filter((key) => key.startsWith('keymap.'))).toEqual([]);
    // And no longer `telemetry.enabled`: that row was removed from §19.2 and from the
    // manifest together, because there is no telemetry and a switch for a feature that does
    // not exist implies a choice the user does not have. Asserted here as well as in
    // `UT-TEL-003`, since this is the test that reads the specification's own copy.
    expect(catalogue.map((row) => row.key)).not.toContain('telemetry.enabled');
  });

  it('reads the row that declares two settings at once', () => {
    // `externalTools.diff` / `.merge` — one row for a pair that differ only in their last
    // segment, written that way because two rows would otherwise be identical.
    const keys = catalogue.map((row) => row.key);
    expect(keys).toContain('externalTools.diff');
    expect(keys).toContain('externalTools.merge');
  });

  it('translates the reader-facing spellings into schema', () => {
    // §19.2 is written to be read, not parsed, so the type column uses the spellings a
    // reader wants. Each is asserted rather than assumed, because getting one wrong makes
    // the whole comparison report mismatches that are not there.
    expect(catalogueType('boolean')).toEqual({ type: 'boolean' });
    expect(catalogueType('string[]')).toEqual({ type: 'array' });
    expect(catalogueType('object[]')).toEqual({ type: 'array' });
    expect(catalogueType('number / null')).toEqual({ type: ['number', 'null'] });
    expect(catalogueType('merge | rebase | branchDefault'))
      .toEqual({ type: 'string', enum: ['merge', 'rebase', 'branchDefault'] });
  });

  it('tells "no default stated" apart from "a default of null"', () => {
    // `—` means the row declines to say. Guessing `null` there would report a mismatch
    // against a manifest that is not wrong, which is how a check earns a `// skip`.
    expect(catalogueDefault('—')).toEqual({ stated: false });
    expect(catalogueDefault('')).toEqual({ stated: false });
    expect(catalogueDefault('null')).toEqual({ stated: true, value: null });
    expect(catalogueDefault('false')).toEqual({ stated: true, value: false });
    expect(catalogueDefault('1200')).toEqual({ stated: true, value: 1200 });
    expect(catalogueDefault('branchDefault')).toEqual({ stated: true, value: 'branchDefault' });
    expect(catalogueDefault('["main","master","release/*"]'))
      .toEqual({ stated: true, value: ['main', 'master', 'release/*'] });
  });

  it('agrees with the manifest, row by row', () => {
    const problems = checkSettings({ manifest, catalogue })
      .filter(([rule]) => rule === 'REQ-SET-010' || rule === 'catalogue');
    expect(problems).toEqual([]);
  });

  it('reports each of the three ways a row can be wrong', () => {
    // Watched failing, in all three directions at once, against a manifest built to be
    // wrong. Without this the empty list above says only that the comparison ran.
    const wrong = {
      contributes: {
        configuration: {
          properties: {
            'gongjubao.warnAboutCrlf': {
              type: 'string', default: true, scope: 'window', markdownDescription: 'x',
            },
            'gongjubao.updateMethod': {
              type: 'string', enum: ['merge', 'rebase'], default: 'branchDefault',
              scope: 'window', markdownDescription: 'x',
            },
            'gongjubao.useSafeForcePush': {
              type: 'boolean', default: false, scope: 'window', markdownDescription: 'x',
            },
          },
        },
      },
    };
    const rows = catalogue.filter((row) =>
      ['warnAboutCrlf', 'updateMethod', 'useSafeForcePush'].includes(row.key));
    const reported = checkSettings({ manifest: wrong, catalogue: rows })
      .filter(([rule]) => rule === 'REQ-SET-010')
      .map(([, message]) => message);

    // Matched without regard to order: the order is §19.2's, and a row moving in the
    // specification is not a defect in this check.
    expect(reported).toHaveLength(3);
    const matches = (pattern) => reported.some((message) => pattern.test(message));
    expect(matches(/warnAboutCrlf is "string" in the manifest and "boolean"/),
      `wrong type not reported: ${reported.join(' | ')}`).toBe(true);
    expect(matches(/updateMethod allows \["merge","rebase"\]/),
      `wrong enum not reported: ${reported.join(' | ')}`).toBe(true);
    expect(matches(/useSafeForcePush defaults to false and §19\.2 states true/),
      `wrong default not reported: ${reported.join(' | ')}`).toBe(true);
  });
});

/**
 * @covers REQ-CMT-026
 *
 * The staging entries say what they stage. A reporter who uses the reference implementation daily read
 * *Add to Index* and *Remove from Index* and asked what they do.
 */
describe('UT-CMT-026 — the staging entries name the effect', () => {
  const nls = JSON.parse(readFileSync(join(ROOT, 'package.nls.json'), 'utf8'));

  it('reads Stage and Unstage, which is what the sections are called', () => {
    // One vocabulary rather than two: the sections are **Staged** and **Unstaged**
    // (REQ-CMT-021), and these are the actions that move files between them.
    expect(nls['command.gongjubao.stage.title']).toBe('Stage');
    expect(nls['command.gongjubao.unstage.title']).toBe('Unstage');
  });

  it('leaves no contributed title offering "Index" as its only word', () => {
    // *index* is git's word and REQ-A11Y-022 keeps it out of translation, so it may still
    // appear in a tooltip or the console. What it may not do is be the whole of a menu entry.
    const titles = manifest.contributes.commands
      .map((command) => nls[command.title.replace(/%/g, '')] ?? command.title)
      .filter((title) => /\bIndex\b/.test(title));
    // `Resume Indexing` and `Show Repositories with Disabled Indexing` are the commit index,
    // a different thing, and both name what they do.
    expect(titles.filter((title) => /^(Add to|Remove from) Index$/.test(title))).toEqual([]);
  });
});

/**
 * UT-SET-013 — the settings in groups by area.
 *
 * @covers REQ-SET-013
 *
 * Many settings in one flat list are hard to find. VS Code has **no collapsible advanced section**; what
 * `contributes.configuration` accepts is an array of groups with titles and an order, which
 * the Settings editor renders as separate entries in its table of contents. That is the whole
 * of what the platform offers, and it is what this asks for.
 */
describe('UT-SET-013 — settings in groups by area', () => {
  const groups = manifest.contributes.configuration;
  const nls = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.nls.json'), 'utf8'));

  it('declares one group per area, in order, each titled', () => {
    expect(Array.isArray(groups)).toBe(true);
    expect(groups.map((group) => group.order)).toEqual(groups.map((_, index) => index + 1));
    // Localised, like every other user-visible string in the manifest (REQ-A11Y-021).
    for (const group of groups) expect(group.title).toMatch(/^%.+%$/);
    // The Settings editor's table of contents lists areas, not "common" and "advanced".
    // Changing the list is a deliberate edit here, not a drift.
    expect(groups.map((group) => nls[group.title.slice(1, -1)])).toEqual([
      'Review', 'Repositories', 'Commit', 'Push and Update', 'Fetch', 'Branches',
      // `openOnRemote.*` out of Log into a group of its own.
      'Log', 'History', 'Open on Remote', 'Blame', 'Diff', 'Merge', 'External Tools',
    ]);
  });

  it('keeps every setting exactly once across the groups', () => {
    // **The contract the split must not break.** REQ-SET-010's §19.2 catalogue is checked
    // against the merged view, so a setting lost in the move would be a gate failure — but a
    // setting *duplicated* would silently take whichever declaration VS Code read last.
    const declared = groups.flatMap((group) => Object.keys(group.properties));
    expect(declared.length).toBe(new Set(declared).size);
    expect(new Set(declared)).toEqual(new Set(Object.keys(settingProperties(manifest))));
  });

  it('puts each setting in its area', () => {
    const area = (title) => Object.keys(groups.find((group) => nls[group.title.slice(1, -1)] === title).properties);
    expect(area('Log')).toContain('gongjubao.log.initialPageSize');
    expect(area('Log')).toContain('gongjubao.log.indexing.maxCommits');
    expect(area('Blame')).toContain('gongjubao.blame.colorMode');
    expect(area('Repositories')).toContain('gongjubao.repositories.maxDirectories');
    expect(area('Push and Update')).toContain('gongjubao.useSafeForcePush');
    for (const group of groups) {
      const title = nls[group.title.slice(1, -1)];
      for (const prefix of ['log.', 'blame.', 'diff.', 'merge.', 'history.', 'externalTools.', 'openOnRemote.']) {
        const owner = { 'log.': 'Log', 'blame.': 'Blame', 'diff.': 'Diff', 'merge.': 'Merge', 'history.': 'History', 'externalTools.': 'External Tools', 'openOnRemote.': 'Open on Remote' }[prefix];
        for (const key of Object.keys(group.properties)) {
          if (key.startsWith(`gongjubao.${prefix}`)) expect(`${key} in ${title}`).toBe(`${key} in ${owner}`);
        }
      }
    }
  });
});

/** @covers REQ-SET-002 */
describe('UT-SET-002 — a repository cannot choose a URL or switch a tool on while untrusted', () => {
  // `openOnRemote.template` and `log.issueUrl` are resource-scoped, so a
  // repository's own `.vscode/settings.json` could point a click at a host of its choosing;
  // `log.hostVerification` is window-scoped (and `externalTools.enabled` was, until), which workspace
  // settings set too. `restricted: true` is VS Code's way of ignoring a workspace value of
  // a setting until the folder is trusted — defence in depth beside the `isTrusted` gates.
  const properties = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'package.json'), 'utf8'))
    .contributes.configuration.flatMap((section) => Object.entries(section.properties ?? {}));
  const restricted = new Map(properties.map(([key, value]) => [key, value.restricted === true]));

  it.each([
    'gongjubao.openOnRemote.template',
    'gongjubao.log.issueUrl',
    // webharden: a repository's own pattern is compiled and run on every commit message; a
    // pattern like `(a+)+$` blocked the extension host for 13.6 s on 28 characters.
    'gongjubao.log.issuePattern',
    'gongjubao.log.hostVerification',
  ])('%s is restricted while the workspace is untrusted', (key) => {
    expect(restricted.has(key), `${key} is declared`).toBe(true);
    expect(restricted.get(key)).toBe(true);
  });

  it('has no externalTools.enabled: a configured tool, machine-scoped, is offered', () => {
    expect(restricted.has('gongjubao.externalTools.enabled')).toBe(false);
    for (const kind of ['diff', 'merge']) {
      expect(properties.find(([key]) => key === `gongjubao.externalTools.${kind}`)?.[1].scope, kind).toBe('machine');
    }
  });
});
