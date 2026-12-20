import { describe, expect, it } from "vitest";
import {
  EMPTY_EDITOR,
  editLine,
  measure,
  type EditorState,
} from "../../src/tui/line-editor";

function type(
  state: EditorState,
  text: string,
  fits?: (t: string) => boolean,
): EditorState {
  return editLine(state, { kind: "insert", text }, fits);
}

describe("line editing", () => {
  it("inserts at the cursor and moves by what reads as one character", () => {
    let s = type(EMPTY_EDITOR, "hllo");
    s = editLine(s, { kind: "home" });
    s = editLine(s, { kind: "right" });
    s = type(s, "e");
    expect(s).toEqual({ text: "hello", cursor: 2 });
    s = type(editLine(s, { kind: "end" }), " 🇺🇸👨\u200d👩\u200d👧");
    expect(s.cursor).toBe(8);
    s = editLine(s, { kind: "backspace" });
    expect(s.text).toBe("hello 🇺🇸");
    s = editLine(s, { kind: "left" });
    expect(s.cursor).toBe(6);
  });

  it("keeps the cursor after an accent typed onto the letter before it", () => {
    const s = type(type(EMPTY_EDITOR, "cafe"), "\u0301");
    expect(s).toEqual({ text: "cafe\u0301", cursor: 4 });
  });

  it("deletes words and clears either side of the cursor", () => {
    let s = type(EMPTY_EDITOR, "one two three");
    s = editLine(s, { kind: "delete-word" });
    expect(s.text).toBe("one two ");
    s = editLine(s, { kind: "word-left" });
    expect(s.cursor).toBe(4);
    expect(editLine(s, { kind: "clear-before" })).toEqual({
      text: "two ",
      cursor: 0,
    });
    expect(editLine(s, { kind: "clear-after" })).toEqual({
      text: "one ",
      cursor: 4,
    });
  });

  it("flattens a pasted line break and drops control characters", () => {
    expect(type(EMPTY_EDITOR, "a\r\nb\u0007c").text).toBe("a bc");
  });

  it("takes only as much of an insert as the chat's limit allows", () => {
    const fits = (t: string): boolean => measure(t, "bytes") <= 5;
    expect(type(EMPTY_EDITOR, "abcdefgh", fits).text).toBe("abcde");
    expect(type({ text: "abcd", cursor: 4 }, "é", fits).text).toBe("abcd");
    const big = "x".repeat(50_000);
    expect(type(EMPTY_EDITOR, big, (t) => t.length <= 1200).text.length).toBe(
      1200,
    );
  });
});
