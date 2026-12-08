import type * as vscode from 'vscode';
import { rebaseIdentity } from '../sequencer/sequencer';
import type { RecoveryPoint } from '../core/rewrite/recovery';

/** A rebase this extension started for a rewrite (REQ-RWR-005, REQ-RWR-004), so the views can say which. */
export interface RewriteMark {
  readonly kind: 'modify' | 'drop';
  /** The rewritten commit, full. */
  readonly commit: string;
  readonly subject: string;
  /** The commits after it that are replayed. */
  readonly later: number;
  /** Modify: the parent, where HEAD must be at Amend. */
  readonly parent?: string;
  /** Modify: the recovery point taken before it, for the done notification's Restore (REQ-RWR-063). */
  readonly point?: RecoveryPoint | null;
  /** Modify: the branch it was started on; HEAD is detached while it runs. */
  readonly branch?: string | null;
  /** Modify: the stashes kept across it, oldest first (Stash and Continue's, then Amend's), put back when it ends. */
  readonly asides?: readonly string[];
  /** The commit was on the upstream; the done notification offers Force Push…. */
  readonly pushed?: boolean;
  /** Modify: Amend has committed; what is left is git's replay. */
  readonly amended?: boolean;
}

const KEY = 'gongjubao.rewriteMarks';
const PUSHED_KEY = 'gongjubao.rewrittenPushed';

/**
 * The marks, per repository root, in `workspaceState` so a reload keeps them. A mark belongs to one rebase: it is kept
 * with that rebase's identity (`rebaseIdentity`, which an abort and a new rebase change) and dropped once another or
 * none is in progress. Nothing is written inside the git directory.
 */
export class RewriteMarks {
  /** `changed` runs once a mark is set or cleared, so the Changes header that names it is read again. */
  constructor(private readonly state: vscode.Memento, private readonly changed: () => void = () => undefined) {}

  private all(): Record<string, RewriteMark & { rebase: string }> {
    return { ...this.state.get<Record<string, RewriteMark & { rebase: string }>>(KEY, {}) };
  }

  /**
   * The mark of the rebase in progress in `root`, else undefined. A stale one is kept for `ended`, which alone lets
   * it go, so its stashes are put back and the message view let go.
   */
  get(root: string, gitDir: string): RewriteMark | undefined {
    const mark = this.all()[root];
    return mark && rebaseIdentity(gitDir) === mark.rebase ? mark : undefined;
  }

  /** The marks whose rebase has ended (aborted, or finished elsewhere), let go and handed back once. */
  ended(gitDirOf: (root: string) => string | undefined, busy: (root: string) => boolean = () => false): Array<RewriteMark & { root: string }> {
    const all = this.all();
    const gone = Object.entries(all).filter(([root, mark]) => {
      if (busy(root)) return false;
      const gitDir = gitDirOf(root);
      return gitDir === undefined || rebaseIdentity(gitDir) !== mark.rebase;
    });
    if (gone.length === 0) return [];
    for (const [root] of gone) delete all[root];
    void this.state.update(KEY, all);
    return gone.map(([root, mark]) => ({ ...mark, root }));
  }

  /** Mark the rebase now in progress in `root`; false when none is. */
  async set(root: string, gitDir: string, mark: RewriteMark): Promise<boolean> {
    const rebase = rebaseIdentity(gitDir);
    if (rebase === null) return false;
    await this.state.update(KEY, { ...this.all(), [root]: { ...mark, rebase } });
    this.changed();
    return true;
  }

  /**
   * A Modify or Drop was let rewrite a commit on `branch`'s upstream, then at `tracking`. A push of
   * the branch rejected while the upstream is still there is this rewrite's (`Pusher.rewritten`).
   */
  async rewritingPushed(root: string, branch: string, tracking: string): Promise<void> {
    const all = this.state.get<string[]>(PUSHED_KEY, []).filter((entry) => !entry.startsWith(`${root}\0${branch}\0`));
    await this.state.update(PUSHED_KEY, [...all.slice(-49), `${root}\0${branch}\0${tracking}`]);
  }

  rewrotePushed(root: string, branch: string, tracking: string): boolean {
    return this.state.get<string[]>(PUSHED_KEY, []).includes(`${root}\0${branch}\0${tracking}`);
  }

  async clear(root: string): Promise<void> {
    const all = this.all();
    delete all[root];
    await this.state.update(KEY, all);
    this.changed();
  }
}
