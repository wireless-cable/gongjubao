## Commands, menus, VCS popup and keybindings

**Requirements:** REQ-CMD-001, REQ-CMD-002, REQ-CMD-003, REQ-CMD-010, REQ-CMD-011, REQ-CMD-012, REQ-CMD-013, REQ-CMD-014, REQ-CMD-020, REQ-CMD-030, REQ-CMD-031, REQ-CMD-032, REQ-CMD-033, REQ-CMD-034

**Tests:** UT-CMD-001, UT-CMD-002, UT-CMD-003, UT-CMD-010, UT-CMD-011, UT-CMD-012, UT-CMD-020, UT-CMD-030, UT-CMD-031, E2E-CMD-031, UT-CMD-032, UT-CMD-033, UT-CMD-034, E2E-CMD-033, E2E-CMD-034, IT-CMD-030

This area is the shape of the command surface, not the git actions behind it: every operation is a command in the `gongjubao.` namespace, menus and keybindings only point at commands, and the rules below are enforced by build gates (`npm run check:manifest`, the menu and keymap tests).

### The command surface

- Every user-invocable operation is a registered command, so it is reachable from the Command Palette, bindable, and callable from tasks. The gate fails on a menu entry naming an undeclared command, a declared command never registered in source, a registered command that is not declared, and any id outside the `gongjubao.` namespace (REQ-CMD-001).
- Palette hygiene: every command has a category (shown as "GongJuBao") and an action-style title. A command used in a context menu needs a `commandPalette` `when` clause, so with no repository open the palette lists no repository-specific command (REQ-CMD-002).
- Context keys drive visibility, never runtime no-ops. Every `when` clause in the manifest (menus, keybindings, views) must name a key the extension actually sets. The required keys are `gongjubao.hasRepository`, `repositoryCount`, `operationInProgress`, `branchProtected`, `logSelectionSize` and `hasConflicts` (REQ-CMD-003).

### Menu structure

| Menu id | Contribution |
|---|---|
| `editor/context` | one `Git` submenu (`gongjubao.git`), shown when `gongjubao.hasRepository` |
| `explorer/context` | one `Git` submenu (`gongjubao.explorerGit`), shown for file-scheme resources in a repository |
| `gongjubao.git` groups | `1_history`, `2_compare`, `3_change`, `4_revert`, `5_ignore`, `6_remote` |
| `gongjubao.explorerGit` groups | `1_file`, `2_inspect`, `3_undo`, `4_sync`, `5_apply`, `6_refs`, `7_stash`, `8_remotes`, `9_ignore` |
| `view/title`, `view/item/context`, `editor/lineNumber/context`, `scm/change/title`, `commandPalette` | placed per command |

- The grouping mirrors the reference implementation's `Git` menu; items the extension does not implement are omitted, never shown disabled (REQ-CMD-010). Submenus must be both declared and nested; every item needs a group; ordinals within a group have no gaps.
- Only these menu ids are legal: `editor/context`, `editor/title`, `editor/lineNumber/context`, `explorer/context`, `scm/title`, `scm/resourceState/context`, `view/title`, `view/item/context`, `commandPalette` (REQ-CMD-011), plus `scm/change/title` for single-change actions (REQ-CMD-013). Every contribution needs a `when` clause. A misspelt id is silent in VS Code (the entry never shows), which is why the gate exists.
- `diffEditor/gutter/hunk` and `diffEditor/gutter/selection` are proposed ids, and no manifest of this extension may contribute them: the gate names them (REQ-PKG-028). They were legal in a generated proposed-API manifest until that variant was retired on 2026-10-09 (REQ-DIF-076).

### VCS Operations Popup

