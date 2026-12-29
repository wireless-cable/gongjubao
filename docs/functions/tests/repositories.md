# Repositories and the Git engine — tests

Back to [the reference](../REFERENCE.md#repositories-and-the-git-engine).

<a id="ut-git-001"></a>
## UT-GIT-001 — discovering every root in the workspace

**Where:** `tools/repository.test.mjs:92` (discovery), `tools/git-core.test.mjs:685` (locating the git executable; see the reviewer notes, this block reuses the ID for a different subject) · **Covers:** REQ-GIT-001

The block in `invocation-untrusted.test.mjs` is a source check on the adapter: a configured git path — `gongjubao.git.path` or VS Code's `git.path` — is made absolute before the locator checks it, because the check looked in the extension host's working directory while `spawn` resolves a relative command against the repository (measured: a relative command ran a repository's own `bin/git`). A folder name of 200 `a` and an exclude pattern with 15 stars are compared one time. Red first: the walk did not end. A folder whose name starts with two backslashes is walked in its place. Red first: the walk went to `//home/user`.

The discovery walk is run over an in-memory file tree. It must find a repository nested inside another repository's working tree with no submodule relationship, and treat it as an ordinary peer. It must never descend into a `.git` directory, stop at `maxDepth` and say it stopped (instead of implying completeness), honour exclusion globs, and refuse to follow a directory symlink. It must still find a repository whose `.git` is a symlink to a directory and follow a symlinked `.git` file to the worktree it points at. For every silent skip (excluded, symlink, unreadable, unresolved, hidden, depth, ceiling) it must record the reason, name the bound that actually stopped the walk, and raise the alarm only when something could have hidden a repository. Dot-directories are not walked, an unreadable directory is skipped without abandoning the walk, `resolveAt` resolves a repository the walk cannot reach (and answers nothing, without throwing, for a path that is not one), and a pathological tree stops at the directory ceiling.

The second block in `git-core.test.mjs` checks that the git executable is found: the extension override first, then `git.path` (including its list form), then `PATH`; an empty override is ignored; a wrong setting is named in the message.

```mermaid
flowchart LR
  A["In-memory tree with nested .git entries"] --> B["Run the walk with depth, exclude and ceiling options"]
  B --> C["Repositories found, including nested ones"]
  B --> D["Skips recorded with reasons"]
  B --> E["Bound named: depth or ceiling"]
  C --> F["Assert exact set found"]
  D --> F
  E --> F
```

<a id="it-arc-022"></a>
## IT-ARC-022 — a change of the git path setting is used without a reload

**Where:** `tests/integration/default/git-path-change.test.ts:22` · **Covers:** REQ-ARC-022, REQ-GIT-060

`gongjubao.git.path` is set to a wrapper script that answers `--version` (anywhere in its arguments, after the executor's `-c` pairs) with `git version 2.99.0.gitpath` and logs every other call before running the real git. The executor must switch to it, its `--version` must answer the wrapper's version, a `status` must run through it (the rescan after the change), and Scalar must be looked for beside it. Cleared, the executor goes back to the git it had. The control: with the configuration handler removed, the executor stays on `/usr/bin/git` and the case times out waiting for the switch (measured).

A second block holds that the git is never a file of the folder that VS Code was started in. That folder has a `git` and a `bin/git` of its own, which only leave a marker file. A relative and an empty entry of `PATH` are passed over. The setting `git` is looked up on `PATH`, `./git` and `bin/git` are passed over, and an absolute path is used. `git.path` counts from the user's settings only, not from the workspace's. The log gets a line for each value that is passed over, and none for a value that counts. In a folder that is not trusted, an entry of `PATH` inside that folder is passed over, and git gets no relative entry of `PATH`: the control shows that git itself starts the folder's `cat`.

<a id="ut-git-002"></a>
## UT-GIT-002 — the persisted registry

**Where:** `tools/repository.test.mjs:396` (the registry) and `:348` (the registry's exclusions) · **Covers:** REQ-GIT-002

The registry logic is exercised without a window. Each entry records path, origin and enabled state. A repository the user disabled stays disabled after discovery finds it again, a manually added repository that discovery cannot see is kept, a discovered one that has gone away is dropped, adding a known path again re-enables it instead of duplicating it, and an entry can be removed outright. The registry round-trips through JSON (never XML), survives a hand-edited or malformed file instead of failing activation, and treats a missing `enabled` flag as enabled.

The spellings of one Windows path (`c:\w\Repo`, `c:/w/Repo`, `C:/w/Repo`) are one entry when a repository is added, disabled or found again. A saved registry that holds more than one of them reads as one entry, which stays disabled and added by hand. Two names that differ in case only, and a `\` in a Linux name, stay different entries. A share (`//server/share/r`) is not the folder `/server/share/r`, and `C:x` is not `C:/x`. Of two spellings that discovery finds, the first one stays.

A second block with the same ID, "the registry's exclusions reach discovery", tests `discoveryExcludes`: the globs of the `repositories.exclude` setting and the registry's own `exclude` list are joined with each glob once (`['build/**', 'tmp/**']` with a registry excluding `vendor/**` and `build/**` gives `build/**`, `tmp/**`, `vendor/**`), and an unset setting gives the registry's globs alone. That `manager.ts` passes the result to the walk is not run by this block. Before 2026-10-08 the registry's list was written and read back but never applied.

```mermaid
flowchart LR
  A["Previous registry"] --> B["Reconcile with a discovery pass"]
  B --> C{"Entry origin and presence"}
  C -->|"disabled by user"| D["Stays disabled"]
  C -->|"manual, not seen"| E["Kept"]
  C -->|"discovered, vanished"| F["Dropped"]
  B --> G["Serialise to JSON and parse back"]
  G --> H["Identical registry"]
```

<a id="ut-git-003"></a>
## UT-GIT-003 — worktrees and separate .git files

**Where:** `tools/repository.test.mjs:308`, `:608` and `:700` · **Covers:** REQ-GIT-003

A `.git` that is a file is resolved to the real git directory. A relative `gitdir:` pointer and an absolute one are both resolved, `.` and `..` are normalised out, and the common directory falls back to the git directory when there is no `commondir` file. A `.git` file that is not a pointer, or an entry that is neither a file nor a directory, yields no repository. A submodule's git directory is recognised and discovered as an ordinary repository. A repository that is withheld is found, and nothing in it is opened; the control beside it is read. A run of 200 000 line breaks, spaces or slashes in a `.git` or `commondir` file is read one time. A pointer with no path is no pointer.

The second block decides whether a folder's repository is the folder: `placementOf` compares git's toplevel with the folder under either spelling (the workspace may name it through a symlink, git answers with the real path, a trailing slash and a drive letter's case do not count), calls `core.worktree` pointing at a parent `worktreeElsewhere`, and compares the real paths of the git directory: one that is not the folder's own `.git` must say that it was made for the folder, a linked worktree in the `gitdir` file of `<repository>/worktrees/<name>` and a submodule in `core.worktree` (`gitDirElsewhere` otherwise, the shape of a pointer or a link at somebody's real repository, also with the path of a worktree or a submodule). A git directory with the `commondir` of another repository is `gitDirElsewhere` whatever its own `gitdir` file says. An unanswered toplevel is unknown, not a mismatch. Measured before it was written: with `core.worktree` naming the parent, the extension's own `status` listed the parent's files, and `stash push --include-untracked` runs with no pathspec.

The third block reads files of the git directory from the disk. A device is not read. IT-RVW-010 has the named pipe. A link is followed for a configuration and a pointer, and not for a file of the operation in progress. A text over some blocks is read in full. An operation file over the limit gives its time and size.

<a id="ut-git-005"></a>
## UT-GIT-005 — bare, shallow, empty and detached degrade gracefully

**Where:** `tools/repository.test.mjs:494`, `tools/corner-cases.test.mjs:132` · **Covers:** REQ-GIT-005

Repository state is classified from the probe outputs. A fresh repository is reported as having no commits and names the unborn branch (and is not mistaken for a detached HEAD); the empty-state message mentions the branch, or falls back to "No commits yet. The first commit will create the current branch."; a detached HEAD, an ordinary branch, shallow and bare are each reported correctly; the shallow warning wording differs per surface ("Annotations might be inaccurate" for blame, "History might be inaccurate" for the log).

The `corner-cases` block tests the path helpers used to resolve worktree pointers without `node:path`: an absolute part (or a Windows drive letter) replaces everything before it, `.` and `..` collapse, a relative `..` that cannot collapse is kept while one that would escape a root is dropped, and the drive letter and leading slash are preserved.

<a id="it-git-070"></a>
## IT-GIT-070 — Unshallow in the repository context menu

**Where:** `tests/integration/default/shallow-warning.test.ts:101` · **Covers:** REQ-GIT-070

The scratch repository made shallow as IT-GIT-005 does (`.git/shallow` at HEAD). The manifest's `view/item/context` entry for `gongjubao.unshallowRepository` has `when` `view == gongjubao.repositories && viewItem =~ /:shallow$/`, and the repository's row has a context value ending in `:shallow` only while it is shallow (a full clone: not, the control). Run with the row as its argument, as the menu runs it: declined, the question says the whole history is downloaded and can be large, and the repository is still shallow with `for-each-ref` unchanged; answered, on a branch of three commits the origin holds, it asks nothing but the confirmation and leaves `--is-shallow-repository` false with the history as long as before it was made shallow (the control: one commit visible while shallow). The menu itself is VS Code's and is not clicked here. One more: run with a row that is not an open repository, it offers the one shallow repository in a quick pick and, dismissed, asks nothing more; a961c294 confirmed the first shallow repository instead.

<a id="ut-git-060"></a>
## UT-GIT-060 — the Scalar commands GongJuBao runs

**Where:** `tools/scalar.test.mjs:17` · **Covers:** REQ-GIT-060

Tier 1. Register is `--no-maintenance` unless asked; Unregister, Reconfigure and Run name the repository's root; the task list is 2.56's with `all` first; the 25 measured repository keys hold no `maintenance.*` key; Clone puts the URL after `--` and opens `<enlistment>/src` (the enlistment with `--no-src`); `scalar` is looked for beside git then on `PATH`; registered roots match by root, case-insensitively with either slash on Windows, and a sibling path does not match (the control).

<a id="ut-git-062"></a>
## UT-GIT-062 — scalar delete is not offered

**Where:** `tools/scalar.test.mjs:73` · **Covers:** REQ-GIT-062

Tier 1. Every source in `src/` that mentions Scalar is searched for a quoted `delete` argument, and the manifest for a delete command; the control shows the pattern finds `['delete', root]`.

<a id="it-git-060"></a>
## IT-GIT-060 — Scalar: Register, Unregister, Reconfigure and Run Maintenance

**Where:** `tests/integration/default/scalar.test.ts:25` · **Covers:** REQ-GIT-060

Runs against the real `scalar` with all four isolation layers set in the extension host before any Scalar call (a throwaway HOME, `XDG_CONFIG_HOME` and global config, no user bus, fake `systemctl`, `crontab` and `launchctl` first on `PATH` logging their calls, `GIT_TEST_MAINT_SCHEDULER` pointing at them), asserted by the first case; restored after, with the fixture's `.git/config` and the fsmonitor daemon stopped. `gongjubao.scalar.backgroundMaintenance` is set off in the user settings for the suite and on only inside the cases that schedule. Cases: the menu `when` clauses and the row's `:unscalar`/`:scalar` context value, absent with a `scalar` that does not exist (the control); a declined Register changes neither config; with the setting off, Register writes `scalar.repo` and `core.fsmonitor`, not `maintenance.repo`, calls no scheduler, and the dialog names the global entry, the 25 keys, that the scheduler is left alone because the setting is off, and the daemon, and no scheduler effect; the row shows the mark; Unregister removes it. The setting's default is `true`; with it on, the same one-button Register names the scheduler effects and the setting, `systemctl --user enable` is called and the unit files land in the throwaway `XDG_CONFIG_HOME`; Unregister with another repository in `maintenance.repo` says the timers stay and stops nothing, and with none left offers the stop, which calls `systemctl --user disable`; the same stop at review level `all` with its `maintenance stop` page cancelled (the reviewer seam) calls no `disable` and says no *git exited with 130* (rvwcancel2). Reconfigure sets a removed `index.version` again and keeps a changed `index.threads`; Run Maintenance `commit-graph` writes a commit-graph. With the setting off, Run Maintenance `config` and `all` each ask first, naming `maintenance.repo`, the recommended keys, the scheduler and that the setting is off: cancelled, no scheduler call and no `maintenance.repo`; confirmed, the fake `systemctl --user enable` is logged and `maintenance.repo` names the repository. With the setting on, `config` and `all` each run with nothing asked (an unanswered modal would have stopped them), the fake scheduler is called and `maintenance.repo` names the repository; the control is the registration before, which called nothing. A `.vscode/settings.json` written into the workspace folder with the setting `true` and `log.dateFormat` `relative`: the second applies (the control that the file was read), the first has no workspace value, the user's `false` stands, and Register schedules nothing. Run Maintenance `config` and `all` on an unregistered repository, with the setting on and the modal answered, warn that it is not registered and call no scheduler, register nothing and add no `maintenance.repo` (the control: the row is unregistered first; on d505a1e6 they registered it). With fakes that exit 1 and the setting on, Register warns *Could not schedule background maintenance for … :* followed by git's last line (git leaves `maintenance.repo` out). Run Maintenance on an unregistered repository, answered **Register**, runs Register's confirmation and registers it (setting off: no scheduler call). Clone with a URL `--upload-pack=touch <marker>` is refused before the folder is asked for and the marker never appears; the control runs `scalar clone -- <that URL>` directly and sees the marker created. A clone of a missing repository shows scalar's error, names the folder it left, and Remove Folder deletes it after stopping the fsmonitor daemon the clone left there (the daemon is seen watching first, and the stop is recorded while the folder still exists). A clone into an existing folder with a file in it is refused by scalar, said to exist, offers no removal, and leaves the file. A clone with the setting on into a symlinked parent finds `maintenance.repo` under the real path and gives no false "not scheduled" warning. Last, no fsmonitor daemon is left watching the fixture.

<a id="it-git-061"></a>
## IT-GIT-061 — Clone with Scalar

**Where:** `tests/integration/default/scalar.test.ts:459` · **Covers:** REQ-GIT-061

In the same isolation: Clone with Scalar of the fixture repository, sparse, with `gongjubao.scalar.backgroundMaintenance` off, into a temporary parent; the confirmation names `<parent>/<name>/src` and that the scheduler is left alone because the setting is off, the clone's top level is that folder with `blob:none`, `scalar.repo` names it, no scheduler call; it is marked registered, and `scalar unregister` plus a re-read removes the mark. Not tested: adding the clone to the workspace (it restarts a single-folder host).

<a id="it-git-005"></a>
## IT-GIT-005 — a shallow clone warns on the Log and while blame is shown

**Where:** `tests/integration/default/shallow-warning.test.ts:17` · **Covers:** REQ-GIT-005

Runs in the default workspace. A repository is made shallow the way `git clone --depth` leaves it, by writing HEAD's hash to `.git/shallow`, and made whole again after each case by deleting the file; every wait first checks the repository's `state.shallow`, so the control is the same repository without the file. First case: with the Log focused, the header notice is absent on the full repository (control), reads *Shallow clone…* once shallow, and is absent again when the file is removed. Second case: with a tracked file open, the status-bar warning is not shown before annotating, is shown once the file is annotated, and goes with the annotations. Third case: **Unshallow Repository** on a whole repository says "No shallow repository is open." (the control); on the faked shallow one it runs `git fetch --unshallow` against the fixture's origin, after which `git rev-parse --is-shallow-repository` prints `false` and the repository reads as whole (measured first: with the boundary at a root commit the fetch removes `.git/shallow`). The tooltip text is not asserted, and the shallow state is faked with the file, not made by a real `git clone --depth 1` (a real shallow clone is not tested by any ID).

```mermaid
flowchart TD
  A["Whole repository: control"] --> B{"Log notice absent?"}
  B --> C["Write .git/shallow, rescan"]
  C --> D{"Log notice reads Shallow clone?"}
  D --> E["Remove the file, rescan"]
  E --> F{"Notice gone?"}
  F --> G["Shallow again, open a file"]
  G --> H{"No warning before annotating?"}
  H --> I["Blame"]
  I --> J{"Status-bar warning shown?"}
  J --> K["Hide annotations"]
  K --> L{"Warning gone?"}
```

<a id="it-git-006"></a>
## IT-GIT-006 — a repository with no commits says so in the log

**Where:** `tests/integration/default/empty-repository.test.ts:17` · **Covers:** REQ-GIT-005 (the acceptance's empty-repository half, written 2026-10-09, when `emptyRepositoryMessage` was first called)

Runs in the default workspace with the Log's webview stubbed, so the test reads the toolbar message the view posts rather than pixels. First case: `git init -b trunk` creates a repository with no commits under the workspace, it is discovered, the scope is set to it alone, and the view is resolved and told `ready`. The last `filters` message must carry `unborn` equal to *No commits yet. The first commit will create trunk.* and `empty` false (so the pane shows no Reset button). Second case, the control: with the ordinary repository (which has commits) in scope, the last `filters` message has no `unborn`. The test does not render the webview, so the text actually appearing in the pane (`src/webview/main.ts`) is read in the code, not asserted. The first half of IT-GIT-006 as the traceability planned it, a real `git clone --depth 1`, is still not written.

```mermaid
flowchart TD
  A["git init -b trunk, rescan, scope to it"] --> B["Resolve the stub view, send ready"]
  B --> C{"filters message has unborn = No commits yet... trunk, empty false?"}
  C --> D["Scope cleared, so the ordinary repository with commits"]
  D --> E{"filters message has no unborn?"}
```

<a id="ut-git-010"></a>
## UT-GIT-010 — one state object, from one git status

**Where:** `tools/state.test.mjs:49` · **Covers:** REQ-GIT-010

The status parser and the state composer are fed real `git status --porcelain=v2 --branch -z` records (captured from git 2.55, not written from memory). The status arguments must ask for porcelain v2 with branch information, so branch, upstream and file states arrive from one process. The records must parse into file entries; the staged and unstaged sides of each two-letter pair are separated; a rename's original path is read from the following NUL record and is not mistaken for an entry of its own; a path containing a newline or spaces stays intact. Branch, upstream and ahead/behind come from the same output, a detached HEAD and an initial commit are recognised, and untracked, ignored and unmerged entries are classified (conflicted entries can be listed). Finally `composeState` turns the probe outputs plus the parsed status and an operation into one state object carrying branch, commit presence, upstream, ahead/behind and operation. A conflicted submodule pointer (`u UU SC..`) keeps its submodule field, as an ordinary or renamed entry does, so it is still a pointer and goes to its host (conflictsafe B2); an ordinary conflicted file has none (the control).

```mermaid
flowchart LR
  A["Captured porcelain v2 records"] --> B["parseStatus"]
  B --> C["Entries with staged and unstaged sides"]
  B --> D["Branch, upstream, ahead and behind"]
  C --> E["composeState"]
  D --> E
  E --> F["One state object"]
```

<a id="ut-git-011"></a>
## UT-GIT-011 — watching the right files

**Where:** `tools/state.test.mjs:145` · **Covers:** REQ-GIT-011

The list of watched git-directory paths is checked against the specification: `HEAD`, `packed-refs`, `index`, `MERGE_HEAD`, `REBASE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `BISECT_LOG`, `logs/HEAD` and `config` as files, and `refs`, `rebase-merge` and `rebase-apply` as trees. Each of them invalidates the repository state, and so do paths below the trees. Object writes (`objects/ab/...`, pack files, which a fetch produces by the thousand), `COMMIT_EDITMSG` do not. `config` used to be in that list and is now watched and invalidates (decision on REQ-GIT-011), because remotes live there. The watcher patterns include the files and the tree globs (`refs/**`, `rebase-merge/**`). A config with 200 000 empty lines is read one time.

Two more cases: `config` is in the watched files, and `remotesInConfig` reads remote names out of a git config text without running git (`[remote "origin"]` and `[remote "up stream"]` give `["origin", "up stream"]`; a `[branch]` section with `remote = origin` is not a remote; a config with no remote sections, or no file at all (`null`), gives none).

<a id="ut-git-012"></a>
## UT-GIT-012 — coalescing refresh storms

**Where:** `tools/state.test.mjs:214` and `:540` · **Covers:** REQ-GIT-012

The debouncer is driven by a fake clock, so the test asserts behaviour instead of waiting on wall time. 200 events 10 ms apart (a rebase rewriting 200 commits) cause at least one and at most 5 refreshes. A refresh waits for quiet (250 ms) before firing. Staleness is bounded: during a long storm the remaining delay shrinks (250, then 100 ms) and past `maxWait` the refresh fires at once rather than being deferred again. Cancelling clears the pending refresh and reports nothing pending, and flushing with nothing pending runs nothing.

The second block is a source check, because the manager needs `vscode`: the refresh the watcher's debouncer fires and the rescan the timer fires both carry a `.catch` that logs through the output channel. The executor rejects when `spawn` fails, and a tier-2 run that removed a discovered folder in `afterEach` had the host log `rejected promise not handled within 1 second: Error: spawn /usr/bin/git ENOENT` — a deleted or unmounted repository in production does the same.

```mermaid
flowchart LR
  A["200 events, 10 ms apart"] --> B["Debouncer: 250 ms quiet, maxWait bound"]
  B --> C{"Quiet, or maxWait spent?"}
  C -->|"no"| D["Re-arm with the remaining budget"]
  C -->|"yes"| E["Run one refresh"]
  E --> F["Assert 1 to 5 refreshes in total"]
```

<a id="ut-git-013"></a>
## UT-GIT-013 — in-progress operations offer exactly what git accepts

**Where:** `tools/state.test.mjs:307` · **Covers:** REQ-GIT-013

The operation is detected from marker names: `rebase-merge` and `rebase-apply` mean rebase, while a `REBASE_HEAD` left behind alone, and a `rebase-apply` with `applying` in it (`git am`), mean none (both were a rebase before), `MERGE_HEAD` merge, `CHERRY_PICK_HEAD` cherry-pick, `REVERT_HEAD` revert, `BISECT_LOG` bisect; a clean repository reports none, and a rebase that left a `CHERRY_PICK_HEAD` behind is still reported as a rebase. The actions offered per state are then pinned: rebase gets Continue Rebase, Skip Commit and Abort Rebase and no "Abort Merge"; merge gets only Abort Merge and no Skip; cherry-pick gets Continue, Skip Commit and Abort (Skip because below git 2.45 a pick made empty stops, and Continue cannot end it; red before), with `git cherry-pick --skip`; revert gets Abort only; bisect and no operation get no buttons. Building git arguments for an action the state does not allow returns nothing (`rebase --skip` is built, `merge --skip` and `revert --continue` are not). The summary names the repository (`Rebasing app — 1 conflicted file`, `Cherry-picking sdk`) and each kind spells its own participle. Every operation kind has a marker. `sequencerKind` names a sequence between picks from its todo: `pick` lines a cherry-pick, `revert` lines a revert, comments skipped. `leftOutByContinue` names the first commit of that todo while `abort-safety` is HEAD, and nothing when HEAD moved on, for a single commit, or without a HEAD. `sequenceOptions` turns `sequencer/opts` into the options for the same commit typed by hand (`-x`, `-s`, `-m 1`, `-X`, quoted for the shell), and says when the sequence makes no commits. A path with 200 000 slashes in it is read one time.

<a id="it-git-013"></a>
## IT-GIT-013 — in-progress operations: Abort and Skip ask first

**Where:** `tests/integration/default/operation-actions.test.ts` · **Covers:** REQ-GIT-013

Real VS Code against the scratch repository, every outcome read from `.git` and git (conflictsafe, audit area e). Abort Merge over a hand resolution that was staged asks "Abort Merge will discard the changes to 1 file: both.txt"; declined, `MERGE_HEAD` stays and the resolution is untouched, declined, no backup ref names it (backupref; it was made before the question); confirmed, one dated `refs/gongjubao/backup/<ms>-<n>` ref names the copy and it is still there after `gc --prune=now` (review 5); a tracked file edited outside the merge is not named (review 3); confirmed, the merge is aborted (on main nothing was asked). Aborting a cherry-pick sequence after one commit landed names it ("undo 1 commit made since it started", "pick a") and, declined, leaves HEAD where it was. With `sequencer/head` set to `--output=/dev/null`, `HEAD@{1}`, the branch name or 40 hex digits naming no object, Abort answered yes asks nothing, says the file names no commit, and keeps `sequencer/todo`, `CHERRY_PICK_HEAD` and HEAD; with the real file restored it asks (the control; review 1). The sweep (backupref): with a backup ref 31 days old, a pruned ref 40 days old, a backup ref 2 days old and an undated `refs/gongjubao/removed/<sha>` in the repository (the old ones asserted present, the control), `sweepKeptRefs` drops the two old ones, keeps the other two, logs "dropped <ref>" for each and counts the undated one. A symref `refs/gongjubao/backup/<31 days ago>-77` pointing at `refs/heads/precious` is left alone and logged, and the branch is still there (before, the sweep deleted the branch and its reflog through it). S2b: a kept ref repointed between the listing and the delete (injected through the executor's spawn) is not deleted, and neither is the other old ref in the same transaction; the log says nothing was dropped. Aborting a rebase that replayed one commit onto a base three commits ahead says "undo 1 commit", names the replayed one and none of the base's; `HEAD@{1}` in `rebase-merge/onto` stops it the same way (review 2). A cherry-pick sequence committed by hand between picks (no `CHERRY_PICK_HEAD`, `sequencer/todo` still there, both asserted as controls) still shows as a cherry-pick in progress (on main it vanished). Two more cases: a pick of two commits stops on the first, which conflicts; with a staged hand resolution, an unrelated unstaged edit and an untracked file, Skip Commit asks first and names only `both.txt` (the set `diff --name-only HEAD` ∩ (unmerged ∪ staged), measured in the test), a backup ref holds the resolution, the unrelated edit and the untracked file are intact and the second commit is applied (red with the question bypassed for a cherry-pick's Skip: `asked: []`); and a pick that stops on an initially empty commit (it stops even with `--empty=drop`) is skipped with no question, and the rest is applied. Unstaged edits in a rebase: Abort Rebase and Skip Commit, each with the merge and the apply backend, with an edit in a file that neither side changed, one in a file an already replayed commit changed, and a file with one version staged and another on disk. Each is named, backup refs hold each edit and both versions, and an untracked file is not named and stays; that git discarded the edits is asserted first. With 34 or more edited files, names with a space, a quote, a newline and a final CR among them, each edit has a backup ref, and none after a Cancel. An ignored file where the branch has a tracked one is named and copied, another ignored file is not. These six fail on the code before. A guard that passes there too: an edit in a submodule, which `git diff` lists and git keeps, is not named (red when the read of unstaged files leaves out `--ignore-submodules=all`). Three cases that do not run on Windows: where the base has a link to a folder with the same file in the place of a tracked folder, the Abort goes ahead (before, it was refused: `check-ignore` fails below a link); with a tracked folder replaced by a link to a folder outside the repository, the outside file is not in the object store and the question says that no copy is kept (before, it was copied); with an untracked file named `HEAD`, a link in the place of a file, a deleted file, a name with a newline and a name that is not UTF-8, the question stays on one line, names the link and the last one as not copied, and not the deleted one (before, nothing could be read).

Eight cases run Continue on a cherry-pick and on a revert of three commits. In two of them, a `post-commit` hook leaves an `index.lock`, so git makes the first commit and stops before the second with no conflict and no `CHERRY_PICK_HEAD` or `REVERT_HEAD`. The command, and for a cherry-pick the list of the status bar, must leave HEAD and the sequence as they are and name the second commit. The command of the message, with the `-s` and `-Xpatience` of the sequence, and then Skip must give all three commits. With a new file staged in that state, the message must name no command and tell the user to unstage or stash; the control shows that `git revert --skip` deletes the file, and our Skip Commit names it and keeps a copy. A sequence with `--no-commit` that stopped at a normal conflict is left to git. In the last two, the resolution was committed by hand, and Continue goes on with the second commit. Red before: Continue ended with 0 and the second commit was missing.

<a id="ut-git-014"></a>
## UT-GIT-014 — what a working-tree change invalidates

**Where:** `tools/state.test.mjs:184` · **Covers:** REQ-GIT-014

The pure rule that decides whether a changed path should trigger a refresh. Ordinary files (`src/main.ts`, `README.md`, `.gitignore`, `.gitattributes`) invalidate; anything inside a git directory (`.git/index`, `.git/refs/...`, a nested repository's `.git/index`) never does, so a refresh cannot retrigger itself. A file that merely has `.git` in its name (`.gitignore`, `notes.git.md`) still invalidates. Windows separators are read the same way.

<a id="ut-git-086"></a>
## UT-GIT-086 — a refresh in flight finishes; asks meanwhile share one more

**Where:** `tools/state.test.mjs:628` · **Covers:** REQ-GIT-086

`oneAtATime`, the per-repository serialiser the manager refreshes through. With a run held open, ten more asks start nothing; when it ends, exactly one more run starts and serves all ten. An ask made during a run is answered only by a run that started after it, so a caller refreshing after its own write never reads the state from before it. Keys run independently, and a run that fails does not wedge the next ask. Source checks: `manager.ts` builds its `refreshState` with `oneAtATime(`, `readState` no longer aborts the refresh in flight, takes the repository object again after the status and returns at once once `dispose` has set `disposed`; the manifest puts `gongjubao.refreshChanges` (`$(refresh)`, *Refresh Changes*) in the Changes title bar at `navigation@5`, and the command runs `git status` (`REFRESH_STATUS_ARGS`, which is `STATUS_ARGS` and `--ignore-submodules=all`) as a mutation in every repository under `Promise.allSettled` before `manager.rescan(`. The manager itself needs `vscode`, which tier 1 does not load; the git-integrity harness drives it with a stub (its T2, T5: red on ccda1732, green after). The control: with the serialiser changed to start on every ask, the first case fails.

<a id="ut-git-087"></a>
## UT-GIT-087 — a git older than its line's security release is named, once

**Where:** `tools/git-security.test.mjs:12` · **Covers:** REQ-GIT-087

`atLeast` now compares the patch number when the minor is the same (2.50.1 is not 2.50.2), and a gate without a patch behaves as before. The table holds one release per line, 2.50.2 to 2.56.1. A git below its line's release is told that release (2.53.0 → 2.53.1); any line below 2.50 is told the newest (2.25.0 → 2.56.1); a patched git, a newer line (2.57.0, 3.0.0) and an unreadable version get nothing. The advice names the version, then its line's release and the newest, each "or later" (2.53.0: "2.53.1 or later, or 2.56.1 or later"), the release once when it is the newest (2.56.0) or for a line below 2.50, and says the fixes may be backported; before, it listed every line's release ("2.50.2, … and 2.56.1 or later"), which read as if 2.50.2 were enough for a 2.53 git (red first: these three cases failed). Red before the change: the patch comparison and every table case failed.

<a id="ut-git-020"></a>
## UT-GIT-020 — deterministic environment

**Where:** `tools/git-core.test.mjs:41`, `tools/invocation-untrusted.test.mjs:78` and `:87` · **Covers:** REQ-GIT-020

The environment built for every git child is checked: locale pinned (`LC_ALL=C`), prompts disabled (`GIT_TERMINAL_PROMPT=0`), the user's `GIT_TRACE*` settings dropped and not re-introducible through an override, `GIT_OPTIONAL_LOCKS=0` for reads only (an inherited value is dropped for a mutating command), the rest of the parent environment kept, undefined values not passed as the string "undefined", pager neutralised, and `core.quotepath=false` so non-ASCII paths come back literally. The second file adds `log.showSignature=false` and `i18n.logOutputEncoding=UTF-8` to `BASE_CONFIG`, trusted and untrusted alike (S15: a repository setting `UTF-16` put a NUL after every byte of `log -z`, 46 for one commit instead of 2, measured). Its third block drops the repository-locating variables a host shell may export — `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_COMMON_DIR`, `GIT_NAMESPACE` — from the parent environment and from an override alike, while `GIT_CEILING_DIRECTORIES` and the config-file variables stay; measured, an exported `GIT_DIR` had the extension's `status` in one folder report another repository's index. The shell's `GIT_GLOB_PATHSPECS`, `GIT_NOGLOB_PATHSPECS` and `GIT_ICASE_PATHSPECS` are dropped beside `GIT_LITERAL_PATHSPECS=1` (patchstale N4; git refuses literal with any other global setting, measured). The base configuration also fixes `rebase.instructionFormat`, so that the text of a commit is no line of its own in the todo of a rebase. A comment marker that starts with a letter refuses the rebase, and `#`, `;`, `//`, `%` and `auto` do not. The marker is read only before a command that can rebase, and not before `--abort` or `--quit` as an option; a tag with that name after `--end-of-options` is none. When that read does not end, the deadline stops it and the rebase does not start (`tools/git-core.test.mjs`).

<a id="ut-git-021"></a>
## UT-GIT-021 — NUL-delimited output

**Where:** `tools/git-core.test.mjs:118`, `tools/git-core.test.mjs:168` · **Covers:** REQ-GIT-021

The record splitter handles output that arrives in arbitrary chunks. Records split across chunk boundaries are rejoined, a path containing a newline stays intact (the reason line parsing is forbidden), only the partial tail is held between chunks, and a final record without a terminator is returned. Line-based splitting (CR stripped) exists only for commands where git offers no `-z`. The rule that `status`, `ls-files` and the name-only/name-status/raw forms of `diff` need `-z` is checked, both spellings of the flag are recognised, and `status` always asks for expanded untracked files so a nested repository is named exactly. A second block: `nulPaths` keeps every byte of a `-z` listing — a leading space, a trailing space, a quote and a newline inside a name — and the three path listings that split on newlines before (the reword file list, the multi-file comparison's list, the case-collision guard's `ls-files`) are checked in source to ask for `-z`: two are read with `nulPaths`, and the comparison's, which needs each file's status for the Changes pane's Compared section, with `--name-status` and `parseNameStatus`; the reword list is read untrimmed. The source checks fail on the old code (measured). The partial rewrites' list (Extract and Drop Selected Changes) is `diff-tree --root --no-commit-id --name-status --no-renames -r -z` read with `parseNameStatus`, since Drop Selected Changes needs each file's status.

The third block tests the reader of `git log` commits (`RecordSplitter`). 200 commits get values and file names from a list: empty text, other scripts, CRLF, newlines, the old separators, a copy of a whole record and 100 000 characters. Each commit comes back as it was, for chunks of one character up to the whole stream. A commit without file names is given as soon as its last value is whole. A commit with text in front of it, or whose first value is not an object ID, is given as an empty record and counted. A commit that was cut short is dropped. A source check finds no format in `src/` where a separator other than NUL is between a name, a message, a note or a signer and another value, on either side, for `git log` and `for-each-ref`, in each spelling of the separator. `valueRows` reads rows with a fixed number of values by their place, and leaves out a row that does not fit or was cut short.

The second block that used to share this ID, which runs the executor against a fake child process, has been [UT-ARC-023](dev-tooling.md#ut-arc-023) since 2026-10-08.

<a id="ut-git-022"></a>
## UT-GIT-022 — bounded argument lists

**Where:** `tools/git-core.test.mjs:303` (and `:422`, a block titled by requirement), `tools/containment.test.mjs:22`, `:64`, `:84` and `:130`, `tools/architecture.test.mjs:148` · **Covers:** REQ-GIT-022

Five different guarantees carry this ID.

- **Chunking** (`git-core`): every batch stays under the limit, none of 20 000 paths is lost, bytes are counted rather than characters, one over-long path gets its own batch, no paths means no batches, git versions parse (including vendor suffixes), `--pathspec-from-file` is known to arrive in 2.25 and is preferred when several batches would be needed, and a single batch stays inline. The block at `:422` additionally asserts that pathspecs are literal by default, that a command needing magic can ask for it (`PATHSPEC_MAGIC_ENV`, Stage All's way), and, in its last case, that `pathspecEnvFor` gives `stash push` that magic and nothing else: `['stash', 'push', '--include-untracked']` gets `GIT_LITERAL_PATHSPECS=0`, while `['stash', 'pop']` and `['clean', '-fd', '--', ':/']` get no override and stay literal. The reason is real git: under literal pathspecs `stash push --include-untracked` stashed untracked files and left them on disk, so the pop failed. The integration side of the same fix is [IT-SHV-001](stash.md#it-shv-001) (Stash Changes with untracked files).
- **Containment** (`containment`): a repository-relative path taken from a command argument is accepted only if it stays inside the repository. Absolute, drive-letter, UNC, `..`-escaping, empty and NUL-containing paths are refused, and a climb is not absorbed into something that looks contained. A `.git` component is refused in any case, as NTFS's `GIT~1`, with a stream name or trailing dots and spaces after either (`.git::$INDEX_ALLOCATION`), and with the characters that HFS+ leaves out; the review page's replay uses the same check. `isPlainOnWindows` tells the names that Windows opens as another file (a `:`, a dot or a space at the end). `.gitignore` and `.github/` stay accepted (2026-10-10: `git mktree` accepts a `.git` tree entry and `fetch` accepts the commit, so a history can offer `.git/hooks/pre-commit` to a write). The merge view must call `containedPath` and must ask `manager.locate` which repository owns a file instead of comparing path prefixes.
- **On disk** (`containment`, `:84`): `containedOnDisk` (`src/git/working-tree.ts`) resolves the real path of a write — the file's, or that of the deepest folder that exists — and refuses what leaves the repository or enters `.git` through a checked-out symlink, with a control that the fixture's link really points outside. An ordinary file, a file not yet created and a link that stays inside are accepted, and the path handed back is the one the user sees, not the resolved one. A link that leads nowhere, or in a loop, is refused, with a control that a plain write creates its target. A repository reached through a link works. `workingEntry` gives a link as its own text and nothing behind a link that leaves; `writeNoFollow` fails with `ELOOP` on a link and makes missing folders. The rules for Windows names run here with the platform passed in. The merge editor's Save and the side-by-side tab's Save go through it; Get Version no longer writes at all and goes through `git restore` instead ([UT-HIS-003](history.md#ut-his-003)).
- **`rev-parse` rule** (`architecture`): a source scan fails if any `rev-parse` line passes `--end-of-options` without `--verify`, with a control that checks the scan really sees more than 50 source files.

```mermaid
flowchart LR
  A["Path list of 20 000 files"] --> B["Chunk by byte size under the limit"]
  B --> C{"More than one batch and git 2.25 or newer?"}
  C -->|"yes"| D["One call with a pathspec file"]
  C -->|"no"| E["Several inline calls"]
  D --> F["Assert no path lost, every batch under the limit"]
  E --> F
```

<a id="ut-git-023"></a>
## UT-GIT-023 — credentials never reach a log

**Where:** `tools/git-core.test.mjs:362` · **Covers:** REQ-GIT-023

Redaction is tested on the shapes secrets really take. In a URL the password is masked and the user kept (`https://user:***@host`), a bare token in the user position is masked, git output is redacted as well as command lines, `Authorization` headers and netrc-style passwords are masked, `--password`/`--token` flag values are masked, several credentials in one string are all masked, and secret-named environment variables are masked. An SSH remote and a plain URL are left alone. A password with no user is masked, and the user too when it has the form of a token or when the password is empty or a fixed word (`x-oauth-basic`); a name, an e-mail address and the login of SSH stay, and a second pass changes nothing. In a message only the addresses and tokens are masked, not the word after *password*. A password with a raw `/` or a space, an address after another character, the names of a token in a query, and an address that ends before its `@`, also in two parts of git's output, are masked. An argument of a command has only its addresses and headers masked. An edited URL gets its masked user information back, and one with a mask left in it is refused. Arguments with spaces are quoted when a display line is built.

<a id="it-git-021"></a>
## IT-GIT-021 — text from a commit is never read as another value or another commit

**Where:** `tests/integration/default/record-fields.test.ts:73` · **Covers:** REQ-GIT-021

Real VS Code and real git, with commits whose author, subject, file names and file contents copy the old separators. The details pane shows no signature for an unsigned commit whose author name holds one. The Log shows no tag that does not exist, and the filter for verified commits does not show the commit. With `log.showSignature` on, a merge with a signed tag keeps its own hash. The commit index gives each file name to its own commit. When a commit cannot be read (the test spoils its ID on the way), the Log leaves it out, writes a line in the output channel and still loads the next page from the correct commit. File history and the history of lines have no row that is not a commit. A subject or a message with the old separators is shown whole in the commits to push, the commits that a restore drops, the tags and the reflog, also with a signed commit and `log.showSignature` on. With that setting, the branch used last stays a recent branch, and the details pane still shows a good signature. The branch cleanup list offers no branch that the path of a worktree names. Each case failed on the code before its change.

<a id="it-git-022"></a>
## IT-GIT-022 — a path list too long for one command line, staged in batches

**Where:** `tests/integration/default/bounded-paths.test.ts:18` · **Covers:** REQ-GIT-022

Real VS Code against the scratch repository; the outcome read from the index (`diff --cached --name-only`). 1 200 files with long names, and the changes view told that git is 2.24 (its cached version, as this machine's git is newer), so the paths go in several `git add` batches. All 1 200 are staged (the control). With a path that does not exist first in the list, `git add` refuses the first batch, and nothing is staged: the later batches are not run (oldgit; before, they were). With it 700th, in the second batch, the first batch's paths are staged, and the one error reads "Staged <that count> of 1201 files; stopped at many/file-…" (the review's follow-up 4; before, git's fatal alone). With the executor's reviewer replaced by one at level `all` that approves the first `add` page and cancels the next (rvwcancel): exactly two pages, the first batch's paths staged and no more, no error or warning, and the one information *Staged <that count> of 1200 files; the rest was cancelled.* (before, the error *Staged … stopped at …: git exited with 130*). Not covered: Windows' own command-line limit, which REQ-GIT-022's acceptance names.

<a id="it-git-024"></a>
## IT-GIT-024 — mutations through index.lock, with real git

**Where:** `tests/integration/default/index-lock.test.ts:20` · **Covers:** REQ-GIT-024

Real git in a fresh temporary repository, every outcome read from git. REQ-GIT-024's acceptance: ten `add`s and ten `commit`s fired at once through the executor all exit 0, none has `index.lock` in its stderr, and `rev-list --count HEAD` is 10. Another program's `index.lock`, removed when git first refuses the commit on it (on the executor's observer event, not after a fixed wait), is waited out: the commit is attempted more than once (the control: the lock was met), the last attempt exits 0, and there is exactly one commit with the given subject, since an attempt git refused on the lock made nothing. `merge`, `cherry-pick` and `revert` with `--continue` run on a real conflict, the lock released after the first refusal: one commit is made and nothing is left over. A `cherry-pick --continue` of three commits, refused at its first step, makes all three. When a `post-commit` hook of the first of them meets the lock and git meets it again at the second, `--continue` is tried once, and the second and third commit stay in `sequencer/todo` (red on 645dc60e: the second commit was skipped without a message). A `merge --continue` whose `pre-commit` hook printed the refusal and which then failed on its signature runs the hook once (red on 645dc60e: six times). A `rebase --continue` of two commits is tried once and changes nothing, and the next one makes both commits. With them, N5: `git --version` given 8 MiB of stdin it never reads exits 0, the EPIPE handled rather than uncaught. The last two moved here from tier 1 (`tools/git-core.test.mjs`), which spawns no git (REQ-TST-001, REQ-TST-023's fixed wait).

<a id="ut-git-024"></a>
## UT-GIT-024 — mutating commands are serialised per repository

**Where:** `tools/git-core.test.mjs:556` · **Covers:** REQ-GIT-024. The other block that carried this ID, on the executor's observers, is [UT-ARC-025](dev-tooling.md#ut-arc-025) since 2026-10-08

Tests `RepositoryQueue`, the per-repository queue the extension runs mutating git commands through. Two operations queued on the same repository never overlap: the second starts only after the first has ended. Operations on different repositories run concurrently. A command that fails (the case uses an `index.lock` error) rejects its own promise but does not cancel the queue behind it. `depth` counts the operations waiting or running for a repository, and `busy` is true until all of them have drained. This is the unit half of REQ-GIT-024; the acceptance (stage and commit in rapid succession never produce an `index.lock` error) is the planned IT-GIT-024.

The queue keeps this extension's mutations apart, not another program's. Since N7 the executor also retries a mutation that takes `index.lock` before changing anything (add, rm, update-index, reset, restore, apply, commit) when git refuses it with "Unable to create '…index.lock': File exists". E2E-CNF-043 found VS Code's own Git holding the lock as Save and Stage ran `git add`, 3 runs in 20. With fake children that fail on the lock: an `add` locked twice succeeds on its third spawn; a `stash push` is not repeated, the control, because stash can meet the lock after writing its commit; and a lock that stays fails after six attempts with git's own message. Only a run that git refused (exit 128) with that message on a `fatal:` line of its own is retried: an `add` that succeeded while its autocrlf warning names a file called after the message is spawned once. With real git: `commit --file=-` against an `index.lock` another program releases at 300 ms makes exactly one commit, after more than one attempt; with no waits it fails (measured). An exit of 1 whose stderr names the lock is not retried, and a cancelled run is not repeated (the old loop spawned again). `merge`, `cherry-pick` and `revert` with `--continue` are repeated only when two things hold. Git's refusal is the first line of stderr and the only `fatal:` or `error:` line, so no hook ran before it. HEAD, the operation heads and the files of the sequencer are, after each wait, as they were before the first try. The controls: another exit code, `--abort`, a hook's line before or a second reason after the refusal (also behind a hook's text without a newline), a stderr that was cut, a state that changed or could not be read, and `rebase --continue`, which is never repeated because a `pre-commit` hook that failed on the lock ends with the same lines and exit code. The retry lives in `src/git/lock-retry.ts`, the decision in `src/core/git/lock-retry.ts`. N5: a real git that exits before reading 8 MiB of stdin resolves its run; without the `stdin` error handler the EPIPE was an uncaught exception.

adds three cases on the executor, with fake children. A push queued behind a fetch that never closes is told `git fetch --progress --end-of-options` through `onWait`; cancelled, it must end at once as cancelled, and when the fetch then closes it must never be spawned. A queued push is told what it waits for and `null` when its turn starts, and a job that starts at once is told nothing. The name of the command ahead is redacted (`https://u:***@h/r.git`). Red on bacf9ca6: no `onWait`, and the cancelled push waited for the fetch.

```mermaid
sequenceDiagram
  participant T as Test
  participant Q as RepositoryQueue
  T->>Q: run a on /repo, held open
  T->>Q: run b on /repo
  Q-->>T: only a has started
  T->>Q: release a
  Q-->>T: a ends, then b starts
```

<a id="ut-git-030"></a>
## UT-GIT-030 — one unified path space

**Where:** `tools/workspace.test.mjs:33` · **Covers:** REQ-GIT-030

Files are addressed by workspace-relative path, not by repository plus remainder. Trailing slashes and a leading `./` are normalised. A backslash is a separator on Windows, and a character of the name elsewhere. Each workspace folder has a prefix of its own (`folderPrefixes`), also when names repeat or have a `/`. containment respects segment boundaries (a shared prefix such as `repo` and `repo-notes` is not containment), a path relative to a base is computed or reported as outside, and depth and directory segments are measured for tree building. A containing repository's change entry is addressed from the folder, and `repositoryPathOf` puts its offset back for git: `x.ts` in a folder at `a/b/c/d` is `a/b/c/d/x.ts`, and `../../../../README.md` is `README.md` (which is what main handed git). A path with 200 000 slashes inside is read one time, and `withoutEndSlashes` gives the same result as the plain pattern on 5 000 random short texts. A search over `src/` finds no pattern that starts with a repeat and must end the text (`\n+$`), and none that starts with `^\s*` and has the flag `m`: both take minutes on a long run.

<a id="ut-git-031"></a>
## UT-GIT-031 — innermost repository wins

**Where:** `tools/workspace.test.mjs:160`, `tools/workspace.test.mjs:213`, `tools/workspace.test.mjs:273`, `tools/workspace.test.mjs:310` · **Covers:** REQ-GIT-031

The resolver is a table test over nesting depths: with `app/` and `app/vendor/sdk/`, a file under the latter resolves to the latter. Equal-depth ties break deterministically, the answer does not depend on the order repositories were given in, a disabled repository falls through to its host, case-insensitive filesystems are honoured when asked, and a workspace-root repository is the outermost fallback. The second block pins the path space: the resolver answers for a workspace-relative path and does not answer for an absolute path, except in the one trap case where the root is the empty string (a single-folder workspace whose root is the repository), when everything is contained. A third block is a property test: on 200 seeded random trees of 1–300 repositories (nested, siblings, prefix-sharing names such as `app` / `app-legacy` / `App`, the workspace root, disabled ones, trailing slashes), in both case modes, the indexed resolver's `resolve`, `spansNestedRepository`, `toRepositoryPath` and `filterOwnPaths` equal those of the linear resolver it replaced, which the test keeps as its reference. Cutting the prefix walk one character at a time instead of one segment fails it (measured). Since S27 its paths also step back up with `..` and `.`. A fourth block: `normalisePath` collapses dot segments (`app/../other/x` → `other/x`, `/w/app/../other/x` → `/w/other/x`, `a/../../x` → `../x`, `/..` → ''), and the resolver answers the repository a path is really in (C's measured cases `app/../other/x` and `app/vendor/lib/../../../other/y` give `other`) and none for a path that leaves the workspace; the workspace root does not contain `../x`. All four fail on the old code (measured).

```mermaid
flowchart LR
  A["Repositories: app, app/vendor/sdk"] --> B["Resolve app/vendor/sdk/client.ts"]
  B --> C["Sort roots deepest first"]
  C --> D["First root containing the path"]
  D --> E["app/vendor/sdk"]
```

<a id="ut-git-037"></a>
## UT-GIT-037 — publish only what differs

**Where:** `tools/state.test.mjs:437` · **Covers:** REQ-GIT-037

The gate that decides whether the repository change event fires. The first publication always happens (an empty workspace is a result and must render its empty state). Identical state publishes nothing. A branch move, a working-tree change, and a repository appearing or disappearing each publish, and the comparison is deep, so a difference nested inside the status entries (status `M` versus `D`) is not missed.

<a id="ut-git-039"></a>
## UT-GIT-039 — offering the raise when the walk stops at the ceiling

**Where:** `tools/repository.test.mjs:666` · **Covers:** REQ-GIT-039

The decision behind the "Raise the Limit" message. A walk stopped at the ceiling yields an offer that says what it would write (double the limit; 50 000 becomes 100 000) and how far the walk got. A finished walk offers nothing, a depth cut offers nothing (a bigger directory budget cannot find deeper repositories), an already-asked workspace offers nothing, and a nonsense limit (0 or negative) still suggests a usable number (2).

```mermaid
flowchart TD
  A["Walk result"] --> B{"Truncated at the ceiling?"}
  B -->|"no, or depth bound"| C["No offer"]
  B -->|"yes"| D{"Already asked this session?"}
  D -->|"yes"| C
  D -->|"no"| E["Offer: raise to double the limit"]
```

<a id="ut-perf-008"></a>
## UT-PERF-008 — the discovery walk yields

**Where:** `tools/repository.test.mjs:586` · **Covers:** REQ-PERF-008

The paced walk is driven with an injected clock and yield function. It yields when the time budget is spent however many directories that took, holds the thread for one slow directory and no longer, does not yield at all on a walk that never spends its budget, and finds exactly what the unpaused walk finds. The budget itself is pinned at 10 ms. By subject it belongs to REQ-PERF-008, which is outside this area (inferred from the `@covers` tag in the file).

```mermaid
flowchart LR
  A["Injected clock: 3 ms per directory"] --> B["Walk 10 directories, budget 10 ms"]
  B --> C["Yield each time the budget is spent"]
  C --> D["2 to 4 yields, same repositories as the unpaused walk"]
```

<a id="ut-arc-045"></a>
## UT-ARC-045 — the companion's answers are checked before use

**Where:** `tools/companion-protocol.test.mjs:37` · **Covers:** REQ-ARC-045 (provisional: the requirement follows with the documentation agent)

The WSL companion (an extension on the Windows side that reads the theme and grammars there) answers three commands, and its answers cross from another extension host, so they are data. The id GongJuBao installs the companion by is `publisher.name` of `companion/package.json`. The three parsers in `src/core/theme/companion.ts` accept a well-formed answer of each kind (the control for every refusal); refuse another protocol number and say which, for the version notice; refuse what VS Code's RPC revives (`$mid: 2` RegExp, a Date, a URI-like instance); refuse a theme whose kind, id, label, rules or foreground is out of bounds; give a Dark-Modern-shaped answer the same rules `resolveThemeFile` gives the files; refuse a grammar index that is too long or names that are not names; refuse a grammar for another scope, in another format, or over 4 MiB; and the two new notices say what is missing in the remote session and which protocol the companion speaks. the file icon theme: an icon theme answer gives its associations with no definitions and its fonts as bytes, from which `fontFaceCss` writes the `@font-face` here; "no such theme on that side" (`id: null`) is none rather than an error, and an answer for another theme or protocol is refused; refused are an association to a non-string, a name with a control character, a list for a section, a font id that would leave its CSS string, an unknown font format, bytes that are not base64, a weight that is not a weight, a font with no source and seventeen fonts. An icons answer gives an SVG or PNG data URI, a font character with its colour normalised, null for one the theme lacks and for one left out; null, with the rest of the answer kept, and each beside the same answer made well-formed (the control), are an `https:` URI, an HTML data URI, a data URI not in base64, an image over the cap, a colour that is not `#rgb`, a size that is not a number with a unit, a character that is a sentence and a font id with a quote; an id that was not asked refuses the answer. The reader (`src/theme/icon-files.ts`) finds a theme by id, encodes Material's `./../icons/` images and a font character, reads a font; it reads nothing outside the extension, over 512 KiB, of a type that is not an image, by an id the theme lacks (`constructor` included), or a font path leaving the extension. Security limits: one icons answer's images are held to `MAX_ICONS_ANSWER` in all, past which the rest are null, and a theme's fonts to `MAX_FONTS_BASE64` (the control, one font, is taken); `IconsSent` sends the page each definition and the fonts once, again only for another theme or after the page reloads; a glyph size over twice a row (`999px`, `999.999em`, `250%`, `3em`, `3rem`, `40px`) is refused for an icon and a font, and `150%`, `200%`, `14px`, `32px`, `1.2em`, `2rem` accepted; a glyph holding a bidi control or mark (U+061C, U+200E–200F, U+202A–202E, U+2066–2069), a zero-width character, a word joiner, a BOM, a line separator or a lone surrogate is null, and a private use character, an astral one and two letters accepted; a file or folder named `constructor`, `__proto__`, `a.constructor`, `x.__proto__`, `tostring` or `hasOwnProperty`, or a language `constructor`, takes the theme's default in both the companion's theme and a plain parsed one, while `README.md` and `a.ts` still resolve; an unasked id is quoted at most 64 characters long. The re-check: a tag character, a soft hyphen, a Hangul filler and a variation selector (default-ignorable) are null; an id `__proto__` is sent to the page as its own key, in a map with no prototype; `capImages`, which the companion's answer and its parse share, keeps the images that fit `MAX_ICONS_ANSWER` and nulls the rest in place. This side's own theme goes through the same checks: an escape past U+10FFFF, a font id, colour or size that writes CSS and a bidi escape give null and do not throw, beside a well-formed glyph; fonts that are a string or an object, a font with no `src`, and a font id, format or weight that writes CSS give no `@font-face` (`encodeFonts`), beside a well-formed font that gives the companion's.

<a id="it-arc-045"></a>
## IT-ARC-045 — GongJuBao colours with the WSL companion's theme and grammars

**Where:** `tests/integration/companion/companion.test.ts:15`, `tests/integration/default/companion-missing.test.ts:13` · **Covers:** REQ-ARC-045 (provisional)

In the `companion` label both extensions run in one local host, and the seam `companion.forceRemote` makes GongJuBao ask the companion as in a remote session. The theme command answers plain JSON with protocol 1, kind `dark`, label Dark Modern and its rules. A TypeScript document is coloured through the companion exactly as the local path colours it (the control that the two paths agree), and recoloured when the theme switches to Light Modern. The grammar command gives `source.ts`'s text by scope name and `text: null` for `../x`, 42, an unknown scope and `/etc/passwd`; the grammar list names `source.ts` and no entry carries a path. with the companion's answers ordered so its theme lands while the grammar is being fetched and the grammar index forgotten (as at a WSL activation), a new PowerShell document first asked about while the theme is `companion:pending` is, once the companion's theme arrives, coloured exactly as the local path colours it (the local path's colours are the control). In the `default` label, where the companion is absent, the seam makes the first resolve show the install notice naming the remote session and the views use this side's theme meanwhile; resolving again shows no second notice. With the client's command runner stubbed: **Install** runs `workbench.extensions.installExtension` with `wireless-cable.gongjubao-companion`, and when that fails (no gallery) the GitHub release page opens; **Show in Marketplace** runs `extension.open` with the id and opens no release page; an install declined at VS Code's publisher trust question (`Canceled`) opens no release page; an installed companion never found shows the reload notice, and only after the 10 s bound; when the install works and the companion's command is still not found for the first two asks (registered late), the theme is the companion's (`companion:Dark Modern#…`) with no reload and no reload notice. (`tests/integration/companion/icon-theme.test.ts`), with the fixture icon theme loaded in the label: the icon theme command answers the fixture's associations without definitions and font `fx` as base64; the icons command gives `_readme` as an SVG data URI, `_ts` as its character, font, colour and size, and null for an unknown id and for `../package.json`. With the seam set, the Changes page asks the companion for both and draws `rows.ts` and `README.md` with the icons, image and `@font-face` the local path gives (the control, drawn first). A companion whose icon commands are not found (1.0) leaves the rows with this side's icons, the client still asking, and its theme still answered. Only a run in a real WSL window shows the cross-host routing.

<a id="ut-arc-043"></a>
## UT-ARC-043 — the Dev Container fixture has what MV-ARC-043 relies on

**Where:** `tools/mv-arc-043.test.mjs:58` · **Covers:** — (on REQ-ARC-043's Tests line; deliberately no `@covers`: it proves the checklist's fixture, not the requirement)

Reads the inputs `docs/checklists/mv-arc-043/prepare.sh` builds the fixture from: `commits.txt` has three distinct commits; `template/Dockerfile` is `FROM debian:stable-slim`, installs `git` with `--no-install-recommends` and marks the mounted workspace safe (without that, git in the container refuses it as `detected dubious ownership` — measured); `template/devcontainer.json` builds that Dockerfile, mounts the fixture at `@CONTAINER_PATH@` (the decoy's path) as the workspace folder, and has no `customizations`, `features`, `postCreateCommand`, `postStartCommand` or `extensions`; `prepare.sh` uses all three. The control: without the Dockerfile exactly one problem comes back; two commits, or a devcontainer.json that installs an extension, are each refused. The kit's `run.mjs` runs the checklist itself in a real Dev Container, off screen; it is not part of the gate.

<a id="ut-arc-041"></a>
## UT-ARC-041 — writers that bypass git are still gated on trust

**Where:** `tools/containment.test.mjs:323`, `tools/invocation-untrusted.test.mjs:18` · **Covers:** REQ-ARC-041

The second block pins the untrusted driver overrides: `parseDriverKeys` takes a driver of any name (empty, with dots, with a line separator), answers null for a name that is not UTF-8 and for a list of more than 16 KiB, and names each configured hook one time by its `enabled` key. It takes `filter.<driver>.required` beside the programs, `driverOverrides` sets it to the word `false` (an empty value reads as true) while programs stay emptied and a textconv becomes `cat`. Measured first: with `required = true` — what `git lfs install` writes globally — an emptied clean made `status` exit 128 with `clean filter 'y' failed`. The planned mutation (`runPlanned`, patchstale B2) waits out another program's `index.lock` by running the whole plan again: refused twice, the plan and its read run three times and the third apply succeeds; when the read finds the index moved after the first refusal, the plan refuses and no second apply runs (the control). `runPlanned`'s `after`: what follows the mutation runs in the same slot, so a mutation asked between a `stash pop` and the status read after it runs after that read and the follow-up `stash apply` (spawned `stash pop`, `status`, `stash apply`, `stash push`); on db38bf5c `after` was never called. `popStash` reads its status after the pop, and runs the fallback's apply, there.

In `git-core.test.mjs`, with the rule of Windows and a repository that is not trusted, no read and no write starts git, also in the background and for the list of the programs. The version, a folder of the extension's own and a folder in no repository still run, but not with arguments that name a repository. Once trusted, the reads run. The control: without the rule they run while untrusted.

A source scan, not a runtime test. `refuseWhenUntrusted` must exist once in `src/git/operations.ts` and return true to stop the caller when the workspace is untrusted. The test finds every file under `src/` that writes a file without going through git (several spellings, including a `node:fs` file handle) and requires each one, except a named exempt list of files that only write extension-owned storage, to call `if (refuseWhenUntrusted(...)) return`. Exempt files must not ask about trust. Each call for an action in one repository gives that repository. The refusals must name the action, and `package.json` must declare `untrustedWorkspaces.supported` as `limited`. The commit message editor is no longer exempt (it writes under the git directory, which a repository's `.git` file can point anywhere) and must refuse as `Editing the commit message`; that failed on da2a2647, where it was on the exempt list. A question that leads to an action (`askEither`) refuses before it opens, over a page and in the modal dialog; one with no button that acts opens. This ID belongs to the architecture area; it is listed here because the test sits beside the path containment block in the same file. A second scan counts, for each file, the places that change a file, a document or a workspace setting, or start a program, with no git command (`rm`, `fs.delete`, `applyEdit` and the like too), and holds each count with its answer: the action asks, or the reason why it need not. A new place fails the test, also in a file that asks already. The last case holds that Delete…, the four side-taking commands and Resolve Conflict Block have `isWorkspaceTrusted` as their enablement, and that these actions, the switch to the native diff and the writes of a workspace setting ask before they await anything.

<a id="it-git-001"></a>
## IT-GIT-001 — discovery over real symbolic links

**Where:** `tests/integration/default/discovery-symlinks.test.ts:28` · **Covers:** REQ-GIT-001, `tests/integration/default/discovery-placement.test.ts:15`, `tests/integration/default/discovery-scanning.test.ts:16`

The third file: the Changes view's empty states are *looking* (no repository, scanning), *no repository* (no repository, not scanning) and *no changes* (a repository open); the view is a webview page that draws them itself (`emptyState`, UT-CMT-090), so the manifest holds no `viewsWelcome` for it, and with the keys as activation leaves them the page would say *no changes*; after activation `gongjubao.scanning` is false and `hasRepository` true (the control), and a rescan publishes `scanning` true then false, the second with `hasRepository` still true in the same snapshot.

The second file is the lure in a real host, with the honest folder as the control: a nested repository is listed; with `core.worktree` set to the parent it is not, and it is listed again on the next walk once the setting is removed, without a restart; a folder whose `.git` file points at another repository's git directory is listed read-only while that repository still is trusted. A folder whose `.git` file names a bare repository beside it is not listed, and is not trusted, and the two linked worktrees of that repository are listed and trusted, without a question.

Runs discovery against a real temporary directory tree, not a mock. A repository whose `.git` is a symlink to a directory is found; one whose `.git` is a symlink to a `gitdir:` pointer file is found and classified as a worktree; a directory symlink pointing back up the tree is not followed and the refusal is recorded as `symlink`; a repository inside a dot-directory is not walked but is resolved when addressed by path; a tiny ceiling truncates and reports the `ceiling` bound; an unreadable directory (mode 000, skipped when running as root) is recorded with the permission error text rather than swallowed. By subject it exercises REQ-GIT-001 and REQ-GIT-003 (inferred; the traceability table lists IT-GIT-002 and IT-GIT-008 for REQ-GIT-001 instead).

```mermaid
flowchart LR
  A["Temp tree with symlinked .git, loop symlink, dot-directory, closed directory"] --> B["discover over the real filesystem"]
  B --> C["Found repositories and kinds"]
  B --> D["Skip counts and reasons"]
  C --> E["Assert"]
  D --> E
```

<a id="it-git-003"></a>
## IT-GIT-003 — a repository added by hand is used

**Where:** `tests/integration/default/add-repository.test.ts:26` · **Covers:** REQ-GIT-002

In a real VS Code window, a repository is created in a dot-directory, which discovery will not enter. After a rescan it must be absent (the control: otherwise the test proves nothing about adding). After `gongjubao.addRepository` with that path it becomes live, and it survives a rescan. `gongjubao.removeRepository` removes it, and Add Repository puts it back. A directory with no `.git` is refused and nothing is added. A repository that discovery found, added with a `/` at the end of its path, leaves one row.

```mermaid
flowchart TD
  A["git init in a dot-directory"] --> B["Rescan: not discovered"]
  B --> C["Run Add Repository with the path"]
  C --> D["Repository becomes live"]
  D --> E["Rescan: still there"]
  E --> F["Run Remove Repository"]
  F --> G["Gone"]
  G --> H["Run Add Repository again"]
  H --> D
```

<a id="it-git-011"></a>

## IT-GIT-011 — after a git action, the Log shows the state the action left

**Where:** `tests/integration/default/log-after-action.test.ts:24` · **Covers:** REQ-GIT-011, REQ-LOG-141

. Each case rebases the branch `work` onto the remote branch `origin/feature/base` from the Branches popup. The Log is open against a stub webview. After the action, the test waits until the Log's rows equal `git log --exclude=refs/stash --all`. The control is that these rows differ from the rows drawn before the action.

- **Stash and Continue:** the working tree has a change, so the rebase first puts it in `refs/stash`. A gated git holds the `stash pop` until the Log has drawn the rebase. The old commits are reachable only from that entry, so the Log shows neither them nor the entry (REQ-LOG-141). Then the pop goes on, and the rows stay.
- **Held part-way:** a `post-checkout` hook holds the rebase just after git detached HEAD at the new base. The Log draws that in-between state. Then the hook lets the rebase go on.
- **Conflict:** the remote branch changes a file that the second commit of `work` changes too. The rebase stops after one pick, and the Log shows the stopped state.

Each hold ends when the test removes a file, never on a timer.

```mermaid
flowchart LR
  A["Rebase onto origin/feature/base from the Branches popup"] --> B["Stash and Continue: refs/stash"]
  B --> C["Rebase done; Log draws the rows with the entry"]
  C --> D["stash pop moves refs/stash"]
  D --> E["Ref watcher: every tip compared"]
  E --> F["Log reloads"]
  F --> G["Rows equal git log --all"]
```

<a id="it-git-014"></a>
## IT-GIT-014 — the working tree is watched

**Where:** `tests/integration/default/refresh.test.ts:14` · **Covers:** REQ-GIT-014

In a real window, with no reload: creating a file makes it appear under Unversioned in the changes tree; writing many files into a brand-new nested folder in one burst makes every one of them appear under Unversioned; editing a tracked file moves it to Unstaged; deleting a tracked file makes it appear as a change and restoring it removes it from the tree. The tests assert that git itself sees the state first, so the wait is on the extension.

The nested-folder case comes from a reported defect: an external tool wrote a whole new `docs/functions/` tree in one burst and none of it reached the Changes view. The test rescans and settles first, then writes 41 files (one `REFERENCE.md` plus 20 `tests/area-N.md` and 20 `_parts/area-N.md`) under a folder that did not exist, checks that git reports the first as untracked, and waits until all 41 paths have an Unversioned row. The single new-file case also settles its own control read first, because `git status` writes `.git/index` and would otherwise hand the test a refresh it did not cause.

```mermaid
flowchart LR
  A["Write, edit or delete files on disk, or write 41 files into a new nested folder"] --> B["Workspace watcher fires"]
  B --> C["Debounced refresh of the owning repository"]
  C --> D["Changes tree shows Unversioned, Unstaged or the deletion"]
  D --> E["Assert every path has a row"]
```

<a id="it-git-086"></a>
## IT-GIT-086 — a slow status finishes under edits, a refresh survives a rescan's swap, and Refresh Changes writes the stat data back

**Where:** `tests/integration/default/refresh-in-flight.test.ts:23` · **Covers:** REQ-GIT-086

In a real window: `core.fsmonitor` points at a hook that sleeps 3 s, so every `git status` takes that long, and a file is written every 500 ms. Each status then takes 6 s (measured). A new marker file must reach the Changes view within 40 s while the writes go on; on main each refresh cancelled the one before and it never did. The second case holds a `refresh(root)` asked after a `git add` while a rescan replaces the repository objects, then checks the add is in the state `all` shows. The third makes `README.md` stat-dirty (mtime an hour back, content unchanged; `GIT_OPTIONAL_LOCKS=0 git diff-files --name-only` lists it, the control), runs Refresh Changes, and checks the file is no longer listed and `git ls-files -s` is unchanged. The fourth, plain git out of the workspace: in a superproject with a submodule whose stat data is stale, `STATUS_ARGS` rewrites the submodule's index (the control) and `REFRESH_STATUS_ARGS` leaves it as it was.

```mermaid
flowchart LR
  A["status takes 3 s"] --> B["a write every 500 ms"]
  B --> C["refresh asked during a run waits"]
  C --> D["run ends, one more runs"]
  D --> E["marker in Changes"]
```

<a id="it-git-030"></a>
## IT-GIT-030 — the multi-root workspace

**Where:** `tests/integration/multi-root/multi-root.test.ts:19`, `tests/integration/default/named-file.test.ts:95`, `tests/integration/multi-root/folder-names.test.ts:10` (multiRoot) · **Covers:** REQ-GIT-030

A window with three folders (app, sdk, docs, each a repository). One repository per folder is discovered. A change in `sdk` produces exactly one row, nothing is attributed to `app`. Running **Stage This Change** from an editor on a file in `sdk` stages it in `sdk`, the folder that owns the file. By subject it covers REQ-GIT-030 and REQ-GIT-031 (inferred). a fourth folder added to the window that does not exist on disk is skipped: a rescan still finds the three repositories, and Add Repository makes a repository outside them live (on main the rescan rejected with `spawn git ENOENT` and nothing was registered).

```mermaid
flowchart LR
  A["Edit src/sdk.ts in folder sdk"] --> B["Rescan"]
  B --> C["One change row, path ends sdk.ts"]
  B --> D["git status in app is clean"]
  A --> E["Open the file, run Stage This Change"]
  E --> F["Staged in sdk"]
```

In `named-file.test.ts` (Linux and macOS), `dir\b.txt` and `dir/b.txt` are two rows; Stage and Rollback on the first change that file alone. In `folder-names.test.ts` the three folders get one name: the repositories have three paths, and a file of each is found in its own repository. Both failed before the correction.

In `folder-names.test.ts`, a folder that is added to the window shows its repository with no rescan by hand, and its paths differ from the ones of the folder with the same name. The repository goes with the folder.

The watchers of the added folder are disposed when the folder is removed. A change of the folders during a scan is followed by another scan.

<a id="it-git-041"></a>
## IT-GIT-041 — a stalled git status is said, and the next refresh recovers

**Where:** `tests/integration/default/git-deadline.test.ts:20` · **Covers:** REQ-GIT-040

. Two cases. **Status:** the scratch repository's `core.fsmonitor` points at a hook in `.git` that sleeps for ten minutes (it records its pid and the case kills it when done, so no `sleep 600` outlives the run), so `git status` never answers (measured: `log`, `for-each-ref` and `rev-parse` are unaffected). The case shortens the deadline to 2 s through the test host's `setGitDeadline` (undefined outside `ExtensionMode.Test`) and restores it after. No sooner than 2 s and within 7 s the repository must say "git status did not answer in 2 s (core.fsmonitor is …stuck-fsmonitor.sh, set in …config)"; with the setting removed, a rescan must clear it and show the branch `main`. **The Log:** the executor's `text` is made to reject once, on the first page's `for-each-ref`; the Log must not be left busy, its diagnostics must say "the Log could not load: spawn git EAGAIN (planted)", and the next reload must fill the rows and clear it. The control for both is I52's code: no message ever appears, and the Log stays busy.

<a id="it-git-042"></a>
## IT-GIT-042 — a user's actions, cycled, leave the Git view refreshing

**Where:** `tests/integration/multi-root/soak.test.ts:25` · **Covers:** REQ-GIT-040

soak, on the `multiRoot` label and off by default: `GONGJUBAO_SOAK=1` runs it, `GONGJUBAO_SOAK_MINUTES` (or `_ROUNDS`, 200) sets its length, and each round's numbers go to `GONGJUBAO_SOAK_OUT` as a JSON line. The app repository is given 1 200 extra commits first, so the Log pages. Each round annotates `src/app.ts`, runs **Show Diff** and **Compare with Local**, closes the panel and focuses the Git view, then waits up to 5 s for the Log to have refreshed (live page, not busy, an empty work chain, rows loaded). It then runs **Show Commit Details** on line 1's commit, the oldest, which pages through the whole history, and waits up to 10 s for no `git status` to be running longer than that. Every 20th round it runs **Dump Diagnostics**. A Log busy with an empty work chain, the shape a swallowed rejection left, is recorded with the whole snapshot. The case fails if any round broke a bound, after all rounds have run.

<a id="it-git-043"></a>
## IT-GIT-043 — IT-GIT-042's actions on the large repository, the Git view hidden mid-reload

**Where:** `tests/integration/large/soak-large.test.ts:26` · **Covers:** REQ-GIT-040

soak on the `large` label's reference repository, off by default: `GONGJUBAO_SOAK=1` runs it, `GONGJUBAO_SOAK_ROUNDS` (50) sets its length, and each round's numbers go to `GONGJUBAO_SOAK_OUT` as a JSON line. Review mode is set to `some` and restored after. Each round annotates `src/d0/d0/file-0.ts`, runs **Show Diff** and **Compare with Local**, then twice starts **Refresh Log**, closes the panel at once and focuses the Git view again once the Log reads busy (up to 5 s); after each, the Log must be live and settled with rows loaded within 30 s (the deadline). It then focuses the commit message box and the Git view, and the Log must be live again. A `git status` running longer than 10 s, or a Log busy with an empty work chain, fails the round; every 10th round dumps the diagnostics. The case fails if any round broke a bound, after all rounds have run. No worktree is selected: that path is IT-LOG-106's.

<a id="e2e-git-042"></a>
## E2E-GIT-042 — the Git window draws its Log again after every hide mid-reload

**Where:** `tests/ui/git-view-cycles.test.js:59` · **Covers:** REQ-GIT-040

in the real window. Two cases. **The control:** the scratch repository's `core.fsmonitor` points at a hook in `.git` that sleeps 12 s (it records its pid and the case kills it), a new file and **GongJuBao: Refresh Log** start a refresh the user asked for (and the control went red on that branch), and the Repositories view's progress bar (`.monaco-progress-container.active`, visible, in the pane whose header starts "Repositories") must read busy within 10 s, and not busy within 20 s once the hook is gone; without it, "never busy" could be a selector that never matches. **The cycles** (`GONGJUBAO_CYCLES`, 10): open `README.md`, run **GongJuBao: Show Diff**, open the Git panel, run **GongJuBao: Refresh Log**, hide the panel with Ctrl+J and show it again after 300 ms; the Log webview must draw a row within 20 s and the Repositories bar must be off within 10 s. Each cycle prints both times.

<a id="ut-git-040"></a>
## UT-GIT-040 — what a stalled git read says

**Where:** `tools/deadline.test.mjs:10` · **Covers:** REQ-GIT-040

`GIT_DEADLINE_MS` is 30 000, and it is the deadline in force: outside a test host `testDeadline` gives no setter, and a test host's setter shortens it (the message then says "2 s") and, called with nothing, restores 30 000. The status message is "git status did not answer in 30 s", and with `core.fsmonitor` set it adds "(core.fsmonitor is <value>, set in <file>)". The Log's message names the 30 s. `git config --show-origin --get` output (`file:<path><TAB><value>`) is read into the value and the file, and an unset key gives nothing.

<a id="it-git-040"></a>
## IT-GIT-040 — the repository that contains the workspace folder is registered

**Where:** `tests/integration/containing/containing.test.ts:21` · **Covers:** REQ-GIT-001

The first case switches the rule of Windows on: no repository is in the list, the pages draw the text and the button, the Log and the History have them, and git does not start, also from the workspace folder. In Restricted Mode it is the same with **Manage Workspace Trust**. The control: after the button and the yes, the repository is read and the text is gone, also from what the pages draw. After that, one walk in which git fails to say where the folder and the repository are changes nothing. The second case puts a file `HEAD` above a folder: that is no repository to trust, and git still does not run there. With `objects` and `refs`, or with `commondir`, it is one. A repository above such a folder is found. After Restricted Mode ends, the next scan tells the pages once that their button is a different one, and the scan after it tells them nothing.

The second case forgets the answer in the profile and plants a `core.fsmonitor` that leaves a marker file for a git of the extension (the git of VS Code also runs there). The repository is listed and read, one message is there, a change is refused, also from the workspace folder, and no marker is there. Also `git rev-parse --show-toplevel` in the workspace folder runs with the options of an untrusted read. After Trust Repository the marker is there (the control). A third case has a parent repository that is the home folder, and one that ignores the folder: neither is registered or offered, and Initialize Repository and Clone work below each. The other cases run in the trusted repository.

on the `containing` label: the workspace folder is `repo/a/b/c/d` and the only `.git` is in `repo`. The repository four levels up must be the one registered, with workspace path `''`; the Log must load its commits; a change to `outside.txt` at the repository's root, above the folder, must appear in Changes as `../../../../outside.txt` and **Stage** on that row must stage it; and a change to `x.ts` in the folder, staged through **Stage Change** in its editor, must land in the repository as `a/b/c/d/x.ts` and commit there. The control: on main no repository is registered, because discovery only descends from the folder. adds two cases: a file staged and then changed again, once in the folder (`fresh.ts`) and once above it (`../../../../outside.txt`), whose one row, under Staged and partly staged (REQ-CMT-092), is listed once and whose own click command (Show Diff, run in the native diff) must open a diff whose left side is the index content; the case removes its file in a `finally` (cont1110: from 81a89b72 it waited for an Unstaged row that no longer came, timed out, and left `fresh.ts` staged for the rename case after it). On the code before the fix the left side was empty: the row's folder-relative path was handed to git at the repository's root, so it asked for `:fresh.ts` rather than `:a/b/c/d/fresh.ts`. Three more cases guard the same path in commands that change the repository, each checked from outside the extension: **Rollback** on the folder's `twin.ts` and, with *Delete 1 untracked file*, its untracked `new.ts`, restores and deletes the folder's files while the root's `twin.ts` keeps its dirty content, the root's `new.ts` stays and `git ls-files -s` is unchanged; **Accept Yours** on the folder's conflicted `clash.ts` resolves that file and leaves the root's `clash.ts` conflicted; **Stage All** with a nested repository in the folder stages the folder's file and no `160000` gitlink. All three failed on the old code, which ran the folder's path at the repository's root. Two more: **Rollback from the editor** on the root's `inner/x.ts`, with a nested repository at the folder's `inner` that has its own dirty `inner/x.ts`, restores the root file and leaves the nested repository's file and index alone (B1: the repository path was resolved again and landed in the nested repository); **Stage** on a submodule pointer above the folder (`../../../../top/sub`) stages its gitlink in the containing repository with no warning (R1: it was dropped in silence). Both failed on the code before the fix. A staged rename inside the folder (`git mv a/b/c/d/in.txt a/b/c/d/out.txt`) is rolled back whole from its row: `in.txt` comes back and nothing of the rename is left (rbrename review 4: the old path was passed without the folder's offset and the restore failed). With a committed change to `named.txt` in the folder and unsaved changes in its editor, Revert This File's Changes refuses and names it `named.txt`, as VS Code does, and writes nothing; its repository-relative path, which the warning used before, is another name here (the control; dirtyname).

<a id="it-git-031"></a>
## IT-GIT-031 — a repository below a single workspace folder, and the nested workspace

**Where:** `tests/integration/parent/parent.test.ts:31`, `tests/integration/nested/nested.test.ts:19` · **Covers:** REQ-GIT-030, REQ-GIT-031, REQ-GIT-032

Two window shapes share this ID.

- **Parent** (one folder whose child `inj/` is the repository): discovery finds `inj/`, not the folder; a change shows as `inj/src/main.ts`, the workspace path; the editor command Stage This Change reaches the repository.
- **Nested** (two folders: `app` containing `vendor/sdk` as an independent repository, and `docs`): three repositories are discovered. Editing `vendor/sdk/client.ts` leaves `git status` in `app` showing only `?? vendor/` while `sdk` shows `M client.ts`, and the changes tree has exactly one row, attributed to `sdk`. Stage This Change from the editor stages in `sdk`, and `manager.locate` returns the sdk root and the repository-relative path `client.ts`.

By subject it covers REQ-GIT-030, REQ-GIT-031 and REQ-GIT-032 (its Tests lines are REQ-GIT-030, 031 and 032; REQ-GIT-032 also names the planned IT-GIT-032 and IT-GIT-033).

```mermaid
flowchart LR
  A["Edit vendor/sdk/client.ts"] --> B["Rescan"]
  B --> C["app status: untracked vendor only"]
  B --> D["sdk status: client.ts modified"]
  B --> E["Changes tree: one row, owned by sdk"]
```

<a id="it-git-037"></a>
## IT-GIT-037 — a change event means something changed

**Where:** `tests/integration/default/reload.test.ts:19` · **Covers:** REQ-GIT-037

In a real window the repository change event is counted. Two identical rescans emit nothing. A new untracked file still emits at least one event, and a branch checkout (HEAD moving) still emits one. The "still emits" cases are the control: a gate that suppressed everything would otherwise look like a fixed bug. (The same file also holds IT-TW-014, which belongs to the worktrees area.)

```mermaid
flowchart TD
  A["Subscribe to the repository change event"] --> B["Two identical rescans"]
  B --> C["Zero events"]
  A --> D["Create an untracked file or check out a new branch"]
  D --> E["At least one event"]
```

<a id="it-perf-004"></a>
## IT-PERF-004 — activation on the medium reference repository

**Where:** `tests/integration/perf/budgets.test.ts:16` · **Covers:** REQ-PERF-004

Against the `medium` reference repository (20 000 commits, 200 branches, checked first so the budget is measured against something), the body of `activate` must complete in under 200 ms. It is a lower bound: module load before `activate` is not included. It belongs to REQ-PERF-004; it appears here because activation is deferred until the first discovery (`manager.initialise()` runs after activation resolves).

<a id="it-perf-005"></a>
## IT-PERF-005 — a working-tree status refresh on medium

**Where:** `tests/integration/perf/budgets.test.ts:77` · **Covers:** REQ-PERF-005

On the same medium repository, a full `rescan` (discovery, registry write and status refresh together, a superset of the refresh) must finish in under 500 ms. Then the 50 ms bound: every task the host runs during the refresh — each callback, timed with `async_hooks` before and after — must be under 50 ms; and the event loop must not stall a whole turn for 100 ms or more (the host is not blocked). A task, not a turn: a turn holds several tasks, some not this extension's — on medium's cold refresh turns of 20–65 ms held discovery chunks (≤ 15 ms), spawns (~7 ms), GC pauses (≤ 14 ms) and other extensions' callbacks, while the longest task was 18–28 ms over 8 runs. The control: the same measurement around a refresh with a 60 ms synchronous loop planted in front of it reports a 69–70 ms task and fails the bound. Belongs to REQ-PERF-005.

<a id="it-perf-013"></a>
## IT-PERF-013 — refreshing a repository runs one git process

**Where:** `tests/integration/default/refresh-invocations.test.ts:24` · **Covers:** REQ-PERF-013

The executor is observed during a `rescan`. There must be exactly one `status` per repository and no `symbolic-ref` or `rev-parse HEAD / --is-shallow-repository / --is-bare-repository` (the status output already carries them); in total at most two git processes per repository. The count starts once no refresh has been scheduled or running for the debounce's longest delay (`refreshing`, and every git process seen meanwhile), so a watcher refresh of an earlier write cannot land in it. The Log is hidden first and the case asserts it: the observer sees every git process, and a visible Log answers a ref event with its own `for-each-ref` 150 ms later, which under load landed inside the count (the release on b35bd461, sha256Reftable: *ran 3 git processes: for-each-ref, rev-parse, status*; reproduced 1 in 4 under 160 busy loops). Sixty concurrent `rev-parse HEAD` commands, three times: the best of the three stalls must be under a quarter of the same burst's with the executor's cap lifted (`SPAWNS_PER_TURN`, restored after), measured in the same run, so the load of four windows at once scales both sides (quiet: 6–21 ms against 390–412 ms; with the control left capped the case fails, 3 of 3). The fixed 100 ms it replaced failed that release at 182 and 113 ms. Finally the one process still yields the branch (`main`), has commits, is not detached and not shallow. This is the test for the single-status-per-refresh part of REQ-GIT-010 (inferred from the subject; the spec ties IT-PERF-013 to section 27M).

```mermaid
flowchart LR
  A["Observe every git invocation"] --> B["Rescan"]
  B --> C["Count statuses equals repositories"]
  B --> D["No symbolic-ref or rev-parse probes"]
  B --> E["Total at most 2 per repository"]
```

<a id="it-tst-020"></a>
## IT-TST-020 — the untrusted configuration

**Where:** `tests/integration/untrusted/untrusted.test.ts:34` · **Covers:** REQ-TST-027

A second workspace shape, run as its own label. It asserts that `vscode.workspace.isTrusted` is still true (the runner forces trust, which is the stated limitation and the reminder to write the real untrusted test and delete this one), and that the extension activates and discovers the single fixture repository.

<a id="it-tst-055"></a>
## IT-TST-055 — a stress pass over 91 573 directories

**Where:** `tests/integration/stress/pass.test.ts:54` · **Covers:** REQ-GIT-039

Run with `npx vscode-test --label stress` against a generated workspace of about 90 000 directories holding 60 inner repositories plus the host (61 total) and 200 binary blobs (over 1 GB). Controls first: the workspace really has more than 85 000 directories, exactly 60 inner repositories and 200 blobs. Then: discovery of the whole tree must find **61 of 61** repositories with the default ceiling and must not stall the host for 150 ms or more (50 ms is the target and is recorded as a finding if exceeded); ten rounds of rescan, refresh, log reload, changes tree and scope changes at once must not make an unrelated command wait 1 s; paging the log five times must not stall the host; a blame of a 2 MB binary during all of it must not wedge the host; and the file history must work during a full refresh. Measurements are printed as a table.

```mermaid
flowchart TD
  A["Check the workspace is at its stated size"] --> B["Rescan 90 000 directories"]
  B --> C["Assert 61 of 61 repositories, stall under 150 ms"]
  C --> D["Drive every surface ten rounds at once"]
  D --> E["Assert unrelated command under 1 s"]
  E --> F["Page the log, blame a 2 MB binary, open history"]
  F --> G["Assert the host stays responsive"]
```

<a id="ut-git-032"></a>
## UT-GIT-032 — the host keeps its submodule pointer, and only that

**Where:** `tools/fixtures.test.mjs:215` · **Covers:** REQ-GIT-032

`entriesFor` with the real resolver over a host at the root and a nested repository at `vendor/lib`: a status holding the gitlink (`1 .M SC.. 160000 …`), a file inside the nested repository and an ordinary file gives the gitlink and the ordinary file, the gitlink carrying its submodule state. The control: an ordinary (untracked) entry at the nested root is dropped. It fails on the code before 2026-10-09, which dropped the gitlink too.

<a id="it-git-032"></a>
## IT-GIT-032 — a submodule bump is one row in its host, labelled as a pointer

**Where:** `tests/integration/default/submodule-pointer.test.ts:17` · **Covers:** REQ-GIT-032

A repository is created at `vendor/lib` inside the scratch repository, added there as a gitlink and committed, then given a new commit; the control is that `git status --porcelain=v2` reports `SC.. 160000`. Once the nested repository is discovered, the changes tree has exactly one row at or under `vendor/lib`: the pointer, described `submodule (new commits)`, with the `file-submodule` icon. Editing `inner.txt` inside it adds one row, attributed to `vendor/lib`, and the pointer reads `new commits` and `modified content` — the requirement's acceptance. A second case gives the submodule a file at `vendor/lib/w.txt`, the same name as its own path in the host, with uncommitted work in it: **Rollback** on the pointer row must leave that work alone, and **Stage** on it must stage the pointer in the host (`git diff --cached` lists `vendor/lib`). On the old code both ran inside the submodule: Rollback's `restore --staged --worktree -- vendor/lib` there wiped `w.txt`, and Stage's `add -- ''` failed. A third case: Rollback on a *staged* pointer row returns the index gitlink to HEAD's commit, and the confirmation says that the submodule's checkout and its changes are not changed. A fourth case rolls back a change inside the submodule: the host's pointer row goes too, with the working tree's file events switched off.

## Planned tests, not implemented

These IDs appear in the traceability for this area's requirements but exist nowhere in the code.

| ID | Requirement | What it would test |
|---|---|---|
| IT-GIT-002 | REQ-GIT-001 | In a workspace with `a/.git`, `a/vendor/sdk/.git` (untracked, no `.gitmodules`) and `docs/.git`, all three are discovered. |
| IT-GIT-004 | REQ-GIT-004 | A repository with two submodules shows three repositories in the registry, each with its own HEAD. |
| IT-GIT-007 | REQ-GIT-002 | Disabling a repository removes it from every surface after a refresh and spawns no git process; the registry round-trips through a window reload. |
| IT-GIT-008 | REQ-GIT-001, REQ-GIT-006 | A nested repository with no relationship to its host other than location is discovered, shows its own branch and its own commits. |
| IT-GIT-009 | REQ-GIT-006 | A nested repository is a peer: its own HEAD, status, log, staging area and branch set. |
| IT-GIT-010 | REQ-GIT-010 | Opening the log, commit view, branch popup and status bar together spawns exactly one `git status` per refresh cycle. |
| IT-GIT-011 | REQ-GIT-007, REQ-GIT-011 | A `git commit` in an external terminal updates log, status bar and commit view within 2 s; `git init sub/` makes `sub` appear within 2 s. |
| IT-GIT-012 | REQ-GIT-007 | `rm -rf sub/.git` makes the repository disappear with no orphaned watcher or git process. |
| IT-GIT-013 | REQ-GIT-013 | During a paused rebase the indicator offers Continue, Abort and Skip but not Abort Merge; during a paused merge it offers Abort Merge but not Skip. |
| IT-GIT-020 | REQ-GIT-020 | A file named `ü/ä.txt` shows that exact name in the changes tree. |
| IT-GIT-022 | REQ-GIT-022 | Staging 20 000 files succeeds. |
| IT-GIT-024 | REQ-GIT-024 | Stage and commit triggered in rapid succession never produce an `index.lock` error. ([UT-GIT-024](#ut-git-024) covers the queue behaviour.) |
| IT-GIT-033 | REQ-GIT-032 | A host that tracks the nested repository as a gitlink shows only the gitlink, labelled as a submodule pointer. |
| IT-GIT-034 | REQ-GIT-034 | Staging two files in two repositories runs `git add` in exactly those two, verified from the Git console. |
| IT-GIT-035 | REQ-GIT-035 | With repository A mid-rebase and B clean, the indicator names A and offers continue/abort only for it. |
| IT-PERF-010 | REQ-GIT-012 | An interactive rebase over 200 commits triggers at most 5 full state refreshes. |
| IT-PERF-036 | REQ-GIT-036 | A workspace of 25 small repositories refreshes within the status budget. |
| IT-NTF-010 | REQ-GIT-025 | A push rejected by a pre-receive hook shows the hook's message, the exit code, and an action revealing stderr in the Git console. |
| IT-CMT-016 | REQ-GIT-030, REQ-GIT-033 | The changes tree addresses files by workspace path with no repository nodes. |
| E2E-CMT-016 | REQ-GIT-033 | Three repositories with one changed file each give a tree of the depth of the paths involved and no repository nodes. |
| IT-EDT-014 | REQ-GIT-035 | Editor-side widgets name the repository they describe (inferred from the requirement; the spec text only gives IT-GIT-035 an acceptance). |
| IT-APL-030 | REQ-GIT-013 | Operation indicator actions for merge, cherry-pick and revert (apply area; inferred from the requirement). |
| IT-BLM-010 | REQ-GIT-005 | Blame on a shallow repository shows the "Annotations might be inaccurate" warning (inferred from the requirement). The second case of [IT-GIT-005](#it-git-005) covers the status-bar item, whose text is the short notice and whose tooltip is that sentence; the tooltip is not asserted. |
| E2E-CMT-076 | REQ-GIT-038 | With changes in two repositories, each row states its repository in the view without a hover; with one, no row is decorated. |

<a id="ut-git-050"></a>
## UT-GIT-050 — the object format comes from the repository, never from a constant

**Where:** `tools/object-id.test.mjs:29` · **Covers:** REQ-GIT-050

`parseFormats` reads `rev-parse --show-object-format --show-ref-format`. It takes `sha256`/`reftable` and `sha1`/`files` as printed, and takes an older git that echoes an option it does not know back as sha1 and files. A ref format a later git adds is passed through (REQ-GIT-052). Each format's width (40, 64), zero id and empty tree (`git hash-object -t tree /dev/null`, verified in both formats on git 2.56) are checked. A full id of either width is recognised, an abbreviation up to 64 digits, and nothing in between. A scan of `src/` fails on a hash pattern that stops at 40 (`{40}`, `{7,40}`), on a 40-hex string literal, and on reading a ref from `refs/` or `packed-refs` as a file; only `src/core/git/object-id.ts` is allowed both widths. A control shows the scan's three patterns match the lines main had.

```mermaid
flowchart LR
  A["rev-parse output, new and old git"] --> B["parseFormats"]
  B --> C["sha1 or sha256, files or reftable"]
  D["Every file under src/"] --> E["Scan for width 40, 40-hex constants, ref file reads"]
  E --> F["No offence outside object-id.ts"]
```

<a id="ut-git-051"></a>
## UT-GIT-051 — Init and Clone offer the object format and the ref format

**Where:** `tools/new-repository.test.mjs:18` · **Covers:** REQ-GIT-051

`formatSupport` reads which of `--object-format` and `--ref-format` the installed git's help lists, in git 2.56's `--[no-]object-format` spelling too (the first version missed it) and not at all in 2.26's; git 2.98 lists `--ref-storage-format` for the same option. `preselected` reads what git said about an empty repository that it made with no option: `sha1` and `files`, or `sha256` and `reftable` with Git 3.0. For an option that git does not know (it prints it) and for no output it gives nothing, and it keeps a format that it does not know. `initArgs` and `cloneArgs` put the chosen formats before `--` and the directory or URL after it, so a name with a leading dash is not an option. `lsRemoteTarget` prefixes a relative local URL with the parent without normalising it (`/parent/../up/repo`), so that through a real symlinked parent `realpath(3)` of the result is the link target's `../repo`, where `path.resolve` named the lexical sibling (the control); it leaves scheme, transport, scp-like and absolute URLs alone; `refusedTransport` refuses `fd::`. `remoteObjectFormat` reads sha256 or sha1 from the width of the first id `git ls-remote` printed, and null from an empty listing; `cloneFolderName` names the folder as git does. `isPlainCloneName` takes the name that an address gives only when it is one plain name: not `.git` or `.vscode` in any spelling, `..`, a name of a Windows device, a name with a sign that Windows drops, or a name with a dot in front. `isCloneFolderName`, for a typed name, allows the dot in front.

<a id="it-git-051"></a>
## IT-GIT-051 — Init and Clone offer the object format and the ref format

**Where:** `tests/integration/default/new-repository.test.ts:41` · **Covers:** REQ-GIT-051

Initialize Repository with sha256 and reftable picked makes a repository that git reports as `sha256` `reftable`. Both pickers list both formats, and the first, marked item is git's own choice, read from a repository that git makes with no option (sha256 in the sha256Reftable label and with the upcoming git, sha1 otherwise). The target folder sits inside a repository whose local `init.defaultObjectFormat` says the other format: `git init` ignores that, and so must the preselection (the control). With no variable, with each of `GIT_DEFAULT_REF_FORMAT` and `GIT_DEFAULT_REF_STORAGE_FORMAT`, and with both, the first ref format is the one that `git init` itself takes. The global `init.defaultObjectFormat` changes the marked object format. With `GIT_REFERENCE_BACKEND`, `GIT_REF_STORAGE_FORMAT` or `GIT_OBJECT_STORAGE_FORMAT` at a path, nothing is written in that folder and no format is marked (the case prints for which of them `git init` writes there). A dismissed picker leaves no `.git`. A URL starting with `-` (`--upload-pack=…`), also after leading spaces, and an `fd::` URL are refused with an error before any `ls-remote` or `clone` runs (observed through the executor). A parent folder inside a repository whose config sets `core.sshCommand` and an `ext::` `insteadOf` leaves no marker, for an ssh and an https URL: the probes run from a neutral directory (the progress of a URL with a password names it with `***`; the control is 83854143, where `ls-remote` ran in the parent and created both). Clone from a local sha256 remote asks one question, the ref format, shows `sha256` in the picker, and makes a sha256 + reftable clone. Clone of `../remote` into a symlinked parent shows `sha256`, the format of the link target's `../remote` that git clones, not the sha1 decoy beside the link that the lexical resolution read (the control). With `TMPDIR` set to a relative directory that does not exist, Init and Clone each show an error naming it and `TMPDIR`, and no `init`, `clone` or `ls-remote` runs (the control threw ENOENT out of the command). Bare repositories named `.git.git`, `.vscode.git` and `taken.git` (with a folder `taken` in the parent) are cloned by their address: the command asks for the folder, clones nothing without an answer, refuses the same names in the box and after it, and clones into a new name. A folder that is made during the questions after that is left empty, and an error says that it is there. `.github` is offered and used when it is taken.

```mermaid
flowchart LR
  A["Initialize Repository"] --> B["Folder, object format, ref format"]
  B --> C["git init --object-format --ref-format"]
  C --> D["rev-parse says sha256 reftable"]
  E["Clone Repository"] --> F["URL, parent, ls-remote width"]
  F --> G["Ref format only"]
  G --> H["git clone --ref-format"]
```

<a id="ut-git-052"></a>
## UT-GIT-052 — what the extension does not know is never rejected or corrupted

**Where:** `tools/git-future.test.mjs:38` · **Covers:** REQ-GIT-052

A scan of `src/` fails on any string literal naming an `extensions.*` key, which is how a write of one would look; a control shows the pattern matches a planted `git config extensions.objectFormat` argv and not `vscode.extensions`. The empty Changes view of a repository whose status git did not give reads *The changes of {0} could not be read: {1}*, with the message of git. That text has no control or bidirectional characters, and it is cut at 2000 characters.

<a id="it-git-052"></a>
## IT-GIT-052 — what the extension does not know is never rejected or corrupted

**Where:** `tests/integration/default/git-future.test.ts:24` · **Covers:** REQ-GIT-052

In a version-0 repository with `extensions.futureThing = 1` and `[futureSection] futureKey = x`, which git ignores, the repository shows its branch with no warning, and after staging a file `git config --local --list` is unchanged (skipped in the sha256Reftable label, whose repository is version 1). With `core.repositoryformatversion = 1`, git refuses the repository: the row's text is git's `fatal: unknown repository extension found: futurething`, the state has no branch, and the empty Changes view shows the same message. This case runs also with the rule of Windows, where the only git that runs there is the question where the repository is (red before: no row). The config is edited through `--file .git/config`, because plain `git config` refuses such a repository too. The control is main, which read the failed status as an empty one and said nothing.

<a id="ut-git-054"></a>
## UT-GIT-054 — ready for Git 3.0

**Where:** `tools/git-future.test.mjs:74` · **Covers:** REQ-GIT-054

A scan of `src/` fails on `whatchanged`, `name-rev` with `--stdin`, grafts, a git directory's `branches/`, `core.preferSymlinkRefs` and a quoted `master`; a control shows every pattern matches a planted use, and `name-rev --name-only` (which the conflict view uses) does not. `commentStringFrom` takes the last of `core.commentChar` and `core.commentString`, and `#` when neither is set; below git 2.45 it reads `core.commentChar` only. `commentMarkerFor` with an unparsable version returns the marker only when both readings agree (`;`, `#`), and null when `core.commentString` would change it. `verbShadowedBy` names the verb a marker swallows, either way round (`f` fixup, `s` squash, `r` reword, `e` edit, `d` drop, `p` pick, `u` update-ref; `fixup `, `fixup -`, `pick 1`), and none for `#`, `;`, `//`, `auto`. `swallowedLine` finds the exact row git would read as a comment in `buildTodo`'s output, an id-prefix marker such as `pick 1` included. `stripComments` keeps what `git commit -F - --cleanup=strip` kept on git 2.56 for `;`, `//` and `auto`. `parseTodo` reads a todo git wrote with `core.commentChar=;`; read with the old fixed `#` (the control), its comment block was refused as rows the editor cannot show.

<a id="it-git-054"></a>
## IT-GIT-054 — the message editor honours git's comment marker

**Where:** `tests/integration/default/git-future.test.ts:89` · **Covers:** REQ-GIT-054

With `core.commentChar=;` a message committed from the message editor keeps `#123 keep me` and loses `; semi`. With `core.commentString=auto` it keeps every line, as git does. Git 3.0 refuses each command in such a repository, so the case is skipped there after it reads that refusal. The control is main, which stripped `#` lines whatever the config said. A second describe: with `core.commentChar=f`, git itself drops the commit of a written `fixup` row (the control, run with git directly), and the extension refuses Interactive Rebase and Squash Commits, naming the marker and the verb, with HEAD, the tree and the status unchanged. A third case sets `core.commentString` to `fixup ` and then `reword `, markers that extend a verb (the re-review), and both commands are refused with `refs/heads/work` unchanged. A fourth case points `gongjubao.git.path` at a wrapper whose `--version` prints no number and sets `core.commentString` to `fixup `: both commands refuse because the version could not be read, the branch unchanged (the control, main, did not refuse: the case timed out with the rewrite started).

<a id="it-git-053"></a>
## IT-GIT-053 — the sha256Reftable label runs on sha256 + reftable repositories

**Where:** `tests/integration/default/object-format.test.ts:15` · **Covers:** REQ-GIT-053

The `sha256Reftable` tier 2 label runs the whole `default` suite on `tests/workspaces/scratch-sha256`, and its halves `sha256Reftable1` and `sha256Reftable2` on `tests/workspaces/sha256Reftable-1/scratch` and `-2/scratch`; the case knows the label by those folders (it took the halves for a SHA-1 label before, the 0.11.6 release gate of 2026-11-02). That repository and its remote are made with `GIT_DEFAULT_HASH=sha256` and `GIT_DEFAULT_REF_FORMAT=reftable`, and the label sets both for every git the tests run. A test that is SHA-1 by nature skips itself when `GIT_DEFAULT_HASH` is sha256 and says why (none does so far). Measured control: with `GIT_DEFAULT_HASH` left out of the label, this case fails ("the label does not set GIT_DEFAULT_HASH"), and 188 other cases fail with it. This case is the label's control: there, the scratch repository must report `sha256` and `reftable`, both variables must be set, a fresh `git init` must make a sha256 + reftable repository, and `HEAD` must be 64 digits. In every other label it checks that `GIT_DEFAULT_HASH` is not sha256 and skips.

```mermaid
flowchart TD
  A["sha256Reftable label"] --> B["Fixture made with GIT_DEFAULT_HASH and GIT_DEFAULT_REF_FORMAT"]
  B --> C{"Scratch repository is sha256 + reftable?"}
  C -->|"no"| D["Control fails"]
  C -->|"yes"| E["Fresh git init is sha256 + reftable"]
  E --> F["Rest of the default suite runs"]
```

