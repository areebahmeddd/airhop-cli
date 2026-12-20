// A client's end of the control socket.

import net from "node:net";
import { SYSTEM_SOCKET } from "../storage/data-paths";
import type { ApiClient } from "./api-client";
import { LineReader, LineTooLongError } from "./line-reader";
import {
  API_VERSION,
  ErrorCode,
  EVENT_METHOD,
  type ErrorCodeValue,
  type MethodName,
  type NodeEvent,
  type ParamsOf,
  type ResultOf,
} from "./protocol";
import { RpcError } from "./rpc-error";

// Every socket tried, and what each said.
export class DaemonUnreachableError extends Error {
  constructor(readonly attempts: { socketPath: string; code: string }[]) {
    super(describeAttempts(attempts));
    this.name = "DaemonUnreachableError";
  }

  // A socket exists but this user may not open it.
  get permissionDenied(): boolean {
    return this.attempts.some(
      (attempt) => attempt.code === "EACCES" || attempt.code === "EPERM",
    );
  }
}

export class DaemonGoneError extends Error {
  constructor() {
    super("The daemon closed the connection");
    this.name = "DaemonGoneError";
  }
}

function describeAttempts(
  attempts: { socketPath: string; code: string }[],
): string {
  const denied = attempts.find(
    (a) => a.code === "EACCES" || a.code === "EPERM",
  );
  if (denied !== undefined && denied.socketPath === SYSTEM_SOCKET) {
    return `Permission denied opening ${denied.socketPath}. The system service shares it with the airhop group: sudo usermod -aG airhop $USER, then log in again.`;
  }
  if (denied !== undefined) {
    return `Permission denied opening ${denied.socketPath}; it belongs to another user. Use your own with --socket, or run airhop as its owner.`;
  }
  return `No airhop daemon is running (looked for ${attempts.map((a) => a.socketPath).join(", ")})`;
}

// How long a client that outlives its daemon (the chat screen, `chat read
// --follow`) waits between attempts to reach it again.
export const RECONNECT_DELAY_MS = 2_000;

// A daemon answers hello at once; a socket that stays silent is something
// else, or a daemon wedged, and either way waiting longer helps nobody.
const HELLO_TIMEOUT_MS = 10_000;

function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  onTimeout: () => Error,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(onTimeout()), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

function connectOnce(socketPath: string): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(socketPath);
    socket.once("connect", () => {
      socket.removeAllListeners("error");
      resolve(socket);
    });
    socket.once("error", (error) => {
      socket.destroy();
      reject(error);
    });
  });
}

export class RpcClient implements ApiClient {
  private readonly pending = new Map<number, Pending>();
  private readonly eventHandlers = new Set<(event: NodeEvent) => void>();
  private readonly closeHandlers = new Set<() => void>();
  private nextID = 1;
  private closed = false;

  private constructor(
    private readonly socket: net.Socket,
    readonly socketPath: string,
  ) {
    const reader = new LineReader((line) => this.onLine(line));
    socket.on("data", (chunk: Buffer) => {
      try {
        reader.push(chunk);
      } catch (error) {
        if (error instanceof LineTooLongError) socket.destroy();
      }
    });
    socket.on("error", () => {});
    socket.on("close", () => this.handleClose());
  }

  // Tries each socket in order and keeps the first that accepts; a daemon there
  // that then fails the hello is an error, not a reason to try the next.
  static async connect(candidates: string[]): Promise<RpcClient> {
    const attempts: { socketPath: string; code: string }[] = [];
    for (const socketPath of candidates) {
      let socket: net.Socket;
      try {
        socket = await connectOnce(socketPath);
      } catch (error) {
        attempts.push({
          socketPath,
          code: (error as NodeJS.ErrnoException).code ?? "EIO",
        });
        continue;
      }
      const client = new RpcClient(socket, socketPath);
      const hello = await withTimeout(
        client.call("hello", { client: "airhop-cli" }),
        HELLO_TIMEOUT_MS,
        () => {
          client.close();
          return new Error(
            `${socketPath} accepted the connection but did not answer`,
          );
        },
      );
      if (hello.apiVersion !== API_VERSION) {
        client.close();
        throw new Error(
          `The daemon speaks control protocol ${String(hello.apiVersion)}, this client ${String(API_VERSION)}; run the same version of both`,
        );
      }
      return client;
    }
    throw new DaemonUnreachableError(attempts);
  }

  call<M extends MethodName>(
    method: M,
    params: ParamsOf<M>,
  ): Promise<ResultOf<M>> {
    if (this.closed) return Promise.reject(new DaemonGoneError());
    const id = this.nextID++;
    return new Promise<ResultOf<M>>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      this.socket.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
    });
  }

  onEvent(handler: (event: NodeEvent) => void): () => void {
    this.eventHandlers.add(handler);
    return () => this.eventHandlers.delete(handler);
  }

  // A handler registered after the connection already dropped still hears
  // of it, so a caller that attached late is not left waiting forever.
  onClose(handler: () => void): () => void {
    if (this.closed) {
      queueMicrotask(handler);
      return () => {};
    }
    this.closeHandlers.add(handler);
    return () => this.closeHandlers.delete(handler);
  }

  private handleClose(): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values())
      pending.reject(new DaemonGoneError());
    this.pending.clear();
    for (const close of this.closeHandlers) close();
  }

  close(): void {
    this.socket.end();
    this.socket.destroy();
  }

  private onLine(line: string): void {
    let message: {
      id?: number | null;
      method?: string;
      params?: unknown;
      result?: unknown;
      error?: { code: number; message: string; data?: unknown };
    };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      return;
    }
    if (message.method === EVENT_METHOD) {
      for (const handler of this.eventHandlers)
        handler(message.params as NodeEvent);
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = this.pending.get(message.id);
    if (pending === undefined) return;
    this.pending.delete(message.id);
    if (message.error !== undefined) {
      pending.reject(
        new RpcError(
          (message.error.code as ErrorCodeValue | undefined) ??
            ErrorCode.Internal,
          message.error.message,
          message.error.data,
        ),
      );
    } else {
      pending.resolve(message.result);
    }
  }
}
