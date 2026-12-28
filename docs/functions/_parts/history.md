## File history, selection history and browsing at a revision

**Requirements:** REQ-HIS-001, REQ-HIS-002, REQ-HIS-003, REQ-HIS-004, REQ-HIS-005, REQ-HIS-006, REQ-HIS-007, REQ-HIS-010, REQ-HIS-011, REQ-HIS-012, REQ-HIS-013, REQ-HIS-020, REQ-HIS-021, REQ-HIS-022, REQ-HIS-023, REQ-HIS-024, REQ-HIS-025, REQ-HIS-026, REQ-HIS-027, REQ-HIS-028, REQ-HIS-029, REQ-HIS-030, REQ-HIS-031, REQ-HIS-032, REQ-HIS-033, REQ-HIS-034, REQ-HIS-035

**Tests:** UT-HIS-002, IT-HIS-002, UT-HIS-003, UT-HIS-006, UT-HIS-010, UT-HIS-020, UT-HIS-022, IT-HIS-022, UT-HIS-023, E2E-HIS-023, UT-HIS-024, UT-HIS-025, IT-HIS-025, UT-HIS-026, IT-HIS-026, IT-HIS-027, UT-HIS-028, IT-HIS-028, IT-HIS-020, IT-HIS-029, UT-HIS-029, IT-HIS-030, UT-HIS-032, IT-HIS-032, E2E-HIS-032, IT-HIS-033, UT-HIS-034, IT-HIS-035, UT-PERF-012, IT-HIS-005, IT-HIS-006, IT-HIS-003, IT-HIS-004

The History view answers "what happened to this file, directory or block of lines". It lives in the Commit container, next to Changes, and is a webview rather than a tree: each revision is a row that expands its own diff in place. The same area also covers browsing a whole repository as it was at a commit, and writing a file's old content back into the working tree.

### Opening a history

| Action | Where |
|---|---|
| **Show History** | Command Palette; right-click a file or folder in the Explorer, then Git; right-click in the editor, then Git (file scheme only); "Show History" on a file in the log's changed-files pane |
| **Show History for Selection** | Command Palette; right-click in the editor with a selection, then Git |
| **History Up to Here** | Command Palette only, and only with arguments from another surface (see the notes) |
| Select a file inside a commit in the Log | History retargets to that file's **whole** history and the Commit container is revealed (REQ-HIS-030) |

- **File history** runs `git log --follow --name-status` for one path. A rename is marked on the commit where the path changed, with both the old and the new path (a "→" marker with the paths as its tooltip). The walk spans every lifetime of the file.
- **Directory history** (Show History on a folder) drops `--follow`, because git needs exactly one pathspec for it and a directory's renames are not what is asked for. It lists every commit touching anything beneath the folder.
- **History Up to Here** is the same query bounded above by a commit, so it lists the file's history from that commit backwards.
- **Deleted files and revision URIs work.** The repository is resolved from the known repository roots and the path, never from whether the file is on disk, so the history of a deleted file includes the deletion. The same resolution accepts the `gongjubao-rev:` URIs this extension creates (REQ-HIS-025).
- **The repository is the one the request came from** (REQ-HIS-028, REQ-HIS-035). With several repositories open and nothing to go on, a command refuses rather than using the first repository. A command given a commit and a path (Open File at This Revision, Show File at Revision, History Up to Here, and the Log's Revert This File's Changes) asks git which repository has that commit (`git cat-file -e <hash>^{commit}`), trying the Log's repository first, so a commit from the second repository opens that repository's file and history (IT-HIS-028). If no repository has the commit, nothing happens. Following the active editor carries the repository it was found in, so a window with several repositories (nested or multi-root) shows history instead of an empty list.
- **First screen is bounded.** The view asks git for 500 revisions (plus one to detect "more"). If git had more, the list ends with a button "Showing the first N revisions — load more"; each press asks for four times as many. A truncated list is never presented as a whole one (REQ-PERF-012, REQ-LOG-102).
- **Current branch by default; every branch on request** (REQ-HIS-003). The `source-control` icon in the History view's title bar (**Show All Branches in History**) switches the query to `--all`; while it is on, the title bar shows the `git-branch` icon of **Show Current Branch in History** in its place, which switches back (DESIGN.md D12); while it is on, the view's description reads "all branches". **Show History** on a file in the Log's changed-files pane also names the commit it was chosen in: when the current branch does not contain that commit (`git merge-base --is-ancestor`), a warning says "<hash> does not exist in history for <path> in selected branches" with **View and show all branches**, which widens the scope. A commit the branch contains but older than the rows loaded so far is not reported.
- **Rows stream in.** Revisions appear while git is still walking; a progress notification ("History for ...") is cancellable. An empty result says "No commits touch this path in the current scope."; with nothing to follow it says "Open a file and run Show History."

