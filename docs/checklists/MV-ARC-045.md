# MV-ARC-045 — syntax colours in a WSL window, through the GongJuBao Companion

Manual acceptance test for [REQ-ARC-045](../../REQUIREMENTS.md#3-platform-constraints-and-architecture):
in a WSL window GongJuBao runs in WSL, while the colour theme and the grammars VS Code shows are
installed on Windows. The GongJuBao Companion runs on Windows and answers GongJuBao's three
questions, so the comparison views are coloured as the editor is. UT-ARC-045 and IT-ARC-045 cover
the answers and both paths in one local VS Code; this checklist is the evidence for the cross-host
part once the record at the bottom carries the date and who ran it.

```mermaid
flowchart LR
  subgraph W["Windows: VS Code's UI host"]
    T["theme and grammar extensions"] --> C["GongJuBao Companion<br/>gongjubaoCompanion.theme / .grammars / .grammar"]
  end
  subgraph L["WSL: the remote extension host"]
    I["GongJuBao<br/>checks every answer"] --> V["comparison views<br/>coloured"]
  end
  I -->|"executeCommand, routed by VS Code"| C
  C -->|"plain JSON, protocol 1"| I
```

**What was run by an agent, and what was not.** In one local VS Code with both extensions loaded
(the `companion` tier 2 label), an agent checked that the companion answers, that colours through
it equal the local path's, that a theme switch recolours, and that without the companion one notice
is shown and this side's theme is used. That VS Code routes a command from the WSL extension host to
the Windows one, and that a `["ui"]` extension installed from WSL lands on Windows, only a WSL run
can show: every step below is **untested by an agent**.

In a WSL window on a Windows 11 VM (VS Code 1.148.0, Ubuntu), an agent ran the notice's **Install** from
an extension test, with the publisher trusted beforehand in a private profile: the companion 1.2.1 came
from the Marketplace into the Windows extensions folder, the WSL `~/.vscode-server/extensions` stayed empty,
and the views took the companion's theme 3 s after the click, with no reload. **Show in Marketplace** ran
without an error. VS Code's question "Do you trust the publisher?" was not clicked by a person.

## You need

- Windows with WSL 2 and VS Code with the **WSL** extension (`ms-vscode-remote.remote-wsl`).
- The two files from the release (or built from the repository with `npm run release`, which
  writes both to `dist/`):
  - `gongjubao-0.11.7.vsix`: GongJuBao, installed **in WSL**;
  - `gongjubao-companion-1.0.0.vsix`: the companion, installed **on Windows**.
- A repository in WSL with a TypeScript file that has a commit you can compare against.

## Procedure

1. **Install GongJuBao in WSL.** Open a WSL window (`code .` in a WSL terminal), then in that
   window's terminal: `code --install-extension gongjubao-0.11.7.vsix`.
   **You should see:** in the Extensions view, GongJuBao under **WSL: … – INSTALLED**.
2. **Install the companion on Windows.** In a Windows terminal (PowerShell or cmd), not in WSL:
   `code --install-extension gongjubao-companion-1.0.0.vsix`.
   **You should see:** GongJuBao Companion under **LOCAL – INSTALLED** in the WSL window's
   Extensions view. Reload the WSL window (**Developer: Reload Window**).
3. **A coloured comparison.** With the theme **Dark Modern**, open a TypeScript file's comparison
   with an earlier commit (for example from the Log, **Compare with Local**).
   **You should see:** keywords, strings and comments coloured as in the editor, not plain.
4. **JSON, YAML and bazel.** In the same repository, commit a `.json`, a `.yaml` and a
   bazel file (`BUILD.bazel` or a `.bzl`), with the **Bazel** extension installed in the WSL window, then
   change each and open its comparison twice: from the Log (**Compare with Local**) and from the file's
   History.
   **You should see:** each coloured as in the editor: JSON keys and strings, YAML keys, bazel's keywords
   and strings. Write in the Record which of the six comparisons were plain, if any.
5. **A theme switch.** Switch to **Light Modern** (Ctrl+K Ctrl+T).
   **You should see:** the comparison recolours to Light Modern's colours without a reload.
6. **A theme from the Marketplace on Windows.** Install any colour theme extension in the WSL window
   (it installs on Windows, as themes do), select it.
   **You should see:** the comparison in that theme's colours.
7. **The log.** **View: Output**, channel **GongJuBao**.
   **You should see:** no line saying the theme is not installed where GongJuBao runs, and no line
   starting `Syntax colours: Companion:` (a refused answer).
8. **Without the companion.** Uninstall GongJuBao Companion from the **LOCAL** list, reload the
   WSL window, and open the comparison again.
   **You should see:** once, a notice "Syntax colours: GongJuBao runs in the remote session (wsl)
   and cannot read the theme and grammars VS Code shows, which are on this computer. Install the
   GongJuBao Companion extension locally …" with **Install** and **Not now**; **Install** opens
   the GitHub releases page. The comparison is plain. Reopening the comparison does not show the
   notice again in this session.
9. **Put it back.** Install the companion on Windows again (step 2) and reload.
   **You should see:** the comparison coloured again.

## Record

| Date | VS Code | Windows / WSL distribution | Who | Result (steps that differed, with what was seen) |
|---|---|---|---|---|
| | | | | |
