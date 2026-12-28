/**
 * UT-EDT-057 — the pull request a commit came from.
 *
 * @covers REQ-EDT-057
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  pullRequestUrl, pullRequestNumber, validNumber, defaultBranchRef, messageArgs, ancestryArgs,
  mergeThatBrought, offlineNumber, parseCommit, tokenOrigin, tokenKey, apiRequest, parseApiAnswer,
} from '../src/core/history/pull-request.ts';
import { remoteLocation, parseRemote, unknownHostMessage } from '../src/core/history/remote-url.ts';
import { render } from './render.mjs';

const SHA = '0123456789abcdef0123456789abcdef01234567';
const HOSTS = { 'https://git.example.com/': 'bitbucketServer', 'https://git.example.org/': 'gitea', 'http://plain.example.net/': 'gitlab' };
const at = (remote) => {
  const location = remoteLocation(remote, HOSTS);
  expect(location).not.toBeNull();
  return location;
};
const GITHUB = at('git@github.com:o/r.git');
const GITLAB = at('https://gitlab.com/g/sub/r.git');
const BITBUCKET = at('git@bitbucket.org:ws/r.git');
const SERVER = at('ssh://git@git.example.com:7999/proj/repo.git');
const PERSONAL = at('https://git.example.com/scm/~jdoe/repo.git');
const AZURE = at('https://dev.azure.com/org/Proj/_git/Repo');
const GITEA = at('https://git.example.org/o/r.git');

/** @covers REQ-EDT-057 */
describe('UT-EDT-057 — the pull request a commit came from', () => {
  it('links a pull request on every host', () => {
    expect(pullRequestUrl(GITHUB, 12)).toBe('https://github.com/o/r/pull/12');
    expect(pullRequestUrl(GITLAB, 12)).toBe('https://gitlab.com/g/sub/r/-/merge_requests/12');
    expect(pullRequestUrl(BITBUCKET, 12)).toBe('https://bitbucket.org/ws/r/pull-requests/12');
    expect(pullRequestUrl(SERVER, 12)).toBe('https://git.example.com/projects/PROJ/repos/repo/pull-requests/12');
    expect(pullRequestUrl(PERSONAL, 12)).toBe('https://git.example.com/users/jdoe/repos/repo/pull-requests/12');
    expect(pullRequestUrl(AZURE, 12)).toBe('https://dev.azure.com/org/Proj/_git/Repo/pullrequest/12');
    expect(pullRequestUrl(GITEA, 12)).toBe('https://git.example.org/o/r/pulls/12');
    // `parseRemote` escapes an scp path's segments; they are not escaped twice.
    expect(pullRequestUrl(at('git@github.com:o r/x#y.git'), 12)).toBe('https://github.com/o%20r/x%23y/pull/12');
    expect(pullRequestUrl(at('https://git.example.com/scm/sp%20c/r%23d.git'), 12)).toBe('https://git.example.com/projects/SP%20C/repos/r%23d/pull-requests/12');
  });

  it("reads each host's own message forms", () => {
    expect(pullRequestNumber(GITHUB, 'Merge pull request #12 from o/feature\n\nTitle')).toBe(12);
    expect(pullRequestNumber(GITHUB, 'Add the thing (#12)\n\n* a commit')).toBe(12);
    expect(pullRequestNumber(GITEA, "Merge pull request 'Add (it)' (#12) from feature into main")).toBe(12);
    expect(pullRequestNumber(GITEA, 'Add the thing (#12)')).toBe(12);
    expect(pullRequestNumber(GITLAB, "Merge branch 'f' into 'main'\n\nTitle\n\nSee merge request g/sub/r!12")).toBe(12);
    expect(pullRequestNumber(BITBUCKET, 'Merged in feature/x (pull request #12)\n\nTitle')).toBe(12);
    expect(pullRequestNumber(SERVER, 'Merge pull request #12 in PROJ/repo from feature/x to master')).toBe(12);
    expect(pullRequestNumber(SERVER, 'Pull request #12: Title\n\nMerge in PROJ/repo from feature/x to master')).toBe(12);
    expect(pullRequestNumber(AZURE, 'Merged PR 12: Title')).toBe(12);
  });

  it("accepts only the detected host's forms, on the subject", () => {
    // The control is the case above: each of these is another host's form, or the right form in the wrong place.
    expect(pullRequestNumber(GITLAB, 'Merge pull request #12 from o/feature')).toBeNull();
    expect(pullRequestNumber(SERVER, 'Merge pull request #12 from o/feature')).toBeNull();
    expect(pullRequestNumber(SERVER, 'Add the thing (#12)')).toBeNull();
    expect(pullRequestNumber(AZURE, 'Merged in feature/x (pull request #12)')).toBeNull();
    expect(pullRequestNumber(GITHUB, 'Merged PR 12: Title')).toBeNull();
    expect(pullRequestNumber(GITHUB, 'Fix\n\nsee (#12)')).toBeNull();
    expect(pullRequestNumber(GITHUB, 'Fix #12 in the parser')).toBeNull();
    // GitLab's line names the project: an upstream's merge request, seen from a fork, is not this one's.
    expect(pullRequestNumber(GITLAB, 'Merge\n\nSee merge request upstream/r!12')).toBeNull();
    expect(pullRequestNumber(GITHUB, 'Add (#0)')).toBeNull();
    expect(pullRequestNumber(GITHUB, 'Add (#99999999999999999999)')).toBeNull();
  });

  it('asks git with every operand behind --end-of-options', () => {
    expect(ancestryArgs(SHA, 'b'.repeat(40))).toEqual(['rev-list', '--ancestry-path', '--parents', '--end-of-options', `${SHA}..${'b'.repeat(40)}`]);
    expect(defaultBranchRef('origin')).toBe('refs/remotes/origin/HEAD');
  });

  // `git rev-list --ancestry-path --parents <commit>..main` on a real repository (git 2.56.0, the same on 2.25.0), each
  // hash replaced by its commit's subject. main: base, direct, M12 merging feature's f1 and f2, M13 merging feature's
  // back (a merge of main into feature) and f3, M14 merging outer's o1, nested (which merges inner's i1) and o2, ff1
  // fast-forwarded, after.
  const ANSWERS = {
    f1: 'after ff1|ff1 M14|M14 M13 o2|M13 M12 f3|o2 nested|M12 direct f2|f3 back|nested o1 i1|f2 f1|back f2 M12|o1 M13|i1 o1',
    direct: 'after ff1|ff1 M14|M14 M13 o2|M13 M12 f3|o2 nested|M12 direct f2|f3 back|nested o1 i1|back f2 M12|o1 M13|i1 o1',
    back: 'after ff1|ff1 M14|M14 M13 o2|M13 M12 f3|o2 nested|f3 back|nested o1 i1|o1 M13|i1 o1',
    i1: 'after ff1|ff1 M14|M14 M13 o2|o2 nested|nested o1 i1',
    M12: 'after ff1|ff1 M14|M14 M13 o2|M13 M12 f3|o2 nested|f3 back|nested o1 i1|back f2 M12|o1 M13|i1 o1',
    ff1: 'after ff1',
    unmerged: '',
  };
  const brought = (commit) => mergeThatBrought(commit, 'after', ANSWERS[commit].split('|').join('\n'));

  it('finds the merge that brought a commit into the default branch', () => {
    expect(brought('f1')).toBe('m12');
    // Criss-cross: merged into main by #12's merge commit, main merged back into feature, then #13.
    expect(brought('back')).toBe('m13');
    // A branch merged into the merged branch: the merge on the default branch's own line.
    expect(brought('i1')).toBe('m14');
  });

  it('finds no merge for a commit on the default branch line, or one not merged', () => {
    // A direct commit, whose later merges brought other commits; a fast-forward; and the tip, or a commit not in it.
    expect(brought('direct')).toBeNull();
    expect(brought('ff1')).toBeNull();
    expect(brought('unmerged')).toBeNull();
    // The merge commit itself is on the line: its own message is read instead (the caller does that first).
    expect(brought('M12')).toBeNull();
  });

  it('keeps a token per https origin and refuses http', () => {
    expect(tokenOrigin(SERVER)).toBe('https://git.example.com');
    expect(tokenOrigin({ host: 'bitbucketServer', origin: 'https://git.example.com:8443/bitbucket', project: 'P/r' })).toBe('https://git.example.com:8443');
    expect(tokenOrigin(at('http://plain.example.net/g/r.git'))).toBeNull();
    expect(tokenKey('https://git.example.com')).toBe('gongjubao.pullRequestToken:https://git.example.com');
  });

  it('asks only the API on the token\'s own origin, with the token in a header', () => {
    const server = apiRequest(SERVER, SHA, 'secret');
    expect(server).toEqual({
      url: `https://git.example.com/rest/api/1.0/projects/PROJ/repos/repo/commits/${SHA}/pull-requests`,
      headers: { accept: 'application/json', authorization: 'Bearer secret' },
    });
    expect(apiRequest(PERSONAL, SHA, 't')?.url).toBe(`https://git.example.com/rest/api/1.0/projects/~jdoe/repos/repo/commits/${SHA}/pull-requests`);
    expect(apiRequest({ host: 'bitbucketServer', origin: 'https://git.example.com/bitbucket', project: 'scm/p/r' }, SHA, 't')?.url)
      .toBe(`https://git.example.com/bitbucket/rest/api/1.0/projects/P/repos/r/commits/${SHA}/pull-requests`);
    expect(apiRequest(GITLAB, SHA, 't')?.url).toBe(`https://gitlab.com/api/v4/projects/g%2Fsub%2Fr/repository/commits/${SHA}/merge_requests`);
    expect(apiRequest(GITEA, SHA, 't')).toEqual({
      url: `https://git.example.org/api/v1/repos/o/r/commits/${SHA}/pull`,
      headers: { accept: 'application/json', authorization: 'token t' },
    });
    for (const request of [server, apiRequest(GITLAB, SHA, 'secret'), apiRequest(GITEA, SHA, 'secret')]) {
      expect(request.url).not.toContain('secret');
    }
    // Hosts whose API is on another origin, http, and anything but a full hash.
    expect(apiRequest(GITHUB, SHA, 't')).toBeNull();
    expect(apiRequest(BITBUCKET, SHA, 't')).toBeNull();
    expect(apiRequest(AZURE, SHA, 't')).toBeNull();
    expect(apiRequest(at('http://plain.example.net/g/r.git'), SHA, 't')).toBeNull();
    expect(apiRequest(SERVER, 'HEAD', 't')).toBeNull();
    // Escaped segments stay escaped once; a dot segment, which would move the request to another endpoint, is refused.
    expect(apiRequest(at('git@gitlab.com:g/s p/r.git'), SHA, 't')?.url).toBe(`https://gitlab.com/api/v4/projects/g%2Fs%20p%2Fr/repository/commits/${SHA}/merge_requests`);
    expect(apiRequest({ host: 'bitbucketServer', origin: 'https://git.example.com', project: '../../x' }, SHA, 't')).toBeNull();
    expect(apiRequest({ host: 'gitea', origin: 'https://git.example.org', project: 'o/..' }, SHA, 't')).toBeNull();
    expect(apiRequest(SERVER, `${SHA}/../x`, 't')).toBeNull();
  });

  it('keeps only valid numbers from an answer, and opens nothing it names', () => {
    expect(parseApiAnswer('bitbucketServer', {
      values: [
        { id: 12, title: 'One', links: { self: [{ href: 'https://evil.example/x' }] } },
        { id: 12, title: 'Twice' }, { id: '13', title: 7 }, { id: -1 }, { id: 1.5 }, { id: 'javascript:x' }, null,
      ],
      isLastPage: true,
    })).toEqual([{ number: 12, title: 'One' }, { number: 13, title: '' }]);
    expect(parseApiAnswer('gitlab', [{ iid: 4, title: 'MR', web_url: 'https://evil.example' }, { id: 5 }])).toEqual([{ number: 4, title: 'MR' }]);
    expect(parseApiAnswer('gitea', { number: 9, title: 'x'.repeat(500) })).toEqual([{ number: 9, title: `${'x'.repeat(199)}…` }]);
    for (const body of [null, 'text', 42, {}, { values: 'no' }]) {
      expect(parseApiAnswer('bitbucketServer', body)).toEqual([]);
      expect(parseApiAnswer('gitlab', body)).toEqual([]);
    }
    expect(validNumber('12')).toBe(12);
    expect(validNumber('1e3')).toBeNull();
  });

  it('never logs the token or puts it in a message or a URL', () => {
    // The vscode side: no console call and no message mentions the token, and the request goes without redirects.
    const source = readFileSync(new URL('../src/history/pull-request.ts', import.meta.url), 'utf8');
    expect(source).not.toContain('console.');
    // The token is `secret` once read and `entered` as typed: neither reaches a message, a URL or a title.
    const uses = source.split('\n').filter((each) => /\b(?:secret|entered)\b(?! storage)/.test(each) && !/^\s*(?:\/\/|\*)/.test(each));
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) expect(line).not.toMatch(/l10n\.t\(|show\w+Message|\burl\b|title/);
    expect(source).toContain("redirect: 'error'");
    expect(source).toContain('password: true');
  });
});

