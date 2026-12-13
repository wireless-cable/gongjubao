## Repositories and the Git engine

**Requirements:** REQ-GIT-001, REQ-GIT-002, REQ-GIT-003, REQ-GIT-004, REQ-GIT-005, REQ-GIT-006, REQ-GIT-007, REQ-GIT-057, REQ-GIT-010, REQ-GIT-011, REQ-GIT-012, REQ-GIT-013, REQ-GIT-014, REQ-GIT-020, REQ-GIT-021, REQ-GIT-022, REQ-GIT-023, REQ-GIT-024, REQ-GIT-025, REQ-GIT-030, REQ-GIT-031, REQ-GIT-032, REQ-GIT-033, REQ-GIT-034, REQ-GIT-035, REQ-GIT-036, REQ-GIT-037, REQ-GIT-038, REQ-GIT-039, REQ-GIT-040, REQ-GIT-050, REQ-GIT-051, REQ-GIT-052, REQ-GIT-053, REQ-GIT-054, REQ-GIT-055, REQ-GIT-056, REQ-GIT-060, REQ-GIT-061, REQ-GIT-062, REQ-GIT-070, REQ-GIT-080, REQ-GIT-081, REQ-GIT-082, REQ-GIT-083, REQ-GIT-084, REQ-GIT-085, REQ-GIT-086, REQ-GIT-087

**Tests:** UT-GIT-001, UT-GIT-050, IT-GIT-053, UT-GIT-051, IT-GIT-051, UT-GIT-052, IT-GIT-052, UT-GIT-054, IT-GIT-054, IT-ARC-022, UT-GIT-002, UT-GIT-003, UT-GIT-005, IT-GIT-005, IT-GIT-006, UT-GIT-010, UT-GIT-011, UT-GIT-012, UT-GIT-013, UT-GIT-014, UT-GIT-086, UT-GIT-087, UT-GIT-020, UT-GIT-021, UT-GIT-022, UT-GIT-023, UT-GIT-024, UT-GIT-030, UT-GIT-031, UT-GIT-037, UT-GIT-039, UT-PERF-008, UT-ARC-041, UT-ARC-043, IT-GIT-001, IT-GIT-003, IT-GIT-011, IT-GIT-014, IT-GIT-086, IT-GIT-030, IT-GIT-031, IT-GIT-037, IT-PERF-004, IT-PERF-005, IT-PERF-013, IT-TST-020, IT-TST-055, UT-GIT-032, IT-GIT-032, IT-GIT-040, UT-GIT-040, IT-GIT-041, IT-GIT-042, IT-GIT-043, E2E-GIT-042

This is the layer every other feature stands on. It finds the Git working trees in the workspace, keeps one state object per repository (HEAD, upstream, in-progress operation, working-tree status, worktree list), refreshes that state when files change, and runs every `git` process through one executor with a fixed, safe environment. Most of it has no UI of its own. What you see of it is the **Repositories** view in the Git tool window, the status bar branch, and the other views repainting after a change.

### Discovery

On activation, and again whenever a `.git` entry is created or deleted anywhere in a workspace folder (debounced by 300 ms), the extension walks each workspace folder looking for a `.git` entry. Nothing needs a reload: `git init sub/` in a terminal makes `sub` appear, and deleting `sub/.git` removes it. A repository that disappears has its in-flight git work aborted and its watchers disposed.

