import * as vscode from 'vscode';
import { fontFaceCss, iconIdFor, languageOf, type IconTarget, type IconTheme, type Variant } from '../core/changes/icon-theme';
import type { PageIcon } from '../core/changes/rows';
import { companionFonts, GrammarBudget, MAX_ICONS_ASKED } from '../core/theme/companion';
import type { CompanionClient } from '../theme/companion-client';
import { encodeFonts, encodeIcon, findIconTheme, type LoadedIconTheme } from '../theme/icon-files';

/** The theme in use: its associations, its fonts as CSS, and each definition as drawn, null when it has none. */
interface Loaded { theme: IconTheme; fontFaces: string; definitions: Map<string, PageIcon | null>; encode: ((id: string) => PageIcon | null) | null }

/**
 * REQ-CMT-093: the user's file icon theme (`workbench.iconTheme`), read from the extension that contributes it,
 * for the Changes page. Everything travels inside the page's messages: an image as a data URI, a font as
 * an `@font-face` of its bytes, so the page loads nothing by URL. With no theme, `null`, or one that cannot be
 * read, every answer is null and the page draws its own file and folder glyphs. A change of icon theme, of
 * colour theme (its light and high contrast sections) or of the installed extensions fires `onDidChange`.
 *
 * In a remote session (WSL) the icon theme is installed on the local side, which this side cannot
 * see, so the companion is asked first: once for the associations and fonts, then for the definitions the
 * rows name, a batch at a time. Until a definition comes the row keeps the page's glyph, and each answer
 * redraws. This side's own theme is the fallback, for one installed in the remote.
 */
export class FileIcons implements vscode.Disposable {
  private loaded: Loaded | null | undefined;
  /** The companion's theme is being asked for. */
  private asking = false;
  /** Ids waiting for the companion's next `icons` call. */
  private readonly wanted = new Set<string>();
  private languages: { id: string; filenames?: string[]; extensions?: string[] }[] | undefined;
  /**
   * The images held for the theme in use, the companion's or this side's, until the theme changes (100 local images of 512 KiB were 67 MiB). Past it an image is null: the page's glyph.
   */
  private readonly images = new GrammarBudget(16 * 1024 * 1024);
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;
  private readonly subscriptions: vscode.Disposable[];

