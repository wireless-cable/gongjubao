import * as vscode from 'vscode';
import {
  parseConflicts, mayHaveMarkers, shouldContributeLenses, LENS_ACTIONS, BUILT_IN_CODE_LENS_SETTING,
} from '../core/conflicts/markers';

/**
 * Conflict decorations and CodeLens in an ordinary editor (REQ-CNF-020, REQ-CNF-021).
 *
 * REQ-CNF-021 is the interesting half, and it collides with REQ-ARC-003 until you notice
 * that the built-in `merge-conflict` extension **ships inside VS Code** — verified in
 * `resources/app/extensions/merge-conflict`. Its presence is therefore not something that
 * varies, so honouring REQ-CNF-021 does not require inspecting installed extensions, which
 * REQ-ARC-003 forbids and the build gate rejects. Only `merge-conflict.codeLens.enabled`
 * varies, and it defaults to `true` — so **standing down is the normal case**, and
 * contributing is what happens for a user who turned the built-in's lenses off.
 *
 * The decorations are contributed either way: the built-in draws its own backgrounds, but
 * losing the current/incoming tint when the user disables its lenses would be a worse outcome
 * than a little overlap, and REQ-CNF-021 speaks only about CodeLens.
 */
export class ConflictLenses implements vscode.CodeLensProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChangeCodeLenses = this.changed.event;

  private readonly current = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor('merge.currentContentBackground'),
    isWholeLine: true,
  });
  private readonly incoming = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor('merge.incomingContentBackground'),
    isWholeLine: true,
  });
  private readonly base = vscode.window.createTextEditorDecorationType({
    backgroundColor: new vscode.ThemeColor('merge.commonContentBackground'),
    isWholeLine: true,
  });

  private readonly subscriptions: vscode.Disposable[] = [];

  /**
   * Each document's size, asked once rather than per keystroke (a line that starts `<< EOF` ran
   * `git check-attr` on every edit). Dropped when the active editor changes or a `.gitattributes` does.
   * ponytail: `.git/info/attributes` and `core.attributesFile` are not watched; their edits apply at the
   * next editor switch.
   */
  private readonly sizes = new Map<string, Promise<number>>();

  /** `sizeAt`: the document's `conflict-marker-size` (7 for a file in no repository). */
  constructor(private readonly sizeAt: (uri: vscode.Uri) => Promise<number>) {
    const attributes = vscode.workspace.createFileSystemWatcher('**/.gitattributes');
    const forget = () => {
      this.sizes.clear();
      this.changed.fire();
      void this.decorate(vscode.window.activeTextEditor);
    };
    this.subscriptions.push(
      attributes, attributes.onDidCreate(forget), attributes.onDidChange(forget), attributes.onDidDelete(forget),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration(BUILT_IN_CODE_LENS_SETTING)) this.changed.fire();
      }),
      vscode.window.onDidChangeActiveTextEditor((editor) => {
        this.sizes.clear();
        void this.decorate(editor);
      }),
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (event.document === vscode.window.activeTextEditor?.document) {
          void this.decorate(vscode.window.activeTextEditor);
        }
      }),
    );
    void this.decorate(vscode.window.activeTextEditor);
  }

  /**
   * REQ-CNF-021: one set of actions per block, not two.
   *
   * Decided from the setting alone. `vscode.extensions.getExtension` would answer the
   * question more directly and is exactly what REQ-ARC-003 forbids — behaviour must not turn
   * on which extensions are present — and the build gate rejects the call outright. It is not
   * needed here: `merge-conflict` ships inside VS Code, so only its setting varies.
   */
  private get allowed(): boolean {
    return shouldContributeLenses({
      codeLensEnabled: vscode.workspace.getConfiguration().get<boolean>(BUILT_IN_CODE_LENS_SETTING) ?? true,
    });
  }

  /** The document's conflict blocks at its file's marker size; git is asked only when a line could open one. */
  private async chunks(document: vscode.TextDocument) {
    const text = document.getText();
    if (!mayHaveMarkers(text)) return [];
    const key = document.uri.toString();
    let size = this.sizes.get(key);
    if (!size) this.sizes.set(key, size = this.sizeAt(document.uri));
    return parseConflicts(text, await size);
  }

  async provideCodeLenses(document: vscode.TextDocument): Promise<vscode.CodeLens[]> {
    if (!this.allowed) return [];
    const version = document.version;
    const chunks = await this.chunks(document);
    // Drawn for the text it read: an edit meanwhile gets lenses of its own.
    if (document.version !== version) return [];
    return chunks.flatMap((chunk) => {
      const range = new vscode.Range(chunk.start, 0, chunk.start, 0);
      return LENS_ACTIONS.map((action) => new vscode.CodeLens(range, {
        title: action.title,
        command: action.id === 'merge' ? 'gongjubao.openMergeEditor' : 'gongjubao.resolveChunk',
        // The version: a lens drawn before an edit refuses rather than resolving whatever block
        // now starts on its line.
        arguments: [document.uri, chunk.start, action.id, document.version],
      }));
    });
  }

  /** REQ-CNF-020: current, incoming and base regions tinted apart. */
  async decorate(editor: vscode.TextEditor | undefined): Promise<void> {
    if (!editor) return;
    const version = editor.document.version;
    const chunks = await this.chunks(editor.document);
    // A later edit's own call draws its text; this one's ranges would be for the old lines.
    if (editor.document.version !== version) return;
    const currentRanges: vscode.Range[] = [];
    const incomingRanges: vscode.Range[] = [];
    const baseRanges: vscode.Range[] = [];

    for (const chunk of chunks) {
      const oursEnd = chunk.start + chunk.ours.length;
      currentRanges.push(new vscode.Range(chunk.start + 1, 0, oursEnd, 0));
      if (chunk.base !== null) {
        baseRanges.push(new vscode.Range(oursEnd + 1, 0, oursEnd + 1 + chunk.base.length, 0));
      }
      incomingRanges.push(new vscode.Range(chunk.end - chunk.theirs.length, 0, chunk.end, 0));
    }

    editor.setDecorations(this.current, currentRanges);
    editor.setDecorations(this.incoming, incomingRanges);
    editor.setDecorations(this.base, baseRanges);
  }

  dispose(): void {
    this.changed.dispose();
    this.current.dispose();
    this.incoming.dispose();
    this.base.dispose();
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}
