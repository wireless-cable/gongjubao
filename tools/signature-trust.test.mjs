/**
 * The extension's own signature keys (REQ-LOG-137) — UT-LOG-137.
 *
 * Tier 1: the settings as parsed, the content checks, the argv and environment a signature read
 * gets, the two passes, and the companion's answer as checked. No git, no gpg (REQ-TST-001);
 * IT-LOG-137 runs both, and `tools/companion-keys.test.mjs` runs the companion's bundle.
 */
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { posix, win32 } from 'node:path';
import {
  parseAllowedSigners, parseKeyPaths, expandHome, readablePath, readsSignatures, signatureConfig, gpgImportArgs, importedFingerprints,
  ownertrust, fillKeyring, gitsGpg, configuredGpg, gpgProgramArgs, usesHome, msysPath, isAllowedSigners, isPublicKeyData, utf8Bytes, recheckable, withoutBom, companionKeyNames, MAX_KEY_FILES, MAX_KEY_FILE_BYTES,
} from '../src/core/log/signature-trust.ts';
import { parseSignatureKeysAnswer } from '../src/core/theme/companion.ts';
import { GitExecutor, SIGNATURE_KEYS_WAIT_MS } from '../src/git/executor.ts';
import { signatureCodes } from '../src/git/signatures.ts';
import { signatureLookupArgs, graphArgs } from '../src/core/log/order.ts';

const LINE = 'me@example.invalid ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample';
const bytes = (text) => new TextEncoder().encode(text);
/** One new-format OpenPGP packet: tag, one-byte length, body. */
const pkt = (tag, body = [1]) => [0xc0 | tag, body.length, ...body];
/** A public key's packet sequence: public key, user ID, signature. */
const PUB = Uint8Array.from([...pkt(6, [4, 1, 2]), ...pkt(13, [0x41]), ...pkt(2, [4])]);
const armour = (data) => `-----BEGIN PGP PUBLIC KEY BLOCK-----\nComment: test\n\n${Buffer.from(data).toString('base64')}\n=AbCd\n-----END PGP PUBLIC KEY BLOCK-----\n`;
const ARMOUR = armour(PUB);

/** @covers REQ-LOG-137 */
describe('UT-LOG-137 — the signature key settings', () => {
  it('reads allowed signers as a path, or as the lines themselves', () => {
    expect(parseAllowedSigners('')).toBeNull();
    expect(parseAllowedSigners('   ')).toBeNull();
    expect(parseAllowedSigners(42)).toBeNull();
    expect(parseAllowedSigners('~/.ssh/allowed_signers')).toEqual({ kind: 'path', path: '~/.ssh/allowed_signers' });
    // One line with a key is lines, not a file of that name; a newline is lines too.
    expect(parseAllowedSigners(LINE)).toEqual({ kind: 'lines', text: `${LINE}\n` });
    expect(parseAllowedSigners(`${LINE}\nother@example.invalid ssh-rsa AAAAB3Nza\n`)).toMatchObject({ kind: 'lines' });
    expect(parseAllowedSigners('* namespaces="git" sk-ssh-ed25519@openssh.com AAAAGnNr')).toMatchObject({ kind: 'lines' });
  });

  it('reads key paths as a list, each once, at most the cap', () => {
    expect(parseKeyPaths(undefined)).toEqual([]);
    expect(parseKeyPaths('~/key.asc')).toEqual([]);
    expect(parseKeyPaths(['~/key.asc', 7, '', ' /x.asc ', '~/key.asc', 'a\nb'])).toEqual(['~/key.asc', '/x.asc']);
    expect(parseKeyPaths(Array.from({ length: MAX_KEY_FILES + 4 }, (_, i) => `/k${i}.asc`))).toHaveLength(MAX_KEY_FILES);
  });

  it('expands ~ against the home of the machine that reads the path', () => {
    expect(expandHome('~', '/home/me')).toBe('/home/me');
    expect(expandHome('~/a/b', '/home/me')).toBe('/home/me/a/b');
    expect(expandHome('~\\a', 'C:\\Users\\me')).toBe('C:\\Users\\me\\a');
    expect(expandHome('~other/a', '/home/me')).toBe('~other/a');
  });

  it('opens only an absolute path, and on Windows never a UNC or device path', () => {
    const linux = (path) => readablePath(path, '/home/me', 'linux', posix.isAbsolute);
    const windows = (path) => readablePath(path, 'C:\\Users\\me', 'win32', win32.isAbsolute);
    expect(linux('~/k.asc')).toBe('/home/me/k.asc');
    expect(linux('k.asc')).toBeNull();
    // A Windows path on a Linux remote is not a file there.
    expect(linux('C:\\Users\\me\\k.asc')).toBeNull();
    expect(windows('C:\\Users\\me\\k.asc')).toBe('C:\\Users\\me\\k.asc');
    expect(windows('~\\k.asc')).toBe('C:\\Users\\me\\k.asc');
    for (const unc of ['\\\\attacker\\share\\k', '//attacker/share/k', '\\\\?\\C:\\k', '\\\\.\\pipe\\x', '\\/attacker/k']) expect(windows(unc), unc).toBeNull();
    expect(windows('C:k.asc')).toBeNull();
  });
});

