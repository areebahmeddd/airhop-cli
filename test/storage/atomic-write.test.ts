import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeFileAtomicSync } from "../../src/storage/atomic-write";
import { tempDir } from "../temp-dir";
import { fileMode } from "../file-mode";

describe("writeFileAtomicSync", () => {
  it("replaces a file whole with the mode asked for, leaving no temporary file", () => {
    const dir = tempDir();
    const file = path.join(dir, "f.json");
    writeFileSync(file, "old");
    writeFileAtomicSync(file, "new", 0o600);
    expect(readFileSync(file, "utf8")).toBe("new");
    expect(fileMode(file)).toBe(0o600);
    expect(readdirSync(dir)).toEqual(["f.json"]);
  });
});
