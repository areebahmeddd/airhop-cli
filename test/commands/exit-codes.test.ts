import { describe, expect, it } from "vitest";
import { DaemonUnreachableError } from "../../src/api/rpc-client";
import { RpcError } from "../../src/api/rpc-error";
import {
  CommandError,
  describeFailure,
  ExitCode,
  exitCodeFor,
} from "../../src/commands/exit-codes";

describe("exit codes", () => {
  it("maps each failure to the code a script can test", () => {
    expect(exitCodeFor(new CommandError("x", ExitCode.Usage))).toBe(2);
    expect(exitCodeFor(new DaemonUnreachableError([]))).toBe(3);
    expect(exitCodeFor(new RpcError(1, "not found"))).toBe(4);
    expect(
      exitCodeFor(new RpcError(2, "ambiguous", { matches: ["a", "b"] })),
    ).toBe(2);
    expect(exitCodeFor(new Error("boom"))).toBe(1);
  });

  it("lists what an ambiguous name could have meant", () => {
    expect(
      describeFailure(
        new RpcError(2, "alice could be 2 peers", { matches: ["a", "b"] }),
      ),
    ).toEqual(["alice could be 2 peers", "  a", "  b"]);
  });
});
