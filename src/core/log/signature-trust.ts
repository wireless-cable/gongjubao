/**
 * The extension's own signature keys (REQ-LOG-137).
 *
 * git checks an SSH signature against `gpg.ssh.allowedSignersFile` and a GPG signature against
 * the GPG keyring, both on the machine where git runs. Two settings name keys for the
 * extension's own signature reads (`%G?`) only; the user's git config and `~/.gnupg` are never
 * written. Pure: it parses the settings and builds argv and environment; nothing is read or run here,
 * except the gpg and the folder check that `fillKeyring` is given.
 */

/** At most this many GPG key files are read (and asked of the companion). */
export const MAX_KEY_FILES = 16;
/** One key file, or one allowed-signers file, at most this many bytes. */
export const MAX_KEY_FILE_BYTES = 1024 * 1024;

export type AllowedSigners = null | { readonly kind: 'lines'; readonly text: string } | { readonly kind: 'path'; readonly path: string };

/** A key as `ssh-keygen` writes it: its type, then base64 starting `AAAA` (the encoded type's length). */
const KEY_IN_LINE = /(?:^|\s)(?:ssh-(?:ed25519|rsa|dss)|ecdsa-sha2-nistp\d+|sk-(?:ssh-ed25519|ecdsa-sha2-nistp256)@openssh\.com)(?:-cert-v01@openssh\.com)?\s+AAAA/;

const cleanPath = (entry: string): string | null => {
  const path = entry.trim();
  return path === '' || /[\u0000\n\r]/.test(path) ? null : path;
};

/**
 * `gongjubao.signatures.allowedSigners`: a path to an allowed-signers file on the machine where
 * git runs, or the lines themselves. A file on the local computer of a remote window is the
 * companion's own setting (`gongjubaoCompanion.allowedSignersFile`), never this one.
 */
export function parseAllowedSigners(value: unknown): AllowedSigners {
  if (typeof value !== 'string' || value.trim() === '') return null;
  if (value.includes('\n') || KEY_IN_LINE.test(value)) return { kind: 'lines', text: value.endsWith('\n') ? value : `${value}\n` };
  const path = cleanPath(value);
  return path === null ? null : { kind: 'path', path };
}

/** A list of key file paths (`signatures.gpgKeyFiles`, `gongjubaoCompanion.gpgKeyFiles`): each once, at most `MAX_KEY_FILES`. */
export function parseKeyPaths(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const paths = new Set<string>();
  for (const entry of value) {
    const path = typeof entry === 'string' ? cleanPath(entry) : null;
    if (path !== null) paths.add(path);
  }
  return [...paths].slice(0, MAX_KEY_FILES);
}

/**
 * The companion's own two settings, `gongjubaoCompanion.allowedSignersFile` and
 * `gongjubaoCompanion.gpgKeyFiles`, as the user set them: `inspect().globalValue`, never
 * `get()`, which also returns a default that another extension's `configurationDefaults` may set.
 */
export function companionKeyNames(settings: { inspect(key: string): { readonly globalValue?: unknown } | undefined }): { allowedSigners: string; gpgKeys: string[] } {
  const signers = settings.inspect('allowedSignersFile')?.globalValue;
  return { allowedSigners: typeof signers === 'string' ? signers.trim() : '', gpgKeys: parseKeyPaths(settings.inspect('gpgKeyFiles')?.globalValue) };
}

/** `~` and `~/…` (or `~\…`) against `home`, the home of the machine that reads the path; `~user` is left alone. */
export function expandHome(path: string, home: string): string {
  return path === '~' ? home : /^~[\\/]/.test(path) ? home + path.slice(1) : path;
}

/**
 * The path to open, or null: absolute after `~`, and on Windows never `\\…` or `//…` — a UNC
 * path makes Windows authenticate to that server (an NTLM hash sent), and `\\?\` / `\\.\` name
 * devices. A drive path such as `C:\…` on a Linux remote is not absolute there, so it is refused too.
 */
export function readablePath(path: string, home: string, platform: string, isAbsolute: (path: string) => boolean): string | null {
  const full = expandHome(path, home);
  if (!isAbsolute(full)) return null;
  if (platform === 'win32' && /^[\\/]{2}/.test(full)) return null;
  return full;
}

