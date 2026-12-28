import * as vscode from 'vscode';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  companionKeyNames, configuredGpg, fillKeyring, gitsGpg, gpgProgramArgs, msysPath, usesHome, isAllowedSigners, isPublicKeyData, parseAllowedSigners,
  parseKeyPaths, signatureConfig, GPG_CONF, type SignatureConfig,
} from '../core/log/signature-trust';
import { readKeyFile } from '../theme/key-file';
import type { CompanionSignatureKeys } from '../core/theme/companion';
import { onDidChange, read } from '../settings';
import { programOnPath } from '../core/diff/external';
import { isExecutable } from '../git/locator';

/** How long one gpg import may take. */
const GPG_TIMEOUT_MS = 20_000;
/** How long an old build stays after the swap, for a git read that started with it. */
const OLD_BUILD_GRACE_MS = 60_000;
/** A `build-*` folder untouched this long belongs to no open window (a crash, a kill) and is removed. */
const STALE_BUILD_MS = 10 * 60_000;
/** How often a window touches the folder it reads, so another window's sweep leaves it alone. */
const TOUCH_MS = 2 * 60_000;

/** The companion's own settings, as this side reads them: what it may send. */
export interface CompanionKeyNames {
  readonly allowedSigners: string;
  readonly gpgKeys: readonly string[];
}

/**
 * REQ-LOG-137: the keys git checks signatures against, for the
 * extension's own signature reads only.
 *
 * Built at activation, when trust is granted and when a setting changes, never per row; only in a
 * trusted workspace. Each build goes into a fresh folder under `<global storage>/signatures`
 * and replaces the last one only when it is complete, so another window, or a read in flight,
 * never sees a half-built keyring.
 *
 * SSH: one allowed-signers file holding the user's own (`git config --global gpg.ssh.allowedSignersFile`,
 * when set and readable) and then the setting's, given as `-c gpg.ssh.allowedSignersFile`. GPG: a private
 * keyring of the listed public keys, asked only for the commits the user's keyring answered `E`. The
 * user's git config and `~/.gnupg` are never written.
 *
 * In a remote window the files on the local computer come from the companion, which reads only its own
 * settings; its answer is checked (`parseSignatureKeysAnswer`) and only ever written to a file here
 * and given to git or gpg as key data.
 */
export class SignatureTrust implements vscode.Disposable {
  private building: Promise<SignatureConfig | null> = Promise.resolve(null);
  private readonly changed = new vscode.EventEmitter<void>();
  /** After a rebuild for a changed setting or granted trust: the Log and blame forget what they drew. */
  readonly onDidChange = this.changed.event;
  private readonly listeners: vscode.Disposable[];
  /** The folder the executor reads now; removed once a newer one has replaced it. */
  private current: string | undefined;
  /** The old builds' removals, each waiting out its grace, with its folder; done at once on dispose. */
  private readonly graces = new Map<ReturnType<typeof setTimeout>, string>();
  /** Keeps `current` fresh for the other windows' sweeps. */
  private readonly touch = setInterval(() => {
    const now = new Date();
    if (this.current) void utimes(this.current, now, now).catch(() => undefined);
  }, TOUCH_MS);

  constructor(
    private readonly storage: string,
    private readonly executor: {
      useSignatureTrust(building: Promise<SignatureConfig | null>, late?: () => void): void;
      textOrNull(args: readonly string[], options: { cwd: string; env?: Record<string, string> }): Promise<string | null>;
    },
    private readonly companion: {
      readonly remote: string | undefined; readonly onDidInstall?: vscode.Event<void>;
      signatureKeys(named: CompanionKeyNames): Promise<CompanionSignatureKeys | null>;
    },
    private readonly output: vscode.LogOutputChannel,
  ) {
    this.rebuild(false);
    const again = () => this.rebuild(true);
    this.listeners = [
      onDidChange((event) => { if (event.affectsConfiguration('gongjubao.signatures')) again(); }),
      vscode.workspace.onDidChangeConfiguration((event) => { if (event.affectsConfiguration('gongjubaoCompanion')) again(); }),
      vscode.workspace.onDidGrantWorkspaceTrust(again),
      ...(companion.onDidInstall ? [companion.onDidInstall(again)] : []),
    ];
  }

