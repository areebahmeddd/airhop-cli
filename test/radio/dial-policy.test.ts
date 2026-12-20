import { describe, expect, it } from "vitest";
import { DialPolicy } from "../../src/radio/dial-policy";
import { clock } from "../clock";

describe("DialPolicy", () => {
  it("backs off a failing device: three quick retries, then slow ones", () => {
    const c = clock();
    const policy = new DialPolicy(c.now);
    for (let i = 0; i < 3; i += 1) {
      policy.dialFailed("AA");
      expect(policy.mayDial("AA")).toBe(false);
      c.advance(5_000);
      expect(policy.mayDial("AA")).toBe(true);
    }
    policy.dialFailed("AA");
    c.advance(5_000);
    expect(policy.mayDial("AA")).toBe(false);
    c.advance(115_000);
    expect(policy.mayDial("AA")).toBe(true);
  });

  it("forgives a device once a link carries traffic", () => {
    const c = clock();
    const policy = new DialPolicy(c.now);
    policy.dialFailed("AA");
    policy.linkHealthy("AA");
    expect(policy.mayDial("AA")).toBe(true);
  });

  it("refuses a device for fifteen minutes after five errors in five minutes", () => {
    const c = clock();
    const policy = new DialPolicy(c.now);
    for (let i = 0; i < 5; i += 1) {
      policy.linkErrored("AA");
      c.advance(30_000);
    }
    expect(policy.isBlocked("AA")).toBe(true);
    expect(policy.mayDial("AA")).toBe(false);
    c.advance(15 * 60_000);
    expect(policy.isBlocked("AA")).toBe(false);
  });

  it("forgets a settled device's failures, so its next one waits only briefly", () => {
    const c = clock();
    const policy = new DialPolicy(c.now);
    for (let i = 0; i < 4; i += 1) policy.dialFailed("AA");
    c.advance(10 * 60_000);
    policy.prune();
    policy.dialFailed("AA");
    c.advance(5_000);
    // Unpruned, a fifth failure would hold the device back for two minutes.
    expect(policy.mayDial("AA")).toBe(true);
  });
});
