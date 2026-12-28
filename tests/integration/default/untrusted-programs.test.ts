import * as assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitExecutor } from '../../../src/git/executor';
import { signatureLookupArgs } from '../../../src/core/log/order';

/**
 * The executor against real git, in a repository that plants a program everywhere a read
 * can run one.
 *
 * @covers REQ-ARC-041
 *
 * The runner forces trust (see `IT-TST-020`), so this does not open an untrusted window. It
 * builds the executor the extension builds with `trusted` answering `false`, which is the
 * only thing the executor asks — and asserts from the outside: each planted program
 * touches a marker file, and the assertion is that no marker exists.
 *
 * **The trusted run is the control.** It proves every plant is live on this machine's git,
 * so an untrusted run that touches nothing means the executor stopped them, not that the
 * plants were inert. Measured before the fix on git 2.56: all four ran untrusted, and the
 * diff died with "cannot run : No such file or directory".
 */
describe('IT-ARC-041 — an untrusted read runs none of the repository\'s programs', function () {
  this.timeout(30_000);

  const PLANTS = ['clean', 'textconv', 'gpg', 'eqdriver'] as const;
  let dir: string;

  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' } });

  /**
   * A shell script that leaves a marker and passes its input through. Git runs it through its own `sh`
   * on Windows too, which reads `C:/…` and takes a backslash as an escape: the paths are written with `/`.
   */
  const slashed = (path: string): string => path.replace(/\\/g, '/');
  const plant = (name: string): string => {
    const path = join(dir, `${name}.sh`);
    writeFileSync(path, `#!/bin/sh\ntouch "${slashed(dir)}/ran-${name}"\ncat\n`);
    chmodSync(path, 0o755);
    return slashed(path);
  };

  const ran = (): string[] => PLANTS.filter((name) => existsSync(join(dir, `ran-${name}`)));

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'gongjubao-planted-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'a@example.com');
    git('config', 'user.name', 'a');
    git('config', 'commit.gpgsign', 'false');
    writeFileSync(join(dir, 'a.txt'), 'hello\n');
    writeFileSync(join(dir, 'b.md'), 'doc\n');
    writeFileSync(join(dir, '.gitattributes'), '*.txt filter=y diff=x\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'one');
    // A signature header git will hand to `gpg.program`; it only has to be asked about. Its name
    // depends on the object format: `gpgsig` for sha1, `gpgsig-sha256` for sha256 (REQ-GIT-053).
    const header = git('rev-parse', '--show-object-format').trim() === 'sha256' ? 'gpgsig-sha256' : 'gpgsig';
    const raw = git('cat-file', 'commit', 'HEAD')
      .replace(/^(committer .*)$/m, `$1\n${header} -----BEGIN PGP SIGNATURE-----\n \n iQ==\n -----END PGP SIGNATURE-----`);
    const signed = execFileSync('git', ['hash-object', '-t', 'commit', '-w', '--stdin'], { cwd: dir, input: raw, encoding: 'utf8' }).trim();
    git('update-ref', 'refs/heads/main', signed);

    git('config', 'filter.y.clean', plant('clean'));
    // What `git lfs install` writes. With it, an emptied clean is a *failed* clean and
    // `status` exits 128 — the override has to switch it off, not only silence the program.
    git('config', 'filter.y.required', 'true');
    git('config', 'diff.x.textconv', plant('textconv'));
    git('config', 'gpg.program', plant('gpg'));
    // Selected from `.git/info/attributes`, which `--attr-source` does not reach, and named
    // with `=`, which `-c` cannot address.
    mkdirSync(join(dir, '.git', 'info'), { recursive: true });
    writeFileSync(join(dir, '.git', 'info', 'attributes'), '*.md diff=z=q\n');
    git('config', 'diff.z=q.textconv', plant('eqdriver'));
  });

  afterEach(async () => {
    // Windows refuses to delete a directory while a handle to it is still open, and this host closes
    // the handles of a finished git asynchronously: the promise form retries without blocking it.
    if (dir) await rm(dir, { recursive: true, force: true, maxRetries: 10 });
  });

  /** Every read surface that was measured running a plant, plus the diff S3 broke. */
  async function readEverything(trusted: boolean): Promise<{ diff: string; exits: number[] }> {
    const executor = new GitExecutor('git', undefined, () => trusted, undefined, () => false);
    const run = async (args: string[]) => {
      let out = '';
      const result = await executor.run(args, { cwd: dir, onStdout: (chunk) => (out += chunk) });
      return { out, exitCode: result.exitCode };
    };
    // A stale stat is what makes `status` re-read the file through the clean filter: the
    // state of any folder that was copied or unpacked rather than checked out.
    const old = new Date('2020-01-01');
    utimesSync(join(dir, 'a.txt'), old, old);
    const results = [
      await run(['status', '--porcelain=v2', '-z']),
      await run(['blame', '--porcelain', '--', 'a.txt']),
      await run(['blame', '--porcelain', '--', 'b.md']),
      await run(['log', '-L1,1:a.txt', '--format=%H', 'HEAD']),
      await run(['log', '-1', '--format=%G?']),
      // REQ-LOG-115: the Log's lazy lookup for the rows on screen, exactly as it runs.
      await run(signatureLookupArgs([git('rev-parse', 'HEAD').trim()])),
    ];
    writeFileSync(join(dir, 'a.txt'), 'hello\nmore\n');
    const diff = await run(['diff', '--', 'a.txt']);
    return { diff: diff.out, exits: [...results, diff].map((r) => r.exitCode) };
  }

  it('runs every plant when trusted — the control', async () => {
    await readEverything(true);
    assert.deepEqual(ran(), [...PLANTS]);
  });

  it('runs none of them when untrusted, and every read still answers', async () => {
    const { diff, exits } = await readEverything(false);
    assert.deepEqual(ran(), []);
    assert.deepEqual(exits, [0, 0, 0, 0, 0, 0, 0]);
    // The patch itself, not merely a zero exit.
    assert.match(diff, /^\+more$/m);
  });
});
