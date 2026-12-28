## Log and commit graph

**Requirements:** REQ-LOG-001, REQ-LOG-002, REQ-LOG-003, REQ-LOG-004, REQ-LOG-005, REQ-LOG-006, REQ-LOG-008, REQ-LOG-009, REQ-LOG-020, REQ-LOG-021, REQ-LOG-022, REQ-LOG-023, REQ-LOG-030, REQ-LOG-031, REQ-LOG-032, REQ-LOG-033, REQ-LOG-034, REQ-LOG-035, REQ-LOG-036, REQ-LOG-040, REQ-LOG-050, REQ-LOG-051, REQ-LOG-052, REQ-LOG-053, REQ-LOG-060, REQ-LOG-061, REQ-LOG-062, REQ-LOG-063, REQ-LOG-070, REQ-LOG-080, REQ-LOG-081, REQ-LOG-082, REQ-LOG-090, REQ-LOG-091, REQ-LOG-092, REQ-LOG-100, REQ-LOG-101, REQ-LOG-102, REQ-LOG-103, REQ-LOG-104, REQ-LOG-105, REQ-LOG-106, REQ-LOG-107, REQ-LOG-108, REQ-LOG-109, REQ-LOG-110, REQ-LOG-111, REQ-LOG-112, REQ-LOG-113, REQ-LOG-114, REQ-LOG-115, REQ-LOG-116, REQ-LOG-117, REQ-LOG-118, REQ-LOG-119, REQ-LOG-120, REQ-LOG-121, REQ-LOG-122, REQ-LOG-123, REQ-LOG-130, REQ-LOG-131, REQ-LOG-132, REQ-LOG-133, REQ-LOG-134, REQ-LOG-135, REQ-LOG-136, REQ-LOG-137, REQ-LOG-138, REQ-LOG-139, REQ-LOG-140

**Tests:** UT-LOG-001, UT-LOG-130, UT-LOG-130b, IT-LOG-130, E2E-LOG-130, UT-LOG-002, IT-LOG-002, UT-LOG-003, UT-LOG-004, E2E-LOG-004, UT-LOG-008, UT-LOG-009, UT-LOG-020, UT-LOG-022, UT-LOG-023, UT-LOG-030, UT-LOG-031, UT-LOG-032, UT-LOG-033, UT-LOG-035, UT-LOG-040, IT-LOG-040, UT-LOG-050, UT-LOG-051, UT-LOG-052, UT-LOG-053, UT-LOG-060, UT-LOG-132, UT-LOG-061, UT-LOG-080, UT-LOG-082, UT-LOG-090, UT-LOG-091, IT-LOG-091, UT-LOG-092, UT-LOG-100, UT-LOG-101, UT-LOG-102, UT-LOG-103, UT-LOG-105, UT-LOG-106, UT-LOG-107, UT-LOG-111, UT-LOG-114, UT-LOG-115, UT-LOG-116, UT-LOG-118, UT-LOG-119, UT-LOG-121, IT-LOG-051, IT-LOG-061, IT-LOG-080, IT-LOG-081, IT-LOG-100, IT-LOG-101, IT-LOG-112, IT-LOG-116, IT-LOG-118, IT-LOG-119, IT-LOG-120, IT-PERF-116, IT-LOG-121, E2E-LOG-001, E2E-LOG-090, UT-LOG-131, E2E-LOG-131, IT-LOG-133, E2E-LOG-113, E2E-LOG-114, UT-PERF-002, UT-PERF-003, UT-PERF-006, UT-PERF-011, IT-PERF-001, IT-PERF-003, IT-PERF-006, IT-PERF-008, IT-PERF-011, E2E-PERF-002, UT-ARC-010, UT-ARC-030, UT-ARC-031, UT-ARC-032, UT-ARC-033, UT-ARC-034, UT-ARC-035, IT-LOG-030, IT-LOG-062, IT-LOG-063, IT-LOG-033, IT-LOG-034, IT-LOG-008, IT-LOG-020, IT-LOG-021, E2E-LOG-021, E2E-LOG-008, UT-LOG-122, IT-LOG-122, IT-PERF-113, IT-PERF-114, IT-LOG-115, E2E-LOG-115, E2E-LOG-122, IT-LOG-052, E2E-LOG-123, E2E-LOG-132, UT-LOG-134, IT-LOG-134, IT-LOG-135, UT-LOG-136, IT-LOG-136, UT-LOG-141, IT-LOG-141, UT-LOG-137, IT-LOG-137, E2E-LOG-134, UT-LOG-139, IT-LOG-139, E2E-LOG-139, UT-LOG-140, IT-LOG-140, E2E-LOG-140, UT-PERF-117, IT-PERF-117, UT-LOG-138, IT-LOG-138, E2E-LOG-138

The Log is the commit graph for the repositories in scope: one row per commit with a lane graph, ref chips, subject, author, date and hash, plus a details pane for the selected commit. It lives in the Git container (view id `gongjubao.graph`, a webview, not a tree) and can also be opened as an extra editor tab. The graph is drawn on a canvas; the rows, toolbar, details pane and menus are normal webview DOM, so keyboard navigation and screen readers work on a real grid (`aria-multiselectable`, `aria-selected` on every row, `aria-rowcount`).

Commits come from `git log --date-order --all` (or `--topo-order`). With one repository in scope and no index answering the filter, the first page starts one `git log` that stays: it reads one page ahead and then waits, and each further page is taken from it (M3: on the 250 000-commit reference repository without a commit-graph a page went from about 1.3 s to about 20 ms, and a scroll to the end from about five and a half minutes to five seconds). The process ends on a reload, a ref change, any filter, scope or order change, when the view goes away, and after a minute nobody asks for a page; a page it cannot answer then comes from `--skip`, which gives the same rows in the same order. When several repositories are in scope (since M14), each of the first eight in scope gets such a stream and the rest are paged with `--skip`; the pages are merged commit by commit — **within a repository git's order, across repositories by the order key** (author date, or commit date with `log.preferCommitDate`), the first repository in scope winning a tie — so a commit is never drawn below its parent even when a repository's dates are out of order, and a page reads the same from the streams as from `--skip`. When the commit index answers a filter, pages come from `--skip` as before. Layout is a pure function over `{hash, parents[]}`: octopus merges draw every edge and criss-cross merges label both lines.

