# Commands, menus, VCS popup and keybindings — tests

Back to [the reference](../REFERENCE.md#commands-menus-vcs-popup-and-keybindings).

<a id="ut-cmd-001"></a>
## UT-CMD-001 — everything is a command

**Where:** `tools/manifest.test.mjs:298` · **Covers:** REQ-CMD-001

Feeds small fake manifests to the command-surface checker and asserts it reports each way "everything is a command" can break: a menu entry naming an undeclared command, a declared command never registered in source, a registered command nobody declared (so the palette cannot reach it), and a command outside the `gongjubao.` namespace. A fully consistent command is accepted, which proves the checker can pass.

```mermaid
flowchart LR
  A["Fake manifest and registered list"] --> B["checkCommandSurface"]
  B --> C{"Broken in one of four ways?"}
  C -->|"yes"| D["REQ-CMD-001 problem reported"]
  C -->|"no"| E["No problems"]
```

<a id="ut-cmd-002"></a>
## UT-CMD-002 — palette hygiene

**Where:** `tools/manifest.test.mjs:358` · **Covers:** REQ-CMD-002

Asserts the checker rejects a command with no category and a context-menu command that has no `commandPalette` `when` clause, and that the real manifest hides `gongjubao.showThreeWay` (`when: false`), which does nothing without the path its callers pass. This is the manifest half of "no repository-specific command in the palette without a repository".

<a id="ut-cmd-003"></a>
## UT-CMD-003 — context keys

**Where:** `tools/manifest.test.mjs:386` · **Covers:** REQ-CMD-003

Rejects a `when` clause using a key the extension never sets (in menus, and also in keybindings and views), accepts every key the extension publishes, and asserts the published list contains the six keys the requirement demands (`hasRepository`, `repositoryCount`, `operationInProgress`, `branchProtected`, `logSelectionSize`, `hasConflicts`). A further case checks the scraped key list matches what the context-keys module exports.

<a id="ut-cmd-010"></a>
## UT-CMD-010 — grouping, nesting, and nothing shown disabled

**Where:** `tools/menus.test.mjs:92` · **Covers:** REQ-CMD-010

Feeds the menu-contribution checker a well-formed fixture broken one way at a time and asserts REQ-CMD-010 is reported each time: a submenu nested in a menu but never declared, a submenu declared but nested nowhere (unreachable), an item greyed out with `enablement` or hidden with `when: false` instead of omitted, and an item with no group (its position would be undefined). The control is `when: false` on a `commandPalette` entry, which is allowed because that is how a context-only command is hidden. The last case holds the real submenu to its shape: groups in the order `1_history`, `2_compare`, `3_change`, `4_revert`, `5_ignore`, `6_remote`, and the ordinals inside each group running 1, 2, 3 with no gap (a gap means an entry was removed and its neighbours left around a hole).

```mermaid
flowchart LR
  A["Well-formed fixture"] --> B["accepted"]
  C["Undeclared, unnested, disabled, hidden or ungrouped item"] --> D["REQ-CMD-010 problem"]
  E["Real Git submenu"] --> F["groups in order, ordinals without gaps"]
```

<a id="ut-cmd-011"></a>
## UT-CMD-011 — every contribution has a menu id and a when clause

**Where:** `tools/menus.test.mjs:50` · **Covers:** REQ-CMD-011

Checks a well-formed manifest passes, a misspelt menu id (`editor/contxt`) and a contribution without `when` are rejected, that the allowed id list is exactly the ten ids the requirements name and nothing invented, and that the real `package.json` passes with every contribution having a `when`. The misspelt-id case matters because VS Code silently never shows such an entry.

```mermaid
flowchart LR
  A["Well-formed fixture"] --> B["accepted"]
  C["Misspelt id or missing when"] --> D["REQ-CMD-011 problem"]
  E["Real manifest"] --> F["no problems, every item has when"]
```

<a id="ut-cmd-012"></a>
## UT-CMD-012 — the webview menu runs the same commands the native menus do

**Where:** `tools/log-view.test.mjs:748`, `tools/log-view.test.mjs:808` · **Covers:** REQ-CMD-012

Two blocks. First, source scans of the webview: every `gongjubao.*` id it names is declared in the manifest (two were once wrong and failed silently on click), the menu has `role="menu"`/`menuitem` with ArrowUp/ArrowDown and Escape, and actions are posted as `invoke` and executed with `vscode.commands.executeCommand` rather than reimplemented. Second, the extension's refusals: `isMenuCommand` allows exactly the commit-menu and tag-action ids and refuses foreign, workbench and look-alike ids; `isWritableSetting` allows only view toggles (not `preferCommitDate`, where the list held it) and `sameKind` only a value of the setting's own kind; `commitHashes` and `isTextFilter` read a malformed message (a string for `hashes`, a number for `text`) as nothing rather than throwing; `isCommitHash` accepts hashes and rejects revision expressions and paths; and the webview holds no command list of its own.

```mermaid
flowchart LR
  A["Webview posts invoke"] --> B{"isMenuCommand allows the id?"}
  B -->|"yes"| C["executeCommand with resolved args"]
  B -->|"no"| D["Refused"]
```

<a id="ut-cmd-020"></a>
## UT-CMD-020 — the popup lists what makes sense right now

**Where:** `tools/keymap.test.mjs:92` · **Covers:** REQ-CMD-020

Drives the pure `operationsPopup` function. Clean tree: no Commit…, Rollback or Stash Changes…; dirty tree: they appear (the control). Paused rebase: Continue Rebase then Skip or Abort Rebase come first, above Commit…. Cherry-pick and merge name their own operation; bisect gets no operation group. Resolve Conflicts… only while conflicted; file actions need a file; Push… needs an upstream; an empty repo with no remote gets an empty list; every entry's command is declared in the manifest, and the title is "VCS Operations".

<a id="ut-cmd-030"></a>
## UT-CMD-030 — the keymap profile is gone

**Where:** `tools/keymap.test.mjs:81` · **Covers:** REQ-CMD-030

REQ-CMD-030 is withdrawn. The manifest has no `keymap.*` setting, no command and no walkthrough step whose id names a keymap, and no `keymap.…Profile` setting name anywhere.

<a id="ut-cmd-031"></a>
## UT-CMD-031 — no binding shadows a VS Code default outside this extension's views

**Where:** `tools/keymap.test.mjs:25` · **Covers:** REQ-CMD-031

Parses `contributes.keybindings`: every entry's `when` must scope it to one of this extension's views (`focusedView == gongjubao.*` or `activeWebviewPanelId == gongjubao.*`), the only way to be allowed a key now that the profile is gone. The control: the scope test rejects a clause naming nothing, an editor, or the menu-only `view ==`, and accepts `focusedView == gongjubao.graph`. No binding names an `gongjubao.` command the manifest does not declare. Each binding for one of the webview views also names `gongjubao.focusedPage` for that view, because VS Code does not set `focusedView` while the focus is inside the page. The page's focus message is accepted only in its exact form, a late blur of one page does not clear the focus of the next, and a late focus of a hidden or closed page is ignored.

<a id="e2e-cmd-031"></a>
## E2E-CMD-031 — the keys of the webview views, the focus inside the page

**Where:** `tests/ui/view-keys.test.js:60` · **Covers:** REQ-CMD-031

In Changes and in the Log: a click in the page, the proof that the page has the focus, then the keys. The control is a key without `when`. Ctrl+D opens the diff of the Changes row, Ctrl+L goes to the Log's filter field, and the view's keys do not run while that field has the focus. They run again on a row. In Branches, Select All selects no text of the page.

<a id="ut-cmd-032"></a>
## UT-CMD-032 — a menu closes when the user looks away

**Where:** `tools/placement.test.mjs:55`, `tools/placement.test.mjs:86` · **Covers:** REQ-CMD-032

The dismissal event list must contain `pointerdown`, `focusout`, `scroll` and `resize` (Escape alone left menus on screen in v0.2.0). `dismissesMenu` is then pinned per event: a scroll of the content beneath dismisses; a scroll of the menu itself does not (keyboard arrowing in a scrollable sheet had closed the menu and dropped focus on `BODY`); pointer and focus events dismiss only from outside; resize always dismisses; every listed event has a boolean answer and the list is exactly these six. added `blur` and `visibilitychange`: a click elsewhere in VS Code reaches no pointer event in the webview, only the window's `blur` (an element's own blur does not dismiss: `focusout` judges moves inside the page) or, for a hidden view, `visibilitychange` (dismisses unless the page is still visible). Red before the fix: the list was the four and `dismissesMenu('blur', …)` had no such event.

