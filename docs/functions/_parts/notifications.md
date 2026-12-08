## Notifications, progress and the Git console

**Requirements:** REQ-NTF-001, REQ-NTF-002, REQ-NTF-003, REQ-NTF-004, REQ-NTF-010, REQ-NTF-011, REQ-NTF-012, REQ-NTF-013, REQ-NTF-020

**Tests:** UT-NTF-001, E2E-NTF-013, UT-NTF-002, UT-NTF-004, UT-NTF-011, UT-NTF-012, UT-NTF-013, UT-NTF-020, IT-NTF-002, IT-NTF-003, IT-NTF-011, IT-NTF-012

This area decides how the extension talks back: balloon notifications after an operation, progress while it runs, what cancelling leaves behind, the "loading" look of panes still waiting for their first data, and the Git console that records every git command.

### Notifications

Rules live in `src/core/notify/notification.ts`; the VS Code presenter is `src/notify/present.ts`.

**No text git or a remote supplies becomes a link (msgsafe).** VS Code turns `[text](command:…)`, `https:` or `file:` in a notification into a link that runs or opens it, and messages carry git's stderr, a hook's `remote:` lines, and branch, tag, remote and file names and commit subjects. Every notification, modal and progress goes through `safeWindow` (`src/notify/messages.ts`; `safeWindow.withProgress` sanitises the title and every `progress.report` message, as VS Code 1.142 link-parses progress messages too and pushes, pulls, fetches, applies and rewrites report git's stderr there): the message and a modal's detail have `](` broken to `] (` (which VS Code's link pattern cannot match), C0 and C1 controls removed except line breaks, zero-width and bidirectional marks, the word joiner (U+2060), the Arabic letter mark (U+061C) and the BOM removed, and are at most 2 000 characters, a modal's detail 64 KiB, as a modal shows it as plain text and a confirmation may list every one of 1 500 tags (IT-SYN-002) (`shownText`, `src/core/l10n/shown.ts`). Button labels are left as they are. A direct `vscode.window.show…Message` or `vscode.window.withProgress` call anywhere else in `src/` fails UT-NTF-001. In the Repositories and Worktrees tooltips, the repository label, a stalled status's text and git's prunable reason are code spans, where no link renders.

| Rule | What the code does |
|---|---|
| Follow-up actions (REQ-NTF-001) | One shared action table, so wording is identical everywhere: View Commits, Restore, Delete Tracked Branch, Resolve…, Undo, Edit again, Force push anyway, Update Force-Pushed Branch, Show details in console. |
| Failures are actionable (REQ-NTF-002) | A failure reads "{operation} failed in {repository}", followed by git's own stderr unchanged (or "git exited with {code}." when stderr is empty). Operation-specific actions come first; "Show details in console" is always last. |
| No spam (REQ-NTF-003) | A notification is shown only if something failed or state changed. A fetch that changed nothing is silent. |
| One notification for N repositories (REQ-NTF-004) | The aggregate says "{operation} in {N} repositories" with one detail row per repository. Severity is info (all ok), warning (some failed) or error (all failed). One repository is named directly. "Show details in console" is added only when something failed. The presenter shows only the first detail line in the balloon. |

"Show details in console" reveals the Git console. If the entry it points at is older than the last one, the entry is re-appended as a marked excerpt, because an output channel cannot scroll to an earlier line.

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
| `gongjubao.copyConsole` | Copy Git Console to Clipboard | Copies the whole transcript, then reports "Copied {n} Git console entries to the clipboard." |

All three are in the Command Palette only while a repository is open, with no keybinding.

Each entry prints `[HH:MM:SS.mmm] repository$ git <args>`, then an indented line with the outcome (`exit 0 in 120ms`, `cancelled after 2.0s`, `running…`), then git's stderr indented. Arguments are printed as passed (credentials already redacted) so a line can be re-run. A probe that exits non-zero (a question whose answer was "no") is labelled "asked and answered no" and is not shown as an error. The buffer keeps the last 1 000 entries (the minimum; a smaller capacity throws) and drops the oldest first.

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
