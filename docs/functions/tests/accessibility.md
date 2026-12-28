# Accessibility, theming and localisation — tests

Back to [the reference](../REFERENCE.md#accessibility-theming-and-localisation).

<a id="ut-a11y-002"></a>
## UT-A11Y-002 — the webview scripts are operable

**Where:** `tools/a11y.test.mjs:192` · **Covers:** REQ-A11Y-002

Static checks on the page scripts of the merge view (`src/webview/merge.ts`) and the rebase editor (`src/webview/rebase.ts`). The tests assert that:

* each script calls `.focus()` and handles `event.key === 'Escape'`;
* neither script intercepts `'Tab'`, so focus is not trapped;
* the rebase editor rows are focusable (`tabIndex = 0`) and handle `ArrowUp` and `ArrowDown`, giving reorder a keyboard route.

<a id="ut-a11y-003"></a>
## UT-A11Y-003 — what a screen reader is told

**Where:** `tools/a11y.test.mjs:17` · **Covers:** REQ-A11Y-003

Checks the accessible names and structure the graph and the merge view expose. `rowLabel` must produce `Fix the parser, by Ada, 2 hours ago, commit abc12345, branch main, tag v1.0`, name each ref's kind, name the repository after the hash (`, in app`) when there is one to name, and drop empty parts. The log shell source must contain `role="grid"`, `aria-label="Git log"`, `role="rowgroup"` and a hidden lane canvas, and the graph script must set `row` and `gridcell` roles and `aria-rowcount`. The column list is Graph, Subject, Author, Date, Hash. `conflictAnnouncement` renders whole sentences with correct plurals (rendered through the same translate-then-expand path as the adapter), every case ends in a full stop and contains no `${`, and the merge editor source has region, `aria-live="polite"` and `role="status"` attributes with four labelled regions. Finally, every embedded script is checked to contain no backtick, which would break the enclosing template literal. One more (sbslive): each webview page bundle of `tools/build.mjs` (main, history, three-way, sideBySide, merge, review), with the local modules it imports, makes at most one `role="status"`, counting `waiting.ts`'s shared region where the page brings it in; main, sideBySide, merge and review have exactly one (the control). It failed on 8a71fdec, with sideBySide at 2 (its toolbar status beside the shared region). An invisible character of a ref name is said as its code (`rel⟨U+200B⟩ase`). The label also says how many parents of a commit the graph does not draw.

```mermaid
flowchart LR
  A["Row data"] --> B["rowLabel"]
  B --> C["One label with refs named by kind"]
  D["Conflict and change counts"] --> E["conflictAnnouncement"]
  E --> F["Render: translate then expand choice form"]
  F --> G["Sentence in a live region"]
  H["Shell and script sources"] --> I["Assert grid, row, gridcell, region, status"]
```

<a id="ut-a11y-004"></a>
## UT-A11Y-004 — nothing is carried by colour alone

**Where:** `tools/a11y.test.mjs:145` · **Covers:** REQ-A11Y-004

Every required file status in the decoration table has a non-empty badge and label (unversioned `?`, conflicted `U`). Every entry in the `NON_COLOUR_CUES` list names a non-empty non-colour carrier. The graph script gives ref chips an `aria-label` and a glyph.

<a id="e2e-a11y-004"></a>
## E2E-A11Y-004 — buttons read as buttons, and a pressed toggle is a shape

**Where:** `tests/ui/buttons.test.js:80` · **Covers:** REQ-A11Y-004

Tier 3, design package DP1 (DESIGN.md §7.2). The window's theme is set to Default Dark Modern, Default Light Modern and Default High Contrast in turn through its user settings file, and each page is read in each. In the merge view (the two-conflict fixture of E2E-CNF-040): *Prev Conflict*'s border or fill differs from the page's background (I35: in the default dark theme the secondary fill is transparent); it draws no text beside its icon (REQ-DIF-101 replaced I34's 3.5 px gap); the pressed *Merged* keeps its own icon with the 2 px bar under it, the unpressed *Base* its own icon, neither the check nor the old left arrow; More Actions has no text, `aria-label` "More Actions" and `aria-haspopup="menu"`; in dark and light the pressed toggle's colours differ from the unpressed one's. In the Log toolbar: *Regex* has an edge in all three themes, no icon unpressed and the check pressed, and different colours pressed in dark and light; it is unpressed again after. Window screenshots `.vscode-test/screenshots/dp1-merge-*.png` and `dp1-log-*.png` are taken for a visual check and not asserted. Against main 81e44cb0 (before DP1) both cases fail in the first theme, dark: the merge case finds no More Actions button (Base still draws the left arrow, with no gap between icon and text), and the Log case finds Regex with a transparent fill and border, no edge.