| Rule | What the walk does |
|---|---|
| Nested repositories | Keeps walking inside a repository it found. A repository inside another one's working tree is an ordinary peer, whether or not it is a submodule or listed in `.gitmodules`. Its changes are its own rows; the host shows at most one row for it, the gitlink, when the host tracks it as one and its recorded commit or content changed — with the submodule icon and `submodule (new commits, modified content, untracked content)` as git words them (REQ-GIT-032). Until 2026-10-09 that row was dropped once the nested repository was discovered, so a submodule bump could not be committed from the tree. |
| A repository above the folder | Asks each workspace folder for the working tree that contains it (`git rev-parse --show-toplevel`) and registers it without asking, even when its root is above the workspace. It is asked only when no repository sits at the folder itself, and a repository that ignores the folder (`git check-ignore`) is not registered: it does not cover those files. It answers for the folder's own workspace path; a file under the folder keeps its workspace path (`x.ts`, staged as `a/b/c/d/x.ts`), and a change above the folder is listed by its path relative to the folder (`../../../../README.md`) and staged and committed like any other. With several workspace folders inside one such repository, the first folder's offset is used and changes above it are not listed. A root that is the home directory or a filesystem root is never registered automatically (the Stash lure): the output channel names it once, and **Add Repository…** adds it by hand. |
| A git that does not answer | A repository's `git status` and each step of the Log's work chain stop after 30 s. The repository row and the Log's header say "git status did not answer in 30 s", naming `core.fsmonitor` and the file that sets it when it is set; a Log page that fails says "the Log could not load: …" instead of staying busy. The next refresh retries and clears the message. |
| `.git` forms | A `.git` directory, a `.git` file holding `gitdir:` (worktrees, submodules), and a `.git` that is a symbolic link to either. Linked worktrees are first-class repositories. |
| Never entered | `.git` directories, directories whose name starts with `.` (reported as `hidden`), and directory symbolic links (reported as `symlink`, because they can loop). |
| Exclusions | `gongjubao.repositories.exclude` globs (default `**/node_modules/**`) together with the registry's own `exclude` list (in `repositories.json`), each glob once. |
| Bounds | `gongjubao.repositories.maxDepth` (default 6) and `gongjubao.repositories.maxDirectories` (default 200 000). |
| Opt-out | `gongjubao.repositories.autoDiscover` set to false skips a folder. |
| Pacing | The walk hands the extension host's thread back after about 10 ms of work, so a 97 000-directory tree does not freeze the window. |

Everything the walk passes over is written to the extension's log output with its reason: `excluded`, `symlink`, `unreadable`, `unresolved` (a `.git` that resolves to nothing), `hidden`, `depth`, `ceiling`. The line is a warning only when something could have hidden a repository (a symlink, an unreadable directory, an unresolved `.git`, or a bound that stopped the walk); otherwise it is debug level. The log lists at most 50 skipped paths and says how many more there are.

#### When the walk hits the directory ceiling

If the walk stops at `maxDirectories`, a warning message offers **Raise the Limit** or **Show the Log**. It names how many directories were visited and what it would write: the ceiling doubled, written to the **workspace folder's** settings (it creates `.vscode/settings.json` if there is none). Accepting rescans immediately. The offer is made at most once per workspace folder per session, whichever button is pressed, and never for a depth cut, because a bigger directory budget cannot find repositories that are deeper than `maxDepth`.

```mermaid
flowchart TD
  A["Activation, or a .git created or deleted"] --> B["For each workspace folder with autoDiscover on"]
  B --> C["Walk directories, yielding to the host every 10 ms"]
  C --> D{"Found a .git entry?"}
  D -->|"yes"| E["Resolve directory, gitdir pointer or symlink"]
  D -->|"no"| F["Skip hidden, symlinked and excluded directories"]
  E --> F
  F --> G{"Depth or ceiling reached?"}
  G -->|"ceiling"| H["Offer to raise maxDirectories once per session"]
  G -->|"no"| I["Merge into the registry"]
  H --> I
  I --> J["Resolve repositories added by hand directly"]
  J --> K["Drop disabled ones, refresh the rest, publish if changed"]
```

### Registry, Add Repository, Remove Repository

The repositories in use are recorded in a workspace-local registry, `repositories.json` in the extension's workspace storage (never inside the repository, never XML). Each entry has a path, an origin (`discovered` or `manual`) and an enabled flag. A hand-edited or corrupt file does not stop activation; it reads as empty. A repository you disabled stays disabled when discovery finds it again, an entry you added by hand is kept even when discovery cannot see it, and a discovered entry that has vanished is dropped. The registry file also has an `exclude` list of globs; it is applied to discovery together with the `gongjubao.repositories.exclude` setting. The file is always JSON: there is no registry-format setting.

