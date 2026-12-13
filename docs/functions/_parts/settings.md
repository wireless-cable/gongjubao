## Settings and telemetry

**Requirements:** REQ-SET-001, REQ-SET-002, REQ-SET-003, REQ-SET-004, REQ-SET-010, REQ-SET-011, REQ-SET-012, REQ-SET-013, REQ-TEL-001, REQ-TEL-002, REQ-TEL-003, REQ-TEL-004, REQ-TEL-005, REQ-SET-030, REQ-SET-031, REQ-SET-032, REQ-SET-033, REQ-SET-034, REQ-SET-035, REQ-SET-036, REQ-SET-037, REQ-SET-040, REQ-SET-041, REQ-SET-042, REQ-SET-043

**Tests:** UT-SET-001, UT-SET-002, UT-SET-003, UT-SET-004, UT-SET-010, UT-SET-012, IT-SET-011, UT-SET-013, E2E-SET-001, UT-TEL-002, UT-TEL-003, UT-TEL-004, IT-TEL-001, IT-TEL-002, IT-TEL-005, UT-SET-043, IT-SET-043, E2E-SET-043

Every option the extension has is a VS Code setting under the `gongjubao.` prefix, declared in `package.json` under `contributes.configuration`. Open them from File > Preferences > Settings and search "GongJuBao". The Settings editor shows one entry per area in its table of contents (REQ-SET-013, 3C): Review, Repositories, Commit, Push and Update, Fetch, Branches, Log, History, Open on Remote, Blame, Diff, Merge, External Tools. The settings that change most how GongJuBao behaves are at the top of the welcome page, under *Start here* (REQ-SET-042): the five of REQ-SET-020 and REQ-SET-040, and `openGitWithCommit` (REQ-TW-020).

**GongJuBao Settings** (REQ-SET-043) is the extension's own page for every setting, grown from the welcome page and opened by itself on the same occasions. Below the banner a bar holds the search (every word of the query in a setting's title, id or description; the matches are counted), the **Modified** and **New** filters, the storage tabs (**User**; **Remote [name]** in a remote window; **Workspace** with a folder open), **Open Settings (JSON)** for the tab and **Open in VS Code's Settings**. A table of contents leads to *Start here*, *Shortcuts* and each area group. Each row has VS Code's title for the setting, a chip for its scope (*This machine*, *Per folder*), where the value comes from (*Default*, *Modified in User*, the value in effect where another tab overrides it, the other tabs that set it), the description and a control by type, which writes at once to the tab shown: a checkbox, a list, a text field, a number field (a word is refused, *Value must be a number. Not saved.*), a *None (null)* box where the type allows null, Add Item and Remove Item for a string list, a box per choice for a list of choices, and *Edit in settings.json* for the two external-tool lists. A modified row has **Reset**. A machine setting is never set on Workspace; in a remote window it is set on the Remote tab, and the User tab says so with **Open the Remote tab**. After an update a setting new since the version last seen is marked *New in <version>*, and a default that changed under a value you have not set *Default changed: a → b*; the marks come from the defaults recorded at each version (global state, per side like the version last seen: local) and stay until the next update.

The extension adds no command for settings. The keymap profile and its **Enable the Keymap** command were removed on 2026-10-11 (REQ-CMD-030 withdrawn); keybindings are described under Commands.

### Declaration rules

Each rule is enforced by a build-time gate (`tools/check-manifest.mjs`) and by tests.