/** @covers REQ-LOG-137 */
describe('UT-LOG-137 — only key content is used', () => {
  it('takes allowed-signers lines only when every line that is not blank or a comment has a key', () => {
    expect(isAllowedSigners(`# mine\n\n${LINE}\n* cert-authority ssh-ed25519 AAAAC3Nza\n`)).toBe(true);
    expect(isAllowedSigners('root:x:0:0:root:/root:/bin/bash\n')).toBe(false);
    expect(isAllowedSigners(`${LINE}\nexport PATH=/x\n`)).toBe(false);
    expect(isAllowedSigners('# only a comment\n')).toBe(false);
  });

  it('takes GPG public keys only: armour of public key blocks, or a public-key packet', () => {
    expect(isPublicKeyData(bytes(ARMOUR))).toBe(true);
    expect(isPublicKeyData(bytes(ARMOUR + ARMOUR))).toBe(true);
    expect(isPublicKeyData(bytes(ARMOUR + '-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQ\n-----END PGP PRIVATE KEY BLOCK-----\n'))).toBe(false);
    expect(isPublicKeyData(bytes('-----BEGIN PGP PRIVATE KEY BLOCK-----\n'))).toBe(false);
    // Old format tag 6 (0x99), new format tag 6 (0xC6); tag 5 is a secret key (0x95, 0xC5).
    expect(isPublicKeyData(Uint8Array.of(0x99, 0x00, 0x01, 0x04))).toBe(true);
    expect(isPublicKeyData(Uint8Array.of(0xc6, 0x01, 0x04))).toBe(true);
    expect(isPublicKeyData(Uint8Array.of(0x95, 0x00, 0x01, 0x04))).toBe(false);
    expect(isPublicKeyData(Uint8Array.of(0xc5, 0x01, 0x04))).toBe(false);
    expect(isPublicKeyData(bytes('root:x:0:0'))).toBe(false);
    expect(isPublicKeyData(new Uint8Array())).toBe(false);
  });

  it('walks every packet: public ones only, in the old and the new length formats', () => {
    expect(isPublicKeyData(PUB)).toBe(true);
    // Old format: public key with a two-byte length, public subkey one-byte, signature four-byte.
    expect(isPublicKeyData(Uint8Array.of(0x99, 0, 2, 4, 1, 0xb8, 1, 9, 0x8a, 0, 0, 0, 1, 7))).toBe(true);
    // New format: a two-byte length (192) and a five-byte one.
    expect(isPublicKeyData(Uint8Array.from([0xc6, 0xc0, 0x00, ...new Array(192).fill(1), 0xcd, 0xff, 0, 0, 0, 1, 0x41]))).toBe(true);
    expect(isPublicKeyData(Uint8Array.from([...PUB, ...pkt(5)])), 'a secret key after the public one').toBe(false);
    expect(isPublicKeyData(Uint8Array.from([...PUB, ...pkt(7)])), 'a secret subkey').toBe(false);
    expect(isPublicKeyData(Uint8Array.from([...PUB, 0x95, 0, 1, 0])), 'an old-format secret key').toBe(false);
    expect(isPublicKeyData(Uint8Array.from([...pkt(5), ...PUB])), 'a secret key first').toBe(false);
    expect(isPublicKeyData(Uint8Array.from([...PUB, ...pkt(18)])), 'an encrypted packet').toBe(false);
    expect(isPublicKeyData(Uint8Array.from([...PUB, 0])), 'a byte that is no packet').toBe(false);
    expect(isPublicKeyData(Uint8Array.of(0xc6, 5, 1)), 'a length past the end').toBe(false);
    expect(isPublicKeyData(Uint8Array.of(0xc6, 0xc0)), 'a two-byte length cut short').toBe(false);
    expect(isPublicKeyData(Uint8Array.of(0xc6, 0xe1, 1, 1)), 'a partial body length').toBe(false);
    expect(isPublicKeyData(Uint8Array.of(0x9b, 1)), 'an indeterminate length').toBe(false);
  });

  it('takes armour only when each block decodes to public packets and nothing is around the blocks', () => {
    expect(isPublicKeyData(bytes(ARMOUR.replace(/\n/g, '\r\n')))).toBe(true);
    expect(isPublicKeyData(bytes(`\n${ARMOUR}\n${ARMOUR}\n`))).toBe(true);
    expect(isPublicKeyData(bytes(armour([...PUB, ...pkt(5)]))), 'secret packets in public armour').toBe(false);
    expect(isPublicKeyData(bytes(`${ARMOUR}AWS_SECRET=abc\n`)), 'text after the armour').toBe(false);
    expect(isPublicKeyData(bytes(`a note\n${ARMOUR}`)), 'text before the armour').toBe(false);
    expect(isPublicKeyData(bytes(ARMOUR.replace(/\n=AbCd/, '\n!!!'))), 'not base64').toBe(false);
    expect(isPublicKeyData(bytes('-----BEGIN PGP PUBLIC KEY BLOCK-----\n\n-----END PGP PUBLIC KEY BLOCK-----\n')), 'an empty block').toBe(false);
  });

  it('drops a UTF-8 byte order mark at the byte level, and names UTF-16', () => {
    expect(withoutBom(Uint8Array.from([0xef, 0xbb, 0xbf, ...bytes(ARMOUR)]))).toEqual(bytes(ARMOUR));
    expect(isPublicKeyData(withoutBom(Uint8Array.from([0xef, 0xbb, 0xbf, ...bytes(ARMOUR)])))).toBe(true);
    expect(withoutBom(Uint8Array.of(0xff, 0xfe, 0x2d, 0))).toBe('UTF-16');
    expect(withoutBom(Uint8Array.of(0xfe, 0xff, 0, 0x2d))).toBe('UTF-16');
    expect(withoutBom(bytes(LINE))).toEqual(bytes(LINE));
  });

  it('reads the companion\'s two settings as the user set them, never a default', () => {
    const settings = (values) => ({ inspect: (key) => values[key] });
    expect(companionKeyNames(settings({ allowedSignersFile: { defaultValue: '/etc/x' }, gpgKeyFiles: { defaultValue: ['/k'] } })))
      .toEqual({ allowedSigners: '', gpgKeys: [] });
    expect(companionKeyNames(settings({ allowedSignersFile: { defaultValue: '/etc/x', globalValue: ' /mine ' }, gpgKeyFiles: { globalValue: ['/k', '/k'] } })))
      .toEqual({ allowedSigners: '/mine', gpgKeys: ['/k'] });
    expect(companionKeyNames(settings({}))).toEqual({ allowedSigners: '', gpgKeys: [] });
  });

  it('counts the text limit in UTF-8 bytes', () => {
    expect(utf8Bytes('é')).toBe(2);
    expect(utf8Bytes('a')).toBe(1);
  });
});

