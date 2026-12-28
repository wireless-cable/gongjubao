## Accessibility, theming and localisation

**Requirements:** REQ-A11Y-001, REQ-A11Y-002, REQ-A11Y-003, REQ-A11Y-004, REQ-A11Y-005, REQ-A11Y-006, REQ-A11Y-010, REQ-A11Y-011, REQ-A11Y-020, REQ-A11Y-021, REQ-A11Y-022

**Tests:** UT-A11Y-002, UT-A11Y-003, UT-A11Y-004, UT-A11Y-005, UT-A11Y-006, UT-A11Y-010, UT-A11Y-020, UT-A11Y-021, UT-A11Y-022, E2E-A11Y-001, E2E-A11Y-004, E2E-A11Y-010, E2E-A11Y-012, E2E-A11Y-011

This area adds no commands and no menu entries. It is a set of rules that every webview (the log graph, the merge view, the interactive rebase editor, the History accordion) and every user-visible string must obey. Each rule is enforced by tests and, for localisation, by a lint script (`tools/check-l10n.mjs`).

### Keyboard operability and focus

* Every function is reachable by keyboard (REQ-A11Y-001). The log graph is one tab stop: Tab reaches the grid, arrow keys move between rows, Enter selects the focused commit. Rows are not individual tab stops.
* **Shift+F10** or the **Menu** key opens a commit's context menu, positioned on the row (not at the mouse). Focus lands on the first enabled item; arrow keys move between enabled items (disabled items are skipped).
* In the interactive rebase editor each row is focusable (`tabIndex = 0`) and **Alt+Up / Alt+Down** reorders it, so drag is never the only way (REQ-RWR-042).
* Opening a webview such as the merge view or the rebase editor puts focus on a first element; **Escape** dismisses it. Neither script intercepts Tab, so focus is never trapped (REQ-A11Y-002).
* The History accordion keeps one row in the tab order, uses arrows to move and Enter to open a diff (`aria-expanded`, `aria-controls` tie the row to its diff).

```mermaid
flowchart LR
  A["Tab into the log filter"] --> B["Enter applies the filter"]
  B --> C["Tab to the grid"]
  C --> D["Arrows move between rows"]
  D --> E["Enter selects the commit"]
  E --> F["Shift+F10 opens the context menu"]
  F --> G["Pick Interactive Rebase"]
  G --> H["Alt+Up or Alt+Down reorders"]
  H --> I["Start the rebase"]
  I --> J["Escape closes the editor"]
```

### What a screen reader is told

| Surface | Semantics |
|---|---|
| Log graph | `role="grid"` labelled "Git log", `rowgroup`, rows (`role="row"`) and `gridcell`s with `aria-rowcount`. Columns: Graph, Subject, Author, Date, Hash. The lane canvas is `aria-hidden`. |
| Row name | One label per row: `subject, by author, date, commit hash, kind name…` e.g. `Fix the parser, by Ada, 2 hours ago, commit abc12345, branch main, tag v1.0`. Empty parts (no author, no refs) are dropped, not read as stray commas. |
| Ref chip | A glyph plus an `aria-label` naming the kind (branch, tag, remote, HEAD). |
| Merge view | Four labelled regions, named by their headings: Yours, Merged, Theirs, Base version. A polite live region (`role="status"`) announces the remaining count. |

The merge view announcements are whole sentences, one per case, with the plural chosen by the choice form: "3 conflicts remaining.", "1 conflict remaining, 2 changes remaining.", "All conflicts resolved. All changes have been processed."

### Colour is never the only carrier

File statuses carry a badge and a label (unversioned `?`, conflicted `U`, and so on, from the decoration table). The other states carry text or a shape: ref chips a glyph and spoken kind, graph lanes the drawn edge shape plus the row label, diff lines a `+` or `-` prefix, merge chunks "— resolved" / "— ignored", and a marker after the author name when author and committer differ.

### Contrast, theming and motion

* Webview CSS contains no literal colour. Everything is a `var(--vscode-*)` token, and the lane painter (JavaScript on a canvas) reads tokens too, so Light, Dark and both High Contrast themes supply their own pairs. Measured contrast ratios need a rendered page and are not tested automatically (see Planned in the test document).
* Where no suitable token exists the extension contributes six named colours, `gongjubao.graphLane1` to `gongjubao.graphLane6`, each with defaults for dark, light, high contrast and high contrast light that reference other theme colours (for example `charts.blue`). A theme can override them to recolour the graph. Lanes beyond six cycle. `gongjubao.readOnlyBackground` tints the read-only columns of the diff, merge and three-pane tabs (REQ-DIF-117): a slight tint in dark and light, transparent in high contrast, where a dashed `contrastBorder` edge marks the column instead.
* Switching theme restyles open webviews without a reload, and the canvas is repainted (lanes are painted imperatively, so the repaint is what changes its pixels).
* The graph stylesheet has a `prefers-reduced-motion` block that zeroes animation, transition and scroll-behaviour durations. The stylesheet declares no animation today; the rule is a guard for future ones.

```mermaid
flowchart TD
  A["Theme changes in VS Code"] --> B["Webview body class and tokens update"]
  B --> C["CSS restyles from var tokens"]
  B --> D["Canvas repaints lanes"]
  D --> E["Lane colour read from graphLane1 to graphLane6"]
  E --> F{"Theme overrides the lane colour?"}
  F -->|"yes"| G["Override is used"]
  F -->|"no"| H["Manifest default for this theme kind"]
```

### Localisation

* Source strings go through `vscode.l10n.t`; manifest strings are `%key%` entries resolved from `package.nls.json` (REQ-A11Y-020). The lint (`checkL10n`) rejects string or template literals passed to notification, input box, quick pick (options object only) and progress APIs; variables are accepted because it cannot see inside them.
* The manifest check rejects literals, keys the bundle does not define, keys the manifest never references, empty translations, and a manifest in which nothing was found to check.
* The pure layer (`src/core`) does not assemble prose. It returns a `Message` (pattern plus arguments); the adapter translates the pattern, then substitutes. A heuristic (`checkCoreProse`) rejects sentences built by interpolation or a concatenated plural, accepts refs, paths and git arguments built by interpolation, and takes line-level exemptions only.
* Counted messages use the choice form `{0,choice,1#commit|2#commits}`. The lint rejects `(s)`. The form selects on the numeric argument it names, falls back to the first alternative below every threshold (so 0 gives the singular), and leaves the pattern visible if the argument is not a number. The form is expanded in the translated pattern before the arguments go in, so a file, branch or commit whose name is such a form is shown as it is. The lint rejects `l10n.t` with a choice form and arguments: such a message goes through `localise(message(…))`.
* Lists and numbers render per language: "a, b, and c" in English, "a, b y c" in Spanish; 5000 becomes `5,000` in English and `5 000` (narrow no-break space) in French, while the plural choice still uses the raw number.
* Git's own vocabulary is never translated (REQ-A11Y-022): flags, `HEAD`, `MERGE_HEAD`, `refs/...` paths and hashes passed to `l10n.t` are rejected. Prose that merely mentions a branch or `HEAD` is fine.

```mermaid
flowchart LR
  A["Core code returns a Message"] --> B["Adapter looks up the pattern in the l10n bundle"]
  B --> C["Choice forms expand on the numeric argument"]
  C --> D["Arguments substituted per language"]
  D --> E["Text shown to the user"]
  F["Lint on src"] -.->|"rejects literals and (s)"| A
  G["Manifest check"] -.->|"percent keys must exist in package.nls.json"| E
```
