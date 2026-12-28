# <img src="docs/design/icons/gongjubao/outline-v1/128.png" width="48" height="48" alt=""> GongJuBao

A toolkit for Git in VS Code. It has a commit graph, one staging page for all repositories, side-by-side diffs, a merge view, interactive rebase, blame and file history. If you want to learn git, turn on the optional review mode: it shows the exact git command for each action before it runs, so you see what each button does.

Documentation: [docs/SETTINGS.md](docs/SETTINGS.md) lists each setting with its default. All settings start with `gongjubao.`.

## What GongJuBao does

GongJuBao adds two places to VS Code: the **Git panel** and the **Commit view** in the
Activity Bar. It works with every git repository in the workspace, nested ones too. It runs the `git` that is
on your computer, and it shows every git command in the Git console.

- **Review mode** ([screenshot](docs/images/review.png)). Shows each git command that changes your work on a
  page before it runs, as the line git reads. You see what each button does in git, and the command runs
  only when you select **Continue**. It is off by default. [Learn more](#review-mode).
- **Log with a commit graph** ([screenshot](docs/images/log.png)). One row for each commit, with lanes,
  branch and tag labels, and the details and files of the selected commit. Filter by text, branch, author,
  date, path or signature. Cherry-pick, revert, reset, create branches and tags from a commit's menu.
- **Commit view** ([screenshot](docs/images/commit.png)). All changes of all repositories in one tree. Stage
  files, blocks or lines. Amend, add a sign-off, commit and push, or roll back a change. A chat model that VS
  Code offers can write the commit message for you.
- **Side-by-side diff** ([screenshot](docs/images/commit.png)). Two columns with the changed blocks linked.
  Arrows between the columns stage, unstage or roll back one block. You can edit the working tree column.
  You can use VS Code's own diff editor instead.
- **Merge view** ([screenshot](docs/images/merge.png)). Yours on the left, theirs on the right,
  the merged result between them. Accept or deny each side of each conflict, then save and stage.
- **Interactive rebase** ([screenshot](docs/images/rebase.png)). Pick, reword, edit, squash, fixup or drop
  each commit, and change their order with the mouse or the keyboard.
- **History rewriting** ([screenshot](docs/images/rewrite.png)). Undo a commit, edit a message, squash, fixup, drop commits, or move selected changes
  to a commit of their own. Each action says why it is not available when it cannot run.
- **Branches** ([screenshot](docs/images/branches.png)). A branches popup from the status bar: check out,
  create, rename, merge, rebase, compare, push and delete. Tags, remotes and worktrees too.
- **Sync** ([screenshot](docs/images/sync.png)). Fetch, pull, push, force push with lease, and Update Project for all repositories at once.
- **Conflicts** ([screenshot](docs/images/conflicts.png)). A list of the conflicted files, accept yours or theirs for a file, and continue, skip or
  abort the merge, rebase, cherry-pick or revert.
- **Stash and patches** ([screenshot](docs/images/stash.png)). Stash all or part of your changes, apply or pop a stash, create and apply patches.
- **Blame** ([screenshot](docs/images/blame.png)). The author and date of each line. Show them in a column
  before each line, in a pane beside the file, or for the cursor line only.
- **File history** ([screenshot](docs/images/history.png)). The history of a file, a folder or the selected
  lines, each revision with its diff. Open the repository as it was at a revision.

In an untrusted workspace, the log, history, diff and blame work (on Windows, nothing is read until you trust the folder). Every command that changes the repository
is off. The same applies to a repository outside the folders of the workspace, until you say that you trust it.

## Screenshots

Dark theme, on a test repository.

### The Log

![The Log: the commit graph and the details of a merge commit](docs/images/log.png)

### The Commit view

![The Commit view and the side-by-side diff](docs/images/commit.png)

### The merge view

![The merge view on a conflict](docs/images/merge.png)

### Interactive rebase

![The interactive rebase editor](docs/images/rebase.png)

### The branches popup

![The branches popup](docs/images/branches.png)

### Blame

![Blame in a column before each line](docs/images/blame.png)

### File history

![The History view of a file](docs/images/history.png)

### History rewriting

![The menu of a commit in the Log, with the actions that rewrite history](docs/images/rewrite.png)

### Sync

![The Push prompt, with one commit ahead of the remote](docs/images/sync.png)

### Conflicts

![The Commit view while a merge waits on a conflicted file](docs/images/conflicts.png)

### Stash

![The Stash Changes prompt](docs/images/stash.png)

### Review mode

![The review page of a commit, before it runs](docs/images/review.png)

Review mode is also a way to learn git. Before a command that changes your work runs, a page shows the
exact command line. It also says what the command does, with a link to the git documentation. Each button in
GongJuBao is one or more git commands, so you see which ones. You can check the command, copy it with
**Copy**, and run it yourself in a terminal later. **Continue** runs exactly the command you read, and
nothing else. **Cancel** runs nothing. For an operation of several steps, the page shows every step.
Turn it on with **Set Review Mode…**: the `gongjubao.reviewMode` setting is `none` (the default), `some`
or `all`.

## Who made GongJuBao

GongJuBao is written entirely by Claude (Anthropic's AI model), directed by the project owner.

Designers are welcome to suggest other logos and designs. Open an issue with your proposal.

## Requirements

- VS Code 1.145.3 or later.
- git 2.25 or later. Some functions need a newer git, and are not available on an older one:
  - `config --show-scope` (git 2.26): the commit message template.
  - `GIT_CONFIG_COUNT` (git 2.31): **Dry Run** in review mode.
  - `git hook run` (git 2.36): on the commit page of review mode, **Resume** runs the commit hooks first.
  - `--update-refs` (git 2.38): the **Auto-update branches** option of the Rebase dialog.
  - `--pathspec-from-file` (git 2.25) and `--ignore-revs-file` (git 2.23) work on every supported git.
- Recommended: a git with the latest security fixes of its line: 2.50.2, 2.51.3, 2.52.1, 2.53.1, 2.54.1, 2.55.1,
  2.56.1 or later. Lines below 2.50 got no security release. Your distribution may have backported the fixes
  under an older number.

On a git without these fixes, GongJuBao shows one warning at start. You can dismiss it for good. It turns nothing off.

GongJuBao works beside VS Code's built-in Git extension. You do not have to turn that extension off.

## Install

The extension starts when the workspace holds a git repository.

### From the Marketplace

By its ID:

```bash
code --install-extension wireless-cable.gongjubao
```

### From a .vsix file

From a `.vsix` file of a GitHub release:

```bash
code --install-extension gongjubao-<version>.vsix
code --install-extension gongjubao-<version>.vsix --force        # replace an existing install
code --install-extension gongjubao-<version>.vsix --profile Work # into a named profile
```

Without the terminal: **Extensions** view → the **…** menu → **Install from VSIX…** → select the file.

### Remote windows (WSL, SSH, Dev Containers)

GongJuBao runs in the remote. Install the companion
extension on your own computer too (`gongjubao-companion-<version>.vsix`, on the same release). It gives
GongJuBao your colour theme, your grammars and your file icon theme. A local window does not need it.

### Dev Container

To install GongJuBao in a container, add this to `devcontainer.json`:

```json
{ "customizations": { "vscode": { "extensions": ["wireless-cable.gongjubao"] } } }
```

## Privacy and network

GongJuBao has no telemetry and collects nothing about you. Apart from `git`, only these three functions use the
network, and each one is off by default or runs only when you start it:

- `gongjubao.log.hostVerification`, off by default, asks GitHub how it verified a commit signature
- **Open Pull Request** asks the API of your git host, only with a token that you set
- **Generate Commit Message** sends the change to the chat model that you select in VS Code

## Developing

To build, run, debug and test the extension, read [DEVELOPING.md](DEVELOPING.md).

To report a bug, propose a feature or send a change, read [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

MIT, for the extension and the companion. See [LICENSE](LICENSE). Each `.vsix` contains
`THIRD-PARTY-NOTICES.txt` with the licences of the third-party code that it bundles.