/** @covers REQ-LOG-137 */
describe('UT-LOG-137 — which reads get the keys, and how', () => {
  it('names the reads that ask git for a signature, and only by their options', () => {
    expect(readsSignatures(signatureLookupArgs(['a'.repeat(40)]))).toBe(true);
    expect(readsSignatures(graphArgs({ order: 'date', firstParentOnly: false, noMerges: false, limit: 10, signatures: true }))).toBe(true);
    expect(readsSignatures(graphArgs({ order: 'date', firstParentOnly: false, noMerges: false, limit: 10 }))).toBe(false);
    expect(readsSignatures(['show', '--no-patch', '--format=%H%x1f%G?%x1f%GS%x1f%GK%x1f%B', 'HEAD'])).toBe(true);
    expect(readsSignatures(['log', '--show-signature', '-1'])).toBe(true);
    expect(readsSignatures(['log', '--format=%%G?'])).toBe(false);
    expect(readsSignatures(['status', '--porcelain=v2'])).toBe(false);
    // An operand spelled like the option is not the option.
    expect(readsSignatures(['log', '--format=%H', '--end-of-options', '--format=%G?'])).toBe(false);
    expect(readsSignatures(['log', '--format=%H', '--', '--format=%G?'])).toBe(false);
    expect(readsSignatures(['log', '--', '--show-signature'])).toBe(false);
  });

  it('builds -c gpg.ssh.allowedSignersFile and GNUPGHOME, each only when set', () => {
    expect(signatureConfig({})).toBeNull();
    expect(signatureConfig({ allowedSignersFile: '/s/allowed signers' })).toEqual({ config: ['-c', 'gpg.ssh.allowedSignersFile=/s/allowed signers'], env: {} });
    expect(signatureConfig({ gnupgHome: '/s/gnupg' })).toEqual({ config: [], env: { GNUPGHOME: '/s/gnupg' } });
  });

  it('imports into the private keyring only, without starting an agent, and trusts what it imported', () => {
    expect(gpgImportArgs('/s/gnupg', '/k/a.asc')).toEqual([
      '--homedir', '/s/gnupg', '--batch', '--no-tty', '--no-autostart', '--no-permission-warning',
      '--import-options', 'import-show', '--with-colons', '--import', '--', '/k/a.asc',
    ]);
    const shown = 'pub:-:255:22:0000111122223333:1795891834:::-:::scSC:::::ed25519:::0:\n'
      + 'fpr:::::::::AAAABBBBCCCCDDDDEEEEFFFF0000111122223333:\n'
      + 'sub:-:255:18:1111111111111111:1795891834::::::e:::::cv25519::\n'
      + 'fpr:::::::::2222222222222222222222222222222222222222:\n';
    expect(importedFingerprints(shown)).toEqual(['AAAABBBBCCCCDDDDEEEEFFFF0000111122223333']);
    expect(ownertrust(['AB', 'CD'])).toBe('AB:5:\nCD:5:\n');
  });

  /**
   * The Windows check of #203 (a Windows 11 machine with Git for Windows and its MSYS gpg): the installer's
   * PATH has only `Git\\cmd`, so `gpg` from PATH is not found while git runs its own `usr\\bin\\gpg.exe`; and that
   * gpg reads `--homedir C:\\…` and `GNUPGHOME=C:\\…` (or `C:/…`) as relative to its working directory
   * ("gpg: Fatal: /c/<cwd>/C:\\Users\\…\\gnupg: directory does not exist!"), so the import fails and the
   * second pass answers E; `/c/Users/…` works (E → G measured). The exec path and the Home line are that machine's.
   */
  it('runs the gpg git runs, and gives an MSYS gpg the private keyring as /c/…, never C:\\…', () => {
    const bundled = 'C:\\Program Files\\Git\\usr\\bin\\gpg.exe';
    const there = (path) => path === bundled;
    expect(gitsGpg('', 'C:/Program Files/Git/ucrt64/libexec/git-core\n', 'win32', there)).toBe(bundled);
    expect(gitsGpg('gpg\n', 'C:/Program Files/Git/ucrt64/libexec/git-core', 'win32', there)).toBe(bundled);
    expect(gitsGpg('C:/GnuPG/bin/gpg.exe\n', 'C:/Program Files/Git/ucrt64/libexec/git-core', 'win32', there)).toBe('C:/GnuPG/bin/gpg.exe');
    expect(gitsGpg('', 'C:/scoop/git/libexec/git-core', 'win32', there)).toBe('gpg');
    expect(gitsGpg('', '', 'win32', there)).toBe('gpg');
    expect(gitsGpg('', '/usr/libexec/git-core', 'linux', () => true)).toBe('gpg');
    expect(gitsGpg('/opt/gpg2\n', '/usr/libexec/git-core', 'linux', () => true)).toBe('/opt/gpg2');

    const home = 'C:\\Users\\me\\AppData\\Roaming\\Code\\User\\globalStorage\\x\\signatures\\build-1\\gnupg';
    expect(msysPath(home)).toBe('/c/Users/me/AppData/Roaming/Code/User/globalStorage/x/signatures/build-1/gnupg');
    expect(msysPath('D:/k/gnupg')).toBe('/d/k/gnupg');
    expect(msysPath('/home/me/gnupg')).toBe('/home/me/gnupg');
  });

  it('reads gpg.program and gpg.openpgp.program, the last one git would use, the global over the system (review 1-2)', () => {
    expect(gpgProgramArgs('--global')).toEqual(['config', '--global', '--includes', '--type=path', '-z', '--get-regexp', '^gpg\\.(openpgp\\.)?program$']);
    // `git config -z --get-regexp` records as git 2.56 printed them for a file with both keys.
    const global = 'gpg.openpgp.program\n/h/a b\0gpg.program\n/glob/gpg\0gpg.openpgp.program\n/h/last\0';
    expect(configuredGpg(['gpg.program\n/sys/gpg\0', global])).toBe('/h/last');
    expect(configuredGpg(['gpg.openpgp.program\n/sys/gpg\0', null])).toBe('/sys/gpg');
    expect(configuredGpg([null, 'gpg.program\n/glob/gpg\0'])).toBe('/glob/gpg');
    expect(configuredGpg([null, null])).toBe('');
  });

  it('writes a keyring only with a gpg whose --version names the private home', () => {
    const linux = 'gpg (GnuPG) 2.5.24\nlibgcrypt 1.11.2\nHome: /s/build-1/gnupg\nSupported algorithms:\n';
    expect(usesHome(linux, '/s/build-1/gnupg', 'linux')).toBe(true);
    expect(usesHome(linux.replace('/s/build-1/gnupg', '/home/me/.gnupg'), '/s/build-1/gnupg', 'linux')).toBe(false);
    expect(usesHome('a wrapper\nHome: /s/build-1/gnupg\n', '/s/build-1/gnupg', 'linux')).toBe(false);
    expect(usesHome('gpg (GnuPG) 2.5.24\n', '/s/build-1/gnupg', 'linux')).toBe(false);
    // That machine's MSYS gpg given the native form, then the MSYS form; a native gpg with other case and slashes.
    expect(usesHome('gpg (GnuPG) 2.4.9\nHome: /c/Users/me/C:\\Users\\me\\w203t\n', 'C:\\Users\\me\\w203t', 'win32')).toBe(false);
    expect(usesHome('gpg (GnuPG) 2.4.9\nHome: /c/Users/me/w203t\n', '/c/Users/me/w203t', 'win32')).toBe(true);
    expect(usesHome('gpg (GnuPG) 2.4.7\r\nHome: c:/users/me/w203t\r\n', 'C:\\Users\\me\\w203t', 'win32')).toBe(true);
    expect(usesHome('gpg (GnuPG) 2.4.7\nHome: C:\\Users\\Me\\w203t\n', 'C:\\Users\\me\\w203t', 'linux')).toBe(false);
  });

  it('trusts nothing when gpg reports an import but the private folder has no pubring (review: a wrapper that moves --homedir)', async () => {
    const fpr = 'AAAABBBBCCCCDDDDEEEEFFFF0000111122223333';
    const shown = `pub:-:255:22:0000111122223333:1:::-:::scESC::::::23::0:\nfpr:::::::::${fpr}:\n`;
    const fill = async (pubring) => {
      const calls = [], removed = [];
      const gpg = async (args, input) => { calls.push(args.includes('--import-ownertrust') ? 'ownertrust' : 'import'); return { stdout: input === undefined ? shown : '' }; };
      const result = await fillKeyring(gpg, '/s/build-1/gnupg', ['/s/build-1/key-0'], { remove: async (file) => { removed.push(file); }, pubring: () => pubring });
      return { ...result, calls, removed };
    };
    expect(await fill(false)).toMatchObject({ trusted: 0, noPubring: true, calls: ['import'], removed: ['/s/build-1/key-0'] });
    // The control: with a pubring the same import is trusted.
    expect(await fill(true)).toMatchObject({ trusted: 1, noPubring: false, notImported: [], calls: ['import', 'ownertrust'], removed: ['/s/build-1/key-0'] });
  });

  it('keeps a UNC path, ignores a trailing separator, and matches gpg.exe in any case (review 4-5)', () => {
    expect(msysPath('\\\\srv\\share\\x\\gnupg')).toBe('//srv/share/x/gnupg');
    const unc = '\\\\srv\\share\\Git\\usr\\bin\\gpg.exe';
    expect(gitsGpg('', '\\\\srv\\share\\Git\\ucrt64\\libexec\\git-core', 'win32', (path) => path === unc)).toBe(unc);
    const bundled = 'C:\\Program Files\\Git\\usr\\bin\\gpg.exe';
    const there = (path) => path === bundled;
    expect(gitsGpg('', 'C:/Program Files/Git/ucrt64/libexec/git-core/\n', 'win32', there)).toBe(bundled);
    expect(gitsGpg('GPG.EXE', 'C:/Program Files/Git/ucrt64/libexec/git-core', 'win32', there)).toBe(bundled);
    expect(gitsGpg('Gpg', 'C:/Program Files/Git/ucrt64/libexec/git-core', 'win32', there)).toBe(bundled);
    expect(gitsGpg('gpg2', 'C:/Program Files/Git/ucrt64/libexec/git-core', 'win32', there)).toBe('gpg2');
  });
});

