# Design concept

> **Status: approved.** The decisions D1–D12 are written
> into the rules they settle and recorded in section *Decisions*; the inventory is planned as work packages
> in section *Work packages*. Derived from what `main` shows at 767d507b: the five
> webview pages and their CSS (`src/webview/`), the two host-built pages (welcome, rebase editor), the
> 190 commands, 9 menu locations, 24 keybindings and 76 settings of `package.json`, and 476 distinct
> `l10n.t` strings. Counts were taken with `grep` and `node` over the tree (commands in section
> *Inconsistency inventory*); screenshots were taken off screen in VS Code 1.138 with the tier 3 driver, in its default dark and light
> themes and Dark High Contrast.
> The choices **D1…D14** are decided (section *Decisions*); a rule a decision settled names it. Line numbers
> in the inventory are those of 767d507b: re-grep before editing.

How GongJuBao looks, reads and behaves, so that every surface feels like one product and every branch
that changes what the user sees can be reviewed against something written. A rule here is
concrete enough to check by looking or by a script; the ones a script can check are marked **[script]**
and collected in section *Enforcement* as the candidate `check:design`.

## Contents

<!-- TOC -->
- [1. Principles](#1-principles)
- [2. Surfaces: trees, webviews and the workbench](#2-surfaces-trees-webviews-and-the-workbench)
- [3. Vocabulary](#3-vocabulary)
  - [3.1 The action table](#31-the-action-table)
  - [3.2 Words](#32-words)
- [4. Layout and spacing](#4-layout-and-spacing)
- [5. Colour](#5-colour)
- [6. Typography](#6-typography)
- [7. Toolbars, buttons and menus](#7-toolbars-buttons-and-menus)
  - [7.1 Toolbars](#71-toolbars)
  - [7.2 Buttons](#72-buttons)
  - [7.3 Icons](#73-icons)
  - [7.4 Context menus](#74-context-menus)
- [8. States](#8-states)
  - [8.1 Busy and loading, one clock (REQ-LOG-130)](#81-busy-and-loading-one-clock-req-log-130)
- [9. Messages and wording](#9-messages-and-wording)
  - [9.1 Casing and punctuation](#91-casing-and-punctuation)
  - [9.2 Message shapes](#92-message-shapes)
  - [9.3 Prompts](#93-prompts)
  - [9.4 Webview text](#94-webview-text)
- [10. Keyboard and accessibility](#10-keyboard-and-accessibility)
- [11. Per-view rules](#11-per-view-rules)
  - [11.1 Find in the diff and merge pages](#111-find-in-the-diff-and-merge-pages)
  - [11.2 Branch list (proposed)](#112-branch-list-proposed)
  - [11.3 Settings page](#113-settings-page)
  - [11.4 Compact log graph (proposed)](#114-compact-log-graph-proposed)
  - [11.5 Unselecting branches and worktrees (proposed)](#115-unselecting-branches-and-worktrees-proposed)
  - [11.6 Compare with Branch or Tag as a file tree (decided)](#116-compare-with-branch-or-tag-as-a-file-tree-decided)
  - [11.7 When a block's box meets the previous block's line box (decided)](#117-when-a-blocks-box-meets-the-previous-blocks-line-box-decided)
  - [11.8 Conflicting files, Drop Commit and Modify Commit (decided)](#118-conflicting-files-drop-commit-and-modify-commit-decided)
  - [11.9 History tabs](#119-history-tabs)
  - [11.10 Log ref chips and columns](#1110-log-ref-chips-and-columns)
  - [11.11 Log repository names and the Long Edges toggle](#1111-log-repository-names-and-the-long-edges-toggle)
  - [11.12 Repository roots in the Changes view (decided)](#1112-repository-roots-in-the-changes-view-decided)
  - [11.13 Grouping lanes in the compact graph (decided)](#1113-grouping-lanes-in-the-compact-graph-decided)
- [12. Enforcement](#12-enforcement)
- [13. Decisions](#13-decisions)
- [14. Inconsistency inventory](#14-inconsistency-inventory)
- [15. Work packages](#15-work-packages)
- [16. Screenshots and mockups](#16-screenshots-and-mockups)
<!-- /TOC -->

## 1. Principles

1. **VS Code first, the reference implementation second.** The workbench's own look (theme colours, codicons, menus, focus
   ring, notifications) wins over the reference implementation's; the reference implementation wins on *words and workflow* (Rollback, Update
   Project, the Log's columns), because that is what the extension is for. One exception:
   **Blame**, VS Code's and git's word, not the reference implementation's *Annotate*. A webview should look as if
   VS Code drew it.
2. **One word, one icon, one key per action.** The same action carries the same title, codicon and key in
   every place it appears (section *Vocabulary*). A new surface reuses a row of that table or adds one.
3. **The theme decides every colour.** Only `--vscode-*` variables in webviews and `ThemeColor` /
   contributed colour ids on the host. Today's code already holds to this (0 literals in 1 506 lines of
   webview CSS); the rule keeps it so.
4. **Native where VS Code has the control, a webview only where it does not** (section *Surfaces*).
5. **States are designed, not left over.** Every view has an empty, loading, error, disabled and busy
   state, drawn with the shared pattern of section *States*.
6. **Keyboard and screen reader are part of the definition of done.** Every control is reachable by Tab,
   named for assistive technology and shows the focus ring.
7. **Say what happened and what to do, in git's words.** Messages follow section *Messages and wording*.

## 2. Surfaces: trees, webviews and the workbench

```mermaid
flowchart TD
  Q{What does the user need?}
  Q -->|a list or hierarchy of files, refs, repositories| T[Native tree view<br/>Changes, Repositories, Worktrees]
  Q -->|run one action on a choice| P[Quick pick<br/>Branches popup, stash list, reset type]
  Q -->|type one value| I[Input box<br/>branch name, tag, message from history]
  Q -->|text in the editor| E[Editor contributions<br/>gutter, CodeLens, blame column, hover]
  Q -->|a dense custom layout: graph, aligned columns, link bands| W[Webview<br/>Log, History, side-by-side diff, three-pane, merge, rebase plan]
  Q -->|tell the result of an action| N[Notification via safeWindow / present]
  Q -->|confirm something destructive| M[Modal dialog via safeWindow, modal: true]
  Q -->|confirm an action that REQ-NTF-021 lists, while its tab of the Changes view shows| O[Question over the view's page]
  Q -->|long-running git| G[withProgress: view-local or Notification]
```

| Surface | Use for | Not for |
|---|---|---|
| Native tree | the Repositories view; anything VS Code's tree already does (keyboard, multi-select, drag) | rich layout, graphs; the Changes, Compare, Branches and Worktrees views, which are the exception |
| Webview view (panel or side bar) | the Log graph and History accordion; the Changes, Compare, Branches and Worktrees views, as pages on the shared tree (`src/webview/tree.ts`) | any other list a tree could show |
| Webview panel (editor area) | comparisons and merges that need aligned columns and link bands; the rebase plan | settings, help text (the welcome page is the one exception) |
| Quick pick / input box | choosing or typing one thing before an action | showing results |
| Notification | the outcome of an action, an error with a next step | progress of a long operation (use `withProgress`) |
| Modal | destructive or irreversible confirmations only (57 today) | information |
| Question over a view's page (`src/webview/question.ts`) | the confirmations of the actions that REQ-NTF-021 lists, when they start in the Changes view and the tab with their rows shows (section *Message shapes*) | every other confirmation, which stays a modal |

## 3. Vocabulary

### 3.1 The action table

The word is the command title (Title Case, `…` when the action asks for more input before it runs);
the icon is the codicon used in every toolbar, title bar and inline action; the key is the default binding
(the reference implementation's where VS Code leaves it free, REQ-DIF-055); the place lists where the action appears.
A row a decision settled names it (**D***n*); a codicon marked *(new)* is decided, the command has none today.

| Action | Word | Codicon | Key | Places |
|---|---|---|---|---|
| Commit | Commit | `check` | none | Changes title bar, palette |
| Commit and push | Commit and Push | — | — | the message view's Commit split button menu (proposed), palette |
| Commit and force push | Commit and Force Push (with Lease)… (proposed; the word is an open question) | — | — | the message view's Commit split button menu, palette |
| Write the commit message with a language model | Generate Commit Message (proposed) | `sparkle` *(new)* | — | the message field's top right corner, palette |
| Choose that model | Select Commit Message Model… (proposed) | — | — | palette, the generate error's link |
| Push | Push… | `arrow-up` | — | Repositories title and row, Explorer Git menu |
| Pull | Pull… | `arrow-down` | — | Repositories title and row, Explorer Git menu |
| Pull every repository | Pull All Repositories; **All Repositories**, first in Pull's repository picker | — | — | Repositories title `…`, Pull's picker, palette; only with two or more repositories |
| Fetch | Fetch | `cloud-download` | — | Repositories title and row, Explorer Git menu |
| Update project | Update Project | `sync` | — | Repositories title and row |
| Stage a file or folder | Stage | `add` | — | Changes row, Explorer Git menu |
| Unstage | Unstage | `remove` | — | Changes row |
| Stage one change in the editor | Stage This Change | `add` | Ctrl+Alt+A | gutter menu, diff title, CodeLens (lens text **Stage**) |
| Let the incoming version of a file win over uncommitted changes | Always Take Incoming; Stop Always Taking Incoming on a marked row; Always Take Incoming by Pattern… | the page's `incoming` glyph, as the sign of a marked row | — | Changes row; the last one also in the palette |
| Undo local changes to a file | Rollback (D2 A) | `discard` | Ctrl+Alt+Z | Changes row, Git menus |
| Undo one change in the editor | Rollback This Change (D2 A) | `discard` | Ctrl+Alt+Z | gutter menu, diff title, CodeLens (lens text **Rollback** since a850ba46) |
| Undo a commit's change to a file | Revert This File's Changes, Revert Selected Lines, Revert This Hunk | `discard` | — | Log details file menu, File History row menu, commit diff title |
| Bring a commit's change to a file into the working tree (no commit made) | Apply This File's Changes, Apply Selected Lines | — | — | Log details file menu, File History row menu |
| Revert a commit | Revert Commit | — | — | Log context menu |
| Show the diff | Show Diff | `diff` *(new)* | Ctrl+D (Changes focused) | Git menus |
| Show history | Show History | `history` *(new)* | — | Git menus |
| Blame a file | Blame (D10 B; today *Annotate with GongJuBao*); Hide Blame (today *Hide Annotations*); Blame Revision, Blame Previous Revision (today *Annotate …*). Command ids stay `gongjubao.annotate*`, which keybindings name | — (codicons 0.0.46-24 has no blame glyph; the webview toggle's glyph is chosen in package DP8) | — | gutter menu, Explorer Git menu, Log file menu, Operations popup |
| Blame beside a comparison's columns | Blame (toggle, D10 B; today *Annotate*); `aria-pressed` and the `check` icon while on | as above | — | Side-by-side diff, three-pane and merge toolbars |
| Branches popup | Branches… | `git-branch` | — | Repositories title and row |
| New branch | New Branch… | — | — | Repositories, Changes row, Log |
| Switch branch | Switch Branch (D9 B: the palette's only branch picker; Checkout Branch… stays for callers that pass a ref) | `arrow-swap` (today `git-branch`) | — | Repositories row inline, Changes row |
| Merge, rebase | Merge…, Rebase… | — | — | Repositories |
| Filter the Log by branch, author, date, path, signature | Filter Log by Branch… etc. | today `git-branch`, `account`, `calendar`, `folder`, `shield`; branch moves off `git-branch` | — | Log view title bar (D5 A: all nine icons stay there, each with its own `navigation@n`) |
| Refresh | Refresh Log, Refresh Worktrees | `refresh` | Ctrl+F5 (Log) | title bars |
| Search a tree | Search Repositories, Search Worktrees | `search` | — | title bars |
| Add an existing thing | Add Repository…, Add Remote | `add` (today shared with Stage, see inventory) → `new-folder` for repositories | — | Repositories title |
| Create a git object | New Branch…, New Tag…, New Worktree… | `new-folder` (worktree) | — | title bars |
| Remove remote-tracking branches whose remote branch is gone | Prune Remote-Tracking Branches… | — | — | Branches title `…` (group 4, with the next row), palette |
| Delete the local branches that are merged or whose upstream is gone | Delete Merged and Gone Branches… (REQ-BRN-052) | — | — | Branches title `…`, palette |
| Undo a branch delete | **Restore** for one branch, **Restore All** for two or more | — | — | the notification after Delete, Delete on several rows, and Delete Merged and Gone Branches |
| Previous / next change | Previous Change, Next Change | `arrow-up`, `arrow-down` | Alt+Up, Alt+Down | diff and three-pane toolbars |
| Previous / next conflict | Previous Conflict, Next Conflict | `arrow-up`, `arrow-down` | Alt+Up, Alt+Down | merge toolbar (today *Prev Conflict*) |
| Copy a block across | Copy to Left, Copy to Right | `arrow-left`, `arrow-right` | Alt+Left, Alt+Right (destination side) | diff toolbar |
| Take a side in a conflict | Accept Yours, Accept Theirs, Accept Both (D1 A) | `arrow-right` / `arrow-left` on the band | Alt+Left, Alt+Right, Alt+B (source side) | merge view, Changes row, CodeLens |
| Leave a page without writing | Cancel | `close` | Escape | merge, rebase plan |
| Write and stage the merge | Save and Stage | `save` with Stage's `+` at its top right *(new, drawn: `save-stage`; mockup save-stage-icon)*: in high contrast the primary's fill is the page colour, so beside Save only the glyph tells them apart | — | merge toolbar, primary |
| Write the merge, unstaged, the open conflicts as markers | Save (REQ-CNF-047) | `save` | — | merge toolbar before Save and Stage, while a conflict is left; and Save and Stage's caret |
| Close a comparison section | Close Comparison | `close` | — | Changes inline |
| More actions | More Actions | `ellipsis` *(new)* | — | toolbars, as the last button of a group |

### 3.2 Words

| Use | Not | Why |
|---|---|---|
| Rollback (working-tree changes) | Discard, Revert | The reference implementation's word; the command ids already say rollback (D2 A). The boundary: *Rollback* names the action; *discard* may still describe what a different, forced action loses, in its confirmation (`Discard your local changes and check out?`, **Discard and Pull**), and names throwing away unsaved editor edits or a plan's edits (**Discard Edits**, the rebase plan's **Discard**) |
| Revert (undo a commit's change) | Rollback | git's word for `git revert` |
| Apply This File's Changes, Apply Selected Lines (a commit's change to one file, written into the working tree) | Cherry-Pick This Change, Cherry-Pick Selected Lines | The reference implementation's word for this act is *Apply Selected Changes* (`Vcs.RepositoryChangesBrowserMenu`, REQ-LOG-061); *Cherry-Pick* is git's and the Log's word for making a new commit from a whole commit (`gongjubao.cherryPick`), which this does not do. The pair reads as the opposite of *Revert This File's Changes* beside it |
| Yours / Theirs (conflict sides, wherever a side is chosen by meaning) | Current / Incoming, local / incoming, ours, *Your version*, *Changes from server* | D1 A; exception: *Always Take Incoming* and *the incoming version* name what an update, pull, merge or rebase brings in, whichever side git gives it, because Theirs is the user's own work there; Left / Right only for the position-bound commands and keys (Accept Left, Alt+Left). Yours and Theirs keep git's meaning (*ours* and *theirs*) in every operation (D14 A): during a rebase Yours is the branch being rebased onto, and during a pull with uncommitted changes Theirs is your own work; the operation's framing title next to the name says which |
| Stage / Unstage | Add / Remove, git add | VS Code's and the reference implementation's word |
| Switch Branch (the picker) | Checkout Branch (as a palette title) | D9 B |
| Staged, Local (the index and the working tree, as columns and in titles) | Index, Working Tree | the commands and the three-pane view already say Staged and Local |
| Merge view (the page that resolves a conflicted file; command titles *Open in Merge View*, *Switch to GongJuBao's Merge View*) | Three-Way Merge, three-way merge view, merge editor (that is VS Code's own) | one name for one page; *VS Code's Merge Editor* stays the built-in |
| Git panel (the bottom panel that holds Repositories, Branches, Worktrees and the Log; *Show Git Panel*), Commit view (*Show Commit View*) | Tool window, Git tab, Git container, Commit container | one name for the place; the panel is not a window |
| Previous | Prev | no abbreviations in labels |
| Repository | repo | |
| Log | Git Graph, VCS Log | the view is named *Log* |
| Blame (the action, the toggle, the menu entries) | Annotate, Annotations | D10 B: VS Code's and git's word; the requirement texts keep the reference implementation's *Annotate* only on their provenance lines |
| a toggle as two commands, one per state, the title naming what a click does (`Show Ignored Files` / `Hide Ignored Files`) | Toggle X, a check mark | D12 A, as paired titles: VS Code does not read `toggled` on an extension's commands |
| Select (quick pick prompt) | Choose, Pick | D8 A |
| New (create a git object) / Add (register an existing thing) / Create (a file artefact: patch) | mixed | The reference implementation's pattern, already followed except `Create branch {0}` (`src/branches/checkout.ts:180`) |

## 4. Layout and spacing

- **Scale.** Every margin, padding and gap in webview CSS is one of `0`, `2px`, `4px`, `8px`, `12px`,
  `16px` (`--ij-space-1…5` in `src/webview/base.css`, D11 A). Today's webview CSS uses 2, 3 (6 times), 4, 5
  (once), 6 (15 times), 8, 12 and 16 px for spacing, plus 1 px borders and fixed sizes (14, 18, 22, 48,
  56, 80, 180, 200 px); **3, 5 and 6 px** fold into 2, 4 or 8. The welcome page's
  28–32 px banner and gutters are the one exception (a document page). **[script]**
- **Row height** 22 px (the Log's `--row-height`, VS Code's list row). Toolbar height 30 px: a 22 px
  button and 4 px above and below.
- **Link band** between columns: 56 px everywhere (today 56 in the diff and merge views, 48 in the
  three-pane view, `src/webview/three-way.css:48,103`). **[script]**
- **Column heading**: 2 px × 8 px padding, `--vscode-sideBar-background`, one `--vscode-panel-border`
  rule below; the name in weight 600, the detail (revision, *read-only*) in
  `--vscode-descriptionForeground` normal weight.
- **Toolbar placement**: one toolbar, on top, full width, `--vscode-sideBar-background`, a
  `--vscode-panel-border` rule below. Never a second toolbar inside a page.

## 5. Colour

- **Webviews**: `var(--vscode-…)` only; `transparent` and `currentColor` are the only literals
  (REQ-ARC-032, enforced by `check:theme`). A fallback inside `var()` is another `--vscode-*` variable,
  never a literal. **[script, already]**
- **Tints** are `color-mix(in srgb, var(--vscode-…) N%, transparent)` with N from one set:
  **14 %** for a box or band fill, **22 %** for a line background (today the three-pane changed line and conflicts), **35 %** for a band in the link
  column, **70 %** for an off control's colours only (section *Busy and loading, one clock*). Today conflicts use 12, 14 and 22 % (`merge.css:49,59,98`, `three-way.css:96`). **[script]**
- **Semantic mapping**, one source per meaning:

| Meaning | Variable |
|---|---|
| removed line | `--vscode-diffEditor-removedLineBackground`, fallback `--vscode-diffEditor-removedTextBackground` |
| inserted line / band | `--vscode-diffEditor-insertedLineBackground`, fallback `--vscode-diffEditor-insertedTextBackground` |
| changed line | two-column diff and merge sides: its side's colour (the older side removed, the newer side inserted); three-pane: `--vscode-editorGutter-modifiedBackground` 22 % |
| changed band | `--vscode-editorGutter-modifiedBackground` 35 %, in every view |
| removed text (History diff) | `--vscode-diffEditor-removedTextBackground` |
| conflict | `--vscode-editorError-foreground` (tints as above); not `merge-currentContentBackground`, which means *yours* |
| yours / theirs tints | `--vscode-merge-currentHeaderBackground` / `--vscode-merge-incomingHeaderBackground` |
| selection, hover | `--vscode-list-activeSelectionBackground`, `--vscode-list-hoverBackground` |
| secondary text | `--vscode-descriptionForeground` |
| disabled text | `--vscode-disabledForeground` |
| focus | `--vscode-focusBorder` |
| current change of a comparison (REQ-DIF-128) | a 2 px frame with 4 px corners round the block in each column, the gutter included, and its band's outline 2 px at full strength, in `--vscode-focusBorder` (high contrast `--vscode-contrastActiveBorder`); the block's line numbers bold in `--vscode-editorLineNumber-activeForeground`; in the read-only column a tag on the frame's top edge, `--vscode-editorWidget-background`, the box's glyph, the state, a `keybindingLabel` *Space* and what Space does, none in a column under 360 px; 50 % without the focus. No hue for the state, no animation |
| read-only column (text and gutter) | `--vscode-gongjubao-readOnlyBackground`, contributed (dark `#ffffff08`, light `#00000008`, high contrast transparent), as a gradient layer over `--vscode-editor-background`; high contrast: a 1 px dashed `--vscode-contrastBorder` outline, the focus ring in its place while focused (REQ-DIF-117) |

- **Diff blocks** (REQ-DIF-123, amending REQ-DIF-100, REQ-DIF-105 and REQ-DIF-108): each line of a block is painted
  over its full line height, so a block is one continuous area. The first line of a block has a 4 px radius on its top
  corners, the last line on its bottom corners, in all three views. The changed characters, and a line in no pair, take
  `diffEditor-removedTextBackground` / `insertedTextBackground` over their side's line colour. Each line of a changed
  block is compared with the line it became, paired by likeness (REQ-DIF-108). Corners belong to a block of colour,
  never to a line: highlights that touch from one line to the next (a line in no pair, or marks that overlap on screen)
  are drawn as one shape in a layer under the text, every corner of its outline rounded 4 px, a step's inner corner
  bent outward, so a staircase reads as one smooth area; a highlight alone is rounded all round. High contrast sets
  no backgrounds: each shape gets one closed 1 px dashed `removedTextBorder` / `insertedTextBorder` along its whole
  outline, none where two of its lines meet. Past 5 000 highlight boxes on screen no shape is drawn: each highlight
  paints its own box in the same colours. The 3 px bar and
  the bands keep the kind's gutter colour (a changed block has a blue bar beside a red or green line); the bar follows
  the rounded corners. The cursor's line highlight is not drawn over a line of a block. Under word wrap, a changed run
  inside a line does not break.
- **Syntax colours in diff views** (REQ-DIF-058, REQ-DIF-123): the editor's token colours; brackets in
  `editorBracketHighlight.foreground1…6` by nesting level, as bracket pair colourization; text no rule colours in
  `editor.foreground`; a document of more than 100 000 brackets has no bracket colours. On a diff highlight a token under 3:1 is moved in lightness to 3:1, hue kept; one that reads at
  3:1 keeps the theme's colour.
- **Host**: `new vscode.ThemeColor(id)`; a colour VS Code does not have is contributed in `package.json`
  `contributes.colors` with defaults for all four theme kinds (as `gongjubao.graphLane1…6`, the
  blame colours and `gongjubao.readOnlyBackground` are). **[script]**
- **Never colour alone.** A state carried by colour also has a shape, weight or text (the Log's
  highlighters already do: `src/webview/graph.css:495`).
- **Repository and branch colours** (one colour for each repository and each kind of ref,
  everywhere). **[script]**
  - **Repository colour:** the slot's `charts.*` colour, from one function each side: `repositoryColour(slot)`
    gives the theme colour id (host: `new vscode.ThemeColor(…)`), `repositoryColourVar(slot)` gives
    `var(--vscode-charts-<hue>, var(--vscode-foreground))` (webview), both in `src/core/workspace/identity.ts`.
    No other code names a `charts.*` id for a repository or indexes `SLOT_COLOURS`. It colours, for that
    repository only: its icon, its name where the name heads a row, a run or a column of that repository (D2),
    and its 3 px bar. Today: the Repositories view, the Log's Repository column, the Changes roots
    (section 11.12), and the repository rows of Branches and Worktrees with more than one repository.
  - **Branch colour:** by kind only, never by branch or repository: the checked-out branch
    `gitDecoration.modifiedResourceForeground`, a local branch `gitDecoration.addedResourceForeground`, a
    remote branch `gitDecoration.untrackedResourceForeground`, a tag `gitDecoration.renamedResourceForeground`.
    Only a Log chip (section 11.10) has a ref colour, and only `graph.css`'s `.chip[data-kind]` rules hold them.
    A branch name in a row's text is `foreground` as a label and `descriptionForeground` as a description; the
    checked-out branch in Branches keeps the list's highlight (REQ-BRN-085).
  - **Not identity:** the graph's lane colours (`gongjubao.graphLane1…6`) are by lane position (REQ-A11Y-010).
    They share hues with the repository colours, but a lane's colour never means a branch or a repository.

## 6. Typography

- **UI text**: `var(--vscode-font-family)`, `var(--vscode-font-size)`, `var(--vscode-font-weight)` on
  `body`; no other `font-size` on UI text except `0.9em` for chips and badges. Today there are also
  `0.55em`, `0.75em`, `0.85em`, `1.05em`, `1.1em`, `1.8em` (Log, welcome). **[script]**
- **Code and file text**: `var(--vscode-editor-font-family)`, `-font-size`, `-font-weight`,
  `line-height: 1.4` (diff, merge, three-pane, History's inline diff).
- **Weights**: normal and 600. 700 only for the CONFLICT box title.
- **Headings** inside a page are `font-size: var(--vscode-font-size)` with weight 600; page titles
  (welcome only) may be larger.
- `<kbd>` uses the keybinding label variables, as the welcome page does.

## 7. Toolbars, buttons and menus

### 7.1 Toolbars

Order, left to right (mockup toolbar, rendered in
dark, light and
high contrast):

1. navigation (Previous, Next);
2. a separator, then the page's editing actions;
3. view toggles (a group of buttons with `aria-pressed`);
4. More Actions (`…`, `aria-haspopup="menu"`), last of the action groups;
5. a spacer;
6. the status text (`aria-live="polite"`);
7. a separator, then Cancel and the one **primary** button, always last; the merge view's **Save** sits between
   them while a conflict is left (REQ-CNF-047), with its own glyph, never the primary's.

Every webview toolbar (diff, three-pane, merge, rebase plan) shows icons only (REQ-DIF-101, superseding D4 A): each button's name is its tooltip and its `aria-label`, toggles keep their pressed state, and the text is not drawn (`.tw-toolbar button.view-button > span`, three-way.css). So the toolbar does not wrap to a second
row (with its text the merge view's needed 779 px and wrapped *Save and Stage* at 760 px in the mockups, and
wrapped in a 1440 px window; D4 A's text drop on overflow was never built). The container has `role="toolbar"` and an `aria-label`. Text is in Title Case; the tooltip is the title
plus the key in parentheses, `Next Change (Alt+Down)`, only when a key is bound (as `side-by-side.ts:417-421`
already does).

### 7.2 Buttons

One shape: 22 px high, 0 × 8 px padding (0 × 4 px icon-only), radius 2 px, 16 px icon plus text, gap 4 px; on a webview toolbar the icon alone (REQ-DIF-101).

| Kind | Colours | Use |
|---|---|---|
| secondary (default) | `--vscode-button-secondaryForeground/Background/HoverBackground`, border `--vscode-button-secondaryBorder` (the only edge in the default dark theme) | every toolbar action |
| primary | `--vscode-button-foreground/Background/HoverBackground` | at most one per page: Save and Stage, Start Rebasing, Show Anyway |
| pressed toggle | `--vscode-inputOption-activeForeground/Background/Border` (VS Code's own option toggles), with `aria-pressed="true"` **and** a shape (`setPressed` in `src/webview/icons.ts`): in Dark High Contrast the button and option fills are the page colour and every border is the same, so only a shape tells pressed from not. A text toggle (Regex, Match Case) gets the `check` icon before its text; an icon toggle on a webview toolbar (Blame, Base / Merged) keeps its own icon and draws a 2 px bar under it, `box-shadow: inset 0 -2px 0` in `--vscode-focusBorder`, and in high contrast in `--vscode-inputOption-activeBorder`, falling back to `--vscode-contrastBorder` (outside high contrast inputOption-activeBorder is about the pressed fill, measured rgb(42, 43, 44) in Dark 2026; REQ-DIF-101: with icons only, the check replaced the very icon that named the toggle). Shipped today for Blame and Base / Merged (`.tw-toolbar`, primary colours and a `contrastActiveBorder` outline); package DP1 brings the rest to it and DP7 moves the rule into `base.css` | Blame, Base / Merged, Regex, Match Case, the merge view's take and deny arrows |
| link | `--vscode-textLink-foreground`, no background | a way out inside text: Reset Filters, Load More |

Two compound shapes, proposed with mockup commit-message (
2026-11-08), drawn from VS Code's own controls and using the four kinds' colours:

- **Split button** (VS Code's SCM Commit button): one primary button, then a 1 px `--vscode-button-separator` rule
  inset 4 px top and bottom, then a `caret` part (0 × 2 px padding, `aria-haspopup="menu"`, `aria-label` *More
  Commit Actions*). Each part is its own Tab stop with its own focus ring. The menu is the one menu component
  (section *Context menus*), opened by click, Enter, Space or Alt+Down on the caret, upward when the button sits
  at the bottom of its view. The main part always runs the plain action; an item that cannot run now stays in
  the menu, off, its reason as tooltip.
- **Field action** (VS Code's input action button, as in the find widget): an icon-only 22 px button inside an
  input's top right corner, 4 px in, no fill until hovered (`--vscode-toolbar-hoverBackground`; in high contrast a
  dashed `--vscode-contrastActiveBorder` outline), radius 4 px. The input keeps `calc(22px + 2 × 4px)` clear on its
  right on every line so text never runs under it. Off at 70 % as section *Busy and loading, one clock*.

A button inside a webview is never unstyled (today the rebase plan's three buttons are, see inventory).
The four kinds are defined once, in `src/webview/base.css` (D11 A), which every page links, the welcome and
rebase pages included. **[script]**: every `button` selector set in a page's CSS resolves to one of the four
kinds.

### 7.3 Icons

- Native contributions use codicons by name (`$(name)`), one name per action as in the action table.
  One codicon never stands for two different actions in the same view's title bar. **[script]**
- Webviews use the codicon font itself (D3 A): `@vscode/codicons` bundled into the extension, the glyph
  named as in the title bars (`<span class="codicon codicon-arrow-up">`), so a webview and the workbench draw
  the same icon in every theme. `src/webview/icons.ts` keeps only the helpers (`iconButton`, `setPressed`).
  No Unicode arrows or crosses as icons (`→ ← ▶ ◀ ✕` today). **[script]**
- **Until DP8 lands, the drawn stand-ins count**: no codicon font is bundled yet, so
  `src/webview/icons.ts` draws each glyph as a 16×16 stroke path in `currentColor` under the codicon's name
  (`icon('check')`). A webview uses that name, never a Unicode character, so DP8 swaps the drawing and no call site.
  The `check` stand-in, compared with VS Code's own tick in the Branches tree beside it, is the same size and weight
  and takes the menu's foreground in all three themes (dark,
  light, hc).
- An icon-only control has an `aria-label` and a tooltip; an icon next to text is `aria-hidden`.

### 7.4 Context menus

- Native menus: groups ordered `navigation`, then `1_…` to `9_…` by the same meaning everywhere:
  open/show, compare, stage, sync, apply, branches, rollback, ignore, remote. The editor's and the
  Explorer's *Git* submenus use the same group order (they do not today). **[script]**
- **Right-click menus are VS Code's own** (REQ-LOG-131, REQ-HIS-004):
  a right-click, the Menu key or Shift+F10 on a webview's row opens the workbench's context menu from
  `webview/context` contributions, read from the clicked element's `data-vscode-context`. It can cross the view's
  border, and it brings VS Code's font, colours, keys, screen-reader names and dismissal for nothing. Its items are
  the commands' own titles (one title per command, the same word as in the palette and every other menu, section
  9.1), with the command's key on the right where one is bound; an item that cannot run is hidden by its `when`
  clause, not drawn disabled. Groups follow the first bullet's order and are separated by VS Code. Such a menu has
  no tooltips: an item whose effect needs explaining says it in the message after it runs or in the dialog it
  opens (*Save Patch…*'s Normal/Reverse pick, *Add to Ignore-Revs File*'s "Blame skips these commits; commit the
  file to share it"), never in a tooltip. The File History's row menu (dark,
  light, hc),
  the Log's commit and ref menus, the Log's changed-file menu (a file the commit changed:
  dark, light,
  hc; one it deleted:
  dark) and the Log's column-header menu
  (dark, light,
  hc; Hash hidden:
  dark) and the diff view's text (*Add Selection to Chat*
  above VS Code's Cut, Copy and Paste: dark,
  light, hc; a bare caret
  attaches its line, the project's call) are this. A click on a column *name* is
  not a right-click: it opens the drawn drop-down of the next bullet.
- **An on/off item in VS Code's menu is a Show or a Hide item, whichever applies**.
  VS Code draws no check mark on an extension's menu item (VS Code 1.143:
  the `commands` contribution takes no `toggled`), so each switch is two commands,
  *Show Author Column* and *Hide Author Column*, and the `when` clause offers the one that changes something, in the
  switch's own place in the menu. The item names what the click does, so the
  state reads from the word: *Hide* means it shows now. Rejected: *Toggle Author Column* (the palette's word; the menu would not say what the click does), a `✓`
  or `☐` in the title (the title is also the palette's and is fixed at install, a screen reader reads "check
  mark", and it still needs two commands), and a *Columns* submenu (one level deeper for the same two words). A
  drawn drop-down, which can draw state, keeps `role="menuitemcheckbox"` with `aria-checked` and the tick in the
  check column, under the column's plain name (*Author*); its tick is the `check` codicon, not `✓` (section 7.3; until
  DP8 its drawn stand-in, centred in the 26 px column: dark,
  light, hc; Author
  hidden: dark).
- **Drawn menus only for a button's drop-down** (REQ-CMD-034): a webview cannot open VS Code's menu from a button,
  so the caret beside Save, Generate and Commit, the merge view's *More Actions*, the diff's copy menu and the Log's
  column menu on a column name's click stay drawn: one component, `.ij-menu` (`src/webview/base.css`), placed and dismissed by `presentMenu`
  (`src/webview/icons.ts`). Behaviour: `role="menu"`, items `role="menuitem"`, Arrow keys move, Home/End jump
  (`menuStep`), Enter runs, Escape and Tab close it and give the focus back to the opening button, and the focused
  row scrolls wholly into view (`scrollIntoView({ block: 'nearest' })`) on open and after each move. It closes on
  a pointer down outside it, the focus leaving it, a scroll or a resize of the page, a second click on its button,
  and a click anywhere else in VS Code (the page's window `blur`, or `visibilitychange`), as a native menu does
  (REQ-CMD-032). Every menu has a name (`aria-label`), the words of its button's tooltip (*More Actions*, *More save
  options*, *Columns*).
- **The drop-down's look is VS Code's context menu, measured** (VS Code 1.138, `.monaco-menu` read with
  `getComputedStyle` off screen, in Dark Modern, Light Modern and Dark High Contrast; the
  same in all three themes unless said):

  | Part | VS Code's menu | The drop-down's CSS |
  |---|---|---|
  | Font | the workbench font, 13 px (`system-ui` here), weight 400 | `font-family: var(--vscode-font-family); font-size: var(--vscode-font-size)` (a webview's names for the workbench font; the worker confirms they read `system-ui`, 13 px); never the editor font |
  | Box | 1 px border in `menu.border` (#454545 dark, #cecece light, #6fc3df HC); radius 8 px; padding 4 px top and bottom, 0 at the sides | `border: 1px solid var(--vscode-menu-border, transparent)`; `border-radius: 8px`; `padding: 4px 0` |
  | Background, text | `menu.background`, `menu.foreground` | the same variables |
  | Shadow | `0 0 12px` at 14 % black in dark and light (re-read 2026-11-16 on the editor's and the activity bar's menus); none in high contrast | `box-shadow: 0 0 12px var(--vscode-widget-shadow, transparent)`; `none` in high contrast. VS Code's blur, the theme's colour: REQ-ARC-032 allows no colour literal, so the fixed 14 % black is not available; `widget.shadow` reads 36 % in Dark Modern and 16 % in Light Modern (below the table) |
  | Width | as wide as its longest label plus key; no fixed width (310 px for the History menu) | `width: max-content`, `min-width: 160px` |
  | Row | 24 px tall, label vertically centred; the highlight inset 4 px each side with radius 6 px | `min-height: 24px` (a wrapped label grows it, below); `margin: 0 4px; border-radius: 6px; display: flex; align-items: center` |
  | Label | padded 26 px (2 em) left and right; the left 26 px is the empty check column | `padding: 0 2em`; no icons in the row |
  | Key | right of the label, padded 0 26 px, same font and size, at 70 % of the label's contrast (measured on the screenshots' pixels: #989898 for #cccccc on #1f1f1f, #757575 for #3b3b3b on #ffffff); only where a key is bound | `margin-left: auto; padding: 0 2em; opacity: .7`, the text as VS Code writes it (`Shift+Alt+A`) |
  | Separator | 1 px line in `menu.separatorBackground`, 5 px above and below (an 11 px row), full width | `<hr>` with `margin: 5px 0; border: 0; border-top: 1px solid var(--vscode-menu-separatorBackground)` |
  | Hover and focus | one highlighted row, the one the pointer or the keys are on (the pointer moves the focus); its fill is `list.hoverBackground` (#2a2d2e dark, #f2f2f2 light, 10 % white in HC) and its text stays `menu.foreground`, the same for the pointer and the keyboard; no outline in dark and light; in high contrast the fill plus a 1 px solid `menu.selectionBorder` (#f38518). **Not** `menu.selectionBackground` (#0078d4): corrected 2026-11-16, see below | `background: var(--vscode-list-hoverBackground); color: var(--vscode-menu-foreground)` on `:hover` and `:focus`; no outline outside high contrast; in high contrast the same fill and `outline: 1px solid var(--vscode-menu-selectionBorder)`; a pointer entering a row focuses it |
  | Off item | VS Code hides it | hidden too where the state is known when the menu opens; otherwise off at 70 % as section 8.1 |

  The values in the third column are the design; the worker reads them back from a screenshot of the drop-down
  beside VS Code's own (REQ-CMD-034's acceptance) rather than trusting the stylesheet.

  **Two rows settled** (VS Code 1.138.0, the tier 3 build, read with
  `getComputedStyle` on `.monaco-menu .action-item.focused > .action-menu-item` and seen on the screenshots below):
  - *Shadow.* The measured `rgba(0, 0, 0, .14)` is a colour literal, which REQ-ARC-032 and `check:theme` refuse in
    a webview stylesheet. Accepted: VS Code's `0 0 12px` blur in `widget.shadow`. In light it is 16 % against 14 %,
    not visibly different; in dark 36 %, which on Dark Modern's #1f1f1f editor reads as the same soft edge (the
    pairs below). No token mixes to 14 % in both themes (`widget.shadow` at 40 % is 14 % dark but 6 % light), so
    the theme's own value is the closer and the simpler.
  - *Hover and focus.* The table's first reading (`menu.selectionBackground`, a blue row with white text) was
    wrong. VS Code draws the row under the pointer and the row the keys reach the same way, on a plain menu (the
    editor's context menu, Shift+F10 then Down, and a pointer resting on a row) as on the activity bar's: the fill
    `list.hoverBackground`, the text `menu.foreground`, no outline in dark and light, and in high contrast the same
    fill with the orange `menu.selectionBorder` outline. Its pointer moves the focus, so only one row is ever
    highlighted. The drawn drop-down follows (the table's row). The keyboard row's grey (#2a2d2e on #1f1f1f) is
    faint, as VS Code's own is; a menu that drew its focus louder than every right-click menu beside it would be
    the inconsistency. An off item keeps its focus outline, since it has no fill.

  Strips, left to right: VS Code's editor context menu with the keys on its second row, then the drawn drop-downs
  with the keys on their second row: More Actions (the pointer on its third, so two rows are lit), Save, the Log's
  column names, the Commit caret (its second item off) and the diff's Copy menu. Taken on b3b50839, before the
  change above, so the drawn rows still show the blue; everything else (font, row height, insets, radius, border,
  separator, key column) matches: dark,
  light, hc.
- **No sheet.** The full-width, touch-sized sheet a too-narrow view used to get is gone (no "touch style"). A drop-down that does not fit beside its button opens above it or shifts left until it
  fits (`placeMenu`, `src/core/log/placement.ts`); one wider than the view takes the view's width less 4 px each
  side and wraps a long label (never ellipsis, never clipped); one taller than the view takes its height less
  8 px and scrolls inside, with the same rows. REQ-CMD-033's "wholly visible" holds; its "full-width sheet with
  touch-sized targets" wording is replaced by this.

## 8. States

Mockup states, rendered in dark, light and high contrast.

| State | Webview | Native view |
|---|---|---|
| Empty | `.empty`: 12 px padding, `descriptionForeground`, one sentence that says *why* it is empty, then a link button with the way out (`No commits match the filters. Reset Filters`) | `viewsWelcome` with the same sentence and a command link |
| Error | an inline `role="alert"` block in `inputValidation-error*` colours: what failed, git's last line, *Show Git Console* and *Retry* links; plus the notification when the user started the action | notification through `present()` |
| Loading, busy (refreshing while showing old data) and off | section [8.1 Busy and loading, one clock](#81-busy-and-loading-one-clock-req-log-130) | section [8.1](#81-busy-and-loading-one-clock-req-log-130); an off command keeps `enablement`: never a menu item that appears and disappears with state when the user expects it there |

### 8.1 Busy and loading, one clock (REQ-LOG-130)

Option **B** (REQ-LOG-130), with the answers recorded in
section *Decisions* (B1–B5). Mockup busy.

**One indicator, one clock.** Every wait in a webview goes through the shared `WaitingIndicator`
(`src/webview/waiting.ts`), started when the wait begins (the click, the key, the message to the host) and
stopped when the data is in or the wait is abandoned. What it shows depends only on how long the wait has
lasted and on whether the region already holds content:

| From | Region with content (a refresh: the Log after a branch switch, the details and changed-files panes after a new selection) | Region with nothing yet (a first load) |
|---|---|---|
| 0 ms | the region `aria-busy="true"`; the **badge** with the indicator's label (`Updating…`, or what the wait is about) | the region `aria-busy="true"`; nothing drawn |
| 300 ms | the content **dimmed** to 50 %; the **overlay**, an animation over the centre of the visible part | the overlay, its box holding the animation **and** the label (there is no content to badge) |
| 10 s | the bar joins the animation in the overlay (REQ-NTF-013's 2 % to 95 % curve) | the same |
| data in | badge, dim and overlay go in the same frame as the new content | the overlay goes as the content appears |

A wait that ends before 300 ms dims nothing and animates nothing; only the badge has shown, which is
REQ-LOG-130's *no flicker on quick refreshes*. A first load starts its animation at the same 300 ms
(REQ-NTF-013's first row was amended from 1.5 s to match).

- **The badge** is the indicator's one text. It sits inside the region it is about, over the content's top
  right, and pushes nothing (as the Log's `.refreshing` strip does today), so each of the Log's three
  regions can carry its own. Colours `--vscode-badge-foreground/background`, a `--vscode-contrastBorder`
  edge, `0.9em`, 18 px high, radius 2 px. The text is never repeated elsewhere on the page: no second
  `Working…` in the status text, the toolbar or the overlay (the rvwbusy review found it twice; the indicator
  label is now the one place).
- **The dim** is `opacity: 0.5` on the region's content, not on the region, so the badge and the overlay
  stay at full strength. Measured from `themes.css`, dimmed body text keeps 3.21:1 in light, 3.35:1 in
  dark and 5.28:1 in Dark High Contrast; secondary text drops to about 2.2:1 while it waits. The content
  stays where it was, keeps its scroll position and selection, and stays usable: Arrow keys still move the
  selection, a click still selects, and a new selection restarts the wait with a new key.
- **The overlay** is an animation, not content: `aria-hidden="true"`, `pointer-events: none`, no
  `tabindex`, never focused. It stays centred on the region's visible part, placed either way: as a
  sibling of the scrolling element inside a non-scrolling wrapper, or as a `position: fixed` layer on the
  page's body over the region's visible box (`getBoundingClientRect()` clipped to the window), for a region
  that replaces its own children on every render, as the Log's details pane does (busyclock). The fixed
  layer is placed again on the indicator's tick, so it follows a resize or a page scroll within 200 ms;
  scrolling inside the region does not move it. Its box: `--vscode-editorWidget-background`, a 1 px
  `--vscode-editorWidget-border`, radius 4 px, `--vscode-widget-shadow`, padding 8 × 12 px. The animation
  is a 16 px ring, 2 px wide, in `--vscode-progressBar-background` at 25 % with one quarter at full, turning
  once a second, drawn in CSS (no codicon font is bundled yet; DP8 may swap it for `codicon-loading` with
  `codicon-modifier-spin`, which draws the same ring).
- **Reduced motion**: the ring stands still and the bar is withheld (as `waitingAt` already does); the dim,
  the badge and the overlay box stay. Every animation sits inside
  `@media (prefers-reduced-motion: no-preference)` (section *Keyboard and accessibility*).
- **Content that is not stale is not dimmed.** Where the region shows what the work is about rather than
  what it will replace (the review page's plan while its dry run or Apply runs, the dry run's own steps),
  there is no dim and no overlay: the indicator is inline under the toolbar, the ring left of the badge,
  on the same clock. The review page shows its badge at once, like every view, and its ring from 300 ms; it
  needs no clock of its own.
- **The pressed control.** The page changes on the click, before the host answers: the controls that
  would start conflicting work go off at once (below), and the badge shows at once.
- **Seen in the render** (mockup, three themes): the badge covers the right end of the first row
  (its author) for the length of the wait, as the Log's `.refreshing` strip does today; accepted, since
  the row is dimmed and stale then. In the default dark theme `--vscode-progressBar-background` is grey
  (`#878889`), so the ring is quiet there and the dim and the badge carry the signal.
- **One stylesheet.** The badge, dim, overlay, ring, bar and off-control rules live once, in
  `src/webview/base.css` (D11 A); today `.waiting*` is copied into `review.css`, `graph.css` and
  `history.css`.

**Screen readers: one live region per page, never switched.** The page holds one visually hidden
`role="status"` element from load, never `hidden`, never `display: none`, never created at the moment it
has something to say, and its `aria-live` is never changed. To announce, the page writes the text into it;
to stay quiet, it does not write. A frequent read-out (the review page's copy count, every second) is
written to the visible badge on every change and to the live region at most every 5 s. A change of state
is written to the live region whatever the 5 s limit, and the limit counts from it: the review page's
status line, a wait's label when the wait starts on a click, the merge view's conflict count when it changes (not
while typing keeps it), and a refused press's reason each time. A wait's end empties what it wrote and
starts the limit again. The limit holds only for a frequent read-out within one wait (a copy count).
Written is not heard: a later write can replace a read-out before a screen reader speaks it. The
visible badge
is `aria-hidden="true"`, so nothing is read twice. When the page speaks: an inline indicator (the review
page) writes its label when the wait starts; a drawn-over wait (the Log's details, History) is read out only
once it reaches the bar at 10 s, so a selection that takes a moment is not read out every time. A new wait is always written, even with the same text as the last one. Reason: a live region that is unhidden or inserted
together with its text, or whose `aria-live` is switched from `off` to `polite`, is not announced reliably
by every screen reader and browser pair; a region that exists, unchanged, before its text changes is the
pattern they agree on. This was not tested with a screen reader here (none is installed on this machine);
the rule is taken from that known pattern and needs one check with Orca or NVDA before it is relied on.
Today `WaitingIndicator` unhides its `role="status"` element with its text, and `say()` switches
`aria-live` between `off` and `polite`: both go.

**Off controls.** A webview control that cannot act now stays in its place, `aria-disabled="true"` instead
of `disabled`, its activation dropped (click, Enter, Space), its tooltip naming the reason (`Working: wait
for the dry run to end`). `disabled` takes the button out of the Tab order and moves the focus of the
button the user just pressed to `body` (seen on the rvwbusy review; rvwbusy now uses `aria-disabled`). It
is held at **70 %**, through colour, not `opacity`, so that its focus ring keeps full strength
(`opacity` would dim the ring with it):

- background: `color-mix(in srgb, <its background> 70%, transparent)`;
- text and icon: `color-mix(in srgb, <its foreground> 70%, var(--vscode-editor-background))`, mixed with
  the surface the button sits on, **not** with `transparent`. A translucent text colour is composited over
  the button's already translucent background and loses contrast twice: computed from `themes.css`, the
  light primary button's text would drop to 2.30:1 at 70 % (1.51:1 at 50 %). Mixed with the surface, the
  result is what `opacity: 0.7` gives without dimming the ring: **3.13:1** light, 3.75:1 dark, 9.96:1 Dark
  High Contrast on the primary button. A toolbar with a background of its own mixes with that instead.

Seen in the render (mockup, three themes): at 70 % an off primary button is plainly lighter than a live one
in light, but in the default dark theme it is close to a live one at a glance; there the tooltip, the
badge and the click that does nothing carry the signal. This adds 70 to section *Colour*'s set of tint steps, for off controls only. Native views keep
`enablement`.

**An off primary button outside high contrast is an outline** (D3: a filled primary at 70 % reads as on in
the default dark theme). Its text is `--vscode-button-secondaryForeground` at 70 % mixed with
`--vscode-sideBar-background` (the toolbar's surface), its background is transparent, and its border is
`--vscode-button-background` at 70 % mixed with `--vscode-sideBar-background`. In the two high contrast themes the
rule above stays: the primary's own colours at 70 %. The text keeps at least 3:1 against the toolbar; E2E-DIF-118
measures it, and the step from on to off, in the four themes. A toolbar's off controls mix with
`--vscode-sideBar-background`, the toolbar's own background; an arrow in the editor mixes with the editor's.

**The tooltip says what to wait for**: *<State>: <what to wait for>*, as *Working: wait for the dry
run to end* above. The diff's and merge view's own writes: *Saving: wait for the save to finish*, *Staging: wait for
the staging to finish*, *Refreshing: wait for the view to show the result*; another command's lock: *Waiting: another
git command runs in <repository>*. The same text is the control's `aria-description`, as for Diff Anyway.

**A lock is not a press**. When another command holds the
repository (REQ-DIF-119), the write controls go off at once, so no press can land on stale text; the inline
indicator's badge says only *Waiting…*, and it and its ring show from 300 ms, the clock of every wait, so a quick
command elsewhere draws nothing. The whole sentence is in the tooltip, in `aria-description` and in the one read-out
as the badge shows. The view's own write still shows its label at once (*the pressed control*).

**An inline indicator in a toolbar** moves no control: in the diff it is at the toolbar's end;
in the merge view it is drawn just left of Base | Merged, over the empty end of the file's name area and out of the
flow, because the centred name and its More Actions button moved when it took width there (measured: 43 px). Its ring keeps its 22 px from the start (`visibility: hidden` until
300 ms, on every page that uses the inline form), so the badge does not move when it shows. Its bar (from 10 s) is
a 2 px line on the toolbar's bottom edge, out of the flow, so the toolbar does not grow.

**Native views.** `withProgress({ location: { viewId } })` once the wait has lasted 300 ms, the clock of
every other wait (a bar from 0 ms would flicker on quick refreshes, which REQ-LOG-130 forbids): the view's own
progress bar, and nothing else (B4: no `TreeView.message`). A tree view cannot be dimmed or overlaid (the
API has neither), so REQ-LOG-130's *every tree view that loads* is met there by the progress bar alone. VS Code adds its own progress badge on the view container's
activity-bar icon 300 ms after `withProgress` starts, so from about 600 ms of the wait, and keeps it at least
300 ms (1.138's `ProgressService`, read in its source; not seen on screen); that is VS Code's convention and is
left as it is.

## 9. Messages and wording

### 9.1 Casing and punctuation

- **Title Case** for anything that names an action or a place: command titles, buttons, menu items,
  toolbar labels, view and tab titles, quick pick titles. Small words stay lower case (a, and, as, at, by,
  for, from, in, of, on, or, the, to, up, with), except as the first word. **[script]**
- **Sentence case** for everything that is a sentence: notifications, tooltips that explain, placeholders,
  setting descriptions, empty-state text.
- A notification and a setting description end with a period (settings already do: 76 of 76); a title,
  button, menu item or placeholder does not. **[script]**
- `…` (U+2026, never three dots) on a title whose action asks for more input before it runs (45 today,
  0 ASCII). **[script, already true]**
- No brand prefix in messages; the category `GongJuBao` on every command (190 of 190 today). **[script]**

### 9.2 Message shapes

| Situation | Shape | Example |
|---|---|---|
| git ran and failed | `Could not <verb> <object>: <git's last line>` (D7 A) | `Could not stash your changes: {0}` |
| refused before git ran | `<Action> was not started: <why>. Nothing was changed.` (D7 A). *Action* is the command the user ran, in its title's words, not an internal step; *Nothing was changed.* only when the action would have changed something (not for opening a link) | the rebase comment-marker refusals; `Initialize Repository was not started: …` |
| done, worth saying | past tense, what and where | `Saved {0}. It is still conflicted until it is staged.` |
| nothing to do | `There is nothing to <verb>: <why>.` | `There is nothing to put in a patch.` |
| confirmation (modal) | a question naming the object and the consequence; the destructive button names the action, not *OK* | `Delete branch {0}? Its 3 commits are on no other branch.` |
| confirmation (over a view's page) | the question names the object, the text below states the count and the consequence; the buttons are *Cancel* and the action | `Roll back {0}?` with `Your changes to 4 files will be discarded. This cannot be undone.` |

**The question over a view's page** (REQ-NTF-021):

- The overlay covers the page below its bar of tabs, in `sideBar.background` at 94 %. The tabs stay in sight and are inert. In a
  page lower than 200 px the overlay covers them too. The content is in the
  centre, 16 px apart (8 px in a page up to 320 px high). It is the title, the choices, the text, the list of files, the
  check box and the buttons.
- A `warning` sign, at most 232 px, is behind the content in `editorWarning.foreground` at 14 %, 22 % in high contrast. It is
  decorative and hidden from screen readers.
- The title is 1.3 times the font size (1 time in a page up to 320 px high), at weight 600, and at most three lines high. A path
  over 80 characters is cut in the middle, so the file name stays. The buttons are 28 px high with 16 px at the sides. They are larger
  than the buttons of section *Buttons*, because they are the only buttons of the page then.
- *Cancel* is the first button in every question. The primary button comes after it, and then the other buttons that act. All but the
  primary one are secondary buttons. When the primary one loses nothing, it has the focus. A message has only *OK*, drawn as the primary button.
- A question without a loss has a `question` sign, and a message an `info` sign, both in `editorInfo.foreground`.
- *Cancel* is a secondary button and has the focus. The ring is 1 px of `focusBorder`, 2 px outside the
  control. It is on `:focus`, not `:focus-visible`, because the ring must also show after a click.
  Around a list or a text that scrolls, the ring is 1 px inside, because the edge would cut it.
- In the first 500 ms, no control takes a press of the mouse, touch or a pen, so a double-click presses nothing. For the mouse
  this ends sooner, when it is 8 px from its first position. The button of the action takes no key in the 500 ms, also when the
  mouse moved. It has `aria-disabled` and 60 % opacity until the time or the movement ends the wait. The other controls look
  the same as always, because they react to keys at once.
- A selected choice and a ticked check box use `focusBorder`. The button background is black in high contrast, and a
  selected choice then looks empty.
- A list that scrolls has a border, is at most 40 % of the page high and is a Tab stop. When less than two lines fit, the
  list goes away. The title and the buttons always keep their height. The text between them scrolls.
- A text that names a thing on disk that Rollback replaces says what it is: *overwrite a.txt on disk with the committed
  version*, or *replace the folder a and everything in it*. When the folder holds a git repository there is no question, only
  a warning message that names the folder.
- Nothing moves, so there is no rule for reduced motion.

Every failure offers *Show Git Console* when git ran (`present()`); `failureNotification` is the shape to
copy (ARCHITECTURE.md §5.1).

### 9.3 Prompts

Quick pick placeholder: `Select a <thing>` (D8 A), or a question when the choice is not of a thing
(`Which repository should be unshallowed?`). Title: the action in Title Case, with the object after an
em dash (`Edit Commit Message — {0}`).

A box that takes a git name fixes what git would refuse rather than refusing it (REQ-BRN-014): the New Branch box rewrites a space to `-` and every other refused character to `_` as it is typed.
What only a name still being typed breaks (a trailing `.` or `/`, `.lock`) stays in the box and is fixed on
Enter, the prompt saying meanwhile `Will be created as {0}`.

### 9.4 Webview text

Every string a webview shows comes from the host through `l10n.t` in the page's initial data (as the merge
view's labels and the rebase plan's buttons already do). Today about 44 literal English strings are built
inside `src/webview/*.ts` (inventory). **[script]**: no string literal with a letter-space-letter
shape is assigned to `textContent`, `title`, `placeholder` or `aria-label` in `src/webview/`.

## 10. Keyboard and accessibility

- **Focus ring**: `outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px` on
  `:focus-visible` for every focusable element: buttons, inputs, menu items, rows, link buttons, editor
  columns, written once in `base.css`. I8 settled: the toolbar buttons of the diff and three-pane pages
  have no rule of their own, yet a ring is drawn there, from the default style VS Code injects into every
  webview (seen after Tab in dark, light and Dark High Contrast in the blametoggle review of 2026-10-26).
  So there is no visible defect today; the rule still goes into `base.css` so that it does not depend on
  the injected default, and the welcome page's buttons and selects were not looked at. In high contrast
  the ring and a pressed toggle's outline are the same colour (`focusBorder` and `contrastActiveBorder` are
  both `#f38518`), which is why a pressed toggle also carries the `check` icon (section *Buttons*). **[script]**:
  every selector that styles a `button` has a `:focus-visible` sibling rule.
- **Tab order** follows the visual order; a toolbar is one Tab stop with Arrow keys inside it
  (roving `tabindex`), as VS Code's own toolbars work. One exception: the review page.
- **Names**: every control has an accessible name: its text, or `aria-label` when icon-only. An input's
  placeholder is not its name (the Log's filter field has only a placeholder and a title,
  `src/webview/main.ts:1503`). Columns are `role="region"` with `aria-label` equal to their heading.
- **Live status**: the toolbar status (`Change 2 of 3`, `2 conflicts left`) is `aria-live="polite"`;
  an error block is `role="alert"`.
- **Keys**: a webview action with a key is a contributed command with a `when` on
  `activeWebviewPanelId` (as the diff and merge keys are), so it shows in Keyboard Shortcuts and can be
  rebound. Every keybinding has a `mac` variant when it uses Ctrl (today 3 of 24 have one; the Alt-only ones
  need none). **[script]**
- **Motion**: every animation inside `@media (prefers-reduced-motion: no-preference)` (already true).

## 11. Per-view rules

Where views differ on purpose:

- **Log** (webview view in the Git panel): the reference implementation's Log: columns, graph, details pane; the filter field
  and its toggles are in the page toolbar; the branch, author, date, path and signature filters stay in the
  view title bar (D5 A, REQ-LOG-118's icon per dimension), each with its own `navigation@n` order. Arrow keys move rows, Left/Right go to child/parent (the reference implementation).
- **Repositories** (a native tree), **Worktrees** (a page on the shared tree): sync actions in the title bar `navigation` group in the order
  Update Project, Fetch, Pull, Push, Branches; the rest under `…`.
- **Commit window**: every view is a webview. The **Changes** view is a page that draws the tree model's rows
  (REQ-CMT-090): Staged sits on a band tinted with the *added* colour, only as
  strongly (at most 14 %) as keeps every text on it at 4.5:1 in the theme, so almost none in the light and high
  contrast themes, with a thin line in that colour between it and the next section (REQ-CMT-091); a file's
  name is in its status colour; boxes are ✓, empty or – (a partly staged file once, under Staged, REQ-CMT-092);
  rows are 22 px with the native tree's indents, indent guides on hover, keys and ARIA tree roles; the right-click
  menu is VS Code's `webview/context`. The **Compare** view below it (section 11.6) is drawn by the same rules.
  The History accordion is a webview because each row expands into a diff.
  The **message view** between Changes and History (proposed, mockup
  commit-message, 2026-11-08): the field fills the
  view, at least three lines (a shorter view scrolls the field, never the row); under it one row, Amend and
  Sign-off on the left (VS Code's checkbox drawn as the side-by-side view's `.side-by-side-box`, not the native one), then at
  the right end the subject length and **Commit**, a split button (section *Buttons*) whose menu holds Commit and
  Push and Commit and Force Push; at a narrow width the right end wraps as one, still right-aligned. Sign-off
  starts ticked when `gongjubao.signOffCommits` is on, off
  otherwise (VS Code's `git.alwaysSignOff` does not count); it never writes the trailer into the field, git adds it at commit time. The field's top right corner holds
  **Generate Commit Message** (field action, `sparkle`): any chat model VS Code offers, chosen once in a quick
  pick; while it writes, the text streams into the read-only field, the corner button is
  **Cancel** (`close`, Escape, puts the earlier text back), Commit is off, and the waiting indicator (ring and
  badge, section 8.1) sits in the field's bottom right corner rather than its top right, which the button holds;
  a failure is an inline `role="alert"` block between the field and the row (section *States*). Up and Down
  change the text only, never the layout.
- **Side-by-side diff** (two columns): the right column is editable when it is the working tree; arrows on the band
  copy toward their pointing side (the side-by-side view's model: the key names the **destination**).
- **Three-pane**: read-only HEAD, staged and local; navigation only.
- **Merge view**: Yours left, merged middle, Theirs right by default (REQ-CNF-040). Yours and Theirs are git's
  ours and theirs in every operation (D14 A), and the heading puts the operation's framing title after the
  name (`Yours · Already rebased commits · main · 180b40b`), which says whose work it is; the band arrows take a
  side into the middle (the merge view's model: the key names the **source**). The difference from the diff
  view's keys is deliberate (D6 A). At any width (mockup merge-narrow, I36):
  every column heading is one 22 px line, so the three columns start level; the side's name (weight 600)
  never shrinks, the detail (branch · hash · read-only) gives way with an ellipsis, and the full text is the
  heading's tooltip. The CONFLICT box is as wide as its column's **visible** width (the scroller's
  `clientWidth`, kept by a `ResizeObserver`), `position: sticky; left: 0`, so a long line scrolls the text
  sideways but never the box, and the box itself never makes a scrollbar. Its title stays in the editor font;
  its state is in the UI font, one line per side (`Yours: undecided`, `Theirs: taken`, D1 A), and wraps
  inside the box (`overflow-wrap: anywhere`), so the box grows downward, never sideways.
- **Blame**: in the editor, not a webview: the annotation column or the pane (`blame.presentation`); in
  the three comparison views, the Blame toggle in the toolbar (REQ-BLM-030/031). Named *Blame* everywhere
  the user reads it (D10 B). In the two-column diff and the three-pane compare (not the merge view's base),
  each pair of neighbours has one strip, left blame | link band | right blame, both columns inwards: a
  commit both sides share is named once, centred, on its first level row in view; elsewhere each name sits
  in its own column against its text, on its run's first line in view, with no slanted band, so a band in
  view is never unnamed; *Not Committed Yet* only in the right column; a side with no blame leaves its
  column out; the strip takes at most 30 % of the diff's width, past which the date goes first, then names
  to 8 characters, and only then do the texts narrow; names keep 4 px clear of the copy arrows; the
  three-pane compare's two strips share the 30 % (at most 15 % each); *Not Committed Yet* narrows to
  *Not Committed*, never further; the names take no focus: in the two-column diff the caret line's cell
  is outlined while its editor has focus, and a key shows its commit and reads it out once (REQ-BLM-032/033; mockup blame-sides).
- **Changes file filter** (REQ-CMT-106): the funnel icon (`filter`) in the view title and Ctrl+F open a field above the
  rows, 22 px high in the input colours with its ✕ at the right; the tinted strip under it has the counts first
  (`Filtered: 3 of 12 files, 2 staged files hidden`), because a narrow side bar cuts the end off. Escape clears and
  closes it, and the focus goes to the list. An action on a row or on all files takes the files that show; Commit
  takes all that is staged.
- **Changes and Stashes tabs** (REQ-SHV-009, REQ-SHV-011; mockup stashes-tab): the page
  draws the tabs, 28 px high, as VS Code draws panel titles: the open one in the foreground colour with a 2 px
  `panelTitle.activeBorder`, the count in the badge colours, no badge for 0. They are an ARIA tab list with one tab stop.
  The title bar icons and keys follow the open tab (`gongjubao.changesTab`). While a filter is on, Stash All
  (Filtered) is in the place of Stash All, with the codicon `git-stash`, as E10 allows one command for each codicon. A stash row has the archive glyph, the
  message, the branch and the age at the right; a file has the mark *staged* or *unversioned* beside its status letter,
  a bordered text in the status colour. While files are selected, a bar below the rows has their number and the primary
  button **Apply Selected Files**. No check box on a file: Changes has none either. In high contrast the open tab has a
  3 px line above the rule, and each selected row a 1 px `contrastBorder` line (a shadow: the outline is the focus ring's).
- **Always Take Incoming** (REQ-CMT-110): a marked row has the `incoming` glyph (an arrow down onto a line, 14 px) before
  the status letter, a folder's in the same column, in the colour of the row's text, so each theme and the selection keep it readable. The tooltip says
  what the mark does, and the row's name says *always takes incoming*. The menu has one entry in one place, which is
  *Always Take Incoming* or *Stop Always Taking Incoming*, as *Show Ignored Files* and *Hide Ignored Files* do.
- **Native-tree action rows** (the Changes view's *Resolve Conflicts — n files* and *Continue …* rows,
  `src/views/changes-action.ts`; the Changes page draws them with the same look): a native tree draws no button, so the row reads as an action through a
  coloured codicon, a label drawn with VS Code's filter-match highlight (`TreeItemLabel.highlights` over the
  whole label), a screen-reader name that says what it does, and no checkbox. This is the pattern for every
  action row in a native tree (D13 A): the highlight is the only emphasis a `TreeItem` label allows, and the
  meaning is also in the icon and the screen-reader name. Its accepted cost: while the tree's own find filter
  is active, the row looks like a match.
- **Welcome**: a document page: wider spacing (32 px gutters), the one place with a large title; it links
  `base.css`, not the Log's `webview.css` (D11 A).
- **Rebase plan** (mockup rebase-plan, I7): one toolbar on top in the order
  of section *Toolbars*: Reset and View Git Commands, the spacer, the status (`5 commits onto main · 1
  edited`), a separator, **Cancel** (new: the same as Escape or closing the tab) and Start Rebasing, the
  primary button, last. A one-line hint below it names both ways to reorder (drag, Alt+Up / Alt+Down). The
  plan is a fixed-layout table of 22 px rows with a column heading row in the heading style of section *Layout
  and spacing*: a 20 px grip column (the grip shows on hover and focus), Action 112 px (a select in the
  `--vscode-dropdown-*` colours, 20 px high), Hash 80 px (editor font, `descriptionForeground`), Subject the
  rest, one line with an ellipsis and the full text as its tooltip. *edited* is floated to the subject
  cell's right end so the ellipsis never hides it. A dropped row is struck through in `disabledForeground`
  (its select is not); an Update Ref row has no select, its action and ref in `descriptionForeground`, the
  ref in the Subject column. The focused row has the focus ring and `list-inactiveSelectionBackground`
  (none in Dark High Contrast, where the ring alone shows it); hover is `list-hoverBackground`. When the toolbar
  does not fit, the buttons keep icon and tooltip and drop their text (D4, superseded by DIF-101 B: icons only); the Action and Hash columns keep
  their width at any page width.

### 11.1 Find in the diff and merge pages

(one widget per page, matches on the change map, Find in Selection), mockup find-widget. It
replaces the find box of REQ-DIF-102 in the two-column diff, the merge view and the three-pane compare, and looks
and behaves like VS Code's own find widget (measures and strings read from VS Code 1.143):

- **Where**: one widget per page, in the column it searches, 4 px under that column's heading and 16 px from its
  right edge, floating over the text (it takes no row, so the columns stay level). Ctrl+F in another column moves
  it there with its query and options. The column is named three ways: by where the widget sits, by the field's
  placeholder and name (*Find in Merged*), and by the widget's name for a screen reader.
- **Parts**, left to right: Toggle Replace (an 18 px strip, editable columns only), the find field (230 px, the
  only part that narrows) holding Match Case, Match Whole Word and Use Regular Expression, the count, Previous,
  Next, Find in Selection, Close; under it, with Replace open, the replace field holding Preserve Case, then Replace and Replace All.
  Colours: `editorWidget.background/foreground/border`, `widget.shadow`, `input.*`, the toggles
  `inputOption.activeBackground/activeBorder/activeForeground`, hover `toolbar.hoverBackground`, matches
  `editor.findMatchHighlightBackground` and the current one `editor.findMatchBackground` (and the theme's
  `findMatchBorder`/`findMatchHighlightBorder`, which high contrast sets).
- **Find in Selection** (Alt+L, a toggle button after Next, `inputOption.active*` when on): turning it on takes
  the column's selection as the range (an empty selection: the caret's line); the range is drawn in
  `editor.findRangeHighlightBackground` (high contrast, where that is empty: a `contrastBorder` edge), stays when the
  caret moves, follows edits, and limits the matches, the count, the change map ticks and Replace All. Ctrl+F with a
  selection over several lines neither seeds the query nor turns it on (VS Code's default,
  `editor.find.autoFindInSelection` *never*); moving the widget to another column turns it off.
- **Change map**: while the widget is open, each match of the searched column is a 2 px tick in
  `editorOverviewRuler.findMatchForeground` over the strip's right 5 px, ringed in the editor background so a change
  mark still shows beside it; the current match spans the strip, 4 px, outlined in `foreground` (size and edge, not
  colour alone). Since (4A) every column that scrolls has its own change map, and it is
  that column's only vertical scrollbar (the part in view is the thumb), so there is no find-only strip: the ticks go
  on the searched column's own map. What each map shows, always in its own column's lines:
  - two-column diff: both columns, the differences between them;
  - merge view, Yours and Local: where that side differs from Merged outside the open conflicts, and that side's
    conflicts in the conflict colour (dimmed once resolved);
  - merge view, Merged: where it differs from either side outside the open conflicts, and every conflict box
    (dimmed once resolved);
  - merge view, Base: what each side changed from Base outside the open conflicts, and every conflict over its base
    lines in the conflict colour (dimmed once resolved), so a conflict keeps its colour when Base takes Merged's
    place; two overlapping change marks do not read as a conflict;
  - three-pane view, every pane: every change of the file, carried into that pane's lines through the alignment.

  The strips are equally wide in every column (the native bar's thickness) and stay `aria-hidden`.
- **History**: per workspace, like VS Code's `editor.find.history` default (*workspace*, read from 1.143), find and
  replace kept apart.
- **Count**: `2 of 8`; `8 results` before a match is chosen (not VS Code's `? of 8`); `No results` in
  `errorForeground`, with Previous and Next off at 70 % (section 8.1). An invalid regular expression: the field's
  border in `inputValidation.errorBorder` and the engine's message under it.
- **Replace only where the text can change**: the working tree's column of the diff and Merged in the merge view.
  In a read-only column Toggle Replace is **hidden**, not shown off: VS Code 1.143 hides it in a read-only editor
  (`.find-widget .button.toggle.disabled { display: none }`), replace has nothing to act on there, and the field
  keeps its place. Ctrl+H in a read-only column opens find and says once *Replace is off: Theirs is read-only.*
  Replace All is one undo step; in Merged it leaves the matches inside an open conflict (which cannot be typed
  into) and says how many.
- **Keys and history**: the mockup's key table: Enter/Shift+Enter and F3/Shift+F3 next/previous, Alt+C/W/R the
  three options, Alt+P Preserve Case, Ctrl+Shift+1 and Ctrl+Alt+Enter replace one/all, Escape closes and gives the
  focus back to the text; Up/Down (and Alt+Up/Alt+Down, VS Code's) step through the field's own history, find and
  replace kept apart. These keys belong to the widget, like a field's, and are not contributed commands (the
  exception to section 10's *Keys* rule); Ctrl+F stays the page's.
- **Accessibility**: `role="search"` named after the column; toggles are buttons with `aria-pressed` and the key in
  the name; the count is `aria-live="polite"` and reads *2 of 8 found for 'token'* (VS Code's words); an invalid
  pattern sets `aria-invalid` and describes the field with its message; Tab walks the widget in visual order and
  leaves it at either end (not a trap). No slide-in animation.

### 11.2 Branch list (proposed)

Mockup branch-list: both
placements drawn, sections Local / origin / Remote, a click replaces the Log's branch filter (3).
**Decided:** placement B; three selected open the three-pane compare; *Diff to local* on an
origin row is Show Diff with Working Tree, so *Compare with Local X* is not offered; Remote by `ls-remote` on
open and on Refresh. Built as REQ-BRN-080…083 (WP-5.90); the title bar, the detached HEAD row, *gone* as a
FileDecoration and the selection-wide commands as REQ-BRN-084…086 (WP-5.92). Delete on several selected is
not offered yet.

- **Placement**, two drawn, one to be picked: (A) the Repositories row becomes collapsible (closed by default)
  with the three sections under it; (B) a native **Branches** view below Repositories for the selected
  repository, its name as the view description, one heading per repository when none or several are selected
  (as Worktrees in a multi-root window). Title bar of (B): Fetch, Collapse All, Search Branches; the rest under `…`.
- **Sections**: *Local*; *origin*, the remote-tracking refs of the last fetch, one section per remote named after
  it, its description `fetched 12 min ago · 5`; *Remote*, what the server has now (`git ls-remote --heads`), closed
  and not asked until opened. Names with a slash fold by prefix under a `folder` row (REQ-BRN-004's rule).
- **Rows** use the Repositories row's words: label the short name, description `↓incoming ↑outgoing → upstream`
  or `no upstream`. HEAD: `check` icon, highlighted label, first in Local; detached HEAD a `git-commit` row with the
  short hash. Upstream gone: label and a *gone* decoration in `list.warningForeground` (a FileDecoration), the
  tooltip saying what happened. Checked out in another worktree: its folder name first in the description and a
  `folder-opened` decoration; Checkout is off, Open Worktree on. origin rows `cloud`, Remote rows `globe`.
- **The Remote section is a network call** and says so: opening it (click, or Right on the row) asks the server
  once, with the view's progress bar and an *Asking origin…* row; Refresh on the section row asks again; nothing
  polls. Each server branch is compared with the fetch: *same as fetched*, *moved* (its hash, modified colour),
  *not fetched* (untracked colour), *deleted* (only the remote-tracking ref is left). A failure is one row in the
  error colour with git's first line and Retry; offline keeps the last listing, dimmed, with its time.
- **Selection drives the Log**: click or Enter replaces the Log's branch filter with that branch; a multi-selection
  sets it to exactly the selected branches (REQ-LOG-118's several values). A Remote row never fetched sets nothing.
- **Context menus** reuse the branches popup's and the ref chips' commands, grouped switch, sync, apply, compare,
  edit; they act on the selection when the clicked row is in it. New: Copy Branch Name(s), Fetch This Branch,
  Fetch and Checkout, Compare X with Y from two selected rows, Compare Three Branches, Compare with Local X, and the
  Remote listing. Keys: `Ctrl+C` copies the names, `F2` renames a local branch, `Shift+F10` opens the menu.
- **Screen reader**: each row's `accessibilityInformation.label` says in words what its icon and colour show
  (*checked out here*, *2 incoming, 1 outgoing*, *upstream gone*, *checked out in worktree wtpath1*, *never
  fetched*); the Remote listing's start and result are announced once.

### 11.3 Settings page

Built as WP-5.88 and WP-5.89 (REQ-SET-042, REQ-SET-043). Not built from what follows: the gear menu, the folder
picker, Down/Up between rows, `#key#` as links, Edit Item in a list, opening settings.json *at the key*, and no banner
on demand (the banner holds *Open this page after updates*, so it stays); see the follow-up row. *Open Welcome* is
gone: *Open Settings* replaced it. The groups are by area (REQ-SET-013), twelve, not the two below.

Mockup settings-page: options A and
C, our own page listing every GongJuBao setting, shown on every install, update and re-enable.

- **It grows out of the welcome page, not beside it.** The welcome page (`src/views/first-run.ts`, REQ-SET-020/041)
  already opens on first install, a minor update and a re-enable, already writes settings with a checked message,
  and already holds Shortcuts; a second page on the same triggers would open two tabs. The panel becomes
  **GongJuBao Settings** (command *GongJuBao: Open Settings*; *Open Welcome* stays as a second title for it):
  a banner only when a trigger opened it, then *Start here* (the welcome settings, each also in its own
  group), *Shortcuts* as today, then every `contributes.configuration` entry, generated from `package.json` so a
  new setting appears without a page change.
- **Layout**: VS Code's Settings editor, so nothing is new to learn. A search bar with *Modified* and *New*
  toggles; storage tabs *User* | *Remote [name]* (only in a remote window) | *Workspace*; Open Settings (JSON)
  (`json`) and Open in VS Code's Settings (`go-to-file`). A table of contents (`nav`) at the left, folded away
  below 600 px. Groups are package.json's own, in its order: *GongJuBao* (24), *GongJuBao: Advanced* (55).
  Each row: title `Area: Name` as VS Code derives it from the key, the scope as a word, the source line,
  the description (markdown, `#key#` links go to that row), the control, the modified bar
  (`settings.modifiedItemIndicator`) and a gear menu (Reset Setting, Copy Setting ID, Copy Setting as JSON, Open in
  VS Code's Settings, Edit in settings.json).
- **Controls**, by the schema type; everything except an object is edited in place, saved at once to the tab shown:

  | Type | Control | Example |
  |---|---|---|
  | boolean | checkbox, the description as its label | `warnAboutCrlf` |
  | string with `enum` | dropdown; the chosen value's `enumDescriptions` beside it | `diff.viewer`, `reviewMode` |
  | number | number field, checked against `minimum`/`maximum`, a refused value not saved and said why | `log.initialPageSize` |
  | number or null | number field and a *Never (null)* checkbox | `warnAboutLargeFilesMb` |
  | string, string or null | text field; empty or unset shows the default as placeholder | `log.issuePattern`, `git.path` |
  | array of strings | VS Code's list widget: one row per item, Edit and Remove on hover, Add Item | `protectedBranches`, `repositories.exclude` |
  | array of an enum | one checkbox per value | `log.hiddenColumns` |
  | array of objects, object | not in place: *Edit in settings.json* (that tab's file, at the key) and a one-line summary | `externalTools.diff`, `externalTools.merge` |

  No setting today is a plain `object`; the rule covers one added later.
- **Scope and where a value lives.** Chips: *This machine* (`machine`), *Per folder* (`resource`); `window` has
  none. The source line says what applies and from where, from `inspect()`: *Default*, *Modified in User*,
  *Effective here: off, from Workspace (.vscode/settings.json), which overrides User*, *also set in Folder: api*.
  On the User tab of a remote or WSL window a machine setting is shown, off, with a note: it is read from and saved
  to that remote's settings, set on the Remote tab, with a link there (`reviewMode`). The Remote tab names
  its file. In a multi-root workspace a `resource` row on the Workspace tab gets a folder picker, as VS Code's.
  Unverified: whether `inspect()` in a remote extension host tells Remote apart from local User, and that
  `ConfigurationTarget.Global` writes a machine setting to the remote's file; the implementation checks both in a
  WSL window before relying on them (the welcome page writes `reviewMode` as Global today).
- **Search** matches title, ID and description; the count is shown and announced; groups say *n of m*; no match
  links to VS Code's Settings with the query. *Modified* shows rows set on the current tab; *New* rows new in this
  version.
- **Why it opened**: first install, the welcome banner (tagline, how saving works, the command). Update, *Updated
  0.11.10 → 0.12.0*, how many settings are new and which defaults changed, *Show Only What's New*; rows get *New in
  0.12* and *Default changed: 500 → 1000* (only where the user has not set it). The marks come from the setting
  IDs and defaults recorded at the last activation (global state), not from a hand-kept list, and stay until the
  next update. Re-enable: one slim line, no marks. On demand: no banner.
- **Keyboard**: `Ctrl+F` the search, `Escape` clears it, Down/Up row to row, Enter into a row's control, Left/Right
  across the storage tabs, `Shift+F10` the gear menu; one Tab stop per row. **Screen reader**: `h2` groups, `h3`
  titles, `nav`, `search` and `tablist` landmarks; each control named by its title and described by description,
  scope and source; a machine row off on User is `aria-disabled` but focusable; *saved to …* and the search count
  in a polite live region, a refused value `role="alert"`. The mockup's two tables hold the full list.
- **Open**: whether it may be stopped from opening on its own, and whether a patch or pre-release update opens it
  (REQ-SET-041 opens only on a stable minor or major); not decided here.

### 11.4 Compact log graph (proposed)

Mockup log-compact: condense the Log's graph
on a busy repository, a toggle, compact on by default, at least three methods drawn. The mockup computes every panel
from one generated history laid out by a copy of `layout()` (`src/core/log/layout.ts`): 26 rows with 37 lanes open,
532 px of graph today against the 460 px the column gets beside the text's 260 px floor (REQ-LOG-114).

- **Four methods drawn**, the same slice and the same selected commit in each: (A) a parent link longer than N rows
  keeps its first and last segment, each ending in an arrow, and each row packs its remaining lanes left
  (the reference implementation's long edges): 6 lanes at most at N = 6; (B) a lane cap K = 8 with every further lane in one hatched
  band: 158 px; (C) emphasis at a 5 px pitch, HEAD's and the selection's first-parent chains in colour, the rest
  grey hairlines: 199 px, growing with the lanes; (D) only HEAD's first-parent chain gets rows, each merge folded
  with a *n commits* chip that opens in place: 2 lanes, a new git query, unmerged branches gone.
- **Recommended: A.** It removes the cause (idle waiting lines), keeps every commit's row and its lane colour, and
  extends what exists: `markLongEdges` (`src/core/log/order.ts`) already stubs links to parents off the page. Its cost:
  a long line is jumped (click an arrow, or Go To Parent / Child Commit on `Right` / `Left`), not followed, and a
  lane's column shifts when a collapsed line beside it starts or ends; the colour carries the identity.
- **The toggle**: a text toggle *Compact* after Match Case, past a separator, the same button as Regex and Match Case
  (the check while pressed), pressed by default; setting `gongjubao.log.compactGraph` (default `true`),
  palette command *Log: Toggle Compact Graph*; *Compact graph on/off* announced once. Off is today's graph;
  `log.longEdges` keeps its meaning there.
- **Decided**: 1 A, 2 A, 3 B (N = 6) with *the current branch does not collapse*,
  4 B, 5 A (Collapse Linear Branches stays its own toggle); a mockup of the current-branch rule before deciding.
- **The current branch, drawn** (mockup section A, with the current branch never collapsed,
  shots `log-compact-current-*.png`): the current branch is **HEAD's first-parent chain** (`git log --first-parent
  HEAD`), not everything reachable from HEAD. Its links are never collapsed, its lane is **pinned to column 0** in
  every row and drawn 2.5 px, the other lanes pack to its right. On the slice: 6 lanes, 98 px, as plain A; main's
  column changes 0 times (plain A: 2; kept but not pinned: 6). Nothing crosses the kept line: merges and forks join
  it from the right. Keeping every link reachable from HEAD instead needs 31 lanes, 448 px (today 37, 532 px), so it
  is drawn as not chosen. A checkout moves column 0 to the new branch's chain on the reload it already causes (7
  lanes, 112 px for the selected commit's branch); main then collapses like any side branch. Lane numbers do not
  change and no git query is added; proposed: the selected row and the top row stay put, as for a reload.
- **Open**: whether the first-parent chain (drawn) or the whole branch is kept.

### 11.5 Unselecting branches and worktrees (proposed)

Mockup branch-unselect: a second
click unselects a branch or worktree, and the selection needs a visible mark. Today a selection in Branches sets the
Log's branch filter (REQ-BRN-082) and in Worktrees scopes the window (REQ-LOG-106); the selected row is VS Code's
selection colour, the same as focus and faint once the view loses focus; a second click does nothing; `Escape`
empties the selection (`list.clear`) but an empty Branches selection keeps the filter (`logFilterFor([])` is `null`).

- **Three approaches drawn**, each in both views with the Log: (A) a native checkbox per row whose ticks are the
  filter, selection back to being only focus (changes *a click filters* of section 11.2; `Space` is the tree's
  `list.toggleExpand`, so ticking by key needs a keybinding of ours); (B) selection keeps driving the Log, a second
  click or `Escape` clears it and the filter, and a marker that follows the filter: a filled funnel `ThemeIcon` in
  `charts.blue`, the label in that colour (`FileDecoration`), *Clear Branch Filter* in the title bar, the count in
  the view description; (C) both views as webview pages drawing their own selection (a 3 px bar, a tint, a 4 px
  indent; focus only the ring), at the cost of a rebuild like the Changes page's.
- **Recommended: B.** Native throughout, a click means what it means today, and the marker shows what filters
  whatever has focus, from the filter itself, so the Log's chip and the views agree. A border or indent, as the
  owner suggested, is only possible in C: a native `TreeItem` has no background, border or indent
  (`@types/vscode` 1.138).
- **To probe before building B** (inferred, not run): that `TreeItem.command` runs on a click on the row already
  selected, where `onDidChangeSelection` stays silent; that `list.clear` run after focusing the view empties its
  selection (`TreeView.selection` is read-only); whether arrow keys move these views' selection. Verified in VS Code
  1.145.2's workbench bundle: `Escape` `list.clear`, `Enter` `list.select`, `Space` `list.toggleExpand`,
  `Ctrl+Shift+Enter` `list.toggleSelection`, Ctrl+click toggles one row.
- **Open**: which approach; whether the scoped worktree is also named in the Log's header.

### 11.6 Compare with Branch or Tag as a file tree (decided)

Mockup compare-ref: Explorer,
Git, Compare with Branch or Tag… opens, in the Commit side bar, a separate tree of the files that differ between the
ref and the working tree, each opening the side-by-side diff. Before it (`src/diff/comparisons.ts` at dde0c476): from a
file the command opened one diff; from a ref (Compare with Current, Compare with Remote, the Log) the files went to
the **Compared** section at the top of the Changes view (REQ-DIF-042), one comparison at a time and computed once.

Decided:

- **Its own Compare view** (option B): `gongjubao.compare`, under Changes in the Commit container, always there
  (`initialSize` 1) and reading *No comparisons* while none is open. It was first shown only while a comparison was
  open (`when: gongjubao.comparing`), but VS Code shares a container out evenly when such a view goes: the Message
  view (REQ-CMT-084) went from 120 to 249 px after the first comparison closed. A view that starts collapsed gives
  its share to Message too (281 px before any comparison), so the view is expanded (*always there*; not the mockup's option A, the Compared section). The title bar's actions keep
  `gongjubao.comparing`. Comparisons from a ref move into it too, so the
  Changes view's Compared section goes.
- **A webview tree**, drawn by the Changes page's rules, not a native `TreeView`: 22 px rows, the native
  tree's indents and indent guides, a file's name in its status colour, the status letter at the right (M A D R;
  R with the old name as description, D struck through and opening ref ↔ empty), the ARIA tree roles, and the
  Changes page's keys (Up/Down, Left/Right, Home/End, Enter opens, typing jumps). No checkboxes.
- **Stacked comparisons**: one root row per comparison, newest on top (`main ↔ Working Tree`, the folder and count
  as description), each with Change Ref… and Close; running the same ref and folder again focuses the existing
  root. When the last one closes the view reads *No comparisons*.
- **The view's own tree/list toggle** in its title bar, with Collapse All and Close All; not
  `log.groupChangedFiles` and not the Changes view's toggle.
- **Untracked files are left out**: the list is `git diff --name-status -M <ref> -- [<folder>]`.
- **A single file opens its diff directly**, as before, with no root. A folder narrows the root to it
  (*Widen to Repository* in the root's menu drops it).
- **Live**: a root is recomputed on the same refresh as the Changes view, so it follows edits.
- **Nothing differing is a live root, not a message.** A folder or the whole repository asked for always gets a
  root, even when nothing differs: it reads *nothing differs* as its description (after the folder, if any), has no
  twistie, and fills as soon as an edit makes a file differ. Only a comparison from a ref (Compare with Current,
  Compare with Remote, the Log) still answers *Nothing differs between these versions.* with no root, and one file
  from a ref opens its diff (REQ-DIF-042's rules); the mockup's *Empty* row is superseded.
- **Compare with Worktree…** sits directly after Compare with Branch or Tag… in the editor's and the Explorer's *Git*
  submenus and on the Changes view's rows (the palette sorts by name). Its quick pick lists the other worktrees as the
  Worktrees view names them (folder name; branch, or short hash and *detached*; the full path as detail). **On a file**
  it opens the side-by-side diff directly, titled `name (<folder> ↔ Local)`: that worktree's file on disk left and
  read-only, this one right. **On a folder, a Changes section or the repository** it opens a root like any other,
  `<folder> ↔ Local` with the folder and count as description, the same icon, rows, letters and colours, live on the
  same refresh. It differs from a ref's root in three ways: there is no ref, so its menu has Close and Widen to
  Repository but no Change Ref…; both sides are working trees, so **untracked files are listed** (ignored ones are
  not) and contents decide (A only here, D only there, M different; no renames); and a side a file is not on opens as
  an empty read-only document. A side over 20 000 files opens no root and says so: the user narrows to a folder.

The mockup's option B is drawn with native rows and names native keys; where it differs, this section holds.

### 11.7 When a block's box meets the previous block's line box (decided)

Mockup stage-clash.
Option A (stage-lines) puts a block's box one row above its first line, in the line boxes' column (`right: 4px`).
When that row is one of the previous block's unit rows, the two boxes stack exactly (`drawBoxes`,
`src/webview/side-by-side.ts`; both measured at 59.2–75.2 px in tier 3), and a click meant for the line ticks the next
block. It happens when the previous block ends with a removed line (2 → 1 then 1 → 1), removes two or more
beyond what it adds (the next box lands on a middle removed line), or adds one more than it removes before a
removal-only block (the mirror, on an added line).

- **Three options drawn**, each only in the clash and decided from the rows alone (any of the previous block's unit
  rows, hovered or not), so nothing moves when the pointer arrives; option A holds everywhere else: (W) *beside*:
  the block's box on its own first row at `right: 24px`; (K) the block's box stays on its row at the band's
  left edge (`left: 4px`); (L) the previous block's line box on that row moves to the band's left edge.
- **Recommended: L.** Every block box stays where option A puts it, so the column of block boxes reads the same
  down the whole diff; the moved box is a line box, seen only in line mode or under the pointer; the two are 16 px
  apart; for a removed line it sits beside the HEAD line it stands for. Its one oddity: in the mirror an added
  line's box sits on the left.
- **Not drawn:** one box carrying both states (one checkbox cannot have two names or states); a thin separator
  (the boxes would still stack).
- **Decided: L.** When a block's box row is any of the previous block's unit rows, that
  row's line box is drawn at the band's left edge (`left: 4px`), whether it shows or not; every block box stays where
  option A puts it, and nothing moves under the pointer (`drawBoxes`, `src/webview/side-by-side.ts`; E2E-DIF-103's cases).
- **Decided: the → row.** When the previous block only removes, its removed line's row is also the row
  of its → (*Revert this block*, `left: 0`, 18 px), so L's box at `left: 4px` covers the → (only
  in line mode or under the pointer). There the line box goes between the → and the block boxes' column, at
  `left: 19px` (19–35 px of the 56 px band): 1 px clear of the → (0–18) and of the block boxes (36–52). Everywhere
  else L stays at `left: 4px`. Its pending dot (2 px past the box's top right) reaches 37 px, into the block box's
  rounded corner, which is accepted. Drawn in stage-clash, last section.
  `left: 19px` holds on that row (`drawBoxes`, `src/webview/side-by-side.ts`; E2E-DIF-103's → row case).

### 11.8 Conflicting files, Drop Commit and Modify Commit (decided)

Decided: 1 A, 2 A, 3 A, 4 A, 5 A, 6 B, 7 (the existing
Drop Commits stays); mockups conflict-list (points 3 and 4) and
modify-commit (points 5 and 6). After a cherry-pick that
stopped on conflicts: the merge window did not save and its top-right menu drew off-screen (points 1 and 2, bugs); a switch to VS Code's merge editor; a list of the conflicting files with open, Accept Theirs and
Accept Ours; Drop Commit; Modify Commit.

**Today** (read at 4c2b8961):

- **Conflicts.** The Changes view's first row is *Resolve Conflicts* (REQ-CNF-032), which walks the merge view
  through the files (REQ-CNF-033) and becomes *Continue …*, which since D1 B runs by itself (REQ-CNF-050). The
  conflicted files are rows of **Unstaged** (`side: 'unstaged'`, `src/core/changes/from-status.ts`), in the conflict
  colour with `!`, among ordinary changes. **Accept Yours**, **Accept Theirs** and **Open in Merge View** exist
  (REQ-CNF-003), but only in the row's right-click menu (`webview/context`, group `conflict`); the conflict type
  (REQ-CNF-002) shows only in the *Resolve Conflicts…* quick pick. **Abort** is reached only through the status bar
  item (`gongjubao.showOperationActions`) and the palette.
- **The switch to VS Code's merge editor exists** (REQ-DIF-104): `$(arrow-swap)` in the
  merge tab's title bar. It is hidden unless the built-in Git extension is on (`config.git.enabled && !git.missing`),
  since that editor is opened through `git.openMergeEditor` (REQ-ARC-012 rules out `_open.mergeEditor`).
- **Drop Commits exists** in the Log's Rewrite group (REQ-RWR-001…004): one commit or an unbroken run, the
  confirmation, `rebase --onto <oldest>^ <newest>`, the recovery point, the one guard (REQ-RWR-060). A replay that
  conflicts says *Drop Commits stopped: …* and leaves git's rebase stopped; nothing in the views says it is a drop.
- **There is no Modify Commit.** The nearest is *Interactively Rebase from Here…* with *Edit*: git stops with the
  commit as HEAD and nothing staged.

**What was found about the bugs** (read in the code, not reproduced):

- **Point 2, the off-screen menu, is not the menu dismissal bug but the same function.** The merge page's two toolbar
  menus, *More Actions* (`…` after the file name) and *More save options* (the caret right of *Save and Stage*,
  the toolbar's last button, at the top right) are drawn by `openMenu` (`src/webview/icons.ts:135`), which sets
  `left` to the button's left edge and `top` to its bottom with no clamping. Opened from the right-most button, the
  menu runs past the page's right edge. The Log's menus already clamp (`placeMenu`, `src/core/log/placement.ts`); the
  fix is to place with it (and dismiss with `dismissesMenu`). `openMenu` also draws `.side-by-side-menu`, not the shared
  `.ij-menu` of section 7.4.
- **Point 1, save.** The caret's menu holds the only *Save* (writes the merged text without staging, REQ-CNF-043); with
  the menu off-screen, the page offered no way to save while a `CONFLICT` box was left, because *Save and Stage* is
  refused then by design (*n conflicts left*). That fits the report, but is inferred. The other refusals on the save
  path to rule out with a cherry-pick in tier 3 (`MergeEditor.write`, `src/conflicts/merge-editor.ts:425`): *was
  resolved or changed since the merge view opened* (the file's hash or its unmerged index entries differ from those at
  open), an untrusted workspace, and the review page of `git add` (review mode) cancelled.

**Decided:**

- **Conflicts: a section at the top of the Changes view.** While git reports unmerged
  paths, a **Conflicts (n)** section sits above Staged and the conflicted files move there from Unstaged. A row shows
  the conflict type as its description (REQ-CNF-002's words) and on hover and keyboard focus three row actions: *Open
  in Merge View*, *Accept Yours*, *Accept Theirs*; a delete/modify conflict shows *Keep Modified* and *Keep Deleted*
  instead. The Accept tooltips name the ref and commit (REQ-CNF-004, the rebase inversion included), the icons point
  at the side's column in the merge view (`merge.incomingSide`), and both work on a multi-selection. When the last
  file is staged the section goes and the operation continues as today. Option B, a Conflicts editor tab, is drawn
  for comparison and was not chosen.
- **Words.** Not *Accept Ours*: the product says **Yours** (D1 A, REQ-CNF-004), and keeps it.
- **Staging a file that still has conflict blocks asks first** (REQ-CNF-036). Stage, or
  ticking the box, on a conflicted file whose text still holds a block (`parseConflicts`, the merge view's own test)
  opens VS Code's warning modal: *README.md still has 2 conflicts. Stage it anyway?* (*1 conflict* for one block); for
  several, *3 files still have conflicts: a.ts, b.ts and c.ts. Stage them anyway?* The buttons are *Stage Anyway*
  and *Open in Merge View* (the command's own title, §3.1), which opens the first such file in the merge view and stages nothing; VS Code adds Cancel. A conflicted
  file without blocks, and every other file, stages without asking, as before.
- **An operation header** above the sections while anything is in progress: what it is in REQ-CNF-030's words, its
  commit and subject, git's progress for a rebase (*2 of 5*), and **Abort**, which runs the existing abort with its
  confirmation and kept copies. Skip stays in the status bar's actions only. Drop and Modify use it too.
- **The merge editor switch**: shown always; with the built-in Git extension off, a click says why and offers the
  `git.enabled` setting; also *Open in VS Code's Merge Editor* in the conflict row's right-click menu.
- **Drop Commits:** the existing command and title (7); new are the operation header and the Conflicts section
  when its replay conflicts (*Dropping d7184cd … Replay stopped at 93574970 (1 of 2)*), and the pushed-commit warning
  below.
- **Modify Commit…** in the Rewrite group after *Edit Commit Message…*. It runs `git rebase -i <commit>^` with the
  first todo line `edit` (REQ-RWR-047's helper) and then `git reset --soft HEAD^`: HEAD is the parent, every change of
  the commit is staged, the working tree is unchanged. Checked in a scratch repository (git 2.56): after the soft
  reset `git status` lists the commit's files as staged; `rebase --continue` alone then refuses (*You have uncommitted
  changes*), so Amend is `git commit` (the message view's text, the commit's author and date) followed by
  `git rebase --continue`, which replayed the later commits; `rebase --abort`, before Amend or during a conflicted
  replay, returned the branch to its original tip. GongJuBao marks the rebase as a Modify so the views know.
  - *Changes:* the header *Modifying d7184cd · subject*, *2 later commits will be replayed onto it*, Abort; the
    commit's files in Staged.
  - *Commit message:* the commit's message, editable; *Amend* ticked and locked; the button reads **Amend** and its
    Commit and Push menu is not offered; the Changes title bar's *Amend Last Commit* is hidden. A commit made
    elsewhere meanwhile (HEAD no longer the parent) makes Amend refuse and say so.
  - *Log:* no *modifying* mark and no dimming; the Changes header says it.
  - *Replay conflicts:* the header turns to *Replay stopped at <hash> (1 of 2): <subject>* over the Conflicts section;
    staging the last file continues by itself; Abort undoes the whole Modify, the amend included (one rebase).
  - *Unstaged changes at Amend*: a modal names them and offers *Amend and Keep Them for Later*: they are
    set aside as a stash and put back on the new tip when the replay ends, as *Stash and Continue* does (REQ-CNF-050
    D2 B); if putting them back conflicts, the stash stays and the message says so.
  - *Nothing staged at Amend*: *Nothing is staged. Drop d7184cd instead?* with *Drop Commit* and
    *Cancel*; Drop Commit commits nothing and continues the replay without the commit (`git rebase --continue` on the
    parent).
  - *Done:* *Modified d7184cd and replayed 2 later commits.* with Undo (REQ-RWR-011's recovery point).
  - *HEAD itself:* the same flow with nothing to replay.
- **Refusals** come from the one guard (REQ-RWR-060): Modify joins `REWRITE_ACTIONS` with Drop's flags plus
  `refusesMerges`. During an operation, a dirty tree (Stash offered; not with `rebase.autoStash`), a protected branch,
  off the current branch, a merge among the later commits, a merge commit, the root commit (Modify has no parent to go
  back to; new sentence), a detached HEAD (Modify only; Drop has its own confirmation there). The wording of each is
  in the mockup. A pushed commit is no longer a refusal for these two (below).
- **Pushed commits: allowed after a warning, for Modify and Drop only.**
  - *The guard.* Today `mayRewrite` refuses every rewrite whose commit is on the upstream (`alreadyPushed`,
    `src/core/rewrite/guard.ts:151`; `isPushed` is `merge-base --is-ancestor <hash> @{upstream}`). The rule stays in
    the one guard and stays a refusal for every other rewrite (Undo Commit, Edit Commit Message, Fixup, Squash Into,
    Squash Commits, Interactively Rebase, Reset, Extract and Drop Selected Changes): a new flag on the action,
    `warnsWhenPushed`, set only on `drop` and the new `modify`, turns that one rule into an allowed verdict that
    carries a warning. The rules before it still win: a protected branch refuses outright (`branchIsProtected` is
    checked first), so a warning is only ever shown where a force push is allowed (`forcePushAllowed` reads the same
    patterns).
  - *The menu.* Modify Commit… and Drop Commits stay enabled on a pushed commit, with no tooltip of their own (the
    menu does not check `pushed`; owner, 10 B): the warning below says it when clicked.
  - *The warning*, VS Code's modal, before anything runs (for Drop it replaces the confirmation of REQ-RWR-004 and is
    shown even when `confirmDropCommits` is off): *d7184cd is already on origin/main. Modifying it rewrites it and the
    2 commits after it; publishing the result needs a force push to origin/main, which overwrites what the remote has
    and breaks anyone who has already pulled it.* Buttons *Modify Anyway* / *Cancel* (*Drop Anyway* for Drop, whose
    sentence reads *Dropping it rewrites the 2 commits after it*). The remote branch is the upstream the guard checked
    (`@{upstream}`, e.g. `origin/main`), in the words of the amend warning (`amendWarning`,
    `src/core/commit/amend.ts`).
  - *The later push*, offered on the done notification: *Modified d7184cd and replayed 2 later commits. main and
    origin/main have diverged; publish with a force push.* with **Force Push…**, Undo, Show in Log. Force Push… is the
    existing `gongjubao.forcePush` (`src/sync/push.ts`, read at 4c2b8961): refused on a protected branch
    (REQ-SYN-033), then the push review (remote and target ref), then the modal of REQ-SYN-035, *You're going to force
    push main to origin. It may overwrite commits at the remote. This uses --force-with-lease --force-if-includes,
    which refuses if the remote has commits this branch does not include.*, with the commits it would drop from the
    remote as detail and the button *Force Push*. It sends `git push --force-with-lease --force-if-includes`
    (`--force-with-lease` alone when `gongjubao.useSafeForcePush` is off; never a bare `--force`). Nothing pushes by
    itself.
  - *A plain Push of the rewritten branch afterwards* (REQ-RWR-064): rejected while the upstream is still at the
    rewritten commits, it offers only *Force push anyway*, not *Update and Retry* (REQ-SYN-036, `rejectionChoices`):
    measured on git 2.56, a merge pull brings the old commits back and a rebase pull leaves the remote's history in
    place of the rewrite. Only a Modify or Drop gets this; an amend, a reset or a command-line rebase of a pushed
    commit keeps *Update and Retry*.
  - *Push on a branch that is not checked out* (Log local-branch chip, Branches local row, branches popup): pushes
    that branch with its own upstream. The review's title names it, *Push {branch} — {repo}*, as every push review
    does. A rejection offers no *Update and Retry*, because Update pulls into the checked-out branch. Its text says
    *"{remote} has commits {branch} does not. Check out {branch} and update it, then push again[, or force push
    it]."*, the last clause only when *Force push anyway* is offered.
- **Saving and resuming partial work.**
  - *The button.* While a `CONFLICT` box is left, **Save** (`save` icon, secondary, tooltip *Write the merged file
    without staging it, each open CONFLICT as markers, to go on later*) sits between Cancel and Save and Stage, so
    the toolbar ends *Cancel · Save · Save and Stage ▾*; it is hidden once none is left, when Save and Stage is the
    way out and the caret's *Save* stays for writing without staging.
  - *Two glyphs (designer).* Save keeps `save`; Save and Stage takes `save-stage`, the floppy with Stage's
    `+` (action table). With the same `save` on both, the two were told apart only by the primary fill, and in
    Default High Contrast, where that fill is the page colour, not at all (screenshot
    hc): principle 2, one icon per action.
  - *Save keeps the tab open (designer).* Save writes and stays, as Save does in every VS Code editor;
    only Save and Stage, which finishes the file, closes the tab or walks on. Closing on Save threw away what the
    file cannot hold (the undo history, the decided conflicts' boxes, see *Reopening*) for nothing, since Cancel
    or the tab's close is one click away and asks nothing after a save. So after a Save the view's state is the
    saved state: Cancel asks *exit without applying* only when something changed since the last Save, and a
    second Save writes over the first without the *was resolved or changed since the merge view opened* refusal.
  - *The file.* Save writes each open conflict as git's markers in place of its base text (`<<<<<<< Yours · main ·
    3f2a91c`, `=======`, `>>>>>>> Theirs · …`, the base after `|||||||` under `diff3`/`zdiff3`), so the file on disk
    says what is open, to the editor's lenses, to git and to the question before staging a file with markers.
  - *Reopening.* A file whose marker blocks are, in order, the view's own conflicts opens without a question, the
    decided ones decided and the open ones as boxes again. Anything else not what git wrote asks as before
    (*… was edited after git wrote the conflict*). A decided conflict comes back as plain merged text, without
    its box, band arrows or conflict mark in the change map: the file is the only record (no sidecar under
    `.git`), and it keeps the outcome of a decision, not the decision. Accepted (designer): what is left to
    do, the open conflicts, is complete and counted; a decided one is edited like any merged line, or taken
    again from its side by copying. It is a reason Save keeps the tab open.

### 11.9 History tabs

The History view's *Following:* tabs are drawn as the Log's filter boxes, one line, cut
with an ellipsis on the left, the full path on hover. Checked with
shots in Default Dark Modern, Light Modern, High Contrast and High Contrast Light
(hc, hc light,
hc narrow; the builder's dark and light are beside them).

- **One chip.** Every tab, following and pinned, is a `.filter-chip`: section *Buttons*' secondary kind, defined
  once in `base.css` with the Log toolbar's buttons, so the Log's filters and the History's tabs cannot drift.
  The following tab reads *Following: path*, a pinned tab its path or `path:start-end`, its ✕ inside the chip
  after the path. The whole chip selects the tab, its padding included; only the ✕ closes.
- **One line.** The row never wraps. A path too long for its chip is cut at its **start** (`direction: rtl` on
  the path, the text in a `bdi`), so the file name and a range stay, as the merge headings' detail gives way in
  section 11; the tab's tooltip and accessible name are the full text. *Following:* never shrinks and keeps
  its space before the path at every width (`white-space: pre` on the prefix, so the text and the accessible name
  stay `Following: path`).
- **Too many for the line.** Every chip gives way, its path first, the active chip last: the inactive chips
  shrink about three times as fast, so the tab being read keeps its file name longest, but never below 4em, a few
  characters and the ✕ (without the floor they kept 0 px of path in a 290 px view); the row clips rather
  than wrap, and a focused chip is scrolled into view. No *+N* chip: at the default cap of three tabs the
  measuring it needs buys nothing a hover does not.
- **The active tab** is section *Buttons*' pressed toggle, not a list selection: `--vscode-inputOption-active*`
  colours and, because in the high contrast themes those fills are the page colour (measured: the active chip
  is indistinguishable in hc and loses its tint in
  hc light), a shape: the icon toggle's 2 px bar,
  `box-shadow: inset 0 -2px 0` in `--vscode-focusBorder`, in high contrast in `--vscode-inputOption-activeBorder`
  falling back to `--vscode-contrastBorder`. The bar takes no width, which the check icon of a text toggle would
  take from the path. `aria-pressed="true"` stays on the tab's button. In Light Modern the list selection fill
  was the chip's own grey; the pressed colours read at once (light).
- **Keyboard.** Each chip is two Tab stops in reading order, the tab then its ✕ (as the Log's chips are each one
  stop; a roving row is a follow-up for every chip row, section 10). The focus ring is section 10's, on the
  chip's edge for the tab and on the ✕ alone for the ✕ (today the tab's ring sits around its text inside the
  padding: dark, hc).

### 11.10 Log ref chips and columns

A ref chip stays in its column, two lines at most, then *…*. On hover
the whole name shows over the other cells, not as a tooltip. Every hash is at the same x, the lock after it. Checked
with shots in Default Dark Modern, Light Modern and High
Contrast Light, at 420 px, 340 px and wide, at zoom level 1.25 and with host verdicts
(shots). Decided: **1B, 2B,
3A**, and for the row height D: the chips keep two 10 px lines in the 22 px
row.

**Changed after the first check:** the strip no longer moves left (1B),
the keyboard no longer opens it (2B), and the host's mark is drawn only while `log.hostVerification` is on. These
are marked *(changed)* below. Re-checked in Default Dark Modern and High Contrast Light, at
420 px and wide, with the references on the left and with `log.hostVerification` on. The hash column, the strip
(1B, 2B, 3A) and the references column hold. The column titles do not: see *Header* below.

- **Columns.** The subject and its inline chips are one cell, `flex: 1 1 0`. Its width does not depend on what
  is in it, so Author, Date and Hash have the same x in every row. Author, Date and Hash cut their text with an
  ellipsis. The full value is in the row's label and in the cell's own tooltip (REQ-LOG-108).
- **Header.** Each column title starts at the same x as its column in the rows, at every width, with the
  references inline or on the left. The header's cells follow the same width rules as the rows' cells
  *(changed: fixed after 6923a528)*. The lane column's width is the header's own padding. A row is padded only by
  the lanes it draws (REQ-LOG-114), so its first cell starts the difference further right, and the text in that
  cell moves back by as much, still right after the lanes. The subject's floor is now at most 40% of the row, not
  half: with the whole lane column counted, half pushed an 8em Hash column out of a 260 px row. E2E-LOG-115
  measures each title against its column at 420 px and wide, inline and on the left, to ±1 px. At 6923a528 *Author*
  was 14 px right of its column with the references inline, and 28 px with the references on the left
  (inline,
  left).
  A scrollbar that takes room narrows the rows, so the header's right padding adds its width (`--ij-scrollbar`,
  the list's width minus its client width, set on every render). The designer re-checked f2a8b21e in Default Dark
  Modern and High Contrast Light, at 420 px and wide, inline and on the left, with 43 rows: every title is within
  0.5 px of its column with the webview's 15 px scrollbar, also on the first frame after a reload, and without a
  scrollbar (scrollbar,
  none,
  left).
- **References on the left** *(changed)*. The references column (REQ-LOG-005) gives way like the other columns:
  180 px at most, `min(6em, 25%)` at least. The subject's column then keeps only the subject's own 6em floor.
- **Hash column.** The hash first, then git's lock, then the host's mark (REQ-LOG-115, REQ-LOG-119), all inside
  the column. 6.5em holds the hash and the lock. With `log.hostVerification` on, the column is **8em**, and only
  then is the host's mark drawn *(changed)*: a verdict kept from before the setting was turned off would not fit
  6.5em. At 6.5em
  the ellipsis took the lock and the host's mark together
  (6.5em,
  8em).
- **Chip text.** `0.9em`, 10 px lines, two lines in the 22 px row. The row height does not change (REQ-PERF-002).
  Chosen over taller rows (D).
  A name breaks after a `/`, then at the space after the glyph. It breaks inside a word only when nothing else
  fits. Past two lines it ends in *…*. The space after the glyph is a normal space, not a no-break space, so a
  short name reads *▶ / main*, not *▶ mai / n*
  (no-break space,
  space).
- **Whole names.** A strip over the cells beside the chips, in the chips' own colours. Its background is the
  editor background with the row's state tint. It is `aria-hidden`, because the row's label has every name. It
  shows:
  - while the pointer is on a chip: that chip. `+N` opens the popup below instead.
  - never on keyboard focus *(changed, 2B)*. The row's label names every ref, also those behind `+N`.

  It starts at the chip and stops at the row's end *(changed, 1B: it no longer moves left over the subject)*. It
  never covers the graph. A name wider than what is left continues on a second line, then ends in *…*. No chip
  and no `+N` has a `title`: not a tooltip. **Ceiling:** a chip near the row's end has little room, so a long
  name there is cut to two short lines. A strip that covers `+N` does not block it: the pointer that gets to the
  place of `+N` opens the popup.
- **Popup of `+N`.** The pointer on `+N` opens a popup with every ref of the commit, the first one included. Each
  ref has its own line, in the order, the colours and with the glyph of the chips. The text has the normal size. A
  long name wraps and is never cut. The surface is the menus' (`.ij-menu`, section 7.4), with 6 px of padding and
  3 px between the names.
  - **Place.** Below `+N`, or above it when there is no room below, and always inside the page. It is at most 480 px
    wide and 320 px high. More names scroll inside. With no room on either side it covers `+N` and is as high as the page.
  - **Opens.** After the pointer was on `+N` for 150 ms. A pointer that only crosses `+N` opens nothing.
  - **Closes.** 500 ms after the pointer left both `+N` and the popup. It closes at once on a click outside, on
    Escape, on a scroll of the Log, and when the commit moves or its refs change. That Escape does not clear the
    selection. The pointer that comes back within the 500 ms keeps it open.
  - **Names.** A name can be selected and copied, without its glyph. The right-click menu and the click are those of
    the chip. The popup stays open below that menu.
  - The keyboard does not open it (2B).
  - Shots at 426 px, dark and light: 2 refs (dark,
    light), 12 refs
    (dark,
    light), a long name
    (dark,
    light).
- **Touch and keyboard.** No hover on touch, and no strip on the keyboard (2B). The details pane does not list
  the commit's own refs today. *Contained → Show* lists every ref that contains the commit. A *Refs* row in the
  details pane is a follow-up. It would serve touch and sighted keyboard users.

### 11.11 Log repository names and the Long Edges toggle

`log.showRootNames` is gone, and the Log shows root names when the workspace has more than
one repository. *Long Edges* becomes a toolbar toggle. Checked in Default Dark Modern and High Contrast Light (the bar colours also in High Contrast), at
300 px, 420 px and 826 px, with 1 and 3 repositories, with the references inline and on the left, and with the
keyboard focus on the toggle (shots).

- **Repository column.** With more than one repository, the repository name is a column of its own, not the start
  of the Subject cell. It is the first column after the lanes, also when the references are on the left. All rows
  and the header have the same width for it: the widest name and its bar, at most 8em, at most 20% of the row. It
  gives way like Author and Date, in proportion, down to the bar and about one character. Its header title is
  *Repository*. A cell is a 3 px bar the row's full height in the repository's colour (the Repositories view's), 5 px,
  then the name in `descriptionForeground`, cut with an ellipsis. A run of consecutive rows from one repository shows
  the name on its first row only, and its bars join into one; the next repository starts with its name and colour.
  While a run's first row is above the top, its name is pinned at the top of the list over the column, and moves up
  with the run's last row. The bar stays at the column's x, under its title. The
  path is in the tooltip. The cell is `aria-hidden`, and the row's label says *in <name>*. With one repository,
  there is no column.
  - **Bar colour (to fix).** `charts.orange` is empty in both high contrast themes, so that repository's bar is
    not drawn there. Every bar has a fallback colour, `var(--vscode-charts-<colour>, var(--vscode-foreground))`
    (hc light,
    hc).
  - **Measured at 34b9624d.** Title, cell and bar share their x in every row and both reference modes. Every name
    shows at least one character, and every subject starts at one x
    (dark, 300 px,
    left, 420 px,
    hc light, 826 px).
  - **Author's share.** The column takes about 15 to 18 px from Author: 28 → 13 px at 300 px, 64 → 46 px at
    420 px, and nothing at 826 px. Accepted: with several repositories, which repository a commit is in matters more
    than a few letters of its author. Author is in the row's label, its tooltip and the details pane.
  - **At 7552354b**, where the name started the Subject cell, the name cell was 8 px at 300 px and 420 px (the bar
    only), and the subjects started at 50, 48 and 132 px
    (bar only,
    ragged).
- **Long Edges toggle (removed).** The toggle, `log.longEdges` and the
  stub marking are gone, and the toolbar has three toggles. As reviewed: after *Compact Graph*, the same kind of toggle. With text from 520 px, the `longEdges`
  icon below 520 px: a lane, and a line that leaves it and runs on to the bottom edge. The keyboard reaches it after
  *Compact Graph*. Its focus ring shows in both themes
  (hc light, 300 px,
  dark, 300 px). At 7552354b the icon read as
  *H*. At 16 px the new icon can still read as a small *h*; that is accepted.
- **Filter chip in a narrow toolbar.** The toolbar stays one row at 300 px with a chip and four toggles. The chip
  shows at least three characters of its text before the ellipsis. A lone ✕, or one letter and the ✕, reads as
  *close*. Below 520 px the toggles have 3 px side padding, the filter field's floor is 28 px, and the chip takes
  the room left first.
  - **To fix.** At 34b9624d the field still grows (to 72 px), and the chip shows *b…*. With the field's
    `flex-grow: 0` below 520 px, the chip shows *by I…* and the toolbar stays one row
    (as built,
    field not growing).
  - At 7552354b the chip showed only the ✕, and a 3em floor on the chip wrapped the toolbar
    (✕ only,
    wraps).

### 11.12 Repository roots in the Changes view (decided)

> **Status: decided**: **B and A**, switched in the view's `…` menu, B the default; **D2**; a root also
> with one repository; *↓ ↑* and the count on the root; the colour bar and the pinned root in both layouts; no root
> for a repository without changes. Then confirmed: B the default; *↓ ↑* on every copy of a root in B; the name in
> the repository colour also in the Repositories view and the repository rows of Branches and Worktrees; the graph's
> lane colours unchanged; the fold kept, the section counts per repository in A and over all in B, and a click on the
> pinned root scrolling to the real root. Mockup: changes-roots.html (open with
> `#dark/b`, `#light/a`, `#hc/b` …).

Every repository that has changes is a **root row**: the repository's name in its colour, then its branch, as
*gongjubao (main)*. File rows no longer show the repository.

**The layout switch.**

- **Setting** `gongjubao.changes.layout`, scope `window`: `"sections"` (B, the default) or `"repositories"` (A).
  `gongjubao.changes.groupByRepository` is removed. No migration: its `true` is B, and B is the default.
- **Menu.** The Changes view's `…` menu, group `1_toggles`, after *View as List* / *View as Tree*: in B
  **Show Repositories First**, in A **Show Sections First**. One title shows at a time, as the other two toggles,
  on the setting's value (`config.gongjubao.changes.layout`). The command writes the setting in the workspace settings when
  they have a value for it, else in the user settings. The view keeps its selection
  and the fold state of each root.
- **B, sections first (default).** Level 0: the sections (Conflicts, Staged, Unstaged, Unversioned Files,
  Ignored Files). Level 1: one root for each repository with changes in that section. Then the folders and files,
  as today. A repository shows once in each section it has changes in. Staged keeps one band across all its rows,
  and the line under it (REQ-CMT-091).
- **A, repositories first.** Level 0: one root for each repository with changes. Level 1: that repository's
  sections. Then its folders and files. The Staged band and its line are drawn in each repository.
- **Order of roots:** the Repositories view's order (by label), in both layouts.
- **One repository:** the root row is there too, in both layouts, so the branch is always on screen.
- **No changes:** a repository without changes has no root. With no changes at all, the empty page is today's.
- **Operation header** (REQ-CNF-035): in A, the first row under its repository's root, at level 1. In B, above the
  sections as today, one for each repository in an operation; with more than one repository it starts with the
  repository's name in its colour, and it has the repository's bar.
- **View as List:** the roots stay; the files under a root are flat, the folder as their description.

**The root row.**

From left to right, in the 22 px row:

| Part | Content | Colour |
|---|---|---|
| Bar | 3 px, the row's full height, at x = 0 | the repository colour |
| Twistie | open or closed | as every row |
| Icon | `git-branch`; `git-commit` on a detached HEAD; `warning` during a merge, rebase, cherry-pick or revert (the Repositories view's icons) | the repository colour |
| Name | the repository's label (`deriveIdentities`), weight normal | the repository colour (D2) |
| Branch | *(main)*, *(a1b2c3d, detached)*, *(main, no commits yet)*, *(rebasing release/2.4)*, with its parentheses, 4 px after the name | `descriptionForeground` |
| Ahead, behind | *↓1 ↑2*, only with an upstream and only the numbers that are not 0, 4 px after the branch | `descriptionForeground` |
| Row actions | on hover and keyboard focus only, before the count | as every row |
| Count | at the right end, in the status letter's column | `descriptionForeground` |

- **Count.** In A, every change of the repository (counted as REQ-CMT-100). In B, the repository's changes in
  that section.
- **Ahead, behind in B:** on every copy of the root, so a root reads the same wherever it is.
- **Row actions and the mark.** As a section row's, for the changes under this root only: Rollback, Stash…,
  and Stage (Unstage under Staged). In A, Stage stages all of the repository's changes. The checkbox mark is ✓
  when every change under the root is staged and – when some are; Space stages or unstages them all.
- **Fold.** Left and Right fold and unfold; the fold state is kept over a refresh, as a folder's. In B each copy
  folds by itself. A closed root keeps its bar, its count and its *↓ ↑*.
- **Tooltip.** *gongjubao — /path/to/gongjubao*, then *On main, tracking origin/main* (or *No upstream branch*,
  *Detached at a1b2c3d*, *No commits yet*, *Rebasing release/2.4 onto main, 2 of 5*), then
  *1 behind, 2 ahead · 5 changes*.
- **Hover, selection, focus.** The list's own colours; the bar is drawn on top of their backgrounds. The focus
  outline, and in high contrast the dashed hover outline, go round the whole row, bar included.

**The colour bar.**

- Every row of a repository has the 3 px bar at x = 0: in A, the root and every row under it; in B, the root and
  every row under it, not the section rows. Rows next to each other in one repository have one unbroken bar.
- The bar is drawn over the indent guides, the Staged band and the hover and selection backgrounds.
- `aria-hidden`; the root's name says which repository.

**The pinned root.**

- While the first row at the top of the list is under a root, that root is pinned at the top, over the rows,
  with the list's background, its bar, and a 1 px shadow below (`scrollbar.shadow`; in high contrast a 1 px
  `contrastBorder` line). It moves up with the last row under it, so the next root never overlaps it
  (`repositoryPin`, as the Log's Repository column, REQ-TW-034).
- **B:** the section row of the top row is pinned too, above the root: at most two pinned rows. The section moves up
  with its last row as the root does.
- **A:** only the root is pinned. The Staged band says which section a file is in.
- A pinned row is the row itself: clicks, hover actions, the twistie and the tooltip work on it. A click on its
  label scrolls the list so the row is at the top. The keyboard does not stop on a pinned copy; the focus
  outline is on the row in the list, scrolled into view.
- Below 5 rows of height (110 px), nothing is pinned.

**Narrow view.**

The name takes at most half the row. The branch gives way first, down to 2em, then the name, each with an
ellipsis. *↓ ↑*, the count and the row actions do not give way. The tooltip has the whole name and branch.

**File rows.**

The description keeps only the submodule pointer and a conflict's type. The repository name goes: today it shows
twice, *workspace · workspace* in the issue (`describe()` adds it when the workspace has more than one
repository, and `repositoryBadge` adds it again when more than one has changes, `src/views/changes.ts`). The
tooltip keeps *Repository:*.

**Screen reader.**

- Root, A: *gongjubao, branch main, 1 behind, 2 ahead, 5 changes*, `aria-level` 1. Detached: *gongjubao, detached
  at a1b2c3d, …*; an operation: *gongjubao, rebasing release/2.4, …*; no commits: *gongjubao, branch main, no
  commits yet, …*. A closed root adds `aria-expanded="false"`, as every row.
- Root, B: the same words with the section's count (*3 unstaged changes*), `aria-level` 2.
- Everything under a root is one level deeper than today. The bar and the pinned copy are `aria-hidden`.
- The switch's command names say the layout: *Show Repositories First*, *Show Sections First*.

**Colour and contrast.**

The repository colour is section 5's *repository identity* colour. D2 puts it on text. On VS Code 1.149's side bar
backgrounds these slots are under 4.5:1 as text: green (4.07) and orange (2.77) and yellow (2.93) in Light
Modern; green (4.15) and orange (2.83) in Light 2026; orange (4.19) in Dark High Contrast. Every slot passes in
Dark Modern, Dark 2026 and Light High Contrast. Kept as decided; these slots are open for a later decision. The name is
text, so the colour is never the only cue.

**Colour consistency: what differs today, and the code to change** (section 5, *Repository and branch colours*).

| Place | Repository colour today | Branch colour today | Change |
|---|---|---|---|
| Repositories view, `src/views/repositories.ts:91` | icon: `ThemeColor(SLOT_COLOURS[slot % BADGE_SLOTS])`; name uncoloured | branch in the description, uncoloured | use `repositoryColour(slot)`; the name in the repository colour through a `FileDecoration` colour on the row's `resourceUri`, the route REQ-BRN-085's *gone* label takes |
| Log Repository column, `src/webview/main.ts:414` | bar: `var(--vscode-<charts>, var(--vscode-foreground))` built inline; name and pinned name in `descriptionForeground` (`graph.css` `.repository`, `#repository-pin`) | none | the bar from `repositoryColourVar(slot)`; the name and the pinned name in it too (D2) |
| Log ref chips, `src/webview/graph.css:410-431` | none | by kind, `gitDecoration.*` | none: the one place of the ref colours |
| Log lanes, `src/core/log/lane-colours.ts` | none | by lane position (`graphLane1…6` default to `charts.*`) | none (not identity) |
| Branches view, `src/branches/branch-list.ts:307` | repository row: `repo` icon, no colour | current branch: `check` icon and the highlight; the rest uncoloured | repository row: icon and name in `repositoryColour(slot)` with more than one repository |
| Worktrees view, `src/branches/worktrees.ts:124` | repository row: `repo` icon, no colour | branch in the description, uncoloured | as Branches |
| Changes, `src/views/changes.ts:240-243` | none: the name as text on each file row, twice | none | the root row and the bar of this section, from `repositoryColourVar(slot)` |

The Repositories view's icon has no fallback colour (`ThemeColor` takes none); the Log's bar has one. In VS Code
1.149 every `charts.*` slot colour has a value in all six default themes (`charts.orange`: `#AB5A00` in Dark High
Contrast, `#0F4A85` in Light High Contrast), so they agree there; in Light High Contrast the orange slot is a
dark blue, close to the blue slot's `#0063d3`. `SLOT_COLOURS` then stays private to `identity.ts`.

**Requirements this changes.**

REQ-GIT-033 (repository identity is a decoration, never a level), REQ-GIT-038 (the repository on each row) and
REQ-CMT-010 (`changes.groupByRepository`, off by default) say the opposite of a root level. The documentation
agent rewrites them to this section. REQ-CNF-035 (*the first row*) gets A's place under the root.

### 11.13 Grouping lanes in the compact graph (decided)

Decided: **A** of the mockups in [design/225](design/225/) (1 per row, 2 fixed, 3 A, 4 A, 5 A).
a-bundle draws it (dark,
light, hc). The rows there are the real `layout()` and
`CompactGraph` output for the histories of `gen-data.mjs`; only the grouping is the mockup's. B and C stay in the
folder as the options that were not chosen.

- **Where.** Only in the compact graph (`log.compactGraph` on), after `CompactGraph` has packed the row's columns
  (section 11.4). Compact off draws as today.
- **Threshold.** A row draws **at most 5 columns**, a constant, no setting. Let W be the row's packed column count
  and c the node's column. W ≤ 5: no change. W > 5:
  - c ≤ 3: columns 0 to 3 as today, every column from 4 up into the **bundle** at column 4.
  - c ≥ 4: columns 0 to 2 as today, the node at column 3, every other column from 3 up into the bundle at
    column 4.

  The node and HEAD's first-parent chain (column 0) are never in the bundle. The map is per row: a segment's top
  uses its row's map, its bottom the next row's. A lane goes into the bundle or comes out of it with a curve, as a
  lane changes column today. The lanes end at 70 px (5 lanes); the graph column (REQ-LOG-114) adds the one-lane margin every graph has, so it is
  at most 84 px.
- **The bundle's line.** Segments of a row that land on the same pair of drawn columns are one line. One segment:
  drawn as today, in its lane colour. n ≥ 2: one line in `descriptionForeground`, width `min(1.5 × √n, 6)` px,
  round caps; never a lane colour, so it cannot read as one more lane. The current branch's 2.5 px rule does not
  apply inside it (the current branch is never in it).
- **The bundle's arrows.** The arrows of a row in one drawn column and one direction are one stack. One arrow: as
  today. n ≥ 2: a stub of the bundle's width, 4 px long, then `min(n, 3)` arrowheads, 8 px wide and 3.5 px long,
  3 px apart along the direction, all in `descriptionForeground`.
- **Hover.** The pointer on the bundle's column in a row that has a bundle: the bundle's lines and arrows in that row
  and the segments to the next row are drawn in `focusBorder`, and a tooltip says
  *n links to <subject> grouped · click to choose one*, as the mockup's *16 links to v0.98.0 grouped*. n is the
  distinct commits at the far ends of the bundle's arrows (the lanes in the bundle when it has no arrow);
  `<subject>` is the commit the grouped links share at this end: the row below for upward arrows, the row above for
  downward ones, for lines alone the parent they all lead to. *n links grouped* only when they share none, as when a
  row's two stacks end at different commits.
- **Click.** A click on a stack of arrows (the same hit area as an arrow today: the column, the half of the row the
  arrows point into):
  - one target: goes there, as an arrow's click does today;
  - more: a drawn menu (section 7.4, `ij-menu`) at the pointer. A title line *n links to <subject> · go to* (not an item; n the distinct commits listed,
    `<subject>` the commit the stack's links share at this end, as the mockup's *16 links to v0.98.0 · go to*), then
    one item per target in row order, at most **8**: a dot in the lane's colour, the subject, the short hash right
    at 70 %. With more than 8 targets, a separator and a last item *Show N more…* (N = targets − 8), which opens a
    Quick Pick of every target (label the subject, description the short hash, the same order); Enter there goes
    to the commit. The Quick Pick lists at most 1,000; a cut list says *first 1,000 of N* in its placeholder.
  - Keys: the first item has the focus; `Up` / `Down` wrap, `Home` / `End`, `Enter` or `Space` choose, `Escape`
    and `Tab` close and give the focus back to the row (`menuStep`, `presentMenu`). A click outside closes it.
  - Choosing an item selects that commit's row and scrolls it into view, as Go To Parent / Child Commit does.
- **Screen reader and keyboard.** The canvas stays `aria-hidden`; the bundle is not a tab stop. The row's label does
  not change. The menu is `role="menu"` with `aria-label` *Links to <subject>*, the commit the stack's links share at this end; each item is
  `role="menuitem"`, its name *Go to <subject>, <short hash>*; *Show N more…* is named as it reads. Go To Parent /
  Child Commit (`Right` / `Left`) already follow each grouped link one at a time.
- **Repository column.** With more than one repository, the column menu (a click on a header title, and the
  header's right-click menu) lists **Repository** first, before Author, Date and Hash, as a checkbox item with the
  same tick. `gongjubao.log.hiddenColumns` takes the value `repository`; the item toggles it as for the other
  columns. Hidden: no Repository column; the row's label keeps *in <name>*. The same item shows it again. With one repository the item is not listed (there is no column).
  *Reset Column Order and Widths* does not change what is hidden.

## 12. Enforcement

Rules a script can check, for a later `check:design` (or added to `check:theme`, which already reads the
same files):

| # | Rule | Source read |
|---|---|---|
| E1 | spacing values from the scale | `src/webview/*.css`, `<style>` in host pages |
| E2 | link band width one value | same |
| E3 | `color-mix` percentages from the set | same |
| E4 | `font-size` only `var(--vscode-*-font-size)` or `0.9em` | same |
| E5 | every styled `button` selector has a `:focus-visible` rule | same |
| E6 | no Unicode glyph used as an icon (`→←▶◀✕`) in `src/webview/*.ts` | webview TS |
| E7 | no English literal assigned to `textContent`/`title`/`placeholder`/`aria-label` in webview TS (with a baseline countdown) | webview TS |
| E8 | command titles in Title Case, no trailing period, `…` never `...` | `package.nls.json` |
| E9 | notification strings end with `.` or `?` | `l10n.t` first arguments of `show*Message` |
| E10 | one codicon per action: no codicon on two commands in the same view's title bar | `package.json` menus |
| E11 | the two *Git* submenus share group names and order | `package.json` menus |
| E12 | a `view/title` `navigation` group has unique `@` orders | `package.json` menus |
| E13 | every Ctrl keybinding has a `mac` key | `package.json` keybindings |
| E14 | quick pick placeholders start with `Select` or are a question | `l10n.t` in `placeHolder:` |
| E15 | every styled `button` selector resolves to one of the four button kinds of `base.css` | `src/webview/*.css`, `<style>` in host pages |

Judged by a design review only: wording beyond shape, layout balance, whether an empty state's way out
is the right one, whether a new action needed a new word.

## 13. Decisions

Decided: D1 A, D2 A, D3 A, D4 A, D5 A, D6 A, D7 A, D8 A, D9 B, D10 B,
D11 A, D12 A. Ten follow the
recommendation; **D5** and **D10** do not, and are marked. The sites are those counted on 767d507b; the work
is planned in section *Work packages*.

| # | Question | Decided | What it means | Where it is written | Package |
|---|---|---|---|---|---|
| D1 | The words for the two sides of a conflict | **A** | Yours / Theirs wherever a side is chosen by meaning (lenses, merge view headings and labels, messages); Left / Right only for the position-bound commands and keys | *Words*, *The action table* | DP3 |
| D2 | Undoing a local change | **A** | Rollback; the lens that says *Discard* changes | *Words*, *The action table* | DP3 |
| D3 | Icons inside webviews | **A** | bundle `@vscode/codicons` and draw the codicon font; `icons.ts` keeps the helpers only | *Icons* | DP8 |
| D4 | Label style for webview toolbar buttons | **A**, superseded: icons only on every webview toolbar (REQ-DIF-101, B) | icon and text (REQ-DIF-073; superseded by DIF-101 B);  the text drops when the toolbar does not fit on one line (measured, not a fixed width; the 2026-10-27 mockups) | *Toolbars* | DP7 |
| D5 | The Log's filters | **A**, *against the recommendation (B)* | the branch, author, date, path and signature filters stay as icons in the Log's view title bar; the page toolbar keeps the text field and its toggles. The tied orders still go, and the title bar stays crowded beside Repositories, which is fixed on the Repositories side | *Per-view rules*, *The action table* | DP6 |
| D6 | Alt+Left/Right in the diff and the merge view | **A** | destination in the diff (the side-by-side view), source in the merge view; no change | *Per-view rules* | — |
| D7 | Failure message shapes | **A** | two shapes: `Could not …: reason` after git ran, `… was not started: why. Nothing was changed.` before | *Message shapes* | DP5 |
| D8 | Quick pick prompt verb | **A** | Select (Choose and Pick go) | *Words*, *Prompts* | DP5 |
| D9 | Checkout Branch… and Switch Branch both in the palette | **B** | Checkout Branch… leaves the Command Palette and stays for callers that pass a ref (the Log); Switch Branch is the palette's branch picker | *Words*, *The action table* | DP6 |
| D10 | Blame's name | **B**, *against the recommendation (A, Annotate)* | **Blame**, VS Code's and git's word: the command titles (*Blame*, *Hide Blame*, *Blame Revision*, *Blame Previous Revision*), the Log file menu and Operations popup entries, the toolbar toggle of the three comparison views with its `aria-label` and tooltip, the `diff.showBlame` description, the docs and the requirement texts that name the label. The command ids stay `gongjubao.annotate*` | *Principles*, *Words*, *The action table*, *Per-view rules* | DP4 |
| D11 | Shared webview stylesheet | **A** | one `src/webview/base.css` (tokens, buttons, toolbar, menu, focus, states) linked by every page, the welcome and rebase pages included | *Layout and spacing*, *Buttons*, *Keyboard and accessibility*, *Per-view rules* | DP7 |
| D12 | Toggle commands' titles | **A** | the title names the state in words, no *Toggle X*. Built as paired titles: VS Code ignores `toggled` on an extension's commands, so each toggle is two commands, one shown per state by `when` in menus and the Command Palette, the title naming what a click does (`Show Ignored Files` / `Hide Ignored Files`, `View as List` / `View as Tree`, `Amend Last Commit` / `Stop Amending`, `Add Sign-off` / `Remove Sign-off`, `Show All Branches in History` / `Show Current Branch in History`, `Collapse Linear Branches` / `Expand Linear Branches`); History also names the state in its view description | *Words* | DP6 |

Decided **A**, the recommendation:

| # | Question | Decided | What it means | Where it is written | Package |
|---|---|---|---|---|---|
| D13 | Native-tree action rows: the Changes tree's *Resolve Conflicts* and *Continue* rows draw their whole label with VS Code's filter-match highlight (`TreeItemLabel.highlights`) so that the row reads as an action rather than a file | **A** | keep it, as the pattern for every action row in a native tree, with a coloured codicon, a screen-reader name that says what the row does and no checkbox; while the tree's find filter is active the row looks like a match, which is accepted | *Per-view rules* (native-tree action rows) | — (as built, `src/views/changes-action.ts`) |

Decided **A**, the recommendation:

| # | Question | Decided | What it means | Where it is written | Package |
|---|---|---|---|---|---|
| D14 | What Yours and Theirs mean during a rebase and a pull with uncommitted changes, where git's *ours* is not the user's own work | **A** | Yours and Theirs keep git's meaning (*ours* and *theirs*) everywhere, as `git checkout --ours` and the reference implementation do; the operation's framing title beside the name (*Already rebased commits*, *Your uncommitted changes*) says whose work each side is | *Words*, *Per-view rules* (merge view) | — (as built by DP3, a850ba46) |
| D15 | The Changes view as a webview page, against section *Surfaces*' rule that a webview view is not for a list a tree could show | **1 B** | an exception, as D11's welcome page is: the page draws the tree model's rows so it can show what a native tree cannot (the Staged band and its line, the – box, a partly staged file once); it keeps the native tree's row height, indents, keys and ARIA roles, and VS Code's own context menu. The band's tint is capped so every text on it keeps 4.5:1 in the theme. The Compare, Branches and Worktrees views follow it on the shared tree (`src/webview/tree.ts`, `tree.css`); Repositories stays a native tree. One intended difference from the native tree: a selected row in the focused page draws its label in the selection's foreground, not its status colour (`.tree:focus.row.selected.label { color: inherit }`), because a status colour on the active selection can fall far below 4.5:1 (Dark's deleted `#c74e39` on `#04395e` is about 2.6:1); the status letter and a deleted file's strike-through still carry the status. VS Code's own trees keep the decoration colour there. The same holds on the Branches, Worktrees and Compare pages, which share the tree | *Surfaces*, *Per-view rules* (Commit window) | — (as built) |

**Review mode**, decided on the mockups (`review-*.html`):

| # | Question | Decided |
|---|---|---|
| R1 | Which actions are held for review  | a setting with three levels. **None** (the default: review mode is off). **Some**: the history-changing writes (pull, merge, rebase, amend and other rewrites, reset, cherry-pick, revert, commit, branch and tag delete, force operations) plus checkout and rollback. **All**: every write, staging included, **except stash**, which would be too much to confirm each time |
| R2 | Actions a copy cannot try (push and other remote-changing actions) | no network in a dry run; push and fetch steps are skipped there and described from local refs; push has no Dry Run button at all, and no tooltip about it |
| R3 | What Apply does | runs the same plan on the repository again, after checking nothing changed since the dry run, and compares the result with the dry run's; when they differ, an error page says what differs and where, with debug information for a report (mockup `review-result`, third frame) |
| R4 | A dry run that meets a conflict; "don't ask again" | decisions made inside a plan, such as resolving a conflict by hand, are recorded in the dry run and replayed by Apply, which then runs all the way through without asking for them again (`review-result`, second frame). There is no list of actions to skip; the setting is the switch |
| R5 | Keyboard and first focus | the page's title takes focus when it opens (a screen reader reads the summary, Enter cannot continue by accident); Escape cancels, Ctrl+Enter continues. **Tab order, the one exception to *Keyboard and accessibility*:** the toolbar is drawn on top but comes after the page in the document, so Tab goes from the title through the page's links and steps to the toolbar last, and neither Tab nor Shift+Tab from the focused title reaches Continue in one step; a stray Shift+Tab and Enter cannot approve a plan (built in 4d0d7532). The title takes focus again only for a new plan or a new phase of the dry run |
| R6 | Hooks in a dry run | never run there, but named on the page: the review page lists the hooks a step would run, and the dry run's result says which were not run |
| R7 | Who can switch it | the user's own settings only (`machine` scope), so a repository's `.vscode/settings.json` cannot turn it off |
| R8 | Existing confirmation dialogs | kept for now, with the review page as the last gate; folded into the page later. Rollback's is a question over the Changes page when it starts there (section *Message shapes*) |

**Busy and loading**, the five questions of section
*Busy and loading, one clock*, all five the recommendation except **B3**:

| # | Question | Decided |
|---|---|---|
| B1 | When a first load (an empty region) starts its animation | at **300 ms**, the clock of every other wait (*"same as everything else. harmonize them"*); REQ-NTF-013's first row amended from 1.5 s |
| B2 | How far stale content is dimmed | **50 %**, clearly dimmed (not 60 %) |
| B3 | Off controls, which fall below 3:1 at 50 % | held at **70 %**, *against the recommendation (accept 50 %)*: 3.13:1 on the light primary button |
| B4 | Native trees on a long wait | the view's **progress bar only**; no `TreeView.message` |
| B5 | Section 8.1 as a whole | **approved**; it replaces the *Loading*, *Busy* and *Disabled* rows of the section 8 table |

## 14. Inconsistency inventory

Effort: **S** under an hour, **M** half a day, **L** more; a fixed row names the commit that fixed it. Each row is planned in one of the packages of
section *Work packages*; a row marked D*n* is done the way that decision says.

| # | Where | What | Rule broken | Effort |
|---|---|---|---|---|
| I1 | `src/core/conflicts/markers.ts:193-195`, `src/core/conflicts/types.ts:77`, `src/core/conflicts/merge-session.ts:78-80,113-118`, `package.nls.json` `merge.acceptLeft` | Five vocabularies for the sides of a conflict: Current/Incoming (lenses), Yours/Theirs (tree), *Your version* / *Changes from server* (merge view headings, `src/core/conflicts/merge-session.ts:78-80`, `src/core/diff/options.ts:86-88`; *server* is wrong for a local branch), local/incoming and left/right (merge view arrows), Left/Right (commands). Seen in merge-dark | Vocabulary, D1 | M · **fixed** a850ba46 |
| I2 | `src/core/diff/lenses.ts:135` vs `package.nls.json` `rollbackChange` | One command, `gongjubao.rollbackChange`, labelled *Discard* on the lens and *Rollback This Change* in menus | Vocabulary, D2 | S · **fixed** a850ba46 |
| I3 | `src/webview/side-by-side.ts:118,212-214,237,398-403`, `three-way.ts:44-48,158,164`, `merge.ts:343,360,377-401`, `main.ts:469-471,591,635,1139,1206,1239,1316,1326,1338,1364,1503-1543`, `history.ts:39,191,259,323,346`, `merge-marks.ts:40`, `src/rewrite/rebase-editor.ts` (`Update Ref`, `(edited)`), `side-by-side.css:102` | About 44 English strings built in the page, outside `l10n.t`; the plurals are built by `s` suffix (`side-by-side.ts:118`, `three-way.ts:48`) | Webview text | L · partly fixed (the Blame toggle's words) |
| I4 | `package.json:1050,1330,1450,1517,3106` | `$(git-branch)` on four different actions: Toggle All Branches in History, Branches…, Filter Log by Branch…, Switch Branch | Icons: one per action | S |
| I5 | `package.json:944,1176,1188,1658` | `$(add)` for Stage All, Stage Selected Lines, Stage This Change **and** Add Repository… | Icons | S |
| I6 | `src/webview/graph.css:320-337`, `three-way.css:33-41`, `side-by-side.css:36-46`, `src/views/first-run.ts:199` | Four button styles: padding 2×8 / 1×8 / 4×14 / 3×10 px, radius 2 px / none, border / none | Buttons | M |
| I7 | `src/rewrite/rebase-editor.ts:67-189` with `out/webview.css` | The rebase plan's table and three buttons have no CSS rule at all (the Log's stylesheet has no `.rebase-*`): browser-default buttons and table | Buttons, D11 | M |
| I8 | `three-way.css:33-41`, `merge.css`, `first-run.ts:199-200` | No `:focus-visible` rule on the toolbar buttons of the diff, three-pane and merge pages, nor the welcome page's buttons and selects; the Log and History have one. **Settled 2026-10-26:** VS Code's injected webview default draws a ring on the diff and three-pane toolbar buttons (dark, light, Dark High Contrast); not a visible defect there, the explicit rule comes with `base.css`. The welcome page was not looked at | Focus ring | S |
| I9 | `graph.css:271-306`, `history.css:167-194`, `side-by-side.css:154-179` (diff and merge share it), `main.ts:591-600` | Four context-menu implementations: padding 4×12 vs 2×12, radius 0 vs 4 px, shadow vs none, arrow keys in History and the Log but only Escape in the diff and merge menus (`side-by-side.ts:248`, `merge.ts:433`), no `aria-haspopup` on any opener. **Done for the Log, diff and merge views:** one look (`.ij-menu`) and one set of keys (`menuStep`, Escape back to the opener). **Done for the rest:** the File History's menu and the Commit view's two carets are the same component, and every one closes on a click elsewhere in VS Code. **Superseded for right-click menus:** they become VS Code's own; the drawn component is left to button drop-downs (section 7.4) | Context menus | M · done |
| I10 | `src/webview/side-by-side.ts:210`, `merge.ts:276-277,284`, `main.ts:1518` | Unicode glyphs as icons (`→ ←` in the diff, `▶ ◀ ✕` in the merge view, `✕` on the Log's filter chips) beside drawn SVG icons for the same directions (`icons.ts` `left`, `right`, `close`) | Icons, D3 | S |
| I11 | `src/webview/merge.ts:377-378` | `Prev Conflict` label with `Previous conflict` tooltip (sentence case), while the diff says `Previous Change` | Words, casing | S |
| I12 | `src/webview/side-by-side.ts:237` vs `side-by-side.ts:398-403`; `main.ts:1543` vs `package.nls.json` `resetLogFilters`; `package.nls.json` `filterByConflicted` | Sentence case among Title Case: `Copy up`/`Copy down` beside `Copy to Left`; `Reset filters` beside the command `Reset Log Filters`; `Filter by conflicted file` among 189 Title Case titles | Casing | S |
| I13 | `src/webview/main.ts:1541` | Empty-state text ends in two spaces to separate it from its button (`'No commits matching filters  '`), and has no period | Empty state | S |
| I14 | `package.json` `viewsWelcome` for `gongjubao.changes` | `The changes tree arrives with the commit tool window. Until then, …`: text from before the tree existed, shown whenever the tree is empty (welcome-dark, side bar) | Empty state | S |
| I15 | `src/webview/history.ts:191` vs `history.ts:39`, `main.ts:1149` | A bare `Loading…` text in one History path, the shared `WaitingIndicator` in the others | Loading state | S |
| I16 | `three-way.css:48,103` vs `side-by-side.css:52`, `merge.css:19` | Link band 48 px in the three-pane view, 56 px in the diff and merge views | Spacing | S |
| I17 | `merge.css:49,59,98`, `three-way.css:96` | Conflict tint 12 %, 14 % and 22 %; the merge view's conflict line uses `--vscode-merge-currentContentBackground` (the *yours* colour) first | Colour | S |
| I18 | `src/views/first-run.ts:184-201`, `src/rewrite/rebase-editor.ts:67` | The welcome page and the rebase plan link the Log's `webview.css` and override it (the welcome page had to) | D11 | M |
| I19 | 37 `Could not …`, 7 `… failed: {0}`, 4 `git exited with {0}: {1}`, 3 `Not started: …`, 9 `… refused …` (e.g. `src/commit/execute.ts:442`, `src/sync/push.ts:282`, `src/extension.ts:824`, `src/rewrite/operations.ts:370`, `src/diff/side-by-side.ts:392`) | Five shapes for a failure | Message shapes, D7 | M · **fixed** 6a92769b |
| I20 | 48 of 127 single-string `show*Message` first arguments without a final period (a few of the 48 are button labels, e.g. `src/scalar.ts:290` `Keep`) (e.g. `src/sync/pull.ts:154`, `src/branches/checkout.ts:234`) | Messages end in `{0}` git text with no period; others end with one | Punctuation | S · **fixed** 6a92769b |
| I21 | `src/git/operations.ts:226`, `src/branches/manage.ts:104`, `src/stash/operations.ts:116` | Prompt verbs Choose (6), Pick (2), Select (6) | Prompts, D8 | S · **fixed** 6a92769b |
| I22 | `package.json` `view/title` for `gongjubao.graph` | Nine icons in the Log's title bar, with tied orders (`navigation@3` twice, `@4` twice, `@6` twice), so the order between them is undefined | Toolbars, D5 | S |
| I23 | `package.json` submenus `gongjubao.git` and `gongjubao.explorerGit` | Both are labelled *Git*; groups `1_history…6_remote` in the editor, `1_file…9_ignore` in the Explorer, so the same action sits in a different place | Context menus | S |
| I24 | `package.nls.json` `toggleSignOff`, `toggleAmend`, `toggleHighlighter`, `toggleHistoryAllBranches`, `toggleIgnoredFiles`, `toggleFlattenTree`, `toggleCollapseLinearBranches` | Toggle titles in four patterns: `Toggle X`, `Show X`, `Flatten X`, `Collapse or Expand X`; no command uses `toggled` | D12 | S · **fixed**: six paired titles, one command per state, shown by `when`; `toggled` is not read for an extension's commands |
| I25 | `package.nls.json` `goToRef`, `goToParent`, `goToChild` vs `historyUpToHere`, `pushUpToCommit` | `Go To` (capital *To*), `History Up to Here` vs `Push All up to Here…` | Casing | S |
| I26 | `package.nls.json` `selectInLog` (`Show in VCS Log`), `operationsPopup` (`VCS Operations Popup`), `src/log/view.ts:368` (`<title>Git Graph`), `src/diff/three-way.ts:260` (`Three versions`) | The Log is called Log, VCS Log and Git Graph; page titles in sentence case | Words | S |
| I27 | `package.nls.json` `openMergeEditor` (`Open in Merge View`) vs `showThreeWay` (`Compare Three Versions`) and `compareThreeVersions` | The merge view is never called *three-way*; *three versions* names the three-pane comparison; two commands are titled *Compare … Three … Version(s)* | Words | S |
| I28 | `src/webview/main.ts:1503` | The Log's filter field has a placeholder and a title but no label or `aria-label` | Names | S |
| I29 | `package.json` keybindings | 3 of 24 keybindings have a `mac` key; `ctrl+l`, `ctrl+f5`, `ctrl+alt+a`, `ctrl+alt+z`, `ctrl+alt+shift+a` have none | Keys | S |
| I30 | `src/webview/merge.ts:393` | The merge view's *Base* toggle uses the `left` arrow icon | Icons | S · **fixed** 61dc485c |
| I31 | `src/webview/side-by-side.css:101-104`, `three-way.ts:73` | *(read-only)* is CSS generated content in the diff view (not translatable, not in the accessible name) and heading text in the three-pane view | Webview text | S |
| I32 | `src/branches/popup.ts:204` | The branches popup's tag toggle shows `close` when tags are hidden | Icons | S |
| I33 | `src/webview/graph.css:339`, `history.css:89` | Empty-state padding 12 px in the Log, 8 px in History | Spacing | S |
| I34 | `src/webview/icons.ts:55-63`, no rule for `.view-button` / `.view-icon` in any stylesheet | The icon and the text of every diff and merge toolbar button touch, and the icon sits above the text's baseline (`↑Prev Conflict`, merge-dark) | Buttons | S · **fixed** 61dc485c |
| I35 | `src/webview/graph.css:320-327`, `three-way.css:33-39`, `first-run.ts:199` (`border: none` or `1px solid transparent`) | In VS Code 1.138's default dark theme `--vscode-button-secondaryBackground` is `rgba(0, 0, 0, 0)` (read from the webview), and the secondary buttons ignore `--vscode-button-secondaryBorder` (`#333536`), so Regex, Match Case and the merge toolbar read as plain text in dark and high contrast and as buttons in light (log-dark, log-hc against log-light) | Buttons | S · **fixed** 61dc485c |
| I36 | `src/webview/merge.css` `.mg-box`; merge view headings | The CONFLICT box's state line is clipped at the column edge (`Right (in`), and the middle column gets a horizontal scrollbar; the right heading wraps to two lines and pushes the right column one line below the left (merge-dark) | Layout | M |
| I37 | `package.json` `view/title` for `gongjubao.repositories` | Seven icons in the Repositories title bar; beside the Log in the Git panel the view's name is cut to `R…` (log-dark) | Toolbars | S |
| I38 | `src/diff/side-by-side.ts:171-172` headings, tab title `notes.txt (Staged ↔ Working Tree)`, `src/diff/three-way.ts` headings, `package.nls.json` `compareWithStaged`/`compareWithLocal` | The index and the working tree are *Index* and *Working Tree* in the diff's column headings, *Staged* and *Working Tree* in its tab title, *Staged* and *Local* in the three-pane headings and in the commands (side-by-side-dark, three-pane-dark) | Words | S |
| I39 | `src/webview/side-by-side.css:101-104` | The diff's Index column is read-only (E2E-DIF-071 asserts it) but its heading shows no *read-only*, while the three-pane and merge headings do (side-by-side-dark) | States | S · **fixed** ro164: the heading says *(read-only)* wherever the column is tinted (`side-by-side.ts`, `!editable`) |
| I40 | `package.json` `view/item/context` for `gongjubao.changes` (`0_open`, `3_show`, `1_stage`) | In the Changes row menu *Show Local Version* and *Show Staged Version* sit alone in two separate groups, and a staged row offers *Stage* as well as *Unstage* (the `when` matches any `file`) (changes-menu-dark) | Context menus | S |
| I41 | `src/webview/merge.ts:384` | The More button draws the `more` icon and the text `…`, so the toolbar shows `⋯ …` (merge-dark) | Icons | S · **fixed** 61dc485c |
| I42 | `src/webview/merge.css:37` (`.mg-toggle button[aria-pressed]`), `merge.css:105` (`.side-by-side-arrow[aria-pressed]`), `graph.css:330-333` | A pressed toggle is drawn with `--vscode-button-background`, which is `#000000` in Dark High Contrast, the page colour: the pressed *Merged* looks like the unpressed *Base* (merge-hc); the same holds for Regex and Match Case and the take/deny arrows | Buttons, contrast | S · **fixed** 61dc485c |
| I43 | `package.nls.json` (`openAtRevision`, `showFileAtRevision`, `logFileBlame`, `historyBlameRevision`, `logFileShowDiff`, `createPatch`, `historySaveFilePatch`, `revertFile`, `historyRevertChange`); `src/core/log/files.ts` `FILE_MENU`; `src/log/view.ts` `fileAction` | One file at one revision has different words in the Log's file menu and the History's row menu, now side by side as VS Code's menus: *Open File at This Revision* / *Show File at Revision* (one behaviour, `openAtRevision` delegates), *Blame* / *Blame Revision* (and the Log's *Blame* annotates the working copy, not the revision), *Show Diff* / *Show Diff for This Commit*, *Create Patch…* (the whole commit's patch, the path is dropped) / *Save Patch for This File…* and *Save Patch…*, *Revert This File's Changes* / *Revert This Change* (log-file-menu-dark, history-menu-dark) | Words, context menus | S · **fixed** 83eac247 except one word: the Log's file menu now runs the History's commands (*Show Diff for This Commit*, *Show File at Revision*, *Blame Revision* on the revision, *Save Patch for This File…* with the file's part only), and both say *Revert This File's Changes* (re-shot 2026-11-16: log-file-menu-light, history-menu-light). Left: the History's *Cherry-Pick This Change* / *Cherry-Pick Selected Lines* for the Log's *Apply This File's Changes*, decided as *Apply This File's Changes* / *Apply Selected Lines* (section 3); the worker's list is in the nat160 review |
| I44 | `src/history/view.ts` (the `cherryPickChange` / `revertChange` path, around 640-692) vs `src/extension.ts` `fileChangesAtCommit` | One act, two implementations with different behaviour: the Log's Apply and Revert This File's Changes refuse over an editor with unsaved changes to the file (patchstale d10), ask first in a modal dialog, rescan, and say nothing on success; the History's same items do not check for unsaved changes, do not ask, refresh the one repository and say *Applied this change to {0}* / *Reverted this change in {0}* in the status bar. Seen in the code, not run | Consistency (same action, same behaviour); data loss (an unsaved buffer overwrites the result on save) | M |

Holding already, worth keeping: 0 colour literals in webview CSS (`check:theme`); 76 of 76 setting
descriptions are Markdown and end with a period; 190 of 190 commands carry the category; 45 of 45 ellipses
are `…`; every notification goes through `safeWindow` (`src/notify/messages.ts:48-50` is the only direct
call); every animation is behind `prefers-reduced-motion`.

## 15. Work packages

The inventory as packages, in the order they should land: clear defects first,
then the decided vocabulary, then D11 and D3, then the rest. Each wave pairs two packages whose files do not
overlap, so two can run side by side; a package that touches `package.json` or
`package.nls.json` never runs beside another that does. Every package ends with a design review:
screenshots in dark, light and one high-contrast theme. Effort as in the inventory.

```mermaid
flowchart LR
  subgraph V1[Wave 1: defects]
    DP1[DP1 Buttons that read as buttons]
    DP2[DP2 Changes tree menu and empty state]
  end
  subgraph V2[Wave 2: words]
    DP3[DP3 Yours, Theirs, Rollback]
    DP4[DP4 Blame]
  end
  subgraph V3[Wave 3: words]
    DP5[DP5 Messages and prompts]
    DP6[DP6 Palette, toggles, title bars]
  end
  subgraph V4[Wave 4: D11]
    DP7[DP7 base.css]
    DP9[DP9 Manifest words and keys]
  end
  subgraph V5[Wave 5: D3]
    DP8[DP8 Codicons]
  end
  subgraph V6[Wave 6: the rest]
    DP11[DP11 Menus, states, names]
  end
  subgraph V7[Wave 7: the rest]
    DP10a[DP10a Log and History text]
    DP10b[DP10b Comparison and rebase text]
  end
  V1 --> V2 --> V3 --> V4 --> V5 --> V6 --> V7
```

| Wave | Package | Items | Files (at 767d507b) | `check:design` rules it makes enforceable | Effort | Mockup first |
|---|---|---|---|---|---|---|
| 1 | **DP1 Buttons that read as buttons** · **landed** 61dc485c | I35 (secondary buttons invisible in dark and high contrast: take `--vscode-button-secondaryBorder`), I42 leftovers (Regex, Match Case, the take and deny arrows: the pressed rule of `.tw-toolbar` and `setPressed`), I30 (Base toggle's `left` icon; Base and Merged both through `setPressed`), I34 (icon and text touch), I41 (`⋯ …` on More) | `src/webview/graph.css`, `side-by-side.css`, `merge.css`, `three-way.css`, `icons.ts`, `merge.ts` (toolbar), `main.ts` (Regex, Match Case); `src/views/first-run.ts:199` | E15 (the four button kinds) | M | no: the toolbar mockup shows it |
| 1 | **DP2 Changes tree menu and empty state** | I14 (the `viewsWelcome` text from before the tree existed), I40 (*Stage* on a staged row; the two lone *Show … Version* groups) | `package.json` (`viewsWelcome`, `view/item/context` for `gongjubao.changes`), `package.nls.json` | none (a `when` clause and a sentence; review only) | S | no |
| 2 | **DP3 Yours, Theirs, Rollback** (D1 A, D2 A) | I1, I2 | `src/core/conflicts/markers.ts`, `types.ts`, `merge-session.ts`, `src/core/diff/options.ts`, `src/core/diff/lenses.ts`, `src/conflicts/merge-editor.ts` (messages), `src/webview/merge.ts` (arrow tooltips); the tests that expect the old words | none (words are judged by the review) | M | no: the merge-sides mockup shows it |
| 2 | **DP4 Blame** (D10 B) · **landed** 509a5352 | the D10 sites: four command titles, the Log file menu (`src/core/log/files.ts`), the Operations popup (`src/core/commands/operations-popup.ts`), the toolbar toggle's text, `aria-label` and tooltip (`src/webview/blame-gutter.ts`), the `diff.showBlame` description; the toggle's four strings go to `l10n.t` while there | `package.nls.json`, the two core files, `src/webview/blame-gutter.ts`, tier 2 and 3 tests that find the toggle or the command by its label (`tests/ui/support/blame-columns.js`, `tests/ui/support/chrome.js`, …), `docs/functions/_parts/blame.md`, `editor.md`, `log.md`; the requirement texts that name the label (REQ-BLM-028's Acceptance, the line-number menu acceptance in `docs/requirements/field-batches.md`, REQ-EDT-040's Git submenu list in `REQUIREMENTS.md`) by the documentation agent. The provenance lines keep *Annotate* | none | M | no |
| 3 | **DP5 Messages and prompts** (D7 A, D8 A) · **landed** 6a92769b | I19, I20, I21 | the `l10n.t` first arguments of `show*Message` and `placeHolder:` across `src/**/*.ts` outside `src/webview/` (`src/commit/execute.ts`, `src/sync/*.ts`, `src/extension.ts`, `src/rewrite/operations.ts`, `src/diff/side-by-side.ts`, `src/git/operations.ts`, `src/branches/*.ts`, `src/stash/operations.ts`, `src/apply/apply.ts`, …); tests matching the text | E9, E14 | M | no |
| 3 | **DP6 Palette, toggles, title bars** (D9 B, D12 A, D5 A) | D9 (`commandPalette` entry), I24 (toggle titles and `toggled` with their context keys), I22 (unique `navigation@n` in the Log title bar), I4, I5 (one codicon per action), I37 (Repositories title bar: Update Project, Fetch, Pull, Push, Branches; the rest under `…`), I32 (the tag toggle's `close` icon) | `package.json` (menus, `commandPalette`), `package.nls.json`, `src/core/context-keys.ts` and where `extension.ts` sets them, `src/branches/popup.ts` | E10, E12 | M | no |
| 4 | **DP7 base.css** (D11 A, D4 A, the D4 part superseded by DIF-101 B) | I6, I7, I8 (the explicit focus rule), I16, I17, I18, I33; the measured text drop of D4 | new `src/webview/base.css`, `tools/build.mjs` (one more style entry, linked by every page), `src/webview/*.css`, `src/views/first-run.ts`, `src/rewrite/rebase-editor.ts`, the mockups' `_base.css` as the start | E1, E2, E3, E4, E5, E15 | L | done: rebase-plan |
| 4 | **DP9 Manifest words and keys** | I12 (`filterByConflicted`), I23 (one group order for both *Git* submenus), I25, I26, I27, I29 (`mac` keys) | `package.json`, `package.nls.json`, `src/log/view.ts` (`<title>`), `src/diff/three-way.ts` (page title) | E8, E11, E13 | S–M | no |
| 5 | **DP8 Codicons** (D3 A) | I10, and every `iconButton` glyph renamed to its codicon; the blame glyph chosen (codicons 0.0.46-24 has none named blame) | `package.json` (`@vscode/codicons` pinned), `tools/build.mjs` (the font and its CSS into `out/`, the notice), `src/webview/icons.ts`, the call sites in `src/webview/*.ts`, the page CSS | E6 | M | no |
| 6 | **DP11 Menus, states, names** | I9 (one menu component), I13, I15, I28 (the Log filter field's name), I36 (the CONFLICT box clipped, the heading that wraps) | `src/webview/graph.css`, `history.css`, `side-by-side.css`, `merge.css`, `main.ts`, `history.ts`, `side-by-side.ts`, `merge.ts` | E5 for menu items | M–L | done: merge-narrow for I36; the menu is in the merge-sides mockup |
| 7 | **DP10a Log and History text** | I3 (the Log's and History's part), I12 (*Reset filters*) | `src/webview/main.ts`, `history.ts`, the initial data in `src/log/view.ts` and the History host | E7 | M | no |
| 7 | **DP10b Comparison and rebase text** | I3 (the rest), I11, I12 (*Copy up*, *Copy down*), I31, I38, I39 | `src/webview/side-by-side.ts`, `three-way.ts`, `merge.ts`, `merge-marks.ts`, `side-by-side.css`, `src/diff/side-by-side.ts`, `src/diff/three-way.ts`, `src/core/conflicts/merge-session.ts`, `src/rewrite/rebase-editor.ts` | E7, E6 | M–L | no |

Every item I1–I42 is in one package. The `check:design` script itself is not a package of its own: each
package adds its rules to it (or to `check:theme`, which reads the same files) with a baseline of the sites
still to fix, as E7 already proposes, so a rule is enforced from the package that makes it hold.

**D3's dependency, checked 2026-10-27** (`npm view`, `npm pack @vscode/codicons@latest` in a scratch
directory):

- Version `0.0.46-24` (`latest`; `next` is `0.0.46-48`). No dependencies of its own.
- Licence: the icons and font are **CC-BY-4.0** (`LICENSE`, the `license` field), which asks for
  attribution; the package's code is MIT (`LICENSE-CODE`). `writeNotices` in `tools/build.mjs` reads a
  package's `LICENSE` into `out/THIRD-PARTY-NOTICES.txt` only when esbuild bundled something from it; if the
  font is copied, as `onig.wasm` is, the notice has to be added the same way by hand.
- Size: of the 3.6 MB unpacked, only `dist/codicon.ttf` (149.5 kB) and `dist/codicon.css` (38.9 kB) are
  needed; `gzip -9` gives 72 862 and 6 258 bytes, so about **79 kB** more in the `.vsix`, about 12 % on
  v0.11.3's 659 540 bytes. Estimated from `gzip`, not measured on a built `.vsix`.
- It would be the first package the extension ships as a file rather than as bundled code; `package.json`
  has no `dependencies` today (the bundled libraries are devDependencies). The webview CSP already allows
  fonts from the extension (`font-src ${cspSource}`, `src/core/log/csp.ts:44`, the one CSP builder).

## 16. Screenshots and mockups

Current state, VS Code 1.138, taken off screen with the tier 3 driver on a scratch repository (cropped and
reduced; the raw captures are not committed):

| Screen | Dark | Light | High contrast |
|---|---|---|---|
| Log and Repositories | log-dark | log-light | log-hc |
| Merge view with two conflicts | merge-dark | merge-light | merge-hc |
| Merge view, conflicts open: Save beside Save and Stage, one glyph (before the fix) | dark | light | hc |
| Merge view, conflicts open: Save (`save`) beside Save and Stage (`save-stage`), after the fix | dark | light | hc |
| Log rows: ref chips, whole names, hash column (log194 at 5c68e844, designer review) | 420 px, host marks, `+N` | no compact | hc light |
| Commit window (Changes and History) | commit-dark | | |
| Side-by-side diff | side-by-side-dark | | |
| Three-pane | three-pane-dark | | |
| Blame | blame-dark | | |
| Welcome | welcome-dark | | |
| Changes row context menu | changes-menu-dark | | |

Mockups: static HTML that uses only `--vscode-*` variables. `themes.css` is their fallback block, generated
from the variables VS Code 1.138 handed a real webview in the three themes (all 47 variables the mockups use
exist there); open a mockup with `#light` or `#hc` to switch. The PNGs were rendered **inside a real webview**
of the off-screen VS Code (the mockup's body and CSS injected into the welcome page, `themes.css` left out),
so they show the theme's own values. `_base.css` holds the shared components, the starting point of
`src/webview/base.css` (D11 A, package DP7).

| Mockup | Shows | Rendered |
|---|---|---|
| toolbar.html | one toolbar for the diff, three-pane and merge pages | dark, light, hc |
| states.html | empty, loading, error, disabled, busy (I13–I15) | dark, light, hc |
| busy.html | section 8.1: the badge at once, dim and overlay from 300 ms, the bar from 10 s, a first load, an off control at 70 % keeping its focus ring, native views | dark, light, hc: rendered off screen in VS Code 1.138's own Electron window with `themes.css`, **not** inside a webview, so the colours are the fallback values |
| merge-sides.html | Yours/Theirs everywhere and the one menu component | dark, light, hc |
| rebase-plan.html | the rebase plan on `base.css` at 760 and 480 px | dark, light, hc |
| merge-narrow.html | the merge view's headings and CONFLICT box at 760 and 520 px | dark, light, hc |
| review-single.html | review mode: one action held for review, Pull with merge: command lines in code boxes, what each does to whom, effects, the expected result; Dry Run, Cancel, Continue | dark, light, hc |
| review-multi.html | review mode: several steps, an interactive rebase with its plan, rewritten pushed history and a possible conflict | dark, light, hc |
| review-running.html | review mode: a dry run on a copy while it runs, each step done, running or waiting | dark, light, hc |
| review-result.html | review mode: the dry run's result, as expected (the copy, the changed files) and stopped at a conflict; Cancel, Apply | dark, light, hc |
| review-buttons.html | the review page's Cancel, Dry Run and Continue coloured and bigger (REQ-RVW-022): each icon a 20 px disc, Dry Run `charts.blue`, Cancel `charts.red`, Continue `charts.green`, the glyph in `editor.background`; Continue's disc ringed in `button.foreground` on the primary fill; the labels stay (the review page is not one of the toolbars REQ-DIF-101 makes icons only); off at 70 % as section 8.1 | dark, light, hc |
| log-files.html | a commit's changed files in the log's details pane (REQ-LOG-132): the file name in a bordered box in `gitDecoration.modified/added/deleted/renamedResourceForeground` (border, text, 10 % tint), the box the link (hover: 24 % tint and underline; focus: the focus outline); the status letter after the box in `descriptionForeground`; a rename as the old name dashed (not a link) → the new name; a deleted name not struck through (inside a box the line hurt reading; the red box and the D carry it); the raw `R100` becomes `R` | dark, light, hc |
| review-width.html | the review page uses the window's width (REQ-RVW-021): `.rv-page` loses its 880 px cap; step boxes, code boxes, notes and the expected result span the window; running prose spans the window too, no reading measure (B); a step's effects wrap under its title and a code box wraps its command at 480 px | dark, light, hc |
| review-files.html | a plan's Files as a list that folds (REQ-RVW-024): one file per row, file icon, the name, then its folder in the description colour; each row a link that opens the file's diff (tooltip *Open Diff of <path>*); up to 5 listed open, more folded behind a chevron button *12 files* with `aria-expanded`; past the plan's 50 a closing *and N more* row, not a link | dark, light, hc |
| diff-colours.html | colours by kind in the diff and the merge view: removed `diffEditor.removedLineBackground` / `removedTextBackground` with an `editorGutter.deletedBackground` bar, changed `editorGutter.modifiedBackground` with the words in the removed and inserted text colours, added `diffEditor.insertedLineBackground` / `insertedTextBackground` with an `editorGutter.addedBackground` bar; bands and gap lines in the same colours; the merge view tinted by kind, not by side; a conflict in `mergeEditor.conflict.unhandledFocused.border`. Today on the left of each row, the proposal on the right | dark, light, hc |
| stage-blocks.html | staging blocks and lines by checkbox in the diff opened from the Commit view: HEAD on the left, the working tree on the right; one checkbox per block on the band's right edge where ← was; a line checkbox on hover; line mode; a block partly staged on reopening; for what is not staged yet a dot on the box (inside its corner) and a *Not staged yet* badge after the Working Tree heading, tooltip *Staged when you leave this window* (moved from the toolbar in the review of f286b81c, 2026-11-02: there it wrapped to a second row at 1 077 px and the editors jumped) | dark, light, hc |
| commit-rows.html | the Changes tree's rows with their actions (REQ-CMT-081), all native TreeView parts: the checkbox, the user's icon theme's file icon (drawn with the default Seti and its per-type colours), the inline group shown by VS Code on hover and keyboard focus — an unstaged file Rollback `$(discard)`, Stash… `$(archive)`, Stage `$(add)`; a staged file Rollback, Unstage `$(remove)`; an unversioned file Delete… `$(trash)` (asks first, to the trash) and Stage; a section or folder the same for what is under it — each with its command title as tooltip; the status letter once, at the right end (the file decoration), not also in the description. Drawn after the dpsix shots | dark, light, hc |
| commit-panel.html | hidden changes and the message view (REQ-CMT-082): *Hide from Changes* in the row menu's ignore group, the count as the Changes view's description (*3 hidden*), the eye-closed title-bar icon opening the *Hidden Changes* quick pick, Commit All's notice naming what it left out; the message view under Changes with Commit, Amend and Sign-off. Rendered in the off-screen VS Code's own window with `themes.css`'s values; icons are stand-ins | dark, light, hc |
| commit-message.html | the message view (questions open): the field fills the view; Amend and Sign-off left, Sign-off ticked by `git.alwaysSignOff` with its trailer in the text; Commit as a split button at the bottom right, its menu upward (Commit and Push, Commit and Force Push (with Lease)…), the force item off on a protected branch; 220 px and a short view. Generate Commit Message in the field's corner: idle with tooltip, the one-time model quick pick, VS Code's consent dialog (text read from 1.142), generating with Cancel, no model available, an error with Retry and Select Commit Message Model…. Rendered with headless Chrome 152 and `themes.css`'s values, **not** inside a webview; `button.separator` and `toolbar.hoverBackground` are VS Code's registered defaults, not read | dark, light, hc |
| find-widget.html | find and replace in the diff and merge pages: the widget in the column it searches, match ticks on the change map (where every column has its own map), Find in Selection with its range and a multi-line Ctrl+F, Working Tree and read-only HEAD of the two-column diff, Replace with Preserve Case, No results, an invalid regular expression, history on Up, the merge view's Merged with Replace All leaving an open conflict's matches, Ctrl+H in read-only Theirs, 1 000 px; the key table and the screen-reader table. Rendered with headless Chrome 152 and `themes.css`'s values, **not** inside a webview; the `editorWidget.*`, `errorForeground` and find-match colours are 2026-dark/light's own (read from VS Code 1.143), high contrast's are VS Code's registered defaults as remembered | dark, light, hc |
| stage-lines.html | where the line checkboxes sit in the staging diff: today (line boxes 20 px left of the block's box) beside option A (one column at the band's right edge, the block's box one row above its first line box) and option B (a 24 px gutter at the right column's window edge, the block's box on the band), each with a hovered line, a checked block and two partly checked blocks, one of them a removed-lines block. Rendered with headless Chrome 152 and `themes.css`'s values. **Chosen: A**, built as drawn except the ring on the block's box, which the mockup drew only to tell the boxes apart | dark, light, hc |
| stage-clash.html | a block's box on the previous block's line box (decided: L): today's overlap and three ways apart, each only in the clash and steady under the pointer: (W) beside, the block's box one box further in on its own first row, (K) the block's box at the band's left edge, (L) the line box at the band's left edge (recommended); variant 2 (a middle removed line) and the mirror (an added line), each hovered and partly checked; every block's → drawn; the → row (a removal-only block, the case after L): before L, L as built over the →, and the line box between the → and the block boxes at `left: 19px` (proposed). Rendered with headless Chrome 152 and `themes.css`'s values, 20 px rows | dark, light, hc |
| blame-sides.html | blame on both sides of a diff (REQ-BLM-032/033): the two blame columns inwards beside the link band, a shared commit centred only where level, a name in each column where not, Not Committed Yet on the right only, a conflict stage with no blame column, 560 px, hover and keyboard focus, the three-pane compare with two strips. Rendered in the off-screen VS Code 1.138's own window with `themes.css`'s values, not inside a webview | dark, light, hc |
| switch-page.html | local changes in the way of a branch switch as a page (REQ-BRN-025, the modal first): the review page's toolbar with the tally, Cancel and Apply as icon-only discs (REQ-DIF-101; tooltips *Cancel (Escape)*, *Apply (Ctrl+Enter)*); every changed file in two groups, *In the way* (the target changes it) and *Not in the way*, each row a link that opens the target's version beside your copy and a radio group Smart / Keep local / Force, the chosen one in the primary button's fill (in high contrast, where that fill is empty, a 2 px inset `inputOption.activeBorder` ring and 600 weight) (Keep local off in the way, its tooltip saying why; Force in the warning colour); an ignored file the target tracks as a row in *In the way* with an *ignored* badge and *Set aside (step 1), then replaced* in place of a choice (the full sentence its tooltip), counted in the tally and named in the lead (smartign); the commands Apply runs in a code box under the split, following every choice; a Force file's data-loss note above its diff; VS Code's modal confirming Force; at 480 px the list over an inline diff | dark, light, hc |
| worktree-create.html | worktrees with their nested repositories (4 A with a select screen, approved with the mockup answers 1 A keep this window, 2 A Full checkout keeps the nested checkboxes, REQ-BRN-060/061/064/065): the Worktrees view as native rows, folder name, branch as description (*this window* on the open one), full path and the nested repositories in the tooltip, flat for one folder and one heading per folder in a multi-root window, nested repositories and their worktrees never listed; the Create Worktree page as a webview editor on the review page's toolbar and discs: branch existing or new from a ref, path defaulting to `<root>-<branch>`, *Only the folders checked below* (cone mode) or *Full checkout*, a two-level folder tree with checkboxes (checked takes the subtree, partial for some below, a hollow check on the way to a checked repository, top-level files always), nested repositories and submodules badged and always full, unchecked meaning not created; the commands Create runs, quoted, each argument whole; while it runs, one row per repository; the result with how each nested repository got its branch and a failure kept, with Remove This Worktree… | dark, light, hc |
| branch-list.html | the branch list (2 C Local / origin / Remote, 3 replace; proposed, questions open): (A) under each Repositories row and (B) a Branches view below Repositories, native rows; HEAD, ahead/behind, upstream gone, a branch in another worktree, detached HEAD; the Remote section by `git ls-remote` with its loading, listed, failed and offline states; a click and a multi-selection replacing the Log's branch filter; context menus for a local, the HEAD, another worktree's, an origin and a server-only branch and for two and three selected; each asked action mapped to its command, new ones marked; keyboard and screen-reader labels. Rendered with headless Chrome 152 and `themes.css`'s values; the colours themes.css lacks (git decorations, list selection and warning, charts.blue) are VS Code's registered defaults, not read | dark, light, hc |
| settings-page.html | GongJuBao's own settings page (questions open): every setting of `package.json` in its two groups after *Start here* and Shortcuts, as VS Code's settings rows; a control per type, arrays edited in place and arrays of objects sent to settings.json; scope chips, the effective value and its source; User / Remote [WSL: Ubuntu] / Workspace tabs with the machine `reviewMode` sent to Remote; a refused number; the gear menu; the banner of first install, update (New in 0.12, default changed; example data) and re-enable; search with a count and no match; 480 px; key and screen-reader tables. Rendered with headless Chrome 152 and `themes.css`'s values; the `settings.*`, `banner.*` and `editorInfo` colours are VS Code's registered defaults as remembered, not read | dark, light, hc |
| log-compact.html | a compact commit graph in the Log (3 B with the current branch kept, the current-branch rule proposed): the section `#current` draws A with HEAD's first-parent chain never collapsed and pinned to column 0, beside today and plain A, after a checkout, and the not-chosen whole-branch variant (`#dark/current` shows that section alone, rendered as `log-compact-current-dark/light/hc.png`); today's 37-lane slice against four methods on the same rows and selection, (A) long links collapsed to arrows with each row's lanes packed (recommended), (B) a lane cap of 8 with the rest in a band, (C) emphasis at a 5 px pitch, (D) branches folded into their merge; the *Compact* toggle after Match Case, off with keyboard focus and on; keys and screen reader. Every panel computed from one generated history by a copy of `layout`. Rendered with headless Chrome 152 and `themes.css`'s values; the lane colours are VS Code's registered `charts.*` defaults as remembered, not read | dark, light, hc |
| branch-unselect.html | unselecting branches and worktrees (proposed, questions open): today (a selection that looks like focus, `Escape` clearing the highlight but not the Log's filter) and three approaches in Branches, Worktrees and the Log: (A) a native checkbox per row as the filter, (B) a second click and `Escape` clear, a funnel marker that follows the filter, *Clear Branch Filter* in the title bar (recommended), (C) webview pages with a bar, tint and indent; keys per approach; what native VS Code can and cannot do, each answer with where it was checked. Rendered with headless Chrome 152 and `themes.css`'s values; the list selection, focus outline and `charts.blue` colours are VS Code's registered defaults as remembered, not read | dark, light, hc |
| compare-ref.html | Compare with Branch or Tag… as a file tree in the Commit side bar (section 11.6): today (one diff from a file, the Changes view's Compared section from a ref) and three options, each run from a folder in Explorer: (A) the Compared section narrowed to the folder, with Change Ref… and live refresh, (B) a Compare view of its own under Changes, present only while a comparison is open, one root per comparison (chosen), (C) the Log's changed-files pane; tree and flat lists, status letters, close, switch ref, several at once, working-tree changes, keyboard. Rendered with headless Chrome 152 and `themes.css`'s values; selection, focus, deleted/renamed decoration and tab colours are VS Code's registered defaults as remembered, not read | dark, light, hc |
| conflict-list.html | the conflicting files and the merge editor switch (decided: A; section 11.8): today (conflicted rows in Unstaged, Accept Yours / Theirs only in the right-click menu, Abort only behind the status bar); (A) a Conflicts section at the top of Changes, the type as description, *Open in Merge View*, *Accept Yours*, *Accept Theirs* as row actions (*Keep Modified* / *Keep Deleted* for delete/modify), an operation header with Abort (chosen); (B) a Conflicts tab; the existing title-bar switch, hidden while the built-in Git is off, and the proposal. Rendered with headless Chrome 152 and `themes.css`'s values; list selection, conflict decoration, status bar and tab colours are VS Code's registered defaults as remembered, not read | dark, light, hc |
| modify-commit.html | Drop Commit and Modify Commit (decided; section 11.8): the Rewrite group today and with *Modify Commit…*, a refused item's reason; the commit's changes staged with only Amend or Abort (Changes, the message view, the Log); Amend with unstaged changes left; a pushed commit, the warning and the force push after it; replaying and the notification; a later commit conflicting during the replay of a Modify and of a Drop; the refusals from the one guard. Rendered with headless Chrome 152 and `themes.css`'s values; the same remembered defaults, and `charts.blue` | dark, light, hc |
| 226/changes-roots.html | repository roots with their branch in the Changes view (decided; section 11.12): (B) sections first, the default, and (A) repositories first, each with two repositories, one repository, the states (operation header, hover, collapsed, detached HEAD, a rebase, no commits yet, keyboard focus, the tooltip), scrolled with the pinned root (in B with its section), the `…` menu's switch and 220 px; D2, the colour bar. Open with `#<theme>/<b or a>`. Rendered with headless Chrome 152 and `themes.css`'s values; `charts.*` read from VS Code 1.149 (2026 themes, Dark High Contrast); highlight, untracked, selection and menu colours are registered defaults as remembered, not read | B dark, light, hc; A dark, light, hc |
| design/225 | grouping lanes in the compact graph past 5 columns, and hiding the Repository column (section *Grouping lanes in the compact graph*, decided: A; B and C kept as the options not chosen): (A) a grey bundle, stacked arrowheads, a menu of the other ends, the column menu; (B) 5 each side of the node, a coloured cable, opened in place, the view's `…` menu; (C) a ribbon with a count badge, the node on it, all lanes on a click, *Colour Only*. Each page: 24 branches off one tag today and grouped, 6 columns, hover and click, the Repository column. Rows computed by the real `layout()` and `CompactGraph`; rendered with headless Chrome 152 and `themes.css` | A dark, light, hc; B dark, light, hc; C dark, light, hc |
| stashes-tab.html | Changes and Stashes as tabs of the Changes view (decided): (1) the tabs, a stash opened to its files, the row actions, the comparison; (2) Apply Stash, Apply Selected Files, the question about the index; (3) no stashes, several repositories, a conflict, a refusal; (4) Apply Stash in the Log (not built: the Log does not show stash entries). Open with `#<theme>/<1 to 4>`. Rendered with headless Chrome and `themes.css`'s values | 1 dark, light; 2 dark, light; 3 dark, light; 4 dark, light; as built: a filter and the sign of Always Take Incoming dark, light, hc, Stash All (Filtered) in the Command Palette dark and over the Stashes tab dark; the tab dark, light, hc, selected files dark, light, hc, no stashes dark, light, hc; the Changes tab with a count dark |

index.html lists every mockup with its renders, grouped by area; it works opened from disk.

`mockups/` at the repository root holds the original mockups the specification was drawn
from; they use fixed colours and are a reference for layout and workflow, not for the look.
