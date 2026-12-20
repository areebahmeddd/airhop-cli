import { describe, expect, it } from "vitest";
import { narrowTerminalNote, qrText } from "../../src/commands/qr-text";

describe("qrText", () => {
  it("draws two rows of modules a line, in a square with a quiet zone", () => {
    const lines = qrText("airhop:v1/test", false).split("\n");
    const width = Array.from(lines[0] ?? "").length;
    expect(width).toBeGreaterThanOrEqual(21 + 4);
    expect(lines.length).toBe(Math.ceil(width / 2));
    expect(lines.every((line) => /^[█▀▄ ]+$/.test(line))).toBe(true);
    expect(qrText("x", true)).not.toBe(qrText("x", false));
  });

  it("says when the terminal is too narrow for the code to scan", () => {
    const drawn = qrText("airhop:v1/test", false);
    const width = Array.from(drawn.split("\n")[0] ?? "").length;
    expect(narrowTerminalNote(drawn, width - 1)).toBe(
      `The QR code needs ${String(width)} columns and this terminal has ${String(width - 1)}; widen it to scan the code`,
    );
    expect(narrowTerminalNote(drawn, width)).toBeNull();
    expect(narrowTerminalNote(drawn, undefined)).toBeNull();
  });
});
