## Commit, staging and rollback

**Requirements:** REQ-CMT-001, REQ-CMT-002, REQ-CMT-003, REQ-CMT-010, REQ-CMT-011, REQ-CMT-012, REQ-CMT-013, REQ-CMT-014, REQ-CMT-015, REQ-CMT-020, REQ-CMT-021, REQ-CMT-022, REQ-CMT-023, REQ-CMT-024, REQ-CMT-025, REQ-CMT-026, REQ-CMT-030, REQ-CMT-031, REQ-CMT-032, REQ-CMT-040, REQ-CMT-041, REQ-CMT-042, REQ-CMT-043, REQ-CMT-044, REQ-CMT-045, REQ-CMT-046, REQ-CMT-047, REQ-CMT-048, REQ-CMT-050, REQ-CMT-051, REQ-CMT-052, REQ-CMT-053, REQ-CMT-054, REQ-CMT-055, REQ-CMT-056, REQ-CMT-057, REQ-CMT-058, REQ-CMT-060, REQ-CMT-061, REQ-CMT-070, REQ-CMT-071, REQ-CMT-072, REQ-CMT-073, REQ-CMT-074, REQ-CMT-075, REQ-CMT-080, REQ-CMT-081, REQ-CMT-082, REQ-CMT-083, REQ-CMT-084, REQ-CMT-090, REQ-CMT-091, REQ-CMT-092, REQ-CMT-093, REQ-CMT-095, REQ-CMT-096, REQ-CMT-097, REQ-CMT-098, REQ-CMT-099, REQ-CMT-100, REQ-CMT-101, REQ-CMT-102, REQ-CMT-103, REQ-CMT-104, REQ-CMT-105, REQ-CMT-106, REQ-CMT-110

**Tests:** UT-CMT-010, UT-CMT-011, UT-CMT-012, UT-CMT-013, UT-CMT-014, UT-CMT-020, UT-CMT-021, UT-CMT-022, UT-CMT-024, UT-CMT-026, UT-CMT-030, UT-CMT-031, IT-CMT-032, UT-CMT-040, UT-CMT-041, UT-CMT-042, UT-CMT-044, UT-CMT-045, UT-CMT-046, UT-CMT-047, UT-CMT-051, UT-CMT-052, UT-CMT-053, UT-CMT-054, IT-CMT-054, UT-CMT-055, UT-CMT-056, UT-CMT-057, UT-CMT-058, UT-CMT-060, UT-CMT-061, UT-CMT-070, UT-CMT-071, UT-CMT-072, UT-CMT-073, UT-CMT-074, UT-CMT-076, IT-CMT-021, IT-CMT-022, IT-CMT-023, IT-CMT-030, IT-CMT-050, IT-CMT-015, IT-CMT-051, IT-CMT-078, IT-CMT-012, E2E-CMT-012, IT-CMT-043, IT-CMT-080, E2E-CMT-022, E2E-CMT-043, E2E-CMT-084, IT-CMT-072, IT-CMT-075, UT-CMT-082, IT-CMT-082, E2E-CMT-082, IT-CMT-084, UT-CMT-048, IT-CMT-048, IT-CMT-044, UT-CMT-090, UT-CMT-091, E2E-CMT-091, IT-CMT-090, E2E-CMT-090, UT-CMT-093, IT-CMT-093, UT-CMT-095, IT-CMT-095, E2E-CMT-095, UT-CMT-096, IT-CMT-096, E2E-CMT-096, UT-CMT-097, E2E-CMT-097, UT-CMT-098, IT-CMT-098, E2E-CMT-098, UT-CMT-099, IT-CMT-099, E2E-CMT-099, UT-CMT-100, IT-CMT-100, E2E-CMT-100, UT-CMT-101, IT-CMT-101, E2E-CMT-101, UT-CMT-102, IT-CMT-102, E2E-CMT-102, UT-CMT-103, E2E-CMT-103, UT-CMT-104, E2E-CMT-104, E2E-CMT-105, UT-CMT-106, IT-CMT-106, E2E-CMT-106, UT-CMT-110, IT-CMT-110, E2E-CMT-110

This is the part of the extension that turns working-tree edits into commits: it shows what changed, stages and unstages it, builds the commit message, runs the commit (in one repository or several), and discards changes on request. The Git index is the only model. Nothing here keeps its own list of "included" files or changelists, so everything the view shows can be checked with `git status` in a terminal (REQ-CMT-020).