<a id="ut-a11y-005"></a>
## UT-A11Y-005 — contrast follows the theme, because nothing is fixed

**Where:** `tools/a11y.test.mjs:263` · **Covers:** REQ-A11Y-005

A second describe measures, from a fixture of measured theme colours: `tests/fixtures/theme-colours-vscode-1.141.json` holds every built-in theme's resolved colours, read from a VS Code 1.141 window. Each blame author colour (`gongjubao.blameAuthorN`, a theme colour per kind) composited over its band (`gongjubao.blameBandN`) over the editor background must clear 4.5:1 for all six hues in all four theme kinds, each kind taken at its worst theme. The control: the Log's lane colours it replaced fail, orange below 2:1 on the light themes. The first describe does not measure contrast; measuring needs a rendered page in four themes. It checks the mechanism instead: `src/webview/graph.css` contains no hex, `rgb(` or `hsl(` literal, and has more than 20 `var(--vscode-` references (the control, since an empty stylesheet would also pass the first check). The canvas painter reads `--vscode-editorLineNumber-foreground` after `getComputedStyle` and never assigns a literal to `fillStyle` or `strokeStyle`.

A third describe checks the selected text's colour (`selectedTextColour`, `src/webview/selection.ts`): Dark 2026 and Light 2026 get none (their text reads on their selection); a pale opaque selection (#ecdff0) under light text gets black; a dark opaque one under dark text gets white; a theme's own selectionForeground wins; an unreadable colour gets none. It failed first with the module missing.

<a id="ut-a11y-006"></a>
## UT-A11Y-006 — motion is suppressed when the user asks

**Where:** `tools/a11y.test.mjs:174` · **Covers:** REQ-A11Y-006

The graph stylesheet contains the `prefers-reduced-motion` media query, and within it sets `animation-duration`, `transition-duration` and `scroll-behavior`.

<a id="ut-a11y-010"></a>
## UT-A11Y-010 — the contributed lane colours

**Where:** `tools/log.test.mjs:246` · **Covers:** REQ-A11Y-010

Ties the manifest to the painter. `contributes.colors` must list exactly the ids the painter cycles through, then a blame band for each (`gongjubao.blameBand1`–`6`) and, once it exists, the revision tint; each has a default in all four theme kinds (dark, light, highContrast, highContrastLight). Each default is a reference to another theme colour, or, by REQ-A11Y-010's exception for a translucent overlay, an `#RRGGBBAA` literal with alpha at most 0x40. The control: `#3794FF41` and the opaque `#3794FF` are refused, `#3794FF40` and `charts.blue` allowed. `laneColourVariable(0)` is `--vscode-gongjubao-graphLane1`, lane 6 wraps to lane 1, and every id has exactly one dot. The single dot matters: an earlier id with two dots was published by VS Code under a different custom-property name than the painter asked for, so every lane drew in one colour.

```mermaid
flowchart LR
  A["package.json colors"] --> C["Same ids as LANE_COLOUR_IDS"]
  A --> D["Four theme defaults, all references"]
  B["laneColourVariable"] --> E["Name VS Code publishes"]
  B --> F["Index wraps around the palette"]
```

<a id="ut-a11y-020"></a>
## UT-A11Y-020 — all strings are localisable

**Where:** `tools/l10n.test.mjs:21`, `tools/l10n.test.mjs:232`, `tools/l10n.test.mjs:320`, `tools/l10n.test.mjs:373` · **Covers:** REQ-A11Y-020

Four groups, each proved in both directions (a sample that must be rejected and one that must pass).

