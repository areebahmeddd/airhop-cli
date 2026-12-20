import { describe, expect, it } from "vitest";
import { NotifyFanout } from "../../src/radio/notify-fanout";
import { clock } from "../clock";

describe("NotifyFanout", () => {
  it("puts a broadcast on the air once for every central linked when it went out", () => {
    const c = clock();
    const fanout = new NotifyFanout(c.now);
    const linked = ["p:A", "p:B"];
    expect(fanout.shouldSend("frame", "p:A", linked)).toBe(true);
    expect(fanout.shouldSend("frame", "p:B", linked)).toBe(false);
  });

  it("sends again for a central that linked after the first write", () => {
    const fanout = new NotifyFanout(clock().now);
    expect(fanout.shouldSend("frame", "p:A", ["p:A"])).toBe(true);
    expect(fanout.shouldSend("frame", "p:C", ["p:A", "p:C"])).toBe(true);
  });

  it("lets a deliberate resend through once the window has passed", () => {
    const c = clock();
    const fanout = new NotifyFanout(c.now);
    expect(fanout.shouldSend("frame", "p:A", ["p:A"])).toBe(true);
    c.advance(1_500);
    expect(fanout.shouldSend("frame", "p:A", ["p:A"])).toBe(true);
  });
});
