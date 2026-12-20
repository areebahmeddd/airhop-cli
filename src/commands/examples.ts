// Examples at the foot of a command's --help, where a person looks first.

import type { Command } from "commander";

export function examples(command: Command, lines: string[]): Command {
  return command.addHelpText(
    "after",
    `\nExamples:\n${lines.map((l) => `  ${l}`).join("\n")}`,
  );
}
