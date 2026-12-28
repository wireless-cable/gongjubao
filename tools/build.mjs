#!/usr/bin/env node
/**
 * Bundle the extension with esbuild.
 *
 * `vscode` is external — it is provided by the host at runtime and must never be bundled.
 * The output is CommonJS because VS Code `require()`s the entry point.
 */

import { build, context } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { COPIED, writeNotices } from './notices.mjs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { coverageBuildMaps } from './coverage-merge.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
/** `require.resolve` in an ES module, for finding `tsc` without a shell. */
const require = createRequire(import.meta.url);
const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');
// Tier 3's coverage build (`coverageBuildMaps`, tools/coverage-merge.mjs): `vscode:prepublish` with
// `GONGJUBAO_COVERAGE_BUILD` set, which `npm run test:ui -- --coverage` sets for extest's packaging.
const coverageBuild = production && Boolean(process.env.GONGJUBAO_COVERAGE_BUILD);
const scriptMaps = coverageBuild ? coverageBuildMaps(ROOT)
  : { sourcemap: !production, minify: production };

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: [join(ROOT, 'src', 'extension.ts')],
  outfile: join(ROOT, 'out', 'extension.js'),
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  external: ['vscode'],
  // jsonc-parser's `main` is a UMD build that requires `./impl/*` at run time, which esbuild
  // leaves unbundled: the extension failed to activate with "Cannot find module './impl/format'"
  // (IT-DIF-058 catches it). Its ESM build bundles whole; no other bundled package has one.
  mainFields: ['module', 'main'],
  ...scriptMaps,
  logLevel: 'info',
};

/**
 * The WSL companion (REQ-ARC-045, WP-5.67): a second extension in `companion/`, with its own
 * bundle and its own notices beside it, since it is packaged on its own.
 * @type {import('esbuild').BuildOptions}
 */
const companionOptions = {
  ...options,
  entryPoints: [join(ROOT, 'companion', 'src', 'extension.ts')],
  outfile: join(ROOT, 'companion', 'out', 'extension.js'),
};

/**
 * The webview is a second, separate bundle (REQ-ARC-034).
 *
 * Separate because it runs somewhere else: a browser context with no `require`, no node
 * builtins and no `vscode` module. Bundling it into the extension would pull Lit into the
 * extension host, where nothing can use it, and would let a `node:` import into the
 * webview, where it fails at run time rather than at build time.
 *
 * `iife` rather than `esm`: the script tag carries a nonce and no `type="module"`, and a
 * module script is fetched rather than inlined, which the CSP would then have to allow.
 *
 * @type {import('esbuild').BuildOptions}
 */
const webviewOptions = {
  entryPoints: [join(ROOT, 'src', 'webview', 'main.ts')],
  outfile: join(ROOT, 'out', 'webview.js'),
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  ...scriptMaps,
  logLevel: 'info',
};

/**
 * The rebase helper is a third bundle, for the same reason the webview is a second one: it
 * runs somewhere else. git spawns it as its `GIT_SEQUENCE_EDITOR` and `GIT_EDITOR`, in a
 * process with no extension host and no `vscode` module (REQ-RWR-047).
 *
 * @type {import('esbuild').BuildOptions}
 */
const helperOptions = {
  entryPoints: [join(ROOT, 'src', 'sequencer', 'helper.ts')],
  outfile: join(ROOT, 'out', 'rebase-helper.js'),
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  ...scriptMaps,
  logLevel: 'info',
};

/**
 * The History view is a fourth bundle (REQ-HIS-032).
 *
 * Separate from the graph's rather than folded into it, and not for tidiness: the two run in
 * different webviews, and one bundle would make every History view pay for the graph's canvas
 * painter and every graph pay for the accordion. They share `src/core/**`, which is where
 * anything common belongs anyway.
 *
 * @type {import('esbuild').BuildOptions}
 */
const historyOptions = {
  ...webviewOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'history.ts')],
  outfile: join(ROOT, 'out', 'history.js'),
};

/**
 * The three-pane comparison is a fifth bundle (REQ-DIF-050…055), for the reason the History
 * view is a fourth: its own webview, sharing only `src/core/**`.
 *
 * @type {import('esbuild').BuildOptions}
 */
const threeWayOptions = {
  ...webviewOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'three-way.ts')],
  outfile: join(ROOT, 'out', 'three-way.js'),
};

