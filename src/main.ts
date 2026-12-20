// The airhop executable: parse the command line, run the command, and leave
// with a code that says how it went. A failure is one line on stderr, never a
// stack trace.

import { CommanderError } from "commander";
import { describeFailure, ExitCode, exitCodeFor } from "./commands/exit-codes";
import { buildProgram } from "./commands/program";
import { createLogger, describeError } from "./log";
import { flushAllPartitions } from "./storage/kv-store";

const log = createLogger("airhop");

// `airhop chat list | head -1` closes the pipe early; that is not an error.
// Nor is a terminal that hung up (EIO): the SIGHUP that came with it does the
// stopping, and a node must not crash on its last redraw first.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code === "EIO") return;
    if (error.code === "EPIPE" && stream === process.stdout)
      process.exit(ExitCode.Ok);
    throw error;
  });
}

// Airhop's services start work they never await, as an app does; React
// Native reports such a rejection as a warning and carries on, and so does
// the node.
process.on("unhandledRejection", (reason) => {
  log.warn(`unhandled rejection: ${describeError(reason)}`);
});

// The node's state is in memory and reaches disk moments after each change,
// so a crash writes it out before leaving.
process.on("uncaughtException", (error) => {
  log.error(describeError(error));
  try {
    flushAllPartitions();
  } catch {
    // A disk that refuses the write leaves nothing more to try.
  }
  process.exit(ExitCode.Failure);
});

function leave(code: number): void {
  // stdout to a pipe may still be draining.
  process.stdout.write("", () => process.exit(code));
}

async function main(): Promise<void> {
  const program = buildProgram();
  try {
    await program.parseAsync(process.argv);
    // A command a signal ended (chat read --follow) has set its own code.
    leave(
      typeof process.exitCode === "number" ? process.exitCode : ExitCode.Ok,
    );
  } catch (error) {
    if (error instanceof CommanderError) {
      // Commander has printed the message, or the help or version asked for.
      leave(error.exitCode === 0 ? ExitCode.Ok : ExitCode.Usage);
      return;
    }
    for (const line of describeFailure(error))
      process.stderr.write(`airhop: ${line}\n`);
    leave(exitCodeFor(error));
  }
}

void main();
