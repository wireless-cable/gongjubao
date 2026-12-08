/**
 * REQ-CMT-093: a Changes row's icon from the user's file icon theme,
 * resolved as VS Code resolves it. Pure: the host reads the theme and its files, this decides which definition a
 * row takes and writes the theme's fonts as CSS.
 *
 * ponytail: names only. VS Code also matches `fileNames` and `folderNames` against `parent/name` paths and
 * `fileExtensions` against `parent/ext`; no theme the team uses relies on it. Upgrade path: pass the parent
 * folders and try `dir/name` before `name`.
 */

export type Variant = 'dark' | 'light' | 'highContrast';

interface Associations {
  file?: string;
  folder?: string;
  folderExpanded?: string;
  rootFolder?: string;
  rootFolderExpanded?: string;
  fileNames?: Record<string, string>;
  fileExtensions?: Record<string, string>;
  languageIds?: Record<string, string>;
  folderNames?: Record<string, string>;
  folderNamesExpanded?: Record<string, string>;
}

export interface IconDefinition { iconPath?: string; fontCharacter?: string; fontColor?: string; fontSize?: string; fontId?: string }
export interface IconFont { id: string; src: { path: string; format: string }[]; weight?: string; style?: string; size?: string }

export interface IconTheme extends Associations {
  iconDefinitions: Record<string, IconDefinition>;
  fonts?: IconFont[];
  light?: Associations;
  highContrast?: Associations;
}

export type IconTarget =
  | { kind: 'file'; name: string; languageId?: string | undefined }
  | { kind: 'folder'; name: string; expanded: boolean; root?: boolean };

/** `map[name]` when the map holds it itself: a file named `constructor` or `__proto__` is not a prototype member. */
const own = (map: Record<string, string> | undefined, name: string): string | undefined =>
  map !== undefined && Object.hasOwn(map, name) ? map[name] : undefined;

/** The definition id a row takes, or undefined when the theme names none for it. */
export function iconIdFor(theme: IconTheme, variant: Variant, target: IconTarget): string | undefined {
  const sections = [variant === 'dark' ? undefined : theme[variant], theme].filter((each): each is Associations => each !== undefined);
  const first = (pick: (section: Associations) => string | undefined) => {
    for (const section of sections) {
      const found = pick(section);
      if (typeof found === 'string') return found;
    }
    return undefined;
  };
  const name = target.name.toLowerCase();
  if (target.kind === 'folder') {
    return first((section) => own(target.expanded ? section.folderNamesExpanded : section.folderNames, name))
      ?? (target.root ? first((section) => (target.expanded ? section.rootFolderExpanded ?? section.rootFolder : section.rootFolder)) : undefined)
      ?? first((section) => (target.expanded ? section.folderExpanded ?? section.folder : section.folder));
  }
  const extensions = name.split('.').slice(1).map((_, index, parts) => parts.slice(index).join('.'));
  return first((section) => own(section.fileNames, name))
    ?? extensions.map((extension) => first((section) => own(section.fileExtensions, extension))).find((each) => each !== undefined)
    ?? (target.languageId === undefined ? undefined : first((section) => own(section.languageIds, target.languageId!)))
    ?? first((section) => section.file);
}

/** The language a file name has, from the languages the extensions contribute: by file name, then by extension. */
export function languageOf(languages: readonly { id: string; filenames?: string[]; extensions?: string[] }[], fileName: string): string | undefined {
  const name = fileName.toLowerCase();
  const byName = languages.find((language) => language.filenames?.some((each) => each.toLowerCase() === name));
  if (byName) return byName.id;
  let best: { id: string; length: number } | undefined;
  for (const language of languages) {
    for (const extension of language.extensions ?? []) {
      const ext = extension.toLowerCase();
      if (name.endsWith(ext) && ext.length > (best?.length ?? 0)) best = { id: language.id, length: ext.length };
    }
  }
  return best?.id;
}

const FONT_TYPES: Record<string, string> = { woff: 'font/woff', woff2: 'font/woff2', truetype: 'font/ttf', opentype: 'font/otf' };

/**
 * The theme's fonts as `@font-face` rules carrying their bytes (nothing by URL), the family
 * `ij-icon-<id>`. `read` answers a font file's bytes by its path in the theme, or undefined when it cannot.
 */
export function fontFaceCss(fonts: readonly IconFont[] | undefined, read: (path: string) => Uint8Array | undefined): string {
  return (fonts ?? []).flatMap((font) => {
    const sources = font.src.flatMap((source) => {
      const bytes = read(source.path);
      if (!bytes) return [];
      const type = FONT_TYPES[source.format] ?? 'application/octet-stream';
      return [`url('data:${type};base64,${Buffer.from(bytes).toString('base64')}') format('${source.format}')`];
    });
    if (sources.length === 0) return [];
    const extra = [font.weight ? ` font-weight: ${font.weight};` : '', font.style ? ` font-style: ${font.style};` : ''].join('');
    return [`@font-face { font-family: 'ij-icon-${font.id}'; src: ${sources.join(', ')};${extra} }`];
  }).join('\n');
}
