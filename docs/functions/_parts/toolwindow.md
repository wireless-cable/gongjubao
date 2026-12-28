## Tool windows and layout

**Requirements:** REQ-TW-001, REQ-TW-002, REQ-TW-003, REQ-TW-004, REQ-TW-005, REQ-TW-010, REQ-TW-011, REQ-TW-012, REQ-TW-013, REQ-TW-014, REQ-TW-015, REQ-TW-016, REQ-TW-017, REQ-TW-018, REQ-TW-019, REQ-TW-020, REQ-TW-021, REQ-TW-022, REQ-TW-023, REQ-TW-031, REQ-TW-032, REQ-TW-033, REQ-TW-034

**Tests:** E2E-TST-030, E2E-TW-020, E2E-TW-022, E2E-TW-031, UT-TW-031, UT-TW-032, E2E-TW-032, IT-TW-032, UT-TW-033, IT-TW-033, E2E-TW-033, IT-PKG-030, IT-TW-004, IT-TW-010, IT-TW-014, IT-TW-016, IT-TW-021, UT-PKG-024, UT-PKG-027, UT-TW-001, UT-TW-002, UT-TW-003, UT-TW-004, UT-TW-005, UT-TW-010, UT-TW-013, UT-TW-014, UT-TW-015, UT-TW-016, UT-TW-017, UT-TW-018, UT-TW-020, UT-TW-021, UT-TW-022, UT-TW-023, IT-TW-005, E2E-TW-005, UT-TW-034, E2E-TW-034

The shell the rest of the extension lives in: two view containers, the commands that open them, the Repositories view and its scope, and the Git console. The reference implementation has two tool windows, Git (Alt+9) and Commit (Alt+0). The extension reproduces that with these containers:

| Container | Home | Views, left to right or top to bottom |
|---|---|---|
| Git | Bottom Panel | Repositories, Worktrees, Log |
| Commit | Activity Bar (icon `assets/commit.svg`) | Changes, History |

Worktrees is a column beside Repositories (REQ-TW-031); it had its own Activity Bar container before, because three equal columns had left the Log 365 px wide. With `initialSize` 1, 1 and 7 and the workbench's floor of about 222 px a column, the Log is 649 px wide in a 1440 px window (871 px with two columns), measured by E2E-TW-031. A user who had moved the Worktrees view keeps it where they put it after the update; **Reset Layout** brings it back beside Repositories. A panel container lays its views out as columns in manifest order. No host command stacks them, so stacking Repositories over Log stays a drag the user does once; VS Code remembers it.

### Opening and arranging

| Action | What happens |
|---|---|
| **Show Git Panel** (`Alt+9`) | Focuses the Git container. Pressing it again hands focus back to the editor. |
| **Show Commit View** (`Alt+0`) | Same for the Commit container. |
| First activation in a profile | The extension opens the Git panel itself, once. A flag in `globalState` is set before the attempt, so a failing attempt is not retried on every start, and a user who rearranges the views keeps their arrangement. |
| **Reset Layout** | Resets the Git and Commit containers and the four views (`graph`, `repositories`, `worktrees`, `history`) to their declared homes, re-opens the Git panel, and sets the flag. It touches only this extension's views, not the workbench-wide reset. |

No key is bound: the reference implementation's `Alt+9` and `Alt+0` are VS Code's own editor keys, so since the keymap profile was removed they are offered on the welcome page rather than bound (REQ-TW-003). Both commands are in the Command Palette.

Opening Commit opens Git, and opening Git does not open Commit. With `gongjubao.openGitWithCommit` set to `false` neither opens the other; the setting is read at each visibility event, so a change applies without a reload, and it is under *Start here* on the welcome page. The closing half of the field request was withdrawn: the workbench does not say why a view stopped being visible, and hiding the other half when one went away closed the log's webview (which is disposed, not hidden, when its panel closes). So hiding one container leaves the other alone. The workbench commands used (`workbench.view.extension.<id>`, `...resetViewContainerLocation`, `<viewId>.resetViewLocation`) are not in the extension typings. Each is called defensively, and a host that lacks one degrades to an unlinked pair.

