/**
 * The active colour theme's TextMate rules, as the editor applies them (REQ-DIF-058).
 *
 * VS Code gives an extension no token colours — microsoft/vscode#32813, open since 2017 — so
 * the theme is read from the file the theme's extension contributed, the way the workbench
 * reads it: `workbench.colorTheme` names a contribution, its JSONC file may `include` another,
 * `tokenColors` holds the rules, and `editor.tokenColorCustomizations` is laid over them.
 * Everything here is pure; the host reads the files and passes them in.
 */

import { parse, type ParseError } from 'jsonc-parser';
import { message, type Message } from '../l10n/message';

/** A theme or grammar file larger than this is not read at all, nor accepted from the companion. */
export const MAX_THEME_FILE_BYTES = 4 * 1024 * 1024;

/** One TextMate rule, as vscode-textmate's `IRawTheme` holds it. */
export interface ThemeRule {
  readonly name?: string;
  readonly scope?: string | readonly string[];
  readonly settings: { readonly foreground?: string; readonly background?: string; readonly fontStyle?: string };
}

/** A `contributes.themes` entry, with the directory of the extension that made it. */
export interface ThemeContribution {
  readonly extensionPath: string;
  readonly id?: string;
  readonly label: string;
  readonly uiTheme: string;
  readonly path: string;
}

export type ThemeKind = 'dark' | 'light' | 'hc-dark' | 'hc-light';

/**
 * The workbench's defaults per kind and its renames of old setting values, as VS Code 1.141
 * has them (read from its workbench bundle).
 */
const DEFAULTS: Record<ThemeKind, string> = {
  dark: 'Dark 2026', light: 'Light 2026', 'hc-dark': 'Default High Contrast', 'hc-light': 'Default High Contrast Light',
};
const RENAMED: Record<string, string> = {
  'Default Dark Modern': 'Dark Modern', 'Default Light Modern': 'Light Modern',
  'Default Dark+': 'Dark+', 'Default Light+': 'Light+',
  'Experimental Dark': 'Dark 2026', 'VS Code Dark': 'Dark 2026',
  'Experimental Light': 'Light 2026', 'VS Code Light': 'Light 2026',
};

/** The contribution `workbench.colorTheme` names: by id, then by label, else the kind's default. */
export function findTheme(
  contributions: readonly ThemeContribution[], setting: string | undefined, kind: ThemeKind,
): ThemeContribution | null {
  const byName = (name: string) =>
    contributions.find((theme) => theme.id === name) ?? contributions.find((theme) => theme.label === name) ?? null;
  const wanted = setting ? RENAMED[setting] ?? setting : undefined;
  return (wanted ? byName(wanted) : null) ?? byName(DEFAULTS[kind]);
}

/**
 * VS Code's own mapping of the simple customisation keys to scopes (1.141's workbench bundle).
 */
export const TOKEN_GROUPS: Readonly<Record<string, readonly string[]>> = {
  comments: ['comment', 'punctuation.definition.comment'],
  strings: ['string', 'meta.embedded.assembly'],
  keywords: ['keyword - keyword.operator', 'keyword.control', 'storage', 'storage.type'],
  numbers: ['constant.numeric'],
  types: ['entity.name.type', 'entity.name.class', 'support.type', 'support.class'],
  functions: ['entity.name.function', 'support.function'],
  variables: ['variable', 'entity.name.variable'],
};

/**
 * A colour that may become a CSS custom property — `#rgb`, `#rgba`, `#rrggbb` or
 * `#rrggbbaa`, widened to six or eight digits; anything else is null and the rule plain.
 */
export function validColour(value: unknown): string | null {
  if (typeof value !== 'string' || !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(value)) return null;
  const hex = value.slice(1).toLowerCase();
  return `#${hex.length <= 4 ? [...hex].map((digit) => digit + digit).join('') : hex}`;
}

const MAX_SCOPES = 100;
const MAX_SCOPE_LENGTH = 500;

