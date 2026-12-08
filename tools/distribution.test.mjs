/**
 * Packaging, distribution and the telemetry posture —
 * REQ-PKG-011…013, REQ-PKG-019…026, REQ-TEL-002…004.
 *
 * The workflows are parsed as YAML rather than pattern-matched, for the reason
 * `tools/ci.test.mjs` gives: a text search passes on a workflow that mentions the right
 * command inside a comment, and fails on one that is correct but formatted differently.
 *
 * Nothing here is published. That is exactly why these exist: the publish path is the one
 * path in this project that will not be exercised for real until the day it matters, so
 * every part of it that *can* be asserted from outside is.
 */

import { describe, it, expect } from 'vitest';
import { settingProperties } from './manifest.mjs';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { load as parseYaml } from 'js-yaml';
import { channelFor } from './channel.mjs';
import ts from 'typescript';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(join(ROOT, ...parts), 'utf8');

const release = parseYaml(read('.github', 'workflows', 'release.yml'));
const manifest = JSON.parse(read('package.json'));
const readme = read('README.md');
/**
 * The README with its line wrapping flattened.
 *
 * Prose assertions are made against this rather than the raw file, because a sentence in a
 * hard-wrapped markdown document is broken across lines at whatever column it happened to
 * reach. Asserting on the raw text makes a re-wrap — which changes nothing a reader sees —
 * fail the build, and makes the assertion a hostage to the paragraph's width.
 */
const prose = readme.replace(/\s+/g, ' ');
const releaseText = read('.github', 'workflows', 'release.yml');

/** Every `run:` line in a job, flattened. */
const runsOf = (job) => (job.steps ?? []).flatMap((step) => (step.run ? [step.run] : []));

