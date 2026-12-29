# Settings and telemetry — tests

Back to [the reference](../REFERENCE.md#settings-and-telemetry).

<a id="ut-set-001"></a>
## UT-SET-001 — declarative configuration

**Where:** `tools/manifest.test.mjs:50` · **Covers:** REQ-SET-001

Proves the "every setting is fully declared" rule can fail. Fixtures drop one field at a time (type, default, `markdownDescription`, scope) and the checker must report REQ-SET-001 for each. A setting that is read in code but not declared must also be reported, and a fully declared, read setting must pass. Then the real manifest is checked: exactly as many settings as §19.2's catalogue has rows (counted from the catalogue, not written in the test, so two branches that each add a setting do not conflict), each with a type (or enum), a default, a scope and a description. A setting added without a catalogue row still fails here too. decision 17: every number setting declares a `minimum` that its default meets, and its default is within a declared `maximum` (red on `main`, where only `parallelSyncJobs` had a range).

```mermaid
flowchart LR
  A["Fixture manifest missing one field"] --> B["checkSettings"]
  B --> C{"REQ-SET-001 reported"}
  C -->|"yes"| D["Rule can fail"]
  E["Real manifest, one setting per §19.2 row"] --> F["Each has type, default, scope, description"]
```

A case added 2026-10-08 checks `unreadSettings`: a declared setting no string in `src/` names is reported, and a template key read through `read`/`get` (``externalTools.${kind}``) counts as reading every key it can produce.

<a id="ut-set-002"></a>

## UT-SET-002 — correct scopes

**Where:** `tools/manifest.test.mjs:143` and `:553` · **Covers:** REQ-SET-002

The second block requires `restricted: true` on `openOnRemote.template`, `log.issueUrl`, `log.issuePattern` (webharden: a repository's own pattern is compiled and run on every commit message, and `(a+)+$` blocked the host for 13.6 s) and `log.hostVerification`: the first two are resource-scoped, so a repository's own `.vscode/settings.json` could choose a URL template; `log.hostVerification` is window-scoped, which workspace settings set as well. decision 16: `externalTools.enabled` (window-scoped, restricted) is gone, and the two tool tables are `machine`-scoped, so a repository still cannot name a program (red on `main`, where the switch was declared). VS Code then ignores a workspace value of each until the folder is trusted — defence in depth beside the `isTrusted` gates. The first block also requires `diff.threeWayViewer` to be `machine`-scoped, so a workspace cannot select `external` and start the configured tool on its files. It also has two cases, decision 17: `checkSettings` refuses a `resource` setting in the list of reads with no scope and accepts a `window` one; `unscopedSettingReads` finds `read(key)`, `readMigrated(key, legacy)` and `protectedBranchPatterns` with no scope and passes the scoped forms. That the real `src/` reads no `resource` setting without a scope is the `check:manifest` gate's (`tools/check-manifest.mjs`, the same `checkSettings` over `unscopedSettingReads` of every file in `src/`), not a test here: parsing every source file that imports the settings module took 0.8 s with coverage and timed out under load.

A git executable path declared with `window`, `resource` or `application` scope is rejected; `machine` is accepted. In the real manifest `gongjubao.git.path` is `machine` (never synced), `gongjubao.scalar.backgroundMaintenance` is `machine` (a workspace's `.vscode/settings.json` cannot switch the OS scheduler), and every setting uses a scope VS Code recognises.

<a id="ut-set-003"></a>
## UT-SET-003 — no shared schema references

**Where:** `tools/manifest.test.mjs:196` · **Covers:** REQ-SET-003

A configuration using `$ref`, `definitions`, or a nested `$ref` is rejected. The real configuration is fully inlined and passes.

<a id="ut-set-004"></a>
## UT-SET-004 — nothing the extension writes is XML

**Where:** `tools/manifest.test.mjs:213` · **Covers:** REQ-SET-004

Adding an XML library (`xml2js`, `fast-xml-parser`, `@xmldom/xmldom`) to runtime dependencies is rejected. The real package has no runtime dependencies at all. The case "offers no registry format to choose" (it used to assert `json` and `yaml`) asserts that `gongjubao.repositories.registryFormat` is not declared: the registry is JSON only, per the decision on REQ-GIT-002. This is the static half; the written-files half (IT-SET-004) is not implemented, see below.

<a id="ut-set-010"></a>
## UT-SET-010 — every row is implemented with the type and default it states

**Where:** `tools/manifest.test.mjs:458` · **Covers:** REQ-SET-010

First, the functions of `src/core/renamed-settings.ts` that turn a user's old keys into a merged setting's value while it is unset: each surface's old commit-date switch for `preferCommitDate`, `blame.detectMovementsAcrossFiles` before `…WithinFile` for `blame.detectMoves`, `blame.currentLine: true` as `blame.presentation: currentLine`, and no answer (`undefined`) where the old keys say nothing; the old keys are not declared and `preferCommitDate` is, default `false` (red on `main`: the module did not exist). The section 19.2 table is parsed out of REQUIREMENTS.md itself (no second copy in a test). The tests first check the parser (more than 60 rows; includes `git.path`; excludes the removed `telemetry.enabled` and every `keymap.*` row; splits the `externalTools.diff` / `.merge` row; translates type spellings such as `string[]` and `number / null`; tells "no default stated" from `null`). Then, row by row, the manifest must declare that key with the stated type, enum and default, and no key may exist outside the catalogue.

```mermaid
flowchart LR
  A["Parse 19.2 table from REQUIREMENTS.md"] --> B["Control: parser returns the expected rows"]
  B --> C["Compare key sets both ways"]
  C --> D["Per row: type, enum, default match manifest"]
```

<a id="ut-set-012"></a>
## UT-SET-012 — git-owned settings are not shadowed

**Where:** `tools/manifest.test.mjs:233` · **Covers:** REQ-SET-012

The static half of "defer to git config": the extension must not declare a setting that copies one git owns. Fixtures add a setting named after each of `commit.gpgsign`, `gpgsign`, `core.autocrlf`, `autocrlf` and `ignoreRevsFile`, and the checker must report REQ-SET-012 for each. The real manifest must produce no REQ-SET-012 problem. The list of git-owned names (`user.name`, `user.email`, `commit.template`, `commit.gpgsign`, `gpg.format`, `pull.rebase`, `core.autocrlf`, `blame.ignoreRevsFile`) is pinned to the requirement's wording. A last check imports `GIT_OWNED_SETTINGS` from the source module and requires it to equal the list the plain-node checker scrapes from that file, so the two cannot drift apart. The runtime half (changing `commit.gpgsign` outside the extension is picked up) is IT-SET-012, not implemented, see below.

```mermaid
flowchart LR
  A["Fixture setting named after a git-owned key"] --> B["checkSettings"]
  B --> C{"REQ-SET-012 reported"}
  C -->|"yes"| D["Rule can fail"]
  E["Real manifest"] --> F["No REQ-SET-012 problem"]
  G["Scraped list"] --> H["Equals GIT_OWNED_SETTINGS export"]
```

<a id="ut-set-013"></a>
## UT-SET-013 — settings in groups by area

**Where:** `tools/manifest.test.mjs:618` · **Covers:** REQ-SET-013

`contributes.configuration` must be an array of groups ordered 1 to n with localised titles, which resolve through `package.nls.json` to exactly Review, Repositories, Commit, Push and Update, Fetch, Branches, Log, History, Open on Remote, Blame, Diff, Merge, External Tools (decision 17; red on `main`). Every setting appears exactly once across the groups (a duplicate would silently take whichever declaration VS Code read last). Spot checks put `log.initialPageSize` and `log.indexing.maxCommits` under Log, `blame.colorMode` under Blame, `repositories.maxDirectories` under Repositories and `useSafeForcePush` under Push and Update, and every `log.`, `blame.`, `diff.`, `merge.`, `history.`, `externalTools.` and `openOnRemote.` key sits in its own area.

<a id="e2e-set-001"></a>
## E2E-SET-001 — an array setting accepts a new item

**Where:** `tests/ui/settings-array.test.js:33` · **Covers:** REQ-SET-001 (declared by `@covers` in the file, listed on the Tests line)

Reproduces a reported defect ("adding items to Repositories: exclude doesn't work"). In a real VS Code window the test opens Preferences: Open Settings (UI), finds GongJuBao > Repositories: Exclude, checks it starts as `**/node_modules/**`, clicks Add Item, types `**/bazel-out/**`, clicks OK, then polls until the list shows both items.

```mermaid
flowchart LR
  A["Open Settings UI"] --> B["Find Repositories: Exclude"]
  B --> C["Default value is node_modules glob"]
  C --> D["Add Item, type glob, OK"]
  D --> E["Poll until the list has 2 rows"]
  E --> F["Rows equal default plus new glob"]
```

<a id="ut-tel-002"></a>
## UT-TEL-002 — there is nothing to send, and nothing that could

**Where:** `tools/distribution.test.mjs:369` (shared block with UT-TEL-003) · **Covers:** REQ-TEL-002

The conditional MUST is held by keeping its condition false. Every source file is scanned for network transports (`globalThis.fetch`, `XMLHttpRequest`, `sendBeacon`, node `http`/`https`/`net`/`tls`/`dgram` imports) and telemetry APIs (`TelemetryLogger`, `createTelemetryLogger`, `TelemetryReporter`, `isTelemetryEnabled`, `onDidChangeTelemetryEnabled`); the list must be empty. A control proves each pattern matches a positive example and does not fire on the extension's own `git fetch` code.

```mermaid
flowchart LR
  A["Scan all source files"] --> B["Match transport and telemetry patterns"]
  B --> C["Offender list must be empty"]
  D["Control: each pattern hits a known positive"] --> E["Patterns ignore git fetch code"]
```

<a id="ut-tel-003"></a>
## UT-TEL-003 — nothing that could send repository content

**Where:** `tools/distribution.test.mjs:369` (same describe as UT-TEL-002) · **Covers:** REQ-TEL-003

Held by the same block: with no reporter and no transport there is no payload to audit. Within that block, additional checks assert no setting matches `/telemetry|usage|analytics/` and no `package.nls.json` key mentions telemetry.

<a id="ut-tel-004"></a>
## UT-TEL-004 — the README says in one or two sentences that nothing is collected

**Where:** `tools/distribution.test.mjs:447` · **Covers:** REQ-TEL-004

The README's "Privacy and network" section has at most two sentences. It says the extension has "no telemetry and collects nothing" and names the three uses of the network: `gongjubao.log.hostVerification` ("off by default"), **Open Pull Request** and **Generate Commit Message** (which "sends the change to the chat model"), each of which "runs only when you start it" or is off by default. The manifest's default for that setting is `off`, so the sentence stays true.

<a id="it-tel-001"></a>
## IT-TEL-001 — a fresh install sends nothing

**Where:** `tests/integration/default/packaging.test.ts:87` (shared block with IT-TEL-002) · **Covers:** REQ-TEL-001

Inside a running VS Code host, the manifest the host actually loaded is read. A control checks it has more than 50 settings (so an empty result means "no telemetry setting", not "no settings"), then asserts no setting key matches `/telemetry|usage|analytics/`.

<a id="it-tel-002"></a>
## IT-TEL-002 — nothing to stop, platform switch irrelevant

**Where:** `tests/integration/default/packaging.test.ts:87` (same describe as IT-TEL-001) · **Covers:** REQ-TEL-002

In the host, the extension's exported API must contain no key matching telemetry, report, analytics or send. A second check reads `vscode.env.isTelemetryEnabled` (control: it is a boolean) and confirms the extension still runs with repositories loaded, whichever state the switch is in. The test cannot toggle the real switch, which extensions cannot do.

```mermaid
flowchart LR
  A["Load extension in host"] --> B["Exported API has no telemetry-like keys"]
  A --> C["Read isTelemetryEnabled, control: boolean"]
  C --> D["Extension still has repositories and works"]
```

<a id="it-tel-005"></a>
## IT-TEL-005 — errors are local

**Where:** `tests/integration/default/packaging.test.ts:137` · **Covers:** REQ-TEL-005

Attaches an observer to the git runner, runs `git rev-parse --verify refs/heads/a-branch-that-was-never-created` (which fails), and requires the invocation to be reported with git's exit code 128 through the observer, the surface behind the Git console. A second case forces an automatic fetch from a remote that does not exist. The failed fetch must reach the Git console's observer, and the fetcher's `Auto-fetch failed for …` line must appear in the `GongJuBao` output channel's log file under the API's `logUri`. Only text written after the case starts counts, since an earlier test may have logged the same words. Throughout, `net.Socket.prototype.connect` (the one door `net`, `tls`, `http` and `https` share) records and refuses every socket, and no attempt may run through the extension's bundle. There are two controls. The test's own socket is recorded and refused, so the patch is in the way. With the fetcher's warning commented out, the case times out waiting for it in the log (control run).

```mermaid
flowchart LR
  A["Observe git invocations"] --> B["Run rev-parse on a missing branch"]
  B --> C["Invocation reported with args"]
  C --> D["Ends with exit code 128"]
```

<a id="ut-set-043"></a>
## UT-SET-043 — the settings page model

**Where:** `tools/settings-page.test.mjs:22` · **Covers:** REQ-SET-043

`rowsOf` over the real `package.json` and `package.nls.json` gives a row for every declared setting in the manifest's order except the seven tagged `advanced`, which it leaves out as the Settings editor does (`repositories.maxDepth`, `repositories.maxDirectories`, `warnAboutCrlf`, `warnAboutLargeFilesMb`, `warnAboutBadFileNames`, `log.initialPageSize`; `log.showTagNames` stays, the control); the checks of a hidden setting's control and type read its row with the tag taken off, each with its group's title and description resolved (no `%key%` left) and `reviewMode`'s three choices. `titleOf` gives VS Code's titles (`Log › Indexing: Max Commits`, `Auto Fetch: Interval Seconds`, `Warn About Large Files Mb`). `spansOf` draws a reference to another setting (its key between hash signs, in backticks) as that setting's title in code; no description of a declared setting keeps a backtick, `**` or a reference outside code, and no text of a choice has Markdown, because VS Code and the page show it as it is. Red on c8dc8284: *Has no effect while* was followed by loose backticks around *Diff: Viewer*, and five choices had backticks. Each declared type gets its control: boolean, enum, string, number, number-or-null, string-or-null, string list, list of choices, and settings.json for `externalTools.diff`. `accepts` takes only the declared type: not `"false"` for a boolean, not `most` for `reviewMode`, not NaN or null for a page size (null for `warnAboutLargeFilesMb`), not a number in a string list, not a duplicate or `subject` in `log.hiddenColumns`, nothing for `externalTools.diff`. `matches` finds *FETCH* in three settings, the full id `gongjubao.log.issueUrl` in one, *graphql* in none. `placeOf`: a User value under a workspace one shows on User with the workspace's as the value in effect, and on Workspace as its own; unset gives the default; Workspace inherits User. `reviewMode` is blocked on Workspace; in a remote window it is blocked on User (in effect from Remote) and set on Remote, and only machine settings are on the Remote tab. `marksBetween` finds a setting missing from the recorded defaults and a changed default, nothing when the defaults match, and no marks when nothing was recorded. A number outside the declared range is refused, as VS Code's Settings editor refuses it: `parallelSyncJobs` 17, `warnAboutLargeFilesMb` −1 (`null` still accepted); the page then says *Value must be {0} or more* (or *or less*) and writes nothing (decision 17; red on `main`).

<a id="it-set-011"></a>
## IT-SET-011 — a change to gongjubao.log.* reaches the open Log without a reload

**Where:** `tests/integration/default/log-settings-live.test.ts:13` · **Covers:** REQ-SET-011

A Log view with a recording webview, its first page drawn. `log.showTagNames` is on in the last settings the page got (the control); set to `false` in the user settings, the page is sent settings with it off. `log.collapseLinearBranches` set to `true`: the page is sent settings with it on, and a new page of rows, because the host lays the rows out by it. Before (70dc8e34): the Log sent its settings only on a reload, and both cases timed out.

<a id="it-set-043"></a>
## IT-SET-043 — the settings page, every setting, per tab

**Where:** `tests/integration/default/first-run.test.ts:310` · **Covers:** REQ-SET-043

In the running host, playing the page through `receive` and reading `shown`. The rows are exactly the running extension's declared settings less the seven tagged `advanced` (the control), none with a `%key%` left, the tabs are User and Workspace, and `reviewMode` is blocked on Workspace. A number (`log.indexing.maxCommits`), a string list, a list of choices and a string are written to the user settings and the page is given the written value; a string for a number, null for that number, `subject` or a duplicate in `log.hiddenColumns`, and anything for `externalTools.diff` are refused; Reset takes the number away, and `log.initialPageSize`, which the page does not list, is not written from it. A workspace value under a User one is written to the workspace, and the User tab is given the workspace's as the value in effect; Reset on Workspace takes it away; `reviewMode` is not written to the workspace. A state that recorded 0.11.5's defaults without `history.rangeWarningThreshold` and with another `parallelSyncJobs`, asked at 0.12.0, opens for an update with both marked; the marks are still there when the page opens on demand after an ordinary activation; an install records the defaults and marks nothing. Every value written is put back on both layers.

<a id="e2e-set-043"></a>
## E2E-SET-043 — the settings page, every control type, search and filters

**Where:** `tests/ui/settings-page.test.js:20` · **Covers:** REQ-SET-043

*GongJuBao: Open Settings* opens the page (more than 55 rows, the control). Each control is clicked or typed into (a click is found and made in one script, since the page redraws its rows on any setting change) and the write read back from the page: a row is drawn modified, *Modified in User*, only when the host finds the value in the user settings. A checkbox (`log.compactReferences`), a list (`blame.nameFormat`), a text field on Enter (`log.issuePattern`), a number field (`log.indexing.maxCommits`) that refuses *lots* with *must be a number* and writes 300, an item added to `repositories.exclude` and removed, and a box of `log.hiddenColumns`; each is reset with its row's Reset and the reset checked. Search *fetch* lists `autoFetch.intervalSeconds` and `parallelSyncJobs` with a count and not `blame.colorMode`, and hides Start here; *Modified* shows a row just written and not an unmodified one (`log.signatureTint`); no listed setting takes null hid `warnAboutLargeFilesMb`, so the *None (null)* box is checked in UT-SET-043 only; *graphql* says nothing matches. *Edit in settings.json* on `externalTools.diff` opens a `settings.json` tab.

## Planned tests, not implemented

| ID | Requirement | What it would test |
|---|---|---|
| IT-SET-004 | REQ-SET-004 | In a running host, no `.xml` file is written into the extension's storage paths (registry, commit index, cache, exports). |
| IT-SET-012 | REQ-SET-012 | Changing `commit.gpgsign` externally is reflected without an extension setting change. Mentioned only in the same comment. The static half (no shadowing setting) is [UT-SET-012](#ut-set-012). |
