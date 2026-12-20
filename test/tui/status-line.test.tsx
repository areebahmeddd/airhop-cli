import { renderToString } from "ink";
import { describe, expect, it } from "vitest";
import { StatusLine } from "../../src/tui/status-line";
import { lines } from "../fixtures";

describe("StatusLine", () => {
  it("shows a notice over the keys, on one row", () => {
    expect(
      renderToString(
        <StatusLine
          choices={null}
          notice={null}
          log={null}
          finding={false}
          color={false}
        />,
      ),
    ).toContain("/help");
    const notice = renderToString(
      <StatusLine
        choices={null}
        notice={{ text: "x ".repeat(100), tone: "error" }}
        log={null}
        finding={false}
        color={false}
      />,
      { columns: 40 },
    );
    expect(lines(notice)).toHaveLength(1);
  });

  it("lists Tab's choices over a notice", () => {
    const out = renderToString(
      <StatusLine
        choices={{ options: ["/help", "/hug"], current: null }}
        notice={{ text: "No such peer", tone: "error" }}
        log={null}
        finding={false}
        color={false}
      />,
    );
    expect(out).toBe("/help  /hug");
  });

  it("shows a find's keys in place of the keys and a diagnostic, under a notice", () => {
    const draw = (notice: { text: string; tone: "error" } | null) =>
      renderToString(
        <StatusLine
          choices={null}
          notice={notice}
          log="warn radio"
          finding={true}
          color={false}
        />,
      );
    expect(draw(null)).toMatch(/^Ctrl\+R\/↑ older/);
    expect(draw({ text: "Not connected", tone: "error" })).toBe(
      "Not connected",
    );
  });
});