The view's header description reads *Shallow clone: earlier history is absent* while any repository the Log shows is shallow, and is empty otherwise. It follows the repositories in scope, and updates on reload and on every repository change, whether or not the view is visible (IT-GIT-005; see Repositories for the other shallow-clone surfaces).

A change of scope (a selection in the Repositories or Worktrees view) reloads the Log only when it changes which repositories the Log shows; one that names the repositories already drawn, such as any worktree of the one repository open, keeps the page as it is (dimmed).

### Reading a row

| Part | What it shows |
|---|---|
| Lane graph | Dot per commit; merge commits are drawn as a ring and their subject and author are dimmed. When the lanes need more room than the pane can give, the graph column gets its own horizontal scrollbar and the text stays put (the text keeps a minimum width of 260 px, lanes are 14 px wide). |
| Ref chips | HEAD, local branch, remote branch and tag, each with a glyph and an accessible label so the kind is not carried by colour alone. The current branch's chip is filled with its colour (`gitDecoration.modifiedResourceForeground`) and written in black or white, whichever reads better on it; the others are outlined. `log.compactReferences` keeps only the first chip plus `+N`, `log.referencesOnLeft` moves chips into their own column, `log.showTagNames` hides tag chips when off. A chip stays inside its column (the subject's, or the references column): a long name continues on a second line and then ends in an ellipsis, in the same 22 px row. The pointer on a chip shows its name over the cells beside it, from the chip to the row's end on at most two lines, with no tooltip and nothing moving. The pointer on `+N` for 150 ms opens a popup with every ref of the commit, one whole name on each line; it stays open while the pointer is on `+N` or in it, and closes 500 ms after the pointer left both, or at once on a click outside, Escape, a scroll, or when the commit moves or its refs change. A name in it can be selected and copied, and has the click and the right-click menu of its chip. The keyboard opens nothing: the row's accessible label names every ref, also those behind `+N`. With `log.hostVerification` on, the Hash column is 8em wide, not 6.5em, so the host's mark fits after the lock; the mark is drawn only while the setting is on. |
| Subject | Always visible and the last thing to lose space. |
| Author | Name; an asterisk marks a commit whose committer has a different email than its author, with both identities in the tooltip. |
| Date | `absolute` or `relative` (`log.dateFormat`); the full ISO timestamp is the tooltip. `gongjubao.preferCommitDate` shows commit date instead of author date, here and in Blame (each surface's old key still applies). |
| Hash | First 8 characters, at the same x in every row: every column has the same width in every row and cuts what does not fit with an ellipsis. |
| Signature | After the hash, in the Hash column: a lock for a verified-good signature; a distinct mark for bad, revoked or expired ones; nothing for unsigned. Asked for the rows on screen once the view holds still (about 100 ms), so a page of signed commits is drawn without verifying them; the answers are kept until the next reload. With `log.signatureTint` on, signed rows tint toward the theme's success colour and unsigned toward its error colour (off by default). With `log.hostVerification` set to `github` a second, separate badge shows the host's verdict. git checks against the keys of `signatures.allowedSigners` and `signatures.gpgKeyFiles` when they are set (REQ-LOG-137, below). |

A header names the columns above the rows (REQ-LOG-020, REQ-LOG-021). Right-click it for VS Code's own menu: **Show** or **Hide Repository Column** (only with more than one repository, REQ-LOG-140), **Author Column**, **Date Column** and **Hash Column**, whichever applies (VS Code gives an extension's menu item no check mark, so the word says the state; `log.hiddenColumns`, Subject is never offered), then **Reset Column Order and Widths**, past a separator. Press a column's name (click, Enter or Space) for the same choices as the header's drop-down, drawn by the page: each item the column's plain name, a shown column ticked with the check glyph in the menu's check column (DESIGN §7.4). Drag a column's name to reorder, or focus it and press Alt+Left / Alt+Right; drag its left edge to resize, to at least 40 px. Order and widths are kept per workspace and the rows follow the header. Until 2026-10-09 there was no header: columns could be hidden only in Settings, and never reordered or resized.

