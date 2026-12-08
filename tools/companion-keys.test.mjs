/**
 * The companion's signature keys command, run from its own bundle — UT-LOG-137.
 *
 * @covers REQ-LOG-137
 *
 * Tier 1: `companion/src/extension.ts` bundled as `tools/build.mjs` bundles it, into a temporary
 * folder with a stand-in `vscode` beside it, and the command called as VS Code would call it.
 * The files it may read are made in the same folder.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LINE = 'signer@example.invalid ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample';
/** Public packets (public key, user ID, signature), armoured; and the same followed by a secret key packet. */
const armour = (packets) => `-----BEGIN PGP PUBLIC KEY BLOCK-----\n\n${Buffer.from(packets).toString('base64')}\n-----END PGP PUBLIC KEY BLOCK-----\n`;
const PACKETS = [0xc6, 1, 4, 0xcd, 1, 0x41, 0xc2, 1, 4];
const PUBLIC = armour(PACKETS);

/** The stand-in: settings by `section.key`, and the commands the bundle registers. */
/** `defaults` stands for a default another extension's \`configurationDefaults\` set: \`get\` returns it, as VS Code does. */
const STUB = `const state = globalThis.__companionStub = { settings: {}, defaults: {}, commands: {} };
module.exports = {
  workspace: { getConfiguration: (section) => ({
    get: (key) => state.settings[section + '.' + key] ?? state.defaults[section + '.' + key],
    inspect: (key) => ({ key: section + '.' + key, defaultValue: state.defaults[section + '.' + key], globalValue: state.settings[section + '.' + key] }),
  }) },
  commands: { registerCommand: (id, f) => { state.commands[id] = f; return { dispose() {} }; } },
  window: { activeColorTheme: { kind: 2 } }, extensions: { all: [] },
  ColorThemeKind: { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 },
};`;

