import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonUnreachableError } from "../../src/api/rpc-client";
import { CommandError, ExitCode } from "../../src/commands/exit-codes";
import { buildProgram } from "../../src/commands/program";
import { tempDir } from "../temp-dir";

// Runs a command line to the point it needs a daemon; none answers here, so
// reaching that point means the words were understood.
async function run(...argv: string[]): Promise<unknown> {
  const program = buildProgram();
  program.configureOutput({ writeErr: () => {}, writeOut: () => {} });
  return program.parseAsync(argv, { from: "user" }).then(
    () => null,
    (error: unknown) => error,
  );
}

describe("the command line", () => {
  beforeEach(() => {
    vi.stubEnv("AIRHOP_SOCKET", path.join(tempDir(), "none.sock"));
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("names an unknown verb as one, rather than an extra argument", async () => {
    const error = await run("chat", "foo");
    expect(error).toBeInstanceOf(CommandError);
    expect((error as CommandError).message).toMatch(
      /^Unknown command chat foo;/,
    );
    expect((error as CommandError).exitCode).toBe(ExitCode.Usage);
  });

  it("keeps the chat screen off a terminal that cannot move its cursor", async () => {
    vi.stubEnv("TERM", "dumb");
    const wasTTY = [process.stdin.isTTY, process.stdout.isTTY] as const;
    process.stdin.isTTY = true;
    process.stdout.isTTY = true;
    try {
      const error = await run();
      expect((error as CommandError).message).toMatch(/TERM is dumb/);
      expect((error as CommandError).exitCode).toBe(ExitCode.Usage);
    } finally {
      [process.stdin.isTTY, process.stdout.isTTY] = wasTTY;
    }
  });

  it("says a verb takes no words when one was given anyway", async () => {
    const error = await run("status", "now");
    expect((error as CommandError).message).toBe("status takes no arguments");
  });

  it("names an unknown noun", async () => {
    const error = await run("frobnicate");
    expect((error as CommandError).message).toBe(
      "Unknown command frobnicate; airhop --help lists them",
    );
  });

  it("suggests the command a typo was close to", async () => {
    const noun = await run("satus");
    expect((noun as CommandError).message).toBe(
      "Unknown command satus; did you mean status?",
    );
    expect((noun as CommandError).exitCode).toBe(ExitCode.Usage);
    const verb = await run("chat", "raed");
    expect((verb as CommandError).message).toBe(
      "Unknown command chat raed; did you mean read?",
    );
  });

  it("takes a southern latitude without mistaking it for an option", async () => {
    expect(await run("location", "set", "-33.8688", "151.2093")).toBeInstanceOf(
      DaemonUnreachableError,
    );
  });

  it("holds a --lines count to what a chat keeps", async () => {
    expect(await run("chat", "read", "#bluetooth", "-n", "500")).toBeInstanceOf(
      DaemonUnreachableError,
    );
    const error = await run("chat", "read", "#bluetooth", "-n", "501");
    expect((error as CommandError).exitCode).toBe(ExitCode.Usage);
  });
});
