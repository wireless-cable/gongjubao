import * as vscode from 'vscode';
import {
  ALL_REPOSITORIES, reconcileScope, sameScope, scopeRoot, scopeRoots, type RepositoryScope,
} from '../core/workspace/scope';

/**
 * The one answer to "which repository are we looking at" (REQ-LOG-106, REQ-TW-004).
 *
 * The scope machinery already existed in `core/workspace/scope.ts`, but only the
 * Repositories view consulted it — and only to narrow *its own list*. Selecting a
 * repository changed nothing anywhere else.
 *
 * REQ-TW-004 governs what a scope may do, and its rules are why this holds a value and
 * raises an event rather than handing anyone a filtered model: **the combined view is the
 * default**, applying a scope must not change the shape of any tree, and clearing it must
 * restore the combined view exactly. Each consumer filters its own inputs. Nothing here
 * can reshape a tree, because it never touches one.
 */
export class ScopeHolder implements vscode.Disposable {
  private value: RepositoryScope = ALL_REPOSITORIES;
  private readonly changed = new vscode.EventEmitter<RepositoryScope>();
  readonly onDidChangeScope = this.changed.event;

  get current(): RepositoryScope {
    return this.value;
  }

  /** The workspace path the scope names, or `null` for the combined view. */
  get root(): string | null {
    return scopeRoot(this.value);
  }

  set(scope: RepositoryScope): void {
    // `sameScope` rather than a root comparison: two different multi-selections both answer
    // `null` to `scopeRoot`, so comparing that would swallow every change between them.
    if (sameScope(scope, this.value)) return;
    this.value = scope;
    this.changed.fire(scope);
  }

  /** REQ-TW-021: every root the scope selects, resolved against what exists now. */
  roots(all: readonly string[]): readonly string[] {
    return scopeRoots(this.value, all);
  }

  /** REQ-LOG-106: clearing the selection clears the scope. */
  clear(): void {
    this.set(ALL_REPOSITORIES);
  }

  /**
   * Drop a scope whose repository has gone.
   *
   * A closed folder must not leave every surface filtered to a repository that no longer
   * exists — which would look exactly like "everything disappeared".
   */
  reconcile(roots: readonly string[]): void {
    this.set(reconcileScope(this.value, roots));
  }

  dispose(): void {
    this.changed.dispose();
  }
}
