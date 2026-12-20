// A store file that will not load keeps the node from starting; the wipe still
// erases everything. Its own file, since Airhop's stores bind to the first data
// directory a process opens.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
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

describe("a wipe over a corrupted store", () => {
  it("erases the data directory, keys included", async () => {
    const dataDir = path.join(tempDir(), "data");
    mkdirSync(path.join(dataDir, "kv"), { recursive: true, mode: 0o700 });
    mkdirSync(path.join(dataDir, "downloads"), { mode: 0o700 });
    writeFileSync(
      path.join(dataDir, "kv", "chat-store.json"),
      "{ cut short by a power",
    );
    writeFileSync(path.join(dataDir, "keychain.json"), "{}", { mode: 0o600 });
    writeFileSync(path.join(dataDir, "downloads", "photo.jpg"), "received");
    const result = await wipeOffline({ dataDir, adapter: null, socks5: null });
    expect(result.keysDestroyed).toBe(true);
    expect(existsSync(dataDir)).toBe(false);
  }, 60_000);
});