Palette: **VCS Operations Popup** (`gongjubao.operationsPopup`). Keybinding with the keymap profile on: Alt+` (Ctrl+V on macOS). It is a quick pick titled "VCS Operations" whose placeholder is the repository's label; picking a row runs its command. The repository chosen is the first one with an operation in progress, otherwise the first repository. With no repository it says "No repository is open."; with nothing to offer it says "There is nothing to do in this repository yet."

Entries, in this group order, appear only when relevant:

| Group | Entry | Shown when |
|---|---|---|
| operation | Continue Rebase / Merge / Cherry-Pick, then Skip or Abort (same noun) | an operation is in progress, except bisect (it has no continue) |
| operation | Resolve Conflicts… | conflicted files exist |
| changes | Commit…, Rollback, Stash Changes…, Create Patch… | any non-ignored uncommitted change |
| file | Show Diff, Blame, Show History | an editor is active |
| history | Show Git Log, Branches | the repository has a commit |
| remote | Update Project, Push… | an upstream is configured |

Skip and Abort go through `gongjubao.showOperationActions`, so the popup never keeps a second list of which actions git accepts. Both ask first: "Abort Merge will discard the changes to N files: …" (for a merge, cherry-pick or revert, the files that are conflicted or staged, hand resolutions included: git keeps an unstaged edit to another file, or refuses to run, so it is not named; for a rebase, each tracked file with a change, because `git rebase --abort` and `--skip` discard unstaged edits in all of them; a submodule's own changes stay and are not named). An abort also names an ignored file at a path where the commit it goes back to has a tracked file, because git writes over it, and for an abort of a cherry-pick or revert sequence or a rebase, "…and undo N commits made since it started", naming them: `<sequencer/head>..HEAD`, or for a rebase `<onto>..HEAD`, what it has replayed. A `sequencer/head`, `orig-head` or `onto` that does not hold a commit's full id stops it with an error and nothing is run, since git could then drop the pending picks. The message names 20 files at most; the copies are not limited to these. Each regular file is saved into git's object store once the user confirms (one `git hash-object -w --stdin-paths` and one `git update-ref --stdin` for all of them; a Cancel leaves nothing behind), and so is the staged version of a file that a rebase would discard in two versions. The question names the files with changes of which no copy is kept: a symbolic link or a folder in the place of a file, a file below a symbolic link or in another repository, and a name that is not UTF-8. A deleted file has nothing to copy. The question and the log show a control character in a name as an escape (`\n`). Each copy is held by a ref, `refs/gongjubao/backup/<ms>-<n>`, so gc keeps it; the log names the blob and the ref. Kept refs (`refs/gongjubao/backup/`, `pruned/`, `removed/`, each named `<ms>-<id>`) are let go 30 days after they were made (`update-ref --no-deref --stdin`, each `delete <ref> <oid>`: never through a symbolic ref, which is left alone and logged, and all or none if one moved since it was listed), when the repository is first seen in a session, and the log names each one dropped; refs made before they carried a date stay until removed with `git update-ref -d`. **`git push --mirror` publishes everything under `refs/`, these included**: a mirror push copies the saved file contents to the remote. A cherry-pick or revert of several commits that is between picks (only `sequencer/todo` left) still shows as in progress. A clean tree with no file, no upstream and no commits yields an empty popup.

```mermaid
flowchart TD
  A["Open VCS Operations Popup"] --> B{"Repository open?"}
  B -->|"no"| C["Message: No repository is open"]
  B -->|"yes"| D["Pick repository: mid-operation first, else first"]
  D --> E["Compute entries from state: operation, dirty, conflicted, file, commits, upstream"]
  E --> F{"Any entries?"}
  F -->|"no"| G["Message: nothing to do yet"]
  F -->|"yes"| H["Quick pick titled VCS Operations"]
  H -->|"row chosen"| I["Run that row's command"]
  H -->|"dismissed"| J["Nothing happens"]
```

### Keybindings

There is no keymap profile (REQ-CMD-030 withdrawn), and no setting, its palette command and its walkthrough step. A key ships only inside this extension's own views, or in the editor on a key VS Code leaves free (REQ-CMD-031). Inside our views, two keys knowingly shadow a VS Code default while that view is focused: Ctrl+F5 in the Log (Debug: Start Without Debugging) and Shift+F6 in the Log (Focus Previous Part); the startup notice names them. VS Code does not count a view as focused while the focus is inside its page, so the page reports its focus and the keys also name the context key `gongjubao.focusedPage`. While a text field of the page has the focus, such as the Log's filter field, the keys of the view do not run.

| Where | Keys |
|---|---|
| Changes view focused | Ctrl+D Show Diff, Ctrl+Alt+Z Rollback, Ctrl+F Filter Files… |
| Editor | Ctrl+Alt+A Stage This Change, Ctrl+Alt+Z Rollback This Change, Ctrl+Alt+Shift+A Stage Selected Lines: keys VS Code leaves free, measured against its defaults (IT-CMD-030 checks them on every run) |
| Log focused | Right / Left go to parent / child, Ctrl+L text filter, Ctrl+F5 refresh, F2 or Shift+F6 edit the message of the one selected commit |
| History view focused | Alt+Shift+A Show All Affected Files |
| Side-by-side diff, three-column view | Alt+Up / Alt+Down previous / next change; in the side-by-side diff Alt+Left / Alt+Right copy the block under the caret to that side |
| Merge view | Alt+Up / Alt+Down previous / next conflict; Alt+Left, Alt+Right and Alt+B accept left, right or both at the current conflict |

A view's tooltip names the key the bindings hold, read from the manifest and the user's `keybindings.json`, so a rebound key is the one shown and an unbound action names none. At startup the extension reads the user's file and the other extensions' contributed keybindings, each in the platform's key, and for each binding that takes one of these keys where ours is active it says so once, naming the key and both commands, with **Open Keyboard Shortcuts** at the other entry. VS Code's own bindings and its built-in extensions' are not read for this: VS Code ranks an extension's binding above them, so where ours is active they never run, and a stock window has nothing to say (it said four, all harmless). The reference implementation's keys VS Code already uses, such as Alt+9 / Alt+0 for the tool windows, are not bound; the welcome page offers them (REQ-TW-003, REQ-SET-020).

```mermaid
flowchart LR
  A["Activation"] --> B["Read the user's file and the other extensions' keybindings"]
  B --> C{"Another binding takes one of our keys where ours is active?"}
  C -->|"no"| D["Nothing to say"]
  C -->|"yes, not announced before"| E["Say so once, with Open Keyboard Shortcuts"]
  C -->|"yes, announced before"| D
