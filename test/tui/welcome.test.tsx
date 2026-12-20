import { renderToString } from "ink";
import { describe, expect, it } from "vitest";
import { Welcome } from "../../src/tui/welcome";
import { WORDMARK } from "../../src/tui/wordmark";
import { lines } from "../fixtures";

const draw = (width: number, height: number): string[] =>
  lines(
    renderToString(
      <Welcome caption="Joining the mesh…" width={width} height={height} />,
      {
        columns: width,
      },
    ),
  )
    .map((line) => line.trim())
    .filter((line) => line !== "");

describe("Welcome", () => {
  it("shows the wordmark, the version and the caption where they fit", () => {
    expect(draw(60, 12)).toEqual([
      ...WORDMARK.map((line) => line.trim()),
      "airhop-cli 0.0.0-test",
      "Joining the mesh…",
    ]);
  });

  it("gives way to the name, then to the caption alone, as the pane shrinks", () => {
    expect(draw(40, 16)).toEqual([
      "airhop",
      "airhop-cli 0.0.0-test",
      "Joining the mesh…",
    ]);
    expect(draw(60, 11)).toContain("airhop");
    expect(draw(60, 3)).toEqual(["Joining the mesh…"]);
  });
});
