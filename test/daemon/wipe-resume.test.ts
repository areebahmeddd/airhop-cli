// A wipe the last run began and did not end, finished at the next start as
// `airhop wipe` finishes one. Its own file, since Airhop's stores bind to the
// first data directory a process opens.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { startNode, WipeFinishedError } from "../../src/daemon/node-host";
import type * as DbusConnectionModule from "../../src/radio/dbus-connection";
import { dataPathsFor } from "../../src/storage/data-paths";
import { flushAllPartitions, openPartition } from "../../src/storage/kv-store";
import { writeNodeLocation } from "../../src/storage/node-location";
import { configureStorage } from "../../src/storage/storage-root";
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

describe("a wipe left unfinished", () => {
  it("is finished, data directory and all, and the node does not come back", async () => {
    const dataDir = path.join(tempDir(), "data");
    const paths = dataPathsFor(dataDir);
    configureStorage(paths);
    // As a run that died inside the wipe leaves it: the marker set, and the
    // node's own files beside Airhop's stores still there.
    openPartition("panic-wipe-marker").set("pending", true);
    writeNodeLocation({ lat: 52.37, lng: 4.9 });
    mkdirSync(path.join(paths.downloadsDir, "sub"), { recursive: true });
    writeFileSync(path.join(paths.downloadsDir, "photo.jpg"), "jpeg");
    flushAllPartitions();

    const outcome = await startNode({
      dataDir,
      adapter: null,
      socks5: { host: "127.0.0.1", port: 1 },
    }).catch((error: unknown) => error);
    expect(outcome).toBeInstanceOf(WipeFinishedError);
    expect((outcome as WipeFinishedError).keysDestroyed).toBe(true);
    expect(existsSync(dataDir)).toBe(false);
  }, 60_000);
});