* **Source lint** (line 19): a literal or template literal passed to `showInformationMessage`, `showErrorMessage`, `showInputBox` options (`title`, `prompt`), `showQuickPick` options (`title`, `placeHolder`, read from the second argument), or `withProgress` is rejected with the rule `REQ-A11Y-020`, naming the call and argument and giving the line. The same text through `l10n.t`, a variable, or the modal options object is accepted. A word picked by a ternary of literals and passed as an `l10n.t` argument (`file{1}` with `'s` or `s'`) is rejected too; a ternary between values and a `{0,choice,…}` form are accepted. Red first: it found eight such sentences in `src/` (Remove Selected Files, both Prune confirmations, Copy Git Console, Scalar's two config lines, Push's upstream note, checkout's failure), each now a whole sentence per case or a choice form.
* **Manifest** (165): `%key%` fields that the bundle defines pass. A literal, an undefined key, a key the manifest never references, a blank translation and a manifest with nothing to check are each rejected. The scan reaches settings, view containers (activity bar and panel), views and contributed colours.
* **Pure layer** (245): a sentence built from fragments or a concatenated plural is rejected; refs, paths and git arguments built by interpolation are not; a `Message` is accepted; an exemption covers only the line it names.
* **Message rendering** (298): positional arguments are substituted after the pattern is looked up (the lookup sees `{0}`), lists render per language, nested messages and lists of messages render, numbers are grouped per language but the choice form uses the raw number, and an unfilled placeholder stays visible.

```mermaid
flowchart TD
  A["Sample source or manifest"] --> B{"Which check?"}
  B -->|"source"| C["checkL10n"]
  B -->|"manifest"| D["checkManifestL10n"]
  B -->|"core prose"| E["checkCoreProse"]
  C --> F["Problem list"]
  D --> F
  E --> F
  F --> G{"Rejected sample"}
  G -->|"expected"| H["Rule id, call and line asserted"]
  G -->|"clean sample"| I["Empty list asserted"]
```

<a id="ut-a11y-021"></a>
## UT-A11Y-021 — counted messages are parameterised, not "(s)"

**Where:** `tools/l10n.test.mjs:89`, `tools/l10n.test.mjs:139` · **Covers:** REQ-A11Y-021

The lint rejects `{0} commit(s) pushed` and suggests `{0,choice,1#commit|2#commits}`, which it accepts. In a `message(…)` it accepts the form, and in `l10n.t` only without arguments, for a page that counts itself: it rejects `l10n.t` with a choice form and arguments, also inside `expandChoices`. The choice form must also render: singular at 1, plural at 2 and above, first alternative at 0, selection on the argument index named (not always the first), several forms in one message, and an untouched pattern when the argument is not a number or is missing. Plain `{0}` substitutions are left to `renderMessage`. An argument is never read as a pattern: three file names, of which the first starts a choice form and the last ends it, are all in the message, in English and in a German translation with another order; the same for a name with a whole form and for a message inside a message (red when the arguments go in first). An alternative can hold a `{0}` of its own. A count that can be 0 says the plural at 0: below every threshold the first alternative wins, so `Copied 0 Git console entry` was shown; the console copy, the affected-paths placeholder and the two unmerged-branch delete messages now have a `0#` form, and each is rendered at 0, 1 and 2 (red on the console copy before the fix).

<a id="ut-a11y-022"></a>
## UT-A11Y-022 — git's own vocabulary is never translated

**Where:** `tools/l10n.test.mjs:111` · **Covers:** REQ-A11Y-022

`l10n.t` called with `--force`, `-m`, `HEAD`, `MERGE_HEAD`, `refs/heads/main` or a hash is rejected under rule `REQ-A11Y-022`. Prose that mentions a branch or HEAD (`Delete branch main?`) passes, and git argument arrays never reach `l10n.t`, so they are not flagged.

<a id="e2e-a11y-001"></a>
## E2E-A11Y-001 — a keyboard-only run

**Where:** `tests/ui/keyboard-only.test.js:39` · **Covers:** REQ-A11Y-001 (the test also tags REQ-A11Y-002, REQ-TST-030, REQ-TST-031)

The specification's keyboard script, run in a real VS Code window against a scratch repository on a branch `keys` with three commits. After the log has focus nothing is clicked, and focus is asserted at each step, because sending keys to a page that swallowed them would otherwise pass.

1. Type `keys beta` in the filter and press Enter; the log shows only that commit. Clear it again.
2. Tab to the grid; exactly one row is in the tab order, arrows move inside it. Tab visits each control between the field and the grid in order (the toolbar's toggles, then the column header's buttons, which the details pane hides in part while it is open), read from the page rather than counted: a fixed six presses passed in the full window, where an earlier suite leaves the details pane open, and failed alone (red on ee9a86d1, alone; green three times alone and in the full main-window run).
3. Enter selects the focused commit.
4. Shift+F10 opens the context menu, VS Code's own (the page dispatches a `contextmenu` at the row), below the webview's top edge, with the keyboard in it and *Interactively Rebase from Here…* offered.
5. Arrow down to the interactive rebase item and press Enter; the rebase editor opens.
6. Alt+arrow reorders two commits, then start the rebase.
7. Escape leaves the panel and answers the prompt (this also stops the operation holding the repository queue).

```mermaid
flowchart LR
  S1["1 Filter by keyboard"] --> S2["2 Tab to grid, arrows"]
  S2 --> S3["3 Enter selects"]
  S3 --> S4["4 Shift+F10 menu"]
  S4 --> S5["5 Choose rebase"]
  S5 --> S6["6 Alt+arrow reorder, start"]
  S6 --> S7["7 Escape"]
```

<a id="e2e-a11y-010"></a>
## E2E-A11Y-010 — the graph follows the theme

**Where:** `tests/ui/themes.test.js:49` · **Covers:** REQ-A11Y-010

Runs in a real VS Code window, reading computed styles from inside the log webview. Themes are switched with the command `Preferences: Toggle between Light/Dark Themes`, not the picker (typing into the picker searches the marketplace and depends on the network). The suite leaves the window in the theme it started in.

* All six `--vscode-gongjubao-graphLane1..6` custom properties resolve to a non-empty value. This is the half no unit test can see: whether VS Code publishes the id the manifest declares.
* The six lanes have six distinct colours.
* A theme change restyles the graph (see [E2E-A11Y-011](#e2e-a11y-011)).
* The graph renders in both a dark and a light theme, with six distinct lanes in each.

```mermaid
flowchart TD
  A["Open the log webview"] --> B["Read lane variables"]
  B --> C["Six non-empty, six distinct"]
  C --> D["Toggle Light/Dark theme"]
  D --> E["Wait for body class to change"]
  E --> F["Read lanes, background, canvas pixels again"]
  F --> G["Toggle back in the after hook"]
```

<a id="e2e-a11y-011"></a>
## E2E-A11Y-011 — live theme switching

**Where:** `tests/ui/themes.test.js:2` (header comment), `tests/ui/themes.test.js:96` (the `it` "restyles the graph on a theme change, without a reload (REQ-A11Y-011)") · **Covers:** REQ-A11Y-011

There is no test block with this ID as a title; it is implemented as one `it` inside E2E-A11Y-010. After toggling the theme, three separate things must have changed: the webview's theme class, the editor background token, and the canvas pixels (`toDataURL`), the last because lanes are painted imperatively and only restyle if something repaints them. The lane colours must still be non-empty on the other side, which a one-colour fallback would hide.

<a id="e2e-a11y-012"></a>
## E2E-A11Y-012 — the Log shows its selected row in every theme

**Where:** `tests/ui/log-selected-row.test.js:58` · **Covers:** REQ-A11Y-005, REQ-LOG-003

In Dark Modern, Dark High Contrast and Light High Contrast (set in the window's user settings file and put back afterwards) the test selects the current branch's row and reads its computed style twice: with the focus on the row, and with the focus in the filter field. Each value is compared with what the theme's own token resolves to in the same page. In Dark Modern the row has `list.activeSelectionBackground` with the focus and `list.inactiveSelectionBackground` without, not the head row's `editor.lineHighlightBackground`; in both high-contrast themes, where those backgrounds are undefined, it has an inset 1 px outline, solid in `list.focusOutline` with the focus and dotted in `contrastActiveBorder` without, and the row keeps its height. In Dark Modern the focused row has an inset 1 px `list.focusOutline` and the unfocused one no outline, where Chromium's `auto` focus ring (`rgb(229, 151, 0)`) drew an orange box before. With `E2E_SHOTS` naming a folder each of the six states is saved as a screenshot.

```mermaid
flowchart TD
  A["Set the theme in the user settings"] --> B["Open the Log, wait for the theme kind"]
  B --> C["Select the HEAD row, focus it, read style and tokens"]
  C --> D["Focus the filter field, read again"]
  D --> E{"Next theme?"}
  E -- yes --> A
  E -- no --> F["Put the settings back; compare per theme"]
```

## Planned tests, not implemented

| ID | Requirement | What it would test |
|---|---|---|
| E2E-A11Y-002 | REQ-A11Y-002 | Focus on open and return on close of each webview, no focus trap, Escape dismissing the innermost transient surface. Partly covered by UT-A11Y-002 (static) and step 4 and 7 of E2E-A11Y-001. |
| E2E-A11Y-003 | REQ-A11Y-003 | An accessibility-tree assertion in a rendered window that the graph and merge view expose the expected roles and labels. Only the static UT-A11Y-003 and a row-label check in the History accordion test exist. |
| E2E-A11Y-004 | REQ-A11Y-004 | A greyscale-filtered run in which every state stays distinguishable. Only the static UT-A11Y-004 exists. |
| E2E-A11Y-005 | REQ-A11Y-005 | An automated WCAG 2.1 AA contrast check over the rendered graph and merge view in Light, Dark and both High Contrast themes. Named only in a comment at `tools/a11y.test.mjs:220`. |
| E2E-LOG-020 | REQ-A11Y-010 | A custom theme overriding the contributed lane colours changes the graph. No block carries this ID; E2E-A11Y-010 does the closest thing. |