Repositories declares `initialSize` 1 and the Log 7, so Repositories starts as narrow as the workbench allows (measured 222 px of an 852 px panel; the floor did not move between 1:7 and 1:50) and the divider can still be dragged.

History is in the Commit container below Changes, not in the Git container.

```mermaid
flowchart TD
  A["Extension activates"] --> B{"Profile already arranged?"}
  B -->|"yes"| C["Leave the layout as the user has it"]
  B -->|"no, or flag is not exactly true"| D["Record the flag"]
  D --> E["Open the Git panel container"]
  F["Reset Layout"] --> G["Reset Git and Commit containers"]
  G --> H["Reset the four views"]
  H --> E
  I["A Git or Commit view becomes visible"] --> J{"Other half already visible?"}
  J -->|"no"| K["Reveal the other container"]
  J -->|"yes"| L["Do nothing"]
```

### Repositories view

**Repositories** (Git panel, left) lists every enabled repository, combined, with no choice required first. A row shows the label (the workspace-relative identity), the branch as a Changes root says it (`a1b2c3d, detached`, `rebasing release/2.4`), `↓behind ↑ahead` when there is an upstream (only the numbers that are not 0), and the change count. The icon and the label are coloured from one of five chart colours chosen from a hash of the repository path, so two windows on one workspace agree and a reload keeps them. The tooltip carries the path, upstream, shallow-clone note and any in-progress operation. Rows are sorted by the label shown, using the user's locale, so `alpha`, `Mango`, `zebra`. The Log shows the same label and colour in a Repository column while there is more than one repository (one palette, `repositoryColour` / `repositoryColourVar` in `src/core/workspace/identity.ts`, for both).

