import * as vscode from 'vscode';
import { dirname, join, relative } from 'node:path';
import { findTheme, resolveThemeFile, type ThemeKind } from '../../src/core/theme/token-theme';
import { indexGrammars } from '../../src/core/theme/grammars';
import { containedInExtension, contributions, readExtensionFile, readGrammarFile } from '../../src/theme/extension-files';
import { capImages } from '../../src/core/theme/companion';
import { encodeFonts, encodeIcon, findIconTheme } from '../../src/theme/icon-files';
import { companionKeyNames, isAllowedSigners, isPublicKeyData } from '../../src/core/log/signature-trust';
import { readKeyFile } from '../../src/theme/key-file';

/**
 * GongJuBao Companion (REQ-ARC-045, WP-5.67): on the local side of a remote session (the Windows
 * side of WSL), it reads the active theme, the installed grammars and the file icon theme,
 * which GongJuBao in the remote cannot see, and answers six commands; the sixth reads the signature
 * key files its own two settings name. It ships no theme or grammar text, reads nothing
 * from the workspace, writes nothing and has no network. Every answer is plain JSON with
 * `protocol: 1`, because it crosses VS Code's RPC between extension hosts (JSON only), and
 * GongJuBao checks it before use (`src/core/theme/companion.ts`).
 */
const PROTOCOL = 1;

