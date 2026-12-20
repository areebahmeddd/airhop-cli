import { describe, expect, it } from "vitest";
import {
  LineReader,
  LineTooLongError,
  MAX_LINE_BYTES,
} from "../../src/api/line-reader";

describe("LineReader", () => {
  it("splits a stream into lines across chunk boundaries", () => {
    const lines: string[] = [];
    const reader = new LineReader((line) => lines.push(line));
    reader.push(Buffer.from('{"a":1}\n{"b"'));
    reader.push(Buffer.from(":2}\n\n"));
    expect(lines).toEqual(['{"a":1}', '{"b":2}']);
  });

  it("refuses a line past its cap rather than buffer it", () => {
    const reader = new LineReader(() => {});
    expect(() => reader.push(Buffer.alloc(MAX_LINE_BYTES + 1, 0x61))).toThrow(
      LineTooLongError,
    );
  });
});