/**
 * The side-by-side two-column comparison (REQ-DIF-070…075), a sixth bundle: its own webview,
 * with CodeMirror 6 bundled into it, sharing only `src/core/**`.
 *
 * @type {import('esbuild').BuildOptions}
 */
const sideBySideOptions = {
  ...webviewOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'side-by-side.ts')],
  outfile: join(ROOT, 'out', 'side-by-side.js'),
};

/**
 * The merge view's page (REQ-CNF-010…019), a bundle of its own: its panes are CodeMirror views,
 * which a script embedded as a string cannot import.
 *
 * @type {import('esbuild').BuildOptions}
 */
const mergeOptions = {
  ...webviewOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'merge.ts')],
  outfile: join(ROOT, 'out', 'merge.js'),
};

/** Review mode's page. */
const reviewOptions = {
  ...webviewOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'review.ts')],
  outfile: join(ROOT, 'out', 'review.js'),
};

/** REQ-BRN-025's page: local changes in the way of a switch. */
const switchPageOptions = {
  ...webviewOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'switch-page.ts')],
  outfile: join(ROOT, 'out', 'switch-page.js'),
};

/** REQ-BRN-064's page: Create Worktree with its nested repositories. */
const worktreePageOptions = {
  ...webviewOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'worktree-page.ts')],
  outfile: join(ROOT, 'out', 'worktree-page.js'),
};

/** REQ-RWR-040's page: the rebase editor. Its styles are in `out/webview.css`. */
const rebasePageOptions = {
  ...webviewOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'rebase.ts')],
  outfile: join(ROOT, 'out', 'rebase.js'),
};

/** REQ-CMT-084's message view (its own bundle, so its menus are the shared `presentMenu`). */
const messageOptions = {
  ...webviewOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'message.ts')],
  outfile: join(ROOT, 'out', 'message.js'),
};

/** @type {import('esbuild').BuildOptions} */
const styleOptions = {
  entryPoints: [join(ROOT, 'src', 'webview', 'graph.css')],
  outfile: join(ROOT, 'out', 'webview.css'),
  bundle: true,
  minify: production,
  logLevel: 'info',
};

/** @type {import('esbuild').BuildOptions} */
const historyStyleOptions = {
  ...styleOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'history.css')],
  outfile: join(ROOT, 'out', 'history.css'),
};

/** @type {import('esbuild').BuildOptions} */
const threeWayStyleOptions = {
  ...styleOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'three-way.css')],
  outfile: join(ROOT, 'out', 'three-way.css'),
};

/** @type {import('esbuild').BuildOptions} */
const sideBySideStyleOptions = {
  ...styleOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'side-by-side.css')],
  outfile: join(ROOT, 'out', 'side-by-side.css'),
};

/** The merge view's styles, the side-by-side view's plus its own (it no longer leans on webview.css). */
/** @type {import('esbuild').BuildOptions} */
const mergeStyleOptions = {
  ...styleOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'merge.css')],
  outfile: join(ROOT, 'out', 'merge.css'),
};

/** REQ-CMT-084: the message view's styles. */
/** @type {import('esbuild').BuildOptions} */
const messageStyleOptions = {
  ...styleOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'message.css')],
  outfile: join(ROOT, 'out', 'message.css'),
};

/** @type {import('esbuild').BuildOptions} */
const reviewStyleOptions = {
  ...styleOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'review.css')],
  outfile: join(ROOT, 'out', 'review.css'),
};

/** @type {import('esbuild').BuildOptions} */
const worktreePageStyleOptions = {
  ...styleOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'worktree-page.css')],
  outfile: join(ROOT, 'out', 'worktree-page.css'),
};

/** REQ-SET-043's page: every GongJuBao setting. */
const settingsPageOptions = {
  ...webviewOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'settings-page.ts')],
  outfile: join(ROOT, 'out', 'settings-page.js'),
};

/** @type {import('esbuild').BuildOptions} */
const settingsPageStyleOptions = {
  ...styleOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'settings-page.css')],
  outfile: join(ROOT, 'out', 'settings-page.css'),
};

/** REQ-CMT-090's page: the Changes view as a webview. */
const changesPageOptions = {
  ...webviewOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'changes.ts')],
  outfile: join(ROOT, 'out', 'changes.js'),
};

/** @type {import('esbuild').BuildOptions} */
const treePageOptions = {
  ...webviewOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'tree-view.ts')],
  outfile: join(ROOT, 'out', 'tree.js'),
};

/** @type {import('esbuild').BuildOptions} */
const treePageStyleOptions = {
  ...styleOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'tree.css')],
  outfile: join(ROOT, 'out', 'tree.css'),
};