```mermaid
flowchart LR
  A["Event on the page"] --> B{"Which event?"}
  B -->|"scroll"| C{"From the menu itself?"}
  C -->|"yes"| D["stay open"]
  C -->|"no"| E["close"]
  B -->|"pointerdown or focusout"| F{"Inside the menu?"}
  F -->|"yes"| D
  F -->|"no"| E
  B -->|"resize"| E
```

<a id="ut-cmd-033"></a>
## UT-CMD-033 — a menu is wholly visible, and always a menu (no sheet)

**Where:** `tools/placement.test.mjs:19` · **Covers:** REQ-CMD-033

`placeMenu` for a 200x160 menu: opens at the pointer in a roomy 800x600 viewport; pulled back to left 596 / top 436 near the right and bottom edges; opens above its button (top 318 for a button from 478 to 500) when it does not fit below, and is pulled back from the bottom when it fits neither way; never below the 4px margin; in a viewport 180 or exactly 200 wide (the requirement's acceptance width) it takes the width less 4 px each side (172, 192), 120 tall the height less 8 (112), in a 100x100 one both, never `{kind:'sheet'}`. Red before slice 4 of four of the five cases failed on the sheet.

```mermaid
flowchart LR
  A["Pointer, menu size, viewport, button top"] --> B{"Wider or taller than the viewport less the margin?"}
  B -->|"yes"| C["that width or height"]
  B -->|"no"| D["its own size"]
  C --> E["below, else above the button, clamped to margin 4"]
  D --> E
```

<a id="ut-cmd-034"></a>
## UT-CMD-034 — the drop-down's stylesheet is the measured menu

**Where:** `tools/placement.test.mjs:143` · **Covers:** REQ-CMD-034

Reads `src/webview/base.css` (comments stripped) and pins DESIGN §7.4's third column: `.ij-menu` has the workbench's `--vscode-font-family` and `--vscode-font-size`, `1px solid var(--vscode-menu-border, transparent)`, 8 px radius, `4px 0` padding, `width: max-content`, `min-width: 160px` and the `menu.*` colours; a row is `min-height: 24px`, `margin: 0 4px`, 6 px radius, `padding: 0 2em`; `.menu-key` is `margin-left: auto` at `.7`; the separator is `5px 0` with a 1 px `menu.separatorBackground` top. No webview stylesheet nor `icons.ts` names `.sheet`. Red on the branch before slice 4: the four cases failed.

<a id="e2e-cmd-034"></a>
## E2E-CMD-034 — a button's drop-down looks like VS Code's menu

**Where:** `tests/ui/buttons.test.js:166` · **Covers:** REQ-CMD-034

In the merge view of E2E-A11Y-004's fixture, in Default Dark Modern, Default Light Modern and Default High Contrast: VS Code's own context menu is opened by a real right-click on the activity bar, its second row read in the workbench (the control: 24 px and 13 px, DESIGN's measurement); then the merge view's *More save options* menu and *More Actions* menu. The Save menu's row has VS Code's row height, font family, size and weight, the menu's background and corner radius, the label's text 26 px from the row's edge, the row inset from the menu and the first row's distance from the menu's top; *More Actions*' second row, at rest, has all of that and VS Code's text colour and fill. The Save menu's one row is focused while it is open, so its colours are compared with VS Code's lit row instead: Down in VS Code's menu lights one row (the control), and the Save menu's focused row has its fill and text colour and is the only row lit; with *More Actions* open and its first row focused, the pointer moved onto its third row leaves that row the only one lit, in the same fill and colour (DESIGN §7.4, 2026-11-16: `list.hoverBackground` with `menu.foreground`, the pointer moves the focus; read on VS Code 1.138.0, the tier 3 build). Red on the branch before slice 4: in dark, the label's text started 50 px into the row (the icon before it), VS Code's at 26. Red on 452239ed with the lit-row case: in dark, VS Code's lit row `rgb(42, 45, 46)` in `rgb(204, 204, 204)`, the Save menu's `rgb(0, 120, 212)` in white, and *More Actions* lit two rows (the focused first and the pointer's third).

<a id="e2e-cmd-033"></a>
## E2E-CMD-033 — the merge view's menus wholly inside the window, closed by a click elsewhere

**Where:** `tests/ui/merge-view.test.js:940` · **Covers:** REQ-CMD-033, REQ-CMD-032

the merge view's *More save options* caret is the toolbar's last button, and its menu (the only plain *Save*) was placed at the caret's left edge with no clamping, so it ran off the window's right edge. For the caret and for *More Actions* (…), each in a fresh merge view (E2E-CNF-040's fixture): the opened menu's box lies inside the page's viewport, a `pointerdown` on the columns closes it, and Escape in the reopened menu closes the menu but not the merge view (the menu's Escape reached the page's own, which closed the view). `openMenu` (`src/webview/icons.ts`) now goes through the Log's `presentMenu` (`placeMenu` and `dismissesMenu`), so the diff's copy menu is placed the same way. Red before the fix: the caret's menu at left 1060 to right 1119.6 in a viewport 1092 wide, and *More Actions* still open after the click elsewhere. The first version of the fix made every item do nothing: removing the focused item fired its `focusout` inside that removal, `presentMenu` removed the menu again there, and the outer removal threw `NotFoundError` before the item's action ran (probed in the page); `presentMenu` now removes it a microtask later. for each of the two, a real click on the opener, the control that the webview has the focus, a real click on the activity bar (the merge view fills the editor area), the control that the page lost it (`document.hasFocus` false), and the menu is gone within 5 s. A second real click on the opener closes its menu (red on 8d0c77a9: `openMenu` removed it and opened a new one); `presentMenu` takes the opener, whose pointer down and focus are not outside the menu, and `openMenu` toggles. Since menu173 (DESIGN §7.4), the menu's keys are the Log's too. For each of the two buttons, Escape gives the focus back to the button that opened the menu. In *More Actions*, the menu opens on its first item; ArrowDown, End, ArrowDown (wrapping), ArrowUp (wrapping) and Home then land on items 1, last, 0, last and 0. `openMenu` uses `menuStep` and `scrollIntoView({ block: 'nearest' })`. A menu opened at a point (Copy up/down, Add Selection to Chat) has no opener and leaves the focus as it was. REQ-CMD-033's acceptance, in the side bar: the side bar narrowed to about 200 px by dragging its sash (`dragSideBar`, `tests/ui/support/chrome.js`, as E2E-BRN-025 narrows the editor; the window itself cannot be resized in the harness, WebDriver's `setRect` is not supported), the Commit view's caret menu, whose *Commit and Force Push (with Lease)…* is wider than the view (the control: its own width, 290 px, against a view 184 px wide), lies wholly inside the view; each item, scrolled to inside the menu, is inside the menu and the view and not covered (`elementFromPoint`), at least 24 px tall; the long label wraps onto a second line; when the menu is taller than its box its rows scroll (`overflow-y: auto`); and Down reaches the long item. Red with `placeMenu`'s fit disabled (the menu's own width and height): the menu from 4 to 293.6 px in a view 184 wide.

```mermaid
flowchart LR
  A["Click the caret or …"] --> B["openMenu: in the page, measured"]
  B --> C["presentMenu: placeMenu clamps and sizes"]
  C --> D{"Inside the viewport?"}
  D -->|"yes"| E["pointerdown elsewhere"]
  E --> F["menu gone"]
```

<a id="it-cmd-030"></a>
## IT-CMD-030 — the keybindings and the popup, against a live build

**Where:** `tests/integration/default/keymap.test.ts:19` · **Covers:** REQ-CMD-020, REQ-CMD-031

Runs in a real VS Code extension host. Every command a keybinding names and every command the popup can offer must be registered by the running extension; every binding in the manifest VS Code loaded is scoped to one of this extension's views, and no `keymap.*` setting exists any more. The editor keys (`editorTextFocus`) are checked against VS Code's default keybindings themselves: none takes one (REQ-CMD-031: free, not merely outranked). The operations popup, whose Alt+\` went with the profile, opens from its command and is dismissed. Then a real repository is driven into a conflicted rebase with git (topic vs main on one file), the test confirms conflicts exist, and the popup function must put Continue Rebase first, Skip or Abort Rebase second, and include Resolve Conflicts…. Cleanup aborts the rebase and deletes the branch.

```mermaid
flowchart TD
  A["Read bindings from packageJSON"] --> B["Every bound command is registered"]
  A --> C["Every binding has the profile in when; setting is false"]
  D["Build conflicting commits on main and topic"] --> E["git rebase main stops on conflict"]
  E --> F["Check conflicted files exist"]
  F --> G["Popup entries: Continue Rebase, Skip or Abort Rebase, Resolve Conflicts"]
```

## Planned tests, not implemented

| ID | requirement | what it would test |
|---|---|---|
| IT-CMD-001 | REQ-CMD-001 | against a live host, every menu entry references a registered command |
| IT-CMD-002 | REQ-CMD-002 | with no repository open, the Command Palette lists no repository-specific command |
| IT-CMD-003 | REQ-CMD-003 | the running extension actually sets each context key the manifest uses |
| UT-CMD-013 | REQ-CMD-013 | the menu-id gate accepts `scm/change/title` and rejects an id named by neither requirement (the assertion exists inside UT-CMD-011 and the REQ-EDT-007 block, not under this ID) |
| IT-CMD-010 | REQ-CMD-010 | the rendered Git submenu matches the §18.2 structure |
| E2E-CMD-010 | REQ-CMD-010 | the submenu rendered in the UI (only mentioned in a comment, `tools/menus.test.mjs:11`) |
| IT-CMD-020 | REQ-CMD-020 | the popup in a live host (partly covered by IT-CMD-030) |
| E2E-CMD-020 | REQ-CMD-020 | Alt+` opens the popup and a row runs |
| E2E-CMD-030 | REQ-CMD-030 | with the profile on, each §18.4 key resolves to this extension's command |
| E2E-CMD-032 | REQ-CMD-032 | one click elsewhere leaves no menu on screen, in a real webview |
