// The daemon's end of the control socket: a Unix socket speaking JSON-RPC
// 2.0, one message per line.
//
// Access is file permissions and nothing else. A user's own daemon keeps the
// socket 0600, which Linux enforces on connect; the system service shares it
// with the airhop group (0660 in a directory systemd creates 0750 for the
// unit). Nothing listens on a network.

import { chmodSync, lstatSync, mkdirSync, unlinkSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { createLogger, describeError, errorCode } from "../log";
import type { ApiClient } from "./api-client";
import { LineReader, LineTooLongError } from "./line-reader";
import {
  ErrorCode,
  EVENT_METHOD,
  type ErrorCodeValue,
  type MethodName,
  type NodeEvent,
  type ParamsOf,
  type ResultOf,
} from "./protocol";
import { RpcError } from "./rpc-error";

const log = createLogger("api");

// A client that stops reading (a suspended `airhop chat read --follow`) must
// not grow the daemon's memory without end; past this it is disconnected.
const MAX_PENDING_WRITE_BYTES = 16 * 1024 * 1024;

// How long a stopping daemon waits for clients to hang up before it drops
// them. A suspended client never would, and stopping must not wait on it.
const CLOSE_GRACE_MS = 1_000;

export class SocketInUseError extends Error {
  constructor(readonly socketPath: string) {
    super(`A daemon is already listening on ${socketPath}`);
    this.name = "SocketInUseError";
  }
}

export interface Connection {
  readonly id: number;
  subscribe(): void;
}

export type Handler<M extends MethodName> = (
  params: ParamsOf<M>,
  connection: Connection,
) => Promise<ResultOf<M>> | ResultOf<M>;

export type Handlers = { [M in MethodName]: Handler<M> };

interface Request {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: unknown;
}

function isRequest(value: unknown): value is Request {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  const idOk =
    v.id === undefined ||
    v.id === null ||
    typeof v.id === "string" ||
    typeof v.id === "number";
  return v.jsonrpc === "2.0" && typeof v.method === "string" && idOk;
}

class ClientConnection implements Connection {
  subscribed = false;
  private readonly reader: LineReader;
  // Set when the client broke the protocol: nothing it sends after counts.
  private refused = false;

  constructor(
    readonly id: number,
    private readonly socket: net.Socket,
    private readonly server: RpcServer,
  ) {
    this.reader = new LineReader((line) => void this.onLine(line));
    socket.on("data", (chunk: Buffer) => {
      if (this.refused) return;
      try {
        this.reader.push(chunk);
      } catch (error) {
        if (!(error instanceof LineTooLongError)) throw error;
        this.refused = true;
        this.send({
          jsonrpc: "2.0",
          id: null,
          error: { code: ErrorCode.InvalidRequest, message: error.message },
        });
        socket.end();
      }
    });
    // A client vanishing mid-write is ordinary (Ctrl+C on a command).
    socket.on("error", () => {});
  }

  subscribe(): void {
    this.subscribed = true;
  }

  send(message: object): void {
    if (this.socket.destroyed) return;
    if (this.socket.writableLength > MAX_PENDING_WRITE_BYTES) {
      log.warn(`client ${String(this.id)} is not reading; disconnecting it`);
      this.socket.destroy();
      return;
    }
    this.socket.write(`${JSON.stringify(message)}\n`);
  }

  close(): void {
    this.socket.end();
  }

  destroy(): void {
    this.socket.destroy();
  }

  private async onLine(line: string): Promise<void> {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      this.send({
        jsonrpc: "2.0",
        id: null,
        error: { code: ErrorCode.ParseError, message: "Not JSON" },
      });
      return;
    }
    if (!isRequest(message)) {
      this.send({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: ErrorCode.InvalidRequest,
          message: "Not a JSON-RPC 2.0 request",
        },
      });
      return;
    }
    const reply = await this.server.dispatch(message, this);
    // A notification (no id) gets no reply, by the specification.
    if (message.id === undefined) return;
    this.send({ jsonrpc: "2.0", id: message.id, ...reply });
  }
}

// A client inside the daemon's own process: the chat screen when it started
// the node itself. It calls the same handlers without a socket in between.
interface LocalConnection extends Connection {
  subscribed: boolean;
  deliver(event: NodeEvent): void;
  closed(): void;
}

export class RpcServer {
  private readonly connections = new Set<ClientConnection>();
  private readonly locals = new Set<LocalConnection>();
  private server: net.Server | null = null;
  private nextID = 1;

  constructor(private readonly handlers: Handlers) {}

