/**
 * Path containment and external-URL safety — UT-GIT-022.
 *
 * Added by the security sweep at 34 packages, which found two live vectors: `Get Version`
 * writing to `${root}/${path}` with an unchecked `path`, and the revision filesystem
 * taking its `cwd` from a URI authority anything in the window could construct.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, symlinkSync, writeFileSync, realpathSync, rmSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  isInsideRepository, containedPath, isSafeExternalUrl, mailtoHref,
} from '../src/core/git/containment.ts';
import { containedOnDisk, followsLink } from '../src/git/working-tree.ts';
import { ignoreFileBase } from '../src/core/ignore/pattern.ts';

/** @covers REQ-GIT-022 */
describe('UT-GIT-022 — a path from a command argument stays inside the repository', () => {
  it('accepts ordinary repository-relative paths', () => {
    expect(isInsideRepository('src/a.ts')).toBe(true);
    expect(isInsideRepository('a.ts')).toBe(true);
    expect(isInsideRepository('deep/nested/dir/file.txt')).toBe(true);
    expect(isInsideRepository('a/./b')).toBe(true);
    expect(isInsideRepository('dir/sub/../file.ts')).toBe(true);
  });

  it('refuses every way out', () => {
    // Measured against `/home/user/repo`: `../../../etc/passwd` resolves to `/etc/passwd`
    // and `a/../../b` to `/home/user/b`.
    expect(isInsideRepository('../../../etc/passwd')).toBe(false);
    expect(isInsideRepository('a/../../b')).toBe(false);
    expect(isInsideRepository('..')).toBe(false);
    expect(isInsideRepository('/etc/shadow')).toBe(false);
    expect(isInsideRepository('C:/Windows/System32')).toBe(false);
    expect(isInsideRepository('//server/share')).toBe(false);
    // Backslashes are separators too, so the same escape must not work spelled that way.
    expect(isInsideRepository('..\\..\\etc\\passwd')).toBe(false);
    // A NUL is a classic truncation trick and never appears in a path git reports.
    expect(isInsideRepository('a.ts\u0000/../../etc')).toBe(false);
  });

  it('refuses the empty path, which names the root itself', () => {
    expect(isInsideRepository('')).toBe(false);
    expect(isInsideRepository('   ')).toBe(false);
    expect(isInsideRepository('.')).toBe(false);
  });

  it('returns the normalised path, or null', () => {
    expect(containedPath('dir/sub/../file.ts')).toBe('dir/file.ts');
    expect(containedPath('./a.ts')).toBe('a.ts');
    expect(containedPath('../escape')).toBeNull();
  });

  it('does not let a climb be absorbed into something that looks contained', () => {
    // `a/../../b` must not normalise to `b`. Popping past the start has to leave the `..`
    // visible, or the guard would pass exactly the input it exists to reject.
    expect(containedPath('a/../../b')).toBeNull();
    expect(containedPath('a/b/../../../c')).toBeNull();
  });
});

/** @covers REQ-GIT-022 */
describe('UT-GIT-022 — the repository\'s own directory is never a place to write', () => {
  it('refuses a path under .git, in any spelling a filesystem matches', () => {
    // `git mktree` accepts a `.git` entry and `fetch` accepts the commit, so
    // a history can offer `.git/hooks/pre-commit` to Get Version. Written through `fs`, the
    // next commit ran it — measured. git's own checkout refuses the name; so does this.
    expect(isInsideRepository('.git/hooks/pre-commit')).toBe(false);
    expect(isInsideRepository('.GIT/config')).toBe(false);
    expect(isInsideRepository('sub/.git/HEAD')).toBe(false);
    expect(isInsideRepository('GIT~1/config')).toBe(false);
    expect(containedPath('a/../.git/x')).toBeNull();
  });

  it('still accepts a name that merely contains it', () => {
    expect(isInsideRepository('.gitignore')).toBe(true);
    expect(isInsideRepository('.github/workflows/ci.yml')).toBe(true);
    expect(isInsideRepository('src/git/executor.ts')).toBe(true);
  });
});

