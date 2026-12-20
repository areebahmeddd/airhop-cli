import { describe, expect, it } from "vitest";
import { joinTarget } from "../../src/commands/join-target";

describe("joinTarget", () => {
  it("reads a geohash as a location channel and anything else as a link", () => {
    expect(joinTarget("9q8yy")).toEqual({ geohash: "9q8yy" });
    expect(joinTarget("#9Q8YY")).toEqual({ geohash: "9q8yy" });
    expect(joinTarget("#bluetooth")).toEqual({ link: "#bluetooth" });
    expect(joinTarget("airhop://channel/ops?k=abc")).toEqual({
      link: "airhop://channel/ops?k=abc",
    });
    expect(joinTarget("alps")).toEqual({ link: "alps" });
  });
});
