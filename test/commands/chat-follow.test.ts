// `airhop chat read --follow` against a stub daemon: what it prints, and how
// it ends.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandError, ExitCode } from "../../src/commands/exit-codes";
import { buildProgram } from "../../src/commands/program";
import { closeServers, fakeHandlers, serve } from "../api/serve";
import { chat, msg } from "../fixtures";

afterEach(closeServers);

let printed: string[] = [];

beforeEach(() => {
  printed = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    printed.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, "write").mockImplementation(() => true);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function follow(): Promise<unknown> {
  const program = buildProgram();
  return program
    .parseAsync(["chat", "read", "#bluetooth", "--follow", "--json"], {
      from: "user",
    })
    .then(
      () => null,
      (error: unknown) => error,
    );
}

describe("chat read --follow", () => {
  it("prints the tail and each new message, and ends when the node is wiped", async () => {
    const { server, socketPath } = await serve(
      fakeHandlers({
        read: () => ({ chat: chat("#bluetooth"), messages: [msg("old")] }),
      }),
    );
    vi.stubEnv("AIRHOP_SOCKET", socketPath);
    const outcome = follow();
    await vi.waitFor(() => expect(printed.join("")).toContain('"id":"old"'));
    server.broadcast({ type: "message", message: msg("new") });
    server.broadcast({
      type: "message",
      message: msg("other", { chat: "#ops" }),
    });
    await vi.waitFor(() => expect(printed.join("")).toContain('"id":"new"'));
    server.broadcast({ type: "shutdown", reason: "wiped" });

    const error = await outcome;
    expect(error).toBeInstanceOf(CommandError);
    expect((error as CommandError).message).toBe("This node was wiped");
    expect((error as CommandError).exitCode).toBe(ExitCode.NoDaemon);
    expect(printed.join("")).not.toContain('"id":"other"');
  });

  it("ends on Ctrl+C with 130", async () => {
    const { socketPath } = await serve(
      fakeHandlers({
        read: () => ({ chat: chat("#bluetooth"), messages: [msg("old")] }),
      }),
    );
    vi.stubEnv("AIRHOP_SOCKET", socketPath);
    const before = process.exitCode;
    const outcome = follow();
    await vi.waitFor(() => expect(printed.join("")).toContain('"id":"old"'));
    process.emit("SIGINT", "SIGINT");
    expect(await outcome).toBeNull();
    expect(process.exitCode).toBe(130);
    process.exitCode = before;
  });

  it("ends on a second Ctrl+C while a daemon that stopped answering holds a call", async () => {
    const { socketPath } = await serve(
      fakeHandlers({ read: () => new Promise(() => {}) }),
    );
    vi.stubEnv("AIRHOP_SOCKET", socketPath);
    const before = process.exitCode;
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation(() => undefined as never);
    void follow();
    await vi.waitFor(() => expect(printed).toEqual([]));
    await new Promise((resolve) => setTimeout(resolve, 50));
    process.emit("SIGINT", "SIGINT");
    expect(exit).not.toHaveBeenCalled();
    process.emit("SIGINT", "SIGINT");
    expect(exit).toHaveBeenCalledWith(130);
    process.exitCode = before;
  });
});
