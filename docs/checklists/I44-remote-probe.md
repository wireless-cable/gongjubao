# I44 remote probe — can the remote extension host read the client's theme and grammars?

in a WSL session the diff and merge views are not syntax-coloured. GongJuBao runs on
the remote side, and VS Code's server ships no theme and no grammar extension (measured on the
1.141 server for Linux, 2026-10-12); the editor tokenizes on the Windows client. Whether the remote
extension host can *see* the client's theme and grammar extensions, and *read* their files through
`vscode.workspace.fs`, decides the fix: if it can, GongJuBao reads them from there; if not, the
remaining option is to bundle VS Code's default theme and the commonest grammars.

The probe is a two-file extension, `i44-remote-probe/`, marked `"extensionKind": ["workspace"]` so it
runs where GongJuBao runs. Its one command writes `~/i44-probe-report.txt` on that side and opens
it: one line per theme or grammar extension it can see, with its kind (UI or Workspace), its URI and
whether `workspace.fs.readFile` of its theme or grammar file returns bytes.

**What was run by the agent, and what was not.** `build.sh` was run (2.86 KB `.vsix`) and the
command was run locally, in a test VS Code 1.141 with Catppuccin and the Bazel extension installed:
the report listed 99 extensions, the built-ins as kind UI, and every file read. Nothing was run in
WSL, SSH or a Dev Container; that is what this checklist is for.

## Steps (on the Windows computer, in the VS Code window connected to WSL)

1. Get the three files of `docs/checklists/i44-remote-probe/` (`package.json`, `extension.js`,
   `build.sh`) into a directory in WSL. **The repository is private, so a plain `curl` of
   raw.githubusercontent.com gets a 404** (measured). Either copy the folder from a checkout of
   this repository, or, if `gh` is signed in inside WSL:

   ```sh
   mkdir -p /tmp/i44 && cd /tmp/i44 && for f in package.json extension.js build.sh; do gh api "repos/wireless-cable/gongjubao/contents/docs/checklists/i44-remote-probe/$f" -H 'Accept: application/vnd.github.raw' > "$f"; done
   ```

   (The `gh api` form was run by an agent on the Linux machine, signed in, and returned all three
   files; `gh` inside WSL was not tried.) Then, in that directory:

   ```sh
   sh build.sh && code --install-extension i44-remote-probe.vsix
   ```

   *Untested by an agent:* that `code` in the WSL terminal installs into the WSL side (VS Code's
   documented behaviour). `build.sh` needs `node` and `npx` in WSL.
2. *Developer: Reload Window*.
3. Run **I44 Probe: Report Theme and Grammar Sources** from the Command Palette. The report opens.
4. Paste the report as a comment.
5. Remove the probe: `code --uninstall-extension gongjubao-probe.i44-remote-probe`.

## Reading the report

- `remoteName=wsl` on the first line: the probe ran on the remote side, as GongJuBao does.
- A line for `Catppuccin.catppuccin-vsc` or `vscode.theme-defaults`: the remote host *sees* the
  client's theme. `fs.readFile=… bytes` on it: it can also *read* it — fix (b) works.
- No such line, or `fs.readFile=error: …`: the remote host cannot reach the client's themes — the
  choice is the bundled default theme and grammars (≈ 168 KB more in the `.vsix`, measured) or plain
  views in remote sessions.

## Record

- Date:
- Run by:
- VS Code version, OS, remote kind:
- Theme line(s) and their `fs.readFile` result:
- A grammar line (`vscode.json` or `vscode.yaml`) and its result:
