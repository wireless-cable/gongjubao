# Accessibility

GongJuBao is for everyone who uses VS Code. We want each function to work with the keyboard alone, with a
screen reader and with a high-contrast theme. When we find a barrier, we treat it as a bug.

## What works

Each item below is checked in the code and, where we name a test, by a test.

- **Keyboard use.** The Log (a grid), the History view, the Changes tree, the column header and the context
  menus have key handlers. They use the arrow keys, Enter, Space and Escape. Alt+Left and Alt+Right move a
  column. Only one row is in the tab order, and the arrow keys move inside it. The interactive rebase editor
  moves a row with Alt+arrow. Tab is not trapped. A test (E2E-A11Y-001) does a full run with the keyboard only,
  from the filter field to a started interactive rebase.
- **Screen reader labels.** The Log is a grid (`role="grid"`, with rows, cells and a row count). Each row has a label with the
  subject, author, date, hash and refs. The toolbar, the buttons that have only an icon, the toggles
  (`aria-pressed`), the menus and the trees carry `aria-label`. Where they apply, they also carry
  `aria-expanded`, `aria-checked` or `aria-selected`. The merge view tells you the number of
  conflicts that remain in a live region. Tests (UT-A11Y-003) read the roles and the labels in the source of
  the webviews. No test reads the accessibility tree of a running window. We have not tested with a screen
  reader.
- **Themes.** The webviews take their colours from the theme of VS Code, so they follow Light, Dark and the
  high-contrast themes. They change at once when you change the theme. The style sheets have rules for
  the high-contrast themes. One test (E2E-A11Y-012) checks that the selected row of the Log is visible in
  Dark Modern and in both high-contrast themes. Another test (E2E-A11Y-004) reads the merge view and the Log
  toolbar in Dark, Light and High Contrast.
- **Focus indicators.** Buttons, links, check boxes and rows draw an outline in the `focusBorder` colour of
  your theme when they have the focus.
- **Not by colour alone.** File status, refs and conflicts also have a letter, a text or a shape (UT-A11Y-004).
- **Reduced motion.** The animations in the webviews are switched off when your system asks for reduced motion (UT-A11Y-006 checks the Log style sheet).

## Known limits

- The change map (the strip beside a diff or merge) and the handle that resizes a Log column work with a
  mouse only. They are not in the keyboard order, and the change map is hidden from screen readers. You can
  scroll the editor and move the columns with the keyboard. There is no key for the width of a column.
- We have not written the tests for these: focus on open and close, the accessibility tree in a running
  window, grey-scale views and contrast. Only the blame colours have a contrast test. The rest follows the
  theme of VS Code.
- We have not tested with a screen reader or with a person who uses assistive technology. If you do, please
  tell us what you find.

## Report a barrier

Open a [new issue](https://github.com/wireless-cable/gongjubao/issues/new/choose) and select the accessibility form.
Tell us the view, your VS Code version, your theme, and your assistive technology if you use one.