/** Every `.ts` file under `src/`, with its contents. */
const sources = (() => {
  const found = [];
  const walk = (directory) => {
    for (const entry of readdirSync(join(ROOT, directory), { withFileTypes: true })) {
      const path = `${directory}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts')) found.push([path, read(path)]);
    }
  };
  walk('src');
  return found;
})();

/**
 * REQ-PKG-012's allow-list: a read of a function's name that `src/` really
 * needs is recorded here, by file and expression, with the reason. Empty: nothing in `src/` reads
 * one. A read not listed fails UT-PKG-012.
 */
const FUNCTION_NAME_READS = [
  // { file: 'src/example.ts', text: 'handler.name', why: '…' },
];

/**
 * Every `.name` read off a function or a constructor in `program`'s files under `prefix`: the
 * object's type has a call or construct signature, or is `Function` itself (what
 * `x.constructor` is typed as). Found by the type checker, not by the spelling, because
 * `.name` on a repository, a file entry or a setting is everywhere and is not this.
 */
function functionNameReads(program, prefix) {
  const checker = program.getTypeChecker();
  const functionLike = (type) => type.getCallSignatures().length > 0 || type.getConstructSignatures().length > 0
    || ['Function', 'CallableFunction', 'NewableFunction'].includes(type.getSymbol()?.getName() ?? '');
  const reads = [];
  for (const file of program.getSourceFiles()) {
    if (!file.fileName.startsWith(prefix)) continue;
    const visit = (node) => {
      if (ts.isPropertyAccessExpression(node) && node.name.text === 'name'
        && functionLike(checker.getTypeAtLocation(node.expression))) {
        reads.push({ file: file.fileName.slice(prefix.length - 'src/'.length), text: node.getText() });
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return reads;
}

/** `src/` as `tsc` sees it, from the project's own configuration. */
function sourceProgram() {
  const config = ts.getParsedCommandLineOfConfigFile(join(ROOT, 'tsconfig.json'), {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: (diagnostic) => { throw new Error(String(diagnostic.messageText)); },
  });
  return ts.createProgram({ rootNames: config.fileNames, options: { ...config.options, noEmit: true } });
}

/** One file, in memory, as `src/planted.ts` — the control's scratch copy. */
function plantedProgram(text) {
  const fileName = join(ROOT, 'src', 'planted.ts');
  const options = { strict: true, target: ts.ScriptTarget.ES2022, noEmit: true };
  const host = ts.createCompilerHost(options);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (name, version) => (name === fileName ? ts.createSourceFile(name, text, version, true) : original(name, version));
  host.fileExists = ((exists) => (name) => name === fileName || exists(name))(host.fileExists.bind(host));
  return ts.createProgram({ rootNames: [fileName], options, host });
}

const unlisted = (reads, allowed) =>
  reads.filter((read) => !allowed.some((entry) => entry.file === read.file && entry.text === read.text));

/** @covers REQ-PKG-012 */
describe('UT-PKG-012 — nothing depends on a function keeping its name', () => {
  it('reads no function or constructor name in src/ that the allow-list does not record', () => {
    // Production minification renames functions, so any dispatch, log line or comparison
    // built on `Function.prototype.name` behaves differently in the packaged extension from
    // the one every test here runs against — and differently again after a bundler upgrade.
    // It is the one class of defect that cannot be reproduced in development.
    const program = sourceProgram();
    // The control that the program is the real one: it holds the extension's entry point.
    expect(program.getSourceFiles().some((file) => file.fileName.endsWith('/src/extension.ts'))).toBe(true);
    expect(unlisted(functionNameReads(program, join(ROOT, 'src') + '/'), FUNCTION_NAME_READS)).toEqual([]);
    // A type-checked program over src/: about 1 s alone, past vitest's 5 s default under the full
    // suite's parallel load (measured), so the budget is explicit.
  }, 120_000); // under load: no time is asserted, only the runner's guard

  it('finds a planted read in a scratch copy, and passes it once the allow-list records it (the control)', () => {
    const planted = plantedProgram([
      'function handler(): void {}',
      'class Thing {}',
      'export const a = handler.name;',
      'export const b = Thing.name;',
      'export const c = new Thing().constructor.name;',
      'export const d = ((x: number) => x).name;',
      "export const e = { name: 'not a function' }.name;",
    ].join('\n'));
    const reads = functionNameReads(planted, join(ROOT, 'src') + '/');
    expect(reads.map((read) => read.text)).toEqual([
      'handler.name', 'Thing.name', 'new Thing().constructor.name', '((x: number) => x).name',
    ]);
    expect(unlisted(reads, FUNCTION_NAME_READS)).toHaveLength(4);
    const listed = reads.map(({ file, text }) => ({ file, text, why: 'the control' }));
    expect(unlisted(reads, listed)).toEqual([]);
  }, 30_000);
});

/** @covers REQ-PKG-010 */
describe('CI-PKG-010 — packaging builds what it packages', () => {
  it('bundles from vscode:prepublish, which is the hook vsce runs', () => {
    // **This was missing, and a release from a clean checkout would have failed.** `vsce
    // package` runs `vscode:prepublish` and nothing else; the release workflow does `npm ci`
    // and then packages, and `npm ci` does not build. Measured: with `out/` removed, `vsce
    // package` exits with "Extension entrypoint(s) missing — extension/out/extension.js".
    // Loud rather than silent, but a release that cannot be built is still a release that
    // cannot be built.
    expect(manifest.scripts['vscode:prepublish']).toBe('node tools/build.mjs --production');
  });

  it('type-checks separately, because esbuild does not', () => {
    // The requirement is explicit about this: bundling and type checking are two jobs, and a
    // bundler that happily emits code `tsc` would reject is the reason.
    expect(manifest.scripts.typecheck).toContain('tsc --noEmit');
    expect(manifest.scripts['vscode:prepublish']).not.toContain('tsc --noEmit');
    expect(manifest.scripts.check).toContain('typecheck');
  });

  it('minifies for production, and only for production', () => {
    // `--production` turns minification on and source maps off, and skips compiling the
    // tier-2 suite — `.vscodeignore` excludes `out/test`, so at packaging time that is a
    // `tsc` run whose entire output is discarded.
    const build = read('tools', 'build.mjs');
    expect(build).toContain("const production = process.argv.includes('--production')");
    expect(build).toContain('minify: production');
    expect(build).toContain('sourcemap: !production');
    expect(build).toContain('if (!production) buildTests()');
  });
});

