# Test workspaces

Workspace shapes for the labelled runner configurations of `.vscode-test.mjs`
(REQ-TST-020). The repositories inside them are **built at setup, never committed**
(REQ-TST-040) — `tools/test-workspaces.mjs` constructs them with WP-0.8's `Fixture`, so
the pinned environment applies, and this directory carries only the workspace definitions
that point at the result.

Everything built here is gitignored. `node tools/test-workspaces.mjs` rebuilds the lot and
prints what it made; `.vscode-test.mjs` calls the same function before launching.

- `scratch/` — one repository, for `default` and `minimum`.
- `insiders/scratch` — the same, made by the upcoming git that `insiders` runs with.
- `untrusted/` — one repository, for the `untrusted` label. See DEVELOPING.md: that label
  cannot actually open a workspace untrusted.
- `parent/inj` — one folder, `parent/`, with the repository one directory down, for
  `parentFolder`. Its workspace path is `inj`, and it is the only fixture whose is: the
  others put the repository *at* the folder (`''`) or open more than one folder (which
  prefixes the folder name). That branch of `toWorkspacePath` was reached by no test until
  this fixture, and it is the middle of the three shapes `RepositoryManager.locate` records
  as measured-broken.
- `containing/repo` — one repository, opened at `repo/a/b/c/d`, four levels below its root,
  for `containing`. Discovery descends from a folder and found nothing here; the
  folder's containing working tree is registered with the folder's workspace path and an
  offset of `a/b/c/d`.
- `multi-root/{app,sdk,docs}` + `multi-root.code-workspace` — three roots, one repository
  each, for `multiRoot`. No repository is at a workspace path of `''` here, which is the
  shape that *masked* the resolver defect WP-1.9 fixed — a resolver asked in the wrong path
  space still answered correctly when the answer was `''`, because everything contains it.
- `nested/{app,docs}` + `nested.code-workspace` — two roots, with a third repository at
  `app/vendor/sdk`, for `nestedRepos`. This is REQ-GIT-001's acceptance shape: git in
  `app` reports `?? vendor/` whatever happens inside `sdk`, and REQ-GIT-032 is the
  requirement that the extension must not repeat that.
