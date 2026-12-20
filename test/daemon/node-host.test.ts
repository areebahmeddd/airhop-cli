// Bringing a node up in this process, where a start goes wrong before the
// mesh runs. Its own file, since Airhop's stores bind to the first data
// directory a process opens.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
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

describe("startNode", () => {
  it("names a key file other users can read, and says how to fix it", async () => {
    const dataDir = path.join(tempDir(), "data");
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    // As a copy that lost its modes on the way to a new machine leaves it.
    writeFileSync(path.join(dataDir, "keychain.json"), "{}", { mode: 0o644 });
    await expect(
      startNode({ dataDir, adapter: null, socks5: null }),
    ).rejects.toThrow(/readable by other users .*chmod 600/);
  }, 60_000);
});
