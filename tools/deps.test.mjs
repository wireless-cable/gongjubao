/**
 * The dependency report sorts npm's and the workflows' data — UT-TST-064. Over fixtures; no npm, gh or network.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { actionPins, actionRelease, classifyOutdated, companionPlan, COOLDOWN_DAYS, lowestEngine, npmResult, peerRanges, report, staleInstall, summariseAudit } from './deps.mjs';

const row = (current, wanted, latest) => ({ current, wanted, latest });

/** @covers REQ-TST-064 */
describe('UT-TST-064 — the dependency report: updates, majors, the holds, a stale node_modules, audit, action pins, the companion, the dev environment', () => {
  it('lists an in-range update and a major update apart, and both for one package', () => {
    const r = classifyOutdated({
      esbuild: row('0.28.2', '0.28.4', '0.28.4'),
      typescript: row('6.0.3', '6.0.3', '7.0.2'),
      '@types/node': row('22.20.5', '22.20.7', '26.6.11'),
      'not-installed': { wanted: '1.0.0', latest: '1.0.0' },
    }, '^1.145.3');
    expect(r.updates).toEqual([
      { name: 'esbuild', current: '0.28.2', wanted: '0.28.4' },
      { name: '@types/node', current: '22.20.5', wanted: '22.20.7' },
    ]);
    expect(r.majors).toEqual([
      { name: 'typescript', current: '6.0.3', latest: '7.0.2' },
      { name: '@types/node', current: '22.20.5', latest: '26.6.11' },
    ]);
    expect(r.held).toEqual([]);
  });

  it('leaves out a release younger than 3 days: an action by its date, a package by the .npmrc of each folder with packages', () => {
    const now = Date.parse('2026-12-27T12:00:00Z');
    expect(actionRelease('v7.0.2 2026-12-24T12:00:00Z\n', now)).toEqual({ latest: 'v7.0.2' });
    expect(actionRelease('v7.0.2 2026-12-24T12:00:01Z\n', now)).toEqual({ note: 'v7.0.2 is younger than 3 days' });
    expect(actionRelease('v7.0.2 \n', now).latest).toBeUndefined();
    for (const folder of ['..', 'dev-env']) {
      expect(readFileSync(new URL(`${folder}/.npmrc`, import.meta.url), 'utf8')).toMatch(new RegExp(`^min-release-age=${COOLDOWN_DAYS}$`, 'm'));
    }
  });

  it('holds @types/vscode above the minimum VS Code, never as an update; at or below it, a normal update', () => {
    const held = classifyOutdated({ '@types/vscode': row('1.145.0', '1.146.0', '2.0.0') }, '^1.145.3');
    expect(held.updates).toEqual([]);
    expect(held.majors).toEqual([]);
    expect(held.held).toEqual([{ name: '@types/vscode', current: '1.145.0', latest: '2.0.0',
      reason: 'engines.vscode ^1.145.3 of package.json allows @types/vscode 1.145.x at most' }]);
    const ok = classifyOutdated({ '@types/vscode': row('1.144.0', '1.145.0', '1.145.0') }, '^1.145.3');
    expect(ok).toEqual({ updates: [{ name: '@types/vscode', current: '1.144.0', wanted: '1.145.0' }], majors: [], held: [] });
  });

  it('holds @types/node above the major of the engines.node minimum; at or below it, a normal update', () => {
    const options = { enginesNode: '>=22.12' };
    const held = classifyOutdated({ '@types/node': row('22.20.5', '22.20.7', '26.6.11') }, '^1.145.3', 'package.json', options);
    expect(held).toEqual({ updates: [{ name: '@types/node', current: '22.20.5', wanted: '22.20.7' }], majors: [],
      held: [{ name: '@types/node', current: '22.20.5', latest: '26.6.11', reason: 'engines.node >=22.12 of package.json allows @types/node 22.x at most' }] });
    const ok = classifyOutdated({ '@types/node': row('20.1.0', '20.2.0', '22.20.7') }, '^1.145.3', 'package.json', options);
    expect(ok).toEqual({ updates: [{ name: '@types/node', current: '20.1.0', wanted: '20.2.0' }],
      majors: [{ name: '@types/node', current: '20.1.0', latest: '22.20.7' }], held: [] });
  });

  const hidden = (packages) => ({ packages });
  it('holds a version outside an installed package\'s peer range, and passes one inside it or of a pair that moves together', () => {
    const peers = peerRanges(hidden({
      'node_modules/some-parser': { version: '8.75.0', peerDependencies: { typescript: '>=4.8.4 <6.1.0' } },
      'node_modules/vitest': { version: '4.1.12', peerDependencies: { '@vitest/coverage-v8': '4.1.12' } },
      'node_modules/@vitest/coverage-v8': { version: '4.1.12', peerDependencies: { vitest: '4.1.12' } },
    }));
    const r = classifyOutdated({
      typescript: row('6.0.3', '6.0.3', '7.0.2'),
      vitest: row('4.1.12', '4.1.12', '5.1.2'),
      '@vitest/coverage-v8': row('4.1.12', '4.1.12', '5.1.2'),
    }, '^1.145.3', 'package.json', { peers });
    expect(r.held).toEqual([{ name: 'typescript', current: '6.0.3', latest: '7.0.2',
      reason: 'some-parser 8.75.0 accepts typescript >=4.8.4 <6.1.0' }]);
    expect(r.majors.map((m) => m.name)).toEqual(['vitest', '@vitest/coverage-v8']);
    const inside = classifyOutdated({ typescript: row('6.0.1', '6.0.3', '6.0.3') }, '^1.145.3', 'package.json', { peers });
    expect(inside).toEqual({ updates: [{ name: 'typescript', current: '6.0.1', wanted: '6.0.3' }], majors: [], held: [] });
  });

  it('finds a node_modules that does not match the lockfile, and passes one that does', () => {
    const lock = { packages: { '': { name: 'x' }, 'node_modules/a': { version: '1.1.0' }, 'node_modules/b/node_modules/c': { version: '2.0.0' },
      'node_modules/@esbuild/win32-x64': { version: '0.1.0', optional: true } } };
    const same = { 'node_modules/a': { version: '1.1.0' }, 'node_modules/b/node_modules/c': { version: '2.0.0' } };
    expect(staleInstall(lock, hidden(same))).toEqual([]);
    expect(staleInstall(lock, hidden({ ...same, 'node_modules/a': { version: '1.0.0' } }))).toEqual(['a']);
    expect(staleInstall(lock, hidden({ 'node_modules/a': { version: '1.1.0' }, 'node_modules/d': { version: '1.0.0' } }))).toEqual(['d', 'c']);
    expect(staleInstall(lock, null)).toEqual(['a', 'c']);
  });

  it('counts audit findings by severity and lists only high and critical with their fix', () => {
    const a = summariseAudit({
      metadata: { vulnerabilities: { critical: 1, high: 1, moderate: 3, low: 0, info: 0 } },
      vulnerabilities: {
        a: { name: 'a', severity: 'critical', isDirect: true, fixAvailable: { name: 'a', version: '3.0.0', isSemVerMajor: true } },
        b: { name: 'b', severity: 'high', isDirect: false, fixAvailable: false },
        c: { name: 'c', severity: 'moderate', isDirect: true, fixAvailable: true },
      },
    });
    expect(a.counts).toEqual({ critical: 1, high: 1, moderate: 3, low: 0, info: 0 });
    expect(a.serious).toEqual([
      { name: 'a', severity: 'critical', direct: true, fix: 'a@3.0.0 (major)' },
      { name: 'b', severity: 'high', direct: false, fix: 'no fix available' },
    ]);
  });

  it('reads a pinned action with its tag comment, and skips a tag-only or unpinned one', () => {
    const sha = '3d3c42e5aac5ba805825da76410c181273ba90b1';
    expect(actionPins([
      `      - uses: actions/checkout@${sha} # v7.0.1`,
      `      - uses: github/codeql-action/init@${sha}  #  v3.2.0`,
      '      - uses: actions/setup-node@v4',
      `      - uses: actions/cache@${sha}`,
    ].join('\n'))).toEqual([
      { repo: 'actions/checkout', sha, tag: 'v7.0.1' },
      { repo: 'github/codeql-action', sha, tag: 'v3.2.0' },
    ]);
  });

  const engine = (v) => ({ engines: { vscode: v } });
  const clean = summariseAudit({ metadata: { vulnerabilities: { critical: 0, high: 0, moderate: 0, low: 0, info: 0 } }, vulnerabilities: {} });
  const empty = { outdated: { updates: [], majors: [], held: [] }, audit: clean, devEnv: clean, pins: [] };

  it('says "no dependencies" for a companion with none, and no engines finding when both agree', () => {
    const engines = lowestEngine({ 'package.json': engine('^1.145.3'), 'companion/package.json': engine('^1.145.3') });
    expect(engines).toEqual({ engines: '^1.145.3', from: 'package.json', differ: null });
    const companion = companionPlan({ name: 'c' }, false);
    expect(companion).toEqual({ count: 0, plan: 'none' });
    const text = report({ ...empty, engines, companion });
    expect(text).toContain('\nCompanion: no dependencies\n');
    expect(text).not.toContain('differs');
  });

  it('reports a companion with dependencies and no lockfile as a finding, and runs npm only with a lockfile', () => {
    const pkg = { dependencies: { a: '^1.0.0' }, devDependencies: { b: '^2.0.0' } };
    expect(companionPlan(pkg, false)).toEqual({ count: 2, plan: 'no-lockfile' });
    expect(companionPlan(pkg, true)).toEqual({ count: 2, plan: 'run' });
    const engines = lowestEngine({ 'package.json': engine('^1.145.3'), 'companion/package.json': engine('^1.145.3') });
    expect(report({ ...empty, engines, companion: companionPlan(pkg, false) })).toContain(
      '\nCompanion: 2 dependencies and no lockfile (finding): npm outdated and audit not run in companion/\n');
    const ran = report({ ...empty, engines, companion: { ...companionPlan(pkg, true),
      outdated: { updates: [{ name: 'a', current: '1.0.0', wanted: '1.1.0' }], majors: [], held: [] }, audit: clean } });
    expect(ran).toContain('\nCompanion: 2 dependencies\n  Updates in range (1):\n    a 1.0.0 -> 1.1.0\n');
  });

  it('gives the audit of the dev environment under its own line, apart from the audit of the root', () => {
    const engines = lowestEngine({ 'package.json': engine('^1.145.3') });
    const devEnv = summariseAudit({
      metadata: { vulnerabilities: { high: 1, moderate: 2 } },
      vulnerabilities: { tar: { name: 'tar', severity: 'high', isDirect: false, fixAvailable: true } },
    });
    const text = report({ ...empty, engines, companion: companionPlan({}, false), devEnv });
    expect(text).toContain('\nAudit: 0 critical, 0 high, 0 moderate, 0 low, 0 info\n');
    expect(text).toContain('\nDev environment (tools/dev-env):\n  Audit: 0 critical, 1 high, 2 moderate, 0 low, 0 info\n    high tar: npm audit fix\n');
  });

  it('says that an audit or an update check did not run, for each folder, and never gives it as 0 findings', () => {
    // npm's own output with a registry that refuses the connection.
    const refused = 'request to http://127.0.0.1:9/-/npm/v1/security/advisories/bulk failed, reason: connect ECONNREFUSED 127.0.0.1:9';
    const audit = summariseAudit({ message: refused, error: { summary: '', detail: '' } });
    const outdated = classifyOutdated({ error: { code: 'ECONNREFUSED', summary: 'FetchError: no connection', detail: 'a proxy' } }, '^1.145.3');
    const engines = lowestEngine({ 'package.json': engine('^1.145.3') });
    const companion = { ...companionPlan({ dependencies: { a: '^1.0.0' } }, true), outdated, audit };
    const text = report({ ...empty, engines, outdated, audit, companion, devEnv: audit });
    expect(text.split('\n').filter((line) => line.includes('Audit'))).toEqual(['', '  ', '  '].map((pre) => `${pre}Audit: did not run: ${refused}`));
    expect(text.split('\n').filter((line) => line.includes('pdates'))).toEqual(['', '  '].map((pre) => `${pre}Updates: not checked: FetchError: no connection`));
    expect(report({ ...empty, engines, companion: companionPlan({}, false), audit: summariseAudit({}) })).toContain('Audit: did not run: npm gave no result\n');
  });

  it('takes an empty result only from an npm that ended well, and gives the reason for every other one', () => {
    const run = (over) => npmResult({ status: 0, signal: null, stdout: '', stderr: '', ...over });
    const both = (result) => [classifyOutdated(result, '^1.145.3').failed, summariseAudit(result).failed];
    // Nothing outdated: npm prints `{}` and exits 0. Something outdated: it exits 1.
    expect(classifyOutdated(run({ stdout: '{}\n' }), '^1.145.3')).toEqual({ updates: [], majors: [], held: [] });
    expect(classifyOutdated(run({ status: 1, stdout: JSON.stringify({ a: row('1.0.0', '1.1.0', '1.1.0') }) }), '^1.145.3').updates).toHaveLength(1);
    const log = 'npm error Exit handler never called!\nnpm error\nnpm error A complete log of this run can be found in: /x.log\n';
    for (const [over, reason] of [
      [{ status: 134, stderr: log }, 'npm error Exit handler never called!'],
      [{ status: 7 }, 'npm exited with status 7 and gave no result'],
      [{}, 'npm exited with status 0 and gave no result'],
      [{ status: null, signal: 'SIGKILL' }, 'npm was stopped by SIGKILL'],
      [{ status: null, signal: 'SIGKILL', stdout: '{}' }, 'npm was stopped by SIGKILL'],
      [{ status: 1, stdout: '{}' }, 'npm exited with status 1 and gave no result'],
      [{ stdout: 'Segmentation fault' }, 'npm exited with status 0 and gave no result'],
      [{ stdout: 'null' }, 'npm exited with status 0 and gave no result'],
      [{ status: null, stdout: null, stderr: null, error: new Error('spawnSync npm ENOENT') }, 'spawnSync npm ENOENT'],
    ]) expect(both(run(over)), JSON.stringify(over)).toEqual([reason, reason]);
  });

  it('takes the @types/vscode hold from the lower engines.vscode, names its manifest, and reports a difference', () => {
    const engines = lowestEngine({ 'package.json': engine('^1.145.3'), 'companion/package.json': engine('^1.140.0') });
    expect(engines).toEqual({ engines: '^1.140.0', from: 'companion/package.json',
      differ: ['package.json ^1.145.3', 'companion/package.json ^1.140.0'] });
    const r = classifyOutdated({ '@types/vscode': row('1.140.0', '1.145.0', '1.145.0') }, engines.engines, engines.from);
    expect(r.updates).toEqual([]);
    expect(r.held).toEqual([{ name: '@types/vscode', current: '1.140.0', latest: '1.145.0',
      reason: 'engines.vscode ^1.140.0 of companion/package.json allows @types/vscode 1.140.x at most' }]);
    const text = report({ ...empty, engines, companion: companionPlan({}, false) });
    expect(text).toContain('\nFinding: engines.vscode differs: package.json ^1.145.3, companion/package.json ^1.140.0\n');
    expect(text).toContain('(engines.vscode ^1.140.0, the lowest, from companion/package.json)');
    expect(lowestEngine({ 'package.json': engine('^1.139.0'), 'companion/package.json': engine('^1.140.0') }).from).toBe('package.json');
  });
});
