// Turns Airhop's per-link peripheral writes into BlueZ's one broadcast.
//
// BlueZ's D-Bus API notifies every subscribed central at once; it has no call
// that addresses one. Airhop broadcasts a packet by writing the same bytes to
// each link, so on BlueZ the first write already reached every central that
// was linked at that moment, and the rest would put N copies on the air for N
// neighbors. A repeat write is skipped only for a link that was linked when
// the bytes went out: a central that linked since has not heard them.
//
// A packet addressed to one peer reaches every subscribed central too. That
// is what the mesh does with it anyway one hop later: every packet is
// flooded, and its payload is already sealed to its recipient.

// Long enough to cover one broadcast's writes to every link, which Airhop
// issues in one pass; short enough that a deliberate resend of the same bytes
// (the announce minted inside its throttle window) still goes out.
const REPEAT_WINDOW_MS = 1_000;
const MAX_TRACKED = 512;

interface Sent {
  atMs: number;
  reached: ReadonlySet<string>;
}

export class NotifyFanout {
  private readonly sent = new Map<string, Sent>();

  constructor(private readonly now: () => number = Date.now) {}

  // Whether this frame, written to `linkID`, needs to go on the air. When it
  // does, the caller sends it and every link in `linked` counts as reached.
  shouldSend(key: string, linkID: string, linked: Iterable<string>): boolean {
    const now = this.now();
    this.prune(now);
    const previous = this.sent.get(key);
    if (previous !== undefined && now - previous.atMs <= REPEAT_WINDOW_MS) {
      if (previous.reached.has(linkID)) return false;
    }
    this.sent.delete(key);
    this.sent.set(key, { atMs: now, reached: new Set(linked) });
    return true;
  }

  clear(): void {
    this.sent.clear();
  }

  private prune(now: number): void {
    for (const [key, entry] of this.sent) {
      if (now - entry.atMs <= REPEAT_WINDOW_MS && this.sent.size <= MAX_TRACKED)
        break;
      this.sent.delete(key);
    }
  }
}