/** @covers REQ-PKG-011 */
describe('CI-PKG-011 — the file list is approved, in the working tree and in the archive', () => {
  const vscodeignore = read('.vscodeignore').split('\n').map((line) => line.trim());

  it('excludes everything the requirement names', () => {
    // Named individually rather than counted, because the failure mode is one line quietly
    // going missing — and what it lets through is source, tests or a 400 MB fixture, in a
    // file users download.
    for (const excluded of ['src/**', 'tests/**', '.vscode-test/**', 'tsconfig.json']) {
      expect(vscodeignore, `.vscodeignore does not exclude ${excluded}`).toContain(excluded);
    }
    // `out/**` is *not* excluded — the bundle lives there — so the rule is that the test
    // output under it is, and this is the line that says so.
    expect(vscodeignore).toContain('out/test/**');
  });

  it('asserts the built archive against the snapshot, not only the working tree', () => {
    // `npm run check:package` compares `vsce ls`, which reports what *would* be packaged
    // from this checkout. `check-vsix.mjs` opens the file a user installs. The two can
    // disagree: `vsce` renames `README.md`,
    // `CHANGELOG.md` and `LICENSE` on the way in, which no amount of `vsce ls` could show.
    const validator = read('tools', 'check-vsix.mjs');
    expect(validator).toContain('vsix-files.snapshot');
    expect(validator).toContain('PACKAGED_AS');
    expect(runsOf(release.jobs.validate).join('\n')).toContain('check-vsix.mjs');
  });

  it('keeps the snapshot in the repository, so drift is a diff', () => {
    const snapshot = read('tests', 'vsix-files.snapshot').split('\n').filter(Boolean);
    expect(snapshot.length).toBeGreaterThan(5);
    expect(snapshot.some((line) => line.startsWith('src/'))).toBe(false);
  });
});

/** @covers REQ-PKG-013 */
describe('CI-PKG-013 — one VSIX, because there are no native modules', () => {
  it('ships no runtime dependencies at all', () => {
    // A native module is reached through a runtime dependency, and there are none — so the
    // platform-specific `--target` matrix the requirement describes as the fallback is not
    // needed. Asserted rather than assumed: the first `dependencies` entry is the moment
    // that stops being true, and it would otherwise be found by a user on the wrong
    // architecture rather than here.
    expect(manifest.dependencies ?? {}).toEqual({});
  });

  it('fails the release if more than one VSIX is produced', () => {
    const step = release.jobs.build.steps.find((entry) => /one VSIX/i.test(entry.name ?? ''));
    expect(step, 'the build job does not count the VSIXes it produced').toBeDefined();
    expect(step.run).toContain('-ne 1');
    expect(step.run).toContain('exit 1');
  });
});

/** @covers REQ-PKG-019 */
describe('CI-PKG-019 — no publish job: the release is built, validated and attached on every tag', () => {
  it('has no publish job and no registry upload', () => {
    // The user's call: nothing is published to a registry until a Marketplace credential exists;
    // the .vsix files on the release are the distribution channel.
    expect(release.jobs.publish).toBeUndefined();
    expect(releaseText).not.toMatch(/vsce publish|ovsx|PUBLISH_TO_REGISTRIES/);
  });

  it('builds, validates and attaches on every tag of the public repository', () => {
    expect(release.jobs.build.if).toBe("github.repository == 'wireless-cable/gongjubao'");
    expect(release.jobs.validate.if).toBeUndefined();
    expect(release.jobs.release.if).toBeUndefined();
  });

  it('validates the artifact that was built, not a rebuild of it', () => {
    const runs = runsOf(release.jobs.validate).join('\n');
    expect(runs).toContain('sha256sum');
    expect(runs).toContain('check-vsix.mjs');
    expect(runs).toContain('check-install.mjs');
  });
});

/** @covers REQ-PKG-020 */
describe('CI-PKG-020 — no Marketplace credential in the workflow', () => {
  it('holds no Marketplace PAT anywhere in the workflow', () => {
    // The requirement's acceptance, literally: "The release workflow contains no PAT secret
    // for the Marketplace." Azure DevOps global PATs retire on 1 December 2026.
    expect(releaseText).not.toContain('VSCE_PAT');
    expect(releaseText).not.toMatch(/vsce publish[^\n]*--pat/);
  });

  it('mints an OIDC token only for the attestations, and signs in to no Entra ID', () => {
    expect(release.permissions['id-token']).toBeUndefined();
    for (const [name, job] of Object.entries(release.jobs)) {
      if (name !== 'release') expect(job.permissions?.['id-token'], name).toBeUndefined();
    }
    expect(release.jobs.release.steps.some((step) => String(step.uses ?? '').startsWith('actions/attest-build-provenance'))).toBe(true);
    expect(releaseText).not.toContain('azure/login');
  });
});