| Control | Behaviour |
|---|---|
| Select one or more rows | The Log shows commits from exactly those repositories, and the Changes tree is narrowed the same way. Selecting nothing means every repository, never none. A selection that names a repository that has since gone keeps the survivors, and falls back to all when none survive. |
| Branch control on a row (inline **Switch Branch**) | Opens a quick pick of local and remote branches (never tags). Typing a name that matches no branch adds **Create branch `<name>`**, created from the current HEAD and checked out. A name git would refuse produces no create entry. |
| Right-click a row | Update Project, Fetch, Pull, Push…, Force Push, Merge, Rebase, Branches…, New Branch…, Checkout Tag or Revision…, and Remove Repository from Workspace. Each acts on the row under the cursor. The handler accepts only a repository object it knows, so a branch name or hash passed by another caller cannot select one. |
| **Search Repositories** (the Repositories title bar's `…` menu) | Input box; narrows the list to rows whose label contains the text (case-insensitive substring, not fuzzy). An empty query shows all. |
| **Filter by Repository…** | Quick pick with **All repositories** first, then one entry per repository. Narrows the Repositories list, the Log and the Changes tree, exactly as selecting that repository's row does; **All repositories** restores the combined view. Dismissing the picker changes nothing. |

The scope is a filter, never a container: applying it does not change the shape of any tree, and clearing it restores the combined view. A filtered view says so (REQ-TW-033). The Log, filtered (branch, user, date, path, text or signature), tints its toolbar and column header at 22 %: in that filter type's colour while all its filters are of one type, else in the filtered colour; each chip has its type's colour (`gongjubao.logFilterBranch`, `…User`, `…Date`, `…Path`, `…Text`, `…Signature`; `gongjubao.filteredView`, all contributed theme colours). Changes (Filter by Conflicted File, or a scope that leaves an open repository out) and Branches (such a scope) show a tinted strip above their rows that says the filter, *Filtered: conflicted files only*. When that filter hides every change, the empty page says *No conflicted files. The filter hides N changed files.* with *Show All Changes*, which turns the filter off. Repositories, a native tree that cannot be tinted, shows its search as the tree's message, *Filtered: name contains api*. A screen reader gets the same words: the Log toolbar's name, the tree's name, and the page's live region when the filter changes. Selecting a row in Worktrees scopes to that row's path in the same way, selecting a repository heading there (shown when several repositories are open) scopes to that repository, and selecting nothing clears it.

Title-bar actions on Repositories, Worktrees and Commit are icons with tooltips. A `navigation`-group action must declare a codicon `icon` and a `title`. Secondary actions sit in non-navigation groups, so they fall into the overflow menu.

The Worktrees view is searchable (**Search Worktrees**) in the same way; with several repositories it hides a repository heading that has no matching row. It re-runs `git worktree list` only when a worktree could have appeared, gone or moved. A file save no longer spawns a `git worktree` process.

```mermaid
flowchart TD
  A["Select rows in Repositories"] --> B{"Any rows selected?"}
  B -->|"no"| C["Scope is all repositories"]
  B -->|"yes"| D["Scope is the selected repositories"]
  D --> E{"Do any of them still exist?"}
  E -->|"no"| C
  E -->|"yes"| F["Keep the survivors"]
  C --> G["Log reads every repository and merges by commit time"]
  F --> H["Log reads only those repositories"]
  C --> I["Changes tree builds from all repositories"]
  F --> J["Changes tree builds from those repositories"]
```

```mermaid
flowchart TD
  A["Click the branch on a repository row"] --> B["List local and remote branches"]
  B --> C["Type to filter"]
  C --> D{"Typed name matches an existing local branch?"}
  D -->|"no, and git accepts the name"| E["Offer Create branch name"]
  D -->|"yes, or empty, or invalid"| F["Offer only existing branches"]
  E --> G["Create from current HEAD and check out"]
  F --> H["Check out the chosen branch"]
```

### Git console

An output channel named **GongJuBao Git Console**. It records every git invocation the extension runs, observed at the executor so call sites cannot forget: time (`HH:MM:SS.mmm`), repository label, the full argument vector with credentials redacted, exit code, duration, and git's own stderr indented underneath. Each argument is quoted where a shell would split or expand it, so the line can be pasted into a terminal.

- A cancelled command reads `cancelled after <time>` rather than as a failure.
- A command that asks a question whose "no" is a non-zero exit (for example `git show :0:<path>`, which VS Code's quick diff runs for every file it opens) is still logged, and its outcome reads `asked and answered no`.
- The buffer keeps at least 1000 entries, oldest dropped first.
- **While it runs** (REQ-TW-032), a mutating command (commit, push, fetch, …) is written before it ends. Its command line is written once: with `→ waiting for git <command ahead>` when it waits for another command of its repository, or with `→ running…` when it starts at once. Every later line is indented and tagged with its command, `[git push]` (`[repo: git push]` while two run at once): `[git push] → running… (waited 2.4s)`, git's and its hooks' stderr as it arrives, stdout too when nothing parses it (`commit`'s summary line), and the end, `[git push] → exit 0 in 4.1s` (or `→ cancelled while waiting`, `→ could not start: …`). A `--progress` counter is written at its latest value, at most once a second; the channel is written at most every 250 ms. A repository's reads that succeed while one of its mutations runs are written after its end, so the refresh does not bury it; a failed read is written at once, and the held ones are written as soon as 1000 wait. A line with no end yet (a prompt) is written after 1 s without output. When the console stops following an executor (Scalar's), its open runs end with `→ no longer followed`. The buffer keeps every full entry in order, for Copy and for the excerpt a notification reveals. Reads are written only when they end.
- A run that ended while a process git started still held its output ends with `git exited; a process it started still holds its output`.

| Command | Effect |
|---|---|
| **Show Git Console** | Reveals the channel. Called from a failure notification, the console re-appends that entry as a marked excerpt when it is older than the last line. |
| **Clear Git Console** | Empties the buffer and the channel. |
| **Copy Git Console to Clipboard** | Copies the transcript, for bug reports. On Windows `ARGUMENT_NOT_COPIED` stands for an argument that is not safe to paste. |

The console is read-only by construction (an output channel accepts no input), which is how REQ-TW-012 holds.

```mermaid
sequenceDiagram
  participant Ext as "Extension"
  participant Exec as "Git executor"
  participant Con as "Git console"
  participant User as "User"
  Ext->>Exec: "run git with arguments"
  Exec->>Con: "record: args redacted, exit code, duration, stderr"
  Con->>Con: "append a line and keep the entry in the buffer"
  User->>Con: "Copy Git Console to Clipboard"
  Con-->>User: "whole transcript on the clipboard"
  User->>Con: "Clear Git Console"
  Con->>Con: "empty buffer and channel"
```
