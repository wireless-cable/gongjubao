/**
 * Manifest conformance — the settings contract and the command surface.
 *
 * REQ-SET-001, 002, 003, 004, 012 and REQ-CMD-001, 002, 003, 010, 011, 013.
 *
 * The context-key names and the git-owned setting names are read out of their TypeScript
 * modules rather than copied here, so there is one definition of each and no second copy
 * to drift.
 */

import ts from 'typescript';
import { readFileSync } from 'node:fs';

import { PROPOSED_MENU_IDS } from './variant.mjs';

/** Packages whose whole job is emitting XML (REQ-SET-004). */
const XML_SERIALISERS = [
  'xml2js', 'xmlbuilder', 'xmlbuilder2', 'fast-xml-parser', 'xmldom', '@xmldom/xmldom',
  'libxmljs', 'libxmljs2', 'jstoxml', 'json2xml', 'xml-js', 'easyxml', 'xmlwriter',
  'object-to-xml', 'js2xmlparser',
];

const parse = (file) =>
  ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.ES2022, true);

/**
 * The names REQ-SET-012 forbids an extension setting from taking, from the git-owned
 * keys: the dotted key and its leaf, so `commit.gpgsign` bars both `commit.gpgsign` and
 * `gpgsign`.
 *
 * One spelling, because there were three — the gate, and two places in its own test —
 * and a rule the test expands differently from the gate is a rule the test cannot prove.
 */
export function shadowedNames(gitOwned) {
  return gitOwned.flatMap((key) => [key, key.split('.').at(-1)]);
}

