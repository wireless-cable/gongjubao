/**
 * REQ-LOG-133: the remote branches Compare with Remote offers, from `for-each-ref --format=%(refname)
 * refs/remotes`: short names, the `<remote>/HEAD` aliases left out, the upstream first so it is preselected.
 */
export function remoteChoices(refs: readonly string[], upstream: string | null): string[] {
  const names = refs.map((ref) => ref.trim().replace(/^refs\/remotes\//, ''))
    .filter((name) => name !== '' && !name.endsWith('/HEAD'));
  return upstream !== null && names.includes(upstream) ? [upstream, ...names.filter((name) => name !== upstream)] : names;
}