**Compact Graph** (the Log toolbar's toggle after Match Case, past a separator; `log.compactGraph`, on by default; the palette's **Log: Toggle Compact Graph**; REQ-LOG-134, DESIGN.md §11.4) draws a parent link longer than six rows as its first and last segment, each ending in an arrow pointing at the other end, and numbers each row's remaining lanes from the left, so a busy history keeps a few columns instead of one per open branch. HEAD's first-parent chain is never collapsed, is drawn in column 0 on every row and a little heavier; the selected commits' own links are kept whole. A click on an arrow selects and reveals the commit at the other end (loading it first when it is further down, as a hash in a message does); Go to Parent / Child Commit do the same from the keyboard. After a checkout the reload it already causes moves column 0 to the new branch, keeping the selection and the top row. A line keeps its lane's colour across the jump. A row draws at most 5 columns (REQ-LOG-139, DESIGN.md §11.13): past that, columns 0 to 3 stay (or 0 to 2 and the node in 3, when the node is further right) and every other line and arrow of the row goes into column 4, the *bundle*: one line per pair of columns in `descriptionForeground`, `min(1.5·√n, 6)` px wide, and its arrows one stack of up to 3 arrowheads; the node and HEAD's line are never in it, and the graph column is at most 5 lanes wide. The pointer on the bundle draws it in `focusBorder` and the row's tooltip says *n links to <subject> grouped · click to choose one*, <subject> the commit the grouped links share at this end (*n links grouped* when they share none). A click on a stack whose arrows point at one commit goes there; at more, a drawn menu lists them (titled after that shared commit; at most 8: a dot in the lane's colour, the subject, the short hash; Up / Down wrap, Home / End, Enter or Space choose, Escape or Tab close back to the row and keep the selection, a click elsewhere closes it), and *Show N more…* opens a Quick Pick of all of them (the first 1 000, the placeholder saying so when there are more). Off is the graph as before; Collapse Linear Branches is its own toggle and combines with it. *Compact graph on* / *off* is announced once. There is no Long Edges toggle: removed it and `log.longEdges` (REQ-LOG-007 withdrawn); Compact Graph covers long lines. Below a 520 px content box (a 536 px toolbar) the three toggles show `.*`, `Aa` and an icon each instead of their words (names and tooltips unchanged), the toggles are 3 px a side, a filter chip's text is cut short with an ellipsis (its ✕ kept, at least a few characters of its label, its whole text still its name; it takes most of the room left), and the text field gives up width first (down to 28 px) and does not grow while a chip is there to take the room, so the toolbar stays one row down to 300 px.

**Collapse Linear Branches** (title bar, `fold`; `log.collapseLinearBranches`, REQ-LOG-008; while collapsed the title bar and the palette offer **Expand Linear Branches**, `unfold`, in its place, DESIGN.md D12) folds every run of at least two commits with one parent, one child and no branch or tag into the row above it, which says `⋯ N more` and draws the segment below it dotted. A run is looked for within one loaded page, so one crossing into the next page stays expanded.

Columns other than Subject can be hidden with `log.hiddenColumns`; `repository` hides the Repository column (REQ-LOG-140), which the drawn column menu lists first as a checkbox with more than one repository, and *Reset Column Order and Widths* does not show it again. While the details pane shows a commit, Author and Date are hidden from the rows so the subject keeps its room; closing the pane returns that space in every preview placement.

### Filters

**Repository column** (REQ-TW-005, DESIGN.md §11.11): when the workspace has more than one repository, the first column after the lanes is *Repository*: a 3 px bar in the repository's colour (the Repositories view's; the foreground colour where a theme leaves that chart colour empty, as both high contrast themes do for orange) and its label in the muted colour, cut with an ellipsis, the path in the tooltip. Every row and the header give it one width: the widest label and its bar, measured by the page, at most 8em and 20% of the row; it gives way like Author and Date but keeps the bar and about one character. The cell is hidden from screen readers; the row's accessible name says *in app*. A run of consecutive rows from one repository shows the name once, on its first row, and one unbroken bar the rows' full height; the next repository's run starts with its name and its colour (REQ-TW-034). While a run's first row is above the top of the list, its name stays pinned at the top over the column, and moves up with the run's last row as the next run reaches the top. With one repository there is no column. There is no setting: `log.showRootNames` was removed.

**Settings apply at once** (REQ-SET-011): a change to an `gongjubao.log.*` setting reaches the open Log without Refresh Log. The ones the host lays the rows out by (`showAgentCheckpoints`, `collapseLinearBranches`, and `gongjubao.preferCommitDate`) load the rows again, quietly; the others are sent to the page, which draws again. A write by the Log itself (a toolbar toggle, the column header) is left to the code that wrote it.

Reach: the Log toolbar (`view/title` of the Log view), the Command Palette, or the text box in the pane.

| Dimension | How to set it | Chip text |
|---|---|---|
| Branch | **Filter Log by Branch…**: a multi-select list in sections — Favourites (starred in the branches popup), HEAD, Local Branches, Remote Branches, Tags, Recent (the last ten checked out, from the reflog) — a ref appearing in each section it belongs to; newest activity first; typing searches. Ticked refs show the union of their history. Each row's button (**Exclude from the Log**) marks it `excluded` and subtracts its history (`^ref`); the same button (**Stop excluding**) undoes it | `on {refs}` (excluded refs show as `-ref`) |
| Author | **Filter Log by Author…**: multi-select, one entry per email address, sorted by name, sampled from the latest 10 000 commits | `by {users}` |
| Date | **Filter Log by Date…**: two input boxes; anything `git log --since` accepts (`2026-01-31`, `2 weeks ago`) | `made since / until / between` |
| Path | **Filter Log by Path…**: VS Code's open dialog at the repository, files and folders, several at once; a path outside the repository is dropped. Until 2026-10-09 there was no way to set it | `for {paths}` |
| Text | the `Text or hash` field (tooltip "Filter by Commit Message or Hashes"), with **Regex** and **Match Case** toggles (pressed: the option-toggle colours and a check icon) | `containing {text}` |
| Signature | **Filter Log by Signature…**: Verified / Not verified (applied to the page after git returns, since git has no predicate for it) | `signed and verified` / `not verified` / `signed or not` |

Filters combine with AND. Each chip has a close button; **Reset Log Filters** (or the **Reset filters** link in the empty state) clears everything. An invalid regex is reported inline and does not clear the current results. Filters are saved per workspace and a restored filter set is announced with a notification that offers Reset filters, so a stale filter is never mistaken for an empty repository.

**A repository with no commits** is a state of its own, not an error and not an empty filter. When no rows came back, no filter is set, and a repository in scope has no commits yet, the pane's empty state reads *No commits yet. The first commit will create &lt;branch&gt;.* (the unborn branch's name; *the current branch* if git did not give one), with no **Reset filters** link because there is nothing to reset (REQ-GIT-005, IT-GIT-006). With a filter set, the empty state is the filter one above, whatever the repositories hold. With several repositories in scope, the first one without commits supplies the name.

When a text, author or path filter is the only narrowing, the commit index (below) answers it; otherwise `git log --grep/--author/--since` does. Both give the same rows.

```mermaid
flowchart TD
  A["Pick a filter or type text"] --> B{"Invalid regex?"}
  B -->|"yes"| C["Show message, keep current rows"]
  B -->|"no"| D["Save filters to workspace"]
  D --> E{"Index complete and filter is text, author or path only?"}
  E -->|"yes"| F["Page taken from the index, git asked for exactly those commits"]
  E -->|"no"| G["git log with grep, author, since, until, refs, pathspec"]
  F --> H["Apply signature filter to the page"]
  G --> H
  H --> I{"Any rows?"}
  I -->|"no"| M{"A filter is set?"}
  M -->|"yes"| J["No commits matching filters, Reset filters"]
  M -->|"no"| N{"A repository in scope has no commits?"}
  N -->|"yes"| O["No commits yet. The first commit will create the branch"]
  I -->|"yes"| K["Draw rows and filter chips"]
```

**Log Highlighters…** opens a multi-select of four highlighters: My Commits (bold), Merge Commits (dimmed), Current Branch (background), Not Cherry-Picked Commits (dimmed, computed with `git cherry` against a source branch). Turning Not Cherry-Picked on asks for the source branch, and it is kept per repository; to change it, toggle the highlighter off and on. Cancelling leaves it on with nothing greyed. Highlighter choice itself is not persisted.

