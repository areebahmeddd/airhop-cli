// What every command starts from: the global options, resolved to paths, an
// output, and a connection to the daemon when it needs one.

import type { Command } from "commander";
import type { ApiClient } from "../api/api-client";
import { RpcClient } from "../api/rpc-client";
import { parseSocks5, type Socks5Endpoint } from "../daemon/socks5-address";
import { isLogLevel, setLogLevel } from "../log";
import {
  clientSocketCandidates,
  isSharedSocket,
  resolveDataDir,
  resolveSocketPath,
} from "../storage/data-paths";
import { CommandError, ExitCode } from "./exit-codes";
import { colorWanted, createOutput, type Output } from "./output";

interface GlobalOptions {
  dataDir?: string;
  socket?: string;
  socks5?: string;
  adapter?: string;
  logLevel?: string;
  json?: boolean;
  color: boolean;
}

export interface CommandContext {
  output: Output;
  dataDir: string;
  // The data directory was named, by --data-dir or AIRHOP_DATA_DIR, rather
  // than defaulted.
  dataDirNamed: boolean;
  socketPath: string;
  socks5: Socks5Endpoint | null;
  adapter: string | null;
  // The socket is the system service's, shared with its group.
  sharedSocket: boolean;
  connect(): Promise<ApiClient>;
  // Only the node these settings name, never the system service's socket a
  // client otherwise falls back to: for what cannot be undone.
  connectOwn(): Promise<ApiClient>;
}

function contextFor(command: Command): CommandContext {
  const options = command.optsWithGlobals<GlobalOptions>();
  const level = options.logLevel ?? process.env.AIRHOP_LOG_LEVEL;
  if (level !== undefined) {
    if (!isLogLevel(level)) {
      throw new CommandError(
        `Unknown log level ${level}; use error, warn, info or debug`,
        ExitCode.Usage,
      );
    }
    setLogLevel(level);
  }
  const socks5Raw = options.socks5 ?? process.env.AIRHOP_SOCKS5;
  const socks5 =
    socks5Raw === undefined || socks5Raw === "" ? null : parseSocks5(socks5Raw);
  if (socks5Raw !== undefined && socks5Raw !== "" && socks5 === null) {
    throw new CommandError(
      `Not a SOCKS5 address: ${socks5Raw} (use host:port)`,
      ExitCode.Usage,
    );
  }
  const overrides = { dataDir: options.dataDir, socketPath: options.socket };
  const socketPath = resolveSocketPath(overrides);
  const output = createOutput({
    json: options.json === true,
    color: colorWanted(options.color),
  });
  const candidates = clientSocketCandidates(overrides);
  let noted = false;
  const connect = async (sockets: string[]): Promise<ApiClient> => {
    const client = await RpcClient.connect(sockets);
    // --socks5 and --adapter configure only a node this command starts; the
    // daemon that answered already runs with its own.
    const ignored = [
      options.socks5 === undefined ? null : "--socks5",
      options.adapter === undefined ? null : "--adapter",
    ].filter((flag) => flag !== null);
    if (ignored.length > 0 && !noted) {
      noted = true;
      output.note(
        `${ignored.join(" and ")} ${ignored.length > 1 ? "apply" : "applies"} only to a node this command starts; the running daemon keeps its own`,
      );
    }
    return client;
  };
  return {
    output,
    dataDir: resolveDataDir(overrides),
    dataDirNamed:
      options.dataDir !== undefined ||
      (process.env.AIRHOP_DATA_DIR ?? "") !== "",
    socketPath,
    socks5,
    adapter: options.adapter ?? process.env.AIRHOP_ADAPTER ?? null,
    sharedSocket: isSharedSocket(socketPath),
    connect: () => connect(candidates),
    connectOwn: () => connect([socketPath]),
  };
}

// Runs a command against the daemon and always lets go of the socket.
export async function withClient<T>(
  context: CommandContext,
  body: (client: ApiClient) => Promise<T>,
): Promise<T> {
  const client = await context.connect();
  try {
    return await body(client);
  } finally {
    client.close();
  }
}

// A commander action that gets its context first. Commander passes the
// positional arguments, then the command's options, then the command.
export function action<A extends string[]>(
  body: (
    context: CommandContext,
    options: Record<string, unknown>,
    ...args: A
  ) => Promise<void>,
): (...raw: unknown[]) => Promise<void> {
  return async (...raw) => {
    const command = raw[raw.length - 1] as Command;
    const args = raw.slice(0, -2) as A;
    await body(contextFor(command), command.opts(), ...args);
  };
}
