# MV-ARC-043 — the extension runs where the repository is (Dev Container)

Manual acceptance test for [REQ-ARC-043](../../REQUIREMENTS.md#3-platform-constraints-and-architecture):
`extensionKind` is `["workspace"]`, so in a Dev Container the extension runs inside the container,
on the container's repository and its `git`. It is evidence for the requirement once the record
at the bottom carries the date and who ran it (§1.1); until then the requirement stays in
`tests/uncovered.baseline`.

**How it tells the two apart.** `prepare.sh` mounts a fixture repository into the container at a
path that, on the host, holds a *different* repository (the decoy). An extension running in the
container shows the fixture's commits there; one running on the host would find the decoy's.

```mermaid
flowchart LR
  F["host: DIRECTORY/fixture<br/>three commits, then step 7's"] -->|"bind mount"| C["container: DIRECTORY/decoy<br/>(the fixture)"]
  D["host: DIRECTORY/decoy<br/>the decoy's one commit"]
  C --> E["extension in the container<br/>shows the fixture's commits"]
  D -.->|"what an extension on the host would show"| H["the decoy's commit"]
```

**What was run by an agent, and what was not.** Each step says which. Last walked on
2026-11-03 at commit 2c65c9a1 (manifest version 0.11.6), on Linux with Docker 29.9.0 and the
Dev Containers extension 0.469.0: step 1 with both `sh` and `zsh`; the container itself brought
up by the Dev Containers extension's own CLI (`devContainersSpecCLI.js up`, the same
`devcontainer.json`, mount and workspace folder the UI uses); step 7's commit and its
missing-identity refusal made with `git` in that image; steps 8 and 9's commands; step 10's
`dubious ownership` control. The command names in steps 5, 7 and 10 and the button order in
step 7 were checked against `package.json`. What happens in VS Code's window — steps 2–7 and
10 as seen on screen — **needs a manual run**: no agent drove the Dev Containers UI.

## You need

- Linux or macOS with Docker running, and VS Code with the **Dev Containers** extension
  (`ms-vscode-remote.remote-containers`).
- This repository checked out and its dependencies installed (`npm ci`).

## Procedure

1. **Prepare** (run by the agent). From the repository root:

   ```sh
   sh docs/checklists/mv-arc-043/prepare.sh
   ```

   It takes a directory as its argument, `$HOME/mv-arc-043` by default, and refuses one that
   exists. The commands below assume the default; with another directory, put it in their place.
   *Verified here* (`sh` and `zsh`, about 10 s). It ends with:

   ```text
   package : <DIRECTORY>/gongjubao.vsix
   fixture : <DIRECTORY>/fixture  (open this folder in VS Code)
             <hash> MV-ARC-043 fixture: third commit  (3 commits)
   decoy   : <DIRECTORY>/decoy  (the container sees the fixture at this path)
             <hash> MV-ARC-043 decoy: the host's repository at the container's path
   ```

2. **Open the fixture** (*needs a manual run*; the container it builds was *verified here* with the
   Dev Containers CLI: workspace folder `<DIRECTORY>/decoy`, user `root`):
   `code "$HOME/mv-arc-043/fixture"`. VS Code offers
   *Reopen in Container*; if it does not, run **Dev Containers: Reopen in Container** from the
   Command Palette. The first time, it builds the image (`debian:stable-slim` with `git`).
   **You should see:** the status bar's remote indicator reads `Dev Container: MV-ARC-043`, and
   the Explorer's root is `decoy` with `history.txt`, `gongjubao.vsix` and `.devcontainer/` in
   it — the fixture's files, **not** `decoy.txt`.

3. **Install the package into the container**: in the Explorer,
   right-click `gongjubao.vsix` → **Install Extension VSIX**; or Extensions view → `…` →
   **Install from VSIX…** and pick `<DIRECTORY>/decoy/gongjubao.vsix` (the path inside the
   container).

4. **Confirm where it is installed**. **You should see:** in the
   Extensions view, *GongJuBao* listed under **DEV CONTAINER: MV-ARC-043 – INSTALLED**, not
   under **LOCAL – INSTALLED**.

5. **Read the log**: Command Palette → **GongJuBao: Show Git Tool
   Window**. **You should see:** the Log lists three commits, newest first —
   `MV-ARC-043 fixture: third commit`, `… second commit`, `… first commit`, author `MV-ARC-043` —
   and **not** `MV-ARC-043 decoy: …`.

6. **Make a change**: open `history.txt`, add the line
   `MV-ARC-043: committed from the container`, save.

7. **Commit it from the Commit tool window** (*needs a manual run*; the identity refusal and the
   commit from `git` in the container were *verified here*): **GongJuBao: Show Commit
   Tool Window**; in Changes, tick `history.txt`; **Open Commit Message** (the view title's first
   button), type `MV-ARC-043: committed from the container`, then **Commit** (view title).
   **You should see:** the Log's newest row is `MV-ARC-043: committed from the container`.
   If the commit is refused for a missing identity (git's `Author identity unknown`; measured in
   the container when none is set), set one in the container's terminal and commit again:

   ```sh
   git config --global user.name "<your name>"
   git config --global user.email "<your email>"
   ```

   (Dev Containers usually copies your host `~/.gitconfig` in, in which case this is not needed.)

8. **In the container**: **Terminal → New Terminal** (it opens
   inside the container, in the workspace), then:

   ```sh
   sh verify-container.sh
   ```

   **You should see** the shape of [`expected-container.txt`](mv-arc-043/expected-container.txt):
   the workspace path `<DIRECTORY>/decoy`, the commit from step 7 with its full hash, and the
   extension's directory under `/root/.vscode-server/extensions/` (its name,
   `wireless-cable.gongjubao-<version>` with the `version` of this checkout's `package.json`, is
   predicted from the manifest, not observed: no agent installed the package into a VS Code
   server).

9. **On the host** (*verified here*), in a host terminal:

   ```sh
   sh "$HOME/mv-arc-043/fixture/verify-local.sh" "$HOME/mv-arc-043/decoy"
   git -C "$HOME/mv-arc-043/fixture" log -1 --format='%H %s'
   ```

   **You should see:** the first prints the shape of
   [`expected-local.txt`](mv-arc-043/expected-local.txt) — the **same path** as step 8 but the
   **decoy's** commit; the second prints step 8's hash and message (the fixture is the host side
   of the mount). Same path, two repositories: the extension worked on the container's.

10. **The Git console** (*needs a manual run*; the `dubious ownership` refusal without the image's
    `safe.directory` was *verified here*): **GongJuBao: Show Git Console**. **You should
    see:** the git commands the extension ran — the log, the status, the commit — and none
    failing with `not a git repository` or `detected dubious ownership` (the image marks the
    workspace safe, since it is mounted from the host and owned by the host's user; measured:
    without that, git in the container refuses it).

11. **Clean up** (*verified here*). Step 7's commit is written by `root` in the container, so
    with rootful Docker some of `fixture/.git/objects` belong to `root` on the host and a plain
    `rm -rf` is refused (measured: 6 entries, object directories among them). Give them back to your user first:

    ```sh
    docker run --rm --mount "type=bind,source=$HOME/mv-arc-043/fixture,target=/f" debian:stable-slim chown -R "$(id -u):$(id -g)" /f
    rm -rf "$HOME/mv-arc-043"
    ```

## Record

Date:
Run by:
VS Code version, Dev Containers version, host OS:
Result (each step passed, or what happened):