| Rule | What it means for a setting |
|---|---|
| Declared (REQ-SET-001) | A type, a default, a `markdownDescription` that states the consequence, and an explicit `scope`. Reading a setting that is not declared fails the build. At runtime `read()` in `src/settings.ts` throws if a key has no value, which surfaces a misspelt key instead of defaulting it away. |
| Scoped (REQ-SET-002) | `git.path` is `machine`-scoped, so it is never synced or written into a workspace file. The external diff/merge tool tables are `machine` too, because they name executables, and so is `scalar.backgroundMaintenance`, which switches the OS scheduler: VS Code drops a `machine` setting from a workspace's `.vscode/settings.json`, so a repository cannot turn scheduling on or off. Repository-affecting settings use `resource` or `window`, and a `resource` one is read with the repository's folder, so a value set on one folder of a multi-root workspace applies there. |
| Inlined (REQ-SET-003) | No `$ref` or `definitions`; VS Code does not support them in configuration. |
| No XML (REQ-SET-004) | Nothing the extension writes is XML, and no XML library is a dependency (it has no runtime dependencies at all). The repository registry is JSON only; there is no registry-format setting. |
| Matches the catalogue (REQ-SET-010) | Every row of REQUIREMENTS.md section 19.2 exists with the stated type and default, and no setting exists without a row. |
| Applied live (REQ-SET-011) | Settings are read at the point of use (`workspace.getConfiguration`), not cached, so a change takes effect without reloading the window. `onDidChange` in `src/settings.ts` lets views re-read when any `gongjubao.*` setting changes. |
| Values described | `gongjubao.updateMethod` carries `enumDescriptions` (resolved through `package.nls.json`), so the Settings editor says what each value does under its dropdown, as `gongjubao.pullDefault` already did. `branchDefault` for `pullDefault` reads *Follow `pull.rebase`, the branch's own configuration and `rebase.autoStash`, and send no flags*. The tables of the same text that lived in `src/core/sync` (`TAG_MODE_DESCRIPTIONS`, `UPDATE_METHOD_DESCRIPTIONS`, `PULL_DEFAULT_DESCRIPTIONS`) were shown by nothing and are deleted. |
| Git owns git's settings (REQ-SET-012) | `user.name`, `user.email`, `commit.template`, `commit.gpgsign`, `gpg.format`, `pull.rebase`, `core.autocrlf` and `blame.ignoreRevsFile` are read from `git config`, never copied into an extension setting. A manifest check rejects a setting that shadows one. |

### Settings reference

All 68 settings, grouped by area. "Shown in" is the Settings editor group. Defaults are JSON.

#### Git executable, repositories and Changes view

| Setting | Type | Default | Scope | Values | Shown in |
|---|---|---|---|---|---|
| `gongjubao.reviewMode` | string | `"none"` | machine | `none`, `some`, `all` | Review |
| `gongjubao.git.path` | string / null | `null` | machine | — | Repositories |
| `gongjubao.repositories.autoDiscover` | boolean | `true` | resource | — | Repositories (tagged `advanced`: not in the Settings editor) |
| `gongjubao.repositories.exclude` | array | `["**/node_modules/**"]` | resource | — | Repositories |
| `gongjubao.repositories.maxDepth` | number | `6` | resource | 0 or more | Repositories (tagged `advanced`: not in the Settings editor) |
| `gongjubao.repositories.maxDirectories` | number | `200000` | resource | 1 or more | Repositories (tagged `advanced`: not in the Settings editor) |
| `gongjubao.changes.layout` | string | `"sections"` | window | `sections`, `repositories` | Repositories |
| `gongjubao.scalar.backgroundMaintenance` | boolean | `true` | machine | — | Repositories |

#### Sync, push and commit behaviour

