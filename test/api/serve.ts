// A control socket on a fresh path, served by stub handlers, for the RPC
// suites. closeServers goes in each suite's afterEach.

import path from "node:path";
import { notFound } from "../../src/api/rpc-error";
import { RpcServer, type Handlers } from "../../src/api/rpc-server";
import { tempDir } from "../temp-dir";

// Closed after each test; a test that closes one itself takes it off.
export const servers: { server: RpcServer; socketPath: string }[] = [];

export async function closeServers(): Promise<void> {
  for (const { server, socketPath } of servers.splice(0))
    await server.close(socketPath);
}

export function fakeHandlers(overrides: Partial<Handlers> = {}): Handlers {
  return {
    hello: () => ({ apiVersion: 1, version: "test" }),
    subscribe: (_params, connection) => {
      connection.subscribe();
      return { subscribed: true };
    },
    markRead: (params) => {
      if (params.chat === "missing") throw notFound("No chat missing");
      return { chat: params.chat };
    },
    ...overrides,
  } as Handlers;
}

export async function serve(
  handlers = fakeHandlers(),
): Promise<{ server: RpcServer; socketPath: string }> {
  const socketPath = path.join(tempDir(), "run", "airhop.sock");
  const server = new RpcServer(handlers);
  await server.listen(socketPath, false);
  const entry = { server, socketPath };
  servers.push(entry);
  return entry;
}
