import * as vscode from 'vscode';
import {
  CONTEXT_KEYS,
  DEFAULT_CONTEXT,
  changedKeys,
  type ContextKey,
  type ContextKeyValues,
} from './core/context-keys';

/**
 * Publishes the context keys menu `when` clauses are written against (REQ-CMD-003).
 *
 * Menu visibility is driven by these keys rather than by commands that appear and then
 * do nothing, so an action that cannot apply is never offered.
 */
export class ContextKeyPublisher {
  private current: ContextKeyValues = { ...DEFAULT_CONTEXT };

  /**
   * Publish the defaults, so no `when` clause evaluates against an unset key.
   *
   * Concurrently, and that is a measurement rather than a preference: `setContext` is a
   * command round-trip, and awaiting them one at a time cost **247 ms of a 200 ms
   * activation budget** on the `medium` reference repository — the single largest thing in
   * `activate`, doing nothing but waiting. The keys are independent, so nothing orders them
   * against each other, and REQ-CMD-003's requirement is unchanged: all of them are
   * published before this resolves, which is before any menu can be evaluated.
   */
  async initialise(): Promise<void> {
    await Promise.all(CONTEXT_KEYS.map(
      (key) => vscode.commands.executeCommand('setContext', key, this.current[key]),
    ));
  }

  /** Publish only what changed; `setContext` is a command round-trip. */
  async update(next: Partial<ContextKeyValues>): Promise<readonly ContextKey[]> {
    const merged: ContextKeyValues = { ...this.current, ...next };
    const changes = changedKeys(this.current, merged);
    this.current = merged;
    for (const { key, value } of changes) {
      await vscode.commands.executeCommand('setContext', key, value);
    }
    return changes.map((c) => c.key);
  }

  get snapshot(): Readonly<ContextKeyValues> {
    return this.current;
  }
}
