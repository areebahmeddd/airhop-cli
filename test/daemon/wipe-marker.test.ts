// Airhop's wipe marker is on disk from before the wipe destroys anything until
// the received files are gone, so a wipe killed at any point is still finished
// at the next start. Its own file, since Airhop's stores bind to the first data
// directory a process opens.

import type * as PanicWipeModule from "@services/panic-wipe";
import type * as Fs from "node:fs";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { wipeOffline } from "../../src/daemon/node-host";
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

const dataDir = path.join(tempDir(), "data");
const markerFile = path.join(dataDir, "kv", "panic-wipe-marker.json");
const markerAtStart: string[] = [];
const markerAtDownloads: string[] = [];

function marker(): string {
  return existsSync(markerFile) ? readFileSync(markerFile, "utf8") : "gone";
}

// Stands in for Airhop's wipe, which clears its marker as it ends.
vi.mock("@services/panic-wipe", async (importOriginal) => {
  const actual = await importOriginal<typeof PanicWipeModule>();
  return {
    ...actual,
    panicWipe: async () => {
      markerAtStart.push(marker());
      (await import("@services/wipe-marker")).endPanicWipe();
      (await import("../../src/storage/kv-store")).flushAllPartitions();
      return { keysDestroyed: true };
    },
  };
});

// Notes what the disk held as the received files went.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>();
  const rmSync: typeof actual.rmSync = (target, options) => {
    if (String(target) === path.join(dataDir, "downloads"))
      markerAtDownloads.push(marker());
    actual.rmSync(target, options);
  };
  return { ...actual, default: { ...actual, rmSync }, rmSync };
});

describe("a wipe", () => {
  it("keeps its marker on disk from the first destructive step to the last file", async () => {
    await wipeOffline({ dataDir, adapter: null, socks5: null });
    expect(markerAtStart).toHaveLength(1);
    expect(markerAtStart[0]).toContain('"pending"');
    expect(markerAtDownloads).toHaveLength(1);
    expect(markerAtDownloads[0]).toContain('"pending"');
    expect(existsSync(dataDir)).toBe(false);
  }, 60_000);
});
