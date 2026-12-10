/**
 * The dependency report sorts npm's and the workflows' data — UT-TST-064. Over fixtures; no npm, gh or network.
 */
import { describe, it, expect } from 'vitest';
import { actionPins, classifyOutdated, companionPlan, lowestEngine, peerRanges, report, staleInstall, summariseAudit } from './deps.mjs';

const row = (current, wanted, latest) => ({ current, wanted, latest });

/** @covers REQ-TST-064 */
describe('UT-TST-064 — the dependency report: updates, majors, the holds, a stale node_modules, audit, action pins, the companion', () => {
  it('lists an in-range update and a major update apart, and both for one package', () => {
    const r = classifyOutdated({
      eslint: row('10.13.0', '10.16.0', '10.16.0'),
      typescript: row('6.0.3', '6.0.3', '7.0.2'),
      '@types/node': row('22.20.5', '22.20.7', '26.6.11'),
      'not-installed': { wanted: '1.0.0', latest: '1.0.0' },
    }, '^1.145.3');
    expect(r.updates).toEqual([
      { name: 'eslint', current: '10.13.0', wanted: '10.16.0' },
      { name: '@types/node', current: '22.20.5', wanted: '22.20.7' },
    ]);
    expect(r.majors).toEqual([
      { name: 'typescript', current: '6.0.3', latest: '7.0.2' },
      { name: '@types/node', current: '22.20.5', latest: '26.6.11' },
    ]);
    expect(r.held).toEqual([]);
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
      'node_modules/@typescript-eslint/parser': { version: '8.75.0', peerDependencies: { typescript: '>=4.8.4 <6.1.0' } },
      'node_modules/vitest': { version: '4.1.12', peerDependencies: { '@vitest/coverage-v8': '4.1.12' } },
      'node_modules/@vitest/coverage-v8': { version: '4.1.12', peerDependencies: { vitest: '4.1.12' } },
    }));
    const r = classifyOutdated({
      typescript: row('6.0.3', '6.0.3', '7.0.2'),
      vitest: row('4.1.12', '4.1.12', '5.1.2'),
      '@vitest/coverage-v8': row('4.1.12', '4.1.12', '5.1.2'),
    }, '^1.145.3', 'package.json', { peers });
    expect(r.held).toEqual([{ name: 'typescript', current: '6.0.3', latest: '7.0.2',
      reason: '@typescript-eslint/parser 8.75.0 accepts typescript >=4.8.4 <6.1.0' }]);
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
  const empty = { outdated: { updates: [], majors: [], held: [] }, audit: summariseAudit({}), pins: [] };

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
      outdated: { updates: [{ name: 'a', current: '1.0.0', wanted: '1.1.0' }], majors: [], held: [] }, audit: summariseAudit({}) } });
    expect(ran).toContain('\nCompanion: 2 dependencies\n  Updates in range (1):\n    a 1.0.0 -> 1.1.0\n');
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
