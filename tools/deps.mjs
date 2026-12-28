#!/usr/bin/env node
/**
 * The dependency report (REQ-TST-064): updates from `npm outdated`, findings from `npm audit`, and GitHub
 * Actions pins that are behind their action's latest release, for the root and the companion (`companion/`).
 * `tools/dev-env` gets the audit only, from its lockfile, so it does not have to be installed.
 * Versions younger than 3 days are left out (`min-release-age` in `.npmrc` for npm, `COOLDOWN_DAYS` for the actions).
 * Read-only: it changes no file and sends
 * nothing but read requests (the npm registry, `gh api` GETs). It exits 0 whatever it finds; it exits 1 when
 * `node_modules` does not match `package-lock.json` (npm then reports the installed versions, not the locked
 * ones). When npm fails, the report says that the check did not run.
 *
 * Usage: node tools/deps.mjs [--json]
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { refuseUnknown } from './cli-args.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SEVERITIES = ['critical', 'high', 'moderate', 'low', 'info'];

/** `[major, minor, patch]` of a version or range such as `^1.145.3`, `~1.145.0`, `v7.0.1`. */
const parts = (v) => (String(v).match(/(\d+)\.(\d+)\.(\d+)/) ?? [0, 0, 0, 0]).slice(1).map(Number);
const cmp = (a, b) => { const x = parts(a), y = parts(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };

/**
 * The packages where `node_modules` differs from the lockfile, from npm's record of the installed tree
 * (`node_modules/.package-lock.json`, `hidden`; null when there is none): a package installed at another
 * version or not locked, or a locked package that is not installed. An optional package (a build for another
 * platform) may be missing.
 */
export function staleInstall(lock, hidden) {
  const locked = lock.packages ?? {}, installed = hidden?.packages ?? {};
  const differ = Object.keys(installed).filter((k) => locked[k]?.version !== installed[k].version);
  const missing = Object.keys(locked).filter((k) => k !== '' && !installed[k] && !locked[k].optional);
  return [...differ, ...missing].map((k) => k.replace(/^.*node_modules\//, ''));
}

/** `{ name: [{ by, version, range }] }`: the peer ranges each installed package sets on another package. */
export function peerRanges(hidden) {
  const peers = {};
  for (const [path, pkg] of Object.entries(hidden?.packages ?? {})) {
    for (const [name, range] of Object.entries(pkg.peerDependencies ?? {})) {
      (peers[name] ??= []).push({ by: path.replace(/^.*node_modules\//, ''), version: pkg.version, range });
    }
  }
  return peers;
}

/**
 * `npm outdated --json` sorted into in-range updates, major updates and holds. A version is held when:
 * - `@types/vscode` has a major.minor above the minimum of `engines.vscode` (it describes the API of one VS Code
 *   minor, so the extension could compile against an API its oldest supported VS Code does not have);
 * - `@types/node` has a major above the minimum of `engines.node` (the same for the Node.js API);
 * - an installed package's peer range (`peers`, from `peerRanges`) does not include it, unless that package is
 *   itself in `outdated` with a newer version of the same kind (wanted or latest), as `vitest` and
 *   `@vitest/coverage-v8` are, which pin each other's exact version and move together.
 * A held version is neither an update nor a major update. When npm gave an error, the result is `{ failed }`, the reason.
 */
export function classifyOutdated(outdated, enginesVscode, from = 'package.json', { enginesNode = '', peers = {} } = {}) {
  // npm's error object; a package with the name `error` has a latest version.
  if (outdated.error && !outdated.error.latest) return { failed: failure(outdated) };
  const updates = [], majors = [], held = [];
  const [eMaj, eMin] = parts(enginesVscode);
  const nodeMaj = enginesNode ? semver.minVersion(enginesNode).major : 0;
  // ponytail: the newer version of a peer holder is assumed to accept the newer version; its own peer ranges
  // are not fetched from the registry. Fetch them (`npm view <pkg>@<v> peerDependencies`) if that misleads.
  const moves = (by, kind) => outdated[by]?.current && cmp(outdated[by][kind], outdated[by].current) > 0;
  const block = (name, v, kind) => {
    const [maj, min] = parts(v);
    if (name === '@types/vscode' && (maj > eMaj || (maj === eMaj && min > eMin))) {
      return `engines.vscode ${enginesVscode} of ${from} allows @types/vscode ${eMaj}.${eMin}.x at most`;
    }
    if (name === '@types/node' && enginesNode && maj > nodeMaj) return `engines.node ${enginesNode} of package.json allows @types/node ${nodeMaj}.x at most`;
    const peer = (peers[name] ?? []).find((p) => !moves(p.by, kind) && !semver.satisfies(v, p.range));
    return peer ? `${peer.by} ${peer.version} accepts ${name} ${peer.range}` : null;
  };
  for (const [name, { current, wanted, latest }] of Object.entries(outdated)) {
    if (!current) continue; // not installed: `npm ci` first, not an update
    const wantedHeld = cmp(wanted, current) > 0 ? block(name, wanted, 'wanted') : null;
    const latestHeld = cmp(latest, current) > 0 ? block(name, latest, 'latest') : null;
    if (wantedHeld || latestHeld) held.push({ name, current, latest, reason: latestHeld ?? wantedHeld });
    if (cmp(wanted, current) > 0 && !wantedHeld) updates.push({ name, current, wanted });
    if (parts(latest)[0] > parts(current)[0] && !latestHeld) majors.push({ name, current, latest });
  }
  return { updates, majors, held };
}

/** Why npm gave an error in place of a result, in one line. */
const failure = ({ error, message }) => (error?.summary || message || 'npm gave no result').split('\n')[0];

/**
 * `npm audit --json`: counts by severity, and the high and critical packages with their fix; `{ failed }`, the
 * reason, when npm gave no counts (it prints JSON also when the request failed).
 */
export function summariseAudit(audit) {
  if (!audit.metadata?.vulnerabilities) return { failed: failure(audit) };
  const counts = Object.fromEntries(SEVERITIES.map((s) => [s, audit.metadata.vulnerabilities[s] ?? 0]));
  const fix = (f) => (f === true ? 'npm audit fix' : f && typeof f === 'object'
    ? `${f.name}@${f.version}${f.isSemVerMajor ? ' (major)' : ''}` : 'no fix available');
  const serious = Object.values(audit.vulnerabilities ?? {})
    .filter((v) => v.severity === 'high' || v.severity === 'critical')
    .map((v) => ({ name: v.name, severity: v.severity, direct: !!v.isDirect, fix: fix(v.fixAvailable) }));
  return { counts, serious };
}

/** The days a release waits before it is used. npm has its own copy of the number, `min-release-age` in `.npmrc`. */
export const COOLDOWN_DAYS = 3;

/** An action's latest release (`<tag> <published_at>`) as `{ latest }`, or as a note while it is younger than the cooldown. */
export function actionRelease(line, now = Date.now()) {
  const [latest, published] = line.trim().split(' ');
  const age = (now - Date.parse(published)) / 86_400_000;
  return age >= COOLDOWN_DAYS ? { latest } : { note: `${latest} is younger than ${COOLDOWN_DAYS} days` };
}

/** Each `uses: owner/repo[/path]@<sha> # vX.Y.Z` of a workflow's text, as `{ repo, sha, tag }`. */
export function actionPins(text) {
  return [...text.matchAll(/uses:\s*([\w.-]+\/[\w.-]+)(?:\/[^@\s]*)?@([0-9a-f]{40})\s*#\s*(v?\d[\w.-]*)/g)]
    .map(([, repo, sha, tag]) => ({ repo, sha, tag }));
}

/**
 * The lowest `engines.vscode` minimum of `{ file: manifest }`: `@types/vscode` must fit the oldest VS Code any
 * of the extensions supports. `differ` lists every `file range` when the manifests do not all agree.
 */
export function lowestEngine(manifests) {
  const all = Object.entries(manifests).map(([from, m]) => ({ from, engines: m.engines?.vscode ?? '' }));
  const low = all.reduce((a, b) => (cmp(b.engines, a.engines) < 0 ? b : a));
  const differ = new Set(all.map((e) => e.engines)).size > 1 ? all.map((e) => `${e.from} ${e.engines}`) : null;
  return { engines: low.engines, from: low.from, differ };
}

/**
 * What the report does for the companion: `none` without dependencies; `no-lockfile` when it has some but no
 * lockfile (npm in `companion/` would then resolve and write one, so it is not run); else `run`.
 */
export function companionPlan(manifest, hasLockfile) {
  const count = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).length;
  return { count, plan: count === 0 ? 'none' : hasLockfile ? 'run' : 'no-lockfile' };
}

/**
 * The JSON of one `npm --json` run (`spawnSync`'s result), or `{ error: { summary } }` with the reason when npm gave
 * none. npm exits 0, or 1 when it found something; `{}` is a result only with exit 0 (nothing is outdated).
 */
export function npmResult({ status, signal, stdout, stderr, error }) {
  if (!error && !signal && (status === 0 || status === 1)) {
    try {
      const json = JSON.parse(stdout);
      if (json && typeof json === 'object' && (status === 0 || Object.keys(json).length > 0)) return json;
    } catch { /* no JSON: the reason is below */ }
  }
  // npm's last line only names its log file.
  const last = (stderr ?? '').split('\n').map((line) => line.trim())
    .filter((line) => line && line !== 'npm error' && !line.includes('A complete log of this run')).pop();
  return { error: { summary: error?.message ?? last
    ?? (signal ? `npm was stopped by ${signal}` : `npm exited with status ${status} and gave no result`) } };
}

const npmJson = (args, cwd = ROOT) => npmResult(spawnSync('npm', args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20 }));

/** The pins of every workflow, one entry per action, each with the latest release tag or a note. */
function actions() {
  const dirs = ['.github/workflows', 'companion/.github/workflows'].map((d) => join(ROOT, d));
  const pins = new Map();
  for (const dir of dirs) {
    let files;
    try { files = readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)); } catch { continue; }
    for (const f of files) for (const pin of actionPins(readFileSync(join(dir, f), 'utf8'))) {
      const key = `${pin.repo}@${pin.tag}`;
      if (!pins.has(key)) pins.set(key, { repo: pin.repo, pinned: pin.tag, latest: null, files: [] });
      if (!pins.get(key).files.includes(f)) pins.get(key).files.push(f);
    }
  }
  const latest = new Map();
  for (const pin of pins.values()) {
    if (!latest.has(pin.repo)) {
      const gh = spawnSync('gh', ['api', `repos/${pin.repo}/releases/latest`, '--jq', '.tag_name + " " + .published_at'], { encoding: 'utf8', timeout: 20_000 });
      latest.set(pin.repo, gh.status === 0 ? actionRelease(gh.stdout) : { note: (gh.error?.message ?? gh.stderr.trim().split('\n').pop()) || 'gh failed' });
    }
    Object.assign(pin, latest.get(pin.repo));
  }
  return [...pins.values()];
}

/** The audit lines of one package folder, each prefixed with `pre`. */
function auditLines(pre, { failed, counts, serious }) {
  if (failed) return [`${pre}Audit: did not run: ${failed}`];
  return [`${pre}Audit: ${SEVERITIES.map((s) => `${counts[s]} ${s}`).join(', ')}`,
    ...serious.map((v) => `${pre}  ${v.severity} ${v.name}${v.direct ? ' (direct)' : ''}: ${v.fix}`)];
}

/** The outdated and audit lines of one package folder, each prefixed with `pre`. */
function npmLines(pre, outdated, audit) {
  if (outdated.failed) return [`${pre}Updates: not checked: ${outdated.failed}`, ...auditLines(pre, audit)];
  const out = [];
  out.push(`${pre}Updates in range (${outdated.updates.length}):`);
  for (const u of outdated.updates) out.push(`${pre}  ${u.name} ${u.current} -> ${u.wanted}`);
  out.push(`${pre}Major updates, one item each (${outdated.majors.length}):`);
  for (const m of outdated.majors) out.push(`${pre}  ${m.name} ${m.current} -> ${m.latest}`);
  for (const h of outdated.held) out.push(`${pre}Held: ${h.name} ${h.current} (latest ${h.latest}): ${h.reason}`);
  return [...out, ...auditLines(pre, audit)];
}

export function report({ engines, outdated, audit, companion, devEnv, pins }) {
  const out = npmLines('', outdated, audit);
  if (companion.plan === 'none') out.push('Companion: no dependencies');
  else if (companion.plan === 'no-lockfile') out.push(`Companion: ${companion.count} dependencies and no lockfile (finding): npm outdated and audit not run in companion/`);
  else out.push(`Companion: ${companion.count} dependencies`, ...npmLines('  ', companion.outdated, companion.audit));
  out.push('Dev environment (tools/dev-env):', ...auditLines('  ', devEnv));
  if (engines.differ) out.push(`Finding: engines.vscode differs: ${engines.differ.join(', ')}`);
  const behind = pins.filter((p) => p.latest && p.latest !== p.pinned);
  out.push(`Actions pins: ${pins.length} checked, ${behind.length} behind`);
  for (const p of behind) out.push(`  ${p.repo} ${p.pinned} -> ${p.latest} (${p.files.join(', ')})`);
  for (const p of pins.filter((p) => p.note)) out.push(`  note: ${p.repo}@${p.pinned} not checked: ${p.note}`);
  out.push(`(engines.vscode ${engines.engines}, the lowest, from ${engines.from})`);
  return out.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (!refuseUnknown('deps.mjs', argv, ['--json'], 'node tools/deps.mjs [--json]')) {
    const read = (f) => JSON.parse(readFileSync(join(ROOT, f), 'utf8'));
    const hidden = (dir) => (existsSync(join(ROOT, dir, 'node_modules/.package-lock.json')) ? read(join(dir, 'node_modules/.package-lock.json')) : null);
    const cDir = join(ROOT, 'companion');
    const pkg = read('package.json');
    const cPkg = read('companion/package.json');
    const engines = lowestEngine({ 'package.json': pkg, 'companion/package.json': cPkg });
    const companion = companionPlan(cPkg, existsSync(join(cDir, 'package-lock.json')));
    const stale = [['.', ''], ...(companion.plan === 'run' ? [['companion', 'companion/']] : [])]
      .map(([dir, pre]) => ({ pre, packages: staleInstall(read(join(dir, 'package-lock.json')), hidden(dir)) }))
      .find((s) => s.packages.length);
    if (stale) {
      console.error(`${stale.pre}node_modules does not match ${stale.pre}package-lock.json (${stale.packages.length} package${stale.packages.length === 1 ? '' : 's'}, `
        + `such as ${stale.packages.slice(0, 3).join(', ')}): run \`npm ci\`${stale.pre ? ' in companion/' : ''} first`);
      process.exitCode = 1;
    } else {
      const options = (dir) => ({ enginesNode: pkg.engines?.node ?? '', peers: peerRanges(hidden(dir)) });
      if (companion.plan === 'run') {
        companion.outdated = classifyOutdated(npmJson(['outdated', '--json'], cDir), engines.engines, engines.from, options('companion'));
        companion.audit = summariseAudit(npmJson(['audit', '--json'], cDir));
      }
      const result = {
        engines,
        outdated: classifyOutdated(npmJson(['outdated', '--json']), engines.engines, engines.from, options('.')),
        audit: summariseAudit(npmJson(['audit', '--json'])),
        companion,
        devEnv: summariseAudit(npmJson(['audit', '--package-lock-only', '--json'], join(ROOT, 'tools/dev-env'))),
        pins: actions(),
      };
      console.log(argv.includes('--json') ? JSON.stringify(result, null, 2) : report(result));
    }
  }
}
