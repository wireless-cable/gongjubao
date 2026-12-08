import * as vscode from 'vscode';
import { ARRANGED_KEY, GIT_CONTAINER, shouldArrange } from './core/workspace/layout';
import { read } from './settings';
import {
  EMPTY, HALF_CONTAINER, observe, revealCommand,
  type Half, type LinkState,
} from './core/workspace/linked';

/**
 * The default arrangement, established once per profile (REQ-TW-018).
 *
 * The arrangement is made by the extension, not left to the user, and the
 * public API offers nothing: no `moveView`, no `setViewLocation`, no sizing call. The
 * running workbench does, and the ids below were **read out of a host** with
 * `vscode.commands.getCommands(true)` rather than taken from documentation, because the
 * first draft of this file guessed two of them and both were wrong:
 *
 * - the container opens with `workbench.view.extension.<id>` and **not** `<id>.focus`.
 *   `.focus` is the pattern for a *view*; for a container there is no such command, so the
 *   first version silently opened nothing and the panel stayed empty.
 * - the reset is `workbench.view.extension.<id>.resetViewContainerLocation`, scoped to this
 *   container. The first version called `workbench.action.resetViewLocations`, which resets
 *   **every** extension's views — a command that tidies this extension's layout by
 *   discarding everybody else's is not a fix, it is a second defect.
 *
 * None of these is in the typings, so each is invoked defensively; a missing one is logged
 * and skipped, because an internal command that disappears must degrade to "arrange it
 * yourself" and never to a broken activation. The logging is not decoration — it is what
 * would have shown the two wrong ids above without a tier-3 run.
 */
export { ARRANGED_KEY, GIT_CONTAINER, shouldArrange } from './core/workspace/layout';

/** Run a workbench command that is not in the typings, reporting rather than throwing. */
async function tryCommand(output: vscode.LogOutputChannel, id: string): Promise<boolean> {
  try {
    await vscode.commands.executeCommand(id);
    return true;
  } catch (error) {
    output.warn(`Layout: "${id}" is not available in this VS Code — ${String(error)}`);
    return false;
  }
}

/**
 * Show the Git container in the panel (REQ-TW-018).
 *
 * The container's *home* is the manifest's, `contributes.viewsContainers.panel`, and needs
 * no command. What the manifest cannot do is **open** it: a panel container is a tab in a
 * panel that starts closed, so on a first run the user sees nothing until they go looking,
 * which is the opposite of a default arrangement. This one command is the whole of the
 * arranging, and that is a measured result rather than a minimal effort:
 *
 * Read out of a running window, with the container open, the three views come out as three
 * **equal side-by-side columns** — `x` 348 / 712 / 1076, identical `y` and height. Their
 * left-to-right order is the manifest's declaration order, which is why `package.json`
 * lists repositories, worktrees, then the graph. Stacking two of them into one column was
 * then tried, not assumed: focusing a view and invoking `views.moveViewUp` left the
 * geometry **byte-identical**. There is no command in the host that stacks panel views;
 * dragging one onto another is the only way, and VS Code remembers it afterwards.
 */
async function applyDefaultLayout(output: vscode.LogOutputChannel): Promise<boolean> {
  return tryCommand(output, GIT_CONTAINER);
}

/** REQ-TW-018: the way back, for a user who rearranged and wants the default again. */
export async function resetLayout(
  context: vscode.ExtensionContext,
  output: vscode.LogOutputChannel,
): Promise<void> {
  // These containers only. Views moved out of them individually are put back by their own
  // reset, which is why both are called rather than the workbench-wide one.
  // REQ-TW-020: *both* halves, because resetting one of a linked pair leaves it split — which
  // is the state the reset exists to undo.
  for (const half of ['git', 'commit'] as const) {
    await tryCommand(output, `workbench.view.extension.${HALF_CONTAINER[half]}.resetViewContainerLocation`);
  }
  for (const view of ['gongjubao.graph', 'gongjubao.repositories', 'gongjubao.branches', 'gongjubao.worktrees', 'gongjubao.history', 'gongjubao.message']) {
    // All four, including the two that are no longer in the Git container: a reset must put
    // back views the *user* moved, and they can have moved anywhere.
    await tryCommand(output, `${view}.resetViewLocation`);
  }
  await applyDefaultLayout(output);
  await context.globalState.update(ARRANGED_KEY, true);
}

/** REQ-TW-018: on first activation in a profile, and never again unasked. */
export async function arrangeOnce(
  context: vscode.ExtensionContext,
  output: vscode.LogOutputChannel,
): Promise<void> {
  if (!shouldArrange(context.globalState.get(ARRANGED_KEY))) return;
  // Recorded before the attempt, not after: a command that fails must not make this run on
  // every activation for ever, re-opening a panel the user has since closed.
  await context.globalState.update(ARRANGED_KEY, true);
  await applyDefaultLayout(output);
}


/**
 * Opening Commit opens Git, unless `gongjubao.openGitWithCommit` is off (REQ-TW-020).
 *
 * `sources` is every view in the pair, each with the event that reports its own visibility —
 * all four, not one per half, because a view collapsed inside a container that is still on
 * screen reports itself invisible, and treating that as "the container went away" would close
 * the other half under the user.
 *
 * The state machine is `src/core/workspace/linked.ts`. This function is the part that touches
 * the workbench, and it is deliberately thin: the commands are the undocumented ones
 * REQ-TW-018 already depends on, so each goes through `tryCommand` and a host without one
 * degrades to an unlinked pair rather than a broken activation.
 */
export function linkContainers(
  output: vscode.LogOutputChannel,
  sources: ReadonlyArray<{
    viewId: string;
    visible: boolean;
    onDidChangeVisibility: (listener: (visible: boolean) => void) => vscode.Disposable;
  }>,
): vscode.Disposable {
  // Seeded from what is on screen now. Without this a view that is *already* visible at
  // activation never fires an event, and the link would sit inert until the user hid it.
  let state: LinkState = sources.reduce<LinkState>(
    (carried, source) => observe(carried, source.viewId, source.visible).state,
    EMPTY,
  );

  const apply = async (viewId: string, visible: boolean): Promise<void> => {
    // Read at each event, so a change of the setting applies without a reload.
    const result = observe(state, viewId, visible, read<boolean>('openGitWithCommit'));
    state = result.state;
    for (const action of result.actions) {
      const half = action.half as Half;
      await tryCommand(output, revealCommand(half));
    }
  };

  return vscode.Disposable.from(
    ...sources.map((source) =>
      source.onDidChangeVisibility((visible) => void apply(source.viewId, visible))),
  );
}
