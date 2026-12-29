## Notifications, progress and the Git console

**Requirements:** REQ-NTF-001, REQ-NTF-002, REQ-NTF-003, REQ-NTF-004, REQ-NTF-010, REQ-NTF-011, REQ-NTF-012, REQ-NTF-013, REQ-NTF-020, REQ-NTF-021

**Tests:** UT-NTF-001, E2E-NTF-013, UT-NTF-002, UT-NTF-004, UT-NTF-011, UT-NTF-012, UT-NTF-013, UT-NTF-020, IT-NTF-002, IT-NTF-003, IT-NTF-011, IT-NTF-012, UT-NTF-021, IT-NTF-021, E2E-NTF-021, IT-NTF-022, E2E-NTF-022, IT-NTF-023, E2E-NTF-023, IT-NTF-024, E2E-NTF-024, IT-NTF-025, E2E-NTF-025

This area decides how the extension talks back: balloon notifications after an operation, progress while it runs, what cancelling leaves behind, the "loading" look of panes still waiting for their first data, and the Git console that records every git command.

### Notifications

Rules live in `src/core/notify/notification.ts`; the VS Code presenter is `src/notify/present.ts`.

**No text git or a remote supplies becomes a link (msgsafe).** VS Code turns `[text](command:…)`, `https:` or `file:` in a notification into a link that runs or opens it, and messages carry git's stderr, a hook's `remote:` lines, and branch, tag, remote and file names and commit subjects. Every notification, modal and progress goes through `safeWindow` (`src/notify/messages.ts`; `safeWindow.withProgress` sanitises the title and every `progress.report` message, as VS Code 1.142 link-parses progress messages too and pushes, pulls, fetches, applies and rewrites report git's stderr there): the message and a modal's detail have `](` broken to `] (` (which VS Code's link pattern cannot match), C0 controls removed except line breaks, C1 controls and each character that is drawn as nothing (zero-width and bidirectional marks, the word joiner, the BOM) shown as a code such as `⟨U+200B⟩`, and are at most 2 000 characters, a modal's detail 64 KiB, as a modal shows it as plain text and a confirmation may list every one of 1 500 tags (IT-SYN-002) (`shownText`, `src/core/l10n/shown.ts`). In a notification and in progress, a joiner or non-joiner between two letters of a script that uses it, and the parts of an emoji, stay as they are. A question shows them as codes too, because two names must not look the same. Button labels are left as they are. A direct `vscode.window.show…Message` or `vscode.window.withProgress` call anywhere else in `src/` fails UT-NTF-001. In the Repositories and Worktrees tooltips, the repository label, a stalled status's text and git's prunable reason are code spans, where no link renders.

| Rule | What the code does |
|---|---|
| Follow-up actions (REQ-NTF-001) | One shared action table, so wording is identical everywhere: View Commits, Restore, Delete Tracked Branch, Resolve…, Undo, Edit again, Force push anyway, Update Force-Pushed Branch, Show details in console. |
| Failures are actionable (REQ-NTF-002) | A failure reads "{operation} failed in {repository}", followed by git's own stderr unchanged (or "git exited with {code}." when stderr is empty). Operation-specific actions come first; "Show details in console" is always last. |
| No spam (REQ-NTF-003) | A notification is shown only if something failed or state changed. A fetch that changed nothing is silent. |
| One notification for N repositories (REQ-NTF-004) | The aggregate says "{operation} in {N} repositories" with one detail row per repository. Severity is info (all ok), warning (some failed) or error (all failed). One repository is named directly, and its row does not repeat the name. Commit says "Could not commit in …" when no repository got a commit. "Show details in console" is added only when something failed. The presenter shows only the first detail line in the balloon. |

"Show details in console" reveals the Git console. If the entry it points at is older than the last one, the entry is re-appended as a marked excerpt, because an output channel cannot scroll to an earlier line.

### A question over a view

These actions of the Changes view ask over that view's page and not in VS Code's modal dialog, while the tab with their rows shows (REQ-NTF-021):

| Tab | Actions |
|---|---|
| Changes | Rollback |
| Changes | Delete… of unversioned files, and Delete Permanently where there is no trash |
| Changes | Stage of files with conflict markers |
| Changes | Accept Yours, Accept Theirs, Keep Modified and Keep Deleted, over a file that changed after the conflict |
| Changes | Abort… of the operation row, and Abort and Skip from its list |
| Changes | The checks before a commit, and the commit to several repositories |
| Stashes | Drop Stash, Clear All Stashes, Apply Selected Files over partly staged files |

The Branches view, the Worktrees view and the two branch pages do the same:

| Page | Actions |
|---|---|
| Branches | Checkout: two branches that diverged, a branch that a worktree has, a tag or a revision, local changes in the way |
| Branches | New Branch over a branch that exists |
| Branches | Delete Branch, Delete Merged and Gone Branches, Delete Branch on Remote, Delete Tracked Branch |
| Branches | Tags… (delete on a remote, replace on a remote), Manage Remotes… (Remove Remote), Prune Remote-Tracking Branches… |
| Branches | The warning that the repositories are on different branches |
| Branches | Rebase of commits on a protected branch, Rebase over local changes, Force Push, Pull over local changes |
| Worktrees | Delete Worktree, Prune Worktrees, and the messages that they refuse |
| The page of a branch switch | Apply with a file on Force |
| The pages of a worktree | Make Sparse, Remove This Worktree…, Clone of a submodule whose address the user's configuration does not have |

The Log, the History, the rebase editor, the merge view and the side-by-side comparison do the same:

| Page | Actions |
|---|---|
| Log | Undo Commit, Drop Commits, Modify Commit, Reset, Edit Commit Message, Squash, Fixup, Interactive Rebase, Drop Selected Changes, and Restore after one of these |
| Log | Add Commits to Remote Branch, Force Push after a rejected push, Revert and Apply of the changes to a file |
| Log | The actions of a branch label or a tag label that ask over the Branches view |
| History | Get Version, Revert and Apply of the changes to a file |
| The rebase editor | Cancel Reword, and Escape on a changed plan |
| The merge view | Cancel, Escape or another file, with work that is not saved |
| The merge view | Conflict markers in the text, a file edited after git wrote the conflict, Switch to VS Code's Merge Editor |
| The comparison | Another file for the tab with unsaved edits |
| Both of these | A save when the editor of the file has other unsaved text |

An action starts in the Log or the History when it is in the menu of one of its rows or labels, or when a key starts it on the selected commit. `registerPageCommand` (`src/log/menu-commands.ts`) gives the page to the command. `askedIn` adds the name of the repository to a question when the window has several.

An action starts in Branches or Worktrees when it is on one of its rows, or on no row: the title bar, a key or the Command Palette. `asks` of `TreePage` decides this when the command starts.

The modal dialog asks when the action starts somewhere else:

- in the Explorer menu or the editor menu
- in the list of Resolve Conflicts
- with Abort or Skip from the status bar
- on a branch of the status bar's list, or on a row of the Repositories view
- when the tab of the rebase editor is closed with a changed plan, or the tab of the merge view or of the comparison with work that is not saved
- when the merge view or the comparison is behind another tab
- from VS Code's own merge editor or diff, and after an external merge tool
- when the view is too low for one line of the text and the buttons. The page measures this and says it to the host.

The checks before a commit ask over the view while it shows. It does not matter if Commit starts from the title bar, a key, the Command Palette or the Commit button of the Message view.

The page leaves the editors and the terminal usable while it asks. Thus each of these actions reads git again after the answer. `repositoryNow` (`src/commit/files-now.ts`) reads HEAD, its branch, the index, and the operation in progress. `diskNow` reads the size and time of the named files. When one of them changed, the action does nothing and says "<Action> was not started: the files or the repository changed while the question was open. Nothing was changed." Accept Yours, Accept Theirs, Keep Modified and Keep Deleted go through the repositories one by one. They stop at the one that changed, and on Cancel. If something was done before, the message names the repository where they stopped and those before it. Abort and Skip compare once more in the queue of the repository, directly before git runs. The questions about branches and worktrees compare what they name: `headNow`, `refsNow` and `remotesNow` read HEAD, the refs with their upstreams, and the URLs of the remotes. `runUnchanged` compares in the queue and then runs git, so no command of ours in the same folder gets between the two. Each worktree has a queue of its own, so a command of ours in another worktree can. In review mode, Apply after a dry run makes the same comparison. The questions about commits use `branchNow`: HEAD, the operation in progress, the upstream, and how many commits of the branch the upstream does not have. `treeNow` reads each change of the working tree for Reset Hard, and `pathsNow` the files that an action writes. `contentsNow` reads each file that git names, and then what is in the ignored folders, up to 20 000 files and folders. A change in a folder after that number is not seen. A file of the operation in progress that is larger than 4 MiB is compared by its time and size. Make Sparse compares after the answer, and not again in the queue. When an action on several repositories finds a change, it stops there and names the repositories that are done. A delete of several branches goes on with the others and names the one that changed. A list of more than 500 names shows the first 500, and the text says that the action is for all of them.

`src/webview/question.ts` draws the question and `src/core/question.ts` holds its rules. On the host, `PageQuestions` (`src/notify/question.ts`) holds the open question of one page. `askEither` in the same file asks over a page when the page can, and in the modal dialog when it cannot, with the same words. `PanelQuestions` does the same for a page in the editor. Compare has no question.

| Key | What it does |
|---|---|
| Tab, Shift+Tab | Go through the controls and stay in the question. The choices are one stop. A list that scrolls is a stop. |
| Left, Right | Go between the buttons. Cancel is the first one in every question. |
| Up, Down | Go between the choices, the check box and the buttons. On the list they scroll it. |
| Space | Changes the check box or presses the button. |
| Enter | Presses the button that has the focus. It does nothing on a choice or the check box. |
| Escape | Cancel. |
| Ctrl+F and Ctrl+H, Cmd+F and Cmd+Option+F on macOS | Nothing. Without this, VS Code opens the Find or the Replace of a text editor, which takes the focus. |

The question opens with the focus on Cancel, or on the primary button when that button loses nothing. It is below the tabs Changes and Stashes, which stay in sight; in a page lower than 200 px it covers them too. The tabs and the rows are inert, and the view's own keys are off. For the first 500 ms the action's button takes no key and no control takes a press of a pointer, so a double-click or keys typed for an editor are no answer. A mouse that is 8 px from where the page first saw it can press sooner. A press counts by the moment when it starts. The keys for Cancel, the choices and the check box, and Escape, work at once. A key that is held down never presses a button that acts. The extension gives each question an ID and accepts one answer, to the open question only. It takes the files from its own list, never from the page. A hidden, closed or reloaded view is a Cancel, and so is a change to the other tab, which takes the question away. A second Rollback in the view changes nothing, and the open question gets the focus.

### Progress and cancellation

Defined in `src/core/notify/progress.ts`.

- Cancellable work uses `ProgressLocation.Notification` (fetch, pull, push, update, unshallow, apply and rewrite operations); background work uses `ProgressLocation.Window`, the status bar.
- A failed merge, rebase, cherry-pick or revert shows one error, `<operation> failed in <repository> — <git's first line>`, with **Show details in console**.
- A multi-commit cherry-pick reports "Cherry-Picking '{subject}' ({n}/{total})" as each commit lands (read from git's `[<branch> <hash>] <subject>` lines), and moves the bar by each one's share.
- A cancelled merge, rebase, cherry-pick or revert that left lock files in the git directory (`CHERRY_PICK_HEAD.lock`, `AUTO_MERGE.lock`: git leaves one now and then when stopped), or in its ref store (`reftable/tables.list.lock`, `refs/heads/<branch>.lock`: a git killed inside a ref update leaves one; rtlock) shows `The cancelled git left <locks> behind …` with **Remove Lock Files**. Only locks that appeared during the run, and are still there unchanged half a second later, are offered (a live git's ref update holds its lock for milliseconds), and nothing is removed unless asked. At the click a lock is kept, with a warning saying why, when a git is still running in the repository after a 3 s wait (`Kept <lock>: git is still running in this repository (process <pid>)…`; Linux only, found by its working directory) or when the lock is no longer the file offered (`Kept <lock>: it changed after it was offered…`).
- A cancelled cherry-pick reports what the repository was left in, counting the commits from history: "Nothing was applied", "after N of M steps. Those are still applied", or "after all N steps had been applied". Singular and plural agree.

### Waiting pattern for first data

Shared by the log's commit-details pane and the History view (`src/webview/waiting.ts`, arithmetic in `src/core/notify/waiting.ts`).

REQ-NTF-013 was amended on 2026-11-01: the animation starts at **300 ms** (`SPINNER_AFTER_MS`), the clock every wait shares under REQ-LOG-130 and DESIGN.md section 8.1. `waitingAt` also names the stage (`badge` under 300 ms, `overlay` to 10 s, `bar` after). The indicator's rules are in one stylesheet, `src/webview/base.css`, which the Log's, History's and the review page's stylesheets import.

| Elapsed wait | A region with content (a new selection, a refetch) | An empty region (a first load) |
|---|---|---|
| under 300 ms | the badge with the label (e.g. "Loading commit details…") over its top right | nothing |
| 300 ms to 10 s | the badge; the content at 50 %; a box centred on the region's visible part holding a turning ring | the box with the ring and the label |
| over 10 s | the same, the bar under the ring | the same, with the bar |

The badge and the box are drawn over the region (fixed to its visible part, followed on each 200 ms tick), hidden from screen readers and the pointer; the region's content is dimmed, not the region. All of it goes when the wait ends; in the Log, the details' arrival ends it in the same frame. The review page keeps its own form, a label and a bar under the toolbar with nothing dimmed (the plan is not stale).

- The bar starts at 2%, climbs monotonically to 95% over 10 to 60 s, then holds at 95% until the content arrives. The duration and the curve are drawn from a seed derived from the operation's key, so two waits differ but the same key reproduces the same curve.
- The bar is never captioned with a number. For screen readers the region is `aria-busy`; there is no `progressbar` role and no `aria-valuenow`. Each page has one visually hidden `role="status"` live region, there from load, never hidden and never switched (DESIGN §8.1); the badge, the box and the review page's inline indicator are `aria-hidden`. A read-out is written into that region at most every 5 s: the review page's copy count, and over a region only a wait that reaches 10 s (its label), so a selection that takes a moment is not read out each time. A change of state is written whatever the limit, and the limit counts from it: the review page's status line, and its *Working…* when a wait starts (Apply's right after the Dry Run's result). A wait that read something out starts the limit again when it ends, even when the region holds something else by then. The Log's *Updating…* strip is drawn and not read out.
- With `prefers-reduced-motion: reduce` (re-read on every 200 ms tick) the bar is withheld and the stylesheets disable the ring's turn, the pulse and the width transition. The indicator stays, static.

```mermaid
flowchart TD
  A["Pane starts waiting for first data"] --> B{"Elapsed under 300 ms?"}
  B -->|"yes"| C["Draw nothing"]
  B -->|"no"| D{"Elapsed under 10 s?"}
  D -->|"yes"| E["Animated indicator, no bar"]
  D -->|"no"| F{"Reduced motion?"}
  F -->|"yes"| E
  F -->|"no"| G["Indicator plus bar, 2 to 95 percent"]
  G --> H["Hold at 95 percent"]
  C --> I["Content arrives"]
  E --> I
  H --> I
  I --> J["Indicator and bar removed"]
```

### Git console

An output channel named "GongJuBao Git Console", fed by observing the git executor, so every command is logged without call sites having to remember. It is read-only (a transcript, not a terminal).

| Command | Palette title | Effect |
|---|---|---|
| `gongjubao.showConsole` | Show Git Console | Reveals the channel. |
| `gongjubao.clearConsole` | Clear Git Console | Empties the buffer and the channel. |
| `gongjubao.copyConsole` | Copy Git Console to Clipboard | Copies the whole transcript. On Windows `ARGUMENT_NOT_COPIED` stands for an argument that PowerShell, cmd and Git Bash do not all read as plain text. Then reports "Copied {n} Git console entries to the clipboard." |

All three are in the Command Palette only while a repository is open, with no keybinding.

Each entry prints `[HH:MM:SS.mmm] repository$ git <args>`, then an indented line with the outcome (`exit 0 in 120ms`, `cancelled after 2.0s`, `running…`), then git's stderr indented. Arguments are printed with the quotes that a shell needs (credentials already redacted) so a line can be re-run. A probe that exits non-zero (a question whose answer was "no") is labelled "asked and answered no" and is not shown as an error. The buffer keeps the last 1 000 entries (the minimum; a smaller capacity throws) and drops the oldest first.

```mermaid
flowchart LR
  A["Git executor runs a command"] --> B["Observer records args, exit, duration, stderr"]
  B --> C["Buffer keeps last 1000 entries"]
  B --> D["Output channel line appended"]
  C --> E["Copy Git Console to Clipboard"]
  C --> F["Show details in console from a notification"]
  F --> D
  G["Clear Git Console"] --> C
  G --> D
```