/** TextMate scope names: `source.c++`, `text.html.basic`, `source.objective-c++` (the design's §2). */
const SCOPE = /^[A-Za-z0-9_+.#-]{1,200}$/;

const KINDS: Readonly<Record<number, ThemeKind>> = {
  [vscode.ColorThemeKind.Light]: 'light',
  [vscode.ColorThemeKind.Dark]: 'dark',
  [vscode.ColorThemeKind.HighContrast]: 'hc-dark',
  [vscode.ColorThemeKind.HighContrastLight]: 'hc-light',
};

const installed = () => vscode.extensions.all.map((extension) => ({ extensionPath: extension.extensionPath, packageJSON: extension.packageJSON as unknown }));

/** `gongjubaoCompanion.theme`: the active theme's rules, resolved here with its include chain. */
function theme(): unknown {
  const setting = vscode.workspace.getConfiguration('workbench').get<string>('colorTheme') ?? null;
  const kind = KINDS[vscode.window.activeColorTheme.kind] ?? 'dark';
  const found = findTheme(contributions(installed()), setting ?? undefined, kind);
  if (!found) return { protocol: PROTOCOL, setting, kind, label: setting ?? '', rules: [], foreground: null };
  const root = found.extensionPath;
  const resolved = resolveThemeFile(
    join(root, found.path),
    (path) => readExtensionFile(root, path),
    (path) => containedInExtension(root, relative(root, path)),
    join, dirname,
  );
  // `editor.tokenColorCustomizations` is applied by GongJuBao, not here.
  return {
    protocol: PROTOCOL, setting, kind,
    ...(found.id !== undefined ? { id: found.id } : {}),
    label: found.label, rules: resolved.rules, foreground: resolved.foreground,
  };
}

/** `gongjubaoCompanion.grammars`: the grammars every local extension contributes, without paths. */
function grammars(): unknown {
  const list = installed().flatMap((extension) => {
    const contributed = (extension.packageJSON as { contributes?: { grammars?: unknown } })?.contributes?.grammars;
    return Array.isArray(contributed) ? contributed : [];
  }).flatMap((grammar: Record<string, unknown>) => {
    if (typeof grammar?.scopeName !== 'string' || typeof grammar.path !== 'string') return [];
    const embedded = typeof grammar.embeddedLanguages === 'object' && grammar.embeddedLanguages !== null ? grammar.embeddedLanguages : {};
    return [{
      scopeName: grammar.scopeName,
      ...(typeof grammar.language === 'string' ? { language: grammar.language } : {}),
      embeddedLanguages: Object.fromEntries(Object.entries(embedded).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
      injectTo: Array.isArray(grammar.injectTo) ? grammar.injectTo.filter((each): each is string => typeof each === 'string') : [],
    }];
  });
  return { protocol: PROTOCOL, grammars: list };
}

/**
 * `gongjubaoCompanion.grammar(scopeName)`: that scope's file, looked up in this side's own index
 * and read through the shared reader (containment, 4 MiB cap); never a path from the caller.
 * Anything else is `text: null`, nothing thrown.
 */
function grammar(scopeName: unknown): unknown {
  const valid = typeof scopeName === 'string' && SCOPE.test(scopeName);
  const found = valid ? indexGrammars(installed().map((extension) => ({
    extensionPath: extension.extensionPath,
    contributes: (extension.packageJSON as { contributes?: unknown })?.contributes,
  }))).grammar(scopeName) : null;
  const file = found ? readGrammarFile(found) : null;
  return {
    protocol: PROTOCOL,
    scopeName: valid ? scopeName : '',
    // vscode-textmate's own rule (`parseRawGrammar`): JSON when the path ends in `.json`, else plist.
    format: file && !/\.json$/.test(file.path) ? 'plist' : 'json',
    text: file?.text ?? null,
  };
}

/** The icon theme the setting names, as this side reads it; null when it names none or this side has none. */
const activeIconTheme = () => {
  const id = vscode.workspace.getConfiguration('workbench').get<string | null>('iconTheme');
  return typeof id === 'string' && id ? { id, loaded: findIconTheme(installed(), id) } : null;
};

/**
 * `gongjubaoCompanion.iconTheme`: the active file icon theme's associations and its fonts'
 * bytes, without its definitions, which GongJuBao asks for by id (`icons`): Material's are 1 256 images.
 * `id: null` when this side has no such theme.
 */
function iconTheme(): unknown {
  const active = activeIconTheme();
  if (!active?.loaded) return { protocol: PROTOCOL, id: null };
  const { iconDefinitions: _definitions, fonts: _fonts, ...associations } = active.loaded.theme;
  // Held to the checks GongJuBao makes again (`checkFont`), so one malformed font is left out, not the theme.
  return { protocol: PROTOCOL, id: active.id, theme: associations, fonts: encodeFonts(active.loaded) };
}

/**
 * `gongjubaoCompanion.icons(ids)`: the active icon theme's definitions for those ids, each an image as a data
 * URI or a font character, or null; at most 500 ids, each looked up in this side's own theme, never a path.
 */
function icons(ids: unknown): unknown {
  const asked = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && id.length <= 200).slice(0, 500) : [];
  const loaded = activeIconTheme()?.loaded;
  // The cap GongJuBao holds the answer to, applied here too, so the transfer is bounded.
  return { protocol: PROTOCOL, icons: Object.fromEntries(capImages(asked.map((id) => [id, loaded ? encodeIcon(loaded, id) : null]))) };
}

/**
 * `gongjubaoCompanion.signatureKeys`: the key files this computer's own settings name,
 * `gongjubaoCompanion.allowedSignersFile` and `gongjubaoCompanion.gpgKeyFiles` (scope
 * `application`, not synced). Never `gongjubao.signatures.*`: in a remote window those come from the
 * remote machine, which must not choose what is read here. It takes no
 * argument. Each file is a regular file of at most 1 MiB, at most 16, and is sent only when it is key
 * content: allowed-signers lines with a key on every line, or GPG public key data.
 */
async function signatureKeys(): Promise<unknown> {
  const named = companionKeyNames(vscode.workspace.getConfiguration('gongjubaoCompanion'));
  const unread: string[] = [];
  let allowedSigners: { path: string; text: string } | null = null;
  if (named.allowedSigners !== '') {
    const file = await readKeyFile(named.allowedSigners);
    const text = Buffer.isBuffer(file) ? file.toString('utf8') : undefined;
    if (text !== undefined && isAllowedSigners(text)) allowedSigners = { path: named.allowedSigners, text };
    else unread.push(named.allowedSigners);
  }
  const gpgKeys: { path: string; base64: string }[] = [];
  for (const path of named.gpgKeys) {
    const bytes = await readKeyFile(path);
    if (Buffer.isBuffer(bytes) && isPublicKeyData(bytes)) gpgKeys.push({ path, base64: bytes.toString('base64') });
    else unread.push(path);
  }
  return { protocol: PROTOCOL, allowedSigners, gpgKeys, unread };
}

export function activate(context: vscode.ExtensionContext): void {
  context.subscriptions.push(
    vscode.commands.registerCommand('gongjubaoCompanion.theme', theme),
    vscode.commands.registerCommand('gongjubaoCompanion.grammars', grammars),
    vscode.commands.registerCommand('gongjubaoCompanion.grammar', grammar),
    vscode.commands.registerCommand('gongjubaoCompanion.iconTheme', iconTheme),
    vscode.commands.registerCommand('gongjubaoCompanion.icons', icons),
    vscode.commands.registerCommand('gongjubaoCompanion.signatureKeys', signatureKeys),
  );
}

export function deactivate(): void {
  // Nothing held: every answer is read when asked.
}
