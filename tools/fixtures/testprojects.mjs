/**
 * The manual test projects (REQ-TST-053).
 *
 * Three workspaces outside the repository, each answering a different question, built rather
 * than described so nobody has to assemble one by hand to try something.
 *
 * **These are not fixtures for any automated tier.** Nothing in `npm run check` or the
 * labelled runners may depend on them: they exist for a person driving the extension, they
 * live in `~/Projects/testprojects/`, and they are regenerable — discard one and rebuild it
 * rather than repairing it.
 *
 * `perfStream` could not be reused. It builds a linear history with `reset` refs, and both of
 * the shapes below turn on things it does not produce: real merge commits, and tags.
 */

import { randomBytes } from 'node:crypto';
import { FIXED_DATE } from './builder.mjs';

/** The table of §29.3 (docs/requirements/field-batches.md), as data. `UT-TST-053` holds this to the specification. */
export const PROJECTS = {
  braided: {
    directory: 'braided',
    branches: 10,
    /** Commits carrying a real content change, before merges are counted. */
    commits: 120,
    answers: 'cherry-pick, revert, the graph lane drawing',
  },
  swarm: {
    directory: 'swarm',
    repositories: 300,
    /** The second workspace root, of the same shape at a smaller count. */
    secondRootRepositories: 3,
    branchesPerRepository: 100,
    commitsPerBranch: 10,
    commitsOnMain: 10_000,
    tags: 100,
    branchPatterns: ['feature/KEY234-', 'release/M230-', 'bugfix/KISS08-', 'KEA324-'],
    plainBranches: ['test', 'test2'],
    answers: 'scale, discovery, fan-out, the branch picker',
  },
  conflicts: {
    directory: 'conflicts',
    answers: 'the conflicts list, the merge view, Accept Yours/Theirs, the three-pane comparison',
  },
  upstream: {
    directory: 'upstream',
    clone: 'https://github.com/torvalds/linux.git',
    answers: 'a real history nobody designed for this extension',
  },
  /**
   * Repositories **inside another repository's working tree** — which `swarm` does not have.
   *
   * `swarm`'s 300 repositories are nested in *directories*; their common parents are ordinary
   * folders. This one is the shape REQ-GIT-006 is about: an outer
   * repository whose own working tree contains further, independent repositories, which git
   * reports to the host as untracked content and REQ-GIT-032 must filter back out.
   *
   * The dimensions: a `src`-style root, inner repositories two levels down at `<area>/<name>`,
   * and **more directories than a 20 000 walk ceiling** — the bound a discovery walk must not
   * have, and the reason a small fixture would prove nothing.
   */
  enclosed: {
    directory: 'enclosed',
    /** Laid out as `area-N/team-M/module-K`, so the walk has real depth to cover. */
    areas: 40,
    teamsPerArea: 20,
    modulesPerTeam: 30,
    /** Repositories placed inside that tree, at the depth the report describes. */
    innerRepositories: 60,
    /** Each inner repository is small: the scale under test is the *host's*, not theirs. */
    innerBranches: 3,
    innerCommits: 12,
    answers: 'nested discovery, the host status filter, and attribution of a file to the inner repository',
  },
};

const DATE = `${Math.floor(Date.parse(FIXED_DATE) / 1000)} +0000`;
const AUTHOR = `Fixture Author <author@fixture.invalid> ${DATE}`;
const COMMITTER = `Fixture Committer <committer@fixture.invalid> ${DATE}`;

/** One fast-import commit. `merge` makes it a merge commit; `from` is its first parent. */
function commit({ ref, mark, message, from, merge, blobs = [] }) {
  const body = `${message}\n`;
  return [
    `commit ${ref}\n`,
    `mark :${mark}\n`,
    `author ${AUTHOR}\ncommitter ${COMMITTER}\n`,
    `data ${Buffer.byteLength(body)}\n${body}`,
    from === undefined ? '' : `from :${from}\n`,
    merge === undefined ? '' : `merge :${merge}\n`,
    ...blobs.map(([path, content]) =>
      `M 100644 inline ${path}\ndata ${Buffer.byteLength(content)}\n${content}\n`),
  ].join('');
}

/**
 * Ten branches over one trunk, merging back once, repeatedly, and not at all.
 *
 * The variety is the point — a history where every branch merges once is a history that never
 * exercises the lane layout's harder cases. Three shapes are built deliberately:
 *
 * - **once**: diverge, work, merge back. The ordinary case.
 * - **repeatedly**: diverge, merge back, keep going on the same branch, merge back again —
 *   which is what a long-lived feature branch looks like and what puts two merge commits on
 *   one branch.
 * - **parallel**: never merged, still open at the tip, so its lane runs the height of the log.
 *
 * Every commit writes real content, because cherry-picking and reverting an empty commit
 * proves nothing: `git cherry` collapses them onto one patch-id, which WP-3.4 recorded after
 * reading a probe backwards.
 */