  /** The keys as built now, once any build in progress ends. Tier 2 waits on it. */
  ready(): Promise<SignatureConfig | null> {
    return this.building;
  }

  dispose(): void {
    for (const listener of this.listeners) listener.dispose();
    this.changed.dispose();
    clearInterval(this.touch);
    // The window goes, and the reads with it: an old build in its grace goes now.
    for (const [timer, old] of this.graces) {
      clearTimeout(timer);
      rmSync(old, { recursive: true, force: true });
    }
    if (this.current) rmSync(this.current, { recursive: true, force: true });
  }

  private rebuild(announce: boolean): void {
    // One build at a time, in order, so a quick second change cannot be overwritten by the first.
    const next = this.building.catch(() => null).then(() => this.build());
    this.building = next.then(({ config }) => config, (error: unknown) => {
      this.output.warn(`Signature keys: not used, the build failed (${String(error)}). Signatures are checked as git checks them on its own.`);
      return null;
    });
    this.executor.useSignatureTrust(this.building, () => this.output.warn('Signature keys: not ready after 10 s; signature reads run without them until the build ends.'));
    // After the executor has the new folder (it subscribed first): the old one goes, after a grace.
    void next.then(({ folder }) => {
      const old = this.current;
      this.current = folder;
      if (old && old !== folder) {
        const timer = setTimeout(() => {
          this.graces.delete(timer);
          void rm(old, { recursive: true, force: true });
        }, OLD_BUILD_GRACE_MS);
        this.graces.set(timer, old);
      }
      if (announce) this.changed.fire();
    }, () => undefined);
  }

  private async build(): Promise<{ config: SignatureConfig | null; folder: string | undefined }> {
    if (!vscode.workspace.isTrusted) return { config: null, folder: undefined };
    const signers = parseAllowedSigners(read<string>('signatures.allowedSigners'));
    const keys = parseKeyPaths(read<string[]>('signatures.gpgKeyFiles'));
    const remote = this.companion.remote !== undefined;
    const named: CompanionKeyNames = companionKeyNames(vscode.workspace.getConfiguration('gongjubaoCompanion'));
    const askCompanion = remote && (named.allowedSigners !== '' || named.gpgKeys.length > 0);
    if (signers === null && keys.length === 0 && !askCompanion) return { config: null, folder: undefined };

    await mkdir(join(this.storage, 'signatures'), { recursive: true, mode: 0o700 });
    const folder = await mkdtemp(join(this.storage, 'signatures', 'build-'));
    await this.sweep(folder);
    try {
      const local = askCompanion ? await this.companion.signatureKeys(named) : null;
      if (askCompanion && local === null) this.output.warn('Signature keys: the GongJuBao Companion did not send the key files on this computer; they are not used.');
      for (const path of local?.unread ?? []) {
        this.output.warn(`Signature keys: the GongJuBao Companion did not send ${path} (missing, not a regular file, over 1 MiB, UTF-16, or not key data).`);
      }

      // SSH: the user's own allowed signers first, so the -c adds to them rather than replacing them.
      const extra: string[] = [];
      if (signers?.kind === 'lines') extra.push(signers.text);
      if (signers?.kind === 'path') {
        const text = (await this.readHere(signers.path, 'allowed-signers file'))?.toString('utf8');
        if (text !== undefined && isAllowedSigners(text)) extra.push(text);
        else if (text !== undefined) this.output.warn(`Signature keys: ${signers.path} has a line without a key; it is not used.`);
      }
      if (local?.allowedSigners) extra.push(local.allowedSigners.text);
      let allowedSignersFile: string | undefined;
      if (extra.length > 0) {
        const own = await this.ownAllowedSigners(folder);
        allowedSignersFile = await write(folder, 'allowed_signers', [own, ...extra].map((text) => (text.endsWith('\n') || text === '' ? text : `${text}\n`)).join(''));
      }

      // GPG: every key is checked to be public key data and copied in, so gpg imports nothing else.
      const files: string[] = [];
      for (const path of keys) {
        const bytes = await this.readHere(path, 'GPG key file');
        if (bytes && isPublicKeyData(bytes)) files.push(await write(folder, `key-${files.length}`, bytes));
        else if (bytes) this.output.warn(`Signature keys: ${path} is not a GPG public key; it is not used.`);
      }
      for (const key of local?.gpgKeys ?? []) files.push(await write(folder, `key-${files.length}`, Buffer.from(key.base64, 'base64')));
      const gnupgHome = files.length > 0 ? await this.keyring(join(folder, 'gnupg'), files) : undefined;
      const config = signatureConfig({ ...(allowedSignersFile ? { allowedSignersFile } : {}), ...(gnupgHome ? { gnupgHome } : {}) });
      if (config === null) {
        await rm(folder, { recursive: true, force: true });
        return { config, folder: undefined };
      }
      return { config, folder };
    } catch (error) {
      await rm(folder, { recursive: true, force: true });
      throw error;
    }
  }

