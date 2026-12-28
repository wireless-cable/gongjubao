# Security policy

## Supported versions

Only the latest release of GongJuBao gets security fixes. Update to the latest release before you report a
problem, if you can.

## Report a vulnerability

1. Open the [Security tab](https://github.com/wireless-cable/gongjubao/security) of the repository.
2. Select **Report a vulnerability**. (Direct link: [new report](https://github.com/wireless-cable/gongjubao/security/advisories/new).)
3. Describe the problem, the version of the extension, and the steps to cause it.

Do not open a public issue for a vulnerability. Do not put a token, a password or a private path in a
report. Remove them first.

GitHub is the only contact channel. There is no e-mail address for reports.

## What to expect

- We read each report and answer it.
- We tell you if we accept the report as a vulnerability. A fix or an explanation follows.
- When a fix is released, the advisory names the fixed version. We credit you if you want it.

## Scope

In scope:

- The extension (`gongjubao`) and the companion that is shipped with it.
- A repository that makes the extension run a program that the user did not start. Examples are a
  repository hook, a clean or smudge filter, `core.fsmonitor`, an external diff program or a program that is
  named in the repository configuration.
- A leak of a token or of other secrets, for example into a log, the clipboard or a command line that is shown.

### Untrusted folders

GongJuBao treats a repository as untrusted in these cases:

- VS Code opens the folder in Restricted Mode (an untrusted workspace).
- The folder of the repository is outside the folders of the workspace, also above them.
- The `.git` of the folder leads to a git directory in another place, and nothing there says that it was made for this
  folder. This does not apply when that place is in a folder that you trust.
- One of these is a link to another place: `HEAD`, `index`, `config`, `packed-refs`, `refs`, `refs/heads`,
  `reftable`, `objects` or `logs`.

In the last three cases, you can trust the repository in GongJuBao. The question names each other place that the
repository uses. A yes is for the folder and everything in it. When the `.git` or a link leads to other places,
the yes holds only for exactly the places that the question named. GongJuBao remembers the answer. A linked worktree has
the trust of the repository that holds its git directory. While git does not say where a repository is, and there is
no earlier answer, GongJuBao does not change it. It shows the message of git.

In an untrusted repository, the extension works in a limited way:

- Read-only views work: the log, the history, the diff and blame. On Windows they do not work, see below.
- Every command that changes the repository is off. It is refused with a message. An action that changes a setting of
  an untrusted workspace is refused too.
- Each git command that the extension runs switches off the programs that the repository configuration can
  name: `core.fsmonitor`, `core.hooksPath` (so no hook runs), `diff.external`, `core.sshCommand`,
  `core.askpass`, `credential.helper`, `uploadpack.packObjectsHook`, `core.alternateRefsCommand` and the `gpg` programs.
- The programs that file attributes name (filter, diff, merge and text-conversion drivers) and the hooks in the
  configuration (`hook.<name>.command`) are switched off. The extension lists them before each read. If it cannot
  list them, or cannot switch off one of them, it refuses the read. A message says so. Examples are a driver with a
  name that is not UTF-8, a configuration with more than 16 KiB of such names, and a configuration that includes the
  input of git.
- The extension uses no read that writes a file. One exception is a fault in git before 2.34: it stops with an abort
  on a commit with an SSH signature. Where the system keeps core files, that leaves one in the folder.
- The extension writes only its own files outside the repository (such as the index of the log, the list of
  repositories and temporary files) and a file that you choose in a save dialog (Create Patch, Save Patch).
- Hooks are never run, also when the setting `runGitHooks` is on.
- The extension starts no external diff or merge tool (the ones in `externalTools`, or the side-by-side view). The
  comparison opens in VS Code.

**Windows.** Git can open paths on other computers that a repository names. Thus git does not run in a repository that
you do not trust, and nothing of it is shown. The extension does not open such a path before you trust the folder. A
message says so and offers to trust the folder.

**Dry run.** A dry run of the review mode runs in a trusted folder. It switches off the same programs, also for the
commands that read its result. It does not start when GongJuBao cannot do this, and it stops when a step switches on a program
that is not in the list.

**Submodules.** When you create or change a worktree, a submodule can have an address that only the commit names. The
page shows this address and asks before git clones it.

**Changes while a window is open.** GongJuBao looks again at once when the `.git` file or link of a folder is
overwritten. It sees a change inside a `.git` directory, for example to its `commondir` file, at the next search for
repositories.

If you find a way to make the extension run a program from an untrusted folder, report it as a vulnerability.
The code is in `src/core/git/invocation.ts` and `src/repository/folder-trust.ts`.

After you trust a folder, the extension uses the configuration of that folder, as Git does. This is not a
vulnerability.

## Out of scope

A vulnerability in Git, in VS Code, or in a dependency is not ours to fix. Report it to the project that owns
it. Tell us if the extension makes the vulnerability reachable, or if a newer version of the dependency would
fix it for our users.
