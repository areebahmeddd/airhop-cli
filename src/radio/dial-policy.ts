// Which advertising devices the central role may dial, and when.
//
// Each failure costs one of a handful of connection slots. A device that keeps
// failing to connect is retried every 5 s up to 3 times, then every 2 minutes.
// One that drops with an error 5 times in 5 minutes is refused for 15, as
// Airhop's Android radio refuses it. BluezBleModule adds the third guard: one
// dial per advertised peer ID, across rotated addresses.

const QUICK_RETRIES = 3;
const QUICK_RETRY_MS = 5_000;
const SLOW_RETRY_MS = 120_000;
const ERROR_LIMIT = 5;
const ERROR_WINDOW_MS = 5 * 60_000;
const BLOCK_MS = 15 * 60_000;

interface AddressRecord {
  failures: number;
  lastFailureAtMs: number;
  nextDialAtMs: number;
  errors: number[];
  blockedUntilMs: number;
}

export class DialPolicy {
  private readonly records = new Map<string, AddressRecord>();

  constructor(private readonly now: () => number = Date.now) {}

  mayDial(address: string): boolean {
    const record = this.records.get(address);
    if (record === undefined) return true;
    const now = this.now();
    return now >= record.nextDialAtMs && now >= record.blockedUntilMs;
  }

  // A dial that never became a link: refused, timed out, or the device has no
  // Airhop service.
  dialFailed(address: string): void {
    const record = this.record(address);
    const now = this.now();
    record.failures += 1;
    record.lastFailureAtMs = now;
    record.nextDialAtMs =
      now + (record.failures <= QUICK_RETRIES ? QUICK_RETRY_MS : SLOW_RETRY_MS);
  }

  // A link that carried traffic: whatever went wrong before is forgiven.
  linkHealthy(address: string): void {
    const record = this.records.get(address);
    if (record === undefined) return;
    record.failures = 0;
    record.nextDialAtMs = 0;
  }

  // A link that dropped without the node asking it to.
  linkErrored(address: string): void {
    const record = this.record(address);
    const now = this.now();
    record.errors = record.errors.filter((at) => now - at <= ERROR_WINDOW_MS);
    record.errors.push(now);
    if (record.errors.length >= ERROR_LIMIT) {
      record.blockedUntilMs = now + BLOCK_MS;
      record.errors = [];
    }
  }

  isBlocked(address: string): boolean {
    return (this.records.get(address)?.blockedUntilMs ?? 0) > this.now();
  }

  // Forgets records that no longer hold anything back, so a busy street does
  // not grow the map without end.
  prune(): void {
    const now = this.now();
    for (const [address, record] of this.records) {
      const settled =
        record.blockedUntilMs <= now &&
        now - record.lastFailureAtMs > ERROR_WINDOW_MS &&
        record.errors.every((at) => now - at > ERROR_WINDOW_MS);
      if (settled) this.records.delete(address);
    }
  }

  private record(address: string): AddressRecord {
    let record = this.records.get(address);
    if (record === undefined) {
      record = {
        failures: 0,
        lastFailureAtMs: 0,
        nextDialAtMs: 0,
        errors: [],
        blockedUntilMs: 0,
      };
      this.records.set(address, record);
    }
    return record;
  }
}