/** @type {import('esbuild').BuildOptions} */
const changesPageStyleOptions = {
  ...styleOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'changes.css')],
  outfile: join(ROOT, 'out', 'changes.css'),
};

/** @type {import('esbuild').BuildOptions} */
const switchPageStyleOptions = {
  ...styleOptions,
  entryPoints: [join(ROOT, 'src', 'webview', 'switch-page.css')],
  outfile: join(ROOT, 'out', 'switch-page.css'),
};

/**
 * Tier 2's suite is compiled here too, and by `tsc` rather than esbuild.
 *
 * CI runs `npm run build` and then `vscode-test`, so anything the runner needs has to
 * exist by the end of this script. `tsc` because it type-checks as it emits: a tier-2
 * test that does not compile is the failure mode that leaves `out/test/**` empty and
 * every configuration reporting success over nothing.
 */
function buildTests() {
  // Cleared first: `tsc` does not remove output whose source is gone, and a compiled test
  // whose source was deleted or moved keeps running — with no file to read it in.
  rmSync(join(ROOT, 'out', 'test'), { recursive: true, force: true });
  // **`node` on TypeScript's own entry point, not `npx`.** On Windows `npx` is `npx.cmd`,
  // and `execFileSync` without a shell cannot spawn a `.cmd` — it fails with
  // `spawnSync npx ENOENT` (tier 2 on `windows-latest`). Resolving the module and running it with this same interpreter
  // needs no shell and no `.cmd`, on any platform.
  execFileSync(process.execPath, [require.resolve('typescript/bin/tsc'), '-p', join(ROOT, 'tsconfig.test.json')], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  console.log('tier-2 suite compiled to out/test');
}

/**
 * Copy the third-party files that ship unbundled (COPIED, tools/notices.mjs), so each one has
 * its notice in `out/THIRD-PARTY-NOTICES.txt`. The host loads `onig.wasm` from `out/` once.
 */
function copyThirdParty() {
  mkdirSync(join(ROOT, 'out'), { recursive: true });
  for (const { from, to } of COPIED) copyFileSync(join(ROOT, ...from), join(ROOT, 'out', to));
}

copyThirdParty();
if (watch) {
  for (const each of [options, companionOptions, webviewOptions, historyOptions, threeWayOptions, sideBySideOptions, mergeOptions, helperOptions, styleOptions, historyStyleOptions, threeWayStyleOptions, sideBySideStyleOptions, mergeStyleOptions, reviewOptions, reviewStyleOptions, switchPageOptions, switchPageStyleOptions, worktreePageOptions, worktreePageStyleOptions, rebasePageOptions, messageOptions, messageStyleOptions, settingsPageOptions, settingsPageStyleOptions, changesPageOptions, changesPageStyleOptions, treePageOptions, treePageStyleOptions]) {
    const ctx = await context(each);
    await ctx.watch();
  }
  console.log('watching…');
} else {
  const results = [];
  for (const each of [options, webviewOptions, historyOptions, helperOptions, styleOptions, historyStyleOptions,
    threeWayOptions, threeWayStyleOptions, sideBySideOptions, sideBySideStyleOptions, mergeOptions, mergeStyleOptions, reviewOptions, reviewStyleOptions, switchPageOptions, switchPageStyleOptions, worktreePageOptions, worktreePageStyleOptions, rebasePageOptions, messageOptions, messageStyleOptions, settingsPageOptions, settingsPageStyleOptions, changesPageOptions, changesPageStyleOptions, treePageOptions, treePageStyleOptions]) {
    // absWorkingDir: the metafile's paths are relative to it, and `vscode:prepublish` runs this from
    // companion/ too, where they would not lead to node_modules.
    results.push(await build({ ...each, metafile: true, absWorkingDir: ROOT }));
  }
  writeNotices(results, join(ROOT, 'out'), ROOT);
  // The companion's notices list only what its own bundle carries.
  writeNotices([await build({ ...companionOptions, metafile: true, absWorkingDir: ROOT })], join(ROOT, 'companion', 'out'), ROOT);
  // **Not in a production build**, which is the one `vscode:prepublish` runs. `buildTests`
  // compiles the tier-2 suite into `out/test`, and `.vscodeignore` excludes that from the
  // package — so at packaging time it is a `tsc` run whose entire output is thrown away.
  // Every other invocation still builds it, because every other invocation is about to run
  // it.
  if (!production) buildTests();
}
