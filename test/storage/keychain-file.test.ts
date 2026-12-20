import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  deleteKeychainItem,
  forgetKeychainCache,
  readKeychainItem,
  writeKeychainItem,
} from "../../src/storage/keychain-file";
import { fileMode } from "../file-mode";
import { useTempStorage } from "../temp-storage";

describe("the keychain file", () => {
  let dir: string;
  beforeEach(() => {
    dir = useTempStorage();
  });

  it("writes every change through to a 0600 file", () => {
    writeKeychainItem("a", "secret");
    const file = path.join(dir, "keychain.json");
    expect(fileMode(file)).toBe(0o600);
    forgetKeychainCache();
    expect(readKeychainItem("a")).toBe("secret");
    deleteKeychainItem("a");
    expect(existsSync(file)).toBe(false);
    expect(readKeychainItem("a")).toBeNull();
  });

  it("refuses a keychain file other users can read", () => {
    writeFileSync(path.join(dir, "keychain.json"), "{}", { mode: 0o644 });
    expect(() => readKeychainItem("a")).toThrow(/chmod 600/);
  });
});
