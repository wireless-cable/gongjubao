/**
 * Which contributed commands a user can reach, and which of those a test exercises
 * (REQ-TST-054).
 *
 * **The number this exists for:** the manifest contributes 144 commands, all 144 are
 * registered — so no menu entry can fail with "command not found" — 98 appear in a menu, a
 * title bar or the palette, and 48 of those were named by no test in any tier. More than half
 * of what a user can click had never been invoked by anything but a user.
 *
 * Pure, so the rules can be tested against invented manifests rather than only against this
 * one. `check-reachable.mjs` is the gate that runs it.
 */

/** Every command the manifest contributes, by id. */
export function contributedCommands(manifest) {
  return (manifest.contributes?.commands ?? []).map((command) => command.command);
}

/**
 * Every command a user can reach, and where from.
 *
 * The command palette counts. It is where a user goes when they cannot find a button, and a
 * palette entry that throws is as broken as a menu entry that throws — more so, because the
 * user reaching for the palette is already looking for something.
 *
 * A command declared and placed in **no** menu is unreachable and is not this gate's
 * business: it is either an internal handler or dead, and REQ-TST-002 already asks about
 * requirements with no test.
 */
export function reachableCommands(manifest) {
  const reachable = new Map();
  for (const [surface, entries] of Object.entries(manifest.contributes?.menus ?? {})) {
    for (const entry of entries) {
      if (!entry.command) continue;
      const where = reachable.get(entry.command) ?? new Set();
      where.add(surface);
      reachable.set(entry.command, where);
    }
  }
  return reachable;
}

/**
 * The commands a user can reach that no test names.
 *
 * "Names" is deliberately generous — a test file mentioning the id anywhere counts. A
 * stricter rule would be better and is not available from outside a test runner, and a gate
 * that over-reports is a gate that gets a baseline full of exceptions. What this catches is
 * the case that matters: a command wired into a menu and never invoked by anything.
 */
export function unexercised(manifest, sources) {
  const reachable = reachableCommands(manifest);
  const named = new Set();
  for (const source of sources) {
    for (const match of source.matchAll(/gongjubao\.[A-Za-z0-9_.]+/g)) named.add(match[0]);
  }
  return [...reachable.keys()].filter((command) => !named.has(command)).sort();
}

/**
 * Whether the gate passes, and what it should say.
 *
 * The set may **shrink** without ceremony and may not **grow**. That asymmetry is the whole
 * design: writing a test must never require editing a baseline, and adding a command to a
 * menu without one must fail. A gate that needed updating on every improvement is a gate
 * people stop improving things to avoid.
 */
export function checkReachable(current, baseline) {
  const added = current.filter((command) => !baseline.includes(command));
  const removed = baseline.filter((command) => !current.includes(command));
  return {
    ok: added.length === 0,
    added,
    removed,
    count: current.length,
  };
}
