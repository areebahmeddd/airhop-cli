// A file named on the command line or in the chat screen's /file, read and
// checked against Airhop's file cap before it goes to the node.

import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { MAX_FILE_BYTES } from "../api/protocol";
import { CommandError } from "./exit-codes";
import { formatBytes } from "./output";

export interface FileToSend {
  name: string;
  size: number;
  dataBase64: string;
}

// The chat screen has no shell to expand a leading ~, so it is done here.
function expandHome(filePath: string): string {
  if (filePath === "~") return homedir();
  return filePath.startsWith("~/")
    ? path.join(homedir(), filePath.slice(2))
    : filePath;
}

export async function readFileToSend(given: string): Promise<FileToSend> {
  const filePath = expandHome(given);
  const name = path.basename(filePath);
  let size: number;
  try {
    const stats = await stat(filePath);
    if (!stats.isFile()) throw new CommandError(`${given} is not a file`);
    size = stats.size;
  } catch (error) {
    if (error instanceof CommandError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    throw new CommandError(
      code === "ENOENT" ? `No file at ${given}` : `Cannot read ${given}`,
    );
  }
  if (size > MAX_FILE_BYTES) {
    throw new CommandError(
      `${name} is ${formatBytes(size)}; a file carries at most ${formatBytes(MAX_FILE_BYTES)}`,
    );
  }
  const data = await readFile(filePath);
  return { name, size, dataBase64: data.toString("base64") };
}
