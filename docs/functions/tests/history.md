# File history, selection history and browsing at a revision — tests

Back to [the reference](../REFERENCE.md#file-history-selection-history-and-browsing-at-a-revision).

<a id="ut-his-002"></a>
## UT-HIS-002 — history follows renames and marks where they happened

**Where:** `tools/history.test.mjs:51` · **Covers:** REQ-HIS-002

Pure checks on the argument list and the parser for file history. The query is `git log --follow` on the current branch by default, adds `--all` only when asked for all branches, and drops `--follow` for a directory. A rename in git's output (status `R100` followed by two paths) is parsed into a `rename` marker with the old and new path, and a commit with a rename plus other changed paths is read without losing step. "History Up to Here" puts its commit after `--end-of-options` and before `--`. An empty stream gives no entries, and a subject containing the field separator survives.

```mermaid
flowchart LR
  A["historyArgs for a path"] --> B["Contains --follow, no --all"]
  C["Fixture log with an R100 record"] --> D["parseHistory"]
  D --> E["rename = from old path, to new path"]
  D --> F["Later commits carry no rename"]
```

<a id="it-his-002"></a>
## IT-HIS-002 — following renames, and tracing a range

**Where:** `tests/integration/default/history-args.test.ts:23` · **Covers:** REQ-HIS-002

Runs against a real git repository: a file is created as `first.txt`, renamed to `second.txt`, edited, then renamed to `third.txt`. Asking for the history of `third.txt` must return all four commits including the original creation, with both renames marked and each naming its old and new path. The same setup checks directory history without `--follow` (and that git itself refuses `--follow` with two pathspecs, as the control), `History Up to Here` returning fewer commits and excluding the newer ones, and a `-L` range trace that crosses the renames on its own. It also exercises the honesty limit of REQ-HIS-011: for content copied in from another file, the trail ends at a file creation that never contained that content, and the replacement is visible as a wholesale replacement. Finally it reads a file and a tree at a revision.

```mermaid
flowchart LR
  A["Create first.txt"] --> B["Rename to second.txt"]
  B --> C["Edit line 2"]
  C --> D["Rename to third.txt"]
  D --> E["Run historyArgs for third.txt in git"]
  E --> F["4 entries, 2 rename markers with old and new path"]
```

<a id="ut-his-003"></a>
## UT-HIS-003 — the strings and commands around history

**Where:** `tools/history.test.mjs:123` · **Covers:** REQ-HIS-003, REQ-HIS-004, REQ-HIS-005, REQ-HIS-020, REQ-HIS-021

A message from the History webview that carries a hash is accepted only when the hash (and an action's `other`) is a commit id: `openRevision` with `HEAD~1`, `activate` with `--output=…`, a command with `main` and a comparison with `other: HEAD` are refused (webharden). Static checks on the wording and data tables: the outside-scope message is "<hash> does not exist in history for <path> in selected branches" with the action "View and show all branches"; the affected-paths title is "Paths Affected by Commit <hash>"; the `HISTORY_MENU` table lists the fourteen verified reference rows in order, with two Ignore in Blame rows after Blame; the Get Version confirmation names both the file and the revision and says changes "will be lost"; the `git show` and `git ls-tree` argument lists terminate options; Get Version's write is `restore --source=<hash> --worktree -- <path>` (S12: through git, which refuses `.git/…` and a path beyond a symlink, where a plain file write did neither). Note that this checks the data table, not the menu a user sees (see the notes).

Two cases added 2026-10-09 (REQ-HIS-004): `historyMenuInvocation` gives each of the fourteen commands the arguments it takes (a commit; a commit and the repository-relative path; a commit and the file URI; the file URI and the commit for Annotate), resolves every row, refuses an id the table does not list, and no longer names `gongjubao.showDiff`; and `isFromHistory` accepts a `command` message only for a listed command.

<a id="ut-his-005"></a>
## UT-HIS-005 — the History row menu is VS Code's own, contributed from the table

**Where:** `tools/history-menu.test.mjs:23` · **Covers:** REQ-HIS-004, REQ-CMD-012

Pure checks on `HISTORY_NATIVE_MENU`. The `webview/context` entries of `package.json` for `webviewSection == historyRow` are exactly the table, in its order and numbered groups, with the `when` clauses that hide Compare without a second revision, the whole-change actions while lines are selected (and the selected-lines ones while none are), and Fixup… and Squash Into… during an operation. Nothing of the drawn menu is lost: every `HISTORY_ACTIONS` action and every `HISTORY_MENU` row (with its whole-commit flag) has an entry. The eight History-only commands are declared with a title and hidden from the palette, and the file-only Copy Diff and Save Patch… say "for This File"; the change's items are in Title Case and the Log's words (Apply This File's Changes, Apply Selected Lines, Revert This File's Changes (I43: the Log's file menu's title for the same revert), Revert Selected Lines, Compare Versions, the last the Log's own title; red on 5da3a459's titles). `historyContext` hands the clauses `historyLines` and `historyCompare`; `historyMenuMessage` turns a clicked entry into the message the drawn menu posted and refuses a command not in the table, a hash that is a revision expression, another view's context, a Compare without a second revision or with a forged one, and line ranges that are empty, reversed, zero or not numbers (the control: the same entry with a good range runs). `isFromHistoryPage` refuses `command` and `action` from the page itself. Red on ffcac11f's manifest: the two manifest cases fail.

<a id="ut-his-006"></a>
## UT-HIS-006 — directory history, history up to here, and one view

**Where:** `tools/history.test.mjs:504` · **Covers:** REQ-HIS-006, REQ-HIS-007, REQ-HIS-013

Checks that directory history is a plain pathspec walk (no `--follow`, the directory last after `--`), that "up to here" places a revision before `--` and adds none otherwise, that two different ranges give two different single `-L` arguments, and that there is exactly one `gongjubao.history` view id in the manifest and one `subject` field in the view source. The last two reflect the withdrawn REQ-HIS-013 and are partly superseded by the tab model (REQ-HIS-023).

<a id="ut-his-010"></a>
## UT-HIS-010 — range history, and its honesty about what it cannot know

**Where:** `tools/history.test.mjs:199` · **Covers:** REQ-HIS-010

Pure checks on range history: the `-L<start>,<end>:<path>` argument, reversed or zero line numbers corrected (ordered, floored at 1), parsing of each revision's header and diff from `git log -L` output, taking the path from the diff header (so renamed files show the path they had then), the terminal "The trail ends here" marker, the "looks like a content move" hint (only when the diff removes and adds with no context), and the cost warning (silent under the threshold, shows a grouped count and mentions cancelling above it; one revision reads *1 revision* and *through it*, two *2 revisions* and *through all of them*: red on `main`, which said *1 revisions*). A copy of a revision's header in a changed line (also after a carriage return) or in a subject starts no revision, and a header with another number of values or without an object ID is left out. The revisions are the same for chunks of any size, and only the revision that still arrives is parsed again with each chunk.

<a id="ut-his-020"></a>
## UT-HIS-020 — remote URLs, in the shapes people really configure

**Where:** `tools/corner-cases.test.mjs:177` · **Covers:** REQ-HIS-020

Despite the ID, this is about parsing a git remote URL for "open on the host" links, not about browsing at a revision. It checks the scp-like `git@host:owner/repo` form, with and without a user, that an `https://host:443/...` URL is not mistaken for scp form, that unparseable input gives null, and that credentials embedded in a remote never reach the browser URL.

<a id="ut-his-022"></a>
## UT-HIS-022 — the following tab tracks the active editor

**Where:** `tools/history-tabs.test.mjs:16` · **Covers:** REQ-HIS-022

Pure tab-state checks. A new state has exactly one tab and it is the following one with no path; with no editor it stays as a tab with no path; it moves with the editor; pinned tabs never move when the following tab does; and tracking is off while a pinned tab is active and on again once the following tab is activated.

<a id="it-his-005"></a>
## IT-HIS-005 — the History row menu runs its commands for that row

**Where:** `tests/integration/default/history-menu.test.ts:49` · **Covers:** REQ-HIS-004

Real VS Code, a file with two commits shown in History. The test sends the message the row menu sends (`{ kind: 'command', command, hash }`) for the **older** commit and reads the effect from outside the extension: Copy Revision Number puts that commit's hash on the clipboard, not the newest; Show Diff opens a diff tab whose right side is that commit's version of the file; Annotate re-annotates the file so line 1 is attributed to that commit. A command the table does not list (`workbench.action.closeAllEditors`) runs nothing: the clipboard keeps the value written before. Not covered: the other ten rows, and Show in VCS Log selecting the commit (the planned row's second half). Since the menu is VS Code's own, and the cases after drive it as VS Code does, `executeCommand(id, context)` with the context the page writes on the right-clicked row (`historyContext`): every command the menu contributes is registered; Copy Revision Number copies the row's hash; Copy Diff for This File copies the followed file's change only while Copy Diff copies the whole commit (`other.txt` too); Blame Revision annotates the row's revision with no text editor in front (as from the webview); Apply This File's Changes, its modal answered Apply, puts the newer commit's change back into the file; Save Patch for This File… writes a patch with the one file (the save dialog and the form answered by stubs); Show File at Revision opens the older text and Show All Affected Files offers `menu.txt`. A forged context (a hash `HEAD~1`, a Compare with no second revision) runs nothing. A history that is cancelled while git prints a revision keeps only the whole revisions. A load that ends after the next one started takes nothing from the newer rows. Red on ffcac11f with the test and `src/core/history/protocol.ts` only (the wiring left out): 8 failing, 4 passing.

<a id="it-his-006"></a>
## IT-HIS-006 — Show All Affected Files lists every path a commit touched

**Where:** `tests/integration/default/history-menu.test.ts:242` · **Covers:** REQ-HIS-005

Real VS Code and real git. For a commit of two files, with the history of one of them on view, the list has both files. For a merge with conflicts, the list has both files, also the one that one side renamed (git gives it the status `RM` and one path). Both cases failed before: the first gave only the file on view, the second gave no file.

<a id="it-his-022"></a>
## IT-HIS-022 — the following tab keeps up while a pinned tab is in front

**Where:** `tests/integration/default/history-restore.test.ts:188`, `tests/integration/default/named-file.test.ts:37` · **Covers:** REQ-HIS-021, REQ-HIS-022

Reproduces a reported defect: pin a file's history, go to the Explorer, open another file, come back, and the following tab was empty. Two files are committed, `gongjubao.showHistory` pins the first, then `readme.txt` is opened. The following tab's path must become `readme.txt`, the pinned tab must still be active and still point at `pinned.txt`, and selecting the following tab must fill with `added readme.txt`. A second case opens `one.txt` and then `two.txt` with Show Diff in the side-by-side tab, which is a webview, so VS Code reports no active text editor (checked first, the control). The following tab must point at `one.txt`, then at `two.txt` after the tab swaps its file; before, it followed nothing while the comparison was in front.

```mermaid
flowchart LR
  A["Show History on pinned.txt"] --> B["Pinned tab is active"]
  B --> C["Open readme.txt in the editor"]
  C --> D["View becomes visible again"]
  D --> E["Following tab path = readme.txt"]
  D --> F["Pinned tab still active, still pinned.txt"]
  E --> G["Select the following tab: rows include added readme.txt"]
```

Get Version (`named-file.test.ts`). Real git; each question is answered with its button. A revision older than the file, a revision that does not exist, and a path that is a folder: one message, no question, and the edited file stays as it was. The control is a revision that has the file. On Linux and macOS a file whose name has a backslash (`dir\a.txt`) gets its old version, and `dir/a.txt` keeps its content. Both failed before: git deleted the file, and the other file was written.

Get Version with a short hash: `ls-tree` and `restore` both get the full ID.

<a id="ut-his-023"></a>
## UT-HIS-023 — a bounded set of pinned tabs

**Where:** `tools/history-tabs.test.mjs:49` · **Covers:** REQ-HIS-023

Pure checks: pin up to the cap of three; a fourth replaces the least recently used (the spec's acceptance); eviction is by last use, not by opening order; re-requesting a pinned file raises its tab instead of adding one; the following tab is never evicted; closing the following tab is refused; closing a pinned tab works; a selection range is a different pinned tab from the whole file but re-requesting the same range raises it; a cap below one still keeps the requested tab.

<a id="e2e-his-023"></a>
## E2E-HIS-023 — the tabs as the Log's filter chips, on one line

**Where:** `tests/ui/history-accordion.test.js:484` · **Covers:** REQ-HIS-023

. In the History accordion's window, a filter chip is built in the Log's own toolbar as `renderFilters` builds it and its computed look read (padding, border, radius, colours, font, height). The History page is then handed three tabs whose paths are longer than any side bar, as the host's `rows` message says them: the three are `.filter-chip`s with the Log chip's look and height (within 1 px), on one line (one top, the row no taller than a chip plus its padding), each path `text-overflow: ellipsis` with its last three characters inside its box and its first outside (cut at the start), each tooltip and text the full `Following: <path>` or path, and a pinned chip's ✕ named `Close <path>`. Back from the Explorer, the real following tab reads `Following: accordion.txt` once. Per DESIGN §11.9, there is at least 2 px between *Following:* and its path; the active (following) chip shows more of its path than either pinned chip; a click on the chip itself (its padding) reaches its tab button; and in Default Dark Modern, Light Modern, High Contrast and High Contrast Light the active chip carries a `0px -2px 0px 0px inset` bar in a colour that is neither transparent nor its own fill, and an inactive chip none. With `E2E_SHOTS` set it saves the injected tabs in the four themes at the side bar's width, and in Dark and Light Modern 500 px wider too. Red on 88b56825: five bare buttons, the chips 36 px high over five lines. The review's cases were red on 6fd350d3: 0 px after *Following:*, the active path 31 px against 47 and 55, the padding click lost, and no bar in any theme (in High Contrast the active and an inactive chip computed the same).

<a id="ut-his-024"></a>
## UT-HIS-024 — history is reachable from where the file is

**Where:** `tools/log-details.test.mjs:668` · **Covers:** REQ-HIS-024

A static scan of `package.json`. Show History must be in the Explorer's Git submenu with no folder-only restriction, so it appears for files and folders. The editor's Git submenu must carry Show History and Show History for Selection, the latter only when `editorHasSelection`. The submenu's first group must be `1_history`.

<a id="ut-his-025"></a>
## UT-HIS-025 — a path resolves without touching the disk

**Where:** `tools/history-resolve.test.mjs:13` · **Covers:** REQ-HIS-025

Pure checks on `repositoryForPath`: a path of a deleted file resolves to its repository and relative path; a nested repository wins over its parent (longest prefix first); the repository root itself resolves with an empty path; a path outside every repository, or one that only shares a string prefix (`/w/appendix` against `/w/app`), is refused.

<a id="it-his-025"></a>
## IT-HIS-025 — history for a file that is no longer there

**Where:** `tests/integration/default/history-row.test.ts:191` · **Covers:** REQ-HIS-025

Two cases in a real VS Code host. A file is committed and then removed; `gongjubao.showHistory` on its (absent) path must list both "doomed arrives" and "doomed leaves". Then a hand-built `gongjubao-rev://<hex root>/<hash>/browsed.txt` URI is passed to Show History and must list "browsed arrives". The spec notes the deleted-file case passes with or without the fix and the revision URI case is the one that was actually broken.

```mermaid
flowchart LR
  A["Commit then git rm doomed.txt"] --> B["Show History on the missing path"]
  B --> C["Rows include arrival and deletion"]
  D["Build an gongjubao-rev URI"] --> E["Show History on the URI"]
  E --> F["Rows include browsed arrives"]
```

<a id="ut-his-026"></a>
## UT-HIS-026 — the repository root in a revision URI

**Where:** `tools/history.test.mjs:560` · **Covers:** REQ-HIS-020, REQ-HIS-026

Checks that a repository root encoded for a URI authority survives VS Code lower-casing it: the round trip works for upper- and lower-cased encodings of several roots (including a Windows path), the encoding is already lower-case hex, and a negative control shows the old base64url encoding does not survive folding.

<a id="it-his-026"></a>
## IT-HIS-026 — a history row opens its change

**Where:** `tests/integration/default/history-row.test.ts:17` · **Covers:** REQ-HIS-026, REQ-HIS-031

Two file revisions are committed, Show History is run on the file, and an `openRevision` message for the newest row is sent to the view. The only assertion is that handling it does not throw. The comment says it "opens the revision it names", but nothing checks that an editor opened (see the notes).

```mermaid
flowchart LR
  A["Two commits of story.txt"] --> B["Show History"]
  B --> C["Rows with hashes"]
  C --> D["receive openRevision for the first row"]
  D --> E["No exception"]
```

<a id="it-his-027"></a>
## IT-HIS-027 — two revisions compare against each other

**Where:** `tests/integration/default/history-row.test.ts:239` · **Covers:** REQ-HIS-027

Three revisions of a file are committed and the history opened. A `compareVersions` action naming the newest and the oldest row must open a diff editor, with the older revision on the left and the newer on the right. A second case sends the action with no `other` revision and requires that no diff opens.

```mermaid
flowchart LR
  A["Three commits of pair.txt"] --> B["Show History"]
  B --> C["compareVersions: newest and oldest"]
  C --> D["Diff tab opens"]
  D --> E["Oldest left, newest right"]
  B --> F["compareVersions without other"]
  F --> G["No diff opens"]
```

<a id="ut-his-028"></a>
## UT-HIS-028 — a command acts on the repository it was invoked from

**Where:** `tools/history-resolve.test.mjs:40` · **Covers:** REQ-HIS-028

Pure checks on `repositoryForCommand`: a repository supplied by the surface is used; with none supplied and exactly one repository, that one is used; with several and none supplied the answer is null (refuse, do not guess); a supplied root the window does not have is ignored (falling back to the single repository if there is one).

<a id="it-his-028"></a>
## IT-HIS-028 — a commit is looked up in its own repository

**Where:** `tests/integration/multi-root/commit-repository.test.ts:16` · **Covers:** REQ-HIS-028

Runs in the multi-root workspace of three repositories, and waits until all three are discovered (control). The commit used is the HEAD of the second repository, never the first, so "the right repository" is a claim that can fail; it used to open the first repository's file ("nonexistent file") because Open at Revision and History Up to Here took `manager.all[0]`. Open at Revision with that hash and a path must open an editor whose text is exactly what `git show <hash>:<path>` prints in that repository. History Up to Here with the same pair must make the History view show that commit. The same lookup serves Show File at Revision and the Log's Revert This File's Changes.

```mermaid
flowchart LR
  A["Three repositories discovered"] --> B["HEAD of the second repository"]
  B --> C["openAtRevision with hash and path"]
  C --> D["Editor text equals git show hash:path there"]
  B --> E["historyUpToHere with hash and path"]
  E --> F["History view shows that commit"]
```

<a id="it-his-020"></a>
## IT-HIS-020 — Open This Commit in New Window

**Where:** `tests/integration/default/commit-worktree.test.ts:108` · **Covers:** REQ-HIS-020

Runs the command on a repository of its own in a folder of the scratch workspace. `vscode.openFolder` is recorded and never run, so no window opens. The cases: a detached worktree beside the repository, named for the commit, that can be edited; the same worktree opened again with its edits; a worktree whose HEAD moved, left alone while the next name is made; a plain folder and a clone under the name, left alone; a linked worktree as the current repository; a submodule, and a git directory kept elsewhere under the name `.git`, where the folder stands beside the checkout; a `commondir` file with backslashes, which git and the extension read differently; a worktree that git still checks out; an empty folder, which stays empty; a parent folder that cannot be written, with git's reason and nothing left behind; values that are not a commit hash, which run nothing. A second group has submodules, one of them with a nested one. Its cases: the initialised ones are filled at the state of the commit, share no objects with the repository and change no configuration; one whose source is gone is named with the reason, and the folder opens; an update command in the configuration does not run, and an address in the commit is not used; Delete Worktree deletes the folder after its question and leaves the repository's own submodules whole; a change or a commit in a submodule stops the delete, and its ignored files are in the question; a `.gitmodules` that gives one name two paths clones nothing; a submodule whose commit its source does not have leaves nothing behind; a checkout that fails half way runs once more; Cancel during a checkout removes the folder and its record and changes no configuration; git holds the folder as `initializing` during the fill, and a failed unlock is said with the command; Delete Worktree deletes one whose fill was interrupted, after its question, and refuses one with an edited or added file in a submodule; a repository deleted while discovery reads it gives no warning of a wrong configuration, and one that is really wrong still does; a relative URL is accepted; a folder deleted during the fill costs no repository around it. Each case also checks that the folders of this window stay as they are.

```mermaid
flowchart LR
  A["Run the command on the first commit"] --> B{"Name free, or a worktree at the commit?"}
  B -->|"free"| C["Detached worktree made"]
  B -->|"at the commit"| D["Same folder, edits kept"]
  B -->|"something else"| E["Left alone, next name made"]
  C --> F["openFolder asked for a new window"]
  D --> F
  E --> F
```

<a id="it-his-029"></a>
## IT-HIS-029 — leaving a commit opened in its own window

**Where:** `tests/integration/default/commit-worktree.test.ts:252` · **Covers:** REQ-HIS-029

Opens a commit in a window of its own, checks that the folder's name ends in the first eight characters of the commit, then runs Delete Worktree on it. The folder and git's record of it must both be gone.

<a id="ut-his-029"></a>
## UT-HIS-029 — the submodules that the user has initialised

**Where:** `tools/submodules.test.mjs:11` · **Covers:** REQ-HIS-020

Reads git's `config -z` and `ls-files` output. A submodule counts as initialised when the configuration has a URL for it; one that is switched off, or whose name leads out of `modules/`, does not count. Gitlinks outside a sparse checkout are left out. The command that fills one has `--checkout`, has no `--init`, and copies the objects of the repository that it refers to. A repository is deleted only inside the record of a linked worktree. A symbolic link on the way and a folder that is not empty are refused. A relative address in `.gitmodules` becomes the one that `git submodule init` makes of it (a table that was measured on git 2.56), and an empty one or one that starts with `-` is refused. The address for a question (a table): the user, the host and the path are kept, the password is hidden, and an address in which a person and git can read different hosts is refused. An `ssh://` user with `%40` and an `@` in the path of `user@host:path` are accepted when the host stays certain. In an address with a host, a bracket, also as `%5B` or `%5D`, is accepted only around an IPv6 host.

<a id="it-his-030"></a>
## IT-HIS-030 — a file chosen in a commit opens its history

**Where:** `tests/integration/default/file-history.test.ts:20` · **Covers:** REQ-HIS-030

Two files with separate commits. The Log is sent the same `openFileDiff` message its webview posts when a changed file is clicked, for `beta.txt`; the History rows must come to show "beta again" and not "alpha again". A second case then selects `alpha.txt` and requires the rows to change, which is the control that makes the first case mean something. The check waits for the rows because the history is deliberately not awaited by the click.

```mermaid
flowchart LR
  A["Log receives openFileDiff for beta.txt"] --> B["Diff opens, History reveals without taking focus"]
  B --> C["Rows show beta again, not alpha again"]
  C --> D["openFileDiff for alpha.txt"]
  D --> E["Rows now show alpha again"]
```

<a id="ut-his-032"></a>
## UT-HIS-032 — at most one revision is open

**Where:** `tools/accordion.test.mjs:16`, `tools/accordion.test.mjs:54` · **Covers:** REQ-HIS-032

Two groups of pure checks. The first covers the accordion state machine: activating a closed row opens it, activating the open row closes it, activating another row moves the opening in one step, the reporter's open-second, close, open-third sequence, an expansion whose commit is not in a new list is dropped, and the row list marks exactly the open row. The second covers what the expanded diff does: the diff is `git diff <hash>^1 <hash> -- <path>` (first parent, so merges are not empty), options are terminated and a path starting with a dash comes after `--`, and revert is the reverse of cherry-pick with nothing else different.

```mermaid
flowchart LR
  A["null"] -->|"activate B"| B["B open"]
  B -->|"activate B"| A
  B -->|"activate C"| C["C open"]
  C -->|"activate B"| B
```

<a id="it-his-032"></a>
## IT-HIS-032 — the accordion, and taking a change out of it

**Where:** `tests/integration/default/history-row.test.ts:59`, `tests/integration/default/history-restore.test.ts:53` · **Covers:** REQ-HIS-032

Driven through the view's own message handler in a real host. In `history-row.test.ts`: opening, closing and moving between rows tracks `openRevision` (starting from nothing as the control); a `revertChange` action on the newest row, its modal answered Revert, puts the older content back in the working tree with nothing staged and no new commit; declined, the modal named "Revert the changes <hash> made to accordion.txt?" and the file is unchanged; with an editor holding unsaved changes to the file, `revertChange` and `cherryPickChange` each warn "accordion.txt has unsaved changes in an editor" and write nothing (patchstale d10, both cases failed on the old code, which wrote the file under the buffer); an action named `rm -rf` is refused and the file is unchanged. In `history-restore.test.ts`: with a stand-in webview view, when the view becomes visible again the extension re-sends the open row's diff (control: opening it first posted exactly one diff), and when no row is open it sends no diff. A later case sends `activate` with revision expressions — `HEAD@{0}`, `:/accordion`, `main^{/accordion}`, `--output=/tmp/x` — and `openRevision` must stay null for each, while a hash still opens its row; on the old code the first expression was accepted and evaluated. In `history-restore.test.ts` also: with a commit of two files open in the history of the first one, showing the second one sends that file's diff after its rows, and the first file's diff that git gives only then is not sent (both red before: no diff came, or the late one did).

```mermaid
flowchart LR
  A["Open a row"] --> B["Diff posted once"]
  B --> C["View hidden then shown"]
  C --> D["Diff sent again, same row still open"]
  E["No row open"] --> F["View shown: rows republished, no diff"]
  G["Revert action on a row"] --> H["Working tree has old content, nothing staged, HEAD unchanged"]
```

<a id="e2e-his-032"></a>
## E2E-HIS-032 — the History accordion

**Where:** `tests/ui/history-accordion.test.js:33` · **Covers:** REQ-HIS-032

Runs in a rendered VS Code window with three committed revisions. It checks that clicking a row puts the diff directly beneath that row with `aria-expanded` and `aria-controls` set and only one row expanded; that a second click collapses it and clicking another row moves the expansion; that an open diff is still filled in after switching to the Explorer and back (not stuck on "Loading…"); that the list is keyboard-operable (one tab stop, ArrowDown, Enter opens); that every row has a descriptive accessible name with `listbox` and `option` roles; and that right-click opens a `menu` whose items are "Cherry-pick this change" and "Revert this change" followed by the fourteen revision items of REQ-HIS-004 in order (Copy Revision Number … New Tag…), Save Patch… split into the four Copy Diff / Save Patch items for This File and for Whole Commit (REQ-SHV-023), with the two Ignore in Blame items of REQ-BLM-034 after Blame (E2E-BLM-034 is the case after). It expected the two alone until 2026-10-09, a day after those items were added. Both menu cases right-click a row as a user does: a real WebDriver click on it first, then the `contextmenu` event (WebDriver's pointer actions deliver nothing to this frame, measured: no event reached the page). The click gives the webview the focus a user's right-click gives it; without it the menu took the focus of an unfocused frame, which lost it at once (logged: `focusout` and the window's `blur` right after opening), and that closes the menu. Since the menu is VS Code's own, read in the workbench (`tests/ui/support/native-menu.js`): the right-click on the second row opens it with "Apply This File's Changes", "Revert This File's Changes" and then every revision item of REQ-HIS-004 under the commands' titles (Copy Revision Number, Copy Diff for This File, Copy Diff, Save Patch for This File…, Save Patch…, Get Version, Show File at Revision, Compare with Local, Show Diff for This Commit, Show Diff in New Window, Show All Affected Files, Blame Revision, the two Ignore in Blame items, Show in VCS Log, Revert Commit, Fixup…, Squash Into…, New Tag…, Copy Commit Link and Open Pull Request, which show on `gongjubao.hasRemote`: the scratch repository has its `origin`), seven separators between its eight groups, and no drawn menu left in the page. The first menu case closes the menu and goes back into the page before it asserts, so a wrong list fails that case alone (t3fix: in the 0.11.18 release run the open menu and the driver outside the page failed the next two cases too, on finding no rows). The last case selects an added line of the open diff and presses Shift+F10 on the row: the same menu opens, its first two items "Apply Selected Lines" and "Revert Selected Lines" (DESIGN §9.1's Title Case). The drawn menu's own cases (its `.ij-menu` look, Home and End, Tab, the click outside) went with it: VS Code's menu does those itself. Red on ffcac11f (the drawn menu): the three menu cases fail, the other six pass. The host's messages for the same open commit in the history of `a.txt` and then of `b.txt` are posted in the page: the panel is empty from the rows of `b.txt` on, stays empty with a late diff of `a.txt`, and then shows the one of `b.txt` (red before: the diff of `a.txt` stayed).

An open row whose diff has not come yet (posted inside the page as the host's own `rows`, the diff 700 ms later) shows no text in its panel, is `aria-busy`, draws nothing at 100 ms and the shared indicator's overlay with *Loading changes…* at 600 ms, and clears when the diff arrives; leaving for the Explorer and back gives the page its real rows again. It failed on 858021d2, where the panel said a bare `Loading…`. The overlay's box lies inside the panel at 600 ms (so the box covered the opened row and the one under it, the waiting panel is 64 px high since); this failed on a89f10a3. The two waits for a filled diff now wait for the panel's content rather than for its text to stop being `Loading…`.

```mermaid
flowchart LR
  A["Click row 2"] --> B["Diff directly beneath row 2"]
  B --> C["Click row 2 again: collapses"]
  C --> D["Click row 3: row 3 expands"]
  D --> E["Explorer and back: diff still filled"]
  E --> F["Keyboard: ArrowDown, Enter opens"]
  F --> G["Right-click: two menu items"]
```

<a id="it-his-033"></a>
## IT-HIS-033 — a revert from history reaches the Changes tree

**Where:** `tests/integration/default/file-history.test.ts:104` · **Covers:** REQ-HIS-033

A file gets two commits; before the action the Changes tree is empty (control). The history is shown and a `revertChange` action is sent for the second commit, its confirmation answered Revert. Immediately afterwards, with no waiting, the Changes tree must list that file. Deliberately no polling, because the requirement is that the refresh happens before the action reports success.

```mermaid
flowchart LR
  A["Two commits, Changes tree empty"] --> B["Show History"]
  B --> C["revertChange on the later commit"]
  C --> D["Changes tree lists reverted.txt at once"]
```

<a id="ut-his-034"></a>
## UT-HIS-034 — re-following when the repositories arrive late

**Where:** `tools/history-tabs.test.mjs:126` · **Covers:** REQ-HIS-034

Pure checks on `shouldRefollow`: it is true when the view is tracking, has an active editor and no subject; false when it already holds a subject (avoids a `git log --follow` per rescan), when nobody is looking, and when no editor is open.

<a id="it-his-035"></a>
## IT-HIS-035 — following a file in a window with several repositories

**Where:** `tests/integration/nested/nested.test.ts:133` · **Covers:** REQ-HIS-035

In the `nested` workspace (three repositories: `app`, `sdk`, `docs`) the test asserts more than one repository is known (control), opens a file in the nested `vendor/sdk` repository, marks the History view visible so it follows the editor, and waits for the view to have rows. It does not call Show History, because that sets the repository itself and always worked.

```mermaid
flowchart LR
  A["Three repositories discovered"] --> B["Open vendor/sdk/client.ts"]
  B --> C["History view set visible"]
  C --> D["Following tab resolves repository by locate"]
  D --> E["Rows appear, not an empty list"]
```

<a id="ut-perf-012"></a>
## UT-PERF-012 — the first screen is bounded, and parsed once

**Where:** `tools/history.test.mjs:600` · **Covers:** REQ-PERF-012

Pure checks on the bounded first page. The first page is 500 revisions and the query asks for 501 (one more than shown, so "exactly 500" can be told from "500 and more"). Parsing a stream in chunks of any size, with boundaries inside records and fields, gives exactly the result of one parse of the whole. A record not yet fully received is held back. Each byte is parsed once, counted rather than timed, against the quadratic cost of the earlier approach. An empty stream and a single partial record are handled. A revision that cannot be read is counted, because the limit counts it too.

<a id="it-his-003"></a>
## IT-HIS-003 — file history is the current branch until every branch is asked for

**Where:** `tests/integration/default/history-scope.test.ts:53` · **Covers:** REQ-HIS-003

`scoped.txt` is committed on `main`, then changed on a branch `elsewhere` that `main` does not contain. **Show History** lists `main`'s commit and not the other; **Show All Branches in History** (the title bar's only one of the pair) resolves to `allBranches` and the other branch's commit appears; the title bar then shows **Show Current Branch in History**, which resolves to `currentBranch` and it is gone. The titles are read as a menu shows them: the manifest's items in the view's title menu whose `when` holds over the published context keys (`shownTitles`, DESIGN.md D12). Before 2026-10-09 there was no way to ask for every branch.

<a id="it-his-004"></a>
## IT-HIS-004 — Show History for a commit outside the current branch says so and offers every branch

**Where:** `tests/integration/default/history-scope.test.ts:82` · **Covers:** REQ-HIS-003

The same two branches; `gongjubao.showHistory` is run with the file and a commit, as the Log's changed-files pane runs it. The control: `main`'s own commit produces no warning. The other branch's commit produces one warning naming its short hash and `scoped.txt`; answering **View and show all branches** widens the scope and the commit is among the rows. Dismissing it leaves the current-branch rows.

## Planned tests, not implemented

These IDs appear in the requirements' traceability but no test block with that ID exists in the code.

| ID | Requirement | What it would test |
|---|---|---|
| IT-HIS-001 | REQ-HIS-001 | Show History on a file with 40 commits lists 40 entries |
| IT-HIS-007 | REQ-HIS-006 | Directory history lists commits touching anything beneath the folder |
| IT-HIS-008 | REQ-HIS-007 | History Up to Here opens a file's history truncated at the commit |
| IT-HIS-010 | REQ-HIS-010 | Selecting lines 10 to 20 and running Show History for Selection lists only commits that changed the range, each with its diff |
| E2E-HIS-010 | REQ-HIS-010 | The selection history flow in a rendered window |
| IT-HIS-011 | REQ-HIS-011 | A range moved in from another file ends with the terminal marker rather than truncating silently |
| IT-HIS-012 | REQ-HIS-012 | Range history on a large file streams within 1 s, shows progress and can be cancelled |
| IT-PERF-012 | REQ-HIS-012 | Performance of the bounded first screen in a large repository |
| IT-HIS-013 | REQ-HIS-013 | Withdrawn requirement (superseded by REQ-HIS-023); no test is expected |
| IT-HIS-023 | REQ-HIS-023 | Following tab and pinned tab cap through the real view (only the pure tab logic, UT-HIS-023, exists) |
| E2E-HIS-024 | REQ-HIS-024 | Right-clicking a file, a folder and a selection offers the history commands in a rendered window |
| E2E-HIS-030 | REQ-HIS-030 | Selecting a file under a commit reveals the Commit container with that file's history, in a rendered window |
| IT-HIS-034 | REQ-HIS-034 | Reload the window and the restored editor's history shows without touching another editor |