/** @covers REQ-GIT-022 */
describe('UT-GIT-022 — a write lands where the path says, not where a symlink takes it', () => {
  let scratch, root, outside;
  beforeAll(() => {
    scratch = mkdtempSync(join(tmpdir(), 'gongjubao-containment-'));
    root = join(scratch, 'repo');
    outside = join(scratch, 'outside');
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, '.git', 'hooks'), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(root, 'src', 'a.ts'), '');
    // What a checked-out commit can hold: a link out of the repository, and one into .git.
    symlinkSync(outside, join(root, 'lnk'));
    symlinkSync(join(root, '.git'), join(root, 'g'));
    symlinkSync(join(root, 'src'), join(root, 'alias'));
  });
  afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  it('the fixture really leaves: the control', () => {
    expect(realpathSync(join(root, 'lnk')).startsWith(realpathSync(root))).toBe(false);
  });

  it('accepts an ordinary file, present or not yet', () => {
    expect(containedOnDisk(root, 'src/a.ts')).toBe(join(root, 'src/a.ts'));
    expect(containedOnDisk(root, 'src/new.ts')).toBe(join(root, 'src/new.ts'));
    // A link that stays inside is fine, and the path handed back is the one the user sees.
    expect(containedOnDisk(root, 'alias/a.ts')).toBe(join(root, 'alias/a.ts'));
  });

  it('refuses a path that a symlink carries out of the repository or into .git', () => {
    // Contained by name — `isInsideRepository` says yes — and outside on disk. This is the
    // write Get Version made: the file appeared in `outside/`.
    expect(isInsideRepository('lnk/evil.txt')).toBe(true);
    expect(containedOnDisk(root, 'lnk/evil.txt')).toBeNull();
    expect(containedOnDisk(root, 'lnk/deeper/evil.txt')).toBeNull();
    expect(containedOnDisk(root, 'g/hooks/pre-commit')).toBeNull();
  });

  // With a plain fs write, Add to .gitignore and Hide would follow a tracked `.gitignore` that is a link to
  // `~/.bashrc` and append the pattern there.
  it('says a write would follow a link: the file is one, or its folder leaves the base', () => {
    symlinkSync(join(outside, 'target'), join(root, 'linked-ignore'));
    expect(followsLink(root, join(root, 'linked-ignore'))).toBe(true);
    expect(followsLink(root, join(root, 'lnk', '.gitignore'))).toBe(true);
    // The control: an ordinary file, present or not, and one in a folder linked inside the base.
    expect(followsLink(root, join(root, 'src', 'a.ts'))).toBe(false);
    expect(followsLink(root, join(root, 'src', '.gitignore'))).toBe(false);
    expect(followsLink(root, join(root, 'alias', '.gitignore'))).toBe(false);
    // A folder that does not exist yet is made inside the base.
    expect(followsLink(root, join(root, '.git', 'info', 'exclude'))).toBe(false);
  });

  it('checks .git/info/exclude against the git directory, which lies outside a submodule', () => {
    // A submodule's git directory is `<super>/.git/modules/<name>`, outside its work tree, with no link anywhere.
    const gitDir = join(scratch, 'super', '.git', 'modules', 'sub');
    mkdirSync(join(gitDir, 'info'), { recursive: true });
    const exclude = join(gitDir, 'info', 'exclude');
    // The control: against the work tree the same file looks like a write through a link.
    expect(followsLink(root, exclude)).toBe(true);
    expect(ignoreFileBase('exclude', root, gitDir)).toBe(gitDir);
    expect(followsLink(ignoreFileBase('exclude', root, gitDir), exclude)).toBe(false);
    expect(ignoreFileBase('gitignore', root, gitDir)).toBe(root);
  });

  it('refuses what the pure check refuses, and a parent that does not exist', () => {
    expect(containedOnDisk(root, '../x')).toBeNull();
    expect(containedOnDisk(root, '')).toBeNull();
    expect(containedOnDisk(root, 'missing/dir/file.ts')).toBeNull();
    expect(containedOnDisk(resolve(scratch, 'nowhere'), 'a.ts')).toBeNull();
  });
});

