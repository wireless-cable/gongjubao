import { signatureLookupArgs } from '../core/log/order';
import { signatureBadge, type SignatureBadge } from '../core/log/details';
import { isCommitHash } from '../core/log/menu';
import { recheckable } from '../core/log/signature-trust';

/** What a signature lookup needs of the executor; `hasPrivateKeyring` absent means never (REQ-LOG-137). */
export interface SignatureGit {
  textOrNull(args: readonly string[], options: { cwd: string; privateKeyring?: boolean }): Promise<string | null>;
  hasPrivateKeyring?(): boolean;
}

/** `hash<US>code` records, as `signatureLookupArgs` asks for them. */
const parseCodes = (listed: string): [string, string][] => listed.split('\0').map((record) => record.trim().split('\x1f'))
  .filter(([hash]) => hash !== undefined && isCommitHash(hash))
  .map(([hash, code]) => [hash!, (code ?? '').trim()]);

/**
 * `%G?` for `hashes`, or null when git answered none of them. A batch git fails is split and each half
 * asked again; a commit whose own read fails, beside one that answers, is `E` (could not be checked).
 * Measured: git 2.25, 2.26 and 2.29 die with `BUG: gpg-interface.c` (exit 134) on an SSH-signed commit,
 * 2.34 and later answer it; the versions between were not measured. Before the split one such commit lost
 * the whole batch. When both halves fail the failure is not one commit's
 * (a repository gone, say): that part stays unanswered as before, for three processes, not one per commit.
 */
async function codesFor(git: SignatureGit, cwd: string, hashes: readonly string[], privateKeyring: boolean): Promise<[string, string][] | null> {
  const ask = async (part: readonly string[]) => {
    const listed = await git.textOrNull(signatureLookupArgs(part), { cwd, ...(privateKeyring ? { privateKeyring } : {}) });
    return listed === null ? null : parseCodes(listed);
  };
  /** `part` failed: its halves, each asked once; a half that fails too is split in turn, or is `E`. */
  const split = async (part: readonly string[]): Promise<[string, string][] | null> => {
    if (part.length === 1) return null;
    const half = Math.ceil(part.length / 2);
    const [left, right] = [part.slice(0, half), part.slice(half)];
    const [first, second] = [await ask(left), await ask(right)];
    if (first === null && second === null) return null;
    const settle = async (side: readonly string[], answer: [string, string][] | null) =>
      answer ?? await split(side) ?? side.map((hash): [string, string] => [hash, 'E']);
    return [...await settle(left, first), ...await settle(right, second)];
  };
  return await ask(hashes) ?? await split(hashes);
}

/** The private keyring's answer only, for commits already known to be `E` with the user's (the signature filter's page). */
export async function privateCodes(git: SignatureGit, cwd: string, hashes: readonly string[]): Promise<Map<string, string>> {
  return new Map(await codesFor(git, cwd, hashes, true) ?? []);
}

/**
 * REQ-LOG-137: git's answer with the user's own keys, and then, for the commits it could not check
 * (`E`), the private keyring's. The user's own good, bad, expired and revoked answers stand. One more
 * process per batch, and only when a private keyring is built and a commit answered `E`.
 */
export async function signatureCodes(git: SignatureGit, cwd: string, hashes: readonly string[]): Promise<Map<string, string>> {
  const codes = new Map(await codesFor(git, cwd, hashes, false) ?? []);
  const again = [...codes].filter(([, code]) => recheckable(code)).map(([hash]) => hash);
  if (again.length > 0 && git.hasPrivateKeyring?.()) {
    for (const [hash, code] of await codesFor(git, cwd, again, true) ?? []) if (codes.has(hash)) codes.set(hash, code);
  }
  return codes;
}

/** REQ-LOG-115: hashes per lookup — a screen is ~50 rows, so this bounds the argv only. */
export const MAX_SIGNATURE_LOOKUP = 200;

/**
 * REQ-LOG-115: git's signature state for the commits a view shows,
 * asked lazily — shared by the Log (its visible rows) and blame (its hover window).
 *
 * `%G?` runs the verifier once per signed commit (measured: 1 247 ms for 200), so nobody asks for it
 * on a page; a view names what is on screen and this answers it. One git process per repository
 * at a time, through the executor like every read (the disarmed `gpg.program` applies);
 * hashes that arrive meanwhile wait for the next. Answers are kept until `reset`, which is also
 * how a changed keyring or allowed-signers file is picked up.
 */
export class SignatureLookup {
  private readonly cache = new Map<string, SignatureBadge | null>();
  private readonly queue = new Map<string, Set<string>>();
  private readonly runs = new Map<string, Promise<void>>();
  /** Bumped by `reset`, so an answer for what was drawn before it is dropped. */
  private generation = 0;

  constructor(
    private readonly git: SignatureGit,
    /** Called with each batch git answers, for the view to redraw. */
    private readonly answered: (entries: [string, SignatureBadge | null][]) => void,
  ) {}

  /** `undefined` while not known; `null` is "unsigned", which is known. */
  known(hash: string): SignatureBadge | null | undefined {
    return this.cache.get(hash);
  }

  /**
   * Ask about `hashes`, each with the repository it lives in (`rootOf`; a hash without one is
   * skipped). Returns what is already known; the rest arrives through `answered`. Resolves when
   * every lookup this started has answered — tier 2 waits on it.
   */
  async request(hashes: readonly unknown[], rootOf: (hash: string) => string | undefined): Promise<[string, SignatureBadge | null][]> {
    const known: [string, SignatureBadge | null][] = [];
    for (const hash of hashes.filter(isCommitHash).slice(0, MAX_SIGNATURE_LOOKUP)) {
      if (this.cache.has(hash)) {
        known.push([hash, this.cache.get(hash) ?? null]);
        continue;
      }
      const root = rootOf(hash);
      if (root === undefined) continue;
      let waiting = this.queue.get(root);
      if (!waiting) this.queue.set(root, waiting = new Set());
      waiting.add(hash);
    }
    const running = [...this.queue.keys()].map((root) => {
      let run = this.runs.get(root);
      if (!run) this.runs.set(root, run = this.drain(root).finally(() => this.runs.delete(root)));
      return run;
    });
    // Blame does not wait; a failed lookup leaves its hovers without a badge, not an unhandled
    // rejection. `settled` still rejects for a caller that waits (the Log, tier 2).
    void Promise.all(running).catch(() => undefined);
    return known;
  }

  /** Resolves when every lookup now running has answered. */
  async settled(): Promise<void> {
    await Promise.all(this.runs.values());
  }

  reset(): void {
    this.generation++;
    this.cache.clear();
    this.queue.clear();
  }

  private async drain(root: string): Promise<void> {
    for (;;) {
      const waiting = this.queue.get(root);
      if (!waiting || waiting.size === 0) return;
      const hashes = [...waiting].slice(0, MAX_SIGNATURE_LOOKUP);
      for (const hash of hashes) waiting.delete(hash);
      const generation = this.generation;
      const codes = await signatureCodes(this.git, root, hashes);
      if (generation !== this.generation) continue;
      const entries = [...codes].map(([hash, code]) => [hash, signatureBadge(code)] as [string, SignatureBadge | null]);
      for (const [hash, badge] of entries) this.cache.set(hash, badge);
      if (entries.length > 0) this.answered(entries);
    }
  }
}