/** @covers REQ-PKG-021 */
describe('CI-PKG-021 — Open VSX is not published from this workflow', () => {
  it('has no Open VSX leg, no ovsx and no Open VSX token', () => {
    // The leg ran `npx ovsx`, a tree no lockfile pins, beside the publish token. The workflow publishes to no registry.
    expect(release.jobs.publish).toBeUndefined();
    expect(releaseText).not.toMatch(/ovsx|OVSX_PAT/);
  });
});

/** @covers REQ-PKG-022 */
describe('CI-PKG-022 — the VSIX is attached to the release', () => {
  it('attaches the artifact after build and validation, and waits on no registry', () => {
    // The release is the only distribution channel, so it must not depend on a registry.
    expect(release.jobs.release.needs).toEqual(['build', 'validate']);
    expect(release.jobs.publish).toBeUndefined();
  });

  it('uploads the files themselves', () => {
    const create = runsOf(release.jobs.release).find((run) => run.includes('gh release create'));
    expect(create).toMatch(/--notes-file notes\.md \$pre in\/dist\/\*$/m);
  });
});

/** @covers REQ-PKG-023 */
describe('CI-PKG-023 — the documented install command is the one CI runs', () => {
  it('documents all three forms, verbatim', () => {
    // The requirement quotes these three lines. A README that documents a command nobody
    // has run is a guess in an authoritative voice, so each is asserted here and all three
    // are exercised by `tools/check-install.mjs` against a downloaded VS Code.
    expect(readme).toContain('code --install-extension gongjubao-<version>.vsix');
    expect(readme).toContain('code --install-extension gongjubao-<version>.vsix --force');
    expect(readme).toContain('code --install-extension gongjubao-<version>.vsix --profile Work');
  });

  it('documents the GUI path too', () => {
    expect(readme).toContain('Install from VSIX…');
  });

  it('runs the install and asserts activation in CI', () => {
    expect(runsOf(release.jobs.validate).join('\n')).toContain('check-install.mjs');
    // The probe must load the *installed* copy. Without this assertion the check could be
    // made to pass by pointing it at the working tree, which is what its first run did.
    const probe = read('tools', 'activation-probe.cjs');
    // The path assertion, as the probe spells it — a regex, so the dot is escaped. Matching
    // the escaped form on purpose: an unescaped `wireless-cable.gongjubao-` would also be
    // satisfied by a comment mentioning it, and this is checking that the assertion is
    // there rather than that the words are.
    expect(probe).toContain(`${manifest.publisher}\\.gongjubao-`);
    expect(probe).toContain('extension.activate()');
  });
});

/** @covers REQ-PKG-024 */
describe('UT-PKG-024 — the Dev Container snippet is present and valid', () => {
  it('carries a snippet that parses as JSON and names this extension', () => {
    const snippet = /\{ "customizations".*\}/.exec(readme);
    expect(snippet, 'the README has no Dev Container snippet').not.toBe(null);
    const parsed = JSON.parse(snippet[0]);
    expect(parsed.customizations.vscode.extensions).toEqual(['wireless-cable.gongjubao']);
  });

  it('names the extension by the identifier the manifest produces', () => {
    // `<publisher>.<name>`, which is what a Dev Container resolves against a registry — a
    // snippet naming a different id is a snippet that installs nothing.
    expect(`${manifest.publisher}.${manifest.name}`).toBe('wireless-cable.gongjubao');
  });
});

/** @covers REQ-PKG-025 */
describe('CI-PKG-025 — even minors are stable, odd minors are pre-release', () => {
  it('reads the channel from the version and nothing else', () => {
    // The Marketplace does not accept semver pre-release tags, which is why the convention
    // is arithmetic on the minor rather than `-beta.1`.
    expect(channelFor('1.0.0').prerelease).toBe(false);
    expect(channelFor('1.1.0').prerelease).toBe(true);
    expect(channelFor('0.2.7').prerelease).toBe(false);
    expect(channelFor('2.11.3').prerelease).toBe(true);
  });

  it('refuses a version the convention cannot read', () => {
    // Neither default is safe: "stable" would publish a preview to everyone, "pre-release"
    // would hide a release. So it refuses instead of picking.
    expect(() => channelFor('1.2')).toThrow(/even\/odd minor/);
    expect(() => channelFor('1.2.3-beta.1')).toThrow(/even\/odd minor/);
  });

  it('passes --pre-release through packaging and the GitHub release', () => {
    expect(runsOf(release.jobs.build).join('\n')).toContain('--pre-release');
    expect(runsOf(release.jobs.release).join('\n')).toContain('pre="--prerelease"');
  });
});