describe('UT-LOG-137 — the companion reads only the key files its own settings name', () => {
  let dir = '';
  let ask = () => ({});
  const settings = () => globalThis.__companionStub.settings;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'ij-companion-keys-'));
    mkdirSync(join(dir, 'node_modules', 'vscode'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'vscode', 'index.js'), STUB);
    const { build } = await import('esbuild');
    await build({
      entryPoints: [join(ROOT, 'companion', 'src', 'extension.ts')], outfile: join(dir, 'extension.js'),
      bundle: true, platform: 'node', format: 'cjs', external: ['vscode'], mainFields: ['module', 'main'], logLevel: 'silent',
    });
    const companion = createRequire(join(dir, 'extension.js'))('./extension.js');
    companion.activate({ subscriptions: [] });
    ask = () => globalThis.__companionStub.commands['gongjubaoCompanion.signatureKeys']('ignored', { path: join(dir, 'passwd') });
    writeFileSync(join(dir, 'allowed'), `# mine\n${LINE}\n`);
    writeFileSync(join(dir, 'passwd'), 'root:x:0:0:root:/root:/bin/bash\n');
    writeFileSync(join(dir, 'pub.asc'), PUBLIC);
    writeFileSync(join(dir, 'secret.asc'), '-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nlQ\n-----END PGP PRIVATE KEY BLOCK-----\n');
    writeFileSync(join(dir, 'big.asc'), PUBLIC + 'x'.repeat(1024 * 1024));
    writeFileSync(join(dir, 'pub-then-secret.asc'), armour([...PACKETS, 0xc5, 1, 4]));
    writeFileSync(join(dir, 'pub-then-text.asc'), `${PUBLIC}AWS_SECRET=abc\n`);
    writeFileSync(join(dir, 'pub-then-secret.bin'), Buffer.from([...PACKETS, 0x95, 0, 1, 4]));
    writeFileSync(join(dir, 'bom.asc'), Buffer.concat([Buffer.of(0xef, 0xbb, 0xbf), Buffer.from(PUBLIC)]));
    writeFileSync(join(dir, 'utf16.asc'), Buffer.concat([Buffer.of(0xff, 0xfe), Buffer.from(PUBLIC, 'utf16le')]));
    writeFileSync(join(dir, 'bom-allowed'), Buffer.concat([Buffer.of(0xef, 0xbb, 0xbf), Buffer.from(`${LINE}\n`)]));
    symlinkSync(join(dir, 'passwd'), join(dir, 'link.asc'));
  }, 60_000);
  afterAll(() => { rmSync(dir, { recursive: true, force: true }); delete globalThis.__companionStub; });

  it('reads nothing that GongJuBao\'s own settings name, which a remote machine can set', async () => {
    Object.assign(settings(), {
      'gongjubao.signatures.allowedSigners': `local:${join(dir, 'allowed')}`,
      'gongjubao.signatures.gpgKeyFiles': [`local:${join(dir, 'pub.asc')}`, `local:${join(dir, 'passwd')}`, 'local:/etc/passwd'],
      'gongjubaoCompanion.allowedSignersFile': undefined,
      'gongjubaoCompanion.gpgKeyFiles': undefined,
    });
    expect(await ask()).toEqual({ protocol: 1, allowedSigners: null, gpgKeys: [], unread: [] });
  });

  it('sends the files its own settings name, and only when they are key content', async () => {
    Object.assign(settings(), {
      'gongjubaoCompanion.allowedSignersFile': join(dir, 'allowed'),
      'gongjubaoCompanion.gpgKeyFiles': [
        join(dir, 'pub.asc'), join(dir, 'secret.asc'), join(dir, 'passwd'), join(dir, 'big.asc'), join(dir, 'link.asc'), dir, 'pub.asc', join(dir, 'missing.asc'),
      ],
    });
    const answer = await ask();
    expect(answer.allowedSigners).toEqual({ path: join(dir, 'allowed'), text: `# mine\n${LINE}\n` });
    expect(answer.gpgKeys).toEqual([{ path: join(dir, 'pub.asc'), base64: Buffer.from(PUBLIC).toString('base64') }]);
    expect(answer.unread).toEqual([join(dir, 'secret.asc'), join(dir, 'passwd'), join(dir, 'big.asc'), join(dir, 'link.asc'), dir, 'pub.asc', join(dir, 'missing.asc')]);
  });

  it('does not send a file that is not allowed-signers lines as allowed signers', async () => {
    Object.assign(settings(), { 'gongjubaoCompanion.allowedSignersFile': join(dir, 'passwd'), 'gongjubaoCompanion.gpgKeyFiles': [] });
    expect(await ask()).toEqual({ protocol: 1, allowedSigners: null, gpgKeys: [], unread: [join(dir, 'passwd')] });
  });

  it('reads its settings as the user set them, not a default another extension sets', async () => {
    Object.assign(settings(), { 'gongjubaoCompanion.allowedSignersFile': undefined, 'gongjubaoCompanion.gpgKeyFiles': undefined });
    Object.assign(globalThis.__companionStub.defaults, {
      'gongjubaoCompanion.allowedSignersFile': join(dir, 'allowed'), 'gongjubaoCompanion.gpgKeyFiles': [join(dir, 'pub.asc')],
    });
    try {
      expect(await ask()).toEqual({ protocol: 1, allowedSigners: null, gpgKeys: [], unread: [] });
    } finally {
      globalThis.__companionStub.defaults = {};
    }
  });

  it('sends no file with a packet that is not public, or text after the armour', async () => {
    const files = ['pub-then-secret.asc', 'pub-then-text.asc', 'pub-then-secret.bin'].map((name) => join(dir, name));
    Object.assign(settings(), { 'gongjubaoCompanion.allowedSignersFile': undefined, 'gongjubaoCompanion.gpgKeyFiles': files });
    expect(await ask()).toEqual({ protocol: 1, allowedSigners: null, gpgKeys: [], unread: files });
  });

  it('sends a file with a UTF-8 byte order mark without the mark, and not a UTF-16 file', async () => {
    Object.assign(settings(), {
      'gongjubaoCompanion.allowedSignersFile': join(dir, 'bom-allowed'), 'gongjubaoCompanion.gpgKeyFiles': [join(dir, 'bom.asc'), join(dir, 'utf16.asc')],
    });
    expect(await ask()).toEqual({
      protocol: 1, allowedSigners: { path: join(dir, 'bom-allowed'), text: `${LINE}\n` },
      gpgKeys: [{ path: join(dir, 'bom.asc'), base64: Buffer.from(PUBLIC).toString('base64') }], unread: [join(dir, 'utf16.asc')],
    });
  });
});
