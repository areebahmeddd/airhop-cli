import { describe, expect, it } from "vitest";
import { LinkWriteQueue, MAX_ENTRIES } from "../../src/radio/link-write-queue";
import { clock } from "../clock";

describe("LinkWriteQueue", () => {
  it("hands writes over one at a time, in order", async () => {
    const sent: number[] = [];
    let release: () => void = () => {};
    const queue = new LinkWriteQueue(
      (data) =>
        new Promise<void>((resolve) => {
          sent.push(data[0] ?? -1);
          release = resolve;
        }),
      () => {},
    );
    expect(queue.offer(new Uint8Array([1]), 0)).toEqual({
      kind: "queued",
      waiting: 0,
    });
    expect(queue.offer(new Uint8Array([2]), 0)).toEqual({
      kind: "queued",
      waiting: 1,
    });
    expect(sent).toEqual([1]);
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([1, 2]);
  });

  it("refuses past its depth, as the Android module does", () => {
    const queue = new LinkWriteQueue(
      () => new Promise<void>(() => {}),
      () => {},
    );
    for (let i = 0; i < MAX_ENTRIES; i += 1)
      queue.offer(new Uint8Array([i]), 0);
    expect(queue.offer(new Uint8Array([0]), 0)).toEqual({ kind: "full" });
  });

  it("drops a write past its deadline unsent", async () => {
    const c = clock();
    const sent: number[] = [];
    let release: () => void = () => {};
    const queue = new LinkWriteQueue(
      (data) =>
        new Promise<void>((resolve) => {
          sent.push(data[0] ?? -1);
          release = resolve;
        }),
      () => {},
      c.now,
    );
    queue.offer(new Uint8Array([1]), 0);
    queue.offer(new Uint8Array([2]), 100);
    c.advance(200);
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(sent).toEqual([1]);
  });

  it("closes and reports a write with no deadline that keeps failing", async () => {
    let wedged = false;
    const queue = new LinkWriteQueue(
      () => Promise.reject(new Error("refused")),
      () => (wedged = true),
    );
    queue.offer(new Uint8Array([1]), 0);
    await new Promise((r) => setTimeout(r, 200));
    expect(wedged).toBe(true);
    expect(queue.offer(new Uint8Array([2]), 0)).toEqual({ kind: "closed" });
  });
});