/** String literals of an exported `const NAME = [...]` array. */
export function readStringArray(file, name) {
  const source = parse(file);
  let values = null;
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === name &&
      node.initializer
    ) {
      let init = node.initializer;
      // Unwrap `[...] as const` / `satisfies …`.
      while (ts.isAsExpression(init) || ts.isSatisfiesExpression(init)) init = init.expression;
      if (ts.isArrayLiteralExpression(init)) {
        values = init.elements.filter(ts.isStringLiteralLike).map((e) => e.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(source, visit);
  if (values === null) throw new Error(`${name} not found as a string array in ${file}`);
  return values;
}

/** Command ids passed to `registerCommand` / `registerTextEditorCommand`, `registerRowCommand`, `registerMenuCommand` and `registerPageCommand`. */
export function registeredCommandIds(files) {
  const ids = [];
  for (const file of files) {
    const source = parse(file);
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(source);
        if (/(^|\.)register(TextEditor|Row|Menu|Page)?Command$/.test(callee)) {
          const [first] = node.arguments;
          if (first && ts.isStringLiteralLike(first)) ids.push(first.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(source, visit);
  }
  return ids;
}

/**
 * Every string `src/` spells out, and the fixed head of every template: a setting nothing names
 * this way is a setting nothing reads.
 */
export function sourceStrings(files) {
  const strings = new Set();
  const prefixes = new Set();
  for (const file of files) {
    const source = parse(file);
    const visit = (node) => {
      if (ts.isStringLiteralLike(node)) strings.add(node.text);
      // A template counts only as the key of a read: `gongjubao.${…}` builds command ids,
      // and as a prefix it would cover every setting there is.
      if (ts.isCallExpression(node) && /(^|\.)(read|get)$/.test(node.expression.getText(source))) {
        const [first] = node.arguments;
        if (first && ts.isTemplateExpression(first) && first.head.text) prefixes.add(first.head.text);
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(source, visit);
  }
  return { strings, prefixes };
}

/** Declared settings no string or template head in `src/` names. */
export function unreadSettings(manifest, { strings, prefixes }) {
  return Object.keys(settingProperties(manifest)).filter((key) => {
    const short = key.replace(/^gongjubao\./, '');
    if (strings.has(key) || strings.has(short)) return false;
    return ![...prefixes].some((prefix) => short.startsWith(prefix) || key.startsWith(prefix));
  });
}

/** Setting keys read through the settings accessor, e.g. `read<boolean>('blame.showHash')` or `readMigrated('blame.presentation', …)`. */
export function readSettingKeys(files) {
  const keys = [];
  for (const file of files) {
    const source = parse(file);
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(source);
        if (/(^|\.)read(Migrated)?$/.test(callee)) {
          const [first] = node.arguments;
          if (first && ts.isStringLiteralLike(first)) keys.push(first.text);
        }
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(source, visit);
  }
  return keys;
}

/**
 * The setting keys `src/` reads with no scope: `read(key)` and `readMigrated(key, legacy)`
 * with a literal key and no scope argument, and `protectedBranchPatterns()` with none (it reads `protectedBranches`).
 * A read whose key is not a literal is not seen; `ask` in `src/commit/execute.ts` is the one there is.
 */
export function unscopedSettingReads(files) {
  const keys = [];
  // Parsing is the cost (UT-SET-002 timed out twice under the full check's load): only a file that imports the
  // settings module can call its readers, so every other file is skipped, and no parent links are built.
  const imports = /from '(\.\/|(\.\.\/)+)settings'/;
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    if (!imports.test(text)) continue;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, false);
    const visit = (node) => {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(source);
        const [first] = node.arguments;
        if (/(^|\.)read$/.test(callee) && node.arguments.length < 2 && first && ts.isStringLiteralLike(first)) keys.push(first.text);
        if (/(^|\.)readMigrated$/.test(callee) && node.arguments.length < 3 && first && ts.isStringLiteralLike(first)) keys.push(first.text);
        if (/(^|\.)protectedBranchPatterns$/.test(callee) && node.arguments.length === 0) keys.push('protectedBranches');
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(source, visit);
  }
  return keys;
}

const hasRefAnywhere = (value) => {
  if (Array.isArray(value)) return value.some(hasRefAnywhere);
  if (value && typeof value === 'object') {
    if (Object.hasOwn(value, '$ref') || Object.hasOwn(value, 'definitions')) return true;
    return Object.values(value).some(hasRefAnywhere);
  }
  return false;
};

/**
 * @param {{manifest: object, catalogue?: Array<{key,type,rawDefault}>, readKeys?: string[],
 *          gitOwned?: string[]}} input
 */
/**
 * The JSON-schema type §19.2's `Type` column describes (REQ-SET-010).
 *
 * The catalogue is written for a reader, so the spellings are the ones a reader wants:
 * `string[]` and `object[]` are both `array` in schema terms, `a | b | c` is a string with
 * an enum, and `x / null` is the nullable form VS Code spells as a two-element array.
 */
export function catalogueType(text) {
  if (text.includes('|')) {
    return { type: 'string', enum: text.split('|').map((part) => part.trim()).filter(Boolean) };
  }
  if (text.endsWith('[]') || text === 'array') return { type: 'array' };
  if (text === 'object') return { type: 'object' }; // OpenOnRemote.hosts, the first object setting
  const nullable = /^(\w+)\s*\/\s*null$/.exec(text);
  if (nullable) return { type: [nullable[1], 'null'] };
  return { type: text };
}

/**
 * The value §19.2's `Default` column describes (REQ-SET-010).
 *
 * `{ stated: false }` for `—` and for an empty cell, which is a different thing from a
 * default of `null` — the row declines to say, and a checker that guessed `null` would
 * report a mismatch against a manifest that is not wrong.
 */
export function catalogueDefault(text) {
  const trimmed = text.trim();
  if (trimmed === '' || trimmed === '—') return { stated: false };
  try {
    return { stated: true, value: JSON.parse(trimmed) };
  } catch {
    // A bare word — an enum member, written unquoted because the cell is prose.
    return { stated: true, value: trimmed };
  }
}

/**
 * Every declared setting, whichever shape `contributes.configuration` is in (REQ-SET-013).
 *
 * VS Code accepts a single object **or an array of groups**, each with its own `title` and
 * `order`, and renders the array as separate entries in the Settings editor's table of
 * contents. That array is the only grouping the platform offers — there is no collapsible
 * "advanced" section — so it is what a request for one gets.
 *
 * Nine places read `contributes.configuration.properties` directly and every one of them
 * would have gone quietly blind the moment the shape changed: a check that finds no settings
 * reports no problems. They all come here instead.
 */
export function settingProperties(manifest) {
  const configuration = manifest?.contributes?.configuration ?? {};
  const groups = Array.isArray(configuration) ? configuration : [configuration];
  return Object.assign({}, ...groups.map((group) => group?.properties ?? {}));
}

export function checkSettings({ manifest, catalogue = [], readKeys = [], gitOwned = [], unscopedKeys = [] }) {
  const problems = [];
  const properties = settingProperties(manifest);
  const declared = Object.keys(properties);
  const bare = (k) => k.replace(/^gongjubao\./, '');

  // --- REQ-SET-001: declared with a type, a default, a description and a scope --------
  for (const [key, schema] of Object.entries(properties)) {
    if (!schema.type && !schema.enum) problems.push(['REQ-SET-001', `${key} declares no type`]);
    if (!Object.hasOwn(schema, 'default')) problems.push(['REQ-SET-001', `${key} declares no default`]);
    if (!schema.markdownDescription) problems.push(['REQ-SET-001', `${key} has no markdownDescription`]);
    if (!schema.scope) problems.push(['REQ-SET-001', `${key} declares no scope`]);
  }
  // …and nothing is read that is not declared.
  for (const key of readKeys) {
    if (!declared.includes(`gongjubao.${key}`)) {
      problems.push(['REQ-SET-001', `"${key}" is read but not declared in contributes.configuration`]);
    }
  }

  // --- REQ-SET-002: the git executable path is machine-scoped ------------------------
  const gitPath = properties['gongjubao.git.path'];
  if (!gitPath) problems.push(['REQ-SET-002', 'gongjubao.git.path is not declared']);
  else if (gitPath.scope !== 'machine') {
    problems.push(['REQ-SET-002', `gongjubao.git.path is "${gitPath.scope}"-scoped; it must be machine-scoped so it is never synced or committed into a workspace file`]);
  }

  // …and a resource-scoped setting is read with the folder it applies to.
  for (const key of new Set(unscopedKeys)) {
    if (properties[`gongjubao.${key}`]?.scope === 'resource') {
      problems.push(['REQ-SET-002', `${key} is resource-scoped but read without a scope, so a folder's value is never used: pass the repository's folder, or declare it window-scoped`]);
    }
  }

  // --- REQ-SET-003: schemas are fully inlined ---------------------------------------
  if (hasRefAnywhere(manifest.contributes?.configuration ?? {})) {
    problems.push(['REQ-SET-003', 'contributes.configuration uses $ref or definitions, which VS Code does not resolve']);
  }

  // --- REQ-SET-004: no XML serialiser in the runtime dependency tree ----------------
  for (const name of Object.keys(manifest.dependencies ?? {})) {
    if (XML_SERIALISERS.includes(name)) {
      problems.push(['REQ-SET-004', `"${name}" is an XML serialiser in runtime dependencies; nothing this extension writes may be XML`]);
    }
  }

  // --- REQ-SET-012: do not shadow a setting git owns --------------------------------
  for (const key of declared) {
    if (gitOwned.includes(bare(key))) {
      problems.push(['REQ-SET-012', `${key} shadows the git-owned setting "${bare(key)}"; read the effective git value instead`]);
    }
  }

  // --- §19.2: the declared set matches the catalogue --------------------------------
  const catalogueKeys = catalogue.map((r) => r.key);
  for (const row of catalogue) {
    if (!declared.includes(`gongjubao.${row.key}`)) {
      problems.push(['catalogue', `${row.key} is in the specification's catalogue but not declared`]);
    }
  }
  if (catalogue.length) {
    for (const key of declared) {
      if (!catalogueKeys.includes(bare(key))) {
        problems.push(['catalogue', `${key} is declared but is not in the specification's catalogue`]);
      }
    }
  }

  // --- REQ-SET-010: the stated *type*, *enum* and *default*, not only the name ---------
  //
  // The block above compares the two key sets, and that is the half of REQ-SET-010 that
  // is easy: it catches a setting that was never added and one that was added without a
  // row. What it cannot catch is a setting that exists under the right
  // name with the wrong shape — a boolean the catalogue calls an enum, a default of `true`
  // where the specification says `false` — which is the failure a user actually meets,
  // because it changes what the extension does on a fresh install.
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const row of catalogue) {
    const schema = properties[`gongjubao.${row.key}`];
    if (!schema) continue; // already reported above; one problem per defect.
    const expected = catalogueType(row.type);
    if (!same(schema.type, expected.type)) {
      problems.push(['REQ-SET-010',
        `${row.key} is ${JSON.stringify(schema.type)} in the manifest and "${row.type}" in §19.2`]);
    }
    if (expected.enum && !same(schema.enum, expected.enum)) {
      problems.push(['REQ-SET-010',
        `${row.key} allows ${JSON.stringify(schema.enum)} and §19.2 states ${JSON.stringify(expected.enum)}`]);
    }
    const stated = catalogueDefault(row.rawDefault);
    if (stated.stated && !same(schema.default, stated.value)) {
      problems.push(['REQ-SET-010',
        `${row.key} defaults to ${JSON.stringify(schema.default)} and §19.2 states ${JSON.stringify(stated.value)}`]);
    }
  }

  return problems;
}

const NAMESPACE = 'gongjubao.';

/**
 * @param {{manifest: object, registered?: string[], contextKeys?: string[]}} input
 */
export function checkCommandSurface({ manifest, registered = [], contextKeys = [] }) {
  const problems = [];
  const contributes = manifest.contributes ?? {};
  const commands = contributes.commands ?? [];
  const menus = contributes.menus ?? {};
  const declaredIds = commands.map((c) => c.command);

  // --- REQ-CMD-001: everything is a command, under one namespace --------------------
  for (const command of commands) {
    if (!command.command?.startsWith(NAMESPACE)) {
      problems.push(['REQ-CMD-001', `command "${command.command}" is outside the "${NAMESPACE}" namespace`]);
    }
    if (!registered.includes(command.command)) {
      problems.push(['REQ-CMD-001', `command "${command.command}" is contributed but never registered in source`]);
    }
  }
  for (const id of registered) {
    if (id.startsWith(NAMESPACE) && !declaredIds.includes(id)) {
      problems.push(['REQ-CMD-001', `command "${id}" is registered but not contributed, so it is unreachable from the palette`]);
    }
  }
  for (const [location, items] of Object.entries(menus)) {
    for (const item of items) {
      if (!item.command) continue;
      if (!declaredIds.includes(item.command)) {
        problems.push(['REQ-CMD-001', `menu "${location}" references "${item.command}", which is not a contributed command`]);
      }
    }
  }

  // --- REQ-CMD-002: palette hygiene -------------------------------------------------
  const palette = menus.commandPalette ?? [];
  const paletteWhen = new Map(palette.map((p) => [p.command, p.when]));
  const contextual = new Set(
    Object.entries(menus)
      .filter(([location]) => location !== 'commandPalette')
      .flatMap(([, items]) => items.map((i) => i.command))
      .filter(Boolean),
  );
  for (const command of commands) {
    if (!command.category) {
      problems.push(['REQ-CMD-002', `command "${command.command}" has no category prefix`]);
    }
    if (contextual.has(command.command) && !paletteWhen.get(command.command)) {
      problems.push(['REQ-CMD-002', `command "${command.command}" appears in a context menu but has no commandPalette "when" clause, so it is listed with no repository open`]);
    }
  }

  // --- REQ-CMD-003: every `when` references a key the extension sets ----------------
  //
  // A `when` clause also names things that are not context keys: `view == gongjubao.x`
  // compares against a declared view id, and `viewItem == file` against a contextValue.
  // Those share the extension's namespace without being keys it sets, so they are removed
  // before the scan rather than reported as missing keys.
  const viewIds = new Set(
    Object.values(contributes.views ?? {}).flat().map((view) => view.id),
  );
  //
  // `config.<setting>` is removed too, and for a different reason: it is VS Code's own
  // built-in for reading a *setting* in a `when` clause, resolved by the platform from the
  // manifest's `configuration` block. The extension neither sets nor should set it, so
  // reporting it as a missing context key is a false positive — which is what this check
  // did when the keymap profile arrived, on all five of its bindings.
  // `activeWebviewPanelId == 'gongjubao.sideBySideDiff'` compares against a webview panel's view
  // type (REQ-DIF-055's keys), which is a name the extension gives a panel, not a context key; so does
  // `webviewId` in a `webview/context` entry (the diff panel's right-click menu).
  const stripComparisons = (clause) =>
    clause
      .replace(/\bconfig\.[A-Za-z0-9_.]+/g, '')
      .replace(/\b(?:view|viewItem|resourceScheme|editorLangId|activeWebviewPanelId|webviewId)\s*(?:==|!=)\s*'?[A-Za-z0-9_.:-]+'?/g, '');

  const whens = [
    ...Object.values(menus).flatMap((items) => items.map((i) => i.when)),
    ...(contributes.keybindings ?? []).map((k) => k.when),
    ...(contributes.views ? Object.values(contributes.views).flat().map((v) => v.when) : []),
  ].filter(Boolean);

  for (const when of whens) {
    for (const [, key] of stripComparisons(when).matchAll(/\b(gongjubao\.[A-Za-z0-9_.]+)/g)) {
      if (contextKeys.includes(key) || viewIds.has(key)) continue;
      problems.push(['REQ-CMD-003', `"when" clause references "${key}", which the extension never sets`]);
    }
  }

  return problems;
}

/**
 * The menu ids REQ-CMD-011 names, and nothing else.
 *
 * An allow-list rather than a free-for-all: a typo in a menu id is silently ignored by
 * VS Code — the contribution simply never appears — which is the failure mode this
 * catches. Anything genuinely new belongs in the requirement first.
 */
export const ALLOWED_MENU_IDS = [
  'editor/context',
  'editor/title',
  'editor/lineNumber/context',
  'explorer/context',
  'scm/title',
  'scm/resourceState/context',
  'view/title',
  'view/item/context',
  'commandPalette',
  // REQ-CMD-013, added after REQ-CMD-011's list was written: the inline change widget is
  // reached through this id and nowhere else, so REQ-EDT-007 cannot be built without it.
  'scm/change/title',
  // REQ-CMT-090: the Changes page's right-click menu, VS Code's own over each row's
  // `data-vscode-context`, with the entries `view/item/context` gave the tree.
  'webview/context',
];

/**
 * REQ-CMD-010 and REQ-CMD-011 — the shape of the menu contributions.
 *
 * The two diff-gutter toolbars are illegal everywhere: the generated proposed-API manifest
 * (REQ-CMD-014) that allowed them is retired (REQ-DIF-076).
 *
 * @param {{manifest: object}} input
 */
export function checkMenuContributions({ manifest }) {
  const permitted = ALLOWED_MENU_IDS;
  const problems = [];
  const contributes = manifest.contributes ?? {};
  const menus = contributes.menus ?? {};
  const submenus = contributes.submenus ?? [];
  const declaredSubmenus = new Set(submenus.map((s) => s.id));
  const referencedSubmenus = new Set();
  const commands = new Map((contributes.commands ?? []).map((command) => [command.command, command]));

  for (const submenu of submenus) {
    if (!submenu.id?.startsWith(NAMESPACE)) {
      problems.push(['REQ-CMD-010', `submenu "${submenu.id}" is outside the "${NAMESPACE}" namespace`]);
    }
    if (!submenu.label) problems.push(['REQ-CMD-010', `submenu "${submenu.id}" has no label`]);
  }

  for (const [location, items] of Object.entries(menus)) {
    // --- REQ-CMD-011: the id is one the requirement names, or one we declared --------
    if (!permitted.includes(location) && !declaredSubmenus.has(location)) {
      problems.push(['REQ-CMD-011', `menu "${location}" is neither a menu id REQ-CMD-011 names nor a declared submenu`]);
    }
    // Named as what it is, not only as an unknown id: a proposed menu id packages an extension
    // whose menu VS Code drops with an error the user sees and cannot act on.
    if (PROPOSED_MENU_IDS.includes(location)) {
      problems.push(['REQ-PKG-028', `menu "${location}" is a proposed id; this extension uses no proposed API`]);
    }

    for (const item of items) {
      const subject = item.command ?? `submenu ${item.submenu}`;

      if (item.submenu) {
        referencedSubmenus.add(item.submenu);
        if (!declaredSubmenus.has(item.submenu)) {
          problems.push(['REQ-CMD-010', `menu "${location}" nests "${item.submenu}", which contributes.submenus does not declare`]);
        }
      }

      // --- REQ-CMD-011: every contribution states when it applies -------------------
      if (!item.when) {
        problems.push(['REQ-CMD-011', `"${subject}" in "${location}" has no "when" clause`]);
      }

      // --- REQ-CMD-010: grouping is what the requirement asks to be reproduced ------
      if (location !== 'commandPalette' && !item.group) {
        problems.push(['REQ-CMD-010', `"${subject}" in "${location}" has no group, so its position is undefined`]);
      }

      // --- REQ-CMD-010: omitted, never shown disabled ------------------------------
      if (item.enablement !== undefined) {
        problems.push(['REQ-CMD-010', `"${subject}" in "${location}" sets "enablement"; an item that cannot run is omitted, not greyed out`]);
      }
      if (location !== 'commandPalette' && String(item.when).trim() === 'false') {
        problems.push(['REQ-CMD-010', `"${subject}" in "${location}" is contributed with when=false; omit it instead`]);
      }

      // --- REQ-TW-015: a title-bar action is an icon, never a word ------------------
      //
      // VS Code renders a `navigation`-group title action as its *title text* when the
      // command declares no icon, which is how three view title bars came to be full of
      // words. Measured before this rule existed: 40 of the 42 commands contributed to the
      // Repositories, Worktrees and Commit menus had no icon.
      //
      // Only `navigation` is checked. Everything else falls into the overflow `…` menu,
      // where text is the right rendering and an icon is optional.
      if (location === 'view/title' && item.command && String(item.group).startsWith('navigation')) {
        const declared = commands.get(item.command);
        if (declared && !declared.icon) {
          problems.push(['REQ-TW-015',
            `"${item.command}" is in the navigation group of "${location}" but declares no icon, `
            + 'so VS Code will render its title as text in the title bar']);
        } else if (declared && !/^\$\([a-z0-9-]+\)$/.test(String(declared.icon))) {
          // REQ-TW-015's constraint: a codicon reference, so the icon follows the theme.
          // A light/dark bitmap pair would need two files per theme and would still be
          // wrong in a high-contrast one (REQ-A11Y-010).
          problems.push(['REQ-TW-015',
            `"${item.command}" declares icon ${JSON.stringify(declared.icon)}, which is not a `
            + 'codicon reference of the form "$(name)"']);
        }
      }
    }
  }

  for (const id of declaredSubmenus) {
    if (!referencedSubmenus.has(id)) {
      problems.push(['REQ-CMD-010', `submenu "${id}" is declared but nested in no menu, so it is unreachable`]);
    }
    if (!menus[id]) {
      problems.push(['REQ-CMD-010', `submenu "${id}" has no items`]);
    }
  }

  return problems;
}

/**
 * Resolve `%key%` references against `package.nls.json` (REQ-A11Y-020).
 *
 * The manifest stopped carrying English when its strings moved into the bundle, so a test
 * that asserts what a user *reads* has to resolve first. Deep rather than field-by-field:
 * the fields carrying text are spread across commands, settings, containers, views and
 * contributed colours, and a resolver that knows the list would need updating every time
 * the list does.
 *
 * An unresolved key is left as it is rather than blanked. `checkManifestL10n` is what
 * reports it; silently substituting an empty string here would hide it from the tests that
 * are looking straight at it.
 */
export function resolveNls(value, nls) {
  if (typeof value === 'string') {
    const key = /^%([^%]+)%$/.exec(value)?.[1];
    return key !== undefined && Object.hasOwn(nls, key) ? nls[key] : value;
  }
  if (Array.isArray(value)) return value.map((item) => resolveNls(item, nls));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, resolveNls(item, nls)]));
  }
  return value;
}

/** What the Settings editor says for one value of an enum setting, resolved through `package.nls.json`. */
export function valueDescription(manifest, nls, key, value) {
  const schema = settingProperties(manifest)[`gongjubao.${key}`];
  const text = schema?.enumDescriptions?.[schema.enum.indexOf(value)];
  return typeof text === 'string' && text.startsWith('%') ? nls[text.slice(1, -1)] : text;
}
