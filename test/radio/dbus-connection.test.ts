// The system bus connection against a socket that never finishes the D-Bus
// handshake, as a wedged dbus-daemon would leave it.

import { createServer, type Server, type Socket } from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DbusConnection } from "../../src/radio/dbus-connection";
import { tempDir } from "../temp-dir";

let server: Server | null = null;

afterEach(async () => {
  vi.unstubAllEnvs();
  await new Promise<void>((resolve) =>
    server === null ? resolve() : server.close(() => resolve()),
  );
  server = null;
});

describe("DbusConnection", () => {
  it("gives up on a bus that never answers, and lets the socket go", async () => {
    const socketPath = path.join(tempDir(), "system_bus_socket");
    const accepted: Socket[] = [];
    // Reads the client's AUTH line and never replies, nor closes its side when
    // the client ends its own.
    server = createServer({ allowHalfOpen: true }, (socket) => {
      accepted.push(socket);
      socket.resume();
    });
    await new Promise<void>((resolve) => server?.listen(socketPath, resolve));
    vi.stubEnv("DBUS_SYSTEM_BUS_ADDRESS", `unix:path=${socketPath}`);

    const pipes = (): number =>
      process.getActiveResourcesInfo().filter((name) => name === "PipeWrap")
        .length;
    const before = pipes();
    await expect(DbusConnection.system(() => {}, 200)).rejects.toThrow(
      /did not answer/,
    );
    expect(accepted).toHaveLength(1);
    const socket = accepted[0];
    if (socket === undefined) return;
    await vi.waitFor(() => expect(socket.readableEnded).toBe(true));
    // The server's end of the pipe is still open; the client's must not be.
    expect(pipes()).toBe(before + 1);
    socket.destroy();
  });
});
