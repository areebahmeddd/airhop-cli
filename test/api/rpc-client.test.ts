import { chmodSync, mkdirSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DaemonGoneError,
  DaemonUnreachableError,
  RpcClient,
} from "../../src/api/rpc-client";
import { tempDir } from "../temp-dir";
import { closeServers, fakeHandlers, serve, servers } from "./serve";

afterEach(closeServers);

describe("RpcClient", () => {
  it("tells a client its calls failed when the daemon goes", async () => {
    const { server, socketPath } = await serve(
      fakeHandlers({ markRead: () => new Promise(() => {}) }),
    );
    const client = await RpcClient.connect([socketPath]);
    let closed = false;
    client.onClose(() => (closed = true));
    const outcome = client
      .call("markRead", { chat: "x" })
      .catch((e: unknown) => e);
    await server.close(socketPath);
    servers.length = 0;
    expect(await outcome).toBeInstanceOf(DaemonGoneError);
    expect(closed).toBe(true);
  });

  it("explains a missing daemon and a socket it may not open", async () => {
    const missing = path.join(tempDir(), "none.sock");
    const error = await RpcClient.connect([missing]).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DaemonUnreachableError);
    expect((error as DaemonUnreachableError).permissionDenied).toBe(false);
    expect((error as Error).message).toMatch(/No airhop daemon is running/);

    if (process.getuid?.() === 0) return;
    const { socketPath } = await serve();
    chmodSync(path.dirname(socketPath), 0o000);
    try {
      const denied = await RpcClient.connect([socketPath]).catch(
        (e: unknown) => e,
      );
      expect((denied as DaemonUnreachableError).permissionDenied).toBe(true);
      // Only the service's socket is shared with a group; this one is a user's.
      expect((denied as Error).message).toMatch(/belongs to another user/);
    } finally {
      chmodSync(path.dirname(socketPath), 0o700);
    }
  });

  // Waits out the client's 10-second hello timeout in real time.
  it(
    "gives up on a socket that accepts but never answers",
    { timeout: 15_000 },
    async () => {
      const dir = tempDir();
      mkdirSync(path.join(dir, "s"));
      const socketPath = path.join(dir, "s", "silent.sock");
      const silent = net.createServer(() => {});
      await new Promise<void>((r) => silent.listen(socketPath, r));
      try {
        const error = await RpcClient.connect([socketPath]).catch(
          (e: unknown) => e,
        );
        expect((error as Error).message).toMatch(/did not answer/);
      } finally {
        silent.close();
      }
    },
  );
});
