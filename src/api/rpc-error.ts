// An error that crosses the control socket: a JSON-RPC code, one line of
// text for a person, and optional detail for a program.

import { ErrorCode, type ErrorCodeValue } from "./protocol";

export class RpcError extends Error {
  constructor(
    readonly code: ErrorCodeValue,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

export function notFound(message: string): RpcError {
  return new RpcError(ErrorCode.NotFound, message);
}

export function refused(message: string): RpcError {
  return new RpcError(ErrorCode.Refused, message);
}

export function invalidParams(message: string): RpcError {
  return new RpcError(ErrorCode.InvalidParams, message);
}

export function tooLarge(message: string): RpcError {
  return new RpcError(ErrorCode.TooLarge, message);
}

export function ambiguous(message: string, matches: string[]): RpcError {
  return new RpcError(ErrorCode.Ambiguous, message, { matches });
}

export function unavailable(message: string): RpcError {
  return new RpcError(ErrorCode.Unavailable, message);
}