```

### Menus inside webviews

Right-click menus are VS Code's own (REQ-CMD-012): the Log's commit, ref-chip, column-header and changed-file menus, the File History row menu and the diff view's right-click (*Add Selection to Chat*) are `webview/context` contributions over the clicked element's `data-vscode-context`, so they can cross the window border and look like every other VS Code menu. A button's drop-down (the Commit and Generate carets, the merge view's *More Actions* and Save caret, the diff's Ctrl-click copy menu) cannot be native, since a webview opens VS Code's menu only on a right-click; it stays drawn and takes the native menu's look (REQ-CMD-034): the workbench font at its size, the `menu.*` colours, the 1 px menu border and 8 px radius, 4 px padding, 24 px rows inset 4 px with 6 px corners, labels padded 2 em, a bound key at 70 % on the right (the merge view's *Accept Both*), 1 px separators with 5 px margins, as wide as its longest label (at least 160 px), no icons and no tooltips in the rows (DESIGN §7.4's measured table). Its shadow is `0 0 12px` in the theme's `widget.shadow`: DESIGN measured a fixed 14 % black, which REQ-ARC-032 does not allow as a literal. The drawn menus go through one helper, `presentMenu` (`src/webview/icons.ts`).

- Same commands as native menus: every id the webview names must be declared in the manifest; items are `role="menuitem"` in a `role="menu"`, navigated by ArrowUp/ArrowDown, Home and End (`menuStep`) and dismissed with Escape; clicks are posted as an `invoke` and executed through the command registry (REQ-CMD-012).
- Allow-list: the extension runs only commands present in the commit menu or tag actions. Other extensions' commands, workbench commands such as terminal `sendSequence`, `gongjubao.rollback` (not in the menu), non-string and look-alike ids are refused. Only the log view toggles are writable settings, and a revision must be a plain hash, not `HEAD@{1}` or a path.
- Dismissal: the menu closes on `pointerdown` outside it, `focusout` out of it, `scroll` of the content beneath, any `resize`, and a click anywhere else in VS Code, which the page sees only as its window's `blur` or, for a hidden view, `visibilitychange`. A scroll of the menu itself (keyboard navigation in a menu taller than the view) does not close it (REQ-CMD-032). Opening a second menu closes the first (stated in the spec; not covered by a found test).
- Placement: at the pointer when it fits; a drop-down that does not fit below its button opens above it; otherwise pulled back from the right and bottom edges with a 4px margin, never negative. A menu wider than the viewport less 4 px each side (for example a 200px menu in a 200px view) takes that width and wraps its labels; one taller takes that height and scrolls inside. Never clipped, never elided; the full-width, touch-sized sheet it once became is gone.

```mermaid
flowchart TD
  A["A button's drop-down opens"] --> B{"Viewport holds menu plus margin?"}
  B -->|"no"| C["Viewport's width or height less the margin: labels wrap, rows scroll"]
  B -->|"yes"| D["Below the button, else above it, clamped to the edges"]
  C --> D
  D --> E["Menu open"]
  D --> E
  E -->|"Escape, outside click, focus leaves, resize"| F["Close"]
  E -->|"page scrolls beneath"| F
  E -->|"menu itself scrolls"| E
  E -->|"item chosen"| G["Post invoke, extension checks allow-list, run command"]
```
