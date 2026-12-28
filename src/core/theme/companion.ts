/**
 * The WSL companion's answers, validated (provisionally UT-ARC-045; requirement IDs follow with
 * the documentation agent).
 *
 * In a remote session GongJuBao runs on the remote side, where VS Code ships no theme and no
 * grammar; a companion extension on the UI side serves them through three commands answering
 * plain JSON with `protocol: 1`: `gongjubaoCompanion.theme`, `.grammars` and
 * `.grammar(scopeName)`. Whatever answers under those ids is another extension's code, so every
 * answer is data to check, never trusted: a newer registration of the same id wins (VS Code's
 * `CommandsRegistry` unshifts), and the RPC revives any `$mid` object on the way (1 → URI,
 * 2 → `RegExp`, 17 → `Date`; read in 1.141's `qr`/`wt`).
 *
 * Pure, never throws: each parser returns the typed value or `null` with a `Message` reason.
 *
 * Not here, the client's job later: the 32 MiB budget of grammar text per session, the one
 * background probe at activation, and the session cache of the companion's presence.
 */

import { message, type Message } from '../l10n/message';
import { cleanRules, validColour, MAX_THEME_FILE_BYTES, type ThemeKind, type ThemeRule } from './token-theme';
import type { IconFont, IconTheme } from '../changes/icon-theme';
import type { PageIcon } from '../changes/rows';
import { MAX_KEY_FILE_BYTES, MAX_KEY_FILES, isAllowedSigners, isPublicKeyData, utf8Bytes } from '../log/signature-trust';

export const COMPANION_PROTOCOL = 1;

/** The companion's gallery id, `publisher.name` of `companion/package.json` (UT-ARC-045 holds them equal). */
export const COMPANION_ID = 'wireless-cable.gongjubao-companion';
const MAX_RULES = 10_000;
const MAX_TEXT = 200;
const MAX_GRAMMARS = 2_000;
const MAX_EMBEDDED = 100;
/** A scope name or language id: what a grammar contribution can name, and nothing to escape. */
const NAME = /^[A-Za-z0-9_+.#-]{1,200}$/;
const KINDS: readonly ThemeKind[] = ['dark', 'light', 'hc-dark', 'hc-light'];
/** How deep and how large a plain answer may be: a theme of 10 000 rules is far inside both. */
const MAX_DEPTH = 32;
const MAX_NODES = 500_000;

export type Parsed<T> =
  | { readonly value: T; readonly reason?: undefined; readonly protocol?: undefined }
  | { readonly value: null; readonly reason: Message; readonly protocol?: number };

export interface CompanionTheme {
  readonly kind: ThemeKind;
  readonly id: string;
  readonly label: string;
  readonly rules: readonly ThemeRule[];
  readonly foreground: string | null;
}

export interface CompanionGrammarEntry {
  readonly scopeName: string;
  readonly language?: string;
  readonly embeddedLanguages: Readonly<Record<string, string>>;
  readonly injectTo: readonly string[];
}

export interface CompanionGrammar {
  readonly scopeName: string;
  readonly format: 'json' | 'plist';
  readonly text: string;
}

const refuse = (reason: Message, protocol?: number): { value: null; reason: Message; protocol?: number } =>
  protocol === undefined ? { value: null, reason } : { value: null, reason, protocol };

/**
 * Only what JSON can carry: strings, finite numbers, booleans, null, plain arrays and plain
 * objects (prototype `Object.prototype` or null). A revived `RegExp`, `Date` or URI is refused.
 */
function plain(value: unknown): boolean {
  let nodes = 0;
  const walk = (node: unknown, depth: number): boolean => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) return false;
    if (node === null || typeof node === 'string' || typeof node === 'boolean') return true;
    if (typeof node === 'number') return Number.isFinite(node);
    if (typeof node !== 'object') return false;
    if (Array.isArray(node)) return Object.getPrototypeOf(node) === Array.prototype && node.every((each) => walk(each, depth + 1));
    const proto = Object.getPrototypeOf(node) as unknown;
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.values(node).every((each) => walk(each, depth + 1));
  };
  return walk(value, 0);
}

