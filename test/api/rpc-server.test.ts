import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ErrorCode, type NodeEvent } from "../../src/api/protocol";
import { RpcClient } from "../../src/api/rpc-client";
import { RpcError } from "../../src/api/rpc-error";
import { RpcServer, SocketInUseError } from "../../src/api/rpc-server";
import { setLogSink } from "../../src/log";
import { fileMode } from "../file-mode";
import { tempDir } from "../temp-dir";
import { closeServers, fakeHandlers, serve, servers } from "./serve";

afterEach(closeServers);

describe("RpcServer", () => {
  it("is a socket only its owner can reach, in a directory only its owner can enter", async () => {
    const { socketPath } = await serve();
    expect(fileMode(socketPath)).toBe(0o600);
    expect(fileMode(path.dirname(socketPath))).toBe(0o700);
  });

  it("answers calls and carries errors back with their codes", async () => {
    const { socketPath } = await serve();
    const client = await RpcClient.connect([socketPath]);
    expect(await client.call("markRead", { chat: "#bluetooth" })).toEqual({
      chat: "#bluetooth",
    });
    const failure = await client
      .call("markRead", { chat: "missing" })
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(RpcError);
    expect((failure as RpcError).code).toBe(ErrorCode.NotFound);
    const unknown = await client.call("status", {}).catch((e: unknown) => e);
    expect((unknown as RpcError).code).toBe(ErrorCode.MethodNotFound);
    client.close();
  });

  it("tells the client what failed, and the log only which method and how", async () => {
    const lines: string[] = [];
    const restore = setLogSink((line) => lines.push(line));
    try {
      const { socketPath } = await serve(
        fakeHandlers({
          getFile: () => {
            throw Object.assign(
              new Error("EACCES: permission denied, open 'plans.pdf'"),
              {
                code: "EACCES",
              },
            );
          },
        }),
      );
      const client = await RpcClient.connect([socketPath]);
      const failure = await client
        .call("getFile", { chat: "#bluetooth", message: "m1" })
        .catch((e: unknown) => e);
      expect((failure as RpcError).code).toBe(ErrorCode.Internal);
      expect((failure as RpcError).message).toContain("plans.pdf");
      expect(lines.join("\n")).toContain("getFile failed (EACCES)");
      expect(lines.join("\n")).not.toContain("plans.pdf");
      client.close();
    } finally {
      restore();
    }
  });

  it("pushes events only to clients that subscribed", async () => {
    const { server, socketPath } = await serve();
    const listening = await RpcClient.connect([socketPath]);
    const quiet = await RpcClient.connect([socketPath]);
    const heard: NodeEvent[] = [];
    const unheard: NodeEvent[] = [];
    listening.onEvent((e) => heard.push(e));
    quiet.onEvent((e) => unheard.push(e));
    await listening.call("subscribe", {});
    server.broadcast({ type: "chats" });
    await new Promise((r) => setTimeout(r, 50));
    expect(heard).toEqual([{ type: "chats" }]);
    expect(unheard).toEqual([]);
    listening.close();
    quiet.close();
  });

  it("serves an in-process client the same way", async () => {
    const { server } = await serve();
    const local = server.localClient();
    const heard: NodeEvent[] = [];
    local.onEvent((e) => heard.push(e));
    await local.call("subscribe", {});
    server.broadcast({ type: "peers" });
    expect(heard).toEqual([{ type: "peers" }]);
    await expect(
      local.call("markRead", { chat: "missing" }),
    ).rejects.toBeInstanceOf(RpcError);
  });

  it("answers garbage with a JSON-RPC error and stays up", async () => {
    const { socketPath } = await serve();
    const reply = await new Promise<string>((resolve) => {
      const socket = net.connect(socketPath, () => socket.write("not json\n"));
      socket.once("data", (chunk) => {
        socket.destroy();
        resolve(chunk.toString());
      });
    });
    expect(JSON.parse(reply)).toMatchObject({
      error: { code: ErrorCode.ParseError },
    });
    const client = await RpcClient.connect([socketPath]);
    client.close();
  });

  it("closes on time even with a client that never hangs up", async () => {
    const { server, socketPath } = await serve();
    const raw = net.createConnection(socketPath);
    await new Promise<void>((r) => raw.once("connect", r));
    const started = Date.now();
    await server.close(socketPath);
    servers.length = 0;
    expect(Date.now() - started).toBeLessThan(5_000);
    raw.destroy();
  });

  it("refuses a socket directory others could write to", async () => {
    const dir = path.join(tempDir(), "shared");
    mkdirSync(dir);
    chmodSync(dir, 0o777);
    await expect(
      new RpcServer(fakeHandlers()).listen(
        path.join(dir, "airhop.sock"),
        false,
      ),
    ).rejects.toThrow();
  });

  it("will not start over a daemon already listening, and clears a dead one's socket", async () => {
    const { socketPath } = await serve();
    await expect(
      new RpcServer(fakeHandlers()).listen(socketPath, false),
    ).rejects.toBeInstanceOf(SocketInUseError);

    const stale = path.join(tempDir(), "stale.sock");
    const dead = net.createServer();
    await new Promise<void>((r) => dead.listen(stale, r));
    // Closing a server removes its socket; a crash does not. Simulate the
    // crash by keeping the file and closing the listener underneath it.
    const handle = (dead as unknown as { _handle: { close(): void } | null })
      ._handle;
    handle?.close();
    const server = new RpcServer(fakeHandlers());
    await server.listen(stale, false);
    servers.push({ server, socketPath: stale });
  });

  it("refuses to treat a file that is not a socket as a stale one", async () => {
    const dir = tempDir();
    const file = path.join(dir, "airhop.sock");
    writeFileSync(file, "x");
    await expect(
      new RpcServer(fakeHandlers()).listen(file, false),
    ).rejects.toThrow(/not a socket/);
  });
});
