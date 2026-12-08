import * as vscode from 'vscode';
import { paneContent, scrollTarget } from '../core/blame/pane';

/**
 * Blame in a pane beside the file, scroll-synchronised (REQ-BLM-025).
 *
 * **Why a pane at all.** The report was *"annotate … not inline with the code if possible"*,
 * and neither of the cheaper routes delivers it. A `before` attachment — which is what this
 * extension's column does, and what *Just Blame* does — is part of the text flow and pushes
 * the code right; copying another extension's formatting changes what is in the column, never
 * where it is. The real gutter cannot hold text: VS Code positions each glyph-margin
 * decoration at `glyphMarginLeft + laneIndex * lineHeight` and sizes the margin at
 * `glyphMarginDecorationLaneCount * lineHeight`, so it is a row of squares one line-height
 * wide, about 19 px, with no width to set. That leaves a second editor, which is what this is.
 *
 * The file's own editor is left untouched — no decorations, no attachments, so a line's first
 * character sits exactly where it sits with blame off, which is REQ-BLM-025's acceptance.
 *
 * **What it costs, stated rather than discovered:**
 *
 * - An editor group. `ViewColumn.Beside` puts the annotations to the *right* of the code;
 *   VS Code has no "open in the group to the left", and moving groups around under the user
 *   is worse than a side that does not match the reference implementation's.
 * - Word wrap. The alignment is *line n of the pane is line n of the file*, and a wrapped
 *   line in either editor breaks it. `editor.wordWrap` is per language rather than per
 *   editor, so this cannot switch it off for the pane alone; the annotations are short and
 *   the failure is visible rather than silent.
 */
export const BLAME_SCHEME = 'gongjubao-blame';

/** One row of the pane: the text, and the colours it carries from REQ-BLM-003 and REQ-BLM-022. */
export interface PaneRow {
  readonly text: string;
  /** A contributed colour id, or `null` for the default foreground. */
  readonly colour: string | null;
  /** REQ-BLM-003's age tint, 0 (oldest) to 1 (newest); `null` when the mode has no gradient. */
  readonly shade: number | null;
  readonly hover?: vscode.MarkdownString;
}

