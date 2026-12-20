import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ensurePrivateDir } from "../../src/storage/storage-root";
import { fileMode } from "../file-mode";
import { tempDir } from "../temp-dir";

describe("ensurePrivateDir", () => {
  it("creates directories only the owner can enter, and tightens a loose one", () => {
    const root = tempDir();
    const dir = path.join(root, "a", "b");
    ensurePrivateDir(dir);
    expect(fileMode(dir)).toBe(0o700);
    const loose = path.join(root, "loose");
    mkdirSync(loose);
    chmodSync(loose, 0o755);
    ensurePrivateDir(loose);
    expect(fileMode(loose)).toBe(0o700);
  });
});