/** The answer as a plain object speaking protocol 1, or why not. */
function envelope(answer: unknown, what: string): Parsed<Record<string, unknown>> {
  if (typeof answer !== 'object' || answer === null || Array.isArray(answer) || !plain(answer)) {
    return refuse(message('Companion: the {0} answer is not plain JSON.', what));
  }
  const record = answer as Record<string, unknown>;
  if (record.protocol !== COMPANION_PROTOCOL) {
    return typeof record.protocol === 'number'
      ? refuse(message('Companion: the {0} answer speaks protocol {1}, not 1.', what, String(record.protocol)), record.protocol)
      : refuse(message('Companion: the {0} answer names no protocol.', what));
  }
  return { value: record };
}

/** A label or id: control characters stripped, at most 200 characters, else null. */
function text(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
  return clean.length <= MAX_TEXT ? clean : null;
}

export function parseThemeAnswer(answer: unknown): Parsed<CompanionTheme> {
  const checked = envelope(answer, 'theme');
  if (checked.value === null) return checked;
  const { kind, id, label, rules, foreground } = checked.value;
  if (!KINDS.includes(kind as ThemeKind)) return refuse(message('Companion: the theme kind is not one of dark, light, hc-dark, hc-light.'));
  // Most Marketplace themes have no manifest `id`; the companion then omits it and the label names it.
  const cleanId = id === undefined ? text(label) : text(id);
  const cleanLabel = text(label);
  if (cleanId === null || cleanLabel === null) return refuse(message('Companion: the theme id or label is not a string of at most 200 characters.'));
  if (!Array.isArray(rules) || rules.length > MAX_RULES) return refuse(message('Companion: the theme rules are not a list of at most {0}.', MAX_RULES));
  if (foreground !== null && foreground !== undefined && validColour(foreground) === null) {
    return refuse(message('Companion: the theme foreground is not a colour.'));
  }
  return { value: { kind: kind as ThemeKind, id: cleanId, label: cleanLabel, rules: cleanRules(rules), foreground: validColour(foreground) } };
}

const names = (value: unknown, max: number): string[] | null =>
  value === undefined ? [] : Array.isArray(value) && value.length <= max && value.every((each) => typeof each === 'string' && NAME.test(each)) ? value as string[] : null;

function grammarEntry(raw: unknown): CompanionGrammarEntry | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const { scopeName, language, embeddedLanguages, injectTo } = raw as Record<string, unknown>;
  if (typeof scopeName !== 'string' || !NAME.test(scopeName)) return null;
  if (language !== undefined && (typeof language !== 'string' || !NAME.test(language))) return null;
  const embedded = embeddedLanguages ?? {};
  if (typeof embedded !== 'object' || embedded === null || Array.isArray(embedded)) return null;
  const pairs = Object.entries(embedded as Record<string, unknown>);
  if (pairs.length > MAX_EMBEDDED || !pairs.every(([scope, lang]) => NAME.test(scope) && typeof lang === 'string' && NAME.test(lang))) return null;
  const targets = names(injectTo, MAX_GRAMMARS);
  if (targets === null) return null;
  return {
    scopeName,
    ...(typeof language === 'string' ? { language } : {}),
    embeddedLanguages: Object.fromEntries(pairs) as Record<string, string>,
    injectTo: targets,
  };
}

export function parseGrammarsAnswer(answer: unknown): Parsed<readonly CompanionGrammarEntry[]> {
  const checked = envelope(answer, 'grammars');
  if (checked.value === null) return checked;
  const { grammars } = checked.value;
  if (!Array.isArray(grammars) || grammars.length > MAX_GRAMMARS) {
    return refuse(message('Companion: the grammar index is not a list of at most {0}.', MAX_GRAMMARS));
  }
  const entries = grammars.map(grammarEntry);
  const bad = entries.indexOf(null);
  if (bad >= 0) return refuse(message('Companion: grammar index entry {0} is malformed.', bad));
  return { value: entries as CompanionGrammarEntry[] };
}