export function braidedStream({ branches, commits }) {
  const out = [];
  let mark = 0;
  const next = () => ++mark;

  // The trunk, long enough that branches can diverge at different ages.
  let trunk = next();
  out.push(commit({
    ref: 'refs/heads/main', mark: trunk, message: 'root',
    blobs: [['README.md', 'braided\n'], ['src/main.ts', 'export const version = 0;\n']],
  }));

  const perBranch = Math.max(3, Math.floor(commits / branches));
  for (let index = 0; index < branches; index += 1) {
    const name = `topic/${index + 1}`;
    const shape = index % 3 === 0 ? 'once' : index % 3 === 1 ? 'repeatedly' : 'parallel';

    // A little trunk progress first, so branches diverge from different commits.
    for (let step = 0; step < 2; step += 1) {
      const commitMark = next();
      out.push(commit({
        ref: 'refs/heads/main', mark: commitMark, from: trunk,
        message: `trunk ${index}.${step}`,
        blobs: [['src/main.ts', `export const version = ${index * 10 + step};\n`]],
      }));
      trunk = commitMark;
    }

    let tip = trunk;
    const rounds = shape === 'repeatedly' ? 2 : 1;
    for (let round = 0; round < rounds; round += 1) {
      for (let step = 0; step < perBranch; step += 1) {
        const commitMark = next();
        out.push(commit({
          ref: `refs/heads/${name}`, mark: commitMark, from: tip,
          message: `${name} round ${round} step ${step}`,
          blobs: [[`src/topic-${index + 1}.ts`,
            `export const topic${index + 1} = ${round * 100 + step};\n`]],
        }));
        tip = commitMark;
      }
      if (shape !== 'parallel') {
        const mergeMark = next();
        out.push(commit({
          ref: 'refs/heads/main', mark: mergeMark, from: trunk, merge: tip,
          message: `Merge branch '${name}'${round > 0 ? ` (round ${round})` : ''}`,
        }));
        trunk = mergeMark;
      }
    }
    out.push(`reset refs/heads/${name}\nfrom :${tip}\n`);
  }

  out.push('done\n');
  return out.join('');
}

/**
 * One `swarm` repository: a long trunk, 100 branches, merges between them, and tags.
 *
 * The branch names are the reporter's own patterns, because a branch picker's grouping and a
 * filter's prefix matching are only exercised by names shaped like the ones people use.
 */
export function swarmStream({ branchesPerRepository, commitsPerBranch, commitsOnMain, tags,
  branchPatterns, plainBranches }) {
  const out = [];
  let mark = 0;
  const next = () => ++mark;
  /**
   * Paths are **reused**, and that is a correction rather than a detail.
   *
   * The first version gave every commit its own path, so a 10 000-commit repository had
   * 10 001 files at HEAD — and `fastImport` ends with `git reset --hard`, which then checks
   * out ten thousand files per repository. Measured: about 25 s each, so 300 of them was two
   * hours rather than the eight minutes the requirement records. A real repository of that
   * age has a few hundred files touched over and over, not one file per commit, so reusing
   * paths is both cheaper and truer — and it gives cherry-pick and revert something that can
   * actually conflict.
   */
  const PATHS = 500;
  // The directory comes from the *reduced* number, not from `n`: with `n % 32` and
  // `n % PATHS` varying independently there are lcm(32, 500) = 4 000 distinct pairs, and the
  // first attempt at this fix still left 4 001 files at HEAD. Measured, not assumed.
  const file = (n) => { const id = n % PATHS; return `src/d${id % 32}/file-${id}.ts`; };

  let trunk = next();
  out.push(commit({
    ref: 'refs/heads/main', mark: trunk, message: 'root',
    blobs: [['README.md', 'swarm\n'], [file(0), 'export const v0 = 0;\n']],
  }));

  const trunkMarks = [trunk];
  for (let index = 1; index < commitsOnMain; index += 1) {
    const commitMark = next();
    out.push(commit({
      ref: 'refs/heads/main', mark: commitMark, from: trunk, message: `commit ${index}`,
      blobs: [[file(index), `export const v${index} = ${index};\n`]],
    }));
    trunk = commitMark;
    trunkMarks.push(commitMark);
  }

  // Branch names cycle through the reporter's patterns, then the two plain ones.
  const names = [];
  for (let index = 0; index < branchesPerRepository - plainBranches.length; index += 1) {
    const pattern = branchPatterns[index % branchPatterns.length];
    names.push(`${pattern}${100 + index}`);
  }
  names.push(...plainBranches);

  const tips = [];
  names.forEach((name, index) => {
    // Diverge from a different point along the trunk, not all from the tip.
    let tip = trunkMarks[Math.floor((index / names.length) * trunkMarks.length)] ?? trunk;
    for (let step = 0; step < commitsPerBranch; step += 1) {
      const commitMark = next();
      out.push(commit({
        ref: `refs/heads/${name}`, mark: commitMark, from: tip,
        message: `${name} step ${step}`,
        blobs: [[`src/branches/${index}-${step}.ts`, `export const b${index}s${step} = ${step};\n`]],
      }));
      tip = commitMark;
    }
    // …and into each other: every third branch merges the previous one before it settles.
    if (index > 0 && index % 3 === 0 && tips[index - 1] !== undefined) {
      const mergeMark = next();
      out.push(commit({
        ref: `refs/heads/${name}`, mark: mergeMark, from: tip, merge: tips[index - 1],
        message: `Merge branch '${names[index - 1]}' into ${name}`,
      }));
      tip = mergeMark;
    }
    tips.push(tip);
    out.push(`reset refs/heads/${name}\nfrom :${tip}\n`);
  });

  // …and into main, for a share of them, so `main` really is a merge history.
  tips.forEach((tip, index) => {
    if (index % 5 !== 0) return;
    const mergeMark = next();
    out.push(commit({
      ref: 'refs/heads/main', mark: mergeMark, from: trunk, merge: tip,
      message: `Merge branch '${names[index]}'`,
    }));
    trunk = mergeMark;
  });

  // Lightweight tags spread over the trunk: annotated ones cost an object each and answer
  // no question this fixture is for.
  for (let index = 0; index < tags; index += 1) {
    const at = trunkMarks[Math.floor((index / tags) * trunkMarks.length)] ?? trunk;
    out.push(`reset refs/tags/v1.${index}.0\nfrom :${at}\n`);
  }

  out.push('done\n');
  return out.join('');
}

