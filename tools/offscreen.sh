#!/bin/sh
# Run a command — tier 2 or tier 3 — off screen: on a private Xvfb display, never the desktop.
#
#   tools/offscreen.sh npx vscode-test --label default
#   TEST_RESOURCES="$PWD/.vscode-test/extest" tools/offscreen.sh npm run test:ui
#
# Measured, each line is a failure it prevents:
# - Electron picks Wayland from XDG_SESSION_TYPE even with WAYLAND_DISPLAY unset, and the
#   window then opens on the desktop's session, not on Xvfb; there it stopped producing frames:
#   requestAnimationFrame ran 0 times a second, VS Code's menus stayed at opacity 0, and the
#   three-pane view never drew its bands. Both hints are removed, and X11 is asked for.
# - Without a window manager the window opens at 1440x900; mutter, when installed, maximises it
#   to the screen and gives it focus as a desktop would.
# - Its own display is also its own clipboard: the tier-2 clipboard tests no longer read what
#   the user (or another run) copied.
# GONGJUBAO_OFFSCREEN=1 marks the run, so a script that opens VS Code (tools/offscreen.mjs) knows it is
# off screen and does not wrap itself again.
# TEST_RESOURCES gives tier 3 its own VS Code and settings instead of the shared
# /tmp/test-resources, so two worktrees can run at once.
exec env -u WAYLAND_DISPLAY -u XDG_SESSION_TYPE ELECTRON_OZONE_PLATFORM_HINT=x11 GONGJUBAO_OFFSCREEN=1 \
  xvfb-run -a -s "-screen 0 1920x1080x24" sh -c '
    if command -v mutter >/dev/null 2>&1; then
      mutter --x11 --replace >/dev/null 2>&1 &
      wm=$!
      sleep 2
    fi
    "$@"
    status=$?
    [ -n "$wm" ] && kill "$wm" 2>/dev/null
    exit $status' offscreen "$@"
