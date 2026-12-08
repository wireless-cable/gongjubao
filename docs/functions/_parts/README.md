# How the functionality reference is kept current

`docs/functions/REFERENCE.md` is **generated**. Edit the files here, then run:

```sh
node tools/docs.mjs          # rebuild REFERENCE.md and check everything
node tools/docs.mjs --check  # check only (this is what `npm run check` runs)
```

## What lives where

| File | What it holds |
|---|---|
| `areas.json` | The functionalities, in reference order: `slug`, `title`, whether they are Git actions, and the requirement prefixes they own. |
| `<slug>.md` | The functionality's section in the reference: `## Title`, a **Requirements:** line, a **Tests:** line linking every test ID, the description, and a mermaid workflow. |
| `<slug>.quickref.json` | One row per user-reachable action: `action`, `command` (or `null`), `access` (how a person reaches it), `git`. |
| `owners.json` | For a command that several sections describe, the one section whose quick reference lists it. |
| `../tests/<slug>.md` | One entry per test ID: `<a id="<id lower-case>"></a>`, a `## <ID> — <title>` heading, where it is (`file:line`, whose line `npm run docs` keeps current) and what it covers, what it tests in plain words, and a mermaid diagram when the test has a real flow. |

## When you change the code

The check fails the build, so these are not optional:

| You… | Then… |
|---|---|
| add or rename a command in `package.json` | add a row to the owning `<slug>.quickref.json` (and to `owners.json` if two sections describe it) |
| remove a command | remove its row |
| add a test whose title starts with a test ID | add its entry to `../tests/<slug>.md` and link it from the **Tests:** line in `<slug>.md` |
| add a requirement to `REQUIREMENTS.md` | name it on the **Requirements:** line of the section that owns its prefix |
| change behaviour a section describes | update the description and the workflow diagram |

Test IDs follow the tier of the file: `UT-` for `tools/*.test.mjs`, `IT-` for `tests/integration/`, `E2E-` for `tests/ui/`. The number mirrors the requirement it tests (`UT-SYN-001` tests `REQ-SYN-001`), and the requirement names the ID on its **Tests:** line in `REQUIREMENTS.md`.

Mermaid diagrams render on GitHub. Keep them to `flowchart` or `sequenceDiagram`, quote every label (`A["Open the log"]`), and keep them under about 15 nodes.
