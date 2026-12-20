// Every way a command can end, and the code a script sees for it.
// docs/COMMANDS.md lists the same table.

import { ErrorCode } from "../api/protocol";
import { DaemonGoneError, DaemonUnreachableError } from "../api/rpc-client";
import { RpcError } from "../api/rpc-error";
import { describeError } from "../log";
import { sanitize } from "./output";

export const ExitCode = {
  Ok: 0,
  // Anything else: the node refused, a file could not be read, the daemon
  // answered with an error.
  Failure: 1,
  // The command line was wrong, or a name matched more than one thing.
  Usage: 2,
  // No daemon answered, it went away mid-command, or its socket is not this
  // user's to open.
  NoDaemon: 3,
  // The chat, peer, group, contact or message does not exist.
  NotFound: 4,
} as const;

type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

// A failure the command already explained, with the code to leave on.
export class CommandError extends Error {
  constructor(
    message: string,
    readonly exitCode: ExitCodeValue = ExitCode.Failure,
    readonly detail: string[] = [],
  ) {
    super(message);
    this.name = "CommandError";
  }
}

export function exitCodeFor(error: unknown): ExitCodeValue {
  if (error instanceof CommandError) return error.exitCode;
  if (
    error instanceof DaemonUnreachableError ||
    error instanceof DaemonGoneError
  ) {
    return ExitCode.NoDaemon;
  }
  if (error instanceof RpcError) {
    switch (error.code) {
      case ErrorCode.NotFound:
        return ExitCode.NotFound;
      case ErrorCode.Ambiguous:
      case ErrorCode.InvalidParams:
        return ExitCode.Usage;
      default:
        return ExitCode.Failure;
    }
  }
  return ExitCode.Failure;
}

// One line for the person, plus any candidates a name could have meant.
export function describeFailure(error: unknown): string[] {
  if (error instanceof CommandError) return [error.message, ...error.detail];
  if (error instanceof RpcError) {
    const matches = (error.data as { matches?: unknown } | undefined)?.matches;
    // The candidates carry names peers chose, and a message can quote one.
    const extra = Array.isArray(matches)
      ? matches.map((m) => `  ${sanitize(String(m))}`)
      : [];
    return [sanitize(error.message), ...extra];
  }
  return [sanitize(describeError(error))];
}
