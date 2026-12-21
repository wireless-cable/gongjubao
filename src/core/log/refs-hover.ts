/**
 * When the popup of a commit's refs opens, and how long it stays open (REQ-LOG-004).
 *
 * Opened when the pointer was on `+N` for `REFS_OPEN_MS`, so that a pointer that crosses it opens nothing; kept while the pointer is on `+N` or in the popup, closed `REFS_CLOSE_MS` after it
 * left both. A right-click in the popup opens VS Code's menu, which is drawn outside the page: the pointer leaves the
 * page to reach it and no event says that the menu is open. So the popup is held from the right-click until the page
 * gets the keyboard or the pointer back.
 *
 * No DOM here, so a test drives it with a clock of its own.
 */

export const REFS_OPEN_MS = 150;
export const REFS_CLOSE_MS = 500;

/** Opens the popup of the `+N` that the pointer stays on. */
export class RefsOpening<Chip> {
  private on: Chip | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly open: (chip: Chip) => void) {}

  /** The pointer is on `chip`, or on none whose popup is to open. */
  over(chip: Chip | null): void {
    if (chip === this.on) return;
    clearTimeout(this.timer);
    this.on = chip;
    if (chip !== null) this.timer = setTimeout(() => { this.open(chip); }, REFS_OPEN_MS);
  }
}

export class RefsHover {
  private inside = true;
  /** `opening`: right-clicked, the pointer still in the page. `away`: the menu has the pointer or the keyboard. */
  private menu: 'none' | 'opening' | 'away' = 'none';
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly close: () => void) {}

  /** The pointer is over something in the page: `on` when that is `+N` or the popup. */
  over(on: boolean): void {
    this.inside = on;
    if (this.menu === 'away') this.menu = 'none';
    this.settle();
  }

  /** The pointer left the page. */
  leftPage(): void {
    this.inside = false;
    if (this.menu === 'opening') this.menu = 'away';
    this.settle();
  }

  /** A right-click on a name. */
  menuOpened(): void {
    this.menu = 'opening';
    this.settle();
  }

  /** The page lost or got the keyboard. */
  focused(has: boolean): void {
    if (!has && this.menu === 'opening') this.menu = 'away';
    else if (has && this.menu === 'away') this.menu = 'none';
    this.settle();
  }

  /** The popup is gone: nothing closes it later. */
  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** One close waits at a time; a pointer that moves about outside does not put it off. */
  private settle(): void {
    if (this.inside || this.menu !== 'none') this.stop();
    else this.timer ??= setTimeout(this.close, REFS_CLOSE_MS);
  }
}