/** @covers REQ-GIT-022 */
describe('UT-GIT-022 — the merge view builds its path the way Get Version had to', () => {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const read = (path) => readFileSync(join(ROOT, path), 'utf8');

  it('confines the path it writes to, rather than trusting the slice it was handed', () => {
    // The sweep at 34 packages found `Get Version` writing to `${root}/${path}` with an
    // unchecked path. The merge view, written two phases later, does the same join — and
    // `writeFileSync(join(repository.root, this.path), ...)` is the same expression.
    const source = read('src/conflicts/merge-editor.ts');
    expect(source).toContain('containedPath');
  });

  it('asks which repository owns the file rather than deriving it', () => {
    // REQ-GIT-031. `fsPath.startsWith(root)` says a file in `/w/repo-notes` belongs to
    // `/w/repo`, and the `slice(root.length + 1)` that follows then yields `otes/...` — a
    // path inside the wrong repository that looks relative. `locate` is the one answer.
    const command = read('src/extension.ts');
    const from = command.indexOf("registerCommand('gongjubao.openMergeEditor'");
    // Bounded at the next registration, or the window swallows a neighbour's code and the
    // assertion below stops being about this command at all.
    const registration = command.slice(from, command.indexOf('registerCommand(', from + 20));
    // Comment lines dropped, because this one *names* the derivation it replaced and an
    // assertion that reads prose is an assertion about prose.
    const code = registration.split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    expect(code).toContain('manager.locate(target)');
    expect(code).not.toMatch(/startsWith\(/);
  });
});

/** @covers REQ-EDT-051 */
describe('UT-EDT-051 — only a web link may be opened externally', () => {
  it('allows http and https', () => {
    expect(isSafeExternalUrl('https://github.com/o/r/blob/abc/a.ts#L1')).toBe(true);
    expect(isSafeExternalUrl('http://internal.example/x')).toBe(true);
  });

  it('refuses the schemes a URL template could smuggle in', () => {
    // `openExternal` follows whatever scheme it is handed, and the template is user
    // configuration — so a template is not a place to accept these.
    expect(isSafeExternalUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalUrl('file:///etc/passwd')).toBe(false);
    expect(isSafeExternalUrl('vscode://ms-vscode.node-debug/launch')).toBe(false);
    expect(isSafeExternalUrl('data:text/html,<script>')).toBe(false);
    expect(isSafeExternalUrl('not a url')).toBe(false);
    expect(isSafeExternalUrl('')).toBe(false);
  });
});

/**
 * @covers REQ-ARC-041
 *
 * The sweep at 36 packages found three commands that write **without going through git**,
 * so `GitExecutor`'s own trust gate — which refuses `intent: 'mutate'` — never saw them:
 * the external merge tool, which is handed the working-tree file as its output; Get
 * Version, which overwrites a file with its content at a revision; and Add to .gitignore.
 * All three ran in an untrusted workspace, against a manifest promising that "every
 * mutating command is disabled".
 */
describe('UT-ARC-041 — writers that bypass git are still gated on trust', () => {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const read = (path) => readFileSync(join(ROOT, path), 'utf8');

  it('states the rule once, where a fourth writer can find it', () => {
    const operations = read('src/git/operations.ts');
    expect(operations).toContain('export function refuseWhenUntrusted');
    expect(operations).toContain('vscode.workspace.isTrusted');
    // It must return true to *stop* the caller, so a caller that forgets to branch on it
    // fails open rather than closed — checked below at each site.
    expect(operations).toMatch(/if \(vscode\.workspace\.isTrusted\) return false;/);
  });

  /**
   * The writers that do **not** touch a working tree, each with the reason it is exempt.
   *
   * This list is the exemption, not the rule: the rule below finds every writer in `src/`
   * and requires the gate on each one that is not named here. A hard-coded list of the
   * writers found so far misses the next one: a new writer is then neither on the list nor
   * gated, and the test that exists to catch exactly that stays green. An allow-list maintained beside the thing it
   * guards will eventually disagree with it; this one fails closed when they do.
   */
  const NOT_A_WORKING_TREE = new Map([
    ['src/log/indexer.ts', 'the commit index, under a storage URI the extension owns'],
    ['src/log/index-file.ts', 'the commit index file the indexer names, under the same'],
    ['src/repository/registry-store.ts', 'the repository registry, under the same'],
    ['src/sequencer/sequencer.ts', 'the rebase scratch directory, under the same'],
    ['src/sequencer/helper.ts', 'a separate process git spawns, during a rebase already gated as a mutation'],
    ['src/history/revision-fs.ts', 'a read-only FileSystemProvider whose writeFile throws'],
    ['src/stash/operations.ts', 'a patch file at a path the user named in a save dialog'],
    ['src/review/sandbox.ts', 'the dry-run sandbox, under the global storage URI; createSandbox refuses an untrusted workspace (sandboxRefusal)'],
    ['src/log/signature-trust.ts', 'the allowed-signers copy and the private GPG keyring of REQ-LOG-137, under the global storage URI'],
    ['src/review/commit-hooks.ts', 'a commit\'s message in git\'s own COMMIT_EDITMSG and the hook wrappers in a temporary folder; only while the review page is shown, which needs a trusted workspace (GitExecutor.reviewing)'],
  ]);

  /**
   * Every spelling of "this file writes a file" that does not go through git.
   *
   * The last four were added because the first three stopped being enough, and how that was
   * found is the argument for keeping the list wide. `src/log/indexer.ts` switched from
   * `workspace.fs.writeFile` to a `node:fs` file handle written in chunks — for
   * REQ-PERF-008 — and **left the scanner's sight entirely**: `handle.write(...)` matches
   * none of `writeFileSync(`, `fs.writeFile(` or `writeFile(`. Nothing about that change
   * was suspicious, and had the file been a working-tree writer rather than an exempt one,
   * the trust gate would have stopped being asserted on it silently.
   *
   * `.write(` cannot be matched on its own — sockets, streams and webview channels all have
   * one — so the handle form is matched as an import of `node:fs` *plus* a write call. That
   * is narrower than the truth and deliberately so: a false positive here is a file that
   * must be gated or listed, which is cheap, and the count control below is what catches
   * the pattern going blind again.
   */
  const WRITES = [
    /writeFileSync\(/,
    /fs\.writeFile\(/,
    /writeFile\(/,
    /appendFileSync\(|appendFile\(/,
    /createWriteStream\(/,
    /truncate\(|ftruncate\(/,
  ];

  /** Every file in `src/` that writes a file without going through git. */
  const writers = () => {
    const found = [];
    const walk = (directory) => {
      for (const entry of readdirSync(join(ROOT, directory), { withFileTypes: true })) {
        const path = `${directory}/${entry.name}`;
        if (entry.isDirectory()) { walk(path); continue; }
        if (!entry.name.endsWith('.ts')) continue;
        const source = read(path);
        const handle = /from 'node:fs(\/promises)?'/.test(source) && /\.write\(/.test(source);
        if (handle || WRITES.some((pattern) => pattern.test(source))) found.push(path);
      }
    };
    walk('src');
    return found;
  };

  it('finds the writers rather than being told them', () => {
    // The control for the rule below: a search that matched nothing would pass it silently.
    const found = writers();
    expect(found).toContain('src/conflicts/merge-editor.ts');
    expect(found).toContain('src/diff/external-tools.ts');
    // The one that went missing when `writeFile(` stopped being how it writes. It is on the
    // exemption list, so nothing about the *rule* failed — only the search, which is why the
    // count below is asserted and not just the two names above.
    expect(found).toContain('src/log/indexer.ts');
    expect(found.length).toBeGreaterThanOrEqual(NOT_A_WORKING_TREE.size + 4);
  });

  it('sees a file-handle write, which is what it stopped seeing', () => {
    // The control for the widening: `writers()` finding `indexer.ts` proves nothing unless
    // the *old* pattern would have missed it. Both directions, on the real file.
    const source = read('src/log/indexer.ts');
    expect(/writeFileSync\(|fs\.writeFile\(|writeFile\(/.test(source), 'the old pattern').toBe(false);
    expect(writers()).toContain('src/log/indexer.ts');
  });

  it('gates every writer that bypasses git, and knows why the rest are exempt', () => {
    for (const path of writers()) {
      if (NOT_A_WORKING_TREE.has(path)) continue;
      const source = read(path);
      // Branched on, not merely called: `refuseWhenUntrusted(x);` on its own line would
      // show the warning and carry straight on to the write.
      expect(source, `${path} writes a file without asking about trust`)
        .toMatch(/if \(refuseWhenUntrusted\([^)]*\)\) return/);
    }
  });

  it('leaves the writers that do not touch the working tree alone', () => {
    // Gating these would disable the log and the commit message in a workspace the
    // requirement says read-only surfaces must keep working in.
    for (const path of NOT_A_WORKING_TREE.keys()) {
      expect(read(path), `${path} is exempt but asks about trust`).not.toContain('refuseWhenUntrusted');
    }
  });

  it('names the action it refuses, so the warning says what was refused', () => {
    for (const [path, action] of [
      ['src/diff/external-tools.ts', 'external'],
      ['src/history/view.ts', 'Get Version'],
      ['src/ignore/ignore-file.ts', 'Add to .gitignore'],
      ['src/conflicts/merge-editor.ts', 'Saving a merge'],
      // It writes under the git directory, which an untrusted
      // repository's `.git` file can point anywhere; committing is refused there anyway.
      ['src/commit/message-editor.ts', 'Editing the commit message'],
    ]) {
      expect(read(path)).toContain(action);
    }
  });

  it('declares the posture the guard keeps', () => {
    const manifest = JSON.parse(read('package.json'));
    expect(manifest.capabilities.untrustedWorkspaces.supported).toBe('limited');
  });
});

/** @covers REQ-LOG-107 */
describe('UT-LOG-107 — an author link is built only from an address that is one', () => {
  it('links an ordinary address', () => {
    expect(mailtoHref('alice@example.com')).toBe('mailto:alice@example.com');
    expect(mailtoHref('  alice.anderson+git@sub.example.co.uk  ')).toBe('mailto:alice.anderson+git@sub.example.co.uk');
  });

  it('refuses an address carrying an encoded line break', () => {
    // Measured: `git -c user.email='a@b%0D%0ABcc:victim@x' commit` is accepted without
    // complaint and `%ae` returns it verbatim. In a repository somebody else wrote, the
    // author address is attacker-controlled; a mail client may read `%0D%0A` as a line
    // break and honour the header after it.
    expect(mailtoHref('a@b%0D%0ABcc:victim@x')).toBeNull();
    expect(mailtoHref('a@b%0d%0aSubject:hi')).toBeNull();
  });

  it('refuses the other shapes a mailto should not carry', () => {
    for (const bad of [
      'a@b,c@d', 'a@b;c@d', 'two words@example.com', 'no-at-sign', 'a@b',
      '<a@b.com>', 'a@b.com?body=x', '', '   ', `${'a'.repeat(300)}@example.com`,
    ]) {
      expect(mailtoHref(bad)).toBeNull();
    }
  });

  it('never emits a percent sequence, because it refuses rather than encodes', () => {
    // Percent-encoding would make the odd cases *work*, quietly — which is not an
    // improvement on a link the user did not mean to follow. So no output ever carries an
    // escape: either the address was already plain, or there is no link.
    //
    // The first version of this assertion was `expect(mailtoHref(bad)).not.toContain(…)`,
    // which is vacuous — the function returns null for a bad address, and `null` contains
    // nothing at all. It passed by asserting on the wrong value.
    const emitted = ['alice@example.com', 'a+b@c.co.uk', 'a@b%0D%0ABcc:x@y', 'x y@z.com']
      .map(mailtoHref)
      .filter((href) => href !== null);
    expect(emitted).toEqual(['mailto:alice@example.com', 'mailto:a+b@c.co.uk']);
    for (const href of emitted) expect(href).not.toMatch(/%[0-9a-fA-F]{2}/);
  });
});

/**
 * @covers REQ-ARC-030
 *
 * The sweep at 48 packages. Three panels embed a JSON payload inside their own `<script>`
 * element, and two of them built it with a bare `JSON.stringify` — which escapes nothing
 * HTML reads, so repository content containing `</script>` ends the element early.
 */
describe('UT-ARC-030 — a payload cannot close the script element it sits in', () => {
  const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
  const read = (path) => readFileSync(join(ROOT, path), 'utf8');

  const panels = () => {
    const found = [];
    const walk = (directory) => {
      for (const entry of readdirSync(join(ROOT, directory), { withFileTypes: true })) {
        const path = `${directory}/${entry.name}`;
        if (entry.isDirectory()) walk(path);
        // A page's bundle element is written by `inlineScript` (csp.ts, which also defines scriptPayload
        // and so is the one file allowed its JSON.stringify).
        else if (entry.name.endsWith('.ts') && path !== 'src/core/log/csp.ts'
          && /<script nonce=|inlineScript\(/.test(read(path))) found.push(path);
      }
    };
    walk('src');
    return found;
  };

  it('finds every panel that writes a script element', () => {
    // The control: a search that matched nothing would pass the rule below in silence.
    expect(panels()).toEqual(expect.arrayContaining([
      'src/conflicts/merge-editor.ts', 'src/rewrite/rebase-editor.ts',
      'src/diff/three-way.ts', 'src/log/view.ts',
    ]));
  });

  it('builds each payload with scriptPayload, never with a bare stringify', () => {
    for (const path of panels()) {
      const source = read(path);
      expect(source, `${path} embeds an unescaped payload`).not.toMatch(/JSON\.stringify\(/);
    }
  });
});
