import { describe, expect, it } from "vitest";
import {
  findPattern,
  threadRows,
  wrapSpans,
  type Row,
} from "../../src/tui/thread-rows";
import { msg } from "../fixtures";

const text = (rows: Row[]) =>
  rows.map((row) => row.map((span) => span.text).join(""));

describe("wrapSpans", () => {
  it("moves whole words to the next row and drops the space a break falls on", () => {
    expect(
      text(wrapSpans([{ text: "one two three", style: "plain" }], 8)),
    ).toEqual(["one two", "three"]);
  });

  it("cuts a word wider than the row between graphemes, by terminal columns", () => {
    expect(text(wrapSpans([{ text: "abcdefgh", style: "plain" }], 3))).toEqual([
      "abc",
      "def",
      "gh",
    ]);
    expect(
      text(wrapSpans([{ text: "日本語です", style: "plain" }], 4)),
    ).toEqual(["日本", "語で", "す"]);
  });

  it("starts a row at each line break, blank lines included", () => {
    expect(text(wrapSpans([{ text: "a\n\nb", style: "plain" }], 10))).toEqual([
      "a",
      "",
      "b",
    ]);
  });

  it("keeps each span's style across a break", () => {
    const rows = wrapSpans(
      [
        { text: "alice", style: "bold" },
        { text: ": hi there", style: "plain" },
      ],
      9,
    );
    expect(rows).toEqual([
      [
        { text: "alice", style: "bold" },
        { text: ": hi", style: "plain" },
      ],
      [{ text: "there", style: "plain" }],
    ]);
  });
});

describe("threadRows", () => {
  it("records where each message starts", () => {
    const thread = threadRows(
      [msg("a", { text: "short" }), msg("b", { text: "x ".repeat(30).trim() })],
      20,
    );
    expect(thread.starts[0]).toBe(0);
    expect(thread.starts[1]).toBeGreaterThan(0);
    expect(thread.rows.length - thread.starts[1]).toBeGreaterThan(1);
  });

  it("marks a failed send, and turns a tab into a space", () => {
    const [row] = threadRows(
      [msg("a", { text: "a\tb", mine: true, status: "failed" })],
      80,
    ).rows;
    expect(row.map((span) => span.text).join("")).toMatch(
      /you: a b \(failed\)$/,
    );
    expect(row.at(-1)?.style).toBe("failed");
  });
});

describe("findPattern", () => {
  it("finds text as typed, in any case, and nothing while blank", () => {
    expect(findPattern("  ")).toBeNull();
    expect(findPattern("Gate")?.test("north GATE")).toBe(true);
    expect(findPattern("a.b (c)")?.test("a.b (c)")).toBe(true);
    expect(findPattern("a.b")?.test("axb")).toBe(false);
  });
});

describe("threadRows with a find", () => {
  const marks = (rows: { text: string; mark?: true }[][]) =>
    rows
      .flat()
      .filter((span) => span.mark === true)
      .map((span) => span.text);

  it("marks matches in names and words, never in the time, and lists the messages", () => {
    const thread = threadRows(
      [
        msg("a", { text: "the gate is open", timestampMs: 0 }),
        msg("b", { text: "nothing here" }),
        msg("c", { senderName: "gatekeeper", text: "Gate B" }),
      ],
      80,
      findPattern("gate"),
    );
    expect(thread.matches).toEqual([0, 2]);
    expect(marks(thread.rows)).toEqual(["gate", "gate", "Gate"]);
    expect(
      threadRows([msg("a", { text: "x" })], 80, findPattern(":")).matches,
    ).toEqual([]);
  });

  it("keeps a match marked across a row break", () => {
    const thread = threadRows(
      [msg("a", { text: "meet at the north gate" })],
      9,
      findPattern("north gate"),
    );
    expect(thread.rows.length).toBeGreaterThan(1);
    expect(marks(thread.rows)).toEqual(["north", "gate"]);
  });

  it("finds an accent however it was sent", () => {
    const thread = threadRows(
      [msg("a", { text: "cafe\u0301 at noon" })],
      80,
      findPattern("caf\u00e9"),
    );
    expect(thread.matches).toEqual([0]);
  });
});
