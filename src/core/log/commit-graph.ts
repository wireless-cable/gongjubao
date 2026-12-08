/**
 * Whether to offer a commit-graph, and whether to write one (REQ-PERF-011).
 *
 * REQ-PERF-001's budget cannot be met without one: the first page of the 250 000-commit
 * reference repository costs **1 285 ms** of `git log --date-order` and **45 ms** with a
 * commit-graph present. The arithmetic is settled; what is not arithmetic is that
 * `git commit-graph write` puts a cache **inside the user's repository**, which this
 * extension does not get to do because it would be faster.
 *
 * So the decision is here, where a test can drive every branch of it without a workspace, a
 * repository, or a slow page to wait for.
 */

/** What the user has said about writing commit-graphs. */
export type CommitGraphSetting = 'off' | 'ask' | 'on';

/**
 * A page slower than this is one nobody would call fast.
 *
 * Five seconds rather than the 1 000 ms budget, and the gap is deliberate: the budget is what
 * the extension owes, and this is the point at which *asking* costs less than staying quiet.
 * A repository whose log takes 1.2 s has little to gain from the cache and nothing to gain
 * from a prompt.
 */
export const SLOW_PAGE_MS = 5_000;

interface GraphOfferInputs {
  readonly setting: CommitGraphSetting;
  readonly pageMs: number;
  /** REQ-ARC-041: nothing may write to a repository in an untrusted workspace. */
  readonly trusted: boolean;
  /** A repository that already has one has nothing to gain and the offer would be noise. */
  readonly hasCommitGraph: boolean;
  /** Whether this repository has already been offered, and answered, in this session. */
  readonly alreadyAsked: boolean;
}

/**
 * What to do about the commit-graph after a page has loaded.
 *
 * `write` is the `on` setting: the user has said to keep one, so it is written without a
 * prompt. `offer` is the default, and only once the page was actually slow. `nothing` covers
 * every case where asking would be noise or writing would be a trespass.
 */
type GraphOfferDecision = 'nothing' | 'offer' | 'write';

export function commitGraphDecision(inputs: GraphOfferInputs): GraphOfferDecision {
  // Trust first, and unconditionally: an untrusted workspace may not be written to at all,
  // whatever the setting says, because the setting is one the workspace itself can carry.
  if (!inputs.trusted) return 'nothing';
  if (inputs.hasCommitGraph) return 'nothing';
  if (inputs.setting === 'off') return 'nothing';
  if (inputs.setting === 'on') return 'write';
  // `ask`, and only when the page was slow enough to be worth interrupting for — and only
  // once, whichever way the user answered. A prompt that returns every time the log is slow
  // is a prompt that is answered by turning the extension off.
  if (inputs.alreadyAsked) return 'nothing';
  return inputs.pageMs > SLOW_PAGE_MS ? 'offer' : 'nothing';
}

/**
 * `git commit-graph write --reachable --changed-paths`.
 *
 * `--reachable` rather than `--append`: it writes a graph covering everything reachable from
 * the refs, which is what a log walks. Nothing enables it afterwards because nothing needs
 * to — `core.commitGraph` has defaulted to true since git 2.24, below this project's 2.25
 * floor, so a graph on disk is a graph git uses.
 *
 * `--changed-paths` adds the changed-path Bloom filters, and it is what makes REQ-PERF-007
 * reachable rather than merely close. Measured on the 250 000-commit reference repository,
 * `git blame --porcelain` of a 5 000-line file, best of three:
 *
 *     no graph                      2 436 ms
 *     --reachable                   1 601 ms
 *     --reachable --changed-paths     558 ms
 *
 * Blame is a path-limited revision walk, so the filters let it skip the commits that never
 * touched the file instead of diffing them. The cost is paid once and in the background:
 * the write itself goes from 1 633 ms to 8 389 ms and the graph from 4 MB to 17 MB on that
 * repository. That trade is why REQ-PERF-011 does not write one uninvited.
 *
 * `--changed-paths` needs git 2.24, the same version that made `core.commitGraph` default
 * to true, so it is below this project's 2.25 floor and needs no capability check.
 */
export function writeCommitGraphArgs(): string[] {
  return ['commit-graph', 'write', '--reachable', '--changed-paths'];
}

/**
 * Where git keeps it, relative to the **common** directory: a linked worktree's own
 * git directory has no objects/, and a split graph (`--split`, which git maintenance and Scalar write)
 * is a chain under commit-graphs/ with no single file. Either one means a graph is there.
 *
 * ponytail: objects in an alternate or `GIT_OBJECT_DIRECTORY` are not looked at; such a repository is
 * offered a graph it may have.
 */
export const COMMIT_GRAPH_PATHS = ['objects/info/commit-graph', 'objects/info/commit-graphs/commit-graph-chain'] as const;
