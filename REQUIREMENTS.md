# Git for VS Code — Requirements Specification

Requirements for a VS Code extension that provides a complete IDE Git user experience —
the tool windows, the commit graph, the history and blame surfaces, the branch popup, the
three-way merge, and the safety behaviour around history rewriting.

| | |
|---|---|
| **Document status** | Draft for implementation |
| **Reference implementation** | The reference implementation |
| **Target platform** | VS Code **1.145.3**+ (raised from 1.138.0 on 2026-12-06; see REQ-PKG-003) |
| **Development toolchain** | Node 26.7.0, npm 11.19.0, git 2.55.0 — pinned for development and CI; not a statement of what is supported |
| **Minimum git** | **2.25**; a feature that needs a newer git is disabled with a stated reason (REQ-CI-003) |
| **Requirement keywords** | MUST / MUST NOT / SHOULD / SHOULD NOT / MAY per RFC 2119 |

## Contents

<!-- TOC -->
- [1. How to read this document](#1-how-to-read-this-document)
  - [1.1 Requirement format](#11-requirement-format)
  - [1.2 Evidence classes](#12-evidence-classes)
  - [1.3 Areas](#13-areas)
- [2. Product goal](#2-product-goal)
  - [2.1 The thesis](#21-the-thesis)
  - [2.2 Non-goals](#22-non-goals)
  - [2.3 Relationship to existing extensions](#23-relationship-to-existing-extensions)
- [3. Platform constraints and architecture](#3-platform-constraints-and-architecture)
  - [3.1 Verified platform limits](#31-verified-platform-limits)
  - [3.2 Process architecture](#32-process-architecture)
  - [3.3 Webview contract](#33-webview-contract)
  - [3.4 Activation](#34-activation)
- [4. Git engine and repository model](#4-git-engine-and-repository-model)
  - [4.1 Repository discovery](#41-repository-discovery)
  - [4.2 State model and refresh](#42-state-model-and-refresh)
  - [4.3 Process execution](#43-process-execution)
  - [4.4 Nested repositories and the unified working set](#44-nested-repositories-and-the-unified-working-set)
  - [4.5 Object formats, Scalar, shallow and sparse repositories](#45-object-formats-scalar-shallow-and-sparse-repositories)
    - [4.5.1 SHA-256, reftable and what Git 3.0 changes](#451-sha-256-reftable-and-what-git-30-changes)
    - [4.5.2 Scalar](#452-scalar)
    - [4.5.3 Unshallow and sparse checkout from the repository menu](#453-unshallow-and-sparse-checkout-from-the-repository-menu)
- [5. Tool window shell](#5-tool-window-shell)
  - [5.1 What the reference implementation actually has](#51-what-the-reference-implementation-actually-has)
  - [5.2 Container layout](#52-container-layout)
  - [5.3 Console tab](#53-console-tab)
- [6. Log tab and commit graph](#6-log-tab-and-commit-graph)
  - [6.1 Graph rendering](#61-graph-rendering)
  - [6.2 Columns](#62-columns)
  - [6.3 Filters](#63-filters)
  - [6.4 Highlighters](#64-highlighters)
  - [6.5 Commit details pane](#65-commit-details-pane)
  - [6.6 Changed files pane](#66-changed-files-pane)
  - [6.7 Diff preview](#67-diff-preview)
  - [6.8 Navigation](#68-navigation)
  - [6.9 Commit context menu](#69-commit-context-menu)
  - [6.10 Loading and indexing](#610-loading-and-indexing)
- [7. Commit tool window](#7-commit-tool-window)
  - [7.1 Layout](#71-layout)
  - [7.2 Changes tree](#72-changes-tree)
  - [7.3 The staging area](#73-the-staging-area)
  - [7.4 Partial commit](#74-partial-commit)
  - [7.5 Commit message](#75-commit-message)
  - [7.6 Committing](#76-committing)
  - [7.7 Committing across repositories](#77-committing-across-repositories)
  - [7.8 Rollback](#78-rollback)
- [8. Diff viewer](#8-diff-viewer)
  - [8.1 Reuse the native diff editor](#81-reuse-the-native-diff-editor)
  - [8.2 Comparison entry points](#82-comparison-entry-points)
  - [8.3 Diff options](#83-diff-options)
  - [8.4 Three-way comparison](#84-three-way-comparison)
  - [8.5 The three-pane comparison](#85-the-three-pane-comparison)
  - [8.6 The side-by-side diff, the default viewer](#86-the-side-by-side-diff-the-default-viewer)
  - [8.7 The Compare view](#87-the-compare-view)
  - [8.8 GongJuBao's views everywhere in VS Code](#88-gongjubaos-views-everywhere-in-vs-code)
- [9. File history and selection history](#9-file-history-and-selection-history)
  - [9.1 File history](#91-file-history)
  - [9.2 Show history for selection](#92-show-history-for-selection)
  - [9.3 Browsing a repository at a revision](#93-browsing-a-repository-at-a-revision)
- [10. Blame (annotate)](#10-blame-annotate)
  - [10.1 Core](#101-core)
  - [10.2 Interaction](#102-interaction)
  - [10.3 Blame in a comparison and in the merge view](#103-blame-in-a-comparison-and-in-the-merge-view)
- [11. Branches, tags, remotes and worktrees](#11-branches-tags-remotes-and-worktrees)
  - [11.1 The branches popup](#111-the-branches-popup)
  - [11.2 Creating branches](#112-creating-branches)
  - [11.3 Checkout](#113-checkout)
  - [11.4 Deleting branches](#114-deleting-branches)
  - [11.5 Tags](#115-tags)
  - [11.6 Remotes](#116-remotes)
  - [11.7 Worktrees](#117-worktrees)
  - [11.8 Multi-root branch operations](#118-multi-root-branch-operations)
- [12. Synchronisation: fetch, pull, push, update](#12-synchronisation-fetch-pull-push-update)
  - [12.1 Fetch](#121-fetch)
  - [12.2 Pull](#122-pull)
  - [12.3 Update Project](#123-update-project)
  - [12.4 Push](#124-push)
  - [12.5 Credentials](#125-credentials)
- [13. Applying changes: merge, rebase, cherry-pick, revert](#13-applying-changes-merge-rebase-cherry-pick-revert)
  - [13.1 Merge](#131-merge)
  - [13.2 Rebase](#132-rebase)
  - [13.3 Cherry-pick](#133-cherry-pick)
  - [13.4 Revert](#134-revert)
- [14. History rewriting](#14-history-rewriting)
  - [14.1 The three ways to undo a commit](#141-the-three-ways-to-undo-a-commit)
  - [14.2 Reset](#142-reset)
  - [14.3 Reword and amend](#143-reword-and-amend)
  - [14.4 Squash and fixup](#144-squash-and-fixup)
  - [14.5 Interactive rebase](#145-interactive-rebase)
  - [14.6 Extract and drop selected changes](#146-extract-and-drop-selected-changes)
  - [14.7 Universal safety rules](#147-universal-safety-rules)
- [15. Conflict resolution](#15-conflict-resolution)
  - [15.1 The conflicts list](#151-the-conflicts-list)
  - [15.2 The merge view's counts, actions and exit guards](#152-the-merge-views-counts-actions-and-exit-guards)
  - [15.3 In-editor conflicts](#153-in-editor-conflicts)
  - [15.4 Conflicts from operations other than merge](#154-conflicts-from-operations-other-than-merge)
  - [15.5 The three-way merge view, the default](#155-the-three-way-merge-view-the-default)
- [16. Stash and patches](#16-stash-and-patches)
  - [16.1 Stash](#161-stash)
  - [16.2 Patches](#162-patches)
- [17. Editor integration](#17-editor-integration)
  - [17.1 Gutter change markers](#171-gutter-change-markers)
  - [17.2 Status bar](#172-status-bar)
  - [17.3 Explorer decorations](#173-explorer-decorations)
  - [17.4 `.gitignore`](#174-gitignore)
  - [17.5 Editor context menu](#175-editor-context-menu)
  - [17.6 Open on remote](#176-open-on-remote)
- [18. Commands, menus and keymap](#18-commands-menus-and-keymap)
  - [18.1 Command surface](#181-command-surface)
  - [18.2 Menu structure](#182-menu-structure)
  - [18.3 VCS Operations Popup](#183-vcs-operations-popup)
  - [18.4 Keymap](#184-keymap)
- [19. Settings](#19-settings)
  - [19.1 Contribution rules](#191-contribution-rules)
  - [19.2 The setting catalogue](#192-the-setting-catalogue)
  - [19.3 The repository settings page](#193-the-repository-settings-page)
- [20. Notifications, progress and the Git console](#20-notifications-progress-and-the-git-console)
  - [20.1 Notifications](#201-notifications)
  - [20.2 Progress](#202-progress)
  - [20.3 Git console](#203-git-console)
- [21. Accessibility, theming and localisation](#21-accessibility-theming-and-localisation)
  - [21.1 Accessibility](#211-accessibility)
  - [21.2 Theming](#212-theming)
  - [21.3 Localisation](#213-localisation)
- [22. Performance and scale](#22-performance-and-scale)
- [23. Test strategy](#23-test-strategy)
  - [23.1 Three tiers](#231-three-tiers)
  - [23.2 Tier 1 — unit](#232-tier-1--unit)
  - [23.3 Tier 2 — integration](#233-tier-2--integration)
  - [23.4 Tier 3 — UI](#234-tier-3--ui)
  - [23.5 Fixtures](#235-fixtures)
  - [23.6 Failure-mode testing](#236-failure-mode-testing)
- [24. Packaging and installation](#24-packaging-and-installation)
  - [24.1 Manifest](#241-manifest)
  - [24.2 Bundling and package contents](#242-bundling-and-package-contents)
  - [24.3 Distribution](#243-distribution)
  - [24.4 First-run experience](#244-first-run-experience)
- [25. Continuous integration and release](#25-continuous-integration-and-release)
- [26. Telemetry and privacy](#26-telemetry-and-privacy)
- [27. Out of scope](#27-out-of-scope)
  - [27.1 Deliberate departures from the reference implementation](#271-deliberate-departures-from-the-reference-implementation)
- [28. Delivery plan](#28-delivery-plan)
  - [28.1 Rules](#281-rules)
  - [28.2 Work packages](#282-work-packages)
  - [28.3 Handover note format](#283-handover-note-format)
- [29. Usability requirements](#29-usability-requirements)
- [30. Appendix A — Action reference](#30-appendix-a--action-reference)
  - [30.1 Git plugin actions](#301-git-plugin-actions)
  - [30.2 Platform VCS actions](#302-platform-vcs-actions)
- [31. Appendix B — verified string glossary](#31-appendix-b--verified-string-glossary)
- [32. Appendix C — traceability](#32-appendix-c--traceability)
<!-- /TOC -->

## 1. How to read this document

### 1.1 Requirement format

Every requirement carries a stable identifier of the form `REQ-<AREA>-<NNN>`. Identifiers
are never reused and never renumbered — section numbers move, requirement IDs do not.

> **REQ-XXX-000 (MUST)** — Short title
> **Reference implementation:** the reference behaviour, with the action ID or resource key it comes from.
> **Requirement:** what the extension must do.
> **Acceptance:** observable criteria that decide pass/fail.
> **Tests:** the test IDs the requirement is verified by. An ID with no test yet is written
> `(planned) IT-GIT-002`; `npm run traceability` is the authority on coverage.

**Acceptance is required for every MUST and MUST NOT**; it is optional for SHOULD and MAY.
When the Requirement sentence is itself an observable check, the line may read
`**Acceptance:** as stated.` — so a script can tell a deliberate "as stated" from a gap.

A block may also carry these optional lines, each as its own `> **Label:**` paragraph:

| Line | Use |
|---|---|
| `**Rationale:**` | why the requirement is shaped this way |
| `**Observed (vX.Y.Z):**` | the report from real use that produced or amended it |
| `**Superseded <date>, by …**` | what the requirement used to say, and what replaced it |

**Allocating IDs.** Numbers are allocated in blocks of ten per sub-topic (`REQ-RWR-010`–`019` are
reset); the unused numbers in a block are headroom for later additions to that sub-topic. A
withdrawn requirement keeps its block and number, marked `withdrawn` with the date and the reason.
Numbers are never reused.

Test identifiers use the form `UT-<AREA>-<NNN>` (unit), `IT-<AREA>-<NNN>` (integration,
runs inside a real Extension Development Host), and `E2E-<AREA>-<NNN>` (UI automation via
Selenium). [Test strategy](#23-test-strategy) defines the three tiers.

Two more forms name evidence that is not a test file: `CI-<AREA>-<NNN>` is verified by a named
CI job or `npm run check` step, and the evidence is that step passing; `MV-<AREA>-<NNN>` is a
checklist kept in the repository, with the date it was run and who ran it, a person or an agent.

### 1.2 Evidence classes

Statements about the behaviour of the reference implementation in this document fall into three classes, and the
class is always stated:

| Class | Meaning |
|---|---|
| **Verified** | Read directly out of the installed binaries of the reference implementation: its action registry, message resources and default keymap. Exact strings and action IDs. |
| **Documented** | Taken from the reference implementation's documentation, but not confirmed against the binaries. |
| **Unverified** | Neither of the above. Never used as the sole basis for a MUST. |

Where the two disagree, the binaries win: help pages are unversioned and describe the
current release, which drifts from the installed build.

### 1.3 Areas

| Prefix | Area | Section |
|---|---|---|
| `ARC` | Architecture and platform constraints | [Platform constraints and architecture](#3-platform-constraints-and-architecture) |
| `GIT` | Git engine and repository model | [Git engine and repository model](#4-git-engine-and-repository-model) |
| `TW` | Tool window shell | [Tool window shell](#5-tool-window-shell) |
| `LOG` | Log tab and commit graph | [Log tab and commit graph](#6-log-tab-and-commit-graph) |
| `CMT` | Commit tool window and staging area | [Commit tool window](#7-commit-tool-window) |
| `DIF` | Diff viewer | [Diff viewer](#8-diff-viewer) |
| `HIS` | File history, selection history | [File history and selection history](#9-file-history-and-selection-history) |
| `BLM` | Blame / annotate | [Blame (annotate)](#10-blame-annotate) |
| `BRN` | Branches, tags, remotes, worktrees | [Branches, tags, remotes and worktrees](#11-branches-tags-remotes-and-worktrees) |
| `SYN` | Fetch, pull, push, update project | [Synchronisation: fetch, pull, push, update](#12-synchronisation-fetch-pull-push-update) |
| `APL` | Merge, rebase, cherry-pick, revert | [Applying changes: merge, rebase, cherry-pick, revert](#13-applying-changes-merge-rebase-cherry-pick-revert) |
| `RWR` | History rewriting | [History rewriting](#14-history-rewriting) |
| `CNF` | Conflict resolution | [Conflict resolution](#15-conflict-resolution) |
| `SHV` | Stash and patches | [Stash and patches](#16-stash-and-patches) |
| `EDT` | Editor integration | [Editor integration](#17-editor-integration) |
| `CMD` | Commands, menus, keymap | [Commands, menus and keymap](#18-commands-menus-and-keymap) |
| `SET` | Settings | [Settings](#19-settings) |
| `NTF` | Notifications, progress, Git console | [Notifications, progress and the Git console](#20-notifications-progress-and-the-git-console) |
| `A11Y` | Accessibility, theming, localisation | [Accessibility, theming and localisation](#21-accessibility-theming-and-localisation) |
| `PERF` | Performance and scale | [Performance and scale](#22-performance-and-scale) |
| `TST` | Test strategy | [Test strategy](#23-test-strategy) |
| `PKG` | Packaging and installation | [Packaging and installation](#24-packaging-and-installation) |
| `CI` | Continuous integration and release | [Continuous integration and release](#25-continuous-integration-and-release) |
| `DEL` | Delivery plan and work packages | [Delivery plan](#28-delivery-plan) |
| `TEL` | Telemetry and privacy | [Telemetry and privacy](#26-telemetry-and-privacy) |

## 2. Product goal

### 2.1 The thesis

The reference implementation's Git integration is good not because it exposes more Git commands than other
tools, but because of four properties that this extension must reproduce:

1. **One surface per question.** "What changed?" is the Log tab. "What am I about to
   commit?" is the Commit tool window. "Who wrote this line?" is the annotate gutter.
   Each has a permanent home; none is a transient popup that evaporates on focus loss.
2. **The context menu is the API.** Almost every Git operation is reachable by
   right-clicking the object it applies to — a commit, a branch label, a file, a changed
   line. The user never has to know a command name.
3. **Destructive operations are gated, and the gate explains itself.** Dropping a commit
   that has been pushed to a protected branch is refused with the branch named, not
   silently attempted and failed.
4. **Nothing blocks.** Git operations run in the background with progress, and the result
   arrives as a notification carrying the follow-up actions.
5. **One working set, however many repositories.** Roots are discovered, including roots
   nested inside other roots, and presented as a single path-shaped tree. The repository a
   file belongs to is an attribute of that file, never a level of hierarchy the user has to
   navigate.

A sixth principle governs how the reference is used: **adapt, don't clone.** The reference implementation is the
reference for *behaviour*, not a template to transcribe. Where its vocabulary is clearer
than VS Code's, borrow the vocabulary. Where its implementation is an artefact of the JVM
platform, of a twenty-year-old preference dialog, or of a serialisation format nobody would
choose today, leave it behind. [Deliberate departures from the reference implementation](#271-deliberate-departures-from-the-reference-implementation)
records where this specification knowingly diverges.

### 2.2 Non-goals

This extension does not attempt to reproduce:

- The reference implementation's Local History (an IDE-level, non-Git change journal). VS Code's Timeline and
  Local History are the platform's answer; see [REQ-ARC-024](#3-platform-constraints-and-architecture).
- Code inspections, reformat-on-commit, or any commit check that requires a language
  service (the reference implementation's "Analyze code", "Optimize imports", "Cleanup"). Hooks into
  third-party linters are in scope; running them is not this extension's job.
- Issue-tracker/task integration (the reference implementation's Tasks and Contexts, "Track context").
- Code-review and pull-request workflows. GitHub/GitLab integration is out of scope.
- Non-Git VCS backends. The reference implementation's VCS layer is generic; this extension is Git-only.

### 2.3 Relationship to existing extensions

> **REQ-ARC-001 (MUST)** — Coexist with the built-in Git extension
> **Requirement:** The extension MUST function with Microsoft's built-in `vscode.git`
> extension enabled, and MUST NOT require the user to disable it. It MUST NOT register a
> `SourceControl` whose resource groups duplicate the built-in provider's Changes/Staged
> groups by default.
> **Acceptance:** With `vscode.git` enabled and a dirty repository open, exactly one set of
> staged/unstaged entries is visible in the built-in Source Control view; the extension's
> own views are separate.
> **Tests:** (planned) `IT-ARC-001`, `UT-ARC-001`

> **REQ-ARC-002 (SHOULD)** — Offer to stand down
> **Requirement:** The extension SHOULD provide a command that sets `git.enabled` to
> `false` at workspace scope, for users who want the extension's surfaces to be the only
> Git UI. `git.enabled` has `scope: "resource"`, so this is legal per-workspace.
> **Acceptance:** Invoking the command writes `"git.enabled": false` to
> `.vscode/settings.json` and the built-in Source Control view disappears after reload.
> **Tests:** (planned) `IT-ARC-002`

> **REQ-ARC-003 (MUST)** — Self-contained
> **Requirement:** The extension MUST deliver its full feature set with no third-party
> extension installed. It MUST NOT declare `extensionDependencies` on another Git
> extension, MUST NOT defer any feature to one, and MUST NOT change behaviour based on
> which other Git extensions are present.
> **Rationale:** this extension replaces the ad-hoc stack a VS Code user assembles for Git
> work rather than layering on top of it. Blame, graph, history, staging and merge are all
> first-party here.
> **Acceptance:** In a profile containing only this extension and the built-in `vscode.git`,
> every requirement in this document is satisfiable.
> **Tests:** (planned) `IT-ARC-003`, `UT-ARC-003`

## 3. Platform constraints and architecture

This section is normative and comes first because it bounds everything below. Several
The reference implementation behaviours are **not reproducible** with the stable, Marketplace-legal VS Code
API, and the requirements downstream are written to the achievable variant, not the
The reference implementation original.

### 3.1 Verified platform limits

Verified against `microsoft/vscode` at tag `1.135.0` (`src/vscode-dts/vscode.d.ts`) and the
built-in Git extension's `package.json`.

| Reference capability | VS Code stable API | Consequence |
|---|---|---|
| Commit graph with lanes and edges | none — `TreeItem` renders label + description + one icon, no custom row painting | **Webview mandatory** ([REQ-ARC-010](#3-platform-constraints-and-architecture)) |
| Native history list under Source Control | `SourceControlHistoryProvider` — **proposed** (`scmHistoryProvider`) | Cannot be used; build our own view |
| Commit message validation | `SourceControlInputBox.validateInput` — **proposed** (`scmValidation`) | Validate in our own commit UI instead |
| Commit / Sync action pill | `SourceControl.actionButton` — **proposed** (`scmActionButton`) | Use view title buttons |
| File history in the Timeline | `workspace.registerTimelineProvider` — **proposed** since 2020, still an API proposal | Cannot contribute to Timeline |
| Three-way merge editor | `_open.mergeEditor` is an internal, underscore-prefixed command; `TabInputTextMerge` is proposed | Cannot be depended on; build our own merge UI |
| Pinned annotate gutter column | real gutter holds one small icon, no text | Approximate with `before` attachments; accept horizontal-scroll compromise |
| Positional right-click popup menu | no `showContextMenu(x, y, …)` API exists | Native menus only via `contributes.menus`; in-webview menus are our own DOM |
| Custom modal dialog with fields | `showInformationMessage({modal:true})` takes a string and button labels only | Multi-field dialogs must be QuickPick chains or webviews |
| Dock a view to an arbitrary location | `viewsContainers` targets `activitybar` or `panel` only | No secondary-sidebar contribution |
| Background thread using the API | `worker_threads` cannot `require('vscode')` | Parse off-thread, marshal results back |

> **REQ-ARC-010 (MUST)** — Commit graph is a webview
> **Requirement:** The commit graph MUST be rendered in a `WebviewView`. It MUST NOT be
> attempted with `TreeView`, which cannot draw edges between rows.
> **Acceptance:** The graph view is registered via `contributes.views` with `"type":
> "webview"`; lanes, merge edges and ref chips render.
> **Tests:** `IT-LOG-001`, `E2E-LOG-001`, `UT-ARC-010`

> **REQ-ARC-011 (MUST NOT)** — No proposed APIs
> **Requirement:** `package.json` MUST NOT contain an `enabledApiProposals` key, and no
> source file may reference `SourceControlHistoryProvider`, `SourceControl.actionButton`,
> `SourceControlInputBox.validateInput`, `registerTimelineProvider`, or `TabInputTextMerge`.
> **Rationale:** Proposed APIs work only in Insiders with `--enable-proposed-api` and are
> not publishable to the Marketplace.
> **Acceptance:** A build-time lint rule fails the build if any of those identifiers or the
> manifest key appear.
> **Tests:** `UT-ARC-011`

> **REQ-ARC-012 (MUST NOT)** — No undocumented commands
> **Requirement:** The extension MUST NOT call `_open.mergeEditor` or any other
> underscore-prefixed VS Code command.
> **Rationale:** These carry no compatibility guarantee and can change shape or disappear
> in any release.
> **Acceptance:** A lint rule rejects `executeCommand` calls whose first argument is a
> string literal beginning with `_`.
> **Tests:** `UT-ARC-012`

> **REQ-ARC-013 (MUST NOT)** — No CSS injection through `textDecoration`
> **Requirement:** Decoration render options MUST NOT smuggle additional CSS declarations
> (`position`, `background-image`, `border-radius`, …) through the `textDecoration`
> string. Only documented `ThemableDecorationAttachmentRenderOptions` fields may be set.
> **Rationale:** the trick works only because the renderer applies
> the value unvalidated, and it is not a supported contract.
> **Acceptance:** A lint rule rejects `textDecoration` values containing `;`.
> **Tests:** `UT-ARC-013`

### 3.2 Process architecture

```mermaid
flowchart TB
    subgraph EH["Extension host (Node, single-threaded)"]
        ACT["activate()"]
        REPO["Repository registry<br/>roots, refs, state"]
        GIT["Git process layer<br/>spawn, stream, cancel"]
        IDX["Commit index<br/>incremental, on-disk cache"]
        NATIVE["Native surfaces<br/>TreeView · decorations · status bar · QuickPick"]
        BRIDGE["Webview bridge<br/>typed postMessage protocol"]
    end
    subgraph WV["Webviews (isolated, CSP-locked)"]
        GRAPH["Commit graph"]
        MERGE["Three-way merge"]
        COMMITUI["Commit tool window"]
    end
    subgraph OS["Operating system"]
        GITBIN["git 2.x binary"]
        FSW["FS watcher on .git"]
    end

    ACT --> REPO
    REPO --> GIT
    GIT --> GITBIN
    GIT --> IDX
    IDX --> BRIDGE
    REPO --> NATIVE
    BRIDGE <--> GRAPH
    BRIDGE <--> MERGE
    BRIDGE <--> COMMITUI
    FSW --> REPO
```

> **REQ-ARC-020 (MUST)** — Domain layer free of `vscode`
> **Requirement:** All Git parsing, graph-layout computation, diff-hunk modelling and
> conflict modelling MUST live in modules that do not import `vscode`. The `vscode` API may
> only be touched from an adapter layer.
> **Rationale:** `vscode` exists only inside a running VS Code process; anything importing
> it cannot be unit-tested without a mock. This split is what makes tiers 1 and 2 of the
> test strategy possible.
> **Acceptance:** A lint rule forbids `import … from 'vscode'` under `src/core/**`. The
> unit test suite runs under plain Node with no VS Code download.
> **Tests:** `UT-ARC-020`

> **REQ-ARC-021 (MUST)** — Shell out to `git`, do not use `vscode.git` for history
> **Requirement:** Commit history, graph topology, blame, and diff content MUST be obtained
> by spawning the `git` binary directly and parsing its output. The `vscode.git` exported
> API MAY be used for live working-tree state and for repository discovery.
> **Rationale (verified):** `Repository.log()` defaults to 32 entries and carries no lane
> geometry; `Repository.blame()` returns raw unparsed porcelain. Neither is shaped for a
> graph.
> **Acceptance:** The graph renders correct topology for a repository with octopus merges
> and criss-cross merges.
> **Tests:** `UT-GIT-030`, (planned) `IT-LOG-010`

> **REQ-ARC-022 (MUST)** — Locate the git binary the same way VS Code does
> **Requirement:** The git executable MUST be resolved in this order: the extension's own
> `gongjubao.git.path` setting, then `git.path` from the `git` configuration section,
> then `PATH`. Resolution failure MUST surface an actionable error naming the setting.
> A change of either setting MUST resolve the executable again at once, without a reload: later
> git calls use the new one, Scalar (REQ-GIT-060) is looked for again beside it, and the output
> channel names the git and the scalar now in use; a setting that resolves to nothing keeps the git
> in use and says so.
> **Acceptance:** With `git.path` set to a non-existent path and no override, activation
> reports a single error notification with a "Open Settings" action. Setting
> `gongjubao.git.path` to another git makes the next `git --version` answer with that git's
> version, without a reload.
> **Tests:** `UT-GIT-001`, `IT-ARC-022`

> **REQ-ARC-023 (MUST)** — Stream, never buffer, unbounded git output
> **Requirement:** `git log`, `git blame` and `git diff` invocations MUST consume stdout as
> a stream and parse incrementally. Output MUST NOT be accumulated into a single string
> before parsing.
> **Acceptance:** Loading the log of a 100 000-commit repository does not exceed the memory
> budget in [REQ-PERF-003](#22-performance-and-scale).
> **Tests:** `UT-GIT-031`, `IT-PERF-003`, `UT-ARC-023`, `IT-ARC-023`

> **REQ-ARC-024 (SHOULD NOT)** — No Local History clone
> **Requirement:** The extension SHOULD NOT implement its own IDE-level change journal.
> VS Code's built-in Local History and Timeline already occupy that role.
> **Acceptance:** No requirement in this document depends on non-Git change tracking.
> **Tests:** `UT-ARC-024` (asserts no requirement id in the traceability report maps to a non-Git history feature)

> **REQ-ARC-025 (MUST)** — Cancellation is honoured end to end
> **Requirement:** Every operation that accepts a `CancellationToken` MUST propagate
> cancellation to the underlying child process by killing it, and MUST NOT leave orphaned
> `git` processes.
> **Observed:** a force push hung for minutes at "Pushing"; the same push at the
> command line took seconds. A pre-push hook that leaves a job in the background holds git's
> stdout and stderr after git has exited, and the run waited for the job, not for git.
> A mutation MUST end when git exits: when no output came for **1 s** after git exited
> (`OUTPUT_HELD_MS`; output after the exit starts the second again, up to **5 s** after the exit,
> `LATE_OUTPUT_MAX_MS`), the run MUST end with git's
> exit code, not as a cancel, and the Git console MUST say *"git exited; a process it started still
> holds its output"*. A read is not cut short: it ends when its output closes. A cancel that comes
> after git exited cancels nothing: the run MUST keep git's exit code and MUST NOT be reported as
> cancelled. When a consumer of the output still holds the stream then, the run MUST end at once
> without it, with git's exit code, as cancelled (its output was not read whole).
> Cancel sends SIGTERM to the child's process group and SIGKILL **400 ms** later (`TERM_GRACE_MS`),
> so the child is gone within 500 ms; a commit is the exception (REQ-TW-032: SIGINT, then SIGKILL
> after 10 s).
> **Acceptance:** Cancelling a long `git log` during a progress notification terminates the
> child process within 500 ms; no `git` process remains after the test. A child that exits 0 and
> leaves `sleep 20 &` holding its output ends in under 3 s with exit 0, not cancelled, and a
> cancel 100 ms after its exit leaves the result exit 0, not cancelled. A read whose consumer never
> settles, cancelled after git exited, ends at once with git's exit code.
> **Tests:** (planned) `IT-GIT-025`, `UT-ARC-025`

### 3.3 Webview contract

> **REQ-ARC-030 (MUST)** — Strict CSP
> **Requirement:** Every webview MUST set `Content-Security-Policy` with `default-src
> 'none'` and allow scripts/styles only from `${webview.cspSource}` with a per-load nonce.
> `localResourceRoots` MUST be restricted to the extension's `dist` directory.
> **Acceptance:** A test asserts the generated HTML contains a `default-src 'none'`
> directive and a nonce that differs between two loads.
> **Tests:** `UT-ARC-030`

> **REQ-ARC-031 (MUST)** — Typed message protocol
> **Requirement:** All extension↔webview traffic MUST go through a single discriminated-union
> message type shared by both sides at compile time. Unknown message kinds MUST be logged
> and discarded, never thrown on.
> **Acceptance:** A contract test enumerates every member of the union and asserts both a
> producer and a consumer exist.
> **Tests:** `UT-ARC-031`

> **REQ-ARC-032 (MUST)** — Theme parity
> **Requirement:** Webview styling MUST derive every colour from `--vscode-*` custom
> properties. No literal colour values may appear in webview CSS except `transparent` and
> `currentColor`.
> **Acceptance:** A lint rule over the webview stylesheets rejects hex, `rgb()` and named
> colours. The graph renders legibly in Light, Dark and High Contrast themes. The defaults of
> contributed colours are not stylesheets; [REQ-A11Y-010](#211-accessibility) governs them, with
> its exception for translucent overlays.
> **Tests:** `UT-ARC-032`, (planned) `E2E-LOG-020`

> **REQ-ARC-034 (MUST)** — Webview stack
> **Requirement:** Webview UI MUST be built with **Lit** for the surrounding chrome —
> filter chips, details panel, context menus, the interactive rebase editor — and with a
> **canvas** for the commit graph's lanes and edges. Lit MUST NOT be on the per-frame scroll
> path: row virtualisation and graph painting are plain TypeScript driving the canvas and
> absolutely-positioned rows.
> *"Webview UI MAY use **Lit** for the surrounding
> chrome — filter chips, the details panel, the interactive rebase editor — and MUST use a **canvas** for the
> commit graph's lanes and edges. Context menus are not webview chrome: a right-click menu is VS Code's own
> ([REQ-CMD-012](#182-menu-structure)) and a button's drop-down is the shared `.ij-menu`, plain DOM placed by
> `presentMenu` ([REQ-CMD-034](#182-menu-structure))."* The MUST NOT on the scroll path stands. Since
> moved the Log's commit menu, its one Lit element, to VS Code's menu, no webview imports Lit.
> **Rationale:** the panels are fiddly enough that hand-rolled DOM becomes the bulk of the
> work, but a reconciler in the scroll path is what makes a 250 000-commit graph stutter.
> Lit is chosen over Preact for its ~5 KB runtime, its lack of a virtual DOM, and because
> standard custom elements need no JSX build step beyond the esbuild pass already required.
> **Acceptance:** The webview bundle stays within the budget of
> [REQ-PERF-009](#22-performance-and-scale); a scroll-performance profile shows no Lit
> update on the frame path.
> **Tests:** `UT-ARC-034`, `E2E-PERF-002`

> **REQ-ARC-033 (SHOULD)** — Survive hiding
> **Requirement:** The graph webview SHOULD persist scroll position, selection, column
> widths and active filters through `getState`/`setState` rather than relying on
> `retainContextWhenHidden`.
> **Rationale:** `retainContextWhenHidden` holds the whole DOM in memory; for a
> 100k-commit graph that is expensive.
> **Acceptance:** Hiding and re-showing the graph view restores scroll offset within one
> row and preserves the selected commit.
> **Tests:** `E2E-LOG-021`, `UT-ARC-033`

> **REQ-ARC-035 (MUST)** — A page's script and stylesheet travel inside its HTML
> **Observed:** the merge page went dead for the rest of a window: `out/merge.js` reached
> it cut at byte 262144 (`Unexpected end of input`), every later load too, while the file on disk was whole.
> VS Code 1.145.2 serves webview resources through a service worker that stores each response in Cache
> Storage and answers later loads of the URL from it while the ETag is unchanged; a webview disposed while a
> file is streaming closes the stream cleanly after the 256 KiB chunks already sent, and the cut body is
> stored as if complete. A user closing a merge tab as it opens gets the same dead page in every later tab.
> **Requirement:** Every webview page MUST carry its script (`<script nonce>`, REQ-ARC-030's nonce) and its
> stylesheet (`<style>`) inside its HTML and MUST NOT load either by URL. A script holding `</script` or
> `<!--`, or a stylesheet holding `</style` or an `@import`, MUST be refused, not escaped.
> **Acceptance:** No page builds a webview URI or writes `src=` or a stylesheet link; every built page file
> can be inlined; IT-CNF-044's merge page speaks in the full `default` label.
> **Tests:** `UT-ARC-035`, `IT-CNF-044`

### 3.4 Activation

> **REQ-ARC-040 (MUST)** — Lazy activation
> **Requirement:** `activationEvents` MUST NOT contain `*`. Activation MUST be triggered by
> `onStartupFinished` plus `workspaceContains:.git`.
> **Rationale:** `vsce package` blocks `*` unless `--allow-star-activation` is passed.
> **Acceptance:** `vsce package` succeeds without `--allow-star-activation`. Opening a
> folder with no `.git` does not activate the extension.
> **Tests:** (planned) `IT-ARC-040`, `UT-PKG-005`

> **REQ-ARC-041 (MUST)** — Declare workspace trust posture
> **Requirement:** `capabilities.untrustedWorkspaces` MUST be declared. Because the
> extension executes the `git` binary against workspace content and honours repository-local
> configuration, it MUST declare `"supported": "limited"` at most, and MUST NOT start any
> program that the repository's configuration or attributes name, and MUST NOT write a file,
> except the extension's own files outside the repository and a file that the user chooses in
> a save dialog, while `workspace.isTrusted` is false. When it cannot switch such a program
> off, it MUST refuse the read with a message. The same applies to a repository whose folder
> is outside the workspace folders, until the user trusts it. The same applies to a
> repository whose git directory is elsewhere and does not name its folder, until the
> user trusts that folder. The same applies when one of these leads through a link to
> another place: `HEAD`, `index`, `config`, `packed-refs`, `refs`, `refs/heads`,
> `reftable`, `objects`, `logs`. The question MUST name each such place, and the yes
> MUST hold only for exactly these places. A place inside a named one counts as named.
> While git does not say where a repository is and no earlier answer holds, the
> extension MUST NOT change the repository and MUST show git's message. A linked
> worktree has the trust of the repository that holds its git directory. On Windows, git
> MUST NOT run in a repository that the user does not trust, because git can open paths
> on other computers that the repository names. The extension itself MUST NOT open such
> a path before that. A message MUST say so and offer to trust the folder.
> **Acceptance:** In an untrusted workspace, read-only surfaces (log, history, diff) work, but
> not on Windows, and every mutating command is disabled with an explanatory message.
> **Tests:** `IT-ARC-041` (trusted config), (planned) `IT-ARC-042` (untrusted config), `UT-ARC-041`

> **REQ-ARC-042 (MUST)** — Declare virtual-workspace posture
> **Requirement:** `capabilities.virtualWorkspaces` MUST be declared `false`. The extension
> requires a real filesystem and a real `git` binary.
> **Acceptance:** Opening a `vscode-vfs://` workspace shows the platform's "limited
> functionality" indicator and the extension does not activate its Git surfaces.
> **Tests:** (planned) `IT-ARC-043`

> **REQ-ARC-043 (MUST)** — Remote/`extensionKind`
> **Requirement:** `extensionKind` MUST be `["workspace"]`. The extension must run where the
> repository and the `git` binary are — inside the container, the SSH host, or the Codespace.
> **Acceptance:** Installed into a Dev Container, the extension operates on the container's
> repository, not the local machine's.
> **Tests:** checklist `MV-ARC-043` (`docs/checklists/MV-ARC-043.md`; `run.mjs` of its kit runs it off screen with Docker, not in CI), `UT-ARC-043` (the checklist's fixture only, not proof)

> **REQ-ARC-044 (MUST)** — Dump Diagnostics
> **Observed:** the extension appears stuck, and nothing says what it waits on.
> **Requirement:** The extension MUST contribute **GongJuBao: Dump Diagnostics**
> (`gongjubao.dumpDiagnostics`), which writes one JSON snapshot of what the extension waits
> on to the output channel *GongJuBao Diagnostics*, and changes no state. The snapshot has
> at least these sections:
> **git** — the foreground run count; how many background runs are waiting for the foreground
> to go idle, and for how long; every
> running process (argv redacted as the Git console redacts it, working directory, intent, age,
> and `exitedMsAgo` when git has exited but the consumer of its output has not finished); and
> each repository's mutate queue (label, waiting and running milliseconds);
> **the Log** — whether it is resolved, visible and live, a pending reveal, rows loaded and
> shown, busy, paging, a queued reload, the depth of its work chain and the age of its current
> task, and each parked stream (delivered, buffered, ended, healthy, git parked, reader
> waiting, age);
> **blame** — every running blame with its age, and the annotated documents;
> **the webviews** — the last message each way, with its age, for the Log, History and the side-by-side view
> views;
> **repositories** — each one's operation and branch.
> A section whose report throws MUST be written as its error and the others MUST still appear.
> **Constraint:** the snapshot carries no credential (command lines are redacted as the Git
> console redacts them, [REQ-GIT-023](#43-process-execution)) but it **does name
> directories and branch names**, and it goes nowhere: it stays in the output channel until
> the user copies it.
> **Acceptance:** Run in a window, the command writes one snapshot with those sections. A git
> run whose output consumer never finishes shows as running with `exitedMsAgo` set (the stuck
> shape suspects). A section made to throw appears as its error beside the others.
> **Tests:** `IT-ARC-044`

> **REQ-ARC-045 (MUST)** — The WSL companion's answers are data
> **Provisional (companion step 2):** the documentation agent writes this requirement in full
> with the companion.
> **Requirement:** In a remote session GongJuBao MAY ask the GongJuBao Companion, a first-party
> extension on the local side, for the active theme and the installed grammars, and (the
> owner's choice A, companion 1.1) for the active file icon theme: its associations and its fonts' bytes
> (`gongjubaoCompanion.iconTheme`) and the definitions of the ids the Changes page names, at most 500 a
> call (`gongjubaoCompanion.icons`). Every answer MUST be checked before use (protocol number, shapes,
> sizes, colours, names) and refused, never trusted, when it is not plain data within those bounds; an
> icon MUST be a base64 `data:` URI of an SVG, PNG, JPEG or GIF image, or a character in a font whose id is
> letters, digits, `_` and `-`, with an `#rgb` colour and a size of a number and a unit of at most twice a
> row, holding no control, bidi or default-ignorable character or lone surrogate; a malformed icon is null
> rather than its whole answer. One icons answer's images MUST stay within 4 MiB in all, as built and as
> read, the images held for one icon theme within 16 MiB, and a theme's
> fonts within 8 MiB, the page MUST be sent each definition and the fonts once, and this side's own icon
> theme MUST pass the same checks. GongJuBao
> MUST write the `@font-face` rules itself from the fonts' bytes. The companion MUST read only inside the
> contributing extension, images at most 512 KiB and fonts at most 4 MiB. A companion without the icon
> commands MUST NOT be taken for absent: the colours still come from it and the icons from this side.
> When no companion answers in a remote session, GongJuBao MUST say so once per session with three buttons:
> **Install** installs `wireless-cable.gongjubao-companion` from the editor's extension gallery, **Show in
> Marketplace** opens its page there, and **Not now**. When the gallery cannot do this, GongJuBao MUST log why
> and open the companion's GitHub release page. After an install GongJuBao MUST wait up to 10 s until the companion
> answers and then ask it again for the views, without a reload; a companion still not found then MUST be said,
> with a button that reloads the window.
> **Acceptance:** Each parser accepts a well-formed answer and refuses each malformed one; through the
> companion the Changes page draws the icons the local path draws; without a companion, Install runs the
> gallery install by the id, a failed install opens the release page, and after an install the views are
> coloured through the companion with no reload.
> **Tests:** `UT-ARC-045`, `IT-ARC-045`

## 4. Git engine and repository model

### 4.1 Repository discovery

> **REQ-GIT-001 (MUST)** — Discover every root in the workspace
> **Reference implementation:** VCS roots are registered per directory (Settings | Version Control |
> Directory Mappings) and the Log tab shows a combined log across all of them.
> **Requirement:** On activation the extension MUST discover every Git working tree
> reachable from the workspace folders. Discovery MUST descend *into* a discovered
> repository and keep looking, because a repository nested inside another repository's
> working tree is an ordinary independent repository, not necessarily a submodule.
> Discovery MUST be bounded by a configurable maximum depth and by the exclusion globs of
> [REQ-GIT-002](#41-repository-discovery), and MUST NOT descend into `.git` directories.
> **Dot-directories are not walked, and the ceiling is a
> setting.** A reporter's monorepo spent its entire 20 000-directory budget and surfaced one
> repository of many — the output read *"1 repositories in 20000 directories … stopped at the
> directory ceiling"*. Two things follow. Discovery MUST NOT descend into a directory whose
> name begins with `.`, because caches and tooling are not where repositories live and every
> one walked is budget not spent where they are; the exception is a repository added by hand,
> which [REQ-GIT-002](#41-repository-discovery) already requires and which MUST be resolved
> directly rather than by walking to it. And the directory ceiling MUST be configurable, so a
> tree larger than the default can raise it rather than silently losing repositories.
> Whatever the walk passes over — an exclusion, a dot-directory, a symlink it will not follow,
> a directory it cannot read, a `.git` it cannot resolve — MUST be reported with its reason,
> because every one of them was previously silent and a user could see only the absence.
> **Requirement:** Besides descending, discovery MUST ask each
> workspace folder for the working tree that **contains** it (`git rev-parse --show-toplevel`,
> run in that folder) and register that repository with its real root, even when the root
> lies **above** the workspace folder: it is listed in Repositories and the Log with the
> status of **every file of the repository**, including files above the workspace folder
> ([REQ-GIT-030](#44-nested-repositories-and-the-unified-working-set)), and every operation
> (commit, branches, history), as any discovered repository is — the reference implementation's behaviour for a
> VCS root. A
> containing repository is an ordinary repository once registered: it can be disabled like any
> other, and [REQ-GIT-031](#44-nested-repositories-and-the-unified-working-set)'s innermost-wins
> rule and [REQ-GIT-006](#41-repository-discovery)'s nesting are unchanged. A workspace folder
> that is inside no working tree registers nothing extra.
> **Two further rules:** the containing working tree is asked for only when
> no repository sits at the workspace folder itself, so a rescan stays at one git process per
> repository; and a containing repository that **ignores the workspace folder**
> (`git check-ignore`) is **not registered**, since it does not cover those files.
> **Registered silently, with one hard floor:** a
> containing repository whose root lies above the workspace is registered without asking, and
> is read-only until the user trusts it; one message for each window offers this until the
> user answers. The floor: a root that is the user's **home directory** or a
> **filesystem root** is never registered automatically — a home-directory repository is the
> lure where Stash removes every untracked file — and can only be added by hand
> ([REQ-GIT-002](#41-repository-discovery)); the output channel says so once, naming the root.
> opening a folder four levels below the
> repository root showed no git at all; the repository that covers the files is expected, with
> every operation, even though its root lies outside the workspace.
> **Acceptance:** In a workspace containing `a/.git`, `a/vendor/sdk/.git` (untracked by
> `a`, with no `.gitmodules` entry) and `docs/.git`, all three are discovered. A workspace
> folder at `repo/a/b/c/d`, with `.git` only in `repo`, lists `repo` in Repositories and the
> Log and, after the user trusts the repository, a change to a file under `d` can be committed
> from the Commit tool window. A change to `repo/x.txt`, outside the workspace folder, appears in Changes and can
> be staged and committed. A workspace under a repository whose root is the home directory, or `/`, registers
> nothing automatically and the output channel names the root once; adding that root by hand
> in Repositories works. A workspace folder inside a directory its containing repository
> ignores registers nothing extra.
> **Tests:** `UT-GIT-001`, (planned) `IT-GIT-002`, (planned) `IT-GIT-008`, `IT-GIT-001`, `IT-GIT-040`

> **REQ-GIT-002 (MUST)** — A persisted repository registry
> **Reference implementation:** the project's VCS root list is persisted — it is written to a project settings file.
> **Requirement:** The repositories in use MUST be persisted in a workspace-local registry
> recording, per repository, its path, whether it was auto-discovered or added by hand, and
> whether it is enabled. The registry MUST be JSON or YAML per
> [REQ-SET-004](#191-contribution-rules) and MUST NOT be XML. Users MUST be able to disable
> a discovered repository and to add one discovery missed. Exclusion globs MUST be
> supported. A disabled or excluded repository MUST NOT be scanned, watched or shown, and
> no `git` process may be spawned against it. Before a repository outside the workspace
> folders is added, the extension MUST ask if the user trusts it. The answer MUST be kept for
> its path.
> JSON only. The `repositories.registryFormat` setting offered
> `yaml` and wrote JSON whatever it said; it is removed rather than given a YAML parser, so a
> hand-edited registry cannot silently misparse. The exclusion globs are the
> `repositories.exclude` setting together with the registry's own `exclude` list.
> **Acceptance:** Disabling a repository removes it from every surface after a refresh and
> spawns no git process; the registry round-trips unchanged through a window reload; the
> written file parses as JSON.
> **Tests:** `UT-GIT-002`, `IT-GIT-003`, (planned) `IT-GIT-007`

> **REQ-GIT-003 (MUST)** — Handle worktrees and separate `.git` files
> **Requirement:** A `.git` entry that is a *file* containing `gitdir:` MUST be resolved to
> the real git directory. Linked worktrees MUST be treated as first-class repositories.
> **Acceptance:** A repository created with `git worktree add` shows its own HEAD, its own
> status, and its own log.
> **Tests:** `UT-GIT-003`, `IT-BRN-040`

> **REQ-GIT-006 (MUST)** — Nesting is ordinary, not exceptional
> **Requirement:** A repository nested inside another repository's working tree MUST be
> treated as a peer of its host, with its own HEAD, status, log, staging area and branch
> set. The extension MUST NOT require it to be a submodule, MUST NOT require a `.gitmodules`
> entry, and MUST NOT require it to be listed in the host's index.
> **Acceptance:** `a/vendor/sdk` with its own `.git` and no relationship to `a` other than
> location shows its own branch in the status bar when its files are focused, and its own
> commits in the log.
> **Tests:** (planned) `IT-GIT-008`, (planned) `IT-GIT-009`

> **REQ-GIT-007 (MUST)** — Repositories appear and disappear at runtime
> **Requirement:** Cloning into the workspace, running `git init` in a subdirectory, or
> deleting a `.git` directory MUST update the registry and every surface without a window
> reload. A repository that disappears MUST be removed cleanly, cancelling its in-flight
> operations and disposing its watchers.
> **Acceptance:** `git init sub/` in a terminal makes `sub` appear within 2 s; `rm -rf
> sub/.git` makes it disappear with no orphaned watcher or git process.
> **Tests:** (planned) `IT-GIT-011`, (planned) `IT-GIT-012`

> **REQ-GIT-057 (SHOULD)** — Open a bare repository
> **Requirement:** *Add Repository…* in the Repositories view
> (`gongjubao.addRepository`) MUST accept a **bare repository** (a folder with `HEAD`, `objects/` and
> `refs/` and no working tree, as `git clone --bare` or `git init --bare` makes), and register it in the
> registry ([REQ-GIT-002](#41-repository-discovery)) as added by hand. Discovery does not find one (it
> needs a `.git` entry, [REQ-GIT-001](#41-repository-discovery)) and MUST NOT start to: a bare repository
> is only ever added on purpose. Every git call against it MUST pass `--git-dir=<path>` explicitly and
> never rely on git's implicit discovery, so it opens and works when `safe.bareRepository=explicit` is in
> force (global, system or `-c`), the default planned for Git 3.0 ([REQ-GIT-054](#41-repository-discovery)).
> **Features that apply** (they read refs and objects, or talk to a remote): the Log and History of any
> branch, the branches and tags lists and their actions that move no working tree (create, rename,
> delete, tag), remotes (add, edit, remove), Fetch and Push, Show Commit and Compare Branches (revision
> against revision), the repository settings page, Scalar and Unshallow where they apply.
> **Features that do not** (they need a working tree or an index): the Changes view, Commit, Stage and
> Unstage, Rollback, Stash, diff or blame against the working tree, Checkout, Merge, Rebase,
> Cherry-Pick, Revert, Reset, Pull (it merges into the working tree; Fetch stays) and the sparse
> checkout. None of these is shown for a bare repository, or where a menu is shared with working-tree
> repositories it is hidden; a command run on one by id is refused with *"<name>
> is a bare repository (no working tree)"* and spawns no git process.
> **How the UI says so:** the Repositories view row carries a *bare* description and a distinct codicon,
> its tooltip says *"Bare repository — no working tree; Changes and Commit are not available"*, the Changes
> tree shows no node for it, and the status bar branch item is not offered for it. A bare repository
> that later gets a working tree (`core.bare=false`, or `git worktree add` from it) is re-read on the
> next refresh and treated as what it now is.
> **Safety:** a folder that is not a git repository, or a repository with a working tree, is refused by
> *Add Repository…* with git's own reason, as today. Nothing is written in the bare repository by adding
> it.
> **Acceptance:** With `safe.bareRepository=explicit` set globally and a `git clone --bare` fixture,
> *Add Repository…* registers it; the Log shows its commits, the branch and tag lists show its refs, a
> Fetch from its remote and a Push to it from a clone succeed, and every git call in the run line carries
> `--git-dir=`. The Changes view lists nothing for it, Commit, Stage, Checkout and Pull are not offered
> and a forced `gongjubao.commit` on it is refused with the message above, with no git process spawned.
> Its row shows the *bare* description and tooltip. Without `safe.bareRepository` set the same holds.
> **Status:** not started, built later; work package `WP-5.70`.
> **Tests:** (planned) `UT-GIT-057`, (planned) `IT-GIT-057`, (planned) `E2E-GIT-057`

> **REQ-GIT-004 (SHOULD)** — Detect submodules, do not pretend to manage them
> **Reference implementation:** submodules are registered as project roots; there is no first-class
> submodule UI, and no `submodule.*` key exists in the Git message resources (verified).
> **Requirement:** Submodule working trees SHOULD be discovered as ordinary repositories.
> The extension SHOULD NOT offer submodule-specific operations it cannot perform safely.
> **Acceptance:** A repository with two submodules shows three repositories in the
> registry, each with its own HEAD.
> **Tests:** (planned) `IT-GIT-004`

> **REQ-GIT-005 (MUST)** — Bare, shallow and empty repositories degrade gracefully
> **Reference implementation:** annotations warn *"Annotations might be inaccurate in the shallow
> repository"* (verified, `annotate.repository.is.shallow`) and an `Unshallow repository`
> action exists (verified, `Git.Unshallow`).
> **Requirement:** A repository with no commits, a shallow clone, or a detached HEAD MUST
> NOT throw. Shallow repositories MUST show a persistent, non-modal warning on blame and
> log surfaces, and MUST offer an "Unshallow repository" action.
> The warning is the Log view's header description while any
> repository it shows is shallow, and a status-bar item while the active editor's annotations
> belong to a shallow repository, whose click is Unshallow. Until then it was one line in the
> output channel at activation.
> **Acceptance:** `git init` with zero commits opens the log with an empty-state message,
> not an error. `git clone --depth 1` shows the shallow warning.
> **Tests:** `UT-GIT-005`, `IT-GIT-005`, `IT-GIT-006`, `IT-BLM-010`

### 4.2 State model and refresh

> **REQ-GIT-010 (MUST)** — Single source of truth for repository state
> **Requirement:** Each repository MUST be represented by exactly one state object holding
> HEAD, upstream, refs, in-progress operation (merge / rebase / cherry-pick / revert /
> bisect), working-tree status, stash list and worktree list. Every UI surface MUST read
> from it and MUST NOT issue its own status queries.
> **Acceptance:** Opening the log, the commit view, the branch popup and the status bar
> simultaneously spawns exactly one `git status` per refresh cycle.
> **Tests:** (planned) `IT-GIT-010`, `UT-GIT-010`

> **REQ-GIT-011 (MUST)** — Watch the right files
> **Requirement:** State MUST be invalidated on changes to `.git/HEAD`, `.git/refs/**`,
> `.git/packed-refs`, `.git/index`, `.git/MERGE_HEAD`, `.git/REBASE_HEAD`,
> `.git/rebase-merge/**`, `.git/rebase-apply/**`, `.git/CHERRY_PICK_HEAD`,
> `.git/REVERT_HEAD`, `.git/BISECT_LOG`, and `.git/logs/HEAD`.
> `.git/config` is watched as well. Remotes are defined there, and
> whether a repository has one decides whether Open on Remote and Copy Link to Remote are
> offered (REQ-EDT-051/052); git writes it rarely, mostly when a remote or an upstream changes.
> **Acceptance:** A `git commit` run in an external terminal updates the log, the status
> bar branch widget, and the commit view within 2 s without user action.
> **Tests:** `IT-GIT-011`, `UT-GIT-011`

> **REQ-GIT-012 (MUST)** — Coalesce refresh storms
> **Requirement:** Filesystem events MUST be debounced. A rebase that rewrites 200 commits
> MUST NOT produce 200 refresh cycles.
> **Acceptance:** An interactive rebase over 200 commits triggers at most 5 full state
> refreshes.
> **Tests:** (planned) `IT-PERF-010`, `UT-GIT-012`

> **REQ-GIT-013 (MUST)** — Detect in-progress operations and surface them
> **Reference implementation:** the VCS widget exposes `Continue Rebase` / `Abort Rebase` / `Skip Commit`,
> `Abort Merge`, `Continue Cherry-Pick` / `Abort Cherry-Pick`, `Abort Revert` (verified,
> group `GitMergeRebaseWidgetGroup`).
> **Requirement:** When a repository is mid-merge, mid-rebase, mid-cherry-pick or
> mid-revert, the extension MUST display a persistent indicator offering exactly the
> continue/abort/skip actions valid for that state, and MUST NOT offer actions that git
> would reject.
> **Acceptance:** During a paused rebase the indicator offers Continue / Abort / Skip and
> does not offer Abort Merge. During a paused merge it offers Abort Merge and does not
> offer Skip.
> a cherry-pick
> also offers **Skip Commit** (`git cherry-pick --skip`, which git accepts since 2.23): below git 2.45 a pick made
> empty stops (REQ-APL-022), and Continue cannot end that stop.
> Before Abort or Skip runs, the extension MUST name the files whose changes git will discard and MUST keep a copy of each regular file. For a rebase, these are all tracked files with a change, staged or not. When the extension cannot tell if git keeps the changes of a file, it names the file.
> **Acceptance:** During a paused rebase, with an unstaged edit in a file that the rebase did not touch, Abort Rebase
> and Skip Commit name the file, and a `refs/gongjubao/backup/` ref holds the edit.
> **Tests:** `IT-GIT-013`, (planned) `IT-APL-030`, `IT-CNF-003`, `UT-GIT-013`

> **REQ-GIT-014 (MUST)** — Refresh on a working-tree change, not only on a `.git` change
> **Observed (v0.1.0):** editing or creating a file changed nothing in any surface until
> the window was reloaded. [REQ-GIT-011](#42-state-model-and-refresh) watches the paths under the git
> directory that invalidate *repository* state — `HEAD`, `index`, `MERGE_HEAD` — and an
> ordinary edit touches none of them, so no refresh was ever triggered.
> **Requirement:** A change to a file in the working tree MUST invalidate the status the
> views are built from, on the same debounce as
> [REQ-GIT-012](#42-state-model-and-refresh), and MUST NOT require a reload. The watch MUST exclude the
> git directory itself, so a refresh cannot retrigger itself, and MUST respect
> `files.watcherExclude` so a large `node_modules` does not make the extension the reason a
> workspace is slow.
> **Acceptance:** With no reload: saving an edit moves the file into Unstaged; creating a
> file makes it appear under Unversioned; deleting one removes it. A repository with 50,000
> ignored files under an excluded directory produces no refresh when they change.
> **Tests:** `UT-GIT-014` (the exclude set), `IT-GIT-014`

> **REQ-GIT-086 (MUST)** — A slow refresh finishes, and the user can force one
> **Observed:** on a repository with a 10 GB `.git` and a 40 GB working tree, changes took
> a long time to appear in the Changes view, and `git status` in a terminal made them appear. Measured on
> 40 000 files whose stat data had gone stale: our status, a read with `GIT_OPTIONAL_LOCKS=0`, took 4 s
> every time, because it never writes the refreshed stat data back; one `git status` (or
> `git update-index --refresh`) wrote it and the next status took 30 ms. Each newer refresh cancelled the
> one in flight, and the watcher asks at most every 1.5 s, so no status finished while edits kept coming.
> **Requirement:** A refresh asked for while one runs for the same repository MUST NOT cancel it or run
> beside it: it MUST wait for it and then run once, shared by every ask made meanwhile, so a status slower
> than the debounce window finishes and a caller that asks after its own write is answered by a run that
> started after the write. Only removing the repository and closing the window cancel a refresh (and
> [REQ-GIT-040](#43-process-execution)'s deadline). **Refresh Changes** (`refresh` codicon, in the
> Changes view's title bar and the palette) MUST do what `git status` in a terminal does: write the stat
> data back, by running `git status` in every repository with optional locks allowed and without
> descending into submodules, which refresh as their own repositories (a mutation, so
> refused while the workspace is untrusted; git takes `index.lock` only to write, and writes nothing when
> another holds it), and then read every repository's state again, with the views' progress bar, whatever
> one repository's status did. A refresh still queued when the window closes MUST NOT start git, and what
> a refresh reads MUST land on the repository object current when git answers, not on one a rescan
> replaced meanwhile.
> **Acceptance:** With each status taking 3 s and a file written every 500 ms, a new file appears in
> Changes while the writes go on; after Refresh Changes a file whose stat data was stale is no longer
> listed by `GIT_OPTIONAL_LOCKS=0 git diff-files`, and `git ls-files -s` is unchanged; a refresh or rescan
> asked after a `git add`, whose status is held while another rescan replaces the repository objects,
> answers with the add.
> **Tests:** `UT-GIT-086`, (planned) `IT-GIT-086`

> **REQ-GIT-087 (SHOULD)** — Advice when git lacks its line's security release
> Git 2.25 stays the
> functional minimum, and a git without the latest security fixes is named, not refused.
> **Requirement:** At activation the extension SHOULD show one warning when the git in use is older than the
> latest security release of its line (2.50.2, 2.51.3, 2.52.1, 2.53.1, 2.54.1, 2.55.1, 2.56.1; a line below
> 2.50 counts as unpatched), comparing the patch number. The warning MUST be advice only: it names the
> version and the recommended releases, says the distribution may have backported the fixes, disables
> nothing, and offers **Don't Show Again**, after which it never shows again. The list of releases MUST live
> in one place in the code, and the README MUST name the same releases.
> **Acceptance:** git 2.53.0 and 2.25.0 are named, 2.53.1 and 2.57.0 are not; a gate without a patch number
> behaves as before.
> **Tests:** `UT-GIT-087`

### 4.3 Process execution

> **REQ-GIT-020 (MUST)** — Deterministic environment
> **Requirement:** Every `git` invocation MUST set `LC_ALL=C`, `GIT_OPTIONAL_LOCKS=0` for
> read-only queries, and `-c core.quotepath=false` so non-ASCII paths are returned
> literally. Interactive prompting MUST be disabled (`GIT_TERMINAL_PROMPT=0`) for
> non-interactive queries.
> **Acceptance:** A repository containing a file named `ü/ä.txt` shows that exact name in
> the changes tree on all platforms.
> **Tests:** `UT-GIT-020`, (planned) `IT-GIT-020`

> **REQ-GIT-021 (MUST)** — Use `-z` and NUL-delimited output wherever git offers it
> **Requirement:** `git status`, `git diff --name-status`, `git ls-files` and equivalents
> MUST be invoked with `-z`. Line-based parsing of paths is forbidden.
> Text from a repository MUST NOT be read as another value or another record. Where a format
> holds text that an author controls, NUL MUST separate the values and their number MUST be
> fixed. A record that does not fit MUST NOT be guessed.
> **Rationale:** paths may contain newlines.
> **Acceptance:** A tracked file whose name contains a newline is listed correctly. A commit
> whose author name, subject, file name or file content copies a record adds no row and
> changes no other value.
> Exception: `git log -L` prints the lines of the file as they are, also with `-z`. There, a
> revision starts only at U+001E at the start of a line, with a full object ID and a fixed
> number of values with NUL between them.
> **Tests:** `UT-GIT-021`, `IT-GIT-021`

> **REQ-GIT-022 (MUST)** — Bounded argument lists
> **Requirement:** Commands taking a path list MUST chunk arguments to stay under the
> platform command-line limit, and MUST use `--pathspec-from-file` where available.
> **Acceptance:** Staging 20 000 files succeeds on Windows.
> **Tests:** `UT-GIT-022`, `IT-GIT-022`

> **REQ-GIT-023 (MUST)** — Never leak credentials to logs
> **Requirement:** Command lines written to the Git console or to telemetry MUST have
> credentials in remote URLs redacted, in every message, log and diagnostic text, also a token in
> place of the user name.
> **Acceptance:** Pushing to `https://user:token@host/repo.git` writes `https://user:***@host/repo.git`
> to the console.
> **Tests:** `UT-GIT-023`

> **REQ-GIT-024 (MUST)** — Serialise mutating operations per repository
> **Requirement:** Mutating git commands MUST be serialised per repository. Two commands
> that both take `index.lock` MUST NOT be issued concurrently.
> **Observed:** a cancelled command that still waits in its repository's queue
> MUST end at once, as cancelled, and MUST NEVER start. Cancel MUST also end a command whose check before git has not
> ended. While a commit or push waits, its progress
> notification MUST say *"Waiting for git <first words of the command ahead> to finish…"*, with
> any credential redacted (REQ-GIT-023).
> When another program holds `index.lock`, `--continue` of a merge, cherry-pick or revert MAY be repeated for about 1.5 s, only
> while HEAD and the operation's files are as before the first try; `rebase --continue` MUST NOT be repeated.
> **Acceptance:** Triggering stage and commit in rapid succession never produces an
> `index.lock` error. A push queued behind a fetch that never ends, then cancelled, ends at once
> as cancelled, and is never spawned when the fetch ends.
> **Tests:** `IT-GIT-024`, `UT-GIT-024`

> **REQ-GIT-025 (MUST)** — Surface `git` failures verbatim
> **Reference implementation:** the `Console` tab logs every executed command and its output; balloons
> carry a `Show details in console` link (verified, `notification.showDetailsInConsole`).
> **Requirement:** A failing git command MUST produce an error notification with the git
> exit code and an action that reveals the full stderr in the Git console.
> **Acceptance:** A push rejected by a pre-receive hook shows the hook's message.
> **Tests:** (planned) `IT-NTF-010`

> **REQ-GIT-040 (MUST)** — A git read the extension waits on does not hold it for ever
> **Observed:** a window stopped refreshing and nothing said what it waited on.
> **Requirement:** A repository's `git status` refresh, and each step of the Log's work chain,
> MUST be stopped after **30 s** (one constant, `GIT_DEADLINE_MS`, named in the message; there
> is no setting). On a status stall the repository row (its description and tooltip) and the
> Log's header MUST say *"git status did not answer in 30 s"*; when `core.fsmonitor` is set it
> MUST be named with its origin — *"(core.fsmonitor is `<value>`, set in `<file>`)"*. On a Log
> step stall the header MUST say *"git did not answer in 30 s; the Log stopped waiting and
> tries again on the next refresh"*, and later reloads MUST run. The next refresh retries, and
> one that answers clears the message. A cancelled status run's partial output MUST NEVER be
> read as the state: a superseded refresh must not write a partial one.
> A Log page that fails MUST say why (*"the Log could not load: <error>; it tries again on the next refresh"*), clear its busy state, and the next refresh retries; a rejection is never swallowed by the work chain.
> **Acceptance:** With `core.fsmonitor` pointing at a hook that never returns, the repository
> shows the message within 31 s, naming `core.fsmonitor` and its file. With the hook removed, a
> refresh shows the branch again. A status run cancelled after partial output leaves the
> previous state unchanged.
> A Log page that throws shows that message and is not left busy; the next reload fills the rows.
> **Tests:** `IT-GIT-041`, `UT-GIT-040`, `IT-GIT-042`, `IT-GIT-043`, `E2E-GIT-042` (IT-GIT-041 is tier 2, its hook the control: on a build
> without the deadline no message ever appears; it runs with the deadline shortened to 2 s, which only a
> test host can do; UT-GIT-040 checks the 30 s, the message forms and the
> `--show-origin` parsing; IT-GIT-042 is a soak, off by default, run on demand with
> `GONGJUBAO_SOAK=1`, and so is IT-GIT-043, the same on the `large` label with the view hidden mid-reload;
> E2E-GIT-042 cycles it in the real window, its control a held `git status` that the busy check must see)

### 4.4 Nested repositories and the unified working set

The reference implementation discovers every Git root beneath the project and presents them as **one working
set**: the changes view is a single path-shaped tree, and one Commit action produces as many
commits as there are affected roots, each carrying the same message. Nested roots are
ordinary independent repositories — a vendored checkout, a scratch clone, a docs repo inside
an app repo — not only submodules. That model is reproduced here; its serialisation is not
([REQ-SET-004](#191-contribution-rules)).

```mermaid
flowchart TB
    subgraph WS["One workspace · one changes tree"]
        direction TB
        FA["app/src/main.ts"]
        FB["app/vendor/sdk/client.ts"]
        FC["docs/intro.md"]
    end
    subgraph RG["Repository registry"]
        direction TB
        RA["repo A — app/"]
        RB["repo B — app/vendor/sdk/<br/>nested, independent"]
        RC["repo C — docs/"]
    end
    MSG["Commit<br/>one message, one action"]
    FA -->|"innermost wins"| RA
    FB -->|"innermost wins"| RB
    FC -->|"innermost wins"| RC
    MSG --> CA["commit in A"]
    MSG --> CB["commit in B"]
    MSG --> CC["C skipped<br/>nothing included"]
    RA -.-> CA
    RB -.-> CB
    RC -.-> CC
```

> **REQ-GIT-030 (MUST)** — One unified path space
> **Requirement:** All discovered repositories MUST be presented through a single path
> space rooted at the workspace. Every surface that lists files — the changes tree, the
> conflicts list, the changed-files pane of a commit, search results — MUST address files by
> their workspace-relative path, never by a repository-relative path with the repository as
> an implicit prefix. A repository whose root lies **outside** every workspace folder
> ([REQ-GIT-001](#41-repository-discovery)) is admitted to the same path space
> through an **offset**: the folder's own path inside the repository (`a/b/c/d`). A file under
> the workspace folder keeps its workspace-relative path (`x.ts`) and is given to git as
> `a/b/c/d/x.ts`; git's paths are mapped back the same way. A change of that repository
> **above** the workspace folder (a `README.md` at its root) is listed in the changes tree
> like any other, addressed by its path **relative to the workspace folder**
> (`../../../../README.md` from `repo/a/b/c/d`), which cannot collide with a real workspace
> directory, and it can be staged and committed. That is so while **one** workspace folder is open: with several, a path through a
> folder's name (`name/../../x`) would normalise the name away, so files above a folder are
> **not listed**, and the first folder's offset is used (a known limit). A path that climbs
> out of the repository itself (`../../../../../etc/hosts`) resolves to nothing.
> Two workspace folders with the same name MUST have different first segments. A backslash is a separator on Windows
> only.
> **Acceptance:** A file at `app/vendor/sdk/client.ts` is displayed and copied as that path,
> not as `client.ts` under a repository node. With the workspace folder at `repo/a/b/c/d` and
> the repository at `repo`, a change to `d/x.ts` is shown as `x.ts` and staged as
> `a/b/c/d/x.ts`; a change to `repo/README.md` is listed as `../../../../README.md`, and with
> a second workspace folder open it is not listed.
> **Tests:** `UT-GIT-030`, (planned) `IT-CMT-016`, `IT-GIT-031`, `IT-GIT-030`

> **REQ-GIT-031 (MUST)** — Innermost repository wins
> **Requirement:** A path MUST resolve to the innermost enabled repository containing it.
> Resolution MUST be a pure, unit-tested function of the path and the registry, and MUST be
> the single place this decision is made. No surface may re-derive it. A path lies in a
> repository only if it is inside that repository's real root: a repository at or above the
> workspace root does not claim an absolute path outside it.
> **Acceptance:** With repositories at `app/` and `app/vendor/sdk/`, the file
> `app/vendor/sdk/client.ts` resolves to the latter and `app/src/main.ts` to the former. A
> file outside every repository's real root, such as `/etc/hosts`, resolves to none.
> **Tests:** `UT-GIT-031` (table over nesting depths, ties, symlinks, trailing separators), `IT-GIT-031`

> **REQ-GIT-032 (MUST)** — A nested repository is not a change in its host
> **Requirement:** The working tree of a nested repository MUST NOT appear as changed,
> untracked or ignored content of its host. Where the host tracks the nested repository as a
> gitlink, only the gitlink itself may appear as a change in the host, labelled as a
> submodule pointer rather than as a file.
> **Acceptance:** Editing `app/vendor/sdk/client.ts` produces exactly one entry in the
> changes tree, attributed to repo B, and nothing attributed to repo A.
> The gitlink row stays with the host even when the nested
> repository is discovered (its path is that repository's root), labelled from git's own
> `submodule (new commits, modified content, untracked content)`.
> **Tests:** `UT-GIT-032`, `IT-GIT-032`, (planned) `IT-GIT-033`, `IT-GIT-031`

> **REQ-GIT-033 (MUST)** — Repository identity never hides a file
> **Requirement:** Repository identity MUST be rendered as a decoration on a row — badge,
> stripe, tooltip — in every tree and list except the Changes view, and MUST NOT be a
> mandatory grouping level there. In the Changes view the repository is a root row
> ([REQ-CMT-102](docs/requirements/field-batches.md#2939-repository-roots-in-the-changes-view)) and nothing else: a root
> MUST start expanded, so the user never has to expand a repository node to reach a file.
> **Superseded in part 2026-12-12.** It read: *"Repository
> identity MUST be rendered as a decoration on a row — badge, stripe, tooltip — and MUST NOT
> be a mandatory grouping level in any tree."* The Changes view now has a root per
> repository; the clause *the user MUST never have to expand a repository node* still holds.
> **Acceptance:** With three repositories and one changed file each, in the Log and the
> Branches view no repository is a level; in the Changes view each root is open and its file
> is in view with no click.
> **Tests:** (planned) `IT-GIT-033`, (planned) `IT-CMT-016`, (planned) `E2E-CMT-016`

> **REQ-GIT-034 (MUST)** — Operations fan out by content, not by selection
> **Requirement:** An operation invoked on a set of files MUST be dispatched to whichever
> repositories those files resolve to, and to no others. A repository with nothing in the
> set MUST be left untouched — not visited, not locked, not refreshed.
> **Acceptance:** Staging two files that live in two repositories runs `git add` in exactly
> those two, verified from the Git console.
> **Tests:** (planned) `IT-GIT-034`

> **REQ-GIT-035 (MUST)** — Per-repository state stays separate
> **Requirement:** The unified presentation MUST NOT merge per-repository state. HEAD,
> upstream, in-progress operation, stash list and branch set remain per repository, and any
> UI showing them MUST make clear which repository it is describing.
> **Acceptance:** With repo A mid-rebase and repo B clean, the in-progress indicator names
> repo A and offers continue/abort only for it.
> **Tests:** (planned) `IT-GIT-035`, (planned) `IT-EDT-014`

> **REQ-GIT-036 (SHOULD)** — Scale with repository count
> **Requirement:** Discovery, watching and refresh SHOULD stay within the budgets of
> [Performance and scale](#22-performance-and-scale) for at least 25 repositories in one workspace,
> refreshing them concurrently with a bounded worker pool rather than serially.
> **Acceptance:** A workspace of 25 small repositories refreshes within the status budget.
> **Tests:** (planned) `IT-PERF-036`

### 4.5 Object formats, Scalar, shallow and sparse repositories

Owner request of 2026-10-19: *"We also need scalar and sha256 support as git does and will do. Any
'future' options in git need to be supported by us."* The requirements here and
[the repository settings page](#193-the-repository-settings-page) answer it.

#### 4.5.1 SHA-256, reftable and what Git 3.0 changes

> **REQ-GIT-050 (MUST)** — The object format and the ref format come from the repository, never from a constant
> **Requirement:** The extension MUST work on a repository whatever its object format (`sha1` or
> `sha256`) and ref format (`files` or `reftable`). The hash width MUST be read from the repository
> (`git rev-parse --show-object-format --show-ref-format`, once per repository and kept with its
> state) and MUST NOT be assumed anywhere: not in a pattern (`{40}`, `{7,40}`), not in a constant
> (the empty tree id differs per format), not in a column width. Refs MUST be read and written only
> through git (`for-each-ref`, `rev-parse`, `symbolic-ref`, `update-ref`, `show-ref`); the extension
> MUST NOT open `.git/refs/*`, `.git/packed-refs` or `.git/HEAD` as files to learn a ref. The
> extension's watchers MUST NOT rely on `.git/refs` changing (a reftable repository has
> `.git/reftable/`, and `.git/HEAD` stays only as a stub); a ref change MUST still refresh the views.
> every feature works on sha256 and reftable repositories; no
> feature is "SHA-1 only" and none is hidden there.
> **Verified:** `git init --object-format=sha256 --ref-format=reftable` works;
> `git rev-parse --show-object-format --show-ref-format` prints `sha256` and `reftable`; a commit id
> is 64 hex digits; `.git` then holds `reftable/` and a `HEAD` file and no loose refs;
> `GIT_DEFAULT_HASH=sha256 GIT_DEFAULT_REF_FORMAT=reftable git init` gives the same;
> `git hash-object -t tree /dev/null` in a sha256 repository is
> `6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321` (the SHA-1 empty tree id does not
> apply there).
>
> | Place | Assumption |
> |---|---|
> | `src/core/blame/blame.ts:146` | porcelain header regex with `{40}` — blame breaks on sha256 |
> | `src/core/log/files.ts:94` | `EMPTY_TREE`, the SHA-1 constant |
> | `src/branches/manage.ts:389`, `src/rewrite/operations.ts:751` | SHA-1 width |
> | `src/diff/comparisons.ts:236` | `{40}` |
> | `src/core/diff/target.ts:26`, `src/core/log/details.ts:101`, `src/core/diff/two-way.ts:62` | SHA-1 width |
> | `src/core/diff/revision.ts:83` | `{7,40}` |
>
> **Acceptance:** Against a `sha256` + `reftable` repository made with the `Verified` command above,
> blame, the Log and its graph, file history, every diff entry point, branches, tags, stash, rebase,
> cherry-pick, revert and the conflict views run the same cases as in a SHA-1 repository and give the
> same results; a commit's abbreviated and full ids are shown at their real lengths; the empty-tree
> comparison of a root commit is correct in both formats. A test fails if a `[0-9a-f]{40}` literal, a
> 40-character hash constant, or a read of a file under `.git/refs` or `.git/packed-refs` appears in
> `src/`, apart from an allow-list entry that names the reason.
> **Tests:** (planned) `UT-GIT-050`, (planned) `IT-GIT-050`, (planned) `IT-BLM-050`

> **REQ-GIT-051 (MUST)** — Init and Clone offer the object format and the ref format
> **Requirement:** Initialize Repository and Clone MUST offer the object format (`sha1`,
> `sha256`) and the ref format (`files`, `reftable`), each preselected to what git itself would use
> (`init.defaultObjectFormat`, `init.defaultRefFormat`, the `GIT_DEFAULT_HASH` and
> `GIT_DEFAULT_REF_FORMAT` environment), and passed as `--object-format=` and `--ref-format=`.
> The preselection also follows `init.defaultRefStorageFormat` and `GIT_DEFAULT_REF_STORAGE_FORMAT` when the installed git reads them. For
> Clone, the object format is the remote's and is not asked for: the offer is the ref format only, and
> the object format is shown as detected (`git ls-remote` reports it; how, and from which git version,
> is to verify). A format the installed git does not know is not offered and the reason is stated
> (REQ-CI-003); which git version introduced `--object-format`, `--ref-format` and
> `--show-object-format` is **to verify** by the worker, not stated here.
> Init and Clone offer both, defaulting to git's own.
> **Acceptance:** Init with `sha256` + `reftable` creates a repository for which
> `git rev-parse --show-object-format --show-ref-format` prints `sha256` `reftable`; with
> `init.defaultObjectFormat=sha256` in the (fixture) global config the picker preselects `sha256`; on
> a git without the option the picker omits it and says why.
> **Tests:** `UT-GIT-051`, `IT-GIT-051`

> **REQ-GIT-052 (MUST)** — What the extension does not know is never rejected or corrupted
> **Requirement:** An unknown `extensions.*` key, an unknown config key, a ref format or object
> format added by a later git, and an unknown value of a known key MUST be passed through unchanged:
> the extension MUST NOT refuse to open the repository, strip or rewrite what it does not understand,
> or write `extensions.*` at all except as an edit the user made on the settings page. When git
> itself refuses a repository (an extension it does not support), the extension MUST show git's
> message verbatim (REQ-GIT-025) and mark the repository unusable rather than half-working. Any
> parsing of `git config` output MUST keep unrecognised sections and keys.
> **Acceptance:** In a repository whose config has `extensions.futureThing = 1` that the installed git
> ignores, and `[futureSection] futureKey = x`, every view opens, the settings page lists both, and
> after an edit of another key on the page `git config --local --list --show-origin` still lists both
> unchanged. In a repository git refuses, the Repositories view row says so with git's message.
> **Tests:** `UT-GIT-052`, `IT-GIT-052`

> **REQ-GIT-053 (MUST)** — A tier 2 label runs the suite on sha256 and reftable repositories
> **Requirement:** A tier 2 label (`sha256-reftable`, name to be settled) MUST run the integration
> suite against repositories created with `GIT_DEFAULT_HASH=sha256` and
> `GIT_DEFAULT_REF_FORMAT=reftable`, so that every fixture helper makes such repositories without
> test-by-test changes. A test that is SHA-1-specific by nature is tagged and excluded from that
> label with its reason. The label MUST be a control that can fail: a test in it asserts that the
> fixture repository really is `sha256` + `reftable` before anything else.
> **Acceptance:** The label runs green; with `GIT_DEFAULT_HASH` unset it fails its control test.
> **Tests:** (planned) `IT-GIT-053`, `CI-GIT-053`, `UT-GIT-053` (no SHA-1-only object-name pattern in the tier-2 suite)

> **REQ-GIT-054 (MUST)** — Ready for Git 3.0
> **Requirement:** Git's own `BreakingChanges.adoc` (shipped with git 2.56, in `/usr/share/doc/git-2.56.0`)
> plans for Git 3.0: SHA-256 default for new repositories (SHA-1 is not deprecated), reftable default,
> default branch `main`, `safe.bareRepository` default `all` → `explicit`, removal of grafts, of
> `$GIT_COMMON_DIR/branches/`, of `git whatchanged`, of `git name-rev --stdin`, of
> `core.preferSymlinkRefs`, and `core.commentString=auto`; `git checkout` stays. The extension MUST
> NOT rely on anything that list removes (no `whatchanged`, no `name-rev --stdin`, no grafts, no
> `branches/` remotes, no symlink refs, no assumption that the comment character is `#`: the commit
> message editor and rebase todo MUST honour `core.commentString` / `core.commentChar`, and MUST honour
> `core.commentString=auto` while the installed git supports it (deprecated, removed in Git 3.0)), MUST NOT assume `master` anywhere a default branch name is needed, and MUST open a bare repository
> added by hand when `safe.bareRepository=explicit` is in force: that clause is
> [REQ-GIT-057](#41-repository-discovery), built later, and is not part of this
> requirement's acceptance.
> **Verified:** git warns that `core.commentString=auto` is deprecated and will be
> removed in Git 3.0; with `auto`, `git commit -F - --cleanup=strip` strips no line and `rebase -i` writes the
> todo's comments with `#`. `core.commentString` is read from git 2.45: built 2.44.4 ignores it in
> `commit --cleanup=strip` and in the rebase todo, 2.45.0 honours both (measured 2026-10-26); below 2.45 a
> multi-character `core.commentChar` makes every git command exit 128, git's own failure.
> **Acceptance:** A test greps `src/` for the removed commands and keys and fails on any use; a
> commit message with `core.commentString=auto` keeps its `#` lines and
> strips the lines git itself would. Whether the installed git accepts `core.commentString=auto`
> is to verify; the case is skipped with that reason on a git that does not.
> **Tests:** `UT-GIT-054`, `IT-GIT-054`

> **REQ-GIT-055 (SHOULD)** — SHA-1 and SHA-256 interoperability, when git ships it as stable
> **Requirement:** `extensions.compatObjectFormat` (a repository that knows both hashes) SHOULD be
> supported, ids shown in the repository's main format with the other format's id available (copy,
> tooltip), once git documents it as non-experimental. Until then nothing here is built, and a
> repository that sets the extension is handled by REQ-GIT-052.
> added when git ships it as non-experimental. Which git release
> that is, is not known today; the worker checks `git help --config` and the release notes.
> **Tests:** (planned) `IT-GIT-055`

> **REQ-GIT-056 (MUST)** — Upgrade a SHA-1 repository to SHA-256, swapped in place, the original kept as a backup
> **Requirement:** The repository context menu MUST offer **Upgrade to SHA-256** for a repository whose object
> format is `sha1`. Git has no in-place conversion (verified, git 2.56: `extensions.compatObjectFormat` "is
> not designed to be enabled by end users"), so the command converts into a new repository and swaps:
> (1) create `<name>.sha256-new` beside the repository with `git init --object-format=sha256` (ref format
> as the original's, or the user's choice); (2) copy history with `git fast-export --all
> --signed-tags=strip --reencode=no | git fast-import` (verified on git 2.56: converts history and
> annotated tags, `git fsck` clean, every commit id changes); (3) **verify** the new repository (below);
> (4) after **one confirmation**, move the original to `<name>.sha1-backup` beside it and the new
> repository to the original path; (5) check out the working tree, carry over what the list says, refresh.
> "swap in place, backup kept": convert, then move the original to
> `<name>.sha1-backup` beside it and put the new repository at the original path, after one confirmation.
> **Before that confirmation the extension MUST list everything that does not carry over**, per repository:
> signatures (stripped; the count of signed commits and tags); remotes, which stay SHA-1 so push and fetch
> fail with `fatal: mismatched algorithms: client sha256; server sha1` (verified) until the remote is
> converted (the remotes are kept in the new config, listed with that warning); submodule pointers;
> reflogs; stashes; hooks and local config (carried over, or listed when they cannot be: the list says
> which); ignored files such as build output (stay in the backup); other worktrees.
> **Refused**, with the reason shown, when the repository has uncommitted changes, untracked files, an
> operation in progress (merge, rebase, cherry-pick, revert, bisect), linked worktrees, or when the
> workspace is untrusted.
> **Verification before the swap (any failure stops, nothing swapped):** `git fsck` on the new repository
> reports nothing; every ref (branches, tags) of the original is present under the same name; for every
> commit, the tree contents of the new commit equal those of the original, compared commit by commit
> (path, mode and blob content, not ids). A scale ceiling is stated by the worker (the compare is linear
> in commits times changed paths) and a repository above it is refused before converting, not half done.
> **Safety:** the backup is never deleted by the extension, nor by any sweep of `refs/gongjubao`; a
> **Restore SHA-1 Backup** command (offered where a `<name>.sha1-backup` exists beside the repository)
> reverses the swap in one step; a failure or cancel at any step leaves the original untouched at its
> path (the `.sha256-new` folder is the only thing removed, and only if the extension created it in this
> run).
> **Open question:** renaming a folder VS Code has
> open (Windows file locks; the workspace folder moving under the window, watchers, the extension's own
> git processes); whether the swap must happen with the window closed or in a helper, and what the
> extension does to its own handles first.
> **Safety-critical:** the design is settled before implementation, and every git operation it runs is proven on
> real repositories before it ships.
> **Acceptance:** On a fixture SHA-1 repository with branches, an annotated tag, a merge and a signed
> commit: Upgrade lists the signature, the SHA-1 remote and the ignored files and changes nothing until
> confirmed; after it, the path holds a `sha256` repository, `<name>.sha1-backup` holds the original
> byte-identical to before (hash of its file listing), the tree compare passes for every commit, and
> Restore brings the original back. With a dirty tree, an untracked file, a rebase in progress or a linked
> worktree the command is refused and nothing exists beside the repository. A fault injected into
> `fast-import`, the verification and the rename each leave the original at its path unchanged.
> **Tests:** (planned) `UT-GIT-056`, (planned) `IT-GIT-056`

#### 4.5.2 Scalar

> **REQ-GIT-060 (MUST)** — Scalar, when it is installed
> **Requirement:** When `scalar` is on `PATH` (git 2.56 ships it; its commands are `clone`, `list`,
> `register`, `unregister`, `run`, `reconfigure`, `delete`, `diagnose`, `help`, `version` — verified), the
> repository context menu in the Repositories view MUST offer **Scalar: Register**, **Scalar:
> Unregister**, **Scalar: Reconfigure** and **Scalar: Run Maintenance** (a pick list of `scalar run`'s
> tasks, `all` last and never the default; `config` and `all` turn background maintenance on — on a
> repository registered without it they add the global `maintenance.repo` and call the OS scheduler,
> measured on git 2.56 — so while `gongjubao.scalar.backgroundMaintenance` is off they ask first, naming
> the scheduler effects and that the setting is off, and `config` says it sets the recommended keys
> again; while it is on they run without asking), each only where it applies (Register only for an
> unregistered repository, the others only for a registered one). Each is a mutating operation on
> that repository (REQ-GIT-024), shows the command and git's output in the Git console, and reports
> failure verbatim. Without `scalar` the entries are absent and the settings page (REQ-SET-036)
> says why. Presence is detected by running `scalar version` once at activation and after the `git.path`
> override changes (no new setting is added for it).
> - `scalar register` writes `scalar.repo` and `maintenance.repo` to the **global** config and about 27 keys
>   to the repository config. It also **rewrites the crontab** and runs `systemctl --user enable --now` for
>   three git-maintenance timers, writing unit files into `~/.config/systemd/user` (launchd or Task
>   Scheduler on other systems).
> - `scalar register --no-maintenance` writes `scalar.repo` only (global) and the 25 repository keys
>   without `maintenance.auto` and `maintenance.strategy`, and makes **no scheduler call**.
> - `scalar unregister` removes only the global entries, after either form; the scheduled timers stay.
> - `core.fsmonitor=true` (written by register) starts git's fsmonitor daemon for the repository on the
>   next `git status`; `unregister` leaves the key and the daemon.
> - `scalar clone` makes a partial clone (`blob:none`) and, without `--full-clone`, a cone sparse
>   checkout of the top-level files only; the working tree is `<enlistment>/src`.
> - `scalar run` takes the tasks `config`, `commit-graph`, `fetch`, `loose-objects`, `pack-files`, and `all`.
>   `scalar diagnose` also exists (not offered by this requirement).
> "maintenance on by default, make it a toggle in the
> settings". This replaces the project's 2026-10-19 choice of `--no-maintenance` by default with a
> second "with background maintenance" button.
> - The boolean setting `gongjubao.scalar.backgroundMaintenance`, default `true`, decides. On, Register
>   runs `scalar register --maintenance` (Scalar's `git maintenance start`: `maintenance.repo`,
>   `maintenance.auto`, `maintenance.strategy` and the OS scheduler); off, `--no-maintenance`. The
>   flag is always passed explicitly. The setting is not retroactive: turning it off does not stop
>   maintenance already scheduled (Unregister, or `git maintenance stop`, which stops it for every
>   repository), and turning it on does not schedule a repository already registered (Unregister and
>   Register it again).
> - Run Maintenance reads `scalar.repo` again before it runs and refuses a repository that is not
>   registered (`scalar run config|all` on one registers it and
>   schedules maintenance), saying "Run Maintenance was not started: {name} is not registered with
>   Scalar." with a Register button. After a run that was to schedule, a missing `maintenance.repo` is
>   reported as "Could not schedule background maintenance for {root}: {git's last line}." with Show Git
>   Console, not as a refusal by an OS scheduler that may not be installed. Dialogs name the
>   setting as the Settings editor does, "Scalar: Background Maintenance".
> - Register's confirmation has one button and lists exactly what this registration writes (the keys
>   and whether the global config is touched) and, on, the scheduler effects (crontab, systemd user
>   timers or the platform's equivalent), that Unregister does not remove them, and that turning the
>   setting off registers without; off, that the scheduler is left alone because of the setting and
>   that Scalar alone would turn maintenance on. No separate one-time notice: this confirmation already
>   names the scheduler and the setting on every registration.
> - The setting is `machine`-scoped (REQ-SET-002): it changes the OS scheduler of the machine git runs
>   on, so only the user's (or the remote's) settings count. VS Code ignores a `machine` setting in a
>   workspace's or folder's `.vscode/settings.json`, so a repository cannot switch scheduling on or off
>   for the user; `application` would not reach the remote host's settings.
> - `scalar unregister` already removes the repository from `maintenance.repo`, so `git maintenance
>   unregister` afterwards would do nothing. The OS timers are global, one set for every maintained
>   repository; only `git maintenance stop` removes them (crontab, `systemctl --user disable --now`,
>   `launchctl bootout`). So after unregistering a maintained repository: if other repositories remain in
>   `maintenance.repo`, the extension says the timers stay because N other repositories use them; only
>   when none is left does it offer **Stop Background Maintenance** (`git maintenance stop`).
> - The Register confirmation names that `core.fsmonitor=true` starts git's fsmonitor daemon for the
>   repository on the next `git status`, and that Unregister leaves the key and the daemon.
> - **Test isolation:** every Scalar test isolates `HOME`, `GIT_CONFIG_GLOBAL`, the user bus and the
>   scheduler (fake `crontab`, `systemctl`, `launchctl` binaries first on `PATH` plus
>   `GIT_TEST_MAINT_SCHEDULER`), so no test touches the developer's crontab, user units or global config;
>   a control test asserts the isolation before any Scalar call. Tests MUST NOT leave fsmonitor daemons
>   running (each test stops its daemon, `git fsmonitor--daemon stop`, and a check fails the label if one
>   survives; the check matches the text of `git fsmonitor--daemon status`, "is watching" or "is not
>   watching", because its exit code is not reliable: 0 was seen for a stopped daemon) and MUST NEVER run against a user's own repositories, only fixtures made for the purpose.
> **Acceptance:** With `scalar` on `PATH` and an ordinary repository, Register appears and, run, makes
> `scalar list` include the repository; the entry then offers Unregister, Reconfigure and Run
> Maintenance instead; with `scalar` absent none of the four appears. The default Register leaves the
> isolated crontab and systemd stubs uncalled and `maintenance.strategy` unset with the setting off; with
> it on (the default) the same Register calls them, and Run Maintenance `config`/`all` run without a
> confirmation, which they show only with the setting off; a `.vscode/settings.json` value of the setting
> is ignored; Unregister leaves them: with a second repository still in `maintenance.repo` it
> says the timers stay because 1 other repository uses them and offers no stop; with none left it offers
> "Stop Background Maintenance", which runs `git maintenance stop`.
> **Tests:** `UT-GIT-060`, `IT-GIT-060`

> **REQ-GIT-061 (MUST)** — Registered repositories are marked; Clone can use Scalar
> **Requirement:** A repository that `scalar list` names MUST be marked in the Repositories view (a
> description or icon decoration and a tooltip line, "Registered with Scalar"); the list is read at
> activation and after any Scalar operation, not on every refresh. Clone MUST offer "Clone with
> Scalar" when `scalar` is available, which runs `scalar clone <url> [<enlistment>]` and, because
> Scalar's layout puts the working tree in a `src` subfolder of the enlistment, opens `<enlistment>/src`
> Clone follows `gongjubao.scalar.backgroundMaintenance` as Register does (on, the default: `--maintenance`
> and the scheduler effects named; off: `--no-maintenance`; owner, 2026-10-27), and asks **sparse or full** before its
> confirmation (sparse is Scalar's default; full passes `--full-clone`), saying that sparse is a partial
> clone with only the top-level files checked out.
> **Verified:** `scalar clone` takes `--single-branch`, `-b`/`--branch`,
> `--full-clone`, `--[no-]src`, `--[no-]tags` and `--[no-]maintenance`.
> **Acceptance:** After a Scalar clone of a local fixture repository, the Repositories view lists
> `<enlistment>/src` marked as registered; `scalar unregister` followed by a refresh removes the mark.
> **Tests:** `IT-GIT-061`

> **REQ-GIT-062 (MUST NOT)** — `scalar delete` is not offered
> **Requirement:** The extension MUST NOT offer `scalar delete` (it deletes the enlistment folder).
> `scalar delete` stays out; removing a folder from disk belongs in
> the file manager.
> **Acceptance:** No command, menu entry or button of the extension runs `scalar delete`; a test greps
> the sources for it.
> **Tests:** `UT-GIT-062`

#### 4.5.3 Unshallow and sparse checkout from the repository menu

> **REQ-GIT-070 (MUST)** — Unshallow in the repository context menu
> **Requirement:** Right-clicking a repository in the Repositories view MUST offer **Unshallow
> Repository** when, and only when, that repository is shallow (`git rev-parse
> --is-shallow-repository` prints `true`; the flag is read with the repository's state). It runs the
> existing `gongjubao.unshallowRepository` command on that repository without asking which
> repository (REQ-GIT-005), keeping its progress notification and cancel. The fetch downloads the
> full history and can be large: the confirmation MUST say so before it starts.
> **Acceptance:** In a `git clone --depth 1` fixture the entry appears and, run, leaves
> `--is-shallow-repository` at `false` with the full history; in a full clone the entry is absent; a
> cancel leaves the repository as git leaves it (still shallow, no ref changed).
> **Tests:** `IT-GIT-070`

> **REQ-GIT-080 (MUST)** — Sparse checkout: a tree of every file and folder, in the main view
> **Requirement:** Right-clicking a repository whose sparse checkout is on
> (`core.sparseCheckout=true`; read with `git sparse-checkout list` and `core.sparseCheckoutCone`) MUST
> offer **Edit Sparse Checkout**, which opens an editor-area page (a webview, [Webview contract](#33-webview-contract)) titled with the repository, listing every path tracked at `HEAD` — including paths that
> are not checked out, which is the point — as a tree of folders and files. The tree is read with
> `git ls-tree` (not from the working tree) and loads one folder at a time. The page MUST also show
> the mode (cone or non-cone) and the always-included files in cone mode (see REQ-GIT-081).
> the tree opens in the main view (editor area), with checkboxes.
> **Verified (git 2.56.0):** `git sparse-checkout set` takes `--stdin`, `--[no-]cone` and
> `--[no-]sparse-index`. Which git version added `set --stdin` is to verify.
> **Acceptance:** In a sparse repository with `a/` checked out and `b/` not, the page lists `b/` and
> its files; `b/` is not ticked.
> **Tests:** (planned) `IT-GIT-080`, (planned) `E2E-GIT-080`

> **REQ-GIT-081 (MUST)** — Three states, and what is selectable in cone and non-cone mode
> **Requirement:** Each folder shows `[ ]` (nothing under it is selected), `[x]` (everything under it is
> selected) or `[-]` (something under it is selected but not everything), computed from its children,
> never stored. A click on `[ ]` or `[-]` selects the whole folder; a click on `[x]` clears it. Keyboard:
> Space toggles, arrow keys move and expand, and every checkbox has an accessible name stating the
> path and the state ("partly selected").
> in cone mode the checkboxes are on **folders only**; a file is listed
> with the state that follows its folder and cannot be ticked alone. In a repository already in
> **non-cone** mode, files get checkboxes too.
> **Rationale:** cone mode takes directories (`git sparse-checkout set --cone a/x` where `a/x` is a file
> fails with "'a/x' is not a directory", verified), and a cone always includes the files directly in
> every ancestor of a selected folder and in the root (`set --cone a/b` also checks out the files
> directly in `a` and at the root, verified). So the page lists those files as included by an ancestor,
> not as ticked, with the explanation on the page, and a folder that is only an ancestor of a selection
> is `[-]` while its own direct files are shown included.
> **Acceptance:** In cone mode with `a/b` selected: `a/b` is `[x]`, `a` is `[-]`, a sibling `c` is `[ ]`;
> the files directly in `a` and the root show as included with the stated reason and have no checkbox;
> no file under `a/b` has one. In non-cone mode a file under an unselected folder has a checkbox and
> ticking it makes its folder `[-]`.
> **Tests:** (planned) `UT-GIT-081`, (planned) `E2E-GIT-081`

> **REQ-GIT-082 (MUST)** — Confirm and Cancel stay at the top right, above the content
> **Requirement:** The page MUST show **Confirm** and **Cancel** buttons at its top right, fixed
> (`position: sticky` or fixed, over the scrolling tree, not in it), in view at every scroll position and
> at the narrowest supported editor width, not hidden by the tree or the preview, and reachable by
> keyboard first. Cancel closes the page without a git call; Confirm is disabled while nothing changed.
> Closing the editor with unconfirmed ticks asks before discarding.
> "a confirm, cancel button at the top right of that view, always in
> view hovering above the content".
> **Acceptance:** With a tree scrolled to its end, both buttons are inside the viewport and are the first
> two tab stops; a test fails if either's bounding box leaves the viewport at 400 px width.
> **Tests:** (planned) `E2E-GIT-082`

> **REQ-GIT-083 (MUST)** — Confirm shows what changes, and protects what would be lost
> **Requirement:** Confirm MUST first list what the new selection adds to and removes from the working
> tree (paths or folders with counts, the largest folders summarised), and ask once. A folder that
> would leave the working tree and holds **modified tracked files, untracked files or ignored files**
> MUST be named in that list as holding them, and MUST NOT be removed without an explicit choice: the
> default action is to keep that folder selected and apply the rest. What git itself does when
> `sparse-checkout` would remove such files is **to verify** (git keeps modified and untracked files
> and warns, as far as recalled; unchecked here) and the worker records the result next to the test.
> Nothing is changed in the repository before the user confirms.
> **Acceptance:** Deselecting `b/` that holds a modified tracked file, an untracked file and an ignored
> file lists all three under `b/`, and applying with the default choice leaves them on disk and `b/`
> selected; choosing to remove anyway removes only what git reports it removed, and the files are named
> in the console. Cancel at the confirmation leaves `git sparse-checkout list` and `git status` as they
> were.
> **Tests:** (planned) `IT-GIT-083`

> **REQ-GIT-084 (MUST)** — Applying the selection
> **Requirement:** Applying MUST run `git sparse-checkout set [--cone|--no-cone] --stdin` with the paths
> on standard input, one per line, NUL-free and never through a shell, keeping the repository's current
> mode and `--[no-]sparse-index` setting. It is a mutating operation (REQ-GIT-024) and failure leaves the
> repository as git leaves it, with git's message shown verbatim. After it, the working tree, the
> Changes view and the Log's file views refresh. If the repository's existing non-cone patterns hold
> anything the tree cannot express (negations, globs, patterns not matching one tracked path or folder),
> the page MUST show them as "patterns the tree cannot show", and applying MUST name the ones that
> would be lost and ask, rather than overwrite them silently. Paths with spaces, quotes, a leading dash
> and non-ASCII characters MUST round-trip.
> **Acceptance:** Selecting folders `a` and `b/c` in cone mode leaves `git sparse-checkout list` exactly
> `a` and `b/c`; a folder named `my dir` and one named `-x` apply and list correctly; a repository with a
> non-cone pattern `!/x/*.log` shows it as unrepresentable and the confirmation names it.
> **Tests:** (planned) `IT-GIT-084`

> **REQ-GIT-085 (MUST)** — Usable on very large trees
> **Requirement:** The tree MUST virtualise its rows (only the rows in view and a small margin are in the
> document), load a folder's children on expansion with a single `git ls-tree` per folder, and keep the
> `[-]` state of ancestors without loading unexpanded folders (counts and states come from the selection,
> not from walking the tree). Budget, on a tree of 1,000,000 tracked paths in the shape of a monorepo:
> first rows within 1 s, expanding a folder of 10,000 entries within 300 ms, scrolling without dropped
> frames, memory bounded by the rows in view plus the selection (measured by the worker, REQ-PERF).
> the budget is confirmed: 1 s to first rows, 300 ms per folder
> expansion, 1,000,000 paths.
> **Acceptance:** A generated fixture with 1,000,000 paths (a script, not committed) meets the budget on
> the reference machine, and a test fails if the page's row count in the document exceeds the viewport's
> by more than a fixed margin.
> **Tests:** (planned) `IT-GIT-085`, (planned) `E2E-GIT-085`

## 5. Tool window shell

### 5.1 What the reference implementation actually has

Verified from the action registry, the surfaces are split across two tool
windows plus several panes, not one:

| Surface | Action ID | Default shortcut |
|---|---|---|
| Git tool window (Log, Console, Worktrees, Stash) | `ActivateVersionControlToolWindow` | `Alt+9` / `⌘9` |
| Commit tool window | `ActivateCommitToolWindow` | `Alt+0` / `⌘0` |
| Branches pane | `Git.Log.Branches.*` group | — |
| Log tab | `Vcs.Show.Log` | — |
| Console tab | `Vcs.ShowConsoleTab` | — |
| Stash tab | `Git.Show.Stash` | — |
| Worktrees tab | `Git.Show.WorkingTrees` | — |
| Staging area | `Git.Show.Stage` | — |

### 5.2 Container layout

> **REQ-TW-001 (MAY)** — *Superseded in part by [REQ-TW-018](docs/requirements/field-batches.md#2924-where-the-containers-and-views-live) and [REQ-TW-019](docs/requirements/field-batches.md#2924-where-the-containers-and-views-live)*
> **Superseded 2026-09-08, by the specification's owner, on field evidence.** It read:
> *"The extension MUST contribute two view containers: a **Git** container holding Log,
> Branches, Worktrees, Stash and Console; and a **Commit** container holding the changes tree
> and commit message editor. Both MUST be contributable to either the Activity Bar or the
> Panel."* — with the acceptance *"Both containers appear in the Activity Bar and can be
> dragged to the Panel by the user."*
> **What was wrong with it:** two things, and only the second was a mistake. Its container
> *inventory* omitted History, which had to live somewhere and ended up in the Git container by
> default rather than by decision. Its *acceptance* required both containers to appear in the
> Activity Bar and made arranging them the user's job — which REQ-TW-018 reverses on the
> strength of *"I'd prefer if the extension does it for you"*.
> **What still holds, and is restated in the superseding requirements:** there are two
> containers, Git and Commit, and the extension contributes both. `WP-1.0` is closed and claims
> this id, so it is not deleted; it is demoted to the one level the parser treats as
> non-binding, and nothing in it governs.
> **Tests:** (planned) `IT-TW-001`, (planned) `E2E-TW-001` — retained, and now assert the arrangement REQ-TW-018, `UT-TW-001`
> requires rather than the Activity Bar placement this one did.

> **REQ-TW-002 (MUST)** — Independent activation commands
> **Requirement:** Commands `gongjubao.showGitToolWindow` and
> `gongjubao.showCommitToolWindow` MUST focus their container, and MUST toggle focus back
> to the editor if the container is already focused.
> **Reference implementation parity:** `Alt+9` / `Alt+0` behave as toggles.
> **Acceptance:** Pressing the bound key twice returns focus to the editor.
> **Tests:** (planned) `IT-TW-002`, `UT-TW-002`

> **REQ-TW-003 (SHOULD)** — The reference implementation's keys for the tool windows are offered, not taken
> **Measured:** `Alt+9` is
> VS Code's `openEditorAtIndex9` and `Alt+0` its `lastEditorInGroup`, both global.
> **Requirement:** The extension MUST NOT register `Alt+9` or `Alt+0` (`⌘9`/`⌘0` on macOS) by
> default, since they are VS Code's editor keys. The welcome page
> ([REQ-SET-020](#88-gongjubaos-views-everywhere-in-vs-code)) SHOULD offer them for the Git
> and Commit containers, naming the default each would replace, with a one-click bind that
> writes the user's `keybindings.json`.
> replaces the earlier requirement to ship them guarded by a `when`
> clause, which no clause could make safe: the keys are global. Follows the removal of
> the keymap profile (REQ-CMD-030).
> **Acceptance:** In a clean profile no binding of this extension takes `Alt+9` or `Alt+0`;
> the welcome page offers both, and its bind button adds the entry to `keybindings.json`.
> **Tests:** (planned) `E2E-CMD-003`, `UT-TW-003`

> **REQ-TW-004 (MUST)** — Repository scope is a filter, never a container
> **Reference implementation:** the Log shows a combined log across roots, with a coloured stripe per row
> and an optional `Root Names` column (verified, `Vcs.Log.ShowRootsColumnAction`).
> **Requirement:** Every surface MUST default to showing all enabled repositories combined.
> A scope filter narrowing to one repository MAY be offered; where it is, it MUST behave as
> a filter — applying it MUST NOT change the shape of any tree, and clearing it MUST restore
> the combined view exactly. No surface may require the user to pick a repository before it
> shows anything.
> **Acceptance:** With three repositories, the log shows commits from all three and the
> changes tree shows files from all three in one path-shaped tree, with no repository
> selected anywhere.
> **Tests:** `IT-TW-004`, `IT-LOG-030`, (planned) `IT-CMT-016`, `UT-TW-004`

> **REQ-TW-005 (SHOULD)** — Repository identity is a decoration
> **Requirement:** Where more than one repository is in use, every row that belongs to one —
> a commit, a changed file, a branch — SHOULD carry a stable colour stripe or badge
> identifying it, with the repository path in the tooltip, plus a toggleable `Root Names`
> column in the log. Colours MUST be stable across reloads and derived deterministically
> from the repository path, so two windows agree.
> **Acceptance:** Two repositories produce two distinct stripe colours, identical after a
> reload and identical in a second window on the same workspace.
> the Log's `Root Names` column
> is not toggleable: with more than one repository in the workspace the Log has a *Repository* column, first after
> the lanes, one width in every row, holding the repository's colour bar and name, the path in the tooltip; with one
> repository there is no column. `log.showRootNames` is removed.
> **Tests:** (planned) `UT-LOG-005`, (planned) `E2E-LOG-030`, `UT-TW-005`, `IT-TW-005`, `E2E-TW-005`

### 5.3 Console tab

> **REQ-TW-010 (MUST)** — Log every executed git command
> **Reference implementation:** the `Console` tab *"shows the results of executing VCS-related commands"*
> (verified, `vcs.console.toolwindow.display.name`).
> **Requirement:** The extension MUST provide a Console view that records, for every git
> invocation: timestamp, repository, the full argument vector (credentials redacted per
> [REQ-GIT-023](#4-git-engine-and-repository-model)), exit code, duration, and stderr.
> **Observed (v0.4.0):** *"In the GongJuBao Git Console I get `fatal: path
> '1234-build/bazel/platform/BUILD.bazel' exists on disk, but not in the index` … but this one
> exists and I can read the file."* It is `git show :0:<path>`, which VS Code's quick diff asks
> for on **every** file opened in a repository — so it runs for files that are not in the index
> and answers by failing, and the transcript showed a fatal for a question that had been
> answered correctly.
> **Requirement:** An invocation whose *no* arrives as a non-zero exit MUST still be recorded —
> a transcript that hides commands is one nobody can debug with — and its outcome MUST say the
> failure was the answer. Git's own stderr stays untouched
> ([REQ-A11Y-022](#21-accessibility-theming-and-localisation)).
> **Acceptance:** After a fetch, the console shows one entry with the exact arguments used;
> after opening an untracked file, the entry for `show :0:` reads as answered rather than
> failed.
> **Tests:** `UT-TW-010`, `IT-TW-010`

> **REQ-TW-011 (SHOULD)** — Console is the debugging contract
> **Requirement:** Every error notification SHOULD carry a "Show details in console" action
> that reveals and scrolls to the failing entry.
> **Acceptance:** Clicking the action on a failed merge reveals that merge's console entry.
> **Tests:** `IT-NTF-011`, `IT-TW-011`

> **REQ-TW-012 (SHOULD NOT)** — Console is read-only
> **Requirement:** The console SHOULD NOT accept typed input. It is a transcript, not a
> terminal.
> **Acceptance:** The console view exposes no input box and ignores keystrokes other than
> selection and copy.
> **Tests:** (planned) `IT-TW-012`

> **REQ-TW-013 (SHOULD)** — The repository and worktree lists are searchable
> **Observed (v0.2.0):** with many repositories or worktrees, finding one means scrolling.
> **Requirement:** The Repositories and Worktrees views SHOULD offer a search that narrows
> the list to matching entries. The extension MUST provide it rather than relying on the
> platform: `TreeViewOptions` exposes no find or filter option — verified against the
> `@types/vscode` typings — so the workbench's type-ahead is the only built-in affordance
> and it is keyboard-only and undiscoverable.
> **Acceptance:** With twenty repositories, searching for a substring narrows the view to
> the matching ones and clearing it restores all twenty.
> **Tests:** `UT-TW-013`, `IT-TW-013`

## 6. Log tab and commit graph

The Log tab is the centrepiece. The reference implementation lays it out as four panes: **Branches** (left),
**Commits** (centre), **Changed Files** (right), **Commit Details** (below Changed Files).

```mermaid
flowchart LR
    subgraph LOG["Log tab"]
        direction LR
        BR["Branches pane<br/>local · remote · tags<br/>favourites · grouping"]
        CM["Commits pane<br/>graph · refs · columns<br/>filters · highlighters"]
        subgraph RIGHT[" "]
            direction TB
            CF["Changed Files pane"]
            CD["Commit Details pane"]
        end
    end
    BR -->|"filter / navigate"| CM
    CM -->|"selection"| CF
    CM -->|"selection"| CD
```

### 6.1 Graph rendering

> **REQ-LOG-001 (MUST)** — Correct topology
> **Requirement:** The graph MUST render one row per commit with lanes and edges derived
> from the true parent set. Merge commits with more than two parents (octopus) MUST
> render every edge, up to 500 parents and lanes. The first parent MUST keep its edge.
> The row MUST say how many parents are not drawn. Criss-cross merges MUST NOT produce
> crossed-but-unlabelled edges.
> **Acceptance:** For the fixture repository `octopus.fixture`, the rendered lane
> assignment equals the expected snapshot.
> **Tests:** `UT-LOG-001` (layout algorithm, pure function), `IT-LOG-001`, `E2E-LOG-001`, `UT-PERF-117`, `IT-PERF-117` (the page sent without the segments the row above implies)

> **REQ-LOG-002 (MUST)** — Layout is a pure function
> **Requirement:** Graph layout MUST be computed by a `vscode`-free module taking
> `{hash, parents[]}[]` and returning lane assignments and edge segments, so it is unit
> testable without a VS Code host.
> **Acceptance:** `UT-LOG-001` runs under plain Node in under 200 ms for 10 000 commits.
> **Tests:** `UT-LOG-001`, `UT-LOG-002`, `IT-LOG-002`

> **REQ-LOG-003 (MUST)** — Reference chips
> **Reference implementation (documented):** yellow marks the current-branch head, green marks local
> branches, violet marks remote branches; the current branch's rows get a light-blue
> background.
> **Requirement:** Each commit carrying refs MUST render chips distinguishing HEAD, local
> branch, remote branch and tag by colour **and** by a non-colour cue (icon or prefix), so
> the distinction survives High Contrast and colour-vision deficiency.
> **Acceptance:** In High Contrast Dark, the four ref kinds remain distinguishable with
> colour rendering disabled. The current branch's chip is drawn inverted, filled with its colour and its
> text black or white, whichever reads at 4.5:1 or more on it.
> Reported: *"make the branches and
> tags in the log window respect the other table columns. if the branch/tag would reach into the author for example,
> it should split into 2 lines (maximum) and if too long still, it should show ... and on hover the complete name
> should be displayed. not a tooltip. on hover, the badge can take as much space as it needs and temporarily
> overshadow other parts."* The chosen form is two small lines in the 22 px row.
> A chip MUST stay inside its column. That is the subject's column. If a
> name does not fit on one line, it MUST continue on a second line. If a name does not fit on two lines, it MUST
> end in an ellipsis. The row height MUST NOT change.
> While the pointer is on a chip, the name of that chip MUST show over the cells beside it. It MUST NOT show in a
> tooltip. The cells MUST NOT move. The name MUST start at the chip and MUST stop at the end of the row. It MUST NOT
> move to the left over the subject (1B). If the name needs more than two lines of that width, the
> second line MUST end in an ellipsis.
> While the pointer is on the `+n` chip of REQ-LOG-004, no name MUST show over the cells. The popup of REQ-LOG-004 shows the names. The keyboard focus MUST NOT show the names and MUST NOT open the popup.
> The accessible label of the row MUST contain the name of each
> ref of the commit. This includes the names that the `+n` chip holds.
> **Acceptance:** in a Log of 420 px, a long tag stays in the subject's column on two lines with an ellipsis. No chip
> has a `title`. When the pointer is on the tag, its name shows over the Author column. The name starts at the x of
> the chip, and each cell stays in its position. A row that the keyboard moved to shows no names. Its label has
> the name of each ref.
> **Tests:** `UT-LOG-003`, `E2E-LOG-003`, (planned) `E2E-LOG-020`

> **REQ-LOG-004 (SHOULD)** — Compact references view
> **Reference implementation:** `Vcs.Log.CompactReferencesView` — *"Show only the first reference for a
> commit in the table"* (verified).
> **Requirement:** A toggle SHOULD collapse multiple ref chips on one commit to the first
> plus an overflow affordance that reveals the rest.
>
> While the pointer is on the `+n` chip, a popup MUST show each ref of the commit, one on each line, in the order, the colours and with the glyphs of the chips. A name MUST NOT be cut. A long name wraps. The popup MUST stay inside the window. It opens above the chip when there is no room below. When the names need more height, they scroll inside.
>
> The popup MUST open after the pointer was on the `+n` chip for 150 ms.
>
> The popup MUST stay open while the pointer is on the `+n` chip or in the popup. It MUST close 500 ms after the pointer left both. If the pointer comes back in that time, the popup stays open. It MUST close at once on a click outside, on Escape, on a scroll of the Log, and when the commit moves or its refs change.
>
> The user MUST be able to select and copy a name. A click and a right-click on a name MUST do the same as on the chip of that ref. The popup MUST NOT close while that menu is open.
> **Tests:** (planned) `IT-LOG-004`, `UT-LOG-004`, `E2E-LOG-004`

> **REQ-LOG-005 (SHOULD)** — References on the left — **withdrawn**
> **Reference implementation:** `Vcs.Log.AlignLabels` — *"Show references on the left of commit message"*
> (verified).
> **What it said:** A toggle SHOULD move ref chips to a left-aligned column instead of
> inline before the subject.
> **Why withdrawn:** a cosmetic choice that few users need; `log.referencesOnLeft` is dropped. The chips always
> go after the subject, in its column (REQ-LOG-004).

> **REQ-LOG-006 (SHOULD)** — Tag names toggle
> **Reference implementation:** `Vcs.Log.ShowTagNames` — *"Show tag names in the table"* (verified).
> **Tests:** (planned) `IT-LOG-006`, `UT-LOG-004`

> **REQ-LOG-007 (SHOULD)** — Long edges — **withdrawn**
> **Reference implementation:** `Vcs.Log.ShowLongEdges` — *"Show long branch edges even if commits are
> invisible in the current view"* (verified).
> **What it said:** With the toggle off, an edge whose endpoints are both outside the
> filtered set SHOULD render as a terminated stub with a direction indicator rather than a
> full-length line.
> **Why withdrawn:** the stubs were marked but never drawn, so the toggle changed nothing on screen, and Compact Graph
> (REQ-LOG-134) already cuts long lines to arrows. Long Edges is dropped: the toolbar button, `log.longEdges`
> and the marking are gone; the graph stays as it is.

> **REQ-LOG-008 (SHOULD)** — Collapse and expand linear branches
> **Reference implementation (documented):** *Collapse Linear Branches* replaces runs of
> single-parent/single-child commits with a dotted line; *Expand Linear Branches* reverses it.
> The platform also exposes *Collapse Merges* / *Expand Merges* (verified,
> `action.title.collapse.merges`).
> **Requirement:** The graph SHOULD support collapsing linear runs and collapsing merges,
> with the collapsed run rendered as a dotted segment carrying the hidden-commit count.
> **Acceptance:** Collapsing a 50-commit linear run yields one dotted segment labelled 50.
> Linear runs, not merges: a title-bar toggle
> backed by `log.collapseLinearBranches`, within one loaded page. *Collapse Merges* is not
> offered.
> **Tests:** `UT-LOG-008`, `IT-LOG-008`, `E2E-LOG-008`

> **REQ-LOG-009 (SHOULD)** — Sort order
> **Reference implementation (documented):** *Sort by commit date* or *Topologically*, plus
> *Show First Parent* and *No Merges* toggles. The 2015-era "IntelliSort" branding is
> **not** current — do not reproduce that label.
> **Requirement:** The graph SHOULD offer date order and topological order, plus first-parent-only
> and no-merges filters.
> **Tests:** `UT-LOG-009`, `IT-LOG-009`

> **REQ-LOG-122 (MUST)** — Incoming commits are drawn, hollow
> **Requirement:** For every local branch the log shows, the commits its upstream has and the
> branch does not (`<branch>..<branch>@{upstream}`, as of the last fetch) MUST appear in the
> graph on the upstream's lane, joined to the commit where the two diverge, each drawn as an
> **empty circle** instead of a filled one. They MUST be told apart without colour as well
> (REQ-A11Y-004): the row's accessible name says *incoming from <upstream>*. A fetch — manual or
> automatic — that changes what is incoming MUST redraw them without a reload, and pulling or
> merging them MUST turn them into ordinary filled commits. A branch with no upstream, or an
> upstream that has nothing new, draws nothing extra.
> **Acceptance:** With `main` one commit behind `origin/main` after a fetch, the log shows that
> commit above `main` as an empty circle labelled incoming; after a pull it is a filled circle
> and `main` is on it.
> **Tests:** `UT-LOG-122`, `IT-LOG-122`, `E2E-LOG-122`

> **REQ-LOG-123 (MUST)** — The lanes show through a highlighted row
> **Source:** the user, 2026-10-10, with a screenshot: *"the lines should go through the selected
> lines. but they get overwritten by that grey rectangle"*.
> **Requirement:** The graph's lanes, dots and edges MUST stay visible across a selected or
> hovered row: the row's highlight is drawn beneath them, never over them. The lanes MUST still
> take no pointer events and cover no control (REQ-LOG-113).
> **Acceptance:** At a lane's position inside a selected row, the topmost element is the lane
> canvas.
> **Tests:** `E2E-LOG-123`

### 6.2 Columns

> **REQ-LOG-020 (MUST)** — Column set
> **Reference implementation:** `Vcs.Log.ToggleColumns` group, labelled `Columns` (verified). Toggleable:
> Author, Date, Hash, Root Names; plus commit-vs-author timestamp via
> `Vcs.Log.PreferCommitDate`, labelled `Commit Timestamp` — *"Show the time when the change
> was committed rather than authored"* (verified).
> **Requirement:** The commits pane MUST render Subject, Author, Date and Hash. Each column
> except Subject MUST be independently hideable, and the visibility set MUST persist.
> **Acceptance:** Hiding Hash and reloading the window keeps Hash hidden.
> Reported: *"in the log window the
> hashes should be aligned, so the lock shall be after the hash, so all is always in line."* So every row's hash MUST
> start and end at the same x. Each column MUST have the same width in every row: a cell's text that does not fit
> MUST end in an ellipsis and MUST NOT push the cells after it. The signature marks of REQ-LOG-115 MUST come after
> the hash, inside the Hash column.
> **Acceptance:** at 420 px and at the panel's full width, with a signed commit beside unsigned ones, every hash
> starts and ends at the same x and the lock is after the hash.
> **Tests:** `IT-LOG-020`, `UT-LOG-020`, `E2E-LOG-115`

> **REQ-LOG-021 (SHOULD)** — Resize and reorder
> **Requirement:** Columns SHOULD be resizable by dragging their header edge and reorderable
> by dragging the header. Widths and order persist per workspace.
> A header strip above the rows; Alt+Left /
> Alt+Right reorder from the keyboard; **Reset Column Order and Widths** in its menu.
> **Tests:** `E2E-LOG-021`, `IT-LOG-021`, `UT-LOG-020`

> **REQ-LOG-022 (MUST)** — Author vs committer
> **Reference implementation (documented):** an asterisk flags a commit where author and committer differ.
> **Requirement:** Where author and committer differ, the Author cell MUST carry a visible
> marker, and the tooltip MUST name both identities.
> **Acceptance:** A rebased commit shows the marker; a normal commit does not.
> **Tests:** `UT-LOG-022`, (planned) `IT-LOG-022`

> **REQ-LOG-023 (SHOULD)** — Date presentation
> **Requirement:** Dates SHOULD be shown in a configurable format with at least
> absolute and relative options, and the full ISO-8601 timestamp always available in the
> tooltip.
> **Tests:** `UT-LOG-023`

### 6.3 Filters

> **REQ-LOG-030 (MUST)** — The five filter dimensions
> **Reference implementation:** Branch, User, Date, Paths, and a text/hash field. Verified presentation
> strings: `on {0}` (branch), `by {0}` (user), `made between {0} and {1}` / `made since {0}`
> / `made until {0}` (date), `for {0}` (structure/path), `in {0}` (root),
> `containing {0}` (text); the text field's placeholder is `Text or hash` with tooltip
> *"Filter by Commit Message or Hashes"*.
> **Requirement:** The Log MUST provide branch, user, date, path and text filters. Active
> filters MUST be shown as removable chips using the same phrasing pattern, and MUST combine
> conjunctively (AND).
> **Acceptance:** Selecting branch `main`, user `alice` and text `fix` returns only commits
> satisfying all three.
> **Tests:** `UT-LOG-030`, `IT-LOG-030`

> **REQ-LOG-031 (MUST)** — Regex and match case
> **Reference implementation:** `Vcs.Log.EnableFilterByRegexAction` (`Regex`) and `Vcs.Log.MatchCaseAction`
> (`Match Case`), grouped under `Text Filter Settings` (verified).
> **Requirement:** The text filter MUST offer independent Regex and Match Case toggles.
> An invalid regex MUST show an inline validation message and MUST NOT clear results.
> **Acceptance:** Entering `[` with Regex on shows a validation message, not an exception.
> **Tests:** `UT-LOG-031`, (planned) `IT-LOG-031`

> **REQ-LOG-032 (MUST)** — Reset filters
> **Reference implementation:** `Reset filters` link in the empty state — *"No commits matching filters"*
> (verified, `vcs.log.no.commits.matching.status`, `vcs.log.reset.filters.status.action`).
> **Requirement:** When filters exclude everything, the pane MUST show a "No commits
> matching filters" empty state carrying a "Reset filters" action.
> **Acceptance:** Filtering to a nonexistent author shows the empty state and the action
> restores the unfiltered view.
> **Tests:** (planned) `IT-LOG-032`, `UT-LOG-032`

> **REQ-LOG-033 (MUST)** — Branch visibility picker
> **Reference implementation:** the branch filter offers `All`, `Recent`, `Local Branches`,
> `Remote Branches`, `Tags` and favourites (verified strings `vcs.log.filter.all`,
> `vcs.log.filter.recent`, `branches.local.branches`, `branches.remote.branches`,
> `branches.tags`).
> **Requirement:** The branch filter MUST be a multi-select picker with sections for
> Favourites, HEAD, Local Branches, Remote Branches, Tags and Recent, a search field, and a
> clear action. Selecting several refs MUST show the union of their history.
> **Acceptance:** Selecting `main` and `feature/x` shows commits reachable from either.
> **Tests:** `UT-LOG-033`, `IT-LOG-033`, (planned) `E2E-LOG-033`

> **REQ-LOG-034 (SHOULD)** — Branch exclusion
> **Reference implementation:** a `-<branch>` exclusion syntax in the branch filter is reported but could
> **not** be verified against a retrievable source. Treat as inspiration, not parity.
> **Requirement:** The picker SHOULD allow negation — marking a ref as excluded — expressed
> in the UI as an explicit exclusion state rather than a typed sigil.
> A button on each ref's row toggles
> *excluded*, which the row says in words; ticking includes.
> **Tests:** `UT-LOG-034`, `IT-LOG-034`

> **REQ-LOG-035 (SHOULD)** — Multiple independent log tabs
> **Reference implementation:** `Vcs.Log.OpenAnotherTab` and `Vcs.Log.OpenAnotherTabInEditor` (verified) —
> a new tab does not reset the existing tab's filters.
> **Requirement:** The user SHOULD be able to open an additional log view, in the panel or
> as an editor tab, with its own independent filter state.
> **Tests:** (planned) `IT-LOG-035`, `UT-LOG-035`

> **REQ-LOG-036 (SHOULD)** — Persist filters
> **Requirement:** Filter state SHOULD persist per workspace across reloads, and MUST be
> visibly indicated on restore so a stale filter is never mistaken for an empty repository.
> **Tests:** (planned) `IT-LOG-036`, `UT-LOG-032`

### 6.4 Highlighters

> **REQ-LOG-040 (SHOULD)** — Highlighter set
> **Reference implementation:** `Vcs.Log.HighlightersActionGroup` with, per documentation, *My Commits*
> (bold), *Merge Commits* (greyed), *Current Branch* (blue background), and the Git-specific
> `Git.Log.HighlightCherryPickedCommits`, labelled `Not Cherry-Picked Commits` (verified).
> **Requirement:** The log SHOULD offer independently toggleable highlighters for own
> commits, merge commits, current-branch commits, and non-cherry-picked commits relative to
> a chosen source branch.
> **Acceptance:** Enabling "Not Cherry-Picked Commits" and choosing a source branch greys
> commits already present there.
> **Tests:** `UT-LOG-040`, `IT-LOG-040`

### 6.5 Commit details pane

> **REQ-LOG-050 (MUST)** — Details content
> **Reference implementation:** `Vcs.Log.ShowDetailsAction` (`Show Details`, *"Display details panel"*,
> verified). Content per documentation: full message, hash with copy affordance, author with
> mailto link, committer, dates, signature status, root, and containing branches with a
> "Show All" expansion past six.
> **Requirement:** Selecting one commit MUST show its full message, abbreviated and full
> hash with a copy action, author and committer with dates, GPG/SSH signature status where
> present, repository root, and the list of branches and tags containing it.
> **Acceptance:** A signed commit shows the signature state; an unsigned one shows nothing
> rather than a false negative.
> **Tests:** `UT-LOG-050`, (planned) `IT-LOG-050`

> **REQ-LOG-051 (SHOULD)** — Containment is computed lazily
> **Requirement:** "Contained in branches" SHOULD be computed on demand, not for every row,
> and SHOULD collapse past six entries behind a "Show All" affordance.
> On demand behind a **Show** link in the details pane,
> branches, remote branches and tags (`for-each-ref --contains`), six then **Show All**.
> **Rationale:** `git branch --contains` is expensive on large repositories.
> **Tests:** (planned) `IT-PERF-051`, `IT-LOG-051`, `UT-LOG-051`

> **REQ-LOG-052 (SHOULD)** — Linkified message
> **Requirement:** Commit hashes appearing in a message SHOULD become links that navigate
> the log to that commit. Issue identifiers matching a configurable pattern SHOULD become
> links to a configurable URL template.
> **Tests:** `UT-LOG-052`, `IT-LOG-052`

> **REQ-LOG-053 (MUST)** — Multi-selection semantics
> **Reference implementation:** selecting exactly two commits enables `Vcs.Log.CompareRevisions`
> (`Compare Versions`, verified).
> **Requirement:** With two commits selected, the details pane MUST offer "Compare
> Versions". With more than two, it MUST show a summary count and the union of changed
> files, and MUST NOT offer Compare Versions.
> **Acceptance:** Selecting three commits disables Compare Versions.
> **Tests:** (planned) `IT-LOG-053`, `UT-LOG-053`

### 6.6 Changed files pane

> **REQ-LOG-060 (MUST)** — File tree with grouping
> **Reference implementation:** `ChangesView.GroupBy` with Directory (`Ctrl+Alt+P`) and Module
> (`Ctrl+Alt+M`) (verified from the default keymap).
> **Requirement:** The changed-files pane MUST render a tree groupable by directory, and
> flattenable to a plain list. Grouping choice persists.
> **Acceptance:** Open a commit that changes files in three folders: the changed-files pane
> shows them as a tree grouped by directory; switching to the flat list shows the same files
> as plain paths; after a window reload the last choice is still in force.
> **Tests:** (planned) `IT-LOG-060`, `UT-LOG-060`

> **REQ-LOG-061 (MUST)** — Per-file actions
> **Reference implementation:** verified context menu for `Vcs.Log.ChangesBrowser.Popup` and
> `Vcs.RepositoryChangesBrowserMenu`: Show Diff, Compare with Local, Edit Source,
> Open Repository Version, Revert Selected Changes, Apply Selected Changes,
> `Git.Drop.Selected.Changes` (`Drop Selected Changes`),
> `Git.InMemory.Extract.Selected.Changes` (`Extract Selected Changes to Separate Commit…`),
> Create Patch, `Vcs.Log.ShowAllAffected` (`Show All Affected Files`),
> `Vcs.Log.AnnotateRevisionAction` (`Annotate`), `Vcs.ShowTabbedFileHistory`.
> **Requirement:** The pane MUST offer, per file: Show Diff, Compare with Local, Open File
> at This Revision, Show History, Annotate, Copy Path, Create Patch, and Revert This
> File's Changes.
> **Acceptance:** Every listed action is present and enabled only when meaningful — Compare
> with Local is disabled for a file deleted in the working tree.
> **Since ** ([REQ-CMD-012](#182-menu-structure)): the menu is VS Code's own, so an action that is not
> meaningful is hidden rather than disabled (Compare with Local, Open, Blame and Revert for a file the commit
> deleted), and Compare with Local, Blame or Revert on a file gone from the working tree is refused at the click
> with a message saying so. One file at one revision has one word per action here and in the File History's row
> menu: *Show Diff for This Commit*, *Show File at Revision* (Open File at This Revision),
> *Blame Revision* (Annotate: the file as of the commit, as the reference implementation's `Vcs.Log.AnnotateRevisionAction`),
> *Save Patch for This File…* (Create Patch: that file's part of the commit) and *Revert This File's Changes*.
> **Tests:** `IT-LOG-061`, (planned) `E2E-LOG-061`, `UT-LOG-061`, `E2E-LOG-132`

> **REQ-LOG-062 (SHOULD)** — Show changes to parents
> **Reference implementation:** `Vcs.Log.ShowChangesFromParents` — *"Display changes to each merged commit
> separately"* (verified).
> **Requirement:** For a merge commit the pane SHOULD offer a mode showing the diff against
> each parent separately, not only the combined diff.
> **Acceptance:** A merge commit offers two tabs/sections, one per parent.
> **Tests:** `IT-LOG-062`, `UT-LOG-061`

> **REQ-LOG-063 (SHOULD)** — Only affected changes
> **Reference implementation:** `Vcs.Log.ShowOnlyAffectedChanges` — *"Only show changes that affect files
> selected in the 'Paths' menu"* (verified).
> On whenever the Log is filtered by paths, with
> **Show All** / **Show Only Affected** above the files.
> **Tests:** `IT-LOG-063`, `UT-LOG-060`

### 6.7 Diff preview

> **REQ-LOG-070 (MUST)** — Inline diff preview with placement
> **Reference implementation:** `Vcs.Log.ShowDiffPreview` (`Show Diff Preview`), with placement group
> `Vcs.Log.Diff.Preview.Location` offering `Bottom` (*"Locate Diff Preview in the bottom"*)
> and `Right` (*"Locate Diff Preview in the right"*), under `Configure Layout`
> (`Vcs.Log.LayoutConfiguration`) (all verified).
> **Requirement:** A diff preview pane MUST be toggleable and placeable at the bottom or the
> right of the changed-files pane. Placement persists.
> **Acceptance:** Setting placement to Right and reloading keeps it at the right.
> **Tests:** (planned) `IT-LOG-070`, (planned) `E2E-LOG-070`, `UT-LOG-061`

### 6.8 Navigation

> **REQ-LOG-080 (MUST)** — Go to hash, branch or tag
> **Reference implementation:** `Vcs.Log.GoToRef` (`Go To Hash/Branch/Tag`) with prompt *"Enter hash or
> branch/tag name:"*; a non-hash entry reports *"'{0}' does not look like a commit hash"*
> (verified).
> **Requirement:** A command MUST accept a hash prefix, branch name or tag name and select
> the corresponding commit, loading more history if it is not yet materialised. If the
> target exists but is excluded by the current filters, the extension MUST say so and offer
> to reset filters — never silently report "not found".
> **Reference implementation parity (verified):** *"{0} doesn't match the filters"* with a
> *"View and reset filters"* link.
> **Acceptance:** Navigating to a commit filtered out by an author filter offers the reset
> action. With no filter on, going to (or Show Commit Details from a blame annotation on) a
> commit older than the Log's first page selects it and says nothing about filters.
> **Tests:** `UT-LOG-080`, `IT-LOG-080`, `IT-LOG-081`

> **REQ-LOG-081 (MUST)** — Parent/child navigation
> **Reference implementation:** `Vcs.Log.GoToParent` bound to `Right` and `Vcs.Log.GoToChild` bound to
> `Left` in the default keymap (verified).
> **Requirement:** With a commit selected, keyboard actions MUST move selection to the
> parent and to the child commit. Where several children exist the user MUST be offered a
> choice rather than an arbitrary pick.
> **Acceptance:** On a commit with two children, the action presents both.
> **Tests:** `IT-LOG-081`

> **REQ-LOG-082 (SHOULD)** — Focus the text filter
> **Reference implementation:** `Vcs.Log.FocusTextFilter` bound to `Ctrl+L` (verified).
> **Tests:** (planned) `E2E-LOG-082`, `UT-LOG-082`

### 6.9 Commit context menu

> **REQ-LOG-090 (MUST)** — Full commit context menu
> **Reference implementation:** verified composition of `Vcs.Log.ContextMenu` +
> `Git.Log.ContextMenu.CheckoutBrowse` + `Git.Log.ContextMenu`.
> **Requirement:** Right-clicking a commit MUST offer at least the following, in this
> grouping, each hidden when it cannot run, with a stated reason when it is refused (A):

| Group | Item | Reference action ID | Verified label |
|---|---|---|---|
| Inspect | Copy Revision Number | `Vcs.CopyRevisionNumberAction` | — |
| | Create Patch | `ChangesView.CreatePatchFromChanges` | — |
| | Compare Versions *(2 selected)* | `Vcs.Log.CompareRevisions` | `Compare Versions` |
| | Compare with Local | `Vcs.ShowDiffWithLocal` | — |
| Apply | Cherry-Pick *(oldest first, REQ-APL-020)* | `Vcs.CherryPick` *(unverified)* | `Cherry-Pick` |
| Browse | Checkout Revision | `Git.CheckoutRevision` | `Checkout Revision` |
| | Show Repository at Revision | `Git.BrowseRepoAtRevision` | `Show Repository at Revision` |
| Rewrite | Reset Current Branch to Here… | `Git.Reset.In.Log` | `Reset Current Branch to Here…` |
| | Revert Commit | `Git.Revert.In.Log` | `Revert Commit` |
| | Undo Commit… | `Git.Uncommit` | `Undo Commit…` |
| | Edit Commit Message… | `Git.Reword.Commit` | `Edit Commit Message…` |
| | Fixup… | `Git.Fixup.To.Commit` | `Fixup…` |
| | Squash Into… | `Git.Squash.Into.Commit` | `Squash Into…` |
| | Drop Commits | `Git.Drop.Commits` | `Drop Commits` |
| | Squash Commits… | `Git.Squash.Commits` | `Squash Commits…` |
| | Interactively Rebase from Here… | `Git.Interactive.Rebase` | `Interactively Rebase from Here…` |
| Publish | Push All up to Here… | `Git.PushUpToCommit` | `Push All up to Here…` |
| | Add Commits to Remote Branch… | `Git.AddCommitToRemoteBranch` | `Add Commits to Remote Branch…` |
| Create | New Branch… | `Git.CreateNewBranch.FromCommit` | `New Branch…` |
| | New Tag… | `Git.CreateNewTag` | `New Tag…` |
| Navigate | Go to Parent Commit | `Vcs.Log.GoToParent` | `Go to Parent Commit` |
| | Go to Child Commit | `Vcs.Log.GoToChild` | `Go to Child Commit` |
| Open | Open Commit on Remote, Copy Commit Link *(REQ-EDT-056)* | `Git.Hosting.Open.In.Browser.Group` | — |

> **Acceptance:** Every row above resolves to a registered command. Selecting three commits
> hides `Compare Versions` and `Fixup…` while leaving `Drop Commits` offered.
> **Tests:** (planned) `IT-LOG-090` (presence + enablement matrix), `E2E-LOG-090`, `UT-LOG-090`

> **REQ-LOG-091 (MUST)** — What cannot run is hidden, and a refusal states the reason
> the commit menu is VS Code's own, whose items have no
> tooltips, so the reason moves from the tooltip to the refusal.
> **Requirement:** An item that cannot run in the current repository state MUST be absent from the menu. An
> item that is clicked and then refused (a state the menu could not see, or one that changed while it was
> open) MUST say why in a message, using the state as the reason. The reference implementation's verified phrasings are the model:
> *"Cannot {0} during rebase"*, *"Cannot {0} during merge"*, *"Cannot {0} during
> cherry-pick"*, *"Cannot {0} during revert"*, *"Commit {0} is not in the current branch"*,
> *"Commit {0} has {1} parents"*.
> **Acceptance:** During a paused rebase, `Edit Commit Message…` is absent from the commit menu, and run on a
> commit there anyway it is refused with a message naming the rebase.
> **Tests:** `IT-LOG-091`, `UT-LOG-091`

> **REQ-LOG-092 (MUST)** — Ref chip context menu
> **Reference implementation:** right-clicking a branch label offers the branch action set (Checkout,
> New Branch From, Checkout and Rebase onto Current, Compare with Current, Show Diff with
> Working Tree, Rebase, Merge, Pull into, Update, Push, Rename, Delete).
> **Requirement:** Right-clicking a ref chip in the graph MUST offer the branch or tag
> action set from [branches, tags, remotes and worktrees](#11-branches-tags-remotes-and-worktrees), scoped to that ref,
> not the commit menu.
> **Acceptance:** Right-clicking the `origin/main` chip offers remote-branch actions;
> right-clicking a tag chip offers Checkout, Delete Tag and Push Tag.
> **Tests:** `IT-LOG-092`, (planned) `E2E-LOG-092`, `UT-LOG-092`

### 6.10 Loading and indexing

> **REQ-LOG-100 (MUST)** — Incremental loading
> **Requirement:** The log MUST load an initial page and extend it as the user scrolls,
> without blocking. The initial page size MUST be configurable and default to a value that
> renders in under the budget in [REQ-PERF-001](#22-performance-and-scale).
> **Acceptance:** Opening the log on a 100 000-commit repository shows rows within 1 s.
> **Tests:** `UT-LOG-100`, `IT-PERF-001`, `IT-LOG-100`

> **REQ-LOG-101 (SHOULD)** — Commit index for fast filtering
> **Reference implementation:** `Enable indexing for project`, with `Vcs.Log.ResumeIndexing`
> (`Resume Indexing`) and a status-bar progress *"{0} Log Indexing…"* that is cancellable —
> *"Cancel indexing. Indexing could be restarted manually from {0} Log toolbar."* Verified
> benefit text: *"Fast log filtering and computing precise history"*, *"Branch filter in
> file history for revision"*.
> **Requirement:** The extension SHOULD maintain an incremental on-disk index of commit
> subject, author and touched paths, to make text and path filtering fast. Indexing MUST be
> cancellable, MUST report progress, MUST be resumable, and MUST be disableable per
> repository.
> **Acceptance:** With the index built, a text filter over 100 000 commits returns in under
> 500 ms; with it disabled, the same filter still works via `git log --grep`.
> **Observed (v0.4.0):** *"Log indexing failed for SV62: Error: ENOENT: no such file or
> directory, open '…/.vscode-server/data/User/globalStorage/gongjubao.gongjubao/….index'"*.
> indexing a change nobody asked for shows no progress; only Resume
> Indexing reports it. A ref that moved forward is indexed incrementally (only the commits it brought); the
> whole history is walked again only when indexed commits are no longer reachable.
> `globalStorageUri` is a path, not a directory — VS Code's own words are *"the directory might
> not exist on disk and creation is up to the extension"* — and nothing created it. Locally it
> exists because something else made it; on a fresh profile, and on a **remote** workspace in
> particular, it does not, and every index write failed with one warning as the only trace.
> The index MUST create the directory it writes into, and `IT-LOG-101` **deletes** it before
> building, because a test that ran against an existing one would pass against the defect.
> **Tests:** `IT-LOG-101`, (planned) `IT-PERF-101`, `UT-LOG-101`, `UT-PERF-118` (the index file read and rewritten a block at a time, and written a bounded batch at a time)

> **REQ-LOG-102 (MUST)** — Index never blocks correctness
> **Requirement:** Every filter MUST have a correct non-indexed fallback path. A stale or
> absent index MUST degrade speed, never accuracy.
> **Acceptance:** Deleting the index file mid-session yields identical filter results.
> **Tests:** (planned) `IT-LOG-102`, `UT-LOG-102`

> **REQ-LOG-103 (SHOULD)** — Opt out for very large repositories
> **Reference implementation:** `Vcs.Log.ShowBigRepositories` — `Show Repositories with Disabled Indexing`
> (verified).
> **Requirement:** Repositories exceeding a configurable commit threshold SHOULD have
> indexing disabled by default, with a command listing them and offering to enable it.
> **Tests:** (planned) `IT-LOG-103`, `UT-LOG-103`

> **REQ-LOG-104 (MUST)** — Refresh
> **Reference implementation:** `Vcs.Log.Refresh` (`Refresh`), documented as `Ctrl+F5`.
> **Requirement:** An explicit Refresh action MUST re-read refs and reload the visible page.
> **Acceptance:** Create a branch from a terminal, then run Refresh: the new ref appears in
> the Log, and a commit made from outside shows up in the visible page.
> **Tests:** (planned) `IT-LOG-104`

> **REQ-LOG-105 (MUST)** — Activating a changed file opens that commit's diff
> **Observed (v0.2.0):** in the log's changed-files pane, clicking a file did nothing at
> all — the row carried a context-menu handler and no activation handler. Separately, the
> menu's *Show Diff* opened an **empty** diff, because it invoked `gongjubao.showDiff`,
> whose contract is the working tree against the index and whose argument is a changes-tree
> node; given a commit hash and a path it compared an unmodified file with itself.
> **Requirement:** Activating a row in the changed-files pane — single click, `Enter`, or
> the pane's own *Show Diff* — MUST open the diff of **that file at that commit against its
> parent**. Where the commit is a merge, the parent is the one the pane is currently showing
> (REQ-LOG-062). A command whose contract is a different comparison MUST NOT be reused for
> this: the log's diff is not the working tree's.
> **Acceptance:** Selecting a commit and clicking a changed file opens a diff whose left
> side is that file at the parent commit and whose right side is that file at the commit;
> for a file added by the commit, the left side is empty rather than the diff being empty.
> **Tests:** `UT-LOG-105`, (planned) `IT-LOG-105`

> **REQ-LOG-106 (SHOULD)** — Repository and worktree scope is driven by selection
> **Observed (v0.2.0):** the Repositories and Worktrees views list their items, but
> selecting one changes nothing anywhere else.
> **Requirement:** Selecting a repository in the Repositories view, or a worktree in the
> Worktrees view, SHOULD narrow the changes tree and the log to that repository or worktree.
> This is [REQ-TW-004](#52-container-layout)'s scope filter, so it inherits that
> requirement's rules without exception: the combined view remains the **default**, applying
> the scope MUST NOT change the shape of any tree, clearing it MUST restore the combined
> view exactly, and no surface may require a selection before it shows anything. Clearing
> the selection MUST clear the scope.
> **Acceptance:** With three repositories, selecting the second shows only its changes;
> clearing the selection restores all three, in the same tree shape as before.
> **Tests:** `UT-LOG-106`, `IT-LOG-106`

> **REQ-LOG-107 (SHOULD)** — The details pane reads as a summary, not a record dump
> **Observed (v0.2.0):** the pane prints `Name <email>  2026-01-02T…`, the abbreviated
> hash **and** the full forty characters beside it, and the signature label followed by the
> whole signer string. It reads as the output of `git show`, not as something composed.
> **Requirement:** The Author field SHOULD show the **name alone**, as a link whose target
> is the author's address. The Commit field SHOULD show the **abbreviated** hash only, and
> activating it MUST copy the **full** hash to the clipboard. Signature state SHOULD be a
> short phrase — `Good signature` — carrying its meaning by colour **and** by the phrase
> itself (REQ-A11Y: never colour alone), with the full signer and key copied to the
> clipboard on activation rather than printed, on one line: `Name <email> key ABCD1234…`
>.
> **Acceptance:** The pane shows `Alice Anderson`, `abc1234` and `Good signature`; clicking
> the hash puts all forty characters on the clipboard.
> **Tests:** `UT-LOG-107`, (planned) `IT-LOG-107`

> **REQ-LOG-108 (MUST)** — Nothing is hidden without a way to get it back
> **Requirement:** Where REQ-LOG-107 abbreviates, the full value MUST remain obtainable —
> by the copy action, by the tooltip, or by both. Shortening a display is a presentation
> choice; losing the data is not.
> **Acceptance:** Every field REQ-LOG-107 shortens has its full value in its tooltip.
> **Tests:** (planned) `UT-LOG-108`

> **REQ-LOG-109 (MUST)** — The subject owns the row; the other columns yield
> **Observed (v0.2.0):** *"the user timestamp completely push away the commit message"*.
> Measured in the stylesheet: `.subject` is `flex: 1 1 auto` while `.author` and `.date`
> are `flex: 0 0 auto` — so the two least important columns are the two that never shrink,
> and the subject is the only thing that gives. With the details pane taking 40% of a
> sidebar, it gives entirely.
> **Requirement:** The subject MUST be the last thing in a row to lose space. Author and
> date MUST shrink and elide before it, and MUST be **hidden entirely while the details
> pane is showing that commit** — the pane already states both, and repeating them in the
> row costs the one column that cannot be recovered from anywhere else on screen.
> **Acceptance:** With the details pane open in a 400px sidebar, the subject of every row
> is legible; closing the pane restores the author and date columns.
> **Tests:** (planned) `UT-LOG-109`, (planned) `IT-LOG-109`

> **REQ-LOG-110 (MUST)** — A selection can be cleared
> **Observed (v0.2.0):** *"I must be able to unselect the commit again, so the details
> view can vanish."* Verified: `select()` is only ever called with a row's hash, never with
> `null`, and `Escape` is bound only to dismissing menus. Once a commit is selected the
> details pane cannot be closed for the rest of the session.
> **Requirement:** The log MUST offer a way to clear the selection — activating the
> selected row again, and `Escape` with no menu open, MUST both do it. Clearing the
> selection MUST close the details pane and restore the row layout of REQ-LOG-109. A view
> that can enter a state it cannot leave is a defect regardless of how good the state is.
> **Acceptance:** Selecting a commit and pressing `Escape` leaves no details pane and no
> selected row.
> **Tests:** (planned) `UT-LOG-110`, (planned) `IT-LOG-110`

## 7. Commit tool window

The reference implementation's non-modal Commit tool window is the default; the modal
*Commit Changes* dialog was moved into a bundled *Modal Commit Interface* plugin. This
extension reproduces the non-modal model only.

### 7.1 Layout

> **REQ-CMT-001 (MUST)** — Non-modal, persistent
> **Requirement:** The commit surface MUST be a persistent view, not a transient dialog or
> QuickPick. It MUST retain the message text, the inclusion set and scroll position across
> focus changes and window reloads.
> **Acceptance:** Typing a message, switching to the editor, reloading the window, and
> returning shows the message intact.
> **Tests:** (planned) `IT-CMT-001`

> **REQ-CMT-002 (MUST)** — Message editor between Changes and History
> the message editor is a short, always-typeable view docked
> directly under Changes and above History in the Commit container (expanded unless the user collapses it,
> A); it replaces "above a
> changes tree" (REQ-CMT-084).
> **Requirement:** The view MUST contain a multi-line message editor and a changes tree,
> with the split ratio adjustable and persisted.
> **Acceptance:** Open the Commit view: a multi-line message editor sits between the Changes tree and History. Drag the divider and reload the window: the divider is where it was left.
> **Tests:** (planned) `E2E-CMT-002`

> **REQ-CMT-003 (SHOULD)** — Diff preview
> **Requirement:** Selecting a file SHOULD show its diff in a preview pane whose placement
> (right or bottom) is configurable, mirroring [REQ-LOG-070](#6-log-tab-and-commit-graph).
> **Tests:** (planned) `IT-CMT-003`

### 7.2 Changes tree

> **REQ-CMT-010 (MUST)** — Grouping is by path inside a repository
> **Reference implementation:** `ChangesView.GroupBy` with `ChangesView.GroupBy.Directory` (`Ctrl+Alt+P`)
> and `ChangesView.GroupBy.Module` (`Ctrl+Alt+M`) (verified).
> **Requirement:** The changes tree MUST group by directory over the unified path space of
> [REQ-GIT-030](#44-nested-repositories-and-the-unified-working-set), and MUST be
> flattenable to a plain list. The repository is not a grouping the user turns on: it is the
> root row of [REQ-CMT-102](docs/requirements/field-batches.md#2939-repository-roots-in-the-changes-view), placed by the layout of
> [REQ-CMT-101](docs/requirements/field-batches.md#2939-repository-roots-in-the-changes-view). The setting
> `changes.groupByRepository` MUST NOT exist.
> **Superseded in part 2026-12-12.** It read: *"Repository identity
> MUST be carried as a row decoration, not as a level of the tree. A group-by-repository mode
> MAY be offered; if offered it MUST default to off."*
> **Acceptance:** With changes in a repository and in a second repository nested inside it,
> both appear at their real paths, each under its own root row (REQ-CMT-102), and a row's
> path is the path inside the repository's own tree, never the repository's name.
> **Tests:** (planned) `IT-CMT-010`, (planned) `IT-CMT-016`, `UT-CMT-010`

> **REQ-CMT-011 (MUST)** — File status decoration
> **Reference implementation:** file statuses are colour-coded and configurable at
> Settings | Version Control | File Status Colors.
> **Requirement:** Every entry MUST carry a status badge and colour via a
> `FileDecorationProvider`, covering at minimum: Modified, Added, Deleted, Renamed, Copied,
> Unversioned, Ignored, Merged with Conflicts, Deleted from filesystem. Colour MUST NOT be
> the sole carrier of status — a one-or-two character badge MUST accompany it.
> **Acceptance:** With colours disabled, every status is still distinguishable by badge.
> **Tests:** `UT-CMT-011`, (planned) `IT-CMT-011`, (planned) `E2E-CMT-011`

> **REQ-CMT-012 (MAY)** — Inclusion checkboxes — **withdrawn 2026-09-06, superseded by
> [REQ-CMT-024](#73-the-staging-area)**
> **What it said:** each file and each group node MUST carry a *tri-state* checkbox using
> `TreeItemCheckboxState` with `manageCheckboxStateManually`, so a group reflects partial
> selection of its children — accepted by "checking a directory node checks all
> descendants; unchecking one descendant renders the parent partial".
> **Why it was wrong:** the partial state cannot be reached. Staged and Unstaged are the
> roots of the tree ([REQ-CMT-021](#73-the-staging-area)), so every row under a group
> belongs to one section and reports that section's state; an unchecked descendant does not
> go grey in place, it moves to the other section. Under
> [REQ-CMT-023](#73-the-staging-area) this is not an implementation choice but a
> consequence. `TreeItemCheckboxState` has two values and no third glyph in any case, so
> the acceptance asked for something the platform cannot draw. Two MUSTs, one of which
> could not be satisfied while the other was.
> **Withdrawn by:** the specification's owner, 2026-09-06, on the build plan's *Defects in
> the source documents* finding. [REQ-CMT-024](#73-the-staging-area) has carried the
> replacement obligation — two states, and an empty box where a third would be — since
> `WP-1.10`, and is in force.
> **The id is kept, not deleted:** `WP-1.1` is closed and claims it, and a finished package
> claiming a requirement that does not exist is worse than a retired one that does. `MAY`
> is the one level the parser treats as non-binding, so nothing here governs.
> **Tests:** `UT-CMT-012`, `IT-CMT-012`, `E2E-CMT-012` — kept. They test the checkbox behaviour that
> survives; the tri-state acceptance is what was withdrawn, not the checkbox.

> **REQ-CMT-013 (MUST)** — Unversioned files node
> **Requirement:** Untracked files MUST appear in a separate, collapsible **Unversioned
> Files** node, unchecked by default, and MUST be added to the index only when explicitly
> included.
> **Acceptance:** A new untracked file is never committed without being checked.
> **Tests:** (planned) `IT-CMT-013`, `UT-CMT-013`

> **REQ-CMT-014 (SHOULD)** — Ignored files toggle
> **Reference implementation:** `ChangesView.ShowIgnored` — `Ignored Files` / *"Show ignored files"*
> (verified).
> **Requirement:** A toggle SHOULD reveal ignored files in the tree, off by default.
> **Tests:** (planned) `IT-CMT-014`, `UT-CMT-014`

> **REQ-CMT-015 (MUST)** — Multi-select operations
> **Requirement:** The tree MUST support multi-select, and every context action MUST accept
> the whole selection rather than only the focused item.
> **Acceptance:** Selecting five files and choosing Rollback reverts all five.
> **Tests:** `IT-CMT-015`

### 7.3 The staging area

The reference implementation offers two mutually exclusive models, switched by `Git.Stage.Enable`
(`Staging Area`) / `Git.Stage.Disable` (`Changelists`), grouped under
`Git.Stage.Configure` (`Configure Local Changes`) — all verified. The setting's own comment
is explicit: *"This will disable changelists support. Only for non-modal commit interface."*

This specification takes only the staging half. Changelists are extension-invented state
with their own persistence, conflict rules and recovery semantics, duplicating what the Git
index already does — the clearest case of *adapt, don't clone*. See
[Out of scope](#27-out-of-scope).

> **REQ-CMT-020 (MUST)** — The Git index is the model
> **Requirement:** The commit view MUST be backed by the real Git index and nothing else.
> The extension MUST NOT implement changelists, and MUST NOT introduce any grouping of
> local changes that is persisted outside Git.
> **Rationale:** any file-grouping the extension invents becomes state that can be lost
> independently of the user's work.
> **Acceptance:** Every inclusion decision visible in the commit view is observable from
> `git status --porcelain=v2` run externally.
> **Tests:** (planned) `IT-CMT-020`, `UT-CMT-020`

> **REQ-CMT-021 (MUST)** — Staged and unstaged sections
> **Reference implementation:** `Staged` / `Unstaged` sections with `Git.Stage.Add` (`Ctrl+Alt+A`),
> `Git.Stage.Reset`, `Git.Stage.Add.All` (`Stage All`),
> `Git.Stage.Add.Tracked` (`Stage All Tracked`), `Git.Stage.Revert` (verified).
> **Requirement:** The tree MUST show **Staged** and **Unstaged** sections
> reflecting the real Git index, with per-file stage and unstage actions, plus Stage All and
> Stage All Tracked.
> **Acceptance:** Staging a file moves it between sections and is visible to `git status`
> run externally.
> **Tests:** `IT-CMT-021`, `UT-CMT-021`

> **REQ-CMT-022 (MUST)** — Three-way staged comparison
> **Reference implementation:** `Git.Stage.Compare.Three.Versions` /
> `Git.Stage.ThreeSideDiff` — `Compare HEAD, Staged and Local Versions`; plus
> `Git.Stage.Show.Staged` (`Show Staged Version`), `Git.Stage.Show.Local`
> (`Show Local Version`), `Git.Stage.Compare.Local.Staged`
> (`Compare with Staged Version`), `Git.Stage.Compare.Staged.Head`
> (`Compare with HEAD Version`), `Git.Stage.Compare.Staged.Local`
> (`Compare with Local Version`) — all verified.
> **Label:** the three-way entry reads
> `Compare HEAD, Staged and Local Version` — singular, because there is one local version —
> departing from the reference implementation's plural on purpose.
> **Requirement:** The extension MUST offer a three-way view of HEAD, index
> and working tree for a file, and the four two-way comparisons above. The three-way entry
> MUST appear once in a row's menu, and MUST NOT be offered on a conflicted file: such a file
> has no staged version, and its three sides belong to the merge view
> ([REQ-CNF-040](#155-the-three-way-merge-view-the-default)). Invoked on a conflicted file by any other route,
> it MUST open that merge view instead.
> **Acceptance:** All six commands are registered and produce the correct pair of contents.
> A conflicted row's menu carries no `Compare HEAD, Staged and Local Version`, and running the
> command on it opens `Merge <file>`.
> **Tests:** `UT-CMT-022`, `IT-CMT-022`

> **REQ-CMT-023 (MUST)** — A file in both sections is two independent rows
> **Observed (v0.1.0):** a file staged and then edited again appeared correctly in both
> sections, but *both rows rendered checked* and neither row's checkbox worked. The
> inclusion set is keyed by path alone
> ([REQ-CMT-020](#73-the-staging-area)), so one path cannot hold two states, and both
> rows read the same answer.
> **Requirement:** Where a file appears in both Staged and Unstaged, each row MUST carry the
> state of *its own section* — the staged row checked, the unstaged row unchecked — and each
> row's actions MUST act on that section alone: checking the unstaged row stages the
> remaining working-tree change; unchecking the staged row unstages the index change and
> leaves the working tree alone.
> **Note:** `TreeItemCheckboxState` has two states and no third glyph, so "not in the index
> yet" is rendered as unchecked rather than as a distinct marker; the section heading is what
> names which half of the file the row is.
> **Acceptance:** With a file in state `MM`, the staged row is checked and the unstaged row
> is unchecked. Checking the unstaged row leaves `git status` reporting `M ` and no error.
> Unchecking the staged row leaves it reporting ` M`.
> the file shows once, under Staged, with – (REQ-CMT-092 in
> `docs/requirements/field-batches.md`); ticking that row does what checking the unstaged row did, unticking it
> what unchecking the staged row did, and the acceptance's `M ` and ` M` stand.
> the row draws no box (REQ-CMT-096 in `docs/requirements/field-batches.md`): its +
> (or Space) does what ticking did, its − what unticking did, and the acceptance's `M ` and ` M` stand.
> *"when staging, opening a new diff waits for the staging to finish, the commit window to update and only then will the new diff window open. expected: these things work independently. stages can be queued, and diffs can be opened even if stages are being processed"* A row's + or Space pressed
> again before git has answered the first press asks for the opposite of what the row shows then (the first press's
> state, drawn at once), whichever section it still sits in: that ask MUST be queued behind the first, and the file MUST
> end as the last press asked. Opening a diff MUST NOT wait for a stage or unstage in flight. Acceptance: with `git add`
> held, + on an unstaged file, + on a second and Space again on the first, then Enter on a third: the third's diff opens
> while `git add` is still held, and once it is released the first file is unstaged and the second staged (IT-CMT-090).
> **Tests:** (planned) `UT-CMT-023`, `IT-CMT-023`, `IT-CMT-060`

> **REQ-CMT-024 (MUST)** — Two checkbox states, and an empty box where a third would be
> **Observed (v0.1.0):** [REQ-CMT-012](#72-changes-tree) requires a tri-state checkbox
> whose acceptance is "unchecking one descendant renders the parent partial". That state
> cannot be reached. Staged and Unstaged are the roots of the tree
> ([REQ-CMT-021](#73-the-staging-area)), so every row under a group belongs to one
> section and reports that section's state; an unchecked descendant does not go grey in
> place, it moves to the other section. `TreeItemCheckboxState` has two values and no
> third glyph in any case.
> **Requirement:** A file row's checkbox MUST be checked when that row's content is in the
> index, and **empty** otherwise. A group's checkbox MUST be derived from its rows and
> never stored. Where [REQ-CMT-012](#72-changes-tree) calls for a partial state, an empty
> checkbox is the answer, and no partial state may be invented — a row that claims a state
> the platform cannot draw is worse than one that claims less than it knows.
> **Acceptance:** With a file in state `MM`, the Staged row is checked and the Unstaged row
> is empty. No row and no group ever renders anything but checked or empty.
> no checkbox is drawn any more (REQ-CMT-096 in
> `docs/requirements/field-batches.md`); the state survives as `aria-checked` and as what Space does on the row.
> **Tests:** `UT-CMT-024`, `IT-CMT-023`

### 7.4 Partial commit

> **REQ-CMT-030 (MUST)** — Hunk-level inclusion
> **Reference implementation:** each changed chunk in the commit diff preview carries its own checkbox;
> the verified marker text is *"Some changes in this chunk are now ignored in the diff
> view. By selecting the checkbox, you will include all the lines indicated by this bar to
> commit."*
> **Requirement:** The diff preview inside the commit view MUST allow including and
> excluding individual hunks, and MUST commit exactly the selected hunks.
> **Acceptance:** With hunk 1 included and hunk 2 excluded, `git show HEAD` contains only
> hunk 1 and the working tree still contains hunk 2.
> **Tests:** `UT-CMT-030` (patch construction), `IT-CMT-030`

> **REQ-CMT-031 (SHOULD)** — Line-level inclusion
> **Reference implementation (documented):** *"Split Chunks and Include Selected Lines into Commit"*.
> **Requirement:** The user SHOULD be able to select lines within a hunk and include only
> those, splitting the hunk.
> **Acceptance:** Selecting two of five added lines commits exactly those two.
> **Tests:** `UT-CMT-031`, (planned) `IT-CMT-031`

> **REQ-CMT-032 (MUST)** — Partial commit is atomic and reversible
> **Requirement:** Partial commit MUST be implemented so that a failure at any point leaves
> the working tree byte-identical to its pre-commit state.
> **Acceptance:** Injecting a failure after index write and before commit restores the
> working tree exactly.
> Met by construction: partial staging writes only the index and a
> commit commits what is staged, so nothing in the flow writes the working tree. The
> apply-commit-rollback plan written for this (`commitAtomically`) served a selection model the
> extension does not have — no checkbox, the index decides — and no command reached it; it is
> deleted, and IT-CMT-032 injects the failure through the real commit instead.
> **Tests:** `IT-CMT-032` (fault injection)

### 7.5 Commit message

> **REQ-CMT-040 (MUST)** — Message history
> **Reference implementation:** `Vcs.ShowMessageHistory` bound to `Ctrl+M` (verified).
> **Requirement:** A command MUST present recent commit messages from this repository for
> reuse, most recent first, and insert the chosen one into the editor. In the message box,
> Up and Down MUST step through the messages Commit was run with there, including ones never
> committed, and Down past the newest MUST bring back the draft.
> **Acceptance:** In a repository with three commits, the command lists their messages
> newest first; choosing one puts that message into the message editor. Two messages typed and
> refused, then a draft: Up shows the second, Up the first, Down twice the draft.
> **Tests:** `IT-CMT-040`, `UT-CMT-040`, `E2E-CMT-084`

> **REQ-CMT-041 (MUST)** — `commit.template` support
> **Requirement:** If `commit.template` is configured, a new empty message MUST be
> pre-filled from that template, with comment lines preserved for the user and stripped
> before committing.
> **Acceptance:** With a template configured, opening the commit view pre-fills it; the
> resulting commit message excludes `#`-prefixed lines.
> **Tests:** `UT-CMT-041`, `IT-CMT-041`

> **REQ-CMT-042 (SHOULD)** — Subject/body guidance
> **Requirement:** The editor SHOULD render a ruler at a configurable subject length
> (default 72) and a blank-line-after-subject hint. It MUST NOT block a commit that ignores
> either.
> **Rationale:** `SourceControlInputBox.validateInput` is a proposed API; validation lives
> in our own editor instead.
> **Tests:** `UT-CMT-042`, (planned) `E2E-CMT-042`

> **REQ-CMT-043 (SHOULD)** — Spell check
> **Requirement:** The message editor SHOULD be a real `TextDocument` with a language id, so
> the platform's own spell checking and any user-installed linter apply.
> **Tests:** `IT-CMT-043`, `E2E-CMT-043`

> **REQ-CMT-044 (MUST)** — Sign-off
> **Reference implementation:** `Sign-off commit` setting (verified `settings.*` group in the Git message resources).
> **Requirement:** Sign-off MUST be off by default and a toggle (the message view's Sign-off box and its
> commands) MUST turn it on per commit. Ticked, the commit MUST carry `Signed-off-by: Name <email>` of the
> effective `user.name`/`user.email` exactly once (`git commit --signoff`, also for Amend and Modify Commit),
> and the trailer MUST NOT be written into the message field; unticking it commits without one and takes out a
> trailer the user typed. The box MUST start ticked only when `gongjubao.signOffCommits` (default `false`) is
> on; VS Code's `git.alwaysSignOff` MUST NOT change it. When text comes into the field (a stored draft, Up and
> Down, Insert from History, the message of the commit that Amend or Modify Commit loads), every
> `Signed-off-by` trailer MUST be removed, under any name, so the box alone decides. Only git's trailer block counts
> (the lines `git interpret-trailers --parse --no-divider` finds, as git commit reads it); a `Signed-off-by:` line in the body MUST stay, and an indented
> line goes only with the trailer it continues. For Amend and Modify Commit
> the box MUST follow the setting, as for a new commit.
> *The toggle
> wrote the trailer into the text before. Changed: before,
> `git.alwaysSignOff` also ticked the box, an amended signed-off commit kept its trailer with the
> box ticked, and a trailer in text that came into the field ticked the box (the user's own name) or was
> committed as text (another name).*
> **Acceptance:** With the default settings a commit has no trailer. Ticked, the commit has exactly one and the
> field never showed it; toggling any number of times leaves the text as typed. With `signOffCommits` on, the
> box starts ticked; with only `git.alwaysSignOff` on, it does not. Amending a signed-off commit shows no trailer;
> with the setting off the amended commit has none, with it on exactly one. A message from Up and Down, Insert
> from History or a stored draft that holds a `Signed-off-by` line, of the user or of another name, comes in
> without it, and the commit has none while the box is off.
> **Tests:** `UT-CMT-044`, `IT-CMT-044`, `IT-CMT-080`

> **REQ-CMT-045 (MUST)** — Amend mode
> **Reference implementation:** `Vcs.ToggleAmendCommitMode` bound to `Alt+M` (Windows/Linux) and
> `Ctrl+Alt+M` (macOS) (verified).
> **Requirement:** An Amend toggle MUST load HEAD's message into the editor and, on commit,
> run `git commit --amend`. Toggling it off MUST restore the previously typed message rather
> than discarding it. An amend MUST go through with nothing staged (changing only the message)
> and when it leaves the commit empty, with `--allow-empty`.
> **Acceptance:** Typing text, enabling Amend, then disabling Amend restores the typed text.
> Amending with nothing staged changes HEAD's message and keeps its tree; amending a commit
> whose change the staged one undoes leaves an empty commit on the same parent.
> **Tests:** `UT-CMT-045`, (planned) `IT-CMT-045`, `IT-CMT-080`, `IT-CMT-051`

> **REQ-CMT-046 (MUST)** — Amend warns about published commits
> **Reference implementation (verified):** *"The commit is already pushed to protected branch '{0}'"*.
> **Requirement:** Enabling Amend when HEAD exists on a protected branch or on the upstream
> MUST show a persistent inline warning naming the branch and the force-push consequence.
> **Acceptance:** With `main` protected and HEAD pushed, the warning appears and names `main`.
> **Tests:** (planned) `IT-CMT-046`, (planned) `IT-RWR-010`, `UT-CMT-046`

> **REQ-CMT-047 (SHOULD)** — Commit signing status
> **Reference implementation:** `Sign commits with GPG key:` with a `Configure GPG Key…` link, per-root key
> table, and states such as *"Commits are signed with GPG key: {0}"*,
> *"Commits signing with GPG key is not configured"* (all verified).
> **Requirement:** The commit view SHOULD show whether commits will be signed, derived from
> the effective `commit.gpgsign` and `gpg.format`, and SHOULD link to the relevant setting.
> It MUST support both `openpgp` and `ssh` signing formats without special-casing.
> **Acceptance:** With `gpg.format=ssh` and `commit.gpgsign=true`, the indicator says signing
> is enabled and names SSH.
> **Tests:** `UT-CMT-047`, `IT-CMT-047`

> **REQ-CMT-048 (SHOULD)** — Generate the commit message with a language model
> A, any model VS Code offers, chosen once; 4 A, 5 A, 6 A, 7 B.
> **Requirement:** The message field MUST hold a **Generate Commit Message** button (`sparkle`, the field's top
> right corner; also a command) that writes the message with a chat model from VS Code's language-model API
> (`vscode.lm`): any model VS Code offers, chosen once in a quick pick when there is more than one and kept
> (**Select Commit Message Model…** chooses again). The text MUST stream into the field as the model writes,
> the field read-only meanwhile and the button turned into **Cancel** (Escape), which puts the earlier text back;
> the generated text MUST replace what was there, and Ctrl+Z in the field MUST bring that back. With no model
> available the button MUST stay, off, its tooltip saying why. The model reads what Commit would commit: the staged diff, or, when nothing is staged, every tracked change against HEAD
> (`git diff HEAD`) and the names of untracked files, although Commit itself still commits only what is staged
> (REQ-CMT-051); with Amend on, against HEAD's parent, so the amended commit's own change is read too. The
> button's tooltip MUST say which (*Reads staged changes* / *Reads all changes, nothing is staged*). A failure
> MUST be said inline under the field, with Retry and Select Commit Message Model….
> **Acceptance:** with a model that answers in three parts, the field shows each part as it comes and ends with
> the whole message; Ctrl+Z gives back the old text; with nothing staged the model's request holds the unstaged
> file's change; with Amend on it holds HEAD's change too; with no model the button is off with a tooltip.
> **Constraints:** the first request shows VS Code's own consent dialog; the API's chat models come from other
> extensions (GitHub Copilot or another provider), none ships with VS Code.
> **Tests:** `UT-CMT-048`, `IT-CMT-048`, `E2E-CMT-084`

### 7.6 Committing

> **REQ-CMT-050 (MUST)** — Commit and Commit and Push
> **Reference implementation:** `CheckinProject` bound to `Ctrl+K`; `Git.Commit.And.Push.Executor` bound to
> `Ctrl+Alt+K` (both verified).
> **Requirement:** The view MUST expose Commit and Commit and Push as separate actions.
> Commit MUST have no default key: `Ctrl+K` begins VS Code's chords. The message view's Commit is a split button: its main part always runs plain Commit,
> its menu holds Commit and Push and **Commit and Force Push (with Lease)…**, which commits and then runs Force
> Push, with its confirmation (REQ-SYN-034, REQ-SYN-035); on a protected branch that item is off, its reason as
> tooltip.
> **Acceptance:** `Ctrl+Alt+K` commits and then pushes, aborting the push cleanly if the
> commit fails.
> **Tests:** `IT-CMT-050`, `IT-SYN-020`, `E2E-CMT-084`

> **REQ-CMT-051 (MUST)** — Refuse empty commits by default
> **Requirement:** Committing with nothing included MUST be refused with an explanatory
> message, unless the user explicitly opts into an empty commit.
> **Acceptance:** With nothing included, Commit is refused with a message saying so and
> `git rev-parse HEAD` is the same before and after. With the explicit opt-in on, the empty
> commit is created.
> **Tests:** `IT-CMT-051`, `UT-CMT-051`

> **REQ-CMT-052 (MUST)** — Refuse empty message by default
> **Requirement:** Committing with an empty or whitespace-only message MUST be refused,
> with the message editor focused.
> **Acceptance:** A message of "" and a message of spaces and newlines are each refused, the
> message editor has focus, and `HEAD` is unchanged.
> **Tests:** (planned) `IT-CMT-052`, `UT-CMT-052`

> **REQ-CMT-053 (MUST)** — Detached HEAD and in-progress warnings
> **Reference implementation:** `Warn when committing in detached HEAD or during rebase` (verified
> `settings.detached.head`).
> **Requirement:** Committing while in detached HEAD, or during a rebase, MUST show a
> confirmation naming the state. The warning MUST be suppressible by setting.
> **Acceptance:** On a detached HEAD, and during any in-progress rebase (stopped for an edit
> or on a conflict), Commit shows a confirmation that names the state; Cancel leaves `HEAD`
> unchanged. With the suppression setting on, no confirmation appears.
> **Tests:** (planned) `IT-CMT-053`, `UT-CMT-053`

> **REQ-CMT-054 (SHOULD)** — CRLF warning
> **Reference implementation:** `Warn if CRLF line separators are about to be committed` (verified
> `settings.crlf`), with `Commit As Is` / `Fix and Commit` choices.
> **Requirement:** When staged content would introduce CRLF separators contrary to the
> repository's `.gitattributes`/`core.autocrlf`, a warning SHOULD offer to commit as-is or
> normalise first.
> **Tests:** `UT-CMT-054`, `IT-CMT-054`

> **REQ-CMT-055 (SHOULD)** — Large file warning
> **Reference implementation:** `Warn when committing files larger than` *N* `MB` (verified
> `settings.large.files`).
> **Requirement:** Committing a file above a configurable size SHOULD warn, naming the file
> and its size.
> **Tests:** (planned) `IT-CMT-055`, `UT-CMT-055`

> **REQ-CMT-056 (SHOULD)** — Problematic filename warning
> **Reference implementation:** `Warn when committing files with names that might cause issues on other
> systems` (verified `settings.bad.file.names`).
> **Requirement:** Filenames invalid on Windows, or differing only by case from an existing
> tracked path, SHOULD produce a warning.
> **Tests:** `UT-CMT-056`, (planned) `IT-CMT-056`

> **REQ-CMT-057 (MUST)** — Git hooks
> **Reference implementation:** a per-commit `Run Git hooks` option, plus an advanced setting
> *"Do not run Git commit hooks"*.
> **Requirement:** Hooks MUST run by default. A per-commit toggle MUST map to
> `--no-verify`. Hook output MUST be shown in full on failure, and MUST NOT be truncated.
> **Acceptance:** A `pre-commit` hook exiting non-zero aborts the commit and its stderr is
> displayed.
> **Tests:** (planned) `IT-CMT-057`, (planned) `IT-CMT-058`, `UT-CMT-057`, `IT-CMT-051`

> **REQ-CMT-058 (MUST NOT)** — Hooks respect workspace trust
> **Requirement:** Hooks MUST NOT be executed while `workspace.isTrusted` is false.
> **Rationale:** hooks are arbitrary repository-supplied executables.
> **Acceptance:** In an untrusted workspace, commit is disabled entirely rather than run
> with `--no-verify`.
> **Tests:** (planned) `IT-ARC-042`, `UT-CMT-058`

### 7.7 Committing across repositories

> **REQ-CMT-070 (MUST)** — One action, one message, as many commits as needed
> **Reference implementation:** the changes view is not repository-scoped, and a commit spans whatever roots
> its included files belong to.
> **Requirement:** Commit MUST act on the whole inclusion set regardless of how many
> repositories it spans, creating one commit per affected repository, each with the same
> message, author and trailers. Repositories with nothing included MUST be skipped silently.
> **Acceptance:** Including two files from repo A and one from repo B and committing once
> produces exactly two commits, with identical messages, and nothing in repo C.
> **Tests:** `UT-CMT-070`

> **REQ-CMT-071 (MUST)** — Say plainly that it is not atomic
> **Requirement:** A commit spanning several repositories cannot be atomic — Git has no
> cross-repository transaction. Before the first commit is written, the UI MUST state how
> many repositories will be committed to and name them. It MUST NOT imply a single
> operation.
> **Acceptance:** The commit button or its adjacent summary reads as a multi-repository
> action and names the repositories when more than one is affected.
> **Tests:** `IT-CMT-072`, (planned) `E2E-CMT-070`, `UT-CMT-071`

> **REQ-CMT-072 (MUST)** — Deterministic order, isolated failure
> **Requirement:** Repositories MUST be committed in a deterministic order — innermost
> first, then by path — so a partial failure is reproducible. A failure in one repository
> MUST NOT roll back or block the others; the operation MUST continue and report per
> repository.
> **Acceptance:** With a `pre-commit` hook failing in repo B, repo A still commits and the
> result names A as committed and B as failed, with B's hook output.
> **Tests:** (planned) `IT-CMT-073`, (planned) `IT-CMT-074`, `UT-CMT-072`

> **REQ-CMT-073 (MUST)** — One result, itemised
> **Requirement:** The outcome MUST be a single notification listing each repository, its
> new commit's short hash, and its file count; failures listed with their error. It MUST NOT
> produce one notification per repository
> ([REQ-NTF-004](#201-notifications)). The notification MUST NOT say *Committed* when no repository got a commit.
> **Acceptance:** A three-repository commit produces one notification with three rows.
> **Tests:** (planned) `IT-CMT-075`, `UT-CMT-073`

> **REQ-CMT-074 (MUST)** — Per-repository options resolve per repository
> **Requirement:** Amend, sign-off, hook execution, signing and the CRLF and large-file
> checks MUST be evaluated against each affected repository's own configuration and state.
> Amend MUST be refused for the whole action if it would be invalid in any affected
> repository, naming which.
> **Acceptance:** Amending with two repositories affected, where one has an unpushed HEAD and
> the other's HEAD is on a protected branch, is refused and names the second.
> **Tests:** (planned) `IT-CMT-076`, (planned) `IT-CMT-077`, `UT-CMT-074`

> **REQ-CMT-075 (MUST)** — Commit and Push fans out too
> **Requirement:** Commit and Push MUST push each repository it committed to, and MUST
> report per repository. A push failure in one MUST NOT undo any commit.
> **Observed:** each push of Commit and Push MUST run in its own cancellable
> *"Pushing <branch> to <remote>"* progress notification, with `--progress`, which shows git's
> and its hooks' stderr line by line as it arrives, as Push does (REQ-SYN-030). A Cancel stops the
> push, keeps the commit, and the repository's row says *"could not push: the push was cancelled"*.
> When git had sent the commits, the row says what REQ-SYN-030 finds: pushed, or that the remote may have them.
> A Cancel of Commit that came after git made the commit keeps it and pushes nothing (REQ-TW-032).
> **Acceptance:** Commit and Push across two repositories pushes both and reports both;
> with one remote unreachable, the other still pushes and the failure is named. With a pre-push
> hook that prints a line and then sleeps 30 s, the line is shown in the Pushing notification;
> Cancel then ends the push within 20 s, the commit stays, and the remote is unchanged.
> **Tests:** `IT-CMT-075`, (planned) `IT-CMT-078`, (planned) `IT-SYN-042`

### 7.8 Rollback

> **REQ-CMT-060 (MUST)** — Rollback
> **Reference implementation:** `ChangesView.Revert` and `Vcs.RollbackChangedLines`, both bound to
> `Ctrl+Alt+Z`; the action's display text is `Rollback` (verified
> `changes.action.rollback.text`).
> **Requirement:** A Rollback action bound to `Ctrl+Alt+Z` MUST discard changes to the
> selected files after a confirmation listing them. The confirmation MUST offer an
> option that deletes the untracked files in the selection. The option also deletes the staged
> added files of the selection. Its label MUST count each file that it deletes, and the text MUST be true for each
> button. When nothing can be rolled back, a message without a **Rollback** button MUST tell this. From the Explorer, this is
> also true for a file or a folder with no change. For a folder with changes, a message MUST point to the Changes view.
> When git fails or does not start for one repository, a message MUST tell this, and the next repositories MUST still run.
> **Acceptance:** Rolling back a modified and an added file reverts the former and, only
> with the option checked, deletes the latter.
> In the Changes view the confirmation is the one of
> [REQ-NTF-021](docs/requirements/field-batches.md#2944-a-confirmation-inside-its-view), and the option is a check box.
> **Tests:** (planned) `IT-CMT-061`, `UT-CMT-060`, `IT-CMT-060`, `UT-NTF-021`, `IT-NTF-021`, `E2E-NTF-021`

> **REQ-CMT-061 (MUST)** — Rollback is never silent
> **Requirement:** Rollback MUST NOT proceed without confirmation, and the confirmation MUST
> state the file count. A "don't ask again" option MUST NOT be offered for whole-file
> rollback.
> When Rollback writes over something on disk that is not the file of the selected row, or that is no longer in the
> index, the confirmation MUST name it. It MUST name only what the restore writes over, MUST say when this is a folder with all
> its contents, and MUST say for a file if the staged or the committed version comes back.
> Rollback MUST NOT delete a git repository. When a folder that Rollback would replace is or contains one, Rollback MUST NOT
> run for any file of the selection, and a message MUST name the folder.
> **Rationale:** this is the most common irreversible data loss in a Git UI.
> **Acceptance:** Rolling back three files shows a confirmation that states "3 files";
> declining changes no file on disk. The confirmation has no "don't ask again" control for
> whole-file rollback.
> **Tests:** (planned) `IT-CMT-062`, `UT-CMT-061`, `UT-NTF-021`, `IT-NTF-021`, `E2E-NTF-021`

## 8. Diff viewer

VS Code's native diff editor is good and MUST be reused where it suffices. The gap versus
The reference implementation is in the option set and in three-way comparison.

### 8.1 Reuse the native diff editor

> **REQ-DIF-001 (MUST)** — Use `vscode.diff` for two-way comparison
> **Requirement:** Two-way comparisons MUST be opened with the `vscode.diff` command against
> virtual documents, not a custom webview.
> **Rationale:** the native editor brings syntax highlighting, folding, find, accessibility
> and theming for free.
> **Acceptance:** Comparing a file at two revisions opens a native diff editor tab.
> **Tests:** `IT-DIF-001`

> **REQ-DIF-002 (MUST)** — Virtual documents for historical content
> **Requirement:** File content at a revision MUST be served through a
> `TextDocumentContentProvider` on a dedicated URI scheme encoding repository, revision and
> path. Temporary files on disk MUST NOT be used.
> **Acceptance:** Opening the same revision twice reuses one document; no temp files appear.
> **Tests:** `UT-DIF-002`, (planned) `IT-DIF-002`

> **REQ-DIF-003 (MUST)** — Historical content is read-only
> **Requirement:** Documents served for a committed revision MUST be read-only. Only the
> working-tree side of a diff may be editable.
> **Acceptance:** Typing into the left pane of a revision diff is rejected.
> **Tests:** (planned) `IT-DIF-003`

> **REQ-DIF-004 (MUST)** — Correct titles
> **Requirement:** Diff tab titles MUST identify both sides unambiguously, using short
> hashes and the file's basename, with the full paths and revisions in the tooltip.
> **Acceptance:** A diff of `a1b2c3d` vs working tree is titled distinguishably from
> `a1b2c3d` vs `e4f5g6h`.
> **Tests:** `UT-DIF-004`

> **REQ-DIF-005 (SHOULD)** — Multi-file review
> **Requirement:** Where a whole commit's files are reviewed outside the Changes view, the
> review SHOULD open the multi-file changes editor via the `vscode.changes` command rather
> than N separate diff tabs. A comparison of [REQ-DIF-042](docs/requirements/field-batches.md#2914-reviewing-a-change-as-a-whole)
> does not: it lists its files in the Changes view, so this applies to
> Update Project's *View Commits* only.
> **Tests:** (planned) `IT-DIF-005`

### 8.2 Comparison entry points

> **REQ-DIF-010 (MUST)** — The comparison command set
> **Reference implementation:** verified action IDs and default bindings.
> **Requirement:** The extension MUST provide each comparison command in the table below as a
> contributed command, reachable from the Command Palette, with Show Diff bound to `Ctrl+D`.
> **Acceptance:** Every row of the table maps to a registered command listed in the Command
> Palette, and `Ctrl+D` runs Show Diff; the pair of contents each command opens is asserted by
> `IT-DIF-010`, which is planned.
> **Tests:** `UT-DIF-010`, (planned) `IT-DIF-010`

| Command | Reference action | Verified shortcut |
|---|---|---|
| Show Diff | `Diff.ShowDiff` / `Compare.SameVersion` | `Ctrl+D` |
| Compare with Branch or Tag… | `Git.CompareWithBranch` | — |
| Compare with Revision | `Compare.Specified` | — |
| Compare with Latest Repository Version | `Compare.LastVersion` | — |
| Compare with Local | `Vcs.ShowDiffWithLocal` | — |
| Compare Before with Local | `Vcs.ShowDiffWithLocal.Before` | — |
| Compare Versions *(two commits)* | `Vcs.Log.CompareRevisions` | — |
| Show Diff in New Window | `Diff.ShowStandaloneDiff` | — |

> **Requirement:** All of the above MUST be implemented as commands, contributed to the
> relevant context menus, and available from the Command Palette.
> **Acceptance:** Every row resolves to a registered command; each produces the documented
> pair of contents.
> **Tests:** (planned) `IT-DIF-010` (one case per row)

> **REQ-DIF-011 (SHOULD)** — Compare with clipboard
> **Requirement:** A command SHOULD diff the active file, or the current selection, against
> the clipboard.
> **Tests:** (planned) `IT-DIF-011`

> **REQ-DIF-012 (MUST)** — Rename following
> **Requirement:** Comparisons across revisions MUST follow renames, so a file renamed
> between the two revisions diffs against its former path rather than appearing as an
> add/delete pair.
> **Acceptance:** A file renamed three commits ago diffs correctly against its old path.
> **Tests:** `UT-DIF-012`, (planned) `IT-DIF-012`

### 8.3 Diff options

The reference implementation's option enums, verified verbatim from the diff message resources:

| Group | Verified label | Values |
|---|---|---|
| `Ignore Changes` | `option.ignore.policy.group.name` | `Do not ignore`, `Trim whitespaces`, `Ignore whitespaces`, `Ignore whitespaces and empty lines` |
| `Highlighting Mode` | `option.highlighting.policy.group.name` | `Highlight lines`, `Highlight words`, `Highlight split changes`, `Highlight characters`, `Do not highlight` |
| `Highlighting Level` | `highlighting.level` | `Inspections`, `Syntax`, `None` |
| — | `collapse.unchanged.fragments` | `Collapse Unchanged Fragments` |
| — | `settings.context.lines` | `Context lines:` |
| — | `settings.go.to.the.next.file.after.reaching.last.change` | *(boolean)* |
| Viewers | `side.by.side.viewer` / `unified.viewer` / `combined.side.by.side.viewer` | `Side-by-side viewer`, `Unified viewer`, `Split` |

> **REQ-DIF-020 (MUST)** — Whitespace policy
> **Requirement:** The extension MUST expose the four `Ignore Changes` policies above and
> apply them by passing the corresponding flags (`-w`, `-b`, `--ignore-blank-lines`, none)
> to the underlying git invocation, so the *content* of the comparison changes, not merely
> its rendering.
> **Acceptance:** With `Ignore whitespaces`, a reindentation-only commit shows no changed
> hunks.
> **Tests:** `UT-DIF-020`, `IT-DIF-020`

> **REQ-DIF-021 (SHOULD)** — Persist per surface
> **Requirement:** The ignore policy SHOULD be remembered separately for the log diff, the
> commit diff and the blame diff, because the useful default differs between them.
> **Tests:** (planned) `IT-DIF-021`, `UT-DIF-021`

> **REQ-DIF-022 (SHOULD)** — Navigation parity
> **Reference implementation:** `NextDiff` = `F7`, `PreviousDiff` = `Shift+F7`,
> `Diff.NextChange` = `Alt+Shift+Right`, `Diff.PrevChange` = `Alt+Shift+Left`,
> `Diff.ApplyLeftSide` = `Ctrl+Alt+R`, `Diff.ApplyRightSide` = `Ctrl+Alt+A`,
> `Diff.FocusOppositePane` = `Ctrl+Shift+Tab` (all verified from the default keymap).
> **Requirement:** The extension SHOULD contribute an optional keybinding profile mapping
> these to VS Code's native diff navigation commands, disabled by default and enabled by a
> single setting.
> **Rationale:** `F7` and `Ctrl+D` collide with VS Code defaults; opt-in avoids surprising
> users.
> **Tests:** `E2E-DIF-022`, `UT-DIF-021`

> **REQ-DIF-023 (SHOULD)** — External diff and merge tools
> **Reference implementation:** `Enable external tools`, per-filetype tool table, and the parameter
> placeholders `%1` left, `%2` right, `%3` base, `%4` output, with a
> `Trust process exit code` option (all verified).
> **Requirement:** The extension SHOULD support launching a configured external diff or
> merge tool, using the same four placeholders, with a per-tool "trust exit code" option
> controlling whether success is inferred from exit status or confirmed by the user.
> The merge tool does not start on a symbolic link. A message says how to end the conflict.
> no `Enable external
> tools` switch: a configured tool is offered. The tool tables stay `machine`-scoped, so a repository cannot name a
> program, and an untrusted workspace runs none (REQ-ARC-041). `externalTools.enabled` is dropped.
> **Acceptance:** Configuring `sideBySide "%1" "%2"` and invoking external diff launches it with
> the right two files.
> **Tests:** `UT-DIF-023`, `IT-DIF-023`

### 8.4 Three-way comparison

> **REQ-DIF-030 (MUST)** — Three-way viewer exists
> **Requirement:** The extension MUST provide a three-way comparison surface used by both
> the staged-file comparison ([REQ-CMT-022](#7-commit-tool-window)) and conflict resolution
> ([conflict resolution](#15-conflict-resolution)). Because the native merge editor is not
> addressable ([REQ-ARC-012](#3-platform-constraints-and-architecture)), this MUST be the
> extension's own webview.
> **Acceptance:** `Compare HEAD, Staged and Local Version` opens a three-pane view.
> **Tests:** (planned) `IT-DIF-030`

> **REQ-DIF-031 (MUST)** — Pane roles and labels
> **Reference implementation (verified):** `merge.version.title.our` = `Your version`,
> `merge.version.title.base` = `Base version`, `merge.version.title.their` =
> `Changes from server`, `merge.version.title.merged.result` = `Result`; the merge tool's
> columns are `Yours ({0})` and `Theirs ({0})`.
> **DP3 (DESIGN.md D1 A) — amended:** the default pane titles are `Yours`, `Base version`, `Theirs`, `Result`; *server* was wrong for a local branch.
> **Requirement:** The three-way view MUST label its panes with the role *and*, where known,
> the ref they come from — for example `Yours (feature/x)` — never bare "Left" and "Right".
> **Acceptance:** During a merge of `feature/x` into `main`, the panes name both branches.
> **Tests:** `UT-DIF-031`, (planned) `E2E-CNF-031`

### 8.5 The three-pane comparison

*"Option 3 and fallback/configurable Option 4"* — the three-pane
comparison of REQ-DIF-030 is built in the extension's own webview, and an external diff tool
can be chosen instead. *"You'd need to write all the reqs and docs for the diff view too, to
protect against changes."* The behaviour the view follows is stated below, point by point; it is
specified here, and no other program's code is used.

Running an external tool inside the editor window was considered and rejected as the default: an
extension cannot host another program's window (and Wayland forbids it outright).

> **REQ-DIF-050 (MUST)** — Three columns, named, with their editability shown
> **the side-by-side view:** one column per version, each headed by its label (`-L`/`--label`).
> **Requirement:** `Compare HEAD, Staged and Local Version` MUST open one tab with three
> columns — **HEAD**, **Staged**, **Local** — each headed by its name and showing that version
> with line numbers. HEAD is read-only and MUST say so in its heading. The same view serves the
> three revisions of a caller that names them (*Compare Three Versions*, for instance a
> conflict's stages 1, 2 and 3), with REQ-DIF-031's labels. A conflicted file's own row never
> opens it: it opens the merge view ([REQ-CMT-022](#7-commit-tool-window), N2).
> **Acceptance:** For a file that differs in all three, one tab opens with three labelled
> columns holding the three versions read from git and from disk.
> **Tests:** `UT-DIF-050`, `IT-DIF-050`

> **REQ-DIF-051 (MUST)** — Changed blocks, coloured as the side-by-side view colours them
> [REQ-DIF-105](docs/requirements/field-batches.md#2918-reports-of-2026-10-28-to-2026-10-30)
> supersedes the colours below: removed red, changed blue, added green, a conflict orange, each from the theme.
> **Reference behaviour:** chunks are `insert`, `delete`, `replace` or `conflict`;
> `insert` and `delete` share one colour (`sideBySide:insert`), `replace` has its own, `conflict` a
> third.
> **Requirement:** Between each pair of adjacent columns the view MUST find the blocks of lines
> that differ, classify each as insert, delete or replace, and colour both sides of each block:
> inserts and deletes in one colour, replacements in another, and conflicts (in the conflict
> view) in a third — every colour taken from the editor theme (REQ-ARC-032), using the diff
> editor's own inserted and removed colours where they apply.
> **Acceptance:** A line added in Staged and a line changed in Local are coloured differently,
> and both change with the theme.
> **Tests:** `UT-DIF-051`, `IT-DIF-050`

> **REQ-DIF-052 (MUST)** — Links between matching blocks
> **Reference behaviour:** a strip between two panes draws, for every chunk, a filled
> curved band from its lines in one pane to its lines in the other; an empty side is a line.
> **Requirement:** Between adjacent columns the view MUST draw one band per changed block,
> joining its range on the left to its range on the right, curved, in the block's colour, and
> following the panes as they scroll. A block that is empty on one side MUST still be drawn, as
> a band narrowing to a line.
> **Acceptance:** Scrolling either pane moves the bands with the lines they join.
> **Tests:** `UT-DIF-052`, `E2E-DIF-052`

> **REQ-DIF-053 (MUST)** — The columns scroll together
> **Reference behaviour:** the panes are aligned at a sync point near
> the middle of the view, through the chunks, and a scroll set by syncing does not start
> another.
> **Requirement:** Scrolling any column MUST scroll the others so that the line at the middle of
> the view corresponds across all three, mapped through the changed blocks; inside a block of
> different lengths the position is carried proportionally. A scroll caused by this MUST NOT
> cause another.
> **Requirement:** The same holds in the two-column diff
> ([REQ-DIF-071](#86-the-side-by-side-diff-the-default-viewer)) and in the merge view
> ([REQ-CNF-040](#155-the-three-way-merge-view-the-default): the two sides, the merged text and,
> when shown, the base). *"Depending on which pane you scroll … the windows shall move in
> different speed, as to always best display the changes related to where that window which is
> being scrolled"* — whichever column the user scrolls is the one that sets the pace, and the
> others move more or less than it so that each changed block in the scrolled column keeps its
> link band running level with the same block in its neighbour: the reported screenshot shows
> the right column scrolled and the middle column's text *not* arriving at the middle of the
> left one. The mapping MUST be made from the lines as drawn (each line's measured top and
> height from the editor, not `lineHeight × line number`), so that a taller line — a wrapped
> line, a `CONFLICT` box ([REQ-CNF-041](#155-the-three-way-merge-view-the-default)) — does not
> shear the columns, and it MUST be monotonic: two bands never cross. Near the top and the end
> of a column, where it cannot scroll as far as the mapping asks, the others MUST stop at their
> own end rather than leave the blocks out of line in the middle.
> the middle-line sync from the measured line
> positions only. No anchoring on the change blocks and no smoothing. **Implemented** in
> 3fe69719 and bbc31f11 (`UT-DIF-053`, `E2E-CNF-045`).
> **Acceptance:** With ten lines inserted in Local, scrolling Local past them leaves Staged and
> HEAD showing the lines that correspond, not the same line numbers. In the merge view, with a
> three-line side change opposite a 30-line `CONFLICT` box, scrolling the right column moves the
> left and the merged column so that the line at the middle of the right column faces its
> counterpart in each of them (within one line) and no band crosses another, scrolled from
> either side and from the merged column.
> **Tests:** `UT-DIF-053`, (planned) `E2E-DIF-053`, `E2E-CNF-045`

> **REQ-DIF-054 (MUST)** — The editor's font and the theme's colours
> **Requirement:** The columns MUST use the editor font (`--vscode-editor-font-family`, `-size`,
> `-weight`) and only theme colours (`--vscode-*`, REQ-ARC-032), so the view reads like the
> editor beside it and follows theme changes, light, dark and high contrast.
> **Acceptance:** The view's stylesheet names no font and no colour literal; switching theme
> recolours an open view.
> **Tests:** `UT-DIF-054`

> **REQ-DIF-055 (MUST)** — Moving between changes
> **Reference behaviour:** `view.next-change` = Alt+Down, Alt+KP_Down, Ctrl+D;
> `view.previous-change` = Alt+Up, Alt+KP_Up, Ctrl+E.
> **Requirement:** Next Change and Previous Change MUST move to the next or previous changed
> block, by those keys and by buttons in the view's toolbar, and bring it into view in every
> column. At the last or first change it MUST say so rather than wrap silently; in a diff
> opened from the Changes view it goes on to the next or previous file first
> ([REQ-DIF-127](#87-the-compare-view)). A view MUST
> open placed at its first change (the merge view at its first conflict), in every column,
> unless the user has already moved it; a re-render after an action keeps the position
>.
> **Requirement:** The key a tooltip names MUST be a key that works: every
> shortcut this view and the merge view show is a contributed keybinding, active when the view
> has focus, and the tooltip text is read from the binding, not typed beside it. At activation
> the extension MUST compare its default keys with the user's `keybindings.json` and, where a
> binding of the user's (or another extension's) takes the same key in the same context, tell
> the user, naming the key and the command that holds it, with an action to open Keyboard
> Shortcuts at the conflicting entry so they can change either. On first start the conflicts
> are listed on the welcome page ([REQ-SET-020](#88-gongjubaos-views-everywhere-in-vs-code)),
> not in a pop-up; a conflict that appears later (a new binding, a new version's key) is
> announced once, with an action that opens that page.
> **Acceptance:** Three presses of Alt+Down on a file with three changes visit each once; a
> fourth says there are no more. The key in each toolbar tooltip, pressed, does what the
> tooltip says. With a user binding that takes Alt+Down in the same context, first start
> lists it on the welcome page with a way to change either side; a conflict added later is
> announced once, and the second activation does not repeat it. A file whose first change is
> far below the top opens with that change in view in every column, and a conflicted file
> opens with its first conflict in view; scrolling away and then acting on a block does not
> send the view back.
> **Tests:** `UT-DIF-055`, `E2E-DIF-055`, `IT-DIF-055`

> **REQ-DIF-056 (SHOULD)** — Acting on a block from the gap between columns
> **Reference behaviour:** each chunk has an arrow in the gutter
> to replace the other side with it (Alt+Left / Alt+Right push, Alt+Shift+Right / Alt+Shift+Left
> pull), with delete and insert modes.
> **Requirement:** For the staged comparison, a block's arrows SHOULD do what moving that change
> means here: Local → Staged stages the block, Staged → HEAD's side unstages it, Staged → Local
> discards the local change in that block after confirming. HEAD is never written.
> **Acceptance:** Pushing one block of two from Local to Staged stages that block only, as
> `git diff --cached` shows.
> **Tests:** (planned) `IT-DIF-056`

> **REQ-DIF-057 (SHOULD)** — The changed characters inside a changed line
> **Reference behaviour:** an `inline` tag marks the differing text inside replaced
> lines, skipped above 20 000 characters.
> **Requirement:** Inside a replaced block the view SHOULD mark the characters that differ, with
> the diff editor's inserted and removed text colours, and skip it for blocks above the same
> limit.
> **Tests:** (planned) `UT-DIF-057`

> **REQ-DIF-058 (SHOULD)** — Syntax colouring as in the editor
> **Requirement:** The columns SHOULD be syntax-coloured with the grammar VS Code uses for the
> file and the active colour theme's token colours, both read from the installed extensions —
> not bundled — so the colours are the editor's own. A file with no grammar stays plain.
> **Constraint:** in a remote session (SSH, WSL, a Dev
> Container) the extension host sees only the extensions installed **where it runs** and
> VS Code's built-ins, and the VS Code server ships no theme and no grammar extension (B
> measured the 1.141 server). So the views are syntax-coloured only by a theme and grammars
> installed on the remote side; VS Code's own themes and grammars stay on the client. Without
> a remote-side theme the views are plain, and the extension says so: one information message
> per session, in a remote session only (not a banner inside the view), and one line in the
> output channel per theme, and per language for a grammar that is missing. Setting
> `remote.extensionKind` to `["workspace"]` for a marketplace theme or grammar extension puts
> it on the remote side (B2's report, not verified by D).
> **Acceptance:** In a remote session with no theme installed on the remote side the views are
> plain and the extension says why: the information message once, and the output-channel line
> once for that theme; with a theme installed there they are coloured, and a local session
> shows no such message.
> **Readability (amended by [REQ-DIF-123](docs/requirements/field-batches.md#2936-diff-blocks-are-continuous-rounded-and-in-vs-codes-diff-colours)):**
> a token colour under 3:1 on a diff highlight (a removed, inserted, changed or conflicting line, or a changed
> character) is moved in lightness until it reaches 3:1 there, its hue and saturation kept, so a comment still reads
> as a comment. 3:1 is WCAG's minimum for large text and graphical objects. A token that reaches it keeps the
> theme's own colour, as in VS Code's diff; before the amendment the target was 4.5:1.
> **Language:** *"can you use the same sources as vscode to identify the file
> types?"* A column's language MUST be the one VS Code gives the file: from its name and extension,
> `files.associations`, and the grammars' first-line patterns (a shebang such as `#!/bin/bash` in a file with no
> extension). A revision of a file MUST take the language of the file's own document when it is not plain text, so
> a language the user set on the file (*Change Language Mode*), or VS Code's guess for a file shown in an editor,
> colours every column of it. When the revision itself is plain text, the view MUST open the file's document to
> ask (for example a bash file without the `.sh` extension: a revision has no editor, so VS
> Code gives it a language only from its path and its own first line). A column that is still plain text MUST
> take the language of another column of the same file, so a side without the shebang is coloured as the side
> with it. A renamed side keeps the language of its own path. A file with no shebang that is not shown in an
> editor stays plain: VS Code guesses its language only in an editor.
> **Tests:** `UT-DIF-058`, `IT-DIF-058` (a shebang, `files.associations`, a language the user set, and a shebang on one side only), `E2E-DIF-058`, `E2E-DIF-106` (JSON, YAML and an extension's grammar)

> **REQ-DIF-059 (MUST)** — The change map
> **Reference behaviour:** a narrow strip beside the scrollbar shows every chunk of the
> whole file in its colour, and clicking it scrolls there.
> **Observed:** *"a quick preview panel, where you can see
> quickly where in the code will be changes … within the scrollbar, indicators for where in the
> whole file there are the changes."* Raised from SHOULD to MUST; nothing of it is built (no
> change map in `src/webview/`, checked in the code, 2026-10-25).
> one change-map strip at the right edge of the
> right-most column, showing the whole file's changes; in the merge view conflicts are red and
> dimmed once resolved.
> two strips at a column's edge (its
> scrollbar and the map) waste space: the map becomes the column's only vertical scrollbar, the
> two-column diff's left column gets its own map of its side's changes, and the marks take VS Code's
> diff colours at full strength.
> every column that scrolls gets its own map as
> its scrollbar: Yours, Merged and Local in the merge view (Base too, for consistency), all three
> panes in the three-column comparison.
> **Requirement:** Every side-by-side view — the two-column diff, the three-column comparison and
> the merge view ([REQ-CNF-040](#155-the-three-way-merge-view-the-default)) — MUST show a change
> map for the whole file in every column that scrolls: one narrow strip at the column's right edge,
> of the changes relevant to that column in its own lines (a two-column diff column and a
> three-column pane: every change of the file, the far pair's carried over through the alignment
> in the three-column comparison; a merge view side: its differences from Merged and its conflicts;
> Merged: its differences from either side and every conflict; Base: what each side changed from
> it and every conflict), as tall as the
> scroller's track and in place of its native vertical scrollbar (the horizontal one stays),
> with one mark per changed block at the block's place in the whole file (its first line over
> the file's line count, so a mark is never thinner than 2 px), coloured as
> [REQ-DIF-051](#85-the-three-pane-comparison) colours the block, and in the merge
> view a conflict in red (the conflict colour), drawn dimmed once resolved
> ([REQ-CNF-041](#155-the-three-way-merge-view-the-default)). The strip MUST also mark the part
> of the file now in view as the scrollbar's thumb: a drag on the thumb MUST move the view by the
> drag's distance, a click elsewhere on the strip or a drag from there MUST scroll the columns there through the
> alignment ([REQ-DIF-053](#85-the-three-pane-comparison)), the wheel over it MUST scroll the
> column, every strip MUST keep the columns aligned, and it MUST follow edits
> as the blocks are re-computed. Colours come from the theme (REQ-ARC-032, REQ-A11Y-010): the
> editor's overview ruler colours at full opacity; a
> mark is more than a colour (a conflict mark is wider than a change mark), so it reads without
> colour vision. A file of 100 000 lines draws the map in one frame from the block list, never
> from the lines. The strip is for the pointer only and is hidden from assistive technology;
> the keyboard reaches the same places with Next and Previous Change (Alt+Down, Alt+Up,
> REQ-DIF-055), and the column keeps scrolling with the keyboard and with find, the native
> scrollbar's absence notwithstanding.
> **Acceptance:** In a file of 2 000 lines changed at lines 10, 900 and 1 900 the map shows
> three marks at 0.5 %, 45 % and 95 % of its height (within 2 px), in the colours of their
> blocks; no column of any of the three views has a native vertical scrollbar, each has a map; in
> the two-column diff the left column's map marks its side's changes, in the three-column
> comparison each pane's map marks every change of the file at its own lines, in the merge view
> Yours, Merged, Local and Base each mark their own; pressing the thumb does not scroll, and dragging it by
> 60 px scrolls by 60 px times the content's height over the strip's, both columns alike;
> the viewport mark follows the scrolling; a click at the second mark scrolls the
> columns so that block is at the middle of the view in every column. In the merge view an
> unresolved conflict is marked in the conflict colour and the mark dims when its second side
> is decided. Typing a new change in the Local column adds its mark.
> **Tests:** `UT-DIF-059` (the marks' positions from a block list), `IT-DIF-059` (in under a frame, `perf` label), `E2E-DIF-059`

> **REQ-DIF-060 (MUST)** — An external diff tool, when chosen
> **Requirement:** The setting `gongjubao.diff.threeWayViewer` MUST choose between `webview`
> (the default, this section) and `external`. With `external`, the comparison MUST start the
> first `gongjubao.externalTools.diff` tool configured for the file, with `%1` HEAD, `%3` Staged
> and `%2` Local — HEAD and Staged written to temporary files that are removed when the tool
> exits, Local the real file, so edits saved there are the working copy's — without a shell, and
> not at all in an untrusted workspace (REQ-ARC-041). If no tool is configured or found, the
> webview MUST open instead, saying why. Local is the real file or, for a symbolic link, a read-only copy of its target
> path.
> **Acceptance:** With `external` set and a tool configured, the tool starts with the three
> versions; with no tool, the webview opens and a message names the setting.
> **Tests:** `UT-DIF-060`, `IT-DIF-060`

> **REQ-DIF-061 (MUST)** — The versions come from the file's own repository
> **Requirement:** Each version MUST be read from the repository that owns the file
> (REQ-GIT-031), never from the first one discovered.
> **Acceptance:** In a workspace with three repositories, comparing a file of the third shows
> that repository's HEAD.
> **Tests:** `IT-DIF-061`

> **REQ-DIF-062 (MUST)** — Large files stay usable
> **Requirement:** Finding the changed blocks MUST stay bounded: past a fixed size the unmatched
> middle of the file is treated as one block rather than computed line by line, so the view
> opens and scrolls without stalling the editor.
> **Acceptance:** Two unrelated 3 000-line versions open as one replaced block.
> **Tests:** `UT-DIF-051`, `IT-DIF-062` (the cost against the table it replaced, `perf` label)

### 8.6 The side-by-side diff, the default viewer

Decided by the user on 2026-10-08: every comparison this extension opens uses the side-by-side
view of [the three-pane comparison](#85-the-three-pane-comparison), in two columns for two versions; VS Code's own diff editor is the fallback
a setting selects.

> **REQ-DIF-070 (MUST)** — The side-by-side diff is the default
> **Requirement:** Every two-way comparison the extension opens — a working-tree or staged
> change, a commit against its parent, a file at two revisions, a stash entry, a comparison with
> a branch — MUST open in the side-by-side view when `gongjubao.diff.viewer` is `side-by-side`
> (the default), and in VS Code's diff editor through `vscode.diff` when it is `native`.
> Opening a second comparison MUST reuse the tab, as REQ-DIF-050's view does. A binary file,
> or one whose sides cannot be read as text, MUST open with `vscode.diff` whatever the setting,
> and say why.
> REQ-DIF-001 ("two-way comparisons MUST be opened with `vscode.diff`") holds for
> the `native` setting only.
> Compare with Clipboard compares two documents, not two
> revisions, and stays native. Tier 2 sets `native` for the suites written before the view
> (`tests/integration/support/harness.ts`) and the side-by-side tests set `side-by-side`; tier 3's
> main window sets `native` and the side-by-side E2E tests run in the fresh window.
> A comparison either of whose sides is larger
> than VS Code's `diffEditor.maxFileSize` (megabytes; `0` is no limit) MUST NOT be read: sizes come
> from `git cat-file -s` and the file system, the view shows the size and the bound, and a
> **Diff Anyway** button in the middle of the view reads both sides. Nothing is written from the
> view while it shows that notice.
> **Acceptance:** With `gongjubao.diff.viewer` set to `side-by-side`, a working-tree change,
> a commit against its parent, a stash entry and a branch comparison each open in the
> side-by-side view, in one reused tab; with `native` each opens through `vscode.diff`. A
> binary file opens with `vscode.diff` and says why. A comparison over
> `diffEditor.maxFileSize` shows the size and the bound and reads nothing until Diff Anyway
> is pressed.
> **Tests:** `IT-DIF-070`, `UT-DIF-070`, `E2E-DIF-070`

> **REQ-DIF-071 (MUST)** — Two columns, as the side-by-side view draws them
> the block colours are [REQ-DIF-105](docs/requirements/field-batches.md#2918-reports-of-2026-10-28-to-2026-10-30)'s.
> **Requirement:** The view MUST show the two versions side by side, older on the left, with
> the link column between them, and every rule of REQ-DIF-051 to REQ-DIF-055 — block colours,
> curved links and insertion points, scrolling together at the middle of the view, the
> editor's font and theme, Next/Previous Change on `Alt+Down`/`Alt+Up` — applied to two columns.
> The alignment, bands and sync are the three-pane view's tested
> functions (UT-DIF-051…055), reused; no separate unit test.
> **Acceptance:** Open a two-way comparison: two columns, older on the left, a link column
> between them. Scrolling one column scrolls the other at the middle of the view, and
> `Alt+Down` / `Alt+Up` go to the next / previous change.
> **Tests:** `E2E-DIF-071`

> **REQ-DIF-072 (MUST)** — The working-tree side is an editor
> **Requirement:** When one side is the file on disk, that column MUST be a text editor:
> typing, selection, undo and redo, find, and `Ctrl+S` writing the file. Edits MUST be
> re-compared as they are made, and a change to the file from elsewhere MUST reload the
> column unless it has unsaved edits, in which case the user MUST be asked. The other sides
> MUST be read-only (REQ-DIF-003). The editor component is CodeMirror 6, bundled.
> Save writes only inside the repository and refuses a symbolic link. A handed-over comparison saves through a link that
> stays inside. A refused save keeps the text.
> **Acceptance:** In a comparison whose right side is the file on disk, typing, undo, redo
> and find work in that column and `Ctrl+S` writes the file; the blocks are recomputed as
> you type. A change to the file from outside reloads the column, unless it has unsaved
> edits, in which case the user is asked. The other column accepts no typing.
> **Tests:** `IT-DIF-072`, `E2E-DIF-072`

> **REQ-DIF-073 (MUST)** — Block actions, as the side-by-side view's arrows
> **Reference behaviour:** the link column draws an arrow on each block; a click replaces the
> other side's block with this one, Shift+click deletes the block, and Ctrl+click offers
> *Copy up* / *Copy down*, which insert it and keep both. `Alt+Left`/`Alt+Right` push the
> block under the caret; `Alt+Shift+Right`/`Alt+Shift+Left` pull.
> **Requirement:** Each block MUST carry those actions, in that form, toward every side that
> can change. Where the side that changes is git's index, the action MUST go through git:
> taking a working-tree block into the index stages exactly that block, taking an index block
> back unstages it, and discarding a working-tree block restores the index's text. A side
> that is a commit MUST NOT be a target.
> A symbolic link is staged as a link, and only as a whole.
> **Acceptance:** Clicking a block's arrow replaces the other side's block with this one;
> Shift+click deletes it; Ctrl+click offers Copy up and Copy down. With the index as the
> target, taking a working-tree block stages exactly that block (`git diff --cached` shows
> it and nothing else), taking an index block back unstages it, and discarding a
> working-tree block restores the index's text. No arrow points at a commit side.
> **Requirement:** *Copy to left* and *Copy to right* (the block under the
> caret, the side-by-side view's push) MUST each have a keybinding, with the keys REQ-DIF-055's tooltip rule
> and conflict notice cover. The toolbar MUST also carry two buttons, **Apply all changes from
> left** and **Apply all changes from right**, each taking every block of that side into the
> other (through git where that side is the index, as above), and each action and button in
> this view MUST carry an icon as well as its text (a codicon: an arrow for each direction, a
> double arrow for Apply all, up and down for Previous and Next Change).
> **Keys (default):** *Copy to left* `Alt+Left`, *Copy to right* `Alt+Right`, active while the
> side-by-side diff tab has focus (`activeWebviewPanelId == 'gongjubao.sideBySideDiff'`) and nowhere
> else; `Alt+Left`/`Alt+Right` are VS Code's Navigate Back/Forward elsewhere, and the
> tab's binding takes them only there. *Apply all* has no key.
> **Acceptance:** The caret in a block, Copy to right's key puts the left
> text on the right and Copy to left's puts the right text on the left. Apply all from left
> makes the right side equal the left; Apply all from right the reverse. Every toolbar button
> shows an icon.
>
> | Button | Glyph name (`src/webview/icons.ts`) |
> |---|---|
> | Previous Change / Next Change | `up` / `down` |
> | Copy to Left / Copy to Right | `left` / `right` |
> | Apply All Changes from Left | `all-right` (double arrow, toward the right side) |
> | Apply All Changes from Right | `all-left` (double arrow, toward the left side) |
>
> `Alt+Left` / `Alt+Right` as Copy to left / right: kept;
> the icon map above: approved as it is.
> **Tests:** `UT-DIF-073`, `IT-DIF-073`, `IT-DIF-055` (the copy keys reach the page), (planned) `UT-DIF-077`, (planned) `IT-DIF-077`

> **REQ-DIF-074 (MUST)** — Titles say both sides
> **Requirement:** Each column heading MUST name its version — the path and the short hash,
> `Index`, or `Working Tree` — with the full path and revision on hover; the tab title MUST be
> the file's basename and both short identities (REQ-DIF-004, which the native editor could
> meet only in part).
> **Acceptance:** Each column heading shows the path and short hash, `Index` or
> `Working Tree`; hovering shows the full path and revision; the tab title is the file's
> basename with both short identities.
> **Tests:** `UT-DIF-074`

> **REQ-DIF-075 (SHOULD)** — The diff settings apply — **withdrawn**
> **What it said:** `diff.highlightingMode` (lines, words, characters, none — REQ-DIF-057's
> changed characters), `diff.contextLines`, `diff.collapseUnchanged` and
> `diff.goToNextFileAfterLastChange` (with the Compare view) SHOULD act on this view.
> **Why withdrawn:** nothing ever read the four settings; they are dropped and gone from
> the manifest and from REQ-SET-010's catalogue.

> **REQ-DIF-076 (MUST)** — No proposed API
> **Requirement:** Staging and discarding by block MUST work in the stable build with no
> proposed API; the proposed-API variant (REQ-CMD-014, REQ-PKG-026), which existed only for
> the diff editor's gutter toolbars, is retired once this view is the default. The `native`
> setting keeps the stable build's CodeLens actions.
> Retired: the variant's runner label, scripts, packaging
> and release step are gone, and REQ-ARC-014, REQ-TST-056 and REQ-CMD-014 are withdrawn.
> **Acceptance:** In the stable build with no proposed API enabled, staging a block and
> discarding a block both work, and the manifest has no `enabledApiProposals`.
> **Tests:** `UT-DIF-076`, `IT-DIF-076`

### 8.7 The Compare view

> **REQ-DIF-080 (MUST)** — A Compare container with its own activity-bar icon
> **Requirement:** Reviewing more than one file — a commit, a stash, a branch comparison, the
> working tree — MUST fill a **Compare** view in its own activity-bar container (codicon
> `diff`), listing the files of the change set with their status letters, grouped by folder,
> and naming in its title what is compared (`a1b2c3d ↔ parent`, `main ↔ feature/x`). Selecting
> a file MUST open it in the one side-by-side tab. REQ-DIF-005's `vscode.changes` is used only
> under `diff.viewer: native`.
> **Acceptance:** Opening a commit's changes fills the Compare view in its own activity-bar
> container with the files, their status letters, grouped by folder, under a title naming
> what is compared (`a1b2c3d ↔ parent`); selecting a file opens it in the one side-by-side
> tab. Under `native`, `vscode.changes` is used instead.
> **Tests:** (planned) `IT-DIF-080`, (planned) `UT-DIF-080`

> **REQ-DIF-081 (MUST)** — Moving through the files
> **Requirement:** Next File and Previous File MUST move through the list from the view and
> from the side-by-side tab.
> the clause *"past the last change
> of a file, Next Change SHOULD go to the next file when `diff.goToNextFileAfterLastChange` is on"* is removed with
> the setting, which nothing read (decision 1). In a diff opened from the Changes view, Next Change goes to the next
> file without a setting (REQ-DIF-127).
> **Acceptance:** Next File and Previous File move through the list from the view and from
> the side-by-side tab.
> **Tests:** (planned) `IT-DIF-081`

> **REQ-DIF-127 (MUST)** — The changes of all files are one list
> **Requirement:** The changes of all files are one list. In a diff opened from the Changes view, Next Change at the
> last change MUST open the next file of that view, in its display order and under its filter, at its first change;
> Previous Change at the first change MUST open the file before at its last change. The tab, the pane and the focus
> MUST stay. Space in the read-only column MUST stage the change under the caret and go to the next change not staged,
> in the next file when this one has none below. In an editable column Space MUST type. A file that changes its section
> or leaves the list MUST NOT change which file comes next. At either end the view MUST say so and not wrap. Files that
> cannot be shown as text, conflicts, submodules and ignored files are skipped and named. Unsaved edits MUST NOT be lost
> without a question.
> **Requirement:** Space on a staged change MUST unstage it and stay. Ctrl+Space is the one line. In *Unstaged Changes
> Only* (REQ-DIF-122) Space does what ← does, then the same step. A box ticked with the mouse MUST NOT open another
> file. A file that is too large to load stops the step at its notice. Space MUST NOT leave a file with unsaved edits;
> the view says *Save your edits first: Space stages only what is saved.* Next Change, Previous Change and Space
> pressed while the next file opens MUST act on that file; a write pressed then MUST NOT. The boxes of
> a file that is left MUST be written to the index, and a write that fails MUST name its file. A comparison that is not
> from the Changes view, and VS Code's own diff (`gongjubao.diff.viewer: native`), stay on their file.
> **Acceptance:** with a filter, one staged file, two changed files with a binary file between them, and a new file:
> Space from the first change of the first changed file stages every change up to the new file, skips the binary file
> and names it, and then says that nothing is left to stage. Alt+Up goes back through every change to the staged file
> and says that it is the first. Four fast presses of Space stage the same as four slow ones. With an unsaved edit,
> Alt+Down asks, Cancel stays with the edit and the focus, and Space stays without a question.
> **Tests:** `UT-DIF-127`, `IT-DIF-127`, `E2E-DIF-127`

> **REQ-DIF-128 (SHOULD)** — The current change is marked
> **Observed:** *"I need more visual feedback for which change is currently selected for review/staging when going
> through a file."* Only the caret marked the change that Next Change, Previous Change, Space and Ctrl+Space act on.
> **Approved:** the mockup's variant A, answer given in the session, all defaults, 2026-12-21.
> **Amends:** REQ-DIF-123 keeps the line highlight off a block. The frame is not a line highlight and is drawn over it.
> **Requirement:** In the two-column comparison, the current change is the block under the caret of the column that
> has the focus, or that had it last. The view MUST mark it so:
> 1. A 2 px solid frame with 4 px corners, the gutter included, round the block in each column, in `focusBorder`
>    (high contrast: `contrastActiveBorder`). A side with no lines of the block has a 2 px line where they would be.
>    The other blocks have no frame. In high contrast they keep the 1 px dashed outline of REQ-DIF-123.
> 2. The band between the columns outlined 2 px at full strength in the same colour. The other bands keep 1 px at 60 %.
> 3. The block's line numbers bold in `editorLineNumber.activeForeground`, in both columns.
> 4. A tag on the frame's top edge at the right of the read-only column, while the caret is in that column and Space
>    acts there. The tag holds the glyph of the block's box (empty, tick or dash) and the state (*Not staged*,
>    *Staged*, *{n} of {m} lines staged*, *Staged differently*). Then it holds the key *Space* in `keybindingLabel`
>    colours and what Space does (*Stage, then next change*, *Unstage*, *Stage the rest, then next change*). Its
>    background is `editorWidget.background`, its border the frame colour. In *Unstaged Changes Only* the tag has no glyph and says *Not staged* and *Stage, then next change*.
>    While unsaved edits keep Space from staging in *Unstaged Changes Only*, the action is *Save first* and the tooltip
>    is *Save your edits first: Space stages only what is saved.*; while a write runs or git is locked, the action is
>    *Wait* and the tooltip is the reason that Space reads out.
>    Where Space does nothing or types, there is no tag. The tag MUST NOT show in a column narrower than 360 px. Near
>    the column's top it hangs from the frame's bottom edge, and it MUST NOT show while the block is above the column.
>    Its tooltip names Ctrl+Space (*Ctrl+Space stages or unstages one line*) where Ctrl+Space stages.
> 5. The toolbar status *Change {n} of {m} · {state}* (without the state where nothing is staged). When the caret moves
>    to another change, a screen reader MUST hear the same as the tag shows, through the page's one live region. When
>    only the state changes, it MUST hear the new state. The sentence of REQ-DIF-103 said in the same task comes first
>    in the same read-out, and it is still said once.
> 6. While the comparison does not have the focus, the frame, the tag and the band outline at 50 %.
>
> The marker uses no new colour, no hue for the state and no animation. The merge view has no current change that Space
> acts on and keeps its marks.
> **Acceptance:** with three changes, the caret on the second in HEAD's column: one frame in each column round that
> block and its gutter, the band between them 2 px, its line numbers bold, the tag *Not staged · Space Stage, then
> next change* on the frame's top edge, and *Change 2 of 3 · Not staged* in the status. Ctrl+Space shows *1 of 2 lines
> staged*; Space goes to the third change, a removed line, with a 2 px line in the working tree's column; Alt+Up shows
> *Staged* and *Unstage*. The caret in the working tree's column, or a column of less than 360 px, shows no tag. Focus
> elsewhere in VS Code shows the marker at 50 %. The colours are the theme's in dark, light and high contrast.
> **Tests:** `UT-DIF-128`, `IT-DIF-128`, `E2E-DIF-128`

> **REQ-DIF-129 (MUST)** — A long line does not stop the comparison
> **Observed:** *"We have a problem with big diffs. We need a cutoff or partial diff, some way to work around that
> problem"*. A changed file of one line of 1 140 607 characters froze the comparison, and the extension host ran out of
> memory, again on each diff after a restart.
> **Approved:** the limit 10 000 characters, answer given in the session, 2026-12-22.
> **Requirement:** A changed line longer than 10 000 characters MUST NOT be compared within itself in any view (the
> side-by-side comparison, the merge view). Such a line MUST be marked as one changed line on both sides, and the view
> MUST say so once per file in its status line (*Line {n} is too long to compare within it: shown as one changed
> line.*). The line diff of the file, the stage boxes, Space, the arrows and Save MUST still work on that line as a
> whole. No work on a single line may grow faster than linearly with its length.
> **Acceptance:** a file of one line of about 1 million characters, changed in a few places, opens in the comparison
> within the time of a short file plus its transfer; the extension host's heap grows by less than 300 MB; the page
> answers at once.
> **Tests:** `UT-DIF-129`, `IT-DIF-129`, `E2E-DIF-129`

### 8.8 GongJuBao's views everywhere in VS Code

Requested by the user on 2026-10-10: *"use our diff in whole vscode for diff and our merge in
whole vscode for merge (default: yes, ask question on first install through a dialog)"* and
*"hide vscode GIT icon on the left side (default: no, ask question on first install through a
dialog)"* — *"if possible"*.

> **REQ-DIF-090 (MUST)** — Every diff opens side-by-side, whoever opens it
> **Requirement:** With `gongjubao.diff.everywhere` on (the default), a text diff editor that
> anything else opens — VS Code's Source Control view, its built-in Git extension, the Timeline,
> another extension — MUST be replaced by the side-by-side view of the same two documents, the
> side that is a writable file on disk being the editable column. It MUST NOT replace a diff
> this extension opened itself (`diff.viewer: native`, the binary fallback), a notebook diff,
> or anything while `diff.viewer` is `native`.
> Save writes only inside the repository and refuses a symbolic link. A handed-over comparison saves through a link that
> stays inside. A refused save keeps the text.
> **Constraint:** VS Code has no API to choose the editor another extension's `vscode.diff`
> opens in; the replacement is made when the tab appears, so the native editor may show for an
> instant first.
> **Acceptance:** Opening a change from VS Code's own Source Control view shows the
> side-by-side tab and no text-diff tab. Explorer's **Compare Selected** on two files (N5, the
> owner, 2026-10-12) shows the side-by-side tab too: the two documents it hands to
> `vscode.diff` are replaced like any other, a file on disk being the editable column
> ([REQ-DIF-072](#86-the-side-by-side-diff-the-default-viewer)). `IT-DIF-093` asserts it for two
> non-file (`untitled:`) documents, which is the harder case; it does not open real files.
> **Tests:** `IT-DIF-090`, `IT-DIF-093`

> **REQ-DIF-091 (MUST)** — Every merge opens in GongJuBao's merge view
> **Requirement:** With `gongjubao.merge.everywhere` on (the default), VS Code's three-way
> merge editor, opened for a conflicted file by anything else, MUST be replaced by this
> extension's merge view for that file: the three-column merge of
> [REQ-CNF-040](#155-the-three-way-merge-view-the-default).
> **Acceptance:** With `gongjubao.merge.everywhere` on, opening a conflicted file in VS
> Code's merge editor (for instance from the Source Control view) shows this extension's
> merge view for that file instead; with it off, VS Code's merge editor stays.
> **Tests:** `IT-DIF-091`, `E2E-DIF-091`

> **REQ-DIF-092 (MUST)** — A comparison follows the file as it is typed into
> **Source:** the user, 2026-10-10: editing a file that was already staged left its open
> comparison as it was, and the unstaged change showed nowhere; "it should do both".
> **Requirement:** A working-tree column MUST show the file as its editor holds it, unsaved
> edits included, and follow them as they are typed. A file's **HEAD ↔ Staged** comparison
> MUST become **HEAD | Staged | Local** in three columns while the file differs from what is
> staged, and two columns again when it no longer does; either is redrawn when the file is
> typed into, saved, staged or unstaged. The change of columns MUST NOT cover the editor: it
> waits until the comparison's tab is in view, opens in its column and leaves focus where it is.
> three columns rather than retargeting to Staged ↔ Local,
> and following the typing rather than the saves.
> **Acceptance:** Stage a change, then type another in the same file: the open HEAD ↔ Staged
> comparison becomes HEAD | Staged | Local while the file differs from the index, and shows
> the unstaged change; after that is staged too, it is two columns again. The switch does
> not take focus or cover the editor.
> **Tests:** `IT-DIF-092`

> **REQ-TW-030 (MAY)** — *Withdrawn — VS Code does not let an extension remove its Source Control icon*
> **Withdrawn 2026-10-10, on measurement, as its own constraint said it would be.** Hiding all three
> of VS Code's Source Control views through its generated `<view>.removeView` commands — with the
> container shown first, and without — left the icon in the activity bar of a real 1.141 window
> (E2E-TW-030, run twice, then removed). Its visibility is workbench state
> (`workbench.activity.pinnedViewlets2`) no extension can write. The user's own route stays: right-
> click the icon, **Hide 'Source Control'**, which VS Code remembers. It read:
> *Was:* **SHOULD** — VS Code's own Source Control icon can be hidden
> **Requirement:** With `gongjubao.hideBuiltInSourceControl` on (default off), VS Code's
> Source Control container SHOULD leave the activity bar, and come back when the setting is
> turned off.
> **Constraint:** no API hides another container's activity-bar item; its visibility is
> workbench state an extension cannot write. Whether hiding the container's views (VS Code's
> generated `<view>.removeView` commands) takes the icon with them is to be measured before
> this is built, and the requirement is withdrawn if it does not.
> *Tests (retired with it):* `E2E-TW-030`

> **REQ-SET-020 (MUST)** — Asked once, on first install
> **Requirement:** The first time the extension activates for a user, it MUST open a **welcome
> page** in a webview, not a dialog: a banner across the top (name, version, one line on what the
> extension is), and beneath it the settings a new user chooses first, in labelled groups. Each
> control writes its setting as it is changed, with the current value shown; at least *open
> every diff in the extension's views* (Explorer's Compare Selected among them) and *open every
> merge in them* (both on by default),
> and, under **Viewers**, the two-way and three-way viewers (`diff.viewer`,
> `diff.threeWayViewer`). A control accepts only the keys and values of its own setting. The
> page also lists, under **Shortcuts**, every key of this
> extension that another binding takes in the same context
> ([REQ-DIF-055](#85-the-three-pane-comparison)), each with an action to rebind
> one side, so the conflict is settled where the user is already choosing. Conflicts the page
> listed are not announced again by the startup notice. It also offers the reference implementation's `Alt+9` and `Alt+0` for
> the tool windows, naming what holds each now ([REQ-TW-003](#52-container-layout)). There
> is no keymap-profile control: the profile is removed (REQ-CMD-030). Closing the page keeps the
> defaults. It MUST NOT open again on an ordinary later activation or in another workspace,
> nor for a user who has already set either everywhere-setting, **except** as
> [REQ-SET-041](docs/requirements/field-batches.md#2918-reports-of-2026-10-28-to-2026-10-30)
> says: on the first activation after every version change while the page's *Open this page after updates*
> box is ticked (REQ-SET-042), and never after a re-enable; a command (*Open Settings*, REQ-SET-043)
> opens it on request and the settings stay where they can be changed. The page uses theme
> colours only (REQ-ARC-032) and no remote content.
> the page also opens after an update that changes the minor
> or major version (not a patch, not a pre-release) and after every re-enable (REQ-SET-041); this amends
> "MUST NOT open again" above. Its re-enable part is superseded by REQ-SET-041.
> a webview with a landing banner and settings organised
> beneath it, replacing the one-question dialog; the question it asked, and the shortcut
> conflicts, are on this page; the keymap profiles are gone.
> both everywhere-settings (*open every diff in the
> extension's views*, *open every merge in them*) default to **on**: confirmed. The merge
> view's `Ctrl+K` is gone (REQ-CNF-042), so the page lists no key as beginning a VS Code chord
> and no longer shows the example chord `Ctrl+K Ctrl+S`.
> The second question, about VS Code's Source Control icon, went with
> [REQ-TW-030](#88-gongjubaos-views-everywhere-in-vs-code), withdrawn on measurement.
> **Acceptance:** On a fresh profile the first activation opens the welcome page once, with
> its banner and grouped settings; changing a control writes the user setting at once and the
> control shows it after a reload; closing the page keeps the defaults. A value outside a
> setting's choices, or a key the page does not hold, is refused and nothing is written. With a
> user binding that takes `Alt+Down`, the Shortcuts group lists it. A second activation, another workspace, or a user who has
> already set either everywhere-setting does not open it; *Open Settings* does. At a 1 120 px
> window the page's groups and rows stack one under the other and none overlaps another
>.
> **Tests:** `IT-SET-020`, `E2E-SET-020`

## 9. File history and selection history

### 9.1 File history

> **REQ-HIS-001 (MUST)** — Show History for a file
> **Reference implementation:** `Vcs.ShowTabbedFileHistory`, reachable from the editor, the Project view and
> the changes tree; it opens a History tab in the Git tool window.
> **Requirement:** A command MUST open a history view for the active file or the selected
> file, listing every commit touching it with subject, author, date and hash.
> **Acceptance:** Invoking it on a file with 40 commits lists 40 entries.
> **Tests:** (planned) `IT-HIS-001`

> **REQ-HIS-002 (MUST)** — Follow renames
> **Reference implementation:** the History tab has a `Renaming` column, expandable to show rename history.
> **Requirement:** History MUST follow renames by default (`git log --follow`), and MUST
> mark the commit at which the path changed, showing both the old and new path.
> **Acceptance:** History of a twice-renamed file spans all three path lifetimes and marks
> both rename points.
> **Tests:** `UT-HIS-002`, `IT-HIS-002`

> **REQ-HIS-003 (MUST)** — Branch scope
> **Reference implementation:** the History tab has a Branch filter — *"select a branch to review changes
> made to a file within this branch"*. The verified empty-state message when a commit is
> outside the selected branches is *"{0} does not exist in history for {1} in selected
> branches"*, with a *"View and show all branches"* link.
> **Requirement:** File history MUST default to the current branch and MUST offer an
> all-branches mode. When a sought commit is outside the current scope, the view MUST say so
> and offer to widen the scope.
> The all-branches mode is a title-bar toggle on the History view;
> the sought commit is the one Show History is run with from the Log's changed-files pane, and
> "outside the scope" means the current branch does not contain it, not that it is past the
> rows loaded so far.
> **Acceptance:** File history opens on the current branch and the all-branches toggle
> widens it. Show History on a commit the current branch does not contain says so and offers
> to widen the scope.
> **Tests:** `IT-HIS-003`, `IT-HIS-004`, `UT-HIS-003`

> **REQ-HIS-004 (MUST)** — History context menu
> **Reference implementation:** verified group `Vcs.FileHistory.ContextMenu`: `Vcs.CopyRevisionNumberAction`,
> `ChangesView.CreatePatchFromChanges`, `Vcs.GetVersion`,
> `Vcs.Log.OpenRepositoryVersion` (`Show File at Revision`), `Vcs.ShowDiffWithLocal`,
> `Diff.ShowDiff`, `Diff.ShowStandaloneDiff`, `Vcs.Log.ShowAllAffected`
> (`Show All Affected Files`), `Vcs.Log.AnnotateRevisionAction` (`Annotate`),
> `Vcs.Log.SelectInLog` (`Show in VCS Log`); Git adds `Git.Revert.In.Log`,
> `Git.Fixup.To.Commit`, `Git.Squash.Into.Commit`, `Git.CreateNewTag`.
> **Requirement:** Each revision row MUST offer all of the above, mapped to this extension's
> commands, in VS Code's own context menu (owner-decided 2026-11-15:
> [REQ-CMD-012](#182-menu-structure)), with the commands' titles; where the History needs a twin no command
> names (the file's own Copy Diff and Save Patch…, Blame from a webview), a History-only command carries it.
> **Acceptance:** Every listed item is present; `Show in VCS Log` selects that commit in the
> Log tab, resetting filters if needed per [REQ-LOG-080](#6-log-tab-and-commit-graph).
> **Tests:** `IT-HIS-005`, `E2E-HIS-032`, `UT-HIS-003`, `UT-HIS-005`

> **REQ-HIS-005 (MUST)** — Show all affected files
> **Reference implementation:** `VcsHistory.ShowAllAffected` bound to `Alt+Shift+A` (verified); the dialog
> title is `Paths Affected by Commit {0}` (verified).
> **Requirement:** From a revision, a command MUST list every path that commit touched, not
> only the file whose history is open.
> **Acceptance:** From a revision in the file history, the command lists every path that
> commit touched, including files other than the one whose history is open.
> **Tests:** `IT-HIS-006`, (planned) `UT-HIS-003`

> **REQ-HIS-006 (SHOULD)** — Directory history
> **Requirement:** History SHOULD be openable for a directory, listing commits touching
> anything beneath it.
> **Tests:** (planned) `IT-HIS-007`, `UT-HIS-006`

> **REQ-HIS-007 (SHOULD)** — History up to here
> **Reference implementation:** `History Up to Here` in the Changed Files pane.
> **Requirement:** From a commit's file entry, a command SHOULD open that file's history
> truncated at that commit.
> **Tests:** (planned) `IT-HIS-008`, `UT-HIS-006`

### 9.2 Show history for selection

This is the feature the user called out specifically, and it is the one most often missing
from VS Code Git extensions.

> **REQ-HIS-010 (MUST)** — Show History for Selection
> **Reference implementation:** `Vcs.ShowHistoryForBlock`, contributed to `Git.FileActions` (verified). The
> documented behaviour: *"The history for the selected fragment will open in a separate
> window. If nothing is selected, the history will be displayed for the current line."*
> **Requirement:** A command MUST show the history of the selected line range, or of the
> caret's line when there is no selection, implemented with `git log -L <start>,<end>:<path>`.
> **Acceptance:** Selecting lines 10–20 of a file and invoking the command lists only
> commits that changed that range, and each entry shows the range's diff at that revision.
> **Tests:** `UT-HIS-010` (`-L` output parsing), (planned) `IT-HIS-010`, (planned) `E2E-HIS-010`

> **REQ-HIS-011 (MUST)** — Range tracking is honest about its limits
> **Requirement:** `git log -L` tracks a range through a single file's history. Where the
> range's content originated in a different file, the view MUST NOT claim the history is
> complete; it MUST show a terminal marker indicating the trail ended at that commit.
> **Acceptance:** A range whose code was moved in from another file ends with the marker
> rather than silently truncating.
> **Tests:** (planned) `IT-HIS-011`

> **REQ-HIS-012 (MUST)** — Bounded cost
> **Requirement:** `git log -L` is expensive. The command MUST run with progress and MUST be
> cancellable, MUST stream results as they arrive rather than waiting for completion, and
> MUST warn before running on a range in a file with more than a configurable number of
> revisions.
> **Acceptance:** Running it on a large file shows incremental results within 1 s and can be
> cancelled.
> **Tests:** (planned) `IT-HIS-012`, (planned) `IT-PERF-012`

> **REQ-HIS-013 (MAY)** — *Withdrawn — superseded by [REQ-HIS-023](#9-file-history-and-selection-history)*
> **Withdrawn 2026-09-03, by the specification's owner, on field evidence.** It read:
> *"Re-invoking the command with a different selection SHOULD reuse the same view rather
> than accumulating tabs."*
> **Why it was wrong:** it optimised for one of two real needs and forbade the other.
> Following the active editor and keeping a chosen file's history on screen are both
> wanted, and a single reused view can only do one of them. The requirement had assumed
> that the alternative to one view was unbounded growth; it is not — a permanent tab plus a
> configurable, evicting set is bounded and does both. REQ-HIS-023 replaces it outright.
> **Level is `MAY` deliberately.** The specification is append-only because a requirement
> edited in place silently invalidates the packages that already claimed it, and `WP-3.7`
> is closed and claims this id. Deleting the line would leave that claim dangling; leaving
> a binding level would leave two requirements contradicting each other. `MAY` is the one
> level the parser treats as non-binding, so the id stays valid, `WP-3.7`'s record stays
> honest, and nothing here governs any longer.
> **Tests:** (planned) `IT-HIS-013`, `UT-HIS-006`

### 9.3 Browsing a repository at a revision

> **REQ-HIS-020 (SHOULD)** — Open This Commit in New Window
> **Reference implementation:** `Git.BrowseRepoAtRevision` — `Show Repository at Revision` (verified).
> **Requirement:** From a commit, the command **Open This Commit in New Window** SHOULD make a detached
> git worktree at that commit and open it in a new window. The worktree MUST stand beside the main
> checkout, with the name `<repository>-<first 8 characters of the commit>`. The command MUST open a
> worktree that it made before again while the HEAD of that worktree is the commit. It MUST NOT change,
> reset or reuse a folder that is something else or that stands on another commit. It MUST then use the
> next free name. The submodules that the user has initialised MUST be filled in the new worktree at the
> state of that commit. If one cannot be filled, the window MUST still open, and a message MUST name it.
> **Acceptance:** Opening a revision from five years ago lets the user browse and open files
> as they were then, its submodules included.
> **Tests:** `IT-HIS-020`, `UT-HIS-003`, `UT-HIS-020`, `UT-HIS-026`, `UT-HIS-029`

> **REQ-HIS-021 (SHOULD)** — Get file from revision
> **Reference implementation:** `Vcs.GetVersion`.
> **Requirement:** A command SHOULD overwrite the working-tree copy of a file with its
> content at a chosen revision, after confirmation naming both.
> When the revision has no file at the path, the command MUST say so and change nothing.
> **Acceptance:** The confirmation names the file and the revision; declining changes
> nothing.
> **Tests:** `IT-HIS-022`, `UT-HIS-003`

> **REQ-HIS-022 (SHOULD)** — History follows the active editor
> **Observed (v0.2.0):** with the Git container open, the History view keeps showing
> whatever was last asked for; opening another file changes nothing.
> **Requirement:** While the History view is visible, it SHOULD track the active editor and
> show that file's history without being asked. Tracking MUST stop while a manually
> requested history is in front (REQ-HIS-023), and MUST NOT run while the view is hidden —
> a `git log --follow` per editor change in a background view is cost for nothing.
> **Acceptance:** With the History view open, switching editors shows the new file's history
> within one refresh; hiding the view stops the queries.
> **Tests:** `UT-HIS-022`, `IT-HIS-022`

> **REQ-HIS-023 (MUST)** — One permanent following tab, plus a bounded set of pinned ones
> **Supersedes [REQ-HIS-013](#9-file-history-and-selection-history)**, which required a
> single reused view. See that entry for why it was withdrawn.
> **Observed (v0.2.0):** the user named the conflict themselves — following the active
> editor and keeping a chosen file's history on screen are contradictory, and both are
> real — and specified the resolution.
> **Requirement:** The History view MUST present:
> - **One following tab**, showing the active editor's file per
>   [REQ-HIS-022](#9-file-history-and-selection-history). It is **permanent**: it MUST NOT
>   be closeable, and MUST be present even when no editor is open, showing an empty state
>   rather than disappearing.
> - **Pinned tabs** for manually requested histories, capped at **3** (no setting:
>   `history.maxPinnedTabs` is dropped). Requesting one past the cap MUST replace the least recently used
>   rather than refuse or grow. Re-requesting an already-pinned file MUST raise its tab
>   rather than open a second.
>
> A history requested for a **selection** ([REQ-HIS-010](#9-file-history-and-selection-history))
> or a **directory** ([REQ-HIS-006](#9-file-history-and-selection-history)) opens as a
> pinned tab like any other.
>
> *"for the Following: sections in the
> History window, the selected files shall be also like the boxes for filtering for names and branches in the Log
> window. and capped to only use 1 line and ... on the left side with the full path if hovering"*. Each tab MUST be
> drawn as the Log's filter chip (one shared rule, not a copy), the following tab reading `Following: <path>`, a
> pinned tab its path (or `path:start-end`) with its ✕ inside the chip. The tabs MUST stay on one line: a path too
> long for the view MUST be cut at its **start** with an ellipsis, so the file name stays visible, and the full text
> MUST be the tab's tooltip and accessible name. Too many for the line, every chip gives way, its path first; the
> row clips rather than wrap.
> **Acceptance:** The following tab has no close affordance. With three
> histories pinned, requesting a fourth leaves three pinned tabs and the least recently
> used one is gone. With three paths each longer than the view, the three chips sit on one line, each the Log
> filter chip's padding, border, radius, colours and height, each path cut at its start with its last characters
> shown, and each tab's tooltip is its full text.
> **Tests:** `UT-HIS-023`, (planned) `IT-HIS-023`, `E2E-HIS-023`

> **REQ-HIS-024 (MUST)** — History is reachable from where the file is
> **Observed (v0.2.0):** *"I didn't find a show history for file"* — `Show History` is in
> no menu at all, only the command palette, and directory history is implemented but has no
> route to it.
> **Requirement:** `Show History` MUST appear in the Explorer's context menu for a file
> **and for a folder**, and in the editor's context menu. `Show History for Selection` MUST
> appear in the editor's context menu when there is a selection. A command reachable only
> from the palette is not discoverable, and this extension already contributes an Explorer
> submenu it could have lived in.
> **Acceptance:** Right-clicking a file, a folder, and a selection each offers the
> corresponding history command.
> **Tests:** `UT-HIS-024`, (planned) `E2E-HIS-024`

## 10. Blame (annotate)

### 10.1 Core

> **REQ-BLM-001 (MUST)** — Annotate a file
> **Reference implementation:** `Annotate` / `Vcs.Log.AnnotateRevisionAction`; the gutter action is
> *Annotate with Git Blame*. There is **no default keyboard shortcut** (verified — the
> action carries no `keyboard-shortcut` element in the default keymap).
> **Requirement:** A command MUST toggle per-line blame annotation for the active editor,
> showing at minimum the abbreviated hash, the author and the date of the commit that last
> touched each line.
> **Acceptance:** Toggling on shows one annotation per line; toggling off removes all
> decorations.
> **Tests:** `IT-BLM-001`, `UT-BLM-001`

> **REQ-BLM-002 (MUST)** — Approximate column, honestly
> **Requirement:** Annotations MUST be rendered with `TextEditorDecorationType` `before`
> attachments, padded to a computed uniform width so they read as a column. The
> documentation MUST state that this is not a true pinned gutter and scrolls with the text.
> **Rationale:** the real gutter holds one small icon and no text
> ([REQ-ARC-013](#3-platform-constraints-and-architecture)); the compromise is real and
> user-visible.
> **Acceptance:** With annotations on, all annotation text starts at the same column.
> **Tests:** `UT-BLM-002` (width computation), `E2E-BLM-002` (one x for the column)

> **REQ-BLM-003 (SHOULD)** — Age colouring
> **Reference implementation:** `View | Colors` offers `Order`, `Author` and `Hide` (verified
> `annotations.color.mode.order` / `.author` / `.hide`).
> **Requirement:** Annotation background SHOULD be tintable by commit recency or by author,
> or disabled, matching those three modes.
> **Acceptance:** In Order mode, the oldest and newest commits render distinguishably.
> **Tests:** (planned) `IT-BLM-003`

> **REQ-BLM-004 (SHOULD)** — Name format
> **Reference implementation (verified):** `Full Name`, `First Name`, `Last Name`, `Initials`, `Email`.
> **Requirement:** The author field SHOULD be formattable with those five options.
> **Tests:** `UT-BLM-004`

> **REQ-BLM-005 (MUST)** — Blame options
> **Reference implementation (verified):** `annotations.options.ignore.whitespaces` = `Ignore Whitespaces`,
> `annotations.options.detect.movements.within.file` = `Detect Movements Within File`,
> `annotations.options.detect.movements.across.files` = `Detect Movements Across Files`,
> plus a commit-timestamp toggle.
> **Requirement:** The extension MUST expose those options, mapping to `git blame -w`,
> `-M` and `-C` respectively, and MUST re-run blame when they change.
> the two movement
> options are one setting, `blame.detectMoves`: **Off**, **Within file** (`-M`) or **Across files** (`-M -C`).
> While it is unset, a user's old `blame.detectMovementsAcrossFiles: true` reads as Across files and
> `blame.detectMovementsWithinFile: true` as Within file.
> **Acceptance:** Enabling `Detect Movements Within File` reattributes lines moved within
> the file to their original commit.
> **Tests:** `UT-BLM-005`, `IT-BLM-005`

> **REQ-BLM-006 (MUST)** — Support `blame.ignoreRevsFile`
> **Reference implementation:** **not supported.** Verified by absence — no `ignoreRevs` string exists
> anywhere in the Git message resources, and long-standing feature requests
> remain the only trace of it.
> **Requirement:** The extension MUST honour `blame.ignoreRevsFile` from git config and MUST
> auto-detect a `.git-blame-ignore-revs` file at the repository root, passing
> `--ignore-revs-file`. A setting MUST allow disabling this.
> no setting of the
> extension's: the file is always used, and git's own
> `git config blame.ignoreRevsFile ""` turns it off, the auto-detected `.git-blame-ignore-revs` too, while no other value
> of that key names a file (git applies every value that names one, so a global file stays in use beside a local `""`).
> From git 2.98, an empty value turns off every file that git read before it, a global one included.
> `blame.useIgnoreRevsFile` is dropped.
> **Rationale:** this is a deliberate improvement on the reference implementation. A
> repository that has had a mass reformat is unreadable without it.
> **Acceptance:** With a reformat commit listed in `.git-blame-ignore-revs`, blame attributes
> those lines to the prior substantive commit.
> **Tests:** `UT-BLM-006`, (planned) `IT-BLM-006`

### 10.2 Interaction

> **REQ-BLM-010 (MUST)** — Annotation actions
> **Reference implementation (verified):** `action.annotate.revision.text` = `Annotate Revision`,
> `action.annotate.previous.revision.text` = `Annotate Previous Revision`, plus
> Copy Revision Number, Show Diff, and hide/restore of a revision.
> **Requirement:** Clicking or right-clicking an annotation MUST offer: Show Commit
> Details, Show Diff for This Commit, Copy Revision Number, Blame Revision, Blame
> Previous Revision, Show in Log, and Show History for This Line (named *Annotate …* before
> DESIGN.md D10 B).
> **Requirement:** Blame Revision and Blame Previous
> Revision MUST work the reference implementation's way: each opens the file **as it was at that revision**
> (Blame Revision) or **at that line's previous revision** (Blame Previous Revision) in a
> **read-only editor tab beside the current one** — the revision document the diff views
> already serve — annotated as of that revision. The current editor and its annotation are
> untouched, so an annotate command never removes an annotation; the toggle that hides one is
> a separate command. Where git names no previous revision (a boundary or first commit), the
> command says so, as [REQ-BLM-028](docs/requirements/field-batches.md#29112-a-command-that-cannot-run-says-so) reports a blame that cannot run, and
> opens nothing: there is no fallback to hiding.
> **Requirement:** Every annotated editor MUST show which
> blame it holds, visibly. It carries a header line above line 1 with text — *Working
> tree*, *Blame as of `<short hash>` · `<date>`* or *Previous of `<short hash>`* — and a
> distinct column tint for the working tree versus a revision. The tab of a revision is titled
> with it (`<file> @ <short hash>`).
> **Constraint:** VS Code has no other text above line 1, so the header is a
> CodeLens without a command; with `editor.codeLens` off it is hidden and the tint still
> shows. A revision's tab keeps its title in words either way.
> the annotate commands "always choose the
> current annotation and it's not visible what is currently used"; "clicking the annotate
> commands shall never close the annotation"; it must be "clearly visible, visually,
> different colors/added text or so, what type of annotation is currently in use"; and, asked
> how, "do 1, the reference implementation's way" — a read-only tab at the revision beside the current editor.
> **Acceptance:** With a file annotated, `Blame Revision` on a line opens a read-only tab
> `<file> @ <short hash>` beside the current editor, annotated as of that revision, and the
> current editor keeps its annotation, unchanged. `Blame Previous Revision` on a line whose
> commit has a parent opens the file at that parent the same way; on a line whose commit has
> none it says so and opens no tab. Each annotated editor's header names its kind and
> revision, and the tint of a revision's column differs from the working tree's.
> **Tests:** `IT-BLM-010`, `UT-BLM-010`, `E2E-BLM-010`

> **REQ-BLM-011 (SHOULD)** — Hide and restore a revision
> **Reference implementation (documented):** *Hide Revision* excludes an irrelevant commit from the
> annotation; *Restore Hidden Revisions* undoes it.
> **Requirement:** The user SHOULD be able to exclude a commit from the current annotation
> session and restore all exclusions in one action. Exclusions are session state, not
> persisted config — persistent exclusion belongs in `.git-blame-ignore-revs`.
> **Tests:** (planned) `IT-BLM-011`, `UT-BLM-011`

> **REQ-BLM-012 (MUST)** — Merge-source disclosure
> **Reference implementation (verified):** `annotation.switch.to.merged.text` = `Show merge sources`,
> `annotation.switch.to.original.text` = `Hide merge sources`.
> **Requirement:** Where a line's attribution comes through a merge, the extension MUST
> offer to show the merge sources rather than presenting the merge commit as the author.
> **Acceptance:** Annotating a line that came in through a merge offers Show merge sources;
> choosing it attributes the line to the source commit rather than the merge commit, and
> Hide merge sources goes back.
> **Tests:** (planned) `IT-BLM-012`

> **REQ-BLM-013 (MUST)** — Line-count mismatch is reported, not hidden
> **Reference implementation (verified):** *"Number of lines annotated by {0} is not equal to number of
> lines in the file. Check file encoding and line separators."*
> **Requirement:** If blame output line count differs from the document's, the extension
> MUST show that diagnosis rather than rendering misaligned attributions, and MUST NOT clear
> the annotation: a line whose number and text both agree between the blame output and the
> document keeps its attribution, every other line carries an empty band, and the annotation
> header says why (the line counts, and the likely cause: encoding or line separators).
> a mismatch no longer clears the annotation;
> see [REQ-BLM-010](#102-interaction)'s "never close the annotation".
> **Acceptance:** A file with mixed line endings and a stale buffer produces the warning, not
> wrong annotations; lines that still agree keep their annotation, the others show an empty
> band, and the header names the mismatch.
> **Tests:** `UT-BLM-013`, `IT-BLM-013`

> **REQ-BLM-014 (MUST)** — Annotations follow edits or disappear
> **Requirement:** Once the document is modified, annotations MUST either be recomputed or
> cleared. Stale annotations pointing at shifted lines MUST NOT remain visible.
> **Acceptance:** Typing a new line clears or refreshes annotations within 500 ms.
> **Tests:** (planned) `IT-BLM-014`, `UT-BLM-011`

> **REQ-BLM-015 (SHOULD)** — Current-line blame
> **Requirement:** An opt-in mode SHOULD show blame for the caret's line only, as a
> subdued end-of-line annotation, defaulting to off so the editor stays quiet until asked.
> the mode is the third
> value of `blame.presentation`: **Column**, **Pane** or **Current line**. Annotating a file under Current line draws
> neither the column nor the pane (before, `blame.currentLine` drew the note beside the column). While
> `blame.presentation` is unset, a user's old `blame.currentLine: true` reads as Current line.
> **Acceptance:** Enabling it annotates only the caret line and follows the caret; disabling
> it removes every decoration.
> **Tests:** `IT-BLM-015`, `UT-BLM-011`

### 10.3 Blame in a comparison and in the merge view

> **REQ-BLM-030 (SHOULD)** — Blame in the columns of a comparison
> **Observed:** the side-by-side diff, the three-pane compare
> and the merge view show no blame. *Drafted on the abandoned branch `i46` (23082482, WIP,
> never on `main`); restated here on 2026-10-25 for the merge view of N7.*
> **Requirement:** Each column of a comparison — the side-by-side diff, the three-pane compare
> and the merge view's side columns and base — SHOULD be able to show blame beside its text:
> for a column that holds a revision, `git blame <rev> -- <path>`; for the column that holds
> the working-tree file, working-tree blame, as the editor's Annotate does
> ([REQ-BLM-001](#101-core)). A toolbar toggle, named and iconed like the editor's Annotate,
> shows and hides it. The annotation follows REQ-BLM-021's runs (once per run, the continuous
> band for the rest) and REQ-BLM-023's name and date (the hash and the time on hover,
> `blame.showHash` and `blame.showTime`), in the editor column's colours (`blame.colorMode`).
> The annotation column sits outside the text column, so line alignment, the link bands and
> scrolling are unchanged ([REQ-DIF-053](#85-the-three-pane-comparison)).
> **Constraint:** a column that holds no commit — the merge result, which is edited text, and a
> conflict stage — shows no blame, and its toggle's tooltip says so. An added file's left side
> has none either. The index (Staged) column is blamed like the working-tree column, on the text
> it shows against HEAD, its lines not committed yet read *Not Committed Yet* on the side where the change is ([REQ-BLM-033](docs/requirements/field-batches.md); this replaced "the index shows no
> blame").
> blame is **off** by default; the toggle is **per
> view**, each tab remembering its own; and the setting `diff.showBlame` (boolean, default
> `false`) gives a new view's initial state.
> **Acceptance:** In a side-by-side diff of a file with lines from two commits, the toggle shows
> each column's annotations from that column's own revision's blame and the working-tree
> column's from working-tree blame; hiding removes them; every line's top is the same (within
> 1 px) with blame on and off; a 50-line run shows its annotation once and the band on the
> rest. A new view opens with blame off, or on when `diff.showBlame` is on; toggling one tab
> does not change another. Both columns of Staged | Local and of HEAD | Staged are annotated;
> the merge result shows none, and the tooltip says why.
> **Tests:** `UT-BLM-030`, `IT-BLM-030`, `E2E-BLM-030`

> **REQ-BLM-031 (SHOULD)** — Who and when, for the lines in conflict
> **Observed:** *"I want to be able to toggle blame in
> merge, to see who and when have been the conflicts."*
> on a conflicting line, blame shows, per side,
> only the commits since the merge base that changed those lines; untouched lines are
> unannotated. The blame toggle is in all three views (side-by-side diff, three-pane, merge view), off
> by default, per tab, with the setting `diff.showBlame`.
> **Requirement:** The merge view's toolbar MUST carry the blame toggle of REQ-BLM-030, with
> the same default and per-tab memory. With it on, the two side columns annotate their lines
> from their own revisions' blame (ours: the commit being replayed onto, `HEAD`; incoming: the
> operation's incoming head, the same commits their headings name,
> [REQ-CNF-040](#155-the-three-way-merge-view-the-default)), and the annotation of the lines
> inside a conflict is what answers the user's question: for each side of a conflict, the
> author, the date and the subject of the commit that last changed those lines **since the
> merge base** — a line the side did not change since the base carries no annotation there,
> since the base's own author is not who conflicts with whom. The commit's full identity and
> subject are on hover, and a click on an annotation MUST show that commit
> (REQ-BLM-010's Show Commit Details). The merged column holds no commit and shows none (REQ-BLM-030's
> constraint); the base column, when the *Base* toggle shows it, annotates from the merge base.
> During a rebase git inverts the sides, and the annotations follow the columns' headings
> (REQ-CNF-004), not the raw `ours`/`theirs`. A side that is a commit not in this
> repository's reachable history (shallow clone, REQ-GIT-070) says so in the toggle's tooltip
> rather than showing wrong names.
> **Acceptance:** In the conflicts test repository, a merge of `feature` into `main` where
> both changed lines 10 to 12 of `app.ts`: with the toggle on, the left column's lines 10 to 12
> are annotated with the author, date and subject of the `main` commit that changed them, the
> right column's with those of the `feature` commit, and neither shows the commit that wrote
> the line before the merge base. Hiding the toggle removes both with no line moving by more
> than 1 px; resolving the conflict leaves the side annotations in place. During a rebase the
> annotation of the left column names a commit on the branch it is headed with.
> **Tests:** `UT-BLM-031` (blame limited to the commits since the base), `IT-BLM-031`, `E2E-BLM-031`

## 11. Branches, tags, remotes and worktrees

### 11.1 The branches popup

> **REQ-BRN-001 (MUST)** — Branches popup
> **Reference implementation:** `Git.Branches`, label `_Branches…`, bound to **`` Ctrl+Shift+` ``** on
> Windows/Linux and **`` ⌘⇧` ``** on macOS (verified from the action registry; note this
> contradicts secondary sources claiming no default binding).
> **Requirement:** A single command MUST open a searchable branch picker containing, in this
> order: Current Branch, Recent, Favourites, Local Branches, Remote Branches, Tags.
> **Acceptance:** The picker opens on the bound key and its sections appear in that order,
> with sections omitted when empty.
> **Tests:** `IT-BRN-001`, `E2E-BRN-001`, `UT-BRN-001`

> **REQ-BRN-002 (MUST)** — Search and filter
> **Requirement:** The picker MUST filter as the user types, matching against branch name
> and, when present, the tracked upstream. It MUST support filtering by repository in
> multi-root workspaces.
> **Acceptance:** Typing part of a branch name, or of its upstream, narrows the picker to
> the matching branches; in a multi-root workspace the list can be limited to one
> repository.
> **Tests:** `UT-BRN-002`

> **REQ-BRN-003 (SHOULD)** — Favourites
> **Reference implementation (verified):** `Show Only Favorites`.
> **Requirement:** Branches SHOULD be markable as favourites, sorted above the rest, with a
> filter restricting the list to favourites only. Favourites persist per repository.
> **Tests:** (planned) `IT-BRN-003`, `UT-BRN-003`

> **REQ-BRN-004 (SHOULD)** — Grouping
> **Reference implementation (verified):** `git.branches.group.by.prefix` = `Group by Prefix`,
> `Git.Log.Branches.GroupBy.Directory`, `Git.Log.Branches.GroupBy.Repository`,
> `git.branches.show.recent` = `Show Recent Branches`, `git.branches.show.tags` =
> `Show Tags`.
> **Requirement:** Branches SHOULD be groupable by `/`-separated prefix into a tree, and by
> repository. Recent and Tags sections SHOULD be independently toggleable.
> **Acceptance:** With prefix grouping on, `feature/a` and `feature/b` collapse under a
> `feature` node.
> **Tests:** `UT-BRN-004`, (planned) `IT-BRN-004`

> **REQ-BRN-005 (MUST)** — Per-branch action set
> **Reference implementation:** verified strings from the Git message resources, with parameter interpolation
> preserved.
> **Tests:** `UT-BRN-005`, `IT-BRN-005`

| Action | Verified reference label |
|---|---|
| Checkout | `Checkout {0}` |
| New branch from this one | `New Branch from {0}…` |
| Checkout and rebase onto current | `Checkout and Rebase onto Current` |
| Compare with current | `Compare with Current` |
| Show diff with working tree | `Show Diff with Working Tree` |
| Rebase current onto this | `Rebase Current onto Selected` |
| Merge into current | `Merge into Current` |
| Pull into current using merge | `Pull into {0} Using Merge` |
| Pull into current using rebase | `Pull into {0} Using Rebase` |
| Rename | `Rename Branch {0}` |
| Update | `Update` / `Update Selected` |
| Delete | `Delete` |
| Push | *(generic push action)* |
| Show in log | *(generic `Show in VCS Log`)* |
| New worktree from this branch | `New Worktree…` |

> **Requirement:** Every row MUST be implemented, with labels interpolating the actual
> branch name as the reference implementation does — never a bare "Selected".
> **Acceptance:** With `feature/x` highlighted, the menu reads "New Branch from 'feature/x'…".
> **Tests:** `IT-BRN-005`, (planned) `E2E-BRN-005`

> **REQ-BRN-006 (MUST)** — Enablement reflects reality
> **Reference implementation (verified):** *"Rebase is not possible in the detached HEAD state"*,
> *"Branch cannot be updated, as it is checked out in worktree {0}"*,
> *"Tracked branch is not configured for {0}"*.
> **Requirement:** Actions invalid for the current state MUST be disabled with a tooltip
> giving the reason, in the spirit of those messages.
> **Acceptance:** In detached HEAD, "Rebase Current onto Selected" is disabled and says why.
> **Tests:** (planned) `IT-BRN-006`, `UT-BRN-006`

> **REQ-BRN-007 (SHOULD)** — Incoming/outgoing indicators
> **Reference implementation (verified):** *"{0} incoming commit(s)"*, *"{0} outgoing commit(s)"*,
> *"Some incoming commits are not fetched"*, *"Last fetch: {0}"*.
> **Requirement:** Each branch row SHOULD show ahead/behind counts against its upstream,
> and SHOULD distinguish "no incoming commits" from "not fetched recently enough to know".
> **Acceptance:** A branch 2 ahead and 3 behind shows both counts; a never-fetched branch
> shows the not-fetched state, not "0".
> **Tests:** `UT-BRN-007`, (planned) `IT-BRN-007`

### 11.2 Creating branches

> **REQ-BRN-010 (MUST)** — New Branch dialog
> **Reference implementation:** `Git.CreateNewBranch` bound to `Ctrl+Alt+N` (verified). Dialog fields
> verified: `Branch Name:`, `Root:` with `All`, `Checkout branch`, `Set tracking branch`,
> `Unset upstream branch`, `Overwrite existing branch`.
> **Requirement:** Creating a branch MUST prompt for a name and offer: checkout after
> create, set tracking branch, unset upstream, overwrite existing, and in multi-root
> workspaces a root selector including "All".
> **Acceptance:** All six controls are present and functional.
> **Tests:** `IT-BRN-010`, `UT-BRN-010`

> **REQ-BRN-011 (MUST)** — Name validation
> **Reference implementation (verified):** *"Branch name {0} is not valid"*, *"Specify name for the new
> branch"*, *"HEAD is a reserved keyword"*, *"Branch name {0} already exists"*,
> *"Branch name {0} conflicts with remote branch with the same name"*, *"Branch name {0}
> conflicts with local branch directory with the same name"*.
> **Requirement:** Branch names MUST be validated live against `git check-ref-format`
> semantics, and each of the six conditions above MUST produce its own specific message.
> Validation MUST run before any git command is issued.
> **Acceptance:** Entering `HEAD`, `feature/`, `a..b`, and an existing name each produce a
> distinct message.
> **Tests:** `UT-BRN-011` (one case per condition), (planned) `IT-BRN-011`

> **REQ-BRN-012 (SHOULD)** — Prefix suggestion
> **Reference implementation (documented):** the dialog suggests prefixes based on existing local branch
> names.
> **Requirement:** As the user types, the dialog SHOULD offer completions drawn from
> existing branch-name prefixes. What is typed SHOULD be the branch name, and Enter SHOULD go
> on with it; the prefixes are suggestions beside it, and picking one puts it in front of the name
> (a prefix pick before the name box took a typed name as a filter that
> matched nothing, and Enter closed it without a word).
> **Tests:** `UT-BRN-012`, `E2E-BRN-012`

> **REQ-BRN-013 (MUST)** — Create from an arbitrary starting point
> **Reference implementation:** `Git.CreateNewBranch.FromCommit`; the dialog title interpolates the source,
> `Create Branch from {0}`.
> **Requirement:** Branch creation MUST be invocable from a commit, a tag, or another
> branch, and the dialog MUST name the starting point.
> **Acceptance:** Creating a branch from a commit, from a tag and from another branch each
> opens a dialog titled `Create Branch from <name>` naming the starting point, and the new
> branch starts there.
> **Tests:** (planned) `IT-BRN-013`

> **REQ-BRN-014 (SHOULD)** — The branch name is fixed as it is typed
> **Scope:** the New Branch dialog.
> **Requirement:** In the New Branch dialog (from the palette, a commit, a tag, a branch or a detached
> HEAD), the typed text SHOULD be rewritten as it is typed into a name `git check-ref-format --branch`
> takes: a space becomes `-`; every other character git refuses (control characters, DEL,
> `~ ^ : ? * [ \`) becomes `_`; `..` and `//` fold to one character; `@{` becomes `@_`; a leading space or
> `/` is dropped; a leading `-` and a component's leading `.` become `_`; a component ending in `.lock`
> before a `/` becomes `_lock`. The rules a name still being typed passes through (a trailing `/` or `.`,
> a trailing `.lock`) MUST NOT change the box while typing: they apply on Enter (the trailing `/` or `.`
> dropped, `.lock` becoming `_lock`), and the box's prompt names the name that will be created meanwhile.
> REQ-BRN-011's messages remain for what this cannot fix (`HEAD`, an existing name, a remote or
> directory conflict).
> **Acceptance:** Typing `my feature` shows `my-feature`; `fix: crash?` shows `fix_-crash_`; `trail.` and
> Enter creates `trail`; every accepted name of the table is taken by git 2.25 and by current git.
> **Tests:** `UT-BRN-014`, `IT-BRN-014`, `E2E-BRN-014`

### 11.3 Checkout

> **REQ-BRN-020 (MUST)** — Checkout a remote branch creates a tracking branch
> **Requirement:** Checking out `origin/foo` when no local `foo` exists MUST create local
> `foo` tracking `origin/foo`. If local `foo` exists and differs, the user MUST be asked
> rather than silently reset.
> **Acceptance:** `git rev-parse --abbrev-ref foo@{upstream}` returns `origin/foo`.
> **Tests:** `IT-BRN-020`, (planned) `IT-BRN-021`, `UT-BRN-020`, `IT-NTF-023`, `E2E-NTF-023`

> **REQ-BRN-021 (MUST)** — Smart checkout
> **Reference implementation (verified):** dialog title `Git {0} Problem`, body *"Your local changes to the
> following files would be overwritten by {0}. {1} can shelve the changes, {0}, and unshelve
> them after that."*, buttons `Smart {0}` (→ "Smart Checkout"), `Force Checkout`,
> `Don't {0}` (→ "Don't Checkout").
> **Requirement:** When local changes would be overwritten by a checkout, the extension MUST
> offer exactly three choices: Smart Checkout (stash, checkout, restore), Force
> Checkout (discard), and Don't Checkout. It MUST list the affected files. Force Checkout
> MUST require a second confirmation naming the data loss.
> a branch is switched with `git switch` (`git checkout`
> stays for files and for revisions: a tag, a hash, `--detached`). The dialog MUST show the exact git command
> it will run and list each affected file so that it opens its diff; **Smart** (autostash) is the default
> choice and the button that has focus; **Force** is a second step, a confirmation that names the data loss.
> the dialog stays a dialog, but its file list is clickable (a
> file opens its diff) and expandable (the whole list can be shown: no "25 more" dead end). The full diff page
> with a per-file choice (smart or keep local) is a later follow-up with C, not part of this.
> **Acceptance:** All three paths behave as named; Smart Checkout leaves the working tree
> changes intact on the new branch; the dialog shows `git switch <branch>` (and, for Smart, the stash
> and restore commands it adds) before anything runs, and a branch switch runs `switch`, not `checkout`; a listed file opens its diff when clicked and a list longer
> than the dialog shows can be expanded to all of its files.
> **Tests:** `IT-BRN-028` (smart), `IT-BRN-029` (force), `IT-BRN-024` (cancel), `IT-BRN-022` (Smart restores its own stash), `IT-BRN-023` (Force keeps a backup), `IT-BRN-035` (Force keeps an ignored file the target tracks), `IT-BRN-021` (a plain checkout and Smart keep it too), `UT-BRN-021`, `E2E-BRN-021` (the commands, the default button, every file opening its diff)

> **REQ-BRN-022 (MUST)** — Smart checkout is transactional
> **Requirement:** If the restore step of a Smart Checkout conflicts, the changes MUST
> remain recoverable in the stash, and the user MUST be told exactly where they are.
> **Acceptance:** After a conflicting Smart Checkout, `git stash list` still holds the entry
> and the notification names it.
> **Tests:** (planned) `IT-BRN-025`

> **REQ-BRN-023 (MUST)** — Checkout tag or revision
> **Reference implementation (verified):** `Checkout Tag or Revision…`, prompt *"Enter reference (branch,
> tag) name or commit hash:"*.
> **Requirement:** A command MUST accept a ref or hash and check it out, warning explicitly
> that the result is a detached HEAD and offering to create a branch instead.
> **Acceptance:** Checking out a tag warns about detached HEAD before proceeding.
> **Tests:** (planned) `IT-BRN-026`

> **REQ-BRN-024 (SHOULD)** — Worktree conflict on checkout
> **Reference implementation (verified):** dialog `Worktree Conflict`, *"Branch '{0}' is already checked out
> in a worktree at: {1}"*, with a `Checkout Anyway` override.
> **Requirement:** Checking out a branch already checked out in another worktree SHOULD name
> that worktree and offer to open it. It MUST NOT offer to do the checkout, because git refuses it.
> **Tests:** (planned) `IT-BRN-027`, `IT-NTF-023`

> **REQ-BRN-025 (SHOULD)** — Local changes in the way, as a page
> **Requirement:** When a branch switch is refused because local changes would be overwritten, REQ-BRN-021's
> dialog stays the first step, and Smart Checkout stays one click there; its **Show Files (N)…** opens a page in
> place of the file list. The page lists every changed file in two groups, *in the way* (the target changes it)
> and *not in the way*, each with its own choice: **Smart** (stash, switch, restore), **Keep local** (leave it as
> it is; offered only where the target does not change the file, otherwise shown off with the reason), **Force**
> (replace it with the target's version, after a backup stash). Smart is the default in the way, Keep local for
> the rest. Activating a file shows the target's version beside the user's copy, and the list stays. The page
> shows the exact git commands the current choices run, updated on every change, before **Apply**; **Cancel**
> (Escape) changes nothing. Apply with any file on Force first asks for a confirmation that names those files and
> the stash their changes go to (REQ-BRN-021's second confirmation). Smart's restore keeps REQ-BRN-022's
> guarantee. The page reuses the review page's toolbar, discs and code box (REQ-RVW-022, REQ-RVW-024); the
> mockup is `docs/design/mockups/switch-page.html`.
> 1 A, every changed file is listed, in two groups, as drawn;
> 2 A, the modal stays first and its Show Files (N)… opens the page.
> an ignored file the target tracks, which git names since every
> switch carries `--no-overwrite-ignore` and the modal therefore counts, is listed too: in the *in the way* group,
> after the files git names, marked *ignored*, with no choice (the plan's step 1 sets it aside in the ignored-files
> stash whatever the choices); its row says so, a click shows its diff like any other, and the tally counts it apart
> (*· N ignored, set aside*). The page's in-the-way count is the modal's.
> **Acceptance:** (1) With 12 changed files, 9 of which the target changes, the page lists all 12 in two
> groups; Keep local is off on the 9 and the default on the 3. (2) A click or Enter on a file opens its diff,
> the target's version on the left and the working tree on the right, and the page stays. (3) The commands
> shown always equal the argv Apply runs; changing one file from Smart to Force moves its path from the Smart
> stash to the backup stash in the shown commands. (4) After Apply with mixed choices, Smart files hold the
> user's changes on the new branch, Keep local files are unchanged, and Force files hold the target's version
> with their changes in the named backup stash. (5) Apply with a Force file asks first; that Cancel returns to
> the page with every choice kept. (6) Cancel or Escape leaves the branch, the working tree and the stash list
> unchanged. (7) The modal's Smart Checkout still switches in one click without opening the page. (8) At 480 px
> the list sits over an inline diff, and every control is reachable by keyboard; each file's choice is a radio
> group the arrow keys move in.
> **Tests:** `UT-BRN-025` (commands from choices), `IT-BRN-036` (mixed choices), `IT-BRN-037` (cancel changes nothing), `IT-BRN-038` (ignored files kept, a conflicting restore), `E2E-BRN-025` (modal to page, diff, confirmation, 480 px, keyboard)

### 11.4 Deleting branches

> **REQ-BRN-030 (MUST)** — Delete with unmerged detection
> **Requirement:** Deleting a branch MUST detect unmerged commits and say so, rather than
> failing with git's raw error. The confirmation MUST offer to view those commits.
> **Acceptance:** Deleting an unmerged branch offers "View Commits" before proceeding.
> **Tests:** `IT-BRN-030`, `UT-BRN-030`, `IT-NTF-023`, `E2E-NTF-023`

> **REQ-BRN-031 (MUST)** — Restore after delete
> **Reference implementation (verified):** the post-delete notification carries a `Restore` action, and for
> a tracking branch also `Delete Tracked Branch`.
> **Requirement:** After deleting a branch the extension MUST show a notification offering
> to restore it to the exact prior SHA (its own `refs/heads/<name>`, never a tag's of the same name), and, where the branch tracked a remote, offering to
> delete the remote branch too (with the refusal of [REQ-BRN-033](docs/requirements/field-batches.md) for a commit that is not known here). The restore offer MUST remain available in the Notifications
> view for the session.
> **Acceptance:** Deleting and then restoring yields a branch at the identical SHA.
> **Tests:** `IT-BRN-031`, (planned) `IT-BRN-032`

> **REQ-BRN-032 (SHOULD)** — Reflog-backed recovery
> **Reference implementation:** the IDE exposes **no** reflog view; a feature request has asked for one for years.
> **Requirement:** The extension SHOULD provide a "Recover lost commits" view backed by
> `git reflog`, listing ref movements with timestamps and offering to create a branch at any
> entry.
> **Rationale:** deliberate improvement on the reference implementation — this is the single
> most valuable recovery tool Git has, and the reference implementation hides it.
> **Acceptance:** After a hard reset discarding three commits, the view lists the prior HEAD
> and can restore it to a new branch.
> **Tests:** `UT-BRN-032` (reflog parsing), `IT-BRN-033`

### 11.5 Tags

> **REQ-BRN-040 (MUST)** — Create a tag
> **Reference implementation:** `Git.Tag` / `Git.CreateNewTag`, both `New Tag…`. Dialog fields verified:
> `&Commit:`, `Tag &Name:`, `&Message:` (*"If the message is not empty, an annotated tag is
> created"*), `&Force`, `&Validate`.
> **Requirement:** Tag creation MUST offer a target commit defaulting to HEAD, a name, an
> optional message that switches the tag to annotated, and a force option to move an
> existing tag.
> **Acceptance:** Supplying a message produces an annotated tag; omitting it produces a
> lightweight tag.
> **Tests:** `UT-BRN-040`, `IT-BRN-040`

> **REQ-BRN-041 (MUST)** — Delete and push tags
> **Reference implementation:** `Git.Tag.Push`, and a `Git.Push.Tags` group in the branch menu.
> **Requirement:** Tags MUST be deletable locally and, separately and explicitly, on a
> remote. Deleting a tag on a remote MUST require its own confirmation naming the remote.
> It MUST NOT delete the tag when the tag on the remote is not the same as the local tag. The message MUST tell the user to
> fetch the tag first.
> **Acceptance:** Deleting locally does not touch the remote.
> **Tests:** `IT-BRN-041`, (planned) `IT-BRN-042`, `UT-BRN-041`

### 11.6 Remotes

> **REQ-BRN-050 (MUST)** — Manage remotes
> **Reference implementation:** `Git.Configure.Remotes` — `Manage Remotes…`, dialog `Git Remotes`; per-remote
> `Edit Remote` and `Remove Remote(s)` (verified).
> **Requirement:** A view MUST list remotes with their fetch and push URLs, and support add,
> rename, edit-URL and remove, with confirmation on remove.
> **Acceptance:** The remotes view lists each remote with its fetch and push URLs. Add,
> rename, edit URL and remove each change `git remote -v` accordingly; remove asks first,
> and declining leaves the remote.
> **Tests:** `IT-BRN-050`, `UT-BRN-050`, `IT-NTF-023`

> **REQ-BRN-051 (SHOULD)** — Prune
> **Requirement:** The extension SHOULD offer to prune remote-tracking branches that no
> longer exist upstream, listing them before deleting.
> **Field request:** *"branches need a prune option in the branches view"*. Prune
> Remote-Tracking Branches… (`git remote prune --dry-run <remote>` to list, `git remote prune <remote>` once
> confirmed) MUST be under `…` in the Branches view's title bar, beside REQ-BRN-052.
> **Tests:** `IT-BRN-051`, `UT-BRN-051`, `UT-BRN-052`

> **REQ-BRN-052 (SHOULD)** — Delete merged and gone branches
> **Field request (title *"cleanup options"*).**
> **Requirement:** *Delete Merged and Gone Branches…*, under `…` in the Branches view's title bar and in the Command
> Palette, SHOULD offer for deletion, in one multi-select pick, the local branches whose upstream is gone
> (`[gone]`) and those merged into the current branch, each with its tip and why it is offered. It MUST NOT offer
> the current branch, a branch another worktree has checked out, or a branch that tracks a remote's default
> branch (the target of `refs/remotes/<remote>/HEAD`), and no name `git branch` cannot make again (one starting with
> `-`, or `HEAD`). Only a merged branch with no live upstream is picked already, and not with HEAD detached or when
> its name is `main`, `master` or `init.defaultBranch`; a gone branch with commits of its own is not.
> **Constraint:** the picked branches MUST be confirmed in one question that names
> each branch with its full tip hash, and the commits that become unreachable (those no other branch, tag or
> remote-tracking branch has, a detached HEAD not counted; ten named, the rest counted), also when only one branch
> is picked; with any such commit the action is *Delete Anyway*.
> **Constraint:** a branch MUST be deleted only at the commit the question
> named (`git update-ref -d refs/heads/<name> <sha>`), never with `git branch -D`, which compares nothing and
> deleted a commit made while the question was open. It MUST NOT be deleted, and the user is told why, when it
> moved since it was read, when it would now lose a commit the question did not name, or when any worktree has it
> checked out or a rebase or bisect there uses it. Its `[branch "<name>"]` section is removed with it, as `git
> branch -d` does. This holds for every local branch delete (REQ-BRN-030 and this one).
> **Constraint:** a symbolic branch (`refs/heads/<name>` pointing to
> another branch) MUST be deleted as the ref alone (`git symbolic-ref --delete`), never its target, and is named
> *a symbolic ref to <target>* in the question and the notification; the clean-up never offers one. A branch that
> symbolic branches point to counts its commits without them, and is held when a worktree has one of them
> checked out; its question names them as left pointing nowhere. Only non-symbolic refs hold commits: a symbolic
> ref anywhere (a tag pointing to the branch) hides none. A symbolic branch whose target is gone is deleted as a
> ref. Restore All lists a symbolic ref as `<name> → <target>` and says what the arrow marks. The question offers View Commits whenever a commit is lost, and a refusal names the
> worktree that holds the branch and says what to do next. A branch named so that `git branch` cannot make it again (`-lead`, `HEAD`) is not deleted, since
> Restore could not bring it back. A worktree's `rebase --update-refs` holds the branches it lists.
> **Restore:** afterwards one notification names every deleted branch with its short tip and offers *Restore All*
> (one branch: the single delete's notification and *Restore*), which
> puts each back at that commit and writes its saved `branch.<name>.*` settings (upstream, description) back
> (REQ-BRN-031).
> **Merged into what:** the current branch (`HEAD`), because `git branch -d` checks exactly that for a branch with
> no upstream or a gone one (measured on git 2.56: a branch merged into `main` only is refused by `-d` while
> another branch is checked out).
> **Acceptance:** with `done` merged, `gone-merged` merged and its remote branch deleted, `gone-own` with a commit
> of its own and its remote branch deleted, and `open` with a commit of its own and no upstream: the pick offers
> the first three, `done` and `gone-merged` picked; declining the question changes no ref; deleting the two merged
> leaves `gone-own` and `open`; a commit made on `gone-own` while its question is open keeps it, and the user is
> told it moved; deleting `gone-own` then names both commits, and Restore puts it back at its tip with its
> upstream and description (a bare `rebase` key comes back true). A branch another worktree has checked out is not
> offered, and one a bisect there uses is not deleted. Deleting `alias`, a symbolic ref to `own`, leaves `own`;
> deleting `own` then still asks about its own commit.
> **Tests:** `UT-BRN-052`, `IT-BRN-052`

### 11.7 Worktrees

Worktree UI is present in the reference implementation — verified actions `Git.CreateNewWorkingTree`
(`New Worktree…`), `Git.Show.WorkingTrees` (`Worktrees…`), `Git.WorkingTrees.Open` (`Open`),
`Git.WorkingTrees.Remove` (`Delete…`), `Git.WorkingTrees.Refresh` (`Refresh`).

> **REQ-BRN-060 (SHOULD)** — Worktrees view
> **Requirement:** A view SHOULD list git worktrees. Each row shows the worktree's folder name, its branch (or
> the short hash and *detached*) as the description, *this window* on the worktree this window has open, and its
> state (locked, prunable); the full path and the nested repositories it carries are in the tooltip. Nested
> repositories (submodules and plain repositories inside the folder) and their worktrees, hand-made ones included,
> are never listed: they belong to their enclosing worktree. With one workspace folder the list is flat; with
> several, one heading per top-level folder, and each row's actions act in that folder's repository. Open
> Worktree, Delete Worktree…, Create Worktree…, Prune and Refresh stay. It read only the first repository until
> 2026-10-08. Mockup: `docs/design/mockups/worktree-create.html`, frame (a).
> 1 C (submodules and plain nested repositories count as nested),
> 5 A (hide every nested repository's worktrees), 6 A (one heading per top-level folder, a flat list for one);
> rows are folder / branch / full path in the tooltip; on the mockup, 1 A: keep *this window*.
> **Acceptance:** (1) A single folder with `src` on main and linked worktrees `wtpath1` (feature/ASDF-000) and
> `wtpath2` (bugfix/FDAS-1234) shows exactly those three rows, without a heading, `src` marked *this window*.
> (2) A nested repository with worktrees of its own adds no row. (3) A two-folder workspace shows two headings,
> each with its own worktrees, and a row's actions act in its folder's repository. (4) Each row's tooltip names the
> full path and the nested repositories.
> **Tests:** `IT-BRN-060`, `IT-BRN-068` (acceptance (1), one folder), `UT-BRN-060`

> **REQ-BRN-061 (SHOULD)** — Create a worktree with its nested repositories
> **Requirement:** Create Worktree… SHOULD open the page of REQ-BRN-064. The branch is an existing one or a new
> one from a ref; the path defaults to `<root>-<branch>`. Every nested repository left checked comes along in full
> at the same branch: a submodule at the commit the main repository records, cloned from its URL (when only the
> commit names it, the page MUST first show it and ask; without a yes it MUST NOT clone and MUST say so; an
> accepted address stays in the configuration that all worktrees share, also when the clone fails); a plain
> nested repository as a worktree of itself, on its local branch of that name, else a new one tracking
> `origin/<branch>`, else a new one from its HEAD. A local branch the nested repository's own checkout (or
> another of its worktrees) has is taken detached at that branch's commit, since git refuses a branch in two
> worktrees.
> The result says for each nested repository which of these happened. A submodule clone uses git's defaults (no
> `protocol.file.allow` override): one git refuses or cannot reach is reported like any failure. If one fails, the rest is kept (nothing is rolled back) and the result names the failure, the command
> to retry and a *Remove This Worktree…* action (REQ-BRN-065's confirmation). It offers to open the new worktree
> in a new window. Mockup: `docs/design/mockups/worktree-create.html`, frames (b) and (c).
> 1 C, 2 A (a plain nested repository as a worktree of itself),
> 3 B (local branch, else tracking `origin/<branch>`, else new from HEAD, and a report of which); the default
> path and keeping a partial result settled by the project; the mockup approved. The project,
> 2026-11-03: C, a branch the nested repository's own checkout has is taken detached; D, no
> `protocol.file.allow` override.
> **Acceptance:** (1) Creating `feature/x` in a repository with a plain nested repository `vendor/sdk` and a
> submodule `lib/proto` gives a worktree whose `vendor/sdk` is a worktree of the nested repository on `feature/x`
> and whose `lib/proto` is at the recorded commit. (2) Across three runs a nested repository gets its existing
> local branch, then one tracking `origin/feature/x`, then a new branch from its HEAD, and each result names
> which. (3) With `lib/proto`'s URL unreachable, the worktree and `vendor/sdk` are kept and the result names the
> failure; Remove This Worktree… asks first, then removes what Create made. (4) A new branch can be created.
> **Tests:** `IT-BRN-061`, `IT-BRN-064` (the three branch cases, and C), `IT-BRN-065` (a failed submodule is kept and reported)

> **REQ-BRN-062 (MUST)** — Never delete the current worktree
> **Requirement:** Deleting the worktree the current window has open MUST be refused with an
> explanation, not attempted.
> **Acceptance:** Deleting the worktree the current window has open is refused with an
> explanation, and the worktree still exists afterwards.
> A repository inside the worktree (deletenest, 2026-11-03: `git worktree remove` deletes an ignored folder whole,
> a nested repository's uncommitted work and commits with it, and the status calls it one ignored file, git 2.56)
> MUST NOT be deleted silently: the confirmation names each one as a repository (a worktree of another repository,
> a repository of its own, or a submodule) with its number of changes and, but for a worktree, its commits on no
> remote, never as an ignored file. A nested worktree is removed in its own repository first, and its changes stop
> the delete; a submodule with changes or commits on no remote stops it; `--force`, which only a submodule needs,
> is never used while a repository with changes or such commits is inside.
> When git cannot read the state of a worktree whose folder exists, the delete MUST be refused, and the message MUST give the
> reason of git. A worktree whose folder is gone can still be deleted, unless git keeps a submodule repository of it that has a
> commit on no remote or a stash. The delete MUST then be refused, and the message MUST name the submodule.
> **Tests:** `IT-BRN-062`, `UT-BRN-062`, `IT-NTF-023`, `E2E-NTF-023`

> **REQ-BRN-063 (SHOULD)** — Prune worktrees
> **Requirement:** A command SHOULD remove git's records for worktrees whose directories no
> longer exist, listing them first.
> **Tests:** `IT-BRN-063`, `IT-NTF-023`

> **REQ-BRN-064 (SHOULD)** — The Create Worktree page, sparse by folder
> **Requirement:** The page SHOULD be a webview editor with the branch and path fields, a choice between
> *Only the folders checked below* (git's cone mode) and *Full checkout*, and a folder tree with checkboxes, two
> levels deep. Checking a folder takes its whole subtree; a parent with some children checked is partial; files at
> the top level always come along, and the page says so; a folder checked only on the way to a checked nested
> repository is shown as such. Nested repositories and submodules are badged and always full; unchecking one means
> it is not created, with either checkout choice (under Full checkout the folder rows are off, the nested
> repositories' rows stay on). The page shows, before **Create**, the exact git commands the form runs, quoted,
> each argument kept whole: for sparse, the worktree added without a checkout, `sparse-checkout set --cone` with
> the checked folders and every nested repository kept, the checkout, then each nested repository. The cone set
> lists every plain nested repository kept, ignored or untracked, and the code box says why: a later
> `sparse-checkout set`, `add` or `reapply` deletes an ignored folder outside the cone whole, a nested worktree's
> unsaved work with it (measured on git 2.56); whatever code runs `sparse-checkout` for these worktrees always
> includes them. Submodule paths stay out of the set: `submodule update --init -- <path>` works with the path
> outside the cone, and git refuses a gitlink's path in the set once the index is populated. A later edit of the
> set is Change Sparse Folders… (REQ-BRN-069). **Cancel** changes
> nothing. While Create runs, one row per repository, done, running or waiting in words. It reuses the review
> page's toolbar, discs, code box and wrap rule. The main checkout stays full. Mockup:
> `docs/design/mockups/worktree-create.html`, frame (b). It needs git 2.35 or later; on an older git the option is
> disabled and the page names git 2.35.
> 4 A, folders only, "and I want a select screen, where I can
> select using a tree with checkboxes what to check out. this should be a webview in our editor"; on the mockup,
> 2 A: Full checkout keeps the nested repositories' checkboxes.
> **Acceptance:** (1) Checking `app/core`, `app/ui` and `docs` gives a worktree holding the top-level files and
> those folders only, and the main checkout is unchanged. (2) `app` shows as partial. (3) Unchecking a nested
> repository leaves it out of the new worktree, under either checkout choice, and the commands no longer name it.
> (4) Full checkout runs no sparse step. (5) The commands shown equal the argv run. (6) Every control is reachable
> by keyboard; the tree is a `role="tree"` with arrows, Space and Left/Right. (7) Run on git 2.56 before it ships.
> A, the cone set lists
> every nested repository kept; B, submodule paths stay out of it.
> **Tests:** `UT-BRN-064` (the commands from the form and the page's tree), `IT-BRN-066` (sparse, and the guard), `E2E-BRN-064` (the page)

> **REQ-BRN-065 (MUST)** — Delete a worktree with its nested repositories
> **Requirement:** Delete Worktree…, Prune and the result's Remove This Worktree… MUST also remove the nested
> worktrees Create made, each removed safely first with `git -C <nested repository> worktree remove`, so the nested
> repository's own `git worktree list` keeps no stale record. That a nested repository inside the worktree is
> never deleted unnamed, including one in an ignored folder or a submodule that needs force, is already covered by
> `IT-BRN-062`'s six cases; this requirement does not restate it.
> Delete and Prune also remove the nested worktrees that Create
> made.
> **Acceptance:** (1) After deleting a worktree made by Create with `vendor/sdk` and `tools/gen`, neither nested
> repository's `git worktree list` shows the removed worktree. (2) A nested worktree with uncommitted changes is
> named in the confirmation (deletenest's rule) and Cancel keeps everything. (3) Prune after the folder was
> deleted by hand also prunes the nested repositories' records.
> **Tests:** `IT-BRN-067`; `IT-BRN-062` (deletenest, the ignored-folder and submodule cases)

### 11.8 Multi-root branch operations

> **REQ-BRN-070 (SHOULD)** — Execute branch operations on all roots
> **Reference implementation (verified):** *"If selected, you will be able to check out,
> compare, delete, or create new branches in all {0} roots with a single action. It will also
> affect the behavior of the push dialog."* Warning when roots diverge: *"Branches have
> diverged"* / *"The root projects are on different branches…"*
> **Requirement:** A setting SHOULD apply branch operations across all roots simultaneously.
> When roots are on different branches, the extension MUST show the divergence warning and
> MUST NOT silently operate on a subset.
> **Acceptance:** With the setting on and three roots on `main`, checking out `dev` switches
> all three; with one root on `other`, the warning appears first.
> Checkout, New Branch, Merge and
> Rebase from the branches popup and the ref chips act on every root; a multi-root operation
> stops at the first root that stops and names the ones not started. A hash or tag checked out
> from the Log stays in its repository — a commit exists in one. The setting was declared and
> read by nothing until this date. `IT-BRN-071` was listed here for the divergence case;
> it is REQ-BRN-071's ID, and the case is in `IT-BRN-070`.
> **Tests:** `IT-BRN-070`, `UT-BRN-070`

## 12. Synchronisation: fetch, pull, push, update

### 12.1 Fetch

> **REQ-SYN-001 (MUST)** — Fetch
> **Reference implementation:** `Git.Fetch` (`Fetch`), plus `Fetch All Remotes` and
> `Git.Branches.Popup.Fetch`.
> **Requirement:** Commands MUST exist to fetch the current remote and to fetch all remotes,
> both running in the background with progress and cancellation.
> **Acceptance:** Fetch updates remote-tracking refs and never modifies the working tree.
> **Tests:** `IT-SYN-001`, `UT-SYN-001`

> **REQ-SYN-002 (SHOULD)** — Automatic fetch
> **Reference implementation (verified):** `settings.git.auto.fetch.text` = `Fetch remote changes
> automatically`; `settings.git.check.remote.text` = `Check remote for incoming changes`.
> **Requirement:** A setting SHOULD enable periodic background fetch with a configurable
> interval, defaulting to off.
> one setting,
> `autoFetch.intervalSeconds`: `0` is off, any other value is the interval (clamped to 60 s … 24 h).
> `autoFetch.enabled` is dropped; a user's old `autoFetch.enabled: false` in the user or workspace settings keeps it off, beside an
> interval too, until it is removed. Automatic fetch MUST NOT run in an untrusted workspace and
> MUST NOT prompt for credentials.
> On by default, the user's call, so the graph shows incoming commits
> (REQ-LOG-122) without any action; every other clause stands, and the interval stays 1200 s.
> Reported: *"background work for gongjubao runs way too often. git
> fetching is enough in like once an hour."* The interval's default is 3600 s; the setting and its clamp stand.
> **Acceptance:** With auto-fetch on and a 60 s interval, remote-tracking refs update
> without user action; with it off (an interval of `0`), no network access occurs.
> **Tests:** `IT-SYN-002`, `IT-SYN-003`, `UT-SYN-002`

> **REQ-SYN-003 (SHOULD)** — Tag fetch mode — **withdrawn**
> **Reference implementation (verified):** `settings.git.fetch.tags.label` = `Fetch tags:` with values
> `Auto` (*"Follow git config"*), `Sync`, `Always`, `Never`.
> **What it said:** A setting SHOULD control tag fetching with those four modes.
> **Why withdrawn:** the setting shadowed git's own configuration (REQ-SET-012). A fetch passes neither `--tags` nor
> `--no-tags`, so `remote.<name>.tagOpt` decides which tags come, and neither `--prune-tags` nor `--no-prune-tags`
> (S1 B), so `fetch.pruneTags` and `remote.<name>.pruneTags` decide which local tags a fetch deletes. Without them a
> fetch of the extension's MUST delete no local tag, also with a prune on, unless the remote's own refspec maps tags
> (`+refs/tags/*:refs/tags/*`): git then prunes them as any other ref.
> **Tests:** `UT-SYN-003` (no tag flag; `UT-SYN-001` and `IT-SYN-002` pin the prune-tags half)

### 12.2 Pull

> **REQ-SYN-010 (MUST)** — Pull dialog
> **Reference implementation:** `Git.Pull` (`Pull…`) with a Modify Options popup.
> **Requirement:** Pull MUST prompt for remote and branch, defaulting to the tracked
> upstream, and MUST expose at minimum `--rebase`, `--ff-only`, `--no-ff`, `--squash`,
> `--no-commit` and `--no-verify` as individually toggleable options with their effect
> described in prose, not as bare flag names.
> **Acceptance:** Every option maps to the documented git flag, verified by inspecting the
> Git console entry.
> **Tests:** `IT-SYN-010`, `UT-SYN-010`

> **REQ-SYN-011 (MUST)** — Pull with dirty working tree
> **Requirement:** Pull with uncommitted changes MUST offer the same three-way choice as
> Smart Checkout ([REQ-BRN-021](#11-branches-tags-remotes-and-worktrees)) rather than
> failing with git's raw message.
> If the pull stops before its end, the extension MUST NOT restore the stash into the open
> operation, and MUST name the stash.
> After Force Pull, the extension MUST NOT put the discarded changes back by itself, also when
> the pull leaves an operation open. It MUST name the stash.
> **Acceptance:** Pull with an uncommitted change in a file the incoming commit also changes
> offers Smart Pull (stash, pull, restore), Force Pull (discard; REQ-BRN-021's second
> confirmation naming the loss applies) and Don't Pull, not git's raw "would be overwritten"
> text; Smart Pull leaves the changes intact after the pull. The names mirror REQ-BRN-021's
> checkout labels.
> **Tests:** `IT-SYN-022` (a pull that stops), (planned) `IT-SYN-011`, `UT-SYN-011`

> **REQ-SYN-012 (SHOULD)** — Pull All Repositories
> **Requirement:** With more than one repository open, the repository picker that Pull opens
> (from the Repositories view's title bar or the palette) MUST offer **All Repositories** as its
> first item, and **Pull All Repositories** MUST be in the Repositories title bar's `…` menu and
> in the palette, both only with two or more repositories ([REQ-CMD-002](#181-command-surface)). It
> pulls every repository, one after another in the view's order, each from its own upstream
> with the Pull button's default options ([REQ-SYN-042](docs/requirements/field-batches.md#29153-what-pull-does-when-nobody-opens-the-dialog)'s
> `pullDefault`: `git pull --progress --rebase --autostash`, or no flag for Branch Default) and
> no remote or branch operand, without Pull's dialog. A repository that is detached, has no
> upstream or is part-way through a merge, rebase, cherry-pick, revert or bisect is skipped. A
> failure, git's refusal over local changes included, does not stop the others. One
> cancellable progress notification names the repository and *(i/N)*; Cancel stops the running
> pull and starts no other. One summary notification follows, a row per repository: *N files*,
> *already up to date*, git's first line for a failure, *skipped: no upstream*, *skipped:
> detached HEAD*, *skipped: a {operation} is in progress* or *not pulled: cancelled*; titled
> **Pulled**, **Partially Pulled** or **Pull Failed**, with View Commits as Update Project has.
> **Acceptance:** With three repositories, one behind its upstream, one without an upstream and
> one whose remote cannot be reached, Pull All Repositories pulls the first, skips the second
> (*skipped: no upstream*) and reports the third's git error, in the view's order and one
> notification; the Git console shows one `git pull` per pulled repository with the default
> flags and no remote operand.
> **Tests:** `UT-SYN-012`, `IT-SYN-012`
> *one after another* is now at most `parallelSyncJobs` at once
> ([REQ-SYN-013](#122-pull)); the order of the summary's rows is still the view's.

> **REQ-SYN-013 (SHOULD)** — Fetch and pull over all repositories in parallel
> **Owner:** *"git pull/fetch for all repositories should run in parallel, default 4 jobs
> at a time, configurable in the settings"*.
> **Requirement:** Every command that fetches or pulls more than one repository — Fetch and Fetch All Remotes with no
> repository chosen, the automatic fetch ([REQ-SYN-002](#121-fetch)), Pull All Repositories
> ([REQ-SYN-012](#122-pull)) and Update Project ([REQ-SYN-020](#123-update-project)) — MUST work on up to
> `gongjubao.parallelSyncJobs` repositories at once (default 4; 1 to 16, a value outside read as the nearest bound and
> a non-numeric one as 4; 1 is one after another), starting the next as one finishes. Within one repository nothing
> changes: its remotes are fetched in turn, and the git queue ([REQ-GIT-024](#43-process-execution)) still lets no two
> mutating commands run in it at once. Repositories that share refs — the linked worktrees of one repository (one
> `refs/remotes/*`, one `refs/stash`), and a submodule with its superproject, whose fetch also fetches the submodule — run
> one after another inside one of those jobs, never side by side, however their folders were opened (through a symbolic link
> or not) (side by side, git refuses one fetch with
> *cannot lock ref*, and Update Project's stashes take each other's entry). A repository whose update throws is its own
> failed row; the others are still summarised. Everything else is as before: one failure does not stop the others; Cancel
> stops the running ones and starts no other; the progress message names the repository last started and *(i/N)*
> counts the ones started; the summary has a row per repository in the view's order. *(draft: the
> clause on Fetch's tag-prune confirmation is removed with `fetchTags`.)*
> **Acceptance:** With three repositories each behind its upstream and `parallelSyncJobs` 2, Pull All Repositories
> pulls all three with never more than two `git pull` running at once, and at some point two; with 1, never two;
> the summary lists the three in the view's order.
> **Tests:** `UT-SYN-013`, `IT-SYN-013`

### 12.3 Update Project

> **REQ-SYN-020 (MUST)** — Update Project
> **Reference implementation:** `Vcs.UpdateProject` bound to **`Ctrl+T`** (verified from the action registry).
> **Requirement:** A single command MUST update every repository in the workspace, using the
> configured update method, in one background operation with aggregate progress.
> **Acceptance:** With three roots, one invocation updates all three and reports per-root
> outcomes.
> **Tests:** `IT-SYN-020`

> **REQ-SYN-021 (MUST)** — Update method
> **Reference implementation (verified):** `settings.update.method` = `Update method:` with values
> `Rebase` (*"Rebase the current branch on top of incoming changes"*), `Merge` (*"Merge
> incoming changes into the current branch"*) and `Branch Default`.
> **Requirement:** The update method MUST be configurable with exactly those three values,
> `Branch Default` deferring to `pull.rebase` and the branch's own configuration.
> **Acceptance:** The setting offers exactly Rebase, Merge and Branch Default. With Branch
> Default, an update rebases when `pull.rebase` is `true` and merges when it is `false`.
> **Tests:** `UT-SYN-021`, (planned) `IT-SYN-021`

> **REQ-SYN-022 (MUST)** — Clean working tree strategy
> **Reference implementation (verified):** `settings.clean.working.tree` = `Clean working tree using:` with
> Stash and Shelve. Only stash applies here ([REQ-CMT-020](#73-the-staging-area)).
> **Requirement:** When an update requires a clean tree, the extension MUST stash, and the
> resulting notification MUST name the stash entry it created so the user can find it if
> the restore step fails.
> If the pull stops before its end, the extension MUST NOT restore the stash into the open
> operation, and MUST name the stash.
> **Acceptance:** An update that needs a clean tree creates a stash, and the notification
> names that entry (its `stash@{n}` and message). If restoring the stash fails,
> `git stash list` still holds it.
> **popindex:** the restore puts back what was staged as staged (`stash pop --index`).
> **Tests:** `IT-SYN-022`, (planned) `UT-SYN-022`

> **REQ-SYN-023 (MUST)** — Update Info
> **Reference implementation (verified):** `vcs.update.tab.name` = `Update Info`;
> `toolwindow.title.update.project` = `Update Project ({0})`; failure dialog
> `Project Partially Updated`.
> **Requirement:** After an update the extension MUST present a summary listing updated
> files grouped by repository, with a diff of what arrived. A partial failure MUST be
> reported as such, naming which roots succeeded and which did not.
> **Acceptance:** An update where one of three roots fails reports two successes and one
> failure with its error.
> **Tests:** (planned) `IT-SYN-023`, (planned) `IT-SYN-024`, `UT-SYN-023`

### 12.4 Push

> **REQ-SYN-030 (MUST)** — Push dialog
> **Reference implementation:** `Vcs.Push` bound to **`Ctrl+Shift+K`** (verified).
> **Requirement:** Push MUST open a review surface listing, per repository, the commits
> about to be pushed and the target ref, before anything is sent. The target ref MUST be
> editable inline.
> **Observed:** a push whose git exited 0 MUST be reported as pushed, also when the
> user pressed Cancel after git had exited. The remote moves its branch before git exits. When Cancel stops git after
> git sent the commits, the extension MUST ask the remote (`git ls-remote`, at most 5 s). Git and ssh MUST ask nothing for this. If the
> branch there is at the pushed commit and no tags were to be pushed, the push MUST be reported as pushed. If not, or
> without an answer in that time, a warning MUST say that the remote may already have the commits. A Cancel before that says nothing.
> **Acceptance:** Pushing 3 commits shows all 3 with their subjects and the target branch. With a
> pre-push hook that leaves `sleep 20 &`, Cancel after the remote moved still says *"Pushed main
> to origin."* within 10 s, and so it does while a `post-receive` hook of the remote sleeps 20 s. Cancel while a
> `pre-receive` hook of the remote sleeps gives the warning.
> **Tests:** `IT-SYN-030`, `UT-SYN-030`

> **REQ-SYN-031 (MUST)** — Push tags
> **Reference implementation (verified):** `Push tags` with `All` (≈ `--tags`) and `Current Branch`
> (≈ `--follow-tags`).
> **Requirement:** The push surface MUST offer those two tag modes plus off, with off the
> default.
> **Acceptance:** The push surface offers off, All and Current Branch, with off selected by
> default. The argument list git is run with contains `--tags` for All, `--follow-tags` for
> Current Branch, and neither for off.
> **Tests:** `UT-SYN-031`, (planned) `IT-SYN-031`

> **REQ-SYN-032 (MUST)** — Set upstream
> **Requirement:** Pushing a branch with no upstream MUST offer to set it, defaulting to on.
> **Acceptance:** Pushing a branch with no upstream asks whether to set one, with the box
> ticked. Confirming leaves `branch.<name>.remote` and `branch.<name>.merge` set; declining
> pushes without setting them.
> **Tests:** `IT-SYN-032`

> **REQ-SYN-033 (MUST)** — Protected branches
> **Reference implementation (verified):** `settings.protected.branched` = `Protected branches:`,
> with pattern validation *"Skipped invalid protected branch pattern '{0}': {1}"*; and
> `settings.synchronize.branch.protection.rules` = `Load branch protection rules from
> GitHub`.
> **Requirement:** A configurable list of protected branch patterns MUST exist. Force push
> to a matching branch MUST be unavailable, not merely warned about. Invalid patterns MUST
> be reported individually and skipped, never silently dropping the whole list.
> **Acceptance:** With `main;release/*` protected, force push is disabled on `main` and on
> `release/1.0`, and enabled on `feature/x`.
> **Tests:** `UT-SYN-033`, (planned) `IT-SYN-033`, (planned) `IT-SYN-034`

> **REQ-SYN-034 (MUST)** — Force push uses `--force-with-lease --force-if-includes`, never `--force`
> **Reference implementation (verified):** advanced setting `Use Safe Force Push` — *"Use
> '--force-with-lease' when calling force push from IDE instead of just '--force'"*.
> **Requirement:** Force push MUST send `--force-with-lease --force-if-includes` by default.
> With `gongjubao.useSafeForcePush` off it MUST send `--force-with-lease` without the other option. The lease MUST then name
> the last known commit of the remote branch, when there is one: `--force-with-lease=refs/heads/<target>:<commit>`. The push
> MUST be the kind of force that the confirmation named. The
> setting's description MUST say what each choice costs. Plain `--force` MUST NOT be sent
> under any setting. The confirmation (REQ-SYN-035) MUST list up to 10 commits the push would
> drop, those in `refs/heads/<branch>..refs/remotes/<remote>/<target>`.
> **Acceptance:** The Git console shows `--force-with-lease --force-if-includes` for a default
> force push and `--force-with-lease` with the setting off; neither shows a bare `--force`. After
> an automatic fetch moves `origin/<branch>` onto another person's commit, a default Force Push
> leaves that commit on the remote, and the confirmation names it.
> **Known limits:** (1) git older than 2.30 does not know `--force-if-includes` and the default
> push fails there; a version check is a pending follow-up. (2) The dropped-commits list reads
> `refs/remotes/<remote>/<target>`, so it assumes the default fetch refspec; with a custom one it
> may be empty or stale.
> plain `--force` is never sent on
> a push; this replaces the earlier text that kept it behind a setting.
> **Tests:** `UT-SYN-034`, `IT-SYN-035`

> **REQ-SYN-035 (MUST)** — Force push confirmation
> **Reference implementation (verified):** dialog `Force Push`, body *"You're going to force push. It may
> overwrite commits at the remote. Are you sure you want to proceed?"*, with
> `Don't warn about this target`.
> **Requirement:** Force push MUST require a confirmation naming the remote and branch. A
> per-target suppression MAY be offered; a global "never warn" MUST NOT be.
> **Acceptance:** The confirmation names both remote and branch.
> **Tests:** (planned) `IT-SYN-036`

> **REQ-SYN-036 (MUST)** — Push rejection handling
> **Reference implementation (verified):** `settings.auto.update.on.push.rejected` = `Auto-update if push of
> the current branch was rejected`; notification action `Force push anyway`.
> **Requirement:** A non-fast-forward rejection MUST offer Update and retry (by merge or by
> rebase, per the configured update method), or Force push where permitted, or Cancel. It
> MUST NOT auto-force under any setting.
> nor auto-update: the
> rejection is always asked, `autoUpdateIfPushRejected` is dropped.
> **Acceptance:** A rejected push offers exactly those choices and force is absent on a
> protected branch.
> **Tests:** (planned) `IT-SYN-037`, (planned) `IT-SYN-038`, `IT-SYN-040`, `UT-SYN-036`

> **REQ-SYN-037 (SHOULD)** — Push dialog visibility
> **Reference implementation (verified):** `Show Push dialog for Commit and Push` and `Show Push dialog only
> when committing to protected branches`.
> **Requirement:** Two settings SHOULD control whether Commit-and-Push shows the push review
> surface always, only for protected branches, or never.
> one setting,
> `commitAndPush.pushDialog`: **Always** (default), **Only for protected branches** or **Never**. A branch with no
> push target always gets the dialog, to ask where to push. While it is unset, a user's old booleans read as the code
> applied them: "only for protected" on (with "always" on or off) is Only for protected branches; both off is Never;
> otherwise Always.
> **Tests:** `IT-SYN-039`, `UT-SYN-037`

### 12.5 Credentials

> **REQ-SYN-040 (MUST)** — Use the platform's credential handling
> **Reference implementation (verified):** `settings.credential.helper` = `Use credential helper`.
> **Requirement:** Network operations MUST rely on git's configured credential helper and
> on VS Code's authentication providers. The extension MUST NOT store credentials itself and
> MUST NOT prompt for a password in plain text.
> **Acceptance:** No credential material is written to `globalState`, `workspaceState`, or
> any file the extension owns.
> **Exception:** REQ-EDT-057: the token for a host's pull request API, which no git
> credential helper or VS Code authentication provider holds, is asked in a masked input box and kept in VS Code's
> secret storage only.
> **Tests:** `UT-SYN-040`, code review checklist item

> **REQ-SYN-041 (MUST)** — Never hang on an interactive prompt
> **Requirement:** Every git invocation MUST set `GIT_TERMINAL_PROMPT=0` so a missing
> credential fails fast with a clear error rather than blocking a child process forever.
> git MAY open the user's own askpass (`GIT_ASKPASS`, `core.askPass`, `SSH_ASKPASS`) for a remote's
> credentials, but a prompt MUST never be left behind: when the extension cancels the git that
> opened it, or deactivates while it runs, the askpass ends with it, even one that ignores SIGTERM
> (A).
> **Acceptance:** Fetching from an unauthenticated private remote fails within the operation
> timeout with an authentication error; an askpass open when its git is cancelled or the
> extension deactivates is gone within a second.
> **Tests:** `IT-SYN-041`, `UT-SYN-041`

## 13. Applying changes: merge, rebase, cherry-pick, revert

### 13.1 Merge

> **REQ-APL-001 (MUST)** — Merge dialog
> **Reference implementation:** `Git.Merge` (`Merge…`), with a `Modify options` popup titled
> `Add Merge Options`. Verified option descriptions:

| Flag | Verified description |
|---|---|
| `--no-ff` | *Create a merge commit even if it can be fast-forwarded* |
| `--ff-only` | *Merge only if it can be fast-forwarded* |
| `--squash` | *Create a single commit for all merged changes* |
| `-m` | *Specify a message for the merge commit* |
| `--no-commit` | *Do not commit the merge result* |
| `--no-verify` | *Bypass the pre-merge and commit message hooks* |
| `--allow-unrelated-histories` | *Allow merging histories that do not share a common ancestor.* |

> **Requirement:** Merge MUST offer a branch selector and all seven options above, each
> labelled with its effect in prose as the reference implementation does, not with the bare flag.
> **Acceptance:** Each option produces the corresponding flag in the Git console entry.
> **Tests:** `UT-APL-001`, `IT-APL-001`

> **REQ-APL-002 (MUST)** — Already-merged detection
> **Reference implementation (verified):** *"Branch '{0}' is already merged"*.
> **Requirement:** Merging a branch already contained in HEAD MUST report that rather than
> creating an empty merge.
> **Acceptance:** Merging a branch that `HEAD` already contains reports that the branch is
> already merged and creates no commit: `HEAD` is the same before and after.
> **Tests:** `IT-APL-002`, `UT-APL-002`

> **REQ-APL-003 (MUST)** — Abort merge
> **Reference implementation:** `Git.Merge.Abort` — `Abort Merge` (verified).
> **Requirement:** While a merge is in progress, an Abort action MUST be available from the
> in-progress indicator and MUST restore the pre-merge state.
> **Acceptance:** Aborting a conflicted merge returns `git status` to clean.
> **Tests:** (planned) `IT-APL-003`

### 13.2 Rebase

> **REQ-APL-010 (MUST)** — Rebase dialog
> **Reference implementation:** `Git.Rebase` (`Rebase…`), dialog title `Rebase`, start button `Rebase`.
> Verified field placeholders: `branch or hash`, `new base (branch or hash)`,
> `old base (branch or hash)`, `source branch`. Verified options popup `Add Rebase Options`:

| Flag | Verified description |
|---|---|
| `--onto` | *Specify a new base for the rebased commits* |
| `--interactive` | *Edit commits before rebasing* |
| `--update-refs` | *Auto-update branches pointing to rebased commits* |
| `--rebase-merges` | *Recreate commits topology* |
| *(switch branch)* | *Select another branch to rebase* |
| `--keep-empty` | *Do not remove empty commits during rebase* |
| `--root` | *Rebase all commits in the branch* |
| `--autosquash` | *Auto-squash commits marked for fixup or squash* |

> **Requirement:** Rebase MUST offer all eight options above with those descriptions. Note
> the correct label for `--rebase-merges` is *Recreate commits topology*, **not** "Preserve
> merges".
> **Acceptance:** Rebase… opens a dialog titled `Rebase` with a `Rebase` start button and
> the four fields named above; the options popup is titled `Add Rebase Options`, and choosing
> one adds exactly that flag to the `git rebase` argument list.
> **Tests:** `UT-APL-010`, `IT-APL-010`

> **REQ-APL-011 (MUST)** — Continue, abort, skip
> **Reference implementation:** `Git.Rebase.Continue` (`Continue Rebase`), `Git.Rebase.Abort`
> (`Abort Rebase`), `Git.Rebase.Skip` (`Skip Commit`) — all verified.
> **Requirement:** During a paused rebase all three actions MUST be offered from the
> in-progress indicator, and MUST be the only rebase actions offered.
> **Acceptance:** While a rebase is paused, the in-progress indicator offers Continue
> Rebase, Abort Rebase and Skip Commit and no other rebase action. Each does what its name
> says: `.git/rebase-merge` is gone after Abort; after Skip the skipped commit is not in
> `git log` and the next todo item is the current stop, or the rebase has ended if none was
> left.
> **Tests:** (planned) `IT-APL-011`, `UT-APL-011`

> **REQ-APL-012 (MUST)** — Abort offers rollback where relevant
> **Reference implementation (verified):** *"Abort rebase in {0} only or also rollback rebase in {1}?"* with
> buttons `Abort Only` and `Abort and Rollback`; and *"Do you want to rollback the successful
> rebase in {0}?"*.
> **Requirement:** In a multi-root rebase where some roots succeeded, aborting MUST offer to
> roll back the successful roots as well, naming them.
> **Acceptance:** With two repositories rebased and the first finished, the second stopped
> on a conflict, Abort offers `Abort Only` and `Abort and Rollback` and names the first
> repository. `Abort and Rollback` returns both repositories to their pre-rebase `HEAD`.
> **Tests:** `IT-APL-012`

> **REQ-APL-013 (MUST)** — Published-commit guard
> **Reference implementation (verified):** dialog `Rebasing Published Commit`, body *"You are trying to
> rebase some commits already pushed to a protected branch."* / *"Rebasing them would
> duplicate commits, which is not recommended and most likely unwanted."*, buttons
> `Rebase Anyway` and `Cancel`.
> **Requirement:** Rebasing commits already pushed to a protected branch MUST warn with that
> reasoning before proceeding.
> **Acceptance:** Rebasing commits that are on the remote-tracking ref of a protected branch
> shows `Rebasing Published Commit` with the reasoning text, `Rebase Anyway` and `Cancel`.
> Cancel leaves `HEAD` unchanged.
> **Tests:** (planned) `IT-APL-013`

### 13.3 Cherry-pick

> **REQ-APL-020 (MUST)** — Cherry-pick
> **Reference implementation:** `Cherry-Pick`, with progress *"Cherry-Picking '{0}'
> ({1}/{2})"*.
> **Requirement:** Cherry-pick MUST accept a multi-commit selection and apply them in
> topological order oldest-first, reporting progress per commit, and MUST stop at the first
> conflict.
> **Acceptance:** Selecting three commits out of order applies them oldest-first.
> **Tests:** `UT-APL-020` (ordering), (planned) `IT-APL-020`

> **REQ-APL-021 (SHOULD)** — Cherry-picked-from suffix
> **Reference implementation (verified):** `settings.add.suffix` = *"Add the 'cherry-picked from <hash>'
> suffix when picking commits pushed to protected branches"*.
> **Requirement:** The extension SHOULD append the standard `(cherry picked from commit …)`
> trailer, controlled by a setting with the same conditional default — on for commits from
> protected branches.
> The setting was a boolean defaulting to `true`, so the
> conditional default could not happen, and the condition read the branch being picked onto.
> It is now `protectedBranches` (default), `always` or `never`, and the condition is whether a
> picked commit is on a protected branch of a remote.
> **Tests:** `UT-APL-021`, `IT-APL-021`

> **REQ-APL-022 (SHOULD)** — Empty cherry-pick handling
> **Reference implementation (verified):** `On empty cherry-pick commit:` with `Skip commit` and
> `Create empty commit`.
> **Requirement:** A setting SHOULD control whether a cherry-pick producing no changes is
> skipped or committed empty.
> no setting
> (`cherryPick.onEmpty` is dropped). On git 2.45 and later a pick whose changes the branch already has is left out
> (`--empty=drop`). Below 2.45 git refuses that flag, so it is not passed: git stops on such a pick, and the
> in-progress indicator offers **Skip Commit** (`git cherry-pick --skip`) beside Continue and Abort. A commit that
> was empty to begin with is not covered by `--empty`: git stops on it at every version, with the same choices.
> **Acceptance:** On git 2.45 or later, cherry-picking a commit whose change the branch already has makes no commit
> and does not stop; on an older git it stops with Skip Commit offered, and Skip goes on with the rest.
> **Tests:** `UT-APL-021`, `IT-APL-022`

> **REQ-APL-023 (MUST)** — Continue and abort
> **Reference implementation:** `Git.CherryPick.Continue` (`Continue Cherry-Pick`), `Git.CherryPick.Abort`
> (`Abort Cherry-Pick`) — verified.
> **Requirement:** While a cherry-pick is stopped on a conflict, Continue Cherry-Pick and Abort
> Cherry-Pick MUST be offered; Abort restores the pre-cherry-pick state, and Continue creates the
> commit once the conflicts are resolved.
> **Acceptance:** While a cherry-pick is stopped on a conflict, Continue Cherry-Pick and
> Abort Cherry-Pick are offered. Abort restores `HEAD` and removes `CHERRY_PICK_HEAD`;
> Continue, after resolving, creates the commit.
> **Tests:** (planned) `IT-APL-023`

> **REQ-APL-024 (SHOULD)** — Cherry-pick selected changes
> **Reference implementation:** `Vcs.ApplySelectedChanges` in the changes-browser menu.
> **Requirement:** From a commit's file list, the user SHOULD be able to apply only the
> selected files' changes to the working tree.
> *Apply This File's Changes* in the Log's changed-files menu, the
> mirror of REQ-LOG-112's revert: the commit's patch for that file, checked, applied forwards,
> unstaged — not `git checkout <commit> -- <paths>` (the unused `applySelectedChangesArgs`),
> which overwrites the file and stages it.
> **Tests:** `IT-APL-024`

### 13.4 Revert

> **REQ-APL-030 (MUST)** — Revert commit
> **Reference implementation:** `Git.Revert.In.Log` — `Revert Commit` (verified). Semantics: creates an
> inverse commit; the original stays in history; works on pushed commits.
> **Requirement:** Revert MUST create an inverse commit, MUST support multi-select, and MUST
> be available for commits already pushed — including on protected branches, since it does
> not rewrite history.
> **Acceptance:** Reverting a pushed commit on a protected branch succeeds.
> **Tests:** (planned) `IT-APL-030`, (planned) `IT-APL-031`, `UT-APL-030`

> **REQ-APL-031 (MUST)** — Revert a merge commit needs a parent
> **Requirement:** Reverting a merge commit MUST prompt for the mainline parent (`-m`),
> naming both parents, rather than failing with git's raw error.
> **Acceptance:** Reverting a merge presents a two-option choice describing each parent.
> **Tests:** (planned) `IT-APL-032`, `UT-APL-031`

> **REQ-APL-032 (MUST)** — Abort revert
> **Reference implementation:** `Git.Revert.Abort` — `Abort Revert` (verified).
> **Requirement:** While a revert is stopped on a conflict, Abort Revert MUST be offered and MUST
> restore the pre-revert state.
> **Acceptance:** While a revert is stopped on a conflict, Abort Revert is offered. It
> restores `HEAD` and removes `REVERT_HEAD`.
> **Tests:** (planned) `IT-APL-033`

> **REQ-APL-033 (SHOULD)** — Revert selected changes
> **Reference implementation:** `Vcs.RevertSelectedChanges`, and `Git.RevertResolved` (`Revert Resolved`).
> **Requirement:** From a commit's file list, the user SHOULD be able to revert only the
> selected files.
> Met by REQ-LOG-112's *Revert This File's Changes*, one file at a
> time: the commit's patch for that file, checked and applied in reverse, unstaged. The
> `revertSelectedChangesArgs` written for this ran `git checkout <commit>^ -- <paths>`, which
> replaces the whole file and stages it, and had no caller; it is deleted. `IT-APL-034` was
> never written; IT-LOG-112 covers this.
> **Tests:** `IT-LOG-112`

## 14. History rewriting

This is the area where the reference implementation is furthest ahead of every VS Code Git extension, and the
area where mistakes destroy work. Every requirement here carries a safety clause.

### 14.1 The three ways to undo a commit

The reference implementation distinguishes three operations that VS Code users routinely conflate. Reproducing
that distinction — and its vocabulary — is a hard requirement.

| Operation | Action ID | Verified label | Rewrites history? | Works on pushed commits? |
|---|---|---|---|---|
| Revert Commit | `Git.Revert.In.Log` | `Revert Commit` | No — adds an inverse commit | Yes, always |
| Undo Commit | `Git.Uncommit` | `Undo Commit…` | Yes — moves changes back to the working tree | No, not on protected branches |
| Drop Commits | `Git.Drop.Commits` | `Drop Commits` | Yes — removes the commit entirely | No, not on protected branches |

> **REQ-RWR-001 (MUST)** — All three exist, distinctly named
> **Requirement:** The extension MUST implement all three with those exact names. It MUST
> NOT collapse them into a single "undo".
> **Acceptance:** Three separate commands exist with those titles.
> **Tests:** `IT-RWR-001`, `UT-RWR-001`

> **REQ-RWR-002 (MUST)** — Undo Commit returns changes to the working tree
> **Reference implementation:** opens a *Select Target Changelist* dialog; changes are moved back, the commit
> disappears.
> **Requirement:** Undo Commit MUST leave the commit's changes uncommitted in the working
> tree, and MUST NOT discard them. The changes MUST land unstaged, so the user decides what
> to re-include.
> **Acceptance:** After Undo Commit, the file contents are unchanged on disk and appear as
> modified in the commit view.
> **Tests:** `IT-RWR-002`, `UT-RWR-002`

> **REQ-RWR-003 (MUST)** — Undo Commit is restricted to reachable, unpushed commits
> **Requirement:** Undo Commit MUST be offered only for commits on the current branch that
> are not present on a protected branch. Where it is unavailable, the extension MUST say why
> and MUST suggest Revert Commit instead.
> **Acceptance:** On a pushed commit on `main` (protected), the action is disabled and the
> tooltip names `main` and recommends Revert.
> **Tests:** (planned) `IT-RWR-003`, `UT-RWR-003`

> **REQ-RWR-004 (MUST)** — Drop confirmation
> **Reference implementation (verified):** dialog `Drop Commit(s)`, body *"Do you want to drop {0}
> commit(s) from the <b>{1}</b> branch?"*, and in detached HEAD *"The repository is in the
> detached HEAD state. Do you want to drop {0} commit(s)?"*; setting
> `settings.show.rebase.log.drop.confirmation` = `Ask for confirmation to drop commits`.
> **Requirement:** Drop MUST confirm, naming the commit count and the branch, with a
> distinct message for detached HEAD. The confirmation MAY be suppressible by setting.
> **Selection:** Drop
> Commits, and Squash, Fixup and Squash Into, MUST act only on an unbroken run of the branch's own
> first-parent commits. A merge in the selection MUST be refused by name, since dropping it removes the
> commits it brought in; a commit that came in through a merge is not on the run. The count the
> confirmation names MUST be the commits the rebase removes (`<oldest>^..<newest>`, asked of git), and
> nothing runs when that is not exactly the selection.
> **Acceptance:** Dropping two commits on branch `main` asks whether to drop 2 commits from
> the `main` branch; on a detached HEAD the text differs and names no branch. Cancel leaves
> the history unchanged. On `main A - B - M(B) - C - D` with `side A - S1 - S2`, dated so that
> date order interleaves the sides: C, M, S2 and M alone are refused naming M, S2 alone and a Squash of
> S2 and S1 are refused, and C, D asks about 2 commits and removes exactly those.
> **Tests:** `IT-RWR-004`, (planned) `IT-RWR-005`, `UT-RWR-004`

### 14.2 Reset

> **REQ-RWR-010 (MUST)** — Reset dialog with four modes
> **Reference implementation:** `Git.Reset` (`Reset HEAD…`) and `Git.Reset.In.Log`
> (`Reset Current Branch to Here…`). Verified dialog strings: title `Reset Head`, fields
> `To &Commit:` and `Reset &Type:`, plus a `&Validate` button and this verified tooltip:
> *"Mixed resets index but not working tree"*, *"Soft leaves index and working tree, just
> moves head pointer"*, *"Hard resets index and working tree. Changes in the working tree
> will be lost"*.
> **Requirement:** Reset MUST offer Soft, Mixed, Hard and Keep, each with its consequence
> stated in the UI. Hard MUST carry an explicit data-loss warning and MUST require a
> separate confirmation.
> **Acceptance:** Selecting Hard shows the loss warning before the operation runs.
> **Tests:** `UT-RWR-010`, (planned) `IT-RWR-010`, (planned) `IT-RWR-011`

> **REQ-RWR-011 (MUST)** — Reset records recovery information
> **Requirement:** Before any reset, the extension MUST record the prior HEAD SHA and surface
> it in the resulting notification with a "Restore previous HEAD" action.
> **Rationale:** the reflog holds it, but no VS Code UI shows the reflog; this is the
> difference between a scare and a loss.
> **Acceptance:** After a hard reset, the notification names the prior SHA and restoring
> returns HEAD exactly.
> **Tests:** (planned) `IT-RWR-012`, `UT-RWR-011`

### 14.3 Reword and amend

> **REQ-RWR-020 (MUST)** — Edit Commit Message
> **Reference implementation:** `Git.Reword.Commit` — `Edit Commit Message…`, bound to **`F2`** and
> **`Shift+F6`** (verified).
> **Requirement:** A command MUST edit the message of any commit on the current branch. For
> HEAD it MUST use `--amend`; for an older commit it MUST use a non-interactive rebase.
> **Acceptance:** Rewording the third-from-HEAD commit preserves all other commits' trees
> and messages.
> **Tests:** `IT-RWR-020`, (planned) `IT-RWR-021`, `UT-RWR-020`

> **REQ-RWR-021 (MUST)** — Reword refuses on protected branches
> **Reference implementation (verified):** *"Cannot edit selected commit(s): commit {1} was pushed to
> protected branch '{2}'"*.
> **Requirement:** Reword MUST be refused where the commit exists on a protected branch, with
> a message naming the commit and the branch.
> **Acceptance:** Reword on a commit that is on a protected branch is refused with a message
> naming the commit and the branch; no ref moves.
> **Tests:** (planned) `IT-RWR-022`, `UT-RWR-021`

> **REQ-RWR-022 (SHOULD)** — Reword is undoable
> **Reference implementation (verified):** notification actions `Undo` and `Edit again`.
> **Requirement:** After a reword the notification SHOULD offer Undo, restoring the prior
> message, and Edit again.
> **Tests:** (planned) `IT-RWR-023`, `UT-RWR-022`

> **REQ-RWR-023 (MUST)** — Initial-commit guard
> **Reference implementation (verified):** dialog `Editing Initial Commit`, *"Are you sure you want to edit
> the initial commit?"*
> **Requirement:** Rewriting the root commit MUST require its own confirmation.
> **Acceptance:** Rewording or editing the root commit first asks "Are you sure you want to
> edit the initial commit?"; declining leaves the history unchanged.
> **Tests:** (planned) `IT-RWR-024`, `UT-RWR-023`

### 14.4 Squash and fixup

> **REQ-RWR-030 (MUST)** — Squash, Fixup, Squash Into
> **Reference implementation:** `Git.Squash.Commits` (`Squash Commits…`), `Git.Fixup.To.Commit` (`Fixup…`),
> `Git.Squash.Into.Commit` (`Squash Into…`) — all verified. Verified squash message prompt:
> *"Edit message for squashed commit"*.
> **Requirement:** Squash MUST combine a multi-selection into one commit and MUST offer an
> editable combined message pre-filled with all the constituent messages. Fixup MUST fold
> into the target and discard the folded message. Squash Into MUST fold into a chosen
> earlier commit keeping both messages.
> **Acceptance:** Squashing three commits yields one whose message contains all three
> subjects by default; fixup yields one whose message is the target's alone.
> **Tests:** `UT-RWR-030` (message composition), (planned) `IT-RWR-030`, (planned) `IT-RWR-031`

> **REQ-RWR-031 (MUST)** — Selection validity
> **Reference implementation (verified):** *"Could not find HEAD branch in repository which contains selected
> commit(s)"*, *"Commit {0} is not in the current branch"*, *"Commit {0} has {1} parents"*.
> **Requirement:** Squash and fixup MUST validate that every selected commit is on the
> current branch and has exactly one parent, reporting the specific failing commit.
> **Acceptance:** Selecting a commit that is not on the current branch, or a merge commit,
> refuses squash and fixup, names the failing commit (and its parent count), and starts no
> rebase.
> **Tests:** `UT-RWR-031`, (planned) `IT-RWR-032`

### 14.5 Interactive rebase

> **REQ-RWR-040 (MUST)** — Interactive rebase editor
> **Reference implementation:** `Git.Interactive.Rebase` — `Interactively Rebase from Here…`. Verified dialog
> strings: title `Rebasing Commits`, columns `Action` / `Hash` / `Subject`, buttons
> `Start Rebasing`, `Stop to Edit`, `View Git Commands`, and a `Reset` link.
> **Requirement:** The extension MUST provide an interactive rebase editor listing every
> commit above the selected one, with a per-row action and drag reordering.
> **Acceptance:** The editor lists exactly the commits after the chosen base.
> **Tests:** (planned) `IT-RWR-040`, `E2E-RWR-040`

> **REQ-RWR-041 (MUST)** — The seven row actions
> **Reference implementation (verified, `rebase.entry.action.name.*`):** `Pick`, `Reword`, `Edit`, `Squash`,
> `Fixup`, `Drop`, `Update Ref`.
> **Requirement:** All seven MUST be selectable per row, `Pick` being the default. `Update
> Ref` MUST appear only when `--update-refs` is in play.
> **Acceptance:** Every action produces the corresponding `git-rebase-todo` verb.
> **Tests:** `UT-RWR-041` (todo generation), (planned) `IT-RWR-041`

> **REQ-RWR-042 (MUST)** — Reordering
> **Requirement:** Rows MUST be reorderable by drag and by keyboard, and the resulting order
> MUST be the todo order.
> **Acceptance:** Moving the bottom row to the top produces a todo whose first line is that
> commit.
> **Tests:** `UT-RWR-042`, (planned) `E2E-RWR-042`

> **REQ-RWR-043 (MUST)** — Show the generated todo
> **Reference implementation (verified):** `View Git Commands`.
> **Requirement:** The editor MUST offer a read-only view of the exact `git-rebase-todo`
> that will be executed, before execution.
> **Rationale:** this is the single best defence against a rebase doing something the user
> did not intend.
> **Acceptance:** The shown todo matches what git receives, byte for byte.
> **Tests:** `UT-RWR-043`, (planned) `IT-RWR-043`

> **REQ-RWR-044 (MUST)** — Reset the plan
> **Reference implementation (verified):** `Reset` link.
> **Requirement:** A Reset action MUST restore every row to `Pick` in the original order.
> **Acceptance:** After rows are moved and their actions changed, Reset returns every row to
> Pick in the original order.
> **Tests:** (planned) `IT-RWR-044`, `UT-RWR-044`

> **REQ-RWR-045 (MUST)** — Cancellation protects typed text
> **Reference implementation (verified):** dialog `Cancel Reword`, *"Entered commit message will be lost"*,
> buttons `Cancel Reword` and `Keep Editing`; and *"Discard changes and cancel rebase?"* with
> `Discard` / `Continue Rebasing` / `Cancel Rebase`.
> **Requirement:** Closing the editor with unsaved message edits or a non-default plan MUST
> confirm before discarding. The question has two buttons: the one that discards, and `Keep Editing` or `Continue Rebasing`. The
> second one MUST have the focus, and **Escape** MUST give the same answer. It loses nothing: the editor shows the text or the plan
> as the user left it. This includes text that the user typed and left with **Escape**. The editor holds one plan: a second
> Interactive Rebase MUST show the open one.
> **Acceptance:** Closing the reword editor with edited text asks first; Keep Editing
> returns to the text intact, Cancel Reword discards it. Closing the rebase plan with a
> non-default plan asks the same way; closing an unmodified one does not ask (this last
> clause is inferred, not verified against the reference implementation).
> **Tests:** `IT-NTF-024`, `UT-RWR-045`

> **REQ-RWR-046 (MUST)** — Noop rebase
> **Reference implementation (verified):** dialog `Git Rebase`, *"There are no commits to rebase because the
> current branch is directly below the base branch, or they point to the same commit (the
> 'noop' situation). Do you want to continue (this will reset the current branch to the base
> branch)?"*
> **Requirement:** A rebase with nothing to do MUST explain the noop situation and its
> consequence before proceeding.
> **Acceptance:** Rebasing a branch onto a base it is directly above, or that is the same
> commit, explains the noop situation and that the current branch will be reset to the base;
> Cancel changes nothing.
> **Tests:** (planned) `IT-RWR-048`, `UT-RWR-046`

> **REQ-RWR-047 (MUST)** — Editor drives a real rebase
> **Requirement:** The editor MUST drive `git rebase -i` with `GIT_SEQUENCE_EDITOR` pointed
> at a helper that writes the computed todo, and `GIT_EDITOR` pointed at a helper that
> supplies reworded messages. It MUST NOT reimplement rebase by cherry-picking.
> **Rationale:** git's own rebase handles rename detection, empty commits, `--update-refs`
> and signature preservation correctly; a reimplementation will not.
> **Acceptance:** A rebase with `--update-refs` moves dependent branches, which a
> cherry-pick loop would not.
> **Tests:** `IT-RWR-047`, `UT-RWR-047`

### 14.6 Extract and drop selected changes

> **REQ-RWR-050 (SHOULD)** — Extract selected changes to a separate commit
> **Reference implementation:** `Git.InMemory.Extract.Selected.Changes` — `Extract Selected Changes to
> Separate Commit…` (verified).
> **Requirement:** From a commit's file list, the user SHOULD be able to split selected
> files out into a new commit placed immediately after the original.
> **Acceptance:** Extracting one of three files yields two commits whose combined tree
> equals the original's.
> **Tests:** `IT-RWR-050`, `UT-RWR-050`

> **REQ-RWR-051 (SHOULD)** — Drop selected changes
> **Reference implementation:** `Git.Drop.Selected.Changes` — `Drop Selected Changes` (verified).
> **Requirement:** From a commit's file list, the user SHOULD be able to remove selected
> files' changes from that commit, rewriting it.
> **Tests:** `IT-RWR-051`, `UT-RWR-050`, `UT-RWR-051`

### 14.7 Universal safety rules

> **REQ-RWR-060 (MUST)** — One guard function, applied everywhere
> **Requirement:** A single, unit-tested predicate MUST decide whether a given commit may be
> rewritten, taking the commit, the branch, the protected-branch patterns and the upstream
> state. Every rewriting command MUST consult it. No command may implement its own check.
> **Acceptance:** Adding a branch to the protected list disables Drop, Undo Commit, Reword,
> Squash, Fixup, Reset (non-soft) and Interactive Rebase for commits on it, in one change.
> **Tests:** `UT-RWR-060` (truth table across commit × branch × pushed state), `IT-RWR-060`, `UT-LOG-090`

> **REQ-RWR-061 (MUST NOT)** — Never rewrite during another operation
> **Reference implementation (verified):** *"Cannot {0} during rebase"*, *"…during merge"*, *"…during
> cherry-pick"*, *"…during revert"*.
> **Requirement:** No rewriting operation may start while a merge, rebase, cherry-pick or
> revert is in progress.
> **Acceptance:** With a merge, a rebase, a cherry-pick or a revert in progress (each tried
> in turn), every rewriting command refuses with a message naming the operation, and `HEAD`
> and every ref are unchanged.
> **Tests:** (planned) `IT-RWR-061`, `UT-RWR-061`

> **REQ-RWR-062 (MUST)** — Dirty-tree guard
> **Requirement:** Any operation requiring a clean tree MUST check first and offer to stash,
> rather than starting and failing halfway.
> **Acceptance:** Starting an interactive rebase with a dirty tree offers to stash first.
> this holds whatever `rebase.autoStash` says.
> Interactive Rebase and Drop Commits run their rebase with `--no-autostash`, and with uncommitted changes they always
> offer *Stash and Continue*, which puts the changes back with what was staged still staged; git's own autostash
> brings them back all unstaged (measured, git 2.56).
> When the rebase stops, the rule of [REQ-APL-041](docs/requirements/field-batches.md#2918-reports-of-2026-10-28-to-2026-10-30)
> for the entry applies.
> **Tests:** `IT-RWR-062`, `UT-RWR-062`

> **REQ-RWR-063 (MUST)** — Record a recovery point
> **Requirement:** Every rewriting operation MUST record the prior HEAD of every affected
> ref before starting, and MUST include a "Restore" action in its completion notification
> valid for the session.
> **Acceptance:** After an interactive rebase, Restore returns every affected branch to its
> prior SHA.
> **Tests:** `IT-RWR-063`, `UT-RWR-063`

## 15. Conflict resolution

### 15.1 The conflicts list

> **REQ-CNF-001 (MUST)** — Files-merged-with-conflicts view
> **N7 — kept:** the list is unchanged; its Merge action now opens the merge view of REQ-CNF-040.
> **Reference implementation:** dialog *Files Merged with Conflicts*; verified operation-name template
> `{0} Merged with Conflicts`, and `Git.ResolveConflicts` — `Resolve Conflicts…`.
> **Requirement:** When an operation leaves conflicts, the extension MUST present a list of
> conflicted files with, per file, the conflict type and three actions: Accept Yours, Accept
> Theirs, and Merge.
> **Acceptance:** A merge conflicting in three files lists exactly those three.
> **Tests:** `IT-CNF-001`, `UT-CNF-001`

> **REQ-CNF-002 (MUST)** — Conflict types are named
> **N7 — kept:** add/add and delete/modify conflicts still get no text merge; the merge view is for content conflicts only.
> **Reference implementation (verified):** `conflicts.type.both.modified` = *both modified*,
> `both added`, `both deleted`, `deleted by you`, and the counterpart *deleted by them*.
> **Requirement:** Each conflicted file MUST display its conflict type using that
> vocabulary. Add/add and delete/modify conflicts MUST NOT be presented as ordinary content
> conflicts, because the three-way text merge does not apply to them.
> **Acceptance:** A delete/modify conflict offers Keep Deleted / Keep Modified rather than a
> text merge.
> **Tests:** `UT-CNF-002`, (planned) `IT-CNF-002`

> **REQ-CNF-003 (MUST)** — Accept Yours / Accept Theirs
> **N7 — kept:** taking one side wholesale is independent of the merge view.
> **Reference implementation:** `Git.ChangesView.AcceptYours`, `Git.ChangesView.AcceptTheirs`,
> `Git.Stage.AcceptYours`, `Git.Stage.AcceptTheirs` (verified).
> **Requirement:** Both actions MUST work on a multi-selection and MUST resolve by taking one
> side wholesale (`git checkout --ours` / `--theirs` plus `git add`).
> **Acceptance:** Accept Theirs on five files stages all five with the incoming content.
> **Tests:** `IT-CNF-003`, `UT-CNF-003`

> **REQ-CNF-004 (MUST)** — "Yours" and "Theirs" are disambiguated
> **N7 — amended:** the two column headings are *Commit <short hash> on <ref>* (REQ-CNF-040), the ref named as here, rebase inversion included; "Yours/Theirs" are not column titles any more.
> **DP3 (DESIGN.md D1 A) — amended:** Yours / Theirs are the column titles again, the ref and commit after the name: *Yours · <ref> · <short hash>*, *Theirs · <ref> · <short hash>*.
> **Reference implementation (verified):** merge tool columns are `Yours ({0})` and `Theirs ({0})`, the
> branch name interpolated.
> **Requirement:** Wherever "yours" and "theirs" appear, the extension MUST name the ref
> each refers to. During a rebase, where git inverts the two relative to a merge, the
> extension MUST show the correct branch names and MUST NOT simply pass git's raw labels
> through.
> **Rationale:** the ours/theirs inversion during rebase is the most common source of a
> user resolving a conflict backwards.
> **Acceptance:** During a rebase of `feature` onto `main`, "Yours" names `main` and
> "Theirs" names `feature`.
> **Tests:** `UT-CNF-004`, (planned) `IT-CNF-004`

> **REQ-CNF-005 (SHOULD)** — Filter to conflicted files
> **Requirement:** While Filter by Conflicted File is on, Stage All and Stash All MUST take only the files that it
> shows, and Stash All MUST have the name **Stash All (Filtered)** (REQ-CMT-106). Stage All MUST say how many files it
> left. Stage All asks about conflict markers as REQ-CNF-036 says.
> **N7 — kept:** unchanged.
> **Reference implementation (verified):** `merge.dialog.customizer.filter.by.conflicted.file.checkbox` =
> `Filter by conflicted file`.
> **Tests:** (planned) `IT-CNF-005`, `UT-CNF-005`

### 15.2 The merge view's counts, actions and exit guards

> **REQ-CNF-010 (MAY)** — *Withdrawn — superseded by [REQ-CNF-040](#155-the-three-way-merge-view-the-default)*
> **Withdrawn:** the three-way merge view was not usable; the three-way merge view replaces it: one tab, three columns, the merged text editable in the middle. **Level is `MAY` so nothing here governs**; the text below is what it read.
> *Was:* **MUST** — Three-pane layout
> **Reference implementation (verified):** window title `Merge {0}`; panes `Your version`, `Base version`,
> `Changes from server`; result pane `Result`.
> **Requirement:** The merge view MUST show three panes — local, base, incoming — with an
> editable result. The result pane MUST be the only editable one.
> **Acceptance:** Typing into the local or incoming pane is rejected.
> **Tests:** none: IT-CNF-010, E2E-CNF-010 and UT-CNF-010 were deleted with the old view; REQ-CNF-040's tests cover its replacement

> **REQ-CNF-011 (MUST)** — Conflict counter
> **N7 — amended:** the count is shown in the toolbar beside Prev Conflict / Next Conflict as *N conflicts left*; a conflict counts until BOTH of its sides are decided (REQ-CNF-041); non-conflicting changes are merged on open and are not counted; completion (*All conflicts resolved*) enables Save and Stage.
> **Reference implementation (verified):** *"{0} changes. {1} conflicts."* and, on completion,
> `All conflicts resolved` / `All changes have been processed`.
> **Requirement:** The view MUST display the count of remaining changes and conflicts, and
> MUST announce completion when none remain.
> **Acceptance:** Resolving the last conflict updates the counter to zero and shows the
> completion state.
> **Tests:** (planned) `IT-CNF-011`, `UT-CNF-011`

> **REQ-CNF-012 (MUST)** — Per-chunk actions
> **N7 — amended:** the per-block actions are, for each side of a conflict, **take** (the arrow into the centre) and **deny** (discard that side), with the conflict resolved only when both sides are decided (REQ-CNF-041); *Ignore change* is replaced by deny, *Reset* is Undo.
> **Reference implementation (verified):** `Accept change`, `Ignore change`, `Reset resolved change`,
> `Resolve conflict`, `Resolve using Left` / `Resolve using Right`,
> `Append to the Left` / `Append to the Right`.
> **Requirement:** Each chunk MUST offer accept-from-left, accept-from-right, append-both,
> ignore, and reset-this-resolution. Resolutions MUST be individually reversible.
> **Acceptance:** Resetting a resolved chunk restores the conflict.
> **Tests:** (planned) `IT-CNF-012`, (planned) `E2E-CNF-012`, `UT-CNF-012`

> **REQ-CNF-013 (MUST)** — Apply non-conflicting changes
> **N7 — amended:** non-conflicting changes are ALWAYS merged when the tab opens (REQ-CNF-040); the *apply* commands and the setting `merge.autoApplyNonConflicting` have nothing left to do and are retired with the code change.
> **Reference implementation (verified):** `Apply non-conflicting changes`, plus a setting
> `Automatically apply non-conflicting changes`.
> **Requirement:** A command MUST apply every non-conflicting change from both sides at
> once, and separately from one side only. A setting MUST make this automatic on open.
> **Acceptance:** In a file with one change only on each side plus one real conflict, "both
> sides" applies both changes and leaves the conflict; "from one side" applies only that
> side's. With the setting on, opening the file already shows them applied.
> **Tests:** (planned) `IT-CNF-013`, `UT-CNF-013`

> **REQ-CNF-014 (SHOULD)** — Resolve simple conflicts automatically
> **N7 — kept:** Resolve Automatically stays, offered from the "…" menu of the toolbar.
> **Reference implementation (verified):** `Resolve Automatically`.
> **Requirement:** A command SHOULD resolve conflicts that differ only in whitespace or line
> endings, and MUST report how many it resolved rather than silently changing content.
> **Acceptance:** The action reports "resolved N conflicts".
> **Tests:** `UT-CNF-014`, (planned) `IT-CNF-014`

> **REQ-CNF-015 (SHOULD)** — Import-statement conflicts — **withdrawn**
> **Reference implementation (verified):** setting `Automatically resolve conflicts in import statements`.
> **What it said:** For languages where an import block is order-insensitive, the extension
> MAY offer union resolution of import conflicts. It MUST be opt-in and MUST NOT be applied
> to arbitrary code.
> **Why withdrawn:** the setting and the feature are dropped: it was off by default, and a union of imports
> can still break the build. *Resolve Automatically* resolves whitespace-only conflicts only (REQ-CNF-014).

> **REQ-CNF-016 (MUST)** — Navigation
> **N7 — kept:** the toolbar buttons Prev Conflict and Next Conflict, and the keys of REQ-CNF-042, call it.
> **Requirement:** Next-conflict and previous-conflict commands MUST move between unresolved
> conflicts only, skipping resolved ones, and MUST wrap with an indication that they wrapped.
> **Acceptance:** With three conflicts, one resolved, Next and Previous move between the two
> unresolved ones only; past the last, Next goes to the first and says it wrapped.
> **Tests:** `UT-CNF-016`, `E2E-CNF-042` (navigation lives in the page; IT-CNF-016 was deleted with the old view)

> **REQ-CNF-017 (MUST)** — Exit guards
> **N7 — amended:** the guards are those of REQ-CNF-043: Cancel asks only when the merged text was edited; Save and Stage is refused while a CONFLICT line is left; Save writes without staging.
> **Reference implementation (verified):** dialog `Cancel File Merge`, *"Are you sure you want to exit
> without applying changes?"*; and on partial resolution *"There are N changes and M
> conflicts left unprocessed. Save changes and mark the conflict resolved anyway?"*; buttons
> `Save and Finish` and `Continue`.
> **Requirement:** Closing with unresolved conflicts MUST confirm, stating the exact counts.
> Closing without applying MUST confirm separately.
> *"Save, keep it conflicted."* Saving while conflicts are left
> no longer marks the file resolved as the reference implementation's wording says: an unresolved chunk still
> holds its markers, and staging them is how markers reach a commit. The file is written and
> stays unmerged, and the dialog says so. Where only non-conflicting changes are left there are
> no markers, and the reference implementation's wording and behaviour stand. A result typed by hand wins over the
> chunk actions, which are off until it is reset.
> **Acceptance:** Both confirmations appear in the right circumstances with correct counts.
> **Tests:** `IT-CNF-017`, `UT-CNF-017`

> **REQ-CNF-018 (MUST)** — Marking resolved is explicit
> **N7 — kept:** Save and Stage is the explicit act that stages; resolution is never inferred. Added by N7: a conflict is never written as git markers.
> **Requirement:** Saving the merge result MUST stage the file (`git add`), and the file MUST
> disappear from the conflicts list only then. The extension MUST NOT infer resolution from
> the absence of conflict markers.
> **Acceptance:** A file whose markers were deleted manually without staging is still listed
> as conflicted.
> **Tests:** `IT-CNF-019`

### 15.3 In-editor conflicts

> **REQ-CNF-020 (SHOULD)** — Conflict markers in the editor
> **N7 — kept:** the in-editor lenses stay; *open the three-way view* reads *open the merge view*.
> **DP3 (DESIGN.md D1 A) — amended:** the lenses say *Accept Yours*, *Accept Theirs*, *Accept Both* (the built-in's *Accept Current Change*, *Accept Incoming Change*, *Accept Both Changes* before).
> **Requirement:** Conflicted files opened in a normal editor SHOULD receive decorations
> distinguishing the current, incoming and base regions, plus CodeLens actions to accept
> yours, accept theirs, accept both, or open the three-way view.
> **Rationale:** CodeLens and decorations are fully stable API; this is what the built-in
> `merge-conflict` extension does, and it is legitimate to replicate.
> **Tests:** (planned) `E2E-CNF-020`, `UT-CNF-020`, `IT-CNF-020`

> **REQ-CNF-021 (MUST)** — Do not duplicate the built-in
> **N7 — kept:** unchanged.
> **Requirement:** Where the built-in `merge-conflict` extension is active, the extension
> MUST NOT contribute a second set of identical CodeLens actions on the same ranges.
> **Acceptance:** With both active, each conflict block shows one set of actions.
> **Tests:** `IT-CNF-021`, `UT-CNF-021`

### 15.4 Conflicts from operations other than merge

> **REQ-CNF-030 (MUST)** — Contextual framing
> **N7 — amended:** the operation wording of REQ-CNF-030 frames the tab: it prefixes the column headings (*Commit <short hash> on <ref>*) with the operation (*Rebasing … from …*, *Changes from stash*, …).
> **DP3 (DESIGN.md D1 A) — amended:** the operation wording follows the side's name: *Theirs · Changes from stash · <short hash>*.
> **Reference implementation (verified):** distinct descriptions per operation —
> *"Conflicts during {0} of commit {1} made by {2}"*,
> *"Conflicts during cherry-picking commit {1}"*,
> *"Conflicts during unstashing {0}"*,
> *"Uncommitted changes that were saved before {0} have conflicts with files from {1}"*,
> *"Merge conflicts detected. Resolve them before continuing rebase."*,
> *"Merge conflicts detected. Resolve them before continuing update."*; and pane titles
> *"Rebasing {0} from {1}"*, *"Already rebased commits"*, *"Local changes"* / *"Changes from
> stash"*, *"Your uncommitted changes"* / *"Changes from remote"*.
> **Requirement:** The conflict UI MUST state which operation produced the conflict and what
> the two sides are, using operation-specific wording as above. A generic "there are
> conflicts" message is not acceptable.
> **Acceptance:** A cherry-pick conflict names the cherry-picked commit and its author; an
> unstash conflict names the stash.
> **Tests:** `UT-CNF-030`, `IT-CNF-030` (unstash case; planned: one case per other operation —
> merge, rebase, cherry-pick, revert, update)

> **REQ-CNF-031 (MUST)** — Continue is offered only when resolution is complete
> **N7 — kept:** unchanged: Continue waits for every file to be staged by Save and Stage.
> **Requirement:** The Continue action for the in-progress operation MUST be disabled while
> any conflict remains unstaged, with a tooltip naming the count.
> When git stopped a cherry-pick or revert of several commits before it applied the next commit, Continue MUST NOT run. A warning
> MUST name that commit and say how to apply it or leave it out.
> **Acceptance:** With two of three files resolved, Continue is disabled and says "1
> unresolved file".
> **Tests:** `IT-CNF-031`, `UT-CNF-031` (the Continue git refuses over unstaged changes, `UT-CNF-050` and `IT-CNF-050`, is REQ-CNF-050's)

> **REQ-CNF-032 (MUST)** — A "Resolve conflicts" button at the top of the commit window
> **Observed:** *"when files are in conflict, the commit
> window shall have a big button at the top with 'resolve conflicts' that will start the merge
> view of the first conflict and upon finish one file with save and stage, go to the next
> conflict."* Today `Resolve Conflicts…` ([REQ-CNF-001](#151-the-conflicts-list)) is a command
> that opens a QuickPick (and only appears in the Command Palette while a conflict exists), and
> a conflicted file's row opens the merge view one file at a time
> ([REQ-CMT-022](#7-commit-tool-window)).
> a full-width first row in the Changes tree, an
> icon and "Resolve Conflicts — N files", styled as an action (a native tree cannot draw a
> button).
> **Requirement:** While any file of a repository is in conflict, the Changes tree of the
> commit window ([REQ-CMT-002](#71-layout)) MUST carry, as its first row and above every
> section, one full-width row styled as an action, with an icon, the
> operation's wording ([REQ-CNF-030](#154-conflicts-from-operations-other-than-merge)) and the
> count (*Resolve Conflicts — 3 files*) — in each repository that has conflicts when the tree
> shows several. Activating it MUST open the merge view
> ([REQ-CNF-040](#155-the-three-way-merge-view-the-default)) on the first conflicted file in
> the list's order and, in that file, at its first unresolved conflict
> ([REQ-DIF-055](#85-the-three-pane-comparison)). The row is gone when the
> repository has no conflict left.
> **Constraint:** a conflicted file the merge view refuses ([REQ-CNF-002](#151-the-conflicts-list)'s
> add/add and delete/modify, a binary stage, a file edited after git wrote the conflict) is not
> a stop in the walk: the row's walk skips it and, when it was the only one left, the row says
> why and offers that file's own actions (Keep Deleted / Keep Modified, Accept Yours/Theirs).
> **Acceptance:** With three conflicted files, the first row of the Changes tree reads
> *Resolve Conflicts — 3 files* and, activated, opens the first file's merge view with its
> first conflict in view; with none, the row is absent; after the third file is staged the row
> has been replaced as REQ-CNF-033 says.
> **Tests:** `UT-CNF-032` (the row and its wording from the state), `IT-CNF-032`, `E2E-CNF-032`

> **REQ-CNF-033 (MUST)** — After Save and Stage, the next conflict; when none is left, Continue
> **Observed:** *"this button shall change to 'continue
> rebase/merge/whatever action was taken' once the workspace is clean. And then the process
> like rebase/merge/… shall continue."*
> after Save and Stage, the next conflicted file
> opens in the same tab; Cancel ends the walk.
> **Requirement:** When Save and Stage
> ([REQ-CNF-043](#155-the-three-way-merge-view-the-default)) has staged a file, however the merge view was opened
> (from the row of REQ-CNF-032 or from the file's own row), the merge view MUST be replaced by the next conflicted file's,
> opened at its first unresolved conflict, in the same tab; Save (which keeps this file's tab open,
> REQ-CNF-047), Cancel and a file the view refuses end the walk (Cancel keeps its guard, REQ-CNF-017). When no conflicted file is left,
> the first row of the Changes tree MUST become **Continue** — worded for the operation:
> *Continue Rebase*, *Continue Merge*, *Continue Cherry-Pick*, *Continue Revert*, and the
> operation's own word for any other the repository is in
> (REQ-GIT-013's list) — and activating it runs the same
> continuation as `gongjubao.continueOperation` ([REQ-CNF-031](#154-conflicts-from-operations-other-than-merge),
> [REQ-APL-011](#13-applying-changes-merge-rebase-cherry-pick-revert)). If the operation then
> stops on a new conflict (the next commit of a rebase), the row is *Resolve Conflicts* again
> with the new count; when the operation ends, the row is gone. A rebase's continuation is not run
> while a tracked file has unstaged changes (git refuses it then, naming no file): nothing is run and
> the message names the files ([REQ-CNF-050](docs/requirements/field-batches.md#2918-reports-of-2026-10-28-to-2026-10-30)).
> Any other failure of the continuation is shown with git's last line, and the row stays.
> **Acceptance:** In a rebase of three commits that conflict in two files: Resolve Conflicts
> opens file A; Save and Stage opens file B; Save and Stage leaves the row reading *Continue
> Rebase*; activating it applies the commit, and, when the next commit conflicts, the row reads
> *Resolve Conflicts — 1 file* again. A merge ends with the row *Continue Merge*, which creates
> the merge commit and the row
> disappears. Cancel in the second file leaves the first file staged and the row *Resolve
> Conflicts — 1 file*.
> **Note:** Continue also runs from the Command Palette for a merge
> (`merge --continue`) and a revert (`revert --continue`), which it did not before; every
> Continue runs with `GIT_EDITOR=:`, so git never waits on an editor; a rebase planned in the rebase
> editor continues with its plan, and one started elsewhere with a reword or squash left is not
> continued here (the user is told to continue in a terminal).
> the walk goes on after Save and Stage however the merge
> view was opened, not only from the Resolve Conflicts row (built, `cnfnext`, 39f580f5); and when the last
> conflict is staged the operation continues by itself unless something blocks it
> ([REQ-CNF-050](docs/requirements/field-batches.md#2918-reports-of-2026-10-28-to-2026-10-30)), so the *Continue* row
> and the Acceptance's *Continue Rebase* row below are what the user sees when something blocks that.
> **Tests:** `UT-CNF-033` (which row the state gives), `IT-CNF-033`, `E2E-CNF-033`

### 15.5 The three-way merge view, the default

> **REQ-CNF-040 (MUST)** — One tab per conflicted file: your branch left, the merged text, incoming right
> the `CONFLICT` box is drawn in the merge editor's conflict
> colour (orange in the default themes), not red ([REQ-DIF-105](docs/requirements/field-batches.md#2918-reports-of-2026-10-28-to-2026-10-30)).
> **Reference:** the merge of the three-way merge view, read from a screenshot of
> `app.ts` in this project's conflicts test repository (third-party UI: described here, not
> committed). **N7 — rewritten:** this block described a side-by-side three-pane
> view; it now describes a three-column merge, like the diff view but for the merge.
> **Requirement:** A conflicted file MUST open in **one tab of its own** with
> **a toolbar** — *Prev Conflict* and *Next Conflict* at the left, the file name with a "…"
> menu in the middle, *Cancel* and *Save and Stage* (with a dropdown that offers **Save**) at
> the right — and **three text columns, aligned line for line** as the side-by-side diff aligns
> its columns ([REQ-DIF-052](#85-the-three-pane-comparison)): the **owner's branch
> (ours, the local side) on the left** and the **incoming side on the right**, each headed
> **Yours** or **Theirs**, then `<ref> · <short hash>` (the ref named as [REQ-CNF-004](#151-the-conflicts-list)
> says, the operation's wording of [REQ-CNF-030](#154-conflicts-from-operations-other-than-merge)
> between the name and the ref; *Commit `<short hash>` on `<ref>`* until DP3, 2026-10-27,
> DESIGN.md D1 A), and the **merged text** in the middle, headed by a **Base | Merged** toggle.
> Every column has line numbers and syntax colours ([REQ-CNF-044](#155-the-three-way-merge-view-the-default)). **Both side
> columns are read-only:** the local file on the left is not writeable in this view.
> the screenshot's order — ours LEFT, incoming RIGHT.
> This **reverses** the decision of 2026-10-11 (8f75194, incoming left, local right):
> `gongjubao.merge.incomingSide` stays as the swap, and its default is now **`right`**
> (incoming on the right).
> there is **one merge view**: the old three-way merge
> view is removed (there never was a `merge.viewer` setting to retire), and the settings
> table and `package.json` change with the code.
> **Requirement:** The merged text MUST open **already merged**: a change made on one side
> only is taken automatically, and each real conflict is drawn as **one large red `CONFLICT`
> box**, in place of git's `<<<<<<<` markers, which are never shown and never written. The box
> is coloured from the theme's merge-conflict colours, through `--vscode-*` properties
> ([REQ-ARC-032](#3-platform-constraints-and-architecture); a contributed colour only where none
> fits, [REQ-A11Y-010](#211-accessibility)). Outside conflicts the merged column is an editor
> ([REQ-CNF-041](#155-the-three-way-merge-view-the-default)).
> **Constraint:** the file's own conflict style (`merge`, `diff3`, `zdiff3`) does not change
> what the tab shows; the sides and the base are read from the index stages, not parsed from
> markers. The merge view MUST NOT open a file that goes through a filter or an encoding between git and the disk. The
> message MUST name the other ways: Accept Yours, Accept Theirs, or an external merge tool.
> **Acceptance:** A conflicted `app.ts` with two conflicts and two one-sided changes opens as
> one tab with the toolbar above and three aligned columns, your branch on the left
> and incoming on the right, each headed with its commit and ref; the one-sided changes are
> already in the merged column, and each conflict is one red `CONFLICT` box there. No
> `<<<<<<<` line is displayed. Typing in either side column is refused. The toggle's *Base*
> shows the merge base in the middle column, read-only, and *Merged* brings the merged text
> back. With `gongjubao.merge.incomingSide` set to `left` the sides swap. A conflicted file with a `filter` attribute does not open,
> and the message names the three other ways (IT-CNF-017 in `tests/integration/default/file-conversion.test.ts`).
> **Tests:** `UT-CNF-040`, `IT-CNF-040`, `E2E-CNF-040`, `IT-CNF-017`

> **REQ-CNF-041 (MUST)** — A conflict is resolved when both sides are decided: take or deny, each side
> a side's blocks are tinted by kind (added green, changed
> blue), not in the side's colour, and a conflict is outlined in the merge editor's conflict colour, not red
> ([REQ-DIF-105](docs/requirements/field-batches.md#2918-reports-of-2026-10-28-to-2026-10-30)).
> **N7 — amended:** the editor rule stands outside conflicts; the arrows are the
> reference view's gutter arrows, and each side of a conflict also has a deny control.
> **Requirement:** Each side's changed blocks MUST be **tinted** in that side's colour, with
> **word highlights inside** a changed line, and MUST carry in the gutter an **arrow pointing
> into the merged column** (▶ on the left side, ◀ on the right): a click **takes** that side's
> block into the merged text. A conflict MUST be outlined in red across all three columns, and
> each of its two sides MUST also carry a **deny** control that discards that side's block.
> *"taking one side doesn't
> fix it yet. taking both does. taking one and denying the other does. denying both does."*
> ("does fix it yet" in the report reads "doesn't", which the rest of the sentence
> requires.) So **a conflict is resolved only when BOTH sides are decided**: take and take
> (both, in the order taken), take and deny, or deny and deny (the conflict becomes empty). One
> side decided leaves the `CONFLICT` box in place with that side's decision shown in it.
> *"Manually editing in the conflict area should not be
> possible"*: the `CONFLICT` box is **not editable until it is resolved**; outside conflicts the
> merged column is a text editor ([REQ-DIF-072](#86-the-side-by-side-diff-the-default-viewer)'s
> component), the blocks are re-computed against each side as it is edited, an arrow used after
> a hand edit applies where the block now sits, and undo covers typing, takes and denies alike
> (the decision of 2026-10-08, kept outside conflicts).
> **Acceptance:** Taking one side of a conflict leaves the `CONFLICT` box with that side's
> text shown and the count unchanged; taking the other as well resolves it, the text in the
> order taken, and the count falls by one. Taking one side and denying the other resolves it
> with that side's text; denying both resolves it to nothing. Typing into an unresolved
> `CONFLICT` box is refused; typing elsewhere in the merged column edits it and recomputes the
> blocks. A conflict is outlined in red in all three columns; a one-sided change is tinted in
> its side's colour with the changed words highlighted. Undo restores a taken or denied side.
> **Tests:** `UT-CNF-041`, `E2E-CNF-041` (take and deny happen only in the page, which tier 2 cannot see, so there is no IT-CNF-041)

> **REQ-CNF-042 (MUST)** — Navigation, keys and the fast actions
> **N7 — rewritten:** carries over the keys and fast buttons of the earlier merge view
> where they fit the new toolbar; *Accept current state* is now *Save*.
> **Requirement:** *Prev Conflict* and *Next Conflict* MUST go to the previous and next
> unresolved conflict ([REQ-CNF-016](#152-the-merge-views-counts-actions-and-exit-guards)), by the toolbar buttons and by `Alt+Up` /
> `Alt+Down`; the tooltips name the keys that work
> ([REQ-DIF-055](#85-the-three-pane-comparison)). For the conflict under the caret
> three keys MUST act, active while the merge tab has focus: **take left** `Alt+Left`,
> **take right** `Alt+Right` and **take both** `Alt+B` (left first, whatever
> `gongjubao.merge.incomingSide` is: the key follows the column, not the role). **Deny** has **no key**: it is a mouse and menu action, because a key for it would
> collide with the scheme already in use. The toolbar's "…" menu MUST offer **Accept All
> Yours**, **Accept All Theirs** (*Accept All Left* / *Accept All Right*, named by
> role) and **Resolve Automatically**. Every title, tooltip, menu entry
> and button that names a side MUST name it by its role, *Yours* or *Theirs* (*Accept Yours*,
> *Deny Theirs*, *Accept All Yours*), wherever `gongjubao.merge.incomingSide` puts it; the
> position is the arrow's direction and the key in its tooltip (DP3, 2026-10-27, DESIGN.md D1 A,
> which replaced *Accept left (local)*, *Accept right (incoming)*). Every
> action MUST carry an icon as well as its text.
> **Acceptance:** With three conflicts, the three caret keys take the sides of the conflict
> under the caret as named; *Accept All Yours* and *Accept All Theirs* resolve every conflict
> from that side; Next and Previous skip resolved conflicts and say when they wrapped. Each
> tooltip names a key that does what it says, and the deny controls are on the blocks and in
> the menu only.
> **Icons:** every button and menu entry
> carries the glyph below, drawn in `src/webview/icons.ts` by the names in the second column.
>
> | Button | Glyph name |
> |---|---|
> | Prev Conflict / Next Conflict | `up` / `down` |
> | Accept Yours / Accept Theirs (on a block; the glyph by the column) | `left` / `right` |
> | Accept both (*Accept Both (Yours first)*; *Take left and right* before D1 A) | `both` |
> | Accept All Yours / Accept All Theirs ("…" menu; the glyph by the column) | `all-left` / `all-right` (double arrows) |
> | Resolve Automatically ("…" menu) | `auto` |
> | Accept current state (✓; here it is Save, below), and the *Merged* toggle | `check` |
> | Save, Save and Stage | `save` (a disk) |
>
> `Alt+Left` / `Alt+Right` (take left / right) and `Alt+B`
> (take both) are kept; **`Ctrl+J` / `Ctrl+K` as previous / next conflict are dropped**
> (`Alt+Up` / `Alt+Down` stay), which also frees `Ctrl+K` from beginning a chord in the merge
> view and `Ctrl+J` from shadowing Toggle Panel there; the fast buttons are: *Accept All Left* / *Accept All Right* in the "…" menu and *Accept current state*
> is **Save** in the dropdown; the merge side order is yours on the left, incoming on the right
> (`gongjubao.merge.incomingSide`, default `right`).
> **Tests:** `UT-CNF-042`, `IT-CNF-042`, `E2E-CNF-042`

> **REQ-CNF-043 (MUST)** — Save and Stage, Save and Cancel
> **N7 — rewritten:** the exit rules of REQ-CNF-017 and REQ-CNF-018 in the
> reference view's terms.
> Reported: *"when I save, while
> merging, or at the end of merging, not with the button but with ctrl+s, I can't finish the merge anymore with the
> button because \"something changed\". I expect this to work like the button. if all is resolved and I save, the merge
> window goes away."* So **Ctrl+S** (Cmd+S on macOS) in the merge view, wherever the focus is in it, MUST do what its
> buttons do: with no `CONFLICT` box left, Save and Stage (the view closes or walks on, REQ-CNF-033); with any left,
> Save (REQ-CNF-047), after which Save and Stage still works. It is the view's own write, so it is never refused as a
> change made by another program; VS Code MUST NOT also run its own Save on the file behind the view. A change another
> program makes to the file is still refused, by the key as by the buttons. The second key of a chord (Ctrl+K Ctrl+S)
> stays VS Code's (REQ-CNF-042). A save VS Code makes of the file under merge in this window (its text tab, Save All,
> auto-save, a save participant) is not another program's change either, and it MUST NOT stage or continue anything:
> staging and Continue stay with Save and Stage and its key. Text equal to the merged column becomes the view's
> baseline. Other text, with no decision unsaved in the view, MUST reopen the view from the file (REQ-CNF-047's resume,
> or its question), showing the saved text, not the index stages. Other text while the view holds unsaved decisions
> MUST keep them and ask, the keeping choice first (*Keep Merge View Decisions*, *Reload from File*); the view's next Save is not refused for that
> save. Save and Stage
> (button or key) MUST NOT stage a text with a conflict marker line as git reads one (`<`, `|`, `=` or `>` repeated
> exactly the file's `conflict-marker-size`, 7 unless set, then whitespace or the line's end) beyond the copies the
> merge can bring (the base's count plus what each side added: a Markdown underline): it asks as for markers left,
> naming the lines, and offers *Stage Anyway* for a line that is the user's own. REQ-CNF-047's resume MUST NOT resume a
> file with such a line outside its marker blocks (a block whose `<<<<<<<` was deleted): it asks instead. Whether the
> view holds unsaved work when VS Code saves is the page's to say, a single side decided included.
> **Requirement:** **Save and Stage** MUST write the merged text to the file and run `git add`
> on it, and MUST be refused, with a message saying how many `CONFLICT` boxes are left, while
> any is left: it never writes git markers. The dropdown beside it MUST offer **Save**, which
> writes the merged text as it stands (a `CONFLICT` box left unresolved is written as git's
> markers, [REQ-CNF-047](#155-the-three-way-merge-view-the-default); the file stays unmerged and is not staged: what *Accept current state*
> was), and the tab stays open (REQ-CNF-047). **Cancel** MUST leave the file as it was, asking first when the
> merged text was edited since the view opened or since the last Save. The file leaves the conflicts list only when `git add` has cleared its unmerged
> entry ([REQ-CNF-018](#152-the-merge-views-counts-actions-and-exit-guards)), and a workspace that is not trusted refuses to write.
> Text and decisions that are not saved MUST NOT be lost without the question of **Cancel** (*Exit*):
> - When the user closes the tab and does not press *Exit*, the view MUST open again with the text, the decisions and the open
>   conflicts as they were.
> - When another file is opened in the view, the question MUST come first. When the view refuses that file, the view
>   MUST stay as it is.
> - When the same file is opened again, the view MUST only come to the front.
> - When the user changes the merged text while Save and Stage runs, the view MUST stay open with the change. When the
>   change comes before git stages the file, the file MUST be saved and MUST NOT be staged.
> - When the user closes the view or opens another file in it while a save runs, the save MUST NOT write, stage or close
>   the other file. A file that is saved but not staged for this reason MUST be named in a message.
>
> The question MUST come one time for each of these actions.
> When the user closes a comparison with edits that are not saved, a question MUST ask first. Without the answer *Discard Edits*,
> the comparison MUST open again with the typed text.
> When a comparison is closed while a save runs or while its question is open, and the user keeps the unsaved text of the
> other comparison in the tab, the text of the closed comparison MUST go into a new text editor that is not saved. A message
> MUST name the file (IT-NTF-025, "text of a closed comparison does not replace the unsaved edits of the file that is shown then").
> **Acceptance:** With one conflict left, Save and Stage is refused and says "1 conflict
> left"; Save writes the file and `git status` still lists it as unmerged. With none left,
> Save and Stage writes and stages it, and it leaves the list. Cancel after an edit asks, and
> leaves the file as it was; Cancel right after a Save asks nothing, and after an edit that follows the Save asks.
> Draft: with one conflict left, Ctrl+S writes it as markers and leaves it unmerged, and Save and Stage after
> the last decision finishes the merge; with none left, Ctrl+S stages the file, closes the view and the merge
> continues; a file another program rewrote after the view opened is neither written nor staged by Ctrl+S or Save and
> Stage. A line added in the file's text tab and saved there (Ctrl+S or Save All) appears in the view with both
> conflicts open, nothing staged, and Save and Stage then finishes the merge with it; the same save while the view holds
> a decision keeps the decision and asks, and the view's Save afterwards writes; a half-edited block or a file with
> `conflict-marker-size=10`, saved in the tab, stages nothing. A `>>>>>>>` line typed into the merged text is not staged
> by Save and Stage, and the question names its line. With `files.autoSave` `onFocusChange`, a take followed by the focus
> change that saves the dirty text tab keeps the take and asks. A tab that is closed with typed text, and then **Cancel** in the
> question, shows the typed text again.
> **Tests:** `UT-CNF-043`, `IT-CNF-043`, `E2E-CNF-043`, `IT-NTF-025`, `E2E-NTF-025`

> **REQ-CNF-044 (SHOULD)** — Syntax colouring as in the editor
> **N7 — amended:** the columns are named as in REQ-CNF-040.
> **Requirement:** The merge tab's three columns — the two sides and the merged text, and the
> base when the toggle shows it — SHOULD be syntax-coloured with the grammar VS Code uses for
> the file and the active colour theme's token colours, both read from the installed
> extensions, not bundled, by the same mechanism as REQ-DIF-058 (including its remote-session
> ceiling). A file with no grammar stays plain. The colours follow a theme switch while the tab
> is open, and the conflict outline and tints of REQ-CNF-041 stay visible over them.
> **Acceptance:** A conflicted `.ts` file's columns show the theme's keyword colour; switching
> the theme recolours an open tab.
> **Tests:** `IT-CNF-044`, `E2E-CNF-044`

> **REQ-CNF-047 (SHOULD)** — Save in sight while conflicts remain, and the merge view resumes from that save
> a visible **Save** next to Save and Stage while conflicts
> remain, and reopening the merge view resumes from the saved file: boxes already resolved stay resolved, open ones
> are still open. Amends REQ-CNF-043, whose Save wrote an open conflict's base text, so the file kept no trace of
> it and reopening started over from git's versions (*was edited after git wrote the conflict*).
> **Requirement:** While any `CONFLICT` box is left, the merge view's toolbar MUST show **Save** as its own button
> before Save and Stage, hidden once none is left (the dropdown's Save stays). Save MUST write each open conflict
> as git writes one — `<<<<<<<` and the Yours heading, the Yours lines, under `merge.conflictStyle` `diff3` or
> `zdiff3` also `|||||||` and the base lines, `=======`, the Theirs lines, `>>>>>>>` and the Theirs heading — in
> place of the base text its box covers, and everything else as the merged text stands; the file stays unmerged.
> Save MUST keep the tab open, as Save does in a VS Code editor: a second Save writes
> over the first, and Cancel asks only about edits made after the last Save.
> The partial state lives in the file alone, nothing beside it. Opening the merge view on a file whose text is
> not the conflict git wrote MUST resume from the file when each of its marker blocks has, in order, the same
> Yours and Theirs lines as one of the conflicts the view finds in the index stages: that conflict opens as an
> open box over its base text, the text between and around the blocks is the merged text as the file has it, and
> a conflict with no block is resolved. Any other such file — no marker block (resolved by hand, or saved before
> this requirement), a block edited inside its markers, index stages changed since — MUST ask as before
> (*Use the Merge View*, *Open the File*).
> **Acceptance:** two conflicts, the first taken from Theirs, Save: the file has the first resolved and the second
> between markers, `git status` still lists it unmerged; reopening asks nothing and shows *1 conflict left* with
> the first as taken; a file without markers that differs from git's still asks. Two Saves in a row both write,
> the tab open after each.
> **Tests:** `UT-CNF-047`, `IT-CNF-047`, `E2E-CNF-047`

## 16. Stash and patches

The reference implementation draws a firm line: **stashes are Git's**, applicable from anywhere; **shelves are
the IDE's**, patch files applicable only through the IDE. Shelving can take a subset of
changes; stashing takes everything.

Only the stash side is in scope. The one genuine capability the shelf adds — saving a
*subset* of changes — is covered by patches ([patches](#162-patches)), which produce a file
`git apply` understands rather than a store only this extension can read.

### 16.1 Stash

> **REQ-SHV-001 (MUST)** — Stash changes
> **Reference implementation:** `Git.Stash` — `Stash Changes…`; verified dialog `Stash` with `&Message:`,
> `Keep &index` (*"If this checkbox is selected, all changes already added to the index are
> left intact"*), button `Create Stash`.
> **Requirement:** A command MUST create a stash with an optional message and a keep-index
> option. It MUST also offer to include untracked files, off by default as in `git stash`;
> when chosen they MUST leave the working tree and come back on pop.
> Untracked files were always stashed, which this requirement never
> said, and under the literal pathspecs every git process runs with they were stashed *and*
> left on disk, so the pop failed. The user chose a second checkbox beside Keep
> index; `git stash push` runs with pathspec magic (`pathspecEnvFor`).
> **Acceptance:** Stashing with the message "wip" and Keep index on: `git stash list` shows
> "wip" and the staged changes are still in the index. With the untracked box ticked, an
> untracked file leaves the working tree and returns on pop; unticked, it stays on disk and
> is not in the stash.
> **Tests:** `IT-SHV-001`, `IT-SHV-025`, `UT-GIT-022`, `UT-SHV-001`

> **REQ-SHV-002 (SHOULD)** — Stash silently
> **Reference implementation:** `Git.Stash.Silently` — `Stash Silently` (verified).
> **Requirement:** A command SHOULD stash without a prompt, using an auto-generated message.
> **Tests:** `IT-SHV-002`, `UT-SHV-002`

> **REQ-SHV-003 (MUST)** — Stash view
> **Reference implementation:** `Git.Show.Stash` — `Show Git Stash`; tab `Stash`, root node `Stashes`;
> operations `&Pop`, `&Apply`, `&Unstash…`, `&Drop`, `&Clear` (all verified).
> **Requirement:** A view MUST list stashes with message, branch and date, and offer Pop,
> Apply, Unstash As, Drop and Clear, with a diff preview of the stash contents.
> **Acceptance:** With three stashes, the view lists each with message, branch and date.
> Pop, Apply, Unstash As, Drop and Clear act on the selected stash, and selecting one shows
> a diff of its contents.
> **Tests:** (planned) `IT-SHV-003`, `UT-SHV-003`

> **REQ-SHV-004 (MUST)** — Unstash dialog
> **Reference implementation (verified):** title `Unstash Changes`, fields `&Stashes:`, `As new &branch:`
> (*"If non-empty name is entered, the stash is checked out as a new branch"*),
> `&Pop stash` (*"If selected the stash is dropped after it is applied"*),
> `Reinstate &index` (*"Attempt to reinstate index as well as working tree changes"*);
> buttons `Apply Stash`, `Pop Stash`, `Branch`, `&View`, `&Drop`, `&Clear`; and
> `Unstash Changes in {0}` for a specific root.
> **Requirement:** Unstash MUST offer all of the above, including creating a branch from the
> stash and reinstating the index.
> `View` is two entries,
> **Show Diff** (the stash's own change, against the commit it was made on) and **Compare with Local** (the stash
> against the working tree); see REQ-SHV-007.
> **Acceptance:** Each control maps to the documented git behaviour.
> **Tests:** `UT-SHV-004`, `IT-SHV-004`

> **REQ-SHV-005 (MUST)** — Destructive stash operations confirm
> **Reference implementation (verified):** `Remove All Stashes?` / *"Remove all stashes? This cannot be
> undone."*; `Remove Stash {0}?` / *"Do you want to remove {0}? \"{1}\""*.
> **Requirement:** Drop MUST confirm naming the stash and its message. Clear MUST confirm
> and state that it cannot be undone.
> **Wording:** the confirmations use the actions' own
> labels, *Drop Stash {0}?* (detail *"{1}". Its changes are kept nowhere else.*, button *Drop Stash*)
> and *Clear All Stashes?* (detail *{count} stashes. This cannot be undone.*, button *Clear All
> Stashes*); the reference implementation's *Remove* stays on the line above as provenance.
> **Acceptance:** Drop asks, naming the stash and its message; Clear asks and says it cannot
> be undone. Declining either leaves `git stash list` unchanged. REQ-NTF-021 says where they ask.
> **Tests:** (planned) `IT-SHV-005`, (planned) `IT-SHV-006`, `UT-SHV-005`, `IT-NTF-022`, `E2E-NTF-022`

> **REQ-SHV-006 (MUST)** — Unstash conflicts are recoverable
> **Requirement:** If applying a stash conflicts, the stash MUST NOT be dropped, even when
> Pop was requested. The notification MUST say the stash was kept.
> If git refuses to apply a stash, the notification MUST give git's reason, MUST say that the
> stash was kept, and MUST NOT say that there is a conflict.
> **Acceptance:** A conflicting pop leaves the entry in `git stash list`.
> **Tests:** `IT-SHV-026`, (planned) `UT-SHV-006`

> **REQ-SHV-007 (SHOULD)** — Stash diff base
> **Reference implementation (verified):** `When "Show Diff" is called, compare stashed changes:` with
> `With the local version of a file` and `With the parent commit`.
> no setting. The stash's
> menu SHOULD offer both comparisons as entries: **Show Diff** compares the stash with its parent commit
> (`git diff <stash>^ <stash>`), **Compare with Local** with the working tree (`git diff <stash>`). The
> `stash.diffBase` setting is dropped.
> **Acceptance:** with a file committed as *parent*, stashed as *stashed* and edited to *local*, Show Diff shows
> *parent* → *stashed* and Compare with Local *stashed* → *local*.
> **Tests:** `UT-SHV-007`, `IT-SHV-007`

> **REQ-SHV-008 (MUST)** — Apply Stash in the Log — **withdrawn**
> **What it said:** The menu of a stash entry in the Log MUST have **Apply Stash**.
> **Why withdrawn:** 2026-12-20, before a release had it. The Stashes tab does it (REQ-SHV-009), and the Log does not show
> stash entries (REQ-LOG-141).

> **REQ-SHV-009 (MUST)** — The Changes view has a Stashes tab
> **Requirement:** The Changes view MUST have two tabs, **Changes** and **Stashes**. The Stashes tab MUST show the number
> of stashes, and list each stash with its message, branch and age, for each repository. A stash MUST open to its files,
> with staged and unversioned files marked.
> **Acceptance:** two stashes, the newer with a staged, a changed, a deleted, a renamed and an unversioned file: the tab
> says 2 and lists both, the newer first. Opened, the newer lists the five files with their status letters, the staged
> ones marked *staged* and the unversioned one *unversioned*. git reads the files of a stash only when it is opened. With
> more than one repository open, each repository with stashes is a root. The title bar icons and the keys are those of
> the open tab.
> **Tests:** `UT-SHV-009`, `IT-SHV-009`, `IT-SHV-012`, `E2E-SHV-009`

> **REQ-SHV-010 (MUST)** — A stashed file is compared with the local file
> **Requirement:** A click on a file of a stash MUST open a comparison of the stashed version with the local file, and the
> local side MUST be editable.
> **Acceptance:** the stashed version is at the left and read-only, the local file at the right; the title names the
> stash. An unversioned file comes from the stash too. A file that the stash deletes has an empty left side, and a file
> that does not exist locally an empty right side. A file renamed in the stash is compared with the local file of the old
> name when only that one exists.
> **Tests:** `IT-SHV-010`, `E2E-SHV-009`

> **REQ-SHV-011 (MUST)** — A stash is applied fully or partly
> **Requirement:** A stash row MUST have Apply, Pop and Drop. The user MUST be able to select files of one stash and apply
> only these with **Apply Selected Files**. The extension MUST merge them into local changes and show conflicts as usual.
> It MUST NOT replace a local change without a question. After a partial apply, or an apply that conflicts, the stash
> MUST stay in the list.
> **Acceptance:** one file of five applied: that file has the stashed change, with a local change of another line kept;
> every other file and the index are byte for byte as before; the stash is listed. A local change of the same line is a
> conflict in the Conflicts section, with the local version as *ours*. An unversioned local file conflicts and is not
> replaced. A partly staged file asks first. With an unresolved conflict in a selected file nothing is applied. When git
> stops or fails after it changed files, a message names them.
> **Tests:** `UT-SHV-011`, `IT-SHV-011`, `E2E-SHV-009`

### 16.2 Patches

> **REQ-SHV-020 (MUST)** — Create patch
> **Reference implementation:** `ChangesView.CreatePatch`, `ChangesView.CreatePatchFromChanges`,
> `ChangesView.CreatePatchToClipboard` (verified).
> **Requirement:** Commands MUST create a patch file from local changes, from a selected
> commit, or from an arbitrary selection of files, and MUST offer writing it to a file or to
> the clipboard. Options MUST include base directory and reverse. This is the supported way
> to set a *subset* of work aside, in place of the reference implementation's shelf.
> **Requirement:** From a **commit's menu in the Log and in History**
> the action is named **Save Patch…**, and its tooltip states what it saves and the commands
> that apply it (`git am <file>`, `git apply <file>`). A commit's patch is in
> **`git format-patch` form**, so `git am` keeps the author and the message; from a **file's**
> History it covers **that file only**. The default file name is
> `<short hash>-<subject slug>.patch`, and the success message repeats the apply command with
> a **Copy** action.
> the commit action says *Save Patch…* rather than
> *Create Patch*, and says how the patch is used.
> **Acceptance:** The produced patch applies cleanly with `git apply`. Creating a patch from
> two of five modified files and reverting those two leaves the other three untouched, and
> the patch restores the two. Save Patch… on a commit in the Log writes
> `<short hash>-<subject slug>.patch` in `git format-patch` form; `git am` of it on a clean
> checkout of the parent recreates the commit with the same author and message. From a file's
> History the patch holds that file's change only. The tooltip names both apply commands, and
> the success message repeats the command with a Copy action.
> **Tests:** `UT-SHV-020`, `IT-SHV-020`, `IT-SHV-024`

> **REQ-SHV-021 (MUST)** — Apply patch
> **Reference implementation:** `ChangesView.ApplyPatch`, `ChangesView.ApplyPatchFromClipboard` (verified).
> **Requirement:** Commands MUST apply a patch from a file or the clipboard, showing a
> preview of affected files and allowing per-file base-path correction before applying.
> The preview MUST name each file that git will write, as git names it at the strip level of the apply.
> **Acceptance:** A patch with an extra leading directory can be applied after stripping it.
> **Tests:** `IT-SHV-021`, `IT-SHV-022`, `UT-SHV-021`

> **REQ-SHV-022 (MUST)** — Partial apply is reported, not hidden
> **Reference implementation (verified):** *"Failed to apply patch to file(s)"*, *"Other changes from the
> patch have been applied successfully, would you like to rollback them?"* with a `Rollback`
> action; and *"Abort and Rollback applying patch or Skip this file?"*.
> **Requirement:** When a patch applies partially, the extension MUST list which files
> failed and offer to roll back the successful ones or to skip the failures.
> **Acceptance:** Applying a patch where two files apply and one fails lists the failed file
> by name and offers to roll back the two applied files or skip the failure. Rolling back
> restores the working tree to what it was; skipping keeps the two applied.
> **Tests:** `IT-SHV-023`, `UT-SHV-022`

> **REQ-SHV-023 (MUST)** — Copy Diff, and the scope of a commit's patch *(draft)*
> **Requirement:** a commit's menu MUST offer **Copy Diff** beside
> **Save Patch…** ([REQ-SHV-020](#162-patches)). Copy Diff puts on the clipboard exactly the text
> Save Patch… writes when *Normal* is picked (`git format-patch`), however large, and the status bar
> confirms with "Copied the diff of <short hash> (<n> lines)". In a file's **History** both come
> twice: **Copy Diff for This File** / **Copy Diff for Whole Commit** and **Save Patch for This
> File…** / **Save Patch for Whole Commit…**; the file's items cover the followed file's change
> only, the whole commit's items every file. In the **Log**, which has no single file, the plain
> **Copy Diff** and **Save Patch…** cover the whole commit, on one selected commit.
> **Acceptance:** On a commit that changes two files, from one file's History, Copy Diff for This
> File leaves on the clipboard what `git format-patch -1 --stdout --binary <hash> -- <file>` prints
> and Copy Diff for Whole Commit what it prints without the path; the two Save Patch items write
> the same texts. From the Log, Copy Diff and Save Patch… give the whole commit's text.
> **Tests:** `UT-SHV-023`, `IT-SHV-027`

## 17. Editor integration

### 17.1 Gutter change markers

> **REQ-EDT-001 (MUST)** — Change markers
> **Reference implementation (verified):** `settings.highlight.modified.lines.in.gutter` = `Highlight
> modified lines in gutter`.
> **Requirement:** The editor gutter MUST mark added, modified and deleted line ranges
> relative to the index (or HEAD when the staging area is disabled), via
> `QuickDiffProvider` so the platform renders them natively.
> Where VS Code's built-in Git already draws the markers, the extension registers no provider
> of its own: a `SourceControl` is the only stable door to `QuickDiffProvider` and is listed
> in Source Control, so it exists **only while `git.enabled` is false**, and then it is
> labelled *GongJuBao gutter markers*. Two consequences are known limits.
> First, if the built-in Git extension is disabled while `git.enabled` stays on, the gutter
> has no markers from this extension: the setting is the only signal, since asking whether
> `vscode.git` is installed is what [REQ-ARC-003](#3-platform-constraints-and-architecture) forbids.
> Second, with the built-in Git on, the inline change widget shows the built-in Git's
> *Stage* and *Revert*, so [REQ-EDT-006](#171-gutter-change-markers)'s and REQ-EDT-007's
> rollback of a staged change is not offered there (it stays in the Git submenu, the line
> numbers' menu and the Command Palette).
> option (a) of accepted, with these two limits.
> **Acceptance:** Editing a line produces a modified marker; deleting one produces a
> deletion marker. With the built-in Git on, Source Control lists no GongJuBao repository;
> with `git.enabled` off the extension's provider is active, its original resource is the
> index revision, and it steps back when Git is re-enabled.
> **Tests:** `IT-EDT-001`

> **REQ-EDT-002 (MUST)** — Change popup
> **Reference implementation (documented):** clicking a marker opens a popup with Rollback, Show Diff, Copy
> old text and commit affordances.
> **Requirement:** Interacting with a change marker MUST offer, at minimum: Rollback This
> Change, Show Diff for This Change, Copy Previous Content, and Stage This Change.
> **Acceptance:** All four actions are reachable and act on that hunk only.
> **Tests:** (planned) `IT-EDT-002`, (planned) `E2E-EDT-002`, `UT-EDT-002`

> **REQ-EDT-003 (MUST)** — Change navigation
> **Reference implementation (verified):** `VcsShowNextChangeMarker` = `Ctrl+Alt+Shift+Down`,
> `VcsShowPrevChangeMarker` = `Ctrl+Alt+Shift+Up`.
> **Requirement:** Commands MUST move the caret to the next and previous changed hunk in the
> active editor.
> **Acceptance:** With three changed hunks in a file, the next and previous commands move
> the caret between them, in order.
> **Tests:** `IT-EDT-003`, `UT-EDT-003`

> **REQ-EDT-004 (MUST)** — Rollback changed lines
> **Reference implementation (verified):** `Vcs.RollbackChangedLines` bound to `Ctrl+Alt+Z`.
> **Requirement:** A command MUST revert only the hunks intersecting the current selection,
> leaving the rest of the file untouched.
> **Acceptance:** Selecting lines inside one of three hunks and invoking it reverts that
> hunk only.
> **Tests:** `UT-EDT-004`, (planned) `IT-EDT-004`

> **REQ-EDT-005 (SHOULD)** — Staged marker distinction
> **Reference implementation (documented):** staged changes render as a *hollow* gutter marker.
> **Requirement:** Staged and unstaged changes SHOULD be visually
> distinguishable in the gutter.
> **Tests:** (planned) `E2E-EDT-005`

> **REQ-EDT-006 (MUST)** — The change actions reach a staged change
> **Observed (v0.1.0):** **Rollback This Change** did nothing on a change that had already
> been staged. The actions read `git diff`, which reports the working tree against the
> index and so cannot see a hunk that is only in the index.
> **Requirement:** The change actions of [REQ-EDT-002](#171-gutter-change-markers) MUST
> operate on a hunk that is staged as well as one that is not. Rolling back a staged hunk
> MUST both remove it from the index and revert it in the working tree, as one act, and MUST
> say that it is doing both before it does.
> **Acceptance:** Stage a change, put the caret in it, roll it back: `git diff` and
> `git diff --cached` are both empty for that hunk, and no other hunk moved.
> **Tests:** (planned) `UT-EDT-006`, `IT-EDT-006`

> **REQ-EDT-007 (SHOULD)** — Inline change widget, and keys for the change actions
> **Reference implementation (documented):** clicking a gutter marker opens a small toolbar over the change
> carrying rollback, diff, copy and staging affordances.
> **Observed (v0.1.0):** the four actions exist only as context-menu entries, and none of
> them is bound to a key. Reaching a hunk action takes two clicks through a submenu.
> **Requirement:** Clicking a change marker SHOULD open the platform's inline change widget
> carrying, at minimum, stage, rollback and next/previous change — contributed through
> `scm/change/title` per [REQ-CMD-013](#181-command-surface) — and the stage and rollback
> actions SHOULD each carry a keybinding, following the reference implementation's `Ctrl+Alt+Z` for rollback
> where that is free.
> **Acceptance:** Clicking a marker shows the widget; its stage button stages that hunk and
> no other; the keybindings do the same without the mouse.
> **Tests:** `IT-EDT-007`, (planned) `E2E-EDT-007`, `UT-EDT-007`

### 17.2 Status bar

> **REQ-EDT-010 (MUST)** — Branch widget
> **Requirement:** A status-bar item MUST show the current branch of the active file's
> repository, or of the single repository, and MUST open the branches popup on click. In
> detached HEAD it MUST show the short hash and a detached indicator.
> **Acceptance:** Checking out a tag changes the widget to a detached-HEAD presentation.
> **Tests:** (planned) `IT-EDT-010`, (planned) `E2E-EDT-010`, `UT-EDT-010`

> **REQ-EDT-011 (SHOULD)** — Incoming/outgoing indicator
> **Requirement:** The widget SHOULD show ahead/behind counts, with a tooltip using the
> verified phrasing pattern — *"{0} incoming commit(s)"*, *"{0} outgoing commit(s)"*,
> *"Last fetch: {0}"* — and SHOULD distinguish unknown from zero.
> **Tests:** `IT-EDT-011`, `UT-EDT-011`

> **REQ-EDT-012 (MUST)** — In-progress operation indicator
> **Requirement:** While a merge, rebase, cherry-pick or revert is in progress, a distinct,
> visually prominent status-bar item MUST appear, opening the continue/abort/skip actions.
> It MUST NOT be possible to miss that the repository is in a special state.
> **Acceptance:** During a paused rebase the indicator is present with a warning colour.
> **Tests:** (planned) `IT-EDT-012`, (planned) `E2E-EDT-012`, `UT-EDT-012`

> **REQ-EDT-013 (SHOULD)** — Background operation indicator
> **Requirement:** Long-running background git operations SHOULD show progress in the status
> bar, and MUST use `ProgressLocation.Notification` where cancellation must be offered,
> because the SCM and Window progress locations carry no cancel affordance.
> progress shows only for work the user started. The automatic
> fetch shows no progress at all, not in the status bar either; a failure is logged in the output channel.
> **Tests:** `IT-EDT-013`

### 17.3 Explorer decorations

> **REQ-EDT-020 (MUST)** — File status in the Explorer
> **Requirement:** Files MUST be decorated in the Explorer with their Git status via a
> `FileDecorationProvider`, using the same badge and colour vocabulary as the commit view
> ([REQ-CMT-011](#7-commit-tool-window)).
> **Acceptance:** A modified file and an untracked file are visually distinct in the
> Explorer.
> **Tests:** (planned) `IT-EDT-020`, `UT-EDT-020`

> **REQ-EDT-021 (SHOULD)** — Propagate to ancestors
> **Reference implementation:** file statuses include *Have changed descendants* and *Have immediate changed
> children*.
> **Requirement:** Directory entries SHOULD carry a propagated indicator when they contain
> changes, using `FileDecoration.propagate`.
> **Tests:** (planned) `IT-EDT-021`, `UT-EDT-021`

> **REQ-EDT-022 (MUST)** — Ignored files
> **Requirement:** Ignored files MUST be decorated distinctly and MUST NOT be decorated as
> untracked.
> **Acceptance:** A file matched by `.gitignore` is shown with the ignored decoration and is
> not shown as untracked.
> **Tests:** (planned) `IT-EDT-022`, `UT-EDT-022`

### 17.4 `.gitignore`

> **REQ-EDT-030 (MUST)** — Add to `.gitignore`
> **Reference implementation:** group `Git.Ignore.File`, plus `Git.OpenExcludeFile`.
> **Requirement:** A context action on an untracked file MUST add a matching pattern to
> `.gitignore`, and a separate action MUST add it to `.git/info/exclude`. The user MUST see
> the exact pattern before it is written.
> **Acceptance:** Both actions write the expected line to the expected file.
> **Tests:** `UT-EDT-030` (pattern derivation), `IT-EDT-030`

> **REQ-EDT-031 (MUST)** — Only for untracked files
> **Requirement:** The action MUST be unavailable for tracked files, with a tooltip
> explaining that ignoring a tracked file has no effect without `git rm --cached`.
> **Acceptance:** Add to `.gitignore` is disabled on a tracked file, with a tooltip saying
> that ignoring a tracked file has no effect without `git rm --cached`; on an untracked file
> it is enabled.
> **Tests:** `IT-EDT-031`, `UT-EDT-031`

> **REQ-EDT-032 (SHOULD)** — The ignore actions belong in the Explorer too
> **Observed (v0.1.0):** the actions were contributed to the editor and to the changes
> tree but not to `explorer/context`, which is where a user who has just seen a new file
> appear goes to ignore it.
> **Requirement:** The Explorer context menu SHOULD carry a Git submenu holding both ignore
> actions, acting on the whole selection. Because an Explorer `when` clause can ask about a
> path but not about its git status, [REQ-EDT-031](#174-gitignore)'s "unavailable
> for tracked files" is satisfied there by refusing at the point of use with the
> `git rm --cached` explanation, rather than by hiding the entry.
> **Acceptance:** Right-clicking an untracked file in the Explorer offers both actions and
> they write the expected line. Right-clicking a tracked one offers them and they refuse,
> naming `git rm --cached`.
> **Tests:** `IT-EDT-032`, `UT-EDT-032`

### 17.5 Editor context menu

> **REQ-EDT-040 (MUST)** — Git submenu on the editor
> **Reference implementation:** group `Git.ContextMenu` (`_Git`), containing the file actions group,
> `Show.Current.Revision`, `ChangesView.Revert`, `ChangesView.RevertFiles`,
> `Git.ResolveConflicts`, `Git.RevertResolved`, and the repository actions group (verified).
> **Requirement:** The editor context menu MUST carry a single Git submenu containing, at
> minimum: Show History, Show History for Selection, Blame (the reference implementation: Annotate with Git Blame; DESIGN.md D10 B), Show Diff,
> Compare with Branch or Tag, Compare with Revision, Rollback, Add to `.gitignore`, and
> Open on Remote.
> **Acceptance:** The submenu exists and every entry is present and correctly enabled.
> **Tests:** `IT-EDT-040`, `E2E-EDT-040`, `UT-EDT-040`

> **REQ-EDT-041 (SHOULD)** — Line-number gutter menu
> **Requirement:** The `editor/lineNumber/context` menu SHOULD offer Show History for
> Selection and Annotate, scoped to the clicked line.
> **Tests:** `IT-EDT-041`, `UT-EDT-041`

### 17.6 Open on remote

> **REQ-EDT-050 (SHOULD)** — Open on remote host
> **Reference implementation:** groups `Git.Hosting.Open.In.Browser.Group` and
> `Git.Hosting.Copy.Link.Group` (verified).
> **Requirement:** Commands SHOULD open, and separately copy a link to, the current file at
> the current revision — optionally at the selected line range — on the remote host. GitHub,
> GitLab, Bitbucket and Azure DevOps URL shapes SHOULD be supported, with a configurable
> template for anything else.
> **Acceptance:** With an `origin` on GitHub, the command produces a
> `.../blob/<sha>/<path>#L10-L20` URL for a selection.
> **Tests:** `UT-EDT-050` (URL construction, one case per host), (planned) `IT-EDT-050`

> **REQ-EDT-051 (MUST)** — Never guess a host
> **Requirement:** Where the remote URL matches no known host and no template is configured,
> the command MUST be disabled with an explanation, and MUST NOT construct a speculative URL.
> **Acceptance:** For a remote on an unknown host with no template configured, Open on
> Remote is disabled with an explanation, and no URL is opened or copied.
> **Tests:** `UT-EDT-051`

> **REQ-EDT-055 (SHOULD)** — Open on Remote on a self-hosted server named by its URL
> **Origin:**.
> **Requirement:** a self-hosted
> server is named in `gongjubao.openOnRemote.hosts`, its URL (with any context path) mapped to
> its forge: `bitbucketServer`, `bitbucketCloud`, `github`, `gitlab`, `azureDevOps` or `gitea`
> (Forgejo too), one link shape each, at the commit. A remote on that hostname, over https or
> ssh, opens there. Bitbucket Server and Data Center link
> `<server>/projects/<KEY>/repos/<slug>/browse/<path>?at=<sha>`, the key upper-case, with
> every editor selection as `#38-45,57-58,66` (one line `#66`); the other forges link the first
> selection in their own fragment.
> **Acceptance:** with `{"https://git.example.com/": "bitbucketServer"}`, a file in
> `https://git.example.com/scm/proj/repo.git` or `ssh://git@git.example.com:7999/proj/repo.git`
> with lines 38–45, 57–58 and 66 selected opens
> `https://git.example.com/projects/PROJ/repos/repo/browse/file.ext?at=<sha>#38-45,57-58,66`.
> **Tests:** `UT-EDT-055`

> **REQ-EDT-056 (SHOULD)** — Open a commit on its remote host
> **Origin:** (part 1).
> **Requirement:** *Open Commit on Remote* and *Copy Commit Link* SHOULD open, and separately
> copy a link to, a commit's page on the remote host, from the Log's and the History's commit
> menus, the blame hover and the blame line-number menu. The remote, the host detection and
> `gongjubao.openOnRemote.hosts` are those of REQ-EDT-050 and REQ-EDT-055; an unknown host uses
> `gongjubao.openOnRemote.commitTemplate` (`{revision}` is the full hash), and with none the
> command says so and builds nothing (REQ-EDT-051). A commit that no ref of that remote contains
> is not opened or copied before a warning that says so and the user's choice to go on.
> **Acceptance:** for a remote `git@github.com:o/r.git` the link is
> `https://github.com/o/r/commit/<sha>`; GitLab `…/-/commit/<sha>`; Bitbucket Cloud
> `…/commits/<sha>`; Azure DevOps and Gitea `…/commit/<sha>`; with
> `{"https://git.example.com/": "bitbucketServer"}`, `https://git.example.com/scm/proj/repo.git`
> links `https://git.example.com/projects/PROJ/repos/repo/commits/<sha>` (a personal
> `~user` repository `…/users/<user>/repos/<slug>/commits/<sha>`).
> **Tests:** `UT-EDT-056`, `UT-LOG-090`, `UT-HIS-005`, `UT-BLM-013`, `UT-EDT-041`

> **REQ-EDT-057 (SHOULD)** — Open the pull request a commit came from
> **Origin:** part 2.
> **Requirement:** *Open Pull Request* on a
> Log commit, a History row, a blamed line and in the Command Palette opens the commit's pull
> request on its host, found in this order:
> 1. **Offline, from git**, in this order: (a) a merge commit's own
>    merge form; (b) the merge form of the merge commit that brought the commit into the remote's default
>    branch (`refs/remotes/<remote>/HEAD`; without it this step is skipped, no branch name is assumed): the
>    oldest commit on that branch's first-parent line that contains the commit, when it is a merge whose
>    first parent is not the commit; (c) only when no merge brought it, the commit's own squash or subject
>    form. So an issue reference `Fix (#99)` in a commit merged by `#20` is `#20`. Only the detected host's
>    forms count: GitHub "Merge pull request #N from …" and the squash "Title (#N)"; Gitea "Merge pull
>    request '…' (#N) from …" and "Title (#N)"; GitLab the last "See merge request <this project>!N" line;
>    Bitbucket Cloud "Merged in … (pull request #N)"; Bitbucket Server "Merge pull request #N in … from …"
>    and "Pull request #N: …"; Azure DevOps "Merged PR N: …". The commit is named by its full object id.
> 2. **The host's API, only when a token is set** for the remote's https origin (scheme, host and
>    port) with *Set Pull Request Token for This Host…*, and only in a trusted workspace: Bitbucket
>    Server and Data Center, GitLab, Gitea. The token is kept in VS Code's secret storage, sent only in
>    the `Authorization` header to that origin, never over http, never after a redirect, never in a
>    URL, a message or a log. The request stops after 10 seconds. The answer is untrusted: only a
>    positive integer number is read, and the page opened is built from it on the repository's own
>    origin. Several pull requests are offered in a quick pick. *Clear Pull Request Token for This
>    Host* removes the token.
> 3. **Nothing found:** a message says so and offers *Open Commit on Remote*.
> **Acceptance:** with `{"https://git.example.com/": "bitbucketServer"}`, a commit merged by
> `Merge pull request #12 in PROJ/repo from feature to master` opens
> `https://git.example.com/projects/PROJ/repos/repo/pull-requests/12`, also for a commit of a branch
> merged into the merged branch, and after a criss-cross merge the first merge that brought it; a commit
> on the default branch's own line, a fast-forward or a commit not merged finds none; a GitHub form in a
> Bitbucket Server repository finds none.
> **Tests:** `UT-EDT-057`

## 18. Commands, menus and keymap

### 18.1 Command surface

> **REQ-CMD-001 (MUST)** — Everything is a command
> **Requirement:** Every user-invocable operation MUST be registered as a VS Code command
> with a stable id under a single namespace, so it is reachable from the Command Palette,
> bindable to a key, and callable from a task or another extension.
> **Acceptance:** A test enumerates every menu contribution and asserts each references a
> registered command.
> **Tests:** `UT-CMD-001`, (planned) `IT-CMD-001`

> **REQ-CMD-002 (MUST)** — Palette hygiene
> **Requirement:** Commands meaningless without context MUST be hidden from the Command
> Palette via a `commandPalette` `when` clause. Commands that appear MUST have a category
> prefix and a title that reads as an action.
> **Acceptance:** With no repository open, no repository-specific command is listed.
> **Tests:** (planned) `IT-CMD-002`, `UT-CMD-002`

> **REQ-CMD-003 (MUST)** — Context keys
> **Requirement:** The extension MUST maintain context keys for at least: repository
> present, repository count, in-progress operation kind, current branch
> protected, selection size in the log, and conflicted files present. Menu visibility MUST
> be driven by these, not by runtime no-ops.
> **Acceptance:** Every `when` clause in `package.json` references a key the extension sets.
> **Tests:** `UT-CMD-003`, (planned) `IT-CMD-003`

### 18.2 Menu structure

The reference implementation's top-level `Git` menu, verified from the action registry
(`Git.MainMenu`), in order:

```
Commit…                          CheckinProject                     Ctrl+K
Commit…  (staging)               Git.Commit.Stage
Push…                            Vcs.Push                           Ctrl+Shift+K
Update Project…                  Vcs.UpdateProject                  Ctrl+T
Pull…                            Git.Pull
Fetch                            Git.Fetch
Unshallow repository             Git.Unshallow
──────
Merge…                           Git.Merge
Merge ▸                          Git.MainMenu.MergeActions  → Abort Merge
Rebase…                          Git.Rebase
Rebase ▸                         Git.MainMenu.RebaseActions → Abort Rebase · Continue Rebase · Skip Commit
Resolve Conflicts…               Git.ResolveConflicts
Revert Resolved                  Git.RevertResolved
──────
Branches…                        Git.Branches                       Ctrl+Shift+`
New Branch…                      Git.CreateNewBranch                Ctrl+Alt+N
New Tag…                         Git.Tag
Reset HEAD…                      Git.Reset
──────
New Worktree…                    Git.CreateNewWorkingTree
Worktrees…                       Git.Show.WorkingTrees
──────
Show VCS Log                     Vcs.Show.Log
Patch ▸                          Patch.MainMenu             → Create Patch · Apply Patch · Apply Patch from Clipboard
Uncommitted Changes ▸            Git.MainMenu.LocalChanges  → Stash Changes… · Unstash Changes… · Rollback · Show Git Stash
                                                            (Shelve Changes / Show Shelf: out of scope)
Current File ▸                   Git.MainMenu.FileActions   → Commit File · Add · Add to .gitignore · Annotate · Show Diff · Compare with Branch or Tag… · Show History · Show History for Selection
──────
Manage Remotes…                  Git.Configure.Remotes
Clone…                           Git.Clone
──────
VCS Operations Popup…            Vcs.QuickListPopupAction           Alt+`
──────
Abort Revert                     Git.Revert.Abort
Continue Cherry-Pick             Git.CherryPick.Continue
Abort Cherry-Pick                Git.CherryPick.Abort
```

> **REQ-CMD-010 (MUST)** — Reproduce the menu grouping
> **Requirement:** The extension MUST contribute a Git submenu whose grouping and ordering
> mirror the structure above, using `contributes.submenus` for the nested groups. Items the
> extension does not implement MUST be omitted, not shown disabled.
> **Acceptance:** The rendered submenu matches the structure for every implemented item.
> **Tests:** (planned) `IT-CMD-010`, `E2E-CMD-010`, `UT-CMD-010`

> **REQ-CMD-011 (MUST)** — Contribute to the right menu ids
> **Requirement:** Contributions MUST target the appropriate ids: `editor/context`,
> `editor/title`, `editor/lineNumber/context`, `explorer/context`, `scm/title`,
> `scm/resourceState/context`, `view/title`, `view/item/context`, and `commandPalette`.
> **Acceptance:** A test asserts every contribution's `when` clause and menu id.
> **Tests:** `UT-CMD-011`

> **REQ-CMD-012 (MUST)** — Right-click menus in webviews are VS Code's own
> menus that can cross the window border where possible, no
> lost functionality, one look. Only VS Code's own menu can draw outside a webview, and a webview can open it only
> on a right-click (`webview/context`), so every right-click menu becomes VS Code's, and a button's drop-down,
> which cannot, stays drawn with the native look ([REQ-CMD-034](#182-menu-structure)).
> **Requirement:** A right-click menu in any of the extension's webviews (Log, File History, the diff and merge
> views, the Commit window) MUST be VS Code's own context menu: `webview/context` contributions read from the
> clicked element's `data-vscode-context`, with the commands' own titles and keys, in groups VS Code separates.
> An item that cannot run in the state the context names MUST be hidden by its `when` clause; one refused at the
> click MUST say why in a message ([REQ-LOG-091](#6-log-tab-and-commit-graph)). The Menu key and `Shift+F10` on a
> focused row MUST open the same menu. Every item of a drawn right-click menu MUST have its native counterpart
> before the drawn one is removed. The page MUST NOT be able to run a menu item by a message of its own: the item
> runs from VS Code's menu, with the context checked as a message would be
> ([REQ-ARC-031](#3-platform-constraints-and-architecture)).
> **Status:** the Log's commit and ref-chip menus (`log160`), the File History row menu, the Log's
> column-header and changed-file menus and the diff view's right-click (*Add Selection to Chat*, `nat160`) are VS
> Code's. The column names' click keeps a drawn drop-down (REQ-CMD-034).
> **Acceptance:** Right-clicking a File History row opens VS Code's menu with every item the drawn one had, in
> separated groups; Shift+F10 on the row opens the same menu.
> **Tests:** `UT-CMD-012`, `E2E-LOG-090`, `UT-HIS-005`, `IT-HIS-005`, `E2E-HIS-032`

> **REQ-CMD-013 (MUST)** — `scm/change/title` joins the permitted menu ids
> **Observed (v0.1.0):** [REQ-CMD-011](#181-command-surface) enumerates the menu ids a
> contribution may target, and the build gate rejects any id outside that list. The inline
> change widget of [REQ-EDT-007](#171-gutter-change-markers) is contributed through
> `scm/change/title`, which the list does not name, so the widget cannot be built without
> this amendment. The list is extended here rather than edited in place, so that the
> original stays readable as what was specified before the extension was ever run.
> **Requirement:** `scm/change/title` MUST be accepted alongside the ids
> [REQ-CMD-011](#181-command-surface) names, and MUST be used only for actions that operate
> on a single change.
> **Acceptance:** The menu-id gate accepts `scm/change/title` and still rejects an id named
> by neither requirement.
> **Tests:** (planned) `UT-CMD-013`

### 18.3 VCS Operations Popup

> **REQ-CMD-020 (SHOULD)** — Operations popup
> **Reference implementation:** `Vcs.QuickListPopupAction` bound to **`` Alt+` ``** (Windows/Linux) and
> **`Ctrl+V`** (macOS) (verified).
> **Requirement:** A single context-sensitive popup SHOULD list the operations relevant to
> the current selection and repository state — commit, rollback, history, annotate, diff,
> branches, update, push — adapting its contents to whether a file is selected, whether the
> tree is dirty, and whether an operation is in progress.
> **Acceptance:** With a clean tree, commit-related entries are absent; with a paused rebase,
> continue/abort/skip appear at the top.
> **Tests:** (planned) `IT-CMD-020`, (planned) `E2E-CMD-020`, `IT-CMD-030`, `UT-CMD-020`

### 18.4 Keymap

> **REQ-CMD-030 (MAY)** — *Withdrawn — the keymap profile is removed*
> **Withdrawn:** the keymap profile is removed. The setting, the bindings it gated, the walkthrough step and the question about
> it go; what a new user is asked on first start moves to the welcome page
> ([REQ-SET-020](#88-gongjubaos-views-everywhere-in-vs-code)). **Level is `MAY` so nothing
> here governs**; the table below is kept as the verified record of the reference implementation's own bindings.
> *Was:* **SHOULD** — Optional keymap profile
> **Requirement:** The extension SHOULD ship a complete set of reference-matching default
> keybindings, gated behind a single setting that is **off** by default, so enabling it does
> not silently break a user's muscle memory for VS Code defaults.
> **Verified reference bindings** (the default keymaps for Windows/Linux and macOS):

| Action | Win/Linux | macOS | Reference action id |
|---|---|---|---|
| Commit | `Ctrl+K` | `⌘K` | `CheckinProject` |
| Commit and Push | `Ctrl+Alt+K` | — | `Git.Commit.And.Push.Executor` |
| Push | `Ctrl+Shift+K` | `⌘⇧K` | `Vcs.Push` |
| Update Project | `Ctrl+T` | `⌘T` | `Vcs.UpdateProject` |
| Branches | `` Ctrl+Shift+` `` | `` ⌘⇧` `` | `Git.Branches` |
| New Branch | `Ctrl+Alt+N` | — | `Git.CreateNewBranch` |
| VCS Operations Popup | `` Alt+` `` | `Ctrl+V` | `Vcs.QuickListPopupAction` |
| Git tool window | `Alt+9` | `⌘9` | `ActivateVersionControlToolWindow` |
| Commit tool window | `Alt+0` | `⌘0` | `ActivateCommitToolWindow` |
| Rollback | `Ctrl+Alt+Z` | — | `ChangesView.Revert` |
| Show Diff | `Ctrl+D` | — | `Diff.ShowDiff` |
| Next / Previous difference | `F7` / `Shift+F7` | — | `NextDiff` / `PreviousDiff` |
| Next / Previous change in editor | `Ctrl+Alt+Shift+Down` / `Up` | same | `VcsShowNextChangeMarker` / `Prev` |
| Toggle amend | `Alt+M` | `Ctrl+Alt+M` | `Vcs.ToggleAmendCommitMode` |
| Commit message history | `Ctrl+M` | `Ctrl+M` | `Vcs.ShowMessageHistory` |
| Commit options | `Ctrl+O` | `Ctrl+O` | `ChangesView.ShowCommitOptions` |
| Reword commit / Rename branch | `F2`, `Shift+F6` | — | `Git.Reword.Commit`, `Git.Rename.Local.Branch` |
| Add unversioned | `Ctrl+Alt+A` | — | `ChangesView.AddUnversioned` |
| Group by directory | `Ctrl+Alt+P` | `Ctrl+P` | `ChangesView.GroupBy.Directory` |
| Show all affected files | `Alt+Shift+A` | `⌘⌃A` | `VcsHistory.ShowAllAffected` |
| Log: focus text filter | `Ctrl+L` | — | `Vcs.Log.FocusTextFilter` |
| Log: go to parent / child | `Right` / `Left` | same | `Vcs.Log.GoToParent` / `GoToChild` |
| Refresh changes | `Ctrl+F5` | — | `ChangesView.Refresh` |

> **Acceptance:** With the setting off, no binding in the table is registered. With it on,
> every row resolves to this extension's command.
> **Tests:** `UT-CMD-030` (manifest assertion), (planned) `E2E-CMD-030`, `IT-CMD-030`

> **REQ-CMD-031 (MUST)** — No unconditional conflicts
> **Requirement:** The extension MUST NOT register a default binding that shadows a VS Code
> default (`Ctrl+K` chord prefix, `Ctrl+D`, `F7`, `Ctrl+T`, `Ctrl+Shift+K`) in a context
> where that default applies. A binding is allowed when its `when` clause limits it to this
> extension's own views (the diff and merge views, the tool windows), or when its key was
> measured free in the context it applies in (an editor key such as `Ctrl+Alt+A`, checked
> against VS Code's live defaults by `IT-CMD-030`). The keymap profile
> that used to lift this rule is removed (REQ-CMD-030).
> **Acceptance:** A test parses `contributes.keybindings` and asserts that no entry takes a
> VS Code default key unless its `when` clause names one of this extension's views or the key
> is on the measured-free list; `IT-CMD-030` checks the live defaults.
> **Tests:** `UT-CMD-031`, `IT-CMD-030`, `E2E-CMD-031`

> **REQ-CMD-032 (MUST)** — An in-webview menu closes when the user looks away
> **Observed (v0.2.0):** right-clicking a file in the log opened the menu; clicking
> anywhere else left it on screen indefinitely. Only `Escape` dismissed it.
> **Requirement:** A menu rendered in a webview's own DOM ([REQ-CMD-012](#182-menu-structure))
> MUST close on a click outside it, on losing focus, and on scrolling the surface beneath
> it — not only on `Escape`. Opening a second menu MUST close the first.
> **Acceptance:** With the menu open, one click elsewhere in the view leaves no menu on
> screen.
> **Tests:** `UT-CMD-032`, (planned) `E2E-CMD-032`

> **REQ-CMD-033 (MUST)** — An in-webview menu is wholly visible
> **Observed (v0.2.0):** the menu is positioned at the pointer inside a sidebar webview
> and is frequently clipped — often only partly visible — because a webview cannot draw
> outside its own frame and the sidebar is narrow.
> **Requirement:** A menu rendered in a webview's own DOM MUST be **wholly visible**. Where
> the pointer position would place any part of it outside the webview's viewport, it MUST be
> repositioned to fit. Where it cannot fit at any position — because the viewport is smaller
> than the menu — it MUST take the viewport's width or height less a 4 px margin at each edge,
> wrapping a long label and scrolling its rows inside, rather than clipping or eliding them; it
> stays the same menu with the same rows.
> the sentence above replaces *"the
> extension MUST present the actions in a form that does fit rather than clipping them: a
> full-width sheet anchored to an edge, with touch-sized targets, is the expected answer"*; the
> owner objected to the sheet's touch style (DESIGN §7.4, *No sheet*). The acceptance's menu is a
> button's drop-down, since the changed-files menu is VS Code's own ([REQ-CMD-012](#182-menu-structure)).
> The title drops *"…, or it is not a popup"*, and the acceptance's *"in rows of the ordinary height"* reads
> *"in rows at least the ordinary 24 px, a long label wrapping"* (the same approval).
> **Rationale:** a popup that runs off the edge of a narrow sidebar is not a smaller menu,
> it is a menu with items the user cannot reach or even see. Clipping is never an acceptable
> degradation for a control that is the only route to an action.
> **Acceptance:** With the view narrowed to 200px, every item of a button's drop-down (the merge
> view's *More Actions*) is visible and reachable, in rows at least the ordinary 24 px, a long label wrapping.
> **Tests:** `UT-CMD-033`, `E2E-CMD-033`

> **REQ-CMD-034 (MUST)** — A button's drop-down looks like VS Code's menu
> a drop-down opened by a button (the caret beside Save,
> Generate and Commit, the merge view's *More Actions*, the diff's copy menu) cannot be VS Code's own, since a
> webview opens that only on a right-click, so it stays drawn ([REQ-CMD-032](#182-menu-structure),
> [REQ-CMD-033](#182-menu-structure)) and takes the native menu's look.
> **Requirement:** A drawn drop-down MUST look like VS Code's context menu: its font, the `menu.*` theme colours,
> compact rows, a separator between groups and an item's key on the right.
> *"Its rows MUST carry no icon and no tooltip: the
> label, and the bound key on the right at reduced contrast, as in VS Code's menu. Its measurements are VS Code's
> (DESIGN §7.4's table): the workbench font at its size, rows at least 24 px inset 4 px with 6 px corners, labels
> padded 2 em, a 1 px border in `menu.border` with an 8 px radius and 4 px padding above and below, 1 px separators
> with 5 px margins, as wide as its longest label. A highlighted row is drawn in `list.hoverBackground` with the
> menu's text colour, one row at a time, whether the pointer or the keys reached it. Its shadow is VS Code's blur
> in the theme's `widget.shadow`, since [REQ-ARC-032](#33-webview-contract) allows no colour literal."*
> **Acceptance:** In the dark, light and a high-contrast theme, the merge view's Save menu and VS Code's own
> context menu have the same row height, font and colours.
> **Tests:** `UT-CMD-034`, `E2E-CMD-034`

## 19. Settings

### 19.1 Contribution rules

> **REQ-SET-001 (MUST)** — Declarative configuration
> **Requirement:** Every setting MUST be declared in `contributes.configuration` with a type,
> a default, a `markdownDescription` stating the consequence, and an explicit `scope`.
> **Acceptance:** A test asserts no setting is read that is not declared, and none is
> declared without a description.
> a number setting
> MUST also declare a `minimum`, and a `maximum` where a cap is meant, so that VS Code's Settings editor flags a value
> out of range.
> **Tests:** `UT-SET-001`, `E2E-SET-001`

> **REQ-SET-002 (MUST)** — Correct scopes
> **Requirement:** Path-like and repository-affecting settings MUST use `resource` or
> `window` scope; the git executable path MUST use `machine` scope so it is never synced or
> committed into a workspace file, and so MUST `scalar.backgroundMaintenance`, which switches the OS
> scheduler (REQ-GIT-060) and must not be taken from a repository's `.vscode/settings.json`.
> **Acceptance:** `git.path`-equivalent is `machine`-scoped.
> a `resource` setting
> MUST be read with the scope of the repository it applies to (its root), so that a value set on a folder of a
> multi-root workspace applies to that folder's repositories; a setting with no per-folder meaning MUST be declared
> `window` instead. `check:manifest` refuses a `resource` setting read without a scope.
> **Tests:** `UT-SET-002`, `IT-SYN-012`

> **REQ-SET-003 (MUST NOT)** — No shared schema references
> **Requirement:** Setting schemas MUST be fully inlined. `$ref` and `definitions` are not
> supported in `contributes.configuration`.
> **Acceptance:** `package.json` contains no `$ref` and no `definitions` under
> `contributes.configuration`.
> **Tests:** `UT-SET-003`

> **REQ-SET-004 (MUST NOT)** — No XML in anything the extension writes
> **Requirement:** Every file the extension creates — the repository registry,
> commit-index metadata, cached state, exported reports — MUST be JSON or YAML. XML
> MUST NOT be produced for any purpose, and no XML serialiser may appear in the runtime
> dependency tree. JSON is the default; YAML is used only where a file is meant to be
> hand-edited and comments carry meaning.
> **Rationale:** the reference implementation persists its VCS root list in a project settings file. The model is worth
> taking; the serialisation is not. This is the general case of *adapt, don't clone*.
> **Acceptance:** A build-time check fails on any `.xml` written into the extension's
> storage paths and on any XML serialiser in `dependencies`.
> **Tests:** `UT-SET-004`, (planned) `IT-SET-004`

### 19.2 The setting catalogue

Modelled on the verified `Settings | Version Control | Git` page. Column
*Reference implementation* gives the verified original label where one exists.

| Setting | Type | Default | Reference implementation |
|---|---|---|---|
| `git.path` *(override)* | string / null | null | `Path to Git executable` |
| `updateMethod` | `merge` \| `rebase` \| `branchDefault` | `branchDefault` | `Update method:` |
| `pullDefault` | `rebaseAutostash` \| `branchDefault` | `rebaseAutostash` | — (REQ-SYN-042) |
| `diff.stageLineLens` | boolean | `true` | — (REQ-DIF-049) |
| `protectedBranches` | string[] | `["main","master","release/*"]` | `Protected branches:` |
| `useSafeForcePush` | boolean | `true` | `Use Safe Force Push` |
| `commitAndPush.pushDialog` | `always` \| `protectedOnly` \| `never` | `always` | `Show Push dialog for Commit and Push`, `Show Push dialog only when committing to protected branches` as one choice |
| `warnAboutCrlf` | boolean | `true` | `Warn if CRLF line separators are about to be committed` |
| `warnAboutDetachedHead` | boolean | `true` | `Warn when committing in detached HEAD or during rebase` |
| `warnAboutLargeFilesMb` | number / null | `50` | `Warn when committing files larger than … MB` |
| `warnAboutBadFileNames` | boolean | `true` | `Warn when committing files with names that might cause issues on other systems` |
| `signOffCommits` | boolean | `false` | `Sign-off commits`: the Sign-off box starts ticked (REQ-CMT-044); the only setting that does |
| `commitMessagePrompt` | string | `""` | — (REQ-CMT-094) |
| `runGitHooks` | boolean | `true` | *(advanced: "Do not run Git commit hooks")* |
| `openGitWithCommit` | boolean | `true` | — (REQ-TW-020) |
| `autoFetch.intervalSeconds` | number | `3600` | `Fetch remote changes automatically`: `0` is off |
| `parallelSyncJobs` | integer | `4` | — (REQ-SYN-013; 1 to 16) |
| `cherryPick.addSuffix` | `protectedBranches` \| `always` \| `never` | `protectedBranches` | `Add the 'cherry-picked from <hash>' suffix …` |
| `confirmDropCommits` | boolean | `true` | `Ask for confirmation to drop commits` |
| `branchOperationsOnAllRoots` | boolean | `false` | `Execute Branch Operations on All Roots` |
| `signatures.allowedSigners` | string | `""` | — (REQ-LOG-137; a path or the allowed-signers lines, added to your own; `machine`) |
| `signatures.gpgKeyFiles` | string[] | `[]` | — (REQ-LOG-137; GPG public key files, for what your keyring cannot check; `machine`) |
| `log.hostVerification` | `off` \| `github` | `off` | *(no equivalent in the reference implementation — see [REQ-LOG-119](docs/requirements/field-batches.md#2910-verification-as-the-host-sees-it))* |
| `log.commitGraph` | `off` \| `ask` \| `on` | `ask` | — |
| `log.indexing.enabled` | boolean | `true` | `Enable indexing for project` |
| `log.indexing.maxCommits` | number | `500000` | — |
| `log.initialPageSize` | number | `1000` | — |
| `log.compactReferences` | boolean | `true` | `Compact References View` |
| `log.showTagNames` | boolean | `true` | `Tag Names` |
| `log.showAgentCheckpoints` | boolean | `false` | — (REQ-LOG-136) |
| `log.collapseLinearBranches` | boolean | `false` | `Collapse Linear Branches` (REQ-LOG-008) |
| `log.compactGraph` | boolean | `true` | `Compact` in the Log toolbar, Log: Toggle Compact Graph (REQ-LOG-134) |
| `preferCommitDate` | boolean | `false` | `Commit Timestamp`, for the Log and Blame |
| `log.hiddenColumns` | array | `[]` | `Columns`; Repository with more than one repository (REQ-LOG-140) |
| `log.dateFormat` | `absolute` \| `relative` | `absolute` | — |
| `log.groupChangedFiles` | `directory` \| `flat` | `directory` | `Group By` |
| `log.issuePattern` | string | `""` | — |
| `log.issueUrl` | string | `""` | — |
| `log.diffPreview.location` | `right` \| `bottom` \| `off` | `right` | `Diff Preview Location` |
| `log.signatureTint` | boolean | `false` | — |
| `diff.ignorePolicy` | `none` \| `trim` \| `whitespace` \| `whitespaceAndEmptyLines` | `none` | `Ignore Changes` |
| `diff.threeWayViewer` | `webview` \| `external` | `webview` | — (REQ-DIF-060) |
| `diff.showBlame` | boolean | `false` | — (REQ-BLM-030) |
| `diff.viewer` | `side-by-side` \| `native` | `side-by-side` | — (REQ-DIF-070) |
| `diff.everywhere` | boolean | `true` | — (REQ-DIF-090) |
| `merge.everywhere` | boolean | `true` | — (REQ-DIF-091) |
| `merge.incomingSide` | `left` \| `right` | `right` | — (REQ-CNF-040) |
| `reviewMode` | `none` \| `some` \| `all` | `none` | — (REQ-RVW-006) |
| `branches.groupByPrefix` | boolean | `true` | — (REQ-BRN-084) |
| `openOnRemote.hosts` | object | `{}` | — (REQ-EDT-055) |
| `openOnRemote.template` | string | `""` | — |
| `openOnRemote.commitTemplate` | string | `""` | — (REQ-EDT-056) |
| `history.rangeWarningThreshold` | number | `1000` | — |
| `externalTools.diff` / `.merge` | object[] | `[]` | *(tool table)* |
| `blame.colorMode` | `order` \| `author` \| `hide` | `author` | `Colors` |
| `blame.presentation` | `column` \| `pane` \| `currentLine` | `column` | *(no equivalent in the reference implementation — see [REQ-BLM-025](docs/requirements/field-batches.md#2981-blame-that-does-not-sit-in-the-text))* |
| `blame.nameFormat` | `full` \| `first` \| `last` \| `initials` \| `email` | `full` | `Names` |
| `blame.ignoreWhitespace` | boolean | `false` | `Ignore Whitespaces` |
| `blame.detectMoves` | `off` \| `withinFile` \| `acrossFiles` | `off` | `Detect Movements Within File`, `Detect Movements Across Files` as one choice |
| `blame.showHash` | boolean | `false` | — |
| `blame.showTime` | boolean | `false` | — |
| `repositories.autoDiscover` | boolean | `true` | *(automatic root detection)* |
| `repositories.exclude` | string[] | `["**/node_modules/**"]` | *(Directory Mappings)* |
| `repositories.maxDepth` | number | `6` | — |
| `repositories.maxDirectories` | number | `200000` | — |
| `changes.layout` | `sections` \| `repositories` | `sections` | *(no equivalent; REQ-CMT-101)* |
| `scalar.backgroundMaintenance` | boolean | `true` | — (REQ-GIT-060) |

A row was **removed** from this table: `telemetry.enabled`, a boolean defaulting to `false`
with `—` in its effect column. It was a switch for a feature that does not exist and was
never going to — see [REQ-TEL-004](#26-telemetry-and-privacy) — and REQ-SET-010 compares the
manifest against this table in both directions, so the row is gone from both rather than
tolerated in one.

> **REQ-SET-010 (MUST)** — Implement the catalogue
> **Requirement:** Every row above MUST be implemented with the stated type, default and
> effect.
> A settings review removed 24 rows, added 3 (`preferCommitDate`, `blame.detectMoves`, `commitAndPush.pushDialog`) and changed 2 (`autoFetch.intervalSeconds`, `blame.presentation`): dropped `blame.enabled`, `diff.highlightingMode`,
> `diff.collapseUnchanged`, `diff.contextLines`, `diff.goToNextFileAfterLastChange`,
> `autoUpdateIfPushRejected`, `fetchTags`, `cherryPick.onEmpty`, `stash.diffBase`, `blame.useIgnoreRevsFile`,
> `externalTools.enabled`, `log.referencesOnLeft`, `history.maxPinnedTabs`, `merge.autoResolveImportConflicts`, and (item 2)
> `log.showRootNames` and `log.longEdges`; merged `autoFetch.enabled` into `autoFetch.intervalSeconds` (`0` is off),
> `log.preferCommitDate` and `blame.useCommitterTime` into `preferCommitDate`, the two movement switches into
> `blame.detectMoves`, `blame.currentLine` into `blame.presentation` (`currentLine`), and `showPushDialogForCommitAndPush`
> with `showPushDialogOnlyForProtected` into `commitAndPush.pushDialog` (decision 5A). A merged setting MUST read
> a user's old keys while the new one is unset (no settings file is rewritten).
> **Acceptance:** A test compares the manifest against this table.
> **Tests:** `UT-SET-010`

> **REQ-SET-011 (MUST)** — Live application
> **Requirement:** Changing a setting MUST take effect without a window reload, except where
> the description explicitly says otherwise.
> **Acceptance:** Toggling `log.showTagNames` updates the open log immediately.
> **Tests:** `IT-SET-011`

> **REQ-SET-012 (MUST)** — Defer to git config
> **Requirement:** Where git itself owns a setting — `user.name`, `user.email`,
> `commit.template`, `commit.gpgsign`, `gpg.format`, `pull.rebase`, `core.autocrlf`,
> `blame.ignoreRevsFile` — the extension MUST read the effective git value and MUST NOT
> shadow it with its own copy.
> **Acceptance:** Changing `commit.gpgsign` externally is reflected without an extension
> setting change.
> **Tests:** `IT-SET-012`, `UT-SET-012`

### 19.3 The repository settings page

Owner request of 2026-10-19: *"Right click on a repo in the list of repositories shall open the settings
for that repository: a page where git config for that repo is shown and can be changed, global and repo
overrides. Also git/scalar options. Full with tooltips and explanations with links to the official git
documentation."* This page is not the extension's own settings (those are `contributes.configuration`,
REQ-SET-001); it shows and edits **git's** configuration (REQ-SET-012 still holds: the extension never
keeps its own copy).

> **REQ-SET-030 (MUST)** — Repository Settings: an editor-area page per repository
> **Requirement:** Right-clicking a repository in the Repositories view MUST offer **Settings**, which opens
> an editor-area page (a webview, [Webview contract](#33-webview-contract)) for that repository, one page per
> repository, reopening focuses the open one. The page lists **every key** `git help --config` lists on the
> installed git, grouped by section (`core`, `user`, `pull`, ...), with a search box that filters by key,
> value and explanation, and a filter for "set here or inherited" versus "all". A key the installed git does
> not list but that is set in any scope MUST be listed too, in its section (REQ-GIT-052). Keys that git lists
> as a pattern (for example `extensions.*`, `remote.<name>.url`, `branch.<name>.remote`) MUST be expanded to
> their existing instances in the config, plus an "Add" row asking for the instance name. Which git version
> added `git help --config` is **to verify**; on a git without it the page uses the keys found in the config
> and says the full list is unavailable.
> **Verified:** `git help --config` lists 1,012 keys, including pattern keys such as
> `extensions.*`.
> **Acceptance:** On git 2.56.0 the page lists the 1,012 keys (counted by a test, within the pattern
> expansion); typing `sparse` shows `core.sparseCheckout`, `core.sparseCheckoutCone` and
> `index.sparse` among others; a repository with `remote.origin.url` and `remote.up.url` shows both instances
> and an Add row; a key `futureSection.futureKey` found in the config appears under `futureSection`.
> **Tests:** (planned) `UT-SET-030`, (planned) `IT-SET-030`, (planned) `E2E-SET-030`

> **REQ-SET-031 (MUST)** — Effective value and where it comes from
> **Requirement:** For each key the page MUST show the **effective value** and the **scope** it comes from
> (`system`, `global`, `local`, `worktree`, `command` for `-c` and `GIT_CONFIG_*` environment), with the file
> and line from `git config --show-origin` (included files are shown as such, with the file that included
> them), and the values in the other scopes it overrides, struck through or listed below. The page reads
> through git (`git config --list -z --show-origin --show-scope`, or the equivalent per scope), never by
> parsing the files itself. Which git version added `--show-scope` is **to verify**; before it, the scope is
> derived from the origin file. An include or `includeIf` the extension cannot resolve is shown as git
> reports it. Values come from the same environment the extension's own git runs use (REQ-GIT-020), so the
> page shows what the extension will see.
> **Acceptance:** In a fixture with `user.name` set in global, local and via an `[include]`d file, the page
> names each with its file and line, marks local as effective, and lists the other two as overridden; a
> `GIT_CONFIG_COUNT` variable in the extension host's environment shows as `command`.
> **Tests:** (planned) `UT-SET-031`, (planned) `IT-SET-031`

> **REQ-SET-032 (MUST)** — Edits collect on the page; Save shows each change and asks once
> **Requirement:** Editing a value MUST change nothing in git until **Save**. Edits collect on the page,
> each marked as changed. Save MUST show every change as **old → new with its scope** (global or this
> repository, or the worktree) and ask **once** for all of them; Cancel there writes nothing. Editable
> scopes are **global** and **local** (this repository); **worktree** too when `extensions.worktreeConfig`
> is on (otherwise the worktree scope is not offered); **system** and **command** are read-only, with the
> reason. Each key can be edited in each editable scope independently ("override here" creates the local
> value; "inherit" removes it). Multi-valued keys (`remote.<n>.fetch`, `url.<base>.insteadOf`,
> `credential.helper`, `include.path`) are lists: add, edit, remove and reorder where order matters, written
> with `git config --replace-all` / `--add` / `--unset` against the exact old value, never by guessing an
> index. **Unset** removes the key from the chosen scope. Every write goes through `git config` with the
> scope flag (`--global`, `--local`, `--worktree`) as a mutating operation (REQ-GIT-024), never by editing
> the file's text, so comments, includes and unknown keys survive; the argv passes the value as one argument
> with no shell.
> edits collect on the page; Save shows each change as old → new with its
> scope and asks once; nothing is written before that.
> **Acceptance:** Editing `user.email` and `pull.rebase` and pressing Save lists both as `old → new` with
> `global` or `this repository`, and nothing in `git config --list` has changed before the confirmation; after
> it, both are written to the stated scopes and a comment line in the file is still there; Cancel at the
> confirmation leaves every config file byte-identical; a multi-valued `remote.origin.fetch` with two entries
> keeps the other when one is edited.
> **Tests:** (planned) `UT-SET-032`, (planned) `IT-SET-032`

> **REQ-SET-033 (MUST)** — A change on disk since the page loaded refuses the save
> **Requirement:** Save MUST compare, for every key it writes, the value in that scope **now** with the
> value the page loaded; if they differ (someone ran `git config`, or edited the file, meanwhile) the save
> MUST refuse that key, write nothing at all in this Save, show the key, the loaded value and the value now,
> and offer to reload the page keeping the user's unsaved edits where their key did not change.
> **Acceptance:** Load the page, run `git config --local user.name Other` in a terminal, change `user.name`
> on the page and Save: nothing is written, the page shows the conflict, and `user.name` is `Other`.
> **Tests:** (planned) `IT-SET-033`

> **REQ-SET-034 (MUST)** — Values are validated by type where git knows it; secrets are masked
> **Requirement:** A value MUST be checked before Save by the type git documents for the key (boolean:
> git's accepted spellings `true/false/yes/no/on/off/1/0` and an empty value as true; integer with the `k`,
> `m`, `g` suffixes; path with `~` and `:(optional)`; a closed set of values offered as a choice; colour;
> expiry date), through `git config --type=<type>` against the candidate where the key's type is known
> (otherwise `git config --get --type` is not used and the value is written as text, never rejected). A
> value git itself accepts is never rejected by the page.
> **Secrets** MUST be masked until revealed by an explicit click, and never written to the Git console, the
> output channels, logs or diagnostics (REQ-GIT-023): `credential.*` (except keys that hold
> only names, such as `credential.helper`, whose value is shown), any key ending `.password`, `.token` or
> `.secret`, `http.<url>.extraHeader`, `http.proxy` and any URL value with user info (`user:secret@host`),
> the secret part only. The Save confirmation masks them too and shows "changed" in place of old → new.
> **Acceptance:** `core.autocrlf` rejects `maybe` and accepts `input`; `core.bigFileThreshold` accepts `512m`;
> a `https://user:pw@host/x` remote url shows `https://user:••••@host/x`, reveals on click, and a run with
> the console open shows `pw` nowhere in it.
> **Tests:** (planned) `UT-SET-034`, (planned) `IT-SET-034`

> **REQ-SET-035 (MUST)** — Read-only in an untrusted workspace
> **Requirement:** In an untrusted workspace (Workspace Trust) the page MUST be read-only: it shows values,
> disables every edit, Save and Add, and says why. A repository's local config can run commands
> (`core.fsmonitor`, `core.sshCommand`, `core.hooksPath`, `credential.helper`, `diff.*.textconv`), so it
> is not written without trust.
> **Acceptance:** With trust off, the page opens, every input is disabled, Save is absent, and no
> `git config` write is issued.
> **Tests:** (planned) `IT-SET-035`

> **REQ-SET-036 (MUST)** — Tooltips and explanations from the installed git, with links to the official documentation
> **Requirement:** Every key MUST show a tooltip and an explanation, and a link to its entry in the official
> documentation. The **explanation is taken from the installed git's own documentation**, so that a newer
> git brings new keys with their text when it is installed, not when the extension is updated; our own
> short summaries are used **only for the most common keys** (`user.*`, `core.autocrlf`, `core.editor`,
> `pull.*`, `push.*`, `fetch.*`, `merge.*`, `rebase.*`, `init.defaultBranch`, `commit.gpgsign`, `diff.*`,
> `credential.helper`, `core.sparseCheckout`, `core.fsmonitor`, about thirty). Where the installed git ships
> no documentation text (a package without its man pages), the page shows the link and our summary where
> there is one, and says the text is unavailable. The link is
> `https://git-scm.com/docs/git-config#Documentation/git-config.txt-<key with dots removed>`
> (verified for `core.sparseCheckout` → `#Documentation/git-config.txt-coresparseCheckout`; the page's own
> test checks a sample of keys against the live anchors; the page `https://git-scm.com/docs/scalar` answers
> 200, verified); the Scalar keys link to `https://git-scm.com/docs/scalar`. Links open in the external
> browser, only on a click. The explanation text is rendered as text, never as HTML from the documentation
> source.
> every key the installed git knows (`git help --config`), the explanation
> from the installed git's own documentation, each key linking to git-scm.com/docs; our summaries only for
> the most common keys.
> when the installed git ships no documentation, the text is fetched
> from git-scm.com **for that git version** when the page opens, and cached. Only git-scm.com is contacted,
> and the request carries no user data (no repository path, key values, user name or identifier; the git
> version is in the URL path only); it works offline (no connection shows the link and our summary, with
> no error dialog and no retry loop); the fetched text is shown as text, never as HTML that runs (parsed
> to plain text or escaped, no script, no remote resources loaded). This is a network call: it is listed
> in [Telemetry and privacy](#26-telemetry-and-privacy) next to the verification fetch of REQ-LOG-119, and a
> test fails if any other host is contacted or the request holds anything but the URL and standard headers.
> **To verify (not known):** where the installed git's per-key text is available on a machine with only the
> binary and where it is not. The doc tree is in `/usr/share/doc/git-<version>` on this machine
> (`BreakingChanges.adoc.bz2` is there); whether the per-key text of `git-config(1)` is available as AsciiDoc,
> HTML or man page, how to cut it per key, and what Windows (Git for Windows) and macOS (Xcode, Homebrew)
> installations ship. The worker settles that and records the fallback order in this requirement.
> **Acceptance:** `core.sparseCheckout` shows the text from the installed git's documentation, its
> link ends in `#Documentation/git-config.txt-coresparseCheckout` and opens in the browser only on click; with
> the documentation directory removed from the lookup path the page shows the link and our summary; a key
> that is in `git help --config` but in none of our summaries still has its text when the documentation is
> present.
> **Tests:** (planned) `UT-SET-036`, (planned) `IT-SET-036`

> **REQ-SET-037 (MUST)** — A Scalar section
> **Requirement:** The page MUST have a **Scalar** section showing the options `scalar register` and
> `scalar reconfigure` set (scheduled maintenance, file-system monitor, untracked cache and the like;
> the exact list is read from what `scalar reconfigure` writes in a scratch repository by the worker, not
> copied from memory, **to verify**), their effective values, whether the repository is registered
> (REQ-GIT-061), and the actions of REQ-GIT-060. These are ordinary git keys edited as in REQ-SET-032: the
> section is a filtered view of them with Scalar's explanation, and, on the Reconfigure
> action, a confirmation that says: "sets the Scalar keys that are missing again and resets
> index.skiphash; values you changed in the others stay."
> **Verified:** `scalar reconfigure` sets again only the Scalar
> keys that are missing (removed `index.version` and `gc.auto` came back as 4 and 0); of the keys still
> present it overwrites only `index.skiphash`; changed values stay (`index.threads=false`,
> `core.fsmonitor=false` and 23 others were kept). Without `scalar` installed the section shows the keys read-only and says Scalar is not
> installed.
> **Acceptance:** In a repository registered with Scalar, the section lists the keys the installed
> `scalar reconfigure` wrote (per the worker's scratch run) with their values and
> the Reconfigure action; in an unregistered one it shows Register.
> **Tests:** (planned) `IT-SET-037`

## 20. Notifications, progress and the Git console

### 20.1 Notifications

> **REQ-NTF-001 (MUST)** — Result notifications carry follow-up actions
> **Reference implementation:** balloons carry action links; verified examples include `View Commits`,
> `Restore`, `Delete Tracked Branch`, `Resolve…`, `Undo`, `Edit again`,
> `Force push anyway`, `Update Force-Pushed Branch`, and `Show details in console`.
> **Requirement:** Every completed operation MUST produce a notification stating what
> happened, and MUST carry the actions a user plausibly wants next. A bare "done" is not
> acceptable where a follow-up exists.
> **Acceptance:** Each of the verified actions above has an implemented counterpart on the
> relevant operation.
> **Tests:** (planned) `IT-NTF-001` (one case per action), `UT-NTF-001`

> **REQ-NTF-002 (MUST)** — Errors are actionable
> **Requirement:** Failure notifications MUST state the operation, the repository, git's own
> message, and MUST carry a "Show details in console" action.
> **Acceptance:** A failed rebase names the repository and offers the console action.
> **Tests:** `IT-NTF-002`, `UT-NTF-002`

> **REQ-NTF-003 (MUST NOT)** — No notification spam
> **Requirement:** Routine successful read operations — fetch with no changes, refresh,
> index update — MUST NOT produce notifications. Notifications are for state changes and
> failures.
> **Acceptance:** A fetch that changes nothing produces no notification.
> Met where it is decided: fetch reports failures only and refresh
> and index updates report nothing, so the `shouldNotify` gate written for this had nothing to
> gate and no caller; it is deleted with UT-NTF-003. IT-NTF-003 runs a real fetch.
> **Tests:** `IT-NTF-003`

> **REQ-NTF-004 (SHOULD)** — Aggregate multi-root results
> **Requirement:** An operation across N repositories SHOULD produce one notification
> summarising all outcomes, not N notifications.
> **Acceptance:** Updating three roots produces one notification listing three results.
> **Tests:** (planned) `IT-NTF-004`, `UT-NTF-004`

### 20.2 Progress

> **REQ-NTF-010 (MUST)** — Progress for anything slow
> **Requirement:** Any operation that may exceed 500 ms MUST report progress. Operations
> that can be cancelled MUST use `ProgressLocation.Notification`, which is the only location
> offering a cancel affordance.
> **Acceptance:** A clone shows cancellable progress; a status refresh does not steal focus.
> **Tests:** (planned) `IT-NTF-010`

> **REQ-NTF-011 (SHOULD)** — Determinate where possible
> **Reference implementation (verified):** *"Cherry-Picking '{0}' ({1}/{2})"*.
> **Requirement:** Multi-item operations SHOULD report determinate progress with the current
> item and the total, in that phrasing shape.
> **Tests:** `IT-NTF-011`, `UT-NTF-011`

> **REQ-NTF-012 (MUST)** — Cancellation is real
> **Requirement:** Cancelling MUST terminate the underlying git process and MUST report what
> state the repository was left in, especially for partially-applied multi-step operations.
> "What state it was left in" includes a lock file a stopped git
> leaves; it is named and removed only on the user's say-so.
> **Acceptance:** Cancelling a multi-commit cherry-pick reports how many were applied.
> **Tests:** `IT-NTF-012`, (planned) `IT-GIT-025`, `UT-NTF-012`

### 20.3 Git console

Covered by [REQ-TW-010](#5-tool-window-shell) through [REQ-TW-012](#5-tool-window-shell).

> **REQ-NTF-020 (MUST)** — Console retention
> **Requirement:** The console MUST retain at least the last 1 000 entries, MUST be
> clearable, and MUST be copyable to the clipboard for bug reports.
> **Acceptance:** After 1 000 git operations the console still holds all of them; Clear
> empties it; Copy puts its text on the clipboard.
> **Tests:** (planned) `IT-NTF-020`, `UT-NTF-020`

## 21. Accessibility, theming and localisation

### 21.1 Accessibility

> **REQ-A11Y-001 (MUST)** — Full keyboard operability
> **Requirement:** Every function MUST be reachable and operable by keyboard alone,
> including the graph, its context menus, the merge view and the interactive rebase editor.
> No function may require a mouse.
> **Acceptance:** A scripted keyboard-only run performs: filter the log, select a commit,
> open its context menu, start an interactive rebase, reorder two commits, and start it.
> **Tests:** `E2E-A11Y-001`

> **REQ-A11Y-002 (MUST)** — Focus management
> **Requirement:** Opening a webview MUST place focus on a sensible first element. Closing
> it MUST return focus where it came from. Focus MUST NOT be trapped, and Escape MUST always
> dismiss the innermost transient surface.
> **Acceptance:** Opening a webview puts focus on a first interactive element; closing it
> returns focus to where it was; Tab never gets stuck inside it; Escape dismisses the
> innermost popup or menu first.
> **Tests:** (planned) `E2E-A11Y-002`, `UT-A11Y-002`

> **REQ-A11Y-003 (MUST)** — Screen-reader semantics in webviews
> **Requirement:** The graph MUST be exposed as a table or grid with row and column
> semantics, each row announcing subject, author, date and refs. The merge view MUST expose
> its three panes as labelled regions and MUST announce the remaining conflict count on
> change via a live region.
> **Acceptance:** An accessibility-tree assertion finds the expected roles and labels.
> **Tests:** `UT-A11Y-003`, (planned) `E2E-A11Y-003`

> **REQ-A11Y-004 (MUST)** — Never rely on colour alone
> **Requirement:** Every state carried by colour — file status, ref kind, graph lane,
> conflict state, added/removed lines — MUST also be carried by text, a badge, or a shape.
> **Acceptance:** A run with a greyscale filter applied leaves every state distinguishable.
> **Tests:** `E2E-A11Y-004`, `UT-A11Y-004`

> **REQ-A11Y-005 (MUST)** — Contrast
> **Requirement:** Text and meaningful graphics in webviews MUST meet WCAG 2.1 AA contrast
> against their background in Light, Dark and both High Contrast themes. The same holds for the
> author text of the blame column, an editor decoration drawn over its band.
> **Acceptance:** An automated contrast check over the rendered graph and merge view passes
> in all four themes. Each of the six blame author colours, over its band over the editor
> background, reads at 4.5:1 or better in every built-in theme of VS Code 1.141, measured from
> a fixture of those themes' resolved colours (`UT-A11Y-005`'s second describe); where no true
> hue reaches 4.5:1 on a light ground (yellow), the nearest dark one is used.
> **Tests:** `E2E-A11Y-005`, `UT-A11Y-005`, `E2E-A11Y-012`

> **REQ-A11Y-006 (SHOULD)** — Reduced motion
> **Requirement:** Animations SHOULD be suppressed under `prefers-reduced-motion`.
> **Tests:** `UT-A11Y-006`

### 21.2 Theming

> **REQ-A11Y-010 (MUST)** — Theme tokens only
> **Requirement:** Per [REQ-ARC-032](#3-platform-constraints-and-architecture), webview
> colours MUST come from `--vscode-*` tokens. Where no suitable token exists, the extension
> MUST contribute a named colour via `contributes.colors` so themes can override it.
> **Exception:** a contributed colour whose
> default is a **translucent overlay** — alpha at most `0x40` — drawn over the editor's own
> background MAY be a literal value in each of the four theme kinds, because it takes the
> theme's background through the transparency and a theme can still override it; **opaque
> colours stay references to theme colours**. The first uses are `gongjubao.blameBand1` to
> `blameBand6` (REQ-BLM-021's continuation band, one faint hue per author) and the tint that
> marks a revision's annotation column (REQ-BLM-010). Such a colour MUST NOT be the only
> carrier of a meaning: what a band or tint says is also in text (the annotation, its header).
> Contributed colours are not webview CSS, so [REQ-ARC-032](#3-platform-constraints-and-architecture)'s
> rule on literals in stylesheets is unchanged: a stylesheet still reads the colour through its
> `--vscode-*` property.
> **Acceptance:** A custom theme overriding the contributed graph-lane colours changes the
> graph. A contributed colour default is either a reference to a theme colour or, in all four
> theme kinds, a literal with alpha at most `0x40`; an opaque literal fails.
> **Tests:** `UT-A11Y-010` (narrowed to the exception above), (planned) `E2E-LOG-020`, `E2E-A11Y-010`

> **REQ-A11Y-011 (MUST)** — Live theme switching
> **Requirement:** Changing theme MUST restyle open webviews without a reload.
> **Acceptance:** With a webview open, switching between a light and a dark theme restyles
> it without reloading the window or the webview.
> **Tests:** `E2E-A11Y-011`

### 21.3 Localisation

> **REQ-A11Y-020 (MUST)** — All strings localisable
> **Requirement:** Source strings MUST go through `vscode.l10n.t`; manifest strings MUST use
> `%key%` with `package.nls.json`. No user-visible literal may be concatenated from
> fragments, because that cannot be translated.
> **Acceptance:** A lint rule rejects string literals passed to notification and UI APIs
> outside `l10n.t`.
> **Tests:** `UT-A11Y-020`

> **REQ-A11Y-021 (MUST)** — Pluralisation and interpolation
> **Requirement:** Counted messages MUST use parameterised forms, following the reference implementation's
> verified pattern — *"{0,choice,1#commit|2#commits}"* — rather than appending "(s)".
> **Acceptance:** A message counting 1 and 2 commits reads "1 commit" and "2 commits"; no
> message appends "(s)".
> **Tests:** `UT-A11Y-021`

> **REQ-A11Y-022 (MUST NOT)** — Never localise git's own vocabulary
> **Requirement:** Ref names, hashes, git subcommand names and flags MUST NOT be translated
> or transformed.
> **Acceptance:** Switching the display language leaves ref names, hashes, git subcommand
> names and flags exactly as git printed them.
> **Tests:** `UT-A11Y-022`

## 22. Performance and scale

Budgets are stated against a defined reference repository so they are testable rather than
aspirational.

**Reference repositories:**

| Name | Commits | Refs | Files at HEAD | Purpose |
|---|---|---|---|---|
| `small` | 500 | 10 | 200 | functional tests |
| `medium` | 20 000 | 200 | 5 000 | routine performance |
| `large` | 250 000 | 5 000 | 60 000 | scale ceiling |

> **REQ-PERF-001 (MUST)** — First paint
> **Requirement:** On `large`, the log MUST render its first screen of commits within
> **1 000 ms** of the view becoming visible, measured from view resolution to first row
> painted — **with a commit-graph present**, which [REQ-PERF-011](#22-performance-and-scale) offers and the
> user may accept.
>
> **The condition is a measurement, not an escape.** The unfiltered log walks `--all`, and
> ordering that walk is what makes it coherent: laying out the first 1 000 commits of this
> repository gives **1 lane and 1 000 edges** with `--date-order` and **1 000 lanes and
> 500 500 edges** without, because 5 000 refs return 1 000 unrelated tips. The ordering is not
> optional, and it costs **1 285 ms** without a commit-graph and **under 500 ms** with one —
> so 1 000 ms is unreachable in a repository that has none, whatever else is optimised.
> Everything else on the path was removed rather than argued away: `refresh()` awaited a full
> `rescan()` before drawing, **2 553 ms** of it, and only the explicit Refresh needs one.
> **The cost of declining is part of the requirement, not a footnote.** A user who says no to
> REQ-PERF-011's offer gets the ordering unaided, and the log's first page is measured in
> seconds on a repository of this size. That is a stated consequence of a choice offered
> plainly, which is a different thing from a budget quietly missed.
> **Acceptance:** On `large`, with a commit-graph present, the first screen of commits is
> painted within 1 000 ms of the view becoming visible.
> **Tests:** `IT-PERF-001`

> **REQ-PERF-002 (MUST)** — Scrolling
> **Requirement:** On `large`, scrolling the graph MUST sustain a frame budget of **16 ms**
> at the 95th percentile, using virtual rendering so DOM node count stays proportional to
> the viewport, not to history length.
> **Acceptance:** DOM node count with 250 000 commits loaded is within 2× that of 500.
> **Tests:** `UT-PERF-002`, `E2E-PERF-002`, `IT-PERF-002`

> **REQ-PERF-003 (MUST)** — Memory
> **Requirement:** Extension-host heap attributable to the extension MUST stay below
> **250 MB** on `large` with the log open and fully scrolled.
> **Acceptance:** On `large`, with the log open and scrolled to the end, the extension's
> heap stays under 250 MB.
> **Tests:** `IT-PERF-003`, `UT-PERF-003`

> **REQ-PERF-004 (MUST)** — Activation
> **Requirement:** Activation MUST complete within **200 ms** on `medium`, deferring all
> history loading, indexing and blame to first use.
> **Acceptance:** `code --status` extension activation time stays under budget.
> **Tests:** `IT-PERF-004`

> **REQ-PERF-005 (MUST)** — Status refresh
> **Requirement:** A working-tree status refresh MUST complete within **500 ms** on
> `medium` and MUST NOT block the extension host's event loop at any point.
> **Acceptance:** On `medium`, a working-tree status refresh completes within 500 ms and no
> task on the extension host's event loop runs longer than 50 ms (in place
> of "UI thread"; no claim is made about the webviews). A *task* is one callback, timed with
> `async_hooks`; a turn of the event loop is longer and holds other extensions' work, so
> `IT-PERF-005` bounds the turn at 100 ms and each task at 50 ms.
> **Tests:** `IT-PERF-005`

> **REQ-PERF-006 (MUST)** — Filtering
> **Requirement:** With the index built, a text or path filter over `large` MUST return
> first results within **500 ms**. Without the index it MUST still stream results
> incrementally rather than blocking to completion.
> **Acceptance:** On `large` with the index built, the first results of a text or path
> filter arrive within 500 ms; without the index, the first batch arrives within 500 ms of
> the search starting, before the search ends (not a fraction).
> **Tests:** (planned) `IT-PERF-101`, `IT-PERF-006`, `UT-PERF-006`

> **REQ-PERF-007 (MUST)** — Blame
> **Requirement:** Blame for a 5 000-line file on `large` MUST render within **2 000 ms**
> and MUST be cancellable throughout.
> **Acceptance:** Blame of a 5 000-line file on `large` renders within 2 000 ms, and
> cancelling at 25 %, 50 % and 90 % of the run stops it within 200 ms each (asserted by
> `IT-PERF-007`'s cancel suite, whose 90 % control is skipped,
> with the reason printed, when it ends within 50 ms of the bound).
> **Tests:** `IT-PERF-007`

> **REQ-PERF-011 (MUST)** — The commit-graph is offered, never assumed
> **Why this exists:** [REQ-PERF-001](#22-performance-and-scale)'s budget cannot be met without one. Measured
> on the 250 000-commit reference repository, the first page costs **1 285 ms** of
> `git log --date-order` and **45 ms** with a commit-graph present; everything else on that
> path was removed by not rescanning to draw a page, leaving 1 589 ms against a 1 000 ms
> budget. The arithmetic is settled and the remaining question is not arithmetic: `git
> commit-graph write` puts a cache **inside the user's repository**, which this extension does
> not get to do because it would be faster.
> [REQ-PERF-007](#22-performance-and-scale) depends on it as well, and on more of it: blame is a
> path-limited walk, so what makes that budget is the **changed-path Bloom filters**, not the
> graph alone. Measured on the same repository, `git blame --porcelain` of a 5 000-line file,
> best of three — **2 436 ms** with no graph, **1 601 ms** with `--reachable`, **558 ms** with
> `--reachable --changed-paths`. The filters are therefore written whenever a graph is written
> at all, and the user is consenting to their cost: the write goes from 1 633 ms to 8 389 ms
> and the file from 4 MB to 17 MB on that repository.
> **And the write MUST NOT reload the log.** A commit-graph changes how fast git *walks*, not
> what it returns, so a reload after writing one produces the same rows and discards every row
> the user had scrolled past — [REQ-LOG-100](#610-loading-and-indexing)'s defect arriving from inside the log
> rather than from a rescan. Measured by a probe during a full scroll of the reference
> repository: a page slow enough to trigger the offer wrote the graph and took the loaded count
> from **26 000 back to 0** with no user action. The benefit needs no reload; the next page git
> walks uses the graph.
> **Requirement:** The extension MUST NOT write a commit-graph without the user's agreement.
> It MUST offer to write one when the log is demonstrably slow — a page taking longer than
> **5 seconds** — and MUST NOT offer again for that repository in the same session once the
> offer has been answered. A setting MUST govern it with three states: never offer, offer
> (the default), and write one without asking.
> **Constraint:** the offer MUST NOT appear in an untrusted workspace ([REQ-ARC-041](#34-activation)),
> where nothing may write to the repository at all, and MUST NOT appear for a repository that
> already has a commit-graph — there is nothing to gain and the offer would be noise.
> **Why a threshold rather than a prompt on first open:** a repository small enough that the
> log is instant has nothing to gain from the cache, and a prompt it does not need is a prompt
> the user learns to dismiss. Five seconds is a page nobody would call fast, and it is the
> point at which the cost of asking is smaller than the cost of not asking.
> **Acceptance:** With the setting at `ask` and a page taking over five seconds, the user is
> offered the write once, and answering it — either way — silences it for that repository.
> With the setting `off`, no offer appears however slow the log is. With it `on`, the graph is
> written without asking.
> **Tests:** `UT-PERF-011`, `IT-PERF-011`

> **REQ-PERF-008 (MUST)** — Off-thread parsing
> **Requirement:** Parsing that exceeds **50 ms** MUST be moved off the extension-host main
> thread — via `worker_threads` or by chunking with yields — because a blocked host freezes
> every other extension too. Workers MUST NOT import `vscode`.
> **Acceptance:** During a full index build, an unrelated command still responds within
> 100 ms.
> **Measured against the stress workspace (REQ-TST-055), and it named two owners.** The walk
> was one: synchronous and proportional to the tree, **436 ms** on 97 498 directories, fixed by
> chunking with yields. Index maintenance was the other and larger: `build` asks git for the
> refs before returning early, and `spawn` is synchronous work on the calling thread, so 61
> repositories cost **296 ms** in one `onDidChange` — six times this budget, inside an event
> every save fires. A change that cannot have moved a commit now does no maintenance at all,
> and one that can runs the builds through the pool; the event's fan-out fell to **53 ms**.
> **Tests:** `UT-PERF-008`, `IT-PERF-008`

> **REQ-PERF-009 (MUST)** — Bundled output
> **Requirement:** The extension MUST be bundled with esbuild into a single entry file per
> target. The packaged `.vsix` MUST stay under **5 MB**.
> **Acceptance:** `vsce ls` shows no `src/`, no `node_modules/`, no test output.
> **Tests:** `UT-PKG-010`, `CI-PKG-010`

> **REQ-PERF-010 (MUST)** — Bounded caches
> **Requirement:** Every cache — commit details, blame, diffs, tree listings — MUST have a
> documented bound and an eviction policy, and MUST be cleared on repository change.
> **Acceptance:** Each cache (commit details, blame, diffs, tree listings) has its bound and
> eviction policy written down, stays within the bound over a long session, and is empty
> after the repository changes.
> **Tests:** `UT-PERF-010`

## 23. Test strategy

### 23.1 Three tiers

```mermaid
flowchart TB
    subgraph T1["Tier 1 — Unit (UT-*)"]
        direction TB
        U1["Plain Node · Vitest<br/>no VS Code download<br/>src/core/** only"]
        U2["git output parsers · graph layout<br/>patch construction · ref-name validation<br/>rewrite-safety predicate · URL builders"]
    end
    subgraph T2["Tier 2 — Integration (IT-*)"]
        direction TB
        I1["@vscode/test-cli + @vscode/test-electron<br/>real Extension Development Host<br/>real git binary · real fixture repos"]
        I2["commands · providers · state<br/>git side effects asserted with git itself"]
    end
    subgraph T3["Tier 3 — UI (E2E-*)"]
        direction TB
        E1["vscode-extension-tester (Selenium)<br/>real rendered chrome"]
        E2["menus · trees · webviews<br/>keyboard-only flows · themes"]
    end
    T1 --> T2 --> T3
    T1 -.->|"fast, every save"| DEV["Developer loop"]
    T2 -.->|"every PR"| CI["CI"]
    T3 -.->|"every PR, Linux under xvfb"| CI
```

> **REQ-TST-001 (MUST)** — Tier boundaries are enforced
> **Requirement:** Tier 1 tests MUST NOT import `vscode`, MUST NOT spawn `git`, and MUST NOT
> touch the filesystem outside a temp directory. Tier 2 tests MUST assert git side effects by
> running `git` directly, never by trusting the extension's own model. Tier 3 tests MUST
> assert only what is visible in the rendered UI.
> **Acceptance:** A lint rule enforces the tier-1 import ban; a review checklist item covers
> the tier-2 rule.
> **Tests:** `UT-TST-001`

> **REQ-TST-002 (MUST)** — Every requirement is traceable
> **Requirement:** Every MUST and SHOULD in this document MUST name at least one test id, and
> every test MUST name the requirement ids it covers in a machine-readable annotation. A
> generated report MUST list requirements with no passing test.
> **Acceptance:** `npm run traceability` emits a table and exits non-zero if any MUST is
> uncovered.
> Traceability runs both ways. A test ID must be on the Tests
> line of a requirement, and a block's own `@covers` must name one that lists it; and an
> exported value of `src/` that production never calls is counted against a baseline that only
> falls (`npm run check:orphans`), because a tested function nothing calls made its
> requirement read as covered.
> **Tests:** `UT-TST-002`

> **REQ-TST-003 (MUST)** — Coverage floors
> **Requirement:** Tier 1 line coverage of `src/core/**` MUST be at least **90 %**, and
> branch coverage at least **85 %**. Coverage MUST be collected with the `coverage` block of
> `@vscode/test-cli` (a superset of c8's options) for tier 2, and with the unit runner's own
> collector for tier 1. The test report MUST give tiers 1 and 2's coverage of all of `src/` beside tier 1's
> (`tools/coverage-merge.mjs`), with the extension host's
> code outside `src/core/` and `src/webview/` apart. Tiers 1 and 2's coverage of the extension host's code outside
> `src/core/` and `src/webview/` MUST be at least **80 %** of lines and **55 %** of functions, and the release run
> MUST fail below it (1A); `src/webview/` has no floor until tier 3 collects coverage.
> **Acceptance:** CI fails below the floors, and the release run below the host's, naming the measure; the merged
> figure equals tier 1's with no tier 2 run, and rises only by what a tier 2 run executed.
> **Tests:** `CI-TST-003`, `UT-TST-003`

### 23.2 Tier 1 — unit

> **REQ-TST-010 (MUST)** — Parsers are tested against captured real output
> **Requirement:** Every git output parser MUST be tested against fixture files captured
> from real `git` invocations, not hand-written approximations. Fixtures MUST include the
> awkward cases: paths with spaces, quotes, newlines and non-ASCII; renames with similarity
> scores; binary files; submodule entries; merge commits; empty diffs; and CRLF content.
> **Acceptance:** Each parser has at least one fixture per case above.
> **Tests:** (planned) `UT-GIT-100` … `UT-GIT-1xx`, `UT-TST-010`

> **REQ-TST-011 (MUST)** — Graph layout property tests
> **Requirement:** The graph layout function MUST be covered by property-based tests
> asserting invariants over randomly generated DAGs: every commit occupies exactly one lane
> at its row; no two edges overlap in the same cell; every parent edge terminates at its
> parent's row; lane count never exceeds the maximum concurrent open branches.
> **Acceptance:** 1 000 generated DAGs pass all four invariants.
> **Tests:** `UT-LOG-100`

> **REQ-TST-012 (MUST)** — Safety predicate truth table
> **Requirement:** The rewrite-safety predicate ([REQ-RWR-060](#14-history-rewriting)) MUST
> be covered by an exhaustive truth table over its inputs: commit on current branch or not,
> pushed or not, on a protected branch or not, merge commit or not, root commit or not,
> operation in progress or not.
> **Acceptance:** Every combination has an asserted expected result.
> **Tests:** `UT-RWR-060`

> **REQ-TST-013 (MUST)** — Patch construction round-trip
> **Requirement:** Partial-commit patch construction MUST be tested by round-trip: build the
> patch for a hunk selection, apply it with `git apply --cached` in a fixture, and assert the
> resulting index tree equals the expected tree.
> **Acceptance:** The round-trip test builds the patch for a chosen hunk selection, applies
> it with `git apply --cached` to a fixture, and compares the index tree with the expected
> tree; selecting a different hunk makes it fail.
> **Tests:** `UT-CMT-030`, `IT-CMT-030`

> **REQ-TST-014 (MUST)** — Mocking policy
> **Requirement:** Tier 1 MUST NOT mock the `vscode` module, because tier-1 code does not
> import it. Any test that needs a `vscode` mock is misplaced and belongs in tier 2.
> **Rationale:** the mock is the thing that rots; the architecture rule in
> [REQ-ARC-020](#3-platform-constraints-and-architecture) removes the need for it.
> **Acceptance:** No `__mocks__/vscode` file exists in the repository.
> **Tests:** `UT-TST-014`

### 23.3 Tier 2 — integration

> **REQ-TST-020 (MUST)** — Runner configuration
> **Requirement:** Integration tests MUST run under `@vscode/test-cli` configured in
> `.vscode-test.mjs`, with at least these labelled configurations:
> **Tests:** `UT-TST-020`

| Label | Purpose | Notable options |
|---|---|---|
| `default` | main suite | `version: 'stable'`, `launchArgs: ['--disable-extensions']` |
| `insiders` | forward compatibility | `version: 'insiders'` |
| `minimum` | manifest floor | `version: <engines.vscode minimum>` |
| `untrusted` | workspace trust | separate `user-data-dir`, untrusted fixture workspace |
| `multiRoot` | multi-root behaviour | `.code-workspace` fixture with three roots |
| `nestedRepos` | nested-repository model | workspace fixture with three roots, one nested |

> **Acceptance:** `npx vscode-test --label <name>` runs each configuration independently.
> **Tests:** `CI-TST-020`

> **REQ-TST-021 (MUST)** — `--disable-extensions` everywhere
> **Requirement:** Every configuration MUST pass `--disable-extensions` so a developer's
> installed extensions cannot influence results. Since the extension is self-contained
> ([REQ-ARC-003](#23-relationship-to-existing-extensions)), no configuration needs a
> third-party extension installed.
> The same holds for the developer's git configuration: every configuration, tier 3 (its window
> and its suites) and the install check MUST give git `GIT_CONFIG_GLOBAL` set to a copy of a
> fixture file that the run owns and rewrites from the fixture at its start (never `~/.gitconfig`,
> never the tracked fixture itself), `GIT_CONFIG_NOSYSTEM=1`, an `XDG_CONFIG_HOME` of its own,
> `GIT_TEST_MAINT_SCHEDULER` naming every scheduler as `true` (so no run can add a crontab entry,
> a systemd timer, a launchd agent or a scheduled task), an empty `SSH_AUTH_SOCK`, and empty
> `SSH_ASKPASS` and `GIT_ASKPASS` with `SSH_ASKPASS_REQUIRE=never` (git opens an askpass for HTTP
> credentials even with `GIT_TERMINAL_PROMPT=0`); a tier 2
> configuration and the install check MUST also pass `--force-disable-user-env`, so VS Code lays no
> environment from the developer's login shell over this one.
> **Acceptance:** Every configuration in `.vscode-test.mjs` passes `--disable-extensions`
> and sets that environment, and `UT-TST-021` fails if one does not; git run inside the tier 2
> host and in tier 3 answers `user.name` from the run's copy and from no other file, and
> `IT-TST-021` and `E2E-TST-021` fail when it answers from anywhere else.
> **Tests:** `UT-TST-021` (config assertion), `IT-TST-021`, `E2E-TST-021`

> **REQ-TST-022 (MUST)** — Assert against git, not against ourselves
> **Requirement:** After any mutating command, the test MUST verify the outcome by invoking
> `git` directly — `rev-parse`, `status --porcelain=v2 -z`, `cat-file`, `stash list`,
> `for-each-ref` — and MUST NOT assert only that the extension's model changed.
> **Acceptance:** A deliberately broken implementation that updates its model without
> running git fails the suite.
> **Tests:** mutation-testing check `CI-TST-022`, `UT-TST-022`

> **REQ-TST-023 (MUST)** — Deterministic waiting
> **Requirement:** Tests MUST wait on events or on polled predicates with a timeout. Fixed
> `setTimeout` sleeps are forbidden.
> **Acceptance:** A lint rule rejects bare `setTimeout` in test sources.
> **Tests:** `UT-TST-023`

> **REQ-TST-024 (MUST)** — Known runner limitation is documented
> **Requirement:** The contributing guide MUST state that CLI-driven extension tests cannot
> run while another instance of the same VS Code channel is running, and MUST prescribe the
> workaround: develop in Insiders, run CLI tests against Stable.
> **Acceptance:** The guide contains the statement.
> **Tests:** `UT-TST-024` (asserts the phrase is present in `DEVELOPING.md`)

> **REQ-TST-025 (MUST)** — The traceability gate fails, it does not only count
> **Observed (v0.1.0):** [REQ-TST-002](#231-three-tiers)'s enforcement lives behind a
> `--require-tests` flag that appears in no script and no workflow. Stripping the coverage
> annotation from both tests covering a requirement moved a printed counter and still
> reported "All gates passed". A gate that counts is not a gate.
> **Requirement:** The traceability check MUST fail the build when a binding requirement
> **whose package is `done`** names a test id and no source claims to cover it. Requirements
> belonging to packages not yet started MUST NOT fail it — a phase that has not been built
> is not a regression — and the check MUST report those separately so the difference is
> visible rather than silent.
> **Acceptance:** Removing the coverage annotation from a requirement in a completed
> package fails `npm run check`. Adding a new, unbuilt package does not.
> **Tests:** `UT-TST-025`, `CI-TST-025`

> **REQ-TST-026 (MUST)** — Coverage is measured over functional code
> **Observed (v0.1.0):** coverage was reported at 98% and measured `src/core/**` alone —
> 2,341 of 2,364 lines, where the extension is 4,784. Half the product, and the half every
> defect found in use lived in, could not move the number because it was not in the
> denominator.
> **Requirement:** The coverage denominator MUST be the extension's functional code, not
> one layer of it. Files that declare and do not act — pure type modules — MAY be excluded,
> and nothing else may. The hard floor of [REQ-TST-003](#231-three-tiers) MUST apply to the
> domain layer, which is the layer tier 1 can reach; the whole-product figure MUST be
> reported at every gate run so it cannot be quietly excluded again.
> **Acceptance:** The gate prints both figures, and lowering domain-layer coverage below
> the floor fails the build.
> **Tests:** `UT-TST-026`

> **REQ-TST-027 (MUST)** — What the `untrusted` label can assert, and what no tier can
> [REQ-TST-020](#233-tier-2--integration)'s table gives the `untrusted` label the purpose
> *workspace trust*. No runner available to this project can serve it.
> `@vscode/test-electron` appends `--disable-workspace-trust` to every launch, hardcoded in
> its `runTest.js` before a caller's `launchArgs`. `vscode-extension-tester` hardcodes the
> same flag in `out/browser.js`, in an argument list with no CLI option, environment
> variable or `extester.config.json` field that reaches it — measured, not assumed:
> injecting `security.workspace.trust.enabled: true` does not override it, because the flag
> is read before configuration, and **Workspaces: Manage Workspace Trust** is absent from
> the command palette under both conditions.
> **Requirement:** [REQ-ARC-041](#34-activation)'s acceptance — that mutating commands
> are refused in a workspace the user has not trusted — MUST NOT be reported as covered by
> any test, at any tier, while both runners force trust. The `untrusted` label MUST instead
> assert a second single-folder workspace shape, and each runner MUST carry a **canary**: a
> test that fails on the day that runner stops forcing trust, so the real test is written
> rather than remembered. A canary MUST NOT claim coverage of the requirement it is waiting
> on.
> **Acceptance:** Both canaries pass today and name their obstacle. Each fails if its
> runner stops forcing trust. Neither carries an at-covers tag for
> [REQ-ARC-041](#34-activation), and the traceability report does not list that
> requirement as covered by either.
> **Tests:** `IT-TST-020`, `UT-TST-027`
> **Note on where the second canary lives:** tier 3 drives the rendered chrome, and a
> feature disabled at launch renders nothing to observe — the first attempt read the
> command palette and was deleted because opening the palette through
> `vscode-extension-tester` succeeds about four times in five. What needs watching is the
> launcher's argument list, which is a file, so `UT-TST-027` reads it at tier 1. The
> requirement says each runner must carry a canary, not which tier it must sit at.

### 23.4 Tier 3 — UI

> **REQ-TST-030 (MUST)** — ExTester suite
> **Requirement:** UI tests MUST use `vscode-extension-tester`, driving the real rendered
> chrome, and MUST cover at minimum: opening both tool windows; the log context menu; the
> branches popup; the interactive rebase editor including drag reorder; the three-way merge
> view; keyboard-only operation; and rendering in all four themes.
> **Acceptance:** Each listed flow has a test.
> **Tests:** `E2E-TST-030`, `UT-TST-030`

> **REQ-TST-031 (MUST)** — Webview tests reach inside the frame
> **Requirement:** Tests touching the graph or merge webviews MUST switch into the webview
> frame and assert on real DOM, not on extension-side state.
> **Acceptance:** A webview test asserts on the DOM inside the webview frame (for example a
> row of the graph), not on a message or state held by the extension.
> **Tests:** `E2E-LOG-001`, `E2E-CNF-040`

> **REQ-TST-032 (SHOULD)** — Webview logic tested separately
> **Requirement:** Webview-side logic SHOULD additionally be tested as an ordinary web
> application with a DOM test runner, decoupled from VS Code, with a contract test asserting
> the fake and real message adapters implement the same union.
> **Tests:** `UT-ARC-031`, `UT-LOG-1xx`

> **REQ-TST-033 (MUST)** — Headless Linux
> **Requirement:** Tier 2 and tier 3 MUST run headless on Linux CI under `xvfb-run -a`.
> **Acceptance:** The tier 2 and tier 3 steps in the CI workflow invoke `xvfb-run -a`, checked
> by a test that reads the workflow file (`UT-TST-033`).
> **Tests:** `CI-TST-033`, `UT-TST-033`

### 23.5 Fixtures

> **REQ-TST-040 (MUST)** — Fixtures are built, not committed
> **Requirement:** Test repositories MUST be constructed by a script at test setup inside
> `os.tmpdir()` via `fs.mkdtemp`, and removed at teardown. A prebuilt `.git` directory MUST
> NOT be committed to the repository.
> **Acceptance:** A clean checkout runs the suite with no fixture repositories present.
> **Tests:** `UT-TST-040`

> **REQ-TST-041 (MUST)** — Byte-identical fixtures across machines
> **Requirement:** Fixture construction MUST pin every input that affects a hash:
> `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_AUTHOR_DATE`, `GIT_COMMITTER_NAME`,
> `GIT_COMMITTER_EMAIL`, `GIT_COMMITTER_DATE`, and `-c core.autocrlf=false
> -c core.fileMode=false -c commit.gpgsign=false -c init.defaultBranch=main`. It MUST NOT
> read the developer's global git config.
> **Acceptance:** The same fixture script produces identical commit hashes on Linux, macOS
> and Windows.
> **Tests:** (planned) `IT-TST-041` (hash assertion), `CI-TST-041` (cross-platform matrix), `UT-TST-041`

> **REQ-TST-042 (MUST)** — Fixture catalogue
> **Requirement:** The following fixtures MUST exist and be shared across tiers:
> **Tests:** `UT-TST-042`

| Fixture | Shape |
|---|---|
| `linear` | 20 commits, one branch |
| `branched` | two feature branches off a trunk, both merged |
| `octopus` | one commit with three parents |
| `crisscross` | two branches merged into each other in both directions |
| `conflict.content` | two branches editing the same lines |
| `conflict.addadd` | two branches adding the same path with different content |
| `conflict.deletemodify` | one branch deletes, the other modifies |
| `conflict.rename` | rename/edit conflict |
| `renames` | a file renamed twice with edits between |
| `unicode` | paths with non-ASCII, spaces, quotes and a newline |
| `crlf` | mixed line endings with a `.gitattributes` |
| `binary` | a binary file modified across commits |
| `submodule` | a superproject with two submodules |
| `worktrees` | a repository with two linked worktrees |
| `nested` | repo A, repo B nested at `a/vendor/sdk` untracked by A, repo C beside them |
| `nested.gitlink` | repo A tracking a nested repo as a submodule gitlink |
| `manyrepos` | 25 small repositories in one workspace |
| `shallow` | `--depth 1` clone |
| `empty` | initialised, zero commits |
| `detached` | HEAD detached at a mid-history commit |
| `inprogress.merge` / `.rebase` / `.cherrypick` / `.revert` | paused mid-operation |
| `bigfile` | one 5 000-line file with 300 revisions, for blame and `-L` |
| `perf.small` / `.medium` / `.large` | the reference repositories of [performance and scale](#22-performance-and-scale) |

> **Acceptance:** Each fixture has a builder function and at least one test using it.
> **Tests:** `UT-TST-042`

> **REQ-TST-043 (MUST)** — Cross-platform hazards are tested, not avoided
> **Requirement:** The suite MUST include cases for: case-insensitive filesystem collisions
> (`File.ts` vs `file.ts`), paths exceeding 260 characters on Windows, executable-bit
> changes on POSIX, and symlinks. Assertions MUST branch by platform explicitly rather than
> being skipped silently.
> **Acceptance:** Skipped tests print the platform reason.
> **Tests:** (planned) `IT-TST-043`

> **REQ-TST-044 (MUST)** — Remote operations use a local bare remote
> **Requirement:** Fetch, pull and push tests MUST operate against a bare repository on the
> local filesystem. Tests MUST NOT contact the network.
> **Acceptance:** The tier 1 suite passes with networking disabled, in a network namespace
> the step first proves is closed (`CI-TST-044`). Tiers 2 and 3 are not run that way: they
> start a downloaded VS Code, and no step runs them offline (whether they could be is
> **unmeasured**).
> **Tests:** `IT-SYN-*`, `CI-TST-044` (`npm run check:offline`: tier 1 under `unshare -rn`), `UT-TST-044`

### 23.6 Failure-mode testing

> **REQ-TST-050 (MUST)** — Fault injection
> **Requirement:** The git process layer MUST be injectable in tier 2 so tests can simulate:
> non-zero exit, killed process, truncated stdout, `index.lock` held by another process,
> disk full on write, and a hung process exceeding the timeout. Each MUST be asserted to
> produce a clear error and to leave the repository in a documented state.
> **Acceptance:** One test per fault above.
> **Tests:** (planned) `IT-TST-050`, `UT-TST-050`

> **REQ-TST-051 (MUST)** — Concurrency
> **Requirement:** Tests MUST cover concurrent invocation of mutating commands, asserting
> the serialisation guarantee of [REQ-GIT-024](#4-git-engine-and-repository-model).
> **Acceptance:** Two mutating commands started at once on one repository run one after the
> other, never overlapping, and the test fails if they overlap.
> **Tests:** (planned) `IT-GIT-024`, `UT-TST-051`

> **REQ-TST-052 (SHOULD)** — External mutation
> **Requirement:** Tests SHOULD mutate the repository from outside the extension mid-session
> and assert the UI converges.
> **Tests:** (planned) `IT-GIT-011`

## 24. Packaging and installation

"Installer" for a VS Code extension means four distinct delivery paths, and all four are in
scope.

```mermaid
flowchart LR
    SRC["Source tree"] --> BUNDLE["esbuild<br/>vscode:prepublish"]
    BUNDLE --> VSIX[".vsix<br/>@vscode/vsce"]
    VSIX --> MP["VS Code Marketplace<br/>vsce publish"]
    VSIX --> OVSX["Open VSX<br/>ovsx publish"]
    VSIX --> MANUAL["Manual install<br/>code --install-extension"]
    VSIX --> DEV["Dev Container<br/>devcontainer.json"]
    MP --> USER["User"]
    OVSX --> USER
    MANUAL --> USER
    DEV --> USER
```

### 24.1 Manifest

> **REQ-PKG-001 (MUST)** — Required manifest fields
> **Requirement:** `package.json` MUST declare `name`, `displayName`, `description`,
> `version` (valid semver), `publisher` (matching `^[a-z0-9][a-z0-9\-]*$`),
> `engines.vscode`, `main`, `categories` including `SCM Providers`, `icon` (PNG, at least
> 128×128), `repository`, `license`, `keywords` (at most 30), `activationEvents`,
> `contributes`, `capabilities`, and `extensionKind`.
> **Acceptance:** `vsce package` completes with no warnings other than ones explicitly
> waived in writing.
> **Tests:** `UT-PKG-001`, `CI-PKG-001`

> **REQ-PKG-002 (MUST NOT)** — No SVG assets
> **Requirement:** The icon MUST NOT be SVG, and no SVG image may appear in `README.md`,
> `CHANGELOG.md` or the manifest badges. `vsce` refuses user-provided SVGs.
> **Acceptance:** `vsce package` succeeds.
> **Tests:** `CI-PKG-002`, `UT-PKG-002`

> **REQ-PKG-003 (MUST)** — `engines.vscode` floor is real
> **Requirement:** `engines.vscode` MUST name the lowest version actually tested, and a
> `minimum` test configuration MUST run against exactly that version.
> **Acceptance:** The `minimum` label in `.vscode-test.mjs` and `engines.vscode` agree.
> The floor is 1.138.0, raised from 1.133.0 by the user's call. On
> 1.133 a multi-file review (`vscode.changes`), once opened, stops `showTextDocument` making the
> shown editor active — even after every editor is closed — so later commands read the caret,
> the message or the selection from the wrong editor. Measured with one probe on 1.133 (wrong),
> 1.138 and 1.141 (right); the `minimum` suite failed 21 tests on 1.133 for this one cause.
> The floor is 1.145.3, raised from 1.138.0: VS Code 1.141.1 and 1.145.3 fixed Workspace Trust and webview
> advisories that 1.138.0 lacks (Restricted Mode setting bypasses; a `localResourceRoots`
> path-containment mismatch). The extension's own untrusted gate relies on VS Code enforcing
> Restricted Mode, so the floor is the first version with all of those fixes.
> **Tests:** `UT-PKG-003`, `CI-TST-020`

> **REQ-PKG-004 (MUST)** — Ship LICENSE, README, CHANGELOG
> **Requirement:** `LICENSE`, `README.md` and `CHANGELOG.md` MUST be present and packaged.
> `--skip-license` MUST NOT be used.
> **Acceptance:** `vsce ls` lists all three.
> **Tests:** `CI-PKG-004`, `UT-PKG-004`

> **REQ-PKG-005 (MUST)** — No star activation
> **Requirement:** Per [REQ-ARC-040](#3-platform-constraints-and-architecture), packaging
> MUST succeed without `--allow-star-activation`.
> **Acceptance:** `vsce package` succeeds without `--allow-star-activation`.
> **Tests:** `CI-PKG-005`, `UT-PKG-005`

### 24.2 Bundling and package contents

> **REQ-PKG-010 (MUST)** — Bundle with esbuild
> **Requirement:** The extension MUST be bundled by esbuild with `platform: 'node'`,
> `format: 'cjs'`, `external: ['vscode']`, minified for production, invoked from
> `vscode:prepublish`. Type checking MUST run separately as `tsc --noEmit`, because esbuild
> does not type-check.
> **Acceptance:** The packaged VSIX contains one extension entry file plus webview assets.
> **Tests:** `CI-PKG-010`, `UT-PKG-010`

> **REQ-PKG-011 (MUST)** — `.vscodeignore`
> **Requirement:** `.vscodeignore` MUST exclude `src/`, `out/`, `test/`, `.vscode-test/`,
> config files, and every development dependency. A CI step MUST assert the file list of the
> produced VSIX against an approved snapshot, so an accidental inclusion fails the build.
> **Acceptance:** `vsce ls` output matches the snapshot.
> **Tests:** `CI-PKG-011`

> **REQ-PKG-012 (MUST NOT)** — Never minify away function names if introspected
> **Requirement:** The code MUST NOT depend on `Function.prototype.name`, since production
> minification renames functions.
> **Acceptance:** A test lists every `fn.name` and `.constructor.name` read in `src/` against
> an allow-list, and any other read fails it. `UT-PKG-012` finds them by
> type, with the TypeScript checker (a `.name` read on a function or constructor), not by
> spelling; the allow-list, in the test, is empty because `src/` reads none.
> **Tests:** `UT-PKG-012`

> **REQ-PKG-013 (SHOULD NOT)** — No native dependencies
> **Requirement:** The extension SHOULD have no native modules, so a single
> platform-independent VSIX suffices. If one becomes unavoidable, platform-specific VSIXes
> MUST be produced with `--target` for `win32-x64`, `win32-arm64`, `linux-x64`,
> `linux-arm64`, `linux-armhf`, `darwin-x64`, `darwin-arm64`, `alpine-x64`, `alpine-arm64`,
> and packaging MUST be done from Linux or macOS — packaging native modules from Windows
> strips POSIX file-mode bits.
> **Acceptance:** With no native dependency, exactly one VSIX is produced.
> **Tests:** `CI-PKG-013`

### 24.3 Distribution

The extension is **not published yet**. The pipeline, the manifest and the documentation are
built to public-release standards from the start, and publication is a switch, not a
refactor.

> **REQ-PKG-019 (MUST)** — Publication is gated, not absent
> **Requirement:** The release workflow MUST implement Marketplace and Open VSX publication
> in full, and MUST gate the two publishing steps behind a repository variable that defaults
> to off. With the gate off, the workflow MUST still build, sign-check and validate the
> package, and MUST run `vsce publish --dry-run` equivalent validation, so the path is
> exercised on every release.
> **Correction, measured:** ***`vsce publish --dry-run` does not exist.*** Checked against
> `@vscode/vsce` 3.9.2, the current release — `vsce publish --help` lists no dry run, and
> neither does `ovsx publish`. The equivalent validation this requirement asks for is
> therefore *opening the produced artifact and installing it*: `tools/check-vsix.mjs` reads
> the file list and the manifest out of the archive, and `tools/check-install.mjs` installs
> it into a downloaded VS Code and asserts it activates. That catches everything a dry run
> would — a manifest the installer rejects, a missing entry point — and one class it would
> not: a bundling defect, since every other tier here runs the extension from source.
> **Rationale:** a publish path first executed months later is a publish path that does not
> work.
> **Acceptance:** A tagged release with the gate off produces a validated `.vsix` and an
> attached release asset, and contacts neither registry.
> The user's call: the release workflow has no publish job until a Marketplace credential exists; the `.vsix`
> files on the GitHub release are the distribution channel. CI-PKG-019 asserts the job is absent and that build,
> validation and the release run on every tag.
> **Tests:** `CI-PKG-019`

> **REQ-PKG-020 (MUST)** — Marketplace publication
> **Requirement:** When the gate of [REQ-PKG-019](#243-distribution) is on, release builds
> MUST be published to the Visual Studio Marketplace with `@vscode/vsce`. Authentication
> MUST use OIDC trusted publishing from CI (`vsce publish --oidc`), not a long-lived
> personal access token.
> **Rationale:** Azure DevOps global PATs retire on 1 December 2026.
> **Correction, measured:** ***there is no `--oidc` flag.*** `@vscode/vsce` 3.9.2 spells this
> `--azure-credential`, which builds a `ChainedTokenCredential` beginning with
> `EnvironmentCredential` — and `EnvironmentCredential` reads `AZURE_CLIENT_ID`,
> `AZURE_TENANT_ID` and `AZURE_FEDERATED_TOKEN_FILE`, which are exactly what `azure/login`
> writes from a GitHub OIDC token. The mechanism this requirement describes is unchanged and
> so is its acceptance; only the spelling was wrong. **Unverified:** the exchange itself has
> never been run — it needs a GitHub runner, a configured Entra ID application and a
> Marketplace publisher, none of which exist yet — so the workflow's OIDC path is asserted
> structurally and has not been executed end to end. Stated here rather than left to be
> discovered on the first real release.
> **Acceptance:** The release workflow contains no PAT secret for the Marketplace.
> The user's call: the release workflow has no publish job and holds no Marketplace credential until one exists;
> an upload to the Marketplace is made by hand. CI-PKG-020 asserts no PAT and no Entra ID sign-in.
> **Tests:** `CI-PKG-020`

> **REQ-PKG-021 (MUST)** — Open VSX publication
> **Requirement:** When the gate of [REQ-PKG-019](#243-distribution) is on, every release
> MUST also be published to Open VSX with `ovsx`, so users of VSCodium, Cursor, Windsurf,
> Gitpod and Eclipse Theia can install it. The namespace MUST be created once with
> `ovsx create-namespace`.
> **Acceptance:** The same version is resolvable from both registries after a release.
> The Open VSX leg is removed from `release.yml`. It ran `npx ovsx`, a tree no lockfile
> pins, beside the publish token, in a job that cannot run while the `release` job refuses. GitHub CI is built
> fresh for the public repository, which takes this requirement up; until then CI-PKG-021 asserts the leg is
> absent.
> **Tests:** `CI-PKG-021`

> **REQ-PKG-022 (MUST)** — Attach the VSIX to the release
> **Requirement:** Every tagged release MUST attach the built `.vsix` as a release asset,
> whether or not the registries were published to. While publication is gated off this is
> the *only* distribution channel, so it MUST work from the first release.
> **Acceptance:** The GitHub release page carries the `.vsix`.
> **Tests:** `CI-PKG-022`

> **REQ-PKG-023 (MUST)** — Documented manual installation
> **Requirement:** `README.md` MUST document the manual install path, verbatim and tested:
>
> ```bash
> code --install-extension gongjubao-<version>.vsix
> code --install-extension gongjubao-<version>.vsix --force        # replace an existing install
> code --install-extension gongjubao-<version>.vsix --profile Work # into a named profile
> ```
>
> and the GUI equivalent: Extensions view → **…** → **Install from VSIX…**.
> **Acceptance:** A CI job installs the produced VSIX with that exact command into a
> downloaded VS Code and asserts the extension activates.
> **Tests:** `CI-PKG-023`

> **REQ-PKG-024 (SHOULD)** — Dev Container recipe
> **Requirement:** The README SHOULD document installation into a Dev Container:
>
> ```json
> { "customizations": { "vscode": { "extensions": ["<publisher>.gongjubao"] } } }
> ```
>
> **Acceptance:** The snippet is present and syntactically valid.
> **Tests:** `UT-PKG-024`

> **REQ-PKG-025 (MUST)** — Each release is a normal release
> **Requirement:** Each release in the public repository MUST be a normal release, whatever its version number. The
> release MUST NOT mark a package or a GitHub release as a pre-release.
> **Acceptance:** A release with an odd minor version, such as 1.3.0, is the latest release.
> **Tests:** `CI-PKG-025`

> **REQ-PKG-026 (MUST)** — No proposed-API manifest key
> **Requirement:** Per [REQ-ARC-011](#3-platform-constraints-and-architecture), the manifest
> MUST NOT contain `enabledApiProposals`. A packaged extension containing it cannot function
> from the Marketplace.
> **Acceptance:** `package.json` has no `enabledApiProposals` key.
> **Tests:** `UT-ARC-011`, `CI-PKG-026`

### 24.4 First-run experience

> **REQ-PKG-030 (SHOULD)** — Walkthrough
> **Requirement:** The extension SHOULD contribute a `walkthroughs` entry introducing the
> Git tool window, the Commit tool window and the branches popup. It has no keymap step: the
> keymap profile is removed (REQ-CMD-030).
> **Acceptance:** The walkthrough appears on first install and each step's completion event
> fires.
> **Tests:** `IT-PKG-030`

> **REQ-PKG-031 (MUST)** — Honest capability disclosure — **withdrawn 2026-12-06** *(README rewrite rdm001)*
> **What it said:** The README MUST state plainly which behaviours of the reference implementation are
> approximated rather than reproduced — the blame column's horizontal-scroll compromise, the custom three-way merge
> view instead of the native merge editor, and the absence of Timeline integration — with the reason in each case.
> the product README keeps only the facts a user needs; the comparison with the
> reference implementation goes. The section and `UT-PKG-031` are removed.

## 25. Continuous integration and release

> **REQ-CI-001 (MUST)** — Platform matrix
> **Requirement:** CI MUST run tier 1 and tier 2 on Linux, macOS and Windows, and tier 3 on
> Linux under `xvfb-run -a`.
> **Acceptance:** A PR shows nine green checks (3 platforms × {unit, integration} plus UI).
> **Tests:** `CI-TST-001`, `UT-CI-001`

> **REQ-CI-002 (MUST)** — VS Code version matrix
> **Requirement:** Integration tests MUST run against `stable`, `insiders`, and the pinned
> `engines.vscode` minimum. An `insiders` failure MUST be reported but MUST NOT block a
> release, since it is a forward-compatibility signal.
> **Acceptance:** The workflow marks the insiders job `continue-on-error`.
> **Tests:** `CI-TST-002`, `UT-CI-002`

> **REQ-CI-003 (MUST)** — Git version matrix
> **Requirement:** Tier 2 MUST run against at least two git versions: the oldest supported
> and the newest available. The oldest supported version is git 2.25 and MUST be documented
> in the README.
> **Rationale:** flags such as `--update-refs`, `--pathspec-from-file`, `--ignore-revs-file`
> and `config --show-scope` have version floors, and the extension must degrade rather than fail.
> **Acceptance:** Running against the oldest git either passes or disables the dependent
> feature with a stated reason.
> **Tests:** `CI-TST-003`, `UT-CI-003`

> **REQ-CI-004 (MUST)** — Quality gates
> **Requirement:** A PR MUST NOT merge unless: type check passes, lint passes including
> every architectural lint rule in this document, all three tiers pass, coverage floors are
> met, `vsce package` succeeds with no unwaived warnings, the VSIX file-list snapshot
> matches, and the traceability report shows no uncovered MUST.
> **Acceptance:** Each gate is a required status check.
> The user's call: GitHub requires no status check and runs no check on a push or a pull
> request; only a pushed `v*` tag starts a workflow (the release). The
> gates are the same and run locally — `npm run check`, every CI integration label, the
> proposed-API variant and tier 3 — through `node tools/release-local.mjs`, which a release
> must pass.
> **Tests:** `CI-TST-004`, `UT-CI-004`

> **REQ-CI-005 (MUST)** — Release is tag-driven, one artifact
> **Requirement:** A release MUST be triggered only by a semver tag and MUST run the full
> matrix first. The `.vsix` MUST be built exactly once and reused for the release asset and
> for both registries — it MUST NOT be rebuilt between publishes.
> **Acceptance:** The release asset and, when the gate is on, both published artifacts have
> identical checksums.
> The full matrix is the local CI, `node tools/release-local.mjs`, on the commit before
> it is tagged. A pushed `v*` tag in the public repository starts the release workflow: it
> builds each `.vsix` once, validates and installs them, writes `SHA256SUMS`, attests them and
> creates the GitHub release with those files.
> **Tests:** `CI-PKG-005`, `UT-CI-005`

> **REQ-CI-006 (MUST)** — Performance regression gate
> **Requirement:** The performance budgets of [performance and scale](#22-performance-and-scale) MUST be
> measured in CI on a fixed runner class, and a regression beyond 20 % against the previous
> release MUST fail the build.
> **Acceptance:** An artificially slowed graph layout fails the gate.
> **Tests:** `CI-PERF-006`

> **REQ-CI-007 (SHOULD)** — Mutation testing on the safety core
> **Requirement:** The rewrite-safety predicate, the patch builder and the graph layout
> SHOULD be covered by mutation testing with a documented minimum mutation score.
> **Rationale:** these are the three modules where a silently wrong result destroys user
> data or misleads about history.
> **Tests:** `CI-TST-007`

> **REQ-CI-008 (MUST)** — Reproducible dependency install
> **Requirement:** CI MUST use `npm ci` against a committed lockfile.
> **Acceptance:** The CI install step runs `npm ci`, and fails if `package-lock.json` does
> not match `package.json`.
> **Tests:** `CI-TST-008`, `UT-CI-008`

## 26. Telemetry and privacy

> **REQ-TEL-001 (SHOULD NOT)** — Default to no telemetry
> **Requirement:** Telemetry SHOULD be disabled by default and require explicit opt-in.
> **Acceptance:** A fresh install sends nothing.
> **Tests:** `IT-TEL-001`
> **Correction:** the SHOULD is met by there being **no telemetry at all** — no reporter, no
> transport, no setting. "Disabled by default" is held structurally rather than by a default
> value, which is the stronger form of the same guarantee: there is no state in which it is
> enabled. See REQ-TEL-004.

> **REQ-TEL-002 (MUST)** — Honour the platform switch
> **Requirement:** If telemetry is implemented, it MUST check `vscode.env.isTelemetryEnabled`
> before every send and MUST react to `vscode.env.onDidChangeTelemetryEnabled`. It MUST NOT
> decide from the `telemetry.telemetryLevel` setting value alone.
> **Acceptance:** Disabling telemetry in VS Code stops all sends immediately.
> **Tests:** `UT-TEL-002`, `IT-TEL-002`

> **REQ-TEL-003 (MUST NOT)** — Never transmit repository content
> **Requirement:** Telemetry MUST NOT include file paths, file contents, branch names, tag
> names, commit messages, commit hashes, author names, email addresses, remote URLs, or
> hostnames.
> **Acceptance:** A test asserts every event payload against an allow-list of field names and
> value shapes.
> **Tests:** `UT-TEL-003`

> **REQ-TEL-004 (MUST)** — Disclose
> **Requirement:** The README MUST say, in one or two sentences, that the extension collects nothing, and name
> each use of the network other than git (host verification, Open Pull Request, Generate Commit Message) with
> the fact that it is off by default or runs only when the user starts it.
> **Acceptance:** The README's Privacy and network section holds that statement.
> **Tests:** `UT-TEL-004`
> amended from "state exactly what is collected, when, and how to disable it",
> with a `telemetry` and `usesOnlineServices` tag on any telemetry setting. There is no telemetry and no telemetry
> setting (`UT-TEL-002`, `UT-TEL-003` assert that no setting matches `/telemetry|usage|analytics/`), so the tag
> clause is dropped, and the long disclosure gives way to the short statement.

> **REQ-TEL-005 (MUST)** — Errors are local by default
> **Requirement:** Crash and error reporting MUST be surfaced locally in the Git console and
> the extension's output channel. Automatic remote error reporting MUST be opt-in and subject
> to the same content restrictions.
> **Acceptance:** A forced internal error appears in the Git console and the output channel;
> with remote reporting off, a test that refuses all sockets sees no connection attempt
> (`IT-TEL-005`'s second case forces an automatic fetch from a missing
> remote and checks the console, the output channel's log file and a recording, refusing
> `net.Socket.prototype.connect`).
> **Tests:** `IT-TEL-005`

## 27. Out of scope

Recorded explicitly so that "the reference implementation has it" is not later mistaken for a gap in this
specification.

| Reference capability | Why excluded |
|---|---|
| Local History | VS Code's Local History and Timeline already cover this; duplicating it would be a second, competing change journal. |
| Commit-time code inspection, reformat, optimise imports, cleanup | Requires a language service the extension does not have. Third-party linters remain reachable through Git hooks. |
| Tasks and Contexts, "Track context" on a changelist | An IDE-wide workflow feature unrelated to Git. |
| **Changelists** (`ChangesView.NewChangeList`, `.Move`, `.SetDefault`, `.Rename`) | Extension-invented grouping persisted outside Git, mutually exclusive with the staging area in the reference implementation itself. The Git index covers the need; invented state can be lost independently of the user's work. |
| **The shelf** (`ChangesView.Shelve`, `.ShelveSilently`, `ShelvedChanges.*`) | Duplicates stash with a store only this extension can read. Its one distinct capability — setting a *subset* aside — is served by patches ([REQ-SHV-020](#162-patches)), which `git apply` understands. |
| GitHub / GitLab pull-request tool window, `Open Pull Requests` | A separate product surface; well served by existing extensions. |
| AI-generated commit messages, AI conflict resolution | Deliberately excluded: the extension must be useful with no model available, and adding a model dependency changes its privacy posture. |
| Non-Git VCS backends | The reference implementation's VCS layer is generic; this extension is Git-only by design. |
| `Show Repository at Revision` full project reindex | The worktree of [REQ-HIS-020](#9-file-history-and-selection-history) is provided; a full language-service reindex of a historical tree is not. |
| Native merge-editor integration | Not addressable from a Marketplace extension ([REQ-ARC-012](#3-platform-constraints-and-architecture)). |
| Timeline view contribution | `registerTimelineProvider` is a proposed API and has been for five years. |

### 27.1 Deliberate departures from the reference implementation

Three requirements intentionally exceed the reference implementation. Each is called out
here so the divergence is a decision rather than a drift.

| Requirement | Departure | Reason |
|---|---|---|
| [REQ-BLM-006](#10-blame-annotate) | Support `blame.ignoreRevsFile` / `.git-blame-ignore-revs` | The reference implementation does not, and blame is unusable in a repository that has had a mass reformat. Verified absent from its message resources. |
| [REQ-BRN-032](#11-branches-tags-remotes-and-worktrees) | Expose a reflog-backed recovery view | The reference implementation exposes no reflog at all; recovery currently requires the command line. |
| [REQ-RWR-063](#14-history-rewriting) | Record a restore point before every rewriting operation | The reference implementation offers this for branch deletion only; extending it to every rewrite is cheap and removes the main class of unrecoverable mistake. |

## 28. Delivery plan

Work is built **core loop first** and sized to the reality of the budget it will be built
under: a single assistant session with a bounded token window. A work package that cannot be
finished inside one session becomes a half-finished tree someone else has to reconstruct, so
package size is a hard constraint here, not a guideline.

```mermaid
flowchart LR
    P0["P0 · Foundation<br/>10 packages<br/>no user-visible UI"]
    P1["P1 · Commit loop<br/>8 packages"]
    P2["P2 · Sync and branches<br/>7 packages"]
    P3["P3 · History surfaces<br/>9 packages<br/>first webview"]
    P4["P4 · Rewrite and conflicts<br/>7 packages"]
    P5["P5 · Hardening and release<br/>5 packages"]
    P0 --> P1 --> P2 --> P3 --> P4 --> P5
    P1 -.->|"v0.1 · daily driver"| R1["release"]
    P3 -.->|"v0.3 · replaces the log tools"| R2["release"]
    P4 -.->|"v0.5 · feature complete"| R3["release"]
    P5 -.->|"v1.0"| R4["release"]
```

### 28.1 Rules

> **REQ-DEL-001 (MUST)** — Every requirement carries a package
> **Requirement:** Every requirement in this document MUST be assigned to exactly one work
> package in [Work packages](#282-work-packages). A requirement with no package is not
> scheduled, and MUST be treated as unbuilt rather than as implied.
> **Acceptance:** The traceability report of [REQ-TST-002](#231-three-tiers) gains a package
> column with no empty cells. The check ignores `REQ-XXX-000`, which is the illustrative
> template in [Requirement format](#11-requirement-format) and not a requirement.
> **Tests:** `UT-DEL-001`

> **REQ-DEL-002 (MUST)** — A package fits one session
> **Requirement:** A work package MUST be scoped so that its implementation, its tests and
> its handover note fit inside one assistant session's context and token budget. The working
> ceiling is **20 requirements, 10 source files, and one architectural decision** per
> package. A package found to exceed it MUST be split before work starts, never abandoned
> midway.
> **Rationale:** the budget is per time window, so an overrun does not merely slow the work —
> it strands it until the window resets.
> **Acceptance:** No package in [Work packages](#282-work-packages) lists more than 20
> requirements.
> **Tests:** `UT-DEL-002`

> **REQ-DEL-003 (MUST)** — Every package ends green
> **Requirement:** A package is complete only when the tree type-checks, lints, passes every
> pre-existing test, and passes the tests the package itself added. A package MUST NOT be
> handed over with a failing build, a skipped test, or a `TODO` standing in for a requirement
> it claimed to satisfy.
> **Rationale:** the next session starts cold. A red tree costs it most of its budget before
> it can begin its own work.
> **Acceptance:** The handover note records the verification command and its outcome.
> **Tests:** `CI-DEL-003`

> **REQ-DEL-004 (MUST)** — Handover state lives in the repository
> **Requirement:** The repository MUST contain a delivery record recording, per package: its
> status, completion date, the requirements it satisfied, any decision it made that this
> document did not dictate, and what the next package needs to know. It MUST be updated as
> the final act of every package, in the same commit as the work. Completed sections MAY be
> kept under `docs/delivery/`, one file per top-level section, each listed in order in a
> History index in the delivery record; the handover state is the delivery record read together with the
> files its index lists. A package in a moved file is edited there; new stories and packages
> are appended to the delivery record, which stays the file whose last change travels with the last
> code change.
> **Rationale:** conversation history is not durable; the repository is. A session that reads
> the delivery record first needs nothing from its predecessor's transcript.
> **Acceptance:** the delivery record read with the files its History index lists names every
> package with a status, and a package's fields read the same before and after a move;
> the most recent commit that changes code also changes the delivery record or a per-branch delivery fragment; a newer
> commit that changes no code (a docs-only one with its own fragment, or the landing's fold) is not asked
> about (so a docs-only half of a halving search lands); a
> file under `docs/delivery/` missing from the index, or an index link to no file, fails
> `npm run check`.
> **Tests:** `UT-DEL-004`, `CI-DEL-004`

> **REQ-DEL-005 (MUST)** — Vertical slices, not layers
> **Requirement:** Each package MUST deliver something observable — a command that runs, a
> view that renders, a behaviour proven end to end. A package that only adds interfaces or
> scaffolding for a later package MUST be merged into that package instead.
> **Rationale:** a horizontal layer cannot be verified, so its defects surface two sessions
> later, when the budget to trace them is gone.
> **Acceptance:** Every package's exit criteria name at least one behaviour demonstrable in a
> running Extension Development Host, `WP-0.1` excepted.
> **Tests:** `UT-DEL-005`

> **REQ-DEL-006 (MUST NOT)** — No package spans a phase
> **Requirement:** A package MUST belong to exactly one phase, and phases MUST be completed
> in order. Work from a later phase MUST NOT be pulled forward, however cheap it looks.
> **Rationale:** the phase order encodes dependency — the rewriting operations of P4 are only
> safe on top of the guards and recovery points built in P0 and P1.
> **Acceptance:** Every work package in the table belongs to exactly one phase, and
> `UT-DEL-006` fails for a package listed under two phases or for one scheduled ahead of an
> unfinished earlier phase.
> **Tests:** `UT-DEL-006`

> **REQ-DEL-007 (MUST)** — Releasable at every phase boundary
> **Requirement:** At the end of each phase the extension MUST be installable and useful,
> with no half-built surface visible. Commands belonging to unbuilt phases MUST NOT be
> contributed at all, rather than contributed and failing.
> **Acceptance:** After P1 the extension installs from a `.vsix` and serves a day's
> committing with no dead menu entries.
> **Tests:** `IT-DEL-007`, `E2E-DEL-007`

> **REQ-DEL-008 (SHOULD)** — Record what it cost
> **Requirement:** Each handover note SHOULD record roughly how much of a session the package
> consumed, so later packages are resized from evidence rather than from the estimates below.
> **Acceptance:** the delivery record carries a cost line per completed package.
> **Tests:** `UT-DEL-008`

### 28.2 Work packages

The count column is the scheduled load; [REQ-DEL-002](#281-rules) caps it at 20.

| Package | Scope | Requirements | n |
|---|---|---|---|
| **P0 — Foundation** | | | |
| `WP-0.0` | Delivery scaffolding: the delivery record, the traceability generator, the package-coverage check | DEL-001…008 | 8 |
| `WP-0.1` | Repo skeleton, manifest, esbuild, `tsc`, the architectural lint rules, settings plumbing, the command and context-key surface | ARC-011…013, ARC-020, ARC-024, ARC-040…043, SET-001…004, SET-011…012, CMD-001…003 | 18 |
| `WP-0.2` | Git process layer: spawn, stream, cancel, environment, serialisation, redaction | ARC-021…023, ARC-025, GIT-020…025 | 10 |
| `WP-0.3` | Repository discovery and the JSON registry | GIT-001…007 | 7 |
| `WP-0.4` | Unified working set: path space, innermost-wins, operation fan-out | GIT-030…036 | 7 |
| `WP-0.5` | State model, `.git` watchers, debounced refresh, in-progress detection | GIT-010…013 | 4 |
| `WP-0.6` | Git console, notifications, progress, cancellation | TW-010…012, NTF-001…004, NTF-010…012, NTF-020 | 11 |
| `WP-0.7` | Tool window containers, repository scope, status bar | ARC-001…003, TW-001…005, EDT-010…013 | 12 |
| `WP-0.8` | Test tiers, the unit-tier rules, the fixture builders, fault injection | TST-001…003, TST-010…014, TST-040…044, TST-050…052 | 16 |
| `WP-0.9` | Integration and UI runners, CI matrix, quality gates, packaging smoke test | TST-020…024, TST-030…033, CI-001…005, CI-008, PKG-001…005 | 20 |
| **P1 — Commit loop** → **v0.1** | | | |
| `WP-1.1` | Changes tree: unified path grouping, status decoration, checkboxes | CMT-001…003, CMT-010…015 | 9 |
| `WP-1.2` | Staging: staged and unstaged sections, stage/unstage, three-way staged comparison | CMT-020…022 | 3 |
| `WP-1.3` | Diff plumbing: virtual documents, `vscode.diff`, the comparison commands | DIF-001…005, DIF-010…012 | 8 |
| `WP-1.4` | Partial commit: hunk and line inclusion, atomic patch construction | CMT-030…032 | 3 |
| `WP-1.5` | Commit message: history, template, sign-off, amend, signing status, generated message | CMT-040…043, CMT-045…048 | 8 |
| `WP-1.6` | Commit execution, guards, hooks, rollback | CMT-050…058, CMT-060…061 | 11 |
| `WP-1.7` | Multi-repository commit and its reporting | CMT-070…075 | 6 |
| `WP-1.8` | Editor gutter, Explorer decorations, `.gitignore`, the Git menu and its contribution points | EDT-001…005, EDT-020…022, EDT-030…031, EDT-040…041, CMD-010…011 | 14 |
| `WP-1.9` | Remediation of defects found in use: working-tree refresh, per-section staging state, the staged-change actions, the inline change widget, Explorer ignore actions — and the P1 defects that block [REQ-DEL-007](#281-rules) | GIT-014, CMT-023, EDT-006…007, EDT-032, CMD-013 | 6 |
| `WP-1.10` | Amendments settled at the P1 close: the checkbox states, a traceability gate that fails, and a coverage denominator that is the product | CMT-024, TST-025…026 | 3 |
| **P2 — Sync and branches** | | | |
| `WP-2.1` | Fetch, auto-fetch, tag modes, pull | SYN-001…003, SYN-010…011 | 5 |
| `WP-2.2` | Update Project and Update Info | SYN-020…023 | 4 |
| `WP-2.3` | Push, protected branches, safe force push, rejection handling | SYN-030…037, SYN-040…041 | 10 |
| `WP-2.4` | Branches popup: sections, search, favourites, grouping, per-branch actions | BRN-001…007 | 7 |
| `WP-2.5` | Create, checkout, smart checkout, delete, restore, reflog recovery | BRN-010…013, BRN-020…024, BRN-030…032 | 12 |
| `WP-2.6` | Tags, remotes, worktrees, all-roots operations | BRN-040…041, BRN-050…052, BRN-060…063, BRN-070 | 10 |
| `WP-2.7` | Merge, rebase, cherry-pick, revert — the non-rewriting paths | APL-001…003, APL-010…013, APL-020…024, APL-030…033 | 16 |
| **P3 — History surfaces** → **v0.3** | | | |
| `WP-3.1` | Graph layout engine, pure and unit-tested, no UI | LOG-001…002 | 2 |
| `WP-3.2` | Webview shell: CSP, message protocol, theming, Lit and canvas, in-webview menus | ARC-010, ARC-030…034, CMD-012, LOG-003…009 | 14 |
| `WP-3.3` | Columns, commit details, changed-files pane, diff preview | LOG-020…023, LOG-050…053, LOG-060…063, LOG-070 | 13 |
| `WP-3.4` | Filters, branch visibility picker, highlighters, navigation | LOG-030…036, LOG-040, LOG-080…082 | 11 |
| `WP-3.5` | Incremental loading, the commit index, refresh | LOG-100…104 | 5 |
| `WP-3.6` | Log context menus: commit, ref chip, enablement matrix | LOG-090…092 | 3 |
| `WP-3.7` | File history, **history for selection**, repository at revision, open on remote | HIS-001…007, HIS-010…013, HIS-020…021, EDT-050…051 | 15 |
| `WP-3.8` | Blame: annotation column, options, `ignoreRevsFile`, interaction | BLM-001…006, BLM-010…015 | 12 |
| `WP-3.9` | Diff options, external tools, the three-way viewer | DIF-020…023, DIF-030…031 | 6 |
| `WP-3.10` | Fixes of defects found in use: changed-file activation, menu dismissal and fit, selection scope | LOG-105…106, CMD-032…033 | 4 |
| `WP-3.11` | History discoverability and pinned tabs; log row and details presentation; selection clearing; searchable lists | HIS-022…024, LOG-107…110, TW-013 | 8 |
| **P4 — Rewrite and conflicts** → **v0.5** | | | |
| `WP-4.1` | The safety predicate and recovery points — **lands before any rewrite** | RWR-060…063 | 4 |
| `WP-4.2` | Revert Commit, Undo Commit, Drop Commits, Reset | RWR-001…004, RWR-010…011 | 6 |
| `WP-4.3` | Reword, amend, squash, fixup | RWR-020…023, RWR-030…031 | 6 |
| `WP-4.4` | Interactive rebase editor and the todo it drives | RWR-040…047, RWR-050…051 | 10 |
| `WP-4.5` | Conflicts list, accept ours/theirs, contextual framing | CNF-001…005, CNF-030…031 | 7 |
| `WP-4.6` | The merge view's counts, actions and exit guards, and in-editor conflicts (the view itself is WP-5.51) | CNF-010…018, CNF-020…021 | 11 |
| `WP-4.7` | Stash and patches | SHV-001…007, SHV-020…023 | 11 |
| **P5 — Hardening and release** → **v1.0** | | | |
| `WP-5.0` | VCS operations popup (the optional keymap profile withdrawn, REQ-CMD-030) | CMD-020, CMD-030…031 | 3 |
| `WP-5.1` | Accessibility: keyboard, focus, screen reader, contrast | A11Y-001…006 | 6 |
| `WP-5.2` | Theming and localisation | A11Y-010…011, A11Y-020…022 | 5 |
| `WP-5.3` | Performance budgets and the regression gate | PERF-001…011, CI-006…007 | 13 |
| `WP-5.4` | Packaging, distribution, walkthrough, docs, telemetry posture, settings-catalogue audit | PKG-010…013, PKG-019…026, PKG-030…031, TEL-001…005, SET-010 | 20 |
| `WP-5.5` | The details pane returns its space | LOG-111 | 1 |
| `WP-5.6` | Comparison entry points: the log's and history's own selection, and a visible failure when there is none | DIF-040…041 | 2 |
| `WP-5.7` | History: deleted files, revision diffs, two-revision compare, the right repository, leaving a browsed revision | HIS-025…029 | 5 |
| `WP-5.8` | A multi-file change's files in the Changes view, and applying part of it | DIF-042…043 | 2 |
| `WP-5.9` | Amendments settled at the P4 close: what the `untrusted` label can actually assert | TST-027 | 1 |
| **§29.2**, scheduled into P5 — see [§29.2](docs/requirements/field-batches.md#292-views-that-reload-title-bars-that-are-words-and-where-the-panels-live) | | | |
| `WP-5.10` | Title-bar actions become icons with tooltips, across Repositories, Worktrees and Commit | TW-015 | 1 |
| `WP-5.11` | Views that reload when nothing changed: one cause, four symptoms | GIT-037, TW-014 | 2 |
| `WP-5.12` | The repository row: its own action menu, and the branch as a control | TW-016…017 | 2 |
| `WP-5.13` | Container homes and the default arrangement the extension establishes itself | TW-018…019 | 2 |
| `WP-5.14` | A file chosen inside a commit opens that file's history | HIS-030 | 1 |
| **§29.3**, scheduled into P5 — see [§29.3](docs/requirements/field-batches.md#293-the-two-containers-as-one-the-logs-missing-actions-and-the-projects-to-test-against) | | | |
| `WP-5.15` | The log's rows that do nothing: a file's revision actions, and a canvas over a control (`HIS-031` withdrawn as a duplicate of `HIS-026`, and kept here so the id stays claimed) | HIS-031, LOG-112…113 | 3 |
| `WP-5.16` | Manual test projects: a braided history, a 300-repository swarm, and a real upstream clone | TST-053 | 1 |
| `WP-5.17` | Git and Commit as one tool window, and the log showing the repositories that are selected | TW-020…021 | 2 |
| `WP-5.18` | History as an accordion: a webview, an inline diff per revision, and cherry-pick or revert by change or by line | HIS-032 | 1 |
| **§29.4**, scheduled into P5 — see [§29.4](docs/requirements/field-batches.md#294-the-graph-takes-the-whole-row) | | | |
| `WP-5.19` | The log at the scale the test projects have: a graph column that scrolls on its own, and a Repositories pane that stops taking half the panel | LOG-114, TW-022 | 2 |
| **§29.5**, scheduled into P5 — see [§29.5](docs/requirements/field-batches.md#295-a-three-millisecond-query-behind-an-eighteen-second-one) | | | |
| `WP-5.20` | What the user clicked resolves first, and one waiting pattern for everything that is still resolving | PERF-012, NTF-013 | 2 |
| **§29.6**, scheduled into P5 — see [§29.6](docs/requirements/field-batches.md#296-the-menu-on-a-changed-file-and-the-commands-nobody-has-clicked) | | | |
| `WP-5.21` | The Commit window's menu: a click that opens the diff, entries that say what they do, and a test for every command a user can reach | CMT-025…026, HIS-033, DIF-044, TST-054 | 5 |
| `WP-5.22` | Blame worth reading: one annotation per run, an author's own colour, the hash and time behind settings, and the signature visible in the log | BLM-020…024, LOG-115 | 6 |
| `WP-5.23` | Selecting two commits in the log, and the comparison that has been waiting for it | LOG-116…117 | 2 |
| **§29.7**, scheduled into P5 — see [§29.7](docs/requirements/field-batches.md#297-the-hunk-menu-that-does-not-know-which-way-the-change-goes) | | | |
| `WP-5.24` | The hunk menu in a two-revision comparison: one direction offered rather than both, and a change already in the tree told as much | DIF-045…046 | 2 |
| **§29.8**, scheduled into P5 — see [§29.8](docs/requirements/field-batches.md#298-five-reports-against-v030-and-three-of-them-are-already-built) | | | |
| `WP-5.25` | The remote commands reach a menu, and the Commit container stops borrowing a checkmark | EDT-052, PKG-027 | 2 |
| `WP-5.26` | Blame that leaves the code where it is, and a colour per author without a settings hunt | BLM-025 | 1 |
| `WP-5.27` | The log's filters get a way in: a picker per dimension, several values each, and an icon apiece | LOG-118 | 1 |
| `WP-5.28` | Sixty-nine settings in groups, with the ones anyone changes first | SET-013 | 1 |
| **§29.9**, scheduled into P5 — see [§29.9](docs/requirements/field-batches.md#299-three-more-against-v030-and-one-of-them-may-already-be-fixed) | | | |
| `WP-5.29` | The Repositories view gets an order, and a changed row says which repository it came from | TW-023, GIT-038 | 2 |
| `WP-5.30` | Branching from the changes tree, in the repositories the changes belong to | BRN-071 | 1 |
| `WP-5.31` | A file open before discovery finished is followed once it can be | HIS-034 | 1 |
| **§29.10**, scheduled into P5 — see [§29.10](docs/requirements/field-batches.md#2910-verification-as-the-host-sees-it) | | | |
| `WP-5.32` | Verification as the hosting service reports it, and the first network call this extension makes | LOG-119 | 1 |
| **Stress pass**, scheduled into P5 — against v0.4.0 | | | |
| `WP-5.33` | A stress pass at field scale, and the findings it produces | TST-055 | 1 |
| `WP-5.34` | A ceiling that stops a walk offers the way past it | GIT-039 | 1 |
| **§29.11**, scheduled into P5 — see [§29.11](docs/requirements/field-batches.md#2911-four-reports-against-v050-and-two-of-them-are-one-bug) | | | |
| `WP-5.35` | Four reports against v0.5.0, and the two silent ones are the same mistake | HIS-035, BLM-026…028 | 4 |
| **The stress pass's own findings** — see [the stress pass](docs/requirements/field-batches.md#2912-the-stress-pass-finds-its-own--a-process-is-not-free-and-nothing-counted-them) | | | |
| `WP-5.36` | A refresh is one process, where it was five | PERF-013 | 1 |
| **§29.13**, scheduled into P5 — see [§29.13](docs/requirements/field-batches.md#2913-the-log-that-rebuilds-itself-in-front-of-you) | | | |
| `WP-5.37` | Reopening the log paints what it last drew | LOG-120 | 1 |
| `WP-5.38` | Annotations follow the document, not the editor instance | BLM-029 | 1 |
| `WP-5.39` | Background git yields to foreground git | PERF-014 | 1 |
| **§29.14**, scheduled into P5 — see [§29.14](docs/requirements/field-batches.md#2914-the-menu-rows-that-can-only-be-read) | | | |
| `WP-5.40` | A menu row names a command that exists, and a chip's action is told which ref it was opened on | LOG-121, BRN-033 | 2 |
| `WP-5.41` | Publishing part of a branch, and publishing onto one nobody checked out | SYN-038…039 | 2 |
| **§29.15**, scheduled into P5 — see [§29.15](docs/requirements/field-batches.md#2915-staging-where-the-change-is-and-a-menu-that-knows-which-repository-it-is-in) | | | |
| `WP-5.42` | Staging by selection from inside the diff, and the alignment the native editor cannot draw | DIF-047…049 | 3 |
| `WP-5.43` | The merged version goes in the middle, with an arrow from each side | CNF-019 | 1 |
| `WP-5.44` | What the pull button does when nobody opens the dialog | SYN-042 | 1 |
| `WP-5.45` | The Explorer's whole Git menu, acting on the repository the file belongs to | EDT-053…054 | 2 |
| **§29.16**, scheduled into P5 — see [§29.16](docs/requirements/field-batches.md#2916-two-artifacts-from-one-source-and-staging-what-is-selected) | | | |
| `WP-5.46` | Two artifacts from one source, each packaged and tested every time | ARC-014, CMD-014, PKG-028, TST-056 | 4 |
| **The functionality reference**, scheduled into P5 — see REQ-TST-057 | | | |
| `WP-5.47` | A functionality reference the build keeps true | TST-057 | 1 |
| **The side-by-side three-pane comparison**, scheduled into P5 — see [the three-pane comparison](#85-the-three-pane-comparison) | | | |
| `WP-5.48` | Three columns that align, link and scroll together, in the editor's font and theme, and an external diff tool when chosen | DIF-050…062 | 13 |
| `WP-5.49` | Every comparison in the side-by-side view, editable on the working-tree side, with the side-by-side view's block arrows staging and discarding through git; native as the fallback | DIF-070…076 | 7 |
| `WP-5.50` | A Compare view with its own activity-bar icon for every multi-file review | DIF-080…081 | 2 |
| `WP-5.51` | Conflicts in the three-way merge view: one tab, two sides and an editable merged column, syntax-coloured as in the editor | CNF-040…044 | 5 |
| `WP-5.52` | Incoming commits drawn hollow in the graph, and fetching in the background by default | LOG-122, LOG-123 | 2 |
| `WP-5.53` | GongJuBao's views everywhere in VS Code, asked once on first install | DIF-090, DIF-091, DIF-092, TW-030, SET-020 | 5 |
| **Agent tooling**, scheduled into P5 — see REQ-TST-058 | | | |
| `WP-5.54` | Agent tooling: test output read as failures and a summary | TST-058 | 1 |
| `WP-5.56` | Agent tooling: the code map, generated | TST-060 | 1 |
| `WP-5.59` | A git read has a deadline, and a stall says what it waited on | GIT-040 | 1 |
| `WP-5.58` | Dump Diagnostics: a snapshot of what the extension waits on | ARC-044 | 1 |
| **Object formats, Scalar and the repository's own pages**, scheduled into P5 — see [object formats, Scalar, shallow and sparse repositories](#45-object-formats-scalar-shallow-and-sparse-repositories) and [the repository settings page](#193-the-repository-settings-page) | | | |
| `WP-5.60` | SHA-256 and reftable: no hash width or ref-file read anywhere, Init and Clone offer the formats, a tier 2 label, Git 3.0 readiness | GIT-050…055 | 6 |
| `WP-5.66` | Upgrade a SHA-1 repository to SHA-256: convert, verify, swap in place, backup kept and restorable | GIT-056 | 1 |
| `WP-5.61` | Scalar: register, unregister, reconfigure, run maintenance, a mark in the Repositories view, Clone with Scalar | GIT-060…062 | 3 |
| `WP-5.62` | Unshallow in the repository's context menu | GIT-070 | 1 |
| `WP-5.63` | The sparse checkout tree: three states, Confirm and Cancel over the content, a preview that protects local files, a tree that scales | GIT-080…085 | 6 |
| `WP-5.64` | The repository settings page, part one: every key with its scope and origin, edits collected, Save shown as old → new, stale and untrusted refusals, secrets masked | SET-030…035 | 6 |
| `WP-5.65` | The repository settings page, part two: explanations from the installed git with links, and the Scalar section | SET-036, SET-037 | 2 |
| `WP-5.67` | The WSL companion: the theme and grammars read on the local side, every answer checked (S1 to S3 landed; S4 grouped plans and S5 to S8 the dry run in progress) | ARC-045 | 1 |
| `WP-5.68` | Blame in the columns of a comparison and in the merge view: per-view toggle, the lines in conflict annotated since the merge base | BLM-030, BLM-031 | 2 |
| `WP-5.69` | The commit window's Resolve Conflicts row: walk the conflicted files with Save and Stage, then Continue the operation | CNF-032, CNF-033 | 2 |
| `WP-5.70` | Open a bare repository: Add… accepts it, every call with `--git-dir=`, the features that apply and those that do not, the row says so (not started) | GIT-057 | 1 |
| **Review mode**, scheduled into P5 — see [review mode](docs/requirements/field-batches.md#2917-review-mode) | | | |
| `WP-5.71` | Review mode: every history-changing git command shown on a page and run only on Continue, exactly as shown (S1 to S3 landed; S4 grouped plans and S5 to S8 the dry run in progress) | RVW-001…015 | 15 |
| **§29.18** — see [§29.18](docs/requirements/field-batches.md#2918-reports-of-2026-10-28-to-2026-10-30) | | | |
| `WP-5.72` | The commit window: expanded Changes, row icons and hover actions, hide, stash from a row, the message box and the choice of `.gitignore` (hide, stash and the message box approved, the rest draft) | CMT-080…084, EDT-060 | 6 |
| `WP-5.73` | The rebase and conflict flow: the default base, the options named, a refused Continue explained, a run that goes through (CNF-050, CNF-051 approved, the rest draft) | APL-040, APL-041, CNF-050, CNF-051 | 4 |
| `WP-5.74` | The review page: Continue answers at once, the width, the icons, highlighted boxes, a list of files (draft) | RVW-020…024 | 5 |
| `WP-5.75` | The welcome page: the review-mode control, and opening after an update or enabling (SET-041 approved, SET-040 draft) | SET-040, SET-041 | 2 |
| `WP-5.76` | The log: visible loading, the menu, boxed file statuses, Compare with Remote (LOG-130 approved, the rest draft) | LOG-130…133 | 4 |
| `WP-5.77` | The diff: the changed words stand out, the toolbar as icons, Ctrl+F, centred blame names, staging by checkbox (Ctrl+F, centred blame names, Not Committed Yet and staging by checkbox approved, the rest draft) | DIF-100…103, BLM-032, BLM-033 | 6 |
| `WP-5.78` | Worktrees as a view beside Repositories (draft) | TW-031 | 1 |
| `WP-5.80` | Diff and merge colours by kind: removed red, changed blue, added green, a conflict orange (approved) | DIF-105 | 1 |
| `WP-5.81` | Switching a diff or a merge between VS Code's editor and this extension's view | DIF-104 | 1 |
| `WP-5.82` | Local changes in the way of a branch switch, as a page with a choice per file | BRN-025 | 1 |
| `WP-5.83` | Worktrees with their nested repositories: the Create Worktree page, sparse by folder, and Delete with nested worktrees | BRN-064, BRN-065 | 2 |
| `WP-5.84` | Add Selection to Chat from the side-by-side diff (A) | DIF-106 | 1 |
| `WP-5.85` | The find widget of the diff and merge tabs: replace, Find in Selection, the matches on the change map (A) | DIF-110…112 | 3 |
| `WP-5.86` | The review page's expected result per command, from its arguments | RVW-025 | 1 |
| `WP-5.87` | Word wrap in the diff and merge tabs: the setting per file and language, Alt+Z for the session (1A 2B 3A) | DIF-107 | 1 |
| `WP-5.88` | The welcome page after every update, with a box to stop it, Start here at the top, and the settings grouped by area (1B 2A 3C 4A) | SET-042 | 1 |
| `WP-5.89` | GongJuBao Settings: every setting on one page, edited in place per storage tab, searched and filtered, with where each value comes from and what an update changed (A and C) | SET-043 | 1 |
| `WP-5.90` | A Branches view below Repositories: Local, origin and the server's branches, the selection as the Log's filter, the popup's actions and five new ones; every page's script and stylesheet inline | BRN-080…083, ARC-035 | 5 |
| `WP-5.91` | Ignore a revision in blame from a Log or History row: appended to the ignore-revs file or for the session, the annotations re-run, the listed commits marked (1 2B 3A) | BLM-034 | 1 |
| `WP-5.92` | The Branches view's title bar (Search Branches; Refresh, Ask the Server Again, New Branch…, Group by Prefix under …), a detached HEAD row, *gone* as a FileDecoration, and Fetch This Branch and Update on the selection | BRN-084…086 | 3 |
| `WP-5.93` | The Changes view as a webview: the rows, menus, keys and screen reader of the tree, Staged on a tinted band with a line under it, ✓ and –, a partly staged file once under Staged (1B 2C 3 4, B) | CMT-090…093 | 4 |
| `WP-5.94` | The test report: every tier's results as JSON, a self-contained HTML page and a Markdown summary with mermaid charts, attached to each release and in its notes; the README links to the releases | TST-062 | 1 |
| `WP-5.95` | Change Sparse Folders… on a linked worktree: folders added and removed, a full worktree made sparse, nested repositories added as Create adds them, Apply refused while work would leave the disk (1B 2A 3A) | BRN-069 | 1 |
| `WP-5.96` | A compact Log graph: links longer than six rows as arrows, lanes packed per row, HEAD's first-parent chain whole in column 0, the selected commit's links kept; a Compact toggle after Match Case and Log: Toggle Compact Graph | LOG-134 | 1 |
| `WP-5.97` | Copy Branch Name on a repository's menu in the Repositories view and on the Log's branch chips | BRN-087 | 1 |
| `WP-5.98` | The user's editor keys in the diff and merge tabs: Select All, Undo/Redo, Go to Top/Bottom, Delete Line, Add Selection to Next Find Match, copy/move/insert/indent/comment line on the keys the user's Keyboard Shortcuts hold, each handled once, live; the three-pane view's Ctrl+D/Ctrl+E dropped (1B 2A 3B) | DIF-113 | 1 |
| `WP-5.99` | Branches and Worktrees as pages on the Changes view's tree page: a click, Space or Enter chooses a row and unchooses it, the chosen rows shaded; the Log's header names the worktree that scopes the window (1 C 2 B 3 A) | BRN-088, LOG-135 | 2 |
| `WP-5.100` | One copy of the tests' VS Code builds for every checkout: tier 2 on a shared download, tier 3's extest build linked into each run's storage | TST-063 | 1 |
| `WP-5.101` | Compare with Branch or Tag in a Compare view of its own: stacked ref ↔ working-tree roots under Changes, a folder narrowing its root, untracked files left out, its own tree/list toggle, live; the Changes view's Compared section goes | DIF-114 | 1 |
| `WP-5.102` | The keybinding notice tells only of bindings that can take a key from us: the user's file and other extensions, not VS Code's own | DIF-115 | 1 |
| `WP-5.103` | Generate says why when it writes nothing, and is a split button: Select Model… and Default Prompt… beside it | CMT-094 | 1 |
| `WP-5.104` | In review mode a commit's hooks run on the page's Resume; Continue waits for them and stays off when one failed | CMT-095 | 1 |
| `WP-5.105` | The tree pages draw in linear time, keep one message, skip hidden draws and window their rows; Compare lists again on every refresh | PERF-015 | 1 |
| `WP-5.106` | Conflicts section, operation header, the merge editor switch always shown, Modify Commit, a question before staging a file with conflict markers | CNF-034…036, RWR-005, RWR-064 | 5 |
| `WP-5.107` | Read-only columns of the diff, merge and three-pane tabs: focusable and unchangeable, Select All and Copy take their text, never the page, and a contributed tint marks them | DIF-116, DIF-117 | 2 |
| `WP-5.108` | A slow refresh finishes under a stream of edits, and Refresh Changes does what `git status` in a terminal does | GIT-086 | 1 |
| `WP-5.109` | The merge view's Save in sight while conflicts remain; it writes the open conflicts as markers, and the view resumes from that file | CNF-047 | 1 |
| `WP-5.110` | Every right-click menu is VS Code's own; a button's drop-down takes its look | CMD-034 | 1 |
| `WP-5.111` | A changed block's lines compared with the lines they became, only what changed marked | DIF-108 | 1 |
| `WP-5.112` | Pull All Repositories | SYN-012 | 1 |
| `WP-5.113` | The New Branch box fixes the name as it is typed: a space to `-`, every other character git refuses to `_` | BRN-014 | 1 |
| `WP-5.114` | Sign-off signs the commit, never the message field; off by default, `gongjubao.signOffCommits` starts it ticked | CMT-044 | 1 |
| `WP-5.115` | Open on Remote on a self-hosted server named by its URL, one link per forge; Bitbucket Server with every selection | EDT-055 | 1 |
| `WP-5.116` | Fetch and pull over all repositories in parallel, `parallelSyncJobs` (4) at a time | SYN-013 | 1 |
| `WP-5.117` | The Changes page draws no box: + and − stage, Space still does; a partly staged file on Staged's band in the modified colour, with a mark and the hover *(partly staged)*; the rows show Stage, Unstage, Stash, Rollback and Delete… while git still works | CMT-096 | 1 |
| `WP-5.118` | Staging in the Changes view keeps the rows in view where they are, on the redraw and on the next click; the focus goes to the next row | CMT-097 | 1 |
| `WP-5.119` | VS Code's agent checkpoint commits (`refs/agents/*`, `refs/sessions/*/checkpoints/*`) hidden in the Log; `gongjubao.log.showAgentCheckpoints` shows them | LOG-136 | 1 |
| `WP-5.120` | Open Commit on Remote and Copy Commit Link from the Log, the History and blame, on the hosts and settings of Open on Remote (part 1) | EDT-056 | 1 |
| `WP-5.121` | Open Pull Request for a commit: offline from the commit's or its merge's message in the host's forms, then the Bitbucket Server, GitLab or Gitea API with a token for that https origin (part 2) | EDT-057 | 1 |
| `WP-5.122` | Signatures checked against keys the settings name: SSH allowed signers (a path or the lines) added to the user's own, and GPG public key files in the extension's own keyring for what the user's keyring cannot check, for its own signature reads only; in a remote window the companion 1.2.0 reads the key files its own settings name | LOG-137 | 1 |
| `WP-5.123` | Diff and merge writes show that they run: the busy indicator and the write controls off from the press until the redraw, a press while busy refused; off while another GongJuBao git command runs in the repository; the continue after the last merged file in the status bar | DIF-118, DIF-119, CNF-053 | 3 |
| `WP-5.124` | A running commit or push is visible while it runs: the Git console writes a mutation's queued and started lines, its stderr (hook output, `--progress` at its latest value) and its stdout when no caller reads it, as they come; the git progress notifications show the seconds and *Show Git Console*, and Commit can be cancelled (option A) | TW-032 | 1 |
| `WP-5.125` | A save from the diff and merge views runs VS Code's save participants (`editor.formatOnSave`, `editor.codeActionsOnSave`, the `files.*` save settings); a merged text with conflict markers left is written as it is | DIF-120, CNF-054 | 2 |
| `WP-5.126` | Open File from a Changes row and from the diff: Open File (Show Local Version) as the first inline icon of a file row with a working-tree file; Open File in the side-by-side diff's title bar, left of the switch button, at the diff's cursor line | CMT-098, DIF-121 | 2 |
| `WP-5.127` | Stage the rest of a Staged folder: a Staged folder or section with a partly staged file below it shows + and stages those files fully, never `git add` on a fully staged file | CMT-099 | 1 |
| `WP-5.128` | A filtered view says so: the Log's toolbar and column header tinted in the filter type's colour (the filtered colour for several types), its chips in their type's colour; a tinted strip in words above the rows of Changes and Branches; the Repositories search as the tree's message; the state as text for a screen reader | TW-033 | 1 |
| `WP-5.129` | The staging diff follows the index and shows all changes or only the unstaged ones: every change of the index redraws an open diff (REQ-DIF-103 amended); the Unstaged Changes Only toggle right after Blame | DIF-122 | 1 |
| `WP-5.130` | A pull with rebase over several repositories is one run: the state of each recorded before it starts, every conflict listed together, Continue only with none left, Cancel puts every repository back | SYN-014 | 1 |
| `WP-5.131` | A branch on its remote and its pull request (open one found as a commit's is, else the create page) from a Repositories row and a Log branch chip; the Commit icon counts the changes as Source Control does | EDT-058, CMT-100 | 2 |
| `WP-5.132` | A filter removed keeps the selected commit selected and in view, loading rows to it when it is further down; the keyboard focus and the screen reader's selected row follow it | LOG-138 | 1 |
| `WP-5.133` | Restricted Mode contacts no remote, runs no submodule's program and runs only an allow-list of reads; a git older than its line's security release is named once at start | GIT-087 | 1 |
| `WP-5.134` | Agent tooling: a dependency report of updates, audit findings and GitHub Actions pins, read-only | TST-064 | 1 |
| `WP-5.135` | Diff blocks continuous, rounded and in VS Code's diff colours: a changed line in its side's colour, a line in no pair coloured whole, marks the full line height, 4 px corners at a block's ends (REQ-DIF-100, 105, 108 amended) | DIF-123 | 1 |
| `WP-5.136` | The Log's Repository column names a repository once per run of its rows, with one unbroken bar in the Repositories view's colour, and pins the top run's name while it scrolls | TW-034 | 1 |
| `WP-5.137` | Compare with Worktree…: a file against its copy on disk in another worktree of the repository, uncommitted changes included, in the side-by-side view, next to Compare with Branch or Tag… | DIF-124 | 1 |
| `WP-5.138` | Compare with Worktree… on a folder or the repository: a Compare view root of what differs from the same folder of another worktree, both read from disk | DIF-125 | 1 |
| `WP-5.139` | Repository roots in the Changes view: two layouts (sections first, repository first) switched in the view's `…` menu, a root row per repository with changes (name in the repository's colour, branch, ↓behind ↑ahead, change count), also with one repository; no repository name on a file row; `changes.groupByRepository` removed | CMT-101, CMT-102 | 2 |
| `WP-5.140` | One colour for a repository in every view that names it (a branch: by its kind, on a Log chip); a colour bar down a root's rows and the root pinned at the top while its rows scroll, in both layouts | CMT-103, CMT-104, CMT-105 | 3 |
| `WP-5.141` | The compact graph draws at most 5 columns, the rest in one grey bundle with stacked arrowheads, a hover and a menu of the commits at its ends; the Repository column hidden from the Log's column menu | LOG-139, LOG-140 | 2 |
| `WP-5.142` | Links in the text of a comparison: Ctrl+click (Cmd+click on macOS) on an http or https link in the side-by-side, three-pane and merge views opens it | DIF-126 | 1 |
| `WP-5.143` | A file filter in the Changes view, by glob or part of the path; an action on the rows, Stage All and Stash All take the shown files, also under Filter by Conflicted File | CMT-106 | 1 |
| `WP-5.144` | Apply Stash in the menu of the stash row of the Log (`SHV-008` withdrawn before the release) | SHV-008 | 1 |
| `WP-5.145` | The Stashes tab of the Changes view: the stashes with their files, a file compared with the local one, Apply, Pop, Drop and Apply Selected Files | SHV-009, SHV-010, SHV-011 | 3 |
| `WP-5.146` | Always Take Incoming on a file, folder or pattern of the Changes view: an update, pull, merge or rebase takes the incoming version of a marked file that git cannot combine, and a copy of the local one is kept | CMT-110, SYN-043, SYN-044 | 3 |
| `WP-5.147` | The stash entries are not in the Log | LOG-141 | 1 |
| `WP-5.148` | The changes of all files as one list: in a diff from the Changes view, Next Change, Previous Change and Space go on to the next or previous file | DIF-127 | 1 |
| `WP-5.149` | The current change is marked in the two-column comparison: a frame in both columns, the band outlined, bold line numbers, a tag with the state and what Space does | DIF-128 | 1 |
| `WP-5.150` | A long line does not stop the comparison: a changed line over 10 000 characters is marked whole, not compared within, and the status says so | DIF-129 | 1 |
| `WP-5.151` | Rollback started in the Changes view asks over that view, by keyboard; elsewhere in the modal dialog | NTF-021 | 1 |
| `WP-5.152` | Agent tooling: the label `insiders` runs with the upcoming git and its breaking changes, as a signal | TST-065 | 1 |

**Safety-critical in that group:** the settings writes (REQ-SET-032, REQ-SET-033), the sparse apply (REQ-GIT-083, REQ-GIT-084) and the Unshallow fetch (REQ-GIT-070) and the SHA-256 upgrade swap (REQ-GIT-056) change a user's repository; each git operation they run is proven against real repositories before it ships, in `WP-5.60` and `WP-5.61` too.

### 28.3 Handover note format

The delivery record carries one entry per package, in a fixed shape so a cold session can read the
last entry and start without reconstructing anything:

```markdown
## WP-1.6 — Commit execution, guards, hooks, rollback
Status:   done
Date:     2026-09-14
Covers:   REQ-CMT-050…058, REQ-CMT-060…061
Verified: npm run check && npm test  →  412 passing, 0 failing, 0 skipped
Decided:  Hook stderr goes to a dedicated output channel, not a notification — hook output
          routinely exceeds what a notification will show, and REQ-CMT-057 forbids truncating.
Next:     WP-1.7 needs the per-repository executor in src/core/commit/executor.ts. It already
          takes a repository list, so fan-out is a caller change, not a rewrite.
Cost:     ~60% of one session.
```

## 29. Usability requirements

The usability requirements — written from reports of use, numbered 29.1 to 29.18 — are in [docs/requirements/field-batches.md](docs/requirements/field-batches.md), so that this file stays readable whole. Read one requirement with `tools/req.sh REQ-<ID>`, which reads both files; the tools (traceability, the functionality reference, the anchor check) read both.

## 30. Appendix A — Action reference

Extracted from the reference implementation: its action registry, its Git message resources
and its default keymap.

### 30.1 Git plugin actions

| Action ID | Label | Requirement |
|---|---|---|
| `Git.Init` | Create Git Repository… | — |
| `Git.Clone` | Clone… | — |
| `Git.Configure.Remotes` | Manage Remotes… | [REQ-BRN-050](#11-branches-tags-remotes-and-worktrees) |
| `Git.Fetch` | Fetch | [REQ-SYN-001](#12-synchronisation-fetch-pull-push-update) |
| `Git.Pull` | Pull… | [REQ-SYN-010](#12-synchronisation-fetch-pull-push-update) |
| `Git.Merge` | Merge… | [REQ-APL-001](#13-applying-changes-merge-rebase-cherry-pick-revert) |
| `Git.Merge.Abort` | Abort Merge | [REQ-APL-003](#13-applying-changes-merge-rebase-cherry-pick-revert) |
| `Git.Rebase` | Rebase… | [REQ-APL-010](#13-applying-changes-merge-rebase-cherry-pick-revert) |
| `Git.Rebase.Continue` | Continue Rebase | [REQ-APL-011](#13-applying-changes-merge-rebase-cherry-pick-revert) |
| `Git.Rebase.Abort` | Abort Rebase | [REQ-APL-011](#13-applying-changes-merge-rebase-cherry-pick-revert) |
| `Git.Rebase.Skip` | Skip Commit | [REQ-APL-011](#13-applying-changes-merge-rebase-cherry-pick-revert) |
| `Git.Interactive.Rebase` | Interactively Rebase from Here… | [REQ-RWR-040](#14-history-rewriting) |
| `Git.CherryPick.Continue` | Continue Cherry-Pick | [REQ-APL-023](#13-applying-changes-merge-rebase-cherry-pick-revert) |
| `Git.CherryPick.Abort` | Abort Cherry-Pick | [REQ-APL-023](#13-applying-changes-merge-rebase-cherry-pick-revert) |
| `Git.Revert.In.Log` | Revert Commit | [REQ-APL-030](#13-applying-changes-merge-rebase-cherry-pick-revert) |
| `Git.Revert.Abort` | Abort Revert | [REQ-APL-032](#13-applying-changes-merge-rebase-cherry-pick-revert) |
| `Git.ResolveConflicts` | Resolve Conflicts… | [REQ-CNF-001](#15-conflict-resolution) |
| `Git.RevertResolved` | Revert Resolved | [REQ-APL-033](#13-applying-changes-merge-rebase-cherry-pick-revert) |
| `Git.Branches` | _Branches… — `` Ctrl+Shift+` `` | [REQ-BRN-001](#11-branches-tags-remotes-and-worktrees) |
| `Git.CreateNewBranch` | New Branch… — `Ctrl+Alt+N` | [REQ-BRN-010](#11-branches-tags-remotes-and-worktrees) |
| `Git.CreateNewBranch.FromCommit` | New Branch… | [REQ-BRN-013](#11-branches-tags-remotes-and-worktrees) |
| `Git.Rename.Local.Branch` | *(rename)* — `F2`, `Shift+F6` | [REQ-BRN-005](#11-branches-tags-remotes-and-worktrees) |
| `Git.Tag` / `Git.CreateNewTag` | New Tag… | [REQ-BRN-040](#11-branches-tags-remotes-and-worktrees) |
| `Git.Tag.Push` | *(push tag)* | [REQ-BRN-041](#11-branches-tags-remotes-and-worktrees) |
| `Git.CheckoutRevision` | Checkout Revision | [REQ-BRN-023](#11-branches-tags-remotes-and-worktrees) |
| `Git.CheckoutGroup` | Checkout | [REQ-BRN-020](#11-branches-tags-remotes-and-worktrees) |
| `Git.Reset` | Reset HEAD… | [REQ-RWR-010](#14-history-rewriting) |
| `Git.Reset.In.Log` | Reset Current Branch to Here… | [REQ-RWR-010](#14-history-rewriting) |
| `Git.Uncommit` | Undo Commit… | [REQ-RWR-002](#14-history-rewriting) |
| `Git.Reword.Commit` | Edit Commit Message… — `F2`, `Shift+F6` | [REQ-RWR-020](#14-history-rewriting) |
| `Git.Squash.Commits` | Squash Commits… | [REQ-RWR-030](#14-history-rewriting) |
| `Git.Squash.Into.Commit` | Squash Into… | [REQ-RWR-030](#14-history-rewriting) |
| `Git.Fixup.To.Commit` | Fixup… | [REQ-RWR-030](#14-history-rewriting) |
| `Git.Drop.Commits` | Drop Commits | [REQ-RWR-004](#14-history-rewriting) |
| `Git.Drop.Selected.Changes` | Drop Selected Changes | [REQ-RWR-051](#14-history-rewriting) |
| `Git.InMemory.Extract.Selected.Changes` | Extract Selected Changes to Separate Commit… | [REQ-RWR-050](#14-history-rewriting) |
| `Git.PushUpToCommit` | Push All up to Here… | [REQ-LOG-090](#6-log-tab-and-commit-graph) |
| `Git.AddCommitToRemoteBranch` | Add Commits to Remote Branch… | [REQ-LOG-090](#6-log-tab-and-commit-graph) |
| `Git.BrowseRepoAtRevision` | Show Repository at Revision | [REQ-HIS-020](#9-file-history-and-selection-history) |
| `Git.CompareWithBranch` | Compare with Branch or Tag… | [REQ-DIF-010](#8-diff-viewer) |
| `Git.Stash` | Stash Changes… | [REQ-SHV-001](#16-stash-and-patches) |
| `Git.Stash.Silently` | Stash Silently | [REQ-SHV-002](#16-stash-and-patches) |
| `Git.Unstash` | Unstash Changes… | [REQ-SHV-004](#16-stash-and-patches) |
| `Git.Show.Stash` | Show Git Stash | [REQ-SHV-003](#16-stash-and-patches) |
| `Git.Stash.Pop` / `.Apply` / `.Drop` / `.Clear` / `.UnstashAs` | Pop / Apply / Drop / Clear / Unstash… | [REQ-SHV-003](#16-stash-and-patches) |
| `Git.Show.Stage` | Show Staging Area | [REQ-CMT-021](#7-commit-tool-window) |
| `Git.Stage.Enable` | Staging Area *(always on; `.Disable` out of scope)* | [REQ-CMT-020](#7-commit-tool-window) |
| `Git.Stage.Add` / `.Reset` / `.Revert` | *(stage / unstage / revert)* | [REQ-CMT-021](#7-commit-tool-window) |
| `Git.Stage.Add.All` / `.Add.Tracked` | Stage All / Stage All Tracked | [REQ-CMT-021](#7-commit-tool-window) |
| `Git.Stage.ThreeSideDiff` | Compare HEAD, Staged and Local Versions | [REQ-CMT-022](#7-commit-tool-window) |
| `Git.ChangesView.Merge` / `.AcceptTheirs` / `.AcceptYours` | *(conflict resolution)* | [REQ-CNF-003](#15-conflict-resolution) |
| `Git.Commit.Stage` | Commit… | [REQ-CMT-050](#7-commit-tool-window) |
| `Git.Commit.And.Push.Executor` | *(commit and push)* — `Ctrl+Alt+K` | [REQ-CMT-050](#7-commit-tool-window) |
| `Git.Add` | Add | [REQ-CMT-013](#7-commit-tool-window) |
| `Git.Ignore.File` | *(add to .gitignore)* | [REQ-EDT-030](#17-editor-integration) |
| `Git.OpenExcludeFile` | *(open .git/info/exclude)* | [REQ-EDT-030](#17-editor-integration) |
| `Git.CreateNewWorkingTree` | New Worktree… | [REQ-BRN-061](#11-branches-tags-remotes-and-worktrees) |
| `Git.Show.WorkingTrees` | Worktrees… | [REQ-BRN-060](#11-branches-tags-remotes-and-worktrees) |
| `Git.WorkingTrees.Open` / `.Remove` / `.Refresh` | Open / Delete… / Refresh | [REQ-BRN-060](#11-branches-tags-remotes-and-worktrees) |
| `Git.Unshallow` | Unshallow repository | [REQ-GIT-005](#4-git-engine-and-repository-model) |
| `Git.Log.HighlightCherryPickedCommits` | Not Cherry-Picked Commits | [REQ-LOG-040](#6-log-tab-and-commit-graph) |
| `Git.Hosting.Open.In.Browser.Group` | *(open on remote)* | [REQ-EDT-050](#17-editor-integration) |
| `git.update.force.pushed.branch` | Update Force-Pushed Branch | [REQ-NTF-001](#20-notifications-progress-and-the-git-console) |
| `gpg.agent.configuration` | Configure GPG Agent | [REQ-CMT-047](#7-commit-tool-window) |

### 30.2 Platform VCS actions

| Action ID | Label / shortcut | Requirement |
|---|---|---|
| `ActivateVersionControlToolWindow` | `Alt+9` / `⌘9` | [REQ-TW-003](#5-tool-window-shell) |
| `ActivateCommitToolWindow` | `Alt+0` / `⌘0` | [REQ-TW-003](#5-tool-window-shell) |
| `CheckinProject` | `Ctrl+K` | [REQ-CMT-050](#7-commit-tool-window) |
| `Vcs.Push` | `Ctrl+Shift+K` | [REQ-SYN-030](#12-synchronisation-fetch-pull-push-update) |
| `Vcs.UpdateProject` | `Ctrl+T` | [REQ-SYN-020](#12-synchronisation-fetch-pull-push-update) |
| `Vcs.QuickListPopupAction` | `` Alt+` `` / `Ctrl+V` | [REQ-CMD-020](#18-commands-menus-and-keymap) |
| `Vcs.ShowTabbedFileHistory` | *(show history)* | [REQ-HIS-001](#9-file-history-and-selection-history) |
| `Vcs.ShowHistoryForBlock` | *(history for selection)* | [REQ-HIS-010](#9-file-history-and-selection-history) |
| `Annotate` | *(annotate — no default shortcut)* | [REQ-BLM-001](#10-blame-annotate) |
| `ChangesView.Revert` | Rollback — `Ctrl+Alt+Z` | [REQ-CMT-060](#7-commit-tool-window) |
| `Vcs.RollbackChangedLines` | `Ctrl+Alt+Z` | [REQ-EDT-004](#17-editor-integration) |
| `Vcs.ToggleAmendCommitMode` | `Alt+M` / `Ctrl+Alt+M` | [REQ-CMT-045](#7-commit-tool-window) |
| `Vcs.ShowMessageHistory` | `Ctrl+M` | [REQ-CMT-040](#7-commit-tool-window) |
| `ChangesView.ShowCommitOptions` | `Ctrl+O` | [REQ-CMT-057](#7-commit-tool-window) |
| `ChangesView.AddUnversioned` | `Ctrl+Alt+A` | [REQ-CMT-013](#7-commit-tool-window) |
| `ChangesView.GroupBy.Directory` | `Ctrl+Alt+P` / `Ctrl+P` | [REQ-CMT-010](#7-commit-tool-window) |
| `ChangesView.GroupBy.Module` | `Ctrl+Alt+M` / `Ctrl+M` | [REQ-CMT-010](#7-commit-tool-window) |
| `ChangesView.CreatePatch` / `.ApplyPatch` / `.ApplyPatchFromClipboard` | Patch submenu | [REQ-SHV-020](#16-stash-and-patches) |
| `VcsShowNextChangeMarker` / `VcsShowPrevChangeMarker` | `Ctrl+Alt+Shift+Down` / `Up` | [REQ-EDT-003](#17-editor-integration) |
| `VcsHistory.ShowAllAffected` | `Alt+Shift+A` / `⌘⌃A` | [REQ-HIS-005](#9-file-history-and-selection-history) |
| `Diff.ShowDiff` / `Compare.SameVersion` | `Ctrl+D` | [REQ-DIF-010](#8-diff-viewer) |
| `Diff.ShowStandaloneDiff` | *(diff in new window)* | [REQ-DIF-010](#8-diff-viewer) |
| `NextDiff` / `PreviousDiff` | `F7` / `Shift+F7` | [REQ-DIF-022](#8-diff-viewer) |
| `Diff.NextChange` / `Diff.PrevChange` | `Alt+Shift+Right` / `Left` | [REQ-DIF-022](#8-diff-viewer) |
| `Diff.ApplyLeftSide` / `Diff.ApplyRightSide` | `Ctrl+Alt+R` / `Ctrl+Alt+A` | [REQ-CNF-012](#15-conflict-resolution) |
| `Diff.ShowSettingsPopup` | `Ctrl+Shift+D` | [REQ-DIF-020](#8-diff-viewer) |
| `Vcs.ShowConsoleTab` | *(Console tab)* | [REQ-TW-010](#5-tool-window-shell) |
| `Vcs.Show.Log` | Show VCS Log | [REQ-LOG-001](#6-log-tab-and-commit-graph) |
| `Vcs.Log.GoToRef` | Go To Hash/Branch/Tag | [REQ-LOG-080](#6-log-tab-and-commit-graph) |
| `Vcs.Log.GoToParent` / `.GoToChild` | `Right` / `Left` | [REQ-LOG-081](#6-log-tab-and-commit-graph) |
| `Vcs.Log.FocusTextFilter` | `Ctrl+L` | [REQ-LOG-082](#6-log-tab-and-commit-graph) |
| `Vcs.Log.CompareRevisions` | Compare Versions | [REQ-LOG-053](#6-log-tab-and-commit-graph) |
| `Vcs.Log.ShowDetailsAction` | Show Details | [REQ-LOG-050](#6-log-tab-and-commit-graph) |
| `Vcs.Log.ShowDiffPreview` | Show Diff Preview | [REQ-LOG-070](#6-log-tab-and-commit-graph) |
| `Vcs.Log.MoveDiffPreviewToBottom` / `ToRight` | Bottom / Right | [REQ-LOG-070](#6-log-tab-and-commit-graph) |
| `Vcs.Log.CompactReferencesView` | Compact References View | [REQ-LOG-004](#6-log-tab-and-commit-graph) |
| `Vcs.Log.ShowTagNames` | Tag Names | [REQ-LOG-006](#6-log-tab-and-commit-graph) |
| `Vcs.Log.AlignLabels` | References on the Left | [REQ-LOG-005](#6-log-tab-and-commit-graph) |
| `Vcs.Log.ShowLongEdges` | Long Edges | [REQ-LOG-007](#6-log-tab-and-commit-graph) |
| `Vcs.Log.PreferCommitDate` | Commit Timestamp | [REQ-LOG-020](#6-log-tab-and-commit-graph) |
| `Vcs.Log.ShowRootsColumnAction` | Root Names | [REQ-TW-005](#5-tool-window-shell) |
| `Vcs.Log.ToggleColumns` | Columns | [REQ-LOG-020](#6-log-tab-and-commit-graph) |
| `Vcs.Log.EnableFilterByRegexAction` | Regex | [REQ-LOG-031](#6-log-tab-and-commit-graph) |
| `Vcs.Log.MatchCaseAction` | Match Case | [REQ-LOG-031](#6-log-tab-and-commit-graph) |
| `Vcs.Log.ShowChangesFromParents` | Show Changes to Parents | [REQ-LOG-062](#6-log-tab-and-commit-graph) |
| `Vcs.Log.ShowOnlyAffectedChanges` | Show Only Affected Changes | [REQ-LOG-063](#6-log-tab-and-commit-graph) |
| `Vcs.Log.OpenRepositoryVersion` | Show File at Revision | [REQ-HIS-004](#9-file-history-and-selection-history) |
| `Vcs.Log.AnnotateRevisionAction` | Annotate | [REQ-BLM-001](#10-blame-annotate) |
| `Vcs.Log.ShowAllAffected` | Show All Affected Files | [REQ-HIS-005](#9-file-history-and-selection-history) |
| `Vcs.Log.SelectInLog` | Show in VCS Log | [REQ-HIS-004](#9-file-history-and-selection-history) |
| `Vcs.Log.ResumeIndexing` | Resume Indexing | [REQ-LOG-101](#6-log-tab-and-commit-graph) |
| `Vcs.Log.ShowBigRepositories` | Show Repositories with Disabled Indexing | [REQ-LOG-103](#6-log-tab-and-commit-graph) |
| `Vcs.Log.Refresh` | Refresh — `Ctrl+F5` | [REQ-LOG-104](#6-log-tab-and-commit-graph) |
| `Vcs.Log.OpenAnotherTab` / `.OpenAnotherTabInEditor` | *(additional log views)* | [REQ-LOG-035](#6-log-tab-and-commit-graph) |
| `Vcs.CopyRevisionNumberAction` | *(copy hash)* | [REQ-LOG-090](#6-log-tab-and-commit-graph) |
| `Vcs.GetVersion` | *(get from revision)* | [REQ-HIS-021](#9-file-history-and-selection-history) |
| `Vcs.ShowDiffWithLocal` / `.Before` | Compare with Local | [REQ-DIF-010](#8-diff-viewer) |
| `Vcs.RevertSelectedChanges` / `Vcs.ApplySelectedChanges` | *(per-file revert / apply)* | [REQ-APL-024](#13-applying-changes-merge-rebase-cherry-pick-revert) |

## 31. Appendix B — verified string glossary

Strings quoted in this document, with the resource key they came from. These are the exact
values and are the reference for the extension's own wording.

| Key | Value |
|---|---|
| `merge.version.title.our` | Your version |
| `merge.version.title.base` | Base version |
| `merge.version.title.their` | Changes from server |
| `merge.version.title.merged.result` | Result |
| `merge.dialog.apply.non.conflicted.changes.command` | Apply non-conflicting changes |
| `action.presentation.merge.resolve.automatically.text` | Resolve Automatically |
| `action.presentation.merge.ignore.text` | Ignore |
| `merge.dialog.accept.change.command` | Accept change |
| `merge.dialog.reset.change.command` | Reset resolved change |
| `merge.dialog.all.conflicts.resolved.message.text` | All conflicts resolved |
| `merge.differences.status.text` | {0} changes. {1} conflicts. |
| `option.ignore.policy.none` … `.whitespaces.empty.lines` | Do not ignore · Trim whitespaces · Ignore whitespaces · Ignore whitespaces and empty lines |
| `option.highlighting.policy.lines` … `.none` | Highlight lines · Highlight words · Highlight split changes · Highlight characters · Do not highlight |
| `collapse.unchanged.fragments` | Collapse Unchanged Fragments |
| `settings.context.lines` | Context lines: |
| `settings.automatically.apply.non.conflicting.changes` | Automatically apply non-conflicting changes |
| `settings.highlight.modified.lines.in.gutter` | Highlight modified lines in gutter |
| `rebase.entry.action.name.pick` … `.update.ref` | Pick · Reword · Edit · Squash · Fixup · Drop · Update Ref |
| `rebase.interactive.dialog.title` | Rebasing Commits |
| `rebase.interactive.dialog.start.rebase` | Start Rebasing |
| `rebase.interactive.dialog.stop.to.edit.text` | Stop to Edit |
| `rebase.interactive.dialog.view.git.commands.text` | View Git Commands |
| `rebase.option.rebase.merges` | Recreate commits topology |
| `rebase.option.autosquash` | Auto-squash commits marked for fixup or squash |
| `rebase.option.update.refs` | Auto-update branches pointing to rebased commits |
| `merge.option.no.ff` | Create a merge commit even if it can be fast-forwarded |
| `merge.option.squash` | Create a single commit for all merged changes |
| `merge.option.allow.unrelated.histories` | Allow merging histories that do not share a common ancestor. |
| `reset.type.tooltip` | Mixed resets index but not working tree · Soft leaves index and working tree, just moves head pointer · Hard resets index and working tree. Changes in the working tree will be lost |
| `new.branch.dialog.branch.name` | Branch Name: |
| `new.branch.dialog.checkout.branch.checkbox` | Checkout branch |
| `new.branch.dialog.overwrite.existing.branch.checkbox` | Overwrite existing branch |
| `branches.checkout.tag.or.revision` | Checkout Tag or Revision… |
| `branches.enter.reference.branch.tag.name.or.commit.hash` | Enter reference (branch, tag) name or commit hash: |
| `branches.checkout.and.rebase.onto.current` | Checkout and Rebase onto Current |
| `branches.rebase.current.onto.selected` | Rebase Current onto Selected |
| `branches.merge.into.current` | Merge into Current |
| `branches.show.diff.with.working.tree` | Show Diff with Working Tree |
| `branches.new.branch.from.branch` | New Branch from {0}… |
| `branches.tooltip.number.incoming.commits` | {0} incoming commit(s) |
| `branches.tooltip.last.fetch` | Last fetch: {0} |
| `unstash.title` | Unstash Changes |
| `unstash.reinstate.index` | Reinstate index |
| `unstash.clear.confirmation.message` | Remove all stashes? This cannot be undone. |
| `stash.keep.index` | Keep index |
| `vcs.log.filter.text.hash.empty.text` | Text or hash |
| `vcs.log.no.commits.matching.status` | No commits matching filters |
| `vcs.log.reset.filters.status.action` | Reset filters |
| `vcs.log.go.to.hash.popup.label` | Enter hash or branch/tag name: |
| `vcs.log.commit.does.not.match` | {0} doesn't match the filters |
| `annotations.options.ignore.whitespaces` | Ignore Whitespaces |
| `annotations.options.detect.movements.within.file` | Detect Movements Within File |
| `annotations.options.detect.movements.across.files` | Detect Movements Across Files |
| `annotations.color.mode.order` / `.author` / `.hide` | Order · Author · Hide |
| `annotate.repository.is.shallow` | Annotations might be inaccurate in the shallow repository |
| `annotation.wrong.line.number.notification.text` | Number of lines annotated by {0} is not equal to number of lines in the file. Check file encoding and line separators. |
| `settings.protected.branched` | Protected branches: |
| `advanced.setting.git.use.push.force.with.lease` | Use Safe Force Push |
| `settings.update.method` | Update method: |
| `settings.clean.working.tree` | Clean working tree using: |
| `settings.enable.staging.area` | Enable staging area |
| `changes.action.rollback.text` | Rollback |
| `conflicts.type.both.modified` | both modified |
| *Annotate with Git Blame* (action label; no resource key quoted) | The reference implementation's label, kept here as the reference. Shipped as **Annotate with GongJuBao** on VS Code's own surfaces — command palette, editor context menu, line-number gutter menu (`package.nls.json` `command.gongjubao.annotate.title`) — and as **Annotate with Git Blame** in the VCS Operations popup (`src/core/commands/operations-popup.ts`), which reproduces the reference implementation's menu. Nothing is renamed to match; see the naming boundary. |

## 32. Appendix C — traceability

> **REQ-TST-002** requires a generated traceability report. `tools/traceability.mjs` produces it
> (`npm run traceability`; `--full` prints every row, `--out FILE` writes it as Markdown).

| Column | Content |
|---|---|
| Requirement | `REQ-<AREA>-<NNN>` |
| Level | MUST / MUST NOT / SHOULD / SHOULD NOT / MAY |
| Package | the work package that carries it (REQ-DEL-001) |
| Tests | the test IDs on the requirement's `**Tests:**` line |
| Covered by | the files whose `@covers` annotation names the requirement, or `not yet` |

Each test file carries a machine-readable `@covers` annotation naming the requirements it
proves; the tool cross-references those annotations against the requirement IDs parsed out of
this document.

**What fails the run**

| Gate | Fails when |
|---|---|
| Package coverage (REQ-DEL-001) | a requirement is in no work package, in more than one, or is packaged but not defined |
| Package size (REQ-DEL-002) | a package carries more than 20 requirements, or declares a count it does not expand to |
| Test coverage (REQ-TST-025) | a requirement in a **finished** package has no `@covers` and is not on `tests/uncovered.baseline` |
| Baseline | a listed requirement has since gained coverage and was not removed |
| Test to requirement (REQ-TST-002) | a test ID in the code is on no requirement's `**Tests:**` line, or covers a requirement under which it is not listed |

A requirement in a package nobody has finished is reported, not failed: a schedule is not a
regression. `--require-tests` widens the failure to those as well.

`tests/uncovered.baseline` is **a countdown, not an exemption**. It lists, by name, the
requirements of finished packages that still have no `@covers`; an ID may leave it and never
join it. It may hold MUSTs: today most of what it lists is MUST. The report has no `partial`
status — a requirement is covered or it is not.

The report is a build artifact, not a committed file — a committed copy would be stale
within a day, which is the failure mode this whole document is written to avoid.
