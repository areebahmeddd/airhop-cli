// Asking the person at the terminal before something that cannot be undone.
// With no terminal to ask, the command refuses unless --yes said it already.

import { createInterface } from "node:readline/promises";
import { CommandError, ExitCode } from "./exit-codes";

export async function confirm(
  question: string,
  assumeYes: boolean,
): Promise<boolean> {
  if (assumeYes) return true;
  if (process.stdin.isTTY !== true || process.stderr.isTTY !== true) {
    throw new CommandError(
      "This needs a yes, and there is no terminal to ask; pass --yes",
      ExitCode.Usage,
    );
  }
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  const controller = new AbortController();
  // Ctrl+C at the question is a no, not a crash.
  rl.on("SIGINT", () => controller.abort());
  try {
    const answer = await rl.question(`${question} [y/N] `, {
      signal: controller.signal,
    });
    return /^y(es)?$/i.test(answer.trim());
  } catch {
    process.stderr.write("\n");
    return false;
  } finally {
    rl.close();
  }
}

// Everything on stdin, for `chat send` fed from a pipe.
export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}
