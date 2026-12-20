import { describe, expect, it } from "vitest";
import { didYouMean } from "../../src/commands/did-you-mean";

const COMMANDS = ["chat", "channel", "contact", "status", "id", "wipe"];

describe("didYouMean", () => {
  it("names the command a typo is close to", () => {
    expect(didYouMean("satus", COMMANDS)).toBe("did you mean status?");
    expect(didYouMean("stauts", COMMANDS)).toBe("did you mean status?");
    expect(didYouMean("cht", COMMANDS)).toBe("did you mean chat?");
  });

  it("names every command as close as the closest", () => {
    expect(didYouMean("chanel", ["channel", "chat", "chanels"])).toBe(
      "did you mean channel or chanels?",
    );
    expect(didYouMean("ab", ["ac", "ad", "ae"])).toBe(
      "did you mean ac, ad or ae?",
    );
  });

  it("guesses nothing for a word unlike any command", () => {
    expect(didYouMean("banana", COMMANDS)).toBeNull();
    expect(didYouMean("x", COMMANDS)).toBeNull();
    expect(didYouMean("statusesque", COMMANDS)).toBeNull();
  });
});