/** A fake child that records what it was started with. */
function recorder() {
  const spawned = [];
  const spawn = (executable, argv, options) => {
    spawned.push({ argv, env: options.env });
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stdout.setEncoding = () => {};
    c.stderr = new EventEmitter();
    c.stderr.setEncoding = () => {};
    c.stdin = { end: () => {}, on: () => c.stdin };
    c.kill = () => {};
    setImmediate(() => c.emit('close', 0, null));
    return c;
  };
  return { spawned, spawn };
}

/** @covers REQ-LOG-137 */
describe('UT-LOG-137 — the executor hands the keys to signature reads only', () => {
  const lookup = signatureLookupArgs(['a'.repeat(40)]);
  const keyed = () => signatureConfig({ allowedSignersFile: '/s/allowed', gnupgHome: '/s/gnupg' });

  it('adds nothing when no setting is set: argv and environment as today', async () => {
    const plain = recorder();
    await new GitExecutor('git', plain.spawn).run(lookup, { cwd: '/repo' });
    const unset = recorder();
    const executor = new GitExecutor('git', unset.spawn);
    executor.useSignatureTrust(Promise.resolve(null));
    await executor.run(lookup, { cwd: '/repo' });
    await executor.run(lookup, { cwd: '/repo', privateKeyring: true });
    expect(unset.spawned[0].argv).toEqual(plain.spawned[0].argv);
    expect(unset.spawned[1].argv).toEqual(plain.spawned[0].argv);
    expect(unset.spawned[1].env.GNUPGHOME).toBe(process.env.GNUPGHOME);
    expect(executor.hasPrivateKeyring()).toBe(false);
  });

  it('gives SSH every signature read, and GNUPGHOME only to the second pass', async () => {
    const { spawned, spawn } = recorder();
    const executor = new GitExecutor('git', spawn);
    executor.useSignatureTrust(Promise.resolve(keyed()));
    await executor.run(lookup, { cwd: '/repo' });
    await executor.run(lookup, { cwd: '/repo', privateKeyring: true });
    await executor.run(['status', '--porcelain=v2'], { cwd: '/repo', privateKeyring: true });
    const [first, second, status] = spawned;
    const at = first.argv.indexOf('log');
    expect(first.argv.slice(at - 2, at)).toEqual(['-c', 'gpg.ssh.allowedSignersFile=/s/allowed']);
    expect(first.argv.slice(at)).toEqual(lookup);
    expect(first.env.GNUPGHOME).toBe(process.env.GNUPGHOME);
    expect(second.env.GNUPGHOME).toBe('/s/gnupg');
    expect(executor.hasPrivateKeyring()).toBe(true);
    expect(status.argv.join(' ')).not.toContain('allowedSignersFile');
    expect(status.env.GNUPGHOME).toBe(process.env.GNUPGHOME);
  });

  it('never gives a mutation the keys, whatever its format says', async () => {
    const { spawned, spawn } = recorder();
    const executor = new GitExecutor('git', spawn);
    executor.useSignatureTrust(Promise.resolve(keyed()));
    // The control: a read first, which waits for the build, so the keys are in place for the mutation.
    await executor.run(lookup, { cwd: '/repo' });
    expect(spawned[0].argv.join(' ')).toContain('allowedSignersFile');
    await executor.run(['commit', '--allow-empty', '-m', 'x', '--format=%G?'], { cwd: '/repo', intent: 'mutate', privateKeyring: true });
    expect(spawned[1].argv.join(' ')).not.toContain('allowedSignersFile');
    expect(spawned[1].env.GNUPGHOME).toBe(process.env.GNUPGHOME);
  });

  it('waits for the keys being built before a signature read, and not before any other', async () => {
    const { spawned, spawn } = recorder();
    const executor = new GitExecutor('git', spawn);
    let build;
    executor.useSignatureTrust(new Promise((resolve) => { build = resolve; }));
    const status = executor.run(['status'], { cwd: '/repo' });
    const read = executor.run(lookup, { cwd: '/repo', privateKeyring: true });
    await status;
    expect(spawned).toHaveLength(1);
    build(signatureConfig({ gnupgHome: '/s/gnupg' }));
    await read;
    expect(spawned[1].env.GNUPGHOME).toBe('/s/gnupg');
  });

  it('stops waiting after the cap, runs without any keys, and says so once per build', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { spawned, spawn } = recorder();
      const executor = new GitExecutor('git', spawn);
      // The control: keys from an earlier build, which a late read must not get either.
      executor.useSignatureTrust(Promise.resolve(keyed()));
      await executor.run(lookup, { cwd: '/repo' });
      expect(spawned[0].argv.join(' ')).toContain('allowedSignersFile');
      let late = 0;
      executor.useSignatureTrust(new Promise(() => {}), () => late++);
      const first = executor.run(lookup, { cwd: '/repo', privateKeyring: true });
      const second = executor.run(lookup, { cwd: '/repo' });
      await vi.advanceTimersByTimeAsync(SIGNATURE_KEYS_WAIT_MS - 1);
      expect(spawned).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      await Promise.all([first, second]);
      expect(spawned).toHaveLength(3);
      for (const read of spawned.slice(1)) {
        expect(read.argv.join(' ')).not.toContain('allowedSignersFile');
        expect(read.env.GNUPGHOME).toBe(process.env.GNUPGHOME);
      }
      expect(late).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops waiting when the read is cancelled', async () => {
    const { spawned, spawn } = recorder();
    const executor = new GitExecutor('git', spawn);
    let late = 0;
    executor.useSignatureTrust(new Promise(() => {}), () => late++);
    const cancel = new AbortController();
    const read = executor.run(lookup, { cwd: '/repo', signal: cancel.signal });
    await new Promise((resolve) => setImmediate(resolve));
    cancel.abort();
    await read;
    expect(spawned.length).toBeLessThanOrEqual(1);
    expect(late).toBe(0);
  });

  it('refuses a signature read inside a planned job, which would wait in the queue slot', async () => {
    const { spawn } = recorder();
    const executor = new GitExecutor('git', spawn);
    executor.useSignatureTrust(new Promise(() => {}));
    await expect(executor.runPlanned('/repo', 'plan', async (read) => {
      await read(lookup);
      return { exitCode: 0, stdout: '', stderr: '' };
    })).rejects.toThrow(/signature read/);
    let ran = false;
    await executor.runPlanned('/repo', 'plan', async (read) => {
      await read(['status', '--porcelain=v2']);
      ran = true;
      return { exitCode: 0, stdout: '', stderr: '' };
    });
    expect(ran).toBe(true);
  });

  it('adds nothing while the workspace is untrusted', async () => {
    const { spawned, spawn } = recorder();
    const executor = new GitExecutor('git', spawn, () => false, undefined, () => false);
    executor.useSignatureTrust(Promise.resolve(keyed()));
    await executor.run(lookup, { cwd: '/repo', privateKeyring: true });
    const read = spawned.find((each) => each.argv.includes('--no-walk=unsorted'));
    expect(read.argv.join(' ')).not.toContain('allowedSignersFile');
    expect(read.env.GNUPGHOME).toBe(process.env.GNUPGHOME);
  });
});

