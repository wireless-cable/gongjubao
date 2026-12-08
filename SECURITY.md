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

When VS Code opens a folder in Restricted Mode (an untrusted workspace), the extension works in a limited way:

- Read-only views work: the log, the history, the diff and blame.
- Every command that changes the repository is off. It is refused with a message.
- Each git command that the extension runs switches off the programs that the repository configuration can
  name: `core.fsmonitor`, `core.hooksPath` (so no hook runs), `diff.external`, `core.sshCommand`,
  `core.askpass`, `credential.helper`, `uploadpack.packObjectsHook` and the `gpg` programs.
- The programs that file attributes name (filter, diff and text-conversion drivers) are switched off for
  the drivers that the repository configuration lists. If the extension cannot list them, it refuses the read.
- Hooks are never run in an untrusted workspace, also when the setting `runGitHooks` is on.
- The extension starts no external diff or merge tool (the ones in `externalTools`, or the side-by-side view). The comparison opens in VS Code.

If you find a way to make the extension run a program from an untrusted folder, report it as a vulnerability.
The code is in `src/core/git/invocation.ts`.

After you trust a folder, the extension uses the configuration of that folder, as Git does. This is not a
vulnerability.

## Out of scope

A vulnerability in Git, in VS Code, or in a dependency is not ours to fix. Report it to the project that owns
it. Tell us if the extension makes the vulnerability reachable, or if a newer version of the dependency would
fix it for our users.
