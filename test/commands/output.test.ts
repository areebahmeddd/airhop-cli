import { describe, expect, it } from "vitest";
import type { MessageView } from "../../src/api/protocol";
import {
  colorWanted,
  formatBytes,
  formatTime,
  kindWord,
  messageBody,
  sanitize,
  sanitizeText,
} from "../../src/commands/output";
import { chat, msg } from "../fixtures";

// A message carrying no text, so its body is only what it carries.
const carrying = (patch: Partial<MessageView>): MessageView =>
  msg("m1", { text: "", ...patch });

describe("output", () => {
  it("strips what would move a terminal's cursor or reverse a line", () => {
    expect(sanitize("a\u001b[2Jb")).toBe("a\ufffd[2Jb");
    expect(sanitize("x\u202ey")).toBe("xy");
    expect(sanitize("tab\tline\nnext")).toBe("tab line next");
    expect(sanitizeText("tab\tline\nnext")).toBe("tab\tline\nnext");
  });

  it("measures sizes in IEC units", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KiB");
    expect(formatBytes(1024 * 1024)).toBe("1.0 MiB");
  });

  it("shows a time of day for today and a date otherwise", () => {
    const now = new Date(2026, 11, 12, 15, 0).getTime();
    expect(formatTime(new Date(2026, 11, 12, 9, 5).getTime(), now)).toBe(
      "09:05",
    );
    expect(formatTime(new Date(2026, 10, 1, 9, 5).getTime(), now)).toBe(
      "2026-11-01 09:05",
    );
  });

  it("says what a message carries: a saved file, a location, a live stream", () => {
    expect(
      messageBody(
        carrying({
          attachment: {
            type: "document",
            name: "notes.pdf",
            sizeBytes: 2048,
            durationMs: null,
            path: "/var/lib/airhop/downloads/notes.pdf",
          },
        }),
      ),
    ).toBe(
      "[file] notes.pdf (2.0 KiB), saved to /var/lib/airhop/downloads/notes.pdf",
    );
    expect(
      messageBody(
        carrying({ location: { lat: 1.5, lng: -2.25, accuracyM: 12 } }),
      ),
    ).toBe("[location] 1.50000, -2.25000 (within 12 m)");
    expect(messageBody(carrying({ live: "video" }))).toBe(
      "[live video] streaming; not shown on this node",
    );
  });

  it("colors only a terminal that has not opted out", () => {
    expect(colorWanted(false, {})).toBe(false);
    expect(colorWanted(true, { NO_COLOR: "1" })).toBe(false);
    const wasTTY = process.stdout.isTTY;
    process.stdout.isTTY = true;
    try {
      expect(colorWanted(true, {})).toBe(true);
      expect(colorWanted(true, { TERM: "dumb" })).toBe(false);
    } finally {
      process.stdout.isTTY = wasTTY;
    }
  });
});

describe("kindWord", () => {
  it("calls a chat what the app does, a cell joined by geohash teleported", () => {
    expect(kindWord(chat("dm:0011223344556677", { kind: "dm" }))).toBe(
      "direct",
    );
    expect(kindWord(chat("#city", { kind: "location" }))).toBe("location");
    expect(
      kindWord(chat("geohash:u4pruy", { kind: "location", teleported: true })),
    ).toBe("teleported");
  });
});