export class BlamePane implements vscode.TextDocumentContentProvider, vscode.Disposable {
  private readonly contents = new Map<string, string>();
  /** The rows last rendered, so the decorations can be re-applied to a re-opened editor. */
  private readonly rows = new Map<string, readonly PaneRow[]>();
  private readonly decorations = new Map<string, vscode.TextEditorDecorationType[]>();
  /**
   * What is in flight for each file, so a close cannot overtake the open it is closing.
   *
   * `render` does not wait for the pane — drawing the column never waited for anything, and a
   * blame that waited on an editor opening would be slower for the mode that does not use one
   * — so `show` returns before the tab exists. A toggle-off arriving in that window would otherwise
   * find no tab, close nothing, and leave the pane open behind the annotations it belongs to.
   * Measured by `IT-BLM-025`, which toggles immediately after annotating.
   */
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly changed = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.changed.event;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor() {
    this.subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider(BLAME_SCHEME, this),
      this.changed,
      // REQ-BLM-025's *synchronised*, and the only event that carries a scroll. It fires for
      // whichever editor moved, so one subscription drives both directions: the pane follows
      // the code and the code follows the pane, and `scrollTarget` is what stops that being a
      // loop.
      vscode.window.onDidChangeTextEditorVisibleRanges((event) => this.follow(event.textEditor)),
    );
  }

  /**
   * **Keyed on the source in the query, not on the whole uri.**
   *
   * `Uri.toString()` percent-encodes, and the uri VS Code hands back to a provider is not
   * guaranteed to be character-identical to the one that was opened — measured here as a pane
   * that opened with the right tab title and no content at all, because the lookup missed by
   * an encoded space. The query is the source document's uri and survives the round trip.
   */
  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.contents.get(uri.query) ?? '';
  }

  /** The pane's document for a file — one per file, so re-annotating reuses the same tab. */
  private uriFor(source: vscode.Uri): vscode.Uri {
    const name = source.path.split('/').at(-1) ?? 'file';
    // The source in the query, so `follow` can pair the two editors from either side without
    // keeping a map that a closed tab would leave stale.
    return vscode.Uri.from({ scheme: BLAME_SCHEME, path: `${name} (blame)`, query: source.toString() });
  }

  /** Show, or refresh, the annotations for `editor` in the pane beside it. */
  async show(editor: vscode.TextEditor, rows: readonly PaneRow[]): Promise<void> {
    const key = editor.document.uri.toString();
    const work = this.reveal(editor, rows, key);
    this.inFlight.set(key, work.catch(() => undefined));
    return work;
  }

  private async reveal(
    editor: vscode.TextEditor,
    rows: readonly PaneRow[],
    key: string,
  ): Promise<void> {
    const uri = this.uriFor(editor.document.uri);
    this.contents.set(key, paneContent(rows.map((row) => row.text)));
    this.rows.set(key, rows);
    // Fired before the document is opened as well as after: `openTextDocument` on a uri the
    // provider has already answered for returns the *cached* document, so a second annotate
    // of the same file would show the first one's rows without this.
    this.changed.fire(uri);

    const document = await vscode.workspace.openTextDocument(uri);
    const pane = await vscode.window.showTextDocument(document, {
      viewColumn: vscode.ViewColumn.Beside,
      // The user asked for blame, not for their cursor to move out of the file they are
      // reading. Every action on the annotations is still theirs to reach.
      preserveFocus: true,
      preview: false,
    });
    this.paint(pane, rows);
    // The pane opens at the top; the file is wherever the user left it.
    this.follow(editor);
  }

  /** REQ-BLM-022: an author's colour, applied to the pane's own lines. */
  private paint(pane: vscode.TextEditor, rows: readonly PaneRow[]): void {
    const key = pane.document.uri.query;
    for (const type of this.decorations.get(key) ?? []) type.dispose();

    // One decoration type per appearance, not per line: a type applied to many ranges is
    // cheap, and one per line is what makes a long file crawl.
    const byAppearance = new Map<string, { colour: string | null; shade: number | null;
      options: vscode.DecorationOptions[] }>();
    rows.forEach((row, index) => {
      const options: vscode.DecorationOptions = {
        range: new vscode.Range(index, 0, index, row.text.length),
        ...(row.hover ? { hoverMessage: row.hover } : {}),
      };
      const appearance = `${row.colour ?? ''}\u001f${row.shade === null ? '' : row.shade.toFixed(2)}`;
      const existing = byAppearance.get(appearance);
      if (existing) existing.options.push(options);
      else byAppearance.set(appearance, { colour: row.colour, shade: row.shade, options: [options] });
    });

    const types: vscode.TextEditorDecorationType[] = [];
    for (const { colour, shade, options } of byAppearance.values()) {
      const type = vscode.window.createTextEditorDecorationType({
        color: new vscode.ThemeColor(colour ?? 'editorLineNumber.foreground'),
        // REQ-BLM-003's gradient, and the same alpha-over-the-background trick the column
        // uses: a literal colour would be wrong in half the themes, and REQ-ARC-032 forbids
        // one anyway.
        ...(shade === null
          ? {}
          : { backgroundColor: `rgba(127,127,127,${(0.25 * (1 - shade)).toFixed(2)})` }),
      });
      types.push(type);
      pane.setDecorations(type, options);
    }
    this.decorations.set(key, types);
  }

  /**
   * Scroll whichever editor is the follower to where the leader is.
   *
   * `visibleTextEditors` rather than a remembered pair: the pane can be closed, moved to
   * another group, or split, and a map of editors would be describing a layout that no longer
   * exists. The uri's query is what pairs them, so the pairing survives all three.
   */
  private follow(leader: vscode.TextEditor): void {
    const [pane, code] = leader.document.uri.scheme === BLAME_SCHEME
      ? [leader, this.editorFor(vscode.Uri.parse(leader.document.uri.query))]
      : [this.paneFor(leader.document.uri), leader];
    if (!pane || !code) return;

    const follower = leader === pane ? code : pane;
    const top = leader.visibleRanges[0]?.start.line;
    if (top === undefined) return;
    const target = scrollTarget(top, follower.visibleRanges[0]?.start.line ?? 0);
    if (target === null) return;
    follower.revealRange(
      new vscode.Range(target, 0, target, 0),
      vscode.TextEditorRevealType.AtTop,
    );
  }

  private editorFor(uri: vscode.Uri): vscode.TextEditor | undefined {
    return vscode.window.visibleTextEditors.find(
      (editor) => editor.document.uri.toString() === uri.toString(),
    );
  }

  /**
   * By scheme and query, for the same reason `provideTextDocumentContent` is keyed that way:
   * a freshly built uri and the one VS Code holds are not guaranteed to be
   * character-identical once encoded, and a pane found by string comparison was a pane that
   * silently stopped scrolling.
   */
  private paneFor(source: vscode.Uri): vscode.TextEditor | undefined {
    return vscode.window.visibleTextEditors.find((editor) =>
      editor.document.uri.scheme === BLAME_SCHEME && editor.document.uri.query === source.toString());
  }

  /** Close the pane for a file, if one is open. */
  async close(source: vscode.Uri): Promise<void> {
    const key = source.toString();
    // The open this is closing may still be on its way; see `inFlight`.
    await this.inFlight.get(key);
    this.inFlight.delete(key);
    for (const type of this.decorations.get(key) ?? []) type.dispose();
    this.decorations.delete(key);
    this.contents.delete(key);
    this.rows.delete(key);

    // `tabGroups` rather than `closeActiveEditor`: the pane is deliberately never focused,
    // so the command that closes "the active editor" would close the user's file instead.
    const tabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs).filter((tab) =>
      tab.input instanceof vscode.TabInputText
      && tab.input.uri.scheme === BLAME_SCHEME && tab.input.uri.query === key);
    if (tabs.length > 0) await vscode.window.tabGroups.close(tabs, true);
  }

  dispose(): void {
    for (const types of this.decorations.values()) for (const type of types) type.dispose();
    this.decorations.clear();
    this.contents.clear();
    this.rows.clear();
    for (const subscription of this.subscriptions) subscription.dispose();
    this.subscriptions.length = 0;
  }
}