/** @covers REQ-EDT-057 */
describe('UT-EDT-057 — Open Pull Request is in the Log, the History and blame, next to Open on Remote', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const menu = (name, command) => manifest.contributes.menus[name].filter((entry) => entry.command === command);

  it('declares the commands, and the palette offers them only with a remote', () => {
    const declared = manifest.contributes.commands.map((each) => each.command);
    for (const command of ['gongjubao.openPullRequest', 'gongjubao.setPullRequestToken', 'gongjubao.clearPullRequestToken']) {
      expect(declared).toContain(command);
      expect(menu('commandPalette', command)).toEqual([{ command, when: 'gongjubao.hasRepository && gongjubao.hasRemote' }]);
    }
  });

  it('puts Open Pull Request on a Log commit, a History row and a blamed line', async () => {
    const { COMMIT_MENU } = await import('../src/core/log/commit-menu.ts');
    const { HISTORY_MENU, HISTORY_NATIVE_MENU, historyMenuInvocation } = await import('../src/core/history/protocol.ts');
    expect(COMMIT_MENU.find((item) => item.id === 'gongjubao.openPullRequest'))
      .toMatchObject({ group: 'Open', selection: 'one', needsRemote: true });
    expect(HISTORY_MENU.some((item) => item.id === 'gongjubao.openPullRequest')).toBe(true);
    expect(HISTORY_NATIVE_MENU.find((item) => item.command === 'gongjubao.openPullRequest')?.group).toBe('8_remote');
    // The History hands the row's file too, which names the repository.
    expect(historyMenuInvocation('gongjubao.openPullRequest', SHA, 'a.txt', 'file:///r/a.txt'))
      .toEqual({ command: 'gongjubao.openPullRequest', args: [SHA, 'file:///r/a.txt'] });
    const contexts = menu('webview/context', 'gongjubao.openPullRequest').map((entry) => entry.when);
    expect(contexts).toEqual(['webviewSection == logCommit && logSelection == 1 && gongjubao.hasRemote', 'webviewSection == historyRow && gongjubao.hasRemote']);
    expect(menu('editor/lineNumber/context', 'gongjubao.openPullRequest')[0]?.when).toContain('gongjubao.blameVisible');
    // The blame hover's link hands the line's commit and its file.
    const { annotationActionLinks } = await import('../src/core/blame/blame.ts');
    const link = annotationActionLinks(SHA, 'file:///r/a.txt', 3).find((each) => each.id === 'gongjubao.openPullRequest');
    expect(decodeURIComponent(link.href.split('?')[1])).toBe(JSON.stringify([SHA, 'file:///r/a.txt']));
  });
});

