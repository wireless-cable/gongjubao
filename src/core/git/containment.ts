/**
 * Whether a path stays inside a repository (security sweep, 34 packages).
 *
 * Every command this extension registers can be invoked by anything in the window — another
 * extension, a keybinding, a `command:` URI inside a rendered Markdown preview — with
 * arguments of the caller's choosing. A command that joins one of those arguments to a
 * repository root and then *writes* there is a way to write a file anywhere on the disk.
 *
 * Measured, with `/home/user/repo` as the root:
 *
 *   src/a.ts             -> /home/user/repo/src/a.ts
 *   ../../../etc/passwd  -> /etc/passwd
 *   a/../../b            -> /home/user/b
 *
 * `REQ-HIS-021`'s Get Version was the live case: it reads a file's content at a revision
 * and writes it over the working-tree copy, and its `path` argument went unchecked. The
 * confirmation names the path, so a user *might* have noticed — but a guard that depends
 * on somebody reading a modal carefully is not a guard.
 *
 * Pure, so it can be tested exhaustively without a filesystem. It normalises rather than
 * consulting the disk deliberately: the question is what the path *means*, not what
 * happens to exist, and a check that resolves symlinks would answer a different question
 * and be racy besides.
 */

/**
 * The repository's own directory, in every spelling a filesystem may match: the name itself in
 * any case, and NTFS's short name for it. A write there plants a hook (measured: `.git/hooks/pre-commit` written through `fs`, run by the next commit).
 */
const GIT_DIRECTORY = /^(\.git|git~1)$/i;

/** Normalise separators and collapse `.` and `..`, without touching the filesystem. */
function normalise(input: string): string[] {
  const parts = input.replace(/\\/g, '/').split('/');
  const stack: string[] = [];
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      // A `..` that would climb past the start is kept, so it cannot be silently absorbed
      // into something that looks contained.
      if (stack.length === 0 || stack[stack.length - 1] === '..') stack.push('..');
      else stack.pop();
      continue;
    }
    stack.push(part);
  }
  return stack;
}

/**
 * Whether `relative` names something inside the repository.
 *
 * Rejects an absolute path, a Windows drive letter, a UNC path, anything that climbs out
 * with `..`, and anything under `.git`, which git itself refuses to check out. An empty path
 * is rejected too: it names the repository root itself, which is never a file to write.
 */
export function isInsideRepository(relative: string): boolean {
  if (relative.trim() === '') return false;
  const path = relative.replace(/\\/g, '/');
  if (path.startsWith('/')) return false;
  if (/^[A-Za-z]:/.test(path)) return false;
  if (path.startsWith('//')) return false;
  // A NUL cannot appear in a path git reports and is a classic truncation trick.
  if (path.includes('\u0000')) return false;

  const parts = normalise(path);
  return parts.length > 0 && !parts.some((part) => part === '..' || GIT_DIRECTORY.test(part));
}

/** The normalised form, for joining once the path is known to be contained. */
export function containedPath(relative: string): string | null {
  return isInsideRepository(relative) ? normalise(relative).join('/') : null;
}

/**
 * Whether a URL may be handed to the platform to open.
 *
 * `openExternal` will follow whatever scheme it is given. A remote-host URL template is
 * user configuration, and a template of `javascript:…` or `file:…` turns "open this file
 * on the remote" into something else entirely. Only the two schemes a web permalink can
 * legitimately use are allowed.
 */
export function isSafeExternalUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

/**
 * A `mailto:` for a commit author, or `null` when the address is not one.
 *
 * The address comes from a **commit**, so in a repository somebody else wrote it is
 * attacker-controlled. Measured: `git -c user.email='a@b%0D%0ABcc:victim@x' commit` is
 * accepted without complaint and `%ae` returns it verbatim. Interpolated into a `mailto:`
 * and clicked, a mail client may read `%0D%0A` as a line break and honour the header that
 * follows.
 *
 * So this refuses rather than encodes. Percent-encoding would make the odd cases *work*,
 * quietly, which is not an improvement on a link the user did not mean to follow — and the
 * shape below accepts every address a person actually has. Where it says no, the caller
 * shows the name as plain text: the same rule REQ-EDT-051 applies to an unknown host, for
 * the same reason.
 */
const PLAIN_ADDRESS = /^[^\s@%,;:<>"'\\()[\]]+@[^\s@%,;:<>"'\\()[\]]+\.[A-Za-z0-9-]+$/;

export function mailtoHref(email: string): string | null {
  const address = email.trim();
  if (address.length > 254 || !PLAIN_ADDRESS.test(address)) return null;
  return `mailto:${address}`;
}
