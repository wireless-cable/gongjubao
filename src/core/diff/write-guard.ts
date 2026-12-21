/**
 * REQ-DIF-118: a diff or merge view's writes, one at a time, and none while another
 * GongJuBao git command runs in the view's repository. No `vscode` here: the host gives it how to post
 * to the page and whether the repository's queue holds a job now.
 */
import { message, type Message } from '../l10n/message';
import type { Lock } from '../git/queue';

/** The id of the page's element that holds `WRITE_TEXT`, localised by the host. */
export const WRITE_TEXT_ID = 'write-text';

/** What the indicator says while the view's own write runs: the page shows `saving` or `staging` at once on the press. */
export const WRITE_TEXT = {
  saving: message('Saving…'),
  staging: message('Staging…'),
  refreshing: message('Refreshing…'),
  /** The next or previous file of the Changes list takes a while (REQ-DIF-127). */
  opening: message('Opening the next file…'),
  openingBefore: message('Opening the file before…'),
  /** A write pressed while the next file opens is dropped: it would go into that file. */
  openingWhy: message('Opening: wait for the next file'),
  /** The badge while another command holds the repository; the reason is in the tooltip and read out. */
  waiting: message('Waiting…'),
  /** An off control's tooltip while the view's own write runs, in DESIGN §8.1's shape *<State>: <what to wait for>*. */
  savingWhy: message('Saving: wait for the save to finish'),
  stagingWhy: message('Staging: wait for the staging to finish'),
  refreshingWhy: message('Refreshing: wait for the view to show the result'),
} as const satisfies Record<string, Message>;

/** The words the page read from `#write-text`; English for any that are missing. */
export function writeText(raw: string | null | undefined): Record<keyof typeof WRITE_TEXT, string> {
  let given: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(raw ?? '{}');
    if (typeof parsed === 'object' && parsed !== null) given = parsed as Record<string, unknown>;
  } catch {
    // Not JSON: English.
  }
  const word = (key: keyof typeof WRITE_TEXT) => (typeof given[key] === 'string' ? given[key] as string : WRITE_TEXT[key].message);
  return Object.fromEntries(Object.keys(WRITE_TEXT).map((key) => [key, word(key as keyof typeof WRITE_TEXT)])) as Record<keyof typeof WRITE_TEXT, string>;
}

/**
 * What the page shows. `label`: the view's own write runs (*Saving…*), so the indicator shows it and the
 * write controls are off. `reason`: another GongJuBao git command runs in the repository, so the
 * controls are off and say why; `tree` (with a reason only): that command can change the working tree, so a
 * save to a working file is off too (REQ-DIF-119). Both null: idle.
 */
export interface WriteState {
  readonly label: string | null;
  readonly reason: string | null;
  readonly tree?: boolean;
  /** Set on the post that answers a refused press: the page reads the reason out again. */
  readonly refused?: true;
}

export class WriteGuard {
  /** The view's own writes running now (a refused press is not one); a box write can overlap a Save. */
  private active = 0;
  private label: string | null = null;
  private locked: Lock = null;

  constructor(
    private readonly post: (state: WriteState) => void,
    /** The localised "Waiting: another git command runs in <repo>". */
    private readonly reasonText: () => string,
    /** The repository's lock now (`RepositoryQueue.busyAt`); asked when the view's own write ends. */
    private readonly queued: () => Lock = () => null,
  ) {}

  get state(): WriteState {
    if (this.active > 0) return { label: this.label, reason: null };
    return this.locked === null ? { label: null, reason: null } : { label: null, reason: this.reasonText(), tree: this.locked === 'tree' };
  }

  get busy(): boolean {
    return this.active > 0 || this.locked !== null;
  }

  /**
   * A press from the page (Save, an arrow into the index). **Refused** while busy: the page built its text
   * from what it showed before the running write, so running it after would overwrite that write (the
   * two-arrow race). The current state is posted, so the page that went busy on the press follows the host.
   */
  async press(label: string, work: () => Promise<void>, options: { readonly file?: boolean } = {}): Promise<boolean> {
    // `file`: the press writes a working file, not through git (the diff's Save): only a command that can change the
    // working tree stops it, not an add or a commit (REQ-DIF-119).
    if (options.file ? this.active > 0 || this.locked === 'tree' : this.busy) {
      this.tell(true);
      return false;
    }
    await this.hold(label, work);
    return true;
  }

  /** A write that is not refused (the stage boxes' write on focus loss, chained per file): shown while it runs. */
  async hold(label: string, work: () => Promise<void>): Promise<void> {
    this.active++;
    try {
      this.say(label);
      await work();
    } finally {
      this.active--;
      if (this.active === 0) {
        this.label = null;
        // The view's own git commands made the queue busy; what is still queued now is another's.
        this.locked = this.queued();
        this.tell();
      }
    }
  }

  /** The running write's next step (*Staging…*, *Refreshing…*). */
  say(label: string): void {
    if (this.active === 0) return;
    this.label = label;
    this.tell();
  }

  /** The repository's lock changed (`RepositoryQueue.onBusy`); a view with no write control passes null. */
  lock(lock: Lock): void {
    if (this.locked === lock) return;
    this.locked = lock;
    if (this.active === 0) this.tell();
  }

  /**
   * The state to the page. A post that throws (the tab closed while its boxes are written: `Webview is disposed`)
   * changes nothing here: the count of running writes must stay balanced, or the view refuses every press after.
   */
  private tell(refused = false): void {
    try {
      this.post(refused ? { ...this.state, refused: true } : this.state);
    } catch {
      // The page is gone; the next one asks for the state when it is ready.
    }
  }
}
