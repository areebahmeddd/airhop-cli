// A start that finds keys a wipe should have taken says so in status, as the
// app's banner does. Its own file, since Airhop's stores bind to the first
// data directory a process opens.

import type * as LaunchIdentityModule from "@services/launch-identity";
import { useMeshStateStore } from "@store/mesh-state-store";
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

// The keychain refusing to let go of a condemned identity, which a file the
// node owns only does on a failing disk.
vi.mock("@services/launch-identity", async (importOriginal) => {
  const actual = await importOriginal<typeof LaunchIdentityModule>();
  return {
    ...actual,
    readLaunchIdentity: () =>
      Promise.resolve({ kind: "absent", keysRemain: true }),
  };
});

describe("a start after a wipe that kept keys", () => {
  it("reports the wipe as incomplete", async () => {
    const node = await startNode({
      dataDir: path.join(tempDir(), "data"),
      adapter: null,
      socks5: { host: "127.0.0.1", port: 1 },
    });
    try {
      expect(useMeshStateStore.getState().wipeIncomplete).toBe(true);
    } finally {
      await node.stop();
    }
  }, 60_000);
});
