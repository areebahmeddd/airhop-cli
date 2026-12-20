import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_FILE_BYTES } from "../../src/api/protocol";
import { readFileToSend } from "../../src/commands/file-to-send";
import { tempDir } from "../temp-dir";

describe("readFileToSend", () => {
  it("reads a file and names it by its last path segment", async () => {
    const file = path.join(tempDir(), "notes.txt");
    writeFileSync(file, "hello");
    expect(await readFileToSend(file)).toEqual({
      name: "notes.txt",
      size: 5,
      dataBase64: Buffer.from("hello").toString("base64"),
    });
  });

  it("refuses a missing file, a directory and one past Airhop's cap", async () => {
    const dir = tempDir();
    await expect(readFileToSend(path.join(dir, "none"))).rejects.toThrow(
      /No file at/,
    );
    await expect(readFileToSend(dir)).rejects.toThrow(/is not a file/);
    const big = path.join(dir, "big.bin");
    writeFileSync(big, Buffer.alloc(MAX_FILE_BYTES + 1));
    await expect(readFileToSend(big)).rejects.toThrow(/at most 1.0 MiB/);
  });
});
