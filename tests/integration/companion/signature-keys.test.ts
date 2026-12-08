import * as assert from 'node:assert/strict';
import * as vscode from 'vscode';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { signatureCodes } from '../../../src/git/signatures';
import { SignatureTrust } from '../../../src/log/signature-trust';
import { api, git, gitWithEnv, reset, skipBecause, waitFor } from '../support/harness';

/**
 * IT-LOG-137 — the extension's own signature keys.
 *
 * @covers REQ-LOG-137
 *
 * Real commits, signed for real: two with SSH keys (`gpg.format=ssh`, no network) and one with a
 * GPG key made for the test. Their state is asked as the Log asks it (`signatureCodes`: the user's
 * own keys, then the private keyring for what came back `E`), through the extension's executor.
 * The control for each case is the same read with the settings empty: SSH `N` (no allowed-signers
 * file), GPG `E` (the user's keyring, a private empty one here, has no such key). Every gpg here
 * has its own `GNUPGHOME`, never `~/.gnupg`. In the `companion` label, so the local-file case runs
 * through the real companion command (`forceRemote`) and its own settings; both sides share one
 * disk here, so only a run in WSL shows the cross-host routing.
 */
describe('IT-LOG-137 — signatures checked against the keys the settings name', function () {
  this.timeout(120_000);
  const settings = vscode.workspace.getConfiguration('gongjubao');
  const companionSettings = vscode.workspace.getConfiguration('gongjubaoCompanion');
  const saved = process.env.GNUPGHOME;
  let keys = '';
  let sshCommit = '';
  let ownSshCommit = '';
  let gpgCommit = '';
  let signerHome = '';
  /** Stands for the user's own keyring: empty, so the control can only be `E`. */
  let userHome = '';
  const hasGpg = (() => { try { execFileSync('gpg', ['--version']); return true; } catch { return false; } })();

  type Built = { config: readonly string[]; env: Record<string, string> } | null;
  const seam = async () => (await api()) as unknown as {
    repositories: { git: Parameters<typeof signatureCodes>[0] };
    signatureTrust: { ready(): Promise<Built> };
    companion: { forceRemote: string | undefined; signatureKeys(named: unknown): Promise<unknown> };
  };
  const root = () => git('rev-parse', '--show-toplevel').trim();
  /** git's `%G?` for one commit, as the Log asks it. */
  const code = async (hash: string) => (await signatureCodes((await seam()).repositories.git, root(), [hash])).get(hash);
  const signersFile = (built: Built) => built?.config[1]?.replace(/^gpg\.ssh\.allowedSignersFile=/, '');
  /** Set the settings, then wait for the build that `done` recognises, so an older build cannot pass. */
  const use = async (values: { allowedSigners?: string; gpgKeys?: string[]; companionSigners?: string; companionKeys?: string[] }, done: (built: Built) => boolean) => {
    await settings.update('signatures.allowedSigners', values.allowedSigners, vscode.ConfigurationTarget.Global);
    await settings.update('signatures.gpgKeyFiles', values.gpgKeys, vscode.ConfigurationTarget.Global);
    await companionSettings.update('allowedSignersFile', values.companionSigners, vscode.ConfigurationTarget.Global);
    await companionSettings.update('gpgKeyFiles', values.companionKeys, vscode.ConfigurationTarget.Global);
    await waitFor(async () => done(await (await seam()).signatureTrust.ready()), 'the signature keys were rebuilt');
    return (await seam()).signatureTrust.ready();
  };
  const sshKey = (name: string) => {
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', name, '-f', join(keys, name)]);
    return `${name}@example.invalid ${readFileSync(join(keys, `${name}.pub`), 'utf8')}`;
  };
  const gitConfig = () => { try { return git('config', '--show-origin', '--get-regexp', '^gpg\\.'); } catch { return ''; } };

  before(async () => {
    await reset();
    keys = mkdtempSync(join(tmpdir(), 'ij-sig-'));
    userHome = join(keys, 'user-gnupg');
    mkdirSync(userHome, { mode: 0o700 });
    process.env.GNUPGHOME = userHome;
    writeFileSync(join(keys, 'allowed'), sshKey('signer'));
    // The user's own allowed signers, through their global git config: kept beside the setting's.
    writeFileSync(join(keys, 'own-allowed'), sshKey('own'));
    gitWithEnv({}, '-c', 'gpg.format=ssh', '-c', `user.signingkey=${join(keys, 'signer.pub')}`, 'commit', '-q', '--allow-empty', '-S', '-m', 'ssh signed');
    sshCommit = git('rev-parse', 'HEAD').trim();
    gitWithEnv({}, '-c', 'gpg.format=ssh', '-c', `user.signingkey=${join(keys, 'own.pub')}`, 'commit', '-q', '--allow-empty', '-S', '-m', 'ssh signed by own');
    ownSshCommit = git('rev-parse', 'HEAD').trim();
    if (hasGpg) {
      signerHome = join(keys, 'g');
      mkdirSync(signerHome, { mode: 0o700 });
      const gpg = (...args: string[]) => execFileSync('gpg', ['--homedir', signerHome, '--batch', '--no-tty', ...args], { encoding: 'utf8', env: { ...process.env, GNUPGHOME: signerHome } });
      gpg('--passphrase', '', '--quick-gen-key', 'Signer <signer@example.invalid>', 'ed25519', 'sign', 'never');
      const fpr = gpg('--with-colons', '--list-keys').split('\n').find((line) => line.startsWith('fpr:'))!.split(':')[9]!;
      writeFileSync(join(keys, 'signer.asc'), gpg('--armor', '--export', fpr));
      gitWithEnv({ GNUPGHOME: signerHome }, '-c', 'gpg.format=openpgp', '-c', `user.signingkey=${fpr}`, 'commit', '-q', '--allow-empty', '-S', '-m', 'gpg signed');
      gpgCommit = git('rev-parse', 'HEAD').trim();
    }
  });

  afterEach(async () => {
    (await seam()).companion.forceRemote = undefined;
    delete ((await seam()).companion as { signatureKeys?: unknown }).signatureKeys;
    try { execFileSync('git', ['config', '--global', '--unset', 'gpg.ssh.allowedSignersFile']); } catch { /* not set */ }
    await use({}, (built) => built === null);
  });

  after(async () => {
    if (saved === undefined) delete process.env.GNUPGHOME; else process.env.GNUPGHOME = saved;
    if (signerHome) { try { execFileSync('gpgconf', ['--homedir', signerHome, '--kill', 'all']); } catch { /* no agent ran */ } }
    rmSync(keys, { recursive: true, force: true });
    await reset();
  });

  it('SSH: unset, N; a path or the lines make it G, the user\'s own allowed signers still count, git config untouched', async () => {
    assert.equal(await code(sshCommit), 'N', 'the control: no allowed-signers file anywhere');
    const before = gitConfig();
    execFileSync('git', ['config', '--global', 'gpg.ssh.allowedSignersFile', join(keys, 'own-allowed')]);
    assert.equal(await code(ownSshCommit), 'G', 'the control: the user\'s own file, no setting');
    assert.equal(await code(sshCommit), 'U', 'the control: the user\'s own file does not hold the signer');
    const fromPath = await use({ allowedSigners: join(keys, 'allowed') }, (built) => signersFile(built)?.endsWith('allowed_signers') === true);
    assert.equal(await code(sshCommit), 'G', 'a path');
    assert.equal(await code(ownSshCommit), 'G', 'the user\'s own allowed signers are kept, not replaced');
    const lines = readFileSync(join(keys, 'allowed'), 'utf8').trim();
    const built = await use({ allowedSigners: lines }, (each) => signersFile(each) !== undefined && signersFile(each) !== signersFile(fromPath));
    assert.equal(await code(sshCommit), 'G', 'the lines');
    assert.equal(await code(ownSshCommit), 'G');
    assert.ok(!signersFile(built)!.startsWith(keys), 'git reads the copy in the storage');
    assert.equal(gitConfig(), before, 'the repository\'s git config is as it was');
  });

  it('GPG: the user\'s keyring answers first; the key file answers what it could not check; that keyring is not written', async function () {
    if (!hasGpg) skipBecause(this, 'gpg is not on PATH, so no GPG-signed commit could be made');
    assert.equal(await code(gpgCommit), 'E', 'the control: the user\'s keyring has no such key');
    const userKeyring = () => readdirSync(userHome).sort().map((name) => [name, readFileSync(join(userHome, name)).toString('base64')]);
    const untouched = userKeyring();
    const built = await use({ gpgKeys: [join(keys, 'signer.asc')] }, (each) => each?.env.GNUPGHOME !== undefined);
    assert.equal(await code(gpgCommit), 'G', 'the listed key, in the extension\'s own keyring, on the second pass');
    assert.deepEqual(userKeyring(), untouched, 'the user\'s keyring was not written');
    assert.ok(existsSync(join(built!.env.GNUPGHOME!, 'pubring.kbx')), 'the private keyring is in the extension\'s storage');
    assert.deepEqual(readdirSync(dirname(built!.env.GNUPGHOME!)).filter((name) => name.startsWith('key-')), [], 'the key copies went after the import');
    // The user's own keyring still answers first: with the signer's as the user's, it is the user's G.
    process.env.GNUPGHOME = signerHome;
    try { assert.equal(await code(gpgCommit), 'G'); } finally { process.env.GNUPGHOME = userHome; }
    assert.equal(await code(sshCommit), 'N', 'SSH is as it was: only the GPG setting is set');
  });

  it('each build is a new folder; the one it replaced stays until the grace ends', async () => {
    const first = await use({ allowedSigners: readFileSync(join(keys, 'allowed'), 'utf8').trim() }, (each) => signersFile(each) !== undefined);
    const second = await use({ allowedSigners: `${readFileSync(join(keys, 'allowed'), 'utf8').trim()}\n# again` }, (each) => signersFile(each) !== signersFile(first));
    assert.notEqual(dirname(signersFile(second)!), dirname(signersFile(first)!));
    assert.ok(existsSync(signersFile(first)!), 'a read that started with the first build still finds it');
    assert.ok(readFileSync(signersFile(second)!, 'utf8').includes('# again'));
  });

  it('a build removes the build folders untouched for 10 minutes, and keeps the others', async () => {
    const lines = readFileSync(join(keys, 'allowed'), 'utf8').trim();
    const first = await use({ allowedSigners: lines }, (each) => signersFile(each) !== undefined);
    const signatures = dirname(dirname(signersFile(first)!));
    const stale = join(signatures, 'build-stale-test');
    const fresh = join(signatures, 'build-fresh-test');
    mkdirSync(stale);
    mkdirSync(fresh);
    writeFileSync(join(stale, 'key-0'), 'left by a window that crashed');
    const old = new Date(Date.now() - 20 * 60_000);
    utimesSync(stale, old, old);
    try {
      await use({ allowedSigners: `${lines}\n# again` }, (each) => signersFile(each) !== signersFile(first));
      assert.ok(!existsSync(stale), 'the leftover is removed');
      assert.ok(existsSync(fresh), 'a folder another window may read is kept');
    } finally {
      rmSync(stale, { recursive: true, force: true });
      rmSync(fresh, { recursive: true, force: true });
    }
  });

  it('dispose removes the folder it read and the old ones still in their grace', async () => {
    const storage = mkdtempSync(join(keys, 'storage-'));
    const output = vscode.window.createOutputChannel('IT-LOG-137', { log: true });
    const trust = new SignatureTrust(storage, { useSignatureTrust() { /* this test reads the folders only */ }, textOrNull: async () => null },
      { remote: undefined, signatureKeys: async () => null }, output);
    const lines = readFileSync(join(keys, 'allowed'), 'utf8').trim();
    const ours = async (done: (file: string | undefined) => boolean) => {
      await waitFor(async () => done(signersFile(await trust.ready())), 'this instance rebuilt');
      return signersFile(await trust.ready())!;
    };
    try {
      await use({ allowedSigners: lines }, (each) => signersFile(each) !== undefined);
      const first = await ours((file) => file?.startsWith(storage) === true);
      await use({ allowedSigners: `${lines}\n# again` }, (each) => signersFile(each)?.includes('build-') === true);
      const second = await ours((file) => file !== undefined && file !== first);
      // The control: the first build is in its grace, so it is still there before dispose.
      assert.ok(existsSync(first) && existsSync(second));
      trust.dispose();
      assert.deepEqual(readdirSync(join(storage, 'signatures')), [], 'no build folder is left');
    } finally {
      trust.dispose();
      output.dispose();
    }
  });

  it('remote: the companion sends the files its own settings name; GongJuBao\'s own settings name no local file', async function () {
    const extension = await seam();
    const asked: unknown[] = [];
    const real = extension.companion.signatureKeys.bind(extension.companion);
    (extension.companion as { signatureKeys(named: unknown): Promise<unknown> }).signatureKeys = async (named) => {
      const answer = await real(named);
      asked.push(answer);
      return answer;
    };
    extension.companion.forceRemote = 'wsl';
    // A FIFO among them answers at once (opened without blocking) and is not sent.
    execFileSync('mkfifo', [join(keys, 'fifo')]);
    const gpgKeys = hasGpg ? [join(keys, 'signer.asc'), join(keys, 'fifo')] : [join(keys, 'fifo')];
    const built = await use({ companionSigners: join(keys, 'allowed'), companionKeys: gpgKeys },
      (each) => signersFile(each) !== undefined && (!hasGpg || each?.env.GNUPGHOME !== undefined));
    const answer = asked.at(-1) as { allowedSigners: { text: string } | null; unread: string[] };
    assert.ok(answer.allowedSigners?.text.includes('signer@example.invalid'), 'the companion sent the file');
    assert.deepEqual(answer.unread, [join(keys, 'fifo')]);
    assert.ok(!signersFile(built)!.startsWith(keys), 'git reads the copy in the storage, not the local path');
    assert.equal(await code(sshCommit), 'G', 'SSH through the companion');
    if (hasGpg) assert.equal(await code(gpgCommit), 'G', 'GPG through the companion');
  });
});
