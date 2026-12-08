/**
 * The graph's lane colours, as ids a theme can override (REQ-A11Y-010).
 *
 * REQ-ARC-032 says every webview colour comes from a `--vscode-*` token, and REQ-A11Y-010
 * adds the case this falls into: where no suitable token exists, the extension contributes
 * a named colour so themes can override it. VS Code has no "graph lane" colour, so these
 * are ours — declared in `contributes.colors`, defaulted to the editor's own chart hues,
 * and exposed to the webview as CSS custom properties like any built-in token.
 *
 * Six, cycled. More would stop being distinguishable long before it stopped being
 * arithmetic, and a palette that repeats is honest about a graph wider than its palette.
 *
 * **Colour is never the distinction here** (REQ-A11Y-004). A lane's meaning is its
 * horizontal position, which is a shape and survives a greyscale filter; the colour makes
 * a crossing easier to follow and carries nothing on its own.
 *
 * Kept out of the webview so the manifest can be checked against it: `UT-A11Y-010` asserts
 * that `contributes.colors` declares exactly these ids, which is the only way the CSS
 * variable the painter reads is guaranteed to exist.
 */

export const LANE_COLOUR_IDS = [
  'gongjubao.graphLane1',
  'gongjubao.graphLane2',
  'gongjubao.graphLane3',
  'gongjubao.graphLane4',
  'gongjubao.graphLane5',
  'gongjubao.graphLane6',
] as const;

/**
 * The CSS custom property VS Code exposes a contributed colour under.
 *
 * `--vscode-` followed by the id with its dot turned into a dash — **one** dot, which is
 * why the ids above are `gongjubao.graphLane1` and not `gongjubao.graph.lane1`.
 *
 * Measured, after the first version of this shipped broken: with three-part ids VS Code
 * published `--vscode-gongjubao-graph.lane1`, replacing only the *first* dot, while this
 * function replaced them all. `getPropertyValue` returned an empty string for a name nobody
 * had defined, the painter fell back, and every lane drew in one colour — silently, and in
 * exactly the way REQ-A11Y-010's acceptance is written to catch. A single dot leaves nothing
 * to disagree about, whichever rule VS Code applies.
 *
 * `UT-A11Y-010` asserts the single dot. Only tier 3 can assert the variable *resolves*, and
 * `E2E-A11Y-010` does.
 */
export function laneColourVariable(lane: number): string {
  const id = LANE_COLOUR_IDS[Math.abs(lane) % LANE_COLOUR_IDS.length] as string;
  return `--vscode-${id.replace('.', '-')}`;
}