  constructor(private readonly companion?: CompanionClient) {
    const reset = () => {
      this.loaded = undefined;
      this.images.reset();
      this.languages = undefined;
      this.wanted.clear();
      this.changed.fire();
    };
    this.subscriptions = [
      vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration('workbench.iconTheme')) reset(); }),
      vscode.window.onDidChangeActiveColorTheme(() => this.changed.fire()),
      vscode.extensions.onDidChange(reset),
      ...(companion ? [companion.onDidInstall(reset)] : []),
      this.changed,
    ];
  }

  get variant(): Variant {
    const kind = vscode.window.activeColorTheme.kind;
    return kind === vscode.ColorThemeKind.HighContrast || kind === vscode.ColorThemeKind.HighContrastLight ? 'highContrast'
      : kind === vscode.ColorThemeKind.Light ? 'light' : 'dark';
  }

  /** The definition id a row takes from the theme, or null for the page's own glyph. */
  idFor(target: { kind: 'file'; name: string } | { kind: 'folder'; name: string; expanded: boolean }): string | null {
    const loaded = this.load();
    if (!loaded) return null;
    const full: IconTarget = target.kind === 'file' ? { ...target, languageId: languageOf(this.languagesNow(), target.name) } : target;
    const id = iconIdFor(loaded.theme, this.variant, full) ?? null;
    // The companion's definitions are not known yet: the id is kept, and `definitions` asks for it.
    return id !== null && (!loaded.encode || this.definition(loaded, id) !== null) ? id : null;
  }

  /** The definitions `ids` name, as the page draws them; from the companion, those it has answered so far. */
  definitions(ids: Iterable<string>): Record<string, PageIcon> {
    const loaded = this.load();
    // No prototype: a theme's id may be `__proto__`.
    const out: Record<string, PageIcon> = Object.create(null);
    if (!loaded) return out;
    for (const id of ids) {
      const icon = this.definition(loaded, id);
      if (icon) out[id] = icon;
      else if (icon === undefined) this.wanted.add(id);
    }
    if (this.wanted.size > 0) void this.fetchIcons(loaded);
    return out;
  }

  /** The theme loaded now, the same object until it changes: the page keeps its icons while it is. */
  get current(): object | null {
    return this.load();
  }

  /** The theme's fonts as CSS, '' with none. */
  get fontFaces(): string {
    return this.load()?.fontFaces ?? '';
  }

  /** A definition: drawn, null when the theme has none, undefined while the companion has not said. */
  private definition(loaded: Loaded, id: string): PageIcon | null | undefined {
    if (!loaded.definitions.has(id) && loaded.encode) loaded.definitions.set(id, this.held(loaded.encode(id)));
    return loaded.definitions.get(id);
  }

  private load(): Loaded | null {
    if (this.loaded !== undefined) return this.loaded;
    const id = vscode.workspace.getConfiguration('workbench').get<string | null>('iconTheme');
    if (!id) return (this.loaded = null);
    if (this.companion?.asking) {
      // Null until the companion answers; its answer, or this side's theme when it has none, then redraws.
      if (!this.asking) void this.askCompanion(id);
      return null;
    }
    return (this.loaded = this.local(id));
  }

  /** This side's own theme `id`, read from disk. */
  private local(id: string): Loaded | null {
    const found = findIconTheme(vscode.extensions.all.map((each) => ({ extensionPath: each.extensionPath, packageJSON: each.packageJSON })), id);
    if (!found) return null;
    const theme: LoadedIconTheme = found;
    // The fonts as the companion sends them, through the same checks.
    const { fonts, read } = companionFonts(encodeFonts(theme));
    return { theme: found.theme, definitions: new Map(), encode: (each) => encodeIcon(theme, each), fontFaces: fontFaceCss(fonts, read) };
  }

  private async askCompanion(id: string): Promise<void> {
    this.asking = true;
    try {
      const answer = await this.companion!.iconTheme(id);
      if (this.loaded !== undefined || vscode.workspace.getConfiguration('workbench').get('iconTheme') !== id) return;
      if (answer) {
        const { fonts, read } = companionFonts(answer.fonts);
        this.loaded = { theme: answer.theme, fontFaces: fontFaceCss(fonts, read), definitions: new Map(), encode: null };
      } else {
        this.loaded = this.local(id);
      }
    } finally {
      this.asking = false;
    }
    if (this.loaded) this.changed.fire();
  }

  private fetching = false;

  /** Ask the companion for the ids wanted, at most `MAX_ICONS_ASKED` at a time, and redraw with each answer. */
  private async fetchIcons(loaded: Loaded): Promise<void> {
    if (this.fetching || !this.companion) return;
    this.fetching = true;
    try {
      while (this.wanted.size > 0 && this.loaded === loaded) {
        const batch = [...this.wanted].slice(0, MAX_ICONS_ASKED);
        for (const id of batch) this.wanted.delete(id);
        const answer = await this.companion.icons(batch);
        // Unanswered (no companion now, or a refused answer): the page's glyphs, not a loop of questions.
        for (const id of batch) loaded.definitions.set(id, this.held(answer?.get(id) ?? null));
        if (this.loaded === loaded) this.changed.fire();
      }
    } finally {
      this.fetching = false;
    }
  }

  /** `icon`, or null when it is an image past the budget. */
  private held(icon: PageIcon | null): PageIcon | null {
    return icon && 'uri' in icon && !this.images.take(icon.uri.length) ? null : icon;
  }

  private languagesNow() {
    this.languages ??= vscode.extensions.all.flatMap((extension) =>
      (extension.packageJSON?.contributes?.languages ?? []) as { id: string; filenames?: string[]; extensions?: string[] }[]);
    return this.languages;
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}
