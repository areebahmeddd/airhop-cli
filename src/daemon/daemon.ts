// A running node with its control socket open: what `airhop daemon` runs,
// and what the chat screen starts in its own process when no daemon answers.
// Either way, other shells reach it through the socket.

import { constants } from "node:os";
import type { ApiClient } from "../api/api-client";
import { unavailable } from "../api/rpc-error";
import { removeStaleSocket, RpcServer } from "../api/rpc-server";
import { createLogger, describeError } from "../log";
import { flushAllPartitions } from "../storage/kv-store";
import { startNode, type NodeOptions, type RunningNode } from "./node-host";
import { formatSocks5 } from "./socks5-address";

const log = createLogger("daemon");

export interface DaemonOptions extends NodeOptions {
  socketPath: string;
  // The socket is shared with a group (the system service) rather than kept
  // to this user.
  sharedSocket: boolean;
}

export interface RunningDaemon {
  node: RunningNode;
  socketPath: string;
  // A client calling the handlers in this process.
  localClient(): ApiClient;
  stop(): Promise<void>;
  // Settles once the daemon has fully stopped, by stop(), a client's
  // shutdown or a wipe.
  done: Promise<"stopped" | "wiped">;
}

export async function startDaemon(
  options: DaemonOptions,
): Promise<RunningDaemon> {
  await removeStaleSocket(options.socketPath);
  const node = await startNode(options);
  const runtime = node.runtime;
  const startedAtMs = Date.now();

  let finish: (how: "stopped" | "wiped") => void = () => {};
  const done = new Promise<"stopped" | "wiped">((resolve) => {
    finish = resolve;
  });
  let ending: Promise<void> | null = null;

  let stopFeeds: () => void = () => {};
  // Set once the server exists; the handlers only reach it after that.
  let server: RpcServer | null = null;

  // Each path ends in finish(), whatever failed on the way, so `done` always
  // settles and the process can exit.
  const stop = (): Promise<void> => {
    ending ??= (async () => {
      try {
        server?.broadcast({ type: "shutdown", reason: "stopping" });
        stopFeeds();
        await server?.close(options.socketPath);
        await node.stop();
      } finally {
        finish("stopped");
      }
    })();
    return ending;
  };

  const wipe = async (): Promise<{ keysDestroyed: boolean }> => {
    if (ending !== null) throw unavailable("The daemon is already stopping");
    let result: { keysDestroyed: boolean } = { keysDestroyed: false };
    ending = (async () => {
      stopFeeds();
      try {
        result = await node.wipe();
      } finally {
        server?.broadcast({ type: "shutdown", reason: "wiped" });
        // The reply to the wipe goes out before the socket closes.
        setImmediate(() => {
          void server
            ?.close(options.socketPath)
            .catch(() => {})
            .finally(() => finish("wiped"));
        });
      }
    })();
    await ending;
    return result;
  };

  const handlers = runtime.createHandlers({
    version: AIRHOP_CLI_VERSION,
    airhopVersion: AIRHOP_VERSION,
    startedAtMs,
    dataDir: node.paths.dataDir,
    socks5: options.socks5 === null ? null : formatSocks5(options.socks5),
    radio: node.radio,
    nickname: node.nickname,
    requestStop: () => {
      setImmediate(() => void stop());
    },
    wipe,
  });

  server = new RpcServer(handlers);
  const liveServer = server;
  try {
    await liveServer.listen(options.socketPath, options.sharedSocket);
  } catch (error) {
    await node.stop();
    throw error;
  }
  const stopEvents = runtime.startEventFeed((event) =>
    liveServer.broadcast(event),
  );
  const stopRadio = node.radio.onStateChange(() =>
    liveServer.broadcast({ type: "status" }),
  );
  const stopDownloads = runtime.startDownloads();
  stopFeeds = () => {
    stopEvents();
    stopRadio();
    stopDownloads();
  };
  log.info(`listening on ${options.socketPath}`);

  return {
    node,
    socketPath: options.socketPath,
    localClient: () => liveServer.localClient(),
    stop,
    done,
  };
}

// Stops on SIGINT, SIGTERM and SIGHUP (the SSH session a foreground daemon
// ran in hung up), once; a second signal while stopping exits at once, for a
// shutdown that hangs.
export function stopOnSignals(daemon: RunningDaemon): void {
  let signaled = false;
  const onSignal = (signal: NodeJS.Signals): void => {
    if (signaled) {
      log.warn(`${signal} again; exiting without a clean stop`);
      flushAllPartitions();
      process.exit(128 + constants.signals[signal]);
    }
    signaled = true;
    log.info(`${signal}: stopping`);
    daemon.stop().catch((error: unknown) => log.error(describeError(error)));
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  process.on("SIGHUP", onSignal);
}