| Setting | Type | Default | Scope | Values | Shown in |
|---|---|---|---|---|---|
| `gongjubao.updateMethod` | string | `"branchDefault"` | resource | `merge`, `rebase`, `branchDefault` | Push and Update |
| `gongjubao.pullDefault` | string | `"rebaseAutostash"` | resource | `rebaseAutostash`, `branchDefault` | Push and Update |
| `gongjubao.protectedBranches` | array | `["main", "master", "release/*"]` | resource | — | Push and Update |
| `gongjubao.useSafeForcePush` | boolean | `true` | resource | — | Push and Update |
| `gongjubao.commitAndPush.pushDialog` | string | `"always"` | window | `always`, `protectedOnly`, `never` | Push and Update |
| `gongjubao.warnAboutCrlf` | boolean | `true` | resource | — | Commit (tagged `advanced`: not in the Settings editor) |
| `gongjubao.warnAboutDetachedHead` | boolean | `true` | resource | — | Commit |
| `gongjubao.warnAboutLargeFilesMb` | number / null | `50` | resource | 1 or more | Commit (tagged `advanced`: not in the Settings editor) |
| `gongjubao.warnAboutBadFileNames` | boolean | `true` | resource | — | Commit (tagged `advanced`: not in the Settings editor) |
| `gongjubao.signOffCommits` | boolean | `false` | resource | — | Commit |
| `gongjubao.commitMessagePrompt` | string | `""` | application | — | Commit |
| `gongjubao.runGitHooks` | boolean | `true` | resource | — | Commit |
| `gongjubao.openGitWithCommit` | boolean | `true` | window | — | Commit |
| `gongjubao.autoFetch.intervalSeconds` | number | `3600` | window | 0 or more (`0` is off) | Fetch |
| `gongjubao.parallelSyncJobs` | integer | `4` | window | 1 to 16 | Fetch |
| `gongjubao.cherryPick.addSuffix` | string | `"protectedBranches"` | resource | `protectedBranches`, `always`, `never` | Branches |
| `gongjubao.confirmDropCommits` | boolean | `true` | window | — | Branches |
| `gongjubao.branchOperationsOnAllRoots` | boolean | `false` | window | — | Branches |

#### Log

| Setting | Type | Default | Scope | Values | Shown in |
|---|---|---|---|---|---|
| `gongjubao.log.initialPageSize` | number | `1000` | window | 1 or more | Log (tagged `advanced`: not in the Settings editor) |
| `gongjubao.log.dateFormat` | string | `"absolute"` | window | `absolute`, `relative` | Log |
| `gongjubao.log.hostVerification` | string | `"off"` | window | `off`, `github` | Log |
| `gongjubao.log.commitGraph` | string | `"ask"` | window | `off`, `ask`, `on` | Log |
| `gongjubao.log.indexing.enabled` | boolean | `true` | window | — | Log |
| `gongjubao.log.indexing.maxCommits` | number | `500000` | window | 0 or more | Log |
| `gongjubao.log.compactGraph` | boolean | `true` | window | — | Log |
| `gongjubao.log.compactReferences` | boolean | `true` | window | — | Log |
| `gongjubao.log.showTagNames` | boolean | `true` | window | — | Log |
| `gongjubao.log.showAgentCheckpoints` | boolean | `false` | window | — | Log |
| `gongjubao.signatures.allowedSigners` | string | `""` | machine | — | Log |
| `gongjubao.signatures.gpgKeyFiles` | array | `[]` | machine | — | Log |
| `gongjubao.log.collapseLinearBranches` | boolean | `false` | window | — | Log |
| `gongjubao.preferCommitDate` | boolean | `false` | window | — | Log |
| `gongjubao.log.signatureTint` | boolean | `false` | window | — | Log |
| `gongjubao.log.diffPreview.location` | string | `"right"` | window | `right`, `bottom`, `off` | Log |
| `gongjubao.log.hiddenColumns` | array | `[]` | window | — | Log |
| `gongjubao.log.groupChangedFiles` | string | `"directory"` | window | `directory`, `flat` | Log |
| `gongjubao.log.issuePattern` | string | `""` | resource | — | Log |
| `gongjubao.log.issueUrl` | string | `""` | resource | — | Log |

#### Blame

| Setting | Type | Default | Scope | Values | Shown in |
|---|---|---|---|---|---|
| `gongjubao.blame.colorMode` | string | `"author"` | window | `order`, `author`, `hide` | Blame |
| `gongjubao.blame.presentation` | string | `"column"` | window | `column`, `pane`, `currentLine` | Blame |
| `gongjubao.blame.nameFormat` | string | `"full"` | window | `full`, `first`, `last`, `initials`, `email` | Blame |
| `gongjubao.blame.ignoreWhitespace` | boolean | `false` | window | — | Blame |
| `gongjubao.blame.detectMoves` | string | `"off"` | window | `off`, `withinFile`, `acrossFiles` | Blame |
| `gongjubao.blame.showHash` | boolean | `false` | window | — | Blame |
| `gongjubao.blame.showTime` | boolean | `false` | window | — | Blame |