**Open Another Log Tab** opens a second Log in the editor area with its own state (note the filter persistence caveat in the notes file).

### Navigation and refresh

| Action | Behaviour |
|---|---|
| **Go To Hash/Branch/Tag** | Asks for "Enter hash or branch/tag name:", selects that commit and pages in more history if it is not loaded yet. If it exists but the filters hide it, says `{x} doesn't match the filters` and offers **View and reset filters**. If it does not resolve, says `'{x}' does not look like a commit hash`. The same paging serves **Show Commit Details** from a blame annotation, which opens the Log first and then pages to the commit and selects it; only a commit the Log's filters exclude gets the filters message. |
| **Go To Parent Commit** / **Go To Child Commit** | Move the selection from the clicked (lead) commit; `Right` / `Left` while the Log is focused. With several parents or children a quick pick asks which; children are derived from the loaded page. |
| **Focus Log Text Filter** | `Ctrl+L` while the Log is focused. |
| **Refresh Log** | `Ctrl+F5` while the Log is focused. Rescans repositories and reloads the first page. |
| **Show in VCS Log** | Takes a commit hash from other surfaces (History, blame), focuses the Log and selects it; if filtered out, offers to reset filters. |

### Selection

| Gesture | Result |
|---|---|
| Click a row | Replaces the selection; clicking the only selected row again clears it |
| `Ctrl`/`Cmd`-click, `Ctrl`/`Cmd`+`Space` or `Enter` | Adds or removes a row (bounded at 500) |
| `Shift`-click, `Shift`+`Enter` | Extends a range from the anchor |
| `Up` / `Down` | Move focus between rows (does not change the selection) |
| `Enter` / `Space` on a row | Same as a plain click |
| `Menu` key or `Shift`+`F10` on a row | Opens the commit menu for it |
| `Escape` (no menu open) | Clears the selection and closes the details pane; the palette's commit commands then say to select a commit |
| Right-click | Keeps the selection if the row is in it, otherwise selects only that row |

**A filter removed keeps the selection** (REQ-LOG-138). Whatever only removes conditions, so that the Log lists every commit it listed before (a chip closed, Reset filters, the text field emptied, a picker left with nothing chosen, one of two date bounds removed, an excluded ref taken out, a value added to the author, ref, path or signature picker, whose values are a union), the selected commit stays selected and the Log scrolls it to the middle of the view, paging the unfiltered Log forward when it is further down than the first page (as a revealed commit is paged to, REQ-LOG-080; git is asked first whether the Log lists it at all). Any other change (a condition added or changed, a value taken out of a union) keeps the selection only when the commit is on the new first page, and pages nothing for it. The row is the grid's tab stop and its `aria-selected` is true; the keyboard focus moves to it when the focus was in the grid or nowhere (a closed chip), never out of a field. A multi-selection that holds the commit stays as it was.

The selection travels to the extension as a list of hashes; the extension keeps only well-formed commit hashes. The order the user clicked is not the order of the comparison: with two commits the older (by log position) is always the left side.

### Details pane

Opens when a commit is selected. For one commit it shows the full message, author name as a mail link, committer, dates, abbreviated hash (click copies the full 40 characters; every shortened value has its full text in a tooltip), signature phrase (click copies the signer and key on one line, `Name <email> key ABCD1234…`), repository, and the changed files as a tree. Each changed file's name sits in a box in its git decoration colour (modified, added, deleted, renamed: border, text and a light tint), the box the link that opens its diff (pointer and underline with a stronger tint on hover, the focus outline from the keyboard, one tab stop per file), the status letter after it in grey (M, A, D, R; never git's `R100`); a rename shows its old name in a dashed box, →, then the new one (REQ-LOG-132). With two commits selected it lists the files that differ between them (`git diff --name-status <older> <newer>`) and names both commits, with a **Compare Versions** button. With more than two it shows `N commits selected` and the union of their files, with no Compare Versions. While the pane is loading, the shared waiting indicator appears after the usual delay.

**Contained** (REQ-LOG-051) reads **Show** until clicked, because the answer walks history from every ref: then `git for-each-ref --contains=<hash>` over branches, remote branches and tags fills it with short names, six of them and **Show All (n more)** for the rest (`no branch or tag` when nothing contains it). Selecting another commit resets it. In the message (REQ-LOG-052) a commit hash is a link that goes to that commit in the Log (with the same answers as Go To when it is filtered out or unknown), and an issue id matching `log.issuePattern` links to `log.issueUrl` with `{id}` filled in — an `http`/`https` URL only. The pattern runs on the first 4096 characters under a hard 50 ms limit (`node:vm`'s timeout, which interrupts a backtracking regular expression); a pattern stopped by it gives that message no issue links, and the output channel says so once per pattern.

### Changed files

The tree groups by directory or is flat (`log.groupChangedFiles`). Clicking a file, or Show Diff for This Commit in its menu, opens that file at the commit against its first parent (empty left side for an added file or a root commit), and then reveals that file's history without taking focus. Right-click a file, or press the Menu key or Shift+F10 on its focused name, for VS Code's own menu (`fileContext`): Show Diff for This Commit, Compare with Local, Show File at Revision, Show History, Blame Revision; Copy Path, Save Patch for This File…; Revert This File's Changes, Apply This File's Changes, in three groups, each under its command's title (`FILE_MENU` in `src/core/log/files.ts`). One file at one revision has one word per action in this menu and the File History's row menu: Show Diff for This Commit, Show File at Revision, Blame Revision and Save Patch for This File… are the History's own commands (`gongjubao.showCommitDiffForFile`, `gongjubao.showFileAtRevision`, `gongjubao.historyBlameRevision`, `gongjubao.historySaveFilePatch`), run on the file the context names. What a file the commit deleted cannot do is hidden (Compare with Local, Show File at Revision, Blame Revision, Revert This File's Changes), where the drawn menu before it had those items off with a tooltip. A file that has left the working tree since is refused at the click: *Compare with Local was not started: <path> is not in the working tree.* (Blame Revision the same; Revert adds *Nothing was changed.*). The page no longer posts a file action itself; every item runs from VS Code's menu, whose context is checked as a page message (REQ-ARC-031).