/** UTF-8 bytes of `text`: the limits are in bytes, not UTF-16 units. */
export const utf8Bytes = (text: string): number => new TextEncoder().encode(text).length;

/**
 * Allowed-signers content and nothing else: every line that is not blank or a `#` comment
 * carries a key. A file that is not one (`/etc/passwd`, `~/.bashrc`) is refused whole.
 */
export function isAllowedSigners(text: string): boolean {
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '' && !line.startsWith('#'));
  return lines.length > 0 && lines.every((line) => KEY_IN_LINE.test(line));
}

/**
 * A key file's bytes as gpg and ssh-keygen read them: a UTF-8 byte order mark removed, and
 * `'UTF-16'` for a file in UTF-16, which neither reads.
 */
export function withoutBom(bytes: Uint8Array): Uint8Array | 'UTF-16' {
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) return 'UTF-16';
  return bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
}

/** The OpenPGP packets a public key is made of (RFC 9580 §5): signature, public key, marker, trust, user ID, public subkey, user attribute. */
const PUBLIC_PACKETS = new Set([2, 6, 10, 12, 13, 14, 17]);

/**
 * Binary OpenPGP that is a public key and nothing else: every packet walked, in the old and the
 * new length formats, the first one a public key (tag 6) and each one a packet of `PUBLIC_PACKETS`.
 * A secret key or subkey (tags 5, 7), an encrypted or compressed packet, a partial or indeterminate
 * length, or a length past the end refuses the whole file.
 */
function publicPackets(bytes: Uint8Array): boolean {
  let at = 0;
  let count = 0;
  while (at < bytes.length) {
    const head = bytes[at++]!;
    if ((head & 0x80) === 0) return false;
    let tag: number;
    let length = 0;
    if (head & 0x40) {
      tag = head & 0x3f;
      const first = bytes[at++];
      if (first === undefined || (first >= 224 && first < 255)) return false;
      if (first < 192) length = first;
      else if (first < 224) length = ((first - 192) << 8) + (bytes[at++] ?? NaN) + 192;
      else { for (const byte of bytes.subarray(at, at + 4)) length = length * 256 + byte; at += 4; }
    } else {
      tag = (head >> 2) & 0x0f;
      const size = head & 0x03;
      if (size === 3) return false;
      for (const byte of bytes.subarray(at, at + (1 << size))) length = length * 256 + byte;
      at += 1 << size;
    }
    if (count++ === 0 ? tag !== 6 : !PUBLIC_PACKETS.has(tag)) return false;
    at += length;
    if (!(at <= bytes.length)) return false;
  }
  return count > 0;
}

const ARMOUR = /-----BEGIN PGP PUBLIC KEY BLOCK-----\n([^]*?)\n-----END PGP PUBLIC KEY BLOCK-----/g;

/**
 * GPG public key data and nothing else: binary OpenPGP of public packets only, or ASCII
 * armour that is only `PUBLIC KEY BLOCK`s, with nothing but white space around them, each of which
 * decodes to public packets only. The bytes come without a byte order mark (`withoutBom`).
 */
export function isPublicKeyData(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  if (bytes[0]! & 0x80) return publicPackets(bytes);
  const text = new TextDecoder('latin1').decode(bytes).replace(/\r\n/g, '\n');
  const blocks = [...text.matchAll(ARMOUR)];
  if (blocks.length === 0 || text.replace(ARMOUR, '').trim() !== '') return false;
  return blocks.every(([, body]) => {
    // Armour headers (`Comment: ...`) hold a colon, which base64 never does; the last line may be the `=` checksum.
    const lines = body!.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !line.includes(':'));
    if (lines.at(-1)?.startsWith('=')) lines.pop();
    const base64 = lines.join('');
    return /^[A-Za-z0-9+/]+={0,2}$/.test(base64) && publicPackets(Buffer.from(base64, 'base64'));
  });
}

/**
 * Whether git verifies a signature for this argv: a `%G` placeholder in its format (`%%` is a
 * literal percent sign), or `--show-signature`. These, and only these, get the keys. Only the
 * options count: nothing after `--end-of-options` or `--`, where a revision or a path spelled
 * `--format=%G?` is an operand.
 */