const A = 'a'.repeat(40), B = 'b'.repeat(40), C = 'c'.repeat(40), D = 'd'.repeat(40);

/** A git that answers `%G?` from `user` (the user's keyring) or `own` (the private one); `bug` hashes fail any batch. */
const fakeGit = ({ user, own = {}, bug = [], keyring = true }) => {
  const calls = [];
  return {
    calls,
    hasPrivateKeyring: () => keyring,
    async textOrNull(args, options) {
      const hashes = args.slice(args.indexOf('--end-of-options') + 1);
      calls.push({ hashes, privateKeyring: options.privateKeyring === true });
      if (hashes.some((hash) => bug.includes(hash))) return null;
      const codes = options.privateKeyring ? own : user;
      return hashes.map((hash) => `${hash}\x1f${codes[hash] ?? 'N'}`).join('\0') + '\0';
    },
  };
};

/** @covers REQ-LOG-137 */
describe('UT-LOG-137 — two passes: the user\'s keys first, the private keyring for what they could not check', () => {
  it('asks again only the E commits, and the user\'s own B, R and X stand', async () => {
    const git = fakeGit({ user: { [A]: 'E', [B]: 'B', [C]: 'R', [D]: 'X' }, own: { [A]: 'G', [B]: 'G', [C]: 'G', [D]: 'G' } });
    const codes = await signatureCodes(git, '/repo', [A, B, C, D]);
    expect(Object.fromEntries(codes)).toEqual({ [A]: 'G', [B]: 'B', [C]: 'R', [D]: 'X' });
    expect(git.calls).toEqual([{ hashes: [A, B, C, D], privateKeyring: false }, { hashes: [A], privateKeyring: true }]);
  });

  it('makes no second pass without a private keyring, or with nothing to recheck', async () => {
    const none = fakeGit({ user: { [A]: 'E' }, keyring: false });
    expect(Object.fromEntries(await signatureCodes(none, '/repo', [A]))).toEqual({ [A]: 'E' });
    expect(none.calls).toHaveLength(1);
    const good = fakeGit({ user: { [A]: 'G' } });
    await signatureCodes(good, '/repo', [A]);
    expect(good.calls).toHaveLength(1);
    expect(recheckable('E')).toBe(true);
    expect(['G', 'U', 'B', 'X', 'Y', 'R', 'N'].some(recheckable)).toBe(false);
  });

  it('keeps the batch when one commit makes git fail: split, that commit E', async () => {
    const git = fakeGit({ user: { [A]: 'G', [B]: 'N', [D]: 'G' }, bug: [C], keyring: false });
    expect(Object.fromEntries(await signatureCodes(git, '/repo', [A, B, C, D]))).toEqual({ [A]: 'G', [B]: 'N', [C]: 'E', [D]: 'G' });
    // A failure that is not one commit's (both halves fail) costs three processes, not one per commit.
    const gone = fakeGit({ user: {}, bug: [A, B, C, D], keyring: false });
    expect((await signatureCodes(gone, '/repo', [A, B, C, D])).size).toBe(0);
    expect(gone.calls).toHaveLength(3);
  });
});

