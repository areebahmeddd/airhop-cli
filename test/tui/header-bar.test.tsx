import { renderToString } from "ink";
import { describe, expect, it } from "vitest";
import { HeaderBar } from "../../src/tui/header-bar";
import { lines, status } from "../fixtures";

describe("HeaderBar", () => {
  it("summarizes the radio, and stays on one row on a narrow terminal", () => {
    const wide = renderToString(
      <HeaderBar status={status()} connection="connected" color={false} />,
      { columns: 100 },
    );
    expect(wide).toContain("Bluetooth 2 links");
    expect(wide).toContain("3 nearby");
    const narrow = renderToString(
      <HeaderBar status={status()} connection="connected" color={false} />,
      { columns: 30 },
    );
    expect(lines(narrow)).toHaveLength(1);
  });

  it("says whether Bluetooth is starting, off or down, and when the daemon is being waited for", () => {
    const radio = (patch: Parameters<typeof status>[0]): string =>
      renderToString(
        <HeaderBar
          status={status(patch)}
          connection="connected"
          color={false}
        />,
        {
          columns: 100,
        },
      );
    expect(radio({ problem: "off", poweredOn: false })).toContain(
      "Bluetooth off",
    );
    expect(radio({ problem: "access-denied" })).toContain("Bluetooth down");
    expect(radio({ problem: null, poweredOn: false })).toContain(
      "Bluetooth starting",
    );
    const waiting = renderToString(
      <HeaderBar status={null} connection="reconnecting" color={false} />,
      { columns: 100 },
    );
    expect(waiting).toContain("reconnecting");
  });
});
