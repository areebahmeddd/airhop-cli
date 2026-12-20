// Received media past its retention leaves a node that runs for weeks, not
// only one that restarts, and a saved copy leaves with a disappearing message
// that expired while the node was down. Its own file, since Airhop's stores
// bind to the first data directory a process opens.

import type * as MediaRetentionModule from "@services/media-retention";
import type * as MessageRetentionModule from "@services/message-retention";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type * as DownloadsModule from "../../src/daemon/downloads";
import { startNode } from "../../src/daemon/node-host";
import type * as DbusConnectionModule from "../../src/radio/dbus-connection";
import { tempDir } from "../temp-dir";

vi.mock("../../src/radio/dbus-connection", async (importOriginal) => {
  const actual = await importOriginal<typeof DbusConnectionModule>();
  return {
    ...actual,
    DbusConnection: {
      system: () => Promise.reject(new Error("no system bus in tests")),
    },
  };
});

vi.mock("@services/media-retention", async (importOriginal) => {
  const actual = await importOriginal<typeof MediaRetentionModule>();
  return {
    ...actual,
    sweepMediaIfDue: vi.fn(() => true),
    sweepMediaNow: vi.fn(),
  };
});

const started: string[] = [];

vi.mock("../../src/daemon/downloads", async (importOriginal) => {
  const actual = await importOriginal<typeof DownloadsModule>();
  return {
    ...actual,
    followRemovedMessages: () => {
      started.push("saved copies follow removals");
      actual.followRemovedMessages();
    },
  };
});

vi.mock("@services/message-retention", async (importOriginal) => {
  const actual = await importOriginal<typeof MessageRetentionModule>();
  return {
    ...actual,
    startMessageRetention: (
      ...args: Parameters<typeof actual.startMessageRetention>
    ) => {
      started.push("first sweep of disappearing messages");
      actual.startMessageRetention(...args);
    },
  };
});

describe("a running node", () => {
  it("sweeps expired media again on Airhop's interval, saved copies following removals first", async () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const node = await startNode({
      dataDir: path.join(tempDir(), "data"),
      adapter: null,
      socks5: { host: "127.0.0.1", port: 1 },
    });
    try {
      // Loaded once the node configured storage, as Airhop's modules must be.
      const { SWEEP_INTERVAL_MS, sweepMediaNow } =
        await import("@services/media-retention");
      const sweep = setIntervalSpy.mock.calls.find(
        (call) => call[1] === SWEEP_INTERVAL_MS,
      );
      expect(sweep).toBeDefined();
      expect(sweepMediaNow).not.toHaveBeenCalled();
      (sweep?.[0] as () => void)();
      expect(sweepMediaNow).toHaveBeenCalledTimes(1);
      expect(started).toEqual([
        "saved copies follow removals",
        "first sweep of disappearing messages",
      ]);
    } finally {
      setIntervalSpy.mockRestore();
      await node.stop();
    }
  }, 60_000);
});