export function parseGrammarAnswer(answer: unknown, requestedScope: string): Parsed<CompanionGrammar> {
  const checked = envelope(answer, 'grammar');
  if (checked.value === null) return checked;
  const { scopeName, format, text: body } = checked.value;
  if (scopeName !== requestedScope) return refuse(message('Companion: asked for the grammar {0}, the answer is for another scope.', requestedScope));
  if (format !== 'json' && format !== 'plist') return refuse(message('Companion: the grammar {0} is neither json nor plist.', requestedScope));
  // UTF-8 bytes, as the local cap counts them on disk; the length test first spares the encode.
  if (typeof body !== 'string' || body.length > MAX_THEME_FILE_BYTES || new TextEncoder().encode(body).length > MAX_THEME_FILE_BYTES) {
    return refuse(message('Companion: the grammar {0} is not text of at most 4 MiB.', requestedScope));
  }
  return { value: { scopeName: requestedScope, format, text: body } };
}

/**
 * Grammar text accepted from the companion between two resets: eight of its 4 MiB files. `take` answers whether a text of `size` characters still fits.
 */
export class GrammarBudget {
  private used = 0;
  constructor(private readonly limit = 32 * 1024 * 1024) {}
  take(size: number): boolean {
    if (this.used + size > this.limit) {
      this.used = this.limit;
      return false;
    }
    this.used += size;
    return true;
  }
  get spent(): boolean {
    return this.used >= this.limit;
  }
  reset(): void {
    this.used = 0;
  }
}

/** `parse(answer)`, with an answer that throws while read (a getter) refused rather than thrown (item 5). */
export function parseSafely<T>(parse: (answer: unknown) => Parsed<T>, answer: unknown): Parsed<T> | { value: null; thrown: string } {
  try {
    return parse(answer);
  } catch (error) {
    return { value: null, thrown: error instanceof Error ? error.message : String(error) };
  }
}

// --- File icon themes ------------------------------------------------------------------
//
// `gongjubaoCompanion.iconTheme` answers the active file icon theme's associations and its fonts' bytes;
// `gongjubaoCompanion.icons(ids)` the definitions of the ids asked. What they carry reaches the Changes
// page: an image as an `<img src>`, a character in a font, a colour and a size set through the element's
// style, and fonts as `@font-face` rules this side writes. So each is held to the one shape the page can
// use: a base64 data URI of four image types, an `#rgb` colour, a number with a unit, names of letters and
// digits. A malformed association or font refuses the whole answer, as for the token theme; a malformed
// definition is null, as one the theme lacks. This side's own theme goes through the same checks.

const MAX_ASSOCIATIONS = 20_000;
export const MAX_FONTS = 16;
const MAX_FONT_SOURCES = 4;
/** What one call may ask for, and so what one answer may hold. */
export const MAX_ICONS_ASKED = 500;
/** An icon image's data URI: the companion caps the file at 512 KiB, which is this in base64. */
const MAX_ICON_URI = 'data:image/svg+xml;base64,'.length + Math.ceil((512 * 1024) / 3) * 4;
/** A theme font's bytes in base64: the companion caps the file at 4 MiB. */
const MAX_FONT_BASE64 = Math.ceil((4 * 1024 * 1024) / 3) * 4;
const IMAGE_URI = /^data:image\/(?:svg\+xml|png|jpeg|gif);base64,[A-Za-z0-9+/]+={0,2}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** A font's id: it is written into a CSS family name, `'ij-icon-<id>'`. */
const FONT_ID = /^[A-Za-z0-9_-]{1,64}$/;
const FONT_FORMATS = ['woff', 'woff2', 'truetype', 'opentype'];
/** Every icon this page draws, a theme's 4 MiB of images: Material's 1 256 are 1.5 MiB. */
export const MAX_ICONS_ANSWER = 4 * 1024 * 1024;
/** All of a theme's fonts in base64: Seti's is 40 KB. */
export const MAX_FONTS_BASE64 = 8 * 1024 * 1024;
/** A glyph's size, at most twice a row's (real themes use 150 %). */
const FONT_SIZE = /^(\d{1,3}(?:\.\d{1,3})?)(%|px|em|rem)$/;
const MAX_SIZE: Readonly<Record<string, number>> = { '%': 200, px: 32, em: 2, rem: 2 };
const fontSize = (value: unknown): value is string => {
  const match = typeof value === 'string' ? FONT_SIZE.exec(value) : null;
  return match !== null && Number(match[1]) <= MAX_SIZE[match[2]!]!;
};
/**
 * What a glyph may not hold: control characters, bidi controls and marks (they reorder the row's text around
 * the icon), zero-width and other default-ignorable characters (a BOM, a soft hyphen, a tag, a variation
 * selector, U+3164), separators, and a surrogate that is not half of a pair.
 */