export function readsSignatures(args: readonly string[]): boolean {
  const end = args.findIndex((arg) => arg === '--end-of-options' || arg === '--');
  return (end < 0 ? args : args.slice(0, end)).some((arg) => arg === '--show-signature'
    || (/^--(?:format|pretty)=/.test(arg) && arg.replace(/%%/g, '').includes('%G')));
}

/**
 * The commits to ask again with the private keyring only: those the user's own keyring
 * could not check (`E`, usually a missing key). The user's own `G`, `U`, `B`, `X`, `Y`, `R` stand.
 */
export const recheckable = (code: string): boolean => code === 'E';

/**
 * What a signature read is given: `-c` pairs placed before the command (SSH, every signature
 * read), and the environment of the second pass only (GPG, `GNUPGHOME`).
 */
export interface SignatureConfig {
  readonly config: readonly string[];
  readonly env: Readonly<Record<string, string>>;
}

/**
 * SSH: `-c gpg.ssh.allowedSignersFile=<file>`, command scope, which beats every config file and
 * writes none; the file holds the user's own allowed signers too. GPG: `GNUPGHOME`, which every
 * gpg reads and which git passes to the `gpg.program` it runs, given only to a second pass over
 * the commits the user's keyring answered `E` for. Null when neither is set: a read is as it was.
 */
export function signatureConfig(built: { readonly allowedSignersFile?: string; readonly gnupgHome?: string }): SignatureConfig | null {
  if (built.allowedSignersFile === undefined && built.gnupgHome === undefined) return null;
  return {
    config: built.allowedSignersFile === undefined ? [] : ['-c', `gpg.ssh.allowedSignersFile=${built.allowedSignersFile}`],
    env: built.gnupgHome === undefined ? {} : { GNUPGHOME: built.gnupgHome },
  };
}

/**
 * The import into the private keyring. `--homedir` names it on the command line, so this gpg
 * never sees the user's; `--no-autostart`: no agent is started (a public key needs none, and a
 * secret key in the file is then refused, not stored); `import-show` lists what was imported.
 */
export function gpgImportArgs(home: string, file: string): string[] {
  return [
    '--homedir', home, '--batch', '--no-tty', '--no-autostart', '--no-permission-warning',
    '--import-options', 'import-show', '--with-colons', '--import', '--', file,
  ];
}

/** The primary keys' fingerprints in `import-show --with-colons` output: the `fpr` after each `pub`. */
export function importedFingerprints(stdout: string): string[] {
  const found: string[] = [];
  let primary = false;
  for (const fields of stdout.split('\n').map((line) => line.split(':'))) {
    if (fields[0] === 'pub') primary = true;
    else if (fields[0] === 'fpr' && primary) {
      primary = false;
      if (/^[0-9A-F]{32,64}$/.test(fields[9] ?? '')) found.push(fields[9]!);
    } else if (fields[0] === 'sub') primary = false;
  }
  return found;
}

/**
 * The keyring's trust: the keys the user listed, and only those, fully trusted
 * (`trust-model direct`, ownertrust 5), so git's `%G?` answers `G` for them. Without it a
 * good signature from a listed key is `U`, measured on gpg 2.5.24; `trust-model always` also
 * gives `U`.
 */
export const GPG_CONF = 'trust-model direct\n';
export const ownertrust = (fingerprints: readonly string[]): string => fingerprints.map((fpr) => `${fpr}:5:\n`).join('');
export const ownertrustArgs = (home: string): string[] =>
  ['--homedir', home, '--batch', '--no-tty', '--no-autostart', '--no-permission-warning', '--import-ownertrust'];

/** What reads git's gpg program: one scope, `-z`, both keys, with includes as git follows them. */
export const gpgProgramArgs = (scope: '--system' | '--global'): string[] =>
  ['config', scope, '--includes', '--type=path', '-z', '--get-regexp', '^gpg\\.(openpgp\\.)?program$'];

/**
 * The gpg program git uses from `gpgProgramArgs` answers, the system's first, then the global (which wins):
 * the value of the last `gpg.program` or `gpg.openpgp.program` record, as git takes the last one set of
 * the two (measured, git 2.56). `''` when neither is set (a failed read is null).
 */
export function configuredGpg(answers: readonly (string | null)[]): string {
  const values = answers.flatMap((answer) => (answer ?? '').split('\0').filter((record) => record.includes('\n')))
    .map((record) => record.slice(record.indexOf('\n') + 1));
  return values.at(-1) ?? '';
}