The **Changes** view lives in the **Commit** activity-bar container (view id `gongjubao.changes`). Under it sits the **Message** view (`gongjubao.message`, a webview), then History. The message is typed there or in an ordinary editor document; both edit the same message (see [The commit message](#the-commit-message)).

### The Changes tree

Since the view is a **webview page** that draws the tree (REQ-CMT-090): the rows, their words, menus and click commands are still the tree model's (`ChangesView`), the page draws them and sends back what you do. Staged sits on a band tinted with the *added* colour, as strongly (up to 14 %) as keeps every text on it at 4.5:1 in your theme; only the statuses of the files staged now count (A), so with only modified files staged it is 14 % in Light Modern and High Contrast, and it fades back when a file whose colour is already near that ratio is staged (added in Light Modern, deleted in High Contrast), with a thin line in that colour between it and the section after it (REQ-CMT-091). A file's name is in its status colour, as in VS Code's own Source Control view; *Resolve Conflicts* and *Continue* keep the native tree's action-row look (D13 A): a coloured glyph and the whole label highlighted. Rows are 22 px with the native tree's indents and indent guides on hover; in a narrow side bar the name gives way with an ellipsis, then the inline actions, and the status letter stays. With no changes, the links are buttons, as in a welcome view. The right-click menu is VS Code's own webview menu (`webview/context`), with the entries and conditions the tree's menu had. The keys are a tree's: Up/Down (Shift extends the selection), Home/End, PageUp/PageDown, Left closes a row or goes to its parent, Right opens it or goes to its first child, Enter opens, Space stages or unstages the row, Ctrl+A selects every row, and typing jumps to the next row whose name starts with what was typed in the last second. Ctrl/Shift+click select as in a list. A screen reader reads an ARIA tree: each row's name, status and description, its level and position, open or closed, selected, and its staging as checked, unchecked or *mixed* (`aria-checked`; the box itself is gone, REQ-CMT-096). There was no drag and drop in the tree and there is none in the page.

The tree has up to four top-level sections, in this order: **Staged (n)**, **Unstaged (n)**, **Unversioned Files**, **Ignored Files**. Ignored Files only appears after you turn on **Show Ignored Files** (view title menu; while they show, the menu offers **Hide Ignored Files** instead, DESIGN.md D12). A comparison that covers several files (Compare with Local on a commit, two commits, a branch) adds a **Compared** section above them, listing its files; see *A multi-file change is listed in the Changes view* in the diff section.

| Facet | Behaviour |
|---|---|
| Grouping | Directories, over one path space covering every open repository. A chain of single-child directories collapses into one row (`app/src/commit`). The repository is not a grouping: it is a root row (see *Repository roots* below), and a row carries no repository name. |
| Folding | Every section and folder opens expanded (REQ-CMT-080). A folder that holds more than 100 changed files, counted over everything under it, starts folded with its count beside its name, `(192)`, and so does every folder above it. Expanding or folding a row (its chevron, or Left and Right) is kept per row across refreshes; a folder that grows past 100 starts folded again (its row id changes when it crosses the bound). |
| Flatten | **View as List** (view title menu, while the tree groups by directory, the default) switches to a plain sorted list of paths; the menu then offers **View as Tree**, which folds it back (named *Flatten Changes Tree* before DESIGN.md D12). |
| Layout | Two layouts, switched by two entries of the view's `…` menu, the current one marked and kept across restarts (REQ-CMT-101): **Sections first** (B), Staged, Unstaged and Unversioned Files at the top and under each a root row per repository; **Repository first** (A), a root row per repository at the top and under it that repository's own sections. The setting `gongjubao.changes.groupByRepository` no longer exists. |
| Row | The checkbox, then the file or folder icon of your file icon theme (`workbench.iconTheme`, resolved as VS Code does: file name, extensions longest first, language, default; the theme's light or high contrast section in such a colour theme; REQ-CMT-093), or a plain file, folder or submodule glyph with no theme or `null`, the name, and the status letter once, at the right end, in the status colour (REQ-CMT-081, and drawn twice at the end, `M, M`). On hover or keyboard focus a row shows its actions as icons, each with its command (and key) as the tooltip: an unstaged file **Rollback** (discard icon), **Stash…** (archive) and **Stage** (+); a staged file **Rollback** and **Unstage** (−); an unversioned file **Delete…** (trash; after the delete, the status is read again at once, so only the files that could not be deleted keep their rows) and **Stage**; a folder or section row the same for what is under it; a conflicted row its merge actions (see Conflicts); an ignored row only Show Local Version. First on every file row whose file is in the working tree comes **Open File** (go-to-file icon: a page with an arrow into it; it runs Show Local Version), which opens the file in a text editor, as VS Code's Source Control puts its Open File first (REQ-CMT-098, an icon just like staging or revert"*); a file deleted from the disk or staged as deleted (`file.missing`, `file.deleted…`) and a delete/modify conflict (`file.conflicted.deletion`) have none. **Delete…** is refused in an untrusted workspace; otherwise it asks first, as the Explorer's Delete does (*Are you sure you want to delete 'x'?*, *You can restore it from the Trash.*, **Move to Trash**), then moves the file, or every unversioned file under a folder or section row, to the trash; it is also in the row's right-click menu, after Rollback. |
| Status badge | One or two characters plus a theme colour, also applied to Explorer rows and editor tabs through a file decoration provider, which stands back while VS Code's built-in Git decorates the same files, so one letter shows. The settings are the only signal (`git.enabled` and `git.decorations.enabled` both on; asking whether that extension is installed is what REQ-ARC-003 forbids, as for the gutter markers), so with the built-in Git extension disabled while `git.enabled` stays on no letter is drawn. The letters: `M` Modified, `A` Added, `D` Deleted, `R` Renamed, `C` Copied, `?` Unversioned, `!` Ignored, `U` Merged with Conflicts, `D!` Deleted from filesystem. A file deleted in the index (`D.`) and one merely gone from disk (`.D`) are deliberately different. |
| A partly staged file | A file staged and then edited again (`MM`, `AM`) shows once, under Staged (REQ-CMT-092, one in each section). Since (REQ-CMT-096, just different color"*) its row sits on Staged's band in the theme's modified colour (`gitDecoration.modifiedResourceForeground`, yellow in the dark themes, ochre in the light ones) instead of the added colour, as strong as keeps every text the row draws at 4.5:1 (the foreground, the description, the mark and its own status colour, so 14 % for a modified file in Dark Modern, Light Modern, High Contrast and High Contrast Light; an added one in Light Modern, whose added colour is already near that ratio, is as faint as Staged's, 1 %); a small half-filled circle in that colour sits beside its status letter so the colour is not the only sign; its hover says *Modified (partly staged)*. Its row offers both **Stage** and **Unstage**, inline and in its menu (context value `file.<status>.partial`; other rows are `file.<status>`, with `.staged` after it in Staged). Its + (or Space) stages the rest, its − unstages it and keeps the working tree, and a click opens Show Diff, which shows the part not staged as well, with the native viewer too. **Rollback** on it asks *Discard Unstaged Changes Only* (the default) or *Discard All Changes* (A). |
| Empty | While repositories are still being looked for (`gongjubao.scanning`, true from activation until the discovery walk ends): *Looking for Git repositories in this workspace…*. With a repository open and nothing changed: *There are no changes: every file matches the last commit.* and a **Show Git Panel** link. When git did not give the status of a repository, for example because it refuses the repository: *The changes of `<repository>` could not be read:* and the message of git. With only repositories that are not trusted on Windows: why git does not run there, and the button to trust the folder. Once a scan has ended with no repository: *No Git repository is open in this workspace.* and **Initialize Repository…** and **Clone Repository…** links (drawn by the page; the tree used `viewsWelcome`, which a webview view does not show). `scanning` is published together with `hasRepository`, so *no repository* never shows between a walk's end and its repositories' arrival. |
| Staging a row | No row draws a checkbox (REQ-CMT-096): a row's inline **+** stages it and **−** unstages it, and Space on the focused row does what ticking did (an unstaged or partly staged row is staged, a staged one unstaged). Each row still has a state, read by a screen reader as `aria-checked`: checked when that row's content is in the index, unchecked otherwise, *mixed* on a partly staged file; a directory or section is checked when every file under it is, unchecked when none is, *mixed* otherwise (REQ-CMT-092). + or − (or Space) on a directory or section applies to every file under it (REQ-CMT-099, at any depth, and its + stages only those files fully; a fully staged file is left alone, as `git add` on a staged deletion fails), and the rows move to the other section at once, before git has run, with the view's progress bar showing while git works. When a question or a review page comes first, the rows stay until it is answered: until **Stage Anyway**, or until Continue on the page. When the page runs the command itself, the rows move when git's status is read after it. The same holds for Stage All, and **Stash**, **Rollback** and **Delete…** take the rows away as soon as their last question is answered. A status of git that started before the command does not bring the old rows back; the first one that started after it always wins. When git refuses, or a review page is cancelled, the rows go back at once. A row whose result git's last status does not tell stays in its place until git reports it: a file staged and changed again (it can be as the last commit has it), a conflict, a submodule, a rename, and a new and a deleted file staged together (git can show them as one rename). These rows are for display only: Commit, Stash, Rollback and Delete… wait until the action under way is done and then work on what git says. A wait longer than 300 ms shows a progress notification with **Cancel**, which starts nothing. The same command on the same rows pressed again during the wait does nothing. Another command waits too, and they run one after the other in the order pressed, on the rows they were pressed on; a row that is no longer there is left out. Only one commit command waits at a time: another one is not started, and a message says so. A change in a submodule also reads its host again when the host lists the submodule as changed, so its row there is not old; nothing waits for that read. A second click while the first one's git is still running is applied after it, in order; on the same row it asks for the opposite of what the row shows then, in whichever section the press named it. A diff opens at once while any of it runs. Staging never moves what you are looking at (REQ-CMT-097): when a row leaves for Staged above, out of view or not, the page scrolls by what changed above, so the rows in view stay where they are and those below the staged one close its gap (at the very end of the list the end stays put); the focus, when its row left, goes to the next row, so Space goes on down the list (and the selection with it; a row that left because its file changed outside VS Code takes the focus on but leaves nothing selected, so no other file's diff opens); clicking into the page again focuses the row you click, or with Tab the first row in view, and never scrolls to the top. The same holds for a folder you close or open, by a click on its arrow or by a key: that folder stays where it is on screen. A redraw scrolls to the focused row only when that row was in view before, so a selected row out of view does not pull the list to it. |
| Unversioned files | Never staged implicitly. Its + (or Space) runs `git add` on it; nothing untracked is committed unless you do that. |
| Multi-select | Stage, Unstage, Rollback and the other row actions apply to the whole selection, including every file under a selected directory. |

Clicking a row opens a diff, not the source: staged or unstaged, it opens the staging view, HEAD against the working tree with a checkbox per block (`Show Diff`, see Diff and comparisons). With `gongjubao.diff.viewer` set to `native` an unstaged row opens index against working tree and a staged row HEAD against index (`Compare with HEAD Version`). Staging is separate: clicking the row opens the diff, its + and − stage and unstage. The file itself is the first entry of the right-click menu, **Show Local Version**, and the first inline icon of the row (REQ-CMT-098). A conflicted row is the exception: clicking it opens the merge view (**Open in Merge View**), never a diff, and its menu has no **Compare HEAD, Staged and Local Version**.

### Repository roots

A repository with changes is a **root row** in both layouts, also when it is the only repository, and a repository without changes has none (REQ-CMT-102). The root shows the repository's icon, its name in the repository's colour, its branch in the description colour, `↓n` behind and `↑n` ahead when not 0, and the number of changes at the right. It starts open, folds by its chevron or Left, and the fold is kept across refreshes. File, folder and section rows do not carry the repository name or a badge. A repository and a branch have one colour, taken from one place, in the Repositories view, the Log and here (REQ-CMT-103); a bar in the repository's colour runs down the root and every row under it (REQ-CMT-104), and the root stays pinned at the top of the list while its rows scroll (REQ-CMT-105). A row action on a root or on a section under a root applies to the files under it only.

```mermaid
flowchart LR
  A["Layout in the … menu"] --> B["B: sections first"]
  A --> C["A: repository first"]
  B --> D["Staged / Unstaged / Unversioned, a root under each"]
  C --> E["A root per repository, its own sections under it"]
  D --> F["Root: name in repository colour, branch, ↓↑, count"]
  E --> F
```

### The count on the activity bar

The Commit icon on the activity bar shows the number of changes (REQ-CMT-100), counted as VS Code's Git counts its Source Control badge with `git.countBadge` at `all`: in every open repository, a file staged counts once, changed in the working tree (or untracked) once, both twice, a conflicted file once, an ignored file not at all. With no change there is no number. The tooltip says *"N pending changes"*. The number is the badge of a view that is never shown (`gongjubao.changeCount`, `when: false`): VS Code shows a tree view's badge on its container even while the container is closed, which a webview view, resolved only when shown, cannot do. It follows every refresh of a repository's state.

### The file filter

**Filter Files…** (the funnel icon in the view title, or Ctrl+F, Cmd+F on macOS, in the Changes view) opens a field above the rows (REQ-CMT-106). The rows follow what you type. Enter or Down goes to the rows. Escape, in the field or on the rows, shows every file again, closes the field and gives the focus to the list.

| You type | It shows |
|---|---|
| A pattern without a slash: `*.groovy`, `test?.[ch]` | Each file with that name, and each file in a folder with that name, at any depth, as a `.gitignore` line does |
| A pattern with a slash: `src/*.ts`, `src/**`, `src/` | The files whose whole path from the repository root matches; `**` is any number of folders |
| Text without `*`, `?` or `[`: `util` | The files whose path contains it |
| Several with a comma: `*.lst, *.groovy` | The files that match one of them |

Upper and lower case are the same. The filter works on every section and keeps the folders. The strip says *Filtered: 3 of 12 files, 2 staged files hidden*. The filter stays on when the list refreshes or the view closes; a window reload ends it.

| Action while the filter is on | Files |
|---|---|
| Stage, Unstage, Rollback, Delete…, Stash… and Space on a section, repository or folder row | The files the row shows |
| **Stage All**, **Stage All Tracked**, **Stash All** | The files the view shows; Stage All says how many it left. Stash All has the name **Stash All (Filtered)…** then |
| **Hide from Changes** on a folder row | The files the row shows, one line each, not the folder |
| **Commit** | Everything that is staged; the strip says how many staged files are hidden |
| *Resolve Conflicts* and *Continue* | Every conflicted file |

A renamed file also shows when its old name matches. **Filter by Conflicted File** follows the same rule: **Stage All** and **Stash All (Filtered)** take only the conflicted files, and **Stage All** says how many files it left. It asks first when a file still has conflict markers.

### Always Take Incoming

REQ-CMT-110: a mark for files whose upstream version always wins, for example generated files and lock files. What the mark does in an update is in [the sync section](#fetch-pull-push-and-update-project).

| Action | What it does |
|---|---|
| **Always Take Incoming** (right-click a file or folder row) | Adds the path to the list of the repository. A folder covers all in it. While a file filter is on, a folder row adds only the files that show. |
| **Stop Always Taking Incoming** (the same place, on a marked row) | Takes off each mark that covers the row. When a folder or a pattern covered it, that mark goes for its other files too, and a message names it. |
| **Always Take Incoming by Pattern…** (the same menu; the palette) | One input, filled from the row (`*.lock` for `a.lock`). A comma separates several patterns. The globs are those of the file filter, but case counts and a plain word is a whole name. Its button **Open the List File** opens the list, where a mark without a file in the view can be taken off. |

A marked row has a small sign, an arrow down onto a line, with a tooltip. The screen reader hears *always takes incoming*. The list is `<git common dir>/info/gongjubao-take-incoming`: on this computer only, never in a commit, shared by the worktrees of the repository. It has one mark per line: a path, a folder with a `/` at the end, or `:(glob)` and a pattern. A name that starts with `:` or `#` has `:(literal)` before it. Blank lines and `#` lines mean nothing. A name or a pattern with a line break cannot be marked. A list that is a symbolic link, is not a regular file, or is larger than 64 KB means nothing; the same holds for the list of hidden changes. A submodule row has no mark.

### Hidden changes

REQ-CMT-082: a file or folder can be kept out of the Changes tree, for changes that are always there and never committed (a build folder, a scratch file).

| Action | What it does |
|---|---|
| **Hide from Changes** (right-click a file or folder row; last in the ignore group) | Adds the row's path, repository-relative, a folder with a trailing `/`, to the repository's list `<git common dir>/info/gongjubao-hidden`: never in the working tree, a setting or a commit, so `git status` does not change. Hidden paths leave the tree and its counts, and the view's description says how many changes are hidden (*3 hidden*). A name with a line break is not added, and a message names it with the break as `\n`: in the list it would be two entries, and the second could hide another file. |
| **Hidden Changes…** (eye-closed icon in the view title while a repository has a list; always in the view's `…` menu; the palette) | A quick pick *Hidden Changes — {repository}* (several repositories with a list: pick one first), prompt *Select a path to unhide it*: one item per listed path, described *{n} changes* or *no changes now*. Selecting an item, or its **Unhide** (`$(eye)`) button, takes it off the list; the title button **Open the List File** opens the list in an editor, where it can be edited by hand (one path per line; blank and `#` lines are kept and ignored). The tree follows the file however it changes, in an editor or outside VS Code (a watcher on each repository's list file). |

- **Commit leaves hidden changes out.** It commits what is staged and shown, and its notification adds *{m} hidden changes were not committed.* with a **Hidden Changes…** button. A hidden change that is already staged is refused, not committed and not unstaged behind your back: *Commit was not started: 1 hidden change is staged, and Commit leaves hidden changes out. Unstage or unhide it first.*
- **Stage All** and **Stage All Tracked** do not stage hidden paths (the exclude pathspecs above).
- **Stash All** leaves hidden changes in the working tree (`git stash push … -- ':(exclude,literal)<hidden path>'`) and adds *{m} hidden changes were not stashed.*; a repository whose only changes are hidden is not stashed.

### Staging and unstaging

| Action | What git runs |
|---|---|
| **Stage** (right-click a file, or a folder or section row in Unstaged or Unversioned, or its inline +, or Space on it) | `git add -- <paths>` |
| **Unstage** (right-click or the inline − on a row in Staged, or Space on it) | `git restore --staged -- <paths>`, a staged rename with its old path, so nothing of it stays staged; in a repository with no commits yet, `git rm --cached -r -- <paths>` |
| **Stage All** (view title) | `git add --all -- . ':(exclude)<nested repo>' ':(exclude,literal)<hidden path>'` in every repository |
| **Stage All Tracked** (palette) | `git add --update -- . ':(exclude)<nested repo>' ':(exclude,literal)<hidden path>'`; untracked files are skipped |

- Stage is offered on file rows and on folder and section rows in **Unstaged** and **Unversioned Files**; Unstage on file rows and on folder and section rows in **Staged**. Folder and section rows carry their section in their context value (`directory.unversioned`, `section.staged`), and the menus match on it. On a folder or section they act on every file under it, so a new folder full of untracked files is staged with one click; before this they could only be staged file by file or with Stage All. With several rows selected they act on the whole selection, not just the row clicked.
- Space decides by section, as the checkbox did, not only by the row's state: on an Unstaged or Unversioned row it stages, on a partly staged row it stages the rest, on a Staged row it unstages the index change and leaves the working tree alone. While an earlier press on the row is still in git, the row shows what that press asked, and Space asks for the opposite, queued behind it.
- Paths go through `--pathspec-from-file=- --pathspec-file-nul` on stdin (NUL-separated, so a name with a newline is one path) or in bounded batches, depending on git version and argument length. Selections spanning several repositories are split per repository.
- Nested repositories are excluded from Stage All, so a nested working tree is never staged as a gitlink.
- A failing git call is reported as `git exited with <code>: <stderr>`.
- The menu entries say **Stage** and **Unstage**, not "Add to Index" and "Remove from Index" (REQ-CMT-026).

```mermaid
flowchart TD
  R["Right-click Stage on a file, folder or section row"] --> S["Collect every file under the row"]
  S --> C
  A["Tick or untick a row checkbox"] --> B{"Which section is the row in?"}
  B -->|"Unstaged or Unversioned, ticked"| C["git add the files"]
  B -->|"Staged, unticked"| D["git restore --staged the file"]
  B -->|"Staged ticked, or Unstaged unticked"| E["Nothing to do"]
  C --> F["Rescan repositories"]
  D --> F
  F --> G["Tree rebuilt from git status"]
  G --> H["Row appears in the section that is true"]
```

### Comparisons around the index

All of these are in the right-click menu of a changed file and in the Command Palette (the palette hides some of them, see the quick reference).

| Command | Opens |
|---|---|
| **Compare HEAD, Staged and Local Version** | One tab with HEAD, Staged and Local side by side, aligned block by block (or an external diff tool, when `gongjubao.diff.threeWayViewer` is `sideBySide`). VS Code's own three-way editor is not available to extensions, so the tab is the extension's own page. See [Three-pane comparison](#three-pane-comparison) in the diff section. Also offered on conflicted files. |
| **Show Staged Version** | The index copy of the file as a single document (read from `:0:<path>`, nothing written to disk). |
| **Show Local Version** | The working-tree file itself. In one menu group with Show Staged Version, Local first. |
| **Compare with Staged Version** | Index against working tree. |
| **Compare with HEAD Version** | HEAD against index. |
| **Compare with Local Version** | Index against working tree. |

The target is the clicked file, or the first selected file. The comparisons do not depend on which section the row is in: a staged row and an unstaged row of the same file open the same pair. If **Show Staged Version** or **Show Local Version** cannot open a document, the error names which version and why.

### Partial staging (hunks and lines)

Partial staging is driven from an editor, not from a preview inside the tree.

| Command | What it does |
|---|---|
| **Stage This Change** | Stages the whole hunk under the caret (or the hunk the inline change widget is on). |
| **Stage Selected Lines** | Stages exactly the added and removed lines inside the selection, splitting a hunk if needed. With an empty selection it falls back to the whole hunk under the caret and says so. |
| **Unstage This Change** | The reverse: takes a hunk or selected lines back out of the index. The patch is built for a reverse apply: the lines left out keep their staged text, so the rest of the index is unchanged. Lines are taken as whole pairs: inside a run of changed lines the n-th removed line pairs with the n-th added line, so choosing `B` of `b c` → `B C` stages `B` in place of `b` and nothing else, and choosing a removed line takes its replacement. A line with no partner (more lines added than removed, or the reverse) can only be taken with its whole change; chosen alone, the command says "select the whole change" and stages nothing. A pure insertion or deletion (no line replaces another) is still chosen line by line. |

Mechanism: the file's `git diff` (or `git diff --cached` for unstage) is parsed, a one-hunk or per-line patch is built, and it is applied with `git apply --cached` (with `--reverse` for unstage). Only the index is touched, so the working tree stays byte-identical. The patch is applied only if the index entry is still the blob the diff was read from (`--full-index`), checked in the same queue slot as the apply (another program's `index.lock` is waited out by running that check again, never the apply alone), and, from the change widget, still the text the gutter showed, or, from a Stage or Unstage lens, still the blob the lens was built from (an intent-to-add file's empty entry counts as the same); with unsaved changes in the file's editor it is refused before any git call, since the change is numbered as the editor shows it; otherwise "the staged version of <path> changed since this change was read, so nothing was done". Before, a patch shown against an index that had moved was matched by its context wherever it now fitted. Unselected removals become context lines, and hunk counts are recomputed.

Edge cases a user hits:

- "Nothing unstaged in this file", "Nothing staged in this file" and "The selection covers no change" are information messages, not errors.
- A binary file cannot be staged or unstaged in part; the message tells you to use the whole file.
- An `AM` file (added, then modified) works; so do names with spaces, quotes and non-ASCII characters.
- A git failure shows "Could not stage the selection: ..." with git's stderr.

```mermaid
flowchart LR
  A["Caret or selection in an editor"] --> B["git diff for the file"]
  B --> C["Parse hunks"]
  C --> D{"Selection covers a change?"}
  D -->|"no"| E["Information message"]
  D -->|"yes"| F["Build patch from hunks or lines"]
  F --> G["git apply --cached"]
  G --> H["Index updated, working tree untouched"]
```

### The commit message

**Open Commit Message** (view title, first button) opens the message as a normal editor with language id `git-commit`, so spell checking and user linters apply. In an untrusted workspace it does not open (`Editing the commit message does not run in an untrusted workspace…`); committing is refused there too. The text lives in `<gitdir>/gongjubao/COMMIT_EDITMSG`, a real file kept saved as you type, so closing the editor never asks to save and the draft survives a window reload (it is also stored per repository in workspace storage). Saving as you type never changes what was typed: for `git-commit` the extension's defaults turn off the save actions that rewrite text (`files.trimTrailingWhitespace`, `files.trimFinalNewlines`, `files.insertFinalNewline`, `editor.formatOnSave`), and a language default outranks the user's general setting, so a space just typed, two spaces in a row and blank lines stay, and the caret stays put. They also turn off quick suggestions (`editor.quickSuggestions`), as VS Code does for Markdown: with them on, Enter right after a word the message already holds accepted the suggested word instead of starting a line (*par* became *parser*). Ctrl+Space still suggests on request. After each save the extension compares the file with the editor. When they differ, it first asks VS Code to save what was typed during that save. It writes the file itself only when VS Code has nothing unsaved. A user's own `[git-commit]` setting, or another extension that edits documents as they are saved, still applies. git tidies the message when the commit is made (`--cleanup=strip`).

The **Message** view (REQ-CMT-084) holds a field that fills the view (at least three lines) and one row under it: **Amend** and **Sign-off** checkboxes on the left, the subject length and **Commit** at the right end. Commit is a split button: its main part is always plain Commit (the Commit command); the caret beside it (**More Commit Actions**, Enter, Space or Alt+Down open it, Up/Down move, Escape closes) opens a menu upward with **Commit and Push** and **Commit and Force Push (with Lease)…**. The force item commits, then runs Force Push with its own confirmation; it is off, with a tooltip saying so, while the branch is protected (`gongjubao.protectedBranches`, REQ-SYN-033).

**Generate** (✨, the field's top right corner, REQ-CMT-048) writes the message with a chat model VS Code offers through its language model API (`vscode.lm`), such as GitHub Copilot's. The model is chosen once: the only one offered is used, otherwise a quick pick asks and the choice is kept, by vendor and id (**Select Commit Message Model…** changes it). The agents' models are left out: Copilot Chat's `copilotcli` vendor (the Copilot CLI agent, with its own "Auto" and models such as "GPT-5.6 Sol") answers an extension's request with an empty stream, and the agent hosts' vendors (`agent-host-…`, `remote-…`) refuse it; they only work in their own chat sessions. A choice kept as a bare id by 0.11.14 and earlier is read as Copilot's model of that id first, so a kept "auto" is Copilot's Auto. A kept choice that is an agent's model says "<model> (<vendor>) cannot write commit messages: it answers only in its own agent sessions. Select another model." and asks again. With only agents' models offered, Generate is off as with none. The model reads what Commit would commit: the staged diff; with nothing staged, every tracked change (`git diff HEAD`) and the names of the untracked files, although Commit itself still refuses with nothing staged; with Amend on, against HEAD's parent, so the amended commit's own change is read too. The button's tooltip says which: "Reads staged changes" or "Reads all changes, nothing is staged". The diff is cut at 60,000 characters, with a line saying how much was left out. The answer streams into the field (read only meanwhile, with a waiting badge); the button turns into Cancel, as does Escape, which puts the earlier text back. At the end the whole text is replaced as one edit, so Ctrl+Z gives the earlier text back. A failure is shown under the field with **Retry**, **Select Commit Message Model…** and **Show Log** (the GongJuBao Output channel); the links take the box's own colour, underlined, so they read on the error background in every theme. So is an answer that is empty once cleaned (the text kept) or a failure while the models are read. An empty answer is told apart: "<model> only reasoned and gave no message" when it sent reasoning or its usage counts reasoning tokens; "<model> sent nothing back, not even token usage" when the stream had no part at all; otherwise "<model> gave no message text" (blank text, tool calls or other data parts); each adds "Show Log has the model's reply". Every run writes one line to the GongJuBao Output channel, an info line for a message and a warning otherwise: the model's name, vendor, family and id, the prompt's length in characters, whether the request was sent, the parts by kind (`text`, `reasoning`, `tool call`, data parts by MIME type such as `usage`), the outcome (`message`, `cancelled`, `failed`, `reasoned`, `nothing`, `other`), the error, the time in milliseconds and the usage data. A run cancelled before the request (Cancel while the change is read) sends nothing and logs `request sent: no`. Generate is a split button as Commit's (REQ-CMT-094): the caret at its right (**More Generate Actions**, the same keys as Commit's) opens a menu downward with **Select Model…** (the quick pick, the kept model marked *current*) and **Default Prompt…**, which opens Settings on `gongjubao.commitMessagePrompt`, the instruction given before the change; empty, the built-in one (a summary of at most 72 characters in the imperative mood, a body only when needed), and the Settings editor's reset brings that back. With no model offered the button stays, off, with a tooltip saying why. In an untrusted workspace it does not run. In the field, Up on the first line and Down on the last step through the messages Commit was run with from this repository, newest first, including ones that were refused and never committed (up to 20, kept per repository); Down past the newest brings back what was being typed. The checkboxes run Amend Last Commit / Stop Amending and Add / Remove Sign-off, and follow those commands when they run from a menu. While the editor tab is open, the view and its document show the same text, and the view's typing is saved on the same debounce as the tab's (not per keystroke); otherwise the view edits the saved draft and leaves the document alone, even while VS Code still holds it loaded after its tab closed (VS Code opens any dirty file without an editor 800 ms after it turns dirty, so the view's typing opened the tab), so its text survives a webview reload and a window reload. The view opens expanded and small (`initialSize` 3: 1: 3 for Changes, Message, History, about 110 px of a 750 px side bar); VS Code lets the user collapse it, and the extension never reopens it.

| Feature | Behaviour |
|---|---|
| Template | If `commit.template` is set and the draft is empty, the editor is pre-filled from it. Lines starting with git's comment marker (`#`, or `core.commentChar` / `core.commentString`, whichever is set last) are kept for you while you write and stripped before committing; with `auto` nothing is stripped, as `git commit -F -` does (REQ-GIT-054, IT-GIT-054). A template that the repository sets, or a relative one, that points outside the working tree is ignored with a warning; `~/` is your home folder, as for git. |
| Subject guidance | Advisory only. On open, if the first line is over 72 characters, the status bar shows "Subject is longer than 72 characters" for 4 seconds. Never blocks a commit. |
| **Insert Message from History** | Quick pick of the last 30 messages of the first repository, newest first, duplicates removed, full body inserted. |
| Sign-off at the start | Off by default. Only `gongjubao.signOffCommits` starts the Sign-off box ticked; VS Code's `git.alwaysSignOff` does not (1A). Text that comes into the field (a stored draft when the view first reads it or the tab opens, Up and Down, Insert from History, the commit Amend or Modify Commit loads) comes in without its `Signed-off-by` trailers, under any name, so the box alone decides. Only git's trailer block is touched, found as `git interpret-trailers --parse --no-divider` finds it, because git commit and `--signoff` do not stop at a `---` line (the last paragraph, never the title; every line a trailer or an indented continuation, or a quarter trailers with one git-made `Signed-off-by: `); a `Signed-off-by:` line in a paragraph, an indented example, a fenced block or a paragraph with text after it stays. Amend and Modify follow the setting: off, the amended commit has no trailer; on, exactly one (before, the box was ticked for a signed-off commit). |
| **Add Sign-off** / **Remove Sign-off** | Add Sign-off ticks the box: the commit runs with `--signoff` and git adds `Signed-off-by: Name <email>` of the effective identity, once; the message field never shows it (just without the comment"). While on, the menu offers Remove Sign-off instead (DESIGN.md D12), which unticks it and takes out a trailer the user typed. The identity is read when the message opens, so a sign-off typed in (or kept in a draft) shows as on. Warns if git has no identity. |
| **Amend Last Commit** / **Stop Amending** | Amend Last Commit loads HEAD's message into the editor and keeps what you had typed; while amending the menu offers Stop Amending instead, which restores the previous text (DESIGN.md D12). While amending, the commit runs with `--amend --allow-empty`: with nothing staged it changes only the message, and an amend whose staged change undoes the commit's leaves an empty commit rather than being refused by git. |
| Published-commit warning | Enabling Amend when HEAD is on a protected branch (`gongjubao.protectedBranches`) or already reachable from the upstream shows a warning naming the branch and the force-push consequence. |
| **Show Commit Signing Status** | Reads `commit.gpgsign`, `gpg.format` and `user.signingkey` from git and states whether commits will be signed, naming GPG, SSH or X.509 and the key. Offers **Open .git/config** at the relevant setting. |

```mermaid
flowchart TD
  A["Amend"] --> B{"Amend currently on?"}
  B -->|"yes"| C["Restore the text typed before amending"]
  B -->|"no"| D["Remember the current text"]
  D --> E["Load HEAD message into the editor"]
  E --> F{"Protected branch or already pushed?"}
  F -->|"yes"| G["Warning naming the branch and force push"]
  F -->|"no"| H["No warning"]
```

### Committing

**Commit** (view title; no default key) and **Commit and Push** (palette) act on everything in the index, in every open repository that has staged changes. **Commit Empty** and **Commit without Running Hooks** are palette-only variants.

Checks that stop the commit (shown as an error message), run in this order and the first one that fails is the only one reported (REQ-CMT-058's order; they are the `blockingGuards` of `src/core/commit/guards.ts`):

| Check | Result |
|---|---|
| Workspace not trusted | "This workspace is not trusted, so committing is disabled. A repository can configure hooks that run on commit, and those must not run untrusted. Trust the workspace to commit." Commit is refused outright, never run with `--no-verify`, because hooks must not run untrusted. The four commit commands are also greyed out there (`enablement`). |
| A repository that is read-only | "Nothing was committed.", the repository by its folder, and **Trust Repository…**. With several repositories, none of them gets a commit. |
| Empty or whitespace-only message (after comments are stripped) | "A commit message is required." and the message editor is opened |
| Nothing staged (and not Commit Empty) | "Nothing is staged, so there is nothing to commit. Stage a change, or choose Commit Empty." and the Changes view is focused |
| Amend would be invalid in one of several repositories | The whole action is refused, naming the repository and why |

Because the order is trust, message, contents, a commit with nothing staged and no message is told about the message first, so the person fixes what comes first rather than what was checked last. Commit Empty needs a message too.

Checks that ask first (over the Changes view while its files show, else in the modal dialog, REQ-NTF-021; one repository at a time, each against that repository's own config):

| Check | Suppressed by |
|---|---|
| Detached HEAD, or a merge/rebase/etc. in progress | `gongjubao.warnAboutDetachedHead` |
| Staged files that would introduce CRLF where `core.autocrlf` is `true`/`input` or `.gitattributes` says `eol=lf` | `gongjubao.warnAboutCrlf` |
| A file larger than `gongjubao.warnAboutLargeFilesMb` (default 50) | the same setting; `null` disables |
| Names Windows rejects (reserved device names, `< > : " \| ? *`, control characters, trailing dot or space) or paths differing only in case from a tracked or staged path | `gongjubao.warnAboutBadFileNames` |

While the checks run, a **Commit** progress notification says what is happening ("Checking 300 staged files…", "Committing…", "Refreshing…"); it is up before the first check, so a large repository never looks as if Commit did nothing, and it shows the seconds it has been up (`12s`, every 5 s) and a *Show Git Console* link, where the commit and its hooks are written as they run, and offers Cancel. Cancel before the commit starts, also while it waits behind another command, makes no commit, whatever that command did to HEAD. Cancel while it runs sends SIGINT to git and its hooks, as Ctrl+C does at the command line, and SIGKILL only 10 s later, after which Commit says the hooks were killed and to check the working tree and `git stash list`. A commit that moved HEAD before the Cancel took effect is reported as made, and Commit and Push does not push it (REQ-TW-032); and down while a confirmation, the review page or the push dialog waits for you (it comes back only if you go on) and on every way out, and an error no check reported is shown as "Could not commit: …". The CRLF check reads every staged file in at most four git runs (the index, the blobs, then `core.autocrlf` and the `eol` attribute only for files with CRLF), however many files are staged.

Each warning names up to three files and counts the rest ("and 2 more"). Dismissing a warning (its Cancel or Esc) commits nothing. The CRLF warning offers **Fix and Commit**, which rewrites only the staged copy of each listed file to LF (the working tree and any unstaged edits are left alone), and **Commit As Is**.

How the commit runs: `git commit --cleanup=strip --file=- [--no-verify] [--allow-empty] [--amend]` with the message on stdin. Hooks run unless `gongjubao.runGitHooks` is off or you used **Commit without Running Hooks**. Hook output is read from the stream, so it is not truncated; a failed commit with more than two lines of output offers **Show Output**, which opens the full text in a document. After a successful commit the message editor and stored draft are emptied and amend mode is reset.

**Hooks on the review page** (REQ-CMT-095). With review mode on (`gongjubao.reviewMode` not `none`), git 2.36 or later, and a pre-commit, prepare-commit-msg or commit-msg hook in the repository's hooks folder (`core.hooksPath` followed), the commit's page first says which hooks run before the commit, its toolbar has **Resume** (Ctrl+Enter) and Continue is held ("Resume runs the hooks first"); Dry Run is not offered. Resume writes the message to git's `COMMIT_EDITMSG` as git would (blank lines and trailing spaces cleaned, `git stripspace`; the sign-off trailer when the commit signs off) and runs `git hook run --ignore-missing` for each of pre-commit, prepare-commit-msg (`<COMMIT_EDITMSG> message`) and commit-msg (`<COMMIT_EDITMSG>`), all three once any of them has a hook file, in that order, with `GIT_INDEX_FILE` at the index and `GIT_EDITOR=:`, which is git's own order and input, measured on git 2.56. The first that fails ends the run, the rest shown skipped. The page then shows each hook's state, time, exit code and output, what the hooks changed in the repository, and the message as they left it. After a failure Continue stays held ("A hook failed: the commit cannot continue") and only Cancel answers; after a pass Continue commits with `git -c core.hooksPath=<temporary folder> -c hook.<each one Resume ran>.enabled=false commit --cleanup=strip --file=<COMMIT_EDITMSG> …`: those do not run again (`--no-verify` would still run prepare-commit-msg, adding its line twice), and every other hook of the folder runs once, as git would, through a one-line wrapper (`exec '<the hook>' "$@"`, so `$(dirname "$0")` is still the hooks folder; it first puts back `GIT_CONFIG_PARAMETERS` as the commit got it, so a git run inside a post-commit hook does not see the temporary hooks folder; a folder named like a hook gets none). Continue commits only the message the page shows: when git's message file changed after Resume, the page shows the new one with a note and the next Continue commits it. A second Resume while the hooks start runs nothing, and Cancel waits while they run. The temporary folder is removed after the commit, failed or not, and on a cancel. A hook configured only in git's config (`hook.<name>.command`) does not open the step; once a hook file opens it, Resume runs the configured hooks of all three events and the commit has them off. Without such hooks, below git 2.36, at review level `none` and for Commit without Running Hooks, the commit runs as above.

**Commit and Push** pushes each repository it committed to, only after that commit succeeded. By default (`gongjubao.commitAndPush.pushDialog` `always`) the push is handed to the push review surface; with `never`, or with `protectedOnly` and an unprotected branch, it runs `git push --end-of-options <remote> refs/heads/<branch>:refs/heads/<b>` to where git itself would push the branch (`%(push)`, so `remote.pushDefault`, `branch.<name>.pushRemote` and `push.default` are followed), never a bare `git push`, which also follows the remote's mirror setting and `push.default=matching`; it opens the review when git has no push target (`push.default=nothing`, or a push remote with no fetch refspec). A push failure is reported on that repository's row and never undoes the commit. Each such push runs in its own cancellable **Pushing <branch> to <remote>** notification with `--progress`, which shows git's and its hooks' lines as they come, as Push does; Cancel stops the push, keeps the commit, and the row says *could not push: the push was cancelled*; after a Cancel of the commit itself that came too late, the row says *not pushed: Commit was cancelled*, as a committed row, not as a failure. A commit that waits behind another command of the same repository says *Waiting for git … to finish…* in the Commit notification.

```mermaid
flowchart TD
  A["Commit or Commit and Push"] --> B{"Workspace trusted?"}
  B -->|"no"| X["Refuse: committing disabled"]
  B -->|"yes"| C{"Message empty?"}
  C -->|"yes"| Y["Refuse and open the editor"]
  C -->|"no"| D{"Anything staged, or Commit Empty?"}
  D -->|"no"| Z["Refuse: nothing to commit, focus Changes"]
  D -->|"yes"| E{"Amend valid everywhere?"}
  E -->|"no"| W["Refuse, naming the repository"]
  E -->|"yes"| F["Per repository: state, CRLF, size, filename checks"]
  F --> G["git commit in each repository, innermost first"]
  G --> H["One notification, one row per repository"]
```

### Committing across repositories

When the staged files span several repositories, one Commit makes one commit per affected repository, all with the same message.

- Repositories with nothing staged are skipped silently.
- Before anything is written, a question (over the Changes view while its files show, else modal) says "Commits to N repositories — a, b. Not atomic." and "Each repository gets its own commit with the same message." Its button reads **Commit to N Repositories** (not "Commit", so nothing on the dialog reads as one operation); you must press it to continue. With a single repository there is no such dialog.
- Order is deterministic: innermost (deepest path) first, then by path. A failure in one repository, for example a failing `pre-commit` hook, does not stop or undo the others.
- The result is one notification with a row per repository: the short hash and file count, or the first line of git's error. With one repository its name is only in the headline. When git refused the commit, the notification reads "Could not commit in app." or "Could not commit in 2 repositories."; when it refused some, "Committed in 2 of 3 repositories.", with the refused rows first. A push failure reads "could not push: ...", and the headline still says "Committed", as the commit was made. When you cancel on the review page of a later repository, the total counts it and those after it ("Committed in 1 of 3 repositories."), and their rows say "not committed: cancelled". The notification offers **View Commits** and **Undo** when git refused no commit, also when a push failed, and **Show details in console** when a commit or a push failed.
- Amend, sign-off, hooks and the guards are evaluated per repository. Amend with several repositories affected is refused entirely if any one objects (protected branch or already pushed), naming it; with a single repository the same condition only warns.
- **Commit Empty** with nothing staged commits to the first open repository only.

```mermaid
flowchart LR
  A["Staged files in repos A, B, C"] --> B["Skip repos with nothing staged"]
  B --> C["Order: innermost first, then path"]
  C --> D["Modal: N repositories, not atomic"]
  D --> E["Commit in repo 1"]
  E --> F["Commit in repo 2, even if repo 1 failed"]
  F --> G["One notification with a row each"]
```

### Rollback

**Rollback** discards local changes to the selected files. It is in the right-click menu of the Changes view and of the editor's Git submenu and Explorer Git menu, and bound to Ctrl+Alt+Z while the Changes view is focused. From the editor menus it acts on the open file.

- A confirmation always appears first. It lists the files and states the count. There is no "don't ask again" for whole-file rollback, by design. It has two forms:
  - **Over the Changes view** (REQ-NTF-021), when the view shows its files and Rollback starts there: from a row's icon or menu, the key, or the Command Palette. The title names the file, folder or repository (*Roll back src/auth?*), or the number of files. **Cancel** has the focus. A partly staged file (REQ-CMT-092) gives two choices in the same question, *Unstaged changes only* (the default) and *All changes*; the text and the list follow the choice. *Unstaged changes only* keeps the staged part of the partly staged files only: a file that is staged whole loses its staged changes, and the text gives the number of these files. The keys are in [Notifications](#notifications-progress-and-the-git-console).
  - **VS Code's modal dialog**, when the view is hidden or shows its Stashes tab, and from the Explorer and an editor: "Rollback will discard changes to N files. This cannot be undone." For a partly staged file, a first dialog asks for the choice. It also gives the number of files that lose staged changes with each button.
- While the question over the view is open, you can still edit files. `git status` reads the files when the question opens and again at the answer, one time for each repository. It is the status of a refresh, with no paths, so renames and copies are paired as in the rows and the size of the selection does not matter. If HEAD, the index or the file on disk changed for one of them, Rollback does not run: "Rollback was not started: the files changed, or git could not read them. Nothing was changed." An untracked file counts only when the check box deletes it. What the restore replaces is compared too, a folder with each file in it. If git already gives another status than the row, there is no question, only this message, and the view reads the status again.
- Tracked files (modified, deleted, renamed, ...) are restored with `git restore --staged --worktree -- <paths>`. A staged rename is restored with its old path in the same command, so `git mv` is undone whole: the old file comes back with HEAD's content and the new one goes. If a file of the old name is on disk again, the confirmation names it ("overwrite old.txt on disk with the committed version") and lists it. It does the same for a deleted file: `git rm --cached` keeps the file on disk, untracked or ignored, and Rollback writes HEAD's content over it. A file in the place of its folder also goes and is named. For an **Unstaged** row the text says "with the staged version", because that is what comes back. A folder at the path of the file goes with all in it, also ignored files: "replace the folder a and everything in it". The new path of a rename and an added file are not in HEAD, so a rollback of the whole file writes nothing there and names nothing. When the untracked row of such a file is selected too, the confirmation does not count it as a file that stays or that the option deletes. A copy (`C`) is rolled back alone; its source is a file of its own, with its own row.
- Rolled back from its **Unstaged** row, a file that is also staged has only its working tree restored, to the index (`git restore --worktree -- <path>`); the staged change stays (REQ-CMT-023). From its **Staged** row, such a file has only its index reset to HEAD (`git restore --staged -- <path>`, with a rename's old path, and for a file added and edited again leaving it untracked); the working-tree change stays. The confirmation says which: "discard the unstaged changes to N partly staged files, keeping the staged part", "reset the staged changes to N files to HEAD, keeping the working tree".
- Rollback never deletes a git repository. If a folder that it would replace is or contains one, nothing runs, also not for the other files of the selection: "Rollback was not started: it would delete the Git repository in the folder a. Nothing was changed." An example is a tracked file `a` that you deleted, with a new repository in a folder `a`. A real submodule is not such a case: its folder stays.
- Staged added files are first taken out of the index with `git rm --cached -r -- <paths>`. They stay on disk ("unstage N added files and leave what is on disk"), unless you delete the untracked files too. A staged added file that is no longer on disk is only taken out of the index; a folder that is at its path now stays.
- If the selection contains unversioned files, the dialog has a second button, **Delete N untracked files**, and the question over the view a check box, **Also delete N untracked files**, off at the start. Both also delete the staged added files and then count both (**Delete 3 files: 2 untracked, 1 added**). The button does the rollback too, and the dialog says how it differs from **Rollback**. Without it, **Rollback** leaves them alone ("leave N untracked files alone"); the option deletes them with `git clean -f -q -- <exact paths>`, never a bare clean of the repository.
- Ignored files in the selection are skipped. If the selection has ignored files only, there is no question. A message says that nothing can be rolled back. The Explorer gives the same message for an ignored file, an unchanged file and a folder with no changes. For a folder with changes, the message says to select them in the Changes view.
- Each repository is processed separately; a failure in one is reported ("Could not roll back N repositories: ….", the count spelled for one or several) and does not stop the rest. A git that does not start, because the list of paths is too long for the system, is such a failure.

```mermaid
flowchart TD
  A["Rollback on a selection"] --> B["Split into revert, delete untracked, unstage first"]
  B --> C{"Started in the Changes view, and it shows?"}
  C -->|"yes"| D["Question over the view, with a check box for unversioned files"]
  C -->|"no"| E["Modal, with a second button for unversioned files"]
  D --> F{"Answered?"}
  E --> F
  F -->|"dismissed"| G["Nothing changes"]
  F -->|"confirmed"| H["restore, rm --cached, clean if opted in"]
  H --> I["Rescan and report failures"]
```
