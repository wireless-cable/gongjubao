/**
 * The settings page's model — UT-SET-043 (REQ-SET-043): every declared setting as a row, what the page
 * may write, search, where a value comes from, and the marks after an update.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { accepts, marksBetween, matches, placeOf, rowsOf, titleOf, defaultsOf, onTab, spansOf } from '../src/core/welcome/settings.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const nls = JSON.parse(readFileSync(join(root, 'package.nls.json'), 'utf8'));
const text = (raw) => raw.replace(/^%(.+)%$/, (_, key) => nls[key] ?? raw);
const rows = rowsOf(manifest.contributes.configuration, text);
const row = (key) => rows.find((each) => each.key === key);
// The model of a row the page leaves out (tagged `advanced`): its type rules still hold, as for settings.json.
const untagged = manifest.contributes.configuration.map((group) => ({ ...group, properties: Object.fromEntries(
  Object.entries(group.properties).map(([key, declared]) => [key, { ...declared, tags: undefined }])) }));
const anyRow = (key) => rowsOf(untagged, text).find((each) => each.key === key);

describe('UT-SET-043 — the settings page model', () => {
  it('has a row for every declared setting, in the manifest\'s groups and order, with its text resolved', () => {
    const declared = manifest.contributes.configuration.flatMap((group) => Object.entries(group.properties))
      .filter(([, declared]) => !declared.tags?.includes('advanced')).map(([key]) => key);
    expect(rows.map((each) => `gongjubao.${each.key}`)).toEqual(declared);
    expect(row('reviewMode').group).toBe('Review');
    expect(row('log.dateFormat').group).toBe('Log');
    expect(rows.every((each) => !each.description.startsWith('%') && each.description.length > 0)).toBe(true);
    expect(row('reviewMode').choices.map((choice) => choice.value)).toEqual(['none', 'some', 'all']);
    expect(row('reviewMode').choices[0].label).not.toMatch(/^%/);
  });

  it('leaves out a setting tagged advanced, as the Settings editor does (seven work in settings.json only)', () => {
    expect(manifest.contributes.configuration.some((group) => group.properties['gongjubao.log.initialPageSize']?.tags?.includes('advanced')))
      .toBe(true);
    for (const key of ['repositories.autoDiscover', 'repositories.maxDepth', 'repositories.maxDirectories', 'warnAboutCrlf',
      'warnAboutLargeFilesMb', 'warnAboutBadFileNames', 'log.initialPageSize']) expect(row(key), key).toBeUndefined();
    expect(row('log.showTagNames')).toBeDefined();
  });

  it('titles a setting as VS Code\'s Settings editor does', () => {
    expect(titleOf('log.indexing.maxCommits')).toBe('Log › Indexing: Max Commits');
    expect(titleOf('autoFetch.intervalSeconds')).toBe('Auto Fetch: Interval Seconds');
    expect(titleOf('warnAboutLargeFilesMb')).toBe('Warn About Large Files Mb');
    expect(titleOf('diff.threeWayViewer')).toBe('Diff: Three Way Viewer');
  });

  it('draws a reference to another setting as its title in code, and leaves no Markdown sign in any description', () => {
    expect(spansOf('Off while `#gongjubao.diff.viewer#` is `native`, **not** [here](https://x.y).')).toEqual([
      { kind: 'text', text: 'Off while ' }, { kind: 'code', text: 'Diff: Viewer' }, { kind: 'text', text: ' is ' },
      { kind: 'code', text: 'native' }, { kind: 'text', text: ', ' }, { kind: 'bold', text: 'not' }, { kind: 'text', text: ' here.' }]);
    const all = rowsOf(untagged, text);
    const left = all.filter((each) => spansOf(each.description).some((span) =>
      /#gongjubao\./.test(span.text) || (span.kind !== 'code' && /`|\*\*/.test(span.text)))).map((each) => each.key);
    expect(left).toEqual([]);
    // The control: the check reads descriptions that have such references.
    expect(all.filter((each) => each.description.includes('`#gongjubao.')).length).toBeGreaterThan(3);
  });

  it('has no Markdown in the text of a choice, which VS Code and the page show as it is', () => {
    const marked = rowsOf(untagged, text).flatMap((each) => (each.choices ?? []).filter((choice) => /`|\*\*|#gongjubao\./.test(choice.label)).map((choice) => `${each.key}: ${choice.value}`));
    expect(marked).toEqual([]);
  });

  it('gives each declared type its control', () => {
    const kinds = Object.fromEntries(['diff.everywhere', 'reviewMode', 'log.issuePattern', 'log.initialPageSize', 'warnAboutLargeFilesMb',
      'git.path', 'repositories.exclude', 'log.hiddenColumns', 'externalTools.diff'].map((key) => [key, [anyRow(key).kind, anyRow(key).nullable]]));
    expect(kinds).toEqual({
      'diff.everywhere': ['boolean', false], reviewMode: ['enum', false], 'log.issuePattern': ['string', false],
      'log.initialPageSize': ['number', false], warnAboutLargeFilesMb: ['number', true], 'git.path': ['string', true],
      'repositories.exclude': ['stringList', false], 'log.hiddenColumns': ['enumList', false], 'externalTools.diff': ['json', false],
    });
  });

  it('accepts only a value of the setting\'s own type', () => {
    expect(accepts(row('diff.everywhere'), false)).toBe(true);
    expect(accepts(row('diff.everywhere'), 'false')).toBe(false);
    expect(accepts(row('reviewMode'), 'some')).toBe(true);
    expect(accepts(row('reviewMode'), 'most')).toBe(false);
    expect(accepts(anyRow('log.initialPageSize'), 200)).toBe(true);
    expect(accepts(anyRow('log.initialPageSize'), Number.NaN)).toBe(false);
    expect(accepts(anyRow('log.initialPageSize'), null)).toBe(false);
    expect(accepts(anyRow('warnAboutLargeFilesMb'), null)).toBe(true);
    expect(accepts(row('repositories.exclude'), ['**/vendor/**'])).toBe(true);
    expect(accepts(row('repositories.exclude'), [1])).toBe(false);
    expect(accepts(row('log.hiddenColumns'), ['date', 'hash'])).toBe(true);
    expect(accepts(row('log.hiddenColumns'), ['date', 'date'])).toBe(false);
    expect(accepts(row('log.hiddenColumns'), ['subject'])).toBe(false);
    expect(accepts(row('externalTools.diff'), [])).toBe(false);
  });

  it('refuses a number outside the declared range, as VS Code\'s Settings editor does', () => {
    expect(row('parallelSyncJobs').minimum).toBe(1);
    expect(accepts(row('parallelSyncJobs'), 1)).toBe(true);
    expect(accepts(row('parallelSyncJobs'), 0)).toBe(false);
    expect(accepts(row('parallelSyncJobs'), 16)).toBe(true);
    expect(accepts(row('parallelSyncJobs'), 17)).toBe(false);
    expect(accepts(anyRow('warnAboutLargeFilesMb'), -1)).toBe(false);
    expect(accepts(anyRow('warnAboutLargeFilesMb'), null)).toBe(true);
  });

  it('finds a setting by every word of the query, in its title, id or description', () => {
    const found = rows.filter((each) => matches(each, 'FETCH')).map((each) => each.key);
    expect(found).toContain('autoFetch.intervalSeconds');
    expect(found).toContain('parallelSyncJobs');
    expect(rows.filter((each) => matches(each, 'gongjubao.log.issueUrl')).map((each) => each.key)).toEqual(['log.issueUrl']);
    expect(rows.filter((each) => matches(each, 'graphql'))).toEqual([]);
    expect(rows.every((each) => matches(each, '  '))).toBe(true);
  });

  it('reads a null set in User, which VS Code leaves out of globalValue', () => {
    expect(placeOf(anyRow('warnAboutLargeFilesMb'), { defaultValue: 50, globalLocalValue: null }, 'user', false)).toEqual({
      value: null, modified: true, blocked: null, effective: null, alsoSet: [],
    });
  });

  it('says where the value in effect comes from, per tab', () => {
    // Set in User, overridden by the workspace: User shows its own value, and that the workspace's applies.
    const fetch = anyRow('warnAboutCrlf');
    expect(placeOf(fetch, { defaultValue: false, globalValue: true, workspaceValue: false }, 'user', false)).toEqual({
      value: true, modified: true, blocked: null, effective: { value: false, from: 'workspace' }, alsoSet: ['workspace'],
    });
    expect(placeOf(fetch, { defaultValue: false, globalValue: true, workspaceValue: false }, 'workspace', false)).toEqual({
      value: false, modified: true, blocked: null, effective: null, alsoSet: ['user'],
    });
    // Unset everywhere: the default, nothing else.
    expect(placeOf(fetch, { defaultValue: false }, 'workspace', false)).toEqual({ value: false, modified: false, blocked: null, effective: null, alsoSet: [] });
    // The workspace tab inherits User's value when it sets none.
    expect(placeOf(fetch, { defaultValue: false, globalValue: true }, 'workspace', false).value).toBe(true);
  });

  it('keeps a machine setting out of the workspace, and in a remote window on the Remote tab only', () => {
    const review = row('reviewMode');
    expect(placeOf(review, { defaultValue: 'none', globalValue: 'some' }, 'workspace', false).blocked).toBe('machine');
    // Local window: User holds it.
    expect(placeOf(review, { defaultValue: 'none', globalLocalValue: 'some', globalValue: 'some' }, 'user', false)).toEqual({
      value: 'some', modified: true, blocked: null, effective: null, alsoSet: [],
    });
    // Remote window, set in both: the User tab cannot change it and says the remote's applies; Remote names User's.
    const both = { defaultValue: 'none', globalLocalValue: 'all', globalRemoteValue: 'some', globalValue: 'some' };
    expect(placeOf(review, both, 'user', true)).toEqual({
      value: 'all', modified: true, blocked: 'remote', effective: { value: 'some', from: 'remote' }, alsoSet: ['remote'],
    });
    expect(placeOf(review, both, 'remote', true)).toEqual({
      value: 'some', modified: true, blocked: null, effective: null, alsoSet: ['user'],
    });
    // Remote window, set only in the local User settings: it does not apply, the default does.
    expect(placeOf(review, { defaultValue: 'none', globalLocalValue: 'all', globalValue: 'all' }, 'remote', true).value).toBe('none');
    expect(onTab(review, 'remote')).toBe(true);
    expect(onTab(anyRow('warnAboutCrlf'), 'remote')).toBe(false);
  });

  it('marks what is new and what has a new default since the version recorded, and nothing on an install', () => {
    const before = defaultsOf(rows);
    delete before['history.rangeWarningThreshold'];
    before['parallelSyncJobs'] = 2;
    const marks = marksBetween('0.11.10', before, '0.12.0', rows);
    expect(marks).toEqual({ from: '0.11.10', to: '0.12.0', added: ['history.rangeWarningThreshold'], changed: { parallelSyncJobs: [2, row('parallelSyncJobs').default] } });
    expect(marksBetween('0.11.10', defaultsOf(rows), '0.12.0', rows)).toEqual({ from: '0.11.10', to: '0.12.0', added: [], changed: {} });
    expect(marksBetween('0.11.10', undefined, '0.12.0', rows)).toBeUndefined();
  });
});
