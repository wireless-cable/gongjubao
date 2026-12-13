/**
 * One run of `work` per key at a time, and at most one more waiting (REQ-DIF-125: a worktree comparison listed
 * again on every refresh). A call while one runs gets the waiting run, shared by every call until it starts; it starts
 * when the running one ends, failed or not.
 */
export class OneQueued<T> {
  private readonly slots = new Map<string, { running: Promise<T>; queued?: Promise<T> }>();

  run(key: string, work: () => Promise<T>): Promise<T> {
    const slot = this.slots.get(key);
    if (slot?.queued) return slot.queued;
    if (slot) {
      slot.queued = slot.running.then(() => undefined, () => undefined).then(() => this.start(key, work));
      return slot.queued;
    }
    return this.start(key, work);
  }

  private start(key: string, work: () => Promise<T>): Promise<T> {
    const running = work();
    const slot: { running: Promise<T>; queued?: Promise<T> } = { running };
    this.slots.set(key, slot);
    void running.then(() => undefined, () => undefined).then(() => {
      if (this.slots.get(key) === slot && slot.queued === undefined) this.slots.delete(key);
    });
    return running;
  }
}
