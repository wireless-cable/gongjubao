/**
 * One copy of the VS Code builds the tests run, for every checkout of this repository (a copy
 * per worktree is about 2.5 GB each).
 *
 * - Tier 2: `.vscode-test.mjs` runs each label on `sharedVSCode(version)`, downloaded once into
 *   `<cache>/vscode` by `@vscode/test-electron` (`useInstallation.fromPath`). A label's user data and extensions
 *   stay the checkout's own (`.vscode-test/user-data-*`, as before).
 * - Tier 3: `shareExtest(storage, version)` downloads vscode-extension-tester's VS Code and ChromeDriver once into
 *   `<cache>/extest-<version>` and links them into the run's own storage (`TEST_RESOURCES`), whose settings, logs and
 *   crash reports stay its own.
 *
 * `<cache>` is `GONGJUBAO_TEST_CACHE`, else `~/.cache/gongjubao-test`; `GONGJUBAO_TEST_CACHE=off` keeps
 * everything in the checkout, as before. A download is made under a lock directory (`mkdir`, as tools/with-lock.sh
 * takes its slots), so two checkouts starting at once download it once; a lock whose owner is gone is taken.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The shared folder, or null when sharing is off. */
export function cacheRoot(env = process.env) {
  const set = env.GONGJUBAO_TEST_CACHE;
  if (set === 'off') return null;
  return set && set.length > 0 ? set : join(homedir(), '.cache', 'gongjubao-test');
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
};

/** Run `make` holding `<dir>.lock`; waits (`sleep`, a second) while another live process holds it, takes it from a dead one. */
export async function withLock(dir, make, { isAlive = alive, sleep = () => new Promise((settle) => setTimeout(settle, 1000)) } = {}) {
  const lock = `${dir}.lock`;
  mkdirSync(join(lock, '..'), { recursive: true });
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let owner = 0;
      try {
        owner = Number(readFileSync(join(lock, 'pid'), 'utf8').trim()) || 0;
      } catch {
        // Taken a moment ago, its pid not written yet: wait.
      }
      if (owner > 0 && !isAlive(owner)) {
        rmSync(lock, { recursive: true, force: true });
        continue;
      }
      await sleep();
    }
  }
  try {
    writeFileSync(join(lock, 'pid'), `${process.pid}\n`);
    return await make();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** Tier 2: the VS Code executable for `version` in the shared cache, downloaded once; null when sharing is off. */
export async function sharedVSCode(version, env = process.env) {
  const root = cacheRoot(env);
  if (root === null) return null;
  const cachePath = join(root, 'vscode');
  const { downloadAndUnzipVSCode } = await import('@vscode/test-electron');
  return withLock(join(cachePath, version), () => downloadAndUnzipVSCode({ version, cachePath }));
}

/** What extest keeps of a VS Code and a ChromeDriver, which the runs share: everything else in its storage is a run's own. */
export const SHARED_ENTRIES = /^(VSCode-[\w-]+|[\d.]+-[\w]+\.(tar\.gz|zip)|chromedriver-[\w-]+|[\d.]+-chromedriver-[\w-]+\.zip)$/;

/**
 * Tier 3: vscode-extension-tester's VS Code and ChromeDriver for `version`, downloaded once into the shared cache with
 * `extest get-vscode` and `get-chromedriver`, and linked into `storage`. Returns the shared folder, or null when sharing
 * is off. An entry the storage already has as a real folder (a checkout from before) is left alone.
 */
export async function shareExtest(storage, version, extest, env = process.env) {
  const root = cacheRoot(env);
  if (root === null) return null;
  const shared = join(root, `extest-${version}`);
  await withLock(shared, () => {
    if (existsSync(join(shared, 'ready'))) return;
    mkdirSync(shared, { recursive: true });
    for (const step of [['get-vscode', '-c', version, '-s', shared], ['get-chromedriver', '-c', version, '-s', shared]]) {
      execFileSync(process.execPath, [extest, ...step], { stdio: 'inherit' });
    }
    writeFileSync(join(shared, 'ready'), `${version}\n`);
  });
  mkdirSync(storage, { recursive: true });
  for (const entry of readdirSync(shared).filter((name) => SHARED_ENTRIES.test(name))) {
    const link = join(storage, entry);
    let present = false;
    try {
      present = lstatSync(link) !== undefined;
    } catch {
      // Not there yet.
    }
    if (!present) symlinkSync(join(shared, entry), link);
  }
  return shared;
}