/** @covers REQ-LOG-137 */
describe('UT-LOG-137 — the companion\'s key files are data, checked before use', () => {
  const key = Buffer.from(ARMOUR).toString('base64');
  const named = { allowedSigners: 'C:\\a', gpgKeys: ['C:\\k.asc'] };

  it('takes allowed signers text and GPG keys for the paths the companion settings name', () => {
    const parsed = parseSignatureKeysAnswer({ protocol: 1, allowedSigners: { path: 'C:\\a', text: `${LINE}\n` }, gpgKeys: [{ path: 'C:\\k.asc', base64: key }], unread: ['C:\\gone.asc'] }, named);
    expect(parsed.reason).toBeUndefined();
    expect(parsed.value.allowedSigners).toEqual({ path: 'C:\\a', text: `${LINE}\n` });
    expect(Buffer.from(parsed.value.gpgKeys[0].base64, 'base64').toString('utf8')).toContain('PUBLIC KEY BLOCK');
    expect(parsed.value.unread).toEqual(['C:\\gone.asc']);
  });

  it('drops an entry for a path the companion settings do not name', () => {
    const parsed = parseSignatureKeysAnswer({ protocol: 1, allowedSigners: { path: '/etc/ssh/x', text: `${LINE}\n` }, gpgKeys: [{ path: '/other.asc', base64: key }], unread: [] }, named);
    expect(parsed.value).toEqual({ allowedSigners: null, gpgKeys: [], unread: [] });
  });

  it('refuses another protocol, a file that is not keys, bad base64, a secret key, too many or too large files', () => {
    const answer = (over) => parseSignatureKeysAnswer({ protocol: 1, allowedSigners: null, gpgKeys: [], ...over }, named);
    expect(answer({ protocol: 2 }).protocol).toBe(2);
    expect(answer({ allowedSigners: { path: 'C:\\a', text: 'root:x:0:0:root:/root:/bin/bash\n' } }).value).toBeNull();
    expect(answer({ allowedSigners: { path: 'C:\\a', text: `${LINE}\0` } }).value).toBeNull();
    // In bytes: 'é' is two, so half the limit in characters plus one is over it.
    const wide = `${LINE} ${'é'.repeat(Math.floor(MAX_KEY_FILE_BYTES / 2))}\n`;
    expect(wide.length).toBeLessThan(MAX_KEY_FILE_BYTES);
    expect(answer({ allowedSigners: { path: 'C:\\a', text: wide } }).value).toBeNull();
    expect(answer({ gpgKeys: [{ path: 'C:\\k.asc', base64: 'not base64!' }] }).value).toBeNull();
    expect(answer({ gpgKeys: [{ path: 'C:\\k.asc', base64: Buffer.from('root:x:0:0').toString('base64') }] }).value).toBeNull();
    expect(answer({ gpgKeys: [{ path: 'C:\\k.asc', base64: Buffer.from('-----BEGIN PGP PRIVATE KEY BLOCK-----\n').toString('base64') }] }).value).toBeNull();
    expect(answer({ gpgKeys: [{ path: 'C:\\k.asc', base64: Buffer.concat([Buffer.of(0x99), Buffer.alloc(MAX_KEY_FILE_BYTES)]).toString('base64') }] }).value).toBeNull();
    expect(answer({ gpgKeys: Array.from({ length: MAX_KEY_FILES + 1 }, () => ({ path: 'C:\\k.asc', base64: key })) }).value).toBeNull();
    expect(answer({ allowedSigners: 'text' }).value).toBeNull();
    expect(parseSignatureKeysAnswer(null, named).value).toBeNull();
  });
});
