import { renderToString } from "ink";
import { describe, expect, it } from "vitest";
import { threadRows } from "../../src/tui/thread-rows";
import { maxScroll, revealRow, ThreadView } from "../../src/tui/thread-view";
import { lines, msg } from "../fixtures";

const draw = (
  scrolledBack: number,
  messages = [msg("one"), msg("two"), msg("three")],
) => {
  const thread = threadRows(messages, 40);
  return lines(
    renderToString(
      <ThreadView
        thread={thread}
        scrolledBack={scrolledBack}
        current={null}
        width={40}
        height={3}
        color={false}
      />,
      { columns: 40 },
    ),
  );
};

describe("ThreadView", () => {
  it("shows the newest rows at the bottom", () => {
    const out = draw(0).map((line) => line.trimEnd());
    expect(out).toHaveLength(3);
    expect(out[0]).toMatch(/alice: one$/);
    expect(out[2]).toMatch(/alice: three$/);
  });

  it("says how many messages are below when scrolled back", () => {
    const out = draw(1).join("\n");
    expect(out).toContain("alice: two");
    expect(out).not.toContain("three");
    expect(out).toContain("1 newer below");
  });

  it("scrolls a message taller than the view back to its first row", () => {
    const long = msg("long", { text: "word ".repeat(40).trim() });
    const thread = threadRows([long], 40);
    expect(thread.rows.length).toBeGreaterThan(3);
    const top = draw(maxScroll(thread, 3), [long]);
    expect(top[0]).toContain("alice: word");
    expect(top.at(-1)).toContain("More below");
  });
});

describe("revealRow", () => {
  // 20 rows in a view of 5: 5 shown at the bottom, 4 above the newer line.
  it("leaves a row in view where it is", () => {
    expect(revealRow(0, 17, 20, 5)).toBe(0);
    expect(revealRow(6, 10, 20, 5)).toBe(6);
  });

  it("brings a row into view at the top, as far as the thread goes", () => {
    expect(revealRow(0, 4, 20, 5)).toBe(12);
    expect(revealRow(12, 18, 20, 5)).toBe(0);
    expect(revealRow(0, 0, 20, 5)).toBe(16);
    expect(revealRow(0, 0, 3, 5)).toBe(0);
  });
});