/** @covers REQ-PKG-026 */
describe('CI-PKG-026 — no proposed-API key survives to the package', () => {
  it('is absent from the manifest', () => {
    // A packaged extension carrying `enabledApiProposals` cannot function from either
    // registry — the proposal is refused outside development and activation fails.
    expect('enabledApiProposals' in manifest).toBe(false);
  });

  it('is asserted against the packaged manifest as well as this one', () => {
    // `UT-ARC-011` checks the file in the working tree. This is the copy the Marketplace
    // reads, which is the one that decides whether the extension runs.
    expect(read('tools', 'check-vsix.mjs')).toContain('enabledApiProposals');
  });
});

/** @covers REQ-TEL-002, REQ-TEL-003 */
describe('UT-TEL-002, UT-TEL-003 — there is nothing to send, and nothing that could', () => {
  // REQ-TEL-002 and REQ-TEL-003 are conditional MUSTs — "if telemetry is implemented…" — and
  // the strongest way to hold a conditional is to keep its condition false. That is the whole
  // posture here: no reporter, no transport, and no setting.
  /**
   * Every way telemetry reaches the network from an extension host.
   *
   * REQ-TEL-002 and REQ-TEL-003 are both conditional on telemetry existing — "if telemetry
   * is implemented, it MUST check `isTelemetryEnabled`", "MUST NOT include file paths…".
   * The strongest way to satisfy a conditional MUST is to make its condition false and hold
   * it false, which is what this does: with no reporter and no transport, there is no
   * payload to audit against an allow-list and no switch to honour.
   *
   * Bare `fetch(` is deliberately **not** on this list. This extension has `Fetcher.fetch`
   * and a `gongjubao.fetch` command — that is `git fetch` — so matching the word would
   * report four hits that are all the wrong thing, and a check that cries wolf is a check
   * that gets a `// eslint-disable` rather than a fix. `globalThis.fetch` and `window.fetch`
   * are the spellings that reach the network.
   */
  const TRANSPORTS = [
    /\bglobalThis\.fetch\b/, /\bwindow\.fetch\b/, /\bXMLHttpRequest\b/, /\bsendBeacon\b/,
    /from '(node:)?(http|https|net|tls|dgram)'/, /require\('(node:)?(http|https|net|tls|dgram)'\)/,
    /\bTelemetryLogger\b/, /\bcreateTelemetryLogger\b/, /\bTelemetryReporter\b/,
    /\bisTelemetryEnabled\b/, /\bonDidChangeTelemetryEnabled\b/,
  ];

  it('has no transport and no reporter in any source file', () => {
    const offenders = sources.flatMap(([path, source]) =>
      TRANSPORTS.filter((pattern) => pattern.test(source)).map((pattern) => `${path}: ${pattern}`));
    expect(offenders).toEqual([]);
  });

  it('would catch each of them, which is what makes the empty list mean something', () => {
    // The control, one case per pattern. A list of regexes nobody has run against a positive
    // example is a list that can be quietly wrong — and this one is the only thing standing
    // between "we collect nothing" and a claim.
    const positives = [
      'await globalThis.fetch(url)', 'window.fetch(url)', 'new XMLHttpRequest()',
      'navigator.sendBeacon(url, body)', "import { request } from 'node:https'",
      "const net = require('net')", 'let log: TelemetryLogger',
      'vscode.env.createTelemetryLogger(sender)', 'new TelemetryReporter(key)',
      'if (vscode.env.isTelemetryEnabled)', 'vscode.env.onDidChangeTelemetryEnabled(…)',
    ];
    for (const positive of positives) {
      expect(TRANSPORTS.some((pattern) => pattern.test(positive)), positive).toBe(true);
    }
    // And does not fire on this extension's own `git fetch`, which is the false positive
    // that would have made the whole check useless.
    for (const innocent of ['await this.fetcher.fetch({ all: true })', 'async fetch(options)']) {
      expect(TRANSPORTS.some((pattern) => pattern.test(innocent)), innocent).toBe(false);
    }
  });

  it('declares no telemetry setting at all', () => {
    // **There is no switch, and that is the point.** §19.2's catalogue used to carry
    // `telemetry.enabled` — a boolean defaulting to `false`, with `—` in its effect column —
    // and the row has been removed from the specification and the manifest together, because
    // REQ-SET-010 compares them in both directions.
    //
    // A declared switch with no code behind it is worse than no switch: it implies a choice
    // the user does not have, and it invites the reader to wonder what turning it on would
    // send. Its description said *"Send anonymous usage telemetry"*, which was a claim with
    // nothing behind it in the one string a user reads before deciding whether to trust an
    // extension.
    const properties = settingProperties(manifest) ?? {};
    expect(Object.keys(properties).filter((key) => /telemetry|usage|analytics/i.test(key)))
      .toEqual([]);
  });

  it('leaves no orphaned string behind in the bundle', () => {
    // The localisation gate would catch this as an unreferenced key, but only for as long as
    // that gate keeps seeing every contribution point — and it has narrowed twice already.
    const nls = JSON.parse(read('package.nls.json'));
    expect(Object.keys(nls).filter((key) => /telemetry/i.test(key))).toEqual([]);
  });
});