| Action | Palette title | What it does |
|---|---|---|
| Add a repository discovery missed | **Add Repository…** (needs an open folder) | Opens a folder dialog titled "Select a repository discovery did not find". The folder must be on the local filesystem and have a readable `.git`, otherwise a warning is shown and nothing is recorded. It is resolved directly, so it works for paths the walk never reaches: inside a dot-directory, beyond the ceiling, behind a symlink. Adding a path that is already known re-enables it instead of duplicating it. |
| Take a repository out | **Remove Repository from Workspace** | Disables the entry (it is not deleted, or the next walk would rediscover it). Run from the palette without a row it only warns "Select a repository in the Repositories view to remove." Add Repository… on the same folder brings it back. |

A disabled repository is not shown, not watched and gets no git process spawned against it.

### Repositories view

The view lists one row per enabled repository, sorted by label, with the current branch (or short hash and "(detached)", or the unborn branch name), ahead/behind arrows and a change count. A repository mid-operation gets a warning icon and its tooltip names the operation and the actions valid for it. Labels use the last path segment and lengthen only as far as needed to tell two repositories apart.

| Action | Palette title | What it does |
|---|---|---|
| Narrow the list | **Filter by Repository…** (only with more than one repository) | Quick pick of "All repositories" or one repository. Narrows the Log and Changes too, as selecting that repository's row does (IT-TW-004). |
| Search | **Search Repositories** | Input box; case-insensitive substring of the repository label; an empty answer shows all. Also in the view title bar's `…` menu, with **Add Repository…**: the bar keeps only Update Project, Fetch, Pull, Push and Branches (DESIGN.md I37). |

### Unshallow

A shallow clone (`.git/shallow` exists) and a repository with no commits or a detached HEAD never throw. A repository with no commits shows in the Log, when no filter is set, the empty state *No commits yet. The first commit will create &lt;branch&gt;.* with no Reset button (see Log and commit graph; IT-GIT-006). A shallow clone is flagged in four places:

| Where | What it shows |
|---|---|
| Log view header | The description reads *Shallow clone: earlier history is absent* while any repository the Log shows is shallow. It is set on every reload and on every repository change, and cleared otherwise. |
| Blame status-bar item (`gongjubao.blameShallow`) | While the active editor's file is annotated and its repository is shallow, a warning-coloured item on the left shows the same text. Its tooltip is the full sentence (*Annotations might be inaccurate…*, the blame wording), and clicking it runs **Unshallow Repository**. It hides when the annotations go, the editor changes to something else, or the repository stops being shallow. |
| Repositories tooltip | *Shallow clone — history is incomplete.* |
| Output channel | At activation, one warning line per shallow repository with the log wording (*History might be inaccurate…*). This was the only surface until 2026-10-08. |

The two new surfaces are persistent and non-modal, as REQ-GIT-005 asks (IT-GIT-005).

**Unshallow Repository** appears in the palette only while some repository is shallow, and is also what the blame status-bar item runs. It is also on a repository's right-click menu in the Repositories view, only when that repository is shallow (the row's context value ends in `:shallow`; REQ-GIT-070), and from there it acts on that repository without asking which. A row that is not a shallow repository (a stale one) asks which, as the palette does with more than one (c9); before, it took the first shallow repository without a word. It first asks, in a modal, *Unshallow &lt;repository&gt;? This downloads the repository's whole history, which can be large.* (**Unshallow**); declined, nothing changes. Then it runs `git fetch --unshallow` under a cancellable progress notification; from the palette with several shallow repositories it first asks which one. A failure shows git's own exit code and stderr: `git exited with {code}: {stderr}`. With none shallow it says "No shallow repository is open."

### Scalar

