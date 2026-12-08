import { readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, relative } from 'node:path';
import { parse } from 'jsonc-parser';
import type { IconTheme } from '../core/changes/icon-theme';
import type { PageIcon } from '../core/changes/rows';
import { checkFont, checkIcon, fontsSize, MAX_FONTS, MAX_FONTS_BASE64, type CompanionFont } from '../core/theme/companion';
import { MAX_THEME_FILE_BYTES } from '../core/theme/token-theme';
import { containedOnDisk } from '../git/working-tree';
import type { InstalledExtension } from './extension-files';

/**
 * A file icon theme read from the extension that contributes it (REQ-CMT-093), with the extension list passed in
 * rather than read from `vscode`: GongJuBao reads its own side's, and the companion the UI side's in a remote
 * session. Every file is read only inside its extension on disk and under a cap.
 */

/** An icon's image: Material's are about 1 KB, and none the team has seen passes 100 KB. */
export const MAX_ICON_BYTES = 512 * 1024;
/** A theme font: Seti's is 40 KB. */
export const MAX_FONT_BYTES = 4 * 1024 * 1024;

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
};

export interface LoadedIconTheme {
  readonly theme: IconTheme;
  /** The contributing extension's folder, which every file read must stay inside. */
  readonly root: string;
  /** The theme file's folder, which its paths are relative to. */
  readonly dir: string;
}

/** `path`'s bytes when it is inside `root` on disk and at most `cap` bytes; null otherwise. */
export function readContained(root: string, path: string, cap: number): Uint8Array | null {
  if (containedOnDisk(root, relative(root, path)) === null) return null;
  try {
    if (statSync(path).size > cap) return null;
    return readFileSync(path);
  } catch {
    return null;
  }
}

/** The theme `id` from whichever of `extensions` contributes it, or null when none does or it cannot be read. */
export function findIconTheme(extensions: readonly InstalledExtension[], id: string): LoadedIconTheme | null {
  for (const extension of extensions) {
    const themes = (extension.packageJSON as { contributes?: { iconThemes?: unknown } })?.contributes?.iconThemes;
    if (!Array.isArray(themes)) continue;
    const entry = themes.find((each: { id?: unknown; path?: unknown }) => each?.id === id && typeof each.path === 'string') as { path: string } | undefined;
    if (!entry) continue;
    const file = join(extension.extensionPath, entry.path);
    const bytes = readContained(extension.extensionPath, file, MAX_THEME_FILE_BYTES);
    if (!bytes) return null;
    const theme = parse(Buffer.from(bytes).toString('utf8')) as IconTheme | undefined;
    if (typeof theme?.iconDefinitions !== 'object' || theme.iconDefinitions === null) return null;
    return { theme, root: extension.extensionPath, dir: dirname(file) };
  }
  return null;
}

/**
 * One definition as the page draws it: an image as a data URI, a font character as the character; else null.
 * Held to the companion answer's checks (`checkIcon`): the theme is a file any extension ships.
 */
export function encodeIcon(loaded: LoadedIconTheme, id: string): PageIcon | null {
  const definition = Object.hasOwn(loaded.theme.iconDefinitions, id) ? loaded.theme.iconDefinitions[id] : undefined;
  if (typeof definition !== 'object' || definition === null) return null;
  if (typeof definition.iconPath === 'string') {
    const type = IMAGE_TYPES[extname(definition.iconPath).toLowerCase()];
    const bytes = type ? readContained(loaded.root, join(loaded.dir, definition.iconPath), MAX_ICON_BYTES) : null;
    return bytes && type ? checkIcon({ uri: `data:${type};base64,${Buffer.from(bytes).toString('base64')}` }) : null;
  }
  if (typeof definition.fontCharacter === 'string') {
    const fonts = Array.isArray(loaded.theme.fonts) ? loaded.theme.fonts : [];
    const font = definition.fontId ?? fonts[0]?.id;
    // `\E001` in the theme is a CSS escape; the page writes text, so it gets the character. Past U+10FFFF: none.
    let bad = false;
    const char = definition.fontCharacter.replace(/\\([0-9a-fA-F]{1,6})/g, (_, hex: string) => {
      const point = parseInt(hex, 16);
      bad ||= point > 0x10ffff;
      return bad ? '' : String.fromCodePoint(point);
    });
    if (bad) return null;
    const size = definition.fontSize ?? fonts.find((each) => each?.id === font)?.size;
    return checkIcon({ char, font, ...(definition.fontColor !== undefined ? { color: definition.fontColor } : {}), ...(size !== undefined ? { size } : {}) });
  }
  return null;
}

/** A font file the theme names, by its path in the theme. */
export function readThemeFont(loaded: LoadedIconTheme, path: string): Uint8Array | null {
  return readContained(loaded.root, join(loaded.dir, path), MAX_FONT_BYTES);
}

/**
 * The theme's fonts with their bytes in base64, as `checkFont` takes them: the companion's answer, and this
 * side's own fonts. A malformed font, or one with no source that can be read, is left out; past
 * `MAX_FONTS_BASE64` in all, the rest are too.
 */
export function encodeFonts(loaded: LoadedIconTheme): CompanionFont[] {
  const out: CompanionFont[] = [];
  let spent = 0;
  for (const raw of (Array.isArray(loaded.theme.fonts) ? loaded.theme.fonts : []).slice(0, MAX_FONTS) as unknown[]) {
    const { src, ...rest } = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    if (!Array.isArray(src)) continue;
    const sources = src.flatMap((source: unknown) => {
      const { path, format } = (typeof source === 'object' && source !== null ? source : {}) as Record<string, unknown>;
      const bytes = typeof path === 'string' && spent <= MAX_FONTS_BASE64 ? readThemeFont(loaded, path) : null;
      return bytes ? [{ format, data: Buffer.from(bytes).toString('base64') }] : [];
    });
    const font = checkFont({ ...rest, src: sources });
    if (!font || (spent += fontsSize([font])) > MAX_FONTS_BASE64) continue;
    out.push(font);
  }
  return out;
}
