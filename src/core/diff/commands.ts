/**
 * The comparison commands, and the action ids they correspond to (REQ-DIF-010).
 *
 * Pure data, in the domain layer, because that is the only place tier 1 can read it from
 * (REQ-ARC-020). It lived in the adapter beside the registrations, where nothing could
 * import it — so the test that checks the mapping against the specification asserted on
 * the *source text* of that file instead, which passed if the action id appeared anywhere
 * in it, and left the table looking like dead code to every scan.
 */

interface ComparisonCommand {
  /** This extension's command id. */
  id: string;
  /** The specification's action id for it, from the verified table (spec §12.1). */
  action: string;
  title: string;
}

export const COMPARISON_COMMANDS: readonly ComparisonCommand[] = [
  { id: 'gongjubao.showDiff', action: 'Diff.ShowDiff', title: 'Show Diff' },
  { id: 'gongjubao.compareWithBranch', action: 'Git.CompareWithBranch', title: 'Compare with Branch or Tag…' },
  // REQ-DIF-124, which the table does not list.
  { id: 'gongjubao.compareWithWorktree', action: '—', title: 'Compare with Worktree…' },
  { id: 'gongjubao.compareWithRevision', action: 'Compare.Specified', title: 'Compare with Revision' },
  { id: 'gongjubao.compareWithLatest', action: 'Compare.LastVersion', title: 'Compare with Latest Repository Version' },
  { id: 'gongjubao.compareWithLocal', action: 'Vcs.ShowDiffWithLocal', title: 'Compare with Local' },
  { id: 'gongjubao.compareBeforeWithLocal', action: 'Vcs.ShowDiffWithLocal.Before', title: 'Compare Before with Local' },
  { id: 'gongjubao.compareVersions', action: 'Vcs.Log.CompareRevisions', title: 'Compare Versions' },
  { id: 'gongjubao.showDiffInNewWindow', action: 'Diff.ShowStandaloneDiff', title: 'Show Diff in New Window' },
  // REQ-DIF-011, which the table does not list.
  { id: 'gongjubao.compareWithClipboard', action: '—', title: 'Compare with Clipboard' },
];