### Tabs: one following, a few pinned

- The **Following** tab is permanent and cannot be closed. While the History view is visible and the Following tab is in front, it shows the history of the active editor's file and updates on every editor change. When no editor is open it shows its empty state.
- Histories you ask for by name (Show History, Show History for Selection, History Up to Here) open as **pinned tabs**. At most 3 are pinned; asking for a fourth replaces the least recently used. Re-requesting a pinned file or range raises its tab instead of adding one. A selection history is a different tab from the whole-file history of the same path.
- Every tab is drawn as the Log's filter chip (the same `.filter-chip` rule in `base.css`), all on one line: a path too long for the view is cut at its start with an ellipsis so the file name stays, and the full text (`Following: <path>`, or the pinned path) is the tab's tooltip and accessible name. Too many tabs for the line, every chip gives way, path first, the active chip last (the others shrink three times as fast), and the row clips instead of wrapping. The active tab is drawn as a pressed toggle with a 2 px bar along its bottom (DESIGN §11.9), which is what marks it in the high contrast themes; a click anywhere on a chip but its ✕ selects the tab.
- Pinned tabs have a ✕ inside the chip to close them. A pinned tab never follows the editor. While a pinned tab is in front no `git log` runs for the following tab, but its target still moves, so selecting it later shows the file that is open now.
- Nothing is queried while the view is hidden. After a window reload, once the repositories are discovered, the Following tab re-resolves the restored editor (REQ-HIS-034), but only when it has no subject yet, so ordinary rescans do not re-run `git log`.

```mermaid
flowchart TD
  A["View becomes visible"] --> B["Following tab: resolve the active editor"]
  B --> C{"Pinned tab in front?"}
  C -->|"yes"| D["Move the Following target only, no git log"]
  C -->|"no"| E["git log --follow for the file"]
  E --> F["Rows stream into the list"]
  G["Show History or Show History for Selection"] --> H["Pin a tab, evict the least recently used past the cap"]
  H --> E
  I["Repositories discovered late"] --> J{"Tracking, editor open, no subject?"}
  J -->|"yes"| B
  J -->|"no"| K["Do nothing"]
```

### Show History for Selection

Runs `git log -L <start>,<end>:<path>` for the selected lines, or for the caret's line when nothing is selected. Each entry shows the commit and the range's diff at that revision, and `-L` follows renames by itself.

- **Warning before an expensive run.** The view first counts the commits touching the file (`git rev-list --count HEAD -- <path>`). If it exceeds `gongjubao.history.rangeWarningThreshold` (default 1000) a warning offers **Trace Anyway**; anything else cancels.
- **Honest about its limits.** The list always ends with a terminal row: "The trail ends here. `git log -L` follows a range through one file's history and does not follow content moved in from another file, so earlier history may exist elsewhere." It cannot be expanded. A revision that removes every line of the range and adds different ones is labelled "(replaced the whole range)" as a hint, not a conclusion.
- Runs with progress and is cancellable; rows appear as git emits them.

```mermaid
flowchart TD
  A["Select lines, choose Show History for Selection"] --> B["Count commits touching the file"]
  B --> C{"More than the threshold?"}
  C -->|"yes"| D["Warn: Trace Anyway"]
  D -->|"declined"| X["Stop"]
  D -->|"Trace Anyway"| E["Pin a range tab"]
  C -->|"no"| E
  E --> F["git log -L streams revisions"]
  F --> G["Rows with a diff each"]
  G --> H["Terminal row: the trail ends here"]
```

### Reading a history: the accordion