const NOT_GLYPH = /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]|\p{Cs}|\p{Default_Ignorable_Code_Point}/u;
const FONT_WEIGHT = /^(?:normal|bold|lighter|bolder|[1-9]00)$/;
const FONT_STYLE = /^(?:normal|italic|oblique)$/;
const SINGLE = ['file', 'folder', 'folderExpanded', 'rootFolder', 'rootFolderExpanded'] as const;
const MAPS = ['fileNames', 'fileExtensions', 'languageIds', 'folderNames', 'folderNamesExpanded'] as const;

/** An icon id or a name it is keyed by: a string of 1 to 200 characters with no control character. */
const key = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT && !/[\u0000-\u001f\u007f-\u009f]/.test(value);

export interface CompanionFont {
  readonly id: string;
  readonly src: readonly { readonly format: string; readonly data: string }[];
  readonly weight?: string;
  readonly style?: string;
  readonly size?: string;
}

export interface CompanionIconTheme {
  /** The setting's theme, which the answer is for. */
  readonly id: string;
  /** Its associations, with no definitions: those come by `icons`. */
  readonly theme: IconTheme;
  readonly fonts: readonly CompanionFont[];
}

/** One section's associations, or null when any is not the shape a theme has. */
function associations(raw: unknown): Record<string, unknown> | null {
  if (raw === undefined) return {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const name of SINGLE) {
    if (record[name] === undefined) continue;
    if (!key(record[name])) return null;
    out[name] = record[name];
  }
  for (const name of MAPS) {
    const map = record[name];
    if (map === undefined) continue;
    if (typeof map !== 'object' || map === null || Array.isArray(map)) return null;
    const pairs = Object.entries(map as Record<string, unknown>);
    if (pairs.length > MAX_ASSOCIATIONS || !pairs.every(([name_, id]) => key(name_) && key(id))) return null;
    out[name] = Object.fromEntries(pairs);
  }
  return out;
}

/** A font as a theme names it and the page may write it, or null (also for this side's own theme). */
export function checkFont(raw: unknown): CompanionFont | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const { id, src, weight, style, size } = raw as Record<string, unknown>;
  if (typeof id !== 'string' || !FONT_ID.test(id)) return null;
  if (!Array.isArray(src) || src.length === 0 || src.length > MAX_FONT_SOURCES) return null;
  const sources = src.map((each: unknown) => {
    const { format, data } = (each ?? {}) as Record<string, unknown>;
    return typeof format === 'string' && FONT_FORMATS.includes(format) && typeof data === 'string'
      && data.length <= MAX_FONT_BASE64 && BASE64.test(data) ? { format, data } : null;
  });
  if (sources.includes(null)) return null;
  if (weight !== undefined && (typeof weight !== 'string' || !FONT_WEIGHT.test(weight))) return null;
  if (style !== undefined && (typeof style !== 'string' || !FONT_STYLE.test(style))) return null;
  if (size !== undefined && !fontSize(size)) return null;
  return {
    id, src: sources as { format: string; data: string }[],
    ...(weight !== undefined ? { weight: weight as string } : {}),
    ...(style !== undefined ? { style: style as string } : {}),
    ...(size !== undefined ? { size: size as string } : {}),
  };
}