/**
 * The gpg that git runs for a signature: the configured program (`configuredGpg`); when that is
 * unset or `gpg` (`gpg.exe`, any case) on Windows, Git for Windows' own (`<Git>\usr\bin\gpg.exe`, three
 * folders above `git --exec-path`, a UNC `\\server\share\…` kept), which git's PATH has before the user's
 * (the installer's PATH has only `Git\cmd`, so `gpg` alone is not found there); else the name, from PATH.
 * `exists` is asked only for that file.
 */
export function gitsGpg(configured: string, execPath: string, platform: string, exists: (path: string) => boolean): string {
  const name = configured.trim() || 'gpg';
  const path = execPath.trim();
  if (platform !== 'win32' || !/^gpg(?:\.exe)?$/i.test(name) || path === '') return name;
  const git = path.replace(/^[\\/]+|(?<![\\/])[\\/]+$/g, '').split(/[\\/]+/).slice(0, -3);
  const bundled = (/^[\\/]{2}/.test(path) ? '\\\\' : '') + [...git, 'usr', 'bin', 'gpg.exe'].join('\\');
  return git.length > 0 && exists(bundled) ? bundled : name;
}

/**
 * The guard before gpg writes a keyring: `<gpg> --homedir <home> --version` (with `LC_ALL=C`)
 * printed a `gpg (GnuPG)` line and a `Home:` line that is `home`, so this program is a gpg and uses the
 * private keyring, not the user's (a wrapper set as `gpg.program` may not). On Windows the comparison
 * ignores case and the slash direction.
 */
export function usesHome(version: string, home: string, platform: string): boolean {
  const said = /^Home: (.*?)\r?$/m.exec(version)?.[1];
  const same = (path: string) => (platform === 'win32' ? path.replace(/\\/g, '/').toLowerCase() : path);
  return /^gpg \(GnuPG\) /m.test(version) && said !== undefined && same(said) === same(home);
}

/**
 * `C:\a\b` (or `C:/a/b`) as an MSYS program reads it, `/c/a/b`, and `\\srv\share\x` as `//srv/share/x`;
 * any other path as it is. Git for Windows' own gpg is an MSYS program: it reads `C:\…` in `--homedir`
 * and `GNUPGHOME` as relative to its working directory (measured).
 */
export function msysPath(path: string): string {
  if (/^[A-Za-z]:[\\/]/.test(path)) return `/${path[0]!.toLowerCase()}/${path.slice(3).replace(/\\/g, '/')}`;
  return /^\\\\[^\\/]/.test(path) ? path.replace(/\\/g, '/') : path;
}

/**
 * The import into the private keyring and the trust (`program` is the gpg `usesHome` took): each copy
 * imported and then removed, and the imported keys given ownertrust 5 only when the native private
 * folder now holds `pubring.kbx` or `pubring.gpg` (a wrapper that answers `--version` honestly but
 * changes `--homedir` on the import leaves the folder empty, so no ultimate trust is written to another
 * keyring). What happened, for the adapter to say: `trusted` keys (0 is no keyring, and those commits stay
 * E), the files gpg imported no key from, `noPubring`, and the ownertrust's error.
 */
export async function fillKeyring(
  gpg: (args: readonly string[], input?: string) => Promise<{ stdout: string; error?: string }>,
  home: string,
  files: readonly string[],
  io: { remove(file: string): Promise<void>; pubring(): boolean },
): Promise<{ trusted: number; notImported: { file: string; error?: string }[]; noPubring: boolean; trustError?: string }> {
  const fingerprints: string[] = [];
  const notImported: { file: string; error?: string }[] = [];
  for (const file of files) {
    const imported = await gpg(gpgImportArgs(home, file));
    await io.remove(file);
    const found = importedFingerprints(imported.stdout);
    if (found.length === 0) notImported.push(imported.error ? { file, error: imported.error } : { file });
    fingerprints.push(...found);
  }
  if (fingerprints.length === 0) return { trusted: 0, notImported, noPubring: false };
  if (!io.pubring()) return { trusted: 0, notImported, noPubring: true };
  const trusted = await gpg(ownertrustArgs(home), ownertrust(fingerprints));
  return { trusted: fingerprints.length, notImported, noPubring: false, ...(trusted.error ? { trustError: trusted.error } : {}) };
}
