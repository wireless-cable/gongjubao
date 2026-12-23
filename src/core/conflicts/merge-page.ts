import type { BlameColumn } from '../blame/columns';
import type { Wrap } from '../diff/word-wrap';
import type { CommentTokens } from '../commands/keys';

/**
 * The merge view's page data (REQ-CNF-040): shared by the host, which builds it, and the page,
 * which reads it — here, so the page's build never reaches the host's Node imports.
 */

/** What the page receives: the three stages and how to present them; the page merges them. */
export interface MergePageData {
  readonly path: string;
  /** Git's side in each column, from `merge.incomingSide` (REQ-CNF-040). */
  readonly leftSide: 'ours' | 'theirs';
  readonly stages: { readonly base: string; readonly ours: string; readonly theirs: string };
  readonly headings: { readonly ours: string; readonly theirs: string; readonly merged: string; readonly base: string };
  readonly labels: Record<'ours' | 'theirs', { take: string; deny: string; all: string; name: string }>;
  /** Tooltips naming the key bound to each (REQ-DIF-055); absent when none is. */
  readonly keys: Readonly<Record<'previous' | 'next' | 'takeLeft' | 'takeRight' | 'takeBoth', string | undefined>>;
  /** REQ-BLM-031: the Blame toggle's state when the view opens (`diff.showBlame`). */
  readonly showBlame: boolean;
  /** REQ-CNF-047: the working file, when it is a partial Save of this view's to resume from (`resumeModel`). */
  readonly resume?: string;
  /** REQ-CNF-047: `merge.conflictStyle` is `diff3` or `zdiff3`, so Save writes the base between the markers too. */
  readonly diff3: boolean;
  /** The file's `conflict-marker-size` (7 unless its attributes set one), which `resumeModel` reads at. */
  readonly markerSize: number;
  /** REQ-DIF-129: the sentence for a changed line too long to compare within itself, `{0}` its line; translated. */
  readonly longLine?: string;
}

/** REQ-ARC-031: what the host posts to the merge page. */
export type ToWebview =
  | { readonly type: 'retheme'; readonly generation: number }
  /** REQ-CNF-044: one column's colours, checked by the page before use. */
  | { readonly type: 'tokens'; readonly pane: number; readonly generation: number; readonly answer: unknown }
  /** A contributed key, through its command (REQ-DIF-055, REQ-CNF-042). */
  | { readonly type: 'key'; readonly action: 'previous' | 'next' | 'takeLeft' | 'takeRight' | 'takeBoth' }
  /** REQ-BLM-031: each column's blame by git side (the merged column has none), or why not. */
  | { readonly type: 'blame'; readonly panes: Readonly<Record<'ours' | 'theirs' | 'base' | 'merged', BlameColumn>> }
  /** REQ-DIF-107: how the columns wrap, checked by the page before use. */
  | { readonly type: 'wrap'; readonly wrap: Wrap }
  /** REQ-DIF-113: the editing keys (CodeMirror key → command) and the file's comment tokens, checked by the page. */
  | { readonly type: 'keys'; readonly keys: Readonly<Record<string, string>>; readonly comment: CommentTokens | undefined }
  /**
   * A Save wrote the file, which holds the view's state now. `changes`: the
   * page's edit count that Save was sent at, so a Save the host dropped (one already in flight) clears nothing.
   */
  /** `text`: the file as saved, when VS Code's save participants changed it. */
  | { readonly type: 'saved'; readonly changes: number; readonly text?: string }
  /** VS Code saved the file under merge with other text; the page says whether it holds unsaved work. */
  | { readonly type: 'fileSaved' }
  /**
   * REQ-DIF-118, REQ-DIF-119: `label`, the view's own write runs (*Saving…*); `reason`, another GongJuBao
   * git command runs in the repository. Either turns the write controls off; both null, idle. `refused`: the answer
   * to a press the host refused, whose reason is read out again (`WriteState`).
   */
  | { readonly type: 'busy'; readonly label: string | null; readonly reason: string | null; readonly tree?: boolean; readonly refused?: true };

/** REQ-ARC-031: what the merge page posts to the host, which checks every field all the same. */
export type FromWebview =
  /** REQ-DIF-107: the page has loaded and takes the word wrap. */
  | { readonly type: 'ready' }
  /** REQ-DIF-102: the find widget's history, kept per workspace by the host. */
  | { readonly type: 'findHistory'; readonly history: { readonly find: readonly string[]; readonly replace: readonly string[] } }
  /** Ctrl+click on a link in a column's text; the host checks the address. */
  | { readonly type: 'openLink'; readonly url: string }
  | { readonly type: 'requestTokens'; readonly pane: number; readonly from: number; readonly to: number; readonly generation: number }
  /** The merged text as it stands, and whether the user typed in it. */
  | { readonly type: 'edit'; readonly path: string; readonly text: string; readonly edited: boolean }
  /**
   * `path`: the file the page holds. The walk of REQ-CNF-033 reuses the tab,
   * and a second click on Save and Stage arriving after the next file opened would write the first
   * file's text into it; the host drops a message for another file than the one it has open.
   */
  | { readonly type: 'save' | 'save-stage'; readonly path: string; readonly text: string; readonly remaining: number; readonly changes: number }
  | { readonly type: 'cancel'; readonly path: string }
  /** REQ-BLM-031: the Blame toggle was turned on (the page keeps its state), and a click on an annotation. */
  | { readonly type: 'blame' }
  | { readonly type: 'showCommit'; readonly commit: string }
  | { readonly type: 'escape'; readonly path: string }
  /** The answer to `fileSaved`, from the page's own state at the moment it reads the question. */
  | { readonly type: 'fileSavedAnswer'; readonly path: string; readonly edited: boolean };
