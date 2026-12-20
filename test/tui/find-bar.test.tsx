import { renderToString } from "ink";
import { describe, expect, it } from "vitest";
import { FindBar } from "../../src/tui/find-bar";

const draw = (
  text: string,
  matches: { position: number; total: number } | null,
) =>
  renderToString(
    <FindBar
      editor={{ text, cursor: Array.from(text).length }}
      matches={matches}
      width={40}
      row={0}
      color={false}
    />,
    { columns: 40 },
  ).trimEnd();

describe("FindBar", () => {
  it("shows what it looks for and where it stands", () => {
    expect(draw("gate", { position: 1, total: 3 })).toMatch(
      /^find > gate +2 of 3$/,
    );
    expect(draw("zzz", { position: -1, total: 0 })).toMatch(
      /^find > zzz +No matches$/,
    );
    expect(draw("", null)).toBe("find >");
  });

  it("keeps the end of a long query in view, on one row", () => {
    const out = draw("x".repeat(60) + "end", { position: 0, total: 1 });
    expect(out.split("\n")).toHaveLength(1);
    expect(out).toMatch(/end +1 of 1$/);
  });
});
