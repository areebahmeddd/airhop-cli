import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  deletePartition,
  flushAllPartitions,
  openPartition,
  partitionExists,
} from "../../src/storage/kv-store";
import { fileMode } from "../file-mode";
import { useTempStorage } from "../temp-storage";

describe("the key-value store", () => {
  let dir: string;
  beforeEach(() => {
    dir = useTempStorage();
  });

  it("keeps every value type MMKV keeps, and writes them to a 0600 file", () => {
    const p = openPartition("test-store");
    p.set("s", "text");
    p.set("b", true);
    p.set("n", 42.5);
    p.set("x", new Uint8Array([1, 2, 3]).buffer);
    expect(p.getString("s")).toBe("text");
    expect(p.getBoolean("b")).toBe(true);
    expect(p.getNumber("n")).toBe(42.5);
    expect(new Uint8Array(p.getBuffer("x") ?? new ArrayBuffer(0))).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    flushAllPartitions();
    const file = path.join(dir, "kv", "test-store.json");
    expect(fileMode(file)).toBe(0o600);
    const reloaded = JSON.parse(readFileSync(file, "utf8")) as {
      entries: Record<string, unknown>;
    };
    expect(Object.keys(reloaded.entries).sort()).toEqual(["b", "n", "s", "x"]);
  });

  it("answers a value of the wrong type with undefined, as MMKV does", () => {
    const p = openPartition("typed");
    p.set("k", "text");
    expect(p.getNumber("k")).toBeUndefined();
    expect(p.getBoolean("k")).toBeUndefined();
  });

  it("tells listeners which key changed", () => {
    const p = openPartition("listened");
    const keys: string[] = [];
    const listener = p.addOnValueChangedListener((key) => keys.push(key));
    p.set("a", 1);
    p.remove("a");
    listener.remove();
    p.set("b", 2);
    expect(keys).toEqual(["a", "a"]);
  });

  it("deletes a partition from memory and disk", () => {
    const p = openPartition("doomed");
    p.set("k", "v");
    flushAllPartitions();
    expect(partitionExists("doomed")).toBe(true);
    deletePartition("doomed");
    expect(partitionExists("doomed")).toBe(false);
    expect(existsSync(path.join(dir, "kv", "doomed.json"))).toBe(false);
  });

  it("keeps a partition id out of the path", () => {
    const p = openPartition("../escape");
    p.set("k", "v");
    flushAllPartitions();
    expect(existsSync(path.join(dir, "escape.json"))).toBe(false);
    expect(
      readdirSync(path.join(dir, "kv")).some((f) => f.includes("escape")),
    ).toBe(true);
  });

  it("refuses a file that is not a partition rather than overwrite it", () => {
    writeFileSync(
      path.join(dir, "kv", "broken.json"),
      JSON.stringify({ version: 9 }),
    );
    expect(() => openPartition("broken")).toThrow(/not a store partition/);
  });
});
