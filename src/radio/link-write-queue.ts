// One link's outbound writes, handed to the radio one at a time.
//
// The contract is the one Airhop's native modules keep (NativeAirhopBLE.ts,
// writeToLink): a write resolves on enqueue with the number of writes on the
// link not yet handed over, a full queue refuses with WRITE_BUSY, and a write
// with a deadline is dropped unsent once it has waited past it. The limits are
// the Android module's, so a phone and a node back off at the same depth.
//
// A write BlueZ refuses is retried a few times. One with no deadline that
// still fails closes the queue, and the owner drops the link: a file with a
// hole in it is worse than a reconnect.

export const MAX_ENTRIES = 256;
const MAX_BYTES = 1024 * 1024;
const RETRY_DELAY_MS = 15;
const MAX_FAILURES = 3;

interface Entry {
  data: Uint8Array;
  enqueuedAtMs: number;
  ttlMs: number;
  failures: number;
}

export type Offer =
  { kind: "queued"; waiting: number } | { kind: "full" } | { kind: "closed" };

export class LinkWriteQueue {
  private readonly pending: Entry[] = [];
  private pendingBytes = 0;
  private sending = false;
  private closed = false;

  constructor(
    private readonly send: (data: Uint8Array) => Promise<void>,
    private readonly onWedged: () => void,
    private readonly now: () => number = Date.now,
  ) {}

  offer(data: Uint8Array, ttlMs: number): Offer {
    if (this.closed) return { kind: "closed" };
    this.dropExpired();
    if (
      this.pending.length >= MAX_ENTRIES ||
      this.pendingBytes + data.length > MAX_BYTES
    ) {
      return { kind: "full" };
    }
    this.pending.push({ data, enqueuedAtMs: this.now(), ttlMs, failures: 0 });
    this.pendingBytes += data.length;
    if (!this.sending) void this.pump();
    return { kind: "queued", waiting: this.waiting() };
  }

  // Writes not yet handed to the radio, the one in flight excluded.
  waiting(): number {
    return (
      this.pending.length - (this.sending && this.pending.length > 0 ? 1 : 0)
    );
  }

  close(): void {
    this.closed = true;
    this.pending.length = 0;
    this.pendingBytes = 0;
  }

  private async pump(): Promise<void> {
    this.sending = true;
    try {
      while (!this.closed) {
        const head = this.pending[0];
        if (head === undefined) return;
        if (this.expired(head)) {
          this.removeHead();
          continue;
        }
        try {
          await this.send(head.data);
          if (this.pending[0] === head) this.removeHead();
        } catch {
          if (this.closed || this.pending[0] !== head) continue;
          head.failures += 1;
          if (head.failures <= MAX_FAILURES) {
            await delay(RETRY_DELAY_MS);
            continue;
          }
          if (head.ttlMs <= 0) {
            this.close();
            this.onWedged();
            return;
          }
          this.removeHead();
        }
      }
    } finally {
      this.sending = false;
    }
  }

  private expired(entry: Entry): boolean {
    return entry.ttlMs > 0 && this.now() - entry.enqueuedAtMs > entry.ttlMs;
  }

  private dropExpired(): void {
    const held = this.sending ? this.pending[0] : undefined;
    for (let i = this.pending.length - 1; i >= 0; i -= 1) {
      const entry = this.pending[i];
      if (entry !== held && this.expired(entry)) {
        this.pending.splice(i, 1);
        this.pendingBytes -= entry.data.length;
      }
    }
  }

  private removeHead(): void {
    const head = this.pending.shift();
    if (head !== undefined) this.pendingBytes -= head.data.length;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
