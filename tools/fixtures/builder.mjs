/**
 * Building test repositories (REQ-TST-040, REQ-TST-041).
 *
 * Two rules carry the weight. Fixtures are *built*, never committed — a checked-in
 * `.git` rots against the git that reads it. And every input that affects a hash is
 * pinned, so the same script yields the same commit ids on every machine; without that,
 * any assertion naming a hash is a machine-specific assertion pretending to be a test.
 *
 * These spawn git, so nothing here belongs to tier 1 (REQ-TST-001). They are the
 * scaffolding tier-2 tests build on.
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, symlinkSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

/** A fixed instant, so committer dates — and therefore hashes — do not drift. */
export const FIXED_DATE = '2026-01-01T00:00:00+00:00';

/** REQ-TST-041: every hash input pinned, and the developer's config kept out. */
export const PINNED_ENV = Object.freeze({
  GIT_AUTHOR_NAME: 'Fixture Author',
  GIT_AUTHOR_EMAIL: 'author@fixture.invalid',
  GIT_AUTHOR_DATE: FIXED_DATE,
  GIT_COMMITTER_NAME: 'Fixture Committer',
  GIT_COMMITTER_EMAIL: 'committer@fixture.invalid',
  GIT_COMMITTER_DATE: FIXED_DATE,
  // Neither the global nor the system config may reach a fixture.
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  LC_ALL: 'C',
  GIT_TERMINAL_PROMPT: '0',
});

/** REQ-TST-041: configuration that changes content or hashing, forced per invocation. */
export const PINNED_CONFIG = Object.freeze([
  '-c', 'core.autocrlf=false',
  '-c', 'core.fileMode=false',
  '-c', 'commit.gpgsign=false',
  '-c', 'init.defaultBranch=main',
  '-c', 'core.quotepath=false',
  '-c', 'protocol.file.allow=always',
  '-c', 'advice.detachedHead=false',
]);

/**
 * Write the pinned settings into a repository's **own** config (REQ-TST-041).
 *
 * `PINNED_CONFIG` reaches only the commands this class runs, as `-c` flags. Everything else
 * that touches the repository — and in tier 2 and tier 3 that means *the extension*, which is
 * the thing under test — reads the machine's git config instead. On the Windows runner that
 * sets `core.autocrlf=true`, so a file the extension checked out or patched came back with
 * CRLF while the test compared against LF: **four tier-2 cases failed on Windows and nowhere
 * else**, each of them reporting content that looked identical in the message.
 *
 * REQ-TST-041's rule is that a fixture must not read the developer's global config and must be
 * byte-identical across machines. Passing the flags to half the processes involved does not
 * achieve that; writing them into the repository does.
 *
 * `init.defaultBranch` is left out: it is read at `git init` and means nothing afterwards.
 */
export function pinLocalConfig(git) {
  for (let index = 1; index < PINNED_CONFIG.length; index += 2) {
    const [key, value] = PINNED_CONFIG[index].split('=');
    if (key === 'init.defaultBranch') continue;
    git('config', key, value);
  }
}

/** A built fixture: where it is, and how to take it away again. */
export class Fixture {
  constructor(root) {
    this.root = root;
    /** Extra roots (bare remotes, sibling repositories) removed with this one. */
    this.extra = [];
  }

  git(...args) {
    return execFileSync('git', [...PINNED_CONFIG, ...args], {
      cwd: this.root,
      encoding: 'utf8',
      env: { ...process.env, ...PINNED_ENV },
      // Captured, not inherited: several fixtures conflict on purpose, and git's advice
      // for those would otherwise drown the test output.
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  /** Run git somewhere else — a bare remote, or a nested repository. */
  gitIn(cwd, ...args) {
    return execFileSync('git', [...PINNED_CONFIG, ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, ...PINNED_ENV },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  }

  /**
   * Build history in bulk (REQ-TST-040's scale fixtures).
   *
   * A loop of `git commit` costs a process, an index read and a tree write per commit: the
   * 250 000-commit reference repository would take hours, which is why the two large
   * fixtures were quietly built at a fraction of their stated size. `git fast-import` takes
   * one stream and writes the objects directly — **measured: 25 000 commits in 6.8 s**, and
   * the whole of `perf.large` in about a minute.
   *
   * Identities and timestamps come from the stream rather than from `PINNED_ENV`, so the
   * caller supplies them and REQ-TST-041's determinism still holds: same stream, same
   * hashes. `--force` because the stream writes refs directly, including over the
   * `main` that `git init` has already pointed at nothing.
   */
  fastImport(stream) {
    execFileSync('git', [...PINNED_CONFIG, 'fast-import', '--quiet', '--force'], {
      cwd: this.root,
      input: stream,
      env: { ...process.env, ...PINNED_ENV },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    // The stream leaves no working tree — fast-import writes objects and refs only, and a
    // repository whose HEAD does not match its index reports every file as deleted.
    this.git('reset', '-q', '--hard', 'main');
    return this;
  }

  write(relative, content) {
    const path = join(this.root, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content);
    return path;
  }

  symlink(target, relative) {
    const path = join(this.root, relative);
    mkdirSync(dirname(path), { recursive: true });
    symlinkSync(target, path);
    return path;
  }

  chmod(relative, mode) {
    chmodSync(join(this.root, relative), mode);
  }

  commit(message) {
    this.git('add', '-A');
    this.git('commit', '-q', '--allow-empty', '-m', message);
    return this.head();
  }

  head() {
    return this.git('rev-parse', 'HEAD').trim();
  }

  /** REQ-TST-040: removed at teardown, always. */
  dispose() {
    for (const path of [this.root, ...this.extra]) rmSync(path, { recursive: true, force: true });
  }
}

/** REQ-TST-040: constructed inside os.tmpdir() via fs.mkdtemp. */
export function createFixture(name = 'fixture') {
  const root = mkdtempSync(join(tmpdir(), `gongjubao-${name}-`));
  const fixture = new Fixture(root);
  fixture.git('init', '-q');
  pinLocalConfig((...args) => fixture.git(...args));
  return fixture;
}

/** A bare repository to fetch from and push to — never the network (REQ-TST-044). */
export function createBareRemote(fixture, name = 'origin.git') {
  const root = mkdtempSync(join(tmpdir(), `gongjubao-remote-${name}-`));
  fixture.gitIn(root, 'init', '-q', '--bare');
  fixture.extra.push(root);
  return root;
}