  /**
   * The `build-*` folders a crashed or killed window left, untouched for `STALE_BUILD_MS`. A live
   * window touches the folder it reads every `TOUCH_MS`, so only leftovers are that old.
   */
  private async sweep(keep: string): Promise<void> {
    const root = join(this.storage, 'signatures');
    for (const name of await readdir(root).catch(() => [] as string[])) {
      const path = join(root, name);
      if (!name.startsWith('build-') || path === keep || path === this.current) continue;
      const age = Date.now() - ((await stat(path).catch(() => undefined))?.mtimeMs ?? Date.now());
      if (age > STALE_BUILD_MS) await rm(path, { recursive: true, force: true });
    }
  }

  /** A file the setting names, on the machine where git runs; null (and said once) when it cannot be read. */
  private async readHere(path: string, what: string): Promise<Buffer | null> {
    const bytes = await readKeyFile(path);
    if (bytes === 'not absolute') this.output.warn(`Signature keys: the ${what} ${path} is not an absolute path on this machine; it is not used. A file on this computer in a remote window goes in the GongJuBao Companion's settings.`);
    // Said: a missing file otherwise leaves every SSH commit "good, unknown validity" without a word.
    if (bytes === null) this.output.warn(`Signature keys: the ${what} ${path} could not be read (missing, not a regular file, or over 1 MiB); it is not used.`);
    if (bytes === 'UTF-16') this.output.warn(`Signature keys: the ${what} ${path} is UTF-16, which gpg and ssh-keygen do not read; save it as UTF-8. It is not used.`);
    return Buffer.isBuffer(bytes) ? bytes : null;
  }

  /** The user's own `gpg.ssh.allowedSignersFile` (global configuration), when set and readable. */
  private async ownAllowedSigners(cwd: string): Promise<string> {
    // ponytail: the global value only; a repository's own `gpg.ssh.allowedSignersFile` is replaced by the -c
    // while the setting is set. Upgrade path: build the file per repository.
    const path = (await this.executor.textOrNull(['config', '--global', '--path', '--get', 'gpg.ssh.allowedSignersFile'], { cwd }))?.trim();
    if (!path) return '';
    const bytes = await readKeyFile(path);
    if (!Buffer.isBuffer(bytes)) this.output.warn(`Signature keys: your gpg.ssh.allowedSignersFile ${path} could not be read${typeof bytes === 'string' ? ` (${bytes})` : ''}; only the setting's keys are used.`);
    return Buffer.isBuffer(bytes) ? bytes.toString('utf8') : '';
  }