function cleanRule(rule: unknown): ThemeRule | null {
  if (typeof rule !== 'object' || rule === null) return null;
  const { scope, settings, name } = rule as { scope?: unknown; settings?: unknown; name?: unknown };
  if (typeof settings !== 'object' || settings === null) return null;
  const raw = settings as Record<string, unknown>;
  const foreground = validColour(raw.foreground);
  const background = validColour(raw.background);
  const fontStyle = typeof raw.fontStyle === 'string' && /^[a-z ]*$/.test(raw.fontStyle) ? raw.fontStyle : undefined;
  const scoped = typeof scope === 'string' ? scope
    : Array.isArray(scope) ? scope.filter((each): each is string => typeof each === 'string') : undefined;
  // At most 100 scopes of 500 characters (item 4): a rule past that is dropped.
  if (typeof scoped === 'string' ? scoped.length > MAX_SCOPES * MAX_SCOPE_LENGTH
    : scoped !== undefined && (scoped.length > MAX_SCOPES || scoped.some((each) => each.length > MAX_SCOPE_LENGTH))) return null;
  return {
    ...(typeof name === 'string' ? { name } : {}),
    ...(scoped !== undefined ? { scope: scoped } : {}),
    settings: {
      ...(foreground ? { foreground } : {}), ...(background ? { background } : {}),
      ...(fontStyle !== undefined ? { fontStyle } : {}),
    },
  };
}

/** Theme rules from untrusted JSON: each kept only as far as it is a rule, colours through `validColour`. */
export function cleanRules(rules: readonly unknown[]): ThemeRule[] {
  return rules.map(cleanRule).filter((rule): rule is ThemeRule => rule !== null);
}

export interface ResolvedTheme {
  readonly rules: readonly ThemeRule[];
  /** `editor.foreground` from the theme's `colors`, the colour of text no rule matches. */
  readonly foreground: string | null;
  /** What could not be honoured, for the log: a `.tmTheme`, a missing or escaping include. */
  readonly notes: readonly Message[];
}

/**
 * A theme file and its `include` chain: included rules first, the file's own after, as the
 * workbench layers them. `read` returns a file's text or null (the host caps its size before
 * parsing); `contained` refuses a path outside the contributing extension, by name and on disk,
 * so an include — or a symlink — cannot reach the rest of the disk.
 */
export function resolveThemeFile(
  path: string,
  read: (path: string) => string | null,
  contained: (path: string) => boolean,
  join: (directory: string, relative: string) => string,
  dirname: (path: string) => string,
): ResolvedTheme {
  const notes: Message[] = [];
  const seen = new Set<string>();
  const load = (file: string): { rules: ThemeRule[]; foreground: string | null } => {
    // A visited set and a depth cap of eight.
    if (seen.has(file) || seen.size >= 8) {
      notes.push(message('Theme include loop or depth limit at {0}', file));
      return { rules: [], foreground: null };
    }
    seen.add(file);
    if (!contained(file)) {
      notes.push(message('Theme include outside its extension refused: {0}', file));
      return { rules: [], foreground: null };
    }
    const text = read(file);
    if (text === null) {
      notes.push(message('Theme file missing: {0}', file));
      return { rules: [], foreground: null };
    }
    // Errors collected, never thrown: a malformed theme is noted and reads as far as it parses.
    const errors: ParseError[] = [];
    const json = parse(text, errors, { allowTrailingComma: true }) as Record<string, unknown> | undefined;
    if (errors.length > 0) notes.push(message('{0} JSONC error(s) in {1}', errors.length, file));
    if (typeof json !== 'object' || json === null) return { rules: [], foreground: null };
    const base = typeof json.include === 'string' ? load(join(dirname(file), json.include)) : { rules: [], foreground: null };
    let own: ThemeRule[] = [];
    if (Array.isArray(json.tokenColors)) {
      own = cleanRules(json.tokenColors);
    } else if (typeof json.tokenColors === 'string') {
      notes.push(message('.tmTheme token colours are not read: {0}', json.tokenColors));
    }
    const colours = (typeof json.colors === 'object' && json.colors !== null ? json.colors : {}) as Record<string, unknown>;
    return { rules: [...base.rules, ...own], foreground: validColour(colours['editor.foreground']) ?? base.foreground };
  };
  const { rules, foreground } = load(path);
  return { rules, foreground, notes };
}

/**
 * `editor.tokenColorCustomizations` over the theme: the global block, then the
 * `[Theme Name]` block, each giving its simple keys as rules for VS Code's scopes and then its
 * `textMateRules` — all after the theme's own, so they win where they apply.
 */
export function customise(rules: readonly ThemeRule[], customizations: unknown, themeNames: readonly string[]): ThemeRule[] {
  if (typeof customizations !== 'object' || customizations === null) return [...rules];
  const all = customizations as Record<string, unknown>;
  const blocks = [all, ...themeNames.map((name) => all[`[${name}]`])]
    .filter((block): block is Record<string, unknown> => typeof block === 'object' && block !== null);
  const added: ThemeRule[] = [];
  for (const block of blocks) {
    for (const [group, scopes] of Object.entries(TOKEN_GROUPS)) {
      const value = block[group];
      const settings = typeof value === 'string' ? { foreground: value } : value;
      const rule = cleanRule({ scope: [...scopes], settings });
      if (rule && Object.keys(rule.settings).length > 0) added.push(rule);
    }
    if (Array.isArray(block.textMateRules)) {
      added.push(...cleanRules(block.textMateRules));
    }
  }
  return [...rules, ...added];
}