/** @covers REQ-TEL-004 */
describe('UT-TEL-004 — the README says in one or two sentences that nothing is collected', () => {
  const section = prose.slice(prose.indexOf('## Privacy and network'), prose.indexOf('## ', prose.indexOf('## Privacy and network') + 3));

  it('has a short Privacy and network section that says nothing is collected', () => {
    expect(readme).toContain('## Privacy and network');
    expect(section).toMatch(/no telemetry and collects nothing/);
    expect(section.replace('## Privacy and network', '').split(/[.!?](?:\s|$)/).filter((part) => part.trim()).length).toBeLessThanOrEqual(2);
  });

  it('names the three uses of the network, off by default or run only when started, as the manifest says', () => {
    expect(section).toContain('gongjubao.log.hostVerification');
    expect(section).toContain('**Open Pull Request**');
    expect(section).toMatch(/\*\*Generate Commit Message\*\* sends the change to the chat model/);
    expect(section).toMatch(/runs only when you start it/);
    expect(section).toMatch(/off by default/);
    const declared = manifest.contributes.configuration
      .map((group) => group.properties['gongjubao.log.hostVerification']).find(Boolean);
    expect(declared.default).toBe('off');
  });
});

/**
 * UT-PKG-027 — the Commit container carries the product's own icon.
 *
 * @covers REQ-PKG-027
 *
 * A borrowed codicon such as `$(check)` is also what the built-in Source Control view uses,
 * so the two containers would be told apart only by position.
 */
describe('UT-PKG-027 — the Commit container icon', () => {
  const containers = manifest.contributes.viewsContainers.activitybar;
  const commit = containers.find((container) => container.id === 'gongjubao-commit');

  it('points at an asset of this extension rather than a borrowed codicon', () => {
    expect(commit).toBeDefined();
    expect(commit.icon).toBe('assets/commit.svg');
  });

  it('ships that asset, so the container is not left iconless', () => {
    // The packaged file list is the authority — an icon referenced and not shipped renders
    // as nothing at all, and `.vscodeignore` has excluded a needed file before (REQUIREMENTS.md).
    const packaged = readFileSync(join(ROOT, 'tests', 'vsix-files.snapshot'), 'utf8');
    expect(packaged.split('\n').map((line) => line.trim())).toContain('assets/commit.svg');
  });

  it('is tintable, so it follows the theme and the active state', () => {
    // An activity-bar icon is coloured by VS Code with the theme's foreground. One carrying
    // its own colours ignores both the theme and the selected state, which is why the logo's
    // blue, green and purple are not in it.
    const svg = readFileSync(join(ROOT, 'assets', 'commit.svg'), 'utf8');
    expect(svg).toContain('currentColor');
    expect(svg).not.toMatch(/(fill|stroke)="#[0-9a-fA-F]{3,8}"/);
  });
});
