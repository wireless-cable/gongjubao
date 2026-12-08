## Reading a diff

A diff opens in the side-by-side view: two columns in one tab, with the changed blocks linked
between them. You cannot type in the left column. The right column is your file, and you can type in it.

- **Checkboxes** stage. Tick a block to stage the whole block. Tick a box on a line to stage only
  that line. Git stages your ticks when you leave the tab or the window.
- **Arrows** between the columns act on one block: stage it, unstage it or roll it back.
- **Rollback** puts the old lines back in your file.
- **Unstaged Changes Only** in the toolbar compares Staged with Local, so you see only what is
  not staged yet.

To use VS Code's own diff editor in one tab, press **Switch to VS Code's Diff Editor**. To use it
for every diff, set `gongjubao.diff.viewer` to `native`.

## Two settings for VS Code's own diff editor

These two settings change how VS Code's own diff editor reads. The side-by-side view does not use
them.

| | |
|---|---|
| `diffEditor.hideUnchangedRegions.enabled: true` | Hides the unchanged lines, so you see only the changes. |
| `diffEditor.renderMarginRevertIcon: false` | Removes VS Code's revert arrow from the gutter. |

A theme colour, not a setting, controls the hatching drawn over the gap opposite an added line.
Put it in `workbench.colorCustomizations`:

```json
"workbench.colorCustomizations": { "diffEditor.diagonalFill": "#00000000" }
```

These settings apply to every diff in VS Code, so this extension does not write them for you.