#### Diff, merge and external tools

| Setting | Type | Default | Scope | Values | Shown in |
|---|---|---|---|---|---|
| `gongjubao.diff.stageLineLens` | boolean | `true` | resource | — | Diff |
| `gongjubao.diff.ignorePolicy` | string | `"none"` | window | `none`, `trim`, `whitespace`, `whitespaceAndEmptyLines` | Diff |
| `gongjubao.diff.showBlame` | boolean | `false` | window | — | Diff |
| `gongjubao.diff.threeWayViewer` | string | `"webview"` | machine | `webview`, `external` | Diff |
| `gongjubao.diff.viewer` | string | `"side-by-side"` | window | `side-by-side`, `native` | Diff |
| `gongjubao.diff.everywhere` | boolean | `true` | window | — | Diff |
| `gongjubao.merge.everywhere` | boolean | `true` | window | — | Merge |
| `gongjubao.merge.incomingSide` | string | `"right"` | window | `left`, `right` | Merge |
| `gongjubao.externalTools.diff` | array | `[]` | machine | — | External Tools |
| `gongjubao.externalTools.merge` | array | `[]` | machine | — | External Tools |

#### History, stash and remote links

| Setting | Type | Default | Scope | Values | Shown in |
|---|---|---|---|---|---|
| `gongjubao.openOnRemote.hosts` | object | `{}` | resource | server URL → `bitbucketServer`, `bitbucketCloud`, `github`, `gitlab`, `azureDevOps`, `gitea` | Open on Remote |
| `gongjubao.openOnRemote.template` | string | `""` | resource | — | Open on Remote |
| `gongjubao.openOnRemote.commitTemplate` | string | `""` | resource | — | Open on Remote |
| `gongjubao.history.rangeWarningThreshold` | number | `1000` | window | 0 or more | History |
| `gongjubao.branches.groupByPrefix` | boolean | `true` | window | — | Branches view |
### Telemetry and privacy

There is no telemetry. No reporter, no transport and no telemetry setting exist (an earlier `telemetry.enabled` switch was removed because it implied a choice the user does not have). The README has a "Telemetry" section saying so. Consequences:

- **Platform switch (REQ-TEL-002).** The extension never reads `vscode.env.isTelemetryEnabled` or `onDidChangeTelemetryEnabled`; it behaves the same either way, and a source scan fails on any of them.
- **Content (REQ-TEL-003).** Nothing carries file paths, commit data or hosts, because nothing is sent.
- **Errors stay local (REQ-TEL-005).** A failed git command appears in the Git console (arguments and exit code, credentials redacted) and goes nowhere else.
- **One network call exists.** `log.hostVerification`, off by default, can ask `api.github.com` whether a commit's signature was verified. The README discloses what it sends (a commit SHA, no file contents).
- **No setting may match** `/telemetry|usage|analytics/`, and no localisation string may mention telemetry.

### Workflow

```mermaid
flowchart TD
  A["Open Settings and search GongJuBao"] --> B{"Which group"}
  B -->|"common"| C["GongJuBao group, the common ones"]
  B -->|"rest"| D["GongJuBao: Advanced group, the rest"]
  C --> E["Change a value"]
  D --> E
  E --> F["onDidChangeConfiguration fires"]
  F --> G["Code re-reads the setting at the point of use"]
  G --> H["Open views update with no reload"]
```

```mermaid
flowchart TD
  A["Build or test run"] --> B["Read contributes.configuration"]
  B --> C{"Type, default, scope and description present"}
  C -->|"no"| X["Fail REQ-SET-001"]
  C -->|"yes"| D{"git.path machine scoped, no ref, no XML, no shadowed git setting"}
  D -->|"no"| Y["Fail REQ-SET-002 to 004 or 012"]
  D -->|"yes"| E{"Matches catalogue rows in REQUIREMENTS.md 19.2"}
  E -->|"no"| Z["Fail REQ-SET-010"]
  E -->|"yes"| F["Pass"]
```
