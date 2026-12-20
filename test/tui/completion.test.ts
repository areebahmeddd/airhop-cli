import { describe, expect, it } from "vitest";
import { applyCompletion, completionsFor } from "../../src/tui/completion";

const at = (text: string, cursor = Array.from(text).length) => ({
  text,
  cursor,
});
const NAMES = ["alice", "Alan", "bob"];

describe("completionsFor", () => {
  it("completes a slash command only at the start of the line", () => {
    expect(completionsFor(at("/h"), NAMES)?.options).toEqual(["/help", "/hug"]);
    expect(completionsFor(at("/"), NAMES)?.options).toHaveLength(8);
    expect(completionsFor(at("hi /h"), NAMES)).toBeNull();
    expect(completionsFor(at("/zz"), NAMES)).toBeNull();
  });

  it("completes a name after @ anywhere, and a peer after /dm, /hug or /slap", () => {
    expect(completionsFor(at("hey @al"), NAMES)).toEqual({
      from: 4,
      word: "@al",
      options: ["@alice", "@Alan"],
    });
    expect(completionsFor(at("/dm b"), NAMES)?.options).toEqual(["bob"]);
    expect(completionsFor(at("/dm "), NAMES)?.options).toEqual(NAMES);
    expect(completionsFor(at("/hug a"), NAMES)?.options).toEqual([
      "alice",
      "Alan",
    ]);
    expect(completionsFor(at("hello b"), NAMES)).toBeNull();
  });

  it("completes the word before the cursor, not the line's last", () => {
    expect(completionsFor(at("@b and more", 2), NAMES)?.options).toEqual([
      "@bob",
    ]);
  });
});

describe("applyCompletion", () => {
  it("replaces the word and leaves the cursor after one space", () => {
    const editor = at("hey @al");
    const completion = completionsFor(editor, NAMES);
    expect(completion).not.toBeNull();
    if (completion === null) return;
    expect(applyCompletion(editor, completion, "@alice")).toEqual({
      text: "hey @alice ",
      cursor: 11,
    });
  });

  it("keeps the rest of the line, without doubling a space", () => {
    const editor = at("@b there", 2);
    const completion = completionsFor(editor, NAMES);
    if (completion === null) throw new Error("no completion");
    expect(applyCompletion(editor, completion, "@bob")).toEqual({
      text: "@bob there",
      cursor: 4,
    });
  });
});
