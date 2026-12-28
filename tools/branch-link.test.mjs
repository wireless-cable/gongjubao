/**
 * A branch on its remote and its pull request, and the activity bar's count of changes:
 * the pure half — UT-EDT-058, UT-CMT-100.
 *
 * @covers REQ-EDT-058, REQ-CMT-100
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  branchUrl, newPullRequestUrl, remoteBranchOf, upstreamArgs, parseUpstream, remoteUrlsInConfig, linkableUpstream,
} from '../src/core/history/branch-link.ts';
import { remoteLocation } from '../src/core/history/remote-url.ts';
import { changeCount } from '../src/core/changes/from-status.ts';

const HOSTS = { 'https://git.example.com/': 'bitbucketServer', 'https://git.example.org/': 'gitea' };
const at = (remote) => remoteLocation(remote, HOSTS);
const GITHUB = at('git@github.com:o/r.git');
const GITLAB = at('https://gitlab.com/g/sub/r.git');
const BITBUCKET = at('git@bitbucket.org:ws/r.git');
const SERVER = at('ssh://git@git.example.com:7999/proj/repo.git');
const AZURE = at('https://dev.azure.com/org/Proj/_git/Repo');
const GITEA = at('https://git.example.org/o/r.git');
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

describe('UT-EDT-058 — a branch on its remote, and its pull request', () => {
  it('links a branch on every host, each segment of the name escaped', () => {
    expect(branchUrl(GITHUB, 'feat/a b')).toBe('https://github.com/o/r/tree/feat/a%20b');
    expect(branchUrl(GITLAB, 'feat/x')).toBe('https://gitlab.com/g/sub/r/-/tree/feat/x');
    expect(branchUrl(BITBUCKET, 'feat/x')).toBe('https://bitbucket.org/ws/r/branch/feat/x');
    expect(branchUrl(SERVER, 'feat/x')).toBe('https://git.example.com/projects/PROJ/repos/repo/browse?at=refs%2Fheads%2Ffeat%2Fx');
    expect(branchUrl(AZURE, 'feat/x')).toBe('https://dev.azure.com/org/Proj/_git/Repo?version=GBfeat%2Fx');
    expect(branchUrl(GITEA, 'feat/x')).toBe('https://git.example.org/o/r/src/branch/feat/x');
  });

  it('links the page that creates a pull request from the branch, against the default branch where the host needs it', () => {
    expect(newPullRequestUrl(GITHUB, 'feat/x', 'main')).toBe('https://github.com/o/r/compare/main...feat/x?expand=1');
    expect(newPullRequestUrl(GITHUB, 'feat/x', null)).toBe('https://github.com/o/r/compare/feat/x?expand=1');
    expect(newPullRequestUrl(GITLAB, 'feat/x', 'main')).toBe('https://gitlab.com/g/sub/r/-/merge_requests/new?merge_request%5Bsource_branch%5D=feat%2Fx');
    expect(newPullRequestUrl(BITBUCKET, 'feat/x', 'main')).toBe('https://bitbucket.org/ws/r/pull-requests/new?source=feat%2Fx');
    expect(newPullRequestUrl(SERVER, 'feat/x', 'main')).toBe('https://git.example.com/projects/PROJ/repos/repo/pull-requests?create&sourceBranch=refs%2Fheads%2Ffeat%2Fx');
    expect(newPullRequestUrl(AZURE, 'feat/x', 'main')).toBe('https://dev.azure.com/org/Proj/_git/Repo/pullrequestcreate?sourceRef=feat%2Fx');
    expect(newPullRequestUrl(GITEA, 'feat/x', 'main')).toBe('https://git.example.org/o/r/compare/main...feat/x');
  });

  it('finds the remote and the branch: a remote-tracking ref by its longest remote name, a local branch by its upstream', () => {
    expect(remoteBranchOf('origin/feat/x', ['origin', 'up'])).toEqual({ remote: 'origin', branch: 'feat/x' });
    expect(remoteBranchOf('team/a/feat', ['team', 'team/a'])).toEqual({ remote: 'team/a', branch: 'feat' });
    expect(remoteBranchOf('gone/feat', ['origin'])).toBeNull();
    expect(upstreamArgs('feat/x')).toEqual(['for-each-ref', '--format=%(upstream:remotename)%00%(upstream:remoteref)', '--end-of-options', 'refs/heads/feat/x']);
    expect(parseUpstream('origin\0refs/heads/feat/y\n')).toEqual({ remote: 'origin', branch: 'feat/y' });
    expect(parseUpstream('\0\n')).toBeNull();
    expect(parseUpstream('')).toBeNull();
  });

  it('reads remote URLs from a config file, and says whether a row\'s upstream is on a host it knows', () => {
    const config = '[core]\n\tbare = false\n[remote "origin"]\n\turl = git@github.com:o/r.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n[remote "own"]\n\turl = https://example.invalid/x.git\n';
    expect(remoteUrlsInConfig(config)).toEqual({ origin: 'git@github.com:o/r.git', own: 'https://example.invalid/x.git' });
    const urls = remoteUrlsInConfig(config);
    expect(linkableUpstream('origin/feat', urls, undefined)).toBe(true);
    expect(linkableUpstream('own/feat', urls, undefined)).toBe(false);
    expect(linkableUpstream(null, urls, undefined)).toBe(false);
  });

  it('reads an address with a very long run of spaces in it one time, and cuts the spaces around it', () => {
    const inside = `a${' '.repeat(200_000)}b`;
    // A submodule's section can hold such a line too, so the control is a remote after it.
    const config = `[submodule "x"]\n\turl = ${inside}\n[remote "o"]\n\turl = ${inside}  \n[remote "crlf"]\r\n\tURL =  "https://e.invalid/r"  \r\n[remote "none"]\n\turl =\n`;
    const urls = remoteUrlsInConfig(config);
    expect(Object.keys(urls)).toEqual(['o', 'crlf', 'none']);
    expect(urls.o === inside).toBe(true);
    expect(urls.crlf).toBe('https://e.invalid/r');
    expect(urls.none).toBe('');
  });

  it('puts both items on Repositories rows whose upstream is linkable and on Log branch chips with a known host', () => {
    const commands = manifest.contributes.commands.map((each) => each.command);
    expect(commands).toEqual(expect.arrayContaining(['gongjubao.openBranchOnRemote', 'gongjubao.openPullRequestForBranch']));
    for (const command of ['gongjubao.openBranchOnRemote', 'gongjubao.openPullRequestForBranch']) {
      const item = manifest.contributes.menus['view/item/context'].find((each) => each.command === command);
      expect(item?.when).toBe('view == gongjubao.repositories && viewItem =~ /:linkable(:|$)/');
      const chips = manifest.contributes.menus['webview/context'].filter((each) => each.command === command).map((each) => each.when);
      expect(chips).toEqual([
        'webviewSection == logRef && logRefKind =~ /^(head|localBranch)$/ && gongjubao.remoteLinkable',
        'webviewSection == logRef && logRefKind =~ /^(remoteBranch)$/ && gongjubao.remoteLinkable',
      ]);
    }
  });
});

describe('UT-CMT-100 — the activity bar counts changes as Source Control does', () => {
  const entry = (staged, unstaged, conflict) => ({ path: 'f', staged, unstaged, ...(conflict ? { conflict } : {}) });
  it('counts a staged and an unstaged side once each, a conflict once, an untracked file once, never an ignored one', () => {
    expect(changeCount([
      { entries: [entry('modified', 'unmodified'), entry('modified', 'modified'), entry('unmodified', 'untracked')] },
      { entries: [entry('unmerged', 'unmerged', 'UU'), entry('unmodified', 'ignored'), entry('added', 'deleted')] },
    ])).toBe(1 + 2 + 1 + 1 + 0 + 2);
    expect(changeCount([])).toBe(0);
  });

  it('declares a view in the activity bar container for the count', () => {
    const views = manifest.contributes.views['gongjubao-commit'];
    expect(views.find((view) => view.id === 'gongjubao.changeCount')).toMatchObject({ when: 'false' });
  });
});