With the Log filtered by paths (REQ-LOG-063), the tree shows only the files under them, headed `N of M files, under the filtered paths. Show All`; **Show All** lists every file and **Show Only Affected** goes back. For a merge commit (REQ-LOG-062), **Show Changes to Parents** splits the tree into `Changes to <parent>` sections, one per parent, from `git diff --name-status <merge>^<n> <merge>`; a file under a section opens against that parent, and **Show Combined Changes** returns to the combined list.

Most of these actions are handed the commit and the path. Three are not, and the pane translates for them (IT-LOG-061): **Show History** opens the History view for that file in the repository the commit belongs to (it takes a file, not a hash); **Blame Revision** opens the working-tree file, then the file as it was at that commit in a read-only tab beside it, `<file> @ <short hash>`, annotated as of that commit (`gongjubao.annotateRevision`, as the History's Blame Revision); **Save Patch for This File…** writes that commit's change to that file only, as `git format-patch` (`gongjubao.saveCommitPatch` with the file, as the History's; before, Create Patch… wrote the whole commit's). Revert and Show File at Revision find the commit's repository by asking git which repository has it (the Log's own first), so a commit from the second repository of a multi-root window acts on the second repository (IT-HIS-028).

**Revert This File's Changes** applies the reverse of that commit's change to that path, in the working tree of the repository that holds the commit, and nowhere else. **Apply This File's Changes** applies the same change forwards (REQ-APL-024): a file's part of a commit from another branch, merged into a file you may have edited elsewhere. Neither stages or commits, and each refuses (`Cannot revert <path>: …`, `Cannot apply <path>: …`) when the change does not fit, changing nothing. Each asks first, over the Log or the History where it started, else in a modal (REQ-NTF-021), naming the commit and the file (**Revert**, **Apply**), since the file on disk changes and nothing here undoes it, and refuses while an editor holds unsaved changes to the file ("<file> has unsaved changes in an editor; save or revert them first …", the file named as VS Code names it, relative to its workspace folder and with the folder's name in a multi-root workspace), as do Apply and Revert This Hunk when they write the working tree. Once written, the repository is refreshed and the status bar says "Reverted this change in <path>" or "Applied this change to <path>". The File History's row menu runs the same implementation for its items of the same names. **Show File at Revision** opens that path's content as of the commit, read-only, from the repository that holds the commit. The diff preview is placed with `log.diffPreview.location` (`right`, `bottom`, `off`).

```mermaid
flowchart TD
  A["Click a changed file"] --> B["openFileDiff with hash and path"]
  B --> C{"Hash well formed and path inside the repository?"}
  C -->|"no"| D["Ignored"]
  C -->|"yes"| E["Left is first parent or empty tree, right is the commit"]
  E --> F["Open the diff"]
  F --> G["Reveal file history, preserveFocus, not awaited"]
```

### Context menus

Right-click a commit row for the commit menu, VS Code's own, grouped with separators Inspect, Apply, Browse, Rewrite, Publish, Create, Navigate, Open (29 rows: Copy Revision Number, Copy Diff (the whole commit's `git format-patch` text to the clipboard), Save Patch…, Compare Versions, Compare with Local, Ignore in Blame: Add to Ignore-Revs File, Ignore in Blame for This Session (REQ-BLM-034: see Blame); Cherry-Pick; Checkout Tag or Revision…, Open This Commit in New Window; Reset Current Branch to Here…, Revert Commit, Undo Commit…, Edit Commit Message…, Fixup…, Squash Into…, Drop Commits, Squash Commits…, Interactively Rebase from Here…; Push All up to Here…, Add Commits to Remote Branch…; New Branch…, New Tag…; Go To Parent Commit, Go To Child Commit; Open Commit on Remote, Copy Commit Link, Open Pull Request (REQ-EDT-056 and REQ-EDT-057: see Editor, *Open a commit on remote*; until then the Open group held the file command Open on Remote, which opened the active editor's file)). The items are `webview/context` contributions and read as their commands' titles; the page writes each right-clicked row's `data-vscode-context` (`webviewSection: logCommit`, the selection, `logSelection`, `logMerge`, `logTip`), and VS Code's Cut, Copy and Paste are left out. An item that cannot run is **hidden**: one that needs exactly one or two commits on another count (Compare Versions needs two), every rewrite while a rebase, merge, cherry-pick or revert is in progress (`gongjubao.operationInProgress`), and Fixup… and Squash Into… on a merge commit. What the menu cannot see is answered when the item is clicked: the extension asks the rewrite guard as the drawn menu did, and a refused item shows the reason as a warning in the reference implementation's phrasing ("Cannot … during rebase", "Commit … is not in the current branch", "Commit … has N parents") and runs nothing. Rows that take any number of commits (Copy Revision Number, the two Ignore in Blame rows, Cherry-Pick, Revert Commit, Drop Commits, Squash Commits…, Add Commits to Remote Branch…) receive the whole Log selection with the clicked commit first (the right-click keeps a selection the row is part of, and otherwise selects the row alone); Compare Versions receives the two selected commits, older first. (Until 2026-10-08, only the clicked commit arrived, so Revert, Drop, Squash and Add Commits acted on one commit of several.) Cherry-Pick, in the Apply group, is not subject to the rewrite guard.

**Compare with Remote…** (`gongjubao.compareWithRemote`; the Log toolbar's compare button, and a repository row's context menu in Repositories, REQ-LOG-133) asks which remote branch to compare HEAD with, every time, in a quick pick of the repository's remote-tracking branches (`<remote>/HEAD` left out) with the branch's upstream first, marked *upstream*, and so preselected. The comparison is the two-revision one Compare Versions opens: the files that differ between the remote branch and HEAD in a root of the Compare view, `origin/main ↔ HEAD` (REQ-DIF-114), the first file open in the diff viewer (one file opens alone). From a row it is that row's repository, from the toolbar the Log's. With no remote branches it says so and opens nothing.

On the current branch's newest commit, when the branch's upstream does not have it or it has none, **Push…** (`gongjubao.push`: its review, to the upstream, or the Push dialog's choice of remote) stands where *Push All up to Here…* stands; on any other commit, and on a pushed tip, *Push All up to Here…* is there (REQ-LOG-131). Which commit is a tip comes from the repositories' state (`tips`, sent to the page on every state change). The `Menu` key and `Shift`+`F10` open the same menu at the focused row; VS Code's menu has its own keys and closes on `Escape`. The changed-files menu and the column header's are VS Code's own too (Changed files, and the header above); the column names' drop-down is the shared webview menu of DESIGN §7.4 (`.ij-menu` in `base.css`, `presentMenu`).

Right-click a ref chip for that ref's own menu instead, also VS Code's (`webviewSection: logRef`; local branch: Checkout Branch…, New Branch…, Checkout and Rebase onto Current, Compare with Current, Show Diff with Working Tree, Rebase Current onto Selected, Merge into Current, Pull…, Update, Push…, Rename Branch, Delete Branch, Copy Branch Name; remote branch: Checkout Branch…, New Branch…, Compare with Current, Show Diff with Working Tree, Merge into Current, Pull…, Delete Branch on Remote…, Copy Branch Name (`origin/main` as shown, REQ-BRN-087); tag: Checkout Tag or Revision…, Delete Tag, Push Tag). A command invoked from a chip receives that ref and acts on it without asking again; invoked from the palette it asks. A command run from either menu takes only a commit hash, hashes, or a validated ref name from the row's context.

```mermaid
sequenceDiagram
  participant U as User
  participant W as Log webview
  participant V as VS Code
  participant E as Extension
  U->>W: "Right-click a row or ref chip"
  W->>W: "Select the row; write its data-vscode-context"
  W->>V: "contextmenu"
  V->>V: "Show the webview/context items whose when clauses hold"
  U->>V: "Choose an item"
  V->>E: "Run the command with the row's context"
  E->>E: "Check the command and the hashes or ref"
  E->>E: "Ask the rewrite guard about the commit"
  alt "refused"
    E-->>U: "Warning: the reason, in the reference implementation's phrasing"
  else "allowed"
    E->>E: "Run the command on the commit, the selection or the ref"
  end
```

### Loading, paging and caching

**Agent checkpoints are not walked** (REQ-LOG-136). VS Code's agent host (1.133 and later) keeps a checkpoint of every chat turn as `refs/agents/<session>/checkpoints/turn/<n>` (`refs/agents/chats/<key>/…` for a peer chat): `git commit-tree` commits *Agent host session … baseline checkpoint*, *turn N start* and *turn N*, which no branch reaches. The chat extension before it wrote `refs/sessions/<id>/checkpoints/turn/<n>`. The unfiltered Log walks `--exclude=refs/agents/* --exclude=refs/sessions/*/checkpoints/* --all`, so those commits are not rows, a text filter does not find them, and the commit index takes its tips without them; a commit that a branch, tag or remote branch also reaches stays, and another ref under `refs/sessions/` (not `…/checkpoints/…`) is walked as before. `gongjubao.log.showAgentCheckpoints` (off) walks them again and reloads the Log at once. History's *All Branches* scope still walks every ref.

**The stash entries are not walked** (REQ-LOG-141): the unfiltered Log walks `--exclude=refs/stash --all`, so a stash and its *index on …* and *untracked files on …* commits are not rows. A text filter does not find them, and the commit index does not count them. The **Stashes** tab of the Changes view lists them (see [Stash and patches](#stash-and-patches)). A stash commit that a branch or tag also reaches stays a row, with the `refs/stash` chip when it is the newest stash.

**Signature keys** (REQ-LOG-137). git checks an SSH signature against `gpg.ssh.allowedSignersFile` and a GPG signature against the GPG keyring, on the machine where git runs. Two settings give the extension its own keys, for its own signature reads only: a `%G` format or `--show-signature` among the options (not after `--end-of-options` or `--`), never a command that changes the repository. Those reads are the visible rows' lookup, the signature filter's page, the details pane and blame's hover. Built only in a trusted workspace, at activation, when trust is granted and when a setting changes; each build goes into a new `mkdtemp` folder under `<global storage>/signatures/` and replaces the last one when complete (the old one is removed a minute later, or when the window closes, so another window or a read in flight never sees a half-built one); a signature read waits for a build in progress, at most 10 s and never past its own cancellation; after that it runs without the keys and the log says so once per build. A window touches the folder it reads every two minutes, and each build removes the `build-*` folders untouched for 10 minutes (a window that crashed). The copies of the GPG key files are deleted once gpg has imported them.

- **SSH.** `gongjubao.signatures.allowedSigners` is a path to an allowed-signers file or the lines themselves. The build writes one `allowed_signers`: the user's own (`git config --global --path --get gpg.ssh.allowedSignersFile`, when set and readable), then the setting's. Every signature read gets `-c gpg.ssh.allowedSignersFile=<that file>` after the base configuration. A repository's own `gpg.ssh.allowedSignersFile` is overridden while the setting is set.
- **GPG.** `gongjubao.signatures.gpgKeyFiles` lists public key files. Each that is public key data is copied in and imported (`gpg --homedir <build>/gnupg --no-autostart --import`); the imported primary keys get ownertrust 5 under `trust-model direct`. The gpg is the one git runs (`gitsGpg`): the last `gpg.program` or `gpg.openpgp.program` value of `git config --system`, then `--global` (which wins), read with includes and with `GIT_CONFIG_COUNT` and `GIT_CONFIG_PARAMETERS` emptied; a repository's own value and those variables are not read. On Windows, when that is unset or `gpg` (`gpg.exe`, any case), it is Git for Windows' own `<Git>\usr\bin\gpg.exe` (three folders above `git --exec-path`; the installer's PATH has only `Git\cmd`), else `gpg` from PATH. Before any import, `<gpg> --homedir <keyring> --version` (`LC_ALL=C`) must print a `gpg (GnuPG)` line and a `Home:` line that is the keyring (`usesHome`), so a wrapper cannot import into or trust keys in the user's own keyring; if it does not, PATH `gpg` is asked the same, and if neither answers, no keyring is built and those commits stay `E`. After the import, the ownertrust runs only when the private folder holds `pubring.kbx` or `pubring.gpg` (`fillKeyring`); else the keys are not trusted or used, the copies are already removed, the log says so and those commits stay `E`. Known limit: a `gpg.program` from the user's own global or system config that answers `--version` honestly and changes its home on other commands can still add public keys to the user's keyring, and a wrapper that writes to both folders passes the pubring check as well. Git for Windows' own gpg is an MSYS program and reads `C:\…` in `--homedir` and `GNUPGHOME` as relative to its working directory: on Windows the check asks with `C:\…` first, then with `/c/…` (`msysPath`, `//server/share/…` for UNC), and the form that answers is used in the import, the ownertrust and the second pass's `GNUPGHOME`; a native gpg (Gpg4win) gets `C:\…`. git checks with the user's own keyring first; only the commits that answer `E` are asked again with `GNUPGHOME=<build>/gnupg` (one more git process per batch). The user's own `G`, `U`, `B`, `X`, `Y`, `R` stand.
- **Files.** Read on the machine where git runs, `~` is the home there; absolute paths only, never a UNC or device path on Windows; opened without blocking and used only as a regular file of at most 1 MiB that is key content (allowed-signers lines with a key on every line that is not blank or a comment; GPG public key data, binary or armoured, whose every OpenPGP packet is a public key, public subkey, user ID, user attribute, signature, trust or marker packet, with no text around the armour). A UTF-8 byte order mark is removed; a UTF-16 file is not used, and the log says it is UTF-16. A file that cannot be read is named in the GongJuBao log.
- **Remote window.** Files on this computer come from the companion's own settings, `gongjubaoCompanion.allowedSignersFile` and `gongjubaoCompanion.gpgKeyFiles` (scope `application`, not synced, so a remote machine or a repository cannot set them), as the user set them (`inspect().globalValue`, never a default another extension's `configurationDefaults` gives). The companion (1.2.0, `gongjubaoCompanion.signatureKeys`, no argument) reads only those, with the same checks, at most 16 files; GongJuBao checks the answer again (`parseSignatureKeysAnswer`) and uses only entries for paths those settings name.
- **Trust.** A file with several keys trusts every key in it; a `cert-authority` line trusts every certificate that CA signs; git does not match the principal against the committer.
- **A failing batch.** git 2.25, 2.26 and 2.29 die with `BUG: gpg-interface.c` on an SSH-signed commit (2.34 and later answer it). A batch git fails is split and asked again; the commit that fails alone is `E`, the rest keep their answers.

Neither setting set, or an untrusted workspace: nothing is added, and git uses the user's own allowed-signers file and keyring. The user's git config and `~/.gnupg` are never written.

```mermaid
flowchart LR
  A["Trusted: activation, trust granted, setting changed"] --> B["New build folder"]
  B --> C["allowed_signers: the user's own, then the setting's"]
  B --> D["Private keyring: public keys only"]
  E["Remote window: companion's own settings"] --> F["Companion reads, sends key content"]
  F --> G["Checked again, paths matched"]
  G --> C
  G --> D
  C --> H["Every signature read: -c gpg.ssh.allowedSignersFile"]
  D --> I["Second pass for E rows: GNUPGHOME"]
```

In the Log's page the rows, the commit's details and its changed files each wait under their own indicator (DESIGN §8.1, REQ-LOG-130): a refresh, a branch switch or a reopened view keeps the rows and shows the badge *Updating…* over them at once, and from 300 ms dims them under the overlay (a first load, with no rows yet, shows the overlay with the label); a new selection shows *Loading commit details…* over the fields and message and *Loading changed files…* over the files, each region dimmed once. A wait that ends within 300 ms dims nothing. The page's one live region is emptied only by the wait that wrote it, so the rows' wait ending does not cut the details' read-out short. A reload nobody asked for (a fetch, the timer's fetch, a commit or branch made outside VS Code) shows no indicator and keeps the user's place: as many rows as were shown, the row at the top of the view where it was, and the selection.

The tree views that load (Repositories, Changes, Worktrees) cannot be dimmed or overlaid, so a load of theirs that lasts past 300 ms shows the view's own progress bar until it ends, and a quicker one shows nothing (DESIGN §8.1, REQ-LOG-130): a rescan and a repository's state refresh show it on Repositories and Changes, the worktree lists on Worktrees. Measured on 2026-11-01 inside the extension host: on the stress workspace (61 repositories, 91 573 directories) a rescan takes 2.8 s, one repository's state 677 ms and the worktree lists 532 ms (21 ms since the Worktrees view lists only top-level repositories, c9073196; IT-LOG-130 holds that list past the clock); on `large` and `medium` a rescan takes 222 and 214 ms (at most 351 and 304 ms), a state refresh about 95 ms and the worktree list 13 ms.

The first page is `log.initialPageSize` commits (manifest default 1000); scrolling near the end asks for the next page. Only one page or reload runs at a time, so a rescan cannot undo a page that is in flight, and a reload is skipped when only working-tree files changed. Rows are virtualised: the DOM holds a viewport of rows, not the history. A page is posted without the pass-through segments the row above already implies, and the page puts them back: under N open branches each row used to carry N segments (IT-PERF-117).

The webview is not retained when hidden. The extension remembers the first page it drew, and when the view is reopened it posts that page at once while `git log` runs again, once per show: the reopened page's `ready` starts the reload, and the visibility event starts none (IT-PERF-116; it used to run `git log` twice and post the page three times); the cache is used only for the same repository scope and the cached page never starts paging. If the first page takes more than five seconds and the repository has no commit-graph, `log.commitGraph` (`ask` by default) offers to write one (`git commit-graph write --reachable --changed-paths`); `on` writes without asking, `off` never, and nothing is written in an untrusted workspace.

```mermaid
flowchart TD
  A["View opens, webview sends ready"] --> B{"Cached page for this scope?"}
  B -->|"yes"| C["Post cached rows, more false, busy true"]
  B -->|"no"| D["Waiting indicator if the page is slow"]
  C --> E["Reload first page"]
  D --> E
  E --> F["git log, or hashes from the index"]
  F --> G["Layout rows and send graph"]
  G --> H["Scroll near the end sends requestMore"]
  H --> I{"A page or reload in flight?"}
  I -->|"yes"| J["Request ignored"]
  I -->|"no"| K["Load next page and append"]
```

### Commit index

An on-disk index of subject, author, and touched paths makes text, author and path filters fast. It is built in the background by one streamed `git log --all --name-only` (the ref tips fed on stdin) with no progress; **Resume Indexing** shows a cancellable "{repo} Log Indexing…" status progress; records are written 5 000 at a time as they are parsed and git waits while a write is behind, so memory stays small (since M4, it used to page with `--skip` and re-walk history fifty times). The file header is marked complete in place when the walk ends. A cancelled build resumes after its last whole record, with `--skip` over the same ref tips; anything else starts over. Two builds never run at once: a running one is cancelled and a stale queued one is skipped. When a ref moves forward (a fetch, a commit) only the new commits are walked, `git log <tips> ^<indexed tips>`, and put first in the file (on the 250 000-commit reference repository, one ref one commit ahead: about 1.1 s of git, against 30 s for the whole walk); when an indexed commit is no longer reachable (a branch deleted, a reset, a rewrite) the whole index is walked again, so a dropped commit never answers a filter. A filter is answered from it only when it is complete **and** current — its saved ref tips match the repository's — and otherwise by `git log`; until 2026-10-09 a stale index answered, so commits made since the build were missing from a filtered Log. The file has a version. A file of another version, or without one, is not read, and the index is built again. Before a build adds to the file, it reads the header from the disk, because another window can have written it. The storage directory is created if missing. Indexing is off for repositories over `log.indexing.maxCommits` (default 500 000) or when `log.indexing.enabled` is false. **Show Repositories with Disabled Indexing** lists them with the rule that caught each and offers to index one anyway; **Resume Indexing** builds or resumes the index for the first repository. The index is only ever a speed-up: filters it cannot answer exactly (dates, branches, exclusions) go to git, and a missing or stale index never changes the rows.

### Host verification

`log.hostVerification` (`off` or `github`, default `off`) asks the GitHub API whether commits are verified, and shows that as its own badge separate from git's lock. It is the extension's only network call, needs a trusted workspace and an already-granted GitHub session (it never prompts), asks at most 10 requests of 100 commits per page, and falls back to git's own answer when offline, rate-limited or signed-out. Only remotes parsed as GitHub are asked.

### Settings

| Setting | Default | Effect |
|---|---|---|
| `gongjubao.log.initialPageSize` | 1000 | Commits per page |
| `gongjubao.log.dateFormat` | `absolute` | `absolute` or `relative` |
| `gongjubao.preferCommitDate` | false | Show commit date, not author date (Log and Blame) |
| `gongjubao.log.compactReferences` | true | First ref chip plus overflow count |
| `gongjubao.log.showTagNames` | true | Tag chips |
| `gongjubao.log.showAgentCheckpoints` | false | Walk VS Code's agent checkpoint refs (`refs/agents/*`, `refs/sessions/*/checkpoints/*`) in the Log (REQ-LOG-136) |
| `gongjubao.log.collapseLinearBranches` | false | Fold linear runs into the row above them |
| `gongjubao.log.signatureTint` | false | Tint signed and unsigned rows |
| `gongjubao.log.hiddenColumns` | `[]` | Hidden columns: `repository`, `author`, `date`, `hash` (Subject cannot be hidden) |
| `gongjubao.log.groupChangedFiles` | `directory` | `directory` or `flat` |
| `gongjubao.log.diffPreview.location` | `right` | `right`, `bottom`, `off` |
| `gongjubao.log.issuePattern`, `gongjubao.log.issueUrl` | empty | Issue-id linkification |
| `gongjubao.log.commitGraph` | `ask` | `off`, `ask`, `on` |
| `gongjubao.log.indexing.enabled`, `gongjubao.log.indexing.maxCommits` | true, 500000 | Commit index |
| `gongjubao.log.hostVerification` | `off` | `off` or `github` |
| `gongjubao.signatures.allowedSigners` | empty | SSH allowed signers added to the user's own for the extension's signature reads: a path, or the lines (REQ-LOG-137) |
| `gongjubao.signatures.gpgKeyFiles` | `[]` | GPG public key files in the extension's own keyring, asked for the commits the user's keyring cannot check (REQ-LOG-137) |
| `gongjubaoCompanion.allowedSignersFile`, `gongjubaoCompanion.gpgKeyFiles` *(companion)* | empty | In a remote window, the key files on this computer the companion reads (REQ-LOG-137) |

### Workflow

```mermaid
flowchart TD
  A["Open the Log in the Git container"] --> B["First page, or cached page while refreshing"]
  B --> C["Filter, navigate, scroll for more"]
  C --> D["Select one commit"]
  C --> E["Select two commits"]
  C --> F["Select three or more"]
  D --> G["Details pane, changed files, file menu"]
  E --> H["Files that differ, Compare Versions"]
  F --> I["Summary count and union of files"]
  G --> J["Click a file to open its diff against the parent"]
  C --> K["Right-click a row or ref chip for its menu"]
  G --> L["Escape clears the selection and closes the pane"]
```

### Incoming commits, drawn hollow

For every local branch with an upstream (REQ-LOG-122), the commits the upstream has and the branch does not — as of the last fetch, `git rev-list <upstream> ^<branch>`, at most 1 000 per branch — are drawn as **empty circles** on the upstream's lane, and the row's accessible name ends `incoming from origin/main`. Only branches `for-each-ref` reports as behind are asked about, so an up-to-date repository costs one command per reload. A branch-filtered Log includes the filtered branches' upstreams, so their incoming commits still appear. A fetch, manual or automatic (`autoFetch.enabled`, on by default), redraws them; once the branch has them (a pull, a merge, Update) they are ordinary filled commits.

The Log now redraws whenever refs move — a fetch, a branch moved, made or deleted — not only when the checked-out branch changes; it compares the ref tips it was drawn against first, so a commit does not reload it twice. The tips it compares are the refs that the walk takes: every ref, less the agent checkpoint refs while they are hidden, and always less `refs/stash` and the snapshot refs of a Pull All Repositories run (`refs/gongjubao/run/`) (IT-GIT-011). A hidden Log reads no refs: hidden when the refs move, or by the time its 150 ms wait ends (relfix4).