/** @covers REQ-EDT-057, REQ-EDT-051 */
describe('UT-EDT-057 — remote URLs and host answers as untrusted input', () => {
  const HOSTS_BB = { 'https://bb.corp': 'bitbucketServer' };

  it('an scp remote whose host is not a plain hostname has no location', () => {
    // The control: a plain scp host is read, in any case, and keeps its origin.
    expect(parseRemote('git@GitLab.com:a/b.git')).toMatchObject({ hostname: 'gitlab.com', origin: 'https://gitlab.com', path: 'a/b' });
    for (const remote of [
      'x@evil.example#.gitlab.com:a/b', 'x@evil.example?.gitlab.com:a/b', 'evil.example\\x.gitlab.com:a/b',
      'a@b@x.gitlab.com:p/q', 'evil.example%2Fx.gitlab.com:a/b', 'git@evil.example#.github.com:a/b',
    ]) {
      expect(parseRemote(remote), remote).toBeNull();
      expect(remoteLocation(remote, HOSTS)).toBeNull();
    }
    // The token request cannot be steered to a chosen path on a configured server.
    for (const remote of ['x@bb.corp\\jenkins\\x.gitlab.com:a/b', 'x@bb.corp#.gitlab.com:a/b']) {
      expect(remoteLocation(remote, HOSTS_BB), remote).toBeNull();
    }
  });

  it('an escaped dot segment gets no API request', () => {
    expect(apiRequest(at('https://gitlab.com/a/b.git'), SHA, 't')).not.toBeNull();
    for (const remote of ['https://gitlab.com/%2e%2e.git', 'https://gitlab.com/a/%2e%2e.git', 'https://gitlab.com/a/%2E.git', 'git@gitlab.com:a/%2e%2e']) {
      const location = remoteLocation(remote, HOSTS);
      if (location) expect(apiRequest(location, SHA, 't'), remote).toBeNull();
    }
    expect(apiRequest({ host: 'gitea', origin: 'https://git.example.org', project: 'a/%2e%2e' }, SHA, 't')).toBeNull();
    expect(apiRequest({ host: 'bitbucketServer', origin: 'https://bb.corp', project: 'scm/%2E%2E/%2e' }, SHA, 't')).toBeNull();
  });

  it('an API title reaches the quick pick without icons, controls or bidirectional marks', () => {
    const [found] = parseApiAnswer('gitlab', [{ iid: 1, title: '$(warning) Fix\u202e\u0007 it\nnow' }]);
    expect(found.title).not.toContain('$(');
    expect(found.title).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    expect(found.title).toContain('Fix');
  });

  it('the unknown-host warning does not show a remote URL\'s credentials', () => {
    const shown = render(unknownHostMessage('https://user:s3cret@git.unknown.example/o/r.git'));
    expect(shown).toContain('git.unknown.example/o/r.git');
    expect(shown).not.toContain('s3cret');
    expect(shown).not.toContain('user:');
    expect(render(unknownHostMessage('user:s3cret@git.unknown.example:o/r.git'))).not.toContain('s3cret');
    // The control: a remote without credentials is shown as it is.
    expect(render(unknownHostMessage('git@git.unknown.example:o/r.git'))).toContain('git@git.unknown.example:o/r.git');
  });
});

