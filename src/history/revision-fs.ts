import * as vscode from 'vscode';
import { encodeRepositoryRoot, decodeRepositoryRoot } from '../core/history/file-history';
import { showFileAtRevisionArgs } from '../core/history/file-history';
import { containedPath } from '../core/git/containment';
import { isCommitHash } from '../core/log/menu';
import type { GitExecutor } from '../git/executor';

/**
 * A repository's files at a revision, read-only: what Show File at Revision opens (REQ-HIS-004).
 *
 * `gongjubao-rev://<base64url of repository root>/<revision>/<path>` — a
 * `FileSystemProvider`, so an editor and its breadcrumbs work on it
 * without knowing that it is not a file on disk.
 *
 * **Read-only is enforced by refusing, not by hoping.** Every mutating method throws
 * `NoPermissions`, which is what makes it structural.
 * A provider that simply omitted `writeFile` would still let VS Code offer Save and then
 * fail in a way that looks like a bug in the editor.
 */
export class RevisionFileSystem implements vscode.FileSystemProvider {
  static readonly scheme = 'gongjubao-rev';

  private readonly changed = new vscode.EventEmitter<vscode.FileChangeEvent[]>();
  readonly onDidChangeFile = this.changed.event;

  /**
   * `known` answers whether this window has the root open (`RepositoryManager.serves`). It waits for the first walk, so
   * an editor that VS Code opens again at its start is not refused.
   *
   * The root is carried in the URI's authority, so without this check any
   * `gongjubao-rev://<base64url>/…` URI — in a Markdown link, a workspace file, another
   * extension's `openTextDocument` — would set the `cwd` for a git command to any
   * directory on the machine, and read any repository on it. The scheme is registered
   * window-wide; it is not a private channel.
   */
  constructor(
    private readonly git: GitExecutor,
    private readonly known: (root: string) => Promise<boolean>,
  ) {}

  /**
   * `<scheme>://<root>/<revision>/<path>` → its three parts.
   *
   * The root is **hex**, and that is not a style choice. A URI authority is
   * case-insensitive — RFC 3986 — and VS Code lower-cases it when it parses one, so a
   * `base64url` root comes back folded and decodes to noise. Every click on a history row
   * then ends in *"Unable to resolve nonexistent file"*: the root decodes to something
   * `known()` has never heard of, and `parse` throws `FileNotFound` on a file that is there.
   *
   * Hex is immune because its alphabet is already lower-case; the round trip survives the
   * folding untouched. It costs about half again the length of base64url, which an authority
   * has room for.
   */
  static uriFor(root: string, revision: string, path = ''): vscode.Uri {
    const key = encodeRepositoryRoot(root);
    return vscode.Uri.parse(`${RevisionFileSystem.scheme}://${key}/${revision}/${path}`);
  }

  private async parse(uri: vscode.Uri): Promise<{ root: string; revision: string; path: string }> {
    const root = decodeRepositoryRoot(uri.authority);
    if (!await this.known(root)) throw vscode.FileSystemError.FileNotFound(uri);

    const [revision = '', ...rest] = uri.path.replace(/^\/+/, '').split('/');
    // The revision reaches a git argument list. `--end-of-options` stops it being read as
    // a flag but not as a revision *expression* — `HEAD@{1}` and `main^{/regex}` are both
    // meaningful — and a URI is the least trustworthy place a revision can arrive from.
    if (!isCommitHash(revision)) throw vscode.FileSystemError.FileNotFound(uri);

    const path = rest.join('/');
    if (path !== '' && containedPath(path) === null) throw vscode.FileSystemError.FileNotFound(uri);
    return { root, revision, path: path === '' ? '' : (containedPath(path) as string) };
  }

  watch(): vscode.Disposable {
    // A revision cannot change. Nothing to watch, and saying so costs nothing.
    return new vscode.Disposable(() => undefined);
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const { root, revision, path } = await this.parse(uri);
    if (path === '') {
      return { type: vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0, permissions: vscode.FilePermission.Readonly };
    }
    // `ls-tree` on the path itself says what it is: `tree` for a directory, `blob` for a
    // file, and nothing at all when it does not exist at that revision.
    const listed = await this.git.text(
      ['ls-tree', '-z', '--end-of-options', revision, '--', path], { cwd: root },
    );
    const entry = listed.split('\0').find(Boolean);
    if (!entry) throw vscode.FileSystemError.FileNotFound(uri);
    const type = entry.includes('\ttree\t') || / tree /.test(entry)
      ? vscode.FileType.Directory
      : vscode.FileType.File;
    return { type, ctime: 0, mtime: 0, size: 0, permissions: vscode.FilePermission.Readonly };
  }

  async readDirectory(uri: vscode.Uri): Promise<[string, vscode.FileType][]> {
    const { root, revision, path } = await this.parse(uri);
    const prefix = path === '' ? '' : `${path}/`;
    const listed = await this.git.text(
      ['ls-tree', '-z', '--end-of-options', revision, '--', prefix === '' ? '.' : prefix],
      { cwd: root },
    );
    const rows: [string, vscode.FileType][] = [];
    for (const entry of listed.split('\0')) {
      if (entry === '') continue;
      // `<mode> SP <type> SP <object> TAB <name>` — the tab is the only safe split, because
      // a name may contain spaces.
      const tab = entry.indexOf('\t');
      if (tab < 0) continue;
      const meta = entry.slice(0, tab).split(' ');
      const name = entry.slice(tab + 1).replace(prefix, '');
      rows.push([name, meta[1] === 'tree' ? vscode.FileType.Directory : vscode.FileType.File]);
    }
    return rows;
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const { root, revision, path } = await this.parse(uri);
    let content = '';
    const result = await this.git.run(showFileAtRevisionArgs(revision, path), {
      cwd: root,
      onStdout: (chunk) => (content += chunk),
    });
    if (result.exitCode !== 0) throw vscode.FileSystemError.FileNotFound(uri);
    return new TextEncoder().encode(content);
  }

  // Every mutation refuses. See the note at the top: refusing is what makes it read-only.
  writeFile(uri: vscode.Uri): void {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  delete(uri: vscode.Uri): void {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  rename(oldUri: vscode.Uri): void {
    throw vscode.FileSystemError.NoPermissions(oldUri);
  }

  createDirectory(uri: vscode.Uri): void {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

}
