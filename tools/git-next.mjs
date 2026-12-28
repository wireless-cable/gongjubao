#!/usr/bin/env node
/**
 * REQ-TST-065: the upcoming git for the `insiders` label.
 *
 *   node tools/git-next.mjs        prints the folder with its `git`; exit 1 when there is none
 *
 * The source is the branch `next` of git/git: `master` plus the topics that will go to `master` soon, so a change is
 * here some weeks before it is in a release. `WITH_BREAKING_CHANGES` turns on what Git 3.0 changes and removes
 * (Documentation/BreakingChanges.adoc), and the build calls itself 3.0.0, so that code which compares versions sees
 * the next major number.
 *
 * Built once per commit into `<cache>/git-next/<commit>` (tools/test-cache.mjs, under its lock), on nothing but a C
 * compiler, make, the headers of zlib, curl and expat, and cargo. Nothing is installed in the system. Without the
 * network or with a failed build there is no upcoming git: one line says so, and the caller uses the git of the system.
 *
 * `GONGJUBAO_GIT_NEXT` hands one answer to the processes of a run, so that both halves of a label use the same git: the
 * folder of a build, or `system`.
 *
 * ponytail: old builds stay in the cache (delete a folder of `<cache>/git-next` by hand); prune them when they are too many.
 */
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir } from 'node:os';
import { delimiter, dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cacheRoot, withLock } from './test-cache.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = 'https://github.com/git/git';
const BRANCH = 'refs/heads/next';

/** What the download and the build see of the environment of whoever runs this: no token, no agent, no askpass. */
const PASSED = ['PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'RUSTUP_TOOLCHAIN'];
/** And the download alone: the way to the network. */
const NETWORK = ['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR'];

/** The environment of a step, with `home` as its home directory and so without the config and the credentials of the user. */
export function stepEnv(home, { network = false, env = process.env } = {}) {
  return {
    ...Object.fromEntries([...PASSED, ...(network ? NETWORK : [])].filter((key) => env[key] !== undefined).map((key) => [key, env[key]])),
    HOME: home, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    // A cargo of rustup finds its toolchain here; the crates and the config of the user stay out.
    RUSTUP_HOME: env.RUSTUP_HOME || join(homedir(), '.rustup'),
    // Git's Rust part has no crates. With one, the build must fail and not download a version that nobody looked at.
    CARGO_NET_OFFLINE: 'true',
  };
}

/** The commit of `next` in the output of `git ls-remote`. It becomes a folder name, so nothing but a commit is taken. */
export function commitOf(listing) {
  const commit = listing.split('\n').map((line) => line.split('\t')).find(([, ref]) => ref === BRANCH)?.[0] ?? '';
  if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commit)) throw new Error(`${SOURCE} names no commit for ${BRANCH}`);
  return commit;
}

/** Asked from the root of the disk: git reads the config of a repository around its folder, for `ls-remote` too. */
const NOWHERE = parse(ROOT).root;
const latest = () => commitOf(execFileSync('git', ['ls-remote', SOURCE, BRANCH],
  { cwd: NOWHERE, env: stepEnv(NOWHERE, { network: true }), encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'pipe'] }));

/** Build `commit` into `prefix`; returns its version and date. The output goes to `<prefix>.log`. */
function build(commit, prefix) {
  const source = `${prefix}.src`;
  const home = `${prefix}.home`;
  for (const old of [source, home, prefix]) rmSync(old, { recursive: true, force: true });
  for (const made of [source, home]) mkdirSync(made, { recursive: true });
  const log = openSync(`${prefix}.log`, 'w');
  const run = (command, args, minutes, network) => execFileSync(command, args, { cwd: source, env: stepEnv(home, { network }), stdio: ['ignore', log, log], timeout: minutes * 60_000 });
  try {
    run('git', ['init', '-q'], 1);
    run('git', ['fetch', '-q', '--depth', '1', SOURCE, commit], 10, true);
    run('git', ['checkout', '-q', '--detach', 'FETCH_HEAD'], 1);
    const date = execFileSync('git', ['log', '-1', '--format=%cs'], { cwd: source, env: stepEnv(home), encoding: 'utf8' }).trim();
    const version = `3.0.0.next.${date.replaceAll('-', '')}.g${commit.slice(0, 8)}`;
    run('make', [`-j${Math.min(6, availableParallelism())}`, `prefix=${prefix}`, `GIT_VERSION=${version}`, 'WITH_BREAKING_CHANGES=YesPlease',
      'CFLAGS=-O2', 'NO_GETTEXT=YesPlease', 'NO_TCLTK=YesPlease', 'INSTALL_SYMLINKS=YesPlease', 'all', 'install'], 25);
    return { version, date };
  } catch {
    throw new Error(`the build of ${commit.slice(0, 8)} failed, see ${prefix}.log`);
  } finally {
    closeSync(log);
    for (const old of [source, home]) rmSync(old, { recursive: true, force: true });
  }
}

/**
 * The upcoming git as `{ prefix, bin, version, commit, date }`, built when this commit was not built before, or null for the
 * git of the system. `say` gets one line that names the git, or the reason why there is no upcoming one.
 */
export async function upcomingGit({ env = process.env, say = (line) => console.error(line), find = latest, make = build } = {}) {
  try {
    const given = env.GONGJUBAO_GIT_NEXT;
    if (given === 'system') throw new Error('GONGJUBAO_GIT_NEXT=system');
    const prefix = given || join(cacheRoot(env) ?? join(ROOT, '.vscode-test'), 'git-next', await find());
    const ready = join(prefix, 'ready.json');
    if (!given) {
      await withLock(prefix, async () => {
        if (existsSync(ready)) return;
        const commit = prefix.split(/[\\/]/).at(-1);
        const built = await make(commit, prefix);
        mkdirSync(prefix, { recursive: true });
        writeFileSync(ready, JSON.stringify({ ...built, commit }));
      });
    }
    const git = { ...JSON.parse(readFileSync(ready, 'utf8')), prefix, bin: join(prefix, 'bin') };
    say(`git-next: git ${git.version} (next at ${git.commit.slice(0, 8)} of ${git.date}, with the breaking changes of Git 3.0)`);
    return git;
  } catch (error) {
    say(`git-next: no upcoming git, this run uses the git of the system: ${(error.stderr || error.message).split('\n')[0]}`);
    return null;
  }
}

/**
 * What a test host and the builder of its repositories get to use `git`: its folder first in PATH, where the extension and
 * the tests both look. Not `GIT_DEFAULT_HASH` or `GIT_DEFAULT_REF_FORMAT`: they would hide code that assumes the defaults
 * of today. Nothing without a git.
 */
export function gitNextEnv(git, env = process.env) {
  return git ? { PATH: [git.bin, env.PATH].join(delimiter), GONGJUBAO_GIT_NEXT: git.prefix } : {};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const git = await upcomingGit();
  if (git) console.log(git.bin);
  else process.exitCode = 1;
}