/**
 * The outer repository's own tree (REQ-TST-053).
 *
 * One commit carrying `areas × teams × modules` files, which is what makes the directory count
 * real — 40 × 20 × 30 is **24 000 leaf directories**, comfortably past a 20 000 walk ceiling.
 * One commit rather than many because the history of the *host* is not what is measured; its
 * size on disk is.
 */
export function enclosedStream({ areas, teamsPerArea, modulesPerTeam }) {
  const blobs = [['README.md', 'enclosed: repositories inside a repository\n']];
  for (let area = 0; area < areas; area += 1) {
    for (let team = 0; team < teamsPerArea; team += 1) {
      for (let module = 0; module < modulesPerTeam; module += 1) {
        blobs.push([
          `area-${area}/team-${team}/module-${module}/owner.txt`,
          `area ${area}, team ${team}, module ${module}\n`,
        ]);
      }
    }
  }
  return commit({ ref: 'refs/heads/main', mark: 1, message: 'the host tree', blobs });
}

/**
 * A commit adding `count` incompressible binary blobs of `bytes` each (REQ-TST-055).
 *
 * **A Buffer, not a string**, and that is the whole reason this is separate from the streams
 * above: fast-import takes the bytes literally, and a binary blob routed through a JavaScript
 * string comes out UTF-8-mangled — every byte above 0x7f replaced, and a file git would have
 * called binary turned into text that happens to look like noise.
 *
 * Random bytes rather than a pattern, because the point is a repository that is *slow*: a
 * repeating pattern packs to nothing, and a pack that is nothing makes every command fast
 * again. A slow repository lets a test press commands while others are still running.
 */
export function binaryBlobStream({ from, count, bytes, message, prefix = 'assets' }) {
  const body = `${message}\n`;
  const parts = [Buffer.from(
    `commit refs/heads/main\nauthor ${AUTHOR}\ncommitter ${COMMITTER}\n`
    + `data ${Buffer.byteLength(body)}\n${body}from ${from}\n`,
  )];
  for (let index = 0; index < count; index += 1) {
    const data = randomBytes(bytes);
    parts.push(Buffer.from(`M 100644 inline ${prefix}/blob-${index}.bin\ndata ${data.length}\n`));
    parts.push(data, Buffer.from('\n'));
  }
  return Buffer.concat(parts);
}

/** Where the inner repositories go, spread across the host's tree rather than bunched. */
export function enclosedPlacements({ areas, teamsPerArea, innerRepositories }) {
  const out = [];
  for (let index = 0; index < innerRepositories; index += 1) {
    const area = (index * 7) % areas;
    const team = (index * 3) % teamsPerArea;
    // The reporter's own shape: a numeric area and a `NNNN-config-NAME` leaf.
    out.push(`area-${area}/team-${team}/${5000 + index}-config-${String.fromCharCode(65 + (index % 26)).repeat(3)}`);
  }
  return out;
}
