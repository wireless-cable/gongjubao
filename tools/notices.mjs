/**
 * The third-party licence notices of a build's `out/`, written by `tools/build.mjs`.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The third-party files the build copies into `out/` rather than bundles. esbuild's metafile
 * does not name them, so each one carries its notice here, kept in `tools/notices/`. The build
 * copies only what this list names.
 */
export const COPIED = [
  // H2, REQ-DIF-058: the regex engine the TextMate grammars run on, Oniguruma as WebAssembly,
  // with the Emscripten runtime and musl libc that its compiler linked in.
  { from: ['node_modules', 'vscode-oniguruma', 'release', 'onig.wasm'], to: 'onig.wasm', notices: ['oniguruma.txt', 'emscripten.txt'] },
];

/**
 * The licences of the third-party code in `outDir`: every package esbuild's own record says
 * it bundled — so the list cannot drift from the code — and every COPIED file present in
 * `outDir`: `lit` (BSD-3-Clause), and Oniguruma (BSD-2-Clause), Emscripten and musl (MIT), all in
 * `onig.wasm`, each with its notice.
 */
export function writeNotices(results, outDir, root) {
  const packages = new Map();
  for (const result of results) {
    for (const input of Object.keys(result.metafile?.inputs ?? {})) {
      const path = input.replaceAll('\\', '/');
      // The innermost package: a dependency installed under another's `node_modules` is its own.
      const at = path.lastIndexOf('node_modules/');
      if (at < 0) continue;
      const rest = path.slice(at + 'node_modules/'.length).split('/');
      const name = rest[0]?.startsWith('@') ? `${rest[0]}/${rest[1]}` : rest[0];
      if (name) packages.set(name, join(root, path.slice(0, at), 'node_modules', name));
    }
  }
  const sections = [...packages].sort(([a], [b]) => a.localeCompare(b)).map(([name, dir]) => {
    const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    const file = readdirSync(dir).find((entry) => /^(licen[sc]e|copying)(\.|$)/i.test(entry));
    const text = file ? readFileSync(join(dir, file), 'utf8').trim() : `License: ${manifest.license ?? 'unknown'} (no licence file in the package)`;
    return `${name} ${manifest.version} — ${manifest.license ?? 'unknown'}\n\n${text}`;
  });
  for (const { to, notices } of COPIED.filter(({ to }) => existsSync(join(outDir, to)))) {
    for (const notice of notices) sections.push(readFileSync(join(root, 'tools', 'notices', notice), 'utf8').trim());
  }
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'THIRD-PARTY-NOTICES.txt'),
    `Third-party code bundled into or copied with this extension, with its licence.\n\n${sections.join(`\n\n${'-'.repeat(72)}\n\n`)}\n`);
  console.log(`third-party notices: ${sections.length} section(s) in ${outDir.slice(root.length + 1)}/THIRD-PARTY-NOTICES.txt`);
}