/** `gongjubaoCompanion.iconTheme`'s answer for the theme `requested`; `null` value with no reason when it has none. */
export function parseIconThemeAnswer(answer: unknown, requested: string): Parsed<CompanionIconTheme | null> {
  const checked = envelope(answer, 'icon theme');
  if (checked.value === null) return checked;
  const { id, theme, fonts } = checked.value;
  // The companion has no such theme (installed only on this side, or none): not an error.
  if (id === null) return { value: null };
  if (id !== requested) return refuse(message('Companion: asked for the icon theme {0}, the answer is for another.', requested));
  if (typeof theme !== 'object' || theme === null || Array.isArray(theme)) return refuse(message('Companion: the icon theme {0} has no associations.', requested));
  const { light, highContrast } = theme as Record<string, unknown>;
  const main = associations(theme);
  const lightSection = associations(light);
  const contrast = associations(highContrast);
  if (!main || !lightSection || !contrast) return refuse(message('Companion: the icon theme {0} has an association that is not a name and an id.', requested));
  if (!Array.isArray(fonts) || fonts.length > MAX_FONTS) return refuse(message('Companion: the icon theme {0}\'s fonts are not a list of at most {1}.', requested, MAX_FONTS));
  const cleanFonts = fonts.map(checkFont);
  if (cleanFonts.includes(null)) return refuse(message('Companion: a font of the icon theme {0} is malformed.', requested));
  if (fontsSize(cleanFonts as CompanionFont[]) > MAX_FONTS_BASE64) return refuse(message('Companion: the icon theme {0}\'s fonts pass 8 MiB.', requested));
  return {
    value: {
      id: requested,
      theme: { ...main, ...(light !== undefined ? { light: lightSection } : {}), ...(highContrast !== undefined ? { highContrast: contrast } : {}), iconDefinitions: {} } as IconTheme,
      fonts: cleanFonts as CompanionFont[],
    },
  };
}

/** The icons in order, those whose images pass `MAX_ICONS_ANSWER` in all made null: the companion's answer, and its parse. */
export function capImages<T extends string>(icons: readonly (readonly [T, PageIcon | null])[]): [T, PageIcon | null][] {
  let spent = 0;
  return icons.map(([id, icon]) => {
    spent += icon && 'uri' in icon ? icon.uri.length : 0;
    return [id, spent <= MAX_ICONS_ANSWER ? icon : null];
  });
}

/** The fonts' base64 in all. */
export const fontsSize = (fonts: readonly CompanionFont[]): number =>
  fonts.reduce((sum, each) => sum + each.src.reduce((total, source) => total + source.data.length, 0), 0);

/** One definition as the page may draw it, or null: the companion's, and this side's own theme's. */
export function checkIcon(raw: unknown): PageIcon | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const { uri, char, font: fontId, color, size } = raw as Record<string, unknown>;
  if (uri !== undefined) {
    return typeof uri === 'string' && uri.length <= MAX_ICON_URI && IMAGE_URI.test(uri) && char === undefined ? { uri } : null;
  }
  if (typeof char !== 'string' || char.length === 0 || [...char].length > 2 || NOT_GLYPH.test(char)) return null;
  if (typeof fontId !== 'string' || !FONT_ID.test(fontId)) return null;
  const colour = color === undefined ? undefined : validColour(color);
  if (colour === null) return null;
  if (size !== undefined && !fontSize(size)) return null;
  return { char, font: fontId, ...(colour !== undefined ? { color: colour } : {}), ...(size !== undefined ? { size: size as string } : {}) };
}

/**
 * `gongjubaoCompanion.icons(asked)`'s answer: each id asked, its definition or null (the theme has none, it
 * could not be read, it is malformed, or the answer's images passed `MAX_ICONS_ANSWER`). An id not asked
 * refuses the answer.
 */
export function parseIconsAnswer(answer: unknown, asked: readonly string[]): Parsed<ReadonlyMap<string, PageIcon | null>> {
  const checked = envelope(answer, 'icons');
  if (checked.value === null) return checked;
  const { icons } = checked.value;
  if (typeof icons !== 'object' || icons === null || Array.isArray(icons)) return refuse(message('Companion: the icons answer holds no icons.'));
  const wanted = new Set(asked);
  const entries = Object.entries(icons as Record<string, unknown>);
  const unasked = entries.find(([id]) => !wanted.has(id))?.[0];
  if (unasked !== undefined) return refuse(message('Companion: the icons answer names {0}, which was not asked for.', unasked.length > 64 ? `${unasked.slice(0, 64)}…` : unasked));
  const out = new Map(capImages(entries.map(([id, raw]) => [id, checkIcon(raw)])));
  // An id asked and left out is one the companion cannot draw either.
  for (const id of wanted) if (!out.has(id)) out.set(id, null);
  return { value: out };
}