- **Click a row** (or Enter or Space) to expand that commit's diff against its first parent for the file shown, directly beneath the row. Click it again, or press Escape, to collapse. Opening another row closes the open one, so at most one is open. A commit that did not touch the file shows "<path> was not changed by <hash>." instead of an empty panel. When the view goes to another file and that file's history has the open commit too, the row stays open and shows the change to that file.
- The diff is `git diff <hash>^1 <hash> -- <path>`, so a merge row shows what the merged branch brought in.
- **Right-click a row** (or the Menu key, or Shift+F10) to open the context menu. Since it is VS Code's own menu, so it can reach past the view's edge and looks like every other: `webview/context` contributions over the row's `data-vscode-context` (`historyContext`: the row, whether lines are selected, the second revision marked), in groups VS Code separates, each item with its command's title and key. An item the row cannot run is hidden (Compare without a second revision; Fixup… and Squash Into… while a rebase, merge, cherry-pick or revert is in progress). It first expands the row, then offers:
  - **Apply This File's Changes** and **Revert This File's Changes** (the Log's file menu's word for the same revert): apply the commit's change to the file, or its reverse, into the working tree. With lines selected in the expanded diff they read **Apply Selected Lines** and **Revert Selected Lines**, and only those lines are applied. They run the Log's file menu's implementation (`applyCommitChange`, `src/patch/partial.ts`), so they behave as there: refused while an editor holds unsaved changes to the file (its next save would overwrite what git wrote), the patch checked with `git apply --check` ("Cannot apply <path>: <git's line>"), then a modal asks "Apply the changes <hash> made to <path> to the working tree? …" or "Revert the changes <hash> made to <path>? …" ("the selected lines of the changes" with lines selected), and only Apply or Revert writes: an **unstaged** working-tree change, never a commit. The refresh of the Changes tree, gutter and open comparisons happens before the status bar says "Reverted this change in <path>" or "Applied this change to <path>" (REQ-HIS-033); the Log's two items say the same since I44.
  - **Compare Versions** (the Log's title for the same compare): only offered once a second row has been marked with Ctrl/Cmd-click. Opens a diff of the file between the two commits, oldest on the left whichever order they were marked in. With only one revision chosen it says "Ctrl-click a second revision to compare it with this one."
- Arrow keys, Home and End move between rows; one row is in the tab order; each row's accessible name carries subject, author, date and hash.
- The open row survives the view being hidden and shown again: the extension re-sends its diff, so it does not stay waiting. While a diff is on its way its panel is empty, and from 300 ms the shared indicator draws its overlay with *Loading changes…* (DESIGN §8.1).
- Below a separator, the same menu offers **REQ-HIS-004's fourteen actions**, and the two of REQ-BLM-034 after Blame Revision, for that row's commit and the followed file: Copy Revision Number, Copy Diff for This File, Copy Diff (the whole commit), Save Patch for This File… and Save Patch… (the whole commit) (or to every file, as `git format-patch`, to the clipboard or a.patch file; see Stash and patches), Get Version, Show File at Revision, Compare with Local, Show Diff for This Commit (that commit's change to the file, `gongjubao.showCommitDiffForFile`), Show Diff in New Window (the diff in a new editor group), Show All Affected Files, Blame Revision (the file annotated as of that commit; the file is opened first), Ignore in Blame: Add to Ignore-Revs File and Ignore in Blame for This Session (see Blame; a revision the ignore-revs file lists reads *ignored by blame* before its subject), Show in VCS Log, Revert Commit, Fixup…, Squash Into… and New Tag…, and, when a repository has a remote, Open Commit on Remote, Copy Commit Link (REQ-EDT-056: see Editor, *Open a commit on remote*) and Open Pull Request (REQ-EDT-057, see Editor, *Open pull request*). Each runs the extension's own command with the arguments that command takes (`historyMenuInvocation` in `src/core/history/protocol.ts`). The items the History alone has (the change's two actions and their selected-lines forms, Compare Versions, Copy Diff for This File, Save Patch for This File…, Blame Revision) are History-only commands, hidden from the palette (`HISTORY_NATIVE_MENU`). VS Code hands the clicked item the row's context; `historyMenuMessage` checks it as a page message is checked and refuses a command the table does not hold, a hash that is not one, lines that are not ranges and a Compare with no second revision; the page itself can no longer post a menu item (`isFromHistoryPage`, REQ-CMD-012). The drawn items' tooltips are gone with the drawn menu (VS Code's menu has none); what they explained is in the message after the action: Copy Diff's status bar adds *paste it into git am or git apply*, Ignore in Blame for This Session says how long it lasts and that nothing is written (DESIGN §7.4). Built 2026-10-09: the table existed and the menu offered only the three actions above, three rows naming the wrong command besides.

```mermaid
flowchart TD
  A["Click a row"] --> B{"Same row already open?"}
  B -->|"yes"| C["Collapse"]
  B -->|"no"| D["Collapse the open row, expand this one"]
  D --> E["git diff hash^1 hash for the file"]
  E --> F["Diff shown beneath the row"]
  F --> G["Right-click: Apply This File's Changes or Revert This File's Changes"]
  G --> U{"Unsaved changes to the file in an editor?"}
  U -->|"yes"| V["Warning: save or revert them first; nothing written"]
  U -->|"no"| H["git apply --check"]
  H -->|"fails"| I["Error: Cannot apply or revert the file"]
  H -->|"passes"| Q{"Modal: Apply or Revert?"}
  Q -->|"declined"| W["Nothing written"]
  Q -->|"confirmed"| J["git apply into the working tree, unstaged"]
  J --> K["Refresh Changes tree, then status bar message"]
```

### Show All Affected Files

**Show All Affected Files** lists every path a commit touched in a Quick Pick titled "Paths Affected by Commit <hash>"; picking one opens that path's history. Palette title, or Alt+Shift+A while the History view is focused. The commit is the argument if one is given, otherwise the Log's selected commit. For a merge with conflicts, the list has the files whose result is not the content of a parent, as in the Log's changed files.

### A commit in its own window

- **Open This Commit in New Window** (from the Log's commit menu, Browse group, or the palette with the Log's selected commit) makes a detached git worktree at the commit and opens it in a new window. The folder stands beside the main checkout and is named `<repository>-<first 8 of the commit>`, for example `myrepo-1a2b3c4d`. It is a normal folder: you can edit it, and **Delete Worktree…** in the Worktrees view removes it. The submodules that you have initialised are filled in it at the state of that commit, nested submodules too, with the addresses from your own repository. This can use the network. The notification shows the progress and has **Cancel**, which removes the new folder again and opens nothing. A submodule that cannot be filled stays empty: the window opens, and a message names the submodule and the reason. Nested repositories that are not submodules are not checked out in it. **Delete Worktree…** deletes the submodules with the folder, but refuses while one of them has a change or a commit that is on no remote. The folder is locked with the reason `initializing` while its submodules are filled. When the window ends before that is done, **Delete Worktree…** still deletes the folder: its question says that it is not finished, and that edits in a submodule whose checkout did not end are deleted too. It refuses when a file in a submodule was edited or added since. When the folder cannot be unlocked after the fill, a message says it and gives the command. VS Code trusts the new folder when you trusted its parent folder. Then the tasks and settings of that commit apply in the new window.
- A worktree that the command made before is opened again, with its edits, while its HEAD is the commit. When it stands on another commit by now, git has not finished its checkout, or the name belongs to something else, that folder is left alone and the next name is used (`-2`, `-3`, …). When git cannot make the worktree, an error gives the reason and no window opens.
- **Show File at Revision** and **Open File at This Revision** open one file's content at a revision in a read-only editor. Both are the same function and take a hash and a path from the surface that invokes them (the Log's changed-files menu and the History's row menu offer Show File at Revision); invoked bare from the palette they do nothing.
- The repository is encoded in the URI authority as hex, because authorities are lower-cased by VS Code; the earlier base64url encoding made every revision URI fail with "Unable to resolve nonexistent file".

```mermaid
flowchart LR
  A["Open This Commit in New Window"] --> B["Find the repository that has the commit"]
  B --> C{"A finished worktree under this name with HEAD at the commit?"}
  C -->|"yes"| F["Open it in a new window"]
  C -->|"no"| D["git worktree add --detach, first free name"]
  D -->|"made"| G["Fill the initialised submodules, name those that stay empty"]
  G --> F
  D -->|"refused"| E["Error with git's reason"]
```

### Get Version

**Get Version** overwrites a working-tree file with its content at a revision. It needs a hash and a path from the calling surface and does nothing from a bare palette invocation.

- Refused in an untrusted workspace.
- The path must stay inside the repository and the hash must be a commit hash; otherwise it warns "Get Version was not started: … is outside the repository. Nothing was changed."
- A confirmation over the History, else a **modal** (REQ-NTF-021), names both the file and the revision and warns that local changes will be lost. The only button is **Overwrite**. When the file or HEAD changed while it was open, the file stays.
- Before the question, `git ls-tree` says if the revision has a file at the path. If not, or if git cannot say, a warning names the path and the revision, and nothing is changed. A row that is older than a rename has no file at the new path.
- A short hash is resolved to its full ID once, before the check and the question.
- git writes the file: `git restore --source=<rev> --worktree --overlay`. The index stays. If git fails, "Could not read <path> at <rev>" is shown and the file is left untouched. Then the repositories are rescanned.

```mermaid
flowchart TD
  A["Get Version with hash and path"] --> B{"Trusted workspace?"}
  B -->|"no"| X["Refuse"]
  B -->|"yes"| C{"Path inside the repository, valid hash?"}
  C -->|"no"| W["Warn: Get Version was not started"]
  C -->|"yes"| H{"A file there at the revision?"}
  H -->|"no, or git cannot say"| W
  H -->|"yes"| D["Question: Overwrite file with its content at revision?"]
  D -->|"cancel"| Y["Nothing changes"]
  D -->|"Overwrite"| E["git restore --source=revision --worktree --overlay"]
  E -->|"fails"| F["Error, file untouched"]
  E -->|"ok"| G["File written, rescan"]
```

### Settings

| Setting | Default | Effect |
|---|---|---|
| `gongjubao.history.rangeWarningThreshold` | 1000 | Revisions in a file above which Show History for Selection warns first |

### Workflow

```mermaid
flowchart TD
  A["Show History, or the Log selects a file"] --> B["Resolve repository and path, disk not needed"]
  B --> C["Pinned tab, or Following tab"]
  C --> D["git log --follow, 500 revisions at a time"]
  D --> E["History rows"]
  E --> F["Click: diff expands under the row"]
  F --> G["Cherry-pick or Revert into the working tree"]
  E --> H["Ctrl-click two rows: compare versions"]
  E --> I["Load more: four times as many"]
```