/** @covers REQ-EDT-057 */
describe('UT-EDT-057 — the merge and the object a pull request is read from', () => {
  const commit = (message, parents = 1) => ({ parents: Array.from({ length: parents }, (_, i) => String(i).repeat(40)), message });

  it('the merge that brought a commit comes before the commit\'s own squash form or copied subject', () => {
    // An issue reference in the subject, the commit merged by #20: the pull request is #20, not #99.
    expect(offlineNumber(GITHUB, commit('Fix crash (#99)'), 'Merge pull request #20 from o/fix')).toBe(20);
    // A copied merge subject on a commit that is no merge, merged by #24.
    expect(offlineNumber(GITHUB, commit('Merge pull request #23 from o/old'), 'Merge pull request #24 from o/new')).toBe(24);
    // A merge that brought it, with no pull request form: nothing, rather than its own (#N) suffix.
    expect(offlineNumber(GITHUB, commit('Fix crash (#99)'), "Merge branch 'fix'")).toBeNull();
  });

  it('a merge commit\'s own merge form comes first, and a squash form counts when no merge brought it', () => {
    // The merge itself (11), and an inner merge brought in by the outer one (15, not 16).
    expect(offlineNumber(GITHUB, commit('Merge pull request #11 from o/a', 2), null)).toBe(11);
    expect(offlineNumber(GITHUB, commit('Merge pull request #15 from o/inner', 2), 'Merge pull request #16 from o/outer')).toBe(15);
    // A merge without a pull request form falls to the merge that brought it.
    expect(offlineNumber(GITHUB, commit('Merge branch main into x', 2), 'Merge pull request #16 from o/outer')).toBe(16);
    // A squash merge on the default branch's own line: no merge brought it, its subject names it.
    expect(offlineNumber(GITHUB, commit('Add the thing (#12)'), null)).toBe(12);
    expect(offlineNumber(SERVER, commit('Pull request #7: Title'), null)).toBe(7);
  });

  it('reads parents and message from one git answer', () => {
    expect(messageArgs(SHA)).toEqual(['log', '-1', '--format=%P%x00%B', '--end-of-options', SHA]);
    expect(parseCommit(`${'a'.repeat(40)} ${'b'.repeat(40)}\0Merge pull request #1 from o/x\n\nbody\n`))
      .toEqual({ parents: ['a'.repeat(40), 'b'.repeat(40)], message: 'Merge pull request #1 from o/x\n\nbody\n' });
    expect(parseCommit('\0root commit\n')).toEqual({ parents: [], message: 'root commit\n' });
    // No commit out of another form: an empty message would read as a root commit's.
    for (const other of ['', 'text\0m', `${'a'.repeat(40)}\nm`, 'a\0b\0c']) expect(parseCommit(other)).toBeNull();
  });

  it('GitLab\'s own line is the last "See merge request" line', () => {
    const body = "Merge branch 'f' into 'main'\n\nFixes what g/sub/r!3 broke.\nSee merge request g/sub/r!3\n\nSee merge request g/sub/r!12\n";
    expect(pullRequestNumber(GITLAB, body)).toBe(12);
    expect(pullRequestNumber(GITLAB, 'x\n\nSee merge request g/sub/r!3\nSee merge request upstream/r!9')).toBeNull();
  });

  it('opens a pull request for a full object id only', () => {
    const source = readFileSync(new URL('../src/history/pull-request.ts', import.meta.url), 'utf8');
    expect(source).toMatch(/remoteCommitHash\(hash\)/);
    expect(source).not.toMatch(/isCommitHash/);
  });
});
