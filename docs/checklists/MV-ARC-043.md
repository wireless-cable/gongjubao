# MV-ARC-043 — the extension runs where the repository is (Dev Container)

Manual acceptance test for [REQ-ARC-043](../../REQUIREMENTS.md#3-platform-constraints-and-architecture):
`extensionKind` is `["workspace"]`, so in a Dev Container the extension runs inside the container,
on the container's repository and its `git`. It is evidence for the requirement once the record
at the bottom carries the date and who ran it (§1.1).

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

## Run it automatically

One command does the 11 steps in a real VS Code window, on a display of its own, and then two controls:

```sh
npm ci
tools/with-lock.sh tools/offscreen.sh node docs/checklists/mv-arc-043/run.mjs DIRECTORY PACKAGE.vsix
```

- `DIRECTORY` must not exist. The run makes it, and changes nothing when it exists. The screenshots of each step,
  `results.txt` (with the versions) and the log of a build stay there.
- `PACKAGE.vsix` is the package to install. Without it, the run builds this checkout.
- It needs Linux with Docker, `xvfb-run` and the network. VS Code puts its server in the container.
- Exit code 0: each step passed, and each control gave the answer of the host.
- It is not a part of the gate.

The window has its own user data, extensions and home folder in `DIRECTORY/work`. It gets no ssh agent, gpg agent or git
configuration of yours. The container mounts only the fixture. The run removes this folder, its containers and its image. The base
image `debian:stable-slim` stays.

The controls put the extension on the host:

| Control | Result that the run requires |
|---|---|
| The same window in the container, with `remote.extensionKind` set to `ui` for the extension | Step 4 fails: the extension is under *Local - Installed*. Step 5 fails: Changes says *No Git repository is open in this workspace.* and the Log is empty. |
| The decoy opened on the host, at the same path | Step 5 fails: the Log shows the commit of the decoy. |

## By hand

### You need

- Linux or macOS with Docker running, and VS Code with the **Dev Containers** extension
  (`ms-vscode-remote.remote-containers`).
- This repository checked out and its dependencies installed (`npm ci`).

### Procedure

1. **Prepare**. From the repository root:

   ```sh
   sh docs/checklists/mv-arc-043/prepare.sh
   ```

   It takes a directory as its argument, `$HOME/mv-arc-043` by default, and refuses one that
   exists. A second argument names a package to use instead of a build. The commands below assume the
   default; with another directory, put it in their place.
   It ends with:

   ```text
   package : <DIRECTORY>/gongjubao.vsix
   fixture : <DIRECTORY>/fixture  (open this folder in VS Code)
             <hash> MV-ARC-043 fixture: third commit  (3 commits)
   decoy   : <DIRECTORY>/decoy  (the container sees the fixture at this path)
             <hash> MV-ARC-043 decoy: the host's repository at the container's path
   ```

2. **Open the fixture**:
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

5. **Read the log**: Command Palette → **GongJuBao: Show Git
   Panel**. **You should see:** the Log lists three commits, newest first —
   `MV-ARC-043 fixture: third commit`, `… second commit`, `… first commit`, author `MV-ARC-043` —
   and **not** `MV-ARC-043 decoy: …`.

6. **Make a change**: open `history.txt`, add the line
   `MV-ARC-043: committed from the container`, save.

7. **Commit it from the Commit view**: **GongJuBao: Show Commit View**; in Changes, press **+** on
   `history.txt`; **Open Commit Message** (the view title's first button), type
   `MV-ARC-043: committed from the container`, then **Commit** (view title).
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
   `wireless-cable.gongjubao-<version>`, has the version of the package).

9. **On the host**, in a host terminal:

   ```sh
   sh "$HOME/mv-arc-043/fixture/verify-local.sh" "$HOME/mv-arc-043/decoy"
   git -C "$HOME/mv-arc-043/fixture" log -1 --format='%H %s'
   ```

   **You should see:** the first prints the shape of
   [`expected-local.txt`](mv-arc-043/expected-local.txt) — the **same path** as step 8 but the
   **decoy's** commit; the second prints step 8's hash and message (the fixture is the host side
   of the mount). Same path, two repositories: the extension worked on the container's.

10. **The Git console**: **GongJuBao: Show Git Console**. **You should
    see:** the git commands the extension ran — the log, the status, the commit — and none
    failing with `not a git repository` or `detected dubious ownership` (the image marks the
    workspace safe, since it is mounted from the host and owned by the host's user; measured:
    without that, git in the container refuses it).

11. **Clean up**. Step 7's commit is written by `root` in the container, so
    with rootful Docker some of `fixture/.git/objects` belong to `root` on the host and a plain
    `rm -rf` is refused (measured: 6 entries, object directories among them). Give them back to your user first:

    ```sh
    docker run --rm --mount "type=bind,source=$HOME/mv-arc-043/fixture,target=/f" debian:stable-slim chown -R "$(id -u):$(id -g)" /f
    rm -rf "$HOME/mv-arc-043"
    ```

## Record

Date: 2026-12-28
Run by: an agent (Claude), with `run.mjs`
Package: `gongjubao-1.3.0.vsix` of the public release v1.3.0, SHA-256 checked
VS Code version, Dev Containers version, host OS: 1.151.1, 0.491.0, Linux (Gentoo) with Docker 29.10.1
Result (each step passed, or what happened): the 11 steps passed; the controls gave the answer of the host. In step 7, git
first refused the commit (`Author identity unknown`), as step 7 describes. The commit passed after the identity was set.