  // `shared`: the socket is for a group (the system service), not one user.
  async listen(socketPath: string, shared: boolean): Promise<void> {
    const dir = path.dirname(socketPath);
    prepareSocketDir(dir, shared);
    await removeStaleSocket(socketPath);
    const server = net.createServer((socket) => {
      const connection = new ClientConnection(this.nextID++, socket, this);
      this.connections.add(connection);
      socket.on("close", () => this.connections.delete(connection));
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.removeListener("error", reject);
        resolve();
      });
    });
    chmodSync(socketPath, shared ? 0o660 : 0o600);
    server.on("error", (error) =>
      log.error(`control socket: ${describeError(error)}`),
    );
    this.server = server;
  }

  broadcast(event: NodeEvent): void {
    for (const connection of this.connections) {
      if (connection.subscribed) {
        connection.send({
          jsonrpc: "2.0",
          method: EVENT_METHOD,
          params: event,
        });
      }
    }
    for (const local of this.locals) {
      if (local.subscribed) local.deliver(event);
    }
  }

  localClient(): ApiClient {
    const eventHandlers = new Set<(event: NodeEvent) => void>();
    const closeHandlers = new Set<() => void>();
    const local: LocalConnection = {
      id: this.nextID++,
      subscribed: false,
      subscribe() {
        local.subscribed = true;
      },
      deliver(event) {
        for (const handler of eventHandlers) handler(event);
      },
      closed() {
        for (const handler of closeHandlers) handler();
      },
    };
    this.locals.add(local);
    return {
      call: async (method, params) => {
        const reply = await this.dispatch(
          { jsonrpc: "2.0", id: local.id, method, params },
          local,
        );
        if ("error" in reply) {
          throw new RpcError(
            reply.error.code as ErrorCodeValue,
            reply.error.message,
            reply.error.data,
          );
        }
        return reply.result as never;
      },
      onEvent: (handler) => {
        eventHandlers.add(handler);
        return () => eventHandlers.delete(handler);
      },
      onClose: (handler) => {
        closeHandlers.add(handler);
        return () => closeHandlers.delete(handler);
      },
      close: () => {
        this.locals.delete(local);
      },
    };
  }

  async close(socketPath: string): Promise<void> {
    const server = this.server;
    this.server = null;
    for (const connection of this.connections) connection.close();
    for (const local of this.locals) local.closed();
    this.locals.clear();
    if (server !== null) {
      const grace = setTimeout(() => {
        for (const connection of this.connections) connection.destroy();
      }, CLOSE_GRACE_MS);
      grace.unref();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      clearTimeout(grace);
    }
    try {
      unlinkSync(socketPath);
    } catch {
      // Already gone.
    }
  }

  async dispatch(
    request: Request,
    connection: Connection,
  ): Promise<
    | { result: unknown }
    | { error: { code: number; message: string; data?: unknown } }
  > {
    const handler = (
      this.handlers as Record<string, Handler<MethodName> | undefined>
    )[request.method];
    if (
      handler === undefined ||
      !Object.hasOwn(this.handlers, request.method)
    ) {
      return {
        error: {
          code: ErrorCode.MethodNotFound,
          message: `No method ${request.method}`,
        },
      };
    }
    const params = request.params ?? {};
    if (
      typeof params !== "object" ||
      params === null ||
      Array.isArray(params)
    ) {
      return {
        error: {
          code: ErrorCode.InvalidParams,
          message: "Params must be an object",
        },
      };
    }
    try {
      const result = await handler(params, connection);
      return { result };
    } catch (error) {
      if (error instanceof RpcError) {
        return {
          error: {
            code: error.code,
            message: error.message,
            ...(error.data === undefined ? {} : { data: error.data }),
          },
        };
      }
      // The client is told everything; the log only the method and the kind of
      // failure, since a file error's text names the file, which may be a
      // peer's.
      const code = errorCode(error);
      const kind =
        code === "unknown" && error instanceof Error ? error.name : code;
      log.error(`${request.method} failed (${kind})`);
      return {
        error: { code: ErrorCode.Internal, message: describeError(error) },
      };
    }
  }
}

// A directory made here is made private, and the service's is systemd's, so
// neither is checked. Any other that already existed is left as it is, since
// it may be a home directory, but it must be a real directory and either this
// user's and writable by nobody else, who could put a socket of their own in
// its place, or sticky like /tmp, where nobody can remove or replace a file
// they do not own.
function prepareSocketDir(dir: string, shared: boolean): void {
  const created = mkdirSync(dir, {
    recursive: true,
    mode: shared ? 0o750 : 0o700,
  });
  if (shared || created !== undefined) return;
  const stat = lstatSync(dir);
  if (!stat.isDirectory()) {
    throw new Error(
      `${dir} is not a directory; choose another socket with --socket`,
    );
  }
  if ((stat.mode & 0o1000) !== 0) return;
  if (stat.uid !== process.getuid?.()) {
    throw new Error(
      `${dir} belongs to another user; choose another socket with --socket`,
    );
  }
  if ((stat.mode & 0o022) !== 0) {
    throw new Error(
      `Other users can write to ${dir}; run chmod go-w on it or choose another socket`,
    );
  }
}

// Fails when a daemon already answers on this socket, and clears a socket
// file a crashed one left. Run before a node starts, so a second daemon does
// not create an identity and announce itself before finding out.
export async function removeStaleSocket(socketPath: string): Promise<void> {
  try {
    if (!lstatSync(socketPath).isSocket()) {
      throw new Error(`${socketPath} exists and is not a socket`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const live = await new Promise<boolean>((resolve) => {
    const probe = net.connect(socketPath);
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", () => resolve(false));
  });
  if (live) throw new SocketInUseError(socketPath);
  unlinkSync(socketPath);
}
