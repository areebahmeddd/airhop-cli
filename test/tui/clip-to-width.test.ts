import { describe, expect, it } from "vitest";
import { clipToWidth } from "../../src/tui/clip-to-width";

describe("clipToWidth", () => {
  it("counts the columns a terminal draws, and never splits a character", () => {
    expect(clipToWidth("hello", 10)).toBe("hello");
    expect(clipToWidth("hello world", 6)).toBe("hello…");
    expect(clipToWidth("報告書報告書", 5)).toBe("報告…");
    expect(clipToWidth("👍🏽👍🏽👍🏽", 4)).toBe("👍🏽…");
  });
});
