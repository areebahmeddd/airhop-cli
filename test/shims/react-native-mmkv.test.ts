import { beforeEach, describe, expect, it } from "vitest";
import {
  createMMKV,
  deleteMMKV,
  existsMMKV,
} from "../../shims/react-native-mmkv";
import { flushAllPartitions } from "../../src/storage/kv-store";
import { useTempStorage } from "../temp-storage";

beforeEach(() => {
  useTempStorage();
});

describe("react-native-mmkv", () => {
  it("opens one partition per id, backed by a file", () => {
    const a = createMMKV({ id: "shim-a" });
    expect(createMMKV({ id: "shim-a" })).toBe(a);
    a.set("k", "v");
    flushAllPartitions();
    expect(existsMMKV("shim-a")).toBe(true);
    expect(deleteMMKV("shim-a")).toBe(true);
    expect(existsMMKV("shim-a")).toBe(false);
  });
});