/** The fonts as `IconFont`s whose paths are their sources' positions, and the bytes for each such path. */
export function companionFonts(fonts: readonly CompanionFont[]): { fonts: IconFont[]; read: (path: string) => Uint8Array | undefined } {
  const bytes = new Map<string, Uint8Array>();
  const list = fonts.map((each, f) => ({
    id: each.id,
    src: each.src.map((source, s) => {
      bytes.set(`${f}/${s}`, Buffer.from(source.data, 'base64'));
      return { path: `${f}/${s}`, format: source.format };
    }),
    ...(each.weight ? { weight: each.weight } : {}),
    ...(each.style ? { style: each.style } : {}),
    ...(each.size ? { size: each.size } : {}),
  }));
  return { fonts: list, read: (path) => bytes.get(path) };
}

/** REQ-LOG-137: the companion's key files, held to the same limits it reads them under. */
const MAX_KEY_PATH = 4096;

export interface CompanionSignatureKeys {
  readonly allowedSigners: { readonly path: string; readonly text: string } | null;
  readonly gpgKeys: readonly { readonly path: string; readonly base64: string }[];
  /** Paths the companion's settings name that it did not send (missing, not a file, too large, not key data). */
  readonly unread: readonly string[];
}

const keyPath = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= MAX_KEY_PATH && !/[\u0000-\u001f]/.test(value);
const base64Bytes = (value: string): number => Math.floor((value.length * 3) / 4) - (value.match(/(?<!=)=+$/)?.[0].length ?? 0);

/**
 * `gongjubaoCompanion.signatureKeys`: the key files the companion's own settings name, as data.
 * Allowed-signers text is at most 1 MiB in UTF-8 and every line that is not blank or a comment
 * carries a key; a GPG key is base64 of at most 1 MiB that is public key data; at most 16 keys.
 * `named` is what this side reads of the companion's settings: an entry for another path is not
 * used. Anything malformed refuses the whole answer, so no key is half used.
 */
export function parseSignatureKeysAnswer(answer: unknown, named: { readonly allowedSigners: string; readonly gpgKeys: readonly string[] }): Parsed<CompanionSignatureKeys> {
  const checked = envelope(answer, 'signature keys');
  if (checked.value === null) return checked;
  const { allowedSigners, gpgKeys, unread } = checked.value;
  let signers: CompanionSignatureKeys['allowedSigners'] = null;
  if (allowedSigners !== null && allowedSigners !== undefined) {
    const { path, text: lines } = (typeof allowedSigners === 'object' ? allowedSigners : {}) as Record<string, unknown>;
    if (!keyPath(path) || typeof lines !== 'string' || lines.includes('\0') || utf8Bytes(lines) > MAX_KEY_FILE_BYTES || !isAllowedSigners(lines)) {
      return refuse(message('Companion: the allowed signers in the signature keys answer are not allowed-signers lines of at most 1 MiB.'));
    }
    if (path === named.allowedSigners) signers = { path, text: lines };
  }
  if (!Array.isArray(gpgKeys) || gpgKeys.length > MAX_KEY_FILES) {
    return refuse(message('Companion: the GPG keys in the signature keys answer are not a list of at most {0}.', MAX_KEY_FILES));
  }
  const keys: { path: string; base64: string }[] = [];
  for (const each of gpgKeys as unknown[]) {
    const { path, base64 } = (typeof each === 'object' && each !== null ? each : {}) as Record<string, unknown>;
    if (!keyPath(path) || typeof base64 !== 'string' || !BASE64.test(base64) || base64.length % 4 !== 0
      || base64Bytes(base64) > MAX_KEY_FILE_BYTES || !isPublicKeyData(Buffer.from(base64, 'base64'))) {
      return refuse(message('Companion: a GPG key in the signature keys answer is not a public key of at most 1 MiB.'));
    }
    if (named.gpgKeys.includes(path)) keys.push({ path, base64 });
  }
  const skipped = Array.isArray(unread) ? unread.filter(keyPath).slice(0, MAX_KEY_FILES + 1) : [];
  return { value: { allowedSigners: signers, gpgKeys: keys, unread: skipped } };
}