  /**
   * The private keyring: each file imported, then the imported keys trusted when the folder holds a pubring
   * (`fillKeyring`), with the gpg git runs once it answered `usesHome`. Undefined when none is trusted. The home it returns is in the form that gpg reads: `/c/…` for an MSYS gpg.
   */
  private async keyring(folder: string, files: readonly string[]): Promise<string | undefined> {
    await mkdir(folder, { mode: 0o700 });
    await writeFile(join(folder, 'gpg.conf'), GPG_CONF, { mode: 0o600 });
    // The system's `gpg.program` / `gpg.openpgp.program`, then the global's, which wins. ponytail: not a
    // repository's own, nor `GIT_CONFIG_COUNT` / `GIT_CONFIG_PARAMETERS` (emptied here; one keyring serves
    // every repository). Upgrade path: a keyring per repository.
    const noEnvConfig = { GIT_CONFIG_COUNT: '', GIT_CONFIG_PARAMETERS: '' };
    const windows = process.platform === 'win32';
    const [system, global, execPath] = await Promise.all([
      this.executor.textOrNull(gpgProgramArgs('--system'), { cwd: folder, env: noEnvConfig }),
      this.executor.textOrNull(gpgProgramArgs('--global'), { cwd: folder, env: noEnvConfig }),
      windows ? this.executor.textOrNull(['--exec-path'], { cwd: folder }) : Promise.resolve(''),
    ]);
    const chosen = gitsGpg(configuredGpg([system, global]), execPath ?? '', process.platform, existsSync);
    // Only a gpg that says it uses the private home writes to it (a wrapper could write to the
    // user's keyring). On Windows the native form first, then MSYS's `/c/…`. None: no keyring, E stays.
    // ponytail: a known limit. A `gpg.program` from the user's own global or system config that answers
    // `--version` honestly and changes its home on other commands can still add public keys to the user's
    // keyring; `fillKeyring`'s pubring check stops only its ownertrust, and a wrapper that writes to both
    // folders passes that check too. Upgrade path: none short of not running a configured program.
    let program: string | undefined;
    let home = folder;
    // Looked up here: a relative entry of PATH, or Windows itself, would take a file of the folder VS Code was started in.
    for (const candidate of new Set([chosen, 'gpg'].map((name) => programOnPath(name, process.env.PATH ?? '', isExecutable)))) {
      for (const form of windows ? [folder, msysPath(folder)] : [folder]) {
        if (candidate !== null && program === undefined && usesHome((await gpg(candidate, ['--homedir', form, '--version'], undefined, { LC_ALL: 'C', LANGUAGE: 'C' })).stdout, form, process.platform)) {
          [program, home] = [candidate, form];
        }
      }
    }
    if (program === undefined) {
      for (const file of files) await rm(file, { force: true });
      this.output.warn(`Signature keys: ${chosen === 'gpg' ? 'gpg' : `${chosen} and gpg`} did not answer as GnuPG using the extension's own keyring; the GPG keys are not used.`);
      return undefined;
    }
    const { trusted, notImported, noPubring, trustError } = await fillKeyring((args, input) => gpg(program, args, input), home, files, {
      remove: (file) => rm(file, { force: true }),
      pubring: () => existsSync(join(folder, 'pubring.kbx')) || existsSync(join(folder, 'pubring.gpg')),
    });
    for (const { file, error } of notImported) this.output.warn(`Signature keys: gpg imported no public key from ${file}${error ? ` (${error})` : ''}.`);
    if (noPubring) this.output.warn('Signature keys: gpg reported an import, but the extension\'s own keyring has no pubring; the keys are not trusted or used.');
    if (trustError) this.output.warn(`Signature keys: gpg did not record the keys as trusted (${trustError}); their signatures show as good but untrusted.`);
    if (trusted === 0) return undefined;
    this.output.info(`Signature keys: ${trusted} GPG key(s) in the extension's own keyring.`);
    return home;
  }
}

async function write(dir: string, name: string, content: string | Buffer): Promise<string> {
  const file = join(dir, name);
  await writeFile(file, content, { mode: 0o600 });
  return file;
}

/** `program` (the gpg git runs, `gitsGpg`), no shell; `extra` added to the environment. */
function gpg(program: string, args: readonly string[], input?: string, extra?: Record<string, string>): Promise<{ stdout: string; error?: string }> {
  return new Promise((resolve) => {
    const env = extra === undefined ? undefined : { ...process.env, ...extra };
    const child = execFile(program, [...args], { timeout: GPG_TIMEOUT_MS, windowsHide: true, maxBuffer: 1024 * 1024, ...(env ? { env } : {}) }, (error, stdout, stderr) => {
      resolve(error ? { stdout: String(stdout), error: (String(stderr).trim().split('\n').at(-1) ?? '') || error.message } : { stdout: String(stdout) });
    });
    child.stdin?.end(input ?? '');
  });
}
