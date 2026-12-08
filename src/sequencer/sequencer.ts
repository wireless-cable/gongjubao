import * as vscode from 'vscode';
import { mkdirSync, writeFileSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { sequencerEnvironment, captureEnvironment, queuedMessages } from '../core/rewrite/sequencer-env';

/**
 * Prepares the scratch directory a rebase reads its instructions from (REQ-RWR-047).
 *
 * One directory per rebase, removed afterwards. It holds the exact todo REQ-RWR-043 showed
 * the user and the messages any `reword` rows will need, both written *before* git starts —
 * so nothing has to answer the helper while the rebase is running.
 */
export class Sequencer {
  constructor(private readonly storage: vscode.Uri, private readonly extension: vscode.Uri) {}

  /**
   * Write the instructions and hand back the environment.
   *
   * The caller disposes it; a directory left behind would be read by the *next* rebase,
   * which is a worse failure than not cleaning up.
   */
  /** Phase one: read the todo git would have used, without running the rebase. */
  capture(): { env: Record<string, string>; read: () => string; dispose: () => void } {
    const directory = join(this.storage.fsPath, `capture-${Date.now()}`);
    mkdirSync(directory, { recursive: true });
    const capturePath = join(directory, 'captured');
    const env = captureEnvironment(this.paths(directory), capturePath);
    return {
      env,
      read: () => readFileSync(capturePath, 'utf8'),
      dispose: () => rmSync(directory, { recursive: true, force: true }),
    };
  }

  private paths(directory: string) {
    return {
      execPath: process.execPath,
      helperPath: vscode.Uri.joinPath(this.extension, 'out', 'rebase-helper.js').fsPath,
      directory,
    };
  }

  /**
   * A planned rebase that stopped (a conflict, an `edit`) keeps its plan,
   * the reworded messages and the editor wiring, until it ends, so Continue applies them as the
   * uninterrupted rebase would have. Keyed by repository root, and tied to that one rebase: otherwise an abort and a new rebase within one refresh leave the old plan answering the new one.
   */
  private readonly held = new Map<string, { plan: { env: Record<string, string>; dispose: () => void }; todo: string; rebase: string }>();

  keep(root: string, gitDir: string, plan: { env: Record<string, string>; dispose: () => void }, todo: string): void {
    const rebase = rebaseIdentity(gitDir);
    const before = this.held.get(root);
    if (before && before.plan !== plan) before.plan.dispose();
    if (rebase === null) {
      plan.dispose();
      this.held.delete(root);
      return;
    }
    this.held.set(root, { plan, todo, rebase });
  }

  /**
   * The plan a stopped planned rebase in `root` continues with: its environment and its todo.
   * Undefined when none is held or the rebase in progress is another one; that plan is let go.
   */
  planned(root: string, gitDir: string): { env: Record<string, string>; todo: string } | undefined {
    const held = this.held.get(root);
    if (!held) return undefined;
    if (rebaseIdentity(gitDir) !== held.rebase) {
      held.plan.dispose();
      this.held.delete(root);
      return undefined;
    }
    return { env: held.plan.env, todo: held.todo };
  }

  /** Let go of every held plan whose rebase has ended (or whose repository is gone). */
  releaseEnded(rebasing: (root: string) => boolean): void {
    for (const [root, held] of this.held) {
      if (rebasing(root)) continue;
      held.plan.dispose();
      this.held.delete(root);
    }
  }

  prepare(todo: string, messages: readonly (readonly [string, string])[]): { env: Record<string, string>; dispose: () => void } {
    const directory = join(this.storage.fsPath, `rebase-${Date.now()}`);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, 'todo'), todo, 'utf8');
    if (messages.length > 0) writeFileSync(join(directory, 'messages'), queuedMessages(messages), 'utf8');

    const env = sequencerEnvironment(this.paths(directory));
    return { env, dispose: () => rmSync(directory, { recursive: true, force: true }) };
  }
}

/**
 * Which rebase is in progress, from `rebase-merge/onto`, which git writes once when a
 * rebase starts and never again: its inode and its times to the nanosecond. An abort and a new
 * rebase with the same onto, head and todo write a new file, which content alone cannot tell
 * apart. Null when no rebase-merge rebase is in progress.
 */
export function rebaseIdentity(gitDir: string): string | null {
  try {
    const stat = statSync(join(gitDir, 'rebase-merge', 'onto'), { bigint: true });
    return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}:${stat.mtimeNs}:${stat.ctimeNs}`;
  } catch {
    return null;
  }
}