/**
 * Why the comparison views are not syntax-coloured, said once.
 *
 * In a remote session (WSL, SSH, a Dev Container) this extension runs on the remote side, and
 * VS Code's server ships no theme and no grammar extension (measured: the 1.141 and 1.142.0
 * servers for Linux have only the *-language-features built-ins), while the editor tokenizes on the client. So a
 * theme or grammar the user sees in the editor is not where the colours would have to be read.
 * `remote` is `vscode.env.remoteName`; locally a missing grammar is an ordinary plain-text
 * language and is not reported.
 *
 * A **built-in** theme or grammar cannot be installed on the remote side at all, so
 * `remote.extensionKind` is offered only for a theme that is not one of `BUILT_IN_THEMES`. A
 * grammar's extension cannot be told apart from here (the client's list is not visible), so its
 * line says both: a built-in language stays plain, an extension's grammar installed there is used.
 */
export function uncolouredNotice(
  what: 'theme' | 'grammar' | 'grammar-both' | 'companion-missing' | 'companion-version', name: string, remote: string | undefined,
): Message | null {
  // WSL companion: none answered on the UI side (`name` unused), or one speaking another protocol (`name` is its number).
  if (what === 'companion-missing') {
    return remote
      ? message('Syntax colours: GongJuBao runs in the remote session ({0}) and cannot read the theme and grammars VS Code shows, which are on this computer. Install the GongJuBao Companion extension locally to colour the comparison views.', remote)
      : null;
  }
  if (what === 'companion-version') {
    return message('The GongJuBao Companion on this computer speaks protocol {0}; this GongJuBao needs 1. Update the companion or GongJuBao.', name);
  }
  if (what === 'theme') {
    if (!remote) return message('Syntax colours: no theme named {0} is installed; text stays plain.', name);
    // `default` is an unset `workbench.colorTheme`, i.e. the kind's built-in default; an old name
    // VS Code still accepts (`Default Dark Modern`) is the built-in it was renamed to.
    return name === 'default' || BUILT_IN_THEMES.has(RENAMED[name] ?? name)
      ? message('Syntax colours: the theme {0} is built into VS Code and cannot be installed where GongJuBao runs (remote session: {1}), so the comparison views are not syntax-coloured.', name, remote)
      : message('Syntax colours: the theme {0} is not installed where GongJuBao runs (remote session: {1}), so the comparison views are not syntax-coloured. A theme extension installed on the remote side is used; the setting "remote.extensionKind" with the theme\'s id and ["workspace"] installs it there.', name, remote);
  }
  // With the companion, the index is this computer's grammars and the remote side's; neither has one.
  if (what === 'grammar-both') {
    return remote
      ? message('Syntax colours: no grammar for {0}, neither on this computer nor where GongJuBao runs (remote session: {1}); text stays plain.', name, remote)
      : null;
  }
  return remote
    ? message('Syntax colours: no grammar for {0} where GongJuBao runs (remote session: {1}). VS Code\'s built-in grammars cannot be installed there, so a built-in language stays plain; a grammar from an extension installed on the remote side is used.', name, remote)
    : null;
}

/**
 * The ids and labels of the themes built into VS Code, measured on VS Code 1.142.0's `theme-*`
 * extensions (1.141.0's `theme-defaults` has the same 14). Old names via `RENAMED`. None can be installed on a remote side.
 *
 * ponytail: a fixed list; a built-in theme added by a later VS Code gets the extension advice
 * until it is added here. Upgrade path: none from the remote side, which cannot see the client's.
 */
const BUILT_IN_THEMES: ReadonlySet<string> = new Set([
  'Abyss', 'Dark (Visual Studio)', 'Dark 2026', 'Dark High Contrast', 'Dark Modern', 'Dark+',
  'Default High Contrast', 'Default High Contrast Light', 'Kimbie Dark', 'Light (Visual Studio)',
  'Light 2026', 'Light High Contrast', 'Light Modern', 'Light+', 'Monokai', 'Monokai Dimmed',
  'Quiet Light', 'Red', 'Solarized Dark', 'Solarized Light', 'Tomorrow Night Blue',
  'Visual Studio Dark', 'Visual Studio Light',
]);
