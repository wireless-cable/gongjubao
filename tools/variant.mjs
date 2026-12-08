/**
 * What the packaged extension must not carry: a proposed API (REQ-PKG-026, REQ-PKG-028).
 *
 * There is no second, proposed-API variant of the extension (the diff editor's gutter toolbars,
 * sideloaded with `--enable-proposed-api`, REQ-ARC-014): the side-by-side comparison stages and
 * discards by block in the stable build (REQ-DIF-076). What is here is the check that the one
 * artifact ships without either half of that variant.
 */

/** The proposal the gutter toolbars needed, as VS Code's own registry names it. */
export const PROPOSAL = 'contribDiffEditorGutterToolBarMenus';

/** The two proposed menu ids, which no manifest of this extension may contribute. */
export const PROPOSED_MENU_IDS = ['diffEditor/gutter/hunk', 'diffEditor/gutter/selection'];

/** Why `manifest` could not be published: a proposal, or a proposed menu id. */
export function stableProblems(manifest) {
  const problems = [];
  if (manifest.enabledApiProposals !== undefined) {
    problems.push(`enabledApiProposals is present (REQ-PKG-026): ${JSON.stringify(manifest.enabledApiProposals)}`);
  }
  for (const id of PROPOSED_MENU_IDS) {
    if (manifest.contributes?.menus?.[id]) problems.push(`menu "${id}" is a proposed id (REQ-PKG-028)`);
  }
  return problems;
}