When `scalar` answers `scalar version` (beside the git in use, else on `PATH`; asked at activation and again when the workspace is trusted), a Repositories row offers Scalar in its context menu: **Scalar: Register** on a repository that is not registered, and **Scalar: Unregister**, **Scalar: Reconfigure** and **Scalar: Run Maintenance…** on one that is (REQ-GIT-060). A registered row shows *Scalar* in its description and *Registered with Scalar* in its tooltip; the registrations are read from `scalar.repo` and `maintenance.repo` (what `scalar list` prints) at activation and after each Scalar command (REQ-GIT-061). Without `scalar`, or in an untrusted workspace, none of this appears. Every run goes through the same executor as git (serialised per repository, shown in the Git console as `scalar …`, refused while untrusted), and a failure shows `scalar exited with {code}: {stderr}`. `scalar delete` is never offered (REQ-GIT-062). Measured on git 2.56 in an isolated HOME with the OS scheduler replaced:

| Action | What it runs and says |
|---|---|
| Register | A modal with one button, **Register**, whose run follows `gongjubao.scalar.backgroundMaintenance` (machine-scoped). On, it runs `scalar register --maintenance <root>`: `scalar.repo` and `maintenance.repo` in the global config, 25 repository keys plus `maintenance.auto` and `maintenance.strategy` (listed in the dialog), and hourly, daily and weekly timers (systemd user timers or the crontab, launchd, Task Scheduler); the dialog names them and that turning the setting off registers without. Off, it runs `--no-maintenance`: `scalar.repo` and the 25 keys, nothing in the OS scheduler, and the dialog says the setting is why. No separate first-time notice: the dialog names the scheduler on every registration. The dialog says that the repository keys are shared by every worktree of the repository, that Scalar alone would turn maintenance on, that `core.fsmonitor=true` starts git's fsmonitor daemon at once and it keeps running after Unregister, and that Unregister removes only the global entries. After a registration with maintenance, `maintenance.repo` is read back: git exits 0 when the OS scheduler refuses or is missing, and then a warning reads *Could not schedule background maintenance for {root}: {git's last line}.* with **Show Git Console**. Dialogs name the setting as the Settings editor shows it, *Scalar: Background Maintenance*. The setting is not retroactive: turning it off stops nothing already scheduled (Unregister, or `git maintenance stop` for every repository), and turning it on schedules no repository already registered. |
| Unregister | `scalar unregister <root>`, which removes `scalar.repo` and `maintenance.repo`; the repository keys, the daemon and the timers stay. After a maintained repository, the timers serve every other maintained repository, so it says they stay while any is left ("1 other repository uses them", "{n} other repositories use them"), and only when none is left offers **Stop Background Maintenance** (`git maintenance stop`). |
| Reconfigure | Asks, then `scalar reconfigure <root>`: missing Scalar keys are set again and `index.skiphash` is reset; values the user changed in the others stay. |
| Run Maintenance… | First `scalar.repo` is read again: a repository that is not registered is refused, whatever its row showed, with *Run Maintenance was not started: {name} is not registered with Scalar.* and a **Register** button that runs Register, because `config` and `all` would register it and schedule maintenance. Then a pick of `commit-graph`, `loose-objects`, `pack-files`, `fetch`, `config`, `all`, then `scalar run <task> <root>`. `config` and `all` turn background maintenance on (global `maintenance.repo` and the OS scheduler, even on a repository registered without it), so with `gongjubao.scalar.backgroundMaintenance` off they first ask in a modal (*Run scalar run {task} on {name} and turn background maintenance on?*) naming those effects, that the setting is off (and, for both, that the recommended keys are set again); cancelled, nothing runs. With the setting on they run without asking. The other four call no scheduler. |
| Clone with Scalar… | URL, parent folder, then sparse (Scalar's default: a partial clone, `blob:none`, with only the top-level files checked out) or full (`--full-clone`), then a confirmation whose maintenance follows `gongjubao.scalar.backgroundMaintenance` as Register's does; runs `scalar clone [--full-clone] --no-maintenance|--maintenance -- <url> <parent>/<name>` and offers to open or add `<parent>/<name>/src`, where Scalar puts the working tree. A URL starting with `-` is refused before anything runs: scalar's own `git ls-remote` passes the URL without `--`, so `--upload-pack=<command>` would run the command. A failed clone names the folder it left (`<name>/src/.git`); when the clone created it, it offers **Remove Folder**, which stops the fsmonitor daemon the failed clone started there first; a folder that existed before is only said to exist (Scalar refuses an existing folder, empty or not, before writing). The maintenance read-back compares the real path too, since Scalar records a clone under a symlinked parent by its target. |

Tests: UT-GIT-060, UT-GIT-062, IT-GIT-060, IT-GIT-061.

### Initialize Repository and Clone

**Initialize Repository…** asks for a folder, then the object format (`sha1`, `sha256`) and the ref format (`files`, `reftable`), and runs `git init --object-format=<f> --ref-format=<f> -- <folder>` (REQ-GIT-051). **Clone Repository…** asks for a URL or path and a parent folder, reads the remote's object format from the width of the ids `git ls-remote` lists and shows it in the picker, asks only the ref format, and runs `git clone --ref-format=<f> -- <url> <parent>/<name>` under a progress notification; the folder name is git's (`repo.git` becomes `repo`). Afterwards **Open** opens the clone in a new window. Each picker lists git's own choice first, marked *git's default here*: `GIT_DEFAULT_HASH` / `GIT_DEFAULT_REF_FORMAT` when set, else the global or system `init.defaultObjectFormat` / `init.defaultRefFormat`, else `sha1` / `files`. An enclosing repository's local config does not count, because `git init` ignores it (measured on git 2.56). An option the installed git's `init -h` or `clone -h` does not list is not offered, and a notice names it (`--object-format` arrived in 2.29, `--ref-format` after 2.29; measured on built 2.26.0, 2.29.0 and 2.56). A URL starting with `-` (after any leading spaces) or with the `fd::` transport is refused before any git runs, as Clone with Scalar refuses the first. `ls-remote` runs under a cancellable progress notification and the executor's 30 s deadline. The help, config and `ls-remote` probes run in a fresh empty directory under the temp folder with `GIT_CEILING_DIRECTORIES` at its parent, so the config of a repository around the chosen folder cannot run a program (`core.sshCommand`, `url.*.insteadOf` with `protocol.ext.allow`); a relative local URL is prefixed with the parent folder for `ls-remote`, joined rather than normalised, so `..` from a symlinked parent reaches the link target's parent, as `git clone` does. A temp folder that does not exist (`TMPDIR`, also a relative one) stops Init and Clone with a message naming it, before any git runs. Dismissing a picker creates nothing. A failure shows git's exit code and stderr (UT-GIT-051, IT-GIT-051).

### What git adds later, and Git 3.0

A key the extension does not know is left alone: it writes no `extensions.*` key (UT-GIT-052), and a repository whose config has `extensions.futureThing` or a `[futureSection]` that git ignores opens as usual, its config unchanged (REQ-GIT-052). When git refuses a repository (measured: an unknown `extensions.*` key with `core.repositoryformatversion = 1`, `fatal: unknown repository extension found: futurething`), the Repositories row shows git's message as its description and in its tooltip, with the warning icon, and the repository has no branch or changes rather than an empty status read as clean (IT-GIT-052). Nothing in `src/` uses what git 2.56's `BreakingChanges.adoc` removes in Git 3.0 (`whatchanged`, `name-rev --stdin`, grafts, `$GIT_DIR/branches`, `core.preferSymlinkRefs`) or assumes a branch named `master` (UT-GIT-054). The commit message editor and the interactive rebase's todo use git's comment marker, `core.commentChar` or, from git 2.45, `core.commentString` (the last one set; an older git ignores `commentString`), `#` when neither is. When `git --version` cannot be parsed and the two readings differ, the marker is unknown: the rebase commands refuse, saying so, and the message editor strips nothing, leaving it to the commit's `--cleanup=strip`; with `auto` (honoured while the installed git supports it; deprecated, removed in Git 3.0), the editor strips nothing and the todo reads `#`, both as git 2.56 does. A marker that a todo verb begins with (`f` and `fixup`, `p` and `pick`), or that begins with a verb (`fixup `, `pick 1`), would turn that row into a comment and git would drop its commit, so Interactive Rebase, the Rebase dialog's *Edit commits*, Squash Commits, Fixup… and Squash Into refuse before any git runs and name the setting (REQ-GIT-054, IT-GIT-054).

### State and refresh

Each repository has exactly one state object, filled by a single `git status --porcelain=v2 --branch -z --untracked-files=all --ignored=matching` per refresh. HEAD, upstream, ahead/behind, shallow flag and file states come from that one process; the in-progress operation comes from marker files in the git directory, and linked worktrees from the `worktrees` directory. No view issues its own status query. Several repositories refresh concurrently with a pool of 8.

**Remotes come from `config`, not from git.** Each refresh also reads the repository's `<common git dir>/config` as a file and takes the names from its `[remote "…"]` sections into `repository.remotes`; no extra git process runs (a refresh stays at one process). `config` is a watched file because of this: `git remote add` or `remove` in a terminal refreshes the state, and with it the `gongjubao.hasRemote` context key that decides whether Open on Remote and Copy Link to Remote are offered (see the Editor integration section). In a linked worktree the config is the main repository's but the watcher watches the worktree's own git directory, so a remote change shows on the next refresh rather than at once.

| What is watched | Effect |
|---|---|
| Under the git directory: `HEAD`, `packed-refs`, `index`, `MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `BISECT_LOG`, `logs/HEAD`, `config`, and `refs/**`, `rebase-merge/**`, `rebase-apply/**`, `worktrees/**` | Schedules a refresh of that repository. |
| Any file in the workspace folder (`**`), except paths with a `.git` segment | Schedules a refresh of the repository that owns the path. Edits, creates and deletes show up in Unstaged, Unversioned and the tree with no reload. Honours `files.watcherExclude`. |

Refreshes are debounced per repository: 250 ms quiet, but never later than 1.5 s after the first event, so a 200-commit rebase does not cause 200 refreshes. The repository change event that every view subscribes to is published only when the observable state differs from the last published state (deep comparison), so saving a file whose git status did not change repaints nothing. Actions that the extension itself performs refresh the repository immediately instead of waiting for the debounce.

**One refresh per repository at a time** (REQ-GIT-086). A refresh asked for while one runs waits for it and then runs once, shared by every ask made meanwhile; it no longer cancels the `git status` in flight. Before, on a large tree whose status took longer than the 1.5 s window, each newer refresh cancelled the last and nothing reached the views while edits kept arriving. Only removing the repository, closing the window and the 30 s deadline stop a refresh; one still queued when the window closes starts no git. What a refresh reads goes on the repository object current when git answers, so a rescan that replaced the objects meanwhile does not leave the state from before.

**Refresh Changes** (the `refresh` icon in the Changes view's title bar, and the palette) does what `git status` in a terminal does, by running it: `git status` in every repository with optional locks allowed, which writes the refreshed stat data back to the index without changing an entry, then a rescan, with the views' progress bar, whatever one repository's status did. git takes `index.lock` only to write (28 ms of a 237 ms status on 40 000 files) and, when another program holds it, writes nothing and still answers, so a terminal `git add` is not refused for the length of the run. `status` is not reviewed, so review mode opens no page. It passes `--ignore-submodules=all`: allowed to lock, a superproject's status would also rewrite each submodule's index outside the queue slot our own work in that submodule takes; each submodule refreshes as its own repository. Our own status is a read (`GIT_OPTIONAL_LOCKS=0`) and never writes that data, so on a tree whose stat data went stale (a checkout, a copy, a build that touches files) every status re-reads those files: measured 4 s on 40 000 files, 30 ms after one refresh. Untrusted, that status is refused and only the rescan runs.

The in-progress operation is detected from `rebase-merge`, `rebase-apply` (rebase; not `REBASE_HEAD`, which git leaves behind when the last commit of a rebase conflicted and was continued, and not a `rebase-apply` holding `applying`, which is `git am`, shown as no operation), `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `BISECT_LOG`, and offers only the actions git accepts:

| Operation | Actions offered |
|---|---|
| Rebase | Continue Rebase, Skip Commit, Abort Rebase |
| Merge | Abort Merge |
| Cherry-pick | Continue Cherry-Pick, Skip Commit, Abort Cherry-Pick |
| Revert | Abort Revert |
| Bisect | none |

If `git status` itself fails for a repository, the failure is logged and that repository's state degrades to "unknown" rather than stopping the extension.

```mermaid
flowchart TD
  A["File saved or git directory file changed"] --> B{"Path has a .git segment?"}
  B -->|"working tree path"| C["Resolve the owning repository"]
  B -->|"git directory watch"| D["Debounce 250 ms, max 1.5 s"]
  C --> D
  D --> E["One git status for that repository"]
  E --> F["Read operation markers and worktree list from disk"]
  F --> G{"State differs from last published?"}
  G -->|"no"| H["Publish nothing, no view repaints"]
  G -->|"yes"| I["Fire change event, views and status bar update"]
```

### Nested repositories and the unified path space

All repositories are presented through one path space rooted at the workspace: a file is addressed as `app/vendor/sdk/client.ts`, never as `client.ts` under a repository node. With several workspace folders the folder name is the first segment.

- **Innermost wins.** A path resolves to the innermost enabled repository containing it. The resolver is a pure function of the path and the enabled-repository list, and `RepositoryManager.locate(uri)` is the one place a file `Uri` is converted into it; ties between equally deep roots are broken by name; a disabled repository falls through to its host; case-insensitive matching is available.
- **A nested repository is not a change in its host.** Status output of the host is filtered to what the host owns, and an entry that collapses a nested repository is dropped.
- **Repository never hides a file.** Identity is a label, a badge slot and a tooltip in every tree except the Changes view, where each repository with changes is an open root row, with one repository too (REQ-CMT-102); no file is behind a collapsed node you must open.
- **Operations fan out by content.** An operation on a set of files goes to exactly the repositories those files resolve to; a repository with nothing in the set is not visited. Paths owned by no repository are reported, not dropped, and the fan-out is described before it runs as "{n} repositories — {names}. Not atomic."
- **Per-repository state stays separate.** HEAD, upstream, operation, stash and branches are never merged across repositories.

```mermaid
flowchart LR
  A["Selected files, workspace paths"] --> B["Resolve each path to its innermost repository"]
  B --> C["Group by repository"]
  C --> D["Convert to repository-relative paths"]
  D --> E["Run git in each affected repository only"]
  B --> F["No owner: reported as unresolved"]
```

### The git executor

Every git invocation in the extension goes through one executor.

| Guarantee | How |
|---|---|
| Deterministic output | `LC_ALL=C`, `LANG=C`, `-c core.quotepath=false`, `GIT_TERMINAL_PROMPT=0`, pager disabled; `GIT_OPTIONAL_LOCKS=0` for reads only; the user's `GIT_TRACE*` variables are removed. |
| Literal paths | `GIT_LITERAL_PATHSPECS=1` unless a caller opts out, so a file name cannot act as a glob or pathspec magic. Two opt out: Stage All, which excludes nested repositories with `:(exclude)`, and every `git stash push`, which `pathspecEnvFor` runs with `GIT_LITERAL_PATHSPECS=0` because git removes what it stashed through a `:/` pathspec that literal mode reads as a file named `:/`. Measured on git 2.55, `stash push --include-untracked` otherwise stashed untracked files but left them on disk, and the pop then failed with "could not restore untracked files from stash". It covers the stashes made for a smart checkout and before a history rewrite as well as Stash Changes and Stash Silently. No caller passes paths to `stash push`, so nothing literal mode protects is lost; `stash pop`, `apply` and `branch` keep literal paths. |
| NUL-delimited output | `status`, `ls-files` and name-only/name-status/raw `diff` forms must carry `-z`; records are split across chunk boundaries, so a file name containing a newline is intact. |
| Bounded argument lists | Path lists are chunked by byte size (30 000 limit); when git is 2.25 or newer (2.26 for `rm`, which unstages before the first commit) and more than one batch is needed, `--pathspec-from-file` with `--pathspec-file-nul` is used instead. The first batch git refuses stops the rest, and the error says how far it got: "Staged N of M files; stopped at <path>: <git's reason>" (the batches before it are applied). Cancel on a batch's review page (review mode `all`) stops the rest too and is no error: nothing is said when no batch had run, otherwise the information "Staged N of M files; the rest was cancelled." (rvwcancel). |
| No credentials in logs | URLs (`user:secret@` up to the last `@` before the path, bare tokens), `--password/--token` flags, `Authorization` headers, the value of any `http.extraHeader` and of `PRIVATE-TOKEN`, `X-…-Key/Token` and `Cookie` headers, `access_token=`, `private_token=` and `token=` values, the `ghp_`, `gho_`, `ghs_`, `github_pat_` and `glpat-` token prefixes, netrc passwords and secret-named environment variables are masked as `***` in command lines, git output and logs. Manage Remotes' list shows remote URLs the same way; its edit box shows the real value. |
| Serialised writes | Mutating commands run one at a time per repository, so two commands that take `index.lock` never overlap; reads and different repositories run concurrently; a failed command does not cancel those queued behind it. |
| Git security advice | At each activation, until **Don't Show Again**: when git is older than the security release of its line (`GIT_SECURITY_RELEASES` in `src/core/git/version.ts`: 2.50.2 to 2.56.1; a line below 2.50 counts as unpatched), a warning names the version, its line's security release and the newest one, each "or later", and says the distribution may have backported the fixes. Nothing is disabled. **Don't Show Again** keeps it away for good (REQ-GIT-087). |
| Untrusted workspaces | Mutating commands are refused without spawning git. Whatever intent its caller gave, a command runs only when it is on a fixed read-only list (`untrustedAllows`: status, log, show, diff and the other plumbing reads, and the listing forms of branch, tag, worktree, config, stash, remote and the like); every other one is refused with an explanation, among them every command that contacts a remote (`ls-remote`, `fetch`, `pull`, `push`, `clone`, `submodule`, `remote` other than listing, `get-url` and `show -n`). Every run gets `GIT_ALLOW_PROTOCOL` empty, so no transport is allowed. Reads still run, with configuration that names a program to run (hooks, fsmonitor, external diff, ssh command, credential helper, the three signature programs) neutralised. The repository's attribute drivers (filters, textconv, external diff and merge drivers) are listed once per directory and disarmed through the environment; if they cannot be listed, the read is refused. Diff, log, show and stash show get `--no-ext-diff`, so patches still work. No read starts a submodule's programs: status, diff-index and diff-files get `--ignore-submodules=dirty`, and diff, log, show, stash show and format-patch get it with `--submodule=short`; a caller's weaker submodule option is dropped. So an untrusted superproject does not show "modified content" inside a submodule; a moved submodule commit still shows. |
| Failures verbatim | A non-zero exit returns git's exit code and stderr unchanged; commands report them as `git exited with {code}: {stderr}`. |
| Observability | Every invocation is reported to registered observers (the Git console) with the redacted argv and exit code; an observer that throws cannot break the command. |
| Foreground first | A background invocation waits for a running foreground one. |
| Cancellation | Cancelling kills git and its helpers (process group), leaving no orphan. When the extension deactivates, every git still running is stopped the same way, so none outlives the window. |

Which `git` runs: `gongjubao.git.path`, then the built-in `git.path`, then `PATH`; a wrong setting is named in the error message. A change of either setting is used at once, without a reload (REQ-ARC-022): later git calls go to the new git (versions are asked of it when needed; the Changes view's cached version is kept per git), Scalar is looked for again beside it, the repositories are rescanned, and the output channel names the git and scalar now in use. A setting that resolves to nothing keeps the git in use and says so.

Paths that arrive from command arguments are confined to the repository (no `..`, absolute, drive-letter or UNC paths, no NUL) before anything is written, and `rev-parse` calls that terminate options must use `--verify`.

### Workflow

```mermaid
flowchart TD
  A["Workspace opens"] --> B["Discover repositories"]
  B --> C["Registry: disabled stay off, manual stay on"]
  C --> D["One state object per enabled repository"]
  D --> E["Views, status bar and log read that state"]
  E --> F["Watchers see a change"]
  F --> G["Debounce, one git status, publish if different"]
  G --> E
  B --> H["Add or Remove Repository changes the registry"]
  H --> B
```
